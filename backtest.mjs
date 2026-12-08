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
 * - Fee is charged on the notional of every fill (taker fee, default 0.05%).
 * - Buy: fee taken from cash first, the rest buys shares.
 *   Sell: fee taken from gross proceeds.
 * - One position at a time, all-in. No leverage, no shorting.
 *
 * Strategies:
 * - hold: buy at the open of the first candle, sell at the close of the last.
 * - dip: buy when the close falls dipPct below the highest close seen since
 *   the last exit (or since the start). Sell when the close reaches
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
    description: 'Buy when the price falls a set percentage below its recent high. Sell on a set recovery or after a maximum hold.',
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
  feeRate: 0.0005, // 0.05% taker
  slippageRate: 0.001, // 0.1%
};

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

  // Drop candles with unusable closes (zero, negative, non-numeric).
  const clean = candles.filter((k) => Number.isFinite(k.c) && k.c > 0 && Number.isFinite(k.o) && k.o > 0);
  if (clean.length < 2) return { error: 'Not enough usable candles (prices must be positive numbers).' };

  const def = STRATEGIES[strategy];
  if (!def) return { error: `Unknown strategy: ${strategy}` };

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
    }
    sell(clean.length - 1, clean[clean.length - 1].c, clean[clean.length - 1].t);
  } else {
    // Signal-driven strategies. A pending signal from candle i executes at the open of candle i+1.
    let pending = null; // 'buy' | 'sell'
    let highestClose = clean[0].c;
    const closes = clean.map((k) => k.c);

    for (let i = 0; i < clean.length; i++) {
      // Execute any pending signal at this candle's open.
      if (pending === 'buy' && shares === 0) buy(i, clean[i].o, clean[i].t);
      else if (pending === 'sell' && shares > 0) sell(i, clean[i].o, clean[i].t);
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

/**
 * Decide whether a pool looks dead, using a transparent rule.
 * A pool is dead when it has no trades in the last 24h, or its reserve
 * is under $1,000, or its price is down 90% or more from its 30-day high.
 * The rule and the inputs are returned so the UI can show its working.
 */
export function deadPoolCheck(poolAttrs, high30d) {
  const reasons = [];
  const tx24 = poolAttrs?.transactions?.h24;
  const buys24 = tx24?.buys ?? 0;
  const sells24 = tx24?.sells ?? 0;
  const reserve = Number(poolAttrs?.reserve_in_usd ?? 0);
  const price = Number(poolAttrs?.base_token_price_usd ?? 0);

  if (buys24 + sells24 === 0) reasons.push('No trades in the last 24 hours.');
  if (reserve < 1000) reasons.push(`Reserve is $${reserve.toFixed(2)}, under $1,000.`);
  if (high30d > 0 && price > 0 && price <= high30d * 0.1) {
    reasons.push(`Price is down ${((1 - price / high30d) * 100).toFixed(1)}% from its 30-day high.`);
  }
  return { isDead: reasons.length > 0, reasons, inputs: { buys24, sells24, reserve, price, high30d } };
}
