/**
 * Long Tail front end.
 * Talks to the local proxy (/api/*) for live CoinGecko data.
 * Falls back to bundled demo data (demo-data.json, real API responses)
 * when the proxy has no key or is unreachable.
 */
import { runBacktest, STRATEGIES, deadPoolCheck, summarizeCohort } from './backtest.mjs';

const $ = (id) => document.getElementById(id);

const state = {
  mode: 'checking', // 'live' | 'demo'
  demo: null,
  tab: 'trending',
  pools: [],
  includeDead: false,
  selected: null, // trimmed pool object
  selectedDetail: null,
  dayCandles: [],
  strategy: 'dip',
  strategyParams: {},
  candles: [],
  result: null,
  holdResult: null,
  grossResult: null,
  cohort: null,
};

/* ---------- formatting ---------- */

const fmtUsd = (n, digits = 2) => {
  if (!Number.isFinite(n)) return 'n/a';
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `$${n.toFixed(digits)}`;
};

const fmtPrice = (n) => {
  if (!Number.isFinite(n)) return 'n/a';
  if (n >= 100) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(3)}`;
};

const fmtPct = (n) => {
  if (!Number.isFinite(n)) return 'n/a';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
};

const fmtTime = (t) => new Date(t * 1000).toLocaleString('en-US', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/* ---------- data access ---------- */

// The proxy base. Empty means same-origin (the Node server serves the app
// and the API together). A static deployment can point at a running proxy
// by setting window.LONG_TAIL_API_BASE before app.js loads, for example:
// <script>window.LONG_TAIL_API_BASE = 'https://long-tail-proxy.onrender.com';</script>
const API_BASE = (window.LONG_TAIL_API_BASE || '').replace(/\/$/, '');

async function api(path) {
  const res = await fetch(API_BASE + path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status}).`);
    err.status = res.status;
    err.demoOnly = !!body.demoOnly;
    throw err;
  }
  return body;
}

function trimPool(p) {
  const a = p.attributes;
  return {
    address: a.address,
    name: a.name,
    dex: p.relationships?.dex?.data?.id || '',
    priceUsd: Number(a.base_token_price_usd),
    fdvUsd: Number(a.fdv_usd || 0),
    reserveUsd: Number(a.reserve_in_usd || 0),
    priceChange: a.price_change_percentage || {},
    volumeUsd: a.volume_usd || {},
    transactions: a.transactions || {},
    createdAt: a.pool_created_at,
    baseToken: p.relationships?.base_token?.data?.id?.replace('solana_', '') || '',
  };
}

function trimCandles(body) {
  return body.data.attributes.ohlcv_list
    .map((c) => ({ t: c[0], o: c[1], h: c[2], l: c[3], c: c[4], v: c[5] }))
    .sort((a, b) => a.t - b.t);
}

async function loadDemoData() {
  const res = await fetch('demo-data.json');
  state.demo = await res.json();
}

function hasDemoData(pool) {
  if (!state.demo) return false;
  return Object.values(state.demo.pools).some((p) => p.address === pool.address);
}

function poolIsDead(pool, high30d = 0) {
  // Pass values through as-is: a missing reserve or price must reach
  // deadPoolCheck as missing (unknown), not as the string "null".
  return deadPoolCheck({
    transactions: pool.transactions,
    reserve_in_usd: pool.reserveUsd ?? null,
    base_token_price_usd: pool.priceUsd ?? null,
  }, high30d);
}

// Robust high: the highest CLOSE in the window, never a stray tick high.
// A single bad tick (like the $36.11 high on a $0.0001 token) must not
// decide whether a pool is dead.

/* ---------- pool list ---------- */

async function loadPools() {
  const list = $('poolList');
  list.innerHTML = '<p class="muted">Loading pools…</p>';
  try {
    if (state.mode === 'live') {
      const body = state.tab === 'trending'
        ? await api('/api/trending')
        : await api('/api/top-pools');
      state.pools = body.data.map(trimPool);
    } else {
      state.pools = state.tab === 'trending' ? state.demo.trending : state.demo.topPools;
    }
  } catch (err) {
    list.innerHTML = `<p class="muted">Could not load pools: ${esc(err.message)}</p>`;
    return;
  }
  renderPools();
}

function visiblePools() {
  if (state.includeDead) return state.pools;
  return state.pools.filter((p) => !poolIsDead(p).isDead);
}

function renderPools() {
  const list = $('poolList');
  const pools = visiblePools();
  const hidden = state.pools.length - pools.length;
  if (pools.length === 0) {
    list.innerHTML = '<p class="muted">No pools to show. Turn on “Include dead pools” to see the ones that died.</p>';
    return;
  }
  list.innerHTML = pools.map((p) => {
    const dead = poolIsDead(p);
    const chg = Number(p.priceChange.h24 ?? 0);
    const demoTag = state.mode === 'demo' && hasDemoData(p) ? '<span class="demo-tag">DEMO DATA</span>' : '';
    return `<button class="pool-row ${state.selected?.address === p.address ? 'selected' : ''}" data-address="${esc(p.address)}">
      <span><span class="name">${esc(p.name)}</span>${dead.isDead ? '<span class="dead-badge">DEAD</span>' : ''}${dead.unknown ? '<span class="unknown-badge">UNKNOWN</span>' : ''}${demoTag}<br>
      <span class="sub">${esc(p.dex)} · reserve ${fmtUsd(p.reserveUsd, 0)} · 24h vol ${fmtUsd(Number(p.volumeUsd.h24 || 0), 0)}</span></span>
      <span class="num">${fmtPrice(p.priceUsd)}</span>
      <span class="num ${chg >= 0 ? 'pos' : 'neg'}">${fmtPct(chg)}</span>
    </button>`;
  }).join('') + (hidden > 0
    ? `<p class="muted">${hidden} dead pool${hidden === 1 ? '' : 's'} hidden. Turn on “Include dead pools” to see them.</p>`
    : '') + (state.mode === 'demo'
    ? '<p class="muted">Demo mode: only pools marked DEMO DATA have bundled candles. Pick any pool to see its live-listed details, but the backtest needs bundled candles or the live proxy.</p>'
    : '');
  list.querySelectorAll('.pool-row').forEach((row) => {
    row.addEventListener('click', () => selectPool(row.dataset.address));
  });
}

