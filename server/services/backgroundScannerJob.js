/**
 * Phase 3: Staggered Background Scanning Engine
 * Coordinates background scans for:
 *   1. Gold Scanner (XAU/USD)
 *   2. Multi-Asset Trades Hub (Forex, Crypto, Indices)
 * Across mandatory timeframes: 15m, 1h, 4h
 *
 * Implements staggered execution to prevent simultaneous API overload,
 * job locks to prevent overlapping runs, and graceful error logging.
 */
const cron = require('node-cron');
const logger = require('../utils/logger');
const goldScannerService = require('./goldScannerService');
const multiAssetService = require('./multiAssetService');
const cryptoMarketService = require('./cryptoMarketService');
const marketDataService = require('./marketDataService');

class BackgroundScannerJob {
  constructor() {
    this.isGoldScanning = false;
    this.isMultiAssetScanning = false;
    this.isMarketDataFetching = false;
    this.cronTasks = [];
  }

  /**
   * Start consolidated background schedules.
   * Consolidating market data, gold scan, and multi-asset scan into a single
   * periodic burst (default every 20 minutes) lets Neon Postgres auto-suspend
   * between cycles instead of staying active 24/7.
   */
  startSchedules() {
    const intervalMinutes = Math.max(10, parseInt(process.env.SCAN_INTERVAL_MINUTES, 10) || 20);
    const cronExpr = `*/${intervalMinutes} * * * *`;
    logger.info(`⏰ BackgroundScannerJob: Initializing consolidated scan schedule (every ${intervalMinutes} min)...`);

    // Run immediate initial scan pass on startup so prices and trades are ready immediately
    setTimeout(async () => {
      await this.runCoordinatedCycle('startup');
    }, 3000);

    // Consolidated Market + Gold + Multi-Asset cycle
    const coordinatedTask = cron.schedule(cronExpr, async () => {
      await this.runCoordinatedCycle('scheduled');
    });
    this.cronTasks.push(coordinatedTask);

    logger.info('🚀 BackgroundScannerJob: Consolidated background job scheduled successfully.');
  }

  /**
   * Run market data fetch, gold scan, and multi-asset scan in one coordinated burst
   * so all DB work happens together and Neon can idle-suspend afterwards.
   */
  async runCoordinatedCycle(trigger = 'scheduled') {
    if (this.isMarketDataFetching || this.isGoldScanning || this.isMultiAssetScanning) {
      logger.debug(`BackgroundScannerJob: Skipping ${trigger} cycle — previous run still active`);
      return;
    }

    this.isMarketDataFetching = true;
    this.isGoldScanning = true;
    this.isMultiAssetScanning = true;

    try {
      logger.info(`🚀 BackgroundScannerJob: Running ${trigger} scan cycle...`);
      await marketDataService.fetchAll().catch(err =>
        logger.warn('Market data cycle warning:', err.message)
      );
      await cryptoMarketService.fetchAllCryptoPrices().catch(err =>
        logger.warn('Crypto price cycle warning:', err.message)
      );
      await goldScannerService.scan().catch(err =>
        logger.warn('Gold scan cycle warning:', err.message)
      );
      await multiAssetService.scanAllAssets().catch(err =>
        logger.warn('Multi-asset scan cycle warning:', err.message)
      );
    } catch (err) {
      logger.error(`BackgroundScannerJob (${trigger}) error:`, err.message);
    } finally {
      this.isMarketDataFetching = false;
      this.isGoldScanning = false;
      this.isMultiAssetScanning = false;
    }
  }

  /**
   * Stop all scheduled cron tasks
   */
  stopSchedules() {
    this.cronTasks.forEach(task => task.stop());
    this.cronTasks = [];
    logger.info('BackgroundScannerJob: All tasks stopped.');
  }
}

const instance = new BackgroundScannerJob();
module.exports = instance;
