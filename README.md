# Long Tail: Solana DEX Strategy Backtester

Test a trading rule on real Solana pool history, **including the pools that died**. Most backtesters only show you the survivors, so every strategy looks better than it is. This one runs the same rule on a whole cohort of pools created in the same window, dead or alive, and reports the median, not the best case.

Built for the **Superteam Earn Long Tail track: Trading and Financial Markets with CoinGecko Data**. Built 8 to 9 December 2026, during the bounty window.

## What it does

1. **Pick a Solana pool**: trending pools, top pools by volume, or search by token. A transparent rule flags dead pools (no trades in 24h, reserve under $1,000, or price down 90%+ from its highest close). A separate flag warns of a possible honeypot when far more buyers than sellers appear in 24h.
2. **Pick a strategy**: Buy and Hold (the baseline), Buy the Dip, or Momentum Breakout. Each rule has plain-language parameters.
3. **Run the backtest** on real historical OHLCV candles (hour or day). Signals are computed on a candle's close and execute at the next candle's open, so the test cannot peek at the future. Taker fee and slippage apply on every fill, and the result shows the return before costs too, so you can see what the fees take.
4. **See the results**: equity curve, total return, return vs Buy and Hold, max drawdown, win rate, trade count, fees paid, slippage cost, and a full trades table. Every result carries its assumptions, its observation window, and warnings for small samples and for orders that are large against the pool reserve.
5. **Check the bias in the cohort lab**: the same rule runs on a cohort of pools created in one window (8 December 2026, 20:00 to 21:00 UTC), each observed over its first 5 hours with minute candles. Pools are kept whether they survived or not. The lab reports the median net return across all pools against the median on survivors only, the failure rate (dead plus never-traded, out of the whole sampled cohort), the catastrophic-loss count, and the drawdown distribution. Pools that never traded and pools with too few candles are shown as such, never hidden. If fewer than 10 pools have enough data, or the rule made no trades, it refuses a verdict and says so.

    The bundled cohort (1,200 pools sampled, fetched 9 December 2026) gives a real comparison. Only 35 pools had enough price data to backtest; 1,165 produced too few trades to judge, which is itself the finding: most new pools barely trade at all. Of the 35, 13 survived and 22 were dead at the end of their 5-hour window. Buy the Dip returned a median of -49.7% net across the pools with data and -49.8% on survivors only, so testing on survivors alone did not flatter this rule. The dip rule traded about as often on dead pools (median 3 trades) as on survivors (median 2), but its trades on dead pools roughly broke even (median -2.4%) while its trades on survivors lost heavily. Buy and Hold returned a median of -14.5% across the pools with data, and a median of +33.8% on the dead pools alone: a pool that pumps from near zero stays above its first price even after crashing 90% from its high. Gross (before costs) the dip median was -30.5%, so about 19 points of the loss is fees and slippage at the 1.25% fee and 1.0% slippage defaults. Seven of the 35 pools lost 90% or more. Median max drawdown was 60.8%. The rule made 100 trades in total, a median of 3 per pool.
6. **Wallet view**: paste a Solana address to see its SOL and SPL token balances, priced from CoinGecko where a price is known. Balances come from the public Solana RPC. Read-only; nothing is signed.

## Quick start

```bash
git clone https://github.com/adejare19/long-tail-backtester.git
cd long-tail-backtester
npm install   # no dependencies; this only verifies the package
npm test      # 29 unit tests: backtest engine, proxy, and cohort summary
npm start     # serves the app on http://localhost:3000
```

Open http://localhost:3000. Without an API key the app runs on **bundled demo data** (real CoinGecko responses fetched 2026-12-08, clearly labelled DEMO). To use live data:

```bash
cp .env.example .env
# put your CoinGecko Pro API key in .env as COINGECKO_API_KEY
npm start
```

The server loads `.env` itself on startup (Node 20.6 or later). The key is read from the environment only. It is never committed, never logged, and never sent to the browser. The proxy holds it server-side.

## Deploy (free)