async function selectPool(address) {
  const pool = state.pools.find((p) => p.address === address);
  if (!pool) return;
  state.selected = pool;
  state.result = null;
  state.holdResult = null;
  state.grossResult = null;
  $('results').hidden = true;
  $('resultsEmpty').hidden = false;
  renderPools();
  const detail = $('poolDetail');
  detail.innerHTML = '<p class="muted">Loading pool detail…</p>';
  try {
    if (state.mode === 'live') {
      const [poolBody, dayBody] = await Promise.all([
        api(`/api/pool/${address}`),
        api(`/api/ohlcv/${address}?timeframe=day&limit=30`),
      ]);
      state.selectedDetail = trimPool(poolBody.data);
      state.dayCandles = trimCandles(dayBody);
    } else {
      // Demo mode: never show one pool's data under another pool's name.
      // Only the bundled pools (Poppy, QRL, SOL/USDC) have demo candles.
      const key = Object.keys(state.demo.pools).find((k) => state.demo.pools[k].address === address);
      if (!key) {
        state.selectedDetail = null;
        state.dayCandles = [];
        detail.innerHTML = `<p class="muted"><b>${esc(pool.name)}</b> has no bundled demo data. The demo bundle only covers Poppy, QRL and SOL/USDC (marked DEMO DATA in the list). Run the live proxy with a CoinGecko API key to backtest this pool.</p>`;
        return;
      }
      state.selectedDetail = state.demo.pools[key];
      state.dayCandles = state.demo.ohlcv[key].day.candles;
    }
  } catch (err) {
    detail.innerHTML = `<p class="muted">Could not load pool detail: ${esc(err.message)}</p>`;
    return;
  }
  renderPoolDetail();
}

function renderPoolDetail() {
  const p = state.selectedDetail;
  if (!p) return;
  // Robust high: highest CLOSE in the window, never a stray tick high.
  const high30d = state.dayCandles.length > 0
    ? Math.max(...state.dayCandles.map((c) => c.c))
    : 0;
  const dead = poolIsDead(p, high30d);
  const chg = Number(p.priceChange.h24 ?? 0);
  const tx24 = p.transactions?.h24 || {};
  const created = p.createdAt ? new Date(p.createdAt) : null;
  const ageDays = created ? Math.max(0, (Date.now() - created.getTime()) / 86400000) : null;
  const mint = p.baseToken || '';
  $('poolDetail').innerHTML = `
    <h3>${esc(p.name)} ${dead.isDead ? '<span class="dead-badge">DEAD</span>' : ''}${dead.unknown ? '<span class="unknown-badge">UNKNOWN</span>' : ''}</h3>
    <div class="stat-grid">
      <div class="stat"><b>${fmtPrice(p.priceUsd)}</b><span>Price (US$)</span></div>
      <div class="stat"><b class="${chg >= 0 ? 'pos' : 'neg'}">${fmtPct(chg)}</b><span>24h change</span></div>
      <div class="stat"><b>${fmtUsd(Number(p.volumeUsd.h24 || 0), 0)}</b><span>24h volume</span></div>
      <div class="stat"><b>${fmtUsd(p.reserveUsd, 0)}</b><span>Reserve</span></div>
      <div class="stat"><b>${fmtUsd(p.fdvUsd, 0)}</b><span>FDV</span></div>
      <div class="stat"><b>${esc(p.dex)}</b><span>DEX</span></div>
      <div class="stat"><b>${Number(tx24.buys || 0).toLocaleString('en-US')}</b><span>Buys, 24h</span></div>
      <div class="stat"><b>${Number(tx24.sells || 0).toLocaleString('en-US')}</b><span>Sells, 24h</span></div>
    </div>
    <p class="muted">Pool ${esc(p.address)} · created ${created ? created.toLocaleDateString() : 'unknown'}${ageDays !== null ? ` (${ageDays < 1 ? 'less than a day' : `${ageDays.toFixed(1)} days`} ago)` : ''}${mint ? ` · token mint ${esc(mint)}` : ''}</p>
    <p class="muted">Explore: <a href="https://solscan.io/account/${esc(p.address)}" target="_blank" rel="noopener">pool on Solscan</a>${mint ? ` · <a href="https://solscan.io/token/${esc(mint)}" target="_blank" rel="noopener">token on Solscan</a>` : ''}</p>
    ${dead.isDead ? `<div class="dead-note"><b>This pool looks dead.</b><br>${dead.reasons.map(esc).join('<br>')}<br><span class="muted">Rule: no trades in 24h, reserve under $1,000, or price down 90%+ from its highest close. The high used is the highest close, not a stray tick.</span></div>` : ''}
    ${dead.unknown ? `<div class="unknown-note"><b>Cannot tell whether this pool is dead.</b><br>${dead.unknownReasons.map(esc).join('<br>')}<br><span class="muted">Missing data is not treated as proof of anything: a pool with no reported trades or reserve is unknown, not dead.</span></div>` : ''}
    ${dead.honeypotSuspect ? `<div class="honeypot-note"><b>Possible honeypot.</b><br>${dead.warnings.map(esc).join('<br>')}</div>` : ''}`;
}

