/**
 * Repair existing ScannerResults and Signals rows with inverted or out-of-order
 * takeProfit / takeProfit2 / takeProfit3 levels.
 *
 * Usage:
 *   node scripts/fix-inverted-tps.js            # apply updates
 *   node scripts/fix-inverted-tps.js --dry-run  # preview only
 */
require('dotenv').config();
const { sequelize } = require('../server/config/database');
const { ScannerResult, Signal } = require('../server/models');
const { normalizeTakeProfits } = require('../server/utils/tpLevels');

async function repairTable(Model, dirField, label, dryRun) {
  const rows = await Model.findAll();
  let fixedCount = 0;

  for (const row of rows) {
    const normalized = normalizeTakeProfits(
      {
        direction: row[dirField],
        entry: row.entry,
        stopLoss: row.stopLoss,
        takeProfit: row.takeProfit,
        takeProfit2: row.takeProfit2,
        takeProfit3: row.takeProfit3
      },
      { fillMissing: false }
    );

    if (!normalized.repaired) continue;

    fixedCount++;
    const pairLabel = row.pair || row.asset || row.id;
    console.log(
      `[${label}] ${dryRun ? 'WOULD FIX' : 'FIXING'} ${pairLabel} (${row[dirField]}) ` +
      `entry=${row.entry} sl=${row.stopLoss} | ` +
      `TP1: ${row.takeProfit} -> ${normalized.takeProfit}, ` +
      `TP2: ${row.takeProfit2} -> ${normalized.takeProfit2}, ` +
      `TP3: ${row.takeProfit3} -> ${normalized.takeProfit3}`
    );

    if (!dryRun) {
      await row.update({
        takeProfit: normalized.takeProfit,
        takeProfit2: normalized.takeProfit2,
        takeProfit3: normalized.takeProfit3
      });
    }
  }

  console.log(`[${label}] Checked ${rows.length} rows, ${dryRun ? 'would repair' : 'repaired'} ${fixedCount}.`);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  try {
    await sequelize.authenticate();
    console.log(`Connected to database (${dryRun ? 'DRY RUN' : 'LIVE UPDATE'})`);
    await repairTable(ScannerResult, 'signalType', 'ScannerResults', dryRun);
    await repairTable(Signal, 'direction', 'Signals', dryRun);
  } finally {
    await sequelize.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Repair failed:', err.message);
  process.exit(1);
});
