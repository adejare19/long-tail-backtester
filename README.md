# Long Tail: Solana DEX Strategy Backtester

Test a trading rule on real Solana pool history, **including the pools that died**. Most backtesters only show you the survivors, so every strategy looks better than it is. This one runs the same rule on a whole cohort of pools created in the same window, dead or alive, and reports the median, not the best case.

One finding, with its denominator: of 1,200 pools launched in one hour, only 38 (3.2%) were still trading in their fifth hour, and only 35 had enough price history to backtest. A survivors-only test of the breakout rule shows no gap at all: the median is 0% on survivors only and 0% across everything launched, because the rule made only 39 trades across 35 pools. A median on 35 pools is an observation, not a result.

Built for the **Superteam Earn Long Tail track: Trading and Financial Markets with CoinGecko Data**. Built 8 to 9 December 2026, during the bounty window.

## What it does

1. **Pick a Solana pool**: trending pools, top pools by volume, or search by token. A transparent rule flags dead pools (no trades in 24h, reserve under $1,000, or price down 90%+ from its highest close). A separate flag warns of a possible honeypot when far more buyers than sellers appear in 24h.
2. **Pick a strategy**: Buy and Hold (the baseline), Buy the Dip, or Momentum Breakout. Each rule has plain-language parameters.
3. **Run the backtest** on real historical OHLCV candles (hour or day). Signals are computed on a candle's close and execute at the next candle's open, so the test cannot peek at the future. Taker fee and slippage apply on every fill, and the result shows the return before costs too, so you can see what the fees take.
4. **See the results**: equity curve, total return, return vs Buy and Hold, max drawdown, win rate, trade count, fees paid, slippage cost, and a full trades table. Every result carries its assumptions, its observation window, and warnings for small samples and for orders that are large against the pool reserve.
5. **Check the bias in the cohort lab**: the same rule runs on a cohort of pools created in one window (8 December 2026, 20:00 to 21:00 UTC), each observed over its first 5 hours with minute candles. Pools are kept whether they survived or not. The lab reports the median net return across all pools against the median on survivors only, the gap as one number, trades per group, and entered-only medians (pools the rule actually entered), the three buckets (backtested, near-dead by reserve at fetch time, unknown) each with its denominator, the catastrophic-loss count, and the drawdown distribution. There is no single headline failure rate: most pools are unclassified, so a rate without its denominator misleads. Pools that never traded and pools with too few candles are shown as such, never hidden. If fewer than 10 pools have enough data, fewer than 3 survivors or fewer than 3 dead pools, or the rule made no trades, it refuses a verdict and says so. A toggle switches the comparison between "survivors only" and "everything launched" and shows the gap as one number.

    The bundled cohort (1,200 pools sampled, fetched 9 December 2026) gives a real comparison. Only 35 pools had enough price data to backtest; 1,165 had too little price history to judge, which is insufficient coverage, not proof the pools did not trade: CoinGecko omits minutes with no trades, so few candles means few trading minutes. Of the 1,165, 462 had reserves under $1,000 at fetch time (near-dead by the project's own threshold, 264 under $100), 1 had no reserve data at all, and 702 had reserves of $1,000 or more. Of the 35 backtested, 5 survived and 30 were dead at the end of their 5-hour window by the window's own candles, so 85.7% of the pools with data were dead and 14.3% survived. A pool needed 30 or more minute candles in its first 5 hours to qualify, so only the most active pools were backtested; that is itself a selection effect, so the 85.7% describes the most active pools, not all new pools.

    The survival curve classifies all 1,200 pools, not just the 35: a pool counts as alive in an hour if it has at least one trading minute in that hour. Hour 1: 1,199 of 1,200 (99.9%). Hour 2: 108 (9.0%). Hour 3: 76 (6.3%). Hour 4: 44 (3.7%). Hour 5: 38 (3.2%). Nearly every pool trades in its first hour, then the market goes quiet.

    Buy the Dip returned a median of -49.7% net across the pools with data, -49.8% on survivors only, and -43.1% on dead pools, a gap of -0.1 points: testing on survivors alone did not flatter this rule. The rule made 100 trades in total, 16 on survivors and 84 on dead pools, so the dead pools were not starved of trades. It entered 30 of the 35 pools (4 of 5 survivors, 26 of 30 dead). Counted only on pools it entered, the median is -56.7% across all pools, -54.6% on survivors and -57.0% on dead pools. Buy and Hold returned a median of -14.5% across the pools with data, -14.5% on survivors and -29.4% on dead pools. Gross (before costs) the dip median was -30.5%, so about 19 points of the loss is fees and slippage at the 1.25% fee and 1.0% slippage defaults. Seven of the 35 pools lost 90% or more. Median max drawdown was 60.8%. The rule made 100 trades in total, a median of 3 per pool.

    Momentum Breakout (lookback 20 candles, stop loss 5%) returned a median of 0% across all pools, 0% on survivors and 0% on dead pools, a gap of 0 points. The zero is not a good result: the rule made only 39 trades across 35 pools, 3 on survivors and 36 on dead pools, and entered only 22 pools (1 survivor, 21 dead). Counted only on pools it entered, the median is -9.5% across all pools, -34.5% on the single survivor it entered, and -8.7% on dead pools. The breakout returns on dead pools include a few huge percentage gains from near-zero prices (over 1,000,000% in one case), which is why the median, not the mean, is the reported number.

    A median on 35 pools is an observation, not a result. The verdict says so next to the number.
6. **Wallet view**: paste a Solana address to see its SOL and SPL token balances, priced from CoinGecko where a price is known. Balances come from the public Solana RPC. Read-only; nothing is signed.

## Quick start

```bash
git clone https://github.com/adejare19/long-tail-backtester.git
cd long-tail-backtester
npm install   # no dependencies; this only verifies the package
npm test      # 47 unit tests: backtest engine, proxy, and cohort summary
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
- **Breakout rule, exactly as implemented:** buy when the close breaks above the highest close of the previous lookback candles (default 20). Sell when the close breaks below the lowest close of the previous lookback candles, or falls a set percentage below the entry price (stop loss, default 5%).

The engine is pure JavaScript with no dependencies (`public/backtest.mjs`) and is unit-tested against a fixed OHLCV fixture with hand-computed expected results (`tests/backtest.test.mjs`).

## The dead-pool rule, exactly as implemented

Two contexts, two rules. Do not mix them.

**One pool, in the browser.** A pool looks dead when any of these hold: no trades in the last 24 hours, reserve under $1,000, or price down 90% or more from its highest close. The high used is the highest close, not the highest tick: a single bad tick must not decide the verdict. The demo QRL pool has a real $36.11 high tick on a $0.0001 token; the rule ignores it and uses the highest close instead, which still shows a 99.86% collapse.

When the data a leg needs is missing, the pool is unknown, not dead. Missing transaction counts, a missing reserve, or a missing price can never prove anything: a pool that reports nothing is unknown, while a pool that reports an explicit zero (zero trades, zero reserve) is dead on that leg. One confirmed dead leg is enough to call a pool dead even when another leg's data is missing.

**The cohort, in the lab.** The survivor/dead label is made from the window's own candles only, as of the end of each pool's five-hour window: dead when the last close is down 90% or more from the highest close in the window, or when no trading minute was recorded in the final hour. Reserve and 24-hour transaction counts are NOT part of that label, because they are fetch-time snapshots, taken about 5 to 6 hours after each pool was created, and 24-hour counts include activity after the window ended. They are kept as separate later-snapshot fields (`snapshotAt`, `ageAtSnapshotHours`, `snapshotStatus`, `snapshotBuys24`, `snapshotSells24`) and are never presented as five-hour outcomes. The reserve-based buckets in the lab ("near-dead by reserve") are labelled "at fetch time", and the sample filter `--traded-only` was also applied at fetch time, so the sample itself depends on later behaviour: a pool that traded only after its window still entered the cohort. The survival curve is candle-based too: alive in an hour means at least one trading minute in that hour, with no 30-candle threshold, so all 1,200 pools are classified. One caveat remains: 164 pools were created late enough that their five-hour window runs past the fetch time, so the final minutes of their windows are unobserved; the label is judged on the data observed up to the fetch.

Separately, a pool is flagged as a possible honeypot when it has at least 20 buyers in 24h but sellers are 5% or fewer of buyers. QRL is the demo example: 2,022 buyers against 15 sellers in 24h. That is a warning, not a death verdict: the exit the backtest assumes may be impossible.

## Reproducing the cohort

The bundled cohort (`public/cohort-data.json`) is built from the raw fetch in `demo/cohort-raw.json`, which is not shipped (2.86 MB). `demo/cohort-seed.json` is the small committed check: window, method, the three bucket counts with denominators, the survival curve, trades per group, entered-only medians, the breakout block, and all 35 backtested pools, so a judge can verify the counts without the raw dump. To rebuild the cohort from scratch, fetch it again and recompute:

```bash
export COINGECKO_API_KEY=<your CoinGecko Pro key>
python3 scripts/build-cohort-data.py --window-start 2026-12-08T20:00:00Z --window-end 2026-12-08T21:00:00Z --timeframe minute --target 1200 --traded-only
node scripts/run-cohort.mjs   # writes public/cohort-data.json from demo/cohort-raw.json
```

The builder needs only `COINGECKO_API_KEY` in the environment and talks to the CoinGecko Pro API directly. The new-pools feed moves while paging, so a fresh fetch is a new sample of the same window, not a byte-identical copy. The `--traded-only` filter is applied at fetch time on the trailing 24-hour transaction counts, so a fresh sample depends on later behaviour, not only on the window. The survivor/dead label, by contrast, is built from the window's own candles only (see the dead-pool rule above).

Coarser candles were tried to increase the number of testable pools: aggregating the minute candles into 5-minute bars gives 35 pools with 12 or more bars and 45 with 10 or more; hourly bars give 12 pools with 5 bars and 39 with 4. Not enough to change the design, so the 5-hour window with minute candles stands, and the survival curve covers the other 1,165 pools instead.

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
