/**
 * Long Tail backtest engine.
 *
 * Pure functions, no dependencies, no network. Works in the browser
 * (loaded as an ES module) and in Node (imported by the unit tests).
 *
 * Candles: [{ t, o, h, l, c, v }] sorted ASCENDING by time.
 * Prices are the base token price in USD as returned by CoinGecko onchain OHLCV.
 *
 * Execution model (no look-ahead bias):
 * - Signals are computed on a candle's close.
 * - Trades execute at the NEXT candle's open.
 * - The final exit, if still holding, executes at the last candle's close.
 * - Buy fill = open * (1 + slippage). Sell fill = open * (1 - slippage).
 * - Fee is charged on the notional of every fill (taker fee, default 1.25%).
 * - Buy: fee taken from cash first, the rest buys shares.
 *   Sell: fee taken from gross proceeds.
 * - One position at a time, all-in. No leverage, no shorting.
 * - Candles are sorted by time and duplicate timestamps are dropped before
 *   the run; candles with unusable prices are dropped too. The result
 *   reports how many were dropped.
 *
 * Strategies:
 * - hold: buy at the open of the first candle, sell at the close of the last.
 * - dip: buy when the close falls dipPct below the highest close seen since
 *   the last exit (or since the start). The reference high resets to the
 *   close of the candle in which an exit executes, so the rule cannot buy
 *   again immediately after a losing exit. Sell when the close reaches
 *   takeProfitPct above the entry price, or after maxHold candles.
 * - breakout: buy when the close breaks above the highest close of the
 *   previous `lookback` candles. Sell when the close breaks below the lowest
 *   close of the previous `lookback` candles, or falls stopLossPct below
 *   the entry price.
 */

export const STRATEGIES = {
  hold: {
    id: 'hold',
    name: 'Buy and Hold',
    description: 'Buy at the first open, sell at the last close. The baseline every other rule is measured against.',
    params: [],
  },
  dip: {
    id: 'dip',
    name: 'Buy the Dip',
    description: 'Buy when the price falls a set percentage below its recent high. The high resets after every exit, so the rule cannot rebuy straight after a losing exit. Sell on a set recovery or after a maximum hold.',
    params: [
      { key: 'dipPct', label: 'Dip below recent high (%)', def: 5, min: 1, max: 50, step: 0.5 },
      { key: 'takeProfitPct', label: 'Take profit (%)', def: 10, min: 1, max: 100, step: 1 },
      { key: 'maxHold', label: 'Maximum hold (candles)', def: 48, min: 1, max: 500, step: 1 },
    ],
  },
  breakout: {
    id: 'breakout',
    name: 'Momentum Breakout',
    description: 'Buy when the close breaks above the highest close of the lookback window. Sell on a breakdown below the window low or a stop loss.',
    params: [
      { key: 'lookback', label: 'Lookback (candles)', def: 20, min: 2, max: 100, step: 1 },
      { key: 'stopLossPct', label: 'Stop loss (%)', def: 5, min: 1, max: 50, step: 0.5 },
    ],
  },
};

export const DEFAULTS = {
  capital: 1000,
  // 1.25% taker fee: the verified PumpSwap fee for a freshly graduated pool
  // (pump.fun fee page, Nov 2026), falling to 0.30% as market cap grows.
  // Long-tail pools are mostly fresh graduates, so the top of the ladder is
  // the honest default. It is an assumption: Raydium charges 0.25% and
  // non-canonical PumpSwap pools 0.30%. Adjust per DEX in the app.
  feeRate: 0.0125,
  // 1.0% slippage: a flat rate cannot capture price impact in thin pools,
  // so the default is deliberately high for long-tail markets. The app warns
  // when an order is large relative to the pool reserve.
  slippageRate: 0.01,
};

// Minimum candles for a result to support a verdict. Below this the result
// is still computed, but it carries a small-sample warning.
export const MIN_CANDLES_FOR_VERDICT = 30;

/**
 * Run one backtest.
 * @param {Array} candles - ascending [{t,o,h,l,c,v}]
 * @param {Object} options - { strategy, capital, feeRate, slippageRate, ...strategyParams }
 * @returns {Object} result with trades, equity curve and metrics.
 */
