// Signed, expiring SESSION TOKENS — an optional hardening layer over the
// `x-user-id` bearer identity.
//
// WHY: on its own, `x-user-id` is a 96-bit crypto-random id that never expires
// and is not bound to anything the server signed — whoever holds it is that user,
// forever. A stateless, HMAC-signed, time-boxed token closes that: the client
// must present a token the SERVER minted for that id, and it stops working after
// `exp`. Stateless (no server-side session store) so it works unchanged across
// serverless instances.
//
// ROLLOUT: gated behind SESSION_TOKENS=true (default OFF → zero behaviour change,
// fully backward compatible). When ON, every authenticated request must carry a
// valid `x-session-token` whose subject matches `x-user-id`; login endpoints mint
// and return the token. Flipping the flag logs out existing sessions until they
// re-authenticate — deliberate for a security upgrade.
//
// SECRET: SESSION_TOKEN_SECRET must be set in any multi-instance / serverless
// deployment — a per-process random fallback would rotate on every cold start and
// invalidate everyone's token constantly. The fallback exists only so dev/test and
// single-process runs work without configuration.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SECRET_ENV = (typeof process !== 'undefined' && process.env && process.env.SESSION_TOKEN_SECRET) || null;
// Never ship a committed fallback secret (its tokens would be forgeable from
// source). Absent an env secret, use a random per-process one — unforgeable, but
// not stable across instances/restarts (see the SECRET note above).
const SECRET = SECRET_ENV || randomBytes(32).toString('hex');
const DEFAULT_TTL = Math.max(300, Number(process.env.SESSION_TOKEN_TTL_SECONDS) || 60 * 60 * 24 * 7); // default 7 days

export function sessionTokensEnabled() {
  return (typeof process !== 'undefined' && process.env && process.env.SESSION_TOKENS === 'true') || false;
}
export function sessionSecretConfigured() { return !!SECRET_ENV; }

if (sessionTokensEnabled() && !SECRET_ENV && typeof process !== 'undefined' && (process.env?.NODE_ENV === 'production' || process.env?.LIVE_MODE === 'true')) {
  console.warn('[session] SESSION_TOKENS is enabled but SESSION_TOKEN_SECRET is not set — tokens use a per-process random key and will be invalidated on every cold start (users logged out constantly). Set SESSION_TOKEN_SECRET to a long random value.');
}

function sign(data) { return createHmac('sha256', SECRET).update(data).digest('base64url'); }

// Mint a token for a user id. Format: base64url(JSON payload).base64url(HMAC).
export function issueSessionToken(uid, ttlSeconds = DEFAULT_TTL) {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, Number(ttlSeconds) || DEFAULT_TTL);
  const payload = { u: String(uid), iat: now, exp: now + ttl };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + sign(body);
}

// Verify a token → { uid, iat, exp } or null. Constant-time signature compare;
// rejects a missing/garbage/expired/tampered token without throwing.
export function verifySessionToken(token) {
  if (typeof token !== 'string' || token.length < 8 || token.length > 4096) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expect = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!payload || typeof payload.u !== 'string' || !payload.u) return null;
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(payload.exp) || payload.exp <= now) return null;
  return { uid: payload.u, iat: payload.iat, exp: payload.exp };
}
