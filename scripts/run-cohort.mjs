/**
 * Compute the survivorship-bias cohort from the raw fetch in demo/cohort-raw.json.
 *
 * Run: node scripts/run-cohort.mjs
 * Writes: public/cohort-data.json (bundled with the site so the lab works
 * without an API key) and prints the summary numbers.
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
 * - Status is judged at the end of the window: dead when reserve is under
 *   $1,000, or the last close is down 90% or more from the highest CLOSE in
 *   the window (robust high, not a stray tick), or the pool had no trades.
 *   A missing reserve or missing transaction data is unknown, never $0:
 *   it cannot trigger the dead rule and it is not counted near-dead.
 * - Honeypot suspicion (many buyers, almost no sellers) is flagged separately.
 * - Pools without enough price data are reported in three buckets with
 *   denominators (near-dead by reserve, reserve $1,000 or more, reserve
 *   not reported), not folded into a single failure rate.
 * - The verdict is refused when fewer than 10 pools have data, when either
 *   group (survivors or dead) has fewer than 3 pools, or when the cohort
 *   made zero trades in total.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { runBacktest, DEFAULTS, MIN_CANDLES_FOR_VERDICT, summarizeCohort } from '../public/backtest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WINDOW_SECONDS = 5 * 3600;
const MIN_CANDLES = 30;
const INTERVAL_SECONDS = { minute: 60, hour: 3600, day: 86400 };

function classify(pool, candles) {
  const tx24 = pool.transactions?.h24 || {};
  const buysKnown = tx24.buys !== undefined && tx24.buys !== null;
  const sellsKnown = tx24.sells !== undefined && tx24.sells !== null;
  const buys = buysKnown ? Number(tx24.buys) : null;
  const sells = sellsKnown ? Number(tx24.sells) : null;
  const buyers = tx24.buyers ?? 0;
  const sellers = tx24.sellers ?? 0;
  // A missing reserve is unknown, never $0: it must not trigger the
  // under-$1,000 leg and must not be counted toward the near-dead bucket.
  const reserveKnown = pool.reserveUsd !== undefined && pool.reserveUsd !== null && pool.reserveUsd !== '';
  const reserve = reserveKnown ? Number(pool.reserveUsd) : null;
  const closes = candles.map((c) => c.c);
  const robustHigh = Math.max(...closes);
  const lastClose = closes[closes.length - 1];
  const reasons = [];
  if (reserveKnown && reserve < 1000) reasons.push(`Reserve $${reserve.toFixed(0)}, under $1,000.`);
  if (robustHigh > 0 && lastClose <= robustHigh * 0.1) {
    reasons.push(`Down ${((1 - lastClose / robustHigh) * 100).toFixed(1)}% from its highest close in the window.`);
  }
  // Only a reported zero counts as no trades. Missing transaction data
  // never reaches this function (main() labels it insufficient first),
  // but the guard stays so a missing count can never read as a death.
  if (buysKnown && sellsKnown && buys + sells === 0) reasons.push('No trades recorded.');
  const honeypotSuspect = buyers >= 20 && sellers <= buyers * 0.05;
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
    };

    if (pool.ohlcvError) {
      return { ...base, status: 'insufficient', reason: `OHLCV fetch failed: ${pool.ohlcvError}` };
    }
    const tx24 = pool.transactions?.h24 || {};
    const buysKnown = tx24.buys !== undefined && tx24.buys !== null;
    const sellsKnown = tx24.sells !== undefined && tx24.sells !== null;
    if (!buysKnown || !sellsKnown) {
      // Transaction data missing is insufficient data, not proof the pool
      // never traded. Only a reported zero counts as never traded.
      return { ...base, candles: [], status: 'insufficient', reason: 'Transaction data missing: cannot tell whether the pool traded.' };
    }
    if ((tx24.buys ?? 0) + (tx24.sells ?? 0) === 0) {
      // No price series to backtest, so the candles are dropped from the
      // bundled file to keep it small; the pool stays listed with its reason.
      return { ...base, candles: [], status: 'never-traded', reason: 'Never traded: no buys or sells recorded.' };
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
    if (dip.error || hold.error || dipGross.error) {
      return { ...base, status: 'insufficient', reason: dip.error || hold.error || dipGross.error };
    }
    const cls = classify(pool, candles);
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
    };
  });

  const summary = summarizeCohort(results);
  const out = {
    fetchedAt: raw.fetchedAt,
    windowStart: raw.windowStart,
    windowEnd: raw.windowEnd,
    observationWindow: 'Each pool’s first 5 hours after creation, minute candles. Same age window for every pool.',
    method: `${raw.method} A pool needed 30 or more minute candles in its first 5 hours to qualify, so only the most active pools were backtested; that is itself a selection effect. CoinGecko omits minutes with no trades, so few candles means few trading minutes; this does not prove the pools did not trade.`,
    limitations: 'Only the most active pools had enough price history to backtest. Pools without enough price data are reported in three buckets (near-dead by reserve under $1,000, reserve $1,000 or more, reserve not reported) instead of a single failure rate.',
    sampleNote: raw.inWindowTotal && raw.inWindowTotal > raw.inWindowFound
      ? `Systematic sample of ${raw.sampled} traded pools from ${raw.inWindowFound} traded pools found in the window (of ${raw.inWindowTotal} pools created in the window; the rest never traded).`
      : `Systematic sample of ${raw.sampled} pools from ${raw.inWindowFound} pools created in the window. Every pool in the window had at least one trade recorded.`,
    inWindowTotal: raw.inWindowTotal ?? raw.inWindowFound,
    inWindowTraded: raw.inWindowFound,
    strategy: 'Buy the Dip (dip 5%, take profit 10%, max hold 48 candles)',
    baseline: 'Buy and Hold on the same candles',
    feeRate: DEFAULTS.feeRate,
    slippageRate: DEFAULTS.slippageRate,
    minCandles: MIN_CANDLES,
    minCandlesForVerdict: MIN_CANDLES_FOR_VERDICT,
    summary,
    pools: results,
  };
  writeFileSync(join(root, 'public', 'cohort-data.json'), JSON.stringify(out));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`Wrote public/cohort-data.json (${results.length} pools)`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
