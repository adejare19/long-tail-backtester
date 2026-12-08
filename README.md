# Long Tail — Solana DEX Strategy Backtester

Test a trading rule on real Solana pool history, **including the pools that died**. Most backtesters only show you the survivors, so every strategy looks better than it is. This one shows the bias: a dead-pool toggle, a dead-pool comparison, and fees and slippage on every result.

Built for the **Superteam Earn Long Tail track: Trading and Financial Markets with CoinGecko Data**.

## What it does

1. **Pick a Solana pool** — trending pools, top pools by volume, or search by token. A transparent rule flags dead pools (no trades in 24h, reserve under $1,000, or price down 90%+ from its 30-day high).
2. **Pick a strategy** — Buy and Hold (the baseline), Buy the Dip, or Momentum Breakout. Each rule has plain-language parameters.
3. **Run the backtest** on real historical OHLCV candles (hour or day). Signals are computed on a candle's close and execute at the next candle's open, so the test cannot peek at the future. Taker fee (default 0.05%) and slippage (default 0.1%) apply on every fill.
4. **See the results** — equity curve, total return, return vs Buy and Hold, max drawdown, win rate, trade count, fees paid, slippage cost, and a full trades table.
5. **Check the bias** — run the same rule on a dead pool and compare. The gap between the two is the survivorship bias, shown in plain numbers.
6. **Wallet view** — paste a Solana address to see its token balances, priced live from CoinGecko. Read-only; nothing is signed.

## Quick start

```bash
git clone <this repo>
cd long-tail
npm install   # no dependencies; this only verifies the package
npm test      # 14 unit tests: backtest engine + proxy
npm start     # serves the app on http://localhost:3000
```

Open http://localhost:3000. Without an API key the app runs on **bundled demo data** (real CoinGecko responses fetched 2026-12-08, clearly labelled). To use live data:

```bash
cp .env.example .env
# put your CoinGecko Pro API key in .env as COINGECKO_API_KEY
npm start
```

The key is read from the environment only. It is never committed, never logged, and never sent to the browser. The proxy holds it server-side.

## Deploy (free)

- **Proxy + front end together:** connect this repo on [Render](https://render.com) and deploy from `render.yaml` (free tier). Set `COINGECKO_API_KEY` in the Render dashboard, Environment tab. The same service serves the front end and the API.
- **Front end only:** the `public/` folder is static. Deploy it on GitHub Pages or Netlify, and point it at a running proxy, or use the bundled demo data as-is.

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
| `GET /onchain/networks/solana/wallets/{address}` | Read-only wallet balances |

The browser never calls CoinGecko directly. A small Node.js proxy (`server.js`, zero dependencies) holds the API key server-side, forwards only the routes above, and caches responses for 60 seconds. Responses are cached in the demo data file (`public/demo-data.json`, assembled by `scripts/build-demo-data.mjs` from real API responses) so the app works end to end without a key. Data is attributed to CoinGecko wherever it is shown.

## How Solana is used

All markets are Solana onchain pools (Raydium, PumpSwap, Orca and others), priced in SOL and USDC. Pool addresses are Solana addresses. The wallet view reads Solana token balances onchain. The backtest runs on real Solana pool history, including pools that have since died, which CoinGecko keeps. No funds move and nothing is signed; the tool is for research.

## How the backtest works

- **Execution:** signal on close, fill at next open. Final exit at the last close if still holding.
- **Costs:** taker fee on every fill (default 0.05%), slippage against the trader on every fill (default 0.1%), both adjustable.
- **Position:** one position at a time, all in, no leverage, no shorting.
- **Metrics:** total return, return vs Buy and Hold, max drawdown, win rate, trade count, total fees, total slippage cost.
- **Bad data:** candles with zero or negative prices are dropped, not trusted. The QRL pool in the demo data contains a real $36.11 high tick on a $0.0001 token; signals use closes only, so stray highs cannot trigger trades.

The engine is pure JavaScript with no dependencies (`public/backtest.mjs`) and is unit-tested against a fixed OHLCV fixture with hand-computed expected results (`tests/backtest.test.mjs`).

## Verified numbers from the demo data

Fetched 2026-12-08 from the live API. Reproduce with `node --test` and the demo data file.

| Pool | Rule | Result |
|---|---|---|
| SOL/USDC, day 30 | Hold | -31.75% (SOL fell from ~$86 to ~$60) |
| SOL/USDC, hour 100 | Breakout | +2.02%, 1 trade, max drawdown 4.54% |
| Poppy/SOL, hour 24 | Hold | +960.35% |
| Poppy/SOL, hour 24 | Buy the Dip | +70.00%, 4 trades, 75% win rate |
| QRL/SOL (dead), hour 5 | Hold | **-99.68%**, $1,000 became $3.25 |

The last row is the point of the tool: the same Buy and Hold that made 960% on Poppy lost 99.68% on the dead QRL pool. Test on survivors only and you never see that.

## Screenshots

Screenshots are in `docs/screenshots/` (captured from the running app; see the demo video for the same flows in motion).

## Demo video

Up to 3 minutes, showing: pick a pool, pick a rule, run the backtest, read the results, and run the dead-pool comparison. Link: _to be added at submission_.

## Attribution

Data by CoinGecko. Prices are historical and do not predict future returns. This tool is for research, not financial advice.
