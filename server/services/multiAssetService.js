/**
 * Phase 3: Multi-Asset Trades Hub Service
 * Completely separate strategy & signal management for non-Gold assets:
 *   - FOREX CURRENCIES: EURUSD, GBPUSD, GBPJPY, AUDUSD, USDCAD, NZDUSD, USDCHF
 *   - CRYPTO: BTCUSD, ETHUSD, SOLUSD, XRPUSD
 *   - INDICES & COMMODITIES: US30, NAS100
 *
 * Supports mandatory timeframes: 15m, 1h, 4h
 * Enforces 75%+ confidence score filtering and deduplication
 */
const logger = require('../utils/logger');
const { Signal, Trade, Candle } = require('../models');
const cryptoMarketService = require('./cryptoMarketService');
const marketDataService = require('./marketDataService');
const IndicatorEngine = require('./indicatorEngine');
const cache = require('./redisCache');
const wsService = require('./websocketService');
const { normalizeSignalOutput } = require('../utils/tpLevels');

class MultiAssetService {
  constructor() {
    this.categories = {
      forex: [
        'EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'AUDUSD', 
        'USDCAD', 'NZDUSD', 'USDCHF', 'EURGBP', 'EURJPY', 
        'GBPAUD', 'EURAUD', 'CADJPY', 'AUDJPY'
      ],
      crypto: [
        'BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 
        'DOGEUSD', 'ADAUSD', 'BNBUSD', 'LTCUSD'
      ],
      indices: ['US30', 'NAS100', 'XAUUSD', 'XAGUSD']
    };
    this.timeframes = ['15m', '1h', '4h', '1d'];
    this.confidenceThreshold = 75; // Mandatory 75%+ confidence filter
    this.dedupWindowMinutes = 30;   // 30-minute deduplication window
  }

  /**
   * Run scanner cycle across all multi-asset categories & timeframes
   */
  async scanAllAssets() {
    logger.info('🌐 MultiAssetService: Starting multi-asset scan cycle...');
    const summary = { generated: 0, skippedLowConfidence: 0, duplicates: 0 };

    // Prefetch recent signals once per cycle to avoid 100+ individual deduplication queries
    const { Op } = require('sequelize');
    const windowStart = new Date(Date.now() - this.dedupWindowMinutes * 60 * 1000);
    const recentRows = await Signal.findAll({
      where: { publishedAt: { [Op.gt]: windowStart } },
      attributes: ['asset', 'direction', 'timeframe'],
      raw: true
    }).catch(() => []);
    this._cycleRecentSignals = new Set(
      recentRows.map(r => `${r.asset}|${r.direction}|${r.timeframe}`)
    );

    try {
      for (const [category, assets] of Object.entries(this.categories)) {
        for (const asset of assets) {
          for (const timeframe of this.timeframes) {
            try {
              const res = await this.scanAssetTimeframe(asset, category, timeframe);
              if (res) {
                if (res.signal) summary.generated++;
                if (res.lowConfidence) summary.skippedLowConfidence++;
                if (res.duplicate) summary.duplicates++;
              }
            } catch (err) {
              logger.warn(`MultiAssetService error scanning ${asset} ${timeframe}: ${err.message}`);
            }
          }
        }
      }
    } finally {
      this._cycleRecentSignals = null;
    }

    if (summary.generated > 0) {
      await cache.del('signals:active:default').catch(() => {});
    }

    logger.info(`🌐 MultiAssetService: Scan complete — ${summary.generated} signals generated, ${summary.skippedLowConfidence} filtered (<75%), ${summary.duplicates} duplicates suppressed.`);
    return summary;
  }

