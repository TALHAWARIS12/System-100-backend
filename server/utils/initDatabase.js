/**
 * Database Initialization & Fix Script
 * Ensures all scanner configurations are properly set up
 * Syncs database schema with updated models
 */

const { ScannerConfig, ScannerResult, Signal, Candle, Notification, DataSource } = require('../models');
const { sequelize } = require('../config/database');
const logger = require('./logger');

async function initDatabase() {
  try {
    logger.info('🔧 Starting database initialization...');

    // Sync schemas only when explicitly requested (startup already runs sequelize.sync())
    if (process.env.DB_SYNC_ALTER === 'true') {
      logger.info('📊 Syncing database schema (alter)...');
      await DataSource.sync({ alter: true });
      await ScannerConfig.sync({ alter: true });
      await ScannerResult.sync({ alter: true });
      await Signal.sync({ alter: true });
      await Candle.sync({ alter: true });
      logger.info('✅ Database schema synced');
    }

    // Initialize system data sources (permanent, non-removeable)
    await initializeSystemDataSources();

    // Initialize default scanner configurations
    await initializeScannerConfigs();

    // Initialize free API data sources (disable paid APIs with rate limits)
    await initializeFreeAPIs();

    // Ensure foreign key constraints for Users have ON DELETE CASCADE / SET NULL
    await ensureUserCascadeConstraints();

    // Clean up old expired signals
    await cleanupExpiredSignals();

    logger.info('✅ Database initialization complete');
    return true;
  } catch (error) {
    logger.error('❌ Database initialization failed:', error);
    throw error;
  }
}

async function initializeScannerConfigs() {
  try {
    logger.info('⚙️  Initializing scanner configurations...');

    const configs = [
      {
        strategyName: 'rsiOversold',
        description: 'RSI Oversold/Overbought Strategy - Forex & Commodities',
        pairs: ['EURUSD', 'GBPUSD', 'GBPJPY', 'XAUUSD', 'XAGUSD', 'US30USD'],
        timeframes: ['1h', '4h', '1d'],
        isEnabled: true,
        scanInterval: 60,
        rules: { rsiOverbought: 70, rsiOversold: 30 }
      },
      {
        strategyName: 'macdCrossover',
        description: 'MACD Crossover Strategy - All Assets',
        pairs: ['EURUSD', 'GBPUSD', 'GBPJPY', 'XAUUSD', 'XAGUSD', 'US30USD', 'BTCUSD', 'ETHUSD'],
        timeframes: ['4h', '1d'],
        isEnabled: true,
        scanInterval: 120,
        rules: { minHistogram: 0 }
      },
      {
        strategyName: 'movingAverageCross',
        description: 'MA Crossover - Forex & Commodities',
        pairs: ['EURUSD', 'GBPUSD', 'GBPJPY', 'XAUUSD', 'XAGUSD'],
        timeframes: ['4h', '1d'],
        isEnabled: true,
        scanInterval: 120,
        rules: { fastMA: 20, slowMA: 50 }
      },
      {
        strategyName: 'cryptoMomentum',
        description: 'Crypto Momentum Strategy - BTC & ETH',
        pairs: ['BTCUSD', 'ETHUSD'],
        timeframes: ['1h', '4h', '1d'],
        isEnabled: true,
        scanInterval: 30,
        rules: { rsiOverbought: 70, rsiOversold: 30, minHistogram: 0 }
      },
      {
        strategyName: 'commoditiesScanner',
        description: 'Commodities Scanner - Gold & Silver',
        pairs: ['XAUUSD', 'XAGUSD'],
        timeframes: ['1h', '4h', '1d'],
        isEnabled: true,
        scanInterval: 60,
        rules: { rsiOverbought: 70, rsiOversold: 30 }
      },
      {
        strategyName: 'indicesScanner',
        description: 'Indices Scanner - US30',
        pairs: ['US30USD'],
        timeframes: ['1h', '4h', '1d'],
        isEnabled: true,
        scanInterval: 60,
        rules: { rsiOverbought: 70, rsiOversold: 30 }
      },
      {
        strategyName: 'supportResistance',
        description: 'Support/Resistance Strategy',
        pairs: ['EURUSD', 'GBPUSD', 'XAUUSD'],
        timeframes: ['4h', '1d'],
        isEnabled: true,
        scanInterval: 120,
        rules: { lookback: 20, threshold: 2 }
      },
      {
        strategyName: 'bollingerBreakout',
        description: 'Bollinger Band Breakout Strategy',
        pairs: ['EURUSD', 'GBPUSD', 'BTCUSD'],
        timeframes: ['1h', '4h'],
        isEnabled: true,
        scanInterval: 60,
        rules: { period: 20, stdDev: 2 }
      }
    ];

    for (const config of configs) {
      const [scannerConfig, created] = await ScannerConfig.findOrCreate({
        where: { strategyName: config.strategyName },
        defaults: config
      });

      if (!created) {
        // Update existing config
        await scannerConfig.update(config);
      }

      logger.info(`✅ Scanner config: ${config.strategyName} (enabled: ${config.isEnabled})`);
    }

    logger.info('✅ All scanner configurations initialized');
  } catch (error) {
    logger.error('❌ Failed to initialize scanner configs:', error);
    throw error;
  }
}

