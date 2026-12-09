/**
 * Unit tests for the cohort summary (Survivorship Bias Lab).
 * Run: node --test tests/cohort.test.mjs
 *
 * summarizeCohort() is pure: it takes per-pool results and returns the cohort
 * statistics. The numbers below are hand-computed from the fixtures.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCohort as summarize, median, classifyReserveSnapshot } from '../public/backtest.mjs';
import { classifyWindow } from '../scripts/run-cohort.mjs';

const approx = (actual, expected, msg) => {
  assert.ok(
    Math.abs(actual - expected) < 0.01,
    `${msg}: expected ${expected}, got ${actual}`,
  );
};

function pool(status, dipReturn, holdReturn, extra = {}) {
  return {
    status,
    reserveUsd: extra.reserveUsd ?? null,
    dip: {
      totalReturnPct: dipReturn, tradeCount: extra.trades ?? 2,
      winRatePct: 50, maxDrawdownPct: extra.drawdown ?? 10,
      endEquity: 1000 * (1 + dipReturn / 100), totalFees: 0, totalSlippage: 0,
    },
    dipGross: { totalReturnPct: dipReturn + 2 },
    hold: { totalReturnPct: holdReturn, maxDrawdownPct: 12 },
    ...extra,
  };
}

test('median: odd, even and empty', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
});

test('summarize: medians with and without the dead pools', () => {
  // Survivors dip: 10, 15, 20, 25, 30, 35 (median 22.5).
  // Dead dip: -100, -95, -90, -85 (median -92.5).
  // All ten: -100, -95, -90, -85, 10, 15, 20, 25, 30, 35 (median 12.5).
  // Gap 22.5 - 12.5 = 10, not over 10, so no survivor blame.
  const results = [
    pool('survivor', 10, 5),
    pool('survivor', 15, 10),
    pool('survivor', 20, 15),
    pool('survivor', 25, 20),
    pool('survivor', 30, 25),
    pool('survivor', 35, 30),
    pool('dead', -100, -99),
    pool('dead', -95, -96),
    pool('dead', -90, -92),
    pool('dead', -85, -88),
  ];
  const s = summarize(results);
  assert.equal(s.poolsConsidered, 10);
  assert.equal(s.poolsWithData, 10);
  assert.equal(s.survivors, 6);
  assert.equal(s.dead, 4);
  assert.equal(s.insufficient, 0);
  // Buckets, each with its denominator: 4 of 10 pools with data were dead,
  // 6 of 10 survived, none lacked data. There is no single failure rate.
  assert.equal(s.failureRatePct, undefined);
  approx(s.confirmedDeadAmongEvaluablePct, 40, 'dead share of pools with data');
  approx(s.survivorsAmongEvaluablePct, 60, 'survivor share of pools with data');
  approx(s.insufficientSharePct, 0, 'insufficient share');
  assert.equal(s.nearDeadByReserve, 0);
  assert.equal(s.unknownInsufficient, 0);
  assert.equal(s.totalTrades, 20);
  approx(s.medianDipNetAll, 12.5, 'median dip, all pools');
  approx(s.medianDipNetSurvivors, 22.5, 'median dip, survivors only');
  approx(s.medianDipNetDead, -92.5, 'median dip, dead only');
  approx(s.medianHoldNetAll, 7.5, 'median hold, all pools');
  approx(s.medianHoldNetSurvivors, 17.5, 'median hold, survivors only');
  approx(s.medianDipGrossAll, 14.5, 'median dip gross, all pools');
  assert.equal(s.verdictRefused, false);
  assert.match(s.verdict, /held up about as well/);
});

test('summarize: a wide gap blames the survivors', () => {
  // Survivors dip: 40, 45, 50, 55, 60 (median 50).
  // Dead dip: -100, -95, -90, -85, -80 (median -90).
  // All ten: -100, -95, -90, -85, -80, 40, 45, 50, 55, 60 (median -20).
  // Gap 50 - (-20) = 70 points.
  const results = [
    pool('survivor', 40, 30),
    pool('survivor', 45, 30),
    pool('survivor', 50, 30),
    pool('survivor', 55, 30),
    pool('survivor', 60, 30),
    pool('dead', -100, -95),
    pool('dead', -95, -95),
    pool('dead', -90, -95),
    pool('dead', -85, -95),
    pool('dead', -80, -95),
  ];
  const s = summarize(results);
  approx(s.medianDipNetAll, -20, 'median dip, all pools');
  approx(s.medianDipNetSurvivors, 50, 'median dip, survivors only');
  assert.match(s.verdict, /overstates this rule by about 70\.0 points/);
});

test('summarize: verdict refused below 10 pools with data', () => {
  const results = [
    pool('survivor', 10, 5),
    pool('dead', -90, -95),
    { status: 'insufficient', reason: 'Only 3 hourly candles.' },
  ];
  const s = summarize(results);
  assert.equal(s.poolsWithData, 2);
  assert.equal(s.insufficient, 1);
  assert.equal(s.verdictRefused, true);
  assert.match(s.verdict, /Insufficient data/);
});

test('summarize: never-traded pools are shown separately, not folded into a failure rate', () => {
  const results = [
    pool('survivor', 10, 5),
    pool('survivor', 20, 15),
    pool('survivor', 30, 25),
    pool('survivor', 40, 35),
    pool('survivor', 50, 45),
    pool('survivor', 60, 55),
    pool('dead', -90, -95),
    pool('dead', -100, -99),
    { status: 'never-traded', reason: 'Never traded: no buys or sells recorded.' },
    { status: 'never-traded', reason: 'Never traded: no buys or sells recorded.' },
    { status: 'insufficient', reserveUsd: 500, reason: 'Only 4 minute candles.' },
    { status: 'insufficient', reserveUsd: 5000, reason: 'Only 2 minute candles.' },
  ];
  const s = summarize(results);
  assert.equal(s.poolsConsidered, 12);
  assert.equal(s.poolsWithData, 8);
  assert.equal(s.neverTraded, 2);
  assert.equal(s.insufficient, 2);
  // No single failure rate: the dead share is of the pools with data, and
  // the near-dead bucket is of the pools without data.
  assert.equal(s.failureRatePct, undefined);
  approx(s.confirmedDeadAmongEvaluablePct, 25, 'dead share of pools with data');
  approx(s.survivorsAmongEvaluablePct, 75, 'survivor share of pools with data');
  approx(s.insufficientSharePct, 16.67, 'insufficient share of the sample');
  assert.equal(s.nearDeadByReserve, 1);
  assert.equal(s.nearDeadByReserveUnder100, 0);
  assert.equal(s.unknownInsufficient, 0);
  assert.equal(s.verdictRefused, true); // only 8 pools with data
  assert.match(s.verdict, /Insufficient data/);
});

test('summarize: verdict refused when one group is too small (12 dead, 0 survivors)', () => {
  // 12 pools with data and 24 trades, so the old gates pass. Without a
  // per-group minimum the code calls .toFixed() on a null survivor median
  // and throws. The verdict must be refused instead, naming the short group.
  const results = Array.from({ length: 12 }, (_, i) => pool('dead', -90 - i, -95));
  const s = summarize(results);
  assert.equal(s.poolsWithData, 12);
  assert.equal(s.survivors, 0);
  assert.equal(s.dead, 12);
  assert.equal(s.medianDipNetSurvivors, null);
  assert.equal(s.verdictRefused, true);
  assert.match(s.verdict, /Insufficient data/);
  assert.match(s.verdict, /0 survivor/);
});

test('summarize: verdict refused when one group is too small (12 survivors, 0 dead)', () => {
  const results = Array.from({ length: 12 }, (_, i) => pool('survivor', 10 + i, 5));
  const s = summarize(results);
  assert.equal(s.poolsWithData, 12);
  assert.equal(s.survivors, 12);
  assert.equal(s.dead, 0);
  assert.equal(s.medianDipNetDead, null);
  assert.equal(s.verdictRefused, true);
  assert.match(s.verdict, /Insufficient data/);
  assert.match(s.verdict, /0 dead pool/);
});

test('summarize: three buckets with denominators', () => {
  // 10 pools with data (6 survivors, 4 dead) and 10 without: 3 near-dead
  // by reserve under $100, 2 more under $1,000, 1 with no reserve data,
  // 4 with reserves of $1,000 or more.
  const results = [
    pool('survivor', 10, 5),
    pool('survivor', 15, 10),
    pool('survivor', 20, 15),
    pool('survivor', 25, 20),
    pool('survivor', 30, 25),
    pool('survivor', 35, 30),
    pool('dead', -100, -99),
    pool('dead', -95, -96),
    pool('dead', -90, -92),
    pool('dead', -85, -88),
    { status: 'insufficient', reserveUsd: 50, reason: 'Only 4 minute candles.' },
    { status: 'insufficient', reserveUsd: 90, reason: 'Only 3 minute candles.' },
    { status: 'insufficient', reserveUsd: 99, reason: 'Only 5 minute candles.' },
    { status: 'insufficient', reserveUsd: 500, reason: 'Only 2 minute candles.' },
    { status: 'insufficient', reserveUsd: 999, reason: 'Only 6 minute candles.' },
    { status: 'insufficient', reserveUsd: null, reason: 'Only 1 minute candle.' },
    { status: 'insufficient', reserveUsd: 1500, reason: 'Only 7 minute candles.' },
    { status: 'insufficient', reserveUsd: 5000, reason: 'Only 8 minute candles.' },
    { status: 'insufficient', reserveUsd: 12000, reason: 'Only 9 minute candles.' },
    { status: 'insufficient', reserveUsd: 80000, reason: 'Only 10 minute candles.' },
  ];
  const s = summarize(results);
  assert.equal(s.poolsConsidered, 20);
  assert.equal(s.poolsWithData, 10);
  assert.equal(s.insufficient, 10);
  assert.equal(s.nearDeadByReserve, 5);
  assert.equal(s.nearDeadByReserveUnder100, 3);
  assert.equal(s.unknownInsufficient, 1);
  approx(s.confirmedDeadAmongEvaluablePct, 40, 'dead share of pools with data');
  approx(s.survivorsAmongEvaluablePct, 60, 'survivor share of pools with data');
  approx(s.insufficientSharePct, 50, 'insufficient share of the sample');
  assert.equal(s.verdictRefused, false);
  assert.match(s.verdict, /5 had reserves under \$1,000/);
  assert.match(s.verdict, /1 had no reserve data/);
});

test('summarize: verdict refused when the cohort made no trades', () => {
  const results = Array.from({ length: 12 }, (_, i) => pool(i < 6 ? 'survivor' : 'dead', 0, 0, { trades: 0 }));
  const s = summarize(results);
  assert.equal(s.totalTrades, 0);
  assert.equal(s.verdictRefused, true);
  assert.match(s.verdict, /Insufficient data/);
});

// ---- Fix pass 3: candle-only labelling, unknown snapshots, trades per group ----

// Candles for classifyWindow tests. Window: [0, 18000) seconds (5 hours),
// fetched at 18000. Closes are plain prices; only the close series matters.
const hour = 3600;
function winCandles(spec) {
  // spec: [[hourBucket, close], ...], one candle per entry, at the bucket start.
  return spec.map(([h, c]) => ({ t: h * hour, o: c, h: c, l: c, c, v: 1 }));
}
const FETCHED = 5 * hour;

test('classifyWindow: collapse below 90% from the window high is dead', () => {
  const candles = winCandles([[0, 100], [1, 110], [2, 105], [3, 90], [4, 9]]);
  const r = classifyWindow({ transactions: { h24: { buys: 5, sells: 5 } } }, candles, 5 * hour, FETCHED);
  assert.equal(r.status, 'dead');
  assert.match(r.statusReasons.join(' '), /Down 91\.8%/);
});

test('classifyWindow: no trading minutes in the final hour is dead', () => {
  const candles = winCandles([[0, 100], [1, 102], [2, 101], [3, 100]]);
  const r = classifyWindow({ transactions: { h24: { buys: 5, sells: 5 } } }, candles, 5 * hour, FETCHED);
  assert.equal(r.status, 'dead');
  assert.match(r.statusReasons.join(' '), /No candles in the last hour/);
});

test('classifyWindow: candles through the final hour and no collapse is a survivor', () => {
  const candles = winCandles([[0, 100], [1, 102], [2, 101], [3, 100], [4, 95]]);
  const r = classifyWindow({ transactions: { h24: { buys: 5, sells: 5 } } }, candles, 5 * hour, FETCHED);
  assert.equal(r.status, 'survivor');
  assert.equal(r.statusReasons.length, 0);
});

test('classifyWindow: no candles at all is never-traded, not dead', () => {
  const r = classifyWindow({ transactions: { h24: { buys: 0, sells: 0 } } }, [], 5 * hour, FETCHED);
  assert.equal(r.status, 'never-traded');
});

test('classifyWindow: a window running past the fetch is judged on observed data', () => {
  // Window ends at hour 6 but the fetch ran at hour 5. A candle in the
  // last observed hour (hour 4 to 5) counts, even though the window's own
  // final hour (hour 5 to 6) is unobserved.
  const candles = winCandles([[0, 100], [1, 102], [2, 101], [3, 100], [4, 95]]);
  const r = classifyWindow({ transactions: { h24: { buys: 5, sells: 5 } } }, candles, 6 * hour, 5 * hour);
  assert.equal(r.status, 'survivor');
});

test('classifyReserveSnapshot: missing reserve is unknown, not a survivor', () => {
  // Reserve null, transactions known and nonzero, price stable: no death
  // criterion is confirmed, but a required check is unavailable.
  const r = classifyReserveSnapshot({
    reserveUsd: null,
    transactions: { h24: { buys: 5, sells: 3 } },
  });
  assert.equal(r.status, 'unknown');
  assert.match(r.reasons.join(' '), /Reserve data missing/);
});

test('classifyReserveSnapshot: missing transactions are unknown even with a reported reserve', () => {
  const r = classifyReserveSnapshot({ reserveUsd: 5000, transactions: {} });
  assert.equal(r.status, 'unknown');
  assert.match(r.reasons.join(' '), /Transaction data missing/);
});

test('classifyReserveSnapshot: reported reserve under $1,000 is near-dead', () => {
  const r = classifyReserveSnapshot({
    reserveUsd: 500,
    transactions: { h24: { buys: 5, sells: 3 } },
  });
  assert.equal(r.status, 'near-dead');
});

test('classifyReserveSnapshot: reported reserve of $1,000 or more is ok', () => {
  const r = classifyReserveSnapshot({
    reserveUsd: 5000,
    transactions: { h24: { buys: 5, sells: 3 } },
  });
  assert.equal(r.status, 'ok');
});

test('summarize: pools with unknown status are counted apart, never in a median', () => {
  const results = [
    pool('survivor', 10, 5),
    pool('survivor', 20, 15),
    pool('survivor', 30, 25),
    pool('survivor', 40, 35),
    pool('survivor', 50, 45),
    pool('survivor', 60, 55),
    pool('dead', -100, -99),
    pool('dead', -95, -96),
    pool('dead', -90, -92),
    pool('dead', -85, -88),
    // An undecided pool with a good-looking return: it must not lift the
    // survivor median or count as a pool with data.
    { status: 'unknown', dip: { totalReturnPct: 999, tradeCount: 9, winRatePct: 100, maxDrawdownPct: 0, endEquity: 10990, totalFees: 0, totalSlippage: 0 }, dipGross: { totalReturnPct: 999 }, hold: { totalReturnPct: 999, maxDrawdownPct: 0 } },
  ];
  const s = summarize(results);
  assert.equal(s.poolsConsidered, 11);
  assert.equal(s.poolsWithData, 10);
  assert.equal(s.unknown, 1);
  approx(s.medianDipNetAll, 15, 'median dip, all pools (unknown excluded)');
  approx(s.medianDipNetSurvivors, 35, 'median dip, survivors only (unknown excluded)');
  assert.equal(s.totalTrades, 20);
});

test('summarize: trades per group and entered-only medians', () => {
  // Survivors dip: 10, 15, 20, 25, 30, 35 with trades 2, 2, 2, 0, 2, 2.
  // Entered survivors: 10, 15, 20, 30, 35 (median 20), 10 trades.
  // Dead dip: -100, -95, -90, -85 with trades 2, 0, 2, 2.
  // Entered dead: -100, -90, -85 (median -90), 6 trades.
  // Entered all: -100, -90, -85, 10, 15, 20, 30, 35 (median (10 + 15) / 2 = 12.5,
  // the same as the all-pools median here: the pools the rule skipped were
  // the ones near the middle of the distribution).
  const results = [
    pool('survivor', 10, 5, { trades: 2 }),
    pool('survivor', 15, 10, { trades: 2 }),
    pool('survivor', 20, 15, { trades: 2 }),
    pool('survivor', 25, 20, { trades: 0 }),
    pool('survivor', 30, 25, { trades: 2 }),
    pool('survivor', 35, 30, { trades: 2 }),
    pool('dead', -100, -99, { trades: 2 }),
    pool('dead', -95, -96, { trades: 0 }),
    pool('dead', -90, -92, { trades: 2 }),
    pool('dead', -85, -88, { trades: 2 }),
  ];
  const s = summarize(results);
  assert.deepEqual(s.tradesByGroup, { all: 16, survivors: 10, dead: 6 });
  assert.equal(s.enteredPools, 8);
  assert.equal(s.enteredSurvivors, 5);
  assert.equal(s.enteredDead, 3);
  approx(s.medianEnteredDipAll, 12.5, 'median dip, entered pools only');
  approx(s.medianEnteredDipSurvivors, 20, 'median dip, entered survivors only');
  approx(s.medianEnteredDipDead, -90, 'median dip, entered dead only');
  // The all-pools median still counts pools the rule never entered.
  approx(s.medianDipNetAll, 12.5, 'median dip, all pools with data');
});

test('summarize: breakout block and its survivors-minus-all gap', () => {
  // Survivors breakout: 40, 45, 50, 55, 60, 65 (median 52.5).
  // Dead breakout: -40, -30, -20, -10 (median -25).
  // All breakout: -40, -30, -20, -10, 40, 45, 50, 55, 60, 65 (median 42.5).
  // Gap 52.5 - 42.5 = 10.
  const withBreakout = (status, dipReturn, holdReturn, breakoutReturn) => ({
    ...pool(status, dipReturn, holdReturn, { trades: 2 }),
    breakout: {
      totalReturnPct: breakoutReturn, tradeCount: 1,
      winRatePct: 50, maxDrawdownPct: 10,
      endEquity: 1000 * (1 + breakoutReturn / 100), totalFees: 0, totalSlippage: 0,
    },
  });
  const results = [
    withBreakout('survivor', 10, 5, 40),
    withBreakout('survivor', 15, 10, 45),
    withBreakout('survivor', 20, 15, 50),
    withBreakout('survivor', 25, 20, 55),
    withBreakout('survivor', 30, 25, 60),
    withBreakout('survivor', 35, 30, 65),
    withBreakout('dead', -100, -99, -40),
    withBreakout('dead', -95, -96, -30),
    withBreakout('dead', -90, -92, -20),
    withBreakout('dead', -85, -88, -10),
  ];
  const s = summarize(results);
  assert.ok(s.breakout, 'breakout block present');
  approx(s.breakout.medianAll, 42.5, 'median breakout, all pools');
  approx(s.breakout.medianSurvivors, 52.5, 'median breakout, survivors only');
  approx(s.breakout.medianDead, -25, 'median breakout, dead only');
  approx(s.breakout.gap, 10, 'breakout gap, survivors minus all');
  assert.equal(s.breakout.totalTrades, 10);
  assert.deepEqual(s.breakout.tradesByGroup, { all: 10, survivors: 6, dead: 4 });
  approx(s.breakout.medianEnteredAll, 42.5, 'median breakout, entered pools only');
});

test('summarize: no breakout block when results carry no breakout runs', () => {
  const results = [
    pool('survivor', 10, 5),
    pool('survivor', 20, 15),
    pool('dead', -90, -95),
    pool('dead', -80, -85),
  ];
  const s = summarize(results);
  assert.equal(s.breakout, null);
});

test('summarize: verdict states the median is an observation, not a result', () => {
  const results = [
    pool('survivor', 10, 5),
    pool('survivor', 15, 10),
    pool('survivor', 20, 15),
    pool('survivor', 25, 20),
    pool('survivor', 30, 25),
    pool('survivor', 35, 30),
    pool('dead', -100, -99),
    pool('dead', -95, -96),
    pool('dead', -90, -92),
    pool('dead', -85, -88),
  ];
  const s = summarize(results);
  assert.equal(s.verdictRefused, false);
  assert.match(s.verdict, /A median on 10 pools is an observation, not a result/);
});
