/**
 * Unit tests for the cohort summary (Survivorship Bias Lab).
 * Run: node --test tests/cohort.test.mjs
 *
 * summarizeCohort() is pure: it takes per-pool results and returns the cohort
 * statistics. The numbers below are hand-computed from the fixtures.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCohort as summarize, median } from '../public/backtest.mjs';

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
