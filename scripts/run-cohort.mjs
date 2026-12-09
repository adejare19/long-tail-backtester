/**
 * Compute the survivorship-bias cohort from the raw fetch in demo/cohort-raw.json.
 *
 * Run: node scripts/run-cohort.mjs
 * Writes: public/cohort-data.json (bundled with the site so the lab works
 * without an API key) and demo/cohort-seed.json (the small committed check),
 * and prints the summary numbers.
 *
 * Design (matched windows, no look-ahead):
 * - Cohort: pools created in one window (2026-12-08 20:00-21:00 UTC), sampled
 *   systematically from the new-pools feed, traded pools only (at least one
 *   buy or sell recorded). No survival filter beyond that: the stillborn
 *   pools are counted in the headline numbers, not dropped silently.
 * - Observation window: each pool's first 5 hours after creation, minute
 *   candles. Same age window for every pool. The window starts at the
 *   candle that contains the creation time.
 * - A pool needs at least 30 minute candles in its first 5 hours, otherwise
 *   it is labelled insufficient data and shown as such, never silently dropped.
 * - The five-hour label is candle-only and time-consistent. A pool is dead
 *   when its last close is down 90% or more from the highest CLOSE in the
 *   window (robust high, not a stray tick), or when it has no candles in
 *   the last hour of the window (no trading minutes recorded in the final
 *   hour). Both legs use only the window's own candles, so the label is
 *   as-of the end of hour five. The reserve and the trailing-24h
 *   transaction counts are fetch-time snapshots, taken hours after the
 *   window: they are kept as separate later-snapshot fields with a
 *   snapshotAt timestamp and each pool's age at snapshot, and they are
 *   never mixed into the five-hour label. The traded-only sample filter
 *   was also applied at fetch time, on the same trailing-24h counts.
 * - A missing reserve or missing transaction data is unknown, never $0:
 *   it cannot trigger a death rule and it is not counted near-dead. A pool
 *   whose label needs a check that is unavailable is unknown, not a survivor.
 * - Honeypot suspicion (many buyers, almost no sellers) is flagged separately,
 *   from fetch-time buyer/seller counts, and only when both counts are known.
 * - Pools without enough price data are reported in three buckets with
 *   denominators (near-dead by reserve at fetch time, reserve $1,000 or
 *   more at fetch time, reserve not reported), not folded into a single
 *   failure rate.
 * - The survival curve classifies all 1,200 pools: a pool is alive in an
 *   hour when it has at least one trading minute in that hour of its life,
 *   counting the creation minute. It needs no 30-candle threshold.
 * - The verdict is refused when fewer than 10 pools have data, when either
 *   group (survivors or dead) has fewer than 3 pools, or when the cohort
 *   made zero trades in total. A median on this few pools is an observation,
 *   not a result, and the verdict says so.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import {
  runBacktest, DEFAULTS, MIN_CANDLES_FOR_VERDICT, summarizeCohort,
  classifyReserveSnapshot,
} from '../public/backtest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WINDOW_SECONDS = 5 * 3600;
const MIN_CANDLES = 30;
const INTERVAL_SECONDS = { minute: 60, hour: 3600, day: 86400 };

/**
 * Label one pool for its first five hours, from the window's own candles
 * only. Dead when the last close is down 90% or more from the highest close
 * in the window, or when no trading minute was recorded in the final hour.
 * Survivor otherwise. No reserve, no transaction counts, no price outside
 * the window: the label is as-of the end of hour five and nothing later
 * can change it. Pools whose window runs past the fetch time are judged
 * on the last hour of observed data (up to the fetch time), so a trade
 * that could only have happened after the fetch never counts against them.
 * Returns { status, statusReasons, honeypotSuspect, robustHigh }.
 */
export function classifyWindow(pool, candles, end, fetchedAtSec) {
  if (candles.length === 0) {
    return {
      status: 'never-traded',
      statusReasons: ['No candles in the first 5 hours: no trading minutes recorded in the window.'],
      honeypotSuspect: false,
      robustHigh: 0,
    };
  }
  const closes = candles.map((c) => c.c);
  const robustHigh = closes.length > 0 ? Math.max(...closes) : 0;
  const lastClose = closes.length > 0 ? closes[closes.length - 1] : null;
  const reasons = [];
  if (robustHigh > 0 && lastClose !== null && lastClose <= robustHigh * 0.1) {
    reasons.push(`Down ${((1 - lastClose / robustHigh) * 100).toFixed(1)}% from its highest close in the window.`);
  }
  // The final hour is the last hour of the window, or of the observed data
  // when the window runs past the fetch time.
  const effectiveEnd = Math.min(end, fetchedAtSec);
  const lastHourStart = effectiveEnd - 3600;
  if (!candles.some((c) => c.t >= lastHourStart && c.t < effectiveEnd)) {
    reasons.push('No candles in the last hour of the window: no trading minutes recorded in the final hour.');
  }
  // Honeypot suspicion needs both counts reported at fetch time. A missing
  // sellers count is not zero sellers: it cannot prove nobody got out.
  const tx24 = pool.transactions?.h24 || {};
  const buyersKnown = tx24.buyers !== undefined && tx24.buyers !== null;
  const sellersKnown = tx24.sellers !== undefined && tx24.sellers !== null;
  const buyers = buyersKnown ? Number(tx24.buyers) : null;
  const sellers = sellersKnown ? Number(tx24.sellers) : null;
  const honeypotSuspect = buyers !== null && sellers !== null && buyers >= 20 && sellers <= buyers * 0.05;
  return {
    status: reasons.length > 0 ? 'dead' : 'survivor',
    statusReasons: reasons,
    honeypotSuspect,
    robustHigh,
  };
}

