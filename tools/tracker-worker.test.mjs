// Tests for src/worker.js. Run with: node --test tools/
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto as crypto } from 'node:crypto';
import worker from '../src/worker.js';

const TEAM = 'https://example-team.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const EMAIL = 'owner@example.com';
const TOKEN = 'x'.repeat(48);

const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
const other = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);

globalThis.fetch = async (url) => {
  if (String(url) === TEAM + '/cdn-cgi/access/certs') return new Response(JSON.stringify({ keys: [jwk] }));
  throw new Error('unexpected fetch ' + url);
};

const b64 = (b) => Buffer.from(b).toString('base64url');
async function jwt(claims, key = privateKey, kid = 'k1') {
  const now = Math.floor(Date.now() / 1000);
  const h = b64(JSON.stringify({ alg: 'RS256', kid }));
  const p = b64(JSON.stringify({ iss: TEAM, aud: [AUD], email: EMAIL, exp: now + 600, iat: now, ...claims }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(h + '.' + p));
  return h + '.' + p + '.' + b64(sig);
}

function makeEnv(overrides = {}) {
  const kv = new Map();
  return {
    TEAM_DOMAIN: TEAM, POLICY_AUD: AUD, TRACKER_EMAIL: EMAIL, TRACKER_INGEST_TOKEN: TOKEN,
    ASSETS: { fetch: async (req) => new Response('asset:' + new URL(req.url).pathname, { headers: { 'Content-Type': 'text/html' } }) },
    TRACKER_KV: {
      get: async (k, type) => (kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => { kv.set(k, v); },
    },
    _kv: kv,
    ...overrides,
  };
}
const req = (path, init = {}) => new Request('https://site.example' + path, init);
const edition = (d, n = 1) => ({
  edition: d,
  summary: ['x'],
  items: Array.from({ length: n }, (_, i) => ({ title: 't' + i, category: 'deal', region: 'Asia', source: { url: 'https://a.example/' + i } })),
});

test('public pages pass straight through', async () => {
  const res = await worker.fetch(req('/index.html'), makeEnv());
  assert.equal(await res.text(), 'asset:/index.html');
});

test('tracker is a 404 without a token', async () => {
  const res = await worker.fetch(req('/tracker/'), makeEnv());
  assert.equal(res.status, 404);
  assert.equal(await res.text(), 'asset:/404.html');
  assert.match(res.headers.get('X-Robots-Tag'), /noindex/);
});

test('tracker opens for the owner, via header or cookie', async () => {
  const t = await jwt({});
  const a = await worker.fetch(req('/tracker/', { headers: { 'Cf-Access-Jwt-Assertion': t } }), makeEnv());
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('Cache-Control'), 'private, no-store');
  const b = await worker.fetch(req('/tracker/tracker.js', { headers: { Cookie: 'a=1; CF_Authorization=' + t } }), makeEnv());
  assert.equal(await b.text(), 'asset:/tracker/tracker.js');
});

test('tracker rejects other emails, wrong audience, wrong issuer, expired or forged tokens', async () => {
  const now = Math.floor(Date.now() / 1000);
  const bad = [
    await jwt({ email: 'someone@else.com' }),
    await jwt({ aud: ['other'] }),
    await jwt({ iss: 'https://evil.cloudflareaccess.com' }),
    await jwt({ exp: now - 120 }),
    await jwt({}, other.privateKey),
    await jwt({}, privateKey, 'unknown-kid'),
    'not.a.jwt',
  ];
  for (const t of bad) {
    const res = await worker.fetch(req('/tracker/', { headers: { 'Cf-Access-Jwt-Assertion': t } }), makeEnv());
    assert.equal(res.status, 404, t.slice(0, 20));
  }
});

test('tracker stays closed when settings are missing', async () => {
  const t = await jwt({});
  for (const k of ['TEAM_DOMAIN', 'POLICY_AUD', 'TRACKER_EMAIL']) {
    const res = await worker.fetch(req('/tracker/', { headers: { 'Cf-Access-Jwt-Assertion': t } }), makeEnv({ [k]: '' }));
    assert.equal(res.status, 404, k);
  }
});

test('ingest needs the bearer token', async () => {
  const env = makeEnv();
  const body = JSON.stringify(edition('2026-12-09'));
  for (const auth of [undefined, 'Bearer wrong', 'Basic ' + TOKEN]) {
    const headers = auth ? { Authorization: auth } : {};
    const res = await worker.fetch(req('/api/tracker/ingest', { method: 'POST', body, headers }), env);
    assert.equal(res.status, 401);
  }
  const short = await worker.fetch(req('/api/tracker/ingest', { method: 'POST', body, headers: { Authorization: 'Bearer abc' } }), makeEnv({ TRACKER_INGEST_TOKEN: 'abc' }));
  assert.equal(short.status, 401, 'a short token is never accepted');
  assert.equal(env._kv.size, 0);
});

test('ingest validates and stores editions; data.json serves latest and archive', async () => {
  const env = makeEnv();
  const post = (e) => worker.fetch(req('/api/tracker/ingest', { method: 'POST', body: JSON.stringify(e), headers: { Authorization: 'Bearer ' + TOKEN } }), env);
  const bad = await post({ edition: 'yesterday', items: [{ title: 'x', category: 'gossip', region: 'EU', source: { url: 'http://x' } }] });
  assert.equal(bad.status, 422);

  assert.equal((await post(edition('2026-12-08', 2))).status, 200);
  assert.equal((await post(edition('2026-12-09', 3))).status, 200);
  assert.equal((await post(edition('2026-12-07', 1))).status, 200, 'backfill keeps latest unchanged');

  const t = await jwt({});
  const h = { headers: { 'Cf-Access-Jwt-Assertion': t } };
  const latest = await (await worker.fetch(req('/tracker/data.json', h), env)).json();
  assert.equal(latest.edition, '2026-12-09');
  assert.equal(latest.items.length, 3);
  assert.deepEqual(latest.editions, ['2026-12-09', '2026-12-08', '2026-12-07']);
  const old = await (await worker.fetch(req('/tracker/data.json?d=2026-12-08', h), env)).json();
  assert.equal(old.items.length, 2);
  const none = await worker.fetch(req('/tracker/data.json?d=2020-01-01', h), env);
  assert.equal(none.status, 404);

  const anon = await worker.fetch(req('/tracker/data.json'), env);
  assert.equal(anon.status, 404, 'data is never served without a valid token');
});