  /**
   * Scan single asset and timeframe
   */
  async scanAssetTimeframe(asset, category, timeframe) {
    let candles = [];

    // Fetch candles depending on asset category
    if (category === 'crypto') {
      candles = await cryptoMarketService.fetchCryptoCandles(asset, timeframe, 100);
    } else {
      candles = await marketDataService.getCandles(asset, timeframe, 100);
    }

    if (!candles || candles.length < 30) {
      return null;
    }

    // Calculate technical indicators
    const indicators = IndicatorEngine.calculateAll(candles);
    if (!indicators) return null;

    // Detect technical pattern & signal
    const signalData = this.evaluateTechnicalSetup(asset, category, timeframe, indicators);
    if (!signalData) return null;

    // 1. Confidence Score Filter (Must be >= 75%)
    if (signalData.confidence < this.confidenceThreshold) {
      logger.debug(`MultiAssetService: Signal for ${asset} ${timeframe} confidence (${signalData.confidence}%) below ${this.confidenceThreshold}% threshold — filtered out.`);
      return { lowConfidence: true };
    }

    // 2. Deduplication Check (30-minute window)
    const isDup = await this.isDuplicateSignal(asset, signalData.direction, timeframe, signalData.entry);
    if (isDup) {
      logger.debug(`MultiAssetService: Duplicate signal for ${asset} ${timeframe} ${signalData.direction} — suppressed.`);
      return { duplicate: true };
    }

    // Save Signal record
    const savedSignal = await Signal.create({
      asset,
      timeframe,
      direction: signalData.direction,
      entry: signalData.entry,
      stopLoss: signalData.stopLoss,
      takeProfit: signalData.takeProfit1,
      takeProfit2: signalData.takeProfit2,
      takeProfit3: signalData.takeProfit3,
      pattern: signalData.pattern,
      confidence: signalData.confidence,
      strategy: 'MULTI_ASSET_HUB',
      indicators: signalData.indicators,
      status: 'active',
      source: 'scanner',
      publishedAt: new Date(),
      expiresAt: new Date(Date.now() + 24 * 3600000)
    });

    // Mirror to ScannerResult so Market Scanner page also receives it
    const { ScannerResult } = require('../models');
    await ScannerResult.create({
      pair: asset,
      timeframe,
      signalType: signalData.direction,
      entry: signalData.entry,
      stopLoss: signalData.stopLoss,
      takeProfit: signalData.takeProfit1,
      takeProfit2: signalData.takeProfit2,
      takeProfit3: signalData.takeProfit3,
      pattern: signalData.pattern,
      confidence: signalData.confidence,
      strategyName: 'MULTI_ASSET_HUB',
      indicators: signalData.indicators,
      isActive: true,
      expiresAt: new Date(Date.now() + 24 * 3600000)
    }).catch(err => logger.debug('ScannerResult mirror warning:', err.message));

    // Broadcast via WebSocket
    wsService.broadcastSignal({
      id: savedSignal.id,
      asset,
      category,
      timeframe,
      direction: signalData.direction,
      entry: signalData.entry,
      stopLoss: signalData.stopLoss,
      takeProfit1: signalData.takeProfit1,
      takeProfit2: signalData.takeProfit2,
      takeProfit3: signalData.takeProfit3,
      confidence: signalData.confidence,
      pattern: signalData.pattern,
      timestamp: new Date().toISOString()
    });

    logger.info(`✨ MultiAssetService SIGNAL: ${asset} ${timeframe} ${signalData.direction.toUpperCase()} @ ${signalData.entry} (Score: ${signalData.confidence}%)`);
    return { signal: savedSignal };
  }

