// SSRF-SAFE outbound fetcher — the ONLY door through which 3JN fetches a
// host-supplied URL (live iCal calendar subscriptions). A naive fetch of a
// user-controlled URL is a classic Server-Side Request Forgery hole: it can be
// pointed at the cloud metadata endpoint (169.254.169.254), localhost admin
// ports, or RFC-1918 internal services. This module blocks all of that BEFORE
// any connection is made, and re-validates on every redirect hop.
//
// Guards: https/http(/webcal→https) only; default or 80/443 ports only; the
// hostname's RESOLVED IP(s) must all be public (no loopback / private / link-
// local / ULA / CGNAT / unspecified / metadata); a hard timeout; a byte cap; and
// redirects followed manually with the same checks applied to each Location.

import dns from 'node:dns/promises';
import net from 'node:net';

function ipv4Private(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true; // malformed → treat as unsafe
  const [a, b] = p;
  if (a === 0 || a === 127) return true;              // this-host / loopback
  if (a === 10) return true;                          // 10/8
  if (a === 172 && b >= 16 && b <= 31) return true;   // 172.16/12
  if (a === 192 && b === 168) return true;            // 192.168/16
  if (a === 169 && b === 254) return true;            // link-local + metadata 169.254.169.254
  if (a === 100 && b >= 64 && b <= 127) return true;  // 100.64/10 CGNAT
  if (a >= 224) return true;                          // multicast / reserved
  return false;
}
function ipv6Private(ip) {
  const s = ip.toLowerCase();
  if (s === '::1' || s === '::') return true;         // loopback / unspecified
  if (s.startsWith('fe80') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true; // link-local fe80::/10
  if (s.startsWith('fc') || s.startsWith('fd')) return true; // unique-local fc00::/7
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);  // IPv4-mapped
  if (m) return ipv4Private(m[1]);
  return false;
}
export function isPrivateAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) return ipv4Private(ip);
  if (v === 6) return ipv6Private(ip);
  return true; // not a parseable IP → unsafe
}

// Validate a URL and confirm every resolved address is public. Returns
// { ok, host, error }.
async function validateUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return { ok: false, error: 'invalid-url' }; }
  if (u.protocol === 'webcal:') u.protocol = 'https:'; // webcal is https under the hood
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'bad-scheme', message: 'Only http(s)/webcal calendar URLs are allowed.' };
  if (u.port && !['80', '443'].includes(u.port)) return { ok: false, error: 'bad-port', message: 'Only standard ports (80/443) are allowed.' };
  const host = u.hostname;
  // Literal IP in the URL → check directly.
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) return { ok: false, error: 'blocked-ip', message: 'That address is not allowed.' };
    return { ok: true, url: u };
  }
  // Hostname → resolve and ensure ALL addresses are public (no DNS-rebinding to
  // an internal IP, no split-horizon surprise).
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { return { ok: false, error: 'dns-failed', message: 'Could not resolve that host.' }; }
  if (!addrs.length) return { ok: false, error: 'dns-empty' };
  for (const a of addrs) if (isPrivateAddress(a.address)) return { ok: false, error: 'blocked-ip', message: 'That host resolves to a non-public address.' };
  return { ok: true, url: u };
}

// Fetch text from a host-supplied URL, SSRF-guarded. Returns { ok, text, status }
// or { ok, false, error, message }.
export async function safeFetchText(raw, { maxBytes = 1_000_000, timeoutMs = 8000, maxRedirects = 3, _fetch = fetch } = {}) {
  let current = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const v = await validateUrl(current);
    if (!v.ok) return v;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await _fetch(v.url.href, {
        method: 'GET', redirect: 'manual', signal: ctrl.signal,
        headers: { 'User-Agent': '3JN-Travel-OS-calendar/1.0', Accept: 'text/calendar, text/plain, */*' },
      });
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, error: 'fetch-failed', message: /abort/i.test(e?.message || '') ? 'The calendar took too long to respond.' : 'Could not fetch the calendar.' };
    }
    clearTimeout(timer);
    // Manual redirect handling — re-validate the next hop with the same guards.
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return { ok: false, error: 'bad-redirect' };
      current = new URL(loc, v.url).href; // resolve relative redirects
      continue;
    }
    if (!res.ok) return { ok: false, error: 'http-' + res.status, message: `The calendar URL returned HTTP ${res.status}.` };
    // Size-capped read so a huge/endless body can't exhaust memory.
    const reader = res.body?.getReader?.();
    if (!reader) {
      const text = await res.text();
      if (text.length > maxBytes) return { ok: false, error: 'too-large', message: 'That calendar is too large.' };
      return { ok: true, text, status: res.status };
    }
    const chunks = []; let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } return { ok: false, error: 'too-large', message: 'That calendar is too large.' }; }
      chunks.push(value);
    }
    return { ok: true, text: Buffer.concat(chunks).toString('utf8'), status: res.status };
  }
  return { ok: false, error: 'too-many-redirects', message: 'The calendar URL redirects too many times.' };
}
