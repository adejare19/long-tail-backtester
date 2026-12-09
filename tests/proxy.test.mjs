/**
 * Tests for the proxy server.
 * Run: node --test tests/proxy.test.mjs
 *
 * The proxy is tested against a local stub upstream (COINGECKO_BASE_URL),
 * so no API key and no network are needed. The stub records the request
 * headers, proving the proxy attaches the key header.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server.js';

function stubUpstream(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    handler(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, () => resolve({ server, port: server.address().port, seen }));
  });
}

async function withProxy(env, fn) {
  const oldEnv = { ...process.env };
  Object.assign(process.env, env);
  const { server, port, seen } = await stubUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'ok' }] }));
  });
  process.env.COINGECKO_BASE_URL = `http://127.0.0.1:${port}`;
  const proxy = createServer();
  await new Promise((resolve) => proxy.listen(0, resolve));
  const proxyPort = proxy.address().port;
  try {
    await fn(proxyPort, seen);
  } finally {
    proxy.close();
    server.close();
    process.env = oldEnv;
  }
}

const get = (port, path) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body || '{}') }));
  }).on('error', reject);
});

test('health endpoint reports demo-only when no key is set', async () => {
  await withProxy({ COINGECKO_API_KEY: '' }, async (port) => {
    const r = await get(port, '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.demoOnly, true);
  });
});

test('without a key, API routes answer 503 with demoOnly', async () => {
  await withProxy({ COINGECKO_API_KEY: '' }, async (port) => {
    const r = await get(port, '/api/trending');
    assert.equal(r.status, 503);
    assert.equal(r.body.demoOnly, true);
  });
});

test('with a key, the proxy forwards to CoinGecko with the key header', async () => {
  await withProxy({ COINGECKO_API_KEY: 'test-key-123' }, async (port, seen) => {
    const r = await get(port, '/api/trending');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { data: [{ id: 'ok' }] });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/api/v3/onchain/networks/solana/trending_pools');
    assert.equal(seen[0].headers['x-cg-pro-api-key'], 'test-key-123');
  });
});

test('OHLCV route maps timeframe and limit, and rejects bad pool addresses', async () => {
  await withProxy({ COINGECKO_API_KEY: 'k' }, async (port, seen) => {
    const addr = 'GR2Fb1RPzX6xqwFEx1TF3hNAuckDhxvG21Vqf2yNz5JL';
    const r = await get(port, `/api/ohlcv/${addr}?timeframe=day&limit=30`);
    assert.equal(r.status, 200);
    assert.equal(seen[0].url, `/api/v3/onchain/networks/solana/pools/${addr}/ohlcv/day?limit=30`);
    const bad = await get(port, '/api/ohlcv/not-an-address');
    assert.equal(bad.status, 404);
  });
});

test('token-price route maps a mint to the simple price endpoint', async () => {
  await withProxy({ COINGECKO_API_KEY: 'k' }, async (port, seen) => {
    const mint = '6SjiDj8z9BrMdUCiYAYbJ4pqGM2ofpgWpKd8fuTG1qu8';
    const r = await get(port, `/api/token-price/${mint}`);
    assert.equal(r.status, 200);
    assert.equal(seen[0].url, `/api/v3/simple/token_price/solana?contract_addresses=${mint}&vs_currencies=usd`);
  });
});

test('the old wallet route is gone (it pointed at an Enterprise-only endpoint)', async () => {
  await withProxy({ COINGECKO_API_KEY: 'k' }, async (port, seen) => {
    const r = await get(port, '/api/wallet/8czoP6soutRWyhGRCGHVtsZGnfCxrN9w2qoq9fUbnsVf');
    assert.equal(r.status, 404);
    assert.equal(seen.length, 0);
  });
});

test('unknown API routes are rejected, not proxied', async () => {
  await withProxy({ COINGECKO_API_KEY: 'k' }, async (port, seen) => {
    const r = await get(port, '/api/v3/simple/price?ids=solana');
    assert.equal(r.status, 404);
    assert.equal(seen.length, 0);
  });
});

test('static files are served, including the front end', async () => {
  await withProxy({ COINGECKO_API_KEY: '' }, async (port) => {
    const res = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/' }, (r) => {
        let body = '';
        r.on('data', (c) => { body += c; });
        r.on('end', () => resolve({ status: r.statusCode, body }));
      }).on('error', reject);
    });
    assert.equal(res.status, 200);
    assert.match(res.body, /Long Tail/);
  });
});
