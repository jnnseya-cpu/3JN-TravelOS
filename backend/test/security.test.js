// Security regression tests — lock in the fixes from the deep security audit so
// a future change can't silently reopen them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, scryptSync, randomBytes, createCipheriv } from 'node:crypto';

import app from '../src/server.js';
import { parseIntent } from '../src/intent.js';
import { plan } from '../src/planner.js';
import { createPaymentLink, createUser } from '../src/store.js';
import { issueSessionToken, verifySessionToken } from '../src/session.js';
import { processingFeeMinor } from '../../shared/constants.js';
import { safeFetchText, isPrivateAddress } from '../src/ssrf-fetch.js';

let server, base;
test('boot', async () => {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
async function api(method, path, { body, headers } = {}) {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(headers || {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  let json = null; try { json = await res.json(); } catch { /* */ }
  return { status: res.status, json };
}

// ---- DoS: oversized free-text is capped before the regex parser runs ----------
test('parser caps oversized text so a huge body cannot stall the event loop', () => {
  const huge = 'a '.repeat(5_000_000); // ~10 MB
  const t0 = Date.now();
  parseIntent(huge);
  plan({ text: huge, context: { currency: { code: 'GBP', symbol: '£', rateFromUSD: 0.79 }, country: 'GB' } });
  const ms = Date.now() - t0;
  assert.ok(ms < 1500, `parsing a 10MB input must be fast (was ${ms}ms) — proves the input is capped, not scanned whole`);
});

// ---- DoS: booking endpoints reject attacker-sized arrays ----------------------
test('/api/booking/validate rejects an oversized travellers array (no CPU/heap amplification)', async () => {
  const big = Array.from({ length: 100000 }, () => ({}));
  const r = await api('POST', '/api/booking/validate', { body: { travellers: big, international: true } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'too-many-travellers');
});
test('/api/booking/requirements rejects an oversized components array', async () => {
  const big = Array.from({ length: 100000 }, (_, i) => `c${i}`);
  const r = await api('POST', '/api/booking/requirements', { body: { components: big } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'too-many-components');
});

// ---- Auth: the precheck PIN-oracle endpoint is rate-limited --------------------
test('/api/auth/precheck is throttled (no unthrottled PIN brute-force / email enumeration)', async () => {
  let got429 = false;
  for (let i = 0; i < 40; i++) {
    const r = await api('GET', '/api/auth/precheck?email=probe@x.co&pin=wrong', { headers: { 'x-forwarded-for': '203.0.113.77' } });
    if (r.status === 429) { got429 = true; break; }
  }
  assert.ok(got429, 'repeated precheck attempts from one IP must eventually be rate-limited (429)');
});

// ---- Injection: BitriPay currency is validated (no qrData breakout) ------------
test('createPaymentLink sanitises currency to ISO-4217, blocking onclick breakout', () => {
  const u = createUser({ name: 'Merchant', role: 'merchant' });
  const r = createPaymentLink(u.id, { amountMinor: 1000, currency: "'),alert(document.cookie),('", description: 'x' });
  assert.ok(r.ok !== false, 'link created');
  assert.equal(r.link.currency, 'GBP', 'malformed currency falls back to GBP');
  assert.ok(!/[()']/.test(r.link.qrData), 'qrData contains no breakout characters');
});

// ---- Session tokens: sign / verify / tamper / expiry --------------------------
test('session token round-trips and binds to the user id', () => {
  const tok = issueSessionToken('u_abc123', 3600);
  const v = verifySessionToken(tok);
  assert.ok(v && v.uid === 'u_abc123', 'a freshly minted token verifies back to its subject');
  assert.ok(v.exp > Math.floor(Date.now() / 1000), 'token carries a future expiry');
});
test('session token rejects tampering and garbage (no forgery / id swap)', () => {
  const tok = issueSessionToken('u_abc123', 3600);
  assert.equal(verifySessionToken(tok + 'x'), null, 'a flipped signature byte is rejected');
  assert.equal(verifySessionToken(tok.slice(0, -4)), null, 'a truncated token is rejected');
  // Swap the payload for a different uid but keep the old signature → must fail.
  const forgedBody = Buffer.from(JSON.stringify({ u: 'u_victim', iat: 0, exp: 9999999999 })).toString('base64url');
  assert.equal(verifySessionToken(forgedBody + '.' + tok.split('.')[1]), null, 'a re-pointed payload with a stale signature is rejected');
  for (const bad of ['', 'x', 'a.b', null, undefined, 123, 'a'.repeat(5000)]) assert.equal(verifySessionToken(bad), null);
});
test('session token with a valid signature but past expiry is rejected', async () => {
  process.env.SESSION_TOKEN_SECRET = 'unit-test-secret-abc';
  const s = await import('../src/session.js?fresh=exp');
  const body = Buffer.from(JSON.stringify({ u: 'u1', iat: 1, exp: 2 })).toString('base64url'); // exp in 1970
  const sig = createHmac('sha256', 'unit-test-secret-abc').update(body).digest('base64url');
  assert.equal(s.verifySessionToken(body + '.' + sig), null, 'an expired token is rejected even with a valid HMAC');
  // And a live token from the same module still verifies.
  assert.ok(s.verifySessionToken(s.issueSessionToken('u1', 600)), 'a non-expired token from the same secret verifies');
  delete process.env.SESSION_TOKEN_SECRET;
});
test('when SESSION_TOKENS is on, an identified request without a valid token is 401', async () => {
  process.env.SESSION_TOKENS = 'true';
  try {
    const u = createUser({ name: 'Session User', email: `sess_${Date.now()}@ex.co` });
    const noTok = await api('GET', `/api/account/${u.id}`, { headers: { 'x-user-id': u.id } });
    assert.equal(noTok.status, 401, 'x-user-id without a session token is refused');
    assert.equal(noTok.json.error, 'session-invalid');
    const bad = await api('GET', `/api/account/${u.id}`, { headers: { 'x-user-id': u.id, 'x-session-token': 'not-a-real-token' } });
    assert.equal(bad.status, 401, 'a bogus token is refused');
    const good = await api('GET', `/api/account/${u.id}`, { headers: { 'x-user-id': u.id, 'x-session-token': issueSessionToken(u.id) } });
    assert.notEqual(good.status, 401, 'a valid matching token passes session enforcement');
    // A token minted for a DIFFERENT user must not authorise this id.
    const wrong = await api('GET', `/api/account/${u.id}`, { headers: { 'x-user-id': u.id, 'x-session-token': issueSessionToken('someone-else') } });
    assert.equal(wrong.status, 401, 'a token for another subject is refused');
  } finally {
    delete process.env.SESSION_TOKENS; // never leak the flag to later tests
  }
});
test('public (unauthenticated) requests are unaffected when SESSION_TOKENS is on', async () => {
  process.env.SESSION_TOKENS = 'true';
  try {
    const r = await api('GET', '/api/health');
    assert.ok(r.status === 200 || r.status === 404, 'a no-identity request is not gated by session enforcement');
  } finally { delete process.env.SESSION_TOKENS; }
});

// ---- PII at rest: v2 per-record salt + v1 backward compatibility --------------
test('PII encryption uses a per-record salt (v2) and still decrypts legacy v1', async () => {
  process.env.DATA_ENCRYPTION_KEY = 'pii-unit-test-key';
  const pii = await import('../src/pii.js?fresh=pii');
  assert.ok(pii.piiEncryptionEnabled(), 'key present → encryption active');
  const a = pii.encField('P1234567');
  const b = pii.encField('P1234567');
  assert.ok(a.startsWith('enc:v2:') && b.startsWith('enc:v2:'), 'new writes use the v2 per-record-salt format');
  assert.notEqual(a, b, 'the same plaintext encrypts to different ciphertext each time (random salt + IV)');
  assert.equal(pii.decField(a), 'P1234567', 'v2 round-trips');
  assert.equal(pii.encField(a), a, 'already-encrypted input is not double-wrapped');
  // Craft a legacy v1 blob (MASTER key, static salt) and confirm it still decrypts.
  const key = scryptSync('pii-unit-test-key', '3jn-pii-salt-v1', 32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update('LEGACY-PASSPORT', 'utf8'), c.final()]);
  const v1 = 'enc:v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  assert.equal(pii.decField(v1), 'LEGACY-PASSPORT', 'pre-upgrade v1 ciphertext remains readable');
  // A tampered v2 blob fails closed (returns the raw value, never throws).
  assert.equal(pii.decField('enc:v2:' + Buffer.from('garbage').toString('base64')), 'enc:v2:' + Buffer.from('garbage').toString('base64'));
  delete process.env.DATA_ENCRYPTION_KEY;
});

// ---- Payment processing fee: grossed up so the business nets the base ---------
test('processingFeeMinor grosses up so the net after the processor cut ≥ base', () => {
  assert.equal(processingFeeMinor(0), 0, 'no base → no fee');
  assert.equal(processingFeeMinor(-5), 0, 'negative base → no fee');
  for (const base of [1000, 5000, 42000, 250000]) {
    const fee = processingFeeMinor(base, { pct: 0.029, fixedMinor: 25 });
    assert.ok(fee > 0, `a positive base carries a fee (base ${base})`);
    // After the processor takes 2.9% + 25 of the WHOLE charged amount, the net
    // left must be at least the base (that is the whole point of the gross-up).
    const total = base + fee;
    const net = total - (total * 0.029 + 25);
    assert.ok(net >= base - 1, `net ${net.toFixed(0)} ≥ base ${base} (fee ${fee})`);
    // ...and it isn't wildly over-charged (within ~1 minor unit of exact).
    assert.ok(net <= base + 1.5, `net ${net.toFixed(0)} not far above base ${base}`);
  }
});

// ---- SSRF guard for live iCal calendar subscriptions -------------------------
test('SSRF guard blocks private/loopback/metadata hosts, bad schemes and ports', async () => {
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('169.254.169.254'), true, 'cloud metadata endpoint');
  assert.equal(isPrivateAddress('10.0.0.5'), true);
  assert.equal(isPrivateAddress('192.168.1.1'), true);
  assert.equal(isPrivateAddress('172.16.0.1'), true);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false, 'a public IP is allowed');
  const never = async () => { throw new Error('SSRF: must not fetch a blocked target'); };
  assert.equal((await safeFetchText('http://169.254.169.254/latest/meta-data/', { _fetch: never })).error, 'blocked-ip');
  assert.equal((await safeFetchText('http://10.1.2.3/cal', { _fetch: never })).error, 'blocked-ip');
  assert.equal((await safeFetchText('file:///etc/passwd', { _fetch: never })).error, 'bad-scheme');
  assert.equal((await safeFetchText('http://127.0.0.1:22/', { _fetch: never })).error, 'bad-port');
  // A public literal IP is allowed (stubbed fetch — never touches the network).
  const stub = async () => ({ ok: true, status: 200, headers: { get: () => null }, body: null, text: async () => 'BEGIN:VCALENDAR' });
  const ok = await safeFetchText('https://8.8.8.8/cal.ics', { _fetch: stub });
  assert.equal(ok.ok, true);
  assert.match(ok.text, /VCALENDAR/);
});

test('teardown', async () => { await new Promise((r) => server.close(r)); });