export function runBacktest(candles, options = {}) {
  const strategy = options.strategy || 'hold';
  const capital = Number(options.capital ?? DEFAULTS.capital);
  const feeRate = Number(options.feeRate ?? DEFAULTS.feeRate);
  const slippageRate = Number(options.slippageRate ?? DEFAULTS.slippageRate);

  if (!Array.isArray(candles) || candles.length < 2) {
    return { error: 'Need at least 2 candles to backtest.' };
  }
  if (!(capital > 0)) return { error: 'Starting capital must be above zero.' };
  if (feeRate < 0 || feeRate >= 1) return { error: 'Fee rate must be between 0 and 1.' };
  if (slippageRate < 0 || slippageRate >= 1) return { error: 'Slippage must be between 0 and 1.' };

  // Sort by time, drop duplicate timestamps, drop candles with unusable
  // closes (zero, negative, non-numeric). The counts are reported so a
  // caller can see data was thrown away.
  const sorted = [...candles].sort((a, b) => a.t - b.t);
  const deduped = [];
  const seenTimes = new Set();
  let droppedDuplicates = 0;
  for (const k of sorted) {
    if (seenTimes.has(k.t)) { droppedDuplicates += 1; continue; }
    seenTimes.add(k.t);
    deduped.push(k);
  }
  const clean = deduped.filter((k) => Number.isFinite(k.c) && k.c > 0 && Number.isFinite(k.o) && k.o > 0);
  const droppedBadPrices = deduped.length - clean.length;
  const droppedCandles = droppedDuplicates + droppedBadPrices;
  if (clean.length < 2) return { error: 'Not enough usable candles (prices must be positive numbers).' };

  const def = STRATEGIES[strategy];
  if (!def) return { error: `Unknown strategy: ${strategy}` };

  const warnings = [];
  if (droppedCandles > 0) {
    warnings.push(`Dropped ${droppedCandles} candle${droppedCandles === 1 ? '' : 's'} (${droppedBadPrices} bad price${droppedBadPrices === 1 ? '' : 's'}, ${droppedDuplicates} duplicate timestamp${droppedDuplicates === 1 ? '' : 's'}).`);
  }
  if (clean.length < MIN_CANDLES_FOR_VERDICT) {
    warnings.push(`Small sample: only ${clean.length} candles. A result on this few candles cannot support a verdict.`);
  }

  const params = {};
  for (const p of def.params) params[p.key] = Number(options[p.key] ?? p.def);

  let cash = capital;
  let shares = 0;
  let entry = null; // { price, cashBefore, time, index }
  let barsHeld = 0;
  const trades = [];
  const equityCurve = [];
  let totalFees = 0;
  let totalSlippage = 0;
  let peak = capital;
  let maxDrawdown = 0;

  const markEquity = (price) => (shares > 0 ? shares * price : cash);

  const buy = (execIndex, rawPrice, time) => {
    const fill = rawPrice * (1 + slippageRate);
    const fee = cash * feeRate;
    const investable = cash - fee;
    const bought = investable / fill;
    totalFees += fee;
    totalSlippage += bought * (fill - rawPrice);
    entry = { price: fill, cashBefore: cash, time, index: execIndex };
    shares = bought;
    cash = 0;
    barsHeld = 0;
  };

  const sell = (execIndex, rawPrice, time) => {
    const fill = rawPrice * (1 - slippageRate);
    const gross = shares * fill;
    const fee = gross * feeRate;
    const proceeds = gross - fee;
    totalFees += fee;
    totalSlippage += shares * (rawPrice - fill);
    const pnl = proceeds - entry.cashBefore;
    trades.push({
      entryTime: entry.time,
      entryPrice: entry.price,
      exitTime: time,
      exitPrice: fill,
      pnl,
      pnlPct: (pnl / entry.cashBefore) * 100,
      barsHeld,
    });
    cash = proceeds;
    shares = 0;
    entry = null;
    barsHeld = 0;
  };

  if (strategy === 'hold') {
    buy(0, clean[0].o, clean[0].t);
    for (let i = 0; i < clean.length; i++) {
      const eq = markEquity(clean[i].c);
      equityCurve.push({ t: clean[i].t, equity: eq });
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDrawdown) maxDrawdown = dd;
      // Count candles held, mirroring the signal branch: the exit candle
      // itself is not counted.
      if (i < clean.length - 1) barsHeld += 1;
    }
    sell(clean.length - 1, clean[clean.length - 1].c, clean[clean.length - 1].t);
    // The final equity point must reflect the exit costs, not the marked close.
    equityCurve[equityCurve.length - 1].equity = cash;
    // Drawdown must include the exit costs too: if the exit leaves less cash
    // than the marked close, the true drawdown is larger.
    if (cash < peak) {
      const exitDd = ((peak - cash) / peak) * 100;
      if (exitDd > maxDrawdown) maxDrawdown = exitDd;
    }
  } else {
    // Signal-driven strategies. A pending signal from candle i executes at the open of candle i+1.
    let pending = null; // 'buy' | 'sell'
    let highestClose = clean[0].c;
    const closes = clean.map((k) => k.c);

    for (let i = 0; i < clean.length; i++) {
      // Execute any pending signal at this candle's open.
      if (pending === 'buy' && shares === 0) buy(i, clean[i].o, clean[i].t);
      else if (pending === 'sell' && shares > 0) {
        sell(i, clean[i].o, clean[i].t);
        // Reset the dip reference high to this candle's close. Without
        // this, the old high survives the exit and the rule can buy again
        // at once while the price is still below it.
        highestClose = clean[i].c;
      }
      pending = null;

      // Mark equity at this candle's close.
      const eq = markEquity(clean[i].c);
      equityCurve.push({ t: clean[i].t, equity: eq });
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDrawdown) maxDrawdown = dd;

      if (i === clean.length - 1) break; // no signal on the last candle; exit below

      if (shares > 0) barsHeld += 1;

      // Compute the signal for the next candle.
      if (strategy === 'dip') {
        if (shares === 0) {
          if (clean[i].c > highestClose) highestClose = clean[i].c;
          if (clean[i].c <= highestClose * (1 - params.dipPct / 100)) {
            pending = 'buy';
            highestClose = clean[i].c; // reset the reference after a buy signal
          }
        } else {
          const target = entry.price * (1 + params.takeProfitPct / 100);
          if (clean[i].c >= target || barsHeld >= params.maxHold) pending = 'sell';
        }
      } else if (strategy === 'breakout') {
        const n = params.lookback;
        if (i >= n) {
          const window = closes.slice(i - n, i);
          const hi = Math.max(...window);
          const lo = Math.min(...window);
          if (shares === 0) {
            if (clean[i].c > hi) pending = 'buy';
          } else {
            const stop = entry.price * (1 - params.stopLossPct / 100);
            if (clean[i].c < lo || clean[i].c <= stop) pending = 'sell';
          }
        }
      }
    }

    // Forced exit at the last close if still holding.
    if (shares > 0) {
      sell(clean.length - 1, clean[clean.length - 1].c, clean[clean.length - 1].t);
      // The final equity point should reflect the exit, not the marked close.
      equityCurve[equityCurve.length - 1].equity = cash;
      // Drawdown must include the exit costs too.
      if (cash < peak) {
        const exitDd = ((peak - cash) / peak) * 100;
        if (exitDd > maxDrawdown) maxDrawdown = exitDd;
      }
    }
  }

  const endEquity = cash;
  const wins = trades.filter((t) => t.pnl > 0).length;
  const totalReturnPct = ((endEquity - capital) / capital) * 100;

  return {
    strategy,
    params,
    capital,
    feeRate,
    slippageRate,
    candles: clean.length,
    droppedCandles,
    warnings,
    startTime: clean[0].t,
    endTime: clean[clean.length - 1].t,
    startEquity: capital,
    endEquity,
    totalReturnPct,
    maxDrawdownPct: maxDrawdown,
    trades,
    tradeCount: trades.length,
    wins,
    winRatePct: trades.length > 0 ? (wins / trades.length) * 100 : 0,
    totalFees,
    totalSlippage,
    equityCurve,
  };
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

