/**
 * Portfolio Worker.
 *
 * Static files in ./public are served directly by Cloudflare. This script only runs for the
 * paths listed under `assets.run_worker_first` in wrangler.jsonc, which belong to the private
 * hospitality tracker:
 *
 *   /tracker/            the tracker page (owner only)
 *   /tracker/data.json   the latest edition, or ?d=YYYY-MM-DD for an earlier one (owner only)
 *   /api/tracker/ingest  POST endpoint the daily update job uses to store a new edition
 *
 * "Owner only" means the request must carry a valid Cloudflare Access token (JWT) for the email
 * in TRACKER_EMAIL. Cloudflare Access sits in front and shows the sign-in screen; this script
 * checks the token again, so the tracker stays hidden even if Access is switched off or
 * misconfigured. Anything that fails a check gets the normal 404 page, so the tracker's
 * existence is not revealed.
 *
 * Settings (Worker > Settings > Variables and Secrets):
 *   TEAM_DOMAIN           https://<team>.cloudflareaccess.com
 *   POLICY_AUD            the Access application's AUD tag
 *   TRACKER_EMAIL         the one email address allowed to view the tracker
 *   TRACKER_INGEST_TOKEN  (secret) long random string the update job sends as a Bearer token
 * Binding:
 *   TRACKER_KV            KV namespace holding the editions
 */

const EDITION_TTL = 60 * 60 * 24 * 400; // keep each day's edition for about 13 months
const MAX_INDEX = 400;
const MAX_BODY = 512 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/tracker/ingest') return ingest(request, env);
    if (path === '/tracker' || path.startsWith('/tracker/')) {
      const ok = await isOwner(request, env);
      if (!ok) return notFound(request, env);
      if (path === '/tracker/data.json') return data(url, env);
      return privateAsset(request, env, path === '/tracker' ? '/tracker/' : null);
    }
    if (path.startsWith('/api/tracker/')) return notFound(request, env);
    return env.ASSETS.fetch(request);
  },
};

/* ---------------- access check ---------------- */

let jwksCache = { at: 0, url: '', keys: [] };

async function getKeys(teamDomain, force) {
  const url = teamDomain + '/cdn-cgi/access/certs';
  if (!force && jwksCache.url === url && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error('certs ' + res.status);
  const body = await res.json();
  jwksCache = { at: Date.now(), url, keys: Array.isArray(body.keys) ? body.keys : [] };
  return jwksCache.keys;
}

function b64urlBytes(s) {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64urlJson(s) { return JSON.parse(new TextDecoder().decode(b64urlBytes(s))); }

function readToken(request) {
  const h = request.headers.get('Cf-Access-Jwt-Assertion');
  if (h) return h.trim();
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : '';
}

export async function verifyAccessJwt(token, env) {
  const teamDomain = String(env.TEAM_DOMAIN || '').trim().replace(/\/+$/, '');
  const aud = String(env.POLICY_AUD || '').trim();
  const allowed = String(env.TRACKER_EMAIL || '').trim().toLowerCase();
  if (!teamDomain.startsWith('https://') || !aud || !allowed || !token) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { return false; }
  if (header.alg !== 'RS256' || !header.kid) return false;

  let keys = await getKeys(teamDomain, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { keys = await getKeys(teamDomain, true); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) return false;

  const key = await crypto.subtle.importKey(
    'jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'],
  );
  const signed = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), signed);
  if (!valid) return false;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < now - 30) return false;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) return false;
  if (payload.iss !== teamDomain) return false;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return false;
  return String(payload.email || '').toLowerCase() === allowed;
}

async function isOwner(request, env) {
  try { return await verifyAccessJwt(readToken(request), env); } catch { return false; }
}

/* ---------------- responses ---------------- */

async function notFound(request, env) {
  const page = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
  const headers = new Headers(page.headers);
  for (const [k, v] of Object.entries(PRIVATE_HEADERS)) headers.set(k, v);
  return new Response(page.body, { status: 404, headers });
}

async function privateAsset(request, env, redirectTo) {
  if (redirectTo) return Response.redirect(new URL(redirectTo, request.url).toString(), 301);
  const res = await env.ASSETS.fetch(request);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(PRIVATE_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...PRIVATE_HEADERS, ...extra },
  });
}

async function data(url, env) {
  if (!env.TRACKER_KV) return json({ error: 'storage not configured' }, 503);
  const d = url.searchParams.get('d');
  if (d && !DATE_RE.test(d)) return json({ error: 'bad date' }, 400);
  const [edition, index] = await Promise.all([
    env.TRACKER_KV.get(d ? 'edition:' + d : 'latest', 'json'),
    env.TRACKER_KV.get('index', 'json'),
  ]);
  if (!edition) return json({ error: 'no edition', editions: index || [] }, 404);
  return json({ ...edition, editions: index || [] });
}

/* ---------------- ingest ---------------- */

async function sha256(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}
async function sameSecret(a, b) {
  // Compare digests so timing does not depend on where the strings first differ.
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const CATEGORIES = ['opening', 'pipeline', 'deal', 'brand', 'market', 'people'];
const REGIONS = ['GCC', 'Asia'];

export function validateEdition(e) {
  const errors = [];
  if (!e || typeof e !== 'object') return ['body must be a JSON object'];
  if (!DATE_RE.test(e.edition || '')) errors.push('edition must be YYYY-MM-DD');
  if (!Array.isArray(e.items) || e.items.length === 0) errors.push('items must be a non-empty array');
  (e.items || []).forEach((it, i) => {
    if (!it || typeof it.title !== 'string' || !it.title.trim()) errors.push(`items[${i}].title missing`);
    if (!CATEGORIES.includes(it && it.category)) errors.push(`items[${i}].category must be one of ${CATEGORIES.join(', ')}`);
    if (!REGIONS.includes(it && it.region)) errors.push(`items[${i}].region must be GCC or Asia`);
    if (!it || !it.source || !/^https:\/\//.test(it.source.url || '')) errors.push(`items[${i}].source.url must be https`);
  });
  return errors.slice(0, 20);
}

async function ingest(request, env) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405, { Allow: 'POST' });
  const expected = String(env.TRACKER_INGEST_TOKEN || '');
  const auth = request.headers.get('Authorization') || '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (expected.length < 32 || !given || !(await sameSecret(given, expected))) {
    return json({ error: 'unauthorised' }, 401);
  }
  if (!env.TRACKER_KV) return json({ error: 'storage not configured' }, 503);

  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) return json({ error: 'too large' }, 413);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let edition;
  try { edition = JSON.parse(text); } catch { return json({ error: 'invalid JSON' }, 400); }
  const errors = validateEdition(edition);
  if (errors.length) return json({ error: 'invalid edition', details: errors }, 422);

  edition.received_at = new Date().toISOString();
  delete edition.editions;
  const body = JSON.stringify(edition);
  const index = (await env.TRACKER_KV.get('index', 'json')) || [];
  const next = [edition.edition, ...index.filter((d) => d !== edition.edition)].sort().reverse().slice(0, MAX_INDEX);

  await env.TRACKER_KV.put('edition:' + edition.edition, body, { expirationTtl: EDITION_TTL });
  if (next[0] === edition.edition) await env.TRACKER_KV.put('latest', body);
  await env.TRACKER_KV.put('index', JSON.stringify(next));
  return json({ ok: true, edition: edition.edition, items: edition.items.length });
}