/* ---------- strategy picker ---------- */

function renderStrategies() {
  const wrap = $('strategyPicker');
  wrap.innerHTML = Object.values(STRATEGIES).map((s) => `
    <button class="strategy ${state.strategy === s.id ? 'selected' : ''}" data-strategy="${s.id}">
      <h4>${esc(s.name)}</h4>
      <p>${esc(s.description)}</p>
      ${s.params.map((p) => `
        <label>${esc(p.label)}
          <input type="number" data-param="${p.key}" value="${state.strategyParams[p.key] ?? p.def}"
            min="${p.min}" max="${p.max}" step="${p.step}">
        </label>`).join('')}
    </button>`).join('');
  wrap.querySelectorAll('.strategy').forEach((el) => {
    el.addEventListener('click', (ev) => {
      if (ev.target.tagName === 'INPUT') return;
      state.strategy = el.dataset.strategy;
      state.strategyParams = {};
      renderStrategies();
    });
    el.querySelectorAll('input[data-param]').forEach((input) => {
      input.addEventListener('input', () => {
        state.strategyParams[input.dataset.param] = Number(input.value);
      });
    });
  });
}

/* ---------- backtest ---------- */

async function fetchCandles(address, timeframe, limit) {
  if (state.mode === 'live') {
    const body = await api(`/api/ohlcv/${address}?timeframe=${timeframe}&limit=${limit}`);
    return trimCandles(body);
  }
  const key = Object.keys(state.demo.pools).find((k) => state.demo.pools[k].address === address);
  if (!key || !state.demo.ohlcv[key]) throw new Error('No demo candles for this pool. Switch to a demo pool or run the live proxy.');
  const set = state.demo.ohlcv[key][timeframe];
  if (!set) throw new Error(`No ${timeframe} demo candles for this pool.`);
  return set.candles.slice(-limit);
}

async function runBacktestUI() {
  if (!state.selected) {
    alert('Pick a pool first.');
    return;
  }
  const btn = $('runBtn');
  btn.disabled = true;
  btn.textContent = 'Running…';
  try {
    const timeframe = $('timeframe').value;
    const limit = Number($('candleLimit').value);
    const capital = Number($('capital').value);
    const feeRate = Number($('feeRate').value) / 100;
    const slippageRate = Number($('slippageRate').value) / 100;
    const candles = await fetchCandles(state.selected.address, timeframe, limit);
    state.candles = candles;
    const opts = {
      capital, feeRate, slippageRate,
      strategy: state.strategy, ...state.strategyParams,
    };
    state.result = runBacktest(candles, opts);
    state.holdResult = runBacktest(candles, { ...opts, strategy: 'hold' });
    // Gross result: same rule, no costs, so the judge can see what fees take.
    state.grossResult = runBacktest(candles, { ...opts, feeRate: 0, slippageRate: 0 });
    if (state.result.error) throw new Error(state.result.error);
    renderResults();
  } catch (err) {
    $('resultsEmpty').innerHTML = `<p class="muted">Backtest failed: ${esc(err.message)}</p>`;
    $('resultsEmpty').hidden = false;
    $('results').hidden = true;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run backtest';
  }
}

function metric(label, value, cls = '') {
  return `<div class="metric"><b class="${cls}">${value}</b><span>${label}</span></div>`;
}