const MIN_POOLS_FOR_VERDICT = 10;
// A survivor-versus-dead comparison needs a minimum in each group, not
// just in total. A cohort of 12 dead pools and no survivors has plenty of
// pools but nothing to compare against, and the survivor median is null.
const MIN_GROUP_FOR_VERDICT = 3;

/**
 * Per-rule cohort statistics for one rule result field (for example 'dip'
 * or 'breakout'). Medians are over the pools with data; the gap is the
 * survivors-only median minus the all-pools median. Trades per group and
 * entered-only medians are reported alongside, because a rule that rarely
 * fires can look flat on the all-pools median while its entered trades
 * tell a different story. A median over entered pools only is labelled
 * as such: pools the rule never entered are not evidence for it.
 */
function ruleStats(withData, survivors, dead, ruleKey) {
  const val = (r) => r[ruleKey]?.totalReturnPct;
  const trades = (r) => r[ruleKey]?.tradeCount ?? 0;
  const medianAll = median(withData.map(val));
  const medianSurvivors = median(survivors.map(val));
  const medianDead = median(dead.map(val));
  const enteredAll = withData.filter((r) => trades(r) > 0);
  const enteredSurvivors = survivors.filter((r) => trades(r) > 0);
  const enteredDead = dead.filter((r) => trades(r) > 0);
  return {
    medianAll,
    medianSurvivors,
    medianDead,
    gap: medianSurvivors !== null && medianAll !== null ? medianSurvivors - medianAll : null,
    totalTrades: withData.reduce((s, r) => s + trades(r), 0),
    tradesByGroup: {
      all: withData.reduce((s, r) => s + trades(r), 0),
      survivors: survivors.reduce((s, r) => s + trades(r), 0),
      dead: dead.reduce((s, r) => s + trades(r), 0),
    },
    enteredPools: enteredAll.length,
    enteredSurvivors: enteredSurvivors.length,
    enteredDead: enteredDead.length,
    medianEnteredAll: median(enteredAll.map(val)),
    medianEnteredSurvivors: median(enteredSurvivors.map(val)),
    medianEnteredDead: median(enteredDead.map(val)),
  };
}

