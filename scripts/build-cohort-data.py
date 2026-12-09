#!/usr/bin/env python3
"""Fetch a cohort of Solana pools created in one window, for the survivorship-bias lab.

Method (no survival filter):
- Page the CoinGecko new_pools feed backwards until pool creation time falls
  before the window start. The feed lists pools by creation time, newest first,
  so pools enter the cohort by creation date alone, whether they survived or not.
- Take a systematic sample (every Nth pool in creation order) to reach about
  1,200 pools. Creation order has nothing to do with survival, so the sample is
  unbiased with respect to the outcome being studied.
- For each sampled pool, fetch OHLCV candles (timeframe given by
  --timeframe). The backtest window is each pool's first hours after
  creation, sliced later by scripts/run-cohort.mjs.

Caveats, stated honestly in the output file:
- The new-pools feed moves while paging (new pools are created constantly),
  so page boundaries shift and a few pools in the window may be missed. The
  cohort is a sample of the window, not an exhaustive census.
- Pools with no OHLCV response are kept and labelled insufficient data, not dropped.
- --traded-only is applied at fetch time on the trailing 24-hour
  transaction counts, which include activity after each pool's window.
  The sample therefore depends on later behaviour, not only on the window;
  the survivor/dead label in the lab is built from the window's own candles
  only, so the label stays time-consistent even though the sample is not.

Needs only a CoinGecko Pro API key in the environment: COINGECKO_API_KEY.
No key is read from any other place and none is written anywhere.

Run: python3 scripts/build-cohort-data.py --window-start 2026-12-08T20:00:00Z --window-end 2026-12-08T21:00:00Z --timeframe minute --target 1200 --traded-only
  (add --start-page N to jump straight to an old window instead of paging from the top)
Writes: demo/cohort-raw.json (raw fetch, for reproducibility; not shipped).
"""
import argparse
import json
import os
import urllib.parse
import urllib.request
from datetime import datetime, timezone

API_BASE = "https://pro-api.coingecko.com"


def call(path, params=None):
    """One CoinGecko Pro API read. Key comes only from COINGECKO_API_KEY."""
    key = os.environ.get("COINGECKO_API_KEY")
    if not key:
        raise SystemExit("Set COINGECKO_API_KEY in the environment (CoinGecko Pro API key).")
    url = API_BASE + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"x-cg-pro-api-key": key, "accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)

MAX_PAGES = 400


def parse_ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--window-start", default="2026-12-08T20:00:00Z")
    ap.add_argument("--window-end", default="2026-12-08T21:00:00Z")
    ap.add_argument("--start-page", type=int, default=1,
                    help="First new_pools page to fetch (use to jump straight to an old window).")
    ap.add_argument("--timeframe", default="minute", choices=["minute", "hour", "day"])
    ap.add_argument("--target", type=int, default=1200)
    ap.add_argument("--traded-only", action="store_true",
                    help="Sample only pools with at least one buy or sell recorded (trailing 24h counts at fetch time, so the filter uses later behaviour).")
    ap.add_argument("--out", default="demo/cohort-raw.json")
    args = ap.parse_args()

    start = parse_ts(args.window_start)
    end = parse_ts(args.window_end)
    seen = {}
    pages = 0
    for page in range(args.start_page, args.start_page + MAX_PAGES):
        data = call("/api/v3/onchain/networks/solana/new_pools", {"page": page})["data"]
        pages = page
        if not data:
            print(f"page {page}: empty, stopping")
            break
        for item in data:
            a = item["attributes"]
            addr = a["address"]
            if addr in seen:
                continue
            rel = item.get("relationships", {})
            a["_dex"] = rel.get("dex", {}).get("data", {}).get("id", "")
            a["_baseToken"] = rel.get("base_token", {}).get("data", {}).get("id", "").replace("solana_", "")
            seen[addr] = a
        last_created = parse_ts(data[-1]["attributes"]["pool_created_at"])
        if page % 25 == 0:
            print(f"page {page}: last created {data[-1]['attributes']['pool_created_at']}, seen {len(seen)}")
        if last_created < start:
            print(f"page {page}: reached before window start, stopping")
            break
    in_window = [
        a for a in seen.values()
        if start <= parse_ts(a["pool_created_at"]) < end
    ]
    in_window.sort(key=lambda a: a["pool_created_at"])
    print(f"pages fetched: {pages - args.start_page + 1}, unique pools seen: {len(seen)}, in window: {len(in_window)}")
    if args.traded_only:
        before = len(in_window)
        in_window = [
            a for a in in_window
            if (a.get("transactions", {}).get("h24", {}).get("buys", 0)
                + a.get("transactions", {}).get("h24", {}).get("sells", 0)) > 0
        ]
        print(f"traded-only filter: {before} -> {len(in_window)} pools with at least one trade")

    stride = max(1, len(in_window) // args.target)
    sampled = in_window[::stride][:args.target]
    print(f"stride {stride}, sampled {len(sampled)} pools")

    pools = []
    for i, a in enumerate(sampled):
        addr = a["address"]
        try:
            body = call(
                f"/api/v3/onchain/networks/solana/pools/{addr}/ohlcv/{args.timeframe}",
                {"limit": 1000},
            )
            candles = body["data"]["attributes"]["ohlcv_list"]
            ohlcv_error = None
        except Exception as exc:  # noqa: BLE001 - record and keep the pool
            candles = []
            ohlcv_error = str(exc)
        pools.append({
            "address": addr,
            "name": a["name"],
            "dex": a.get("_dex", ""),
            "createdAt": a["pool_created_at"],
            "priceUsd": a.get("base_token_price_usd"),
            "reserveUsd": a.get("reserve_in_usd"),
            "fdvUsd": a.get("fdv_usd"),
            "volumeUsd": a.get("volume_usd", {}),
            "transactions": a.get("transactions", {}),
            "priceChange": a.get("price_change_percentage", {}),
            "baseToken": a.get("_baseToken", ""),
            "ohlcv": candles,
            "ohlcvTimeframe": args.timeframe,
            "ohlcvError": ohlcv_error,
        })
        print(f"[{i + 1}/{len(sampled)}] {a['name']} {addr[:8]} created {a['pool_created_at']} candles {len(candles)}")

    out = {
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "windowStart": args.window_start,
        "windowEnd": args.window_end,
        "timeframe": args.timeframe,
        "tradedOnly": args.traded_only,
        "method": (
            "Pools created in the window, sampled systematically (every Nth pool in "
            "creation order) from the CoinGecko new_pools feed. No survival filter. "
            "The feed moves while paging, so this is a sample, not a census."
        ),
        "pagesFetched": pages,
        "inWindowFound": len(in_window),
        "inWindowTotal": before if args.traded_only else len(in_window),
        "sampled": len(sampled),
        "pools": pools,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1)
    print(f"Wrote {args.out} ({len(pools)} pools)")


if __name__ == "__main__":
    main()