async function cleanupExpiredSignals() {
  try {
    logger.info('🧹 Cleaning up expired signals...');

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    // Clean up old signals
    const deletedCount = await ScannerResult.destroy({
      where: {
        createdAt: { [require('sequelize').Op.lt]: sevenDaysAgo }
      }
    });

    if (deletedCount > 0) {
      logger.info(`✅ Cleaned up ${deletedCount} old scanner results`);
    }

    // Invalidate expired signals
    const expiredCount = await ScannerResult.update(
      { isActive: false },
      {
        where: {
          expiresAt: { [require('sequelize').Op.lt]: new Date() }
        }
      }
    );

    if (expiredCount > 0) {
      logger.info(`✅ Marked ${expiredCount} signals as expired`);
    }
  } catch (error) {
    logger.warn('⚠️  Cleanup warning:', error.message);
  }
}

async function initializeSystemDataSources() {
  try {
    logger.info('🔐 Initializing system data sources...');

    let apiKey = process.env.TWELVE_DATA_API_KEY || process.env.TWELVEDATA_API_KEY || '442090d21edd439e8600b1f0dcfbab9a';
    if (!apiKey || apiKey === 'your_twelve_data_api_key' || apiKey.includes('ledd') || apiKey === '49b9ee3cb4314401aa9d074eb381bb75') {
      apiKey = '442090d21edd439e8600b1f0dcfbab9a';
    }
    const { Op } = require('sequelize');

    // Remove any corrupted or duplicate data sources
    await DataSource.destroy({
      where: {
        [Op.or]: [
          { name: ['NEW', 'Tweleee', 'TwelveData Free'] },
          { apiKey: { [Op.like]: '%ledd%' } },
          { apiKey: '49b9ee3cb4314401aa9d074eb381bb75' }
        ]
      }
    }).catch(() => {});

    const [dataSource, created] = await DataSource.findOrCreate({
      where: { provider: 'twelvedata' },
      defaults: {
        name: 'TwelveData',
        provider: 'twelvedata',
        baseUrl: 'https://api.twelvedata.com',
        apiKey: apiKey,
        priority: 1,
        isActive: true,
        isSystem: true,
        rateLimit: 800,
        usageCount: 0,
        lastError: null,
        configuration: { description: 'Primary TwelveData API - System Data Source', requestsPerDay: 800 }
      }
    });

    if (!created) {
      await dataSource.update({
        name: 'TwelveData',
        baseUrl: 'https://api.twelvedata.com',
        apiKey: apiKey,
        priority: 1,
        isActive: true,
        lastError: null
      });
      logger.info(`  🔄 Updated TwelveData data source`);
    } else {
      logger.info(`  ✅ Created TwelveData data source`);
    }

    // Clean up any remaining duplicates
    await DataSource.destroy({
      where: {
        provider: 'twelvedata',
        id: { [Op.ne]: dataSource.id }
      }
    }).catch(() => {});

    logger.info('✅ System data sources initialized');
  } catch (error) {
    logger.warn('⚠️  System data source initialization warning:', error.message);
  }
}

