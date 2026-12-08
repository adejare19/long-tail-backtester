/**
 * Assemble public/demo-data.json from the raw CoinGecko responses in demo/.
 * Run: node scripts/build-demo-data.mjs
 *
 * The demo data is real API data fetched with the CoinGecko Pro API, trimmed
 * to the fields the front end needs. It lets the app run end to end even
 * when the proxy has no API key. Re-fetch with the helper and re-run this
 * script to refresh it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => JSON.parse(readFileSync(join(root, 'demo', f), 'utf8'));

function trimPool(p) {
  const a = p.attributes;
  return {
    address: a.address,
    name: a.name,
    dex: p.relationships?.dex?.data?.id || '',
    priceUsd: Number(a.base_token_price_usd),
    fdvUsd: Number(a.fdv_usd || 0),
    marketCapUsd: Number(a.market_cap_usd || 0),
    reserveUsd: Number(a.reserve_in_usd || 0),
    priceChange: a.price_change_percentage || {},
    volumeUsd: a.volume_usd || {},
    transactions: a.transactions || {},
    createdAt: a.pool_created_at,
    baseToken: p.relationships?.base_token?.data?.id?.replace('solana_', '') || '',
  };
}

function trimOhlcv(f) {
  const d = read(f);
  return {
    meta: d.meta || null,
    candles: d.data.attributes.ohlcv_list
      .map((c) => ({ t: c[0], o: c[1], h: c[2], l: c[3], c: c[4], v: c[5] }))
      .sort((a, b) => a.t - b.t),
  };
}

const trending = read('trending.json').data.slice(0, 10).map(trimPool);
const topPools = read('top-pools.json').data.slice(0, 10).map(trimPool);

const pools = {};
for (const [key, file] of [
  ['poppy', 'pool-poppy.json'],
  ['qrlDead', 'pool-qrl-dead.json'],
  ['solUsdc', 'pool-solusdc.json'],
]) {
  const d = read(file);
  pools[key] = trimPool(d.data);
}

const ohlcv = {
  poppy: { hour: trimOhlcv('ohlcv-poppy-hour.json'), day: trimOhlcv('ohlcv-poppy-day.json') },
  qrlDead: { hour: trimOhlcv('ohlcv-qrl-hour.json'), day: trimOhlcv('ohlcv-qrl-day.json') },
  solUsdc: { hour: trimOhlcv('ohlcv-solusdc-hour.json'), day: trimOhlcv('ohlcv-solusdc-day.json') },
};

const out = {
  fetchedAt: new Date().toISOString(),
  source: 'CoinGecko Pro API (onchain), fetched 2026-12-08',
  trending,
  topPools,
  pools,
  ohlcv,
};

writeFileSync(join(root, 'public', 'demo-data.json'), JSON.stringify(out, null, 2));
console.log(`Wrote public/demo-data.json (${JSON.stringify(out).length} bytes)`);
console.log(`Trending: ${trending.length}, top pools: ${topPools.length}`);
for (const [k, v] of Object.entries(ohlcv)) {
  console.log(`${k}: hour ${v.hour.candles.length} candles, day ${v.day.candles.length} candles`);
}