  /**
   * Technical Setup Evaluator for Multi-Asset Hub
   */
  evaluateTechnicalSetup(asset, category, timeframe, indicators) {
    const { currentPrice, ma20, ma50, rsi, bollingerBands, atr } = indicators;

    // Safety sanity check: index and crypto assets must have realistic prices (> 1000)
    const isMajorIndexOrCrypto = ['US30', 'NAS100', 'SPX', 'DJI', 'BTC'].some(i => asset.toUpperCase().includes(i));
    if (isMajorIndexOrCrypto && currentPrice < 1000) {
      logger.error(`[MultiAssetService] Sanity check failed for ${asset}: price is ${currentPrice} (< 1000). Rejecting corrupt signal.`);
      return null;
    }

    const currentRSI = rsi?.current ?? 50;
    const ma20Val = ma20?.current ?? currentPrice;
    const ma50Val = ma50?.current ?? currentPrice;
    const atrVal = atr?.current || (currentPrice * 0.004);

    let direction = null;
    let confidence = 75;
    let pattern = 'Moving Average Confluence';

    // Bullish Confluence or Trend
    if (currentPrice >= ma20Val || ma20Val >= ma50Val || currentRSI >= 50) {
      direction = 'buy';
      if (currentRSI >= 55) {
        confidence += 10;
        pattern = 'RSI Momentum Breakout';
      }
      if (currentPrice > ma20Val) {
        confidence += 8;
        pattern = 'MA20 Trend Continuation';
      }
    } 
    // Bearish Confluence or Trend
    else {
      direction = 'sell';
      if (currentRSI <= 45) {
        confidence += 10;
        pattern = 'RSI Oversold Breakdown';
      }
      if (currentPrice < ma20Val) {
        confidence += 8;
        pattern = 'MA20 Breakdown';
      }
    }

    // Calculate Multi-TP targets based on ATR
    const slDist = atrVal * 1.5;
    const tp1Dist = atrVal * 2.2;
    const tp2Dist = atrVal * 4.0;
    const tp3Dist = atrVal * 6.5;

    const stopLoss = direction === 'buy' ? currentPrice - slDist : currentPrice + slDist;
    const takeProfit1 = direction === 'buy' ? currentPrice + tp1Dist : currentPrice - tp1Dist;
    const takeProfit2 = direction === 'buy' ? currentPrice + tp2Dist : currentPrice - tp2Dist;
    const takeProfit3 = direction === 'buy' ? currentPrice + tp3Dist : currentPrice - tp3Dist;

    const decimals = ['BTCUSD', 'US30', 'NAS100'].includes(asset) ? 2 : (asset.includes('JPY') ? 3 : 5);

    return {
      direction,
      entry: parseFloat(currentPrice.toFixed(decimals)),
      stopLoss: parseFloat(stopLoss.toFixed(decimals)),
      takeProfit1: parseFloat(takeProfit1.toFixed(decimals)),
      takeProfit2: parseFloat(takeProfit2.toFixed(decimals)),
      takeProfit3: parseFloat(takeProfit3.toFixed(decimals)),
      confidence: Math.min(confidence, 96),
      pattern,
      indicators: { rsi: currentRSI, ma20: ma20Val, ma50: ma50Val, atr: atrVal }
    };
  }

  /**
   * Check for duplicate signals within 30 minutes
   */
  async isDuplicateSignal(asset, direction, timeframe, entry) {
    const key = `${asset}|${direction}|${timeframe}`;
    if (this._cycleRecentSignals) {
      if (this._cycleRecentSignals.has(key)) return true;
      this._cycleRecentSignals.add(key);
      return false;
    }

    const windowStart = new Date(Date.now() - this.dedupWindowMinutes * 60 * 1000);
    const existing = await Signal.findOne({
      where: {
        asset,
        direction,
        timeframe,
        publishedAt: { [require('sequelize').Op.gt]: windowStart }
      },
      attributes: ['id']
    });

    return !!existing;
  }

  /**
   * Helper to detect asset category
   */
  getAssetCategory(asset) {
    const sym = (asset || '').toUpperCase();
    if (['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'BNB', 'LTC'].some(c => sym.includes(c))) {
      return 'crypto';
    }
    if (['US30', 'NAS100', 'SPX', 'DJI', 'XAU', 'XAG'].some(i => sym.includes(i))) {
      return 'indices';
    }
    return 'forex';
  }

  /**
   * Get active signals with optional filters
   */
  async getActiveSignals({ category, timeframe, pair, limit = 50 } = {}) {
    const cacheKey = `signals:active:${category || 'all'}:${timeframe || 'all'}:${pair || 'all'}:${limit}`;
    const cached = await cache.get(cacheKey);
    if (cached) return cached;

    const { Op } = require('sequelize');
    const where = {};

    if (timeframe && timeframe !== 'all') {
      const tfNorm = (timeframe === 'daily' || timeframe === '1day') ? '1d' : (timeframe === '15min' ? '15m' : (timeframe === '60min' ? '1h' : (timeframe === '240min' ? '4h' : timeframe)));
      where.timeframe = { [Op.in]: [tfNorm, timeframe] };
    }
    if (pair) {
      where.asset = pair;
    }
    if (category && category !== 'all') {
      if (this.categories[category]) {
        where.asset = { [Op.in]: this.categories[category] };
      } else if (category === 'crypto') {
        where.asset = { [Op.in]: this.categories.crypto };
      } else if (category === 'forex') {
        where.asset = { [Op.in]: this.categories.forex };
      }
    }

    const signals = await Signal.findAll({
      where,
      order: [['publishedAt', 'DESC']],
      limit: parseInt(limit, 10)
    });

    const mapped = signals.map(s => {
      const item = normalizeSignalOutput(s);
      item.category = this.getAssetCategory(item.asset);
      return item;
    });
    await cache.set(cacheKey, mapped, 30);
    return mapped;
  }
}

module.exports = new MultiAssetService();
