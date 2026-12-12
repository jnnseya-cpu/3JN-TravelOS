// Security regression tests — lock in the fixes from the deep security audit so
// a future change can't silently reopen them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import app from '../src/server.js';
import { parseIntent } from '../src/intent.js';
import { plan } from '../src/planner.js';
import { createPaymentLink, createUser } from '../src/store.js';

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

test('teardown', async () => { await new Promise((r) => server.close(r)); });