/**
 * Summarize a cohort of per-pool backtest results.
 * Each result: { status: 'survivor' | 'dead' | 'insufficient' | 'never-traded' | 'unknown',
 *   reserveUsd (for pools without data; null when the reserve was not reported),
 *   dip: { totalReturnPct, tradeCount, maxDrawdownPct },
 *   dipGross: { totalReturnPct }, hold: { totalReturnPct },
 *   breakout (optional): { totalReturnPct, tradeCount, maxDrawdownPct } }.
 * The cohort is reported as three buckets, each with its denominator:
 * backtested pools (with confirmed dead and survivor shares among them),
 * pools without enough price data that are near-dead by reserve at fetch
 * time (reserve under $1,000, the project's own dead-pool threshold),
 * and pools without enough price data whose reserve was not reported
 * (unknown). There is no single headline failure rate: most pools are
 * unclassified, so any rate without its denominator misleads. A pool with
 * status 'unknown' is counted in its own bucket, never in a median: an
 * undecided pool is not a survivor. The verdict is refused when fewer
 * than 10 pools have data, when either group has fewer than 3 pools, or
 * when the cohort made no trades in total. Medians are used throughout:
 * one lucky pool must not carry the headline number. A median on this
 * few pools is an observation, not a result, and the verdict says so.
 */
