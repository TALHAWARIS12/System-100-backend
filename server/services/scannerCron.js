const cron = require('node-cron');
const scannerEngine = require('./scannerEngine');
const marketDataService = require('./marketDataService');
const logger = require('../utils/logger');

// Run scanner every hour at :00 (aligned with consolidated scan window)
cron.schedule('0 * * * *', async () => {
  logger.info('Cron: Starting scheduled scanner run');
  await scannerEngine.runScanner();
});

// Clean up expired signals and old market/candle rows every 6 hours to keep DB compact
cron.schedule('0 */6 * * *', async () => {
  logger.info('Cron: Cleaning up expired signals and old market data');
  await scannerEngine.cleanupExpiredSignals();
  await marketDataService.cleanOldData();
});

logger.info('Scanner cron jobs initialized');

module.exports = { scannerEngine };