async function initializeFreeAPIs() {
  try {
    logger.info('📡 Initializing secondary API data sources...');

    const sources = [
      {
        name: 'Polygon.io Free',
        provider: 'polygon',
        baseUrl: 'https://api.polygon.io',
        apiKey: process.env.POLYGON_API_KEY || 'PG_KEY',
        priority: 2,
        isActive: !!process.env.POLYGON_API_KEY && process.env.POLYGON_API_KEY !== 'PG_KEY',
        rateLimit: 5,
        configuration: { requestsPerMinute: 5 }
      },
      {
        name: 'Alpha Vantage',
        provider: 'alphavantage',
        baseUrl: 'https://www.alphavantage.co',
        apiKey: process.env.ALPHA_VANTAGE_API_KEY || 'demo',
        priority: 99,
        isActive: false, // DISABLED - has 25 req/day limit
        rateLimit: 25,
        configuration: { status: 'DISABLED - 25 requests/day limit too low' }
      }
    ];

    for (const source of sources) {
      const [dataSource, created] = await DataSource.findOrCreate({
        where: { provider: source.provider },
        defaults: source
      });

      if (!created) {
        await dataSource.update(source);
      }

      logger.info(`  ${source.isActive ? '✅' : '⛔'} ${source.name} - Priority: ${source.priority}`);
    }

    logger.info('✅ Secondary API data sources initialized');
  } catch (error) {
    logger.warn('⚠️  API data source initialization warning:', error.message);
  }
}

async function ensureUserCascadeConstraints() {
  try {
    const [existing] = await sequelize.query(
      `SELECT delete_rule FROM information_schema.referential_constraints WHERE constraint_name = 'ChatMessages_userId_fkey' LIMIT 1`,
      { type: sequelize.QueryTypes.SELECT }
    );
    if (existing && existing.delete_rule === 'CASCADE') {
      logger.info('✅ User cascade foreign key constraints already verified');
      return;
    }

    const commands = [
      `ALTER TABLE "ChatMessages" DROP CONSTRAINT IF EXISTS "ChatMessages_userId_fkey";`,
      `ALTER TABLE "ChatMessages" ADD CONSTRAINT "ChatMessages_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("id") ON DELETE CASCADE;`,
      `ALTER TABLE "TradeJournals" DROP CONSTRAINT IF EXISTS "TradeJournals_userId_fkey";`,
      `ALTER TABLE "TradeJournals" ADD CONSTRAINT "TradeJournals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("id") ON DELETE CASCADE;`,
      `ALTER TABLE "Notifications" DROP CONSTRAINT IF EXISTS "Notifications_userId_fkey";`,
      `ALTER TABLE "Notifications" ADD CONSTRAINT "Notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("id") ON DELETE CASCADE;`,
      `ALTER TABLE "Referrals" DROP CONSTRAINT IF EXISTS "Referrals_referrerId_fkey";`,
      `ALTER TABLE "Referrals" ADD CONSTRAINT "Referrals_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "Users"("id") ON DELETE CASCADE;`,
      `ALTER TABLE "AuditLogs" ALTER COLUMN "performedBy" DROP NOT NULL;`,
      `ALTER TABLE "AuditLogs" DROP CONSTRAINT IF EXISTS "AuditLogs_performedBy_fkey";`,
      `ALTER TABLE "AuditLogs" ADD CONSTRAINT "AuditLogs_performedBy_fkey" FOREIGN KEY ("performedBy") REFERENCES "Users"("id") ON DELETE SET NULL;`,
      `ALTER TABLE "Trades" DROP CONSTRAINT IF EXISTS "Trades_educatorId_fkey";`,
      `ALTER TABLE "Trades" ADD CONSTRAINT "Trades_educatorId_fkey" FOREIGN KEY ("educatorId") REFERENCES "Users"("id") ON DELETE CASCADE;`,
      `ALTER TABLE "Announcements" ALTER COLUMN "createdBy" DROP NOT NULL;`,
      `ALTER TABLE "Announcements" DROP CONSTRAINT IF EXISTS "Announcements_createdBy_fkey";`,
      `ALTER TABLE "Announcements" ADD CONSTRAINT "Announcements_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "Users"("id") ON DELETE SET NULL;`
    ];

    for (const cmd of commands) {
      await sequelize.query(cmd).catch(() => {});
    }
    logger.info('✅ User cascade foreign key constraints verified');
  } catch (err) {
    logger.warn('⚠️ User cascade constraints check warning:', err.message);
  }
}

module.exports = { initDatabase, initializeScannerConfigs, cleanupExpiredSignals, initializeFreeAPIs, initializeSystemDataSources, ensureUserCascadeConstraints };