export function summarizeCohort(results) {
  const withData = results.filter((r) => r.status !== 'insufficient' && r.status !== 'never-traded' && r.status !== 'unknown');
  const survivors = withData.filter((r) => r.status === 'survivor');
  const dead = withData.filter((r) => r.status === 'dead');
  const insufficient = results.filter((r) => r.status === 'insufficient');
  const neverTraded = results.filter((r) => r.status === 'never-traded');
  const unknown = results.filter((r) => r.status === 'unknown');
  const dip = ruleStats(withData, survivors, dead, 'dip');
  const catastrophic = withData.filter((r) => (r.dip?.totalReturnPct ?? 0) <= -90).length;
  const drawdowns = withData.map((r) => r.dip.maxDrawdownPct);

  // Near-dead by reserve counts only pools without enough price data whose
  // reserve was actually reported at fetch time. A missing reserve is
  // unknown, never $0. The reserve is a fetch-time snapshot, not a
  // five-hour outcome, and the verdict says so.
  const reserveOf = (r) => (r.reserveUsd === undefined || r.reserveUsd === null || r.reserveUsd === '' ? null : Number(r.reserveUsd));
  const nearDeadByReserve = insufficient.filter((r) => {
    const reserve = reserveOf(r);
    return reserve !== null && Number.isFinite(reserve) && reserve < 1000;
  }).length;
  const nearDeadByReserveUnder100 = insufficient.filter((r) => {
    const reserve = reserveOf(r);
    return reserve !== null && Number.isFinite(reserve) && reserve < 100;
  }).length;
  const unknownInsufficient = insufficient.filter((r) => {
    const reserve = reserveOf(r);
    return reserve === null || !Number.isFinite(reserve);
  }).length;

  // The refusal reason names the short group, so a refused verdict says
  // what is missing instead of just saying no.
  let refusalReason = null;
  if (withData.length < MIN_POOLS_FOR_VERDICT) {
    refusalReason = `only ${withData.length} pools had enough price data (need ${MIN_POOLS_FOR_VERDICT})`;
  } else if (dip.totalTrades === 0) {
    refusalReason = 'the rule made no trades at all';
  } else if (survivors.length < MIN_GROUP_FOR_VERDICT) {
    refusalReason = `only ${survivors.length} survivor${survivors.length === 1 ? '' : 's'} to compare against the dead pools (need ${MIN_GROUP_FOR_VERDICT})`;
  } else if (dead.length < MIN_GROUP_FOR_VERDICT) {
    refusalReason = `only ${dead.length} dead pool${dead.length === 1 ? '' : 's'} to compare against the survivors (need ${MIN_GROUP_FOR_VERDICT})`;
  }
  const verdictRefused = refusalReason !== null;
  const medianHoldAll = median(withData.map((r) => r.hold.totalReturnPct));
  const medianHoldSurvivors = median(survivors.map((r) => r.hold.totalReturnPct));
  const medianGrossAll = median(withData.map((r) => r.dipGross.totalReturnPct));

  // The breakout block is only present when the results carry breakout
  // runs (the bundled cohort run does; a live lab run of another rule
  // does not, and its fields stay absent rather than null).
  const hasBreakout = results.some((r) => r.breakout !== undefined && r.breakout !== null);
  const breakout = hasBreakout ? ruleStats(withData, survivors, dead, 'breakout') : null;

  let verdict = null;
  if (verdictRefused) {
    verdict = `Insufficient data: no verdict. ${refusalReason}.`;
  } else {
    const gap = dip.gap;
    const coverage = `${withData.length} of ${results.length} sampled pools had enough price data to backtest; ${insufficient.length} had too little data to judge, of which ${nearDeadByReserve} had reserves under $1,000 at fetch time and ${unknownInsufficient} had no reserve data at all.`;
    const observation = `A median on ${withData.length} pools is an observation, not a result.`;
    verdict = gap > 10
      ? `Testing on survivors only overstates this rule by about ${gap.toFixed(1)} points: median ${dip.medianSurvivors.toFixed(1)}% on survivors against ${dip.medianAll.toFixed(1)}% across the pools with data. ${coverage} ${observation}`
      : `The rule held up about as well across the pools with data (median ${dip.medianAll.toFixed(1)}%) as on survivors only (median ${dip.medianSurvivors.toFixed(1)}%). ${coverage} ${observation}`;
  }

  return {
    poolsConsidered: results.length,
    poolsWithData: withData.length,
    survivors: survivors.length,
    dead: dead.length,
    insufficient: insufficient.length,
    neverTraded: neverTraded.length,
    unknown: unknown.length,
    // Three buckets, each with its denominator. No single headline rate:
    // most pools are unclassified, so a rate without its denominator
    // misleads. Confirmed dead and survivors are shares of the pools
    // with data only; near-dead by reserve is a share of the pools
    // without enough price data, judged on the reserve at fetch time.
    nearDeadByReserve,
    nearDeadByReserveUnder100,
    unknownInsufficient,
    confirmedDeadAmongEvaluablePct: withData.length > 0 ? (dead.length / withData.length) * 100 : null,
    survivorsAmongEvaluablePct: withData.length > 0 ? (survivors.length / withData.length) * 100 : null,
    insufficientSharePct: results.length > 0 ? (insufficient.length / results.length) * 100 : null,
    catastrophicLosses: catastrophic,
    totalTrades: dip.totalTrades,
    tradesByGroup: dip.tradesByGroup,
    enteredPools: dip.enteredPools,
    enteredSurvivors: dip.enteredSurvivors,
    enteredDead: dip.enteredDead,
    medianDipNetAll: dip.medianAll,
    medianDipNetSurvivors: dip.medianSurvivors,
    medianDipNetDead: dip.medianDead,
    medianDipNetGap: dip.gap,
    medianEnteredDipAll: dip.medianEnteredAll,
    medianEnteredDipSurvivors: dip.medianEnteredSurvivors,
    medianEnteredDipDead: dip.medianEnteredDead,
    breakout,
    medianHoldNetAll: medianHoldAll,
    medianHoldNetSurvivors: medianHoldSurvivors,
    medianDipGrossAll: medianGrossAll,
    medianDrawdownPct: median(drawdowns),
    minDrawdownPct: drawdowns.length > 0 ? Math.min(...drawdowns) : null,
    maxDrawdownPct: drawdowns.length > 0 ? Math.max(...drawdowns) : null,
    medianTrades: median(withData.map((r) => r.dip.tradeCount)),
    verdictRefused,
    verdict,
  };
}