function renderResults() {
  const r = state.result;
  const h = state.holdResult;
  const g = state.grossResult;
  $('resultsEmpty').hidden = true;
  $('results').hidden = false;
  const vsHold = r.totalReturnPct - h.totalReturnPct;
  const windowStart = new Date(r.startTime * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const windowEnd = new Date(r.endTime * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const reserve = Number(state.selectedDetail?.reserveUsd || state.selected?.reserveUsd || 0);
  const capital = Number($('capital').value);
  const orderShare = reserve > 0 ? (capital / reserve) * 100 : 0;
  $('metrics').innerHTML =
    metric('Total return', fmtPct(r.totalReturnPct), r.totalReturnPct >= 0 ? 'pos' : 'neg') +
    metric('Return before costs', fmtPct(g.totalReturnPct), g.totalReturnPct >= 0 ? 'pos' : 'neg') +
    metric('vs Buy and Hold', fmtPct(vsHold), vsHold >= 0 ? 'pos' : 'neg') +
    metric('Buy and Hold return', fmtPct(h.totalReturnPct), h.totalReturnPct >= 0 ? 'pos' : 'neg') +
    metric('End equity', fmtUsd(r.endEquity)) +
    metric('Max drawdown', `${r.maxDrawdownPct.toFixed(2)}%`, 'neg') +
    metric('Win rate', `${r.winRatePct.toFixed(0)}% (${r.wins}/${r.tradeCount})`) +
    metric('Trades', String(r.tradeCount)) +
    metric('Fees paid', fmtUsd(r.totalFees)) +
    metric('Slippage cost', fmtUsd(r.totalSlippage)) +
    metric('Candles tested', `${r.candles} (${$('timeframe').value})`);

  const warnBox = $('warnings');
  const warns = [...(r.warnings || [])];
  if (r.candles < 30) {
    warns.unshift(`Only ${r.candles} candles in this window. A result this small cannot support a verdict, whatever the return says.`);
  }
  if (orderShare > 1) {
    warns.push(`Your ${fmtUsd(capital, 0)} order is ${orderShare.toFixed(1)}% of this pool's ${fmtUsd(reserve, 0)} reserve. In a real pool, price impact would push slippage far above the flat ${$('slippageRate').value}% assumed here.`);
  }
  warnBox.innerHTML = warns.length > 0
    ? `<div class="warn-note"><b>Read this before trusting the return.</b><br>${warns.map(esc).join('<br>')}</div>`
    : '';
  $('assumptions').innerHTML = `<div class="assumptions-panel">
    <b>Assumptions in force.</b>
    Data: ${state.mode === 'live' ? 'LIVE from the CoinGecko Pro API' : 'DEMO, bundled CoinGecko snapshot'}.
    Window: ${windowStart} to ${windowEnd} (${r.candles} ${$('timeframe').value} candles).
    Execution: signal on close, fill at next open. Fee ${$('feeRate').value}% and slippage ${$('slippageRate').value}% on every fill.
    Fee note: PumpSwap charges 1.25% on a fresh graduate, falling to 0.30% as market cap grows; Raydium 0.25%; non-canonical PumpSwap pools 0.30%. The defaults here assume a fresh PumpSwap graduate.
    The flat slippage rate does not model price impact in thin pools.
  </div>`;

  drawChart($('equityChart'), r.equityCurve.map((p) => ({ t: p.t, v: p.equity })), '#4ade80', 'US$');
  drawChart($('priceChart'), state.candles.map((c) => ({ t: c.t, v: c.c })), '#7dd3fc', 'US$');

  const tbody = document.querySelector('#tradesTable tbody');
  if (r.trades.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">No trades. The rule never fired on this window, so the capital sat in cash. A no-trade result is not evidence for or against the rule.</td></tr>';
  } else {
    tbody.innerHTML = r.trades.map((t) => `
      <tr>
        <td>${fmtTime(t.entryTime)}</td><td>${fmtPrice(t.entryPrice)}</td>
        <td>${fmtTime(t.exitTime)}</td><td>${fmtPrice(t.exitPrice)}</td>
        <td>${t.barsHeld}</td>
        <td class="${t.pnl >= 0 ? 'pos' : 'neg'}">${fmtUsd(t.pnl)}</td>
        <td class="${t.pnl >= 0 ? 'pos' : 'neg'}">${fmtPct(t.pnlPct)}</td>
      </tr>`).join('');
  }
  renderCohortLab();
}

/* ---------- cohort lab ---------- */

// Scope toggle state for the survivors-vs-everything comparison. Shared by
// every scope panel on the page, so switching scope in one panel updates
// the others too.
let labScope = 'all'; // 'all' | 'survivors'
const scopePanels = []; // { el, summary, ruleKey }

const fmtMed = (v) => (v === null || v === undefined || !Number.isFinite(v) ? 'n/a' : fmtPct(v));

function findingSentence(cohort) {
  const sc = cohort.survivalCurve;
  const s = cohort.summary;
  const bo = s.breakout;
  const boGap = bo && bo.gap !== null && bo.gap !== undefined ? bo.gap : null;
  const boLine = boGap === null
    ? 'The breakout rule made too few trades to compare.'
    : boGap === 0
      ? `A survivors-only test of the breakout rule shows no gap at all: the median is ${fmtMed(bo.medianSurvivors)} on survivors only and ${fmtMed(bo.medianAll)} across everything launched, because the rule made only ${bo.totalTrades} trades across ${s.poolsWithData} pools.`
      : `A survivors-only test of the breakout rule overstates it by ${boGap.toFixed(1)} points.`;
  return `Of ${s.poolsConsidered.toLocaleString('en-US')} pools launched in one hour, only ${sc.alive[4].toLocaleString('en-US')} (${sc.alivePct[4]}%) were still trading in their fifth hour, and only ${s.poolsWithData} had enough price history to backtest. ${boLine}`;
}

function survivalCurveHtml(curve, poolsWithData) {
  const rows = curve.hours.map((h, i) => {
    const n = curve.alive[i];
    const pct = curve.alivePct[i];
    return `<div class="surv-row"><span>Hour ${h}</span><div class="surv-bar"><div style="width:${pct}%"></div></div><span>${n.toLocaleString('en-US')} of ${curve.of.toLocaleString('en-US')} (${pct}%)</span></div>`;
  }).join('');
  return `<h3>Survival curve: who is still trading?</h3>
    <p class="muted">${esc(curve.note)}</p>
    <div class="surv-curve">${rows}</div>
    <p class="muted">Nearly every pool trades in its first hour, then the market goes quiet: only ${curve.alivePct[1]}% are still trading in hour two. The backtest covers only the pools with enough price history, so the curve is the finding for the other ${curve.of - poolsWithData} pools.</p>`;
}

function renderScopePanel(panel) {
  const { summary, ruleKey } = panel;
  const bo = summary.breakout;
  const medianAll = ruleKey === 'breakout' ? bo.medianAll : summary.medianDipNetAll;
  const medianSurv = ruleKey === 'breakout' ? bo.medianSurvivors : summary.medianDipNetSurvivors;
  const gap = ruleKey === 'breakout' ? bo.gap : summary.medianDipNetGap;
  const shown = labScope === 'survivors' ? medianSurv : medianAll;
  const scopeLabel = labScope === 'survivors' ? 'survivors only' : 'everything launched';
  const gapText = gap === null || gap === undefined
    ? 'Gap not available for this rule.'
    : gap === 0
      ? 'Survivors-only testing shows no gap at all for this rule: the median is the same either way.'
      : gap > 0
        ? `Survivors-only testing overstates this rule by ${gap.toFixed(1)} points.`
        : `Survivors-only testing understates this rule by ${Math.abs(gap).toFixed(1)} points.`;
  const line = panel.el.querySelector('.scope-line');
  if (line) line.innerHTML = `<b>Median return (${esc(scopeLabel)}): ${fmtMed(shown)}</b><br>${esc(gapText)}`;
  panel.el.querySelectorAll('.scope-toggle button').forEach((b) => b.classList.toggle('active', b.dataset.scope === labScope));
}

function wireScopePanel(el, summary, ruleKey) {
  const panel = { el, summary, ruleKey };
  scopePanels.push(panel);
  el.querySelectorAll('.scope-toggle button').forEach((b) => b.addEventListener('click', () => {
    labScope = b.dataset.scope;
    scopePanels.forEach(renderScopePanel);
  }));
  renderScopePanel(panel);
}

function scopePanelPlaceholder() {
  return `<div class="scope-panel">
    <div class="scope-toggle">
      <button data-scope="all">Everything launched</button>
      <button data-scope="survivors">Survivors only</button>
    </div>
    <p class="scope-line"></p>
  </div>`;
}

async function loadCohortData() {
  if (state.cohort) return state.cohort;
  const res = await fetch('cohort-data.json');
  if (!res.ok) throw new Error('Cohort data not available.');
  state.cohort = await res.json();
  return state.cohort;
}

function cohortSummaryHtml(s, label) {
  const fmtShare = (count, total, pct) => (total > 0 && pct !== null && pct !== undefined ? `${count} of ${total} (${pct.toFixed(1)}%)` : `${count} of ${total}`);
  const bo = s.breakout;
  return `<p class="muted">${esc(label)}</p>
    <div class="metrics">
      ${metric('Pools in cohort', String(s.poolsConsidered))}
      ${metric('Pools with data', String(s.poolsWithData))}
      ${metric('Survivors', String(s.survivors))}
      ${metric('Dead', String(s.dead))}
      ${metric('Never traded', String(s.neverTraded ?? 0))}
      ${metric('Unknown', String(s.unknown ?? 0))}
      ${metric('Insufficient data', fmtShare(s.insufficient, s.poolsConsidered, s.insufficientSharePct))}
      ${metric('Dead, of pools with data', fmtShare(s.dead, s.poolsWithData, s.confirmedDeadAmongEvaluablePct))}
      ${metric('Survivors, of pools with data', fmtShare(s.survivors, s.poolsWithData, s.survivorsAmongEvaluablePct))}
      ${metric('Near-dead by reserve at fetch time, of pools without data', `${s.nearDeadByReserve ?? 0} of ${s.insufficient}`)}
      ${metric('Near-dead under $100 at fetch time', `${s.nearDeadByReserveUnder100 ?? 0} of ${s.insufficient}`)}
      ${metric('Unknown (no reserve data)', String(s.unknownInsufficient ?? 0))}
      ${metric('Catastrophic losses (≤ -90%)', String(s.catastrophicLosses))}
      ${metric('Median return, all pools', fmtMed(s.medianDipNetAll), (s.medianDipNetAll ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median return, survivors only', fmtMed(s.medianDipNetSurvivors), (s.medianDipNetSurvivors ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median return, dead only', fmtMed(s.medianDipNetDead), (s.medianDipNetDead ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median return before costs', fmtMed(s.medianDipGrossAll), (s.medianDipGrossAll ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median Buy and Hold, all', fmtMed(s.medianHoldNetAll), (s.medianHoldNetAll ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median max drawdown', s.medianDrawdownPct === null ? 'n/a' : `${s.medianDrawdownPct.toFixed(1)}%`, 'neg')}
      ${metric('Drawdown range', s.minDrawdownPct === null ? 'n/a' : `${s.minDrawdownPct.toFixed(1)}% to ${s.maxDrawdownPct.toFixed(1)}%`)}
      ${metric('Total trades', String(s.totalTrades))}
      ${metric('Trades, survivors', String(s.tradesByGroup?.survivors ?? 0))}
      ${metric('Trades, dead', String(s.tradesByGroup?.dead ?? 0))}
      ${metric('Pools entered', `${s.enteredPools ?? 0} of ${s.poolsWithData} (${s.enteredSurvivors ?? 0} survivors, ${s.enteredDead ?? 0} dead)`)}
      ${metric('Median return, entered only, all', fmtMed(s.medianEnteredDipAll), (s.medianEnteredDipAll ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median return, entered only, survivors', fmtMed(s.medianEnteredDipSurvivors), (s.medianEnteredDipSurvivors ?? 0) >= 0 ? 'pos' : 'neg')}
      ${metric('Median return, entered only, dead', fmtMed(s.medianEnteredDipDead), (s.medianEnteredDipDead ?? 0) >= 0 ? 'pos' : 'neg')}
      ${bo ? metric('Breakout median, all', fmtMed(bo.medianAll), (bo.medianAll ?? 0) >= 0 ? 'pos' : 'neg') : ''}
      ${bo ? metric('Breakout median, survivors', fmtMed(bo.medianSurvivors), (bo.medianSurvivors ?? 0) >= 0 ? 'pos' : 'neg') : ''}
      ${bo ? metric('Breakout median, dead', fmtMed(bo.medianDead), (bo.medianDead ?? 0) >= 0 ? 'pos' : 'neg') : ''}
      ${bo ? metric('Breakout gap (survivors minus all)', bo.gap === null ? 'n/a' : `${bo.gap >= 0 ? '+' : ''}${bo.gap.toFixed(1)} points`) : ''}
      ${bo ? metric('Breakout trades', `${bo.totalTrades} (${bo.tradesByGroup.survivors} survivors, ${bo.tradesByGroup.dead} dead)`) : ''}
      ${bo ? metric('Breakout entered-only median, all', fmtMed(bo.medianEnteredAll), (bo.medianEnteredAll ?? 0) >= 0 ? 'pos' : 'neg') : ''}
      ${bo ? metric('Breakout entered-only median, survivors', fmtMed(bo.medianEnteredSurvivors), (bo.medianEnteredSurvivors ?? 0) >= 0 ? 'pos' : 'neg') : ''}
    </div>
    <p class="bias-callout"><b>${esc(s.verdict)}</b></p>`;
}

async function renderCohortLab() {
  const box = $('cohortLab');
  let cohort;
  try {
    cohort = await loadCohortData();
  } catch (err) {
    box.innerHTML = `<h3>Survivorship Bias Lab (cohort)</h3><p class="muted">Cohort data could not be loaded: ${esc(err.message)}</p>`;
    return;
  }
  const finding = findingSentence(cohort);
  const findingEl = $('findingLine');
  if (findingEl) findingEl.textContent = finding;
  box.innerHTML = `
    <h3>Survivorship Bias Lab (cohort)</h3>
    <p class="finding">${esc(finding)}</p>
    <p>One survivor against one dead pool proves nothing. This lab runs the same rule on a whole cohort of pools created in the same window, dead or alive, and reports the median, not the best case.</p>
    <p class="muted">A pool needed 30 or more minute candles in its first 5 hours to qualify, so only the most active pools were backtested. Most pools had too little price history to judge: that is insufficient coverage, not proof they did not trade. Pools without enough data are shown in three buckets (near-dead by reserve at fetch time, reserve $1,000 or more at fetch time, reserve not reported), never folded into one failure rate.</p>
    <p class="muted">Cohort: ${esc(cohort.sampleNote)} ${esc(cohort.observationWindow)} Fetched ${new Date(cohort.fetchedAt).toLocaleDateString()} from CoinGecko. ${esc(cohort.method)} Status is judged at the end of each pool's window from the window's own candles: dead when the last close is down 90% or more from the highest close in the window, or when no trading minute was recorded in the final hour. Reserve and transaction counts are fetch-time snapshots, taken about 5 to 6 hours after each pool was created.</p>
    ${survivalCurveHtml(cohort.survivalCurve, cohort.summary.poolsWithData)}
    <div id="cohortSummary">${cohortSummaryHtml(cohort.summary, `Bundled run: ${esc(cohort.strategy)} at ${(cohort.feeRate * 100).toFixed(2)}% fee and ${(cohort.slippageRate * 100).toFixed(1)}% slippage.`)}</div>
    <div class="scope-panel" id="bundledScopePanel">
      <div class="scope-toggle">
        <button data-scope="all">Everything launched</button>
        <button data-scope="survivors">Survivors only</button>
      </div>
      <p class="scope-line"></p>
    </div>
    ${cohort.summary.breakout ? `<div class="scope-panel" id="bundledBreakoutPanel">
      <div class="scope-toggle">
        <button data-scope="all">Everything launched</button>
        <button data-scope="survivors">Survivors only</button>
      </div>
      <p class="scope-line"></p>
    </div>
    <p class="muted">The second toggle above is the breakout rule (${esc(cohort.strategy2)}). Its gap is ${cohort.summary.breakout.gap === 0 ? '0 points: the median is 0% either way, because the rule made only ' + cohort.summary.breakout.totalTrades + ' trades across ' + cohort.summary.poolsWithData + ' pools.' : cohort.summary.breakout.gap.toFixed(1) + ' points.'}</p>` : ''}
    <button id="cohortBtn">Run the cohort with the current rule</button>
    <div id="cohortOut"></div>`;
  wireScopePanel($('bundledScopePanel'), cohort.summary, 'dip');
  if (cohort.summary.breakout) wireScopePanel($('bundledBreakoutPanel'), cohort.summary, 'breakout');
  $('cohortBtn').addEventListener('click', () => runCohortLab(cohort));
}

function runCohortLab(cohort) {
  const out = $('cohortOut');
  const opts = {
    capital: Number($('capital').value),
    feeRate: Number($('feeRate').value) / 100,
    slippageRate: Number($('slippageRate').value) / 100,
    strategy: state.strategy, ...state.strategyParams,
  };
  const results = cohort.pools.map((p) => {
    if ((p.status !== 'survivor' && p.status !== 'dead') || !p.candles || p.candles.length < 2) {
      // Carry the reserve through so the summary can bucket pools without
      // data (near-dead by reserve vs unknown). A missing reserve stays null.
      return { status: p.status === 'never-traded' ? 'never-traded' : 'insufficient', name: p.name, reserveUsd: p.reserveUsd ?? null, reason: p.reason || 'Not enough candles.' };
    }
    const dip = runBacktest(p.candles, opts);
    const hold = runBacktest(p.candles, { ...opts, strategy: 'hold' });
    const gross = runBacktest(p.candles, { ...opts, feeRate: 0, slippageRate: 0 });
    if (dip.error || hold.error || gross.error) {
      return { status: 'insufficient', name: p.name, reason: dip.error || hold.error || gross.error };
    }
    return {
      status: p.status,
      name: p.name,
      createdAt: p.createdAt,
      honeypotSuspect: p.honeypotSuspect,
      dip: {
        totalReturnPct: dip.totalReturnPct, tradeCount: dip.tradeCount,
        winRatePct: dip.winRatePct, maxDrawdownPct: dip.maxDrawdownPct,
        endEquity: dip.endEquity, totalFees: dip.totalFees, totalSlippage: dip.totalSlippage,
      },
      dipGross: { totalReturnPct: gross.totalReturnPct },
      hold: { totalReturnPct: hold.totalReturnPct, maxDrawdownPct: hold.maxDrawdownPct },
    };
  });
  const s = summarizeCohort(results);
  const rows = results
    // Never-traded pools have no dip result to show, so they are listed
    // in the insufficient-data paragraph below, not in the table.
    .filter((r) => r.status === 'survivor' || r.status === 'dead')
    .map((r) => `<tr>
      <td>${esc(r.name)}${r.honeypotSuspect ? ' <span class="dead-badge">HONEYPOT?</span>' : ''}</td>
      <td>${new Date(r.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
      <td>${r.status === 'dead' ? '<span class="dead-badge">DEAD</span>' : 'alive'}</td>
      <td>${r.dip.tradeCount}</td>
      <td class="${r.dip.totalReturnPct >= 0 ? 'pos' : 'neg'}">${fmtPct(r.dip.totalReturnPct)}</td>
      <td class="${r.hold.totalReturnPct >= 0 ? 'pos' : 'neg'}">${fmtPct(r.hold.totalReturnPct)}</td>
      <td>${r.dip.maxDrawdownPct.toFixed(1)}%</td>
    </tr>`).join('');
  const missing = results.filter((r) => r.status === 'insufficient' || r.status === 'never-traded');
  out.innerHTML = `
    ${cohortSummaryHtml(s, `Your run: ${esc(STRATEGIES[state.strategy].name)} at ${opts.feeRate * 100}% fee and ${opts.slippageRate * 100}% slippage, on each pool's first 5 hours.`)}
    ${scopePanelPlaceholder()}
    <div class="table-wrap"><table>
      <thead><tr><th>Pool</th><th>Created</th><th>Status</th><th>Trades</th><th>Return</th><th>Hold return</th><th>Max drawdown</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="muted">No pool had enough data to run.</td></tr>'}</tbody>
    </table></div>
    ${missing.length > 0 ? `<p class="muted">Insufficient data, shown, not hidden (${missing.length}): ${missing.map((r) => `${esc(r.name)} (${esc(r.reason)})`).join('; ')}</p>` : ''}`;
  const panel = out.querySelector('.scope-panel');
  if (panel) wireScopePanel(panel, s, 'dip');
}

/* ---------- charts ---------- */

function drawChart(canvas, points, color, unit) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (points.length < 2) {
    ctx.fillStyle = '#9aa3b2';
    ctx.font = '14px sans-serif';
    ctx.fillText('Not enough points to chart.', 16, H / 2);
    return;
  }
  const padL = 70;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const vals = points.map((p) => p.v);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) { min *= 0.99; max *= 1.01; }
  const span = max - min;
  min -= span * 0.05;
  max += span * 0.05;
  const x = (i) => padL + (i / (points.length - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);

  ctx.strokeStyle = '#262b38';
  ctx.fillStyle = '#9aa3b2';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'right';
  for (let g = 0; g <= 4; g++) {
    const v = min + ((max - min) * g) / 4;
    const gy = y(v);
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(W - padR, gy);
    ctx.stroke();
    ctx.fillText(fmtUsd(v, v < 1 ? 4 : 0), padL - 6, gy + 4);
  }
  ctx.textAlign = 'center';
  ctx.fillText(new Date(points[0].t * 1000).toLocaleDateString(), padL + 30, H - 6);
  ctx.fillText(new Date(points[points.length - 1].t * 1000).toLocaleDateString(), W - padR - 30, H - 6);

  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  points.forEach((p, i) => {
    if (i === 0) ctx.moveTo(x(i), y(p.v));
    else ctx.lineTo(x(i), y(p.v));
  });
  ctx.stroke();
}

/* ---------- wallet view ---------- */

// Read-only wallet lookup, rebuilt on the public Solana RPC. The old
// CoinGecko wallets endpoint is Enterprise-only and 404s for empty wallets,
// so it is gone. Balances come from Solana itself; prices come from
// CoinGecko (through the proxy in live mode, from the public API in demo
// mode). If a price is unknown the balance still shows, with no value.
const SOLANA_RPC = 'https://api.mainnet-beta.solana.com';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';

async function rpcCall(method, params) {
  const res = await fetch(SOLANA_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(body.error?.message || `Solana RPC failed (${res.status}).`);
  return body.result;
}

async function fetchPrices(mints) {
  // Returns { mint: usdPrice }. A failed price lookup returns {}, so the
  // caller shows balances without values instead of failing the lookup.
  if (mints.length === 0) return {};
  try {
    if (state.mode === 'live') {
      const out = {};
      for (const mint of mints) {
        const body = await api(`/api/token-price/${mint}`);
        if (body[mint]?.usd) out[mint] = body[mint].usd;
      }
      return out;
    }
    const url = `https://api.coingecko.com/api/v3/simple/token_price/solana?contract_addresses=${mints.join(',')}&vs_currencies=usd`;
    const res = await fetch(url);
    if (!res.ok) return {};
    const body = await res.json();
    const out = {};
    for (const [mint, v] of Object.entries(body)) if (v.usd) out[mint] = v.usd;
    return out;
  } catch {
    return {};
  }
}

async function lookupWallet() {
  const addr = $('walletInput').value.trim();
  const out = $('walletResult');
  if (!/^[A-Za-z0-9]{32,44}$/.test(addr)) {
    out.innerHTML = '<p class="muted">That does not look like a Solana address (32 to 44 base58 characters).</p>';
    return;
  }
  out.innerHTML = '<p class="muted">Looking up on Solana…</p>';
  try {
    const [solLamports, tokenAccounts] = await Promise.all([
      rpcCall('getBalance', [addr]),
      rpcCall('getTokenAccountsByOwner', [addr, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }]),
    ]);
    const tokens = (tokenAccounts.value || []).map((acc) => {
      const info = acc.account.data.parsed.info;
      return {
        mint: info.mint,
        amount: Number(info.tokenAmount.uiAmount || 0),
        decimals: info.tokenAmount.decimals,
      };
    }).filter((t) => t.amount > 0);
    const mints = [...new Set([WSOL_MINT, ...tokens.map((t) => t.mint)])];
    const prices = await fetchPrices(mints);
    const sol = solLamports / 1e9;
    const solValue = prices[WSOL_MINT] ? sol * prices[WSOL_MINT] : null;
    const rows = tokens.map((t) => {
      const value = prices[t.mint] ? t.amount * prices[t.mint] : null;
      return `<tr><td><a href="https://solscan.io/token/${esc(t.mint)}" target="_blank" rel="noopener">${esc(t.mint.slice(0, 8))}…${esc(t.mint.slice(-4))}</a></td><td>${t.amount.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td><td>${value === null ? 'price unknown' : fmtUsd(value)}</td></tr>`;
    }).join('');
    out.innerHTML = `
      <p>SOL balance: <b>${sol.toLocaleString('en-US', { maximumFractionDigits: 4 })} SOL</b>${solValue === null ? ' (price unknown)' : ` (${fmtUsd(solValue)})`} · source: Solana RPC, prices: CoinGecko.</p>
      ${tokens.length === 0
        ? '<p class="muted">No SPL token balances on this address.</p>'
        : `<div class="table-wrap"><table>
          <thead><tr><th>Token (mint)</th><th>Balance</th><th>Value</th></tr></thead>
          <tbody>${rows}</tbody></table></div>`}`;
  } catch (err) {
    out.innerHTML = `<p class="muted">Lookup failed: ${esc(err.message)} The Solana RPC may be busy; try again in a moment.</p>`;
  }
}

