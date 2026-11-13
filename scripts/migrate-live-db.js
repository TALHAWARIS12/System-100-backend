/**
 * Safe Live Database Migration Script (Old Neon -> New Neon Launch DB)
 *
 * Preserves all existing Users (passwords, roles, Stripe customer/subscription IDs,
 * subscriptionStatus, subscriptionEndDate), Trades, Signals, Journals, Chat,
 * Referrals, Notifications, ScannerConfigs, and DataSources.
 *
 * By default excludes bloated historical Candles & MarketData row data
 * (schemas are preserved and fresh market data repopulates on server start).
 * Pass --include-market-history to include Candles & MarketData rows too.
 *
 * Usage:
 *   node scripts/migrate-live-db.js "<OLD_DATABASE_URL>" "<NEW_DATABASE_URL>" [--force] [--include-market-history]
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const CORE_TABLES = [
  'Users',
  'Trades',
  'Signals',
  'ScannerResults',
  'TradeJournals',
  'ChatRooms',
  'ChatMessages',
  'Referrals',
  'Notifications',
  'Announcements',
  'ScannerConfigs',
  'DataSources',
  'EconomicEvents',
  'AuditLogs'
];

function maskUrl(urlStr) {
  return String(urlStr || '').replace(/:[^:@]+@/, ':***@');
}

function toDirectNeonUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    parsed.hostname = parsed.hostname.replace('-pooler.', '.');
    return parsed.toString();
  } catch {
    return urlStr;
  }
}

async function getTableCounts(client) {
  const counts = {};
  for (const table of CORE_TABLES) {
    try {
      const res = await client.query(`SELECT count(*)::int AS cnt FROM "${table}"`);
      counts[table] = res.rows[0].cnt;
    } catch {
      counts[table] = null;
    }
  }
  try {
    const activeRes = await client.query(
      `SELECT count(*)::int AS cnt FROM "Users" WHERE "subscriptionStatus" = 'active'`
    );
    counts._activeSubscribers = activeRes.rows[0].cnt;
  } catch {
    counts._activeSubscribers = null;
  }
  return counts;
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter(a => a.startsWith('--')));
  const positional = args.filter(a => !a.startsWith('--'));

  const oldUrl = positional[0] || process.env.OLD_DATABASE_URL;
  const newUrl = positional[1] || process.env.NEW_DATABASE_URL;
  const force = flags.has('--force');
  const includeMarketHistory = flags.has('--include-market-history');

  if (!oldUrl || !newUrl) {
    console.error('Usage: node scripts/migrate-live-db.js "<OLD_DATABASE_URL>" "<NEW_DATABASE_URL>" [--force] [--include-market-history]');
    process.exit(1);
  }

  if (oldUrl === newUrl) {
    console.error('Error: OLD_DATABASE_URL and NEW_DATABASE_URL are identical. Aborting.');
    process.exit(1);
  }

  console.log('1. Checking OLD database:', maskUrl(oldUrl));
  const oldClient = new Client({ connectionString: oldUrl, ssl: { rejectUnauthorized: false } });
  try {
    await oldClient.connect();
    await oldClient.query('SELECT 1');
  } catch (err) {
    console.error('\nFailed to connect to OLD database:', err.message);
    if ((err.message || '').toLowerCase().includes('exceeded the quota')) {
      console.error('The old Neon project is still quota-locked. Unlock/upgrade that project in Neon first so live users & purchases can be exported.');
    }
    process.exit(1);
  }

  const oldCounts = await getTableCounts(oldClient);
  await oldClient.end();
  console.log('   OLD database connected. Users:', oldCounts.Users, '| Active subscribers:', oldCounts._activeSubscribers);

  console.log('2. Checking NEW database:', maskUrl(newUrl));
  const newClient = new Client({ connectionString: newUrl, ssl: { rejectUnauthorized: false } });
  try {
    await newClient.connect();
    await newClient.query('SELECT 1');
  } catch (err) {
    console.error('\nFailed to connect to NEW database:', err.message);
    process.exit(1);
  }

  const existingNewCounts = await getTableCounts(newClient);
  if ((existingNewCounts.Users || 0) > 1 && !force) {
    await newClient.end();
    console.error(`\nNEW database already contains ${existingNewCounts.Users} users. Re-run with --force if you want to overwrite it.`);
    process.exit(1);
  }

  const backupsDir = path.join(__dirname, '..', 'backups');
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true });
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dumpFile = path.join(backupsDir, `live_migration_${stamp}.dump`);

  console.log('3. Dumping live data from OLD database to:', dumpFile);
  const directOldUrl = toDirectNeonUrl(oldUrl);
  const directNewUrl = toDirectNeonUrl(newUrl);
  const dumpArgs = [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    ...(includeMarketHistory ? [] : ['--exclude-table-data=public."Candles"', '--exclude-table-data=public."MarketData"']),
    '--file',
    dumpFile,
    directOldUrl
  ];
  execFileSync('pg_dump', dumpArgs, { stdio: 'inherit' });

  console.log('4. Restoring dump into NEW database (direct host)...');
  const restoreArgs = [
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-privileges',
    '-d',
    directNewUrl,
    dumpFile
  ];
  try {
    execFileSync('pg_restore', restoreArgs, { stdio: 'inherit' });
  } catch {
    console.warn('pg_restore finished with warnings (normal on empty target DB during --clean --if-exists). Verifying counts...');
  }

  console.log('5. Verifying row counts in NEW database...');
  const newCounts = await getTableCounts(newClient);
  await newClient.end();

  let mismatch = false;
  for (const table of CORE_TABLES) {
    const oldVal = oldCounts[table];
    const newVal = newCounts[table];
    const ok = oldVal === newVal;
    if (!ok) mismatch = true;
    console.log(`   ${table.padEnd(16)}: old=${oldVal ?? 'N/A'} -> new=${newVal ?? 'N/A'} ${ok ? 'OK' : 'MISMATCH'}`);
  }
  console.log(`   Active Subs     : old=${oldCounts._activeSubscribers ?? 'N/A'} -> new=${newCounts._activeSubscribers ?? 'N/A'}`);

  if (mismatch || newCounts.Users !== oldCounts.Users) {
    console.error('\nVerification detected a row count mismatch. Do NOT switch Render DATABASE_URL until resolved.');
    process.exit(1);
  }

  console.log('\nMIGRATION VERIFIED: All users and purchases match.');
  console.log('SAFE TO UPDATE DATABASE_URL IN RENDER now.');
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});