- **Proxy and front end together:** connect this repo on [Render](https://render.com) and deploy from `render.yaml` (free tier). Set `COINGECKO_API_KEY` in the Render dashboard, Environment tab. The same service serves the front end and the API.
- **Front end only:** the `public/` folder is static. Deploy it on GitHub Pages or Netlify. The live demo at https://adejare19.github.io/long-tail-backtester/ runs on bundled demo data. To point a static deployment at a running proxy, set `window.LONG_TAIL_API_BASE` to the proxy URL before `app.js` loads, for example: `<script>window.LONG_TAIL_API_BASE = 'https://long-tail-proxy.onrender.com';</script>`

## How CoinGecko API is used

Every price, pool and candle comes from the CoinGecko Pro API onchain endpoints:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | Trending pool browser |
| `GET /onchain/networks/solana/pools?sort=h24_volume_usd_desc` | Top pools by volume |
| `GET /onchain/search/pools?query=` | Pool search by token |
| `GET /onchain/networks/solana/pools/{address}` | Pool detail |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}` | Historical candles for the backtest |
| `GET /onchain/networks/solana/tokens/{address}/pools` | All pools for one token |
| `GET /onchain/networks/solana/new_pools` | Cohort sampling (pools by creation time) |
| `GET /simple/token_price/solana` | Token prices for the wallet view |

The browser never calls CoinGecko directly for market data. A small Node.js proxy (`server.js`, zero dependencies) holds the API key server-side, forwards only the routes above, and caches responses for 60 seconds. Responses are cached in the demo data file (`public/demo-data.json`, assembled by `scripts/build-demo-data.mjs` from real API responses) so the app works end to end without a key. Data is attributed to CoinGecko wherever it is shown.

## How Solana is used

All markets are Solana onchain pools (Raydium, PumpSwap, Orca and others), priced in SOL and USDC. Pool addresses are Solana addresses. The wallet view reads SOL and SPL token balances from the public Solana RPC (`getBalance` and `getTokenAccountsByOwner`). The backtest runs on real Solana pool history, including pools that have since died, which CoinGecko keeps. No funds move and nothing is signed; the tool is for research.

## How the backtest works

- **Execution:** signal on close, fill at next open. Final exit at the last close if still holding. Exit costs are included in the final equity point and in max drawdown.
- **Costs:** taker fee on every fill (default 1.25%), slippage against the trader on every fill (default 1.0%), both adjustable. The result also shows the return before costs.
- **Fees, the honest version:** PumpSwap charges 1.25% on a freshly graduated pool, falling to 0.30% as market cap grows (pump.fun fee page, November 2026). Raydium charges 0.25%. Non-canonical PumpSwap pools charge 0.30%. The defaults assume a fresh PumpSwap graduate, the typical long-tail pool. A flat slippage rate cannot capture price impact in a thin pool, so the app warns when an order is more than 1% of the pool reserve.
- **Position:** one position at a time, all in, no leverage, no shorting.
- **Metrics:** total return, return before costs, return vs Buy and Hold, max drawdown, win rate, trade count, total fees, total slippage cost.
- **Bad data:** candles are sorted by time, duplicate timestamps are dropped, and candles with zero or negative prices are dropped, not trusted. The result reports how many were dropped. Results on fewer than 30 candles carry a small-sample warning.
- **Dip rule, exactly as implemented:** buy when the close falls a set percentage below the highest close since the last exit (or since the start). The reference high resets to the close of the candle in which an exit executes, so the rule cannot buy again immediately after a losing exit. Sell on a set recovery or after a maximum hold.

The engine is pure JavaScript with no dependencies (`public/backtest.mjs`) and is unit-tested against a fixed OHLCV fixture with hand-computed expected results (`tests/backtest.test.mjs`).

## The dead-pool rule, exactly as implemented

A pool looks dead when any of these hold: no trades in the last 24 hours, reserve under $1,000, or price down 90% or more from its highest close. The high used is the highest close, not the highest tick: a single bad tick must not decide the verdict. The demo QRL pool has a real $36.11 high tick on a $0.0001 token; the rule ignores it and uses the highest close instead, which still shows a 99.86% collapse.

Separately, a pool is flagged as a possible honeypot when it has at least 20 buyers in 24h but sellers are 5% or fewer of buyers. QRL is the demo example: 2,022 buyers against 15 sellers in 24h. That is a warning, not a death verdict: the exit the backtest assumes may be impossible.

## Verified numbers from the demo data

Fetched 2026-12-08 from the live API, at the default 1.25% fee and 1.0% slippage. Reproduce with `node --test` and the demo data file.

| Pool | Rule | Result |
|---|---|---|
| SOL/USDC, day 30 | Hold | -34.57% (SOL fell from about $86 to about $60) |
| SOL/USDC, hour 100 | Breakout | -2.19%, 1 trade, max drawdown 6.53% |
| Poppy/SOL, hour 24 | Hold | +916.58% (only 24 candles: small-sample warning) |
| Poppy/SOL, hour 24 | Buy the Dip | +43.62%, 4 trades, 75% win rate (only 24 candles: small-sample warning) |
| QRL/SOL (dead), hour 5 | Hold | **-99.69%**, $1,000 became $3.11 (only 5 candles: small-sample warning) |
| QRL/SOL (dead), hour 5 | Buy the Dip | 0.00%, 0 trades: the rule never fired, so the capital sat in cash |

The last two rows are the point of the tool, and also its limit: a single dead pool cannot prove a bias. The cohort lab is where the claim is tested. At the old 0.05% fee and 0.1% slippage the Poppy dip result was +70%; at the verified PumpSwap fee it is +43.62%. Costs are most of the story on long-tail pools.

## Screenshots

Screenshots will be added before submission. The demo video shows the same flows in motion.

## Demo video

Up to 3 minutes, showing: pick a pool, pick a rule, run the backtest, read the results, and run the cohort lab. Link: _to be added at submission_.

## Attribution

Data by CoinGecko. Prices are historical and do not predict future returns. This tool is for research, not financial advice.
