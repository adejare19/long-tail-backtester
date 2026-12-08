/**
 * Unit tests for the backtest engine.
 * Run: node --test tests/
 *
 * The fixture is 10 candles with round prices. Every expected value below
 * was computed by hand from the engine's stated rules (signals on close,
 * execution at next open, fee on notional, slippage against the trader).
 * Tolerance is 0.01 to absorb floating point noise, not to hide errors.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, deadPoolCheck } from '../public/backtest.mjs';

// t, open, high, low, close, volume. Closes: 100, 102, 96, 95, 105, 106, 101, 111, 111, 110.
const FIXTURE = [
  { t: 0, o: 100, h: 101, l: 99, c: 100, v: 1000 },
  { t: 1, o: 100, h: 102, l: 100, c: 102, v: 1000 },
  { t: 2, o: 102, h: 103, l: 95, c: 96, v: 1000 },
  { t: 3, o: 96, h: 97, l: 94, c: 95, v: 1000 },
  { t: 4, o: 95, h: 106, l: 95, c: 105, v: 1000 },
  { t: 5, o: 105, h: 107, l: 104, c: 106, v: 1000 },
  { t: 6, o: 106, h: 107, l: 100, c: 101, v: 1000 },
  { t: 7, o: 101, h: 112, l: 101, c: 111, v: 1000 },
  { t: 8, o: 111, h: 112, l: 110, c: 111, v: 1000 },
  { t: 9, o: 111, h: 112, l: 108, c: 110, v: 1000 },
];

const approx = (actual, expected, msg) => {
  assert.ok(
    Math.abs(actual - expected) < 0.01,
    `${msg}: expected ${expected}, got ${actual}`,
  );
};

test('dip strategy, no fees: one winning trade, 96 in, 106 out', () => {
  const r = runBacktest(FIXTURE, {
    strategy: 'dip', capital: 1000, feeRate: 0, slippageRate: 0,
    dipPct: 5, takeProfitPct: 10, maxHold: 48,
  });
  assert.equal(r.error, undefined);
  assert.equal(r.tradeCount, 1);
  assert.equal(r.wins, 1);
  assert.equal(r.winRatePct, 100);
  approx(r.trades[0].entryPrice, 96, 'entry price');
  approx(r.trades[0].exitPrice, 106, 'exit price');
  approx(r.trades[0].pnl, 104.17, 'trade pnl');
  approx(r.endEquity, 1104.17, 'end equity');
  approx(r.totalReturnPct, 10.42, 'total return');
  approx(r.maxDrawdownPct, 1.04, 'max drawdown');
  approx(r.totalFees, 0, 'fees');
  approx(r.totalSlippage, 0, 'slippage');
  assert.equal(r.trades[0].barsHeld, 3);
  // Equity curve: 1000, 1000, 1000, 989.58, 1093.75, 1104.17, then flat.
  approx(r.equityCurve[3].equity, 989.58, 'equity at candle 3');
  approx(r.equityCurve[4].equity, 1093.75, 'equity at candle 4');
  approx(r.equityCurve[9].equity, 1104.17, 'equity at candle 9');
});

test('dip strategy with 0.05% fee and 0.1% slippage: fees and slippage accounted', () => {
  const r = runBacktest(FIXTURE, {
    strategy: 'dip', capital: 1000, feeRate: 0.0005, slippageRate: 0.001,
    dipPct: 5, takeProfitPct: 10, maxHold: 48,
  });
  // Buy fill 96 * 1.001 = 96.096; fee 0.50; shares 999.50 / 96.096 = 10.40106.
  // Sell fill 106 * 0.999 = 105.894; gross 1101.41; fee 0.55; cash 1100.86.
  approx(r.trades[0].entryPrice, 96.096, 'entry fill');
  approx(r.trades[0].exitPrice, 105.894, 'exit fill');
  approx(r.totalFees, 1.05, 'total fees');
  approx(r.totalSlippage, 2.10, 'total slippage');
  approx(r.endEquity, 1100.86, 'end equity');
  approx(r.totalReturnPct, 10.09, 'total return');
});

test('breakout strategy, lookback 3: buys the break above 102, exits at the end', () => {
  const r = runBacktest(FIXTURE, {
    strategy: 'breakout', capital: 1000, feeRate: 0, slippageRate: 0,
    lookback: 3, stopLossPct: 5,
  });
  assert.equal(r.tradeCount, 1);
  approx(r.trades[0].entryPrice, 105, 'entry price (open of candle 5)');
  approx(r.trades[0].exitPrice, 110, 'exit price (close of candle 9)');
  approx(r.trades[0].pnl, 47.62, 'trade pnl');
  approx(r.endEquity, 1047.62, 'end equity');
  approx(r.totalReturnPct, 4.76, 'total return');
  approx(r.maxDrawdownPct, 4.72, 'max drawdown (peak 1009.52 to 961.90)');
});

test('hold strategy: 100 in, 110 out, 10% return', () => {
  const r = runBacktest(FIXTURE, {
    strategy: 'hold', capital: 1000, feeRate: 0, slippageRate: 0,
  });
  assert.equal(r.tradeCount, 1);
  approx(r.endEquity, 1100, 'end equity');
  approx(r.totalReturnPct, 10, 'total return');
  approx(r.maxDrawdownPct, 6.86, 'max drawdown (peak 1020 to trough 950)');
});

test('dip strategy with a 1% dip threshold and maxHold 2: two short round trips', () => {
  // Buy 1: signal at close 96 (dip 5.9% below the 102 high), in at open 96,
  // maxHold 2 forces the exit signal at close 105, out at open 105.
  // Buy 2: close 101 dips 4.7% below the 106 high, in at open 101,
  // maxHold 2 forces the exit at open 111.
  const r = runBacktest(FIXTURE, {
    strategy: 'dip', capital: 1000, feeRate: 0, slippageRate: 0,
    dipPct: 1, takeProfitPct: 200, maxHold: 2,
  });
  assert.equal(r.tradeCount, 2);
  approx(r.trades[0].entryPrice, 96, 'trade 1 entry');
  approx(r.trades[0].exitPrice, 105, 'trade 1 exit');
  approx(r.trades[0].pnl, 93.75, 'trade 1 pnl');
  approx(r.trades[1].entryPrice, 101, 'trade 2 entry');
  approx(r.trades[1].exitPrice, 111, 'trade 2 exit');
  approx(r.trades[1].pnl, 108.29, 'trade 2 pnl');
  approx(r.endEquity, 1202.04, 'end equity');
});

test('edge cases: too few candles, empty input, unknown strategy', () => {
  assert.ok(runBacktest([], {}).error);
  assert.ok(runBacktest([FIXTURE[0]], {}).error);
  assert.ok(runBacktest(FIXTURE, { strategy: 'nope' }).error);
  assert.ok(runBacktest(FIXTURE, { capital: 0 }).error);
});

test('candles with bad prices are dropped, not trusted', () => {
  const bad = [...FIXTURE, { t: 10, o: 0, h: 0, l: 0, c: 0, v: 0 }];
  const r = runBacktest(bad, { strategy: 'hold', capital: 1000, feeRate: 0, slippageRate: 0 });
  assert.equal(r.candles, 10);
  approx(r.endEquity, 1100, 'end equity ignores the bad candle');
});

test('deadPoolCheck: flags no trades, tiny reserve, and 90%+ collapse', () => {
  const healthy = {
    transactions: { h24: { buys: 100, sells: 90 } },
    reserve_in_usd: '50000',
    base_token_price_usd: '1.00',
  };
  assert.equal(deadPoolCheck(healthy, 1.1).isDead, false);

  const noTrades = {
    transactions: { h24: { buys: 0, sells: 0 } },
    reserve_in_usd: '50000',
    base_token_price_usd: '1.00',
  };
  assert.equal(deadPoolCheck(noTrades, 1.1).isDead, true);

  const tinyReserve = {
    transactions: { h24: { buys: 100, sells: 90 } },
    reserve_in_usd: '12.50',
    base_token_price_usd: '1.00',
  };
  assert.equal(deadPoolCheck(tinyReserve, 1.1).isDead, true);

  const collapsed = {
    transactions: { h24: { buys: 100, sells: 90 } },
    reserve_in_usd: '50000',
    base_token_price_usd: '0.05',
  };
  assert.equal(deadPoolCheck(collapsed, 1.0).isDead, true);
});