function main() {
  const raw = JSON.parse(readFileSync(join(root, 'demo', 'cohort-raw.json'), 'utf8'));
  const createdAt = (p) => new Date(p.createdAt).getTime() / 1000;
  const fetchedAtSec = new Date(raw.fetchedAt).getTime() / 1000;
  const interval = INTERVAL_SECONDS[raw.timeframe] || 60;

  const results = raw.pools.map((pool) => {
    const start = createdAt(pool);
    // The window starts at the candle that contains the creation time:
    // an hour candle is stamped at the hour start, a minute candle at the
    // minute start, both before the pool's creation timestamp.
    const windowStart = start - (start % interval);
    const end = windowStart + WINDOW_SECONDS;
    const candles = (pool.ohlcv || [])
      .map((c) => ({ t: c[0], o: c[1], h: c[2], l: c[3], c: c[4], v: c[5] }))
      .filter((c) => c.t >= windowStart && c.t < end)
      .sort((a, b) => a.t - b.t);

    // Survival curve input: alive in an hour means at least one trading
    // minute in that hour of the pool's life, counting the creation minute.
    const aliveHours = [1, 2, 3, 4, 5].map((h) => {
      const lo = windowStart + (h - 1) * 3600;
      const hi = windowStart + h * 3600;
      return candles.some((c) => c.t >= lo && c.t < hi) ? 1 : 0;
    });

    // Later-snapshot fields: reserve and trailing-24h counts as reported
    // at fetch time, hours after the window. They are labelled as such
    // everywhere they appear and never feed the five-hour label.
    const snapshot = classifyReserveSnapshot({ reserveUsd: pool.reserveUsd, transactions: pool.transactions });
    const tx24 = pool.transactions?.h24 || {};
    const base = {
      address: pool.address,
      name: pool.name,
      dex: pool.dex,
      createdAt: pool.createdAt,
      // Keep a missing reserve as null, never 0: a missing reserve is
      // unknown, and the summary buckets rely on telling the two apart.
      reserveUsd: pool.reserveUsd === undefined || pool.reserveUsd === null || pool.reserveUsd === '' ? null : Number(pool.reserveUsd),
      priceUsd: pool.priceUsd === undefined || pool.priceUsd === null || pool.priceUsd === '' ? null : Number(pool.priceUsd),
      baseToken: pool.baseToken || '',
      candles,
      aliveHours,
      snapshotAt: raw.fetchedAt,
      ageAtSnapshotHours: Number(((fetchedAtSec - start) / 3600).toFixed(2)),
      snapshotStatus: snapshot.status,
      snapshotBuys24: tx24.buys ?? null,
      snapshotSells24: tx24.sells ?? null,
    };

    if (pool.ohlcvError) {
      return { ...base, candles: [], status: 'insufficient', reason: `OHLCV fetch failed: ${pool.ohlcvError}` };
    }
    if (candles.length === 0) {
      // No trading minutes recorded inside the window at all. Judged from
      // the candles, not from fetch-time transaction counts: a pool whose
      // first trade came after its window still counts as never traded here.
      return { ...base, candles: [], status: 'never-traded', reason: 'Never traded in the window: no candles in the first 5 hours.' };
    }
    if (candles.length < MIN_CANDLES) {
      return { ...base, candles: [], status: 'insufficient', reason: `Only ${candles.length} minute candles in the first 5 hours (need ${MIN_CANDLES}).` };
    }

    const opts = {
      capital: DEFAULTS.capital,
      feeRate: DEFAULTS.feeRate,
      slippageRate: DEFAULTS.slippageRate,
      strategy: 'dip',
    };
    const dip = runBacktest(candles, opts);
    const hold = runBacktest(candles, { ...opts, strategy: 'hold' });
    const dipGross = runBacktest(candles, { ...opts, feeRate: 0, slippageRate: 0 });
    const breakout = runBacktest(candles, { ...opts, strategy: 'breakout' });
    const breakoutGross = runBacktest(candles, { ...opts, strategy: 'breakout', feeRate: 0, slippageRate: 0 });
    if (dip.error || hold.error || dipGross.error || breakout.error || breakoutGross.error) {
      return { ...base, status: 'insufficient', reason: dip.error || hold.error || dipGross.error || breakout.error || breakoutGross.error };
    }
    const cls = classifyWindow(pool, candles, end, fetchedAtSec);
    return {
      ...base,
      status: cls.status,
      statusReasons: cls.statusReasons,
      honeypotSuspect: cls.honeypotSuspect,
      dip: {
        totalReturnPct: dip.totalReturnPct,
        tradeCount: dip.tradeCount,
        winRatePct: dip.winRatePct,
        maxDrawdownPct: dip.maxDrawdownPct,
        endEquity: dip.endEquity,
        totalFees: dip.totalFees,
        totalSlippage: dip.totalSlippage,
      },
      dipGross: { totalReturnPct: dipGross.totalReturnPct },
      hold: { totalReturnPct: hold.totalReturnPct, maxDrawdownPct: hold.maxDrawdownPct },
      breakout: {
        totalReturnPct: breakout.totalReturnPct,
        tradeCount: breakout.tradeCount,
        winRatePct: breakout.winRatePct,
        maxDrawdownPct: breakout.maxDrawdownPct,
        endEquity: breakout.endEquity,
        totalFees: breakout.totalFees,
        totalSlippage: breakout.totalSlippage,
      },
      breakoutGross: { totalReturnPct: breakoutGross.totalReturnPct },
    };
  });

  const summary = summarizeCohort(results);
  const survivalCurve = {
    hours: [1, 2, 3, 4, 5],
    alive: [1, 2, 3, 4, 5].map((h) => results.reduce((s, r) => s + (r.aliveHours[h - 1] || 0), 0)),
    of: results.length,
    note: 'Alive in an hour means at least one trading minute in that hour of the pool’s life, counting the creation minute. No 30-candle threshold: every pool in the cohort is classified.',
  };
  survivalCurve.alivePct = survivalCurve.alive.map((n) => Number(((n / survivalCurve.of) * 100).toFixed(1)));
  const windowsPastFetch = results.filter((r) => {
    const start = new Date(r.createdAt).getTime() / 1000;
    const windowStart = start - (start % interval);
    return windowStart + WINDOW_SECONDS > fetchedAtSec;
  }).length;

  const out = {
    fetchedAt: raw.fetchedAt,
    windowStart: raw.windowStart,
    windowEnd: raw.windowEnd,
    observationWindow: 'Each pool’s first 5 hours after creation, minute candles. Same age window for every pool.',
    method: `${raw.method} A pool needed 30 or more minute candles in its first 5 hours to qualify, so only the most active pools were backtested; that is itself a selection effect. CoinGecko omits minutes with no trades, so few candles means few trading minutes; this does not prove the pools did not trade. The five-hour label uses only the window’s own candles (price collapse, or no trading minutes in the final hour). Reserve and trailing-24h counts are fetch-time snapshots, taken about 5 to 6 hours after each pool was created, and the traded-only sample filter was applied at fetch time on the same trailing-24h counts.`,
    limitations: `Only the most active pools had enough price history to backtest. Pools without enough price data are reported in three buckets (near-dead by reserve at fetch time under $1,000, reserve $1,000 or more at fetch time, reserve not reported) instead of a single failure rate. ${windowsPastFetch} pools were created late enough that their five-hour window runs past the fetch time, so the final minutes of their windows are unobserved.`,
    sampleNote: raw.inWindowTotal && raw.inWindowTotal > raw.inWindowFound
      ? `Systematic sample of ${raw.sampled} traded pools from ${raw.inWindowFound} traded pools found in the window (of ${raw.inWindowTotal} pools created in the window; the rest never traded). The traded-only filter was applied at fetch time on trailing-24h counts.`
      : `Systematic sample of ${raw.sampled} pools from ${raw.inWindowFound} pools created in the window. Every pool in the cohort had at least one trade in the trailing 24 hours at fetch time.`,
    inWindowTotal: raw.inWindowTotal ?? raw.inWindowFound,
    inWindowTraded: raw.inWindowFound,
    strategy: 'Buy the Dip (dip 5%, take profit 10%, max hold 48 candles)',
    strategy2: 'Momentum Breakout (lookback 20 candles, stop loss 5%)',
    baseline: 'Buy and Hold on the same candles',
    feeRate: DEFAULTS.feeRate,
    slippageRate: DEFAULTS.slippageRate,
    minCandles: MIN_CANDLES,
    minCandlesForVerdict: MIN_CANDLES_FOR_VERDICT,
    survivalCurve,
    summary,
    pools: results,
  };
  writeFileSync(join(root, 'public', 'cohort-data.json'), JSON.stringify(out));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`Wrote public/cohort-data.json (${results.length} pools)`);

  // Small committed check so a judge can verify the counts without the
  // 2.86 MB raw fetch. Same numbers as the bundled file, rounded.
  const round1 = (v) => (v === null || v === undefined ? null : Number(v.toFixed(1)));
  const seed = {
    what: 'Seed file for verifying the Long Tail cohort lab without the 2.86 MB raw fetch. It carries the window, the method, the bucket counts with denominators, the survival curve, and every backtested pool. Rebuild the full file with: COINGECKO_API_KEY=<your CoinGecko Pro key> python3 scripts/build-cohort-data.py --window-start 2026-12-08T20:00:00Z --window-end 2026-12-08T21:00:00Z --timeframe minute --target 1200 --traded-only && node scripts/run-cohort.mjs',
    windowStart: raw.windowStart,
    windowEnd: raw.windowEnd,
    fetchedAt: raw.fetchedAt,
    timeframe: raw.timeframe,
    observationWindow: out.observationWindow,
    method: out.method,
    limitations: out.limitations,
    sampled: raw.sampled,
    inWindowFound: raw.inWindowFound,
    inWindowTotal: raw.inWindowTotal ?? raw.inWindowFound,
    strategy: out.strategy,
    strategy2: out.strategy2,
    feeRate: DEFAULTS.feeRate,
    slippageRate: DEFAULTS.slippageRate,
    minCandles: MIN_CANDLES,
    survivalCurve,
    buckets: {
      backtested: summary.poolsWithData,
      confirmedDeadAmongBacktested: summary.dead,
      confirmedDeadAmongBacktestedPct: round1(summary.confirmedDeadAmongEvaluablePct),
      survivorsAmongBacktested: summary.survivors,
      survivorsAmongBacktestedPct: round1(summary.survivorsAmongEvaluablePct),
      insufficient: summary.insufficient,
      insufficientSharePct: round1(summary.insufficientSharePct),
      nearDeadByReserveUnder1000AtFetchTime: summary.nearDeadByReserve,
      nearDeadByReserveUnder100AtFetchTime: summary.nearDeadByReserveUnder100,
      unknownInsufficientNoReserveData: summary.unknownInsufficient,
      neverTraded: summary.neverTraded,
      catastrophicLosses: summary.catastrophicLosses,
      totalTrades: summary.totalTrades,
      tradesByGroup: summary.tradesByGroup,
      enteredPools: summary.enteredPools,
      medianDipNetAll: round1(summary.medianDipNetAll),
      medianDipNetSurvivors: round1(summary.medianDipNetSurvivors),
      medianDipNetDead: round1(summary.medianDipNetDead),
      medianDipNetGap: round1(summary.medianDipNetGap),
      medianEnteredDipAll: round1(summary.medianEnteredDipAll),
      medianEnteredDipSurvivors: round1(summary.medianEnteredDipSurvivors),
      medianEnteredDipDead: round1(summary.medianEnteredDipDead),
      medianBreakoutNetAll: summary.breakout ? round1(summary.breakout.medianAll) : null,
      medianBreakoutNetSurvivors: summary.breakout ? round1(summary.breakout.medianSurvivors) : null,
      medianBreakoutNetDead: summary.breakout ? round1(summary.breakout.medianDead) : null,
      breakoutGap: summary.breakout ? round1(summary.breakout.gap) : null,
      breakoutTotalTrades: summary.breakout ? summary.breakout.totalTrades : null,
      breakoutTradesByGroup: summary.breakout ? summary.breakout.tradesByGroup : null,
      medianHoldNetAll: round1(summary.medianHoldNetAll),
      medianDrawdownPct: round1(summary.medianDrawdownPct),
    },
    evaluablePools: results
      .filter((r) => r.status === 'survivor' || r.status === 'dead')
      .map((r) => ({
        address: r.address,
        name: r.name,
        dex: r.dex,
        status: r.status,
        statusReasons: r.statusReasons || [],
        dipReturnPct: round1(r.dip.totalReturnPct),
        holdReturnPct: round1(r.hold.totalReturnPct),
        tradeCount: r.dip.tradeCount,
        maxDrawdownPct: round1(r.dip.maxDrawdownPct),
        breakoutReturnPct: round1(r.breakout.totalReturnPct),
        breakoutTradeCount: r.breakout.tradeCount,
        snapshotStatus: r.snapshotStatus,
      })),
  };
  writeFileSync(join(root, 'demo', 'cohort-seed.json'), JSON.stringify(seed, null, 2));
  console.log(`Wrote demo/cohort-seed.json (${seed.evaluablePools.length} backtested pools)`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
