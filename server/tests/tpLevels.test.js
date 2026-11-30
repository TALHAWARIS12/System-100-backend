/**
 * Unit tests for TP1/TP2/TP3 directional ordering and scannerEngine strategy outputs.
 * Run: node server/tests/tpLevels.test.js
 */
const assert = require('assert');
const { normalizeTakeProfits, normalizeSignalOutput } = require('../utils/tpLevels');

function assertOrdered(dir, entry, sl, tp1, tp2, tp3, label) {
  if (dir === 'buy') {
    assert(sl < entry, `${label}: expected SL (${sl}) < entry (${entry})`);
    assert(entry < tp1, `${label}: expected entry (${entry}) < TP1 (${tp1})`);
    assert(tp1 < tp2, `${label}: expected TP1 (${tp1}) < TP2 (${tp2})`);
    assert(tp2 < tp3, `${label}: expected TP2 (${tp2}) < TP3 (${tp3})`);
  } else {
    assert(sl > entry, `${label}: expected SL (${sl}) > entry (${entry})`);
    assert(entry > tp1, `${label}: expected entry (${entry}) > TP1 (${tp1})`);
    assert(tp1 > tp2, `${label}: expected TP1 (${tp1}) > TP2 (${tp2})`);
    assert(tp2 > tp3, `${label}: expected TP2 (${tp2}) > TP3 (${tp3})`);
    assert(tp3 > 0, `${label}: expected TP3 (${tp3}) > 0`);
  }
}

// 1. Exact reported bug scenario (SELL COMMODITIESSCANNER 15M)
{
  const entry = 3880.73;
  const stopLoss = 3880.73 * 1.015; // 3938.94095
  const takeProfit = 3880.73 * 0.97; // 3764.3081

  // Fresh generation (TP2/TP3 not provided by strategy)
  const fresh = normalizeTakeProfits({
    direction: 'sell',
    entry,
    stopLoss,
    takeProfit
  }, { fillMissing: true });

  assertOrdered('sell', entry, stopLoss, fresh.takeProfit, fresh.takeProfit2, fresh.takeProfit3, 'Commodities SELL fresh');
  assert.strictEqual(fresh.takeProfit.toFixed(2), '3764.31');
  assert.strictEqual(fresh.takeProfit2.toFixed(2), '3706.10');
  assert.strictEqual(fresh.takeProfit3.toFixed(2), '3647.89');

  // Existing corrupted DB record from screenshot (TP2=3793.41 > TP1=3764.31)
  const repaired = normalizeSignalOutput({
    id: 'test-1',
    pair: 'XAUUSD',
    signalType: 'sell',
    entry: '3880.73000',
    stopLoss: '3938.94095',
    takeProfit: '3764.30810',
    takeProfit2: '3793.41358',
    takeProfit3: '3735.20263'
  });

  assertOrdered(
    'sell',
    parseFloat(repaired.entry),
    parseFloat(repaired.stopLoss),
    parseFloat(repaired.takeProfit),
    parseFloat(repaired.takeProfit2),
    parseFloat(repaired.takeProfit3),
    'Commodities SELL repaired'
  );
  assert.strictEqual(parseFloat(repaired.takeProfit).toFixed(2), '3764.31');
  assert.strictEqual(parseFloat(repaired.takeProfit2).toFixed(2), '3706.10');
  assert.strictEqual(parseFloat(repaired.takeProfit3).toFixed(2), '3647.89');
}

// 2. Commodities BUY fresh & corrupted repair
{
  const entry = 3880.73;
  const stopLoss = entry * 0.985;
  const takeProfit = entry * 1.03;

  const fresh = normalizeTakeProfits({ direction: 'buy', entry, stopLoss, takeProfit }, { fillMissing: true });
  assertOrdered('buy', entry, stopLoss, fresh.takeProfit, fresh.takeProfit2, fresh.takeProfit3, 'Commodities BUY fresh');

  // Old buggy calculation had TP2 = entry + 1.5*risk < TP1 = entry + 2*risk
  const risk = Math.abs(entry - stopLoss);
  const repaired = normalizeSignalOutput({
    signalType: 'buy',
    entry,
    stopLoss,
    takeProfit,
    takeProfit2: entry + risk * 1.5,
    takeProfit3: entry + risk * 2.5
  });
  assertOrdered('buy', entry, stopLoss, repaired.takeProfit, repaired.takeProfit2, repaired.takeProfit3, 'Commodities BUY repaired');
}

// 3. Valid goldScannerService / multiAssetService signals are NOT mutated
{
  const validSell = {
    signalType: 'sell',
    entry: '3880.73000',
    stopLoss: '3900.00000',
    takeProfit: '3850.00000',
    takeProfit2: '3820.00000',
    takeProfit3: '3780.00000'
  };
  const out = normalizeSignalOutput(validSell);
  assert.strictEqual(out.takeProfit, '3850.00000');
  assert.strictEqual(out.takeProfit2, '3820.00000');
  assert.strictEqual(out.takeProfit3, '3780.00000');
}

// 4. Intentional null TP2/TP3 on read stays null
{
  const manualSignal = {
    direction: 'sell',
    entry: '1.10000',
    stopLoss: '1.10500',
    takeProfit: '1.09000',
    takeProfit2: null,
    takeProfit3: null
  };
  const out = normalizeSignalOutput(manualSignal);
  assert.strictEqual(out.takeProfit, '1.09000');
  assert.strictEqual(out.takeProfit2, null);
  assert.strictEqual(out.takeProfit3, null);
}

// 5. Large TP1 distance (e.g. support/resistance strategy where TP1 is 6R away)
{
  const entry = 1.08000;
  const stopLoss = 1.07800; // risk = 0.00200
  const takeProfit = 1.09200; // 6R away
  const out = normalizeTakeProfits({ direction: 'buy', entry, stopLoss, takeProfit }, { fillMissing: true });
  assertOrdered('buy', entry, stopLoss, out.takeProfit, out.takeProfit2, out.takeProfit3, 'Support/Resistance BUY 6R');
}

// 6. Extreme SELL edge case (huge risk doesn't drive TP2/TP3 <= 0)
{
  const entry = 10;
  const stopLoss = 18; // risk = 8
  const takeProfit = 5;
  const out = normalizeTakeProfits({ direction: 'sell', entry, stopLoss, takeProfit }, { fillMissing: true });
  assertOrdered('sell', entry, stopLoss, out.takeProfit, out.takeProfit2, out.takeProfit3, 'Extreme SELL positive guard');
}

// 7. Forex 5-decimal precision
{
  const entry = 1.08500;
  const stopLoss = entry * 1.02;
  const takeProfit = entry * 0.96;
  const out = normalizeTakeProfits({ direction: 'sell', entry, stopLoss, takeProfit }, { fillMissing: true });
  assertOrdered('sell', entry, stopLoss, out.takeProfit, out.takeProfit2, out.takeProfit3, 'Forex SELL 5 decimals');
}

console.log('✅ All TP ordering tests passed!');
