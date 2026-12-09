/**
 * Long Tail proxy server.
 *
 * A tiny Node.js server with zero dependencies:
 * - Serves the static front end from ./public.
 * - Proxies CoinGecko Pro API reads under /api/* with the server-side key,
 *   so the key never ships to the browser.
 *
 * The key comes from the COINGECKO_API_KEY environment variable. Set it on
 * your host (Render, Railway, Fly.io) or put it in a local .env file, which
 * the server loads itself on startup. Never commit a key. Without a key the
 * API routes answer 503 and the front end falls back to its bundled demo data.
 *
 * Run:  COINGECKO_API_KEY=xxx node server.js   (or: node server.js for demo-only mode)
 * Env:  PORT (default 3000), COINGECKO_API_KEY, COINGECKO_BASE_URL (tests only)
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Load .env when present (Node 20.6+). Never overrides variables that are
// already set, and never throws when there is no .env file.
try { process.loadEnvFile(); } catch { /* no .env file, use the environment as-is */ }

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = join(fileURLToPath(import.meta.url), '..', 'public');

// Read at request time, not module load, so tests can set env vars after import.
const apiKey = () => process.env.COINGECKO_API_KEY || '';
const baseUrl = () => process.env.COINGECKO_BASE_URL || 'https://pro-api.coingecko.com';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

// In-memory cache: 60 seconds per URL, to save API calls.
const cache = new Map();
const CACHE_TTL_MS = 60_000;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function isAllowedPath(pathname) {
  // Only the endpoints the front end needs. No open proxy.
  return (
    pathname === '/api/trending' ||
    pathname === '/api/top-pools' ||
    pathname === '/api/search' ||
    /^\/api\/pool\/[A-Za-z0-9]{32,44}$/.test(pathname) ||
    /^\/api\/ohlcv\/[A-Za-z0-9]{32,44}$/.test(pathname) ||
    /^\/api\/token-pools\/[A-Za-z0-9]{32,44}$/.test(pathname) ||
    /^\/api\/token-price\/[A-Za-z0-9]{32,44}$/.test(pathname)
  );
}

function upstreamFor(pathname, search) {
  const q = new URLSearchParams(search);
  if (pathname === '/api/trending') {
    return '/api/v3/onchain/networks/solana/trending_pools';
  }
  if (pathname === '/api/top-pools') {
    return '/api/v3/onchain/networks/solana/pools?sort=h24_volume_usd_desc&page=1';
  }
  if (pathname === '/api/search') {
    const query = q.get('q') || '';
    if (!query) return null;
    return `/api/v3/onchain/search/pools?query=${encodeURIComponent(query)}`;
  }
  const poolMatch = pathname.match(/^\/api\/pool\/([A-Za-z0-9]{32,44})$/);
  if (poolMatch) return `/api/v3/onchain/networks/solana/pools/${poolMatch[1]}`;
  const ohlcvMatch = pathname.match(/^\/api\/ohlcv\/([A-Za-z0-9]{32,44})$/);
  if (ohlcvMatch) {
    const timeframe = ['minute', 'hour', 'day'].includes(q.get('timeframe'))
      ? q.get('timeframe')
      : 'hour';
    const limit = Math.min(Math.max(Number(q.get('limit') || 100), 1), 1000);
    return `/api/v3/onchain/networks/solana/pools/${ohlcvMatch[1]}/ohlcv/${timeframe}?limit=${limit}`;
  }
  const tokenMatch = pathname.match(/^\/api\/token-pools\/([A-Za-z0-9]{32,44})$/);
  if (tokenMatch) return `/api/v3/onchain/networks/solana/tokens/${tokenMatch[1]}/pools`;
  const walletMatch = pathname.match(/^\/api\/token-price\/([A-Za-z0-9]{32,44})$/);
  if (walletMatch) return `/api/v3/simple/token_price/solana?contract_addresses=${walletMatch[1]}&vs_currencies=usd`;
  return null;
}

async function handleApi(req, res, pathname, search) {
  if (!isAllowedPath(pathname)) {
    sendJson(res, 404, { error: 'Unknown API route.' });
    return;
  }
  const API_KEY = apiKey();
  if (!API_KEY) {
    sendJson(res, 503, {
      error: 'CoinGecko API key is not configured on this server. Demo data is available in the app instead.',
      demoOnly: true,
    });
    return;
  }
  const upstream = upstreamFor(pathname, search);
  if (!upstream) {
    sendJson(res, 400, { error: 'Missing or invalid query parameter.' });
    return;
  }

  const cacheKey = upstream;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    sendJson(res, 200, hit.body);
    return;
  }

  let upstreamRes;
  try {
    upstreamRes = await fetch(baseUrl() + upstream, {
      headers: { 'x-cg-pro-api-key': API_KEY, accept: 'application/json' },
      redirect: 'manual',
    });
  } catch (err) {
    sendJson(res, 502, { error: `Upstream request failed: ${err.message}` });
    return;
  }
  const text = await upstreamRes.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    sendJson(res, 502, { error: 'Upstream returned a non-JSON response.' });
    return;
  }
  if (!upstreamRes.ok) {
    // Pass CoinGecko's own error through (rate limit, bad pool, etc.).
    sendJson(res, upstreamRes.status, { error: body?.status?.error_message || 'CoinGecko request failed.', status: upstreamRes.status });
    return;
  }
  cache.set(cacheKey, { at: Date.now(), body });
  sendJson(res, 200, body);
}

async function handleStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  rel = normalize(rel);
  if (rel.startsWith('..') || rel.includes('\0')) {
    res.writeHead(400);
    res.end('Bad path.');
    return;
  }
  const file = join(PUBLIC_DIR, rel);
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found.');
  }
}

export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Only GET is supported.' });
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, demoOnly: !apiKey() });
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url.pathname, url.search).catch((err) => {
        sendJson(res, 500, { error: `Proxy error: ${err.message}` });
      });
      return;
    }
    handleStatic(req, res, url.pathname).catch(() => {
      res.writeHead(500);
      res.end('Server error.');
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer();
  server.listen(PORT, () => {
    console.log(`Long Tail backtester on http://localhost:${PORT} (${apiKey() ? 'live CoinGecko' : 'demo-only, no API key'})`);
  });
}