/* ---------- init ---------- */

async function init() {
  renderStrategies();
  try {
    const health = await api('/api/health');
    state.mode = health.demoOnly ? 'demo' : 'live';
  } catch {
    state.mode = 'demo';
  }
  if (state.mode === 'demo') {
    await loadDemoData();
    $('modeBadge').textContent = `DEMO data · bundled CoinGecko snapshot from ${new Date(state.demo.fetchedAt).toLocaleDateString()}, not live prices`;
    $('modeBadge').classList.add('demo');
  } else {
    $('modeBadge').textContent = 'LIVE data · CoinGecko Pro API via the proxy';
    $('modeBadge').classList.add('live');
  }
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.tab = tab.dataset.tab;
      loadPools();
    });
  });
  $('searchBtn').addEventListener('click', async () => {
    const q = $('searchInput').value.trim();
    if (!q) return;
    const list = $('poolList');
    list.innerHTML = '<p class="muted">Searching…</p>';
    try {
      if (state.mode === 'live') {
        const body = await api(`/api/search?q=${encodeURIComponent(q)}`);
        state.pools = body.data.map(trimPool);
      } else {
        const needle = q.toLowerCase();
        state.pools = [...state.demo.trending, ...state.demo.topPools, ...Object.values(state.demo.pools)]
          .filter((p, i, arr) => arr.findIndex((x) => x.address === p.address) === i)
          .filter((p) => p.name.toLowerCase().includes(needle) || p.address.toLowerCase().includes(needle));
      }
      renderPools();
    } catch (err) {
      list.innerHTML = `<p class="muted">Search failed: ${esc(err.message)}</p>`;
    }
  });
  $('includeDead').addEventListener('change', (ev) => {
    state.includeDead = ev.target.checked;
    renderPools();
  });
  $('runBtn').addEventListener('click', runBacktestUI);
  $('walletBtn').addEventListener('click', lookupWallet);
  $('walletInput').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') lookupWallet();
  });
  await loadPools();
  // Pre-select the first pool so the page is usable in one click.
  const first = visiblePools()[0];
  if (first) selectPool(first.address);
  // The cohort lab stands on its own: show it even before any backtest.
  renderCohortLab();
}

init();
