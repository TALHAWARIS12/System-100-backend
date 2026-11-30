/**
 * Take-Profit Level Calculation & Validation Utility
 *
 * Enforces strict directional ordering for trading signals:
 *   BUY:  stopLoss < entry < takeProfit (TP1) < takeProfit2 (TP2) < takeProfit3 (TP3)
 *   SELL: stopLoss > entry > takeProfit (TP1) > takeProfit2 (TP2) > takeProfit3 (TP3) > 0
 */

const roundPrice = (val, decimals = 5) => parseFloat(Number(val).toFixed(decimals));

/**
 * Compute and/or repair takeProfit (TP1), takeProfit2 (TP2), and takeProfit3 (TP3).
 *
 * @param {Object} params
 * @param {string} params.direction - 'buy' | 'sell' | 'long' | 'short' (also accepts signalType/type)
 * @param {number|string} params.entry
 * @param {number|string} params.stopLoss
 * @param {number|string} [params.takeProfit]
 * @param {number|string} [params.takeProfit1]
 * @param {number|string} [params.takeProfit2]
 * @param {number|string} [params.takeProfit3]
 * @param {Object} [options]
 * @param {boolean} [options.fillMissing=true] - Generate TP2/TP3 when absent
 * @param {number} [options.decimals=5]
 * @returns {{ takeProfit: number, takeProfit2: number|null, takeProfit3: number|null, repaired: boolean }}
 */
function normalizeTakeProfits(params = {}, options = {}) {
  const { fillMissing = true, decimals = 5 } = options;

  const rawDir = String(params.direction || params.signalType || params.type || '').toLowerCase();
  const isBuy = rawDir === 'buy' || rawDir === 'long';
  const isSell = rawDir === 'sell' || rawDir === 'short';

  const entry = parseFloat(params.entry);
  const stopLoss = parseFloat(params.stopLoss);

  const hasTp1 = params.takeProfit !== undefined && params.takeProfit !== null && params.takeProfit !== '';
  const hasTp1Alt = params.takeProfit1 !== undefined && params.takeProfit1 !== null && params.takeProfit1 !== '';
  const tp1Raw = hasTp1 ? parseFloat(params.takeProfit) : (hasTp1Alt ? parseFloat(params.takeProfit1) : NaN);

  const hasTp2 = params.takeProfit2 !== undefined && params.takeProfit2 !== null && params.takeProfit2 !== '';
  const tp2Raw = hasTp2 ? parseFloat(params.takeProfit2) : NaN;

  const hasTp3 = params.takeProfit3 !== undefined && params.takeProfit3 !== null && params.takeProfit3 !== '';
  const tp3Raw = hasTp3 ? parseFloat(params.takeProfit3) : NaN;

  if ((!isBuy && !isSell) || !Number.isFinite(entry) || entry <= 0) {
    return {
      takeProfit: Number.isFinite(tp1Raw) ? tp1Raw : null,
      takeProfit2: Number.isFinite(tp2Raw) ? tp2Raw : null,
      takeProfit3: Number.isFinite(tp3Raw) ? tp3Raw : null,
      repaired: false
    };
  }

  let repaired = false;
  const riskAmount = Number.isFinite(stopLoss) ? Math.abs(entry - stopLoss) : 0;
  const fallbackStep = entry * 0.01;

  // 1. Validate TP1 is strictly on the profit side of entry
  const isTp1Valid = Number.isFinite(tp1Raw) && (isBuy ? tp1Raw > entry : (tp1Raw < entry && tp1Raw > 0));
  let tp1;
  if (isTp1Valid) {
    tp1 = tp1Raw;
  } else {
    const dist1 = riskAmount > 0 ? riskAmount * 1.5 : fallbackStep;
    tp1 = isBuy
      ? entry + dist1
      : (entry - dist1 > 0 ? entry - dist1 : entry * 0.5);
    tp1 = roundPrice(tp1, decimals);
    repaired = true;
  }

  const tp1Dist = Math.abs(tp1 - entry);
  const step = riskAmount > 0 ? riskAmount : (tp1Dist > 0 ? tp1Dist * 0.5 : fallbackStep);

  // 2. Validate or calculate TP2 strictly beyond TP1 in trade direction
  let tp2 = null;
  const shouldComputeTp2 = fillMissing || hasTp2;
  if (shouldComputeTp2) {
    const isTp2Valid = Number.isFinite(tp2Raw) && (isBuy ? tp2Raw > tp1 : (tp2Raw < tp1 && tp2Raw > 0));
    if (isTp2Valid) {
      tp2 = tp2Raw;
    } else {
      const nextTp2 = isBuy
        ? tp1 + step
        : (tp1 - step > 0 ? tp1 - step : tp1 * 0.5);
      tp2 = roundPrice(nextTp2, decimals);
      repaired = true;
    }
  }

  // 3. Validate or calculate TP3 strictly beyond TP2 (or TP1 if TP2 is absent)
  let tp3 = null;
  const shouldComputeTp3 = fillMissing || hasTp3;
  if (shouldComputeTp3) {
    const anchor = tp2 !== null ? tp2 : tp1;
    const isTp3Valid = Number.isFinite(tp3Raw) && (isBuy ? tp3Raw > anchor : (tp3Raw < anchor && tp3Raw > 0));
    if (isTp3Valid) {
      tp3 = tp3Raw;
    } else {
      const nextTp3 = isBuy
        ? anchor + step
        : (anchor - step > 0 ? anchor - step : anchor * 0.5);
      tp3 = roundPrice(nextTp3, decimals);
      repaired = true;
    }
  }

  return {
    takeProfit: tp1,
    takeProfit2: tp2,
    takeProfit3: tp3,
    repaired
  };
}

/**
 * Normalize a Sequelize instance or plain signal object for API responses.
 * Preserves original values when already valid; repairs inverted TP levels in-place on a plain copy.
 */
function normalizeSignalOutput(record) {
  if (!record) return record;
  const plain = typeof record.toJSON === 'function' ? record.toJSON() : { ...record };
  const normalized = normalizeTakeProfits(plain, { fillMissing: false });
  if (!normalized.repaired) {
    return plain;
  }

  plain.takeProfit = normalized.takeProfit;
  if (plain.takeProfit1 !== undefined) {
    plain.takeProfit1 = normalized.takeProfit;
  }
  if (normalized.takeProfit2 !== null) {
    plain.takeProfit2 = normalized.takeProfit2;
  }
  if (normalized.takeProfit3 !== null) {
    plain.takeProfit3 = normalized.takeProfit3;
  }
  return plain;
}

module.exports = {
  normalizeTakeProfits,
  normalizeSignalOutput
};
