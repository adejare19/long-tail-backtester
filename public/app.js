/**
 * Long Tail front end.
 * Talks to the local proxy (/api/*) for live CoinGecko data.
 * Falls back to bundled demo data (demo-data.json, real API responses)
 * when the proxy has no key or is unreachable.
 */
import { runBacktest, STRATEGIES, deadPoolCheck } from './backtest.mjs';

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
  deadResult: null,
};

/* ---------- formatting ---------- */

const fmtUsd = (n, digits = 2) => {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `$${n.toFixed(digits)}`;
};

const fmtPrice = (n) => {
  if (!Number.isFinite(n)) return '—';
  if (n >= 100) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(3)}`;
};

const fmtPct = (n) => {
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
};

const fmtTime = (t) => new Date(t * 1000).toLocaleString('en-US', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

/* ---------- data access ---------- */

async function api(path) {
  const res = await fetch(path);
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

function poolIsDead(pool, high30d = 0) {
  return deadPoolCheck({
    transactions: pool.transactions,
    reserve_in_usd: String(pool.reserveUsd),
    base_token_price_usd: String(pool.priceUsd),
  }, high30d);
}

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
    return `<button class="pool-row ${state.selected?.address === p.address ? 'selected' : ''}" data-address="${esc(p.address)}">
      <span><span class="name">${esc(p.name)}</span>${dead.isDead ? '<span class="dead-badge">DEAD</span>' : ''}<br>
      <span class="sub">${esc(p.dex)} · reserve ${fmtUsd(p.reserveUsd, 0)} · 24h vol ${fmtUsd(Number(p.volumeUsd.h24 || 0), 0)}</span></span>
      <span class="num">${fmtPrice(p.priceUsd)}</span>
      <span class="num ${chg >= 0 ? 'pos' : 'neg'}">${fmtPct(chg)}</span>
    </button>`;
  }).join('') + (hidden > 0
    ? `<p class="muted">${hidden} dead pool${hidden === 1 ? '' : 's'} hidden. Turn on “Include dead pools” to see them.</p>`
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
  state.deadResult = null;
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
      const key = Object.keys(state.demo.pools).find((k) => state.demo.pools[k].address === address)
        || 'poppy';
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
  const high30d = state.dayCandles.length > 0
    ? Math.max(...state.dayCandles.map((c) => c.h))
    : 0;
  const dead = poolIsDead(p, high30d);
  const chg = Number(p.priceChange.h24 ?? 0);
  $('poolDetail').innerHTML = `
    <h3>${esc(p.name)} ${dead.isDead ? '<span class="dead-badge">DEAD</span>' : ''}</h3>
    <div class="stat-grid">
      <div class="stat"><b>${fmtPrice(p.priceUsd)}</b><span>Price (US$)</span></div>
      <div class="stat"><b class="${chg >= 0 ? 'pos' : 'neg'}">${fmtPct(chg)}</b><span>24h change</span></div>
      <div class="stat"><b>${fmtUsd(Number(p.volumeUsd.h24 || 0), 0)}</b><span>24h volume</span></div>
      <div class="stat"><b>${fmtUsd(p.reserveUsd, 0)}</b><span>Reserve</span></div>
      <div class="stat"><b>${fmtUsd(p.fdvUsd, 0)}</b><span>FDV</span></div>
      <div class="stat"><b>${esc(p.dex)}</b><span>DEX</span></div>
    </div>
    <p class="muted">Pool ${esc(p.address)} · created ${p.createdAt ? new Date(p.createdAt).toLocaleDateString() : 'unknown'}</p>
    ${dead.isDead ? `<div class="dead-note"><b>This pool looks dead.</b><br>${dead.reasons.map(esc).join('<br>')}</div>` : ''}`;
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
  $('resultsEmpty').hidden = true;
  $('results').hidden = false;
  const vsHold = r.totalReturnPct - h.totalReturnPct;
  $('metrics').innerHTML =
    metric('Total return', fmtPct(r.totalReturnPct), r.totalReturnPct >= 0 ? 'pos' : 'neg') +
    metric('vs Buy and Hold', fmtPct(vsHold), vsHold >= 0 ? 'pos' : 'neg') +
    metric('Buy and Hold return', fmtPct(h.totalReturnPct), h.totalReturnPct >= 0 ? 'pos' : 'neg') +
    metric('End equity', fmtUsd(r.endEquity)) +
    metric('Max drawdown', `${r.maxDrawdownPct.toFixed(2)}%`, 'neg') +
    metric('Win rate', `${r.winRatePct.toFixed(0)}% (${r.wins}/${r.tradeCount})`) +
    metric('Trades', String(r.tradeCount)) +
    metric('Fees paid', fmtUsd(r.totalFees)) +
    metric('Slippage cost', fmtUsd(r.totalSlippage)) +
    metric('Candles tested', `${r.candles} (${$('timeframe').value})`);

  drawChart($('equityChart'), r.equityCurve.map((p) => ({ t: p.t, v: p.equity })), '#4ade80', 'US$');
  drawChart($('priceChart'), state.candles.map((c) => ({ t: c.t, v: c.c })), '#7dd3fc', 'US$');

  const tbody = document.querySelector('#tradesTable tbody');
  if (r.trades.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">No trades. The rule never fired on this window, so the capital sat in cash.</td></tr>';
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
  renderDeadCompare();
}

async function renderDeadCompare() {
  const box = $('deadCompare');
  box.innerHTML = `<h3>Survivorship bias check</h3>
    <p>Run the same rule on a dead pool and compare. If the rule only looks good on pools that survived, the bias is doing the work.</p>
    <button id="deadBtn">Compare with a dead pool</button>
    <div id="deadOut"></div>`;
  $('deadBtn').addEventListener('click', async () => {
    const out = $('deadOut');
    out.innerHTML = '<p class="muted">Finding a dead pool…</p>';
    try {
      let deadPool = null;
      let candles = [];
      if (state.mode === 'demo') {
        deadPool = state.demo.pools.qrlDead;
        candles = state.demo.ohlcv.qrlDead[$('timeframe').value].candles.slice(-Number($('candleLimit').value));
        if (candles.length < 2) candles = state.demo.ohlcv.qrlDead.hour.candles; // too few day candles; fall back to hour
      } else {
        const candidates = state.pools.filter((p) => poolIsDead(p).isDead && p.address !== state.selected.address);
        if (candidates.length === 0) throw new Error('No dead pool in the current list. Turn on “Include dead pools” and pick one directly.');
        deadPool = candidates[0];
        candles = await fetchCandles(deadPool.address, $('timeframe').value, Number($('candleLimit').value));
      }
      const opts = {
        capital: Number($('capital').value),
        feeRate: Number($('feeRate').value) / 100,
        slippageRate: Number($('slippageRate').value) / 100,
        strategy: state.strategy, ...state.strategyParams,
      };
      const dead = runBacktest(candles, opts);
      if (dead.error) throw new Error(dead.error);
      state.deadResult = dead;
      const r = state.result;
      const gap = r.totalReturnPct - dead.totalReturnPct;
      out.innerHTML = `
        <p><b>Same rule, dead pool ${esc(deadPool.name)}:</b>
        ${fmtPct(dead.totalReturnPct)} over ${dead.candles} candles, ${dead.tradeCount} trade${dead.tradeCount === 1 ? '' : 's'},
        max drawdown ${dead.maxDrawdownPct.toFixed(1)}%, end equity ${fmtUsd(dead.endEquity)}.</p>
        <p class="bias-callout"><b>The gap is ${fmtPct(gap)}.</b>
        Your pool returned ${fmtPct(r.totalReturnPct)}; the dead pool returned ${fmtPct(dead.totalReturnPct)} on the same rule.
        ${gap > 20 ? 'Most of this strategy’s apparent edge comes from picking a pool that survived.' : 'The rule held up about as well on a dead pool as on your pick.'}</p>`;
    } catch (err) {
      out.innerHTML = `<p class="muted">Comparison failed: ${esc(err.message)}</p>`;
    }
  });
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

async function lookupWallet() {
  const addr = $('walletInput').value.trim();
  const out = $('walletResult');
  if (!/^[A-Za-z0-9]{32,44}$/.test(addr)) {
    out.innerHTML = '<p class="muted">That does not look like a Solana address (32 to 44 base58 characters).</p>';
    return;
  }
  out.innerHTML = '<p class="muted">Looking up…</p>';
  try {
    if (state.mode !== 'live') {
      out.innerHTML = '<p class="muted">Wallet lookup needs the live proxy. Run the server with a CoinGecko API key, or deploy it, then try again.</p>';
      return;
    }
    const body = await api(`/api/wallet/${addr}`);
    const rows = (body.data || []).map((t) => {
      const a = t.attributes;
      return `<tr><td>${esc(a.name || t.id)}</td><td>${esc(a.symbol || '')}</td><td>${Number(a.balance || 0).toLocaleString()}</td><td>${fmtUsd(Number(a.value_usd || 0))}</td></tr>`;
    }).join('');
    if (!rows) {
      out.innerHTML = '<p class="muted">No token balances returned for this address.</p>';
      return;
    }
    out.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Token</th><th>Symbol</th><th>Balance</th><th>Value</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  } catch (err) {
    if (err.status === 404) {
      out.innerHTML = '<p class="muted">No token balances found for this address. It may be empty, or CoinGecko may not track it.</p>';
    } else {
      out.innerHTML = `<p class="muted">Lookup failed: ${esc(err.message)}</p>`;
    }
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
    $('modeBadge').textContent = `Demo data · fetched ${new Date(state.demo.fetchedAt).toLocaleDateString()} from CoinGecko`;
    $('modeBadge').classList.add('demo');
  } else {
    $('modeBadge').textContent = 'Live data · CoinGecko Pro API';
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
}

init();