/**
 * Classify one pool from its fetch-time snapshot only (reserve and trailing
 * 24h transactions as CoinGecko reported them at fetch time). This is a
 * later snapshot, not a five-hour outcome: the reserve and transaction
 * counts describe the pool hours after its window, so they can say the pool
 * looked near-dead at fetch time, never that it died inside the window.
 *
 * The label needs both checks to be available. When no death criterion is
 * confirmed but a required check is missing, the pool is unknown, not a
 * survivor: a missing reserve could be a dead pool, and a missing trade
 * count could be a pool that never traded.
 */
export function classifyReserveSnapshot({ reserveUsd, transactions }) {
  const reasons = [];
  const reserveKnown = reserveUsd !== undefined && reserveUsd !== null && reserveUsd !== '' && Number.isFinite(Number(reserveUsd));
  const tx24 = transactions?.h24;
  const buysKnown = tx24?.buys !== undefined && tx24?.buys !== null;
  const sellsKnown = tx24?.sells !== undefined && tx24?.sells !== null;
  if (!reserveKnown) reasons.push('Reserve data missing: cannot check the reserve rule.');
  if (!buysKnown || !sellsKnown) reasons.push('Transaction data missing: cannot tell whether the pool traded.');
  if (reasons.length > 0) return { status: 'unknown', reasons };
  const reserve = Number(reserveUsd);
  if (reserve < 1000) return { status: 'near-dead', reasons: [`Reserve is $${reserve.toFixed(2)}, under $1,000 at fetch time.`] };
  return { status: 'ok', reasons: [`Reserve is $${reserve.toFixed(2)} at fetch time.`] };
}

/**
 * Decide whether a pool looks dead, using a transparent rule.
 * A pool is dead when it has no trades in the last 24h, or its reserve
 * is under $1,000, or its price is down 90% or more from its robust high.
 * The robust high is the highest CLOSE in the window, not the highest tick:
 * a single bad tick (like the $36.11 high on a $0.0001 token) must not
 * decide the verdict on its own. The rule and the inputs are returned so
 * the UI can show its working.
 *
 * Missing data is unknown, never dead. A leg whose input was not reported
 * cannot be checked, so it cannot prove anything. A pool is unknown when
 * no leg proves it dead and at least one leg could not be checked. A pool
 * with a confirmed dead leg is dead even if another leg's data is missing:
 * one proven leg is enough. Explicit zero counts as a confirmed value, so
 * a pool that reports zero trades or a zero reserve is dead, while a pool
 * that reports nothing at all is unknown.
 *
 * Separately, a pool is flagged as a suspected honeypot when far more
 * buyers than sellers appear in 24h (many people bought, almost nobody
 * could sell). That is a warning, not a death verdict: the assumed exit
 * in a backtest may be impossible.
 */
export function deadPoolCheck(poolAttrs, high30d) {
  const deathReasons = [];
  const unknownReasons = [];
  const tx24 = poolAttrs?.transactions?.h24;
  const buysKnown = tx24?.buys !== undefined && tx24?.buys !== null;
  const sellsKnown = tx24?.sells !== undefined && tx24?.sells !== null;
  const buys24 = buysKnown ? Number(tx24.buys) : null;
  const sells24 = sellsKnown ? Number(tx24.sells) : null;
  const buyers24 = tx24?.buyers !== undefined && tx24?.buyers !== null ? Number(tx24.buyers) : null;
  const sellers24 = tx24?.sellers !== undefined && tx24?.sellers !== null ? Number(tx24.sellers) : null;
  const reserveKnown = poolAttrs?.reserve_in_usd !== undefined && poolAttrs?.reserve_in_usd !== null && poolAttrs?.reserve_in_usd !== '' && Number.isFinite(Number(poolAttrs.reserve_in_usd));
  const reserve = reserveKnown ? Number(poolAttrs.reserve_in_usd) : null;
  const priceKnown = poolAttrs?.base_token_price_usd !== undefined && poolAttrs?.base_token_price_usd !== null && poolAttrs?.base_token_price_usd !== '' && Number.isFinite(Number(poolAttrs.base_token_price_usd));
  const price = priceKnown ? Number(poolAttrs.base_token_price_usd) : null;

  if (buysKnown && sellsKnown) {
    if (buys24 + sells24 === 0) deathReasons.push('No trades in the last 24 hours.');
  } else {
    unknownReasons.push('Transaction data missing: cannot tell whether the pool traded in the last 24 hours.');
  }
  if (reserveKnown) {
    if (reserve < 1000) deathReasons.push(`Reserve is $${reserve.toFixed(2)}, under $1,000.`);
  } else {
    unknownReasons.push('Reserve data missing: cannot check the reserve rule.');
  }
  if (priceKnown) {
    if (high30d > 0 && price > 0 && price <= high30d * 0.1) {
      deathReasons.push(`Price is down ${((1 - price / high30d) * 100).toFixed(1)}% from its highest close.`);
    }
  } else {
    unknownReasons.push('Price data missing: cannot check the 90% collapse rule.');
  }
  // Honeypot suspicion: lots of buyers, almost no sellers. QRL is the
  // demo example: 2,022 buyers against 15 sellers in 24h. It needs both
  // counts reported; missing counts are not treated as zero sellers.
  const honeypotSuspect = buyers24 !== null && sellers24 !== null && buyers24 >= 20 && sellers24 <= buyers24 * 0.05;
  const warnings = [];
  if (honeypotSuspect) {
    warnings.push(`${buyers24.toLocaleString('en-US')} buyers but only ${sellers24.toLocaleString('en-US')} sellers in 24h. Almost nobody got out, so the exit this backtest assumes may be impossible. Possible honeypot.`);
  }
  const isDead = deathReasons.length > 0;
  const unknown = !isDead && unknownReasons.length > 0;
  return {
    isDead,
    unknown,
    reasons: deathReasons,
    unknownReasons,
    honeypotSuspect,
    warnings,
    inputs: { buys24, sells24, buyers24, sellers24, reserve, price, high30d },
  };
}
