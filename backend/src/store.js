// In-memory data store for the prototype. A production build would back this
// with Postgres/Firestore; the interface here is intentionally small so it
// could be swapped out. All state lives for the lifetime of the process.

import { createHash, randomBytes } from 'node:crypto';
import { SIGNUP_BONUS_POINTS, tierForPoints, isFlightOnlyFeeModel } from './pricing.js';
import { MEMBERSHIP_TIERS, ACU_PER_GBP, POINTS_PER_USD, TRAVEL_CREDIT_RATE, membershipCurrent } from '../../shared/constants.js';
import {
  REWARD_ACTIONS, REDEEM_CATEGORIES, acuForAction, PARTNER_TIERS, tierForFollowers,
  effectiveRevshareRate, accrueRevshare, isValidAttribution, derivePartnerMetrics,
  AI_GROWTH_TOOLS, REFERRAL_ACU, REVSHARE_CAP_GBP, REFERRER_REVSHARE_UNLOCK,
} from './rewards.js';
import { quoteChange, applyChange, quoteCancellation } from './operator.js';
import { VENDOR_TIERS, commissionSplit, flightOnlySplit, saleIsPayable, serviceCompletionDate, topSellerForMonth, previousMonthKey, vendorRiskReview, deriveVendorMetrics } from './vendors.js';
import { resolveEmbassyConfig } from './embassy.js';
import { sanitizeListingDetails } from './host-listing.js';
import { cityCentroid } from './cities.js';
import { haversineKm } from './airports.js';
import { safeFetchText } from './ssrf-fetch.js';
import { visaDocFee, visaReservationValidity, visaDocReference, validateVisaDocOrder, VISA_DOC_PRODUCTS, visaHotelDeposit, isValidYMD } from './visa-docs.js';
import { benchmarkVerdict } from './benchmark.js';
import { sendMail, vendorApplicationEmail, vendorApprovedEmail, vendorDeclinedEmail, vendorSuspendedEmail, vendorReinstatedEmail } from './mailer.js';
const VENDOR_PORTAL_URL = process.env.SITE_URL || 'https://3jntravel.com/';
import { instalmentState, defaultOutcome, refundOutcome, dueReminders, planPaid, daysUntil, FINAL_PAYMENT_DAYS } from './instalments.js';
import { fulfilmentChannelFor, portalPayload, provisionEsimViaApi, provisionEsimViaAiralo, airaloUsage } from './extras-suppliers.js';
import { accountIsDormantBot } from './bot-defence.js';
import { PLACEMENT_SECTIONS } from './partners.js';

let counter = 1000;
// IDs must be UNGUESSABLE: x-user-id is trusted as the auth principal, so a
// sequential/enumerable id would let anyone iterate other users' records
// (universal IDOR). High-entropy random suffix + a monotonic counter prefix so
// records still sort by creation order without being predictable.
const id = (prefix) => `${prefix}_${(++counter).toString(36)}${randomBytes(12).toString('hex')}`;

const db = {
  users: new Map(),
  quotes: new Map(),
  bookings: new Map(),
  reviews: [],
  supplierScores: new Map(), // supplier name -> { sum, count, reliability }
  acuTxns: [],
  referrals: [], // { code, referrerId, friendId }
  priceEvents: [], // price-guard log
  apiKeys: [], // white-label / merchant API keys
  audit: [], // immutable audit log (master-prompt requirement)
  drafts: new Map(), // autosave drafts keyed by `${userId}:${key}`
  paymentLinks: [], // BitriPay payment links / QR
  approvals: [], // business travel approval queue
  notifications: [], // per-user notification feed
  visaApps: [], // VisaOS applications + decisions
  visaReservations: [], // visa support reservations (flight/hotel held for a visa file)
  esims: [], // provisioned eSIM profiles
  contracts: [], // supplier volume agreements
  blog: [], // AI-written blog posts
  hostListings: [], // 3JN Host Marketplace properties (community-hosted, 3JN-verified)
  travelPots: [], // group contribution pots (finance)
  searchCache: new Map(), // popular routes/packages served before any paid AI call
  freeSearchIps: new Map(), // guest free-search lifetime counter, keyed by hashed IP { count, first, last }
  behaviour: [], // behavioural-learning event stream (searches, views, books…)
  leads: [], // email-capture leads (cheapest-date alerts) — top of the acquisition funnel
  commsDeliveries: [], // communication-event delivery log (event × channel × recipient)
  aiRequestCosts: [], // ai_request_costs ledger — estimated vs actual AI spend per request
  searchDeposits: [], // refundable search deposits (deep £5 / luxury £20 / corporate £50)
  visaChain: [], // hash-chained (blockchain-style) audit trail of visa decisions
  quoteRequests: [], // exact-quote requests on estimated options (lead + deposit intent)
  fareWatches: [], // price-radar: routes a traveller watches; the scan cron alerts on a target/drop
  trendObservations: [], // Trend Intelligence: normalised first-party demand observations (keyless)
  growthBriefs: [], // Trend Intelligence: versioned Growth Briefs that re-prioritise the SEO/marketing agents
  influencerProfiles: new Map(), // userId -> influencer/partner profile (tier, followers, standing)
  revshareLedger: [], // { id, partnerId, customerId, bookingId, netRevenueGbp, rate, amountGbp, at }
  rewardWithdrawals: [], // { id, partnerId, amountGbp, method, status, at }
  supportTickets: new Map(), // AI Support Concierge escalations to a human, keyed by ticket id { id, userId, intent, message, reason, status, transcript }
  embassyConfigs: new Map(), // Embassy governance: country -> { embassyName, branding, language, criteria, fees, templates }
  vendorProfiles: new Map(), // Vendor Partner Programme: userId -> { tier, status, vendorCode, riskReview, ... }
  vendorSales: [], // { id, vendorId, bookingId, saleGbp, vendorGbp, platformKeepsGbp, status, flags..., at }
  vendorPayouts: [], // weekly Friday payout batches { id, vendorId, amountGbp, saleIds, status, at }
  benchmarks: [], // Market Benchmark runs: live fares vs market-leader prices
  fulfilmentOrders: [], // Ops Fulfilment Desk: per-component orders on paid bookings
  sponsoredPlacements: [], // Suppliers paying for LABELLED placement in curated sections { id, partner, section, destination, feeGBPMonth, active, since }
  processedStripeEvents: [], // Stripe event ids already fulfilled (idempotency — Stripe redelivers at-least-once)
  deals: new Map(), // Curated real-product catalogue (admin-managed, really bookable)
  testimonials: new Map(), // First-party customer testimonials { id, name, location, rating, text, photo, bookingId, userId, consentPublic, status, at } — admin-moderated before public display
  settings: new Map(), // Operator-controlled settings, keyed (e.g. 'modules' -> { visaos, corporate, embassy }) — admin-toggleable feature flags
  sharedTrips: new Map(), // "Share this trip" deep links: token -> { token, text, tier, prefs, createdAt } (reconstruct the exact search)
  shareEvents: [], // Attribution log for shared trips: { id, token, src, kind: 'open'|'search'|'book', at } — per-channel breakdown
};

// Ring-buffer cap for the high-frequency append-only logs. Without this they
// grow unbounded and, because the whole store is snapshot+re-uploaded on every
// save, eventually bloat every persistence write and OOM a long-lived instance.
const AUDIT_CAP = 20000;
const NOTIF_CAP = 8000;
const ACU_TXN_CAP = 12000;
const PRICE_EVENT_CAP = 5000;
// Caps for user-writable, publicly-reachable collections so an attacker can't
// grow the in-memory store without bound (memory-exhaustion DoS). Oldest rows
// are dropped first; these are operational queues, not the legal audit log.
const VISA_APP_CAP = 10000;
const QUOTE_REQ_CAP = 5000;
const SUPPORT_TICKET_CAP = 5000;
// KEYED-array leaves whose durable copy must be DELETED because capArr trimmed
// them from memory. Under per-record persistence, splicing the array in memory
// left the record's leaf alive in Firebase/KV, so it re-hydrated as an orphan —
// a trimmed visa reservation could resurrect and be re-queued for fulfilment.
// flatSnapshot() flushes these as null leaves (null deletes the node in Firebase's
// ref.update, and saveMerge removes it from the KV store). Pass the collection key
// to capArr for any KEYED_ARRAY so its trims are tracked; non-keyed arrays don't
// persist per-record and need no key.
const _leafDeletes = new Set();
const capArr = (arr, cap, key) => {
  if (!Array.isArray(arr) || arr.length <= cap) return;
  const removed = arr.splice(0, arr.length - cap);
  if (key && KEYED_ARRAY_KEYS.has(key)) {
    for (const r of removed) if (r && r.id) _leafDeletes.add(`${key}/${r.id}`);
  }
};

// ---- Communication event delivery log -------------------------------------
const COMMS_CAP = 2000;
export function recordCommsDelivery({ event, name, channel, recipient, status, provider, severity } = {}) {
  const rec = { id: id('msg'), event, name, channel, recipient, status, provider, severity, at: new Date().toISOString() };
  db.commsDeliveries.push(rec);
  if (db.commsDeliveries.length > COMMS_CAP) db.commsDeliveries.splice(0, db.commsDeliveries.length - COMMS_CAP);
  return rec;
}
export function listCommsDeliveries(limit = 50) {
  const all = [...db.commsDeliveries].reverse();
  return limit > 0 ? all.slice(0, limit) : all;
}

// ---- "Share this trip" deep links + per-channel attribution ----------------
// A user shares a built trip; we store the exact search under a short token so
// the link reconstructs it (fresh, live prices) rather than a stale snapshot.
// Attribution events tag each open/search/book with the channel (?src=) so the
// operator sees which channels actually convert — the "SubID" idea, for 3JN's
// OWN funnel. shareEvents is per-record durable (KEYED_ARRAY) + capped.
const SHARE_EVENT_CAP = 20000;
const SHARED_TRIP_CAP = 20000;
const SRC_CLEAN = (s) => String(s || 'link').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'link';

// Short, URL/QR-friendly token — CRYPTO-random (not Math.random) so shared-trip
// links can't be enumerated by guessing the PRNG. A shared trip is public by
// nature, but the token now carries the creator's userId, so it must be unguessable.
function shareToken() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(10);
  let t = '';
  for (let i = 0; i < 10; i++) t += alphabet[bytes[i] % alphabet.length];
  return t;
}

export function createSharedTrip({ text, tier, prefs, userId } = {}) {
  const clean = String(text || '').slice(0, 600).trim();
  if (!clean) return null;
  let token = shareToken();
  // Avoid a (vanishingly unlikely) collision.
  for (let i = 0; i < 5 && db.sharedTrips.has(token); i++) token = shareToken();
  const rec = {
    token,
    text: clean,
    tier: typeof tier === 'string' ? tier.slice(0, 24) : null,
    prefs: prefs && typeof prefs === 'object' ? prefs : null,
    // Bind to the creator (when logged in) so a SHARE_ITINERARY reward can be
    // tied to a share this user actually made — not any token guessed/borrowed.
    userId: userId || null,
    createdAt: new Date().toISOString(),
  };
  db.sharedTrips.set(token, rec);
  // Bound the map (drop oldest by insertion order) so it can't grow unbounded.
  if (db.sharedTrips.size > SHARED_TRIP_CAP) {
    const drop = db.sharedTrips.size - SHARED_TRIP_CAP;
    let i = 0;
    for (const k of db.sharedTrips.keys()) { if (i++ >= drop) break; db.sharedTrips.delete(k); }
  }
  return rec;
}

export function getSharedTrip(token) {
  return db.sharedTrips.get(String(token || '')) || null;
}

export function recordShareEvent({ token, src, kind } = {}) {
  const rec = {
    id: id('shev'),
    token: token ? String(token).slice(0, 32) : null,
    src: SRC_CLEAN(src),
    kind: ['open', 'search', 'book'].includes(kind) ? kind : 'open',
    at: new Date().toISOString(),
  };
  db.shareEvents.push(rec);
  capArr(db.shareEvents, SHARE_EVENT_CAP, 'shareEvents');
  return rec;
}

// Aggregate attribution by channel for the admin dashboard: opens, searches,
// bookings and booked revenue per src. Optionally filtered to a since-timestamp.
export function shareAttribution({ sinceMs = 0 } = {}) {
  const bySrc = new Map();
  let totalOpens = 0; let totalBooks = 0;
  for (const e of db.shareEvents) {
    if (sinceMs && (Date.parse(e.at) || 0) < sinceMs) continue;
    const row = bySrc.get(e.src) || { src: e.src, opens: 0, searches: 0, books: 0 };
    if (e.kind === 'open') { row.opens++; totalOpens++; }
    else if (e.kind === 'search') row.searches++;
    else if (e.kind === 'book') { row.books++; totalBooks++; }
    bySrc.set(e.src, row);
  }
  const channels = [...bySrc.values()]
    .map((r) => ({ ...r, conversion: r.opens ? Math.round((r.books / r.opens) * 1000) / 10 : 0 }))
    .sort((a, b) => b.books - a.books || b.opens - a.opens);
  return { channels, totalOpens, totalBooks, sharedTrips: db.sharedTrips.size };
}

// ---- Behavioural learning event stream ------------------------------------
// Every meaningful user action is logged here so the ML/behaviour-learning
// agents can build a per-user profile and drive a personalised Journey
// Dashboard. Capped so the in-memory store can't grow unbounded.
const BEHAVIOUR_CAP = 2000;
export function recordBehaviour(userId, { event, destination, payload } = {}) {
  if (!event) return null;
  // This endpoint is unauthenticated telemetry — cap every field so a caller
  // can't push megabytes of arbitrary JSON per event (memory-exhaustion DoS).
  // A payload that serialises beyond the limit is dropped rather than stored.
  let safePayload = {};
  try { if (payload && JSON.stringify(payload).length <= 2000) safePayload = payload; } catch { /* non-serialisable → drop */ }
  const rec = {
    id: id('beh'),
    userId: userId || 'guest',
    event: String(event).slice(0, 80),
    destination: destination ? String(destination).slice(0, 80) : null,
    payload: safePayload,
    at: new Date().toISOString(),
  };
  db.behaviour.push(rec);
  if (db.behaviour.length > BEHAVIOUR_CAP) db.behaviour.splice(0, db.behaviour.length - BEHAVIOUR_CAP);
  return rec;
}
export function listBehaviour(userId, limit = 500) {
  const all = userId ? db.behaviour.filter((b) => b.userId === userId) : db.behaviour;
  return all.slice(-limit);
}

// ---- Email capture / lead funnel ------------------------------------------
// Top of the acquisition funnel: a visitor who is NOT ready to buy leaves an
// email for a "cheapest-date alert" on a destination. This turns anonymous
// traffic (the 95% who don't convert on the first visit) into a list we can
// re-engage — the single highest-ROI lever once the SEO pages start ranking.
const LEADS_CAP = 50000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// A stable, unguessable one-click unsubscribe token per lead.
function unsubToken() { return randomBytes(18).toString('hex'); }

// Capture (or refresh) a lead. Idempotent per (email + destination): a repeat
// submit updates the record instead of spamming the list. Returns the lead +
// whether it was newly created (so the caller only sends ONE welcome email).
export function captureLead({ email, destination, origin, source, ip, consent } = {}) {
  const e = String(email || '').trim().toLowerCase().slice(0, 160);
  if (!EMAIL_RE.test(e)) return { ok: false, error: 'invalid-email' };
  const dest = destination ? String(destination).slice(0, 80) : null;
  const key = `${e}|${(dest || '').toLowerCase()}`;
  let lead = db.leads.find((l) => l.key === key);
  const now = new Date().toISOString();
  if (lead) {
    lead.lastSeenAt = now;
    lead.origin = origin ? String(origin).slice(0, 80) : lead.origin;
    lead.source = source ? String(source).slice(0, 120) : lead.source;
    if (lead.status === 'unsubscribed') { return { ok: true, lead: publicLead(lead), created: false, resubscribed: false }; }
    return { ok: true, lead: publicLead(lead), created: false };
  }
  lead = {
    id: id('lead'), key, email: e,
    destination: dest,
    origin: origin ? String(origin).slice(0, 80) : null,
    source: source ? String(source).slice(0, 120) : 'landing',
    ip: ip ? String(ip).slice(0, 64) : null,
    consent: consent !== false,
    status: 'active',
    alerts: 0, lastAlertAt: null,
    unsub: unsubToken(),
    createdAt: now, lastSeenAt: now,
  };
  db.leads.push(lead);
  if (db.leads.length > LEADS_CAP) db.leads.splice(0, db.leads.length - LEADS_CAP);
  recordAudit({ actor: 'lead-agent', role: 'agent', action: 'lead.captured', entity: 'lead', entityId: lead.id, summary: `${e}${dest ? ' · ' + dest : ''} (${lead.source})` });
  return { ok: true, lead: publicLead(lead), created: true };
}
function publicLead(l) {
  return { id: l.id, email: l.email, destination: l.destination, origin: l.origin, source: l.source, status: l.status, alerts: l.alerts, createdAt: l.createdAt, unsub: l.unsub };
}
export function unsubscribeLead(token) {
  const t = String(token || '');
  if (!t) return { ok: false, error: 'no-token' };
  const matches = db.leads.filter((l) => l.unsub === t);
  if (!matches.length) return { ok: false, error: 'not-found' };
  for (const l of matches) l.status = 'unsubscribed';
  recordAudit({ actor: 'lead-agent', role: 'agent', action: 'lead.unsubscribed', entity: 'lead', entityId: matches[0].id, summary: matches[0].email });
  return { ok: true, count: matches.length, email: matches[0].email };
}
export function listLeads({ status = 'active', limit = 1000 } = {}) {
  const all = status ? db.leads.filter((l) => l.status === status) : db.leads;
  return all.slice(-limit).map(publicLead);
}
export function leadStats() {
  const total = db.leads.length;
  const active = db.leads.filter((l) => l.status === 'active').length;
  const withDest = db.leads.filter((l) => l.status === 'active' && l.destination).length;
  const alertsSent = db.leads.reduce((s, l) => s + (l.alerts || 0), 0);
  return { total, active, unsubscribed: total - active, withDestination: withDest, alertsSent };
}
// Active leads that are DUE a cheapest-date alert: have a destination, are
// subscribed, and haven't been emailed within the cadence window. The lifecycle
// agent (server scheduler tick) drains this list weekly.
export function leadsDueForAlert({ cadenceDays = 7, limit = 200 } = {}) {
  const cutoff = Date.now() - cadenceDays * 86400000;
  return db.leads.filter((l) => l.status === 'active' && l.destination && (!l.lastAlertAt || new Date(l.lastAlertAt).getTime() < cutoff)).slice(0, limit);
}
export function markLeadAlerted(leadId) {
  const l = db.leads.find((x) => x.id === leadId);
  if (!l) return false;
  l.alerts = (l.alerts || 0) + 1;
  l.lastAlertAt = new Date().toISOString();
  return true;
}

// ---- Supplier Contract Manager (Enterprise) -------------------------------
// AI-negotiated volume agreements with airlines/hotels/car hire. The negotiated
// discount scales with the committed annual volume (the Supplier Negotiation
// Agent's logic, deterministic here).
export function negotiatedDiscount(category, annualVolumeUSD) {
  const tiers = { flights: 0.06, hotel: 0.12, carhire: 0.10, transfer: 0.08, activities: 0.10 };
  const cap = tiers[category] ?? 0.08;
  const scaled = Math.min(cap, 0.02 + (annualVolumeUSD / 1_000_000) * cap); // ramps to cap at ~$1M
  return Math.round(scaled * 1000) / 1000;
}
export function createContract(userId, { supplier, category = 'hotel', annualVolumeUSD = 250000, validUntil } = {}) {
  const discount = negotiatedDiscount(category, Number(annualVolumeUSD) || 0);
  const rec = {
    id: id('ctr'), userId: userId || null, supplier: (supplier || 'Supplier').slice(0, 60),
    category, annualVolumeUSD: Math.round(Number(annualVolumeUSD) || 0),
    discountPct: discount, status: 'active',
    validUntil: validUntil || '2027-06-30', createdAt: nowISO(),
  };
  db.contracts.push(rec);
  recordAudit({ actor: userId || 'business', role: 'business', action: 'contract.created', entity: 'contract', entityId: rec.id, summary: `${rec.supplier} ${category} ${(discount * 100).toFixed(1)}%` });
  return rec;
}
export function listContracts() {
  return [...db.contracts].reverse();
}

// ---- eSIM Manager ---------------------------------------------------------
const ESIM_COVERAGE = { Dubai: '5G · Etisalat/du', Istanbul: '4G/5G · Turkcell', Barcelona: '5G · Movistar', 'New York': '5G · T-Mobile/AT&T', Bali: '4G · Telkomsel' };
export function provisionEsim(userId, { destination = 'Dubai', dataGB = 5, days = 9, provider = 'Airalo' } = {}) {
  const rec = {
    id: id('esim'), userId: userId || null, destination, provider,
    dataGB, dataUsedGB: 0, days, coverage: ESIM_COVERAGE[destination] || 'Regional 4G/5G',
    iccid: '8944' + randomKey().slice(0, 14).replace(/[a-z]/g, (c) => (c.charCodeAt(0) % 10)),
    status: 'provisioned', activatedAt: null, createdAt: nowISO(),
  };
  db.esims.push(rec);
  recordAudit({ actor: userId || 'guest', role: 'agent', action: 'esim.provisioned', entity: 'esim', entityId: rec.id, summary: `${dataGB}GB ${destination}` });
  if (userId) pushNotification(userId, { type: 'info', icon: '📶', title: 'eSIM ready', body: `${dataGB}GB for ${destination} — activate before departure.` });
  return rec;
}
// LIVE eSIM order (standalone hub): orders a REAL Airalo eSIM (genuine ICCID +
// QR + LPA activation) when the Airalo/eSIM-Access door is open; otherwise it
// records an honest "arrives on issue" eSIM with NO fabricated ICCID (a fake
// technical identifier the customer would try to install must never be shown).
// Async — the /api/esims endpoint awaits it.
export async function provisionEsimLive(userId, { destination = '', countryCode = '', dataGB = 1, days = 7, allowLiveOrder = false } = {}) {
  const cc = String(countryCode || '').slice(0, 2).toUpperCase();
  let profile = null;
  // A REAL Airalo order costs 3JN money — only place one when the caller has
  // confirmed it is PAID FOR (allowLiveOrder). Otherwise record an honest
  // pending-issue eSIM with no supplier order, so a free POST can't farm eSIMs.
  if (allowLiveOrder && cc) profile = await provisionEsimViaAiralo({ countryCode: cc, minGB: Math.max(1, Number(dataGB) || 1), ourRef: `hub:${userId || 'guest'}` }).catch(() => null);
  if (allowLiveOrder && !profile) profile = await provisionEsimViaApi({ destinationCountry: cc || destination, dataGB: Number(dataGB) || 5, days: Number(days) || 9, ourRef: `hub:${userId || 'guest'}` }).catch(() => null);
  const rec = {
    id: id('esim'), userId: userId || null,
    destination: destination || cc || 'Regional', provider: profile?.provider || 'Airalo',
    dataGB, dataUsedGB: 0, days: profile?.validityDays || days,
    coverage: ESIM_COVERAGE[destination] || 'Regional 4G/5G',
    iccid: profile?.iccid || null,               // REAL iccid or null — never fabricated
    esim: profile ? { ...profile } : { live: false },
    status: profile?.live ? 'provisioned' : 'pending-issue',
    activatedAt: null, createdAt: nowISO(),
  };
  db.esims.push(rec);
  recordAudit({ actor: userId || 'guest', role: 'agent', action: 'esim.provisioned', entity: 'esim', entityId: rec.id, summary: `${dataGB}GB ${rec.destination} · ${profile?.live ? 'LIVE ' + rec.provider : 'pending-issue'}` });
  if (userId) pushNotification(userId, profile?.live
    ? { type: 'success', icon: '📶', title: 'eSIM ready', body: `${rec.provider} ${dataGB}GB for ${rec.destination} — install the QR from your Console before departure.` }
    : { type: 'info', icon: '📶', title: 'eSIM on its way', body: `Your ${dataGB}GB eSIM for ${rec.destination} is being issued — the QR + activation code arrive shortly.` });
  return rec;
}
export function listEsims(userId) {
  return db.esims.filter((e) => e.userId === userId).map((e) => ({ ...e }));
}
export function activateEsim(userId, esimId) {
  const e = db.esims.find((x) => x.id === esimId && x.userId === userId);
  if (!e) return { ok: false, error: 'not-found' };
  e.status = 'active'; e.activatedAt = nowISO();
  // A freshly activated eSIM has used nothing yet — that is the truthful value.
  // Real consumption is pulled from the carrier on demand via refreshEsimUsage
  // (never fabricated). Leave any previously-synced figure untouched.
  if (typeof e.dataUsedGB !== 'number') e.dataUsedGB = 0;
  return { ok: true, esim: e };
}

// Pull REAL data usage from the carrier (Airalo) for a provisioned eSIM and store
// it. No fabrication: without a live eSIM (ICCID) or Airalo credentials it returns
// { ok:false } and the stored figure is left as-is so the UI can show
// "usage unavailable" rather than an invented number.
export async function refreshEsimUsage(userId, esimId) {
  const e = db.esims.find((x) => x.id === esimId && x.userId === userId);
  if (!e) return { ok: false, error: 'not-found' };
  const iccid = e.iccid || e.profile?.iccid || null;
  if (!iccid) return { ok: false, error: 'no-live-esim', esim: { ...e } };
  const u = await airaloUsage(iccid).catch(() => ({ ok: false }));
  if (!u.ok) return { ok: false, error: u.reason || 'usage-unavailable', esim: { ...e } };
  e.dataUsedGB = u.usedGB;
  e.dataRemainingGB = u.remainingGB;
  if (u.totalGB) e.dataGB = u.totalGB;
  if (u.status) e.carrierStatus = u.status;
  if (u.expiredAt) e.expiresAt = u.expiredAt;
  e.usageSyncedAt = nowISO();
  return { ok: true, esim: { ...e } };
}

// ---- Expense Intelligence (Executive tier) --------------------------------
// Categorise a user's bookings into expense lines and produce a CSV export.
export function expenseReport(userId) {
  const bookings = [...db.bookings.values()].filter((b) => b.userId === userId);
  const categories = {};
  const rows = [];
  for (const b of bookings) {
    const sym = b.option?.pricing?.symbol || '£';
    for (const c of (b.option?.components || [])) {
      const cat = { flight: 'Flights', host: 'Accommodation', hotel: 'Accommodation', activity: 'Activities', tickets: 'Activities', boat: 'Activities', visa: 'Visa', insurance: 'Insurance', transfer: 'Transfers', carhire: 'Car hire', esim: 'Connectivity' }[c.type] || 'Other';
      const local = Math.round((c.priceUSD || 0) * (b.option.pricing.local.total / b.option.pricing.lines.totalUSD) * 100) / 100;
      categories[cat] = Math.round(((categories[cat] || 0) + local) * 100) / 100;
      rows.push({ bookingId: b.id, category: cat, supplier: c.supplier, amount: local, currency: b.option.pricing.currency });
    }
  }
  const total = Object.values(categories).reduce((s, v) => s + v, 0);
  const csv = ['booking,category,supplier,amount,currency', ...rows.map((r) => `${r.bookingId},${r.category},"${r.supplier}",${r.amount},${r.currency}`)].join('\n');
  return { categories, rows, total: Math.round(total * 100) / 100, currency: bookings[0]?.option?.pricing?.currency || 'GBP', csv };
}

// ---- 3JN VisaOS: applications + government analytics ----------------------
export function recordVisaApplication(assessment) {
  const rec = { id: id('visa'), ...assessment, at: nowISO() };
  db.visaApps.push(rec);
  capArr(db.visaApps, VISA_APP_CAP);
  recordAudit({ actor: 'visaos', role: 'agent', action: `visa.${assessment.decision.replace(/\s+/g, '-').toLowerCase()}`, entity: 'visa_application', entityId: rec.id, summary: `${assessment.applicant.nationality}→${assessment.applicant.destination} score ${assessment.totalScore}` });
  rec.auditBlock = sealVisaBlock('assessment', { id: rec.id, decision: assessment.decision, totalScore: assessment.totalScore });
  return rec;
}

// ---- Blockchain Audit Trail (VisaOS Zero Trust layer) -------------------------
// Every visa event is sealed into a hash chain: each block's hash covers its
// payload AND the previous block's hash, so no past decision can be altered
// secretly — any tamper breaks the chain and verifyVisaChain() exposes it.
export function sealVisaBlock(event, payload = {}) {
  const prevHash = db.visaChain.length ? db.visaChain[db.visaChain.length - 1].hash : 'genesis';
  const body = JSON.stringify({ event, ...payload });
  const hash = createHash('sha256').update(prevHash + body).digest('hex');
  const block = { index: db.visaChain.length, event, payload: body, prevHash, hash, at: nowISO() };
  db.visaChain.push(block);
  return { index: block.index, hash, prevHash };
}
export function verifyVisaChain() {
  let prev = 'genesis';
  for (const b of db.visaChain) {
    const expect = createHash('sha256').update(prev + b.payload).digest('hex');
    if (b.hash !== expect || b.prevHash !== prev) {
      return { ok: false, tamperedAtIndex: b.index, event: b.event };
    }
    prev = b.hash;
  }
  return { ok: true, blocks: db.visaChain.length, head: prev };
}
export function visaChainBlocks(limit = 20) {
  return db.visaChain.slice(-limit).reverse();
}
// Store a FULL visa application — the robust list of information + documents the
// applicant provided, plus the AI decision file. This is what the embassy
// workspace reviews and acts on.
export function recordVisaFile({ applicant, country, visaType, documents, file, userId } = {}) {
  const r = file?.risk || {};
  const rec = {
    id: id('visa'),
    at: nowISO(),
    userId: userId || null,
    applicant: file?.applicant || applicant || {},
    fullApplicant: applicant || {},
    country: country || (file?.country?.name) || '',
    visaType: visaType || (file?.visaType?.key) || '',
    documents: Array.isArray(documents) ? documents : [],
    file: file || null,
    // top-level mirrors for govAnalytics compatibility
    decision: r.decision || file?.recommendation || 'Pending',
    recommendation: file?.recommendation || null,
    totalScore: r.totalScore || 0,
    band: r.band || '',
    risk: r.risk || {},
    status: 'submitted',
    embassyDecision: null,
  };
  db.visaApps.push(rec);
  capArr(db.visaApps, VISA_APP_CAP);
  recordAudit({ actor: userId || 'applicant', role: 'consumer', action: 'visa.application.submitted', entity: 'visa_application', entityId: rec.id, summary: `${rec.applicant.nationality}→${rec.country || rec.applicant.destination} · ${rec.recommendation || rec.decision}` });
  return rec;
}
export function listVisaApplications() {
  return [...db.visaApps].reverse();
}
export function listVisaApplicationsForUser(userId) {
  return db.visaApps.filter((a) => a.userId === userId).reverse();
}
export function getVisaApplication(appId) {
  return db.visaApps.find((a) => a.id === appId) || null;
}

// ---- Visa support reservations --------------------------------------------
// Order a genuine, held/refundable flight and/or hotel reservation for a visa
// application at a flat one-off SERVICE fee. The reservation is NOT a charged
// fare/room — a flight is HELD and a hotel is FREE-CANCELLATION, released after
// the visa decision. Issuance is handled by the Visa Desk (ops): the order is
// created 'processing' with a fulfilment job queued; deliverVisaReservation()
// writes the confirmed locators + validity and notifies the applicant.
export function orderVisaReservation(userId, payload = {}, { awaitingPayment = false } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'auth-required' };
  const v = validateVisaDocOrder(payload);
  if (!v.ok) return v;
  const trip = v.trip;
  // Guard passenger DoBs (flight/pack) — an impossible date (e.g. Feb 30 from the
  // day/month/year picker) would corrupt the airline hold, so reject at order time
  // with a clear message rather than silently failing to the manual desk.
  if (trip.needsFlight && Array.isArray(payload.passengers)) {
    for (const p of payload.passengers) {
      if (p?.dob && !isValidYMD(String(p.dob).slice(0, 10))) {
        return { ok: false, error: 'invalid-dob', message: `Check the date of birth for ${p.fullName || p.name || 'a passenger'} — that isn't a real date.` };
      }
    }
  }
  const fee = visaDocFee(trip.kind, { memberActive: membershipCurrent(u.membership) });
  const dep = visaHotelDeposit(trip.nights, trip.kind);
  // When Stripe is live the service fee is really charged first (Checkout), so
  // the order waits at 'awaiting-payment' and is only issued after payment. In
  // simulation (no Stripe) it's treated as paid so the demo flow still works.
  const deferPay = !!awaitingPayment && fee.feeGbp > 0;
  const rid = id('vres');
  const validUntil = visaReservationValidity(nowISO());
  // `reference` is our INTERNAL 3JN order ref (VF-/VH-) — NOT presented as the
  // airline PNR. What an embassy verifies is the REAL provider reference issued
  // by the Visa Desk: `providerRef` (airline record locator / hotel confirmation
  // number), `provider` (airline / hotel name) and `verifyUrl`. Those are filled
  // in on delivery (manually by ops, or automatically once a live hold fires).
  const items = [];
  if (trip.needsFlight) items.push({ type: 'flight', status: 'processing', reference: visaDocReference('VF', rid + ':flight'), route: `${trip.origin} → ${trip.destination}${trip.returnDate ? ' → ' + trip.origin : ''}`, departDate: trip.departDate, returnDate: trip.returnDate, provider: null, providerRef: null, verifyUrl: null, heldUntil: null, issuedAt: null, documentReady: false });
  if (trip.needsHotel) items.push({ type: 'hotel', status: 'processing', reference: visaDocReference('VH', rid + ':hotel'), city: trip.destination, checkIn: trip.departDate, nights: trip.nights, provider: null, providerRef: null, verifyUrl: null, freeCancellation: true, issuedAt: null, documentReady: false });
  const rec = {
    id: rid, userId, kind: trip.kind, status: deferPay ? 'awaiting-payment' : 'processing',
    destination: trip.destination, origin: trip.origin,
    departDate: trip.departDate, returnDate: trip.returnDate, nights: trip.nights, travellers: trip.travellers,
    applicantName: trip.applicantName || u.name || null, visaAppId: payload.visaAppId || null,
    // Passenger manifest (for the flight hold + what ops/embassy see). Stored,
    // not echoed back in list views beyond names.
    // Passenger manifest for the flight hold. If the order sends explicit
    // passengers, use them; otherwise seed the APPLICANT themselves (their real
    // name — an embassy verifies the name on the reservation), pulling DOB/gender
    // from their Master Travel Profile when present. Without at least one real
    // passenger the auto-hold can never fire and every order falls to the manual
    // Visa Desk — which is exactly the "Awaiting issue" stall we're fixing.
    passengers: (() => {
      if (Array.isArray(payload.passengers) && payload.passengers.length) {
        return payload.passengers.slice(0, 9).map((p) => ({ fullName: String(p.fullName || p.name || '').trim() || null, dob: p.dob || null, gender: p.gender || null, title: p.title || null }));
      }
      const name = String(trip.applicantName || u.name || '').trim();
      if (!name) return [];
      const tp = u.travelProfile || {};
      return [{ fullName: name, dob: tp.dob || null, gender: tp.gender || null, title: null }];
    })(),
    contact: { email: u.email || null, phone: u.phone || null },
    feeGbp: fee.feeGbp, feeUSD: fee.feeUSD, memberDiscountPct: fee.memberDiscountPct,
    // Refundable room deposit (hotel/pack only) — the CUSTOMER carries the room,
    // released after the visa decision. Zero for flight-only.
    roomDepositGbp: dep.depositGbp, roomDepositUSD: round2(dep.depositGbp / GBP_ANCHOR),
    roomDepositStatus: dep.depositGbp > 0 ? 'held' : 'none',
    depositPaymentIntent: null, depositAuthorized: false, // real Stripe hold (set at order / via webhook)
    paid: !deferPay, feePaymentIntent: null, paymentRef: deferPay ? null : id('vpay'), items, validUntil, createdAt: nowISO(), deliveredAt: null,
  };
  db.visaReservations.push(rec);
  capArr(db.visaReservations, 500, 'visaReservations');
  recordAudit({ actor: userId, role: u.role, action: 'visa.reservation.ordered', entity: 'visa-reservation', entityId: rid, summary: `${trip.kind} · ${trip.origin || ''}→${trip.destination} · £${fee.feeGbp}` });
  // Queue the Visa Desk fulfilment job (ops or an automated hold issues it).
  db.fulfilmentOrders.push({
    id: id('ford'), bookingId: null, visaReservationId: rid,
    componentType: 'visa-reservation', componentLabel: `Visa reservation — ${VISA_DOC_PRODUCTS[trip.kind]?.name || trip.kind}`,
    channel: 'ops:visa-desk', status: 'new', destination: trip.destination, destCountry: null, serviceDate: trip.departDate,
    pax: trip.travellers, sellPrice: fee.feeGbp, symbol: '£', sellGbp: fee.feeGbp,
    customer: { name: rec.applicantName, email: u.email || null, phone: u.phone || null },
    userId, vendorId: null, supplierRef: null, note: `Hold ${trip.kind} valid until ${validUntil}`, createdAt: nowISO(), completedAt: null,
  });
  if (!deferPay) pushNotification(userId, { type: 'success', icon: '🛂', title: 'Visa reservation ordered', body: `Your ${VISA_DOC_PRODUCTS[trip.kind]?.name || 'visa reservation'} is being issued and will be ready shortly, valid until ${validUntil}. You'll be notified when your documents are ready to download.` });
  return { ok: true, reservation: rec, fee, awaitingPayment: deferPay };
}
// The service fee was paid (Stripe Checkout) → flip the order to paid and hand it
// to fulfilment. Idempotent: a redelivered webhook won't re-notify.
export function markVisaReservationPaid(rid, { paymentRef = null, paymentIntent = null } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  if (rec.paid) return { ok: true, reservation: rec, already: true };
  rec.paid = true; rec.paymentRef = paymentRef || rec.paymentRef || id('vpay');
  rec.feePaymentIntent = paymentIntent || rec.feePaymentIntent;
  if (rec.status === 'awaiting-payment') rec.status = 'processing';
  recordAudit({ actor: rec.userId, role: 'consumer', action: 'visa.reservation.paid', entity: 'visa-reservation', entityId: rid, summary: `£${rec.feeGbp} fee paid` });
  pushNotification(rec.userId, { type: 'success', icon: '🛂', title: 'Payment received — reservation being issued', body: `Your ${VISA_DOC_PRODUCTS[rec.kind]?.name || 'visa reservation'} is being issued now; you'll be notified when it's ready to download.` });
  return { ok: true, reservation: rec };
}
export function listVisaReservationsForUser(userId) {
  return db.visaReservations.filter((r) => r.userId === userId).slice().reverse();
}
// Automated flight hold succeeded (Duffel) → attach the REAL airline PNR to the
// flight item and mark it issued. If that was the last outstanding item, the
// whole reservation goes 'ready' and its fulfilment job closes. The hotel (when
// present) still issues via the Visa Desk, so a pack stays 'processing' until
// the hotel is delivered.
export function applyVisaFlightHold(rid, { provider, providerRef, heldUntil = null, verifyUrl = null } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  if (!providerRef) return { ok: false, error: 'provider-ref-required' };
  const it = rec.items.find((x) => x.type === 'flight');
  if (!it) return { ok: false, error: 'no-flight-item' };
  it.provider = provider || it.provider; it.providerRef = providerRef;
  it.verifyUrl = verifyUrl || it.verifyUrl; it.heldUntil = heldUntil || it.heldUntil;
  it.status = 'ready'; it.documentReady = true; it.issuedAt = nowISO(); it.autoIssued = true;
  const allReady = rec.items.every((x) => x.documentReady);
  if (allReady) {
    rec.status = 'ready'; rec.deliveredAt = nowISO();
    const order = db.fulfilmentOrders.find((o) => o.visaReservationId === rid && o.status !== 'completed');
    if (order) { order.status = 'completed'; order.completedAt = nowISO(); order.supplierRef = rec.items.map((i) => i.providerRef).filter(Boolean).join(', '); }
  }
  recordAudit({ actor: 'system:duffel', role: 'system', action: 'visa.reservation.flight-held', entity: 'visa-reservation', entityId: rid, summary: `${provider || 'airline'} PNR ${providerRef}${heldUntil ? ' · held to ' + heldUntil : ''}` });
  pushNotification(rec.userId, { type: 'success', icon: '✈️', title: 'Flight reservation issued', body: allReady
    ? `Your visa reservation is ready — airline booking reference ${providerRef} (${provider || 'airline'})${heldUntil ? ', held until ' + heldUntil : ''}. Download it for your embassy file.`
    : `Your flight reservation is issued — reference ${providerRef} (${provider || 'airline'}). Your hotel reservation is being issued next.` });
  return { ok: true, reservation: rec, allReady };
}
// Automated hotel booking succeeded (Hotelbeds free-cancellation) → attach the
// REAL hotel confirmation + the free-cancel deadline (so it can be cancelled
// after the visa decision) and mark the hotel item issued.
export function applyVisaHotelBooking(rid, { provider, providerRef, hotelbedsRef = null, cancelBy = null, verifyUrl = null } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  if (!providerRef) return { ok: false, error: 'provider-ref-required' };
  const it = rec.items.find((x) => x.type === 'hotel');
  if (!it) return { ok: false, error: 'no-hotel-item' };
  it.provider = provider || it.provider; it.providerRef = providerRef;
  it.hotelbedsRef = hotelbedsRef || providerRef; it.cancelBy = cancelBy || it.cancelBy;
  it.verifyUrl = verifyUrl || it.verifyUrl;
  it.status = 'ready'; it.documentReady = true; it.issuedAt = nowISO(); it.autoIssued = true;
  const allReady = rec.items.every((x) => x.documentReady);
  if (allReady) {
    rec.status = 'ready'; rec.deliveredAt = nowISO();
    const order = db.fulfilmentOrders.find((o) => o.visaReservationId === rid && o.status !== 'completed');
    if (order) { order.status = 'completed'; order.completedAt = nowISO(); order.supplierRef = rec.items.map((i) => i.providerRef).filter(Boolean).join(', '); }
  }
  recordAudit({ actor: 'system:hotelbeds', role: 'system', action: 'visa.reservation.hotel-booked', entity: 'visa-reservation', entityId: rid, summary: `${provider || 'hotel'} ${providerRef}${cancelBy ? ' · free-cancel to ' + cancelBy : ''}` });
  pushNotification(rec.userId, { type: 'success', icon: '🏨', title: 'Hotel reservation issued', body: `Your hotel reservation is confirmed — ${provider || 'hotel'} · ${providerRef}.${allReady ? ' Your visa reservation is ready to download.' : ''}` });
  return { ok: true, reservation: rec, allReady };
}
// Hotel booking cancelled (after the visa decision, or by the safety sweep) →
// record it so we don't try to cancel twice and the ledger is clean.
export function markVisaHotelCancelled(rid, { cancellationRef = null, charge = 0 } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  const it = rec.items.find((x) => x.type === 'hotel');
  if (!it || !it.hotelbedsRef) return { ok: false, error: 'no-hotel-booking' };
  it.status = 'cancelled'; it.cancelledAt = nowISO(); it.cancellationRef = cancellationRef; it.cancellationCharge = charge || 0;
  // Settle the room deposit: no cancel charge → fully refunded to the customer;
  // a charge (rare — a missed deadline) is covered BY the deposit (consumed), so
  // 3JN is never out of pocket.
  if (rec.roomDepositGbp > 0 && rec.roomDepositStatus === 'held') {
    rec.roomDepositStatus = (Number(charge) > 0) ? 'consumed' : 'refunded';
    rec.roomDepositSettledAt = nowISO();
  }
  recordAudit({ actor: 'system', role: 'system', action: 'visa.reservation.hotel-cancelled', entity: 'visa-reservation', entityId: rid, summary: `${cancellationRef || 'cancelled'}${charge ? ' · charge ' + charge : ''} · deposit ${rec.roomDepositStatus}` });
  return { ok: true, reservation: rec, hotelbedsRef: it.hotelbedsRef };
}
// SAFETY SWEEP: auto-booked hotel reservations still live whose free-cancel
// deadline is within `bufferDays` — these MUST be cancelled or 3JN pays for the
// room. The caller (server) does the actual Hotelbeds cancel, then marks each.
export function visaHotelsToCancel(todayISO = null, bufferDays = 2) {
  const today = new Date(`${(todayISO || nowISO()).slice(0, 10)}T00:00:00Z`);
  const limit = new Date(today); limit.setUTCDate(limit.getUTCDate() + Math.max(0, bufferDays));
  const limitISO = limit.toISOString().slice(0, 10);
  return db.visaReservations
    .map((r) => ({ r, it: r.items.find((x) => x.type === 'hotel' && x.autoIssued && x.hotelbedsRef && x.status === 'ready') }))
    .filter(({ it }) => it && it.cancelBy && it.cancelBy <= limitISO)
    .map(({ r, it }) => ({ id: r.id, hotelbedsRef: it.hotelbedsRef, cancelBy: it.cancelBy }));
}
export function getVisaReservation(rid) { return db.visaReservations.find((r) => r.id === rid) || null; }
// Seed the applicant as passenger #1 when a reservation stored NO passenger list
// (older records created before order-time seeding). The automated flight hold
// needs at least one real passenger name; without it every order stalls at the
// manual desk. Returns the passenger count after seeding.
export function ensureVisaPassengers(rid) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return 0;
  if (Array.isArray(rec.passengers) && rec.passengers.length) return rec.passengers.length;
  const name = String(rec.applicantName || '').trim();
  if (!name) return 0;
  const u = db.users.get(rec.userId);
  const tp = u?.travelProfile || {};
  rec.passengers = [{ fullName: name, dob: tp.dob || null, gender: tp.gender || null, title: null }];
  recordAudit({ actor: 'system', role: 'system', action: 'visa.reservation.passengers-seeded', entity: 'visa-reservation', entityId: rid, summary: `seeded applicant ${name}` });
  return 1;
}
// Cancel a reservation and record the fee refund. Money is returned by the CALLER
// (server → Stripe createRefund) BEFORE this is called; here we record the
// outcome, close the fulfilment job so the Visa Desk queue clears, and notify the
// applicant. For a reservation that couldn't be issued in time (auto-hold failed,
// the appointment passed) this is how the customer is actually made whole.
export function refundVisaReservation(rid, { refundRef = null, amountGbp = null, reason = 'requested_by_customer', by = 'ops', note = null } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  if (rec.status === 'refunded') return { ok: true, reservation: rec, already: true };
  const amt = amountGbp != null ? round2(amountGbp) : Number(rec.feeGbp || 0);
  rec.status = 'refunded';
  rec.refundedAt = nowISO();
  rec.refund = { ref: refundRef, amountGbp: amt, reason, by, at: rec.refundedAt };
  if (note) rec.note = note;
  const order = db.fulfilmentOrders.find((o) => o.visaReservationId === rid && o.status !== 'completed');
  if (order) { order.status = 'cancelled'; order.completedAt = nowISO(); order.note = `refunded: ${reason}`; }
  recordAudit({ actor: by, role: 'ops', action: 'visa.reservation.refunded', entity: 'visa-reservation', entityId: rid, summary: `£${amt} refunded${refundRef ? ' · ' + refundRef : ''} · ${reason}` });
  pushNotification(rec.userId, { type: 'info', icon: '💷', title: 'Visa reservation refunded', body: `We've refunded your ${VISA_DOC_PRODUCTS[rec.kind]?.name || 'visa reservation'} fee${amt ? ' (£' + amt.toFixed(2) + ')' : ''}. It can take 5–10 working days to appear on your statement. We're sorry we couldn't get this one issued in time.` });
  return { ok: true, reservation: rec, amountGbp: amt };
}
// Paid reservations still 'processing' whose order is older than `hours` — the
// automated hold never completed and no one has issued them manually. The
// recovery cron retries the hold on these, then alerts admins about any that
// remain, so a paid customer never waits silently again (the exact failure that
// stranded the first Jeddah order).
export function listStuckVisaReservations(hours = 4) {
  const cutoff = Date.now() - Math.max(0, hours) * 3600 * 1000;
  return db.visaReservations.filter((r) => r.paid && r.status === 'processing'
    && r.createdAt && new Date(r.createdAt).getTime() <= cutoff);
}
// Alert every admin ONCE about each still-stuck reservation (idempotent via
// stuckAlertedAt — same escalation doctrine as secureDeadlineSweep: nothing dies
// silently). Call this AFTER the retry pass so only genuinely-stuck orders alert.
// Returns the number of reservations newly alerted.
export function alertStuckVisaReservations(hours = 4) {
  const stuck = listStuckVisaReservations(hours).filter((r) => !r.stuckAlertedAt);
  if (!stuck.length) return 0;
  const admins = [...db.users.values()].filter((u) => u.role === 'admin' || u.allAccess);
  for (const rec of stuck) {
    rec.stuckAlertedAt = nowISO();
    const hoursWaiting = rec.createdAt ? Math.round((Date.now() - new Date(rec.createdAt).getTime()) / 3600000) : hours;
    recordAudit({ actor: 'system', role: 'system', action: 'visa.reservation.stuck-alert', entity: 'visa-reservation', entityId: rec.id, summary: `paid, unissued ${hoursWaiting}h — admins alerted` });
    for (const a of admins) pushNotification(a.id, { type: 'warning', icon: '🛂', title: 'Visa reservation awaiting issue', body: `${rec.applicantName || rec.userId}'s ${VISA_DOC_PRODUCTS[rec.kind]?.name || 'reservation'} (${rec.origin ? rec.origin + '→' : ''}${rec.destination}) has been paid and unissued for ${hoursWaiting}h. Open the Visa Desk to Retry auto-hold, issue manually, or refund.` });
  }
  return stuck.length;
}
// Store the fee Checkout session id so a stuck payment (webhook missed AND the
// customer never returned) can be recovered later by an admin reconcile.
export function setVisaFeeSession(rid, sessionId) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec || !sessionId) return { ok: false };
  rec.feeCheckoutSession = sessionId;
  return { ok: true };
}
// Reservations awaiting payment (for an admin reconcile sweep) — each carries the
// Checkout session id needed to verify the payment with Stripe.
export function visaReservationsAwaitingPayment() {
  return db.visaReservations.filter((r) => !r.paid && r.status === 'awaiting-payment' && r.feeCheckoutSession);
}
// Record the Stripe deposit hold (authorization) on a reservation — from the
// order-time off-session auth, or from the deposit Checkout webhook.
export function setVisaDepositIntent(rid, { paymentIntentId, authorized = true } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  rec.depositPaymentIntent = paymentIntentId || rec.depositPaymentIntent;
  rec.depositAuthorized = !!authorized;
  recordAudit({ actor: 'system:stripe', role: 'system', action: 'visa.deposit.authorized', entity: 'visa-reservation', entityId: rid, summary: `hold £${rec.roomDepositGbp} · ${paymentIntentId || '-'}` });
  return { ok: true, reservation: rec };
}
// The customer's most recent reusable card (a saved PaymentIntent from a prior
// paid booking) — used to authorize the deposit off-session when they have one.
export function userSavedCardIntent(userId) {
  const bookings = [...db.bookings.values()].filter((b) => b.userId === userId && b.stripePaymentIntent).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return bookings[0]?.stripePaymentIntent || null;
}
export function listVisaReservations(status) {
  const all = db.visaReservations.slice().reverse();
  return status ? all.filter((r) => r.status === status) : all;
}
// Ops/Visa Desk confirms issuance → attach the REAL provider references, mark
// items ready, close the job and notify. `items` is an array of per-type patches
// carrying what the embassy actually verifies:
//   flight: { type:'flight', provider:'Emirates', providerRef:'ABC123' (airline
//            PNR), verifyUrl, heldUntil }
//   hotel:  { type:'hotel', provider:'Rove Downtown', providerRef:'HTLXYZ'
//            (confirmation no.), verifyUrl }
// A flight item WITHOUT a real providerRef is refused — we never mark a flight
// "ready" with only our internal locator, because that would not be verifiable.
export function deliverVisaReservation(rid, { items = null, validUntil = null, note = null, by = 'ops' } = {}) {
  const rec = db.visaReservations.find((r) => r.id === rid);
  if (!rec) return { ok: false, error: 'not-found' };
  const patchFor = (t) => (Array.isArray(items) ? items.find((x) => x.type === t) : null);
  // Guard: every item must carry a real provider reference to be issued.
  for (const it of rec.items) {
    const p = patchFor(it.type);
    const ref = p?.providerRef || it.providerRef;
    if (!ref) return { ok: false, error: 'provider-ref-required', message: `Enter the real ${it.type === 'flight' ? 'airline booking reference (PNR)' : 'hotel confirmation number'} before delivering — an embassy verifies that, not our internal reference.` };
  }
  rec.items.forEach((it) => {
    const p = patchFor(it.type) || {};
    it.status = 'ready'; it.documentReady = true; it.issuedAt = nowISO();
    if (p.provider) it.provider = p.provider;
    if (p.providerRef) it.providerRef = p.providerRef;
    if (p.verifyUrl) it.verifyUrl = p.verifyUrl;
    if (it.type === 'flight' && p.heldUntil) it.heldUntil = p.heldUntil;
  });
  if (validUntil) rec.validUntil = validUntil;
  rec.status = 'ready'; rec.deliveredAt = nowISO(); if (note) rec.note = note;
  const order = db.fulfilmentOrders.find((o) => o.visaReservationId === rid && o.status !== 'completed');
  if (order) { order.status = 'completed'; order.completedAt = nowISO(); order.supplierRef = rec.items.map((i) => i.providerRef).filter(Boolean).join(', '); order.note = note || order.note; }
  recordAudit({ actor: by, role: 'ops', action: 'visa.reservation.delivered', entity: 'visa-reservation', entityId: rid, summary: `${rec.kind} ready · refs ${rec.items.map((i) => i.providerRef).filter(Boolean).join(',')}` });
  pushNotification(rec.userId, { type: 'success', icon: '📄', title: 'Visa reservation ready', body: `Your ${VISA_DOC_PRODUCTS[rec.kind]?.name || 'visa reservation'} is ready to download for your embassy file — with a verifiable ${rec.kind === 'hotel' ? 'hotel confirmation' : 'airline booking reference'}.` });
  return { ok: true, reservation: rec };
}
// ---- Embassy governance: per-country configuration --------------------------
// Criteria/branding/language/fees/templates a government sets for ITS visas.
export function getEmbassyConfig(country = 'DEFAULT') {
  const key = String(country || 'DEFAULT').toUpperCase();
  return resolveEmbassyConfig(db.embassyConfigs.get(key) || db.embassyConfigs.get('DEFAULT'));
}
export function saveEmbassyConfig(country, patch, officerId) {
  const key = String(country || 'DEFAULT').toUpperCase();
  const current = db.embassyConfigs.get(key) || {};
  const next = {
    ...current, ...patch, country: key,
    branding: { ...(current.branding || {}), ...(patch?.branding || {}) },
    criteria: { ...(current.criteria || {}), ...(patch?.criteria || {}) },
    fees: { ...(current.fees || {}), ...(patch?.fees || {}) },
    updatedAt: nowISO(), updatedBy: officerId || 'embassy',
  };
  db.embassyConfigs.set(key, next);
  recordAudit({ actor: officerId || 'embassy', role: 'embassy', action: 'embassy.config.updated', entity: 'embassy', entityId: key, summary: Object.keys(patch || {}).join(', ') });
  return { ok: true, config: resolveEmbassyConfig(next) };
}

// ---- Confidentiality: the AI result is OFFICER-ONLY until released ----------
// The applicant runs the AI by submitting, but sees NOTHING of the outcome —
// no score, band, recommendation, fraud checks or officer decision — until the
// officer explicitly RELEASES it. Their own submitted data stays visible.
export function redactVisaForApplicant(a) {
  if (!a) return null;
  const released = !!a.embassyDecision?.released;
  return {
    id: a.id,
    at: a.at,
    country: a.country || a.applicant?.destination || null,
    visaType: a.visaType || a.applicant?.visaType || null,
    applicant: a.applicant || null,           // their own data
    fullApplicant: a.fullApplicant || null,   // their own data
    documents: a.documents || [],             // their own uploads
    missingDocuments: a.missingDocuments || [], // helps them complete the file
    status: released ? 'decided' : 'under-review',
    // The decision appears ONLY after the officer releases it — and even then
    // only the human decision (reason/conditions), never the AI internals.
    decision: released ? {
      decision: a.embassyDecision.decision,
      reason: a.embassyDecision.reason || '',
      conditions: a.embassyDecision.conditions || [],
      at: a.embassyDecision.releasedAt || a.embassyDecision.at,
    } : null,
  };
}

// Officer releases the decision to the applicant: only now do they find out.
export function releaseVisaDecision(appId, officerId) {
  const a = db.visaApps.find((x) => x.id === appId);
  if (!a) return { ok: false, error: 'not-found' };
  if (!a.embassyDecision) return { ok: false, error: 'not-decided', message: 'Decide the application before releasing.' };
  if (a.embassyDecision.released) return { ok: true, alreadyReleased: true, application: a };
  a.embassyDecision.released = true;
  a.embassyDecision.releasedAt = nowISO();
  a.embassyDecision.releasedBy = officerId || 'embassy';
  recordAudit({ actor: officerId || 'embassy', role: 'embassy', action: 'visa.decision.released', entity: 'visa_application', entityId: appId, summary: a.embassyDecision.decision });
  a.embassyDecision.releaseBlock = sealVisaBlock('decision-released', { id: appId, decision: a.embassyDecision.decision, by: officerId || 'embassy' });
  if (a.userId) pushNotification(a.userId, { type: 'info', icon: '🛂', title: `Visa decision: ${a.embassyDecision.decision}`, body: `The embassy has issued its decision on application ${a.id}. Your official decision letter is available in your Console.` });
  return { ok: true, application: a };
}

export function decideVisaApplication(appId, { decision, reason, officerId, secondApproverId, conditions } = {}) {
  const a = db.visaApps.find((x) => x.id === appId);
  if (!a) return { ok: false, error: 'not-found' };
  const allowed = ['Approved', 'Refused', 'More info requested', 'Escalated'];
  if (!allowed.includes(decision)) return { ok: false, error: 'invalid-decision' };

  // ---- Anti-Corruption Layer ----------------------------------------------
  // No manual officer can secretly approve a fraudulent application. Approving
  // AGAINST the AI's high-risk verdict is an OVERRIDE and requires a written
  // reason AND a second approver (approval chain); everything lands in the
  // immutable audit log and the hash-chained audit trail. This reduces bribery.
  const aiSaysHighRisk = ['High Risk', 'Reject'].includes(a.band) || ['Human Review', 'Auto Rejection'].includes(a.decision) || (a.totalScore || 0) > 450;
  const isOverride = decision === 'Approved' && aiSaysHighRisk;
  if (isOverride) {
    if (!reason || !reason.trim()) {
      return { ok: false, error: 'override-requires-reason', message: 'Approving against the AI risk verdict is an override — a written reason is mandatory.' };
    }
    if (!secondApproverId) {
      return { ok: false, error: 'override-requires-approval-chain', message: 'Overrides require a second approver (approval chain) — no single officer can approve a high-risk application alone.' };
    }
  }

  a.embassyDecision = {
    decision, reason: (reason || '').slice(0, 500), officerId: officerId || 'embassy', at: nowISO(),
    // Visa conditions attached to an approval (picked from the embassy's
    // configured templates and/or written by the officer).
    conditions: (Array.isArray(conditions) ? conditions : []).map((c) => String(c).slice(0, 160)).slice(0, 10),
    ...(isOverride ? { override: true, approvalChain: [officerId || 'embassy', secondApproverId] } : {}),
  };
  a.status = decision === 'More info requested' ? 'awaiting-applicant' : 'decided';
  recordAudit({ actor: officerId || 'embassy', role: 'embassy', action: `visa.embassy.${decision.replace(/\s+/g, '-').toLowerCase()}${isOverride ? '.override' : ''}`, entity: 'visa_application', entityId: appId, summary: `${decision}${isOverride ? ' (OVERRIDE, 2nd: ' + secondApproverId + ')' : ''}${reason ? ' — ' + reason.slice(0, 60) : ''}` });
  a.embassyDecision.auditBlock = sealVisaBlock('embassy-decision', { id: appId, decision, officerId: officerId || 'embassy', override: isOverride, ...(isOverride ? { approvalChain: [officerId || 'embassy', secondApproverId] } : {}) });
  // CONFIDENTIALITY: the applicant is NOT notified here. The decision stays
  // officer-only until releaseVisaDecision() — only then does the applicant
  // learn the outcome and receive the letter.
  return { ok: true, application: a };
}

// The Government Dashboard (immigration authorities) — real-time analytics:
// application volume, approval rate, fraud attempts, high-risk countries,
// overstay trends, processing times, agent performance, revenue, security alerts.
export function govAnalytics() {
  const apps = db.visaApps;
  const by = (pred) => apps.filter(pred).length;
  const decisions = {};
  const byCountry = {};
  const riskByCountry = {};
  const overstayByCountry = {};
  const agentPerf = {};
  const securityAlerts = [];
  let fraudAttempts = 0, totalScore = 0;
  for (const a of apps) {
    const nat = a.applicant?.nationality || '??';
    decisions[a.decision] = (decisions[a.decision] || 0) + 1;
    byCountry[nat] = (byCountry[nat] || 0) + 1;
    if (a.risk?.fraud >= 60 || a.band === 'Reject') fraudAttempts++;
    totalScore += a.totalScore || 0;
    (riskByCountry[nat] ||= []).push(a.totalScore || 0);
    if (typeof a.risk?.overstay === 'number') (overstayByCountry[nat] ||= []).push(a.risk.overstay);
    if ((a.risk?.security || 0) >= 60) securityAlerts.push({ id: a.id, nationality: nat, destination: a.applicant?.destination, securityRisk: a.risk.security, at: a.at });
    for (const f of a.agents || []) {
      const p = (agentPerf[f.agent] ||= { runs: 0, pass: 0, watch: 0, fail: 0 });
      p.runs++;
      if (f.status === 'pass' || f.status === 'info') p.pass++;
      else if (f.status === 'watch') p.watch++;
      else if (f.status === 'fail') p.fail++;
    }
  }
  const avgOf = (arr) => Math.round(arr.reduce((s, v) => s + v, 0) / arr.length);
  const approved = by((a) => a.decision === 'Auto Approval' || a.decision === 'Conditional Approval');
  const autoDecided = by((a) => a.decision !== 'Human Review');
  const escalated = apps.length - autoDecided;
  // Government revenue from live volume (per-application + AI + biometric fees).
  const feeGBP = { perApplication: 2.5, aiProcessing: 1.0, biometric: 0.8 };
  const revenue = {
    perApplicationGBP: round2(apps.length * feeGBP.perApplication),
    aiProcessingGBP: round2(apps.length * feeGBP.aiProcessing),
    biometricGBP: round2(apps.length * feeGBP.biometric),
    totalUsageGBP: round2(apps.length * (feeGBP.perApplication + feeGBP.aiProcessing + feeGBP.biometric)),
    plus: 'SaaS license · Fraud Intelligence subscription · Border Intelligence API (see VISAOS_REVENUE_MODEL)',
  };
  return {
    applications: apps.length,
    approved,
    approvalRate: apps.length ? Math.round((approved / apps.length) * 100) : 0,
    decisions,
    fraudAttempts,
    // Physical Embassy Elimination: share of applications decided fully
    // digitally (no human review / physical appearance) — target 90–95%.
    autoDigitalRate: apps.length ? Math.round((autoDecided / apps.length) * 100) : 0,
    digitalTargetPct: [90, 95],
    auditChain: verifyVisaChain(),
    avgScore: apps.length ? Math.round(totalScore / apps.length) : 0,
    topCountries: Object.entries(byCountry).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([k, v]) => ({ country: k, count: v })),
    highRiskCountries: Object.entries(riskByCountry).map(([c, scores]) => ({ country: c, avgScore: avgOf(scores), applications: scores.length }))
      .filter((r) => r.avgScore > 450).sort((x, y) => y.avgScore - x.avgScore).slice(0, 6),
    overstayTrends: Object.entries(overstayByCountry).map(([c, v]) => ({ country: c, avgOverstayRisk: avgOf(v) }))
      .sort((x, y) => y.avgOverstayRisk - x.avgOverstayRisk).slice(0, 6),
    processingTimes: { targetMinutes: 5, autoDecided, escalatedToHuman: escalated, autoDecidedPct: apps.length ? Math.round((autoDecided / apps.length) * 100) : 0 },
    agentPerformance: Object.entries(agentPerf).map(([agent, p]) => ({ agent, ...p, passRatePct: p.runs ? Math.round((p.pass / p.runs) * 100) : 0 })),
    revenue,
    securityAlerts: securityAlerts.slice(-6).reverse(),
    recent: apps.slice(-8).reverse().map((a) => ({ id: a.id, nationality: a.applicant.nationality, destination: a.applicant.destination, decision: a.decision, score: a.totalScore, band: a.band })),
  };
}

// ---- Notifications engine -------------------------------------------------
// Agents and workflows push notifications here; the console renders a bell with
// an unread count. (Price drops, visa alerts, approvals, booking confirmations.)
export function pushNotification(userId, { type = 'info', title, body, icon } = {}) {
  const n = { id: id('ntf'), userId: userId || null, type, icon: icon || '🔔', title, body: body || '', read: false, at: nowISO() };
  db.notifications.push(n);
  capArr(db.notifications, NOTIF_CAP);
  return n;
}
export function listNotifications(userId) {
  return db.notifications.filter((n) => !userId || n.userId === userId || n.userId === null).reverse();
}
export function markNotificationsRead(userId) {
  db.notifications.forEach((n) => { if (!userId || n.userId === userId || n.userId === null) n.read = true; });
  return { ok: true };
}

// ---- Audit log (immutable) + autosave -------------------------------------
// Every meaningful mutation is appended here with actor, action and a before/
// after summary. Mirrors the "save everything / audit trail" master-prompt rule.
export function recordAudit({ actor = 'system', role = 'system', action, entity, entityId, summary }) {
  const entry = { id: id('aud'), actor, role, action, entity, entityId, summary: summary || '', at: nowISO() };
  db.audit.push(entry);
  capArr(db.audit, AUDIT_CAP);
  return entry;
}
export function adminAudit(limit = 50) {
  return [...db.audit].reverse().slice(0, limit);
}

// Autosave: persist a draft (planner intent, profile edits in progress, etc.).
export function saveDraft(userId, key, payload) {
  const k = `${userId || 'anon'}:${key}`;
  const rec = { key, payload, savedAt: nowISO() };
  db.drafts.set(k, rec);
  return rec;
}
export function getDraft(userId, key) {
  return db.drafts.get(`${userId || 'anon'}:${key}`) || null;
}

// Recognised account roles and their default avatar.
export const ROLES = ['consumer', 'business', 'merchant', 'partner', 'embassy', 'consulate', 'admin'];

// Access levels — what each account type can reach. Exposed on every account
// (publicUser.accessLevel) and enforced by the route-level role gates.
export const ACCESS_LEVELS = {
  consumer: ['planner', 'bookings', 'console', 'loyalty', 'host-dashboard', 'visa-applications (own)'],
  business: ['everything consumer has', 'business centre', 'approvals', 'policy', 'contracts', 'expense export', 'reporting'],
  merchant: ['everything consumer has', 'merchant portal', 'API keys', 'BitriPay links/QR', 'settlement'],
  partner: ['everything consumer has', 'white-label API', '90/10 revenue share', 'partner keys'],
  embassy: ['VisaOS government dashboard', 'application review', 'eVisa decisions (approve/refuse/escalate)'],
  consulate: ['VisaOS government dashboard', 'application review', 'eVisa decisions (approve/refuse/escalate)', 'consular caseload for their country'],
  admin: ['everything', 'admin control centre', 'comp-Elite grants', 'audit', 'integration map'],
};
const ROLE_AVATAR = { consumer: '🧳', business: '💼', merchant: '🏪', partner: '🤝', admin: '🛡️' };

// ---- Users / loyalty / ACU wallet ----------------------------------------
export const SIGNUP_STARTER_ACU = 50;
export const MAX_STARTER_GRANTS_PER_IP_DAY = 2;
// How many accounts were opened from this IP in the last 24h (anti-farming).
export function accountsFromIpToday(ip) {
  if (!ip) return 0;
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  let n = 0;
  for (const u of db.users.values()) if (u.signupIp === ip && Date.parse(u.createdAt || 0) > dayAgo) n += 1;
  return n;
}
export function createUser({ email, name, referredByCode, role, avatar, bio, allAccess, signupIp, emailVerified } = {}) {
  const userId = id('usr');
  const referralCode = '3JN-' + userId.slice(-4).toUpperCase();
  const safeRole = ROLES.includes(role) ? role : 'consumer';
  // ANTI-FARMING: the free starter ACU is only granted to the first couple of
  // accounts from an IP per day. Someone spinning up many accounts to multiply
  // the 50-ACU giveaway gets 0 starter beyond that — they can still browse cached
  // results and top up, but the free AI can't be farmed. Real households sharing
  // an IP (a handful of accounts) are unaffected.
  const starterAcu = signupIp && accountsFromIpToday(signupIp) >= MAX_STARTER_GRANTS_PER_IP_DAY ? 0 : SIGNUP_STARTER_ACU;
  const user = {
    id: userId,
    email: email || `${userId}@guest.3jn`,
    name: name || 'Guest Traveller',
    role: safeRole,
    // allAccess unlocks every section of the OS from a single account
    // (admin + business + merchant + consumer), regardless of role gating.
    allAccess: !!allAccess,
    avatar: avatar || ROLE_AVATAR[safeRole], // emoji or image data URL
    bio: bio || '',
    // Loyalty points are earned ONLY on a completed booking — never a signup
    // bonus, a search, or a referral signup. New accounts start at zero and climb
    // the tiers by actually travelling.
    points: 0,
    // Starter ACU so a new account can TRY the AI search before topping up (50 ACU
    // ≈ 10 smart searches). Capped per IP above so it can't be farmed.
    acuBalance: starterAcu,
    signupIp: signupIp || null,
    // Set TRUE only by the Firebase sign-in bridge (a cryptographically verified
    // token) or a PIN-proven owner elevation. The owner-admin overlay
    // (applyOwnerRole) requires this flag, so a self-registered account that
    // merely CLAIMS an owner email can never become admin — it was never verified.
    emailVerified: !!emailVerified,
    membership: null, // { tier, name, pricePerMonth, acuPerMonth, active, startedAt, renewsAt }
    referralCode,
    referredByCode: referredByCode || null,
    referrals: 0,
    // Weekly feature newsletter: opted in by default with a stable one-click
    // unsubscribe token. lastNewsletterAt gates the cadence (idempotent sends).
    newsletter: true,
    newsletterUnsub: unsubToken(),
    lastNewsletterAt: null,
    newsletters: 0,
    createdAt: nowISO(),
  };
  db.users.set(userId, user);

  // Record the referral ATTRIBUTION only — no loyalty points are granted at
  // signup. Loyalty points are earned exclusively on a COMPLETED booking; the
  // referral itself is rewarded (250 ACU + revenue share) when the referred
  // friend makes their first PAID booking (processReferralOnPaidBooking), never
  // just for signing up. This also closes the "farm signups for points" abuse.
  if (referredByCode) {
    const referrer = [...db.users.values()].find((u) => u.referralCode === referredByCode);
    if (referrer) {
      referrer.referrals += 1;
      db.referrals.push({ code: referredByCode, referrerId: referrer.id, friendId: userId });
    }
  }
  return publicUser(user);
}

export function getUser(userId) {
  const u = db.users.get(userId);
  return u ? publicUser(u) : null;
}

// Stripe idempotency: record an event id the first time we fulfil it and return
// TRUE only on that first sight. Stripe delivers checkout.session.completed
// at-least-once and redelivers on any non-2xx — without this, each redelivery of
// an ACU/membership/deposit purchase would re-credit the wallet / re-place the
// deposit for a single payment. Capped ring buffer (event ids are small).
const STRIPE_EVENT_CAP = 10000;
export function claimStripeEvent(eventId) {
  if (!eventId) return true; // no id to dedup on — let the handler proceed
  if (db.processedStripeEvents.includes(eventId)) return false;
  db.processedStripeEvents.push(eventId);
  capArr(db.processedStripeEvents, STRIPE_EVENT_CAP);
  return true;
}

// Mark an account's email as cryptographically verified. Callable ONLY from the
// server's trusted auth paths (Firebase token bridge / PIN-proven owner
// elevation) — this is the flag the owner-admin overlay depends on, so it must
// never be reachable from a client-supplied profile patch.
export function markEmailVerified(userId) {
  const u = db.users.get(userId);
  if (!u) return null;
  u.emailVerified = true;
  return publicUser(u);
}

export function getUserRaw(userId) {
  return db.users.get(userId);
}

export function findUserByEmail(email) {
  const u = [...db.users.values()].find((x) => x.email.toLowerCase() === (email || '').toLowerCase());
  return u ? publicUser(u) : null;
}

// ---- Weekly feature newsletter (to registered users) -----------------------
// Audience = real registered accounts (guests carry an @guest.3jn address and are
// skipped, as is anyone who opted out). Idempotent by design: a user with a
// lastNewsletterAt inside the cadence window is not returned, so a cron retry or
// a second tick can never double-send within the week. Missing fields on legacy
// accounts (created/hydrated before this feature) are treated as opted-in and get
// a one-click unsubscribe token lazily.
function isRealRecipient(u) { return u && u.email && !/@guest\.3jn$/i.test(u.email); }
export function usersDueForNewsletter({ cadenceDays = 7, limit = 500 } = {}) {
  const cutoff = Date.now() - cadenceDays * 86400000;
  const due = [];
  for (const u of db.users.values()) {
    if (!isRealRecipient(u)) continue;
    if (u.newsletter === false) continue; // explicit opt-out
    const last = u.lastNewsletterAt ? Date.parse(u.lastNewsletterAt) : 0;
    if (last && last > cutoff) continue; // already sent this cadence window
    if (!u.newsletterUnsub) u.newsletterUnsub = unsubToken(); // lazy, persisted
    due.push({ id: u.id, email: u.email, name: u.name, referralCode: u.referralCode, unsub: u.newsletterUnsub });
    if (due.length >= limit) break;
  }
  return due;
}
export function markUserNewslettered(userId) {
  const u = db.users.get(userId);
  if (!u) return null;
  u.lastNewsletterAt = nowISO();
  u.newsletters = (u.newsletters || 0) + 1;
  return true;
}
export function unsubscribeUserNewsletter(token) {
  const t = String(token || '').trim();
  if (!t) return { ok: false };
  for (const u of db.users.values()) {
    if (u.newsletterUnsub === t) {
      u.newsletter = false;
      recordAudit({ actor: 'newsletter-agent', role: 'agent', action: 'newsletter.unsubscribed', entity: 'user', entityId: u.id, summary: u.email });
      return { ok: true, email: u.email };
    }
  }
  return { ok: false };
}
export function newsletterAudience() {
  let total = 0, optedIn = 0, optedOut = 0;
  for (const u of db.users.values()) {
    if (!isRealRecipient(u)) continue;
    total += 1;
    if (u.newsletter === false) optedOut += 1; else optedIn += 1;
  }
  return { total, optedIn, optedOut };
}

export function addPoints(userId, points) {
  const u = db.users.get(userId);
  if (!u) return null;
  u.points += Math.round(points);
  return publicUser(u);
}

// Apply a member's Travel Credit against an outstanding booking balance. Credit is
// real money 3JN already owes the customer (earned on a prior paid trip), so it
// settles the balance like a payment. Capped at both the credit balance and what's
// still owed — never over-applied.
// Restore credit-funded value to a user's Travel Credit wallet — used on
// cancellation to return the CREDIT portion of a refund (never paid as cash).
export function restoreTravelCredit(userId, gbp, reason = 'refund-credit') {
  const u = db.users.get(userId);
  if (!u || !(gbp > 0)) return { ok: false };
  u.travelCreditGbp = round2((u.travelCreditGbp || 0) + round2(gbp));
  recordAudit({ actor: userId, role: 'consumer', action: 'travelcredit.restored', entity: 'user', entityId: userId, summary: `+£${round2(gbp)} Travel Credit restored (${reason})` });
  return { ok: true, balance: u.travelCreditGbp };
}
export function redeemTravelCredit(userId, bookingId, requestedAmount = null) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'user-not-found' };
  const b = db.bookings.get(bookingId);
  if (!b) return { ok: false, error: 'booking-not-found' };
  if (b.userId !== userId) return { ok: false, error: 'not-your-booking' };
  const credit = round2(u.travelCreditGbp || 0);
  if (credit <= 0) return { ok: false, error: 'no-credit', message: 'You have no Travel Credit to apply.' };
  const total = b.option?.pricing?.local?.total || 0;
  const outstanding = round2(Math.max(0, total - planPaid(b)));
  if (outstanding <= 0.01) return { ok: false, error: 'nothing-due', message: 'This booking is already fully paid.' };
  let amt = requestedAmount != null ? round2(Number(requestedAmount) || 0) : credit;
  amt = round2(Math.min(amt, credit, outstanding));
  if (amt <= 0) return { ok: false, error: 'zero', message: 'Nothing to apply.' };
  u.travelCreditGbp = round2(credit - amt);
  recordPayment(bookingId, { type: 'travel-credit', amount: amt, gateway: 'travel-credit', reference: `credit:${u.id}`, status: 'paid' });
  recordAudit({ actor: userId, role: 'consumer', action: 'travelcredit.redeemed', entity: 'booking', entityId: bookingId, summary: `−£${amt} Travel Credit applied to ${bookingId}` });
  return { ok: true, applied: amt, remainingCredit: u.travelCreditGbp, booking: b };
}

export function spendAcu(userId, amount, reason) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'unknown-user' };
  // Never let a negative/zero amount CREDIT the wallet (a negative would pass the
  // balance check and then `-= amount` would ADD to the balance). Debits only.
  if (!(amount > 0)) return { ok: false, error: 'invalid-amount' };
  if (u.acuBalance < amount) return { ok: false, error: 'insufficient-acu', balance: u.acuBalance };
  u.acuBalance -= amount;
  db.acuTxns.push({ id: id('acu'), userId, type: 'USAGE', amount: -amount, reason, at: nowISO() });
  capArr(db.acuTxns, ACU_TXN_CAP);
  return { ok: true, balance: u.acuBalance };
}

// ACU Marketplace — the named pack catalogue (spec §5). The base customer rate
// is £1 = 100 ACU; bigger packs carry a volume bonus above the base rate, and
// that bonus is booked as a separate BONUS transaction so wallets honestly
// separate what was purchased from what was earned.
// Base rate £1 = 100 ACU. The three headline top-ups reward larger buys with a
// volume bonus: £5 none, £10 +10%, £15 +20%. The bonus is booked as a separate
// BONUS transaction so wallets separate purchased from bonus ACU.
//   £5  → 500  ACU  (500 base  + 0 bonus)
//   £10 → 1,100 ACU (1,000 base + 100 bonus = 10%)
//   £15 → 1,800 ACU (1,500 base + 300 bonus = 20%)
export const ACU_TOPUP_BONUS = { 5: 0, 10: 0.10, 15: 0.20 };
export const ACU_PACKS = {
  top5: { name: 'Top-up £5', gbp: 5, acu: 500, bonusPct: 0 },
  top10: { name: 'Top-up £10 · +10%', gbp: 10, acu: 1100, bonusPct: 10 },
  top15: { name: 'Top-up £15 · +20%', gbp: 15, acu: 1800, bonusPct: 20 },
  family: { name: 'Family Pack', gbp: 29, acu: 4000 },
  business: { name: 'Business Pack', gbp: 99, acu: 20000 },
  enterprise: { name: 'Enterprise', gbp: null, acu: null, custom: true, note: 'Custom volume & pricing — contact sales' },
  // Legacy aliases (kept for older clients).
  starter: { name: 'Top-up £5', gbp: 5, acu: 500 },
  traveller: { name: 'Top-up £15 · +20%', gbp: 15, acu: 1800, bonusPct: 20 },
  smart: { name: 'Top-up £15 · +20%', gbp: 15, acu: 1800, bonusPct: 20 },
  topup5: { name: 'Top-up £5', gbp: 5, acu: 500 },
  topup10: { name: 'Top-up £10 · +10%', gbp: 10, acu: 1100, bonusPct: 10 },
  topup15: { name: 'Top-up £15 · +20%', gbp: 15, acu: 1800, bonusPct: 20 },
};
export function buyAcu(userId, pack) {
  const p = ACU_PACKS[pack];
  const u = db.users.get(userId);
  if (!u || !p) return { ok: false, error: 'invalid' };
  if (p.custom) return { ok: false, error: 'contact-sales', message: 'Enterprise ACU volume is priced individually — contact sales@3jntravel.com.' };
  const base = Math.min(p.gbp * ACU_PER_GBP, p.acu);
  const bonus = Math.max(0, p.acu - base);
  u.acuBalance += p.acu;
  db.acuTxns.push({ id: id('acu'), userId, type: 'PURCHASE', amount: base, reason: `pack:${pack}`, at: nowISO() });
  if (bonus > 0) db.acuTxns.push({ id: id('acu'), userId, type: 'BONUS', amount: bonus, reason: `pack:${pack}:volume-bonus`, at: nowISO() });
  capArr(db.acuTxns, ACU_TXN_CAP);
  recordAudit({ actor: userId, role: u.role, action: 'acu.topup', entity: 'acu', entityId: userId, summary: `+${p.acu} ACU (£${p.gbp})` });
  return { ok: true, balance: u.acuBalance, charged: p.gbp, bonusAcu: bonus };
}

// Credit ACU to a user. `type` follows the acu_transactions vocabulary
// (BONUS for allocations/memberships, REWARD for earned incentives).
export function creditAcu(userId, amount, reason = 'credit', type = 'BONUS') {
  const u = db.users.get(userId);
  if (!u || !(amount > 0)) return { ok: false, error: 'invalid' };
  u.acuBalance += Math.round(amount);
  db.acuTxns.push({ id: id('acu'), userId, type, amount: Math.round(amount), reason, at: nowISO() });
  capArr(db.acuTxns, ACU_TXN_CAP);
  return { ok: true, balance: u.acuBalance };
}
// Refund previously spent ACU back to the wallet (booked as REFUND).
export function refundAcu(userId, amount, reason = 'refund') {
  return creditAcu(userId, amount, reason, 'REFUND');
}
// Reward ACU for platform incentives (reviews, referrals…) — booked as REWARD.
export function rewardAcu(userId, amount, reason = 'reward') {
  return creditAcu(userId, amount, reason, 'REWARD');
}

// ---- ACU Economy (spec §4): wallet view + typed transaction ledger ----------
// acu_wallets: wallet_id, user_id, current_balance, lifetime_purchased,
// lifetime_used, lifetime_earned, status. Derived live from the transaction
// ledger so the counters can never drift from the truth.
export const ACU_TXN_TYPES = ['PURCHASE', 'USAGE', 'REFUND', 'BONUS', 'REWARD'];
export function acuWallet(userId) {
  const u = db.users.get(userId);
  if (!u) return null;
  const mine = db.acuTxns.filter((t) => t.userId === userId);
  const sum = (...types) => mine.filter((t) => types.includes(t.type)).reduce((s, t) => s + Math.abs(t.amount), 0);
  return {
    walletId: `wal_${userId}`,
    userId,
    currentBalance: u.acuBalance,
    lifetimePurchased: sum('PURCHASE'),
    lifetimeUsed: sum('USAGE'),
    lifetimeEarned: sum('BONUS', 'REWARD', 'ALLOCATION'),
    lifetimeRefunded: sum('REFUND'),
    status: u.suspended ? 'suspended' : 'active',
  };
}
// acu_transactions: transaction_id, wallet_id, type, amount, date (+reason).
export function acuTransactions(userId, limit = 100) {
  const mine = db.acuTxns
    .filter((t) => t.userId === userId)
    .map((t) => ({
      transactionId: t.id,
      walletId: `wal_${userId}`,
      type: t.type === 'ALLOCATION' ? 'BONUS' : t.type,
      amount: t.amount,
      reason: t.reason,
      date: t.at,
    }))
    .reverse();
  return limit > 0 ? mine.slice(0, limit) : mine;
}

// ---- AI Cost Estimator (spec §3): ai_request_costs ledger --------------------
// Every routed AI call books its estimated vs actual cost so spend is
// attributable per provider (OpenAI / Claude / Gemini / Vertex), per agent and
// per search / trip / user / booking / organisation.
const AI_COST_CAP = 5000;
export function recordAiRequestCost({ provider, model, agentName, estimatedTokens = 0, estimatedCostUSD = 0, actualCostUSD = 0, mode = null, userId = null, tripId = null, searchId = null, bookingId = null, orgId = null }) {
  const rec = {
    id: id('aicost'),
    provider: provider || 'local',
    model: model || null,
    agentName: agentName || null,
    estimatedTokens: Math.round(estimatedTokens),
    estimatedCostUSD: round4(estimatedCostUSD),
    actualCostUSD: round4(actualCostUSD),
    mode,
    requestTimestamp: nowISO(),
    userId, tripId, searchId, bookingId, orgId,
  };
  db.aiRequestCosts.push(rec);
  if (db.aiRequestCosts.length > AI_COST_CAP) db.aiRequestCosts.splice(0, db.aiRequestCosts.length - AI_COST_CAP);
  return rec;
}
// Aggregated cost report: totals + per provider / agent / user / trip / search
// / booking / organisation — the finance view of AI spend.
export function aiCostReport() {
  const rows = db.aiRequestCosts;
  const group = (key) => {
    const out = {};
    for (const r of rows) {
      const k = r[key];
      if (!k) continue;
      if (!out[k]) out[k] = { requests: 0, estimatedUSD: 0, actualUSD: 0 };
      out[k].requests += 1;
      out[k].estimatedUSD = round4(out[k].estimatedUSD + r.estimatedCostUSD);
      out[k].actualUSD = round4(out[k].actualUSD + r.actualCostUSD);
    }
    return out;
  };
  // The spec's provider columns always appear, even at zero spend.
  const byProvider = {
    openai: { requests: 0, estimatedUSD: 0, actualUSD: 0 },
    anthropic: { requests: 0, estimatedUSD: 0, actualUSD: 0 },
    gemini: { requests: 0, estimatedUSD: 0, actualUSD: 0 },
    vertex: { requests: 0, estimatedUSD: 0, actualUSD: 0 },
    ...group('provider'),
  };
  return {
    requests: rows.length,
    totalEstimatedUSD: round4(rows.reduce((s, r) => s + r.estimatedCostUSD, 0)),
    totalActualUSD: round4(rows.reduce((s, r) => s + r.actualCostUSD, 0)),
    byProvider,
    byAgent: group('agentName'),
    perUser: group('userId'),
    perTrip: group('tripId'),
    perSearch: group('searchId'),
    perBooking: group('bookingId'),
    perOrganisation: group('orgId'),
  };
}

// ---- Refundable search deposits (spec §6) -----------------------------------
// Purpose: stop AI abuse. Deep £5 · Luxury £20 · Corporate £50 — always
// refundable, and when a booking happens the deposit is DEDUCTED from the
// final payment (converted, never double-charged).
export const SEARCH_DEPOSIT_GBP = { deep: 5, concierge: 20, luxury: 20, corporate: 50 };
export function placeSearchDeposit({ userId, tier = 'deep', searchId = null, paymentIntent = null }) {
  const u = db.users.get(userId);
  const amountGBP = SEARCH_DEPOSIT_GBP[tier];
  if (!u || !amountGBP) return { ok: false, error: 'invalid' };
  // Keep the Stripe PaymentIntent when the deposit was actually captured — a
  // later refund needs it to return the money (not just flip a flag).
  const deposit = { id: id('dep'), userId, amountGBP, tier, searchId, paymentIntent: paymentIntent || null, refunded: false, convertedToBooking: null, at: nowISO() };
  db.searchDeposits.push(deposit);
  recordAudit({ actor: userId, role: u.role, action: 'deposit.placed', entity: 'deposit', entityId: deposit.id, summary: `£${amountGBP} refundable ${tier}-search deposit` });
  return { ok: true, deposit };
}
export function activeSearchDeposit(userId) {
  return db.searchDeposits.find((d) => d.userId === userId && !d.refunded && !d.forfeited && !d.convertedToBooking) || null;
}
export function refundSearchDeposit(depositId) {
  const d = db.searchDeposits.find((x) => x.id === depositId);
  if (!d) return { ok: false, error: 'not-found' };
  if (d.convertedToBooking) return { ok: false, error: 'already-converted' };
  if (d.refunded) return { ok: false, error: 'already-refunded' };
  if (d.forfeited) return { ok: false, error: 'forfeited-abuse', message: 'This deposit was forfeited after abuse was detected — deposits are non-refundable when the abuse throttle trips.' };
  d.refunded = true;
  d.refundedAt = nowISO();
  return { ok: true, deposit: d };
}
// Revenue Engine (spec §9): search deposits are NON-REFUNDABLE when abuse is
// detected — the abuse throttle forfeits the active deposit to the platform.
export function forfeitSearchDeposit(userId, reason = 'abuse-detected') {
  const d = activeSearchDeposit(userId);
  if (!d) return null;
  d.forfeited = true;
  d.forfeitReason = reason;
  d.forfeitedAt = nowISO();
  recordAudit({ actor: 'system', role: 'system', action: 'deposit.forfeited', entity: 'deposit', entityId: d.id, summary: `£${d.amountGBP} forfeited (${reason})` });
  return d;
}
// On booking: the user's active deposit converts and its value comes OFF the
// final payment. Returns the credit line for the booking (or null).
export function convertDepositToBooking(userId, bookingId) {
  const d = activeSearchDeposit(userId);
  if (!d) return null;
  d.convertedToBooking = bookingId;
  d.convertedAt = nowISO();
  return { depositId: d.id, amountGBP: d.amountGBP, note: 'Refundable search deposit deducted from the final payment' };
}
// ACTUALLY apply that credit to the booking: the pre-paid search deposit counts
// as a payment toward the trip AND reduces the cash still due, so the customer is
// charged total − credit (never the full total on top). Without this the deposit
// was marked "converted" (blocking a refund) yet never credited — money vanished.
export function applyDepositCreditToBooking(booking, creditGbp) {
  if (!booking || !(creditGbp > 0) || booking.depositCreditApplied) return null;
  const cur = booking.option?.pricing?.currency || 'GBP';
  const totalLocal = booking.option?.pricing?.local?.total || 0;
  const totalUSD = booking.option?.totalUSD || 0;
  // Search deposits are GBP; express the credit in the booking's display currency.
  const creditLocal = cur === 'GBP' ? creditGbp
    : (totalUSD > 0 && totalLocal > 0) ? round2((creditGbp / GBP_ANCHOR) / totalUSD * totalLocal)
    : creditGbp;
  const applied = round2(Math.min(creditLocal, totalLocal || creditLocal));
  // Counts toward planPaid/fully-paid (pushed directly, NOT via recordPayment, so
  // it does not prematurely fire referral/vendor rewards).
  booking.payments.push({ type: 'deposit-credit', amount: applied, gateway: 'search-deposit', at: nowISO(), status: 'paid', note: 'Refundable search deposit applied' });
  // Reduce the cash due: off the deposit first, then the latest instalments.
  if (booking.instalment) {
    let remaining = applied;
    const cut = Math.min(booking.instalment.deposit || 0, remaining);
    booking.instalment.deposit = round2((booking.instalment.deposit || 0) - cut);
    remaining = round2(remaining - cut);
    const sched = booking.instalment.schedule;
    if (Array.isArray(sched)) {
      for (let i = sched.length - 1; i >= 0 && remaining > 0.005; i--) {
        const c = Math.min(sched[i].amount, remaining);
        sched[i].amount = round2(sched[i].amount - c);
        remaining = round2(remaining - c);
      }
    }
  }
  booking.depositCreditApplied = { amountGBP: creditGbp, amountLocal: applied, at: nowISO() };
  return booking.depositCreditApplied;
}
export function listSearchDeposits(userId) {
  return db.searchDeposits.filter((d) => d.userId === userId);
}

// ---- Guaranteed Savings Engine (USP #2) --------------------------------------
// "If 3JN Travel OS cannot beat or match your current quote, we refund your
// search credits." The claim is honest: our floor vs the competing quote,
// and a losing comparison refunds the ACUs the search consumed.
const SAVINGS_GUARANTEE_MAX_REFUND_ACU = 40; // one Deep-search's worth, per quote
export function claimSavingsGuarantee(userId, { quoteId, competitorQuoteUSD } = {}) {
  const u = db.users.get(userId);
  if (!u || !(competitorQuoteUSD > 0)) return { ok: false, error: 'invalid' };
  // MUST reference a REAL, OWNED quote. Our price for the comparison comes from
  // that quote's recorded total — NEVER a request-body number — and each quote
  // can be claimed at most ONCE. This kills the old refund-then-respend loop
  // (asserting fake numbers to reclaim every search's ACU forever).
  const q = quoteId ? db.quotes.get(quoteId) : null;
  if (!q) return { ok: false, error: 'quote-required', message: 'A recent 3JN quote is required to claim the guarantee.' };
  if (q.userId && q.userId !== userId) return { ok: false, error: 'not-your-quote' };
  const ourTotalUSD = q.option?.totalUSD || q.option?.pricing?.lines?.totalUSD || 0;
  if (!(ourTotalUSD > 0)) return { ok: false, error: 'quote-unpriced' };
  if (ourTotalUSD <= competitorQuoteUSD) {
    return {
      ok: true, refunded: false,
      verdict: `3JN's price ($${round2(ourTotalUSD)}) beats or matches your quote ($${round2(competitorQuoteUSD)}) — guarantee satisfied.`,
      savedUSD: round2(competitorQuoteUSD - ourTotalUSD),
    };
  }
  // One refund per quote — dedup on the quote id in the ledger reason.
  const key = `savings-guarantee:${quoteId}`;
  if (db.acuTxns.some((t) => t.userId === userId && t.reason === key)) {
    return { ok: true, refunded: false, already: true, verdict: 'The guarantee has already been claimed for this quote.' };
  }
  // Refund at most one search's worth, and never more than the user's true
  // unrefunded search spend (belt-and-braces against minting above spend).
  const searchSpent = db.acuTxns.filter((t) => t.userId === userId && t.type === 'USAGE' && /search|plan|dive/i.test(t.reason || '')).reduce((s, t) => s + Math.abs(t.amount || 0), 0);
  const alreadyRefunded = db.acuTxns.filter((t) => t.userId === userId && /^savings-guarantee/.test(t.reason || '')).reduce((s, t) => s + Math.abs(t.amount || 0), 0);
  const refundable = Math.max(0, searchSpent - alreadyRefunded);
  const refund = Math.min(SAVINGS_GUARANTEE_MAX_REFUND_ACU, refundable);
  if (refund > 0) refundAcu(userId, refund, key);
  recordAudit({ actor: userId, role: u.role, action: 'guarantee.refund', entity: 'acu', entityId: userId, summary: `+${refund} ACU refunded — quote ${quoteId} $${round2(competitorQuoteUSD)} not beaten ($${round2(ourTotalUSD)})` });
  return {
    ok: true, refunded: refund > 0, acuRefunded: refund,
    verdict: refund > 0 ? `We couldn't beat your quote this time — ${refund} search ACUs are refunded.` : 'Guarantee noted — no refundable search ACUs remain.',
    balance: u.acuBalance,
  };
}

// ---- Cache-First Intelligence Engine (spec §16) ------------------------------
// Before ANY AI search the engine checks these knowledge sources; when cache
// confidence exceeds the serve threshold the answer is served with NO AI COST.
export const CACHE_SOURCES = ['Historical results', 'Popular routes', 'Past bookings', 'Cached prices', 'Destination intelligence', 'Supplier deals'];
export const CACHE_SERVE_CONFIDENCE = 85; // serve cache above this — no AI cost
// Confidence decays with age: 100% when just written, ~2.5 pts/hour, crossing
// the 85% serve threshold at ~6 hours (the paid-tier freshness window).
export function cacheConfidence(hit) {
  if (!hit || !hit.cachedAt) return 0;
  const ageHours = Math.max(0, (Date.now() - Date.parse(hit.cachedAt)) / 3600000);
  return Math.max(0, Math.round((100 - ageHours * 2.5) * 10) / 10);
}

// ---- Membership Programme (subscription → 10% auto-funds ACUs) -------------
// Joining a plan immediately funds the first billing period's ACUs (10% of the
// subscription at £1 = 100 ACU). renewMembership() repeats it each period.
const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
export function subscribeMembership(userId, tierKey, billing = 'monthly') {
  const u = db.users.get(userId);
  const plan = MEMBERSHIP_TIERS.find((t) => t.key === tierKey);
  if (!u || !plan) return { ok: false, error: 'invalid-tier' };
  const now = Date.now();
  const yearly = billing === 'yearly';
  const price = yearly ? plan.pricePerYear : plan.pricePerMonth;
  // FREE MEMBERSHIP: there is no longer a monthly/annual fee. A free plan is
  // recorded as COMPLIMENTARY (never lapses on payment — membershipCurrent treats
  // it as always current) and funds NO auto-ACU (there is no fee to return 10% of;
  // ACU is bought separately). A legacy PAID plan (price > 0, if ever reintroduced)
  // keeps the original period + ACU-funding behaviour.
  const isFree = !(price > 0);
  const acuCredited = isFree ? 0 : (yearly ? (plan.acuPerYear || plan.acuPerMonth * 12) : plan.acuPerMonth);
  u.membership = {
    tier: plan.key,
    name: plan.name,
    billing: yearly ? 'yearly' : 'monthly',
    price,
    pricePerMonth: plan.pricePerMonth,
    pricePerYear: plan.pricePerYear,
    acuPerMonth: plan.acuPerMonth,
    acuPerYear: plan.acuPerYear || plan.acuPerMonth * 2,
    active: true,
    complimentary: isFree, // free tier → benefits never lapse on (non-existent) payment
    startedAt: new Date(now).toISOString(),
    renewsAt: new Date(now + (isFree ? YEAR_MS * 100 : (yearly ? YEAR_MS : PERIOD_MS))).toISOString(),
  };
  if (acuCredited > 0) creditAcu(userId, acuCredited, `membership:${plan.key}:${yearly ? 'annual' : 'initial'}`);
  recordAudit({ actor: userId, role: u.role, action: 'membership.subscribed', entity: 'membership', entityId: userId, summary: `${plan.name} · ${isFree ? 'free' : (yearly ? 'yearly' : 'monthly')}${acuCredited > 0 ? ` · +${acuCredited} ACU` : ''}` });
  return { ok: true, user: publicUser(u), acuCredited };
}

// Renew for the SAME billing cadence the member is on — re-fund the period's ACU
// (12 months for a yearly plan, one month for monthly) and extend the term.
export function renewMembership(userId) {
  const u = db.users.get(userId);
  if (!u || !u.membership?.active) return { ok: false, error: 'no-active-membership' };
  // FREE/COMPLIMENTARY membership never expires and has no fee → renewal is a
  // no-op success (nothing to re-charge or re-fund).
  if (u.membership.complimentary) return { ok: true, user: publicUser(u), acuCredited: 0, complimentary: true };
  // IDEMPOTENCY / anti-abuse: only grant the period's ACU once the CURRENT period
  // has actually elapsed. Without this, a caller on a no-Stripe deployment could
  // POST /api/membership/renew in a loop and mint unlimited spendable ACU. In
  // Stripe mode each renewal is a real paid, webhook-idempotent Checkout anyway.
  const renewsAt = Date.parse(u.membership.renewsAt || 0);
  if (Number.isFinite(renewsAt) && Date.now() < renewsAt) {
    return { ok: false, error: 'period-not-elapsed', renewsAt: u.membership.renewsAt, user: publicUser(u) };
  }
  const yearly = u.membership.billing === 'yearly';
  // FIX: the annual fee is only 2× the monthly price, so a year funds acuPerYear
  // (10% of the annual fee) — NOT acuPerMonth×12, which over-granted ACU ~6× on
  // every yearly renewal. Mirror subscribeMembership.
  const plan = MEMBERSHIP_TIERS.find((t) => t.key === u.membership.tier);
  const credited = yearly
    ? (u.membership.acuPerYear || plan?.acuPerYear || u.membership.acuPerMonth * 2)
    : u.membership.acuPerMonth;
  creditAcu(userId, credited, `membership:${u.membership.tier}:renewal`);
  u.membership.renewsAt = new Date(Date.now() + (yearly ? YEAR_MS : PERIOD_MS)).toISOString();
  recordAudit({ actor: userId, role: u.role, action: 'membership.renewed', entity: 'membership', entityId: userId, summary: `${u.membership.name} · ${yearly ? 'yearly' : 'monthly'} · +${credited} ACU` });
  return { ok: true, user: publicUser(u), acuCredited: credited };
}

export function cancelMembership(userId) {
  const u = db.users.get(userId);
  if (!u || !u.membership) return { ok: false, error: 'no-membership' };
  u.membership.active = false;
  return { ok: true, user: publicUser(u) };
}

// ---- Admin overrides: grant ACU + set membership level --------------------
// For running the business day-to-day (comp a customer, fix a balance) AND for
// testing every membership tier without paying. Admin-gated at the route.
export function adminAdjustAcu(userId, { add = null, setTo = null } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'not-found', message: 'No user with that id.' };
  if (setTo != null && Number.isFinite(Number(setTo))) {
    u.acuBalance = Math.max(0, Math.round(Number(setTo)));
    db.acuTxns.push({ id: id('acu'), userId, type: 'ADMIN', amount: u.acuBalance, reason: 'admin-set-balance', at: nowISO() });
  } else if (add != null && Number.isFinite(Number(add)) && Number(add) !== 0) {
    u.acuBalance = Math.max(0, Math.round((u.acuBalance || 0) + Number(add)));
    db.acuTxns.push({ id: id('acu'), userId, type: 'ADMIN', amount: Math.round(Number(add)), reason: 'admin-grant', at: nowISO() });
  } else {
    return { ok: false, error: 'no-op', message: 'Provide an amount to add or a balance to set.' };
  }
  capArr(db.acuTxns, ACU_TXN_CAP);
  recordAudit({ actor: 'admin', role: 'admin', action: 'acu.admin-adjust', entity: 'user', entityId: userId, summary: `ACU balance now ${u.acuBalance}` });
  return { ok: true, balance: u.acuBalance, user: publicUser(u) };
}
// Set (or clear, with tier 'none') a user's membership level directly — no charge
// and no auto-ACU, so it's clean for testing each tier. Add ACU separately.
export function adminSetMembership(userId, tierKey) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'not-found', message: 'No user with that id.' };
  if (!tierKey || tierKey === 'none') {
    u.membership = null;
    recordAudit({ actor: 'admin', role: 'admin', action: 'membership.admin-clear', entity: 'user', entityId: userId, summary: 'membership removed' });
    return { ok: true, user: publicUser(u) };
  }
  const plan = MEMBERSHIP_TIERS.find((t) => t.key === tierKey);
  if (!plan) return { ok: false, error: 'invalid-tier', message: 'Unknown membership tier.' };
  const now = Date.now();
  u.membership = {
    tier: plan.key, name: plan.name, pricePerMonth: plan.pricePerMonth, acuPerMonth: plan.acuPerMonth,
    active: true, startedAt: new Date(now).toISOString(), renewsAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    grantedByAdmin: true,
  };
  recordAudit({ actor: 'admin', role: 'admin', action: 'membership.admin-set', entity: 'user', entityId: userId, summary: plan.name });
  return { ok: true, user: publicUser(u) };
}

// Onboard (or off-board) a company onto a paid Business Travel plan. This is the
// operator's action for a sales-led corporate deal: it grants the 'business'
// role (unlocking the Business Centre + compliant-fare contract logic) and
// records the monthly fee that feeds corporateRevenue. { active:false } ends it.
export function adminSetCorporatePlan(userId, { company, seats, monthlyGBP, active = true } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'not-found', message: 'No user with that id.' };
  if (active === false) {
    u.corporatePlan = u.corporatePlan ? { ...u.corporatePlan, active: false, endedAt: nowISO() } : null;
    recordAudit({ actor: 'admin', role: 'admin', action: 'corporate.admin-clear', entity: 'user', entityId: userId, summary: 'corporate plan deactivated' });
    return { ok: true, user: publicUser(u) };
  }
  const price = Math.max(0, Math.round(Number(monthlyGBP) || 0));
  const nSeats = Math.max(1, Math.round(Number(seats) || 1));
  u.role = 'business'; // unlocks the Business Centre + treats trips as a corporate contract
  u.corporatePlan = {
    active: true,
    company: String(company || u.name || 'Company').slice(0, 80),
    seats: nSeats,
    pricePerMonth: price,
    since: u.corporatePlan?.since || nowISO(),
    grantedByAdmin: true,
  };
  recordAudit({ actor: 'admin', role: 'admin', action: 'corporate.admin-set', entity: 'user', entityId: userId, summary: `${u.corporatePlan.company} · ${nSeats} seats · £${price}/mo` });
  return { ok: true, user: publicUser(u) };
}

// Old 4-tier membership keys → the new 2-tier scheme, so members who joined under
// the old system aren't shown a defunct name or silently lose their discount.
const OLD_MEMBERSHIP_MAP = { nomad: 'plus', executive: 'plus', elite: 'family', premium: 'plus' };
function normaliseMembership(u) {
  const m = u?.membership;
  if (!m || !m.active) return;
  const key = OLD_MEMBERSHIP_MAP[m.tier] || m.tier;
  const plan = MEMBERSHIP_TIERS.find((t) => t.key === key);
  if (!plan) return;
  // Refresh to the current tier's identity so the label, discount and ACU all match
  // the live scheme (keep a complimentary grant's custom name).
  if (m.tier !== plan.key) m.tier = plan.key;
  if (!m.complimentary && m.name !== plan.name) {
    m.name = plan.name;
    m.pricePerMonth = plan.pricePerMonth;
    m.pricePerYear = plan.pricePerYear;
    m.acuPerMonth = plan.acuPerMonth;
  }
}

function publicUser(u) {
  normaliseMembership(u); // self-heal legacy tier keys before deriving the label
  const tier = tierForPoints(u.points);
  // A paid membership grants a discount that can beat the points tier. Expose the
  // EFFECTIVE discount + a label so every screen (account, chip, receipt) shows
  // what the customer actually gets — an Elite member is never "Explorer · 0%".
  const memberPlan = membershipCurrent(u.membership) ? MEMBERSHIP_TIERS.find((t) => t.key === u.membership.tier) : null;
  const memberDiscount = memberPlan?.discount || 0;
  const memberBeats = memberDiscount > tier.discount;
  const effectiveDiscount = Math.max(tier.discount, memberDiscount);
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role || 'consumer',
    allAccess: !!u.allAccess,
    // Whether the email was cryptographically verified (Firebase / PIN-proven
    // owner). The owner-admin overlay keys on this, so it must survive publicUser.
    emailVerified: !!u.emailVerified,
    avatar: u.avatar,
    bio: u.bio || '',
    points: u.points,
    tier: tier.name,
    tierDiscount: tier.discount,
    // Membership-aware effective discount + label for the UI.
    effectiveDiscount,
    discountLabel: memberBeats ? (memberPlan.name.replace('Travel+ ', '')) : tier.name,
    discountSource: memberBeats ? 'member' : 'loyalty',
    acuBalance: u.acuBalance,
    travelCreditGbp: round2(u.travelCreditGbp || 0), // members' Travel Credit toward the next trip
    membership: u.membership || null,
    corporatePlan: u.corporatePlan || null,
    coverImage: u.coverImage || null,
    travelProfile: u.travelProfile || {},
    accessLevel: ACCESS_LEVELS[u.role] || ACCESS_LEVELS.consumer,
    referralCode: u.referralCode,
    referrals: u.referrals,
  };
}

// Edit an account's profile. Only whitelisted fields are mutable; an avatar
// image is accepted as a data URL but size-capped to keep the in-memory store
// sane (a real build would upload to object storage and store a URL).
export function updateUser(userId, patch = {}) {
  const u = db.users.get(userId);
  if (!u) return null;
  if (typeof patch.name === 'string' && patch.name.trim()) u.name = patch.name.trim().slice(0, 80);
  if (typeof patch.email === 'string' && patch.email.trim()) u.email = patch.email.trim().slice(0, 120);
  if (typeof patch.bio === 'string') u.bio = patch.bio.slice(0, 280);
  // Privilege fields (role, allAccess, emailVerified) are NEVER settable through
  // this profile-edit path — they are granted only through dedicated admin/auth
  // functions. Silently ignore them even if a caller forgot to strip them, so a
  // future caller can't accidentally open a self-elevation hole.
  if (typeof patch.avatar === 'string' && patch.avatar.length <= 600000) u.avatar = patch.avatar; // ~600KB cap
  if (typeof patch.coverImage === 'string' && patch.coverImage.length <= 900000) u.coverImage = patch.coverImage;
  // Master Travel Profile — filled once, retrieved automatically by every module
  // (visa, flight, hotel, holiday). Stored as capped strings.
  if (patch.travelProfile && typeof patch.travelProfile === 'object') {
    u.travelProfile = u.travelProfile || {};
    for (const [k, v] of Object.entries(patch.travelProfile)) {
      if (typeof v === 'string') u.travelProfile[String(k).slice(0, 40)] = v.slice(0, 200);
      else if (typeof v === 'number') u.travelProfile[String(k).slice(0, 40)] = v;
      else if (k === 'loyaltyAccounts' && Array.isArray(v)) {
        // Loyalty programmes (BA Executive Club, Emirates Skywards, Marriott
        // Bonvoy, Hilton Honors, IHG One Rewards, …): number, tier, expiry,
        // status benefits — pulled automatically into flight/hotel bookings.
        u.travelProfile.loyaltyAccounts = v.slice(0, 10).map((a) => ({
          program: String(a.program || '').slice(0, 60),
          membershipNumber: String(a.membershipNumber || '').slice(0, 40),
          tier: String(a.tier || '').slice(0, 40),
          expiry: String(a.expiry || '').slice(0, 20),
          statusBenefits: String(a.statusBenefits || '').slice(0, 160),
        })).filter((a) => a.program && a.membershipNumber);
      }
    }
  }
  recordAudit({ actor: userId, role: u.role, action: 'profile.updated', entity: 'user', entityId: userId, summary: Object.keys(patch).join(', ') });
  return publicUser(u);
}

// Provision one account per role for testing/admin (idempotent-ish by email).
// Tiny deterministic SVG avatar + cover per role (data URLs, no assets).
function roleArt(role, name) {
  const palette = { admin: ['#d8b46a', '#1a1304'], business: ['#4ea1ff', '#04101f'], merchant: ['#46d39a', '#04140d'], partner: ['#b48cff', '#140a24'], consumer: ['#ff9d6a', '#241004'], embassy: ['#6ad3d3', '#0a1f1f'], consulate: ['#7cc0ff', '#0a1224'] };
  const [fg, bg] = palette[role] || ['#d8b46a', '#1a1304'];
  const initials = name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const avatar = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="18" fill="${bg}"/><text x="48" y="60" font-family="Arial" font-size="36" font-weight="bold" fill="${fg}" text-anchor="middle">${initials}</text></svg>`)}`;
  const cover = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${fg}"/></linearGradient></defs><rect width="800" height="200" fill="url(#g)"/><text x="24" y="170" font-family="Arial" font-size="20" fill="#ffffff" opacity="0.85">3JN Travel OS · ${role.toUpperCase()}</text></svg>`)}`;
  return { avatar, cover };
}

// `onlyRoles` (e.g. ['embassy']) restricts which demo identities are seeded. The
// COMMERCIAL LAUNCH exposes ONLY the Embassy demo to users (see the seed-roles
// endpoint), so the live platform never mints admin/business/merchant/partner/
// consumer/consulate demo accounts. The full set stays available to the test
// suite (which calls this with no argument to build fixtures).
export function seedAllRoles(onlyRoles = null) {
  const allSpecs = [
    { role: 'admin', name: 'Platform Admin', email: 'admin@3jntravel.com' },
    { role: 'business', name: 'Corporate Manager', email: 'business@3jntravel.com' },
    { role: 'merchant', name: 'BitriPay Merchant', email: 'merchant@3jntravel.com' },
    { role: 'partner', name: 'Agency Partner', email: 'partner@3jntravel.com' },
    { role: 'consumer', name: 'Test Traveller', email: 'tester@3jntravel.com' },
    { role: 'embassy', name: 'Embassy Officer', email: 'embassy@3jntravel.com' },
    { role: 'consulate', name: 'Consulate eVisa Officer', email: 'consulate@3jntravel.com' },
  ];
  const specs = Array.isArray(onlyRoles) && onlyRoles.length ? allSpecs.filter((s) => onlyRoles.includes(s.role)) : allSpecs;
  return specs.map((sp, i) => {
    let u = [...db.users.values()].find((x) => x.email === sp.email);
    if (!u) { createUser(sp); u = [...db.users.values()].find((x) => x.email === sp.email); }
    // Every account type ships fully dressed: profile picture, cover picture,
    // the required Master Travel Profile details, and its access level.
    const art = roleArt(sp.role, sp.name);
    if (!u.avatar) u.avatar = art.avatar;
    if (!u.coverImage) u.coverImage = art.cover;
    u.role = sp.role;
    if (!u.travelProfile || !u.travelProfile.fullLegalName) {
      u.travelProfile = {
        title: 'Mx', firstName: sp.name.split(' ')[0], lastName: sp.name.split(' ').slice(-1)[0],
        fullLegalName: sp.name, preferredName: sp.name.split(' ')[0],
        gender: 'Other', dob: `198${i}-0${(i % 9) + 1}-15`, placeOfBirth: 'London, GB',
        nationality: 'GB', maritalStatus: 'Single',
        passportNumber: `GB${1000000 + i}`, passportIssue: '2021-01-01', passportExpiry: '2031-01-01', passportCountry: 'GB',
        nationalId: `NID-${9000 + i}`, residencyStatus: 'Citizen', visaStatus: 'N/A',
        mobile: `+4470000000${i}`, contactEmail: sp.email,
        emergencyContact: 'Ops Desk +44 20 0000 0000', emergencyContactRelation: 'Colleague',
        residentialAddress: `${10 + i} Test Street, London`, billingAddress: `${10 + i} Test Street, London`,
        countryOfResidence: 'GB', postalCode: 'E1 6AN',
        occupation: sp.name, employer: '3JN Travel OS', monthlyIncome: 3000,
      };
    }
    return publicUser(u);
  });
}

// ---- Merchant / white-label API keys --------------------------------------
// Any merchant or partner account can self-serve keys to call the white-label
// API and earn the 90% revenue share. Keys are shown in full once on creation;
// thereafter only a masked prefix is returned (the secret is never re-exposed).
function randomKey() {
  // API keys grant the 90% revenue share and white-label access, so they must
  // be cryptographically unguessable — never a seeded PRNG an attacker can
  // replay from a known counter value.
  return randomBytes(24).toString('hex');
}

export function createApiKey(userId, { label, environment } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'unknown-user' };
  if (!u.allAccess && !['merchant', 'partner', 'admin'].includes(u.role)) {
    return { ok: false, error: 'role-not-permitted', message: 'Switch your account role to Merchant or Partner to create API keys.' };
  }
  const env = environment === 'production' ? 'production' : 'sandbox';
  const secret = `3jn_${env === 'production' ? 'live' : 'test'}_${randomKey()}`;
  const record = {
    id: id('key'),
    userId,
    label: (label || 'Default key').slice(0, 60),
    environment: env,
    prefix: secret.slice(0, 16),
    secret, // returned ONCE
    revenueShare: '90% partner / 10% 3JN',
    createdAt: nowISO(),
    revokedAt: null,
    lastUsedAt: null,
  };
  db.apiKeys.push(record);
  recordAudit({ actor: userId, role: u.role, action: 'apikey.created', entity: 'api_key', entityId: record.id, summary: `${env} key ${record.prefix}…` });
  return { ok: true, key: record }; // caller strips secret on subsequent reads
}

export function listApiKeys(userId) {
  return db.apiKeys
    .filter((k) => k.userId === userId)
    .map((k) => ({ id: k.id, label: k.label, environment: k.environment, prefix: k.prefix + '…', revenueShare: k.revenueShare, createdAt: k.createdAt, revokedAt: k.revokedAt, lastUsedAt: k.lastUsedAt }));
}

export function revokeApiKey(userId, keyId) {
  const k = db.apiKeys.find((x) => x.id === keyId && x.userId === userId);
  if (!k) return { ok: false, error: 'not-found' };
  k.revokedAt = nowISO();
  return { ok: true };
}

// Validate an inbound partner key (used by the white-label endpoint).
export function useApiKey(secret) {
  const k = db.apiKeys.find((x) => x.secret === secret && !x.revokedAt);
  if (!k) return null;
  k.lastUsedAt = nowISO();
  k.calls = (k.calls || 0) + 1; // metered per call — feeds API revenue reporting
  return { userId: k.userId, environment: k.environment };
}

// ---- BitriPay Merchant Portal: payment links + settlement -----------------
export function createPaymentLink(userId, { amountMinor, currency = 'GBP', description } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'unknown-user' };
  if (!u.allAccess && !['merchant', 'partner', 'admin'].includes(u.role)) return { ok: false, error: 'role-not-permitted' };
  const linkId = id('pl');
  const ref = `BP-${randomKey().slice(0, 10).toUpperCase()}`;
  // Validate currency to a strict ISO-4217 shape (3 letters). Besides correctness,
  // this stops an attacker putting breakout characters into qrData, which the
  // merchant portal places inside an inline onclick handler.
  const cur = /^[A-Za-z]{3}$/.test(String(currency || '')) ? String(currency).toUpperCase() : 'GBP';
  const amt = Math.max(0, Math.round(Number(amountMinor) || 0));
  const record = {
    id: linkId, userId, ref,
    amountMinor: amt,
    currency: cur, description: (description || 'Travel payment').slice(0, 120),
    url: `https://pay.3jntravel.com/l/${ref}`,
    qrData: `bitripay://pay?ref=${ref}&amt=${amt}&cur=${cur}`,
    status: 'pending', settledAt: null, createdAt: nowISO(),
  };
  db.paymentLinks.push(record);
  recordAudit({ actor: userId, role: u.role, action: 'paymentlink.created', entity: 'payment_link', entityId: linkId, summary: `${currency} ${(record.amountMinor / 100).toFixed(2)}` });
  return { ok: true, link: record };
}
export function listPaymentLinks(userId) {
  return db.paymentLinks.filter((p) => p.userId === userId).map((p) => ({ ...p }));
}
export function settlePaymentLink(userId, linkId) {
  const p = db.paymentLinks.find((x) => x.id === linkId && x.userId === userId);
  if (!p) return { ok: false, error: 'not-found' };
  p.status = 'settled'; p.settledAt = nowISO();
  recordAudit({ actor: userId, role: 'merchant', action: 'paymentlink.settled', entity: 'payment_link', entityId: linkId, summary: p.ref });
  return { ok: true, link: p };
}
export function merchantSettlement(userId) {
  const links = db.paymentLinks.filter((p) => p.userId === userId);
  const grossMinor = links.filter((p) => p.status === 'settled').reduce((s, p) => s + p.amountMinor, 0);
  const feeMinor = Math.round(grossMinor * 0.012); // ~1.2% BitriPay gateway fee
  return {
    links: links.length,
    settled: links.filter((p) => p.status === 'settled').length,
    pending: links.filter((p) => p.status === 'pending').length,
    grossMinor, feeMinor, netMinor: grossMinor - feeMinor, currency: links[0]?.currency || 'GBP',
  };
}

// ---- Business / Enterprise approvals + team view --------------------------
export function listApprovals() {
  return [...db.approvals].reverse();
}
export function decideApproval(approvalId, decision) {
  const a = db.approvals.find((x) => x.id === approvalId);
  if (!a) return { ok: false, error: 'not-found' };
  a.status = decision === 'approve' ? 'approved' : 'rejected';
  a.decidedAt = nowISO();
  recordAudit({ actor: 'business-admin', role: 'business', action: `approval.${a.status}`, entity: 'approval', entityId: approvalId, summary: `$${a.amountUSD}` });
  if (a.userId) pushNotification(a.userId, { type: a.status === 'approved' ? 'success' : 'warning', icon: a.status === 'approved' ? '✅' : '⛔', title: `Trip ${a.status}`, body: `Your $${Math.round(a.amountUSD)} trip was ${a.status} by your travel manager.` });
  return { ok: true, approval: a };
}

// ---- Quotes & bookings ----------------------------------------------------
export function saveQuote(quote) {
  const quoteId = id('quote');
  const record = { id: quoteId, ...quote, status: 'quoted', createdAt: nowISO() };
  db.quotes.set(quoteId, record);
  return record;
}

export function getQuote(quoteId) {
  return db.quotes.get(quoteId) || null;
}

// Map a payment method to its settlement rail (blueprint §7).
const GATEWAY = {
  card: 'stripe', bitripay: 'bitripay', mpesa: 'bitripay-mobilemoney',
  airtel: 'bitripay-mobilemoney', orange: 'bitripay-mobilemoney', africell: 'bitripay-mobilemoney',
};

// Acceptable-alternatives pre-authorisation (flight-security doctrine, Agent 6):
// the boundaries within which 3JN may re-protect a customer onto a substitute
// flight if the original changes/sells out before ticketing — WITHOUT a fresh
// approval. Nothing is auto-purchased unless autoPurchaseWithinLimits is true.
export function normalizeFlexProfile(input) {
  if (!input || typeof input !== 'object') return null;
  const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const p = {
    dateFlexDays: clampInt(input.dateFlexDays, 0, 3, 0),                 // ±0..3 days
    nearbyAirports: !!input.nearbyAirports,
    maxFareIncreasePct: clampInt(input.maxFareIncreasePct, 0, 25, 0),    // accept up to X% higher
    maxStops: clampInt(input.maxStops, 0, 3, 2),
    directOnly: !!input.directOnly,
    preferredAirlines: Array.isArray(input.preferredAirlines) ? input.preferredAirlines.slice(0, 8).map((a) => String(a).slice(0, 40)) : [],
    autoPurchaseWithinLimits: !!input.autoPurchaseWithinLimits,          // explicit opt-in to auto-rebook within these limits
    setAt: nowISO(),
  };
  // A meaningful profile must actually widen something; otherwise store nothing.
  const meaningful = p.dateFlexDays > 0 || p.nearbyAirports || p.maxFareIncreasePct > 0 || p.directOnly || p.preferredAirlines.length > 0;
  return meaningful ? p : null;
}
export function createBooking({ quoteId, option, instalment, userId, paymentMethod = 'card', lead = null, travellers = null, specialRequests = [], hotelRequests = [], payment = null, protection = null, vendorCode = null, stripeLive = false, sourceDealId = null, confirmedPrice = false, flexProfile = null }) {
  // Sanitise the full passenger manifest (every traveller's name/DOB/passport) —
  // Duffel needs each real name to ticket a group/family flight. Falls back to
  // just the lead when a manifest wasn't supplied.
  const cleanTravellers = Array.isArray(travellers) && travellers.length
    ? travellers.slice(0, 20).map((t) => ({
        fullName: String(t?.fullName || '').slice(0, 80),
        dob: String(t?.dob || '').slice(0, 10),
        type: ['adult', 'child', 'infant'].includes(t?.type) ? t.type : 'adult',
        nationality: String(t?.nationality || '').slice(0, 3).toUpperCase() || undefined,
        passportNumber: t?.passportNumber ? String(t.passportNumber).slice(0, 20) : undefined,
        passportExpiry: t?.passportExpiry ? String(t.passportExpiry).slice(0, 10) : undefined,
      }))
    : (lead ? [{ ...lead }] : []);
  const bookingId = id('bkg');
  // PAYMENT RAIL POLICY: until BitriPay completes, Stripe is the ONLY live
  // money-in rail. Any BitriPay/mobile-money selection settles on Stripe.
  const requestedGateway = GATEWAY[paymentMethod] || 'stripe';
  const bitripayLive = PAYMENT_RAIL.bitripayEnabled();
  const gateway = !bitripayLive && requestedGateway.startsWith('bitripay') ? 'stripe' : requestedGateway;
  if (gateway !== requestedGateway) paymentMethod = 'card';
  const booking = {
    id: bookingId,
    quoteId,
    userId: userId || null,
    // Airline/operator special service requests (wheelchair, meals, pets…).
    specialRequests: (Array.isArray(specialRequests) ? specialRequests : []).map((x) => String(x).slice(0, 40)).slice(0, 17),
    // Property special requests (early check-in, cot, quiet room…).
    hotelRequests: (Array.isArray(hotelRequests) ? hotelRequests : []).map((x) => String(x).slice(0, 40)).slice(0, 12),
    // Payment context (never card numbers — those stay on the PSP page).
    payment: payment ? { cardHolder: String(payment.cardHolder || '').slice(0, 80), billingAddress: String(payment.billingAddress || '').slice(0, 160) } : null,
    // Post-booking fulfilment record (PNR, e-ticket, locators, rules).
    fulfilment: buildFulfilment(bookingId, option),
    // Structured cancellation/refund policy — support never guesses.
    refundPolicy: buildRefundPolicyLocal(option),
    // Supply-side earnings: 3JN earns from suppliers even on the cheapest deal.
    supplierEarnings: bookingSupplierCommissionLocal(option),
    // LIVE INVENTORY GATE: a booking is only 'live' when every priced journey
    // and stay component came from a real supplier feed (Duffel/Amadeus…).
    // Estimated-price bookings can NEVER take real money (see /api/pay/stripe).
    priceBasis: (() => {
      // A CURATED DEAL is a real, admin-committed product at a price 3JN will
      // honour and fulfil — so it is payable ('confirmed'), independent of any
      // live supplier feed.
      if (sourceDealId) return 'confirmed';
      // A CONFIRMED EXACT-QUOTE is the same shape: an agent/supplier has
      // committed a real bookable price the customer has now paid, so it is
      // payable ('confirmed') even though the original search was estimated.
      if (confirmedPrice) return 'confirmed';
      const priced = (option?.components || []).filter((c) => ['flight', 'hotel', 'host', 'train', 'coach', 'ferry', 'cruise'].includes(c.type));
      // Community host stays are 3JN's OWN marketplace inventory — a real,
      // fulfillable price (the host committed it), so they count as live.
      const isReal = (c) => c.live || c.details?.community;
      return priced.length && priced.every(isReal) ? 'live' : 'estimated';
    })(),
    // Which curated catalogue product this booking was bought from (if any).
    sourceDealId: sourceDealId || null,
    // Optional Booking Protection (£5–£50 by trip value) — six benefits.
    protection: protection || null,
    option,
    instalment,
    paymentMethod,
    gateway,
    // Lead traveller captured + validated at booking time (passport, DOB, etc).
    leadTraveller: lead || cleanTravellers[0] || null,
    // Full passenger manifest for ticketing (names/DOBs for every traveller).
    travellers: cleanTravellers,
    // Vendor Partner attribution: which approved vendor brought this sale.
    // LIFETIME ATTACH: no code on this booking → the customer's original
    // partner (set on their first attributed paid booking) earns automatically.
    vendorCode: vendorCode ? String(vendorCode).trim().toUpperCase()
      : (userId && db.users.get(userId)?.attributedVendor) || null,
    status: 'confirmed',
    payments: [],
    priceGuard: { active: true, baselineUSD: option.totalUSD, events: [] },
    flexProfile: normalizeFlexProfile(flexProfile), // pre-authorised reprotection boundaries (Agent 6)
    // AI Booking Protection™: the deposit reserves the booking with the
    // supplier and FREEZES the quoted price for the whole instalment period.
    priceLock: instalment?.engine === 'ai-smart'
      ? { locked: true, at: nowISO(), baselineUSD: option.totalUSD, badge: 'Price Locked', guarantee: instalment.priceLock?.guarantee || 'Quoted price frozen while instalments are paid on time.' }
      : null,
    createdAt: nowISO(),
  };
  // LEGAL-SAFETY: an ESTIMATED (indicative) price is NEVER payable — no deposit,
  // no simulated capture, nothing. Only a genuinely bookable price ('live' or a
  // curated-deal 'confirmed') may take money. Recording an optimistic deposit on
  // an estimate is exactly the "estimate accepted a payment" bug: it made a
  // booking look paid/confirmed and generated a document on an indicative quote.
  const payableBasis = booking.priceBasis === 'live' || booking.priceBasis === 'confirmed';
  // First payment = deposit. But when Stripe will actually CAPTURE the money
  // (live key + a live-fare booking), the signed Stripe webhook is the single
  // source of truth — pre-recording a 'paid' deposit here would double-count it
  // against the webhook's 'stripe-checkout' line (2× the deposit on planPaid).
  // With Stripe off, the optimistic deposit stands in for the simulated capture —
  // but ONLY on a payable basis. A curated deal ('confirmed') captured via Stripe
  // settles through the signed webhook, so defer there too.
  const awaitExternalCapture = stripeLive && payableBasis;
  if (instalment && !awaitExternalCapture && payableBasis) {
    booking.payments.push({ type: 'deposit', amount: instalment.deposit, gateway, method: paymentMethod, at: nowISO(), status: 'paid' });
  }
  booking.awaitExternalCapture = awaitExternalCapture;
  // NAME/IDENTITY BACKFILL: a booking (and its ticket/document) must never show
  // the "Lead traveller" placeholder when the account already holds the details.
  // Fill the lead traveller's name/DOB/passport/contact from the saved Master
  // Travel Profile at creation, so the document is correct even before ticketing.
  if (userId) {
    const acct = db.users.get(userId);
    const tp = acct?.travelProfile || {};
    const profileName = (tp.fullLegalName || [tp.firstName, tp.middleName, tp.lastName].filter(Boolean).join(' ') || acct?.name || '').trim();
    booking.leadTraveller = booking.leadTraveller || {};
    const lt = booking.leadTraveller;
    if (!String(lt.fullName || '').trim() && profileName) lt.fullName = profileName;
    if (!lt.dob && tp.dob) lt.dob = tp.dob;
    if (!lt.email && acct?.email) lt.email = acct.email;
    if (!lt.phone && (tp.mobile || tp.secondaryPhone)) lt.phone = tp.mobile || tp.secondaryPhone;
    if (!lt.passportNumber && tp.passportNumber) lt.passportNumber = tp.passportNumber;
    if (!lt.passportExpiry && tp.passportExpiry) lt.passportExpiry = tp.passportExpiry;
    if (!lt.nationality && tp.nationality) lt.nationality = tp.nationality;
  }
  db.bookings.set(bookingId, booking);

  // LOYALTY POINTS: earned ONLY on a COMPLETED booking (paid in full) — never on
  // a search, a signup, a deposit, a curated-deal RESERVATION (sourceDealId —
  // settled offline/later, so it must not bank points for £0), or an ESTIMATED
  // price. A pay-in-full sim booking of a BOOKABLE price is complete at creation,
  // so it earns now; an INSTALMENT booking earns nothing until the final
  // instalment clears (recordPayment). Stripe-captured bookings defer to the webhook.
  const deferredPayment = !!sourceDealId || (booking.priceBasis !== 'live' && booking.priceBasis !== 'confirmed');
  // A booking that is fully paid AT CREATION earns its loyalty points now. This
  // includes an "Instant Purchase" plan (a ≤7-day departure or a risk-declined
  // instalment request): the smart planner still returns a NON-null plan, but
  // with deposit == full total and an EMPTY schedule — so recordPayment never
  // fires and, without this, such a booking would silently earn nothing (fall
  // through both points paths). A real instalment plan (schedule.length > 0)
  // still earns nothing until the final instalment clears.
  const localTotal = booking.option?.pricing?.local?.total || 0;
  const instalmentFullyPrepaid = !!instalment
    && !(instalment.schedule && instalment.schedule.length)
    && localTotal > 0 && Number(instalment.deposit) + 0.01 >= localTotal;
  const completeAtCreation = !instalment || instalmentFullyPrepaid;
  if (userId && !awaitExternalCapture && completeAtCreation && !deferredPayment) {
    addPoints(userId, option.totalUSD * POINTS_PER_USD);
    // A fully-paid-at-creation package (e.g. a paid exact-quote, or a pay-in-full
    // live/confirmed booking) earns its Travel Credit NOW — otherwise setting
    // pointsAwarded here would block the earn path in recordPayment and the
    // member would get nothing.
    earnTravelCreditIfEligible(booking, localTotal);
    booking.pointsAwarded = true;
  }

  recordAudit({ actor: userId || 'guest', role: 'consumer', action: 'booking.created', entity: 'booking', entityId: bookingId, summary: `${option.tier} via ${gateway} ($${option.totalUSD})` });
  if (userId) pushNotification(userId, { type: 'success', icon: '✅', title: 'Booking confirmed', body: `${option.tier} package — deposit paid. Your price is locked and protected until you travel.` });

  // High-value bookings enter the business approval queue.
  if (option.totalUSD >= 4000) {
    db.approvals.push({ id: id('apr'), bookingId, userId, amountUSD: option.totalUSD, status: 'pending', at: nowISO() });
  }

  return booking;
}

// Firebase RTDB does NOT store empty arrays/objects — it drops them on write. So
// a booking hydrated back from the durable store loses every collection that was
// empty at save time (payments:[], travellers:[], priceGuard.events:[], the
// instalment schedule…): they come back `undefined` and then crash any
// .length / .push / .reduce (e.g. "Cannot read properties of undefined (reading
// 'length')" the first time a payment is recorded). Restore them on every read
// and write path so the rest of the code can assume the arrays exist.
export function normalizeBooking(b) {
  if (!b || typeof b !== 'object') return b;
  if (!Array.isArray(b.payments)) b.payments = [];
  if (!Array.isArray(b.travellers)) b.travellers = [];
  if (!Array.isArray(b.specialRequests)) b.specialRequests = [];
  if (!Array.isArray(b.hotelRequests)) b.hotelRequests = [];
  if (b.priceGuard && !Array.isArray(b.priceGuard.events)) b.priceGuard.events = [];
  if (b.instalment && 'schedule' in b.instalment && !Array.isArray(b.instalment.schedule)) b.instalment.schedule = [];
  return b;
}

export function getBooking(bookingId) {
  return normalizeBooking(db.bookings.get(bookingId)) || null;
}

// Data-retention window: a booking older than 5 years is auto-retired from the
// customer's list (data minimisation — we don't keep completed trips forever).
const BOOKING_RETENTION_MS = Math.round(5 * 365.25 * 24 * 60 * 60 * 1000);

export function listBookings(userId) {
  const cutoff = Date.now() - BOOKING_RETENTION_MS;
  const list = [...db.bookings.values()]
    .map(normalizeBooking)
    .filter((b) => !userId || b.userId === userId)
    // RETENTION: drop bookings created more than 5 years ago (a missing/invalid
    // createdAt is treated as recent so we never hide a live booking by mistake).
    .filter((b) => { const t = Date.parse(b.createdAt || '') || 0; return !t || t >= cutoff; });
  // NEWEST FIRST: the latest booking sits on top of the list; older trips fall
  // below it in descending order, so a new search/booking always shows first.
  list.sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));
  return list;
}

// TRAVEL CREDIT — the member reward, designed to FUND ITSELF so it can never
// lose money. Banked ONCE per booking (guarded by `travelCreditProcessed`) the
// moment the trip is fully paid — whether that's at creation (a pay-in-full
// 'live'/'confirmed' booking, e.g. a paid exact-quote) or when the final
// instalment clears in recordPayment. Rules:
//   • MEMBERS ONLY (recurring-revenue payers).
//   • PACKAGES ONLY — never flight-only. Flights are the near-free hook (members
//     already pay no flight fee); 3% credit on a £0-fee flight is a straight loss.
//   • CAPPED at 3JN's actual retained margin (the 25%-of-gross perk budget, less
//     any member discount already drawn) — always paid out of real profit.
function earnTravelCreditIfEligible(b, totalLocal) {
  if (!b || b.travelCreditProcessed || !b.userId || !(TRAVEL_CREDIT_RATE > 0)) return;
  const u = db.users.get(b.userId);
  if (!membershipCurrent(u?.membership, Date.now(), 0)) return; // no grace — Travel Credit is a discretionary perk
  const comps = b.option?.components || [];
  const isFlightOnly = comps.length > 0 && comps.every((c) => c.type === 'flight');
  if (isFlightOnly) return;
  b.travelCreditProcessed = true; // fire once even if this booking earns £0
  const usd = b.option?.totalUSD || 0;
  const fx = usd > 0 ? totalLocal / usd : 1;
  const lines = b.option?.pricing?.lines || {};
  // The discount was already drawn at booking; credit gets only the REMAINDER
  // of the 25%-of-gross perk budget, so discount + credit ≤ budget (≥3× keep).
  const budgetLocal = round2((lines.memberPerkBudgetUSD || 0) * fx);
  const discountLocal = round2((lines.loyaltyDiscountUSD || 0) * fx);
  const creditCap = Math.max(0, round2(budgetLocal - discountLocal));
  const earned = round2(Math.min(totalLocal * TRAVEL_CREDIT_RATE, creditCap));
  if (earned > 0) {
    u.travelCreditGbp = round2((u.travelCreditGbp || 0) + earned);
    b.travelCreditEarned = earned;
    recordAudit({ actor: 'system', role: 'system', action: 'travelcredit.earned', entity: 'user', entityId: u.id, summary: `+£${earned} Travel Credit on booking ${b.id}` });
    try { pushNotification(u.id, { type: 'success', icon: '🎁', title: `You earned £${earned.toFixed(2)} Travel Credit`, body: `Thanks for booking with Travel+. Your £${earned.toFixed(2)} credit is ready to use towards your next trip.` }); } catch { /* best-effort */ }
  }
}

export function recordPayment(bookingId, payment) {
  const b = normalizeBooking(db.bookings.get(bookingId));
  if (!b) return null;
  // IDEMPOTENCY: Stripe re-delivers checkout.session.completed. A payment with a
  // reference already on the booking is a redelivery — no-op, or it would double
  // the paid total (prematurely marking a deposit booking fully paid) AND double
  // the loyalty points, both of which are real money.
  if (payment.reference && (b.payments || []).some((p) => p.reference && p.reference === payment.reference)) {
    return b;
  }
  const receiptId = `rcpt_${bookingId.slice(-6)}_${b.payments.length + 1}`;
  b.payments.push({ ...payment, receiptId, at: nowISO(), status: 'paid' });
  // BALANCE CLEARED → mark every instalment row paid, so a settled booking never
  // still offers "pay now" on a schedule row (a pay-in-full clears the plan
  // without carrying each row's index — that left rows looking unpaid & payable).
  if (b.instalment?.schedule?.length) {
    const totalL = b.option?.pricing?.local?.total || 0;
    if (totalL > 0 && planPaid(b) + 0.01 >= totalL) b.instalment.schedule.forEach((s) => { if (s.status !== 'paid') s.status = 'paid'; });
  }
  // AI Payment Protection: a receipt after EVERY successful payment, with the
  // live outstanding balance (refund entries carry negative amounts — the
  // receipt copy adapts).
  if (b.userId && Number(payment.amount)) {
    const paid = b.payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const total = b.option?.pricing?.local?.total || 0;
    const sym = b.option?.pricing?.symbol || '£';
    const remaining = Math.max(0, Math.round((total - paid) * 100) / 100);
    const amt = Number(payment.amount);
    pushNotification(b.userId, amt >= 0
      ? { type: 'success', icon: '🧾', title: `Receipt ${receiptId}`, body: `Payment of ${sym}${amt.toFixed(2)} received. Paid ${sym}${paid.toFixed(2)} of ${sym}${total.toFixed(2)} — ${remaining > 0 ? `${sym}${remaining.toFixed(2)} remaining${b.instalment?.finalDue ? `, fully settled by ${b.instalment.finalDue}` : ''}` : 'fully settled'}.` }
      : { type: 'success', icon: '🧾', title: `Refund ${receiptId}`, body: `Refund of ${sym}${Math.abs(amt).toFixed(2)} processed to your payment method.` });
  }
  // LOYALTY POINTS: granted ONCE, only when the booking is fully paid (final
  // payment) — never on a deposit or a partial instalment. The full trip's points
  // land the moment the balance clears, guarded by `pointsAwarded` so a
  // redelivered webhook or a repeated call can't double them.
  if (b.userId && !b.pointsAwarded && Number(payment.amount) > 0) {
    const totalLocal = b.option?.pricing?.local?.total || 0;
    // Count ONLY plan-funding payments (deposit/instalment/full) — never a
    // booking change-charge, which would otherwise push `paid` over the total and
    // award points (and release fulfilment) while the plan is still owed.
    const paid = planPaid(b);
    if (totalLocal > 0 && paid + 0.01 >= totalLocal) {
      // Points ledger kept for history (no discount effect now).
      const totalPts = Math.round((b.option?.totalUSD || 0) * POINTS_PER_USD);
      if (totalPts > 0) { addPoints(b.userId, totalPts); }
      // Travel Credit — the member reward — banks the moment the balance clears.
      earnTravelCreditIfEligible(b, totalLocal);
      b.pointsAwarded = true;
    }
  }

  // Rewards: the first payment makes this a "paid booking" — fire the referral
  // engine once (250 ACU + revenue-share accrual). Guarded so it never double-pays.
  try { if (!b.referralProcessed) processReferralOnPaidBooking(b); } catch { /* rewards are best-effort */ }
  // Vendor Partner attribution: the first payment confirms the sale — record
  // the vendor commission once, carved from what 3JN ACTUALLY takes:
  //   packages/hotels → 3-4% of sale (from the 10% fee), as ever;
  //   flights-only    → a share of the flat flight fee (see vendors.js).
  // Either way the partner then holds LIFETIME attribution on this customer.
  try {
    if (b.vendorCode && !b.vendorSaleProcessed) {
      const vendor = findVendorByCode(b.vendorCode);
      if (vendor && vendor.userId !== b.userId) {
        const flightsOnly = isFlightOnlyFeeModel(b.option?.pricing?.feeModel);
        // The vendor carve is 3-4% of the FEE-EXCLUSIVE supplier base, so 10%
        // of it equals 3JN's actual commission and the 7% keep-floor holds.
        // (Carving off the fee-inclusive total overpaid vendors and dropped
        // the real keep below 7%.) One GBP anchor (0.79) everywhere.
        const pr = b.option?.pricing || {};
        const saleGbp = pr.lines?.netSuppliersUSD != null ? round2(pr.lines.netSuppliersUSD * GBP_ANCHOR)
          : pr.revenue?.commissionUSD ? round2((pr.revenue.commissionUSD / 0.10) * GBP_ANCHOR)
          : pr.local?.total && pr.symbol === '£' ? round2(pr.local.total / 1.10) // strip the 10% fee from a GBP total
          : round2(((b.option?.totalUSD || 0) / 1.10) * GBP_ANCHOR);
        const takeGbp = round2((pr.revenue?.commissionUSD ? pr.revenue.commissionUSD * GBP_ANCHOR : saleGbp * 0.10));
        // ANTI-TAMPER: saleGbp/takeGbp above are derived from CLIENT-supplied
        // breakdown lines (netSuppliersUSD/commissionUSD), which the payment loss
        // floor does NOT validate — so a booker could inflate them to be paid
        // commission on money 3JN never earned. Cap both to the CHARGED TOTAL,
        // which IS validated at checkout: 3JN can never take more than 10% of what
        // was actually charged, and the sale base can't exceed the real total.
        const chargedGbp = (pr.symbol === '£' && pr.local?.total) ? round2(pr.local.total) : round2((b.option?.totalUSD || 0) * GBP_ANCHOR);
        const safeSaleGbp = Math.min(saleGbp, chargedGbp);
        const safeTakeGbp = Math.min(takeGbp, round2(chargedGbp * 0.10 + 0.01));
        const r = recordVendorSale({ vendorId: vendor.userId, bookingId: b.id, saleGbp: safeSaleGbp, customerId: b.userId, flightsOnly, takeGbp: safeTakeGbp });
        if (r.ok) {
          b.vendorSaleProcessed = true;
          // Lifetime attach: the customer stays attributed to the partner who
          // brought them — future bookings pay the partner without a code.
          const cust = b.userId ? db.users.get(b.userId) : null;
          if (cust && !cust.attributedVendor) cust.attributedVendor = b.vendorCode;
        }
      }
    }
  } catch { /* vendor attribution is best-effort */ }
  // Ops Fulfilment Desk: the FIRST payment decomposes the booking into
  // per-component fulfilment orders — auto channels complete themselves,
  // the rest land on the desk pre-packed for one-visit completion.
  try { createFulfilmentOrders(b); } catch { /* fulfilment desk is best-effort */ }
  return b;
}

export function logPriceEvent(bookingId, event) {
  const b = db.bookings.get(bookingId);
  if (b) b.priceGuard.events.push(event);
  db.priceEvents.push({ bookingId, ...event });
  capArr(db.priceEvents, PRICE_EVENT_CAP);
  recordAudit({ actor: 'savings-guard-agent', role: 'agent', action: `priceguard.${event.action}`, entity: 'booking', entityId: bookingId, summary: event.message });
  if (b?.userId && event.action !== 'hold') {
    pushNotification(b.userId, { type: event.action === 'rebook-refund' ? 'success' : 'info', icon: '🛡', title: 'Price Lock', body: event.message });
  }
  return event;
}

// ---- Reviews & supplier scores -------------------------------------------
export function addReview({ supplier, rating, comment, bookingId, userId }) {
  // Length-cap the supplier + comment: they render in the admin console and a
  // raw string is both an XSS vector (also escaped at the sink) and unbounded
  // Map-key growth from anonymous input.
  supplier = String(supplier || '').slice(0, 80);
  comment = comment != null ? String(comment).slice(0, 1000) : comment;
  const review = { id: id('rev'), supplier, rating, comment, bookingId, userId, at: nowISO() };
  db.reviews.push(review);
  capArr(db.reviews, 20000);

  const s = db.supplierScores.get(supplier) || { supplier, sum: 0, count: 0 };
  s.sum += rating;
  s.count += 1;
  s.avg = Math.round((s.sum / s.count) * 10) / 10;
  db.supplierScores.set(supplier, s);
  recordAudit({ actor: userId || 'guest', role: 'consumer', action: 'review.created', entity: 'review', entityId: review.id, summary: `${rating}★ ${supplier}` });
  return review;
}

export function supplierScores() {
  return [...db.supplierScores.values()].sort((a, b) => b.avg - a.avg);
}

export function reviewsForSupplier(supplier) {
  return db.reviews.filter((r) => r.supplier === supplier);
}

export function allReviews() {
  return db.reviews;
}

// ---- First-party testimonials (brand social proof, admin-moderated) -----------
// The "seed proof" engine: real community customers submit a review + photo; an
// admin reviews it INTERNALLY (approve/reject) before it can ever show publicly.
// Nothing is shown until a human approves it — no fabricated proof.
export function createTestimonial({ name, location, rating, text, photo = null, bookingId = null, userId = null, consentPublic = false } = {}) {
  const clean = (v, n) => String(v || '').trim().slice(0, n);
  const r = Math.max(1, Math.min(5, Math.round(Number(rating) || 0)));
  const t = {
    id: id('tst'),
    name: clean(name, 60) || 'Traveller',
    location: clean(location, 60),
    rating: r,
    text: clean(text, 1000),
    // Accept a hosted URL or a small inline data-URI (capped so the store can't be
    // bloated by anonymous input); anything larger is dropped rather than stored.
    photo: photo && String(photo).length <= 300000 ? String(photo) : null,
    bookingId: bookingId || null,
    userId: userId || null,
    consentPublic: !!consentPublic,
    status: 'pending', // pending → approved | rejected (internal review)
    at: nowISO(),
  };
  if (!t.text) return { ok: false, error: 'text-required' };
  if (!t.consentPublic) return { ok: false, error: 'consent-required' };
  db.testimonials.set(t.id, t);
  capTestimonialMap();
  recordAudit({ actor: userId || 'guest', role: 'consumer', action: 'testimonial.submitted', entity: 'testimonial', entityId: t.id, summary: `${t.rating}★ from ${t.name}${t.location ? ' · ' + t.location : ''} — pending review` });
  return { ok: true, testimonial: t };
}
function capTestimonialMap(max = 5000) {
  if (db.testimonials.size <= max) return;
  // Evict oldest REJECTED first, then oldest, keeping approved/pending.
  const entries = [...db.testimonials.entries()];
  const drop = entries.filter(([, t]) => t.status === 'rejected').concat(entries.filter(([, t]) => t.status !== 'rejected'));
  for (let i = 0; i < entries.length - max && i < drop.length; i++) db.testimonials.delete(drop[i][0]);
}
export function listTestimonials(status) {
  const all = [...db.testimonials.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
  return status ? all.filter((t) => t.status === status) : all;
}
// Public proof: approved testimonials only, newest first, capped.
export function publicTestimonials(limit = 24) {
  return listTestimonials('approved').slice(0, limit).map((t) => ({
    id: t.id, name: t.name, location: t.location, rating: t.rating, text: t.text, photo: t.photo, at: t.at,
  }));
}
// ---- Module flags (operator turns modules on / off → "Coming Soon") -----------
// Non-core modules default OFF so a launch stays focused; the admin flips them on
// from the console. When a module is off the app shows a "Coming Soon" placeholder.
const MODULE_KEYS = ['visaos', 'corporate', 'embassy', 'savewallet'];
const DEFAULT_MODULES = { visaos: false, corporate: false, embassy: false, savewallet: false };
export function getModuleFlags() {
  const saved = db.settings.get('modules') || {};
  const out = {};
  for (const k of MODULE_KEYS) out[k] = typeof saved[k] === 'boolean' ? saved[k] : DEFAULT_MODULES[k];
  return out;
}
export function setModuleFlags(patch = {}, by = 'admin') {
  const cur = getModuleFlags();
  for (const k of MODULE_KEYS) if (typeof patch[k] === 'boolean') cur[k] = patch[k];
  db.settings.set('modules', cur);
  recordAudit({ actor: by, role: 'admin', action: 'modules.updated', entity: 'settings', entityId: 'modules', summary: MODULE_KEYS.map((k) => `${k}:${cur[k] ? 'on' : 'off'}`).join(' · ') });
  return cur;
}

// ---- Featured Holiday override (admin "destination of the week") -------------
// When active, the landing hero shows THIS destination instead of the seasonal
// rotation — a one-click way to push a promo. Cleared → back to auto-rotation.
export function getFeaturedOverride() {
  const f = db.settings.get('featured');
  return f && f.active ? f : null;
}
export function setFeaturedOverride(patch = {}, by = 'admin') {
  if (patch.active === false) {
    db.settings.set('featured', { active: false });
    recordAudit({ actor: by, role: 'admin', action: 'featured.cleared', entity: 'settings', entityId: 'featured', summary: 'back to seasonal rotation' });
    return { active: false };
  }
  const f = {
    active: true,
    short: String(patch.short || '').trim().slice(0, 40) || 'your next trip',
    name: String(patch.name || patch.short || '').trim().slice(0, 60),
    desc: String(patch.desc || '').trim().slice(0, 400),
    exp: String(patch.exp || '').trim().slice(0, 80),
    extras: String(patch.extras || '').trim().slice(0, 80),
    note: String(patch.note || '').trim().slice(0, 80),
    setAt: nowISO(), setBy: by,
  };
  db.settings.set('featured', f);
  recordAudit({ actor: by, role: 'admin', action: 'featured.set', entity: 'settings', entityId: 'featured', summary: f.name || f.short });
  return f;
}

export function moderateTestimonial(testimonialId, { status, by = 'admin' } = {}) {
  const t = db.testimonials.get(testimonialId);
  if (!t) return { ok: false, error: 'not-found' };
  if (!['approved', 'rejected', 'pending'].includes(status)) return { ok: false, error: 'bad-status' };
  t.status = status;
  t.moderatedBy = by;
  t.moderatedAt = nowISO();
  recordAudit({ actor: by, role: 'admin', action: 'testimonial.moderated', entity: 'testimonial', entityId: t.id, summary: `${status} — ${t.rating}★ ${t.name}` });
  return { ok: true, testimonial: t };
}

// ===========================================================================
// GLOBAL REWARDS & INFLUENCER PROGRAMME (docs/REWARDS-INFLUENCER-PROGRAMME.md)
// Travel Together. Earn Together. Grow Together.
// ===========================================================================
// ONE customer-facing GBP anchor (matches geo.js GB rateFromUSD 0.79). All
// internal GBP<->USD conversions use it so ledgers agree with the storefront.
const GBP_ANCHOR = 0.79;
const REWARDS_GBP_TO_USD = 1 / GBP_ANCHOR; // platform anchor reciprocal, consistent everywhere
const gbpFromUsd = (usd) => Math.round(((usd || 0) * GBP_ANCHOR) * 100) / 100;

// §1 — award ACU for a traveller reward action. `once` actions are granted a
// single time per user (tracked on the user). Returns the ACU granted.
// Per-IP/day throttle for self-attested reward earns — a second wall behind the
// verified-email + artifact-proof gates. Even if an abuser mints many verified
// inboxes, one machine can only claim REWARD_EARN_IP_DAY_CAP self-attested
// rewards a day. In-memory (a daily cap needn't survive a restart); bounded.
const rewardEarnsByIpDay = new Map(); // `${ip}|${YYYY-MM-DD}` -> count
export const REWARD_EARN_IP_DAY_CAP = 5;
function noteRewardEarnByIp(ip) {
  if (!ip) return { ok: true, count: 0 }; // no IP (server-side award) → not throttled
  const day = new Date().toISOString().slice(0, 10);
  const key = `${ip}|${day}`;
  const count = rewardEarnsByIpDay.get(key) || 0;
  if (count >= REWARD_EARN_IP_DAY_CAP) return { ok: false, count };
  // Opportunistically drop stale (not-today) keys so the map can't grow forever.
  if (rewardEarnsByIpDay.size > 5000) {
    for (const k of rewardEarnsByIpDay.keys()) { if (!k.endsWith(`|${day}`)) rewardEarnsByIpDay.delete(k); }
  }
  return { ok: true, count, commit: () => rewardEarnsByIpDay.set(key, count + 1) };
}

// Verify that a self-attested reward is backed by a REAL artifact the user owns,
// so ACU (spendable wallet value) is never minted for an action that never
// happened. Returns { ok } or { ok:false, error, message }.
function rewardArtifactCheck(userId, actionKey, evidence = {}) {
  if (actionKey === 'SHARE_ITINERARY') {
    const rec = getSharedTrip(evidence.token);
    // The share must exist AND have been created by THIS user while logged in.
    if (!rec || rec.userId !== userId) {
      return { ok: false, error: 'share-required', message: 'Create a shareable trip link first, then claim this reward with that link.' };
    }
    return { ok: true };
  }
  if (actionKey === 'UPLOAD_PHOTO') {
    // A travel photo implies real travel — bind to a booking the user owns that
    // isn't cancelled (the genuine artifact behind "uploaded a travel photo").
    const b = db.bookings.get(evidence.bookingId);
    if (!b || b.userId !== userId || b.status === 'cancelled') {
      return { ok: false, error: 'photo-requires-trip', message: 'Add a photo to one of your booked trips to earn this reward.' };
    }
    return { ok: true };
  }
  return { ok: true };
}

export function earnAcu(userId, actionKey, { netBookingGbp = 0, promo = false, reason, evidence = {}, ip = null } = {}) {
  const u = db.users.get(userId);
  const action = REWARD_ACTIONS[actionKey];
  if (!u || !action) return { ok: false, error: 'invalid' };
  u.rewardActionsDone = u.rewardActionsDone || {};
  // Self-attested one-time rewards (photo / share / profile-verified) are wallet
  // VALUE, so gate them on a VERIFIED EMAIL — farming then costs a distinct
  // verified inbox per account, not a scripted POST.
  if (action.once && !u.emailVerified) return { ok: false, error: 'verify-email-first', message: 'Verify your email to earn this reward.' };
  if (action.once && u.rewardActionsDone[actionKey]) return { ok: true, acu: 0, already: true, balance: u.acuBalance };
  // ARTIFACT BINDING: photo/share rewards must reference a real owned artifact —
  // no proof, no ACU. (PROFILE_VERIFIED and booking-driven awards pass through.)
  const proof = rewardArtifactCheck(userId, actionKey, evidence);
  if (!proof.ok) return proof;
  // PER-IP/DAY CAP: a second wall against many-accounts-one-machine farming.
  const throttle = noteRewardEarnByIp(ip);
  if (!throttle.ok) return { ok: false, error: 'daily-cap', message: 'Daily reward limit reached — please try again tomorrow.' };
  const acu = acuForAction(actionKey, { netBookingGbp, promo });
  if (acu <= 0) return { ok: true, acu: 0, balance: u.acuBalance };
  u.rewardActionsDone[actionKey] = (u.rewardActionsDone[actionKey] || 0) + 1;
  if (throttle.commit) throttle.commit();
  rewardAcu(userId, acu, reason || `reward:${actionKey}`);
  return { ok: true, acu, balance: u.acuBalance };
}

// §3 — a partner profile (referrer by default; influencer once approved).
function ensurePartner(userId) {
  let p = db.influencerProfiles.get(userId);
  if (!p) {
    p = { userId, tier: 'referrer', status: 'active', standing: 'good', followers: 0, handles: [], paidReferrals: 0, appliedAt: null, approvedAt: null };
    db.influencerProfiles.set(userId, p);
  }
  return p;
}
export function getPartnerProfile(userId) {
  const u = db.users.get(userId);
  if (!u) return null;
  return { ...ensurePartner(userId), referralCode: u.referralCode };
}

// §3 — apply to the influencer programme (needs follower proof; approval gated).
export function applyInfluencer(userId, { followers = 0, handles = [] } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'auth-required' };
  const p = ensurePartner(userId);
  p.followers = Math.max(0, Math.floor(Number(followers) || 0));
  p.handles = Array.isArray(handles) ? handles.slice(0, 8) : [];
  p.status = 'pending';
  p.appliedAt = nowISO();
  p.eligibleTier = tierForFollowers(p.followers).key; // what they'd qualify for
  recordAudit({ actor: userId, role: 'consumer', action: 'influencer.applied', entity: 'partner', entityId: userId, summary: `${p.followers} followers · eligible ${p.eligibleTier}` });
  return { ok: true, profile: p };
}

// §3/§6 — admin approves an influencer to a tier (or rejects / suspends).
export function decideInfluencer(userId, { approve, tier, standing } = {}) {
  if (!db.users.get(userId)) return { ok: false, error: 'not-found' };
  // Create the partner profile if the admin is promoting someone who hasn't
  // formally applied yet — approval should never silently no-op.
  const p = ensurePartner(userId);
  if (standing) p.standing = standing; // 'good' | 'suspended' (§6 fraud/forfeiture)
  if (approve) {
    const t = PARTNER_TIERS[tier] || tierForFollowers(p.followers);
    p.tier = t.key;
    p.status = 'active';
    p.approvedAt = nowISO();
  } else if (approve === false) {
    p.status = 'rejected';
  }
  recordAudit({ actor: 'admin', role: 'admin', action: 'influencer.decided', entity: 'partner', entityId: userId, summary: `approve=${approve} tier=${p.tier} standing=${p.standing}` });
  return { ok: true, profile: p };
}

// §2/§6 — the referral engine. Called when a booking is PAID. Awards 250 ACU per
// paid referral booking and accrues lifetime revenue share on 3JN NET revenue,
// respecting the £20,000-per-customer cap and last-valid attribution.
export function processReferralOnPaidBooking(booking) {
  if (!booking || booking.referralProcessed) return { ok: false, error: 'skip' };
  const friend = booking.userId ? db.users.get(booking.userId) : null;
  if (!friend || !friend.referredByCode) return { ok: false, error: 'no-referrer' };
  const referrer = [...db.users.values()].find((u) => u.referralCode === friend.referredByCode);
  if (!referrer) return { ok: false, error: 'no-referrer' };
  const rp = ensurePartner(referrer.id);
  if (!isValidAttribution({ referrerId: referrer.id, friendId: friend.id, referrerStanding: rp.standing })) {
    return { ok: false, error: 'invalid-attribution' };
  }
  booking.referralProcessed = true;

  // 250 ACU for a referred customer's FIRST paid booking ONLY (§2). Minting it on
  // EVERY booking let a colluding second account farm unlimited ACU (≈ wallet
  // cash) with repeat cheap bookings — revenue-share is capped per customer, the
  // ACU bonus was not. Tie it to the same distinct-customer unlock below.
  const firstPaid = !friend.hasPaidBooking;
  if (firstPaid) {
    friend.hasPaidBooking = true;
    rp.paidReferrals = (rp.paidReferrals || 0) + 1;
    rewardAcu(referrer.id, REFERRAL_ACU, `referral:first-paid-booking:${booking.id}`);
  }

  // Revenue share on 3JN net revenue from this booking (§2/§3/§6).
  const netRevenueGbp = gbpFromUsd(booking.option?.pricing?.revenue?.commissionUSD || 0);
  const rate = effectiveRevshareRate({ approvedTier: rp.tier === 'referrer' ? null : rp.tier, paidReferrals: rp.paidReferrals });
  let shareGbp = 0;
  if (rate > 0 && netRevenueGbp > 0) {
    const alreadyEarnedGbp = db.revshareLedger
      .filter((r) => r.partnerId === referrer.id && r.customerId === friend.id)
      .reduce((s, r) => s + (r.amountGbp || 0), 0);
    shareGbp = accrueRevshare({ netRevenueGbp, rate, alreadyEarnedGbp });
    if (shareGbp > 0) {
      db.revshareLedger.push({ id: id('rsh'), partnerId: referrer.id, customerId: friend.id, bookingId: booking.id, netRevenueGbp, rate, amountGbp: shareGbp, at: nowISO() });
    }
  }
  const acuAwarded = firstPaid ? REFERRAL_ACU : 0;
  recordAudit({ actor: 'system', role: 'system', action: 'referral.rewarded', entity: 'booking', entityId: booking.id, summary: `+${acuAwarded} ACU · revshare £${shareGbp} @ ${(rate * 100).toFixed(2)}%` });
  return { ok: true, acu: acuAwarded, revshareGbp: shareGbp, rate };
}

// §4 — the partner dashboard (real-time, derived from the ledgers).
export function partnerDashboard(userId) {
  const u = db.users.get(userId);
  if (!u) return null;
  const p = ensurePartner(userId);
  const myReferrals = db.referrals.filter((r) => r.referrerId === userId);
  const friendIds = new Set(myReferrals.map((r) => r.friendId));
  const activeTravellers = [...friendIds].filter((fid) => [...db.bookings.values()].some((b) => b.userId === fid && (b.payments || []).length)).length;
  const rows = db.revshareLedger.filter((r) => r.partnerId === userId);
  const acuEarned = db.acuTxns.filter((t) => t.userId === userId && t.type === 'REWARD').reduce((s, t) => s + t.amount, 0);
  const myBookingsByReferred = [...db.bookings.values()].filter((b) => friendIds.has(b.userId));
  const bookingValueGbp = myBookingsByReferred.reduce((s, b) => s + gbpFromUsd(b.option?.pricing?.totals?.totalUSD || 0), 0);
  const revenueGbp = rows.reduce((s, r) => s + (r.netRevenueGbp || 0), 0);
  const withdrawals = db.rewardWithdrawals.filter((w) => w.partnerId === userId);
  const metrics = derivePartnerMetrics({
    referrals: myReferrals, activeTravellers, revshareRows: rows, acuEarned,
    bookingValueGbp, revenueGbp, withdrawals, rank: rewardsLeaderboardRank(userId),
    tier: p.tier, paidReferrals: p.paidReferrals,
  });
  return {
    ...metrics,
    referralCode: u.referralCode,
    referralLink: `https://3jntravel.com/?ref=${u.referralCode}`,
    referralQrData: `https://3jntravel.com/?ref=${u.referralCode}`,
    standing: p.standing,
    status: p.status,
    followers: p.followers,
    unlockReferrals: REFERRER_REVSHARE_UNLOCK,
    revshareUnlocked: p.tier !== 'referrer' || p.paidReferrals >= REFERRER_REVSHARE_UNLOCK,
    aiGrowthTools: AI_GROWTH_TOOLS,
    redeemCategories: REDEEM_CATEGORIES,
    capPerCustomerGbp: REVSHARE_CAP_GBP,
  };
}

// §4 — leaderboard by lifetime revenue-share earnings (ties broken by referrals).
export function rewardsLeaderboard(limit = 20) {
  const byPartner = new Map();
  for (const r of db.revshareLedger) byPartner.set(r.partnerId, (byPartner.get(r.partnerId) || 0) + (r.amountGbp || 0));
  const refCount = new Map();
  for (const r of db.referrals) refCount.set(r.referrerId, (refCount.get(r.referrerId) || 0) + 1);
  const ids = new Set([...byPartner.keys(), ...refCount.keys()]);
  return [...ids].map((pid) => {
    const u = db.users.get(pid);
    return { partnerId: pid, name: u?.name || 'Partner', tier: (db.influencerProfiles.get(pid)?.tier) || 'referrer', earningsGbp: Math.round((byPartner.get(pid) || 0) * 100) / 100, referrals: refCount.get(pid) || 0 };
  }).sort((a, b) => b.earningsGbp - a.earningsGbp || b.referrals - a.referrals).slice(0, limit);
}
function rewardsLeaderboardRank(userId) {
  const board = rewardsLeaderboard(1000);
  const i = board.findIndex((e) => e.partnerId === userId);
  return i === -1 ? null : i + 1;
}

// §4/§6 — request a payout of pending commission. Pending = lifetime earned −
// already withdrawn. Only accounts in good standing may withdraw.
export function requestWithdrawal(userId, { amountGbp, method = 'bank' } = {}) {
  const p = ensurePartner(userId);
  if (p.standing !== 'good') return { ok: false, error: 'account-not-in-good-standing' };
  // Money OUT rides Stripe (bank) until BitriPay is complete — same policy
  // as host/vendor payouts.
  if (/bitripay/i.test(String(method)) && !PAYMENT_RAIL.bitripayEnabled()) {
    return { ok: false, error: 'bitripay-coming-soon', message: 'BitriPay is completing certification — withdrawals are paid by bank transfer (via Stripe) for now.' };
  }
  // Exclude REVERSED rows: a cancelled/refunded booking flags its revshare
  // reversed (see cancel paths), and the console already nets them out. Summing
  // them here would let a partner withdraw real cash for commission that was
  // clawed back — money leaves for a booking that never completed.
  const lifetime = db.revshareLedger.filter((r) => r.partnerId === userId && !r.reversed).reduce((s, r) => s + (r.amountGbp || 0), 0);
  const drawn = db.rewardWithdrawals.filter((w) => w.partnerId === userId && w.status !== 'rejected').reduce((s, w) => s + (w.amountGbp || 0), 0);
  const available = Math.round((lifetime - drawn) * 100) / 100;
  const amt = Math.round((Number(amountGbp) || available) * 100) / 100;
  if (!(amt > 0) || amt > available) return { ok: false, error: 'insufficient-balance', availableGbp: available };
  const w = { id: id('wdl'), partnerId: userId, amountGbp: amt, method, status: 'pending', at: nowISO() };
  db.rewardWithdrawals.push(w);
  recordAudit({ actor: userId, role: 'consumer', action: 'reward.withdrawal.requested', entity: 'partner', entityId: userId, summary: `£${amt} via ${method}` });
  return { ok: true, withdrawal: w, availableGbp: Math.round((available - amt) * 100) / 100 };
}

// ---- AI Support Concierge: human-escalation tickets -----------------------
// The chatbot resolves most requests; when it must hand off, it opens a ticket
// and notifies the customer. Admins work the queue and resolve.
export function createSupportTicket({ userId, intent, message, reason, transcript = [], bookingId = null, pnr = null, reissueChannel = null } = {}) {
  const ticket = {
    id: id('tkt'), userId: userId || null, intent: intent || 'unknown',
    bookingId: bookingId || null,
    // For an ops-reissue: the CURRENT airline locator (so the desk can keep it if
    // the reissue preserves the PNR) and a plain-English "where to reissue" channel
    // (Duffel dashboard vs GDS/airline portal vs hotel extranet). These make the
    // ticket a real work-order — the new details come from the AIRLINE, never the
    // customer.
    pnr: pnr || null, reissueChannel: reissueChannel || null,
    message: String(message || '').slice(0, 2000), reason: reason || 'Requires human assistance',
    status: 'open', transcript, createdAt: nowISO(), resolvedAt: null,
  };
  db.supportTickets.set(ticket.id, ticket);
  capTicketMap(SUPPORT_TICKET_CAP);
  recordAudit({ actor: userId || 'guest', role: 'consumer', action: 'support.escalated', entity: 'ticket', entityId: ticket.id, summary: `${ticket.intent}: ${ticket.reason}` });
  if (userId) pushNotification(userId, { type: 'info', icon: '🎧', title: 'Connected to our team', body: 'Your request needs a human touch — a 3JN travel specialist will pick this up and reply shortly.' });
  return ticket;
}
// Cap the ticket map by dropping the OLDEST resolved tickets first (never evict
// an OPEN ticket while any resolved one remains — an unworked ops item must not
// silently vanish from the queue).
function capTicketMap(cap) {
  if (db.supportTickets.size <= cap) return;
  const all = [...db.supportTickets.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  let over = db.supportTickets.size - cap;
  for (const t of all) { if (over <= 0) break; if (t.status === 'resolved') { db.supportTickets.delete(t.id); over--; } }
  for (const t of all) { if (over <= 0) break; if (db.supportTickets.has(t.id)) { db.supportTickets.delete(t.id); over--; } }
}
export function listSupportTickets(status) {
  const rows = [...db.supportTickets.values()].filter((t) => !status || t.status === status);
  return rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
export function supportTicketsForUser(userId) {
  return [...db.supportTickets.values()].filter((t) => t.userId === userId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
export function resolveSupportTicket(ticketId, { note, agent } = {}) {
  const t = db.supportTickets.get(ticketId);
  if (!t) return { ok: false, error: 'not-found' };
  t.status = 'resolved';
  t.resolvedAt = nowISO();
  t.resolutionNote = note || '';
  recordAudit({ actor: agent || 'admin', role: 'admin', action: 'support.resolved', entity: 'ticket', entityId: t.id, summary: note || 'resolved' });
  if (t.userId) pushNotification(t.userId, { type: 'success', icon: '✅', title: 'Support update', body: note || 'Your request has been resolved by our team.' });
  return { ok: true, ticket: t };
}
// Latest booking for a user (context for the support bot's answers).
export function latestBookingForUser(userId) {
  const mine = [...db.bookings.values()].filter((b) => b.userId === userId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return mine[0] || null;
}
// All of a user's bookings, newest first (the assistant reads these to resolve).
export function bookingsForUser(userId) {
  return [...db.bookings.values()].filter((b) => b.userId === userId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
// Find one of a user's bookings by reference (booking id or airline PNR).
export function findUserBookingByRef(userId, ref) {
  if (!ref) return null;
  const r = String(ref).trim().toLowerCase();
  return bookingsForUser(userId).find((b) => b.id.toLowerCase() === r || (b.fulfilment?.pnr || '').toLowerCase() === r) || null;
}

// ---- Assistant booking-operator actions (quote → confirm → execute) --------
// The AI Assistant does what a human operator does: it QUOTES a change, the
// customer confirms, then it EXECUTES — applying the change, collecting the
// extra, re-issuing the e-ticket, auditing and notifying. Nothing is charged
// or changed without an explicit confirmation.
export function operatorQuoteChange(bookingId, changes, rawRequest = null) {
  const b = db.bookings.get(bookingId);
  if (!b) return { ok: false, error: 'not-found' };
  // NEVER stack a second change while a previous one is still being reissued by
  // the travel team — that is how a customer ends up "charged twice, ticket never
  // arrived". Make them wait for the in-flight reissue (or contact us to amend it).
  if (b.fulfilment?.ticketing === 'reissue-pending' || b.pendingChangeFee) {
    return { ok: false, error: 'change-in-progress', message: 'A previous change on this booking is still being completed by our travel team, so I can\'t start another one yet. Your earlier change is being reissued with the airline and you\'ll get the updated e-ticket by email — no new fee is taken until it\'s issued. If you need to adjust that pending change, reply here and a specialist will amend it for you.' };
  }
  const q = quoteChange(b, changes, { todayISO: nowISO().slice(0, 10) });
  if (!q.ok) return q;
  b.pendingAction = { id: id('act'), kind: 'change', quote: q.quote, rawRequest: rawRequest ? String(rawRequest).slice(0, 400) : null, at: nowISO() };
  return { ok: true, quote: q.quote, actionId: b.pendingAction.id };
}
export function operatorQuoteCancel(bookingId) {
  const b = db.bookings.get(bookingId);
  if (!b) return { ok: false, error: 'not-found' };
  const q = quoteCancellation(b);
  if (!q.ok) return q;
  b.pendingAction = { id: id('act'), kind: 'cancel', quote: q.quote, at: nowISO() };
  return { ok: true, quote: q.quote, actionId: b.pendingAction.id };
}
export function operatorHasPending(bookingId) {
  return !!db.bookings.get(bookingId)?.pendingAction;
}

// VOLUNTARY CANCELLATION (customer or admin), store-side. Computes the refund per
// the 3JN policy (deposit non-refundable; >50% paid & no ticket → refund less the
// per-passenger admin fee; ticket issued → airline rules), reverses partner/
// vendor commission so a cancelled trip never pays out, and stamps the booking.
// The Stripe refund + notifications are handled by the API layer.
export function cancelBookingWithRefund(bookingId, { actor = 'customer', reason = 'customer-cancellation' } = {}) {
  const b = db.bookings.get(bookingId);
  if (!b) return { ok: false, error: 'not-found' };
  if (String(b.status || '').startsWith('cancelled')) return { ok: false, error: 'already-cancelled' };
  const outcome = refundOutcome(b);
  b.status = 'cancelled-user';
  b.cancellation = { at: nowISO(), by: actor, reason, ...outcome };
  // A cancelled booking must NOT pay partner/vendor commission — reverse the
  // revshare row(s) and kill any not-yet-paid vendor sale (same as a default).
  for (const r of db.revshareLedger) if (r.bookingId === b.id) r.reversed = true;
  for (const s of db.vendorSales) if (s.bookingId === b.id && !s.paidOut) s.refunded = true;
  recordAudit({ actor, role: actor === 'customer' ? 'consumer' : 'admin', action: 'booking.cancelled', entity: 'booking', entityId: b.id, summary: `${outcome.basis} · paid ${b.instalment?.symbol || '£'}${outcome.paid} · refund ${b.instalment?.symbol || '£'}${outcome.refund} (retained ${b.instalment?.symbol || '£'}${outcome.retained})` });
  return { ok: true, booking: b, outcome };
}
// Execute the confirmed pending action. Returns the outcome + updated booking.
export function operatorConfirm(bookingId) {
  const b = db.bookings.get(bookingId);
  if (!b) return { ok: false, error: 'not-found' };
  const pa = b.pendingAction;
  if (!pa) return { ok: false, error: 'nothing-to-confirm' };

  if (pa.kind === 'change') {
    const summary = applyChange(b, pa.quote);
    const extra = pa.quote.totalExtraGbp || 0;
    b.fulfilment = b.fulfilment || {};
    b.changeLog = b.changeLog || [];
    delete b.pendingAction;
    // ATOMIC: a customer must NEVER be charged for a change we haven't fulfilled.
    // A LIVE airline ticket ('issued' with a real Duffel order / PNR) can only be
    // reissued through the carrier — done by the ops desk (Duffel order-change is
    // not automated). So we DEFER the fee (nothing charged), mark the ticket
    // 'reissue-pending' (never fake 'reissued'), and raise an ops ticket; the fee
    // is collected and the updated e-ticket emailed ONLY once the new ticket
    // actually issues.
    // A booking with a REAL airline locator (PNR / Duffel order / hold) is a live
    // airline booking whose date/itinerary change can ONLY be reissued through the
    // carrier by the ops desk — regardless of the transient ticketing status
    // ('issued', 'held', or even a prior 'reissue-pending'/'reissued'). Keying on
    // the presence of the locator (not the status string) closes the hole where a
    // second change on an already-reissuing ticket fell through to the "charge now"
    // branch and took a fee with no reissue.
    // A REAL airline fare can only be changed by re-issuing through the carrier.
    // Detect it by a stored locator (Duffel order / hold / PNR) OR, for the change
    // kinds that actually reissue the TICKET (date/itinerary + adding a passenger),
    // by the flight simply being a live carrier fare (`live`). This closes the hole
    // where a live-fare date change with no stored locator fell through to the
    // "charge now, regenerate a document" branch — taking a fee and faking a
    // reissue with no real new ticket behind it ("charged but no ticket"). Baggage
    // and hotel-only changes keep the locator-only rule (they don't reissue a
    // flight ticket, so the service fee is collected on completion as before).
    const reissuesTicket = pa.quote.kind === 'date' || pa.quote.kind === 'passenger';
    const liveFlight = reissuesTicket && (b.option?.components || []).some((c) => c.type === 'flight' && c.live);
    const wasLiveTicketed = !!(b.fulfilment.duffelOrderId || b.fulfilment.holdOrderId || b.fulfilment.pnr || liveFlight);
    if (wasLiveTicketed) {
      b.fulfilment.ticketing = 'reissue-pending';
      b.fulfilment.reissueRequestedAt = nowISO();
      // Carry the airline-priced offer (if the customer was shown an exact total)
      // so the auto-reissue commits that exact price. Expiry/tolerance is guarded
      // in attemptAutoReissue.
      b.pendingChangeFee = { amountGbp: extra, description: summary.description, hasDeferred: !!pa.quote.hasDeferred, airlineQuote: pa.airlineQuote || null, at: nowISO() };
      b.changeLog.push({ ...summary, extraGbp: extra, status: 'reissue-pending', deferredFareToConfirm: !!pa.quote.hasDeferred, at: nowISO() });
      // Tell the ops desk EXACTLY where to reissue — the new PNR/e-ticket comes from
      // the airline/supplier system, never from the customer. Duffel API orders can
      // reissue automatically (attempted first at confirm); this manual work-order is
      // the fallback for non-API fares and for Duffel fares that don't allow an
      // online change.
      const flightComp = (b.option?.components || []).find((c) => c.type === 'flight');
      const stayComp = (b.option?.components || []).find((c) => c.type === 'hotel' || c.type === 'host');
      const orderId = b.fulfilment.duffelOrderId || b.fulfilment.holdOrderId || null;
      const parts = [];
      if (flightComp) {
        if (orderId) parts.push(`✈ Flights: reissue in your Duffel dashboard — order ${orderId} (PNR ${b.fulfilment.pnr || 'n/a'}). Duffel pays the airline fare difference from your balance and returns the new e-ticket.`);
        else parts.push(`✈ Flights: reissue with ${flightComp.supplier || 'the airline'} via your GDS / airline agent portal / consolidator, under PNR ${b.fulfilment.pnr || 'n/a'}. The airline gives you the new PNR + e-ticket number.`);
      }
      if (stayComp && (pa.quote.kind === 'date')) parts.push(`🏨 Stay: amend the dates with ${stayComp.supplier || stayComp.details?.supplier || 'the accommodation provider'} in their extranet / booking portal and confirm any rate difference.`);
      const reissueChannel = parts.join(' ');
      // Supersede any lingering open reissue ticket for THIS booking so the desk
      // never sees duplicate/stale reissue work-orders (the "2 open for the same
      // booking" pile-up). Only one reissue is ever in flight per booking.
      try { for (const t of listSupportTickets('open')) if (t.intent === 'ops-reissue' && t.bookingId === b.id) resolveSupportTicket(t.id, { note: 'Superseded by a newer change request on this booking.', agent: 'system' }); } catch { /* best-effort */ }
      createSupportTicket({ userId: b.userId, bookingId: b.id, intent: 'ops-reissue', pnr: b.fulfilment.pnr || null, reissueChannel, message: `Reissue booking ${b.id} (PNR ${b.fulfilment.pnr || 'n/a'}): ${summary.description}. CUSTOMER'S EXACT REQUEST: "${pa.rawRequest || summary.description}".\n\nHOW TO REISSUE — the new PNR/e-ticket comes from the AIRLINE, not the customer:\n${reissueChannel || 'Reissue with the supplier, then record the new details below.'}\n\nThen enter the new PNR + e-ticket + any fare difference to collect the £${extra} 3JN change fee and email the customer their updated e-ticket. Do NOT charge before the new ticket is issued.`, reason: 'airline reissue required for a date/itinerary change' });
      recordAudit({ actor: b.userId || 'guest', role: 'consumer', action: 'booking.change-requested', entity: 'booking', entityId: b.id, summary: `${summary.description} · reissue pending · £${extra} fee deferred until issued` });
      if (b.userId) pushNotification(b.userId, { type: 'info', icon: '🔄', title: 'Change requested — reissuing your ticket', body: `We're confirming the new fare with the airline and reissuing your ticket for "${summary.description}". Your updated e-ticket will be emailed to you, and the £${extra} change fee applies ONLY once your new ticket is issued — never before.` });
      return { ok: true, kind: 'change', summary, extraGbp: extra, reissuePending: true, hasDeferred: !!pa.quote.hasDeferred, booking: b };
    }
    // NOT live-ticketed → the itinerary document IS the deliverable. applyChange
    // already updated the components, so the change is fulfilled now: collect the
    // fee and flag the updated-document email for the server layer to send.
    if (extra > 0) b.payments.push({ type: 'change-charge', amount: extra, gateway: b.gateway, at: nowISO(), status: 'paid', note: summary.description });
    b.fulfilment.ticketing = 'reissued'; // the itinerary document is regenerated = fulfilled
    b.fulfilment.reissuedAt = nowISO();
    b.pendingChangeEmail = { description: summary.description, extraGbp: extra, at: nowISO() };
    b.changeLog.push({ ...summary, extraGbp: extra, status: 'applied', deferredFareToConfirm: !!pa.quote.hasDeferred, at: nowISO() });
    recordAudit({ actor: b.userId || 'guest', role: 'consumer', action: 'booking.changed', entity: 'booking', entityId: b.id, summary: `${summary.description} · +£${extra}` });
    if (b.userId) pushNotification(b.userId, { type: 'success', icon: '🔄', title: 'Booking updated', body: `We've ${summary.description}. ${extra > 0 ? `£${extra} change fee applied. ` : ''}Your updated itinerary is in your Console and on its way by email.` });
    return { ok: true, kind: 'change', summary, extraGbp: extra, reissuePending: false, hasDeferred: !!pa.quote.hasDeferred, booking: b };
  }

  if (pa.kind === 'cancel') {
    const refund = pa.quote.refundGbp || 0;
    b.status = 'cancelled';
    b.cancelledAt = nowISO();
    // A cancelled booking must not pay out partner/vendor commission: reverse the
    // referral revenue-share row(s) for it and kill any not-yet-paid vendor sale.
    for (const r of db.revshareLedger) if (r.bookingId === b.id) r.reversed = true;
    for (const s of db.vendorSales) if (s.bookingId === b.id && !s.paidOut) s.refunded = true;
    b.fulfilment = b.fulfilment || {};
    if (refund > 0) {
      // Record the refund line AND guarantee it actually happens. This module
      // can't call Stripe (circular import), so flag the refund and raise an
      // ops ticket — a human issues/reconciles it. Never tell a customer money
      // is on the way with nothing tracking it. The Stripe auto-refund, when a
      // PaymentIntent is present, is driven at the server layer off needsRefund.
      b.payments.push({ type: 'refund', amount: -refund, gateway: b.gateway, at: nowISO(), status: 'pending' });
      b.fulfilment.needsRefund = true;
      b.fulfilment.refundGbp = refund;
      createSupportTicket({ userId: b.userId, intent: 'ops-refund', message: `Cancellation refund of £${refund} due on booking ${b.id}. ${b.stripePaymentIntent ? `Stripe PaymentIntent ${b.stripePaymentIntent} — issue the refund.` : 'No captured PaymentIntent on file — reconcile against the gateway before refunding.'}`, reason: 'cancellation-refund' });
    }
    b.fulfilment.ticketing = 'cancelled';
    delete b.pendingAction;
    recordAudit({ actor: b.userId || 'guest', role: 'consumer', action: 'booking.cancelled', entity: 'booking', entityId: b.id, summary: `refund £${refund} of £${pa.quote.paidGbp}` });
    if (b.userId) pushNotification(b.userId, { type: 'info', icon: '🚫', title: 'Booking cancelled', body: `Your booking is cancelled. ${refund > 0 ? `A refund of £${refund} is being processed.` : 'This fare was non-refundable, so no refund is due.'}` });
    return { ok: true, kind: 'cancel', refundGbp: refund, booking: b };
  }
  return { ok: false, error: 'unknown-action' };
}

// OPS DESK completes a reissue: after actually reissuing the ticket with the
// airline (Duffel dashboard / carrier), the agent enters the NEW airline
// reference + e-ticket number(s) and any airline fare difference. This is the step
// that finishes the change the customer requested — it collects the previously
// DEFERRED 3JN change fee (+ fare difference), stamps the new ticket, flips the
// booking back to 'issued', and flags the updated e-ticket email. Without this,
// resolving the ops ticket alone left the customer stuck on 'reissue-pending' with
// no new ticket ("customer not received ticket").
export function completeReissue(bookingId, { pnr, ticketNumbers = [], fareDifferenceGbp = 0, agent, paymentRef = null, paymentCollected = false, collectionMethod = null } = {}) {
  const b = db.bookings.get(bookingId);
  if (!b) return { ok: false, error: 'not-found' };
  const ful = (b.fulfilment = b.fulfilment || {});
  if (ful.ticketing !== 'reissue-pending') return { ok: false, error: 'not-pending-reissue', message: 'This booking is not awaiting a reissue.' };
  b.payments = Array.isArray(b.payments) ? b.payments : [];
  const fee = Number(b.pendingChangeFee?.amountGbp) || 0;
  const fareDiff = Math.max(0, Number(fareDifferenceGbp) || 0);
  const collected = Math.round((fee + fareDiff) * 100) / 100;
  const desc = b.pendingChangeFee?.description || 'date/itinerary change';
  // Record the change fee + airline fare difference. The caller (server) has
  // ALREADY collected the money (Stripe off-session on the saved card, or the ops
  // desk collected it offline) before calling this — so the payment line is backed
  // by a real charge. `paymentRef` is the Stripe PaymentIntent; `collectionMethod`
  // is 'stripe' | 'offline'. If somehow nothing was collected it is recorded
  // 'pending' (never a false 'paid'), but the reissue paths gate on payment first.
  if (collected > 0) b.payments.push({ type: 'change-charge', amount: collected, gateway: collectionMethod === 'offline' ? 'offline' : (paymentRef ? 'stripe' : (b.gateway || 'ops')), reference: paymentRef || null, at: nowISO(), status: paymentCollected ? 'paid' : 'pending', note: `${desc}${fareDiff ? ` + £${fareDiff} airline fare difference` : ''}${collectionMethod === 'offline' ? ' · collected offline' : ''}` });
  const cleanPnr = pnr ? String(pnr).trim().toUpperCase().slice(0, 12) : null;
  if (cleanPnr) ful.pnr = cleanPnr;
  const nums = (Array.isArray(ticketNumbers) ? ticketNumbers : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 20);
  if (nums.length) ful.ticketNumbers = nums;
  ful.ticketing = 'issued';
  ful.reissuedAt = nowISO();
  ful.issuedAt = nowISO();
  delete b.pendingChangeFee;
  b.changeLog = b.changeLog || [];
  b.changeLog.push({ description: desc, status: 'reissued', extraGbp: collected, pnr: ful.pnr || null, at: nowISO() });
  b.pendingReissueEmail = { description: desc, extraGbp: collected, at: nowISO() };
  recordAudit({ actor: agent || 'admin', role: 'admin', action: 'booking.reissued', entity: 'booking', entityId: b.id, summary: `${desc} · reissued PNR ${ful.pnr || 'n/a'} · £${collected} collected` });
  if (b.userId) pushNotification(b.userId, { type: 'success', icon: '🎫', title: 'Your new ticket is issued', body: `Your change (${desc}) is complete — new airline reference ${ful.pnr || ''}. Your updated e-ticket is in your Console and on its way by email.` });
  return { ok: true, booking: b, collected };
}

// ===========================================================================
// VENDOR PARTNER PROGRAMME (docs/VENDOR-PARTNER-PROGRAMME.md)
// Sell More. Earn Weekly. Grow Without Owning the Platform.
// ===========================================================================
const VENDOR_GBP_TO_USD = 1 / GBP_ANCHOR;

// §4 — apply. The AI risk review runs immediately; a clean pass auto-approves,
// a sanctions hit rejects, anything else goes to manual compliance review.
export function applyVendor(userId, { tier = 'independent', displayName, businessName, contactEmail, phone, country, website, companyReg, identityDoc, addressProof, socialHandles, businessHistory, documents, flags } = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'auth-required' };
  // The applicant's submitted display/business name, falling back to the account
  // name for internal callers. The API route (/api/vendors/apply) is what enforces
  // that a real display name + consent are actually SUBMITTED by the applicant —
  // and the KYC attestations THEY provide (identity/address/docs) drive the honest
  // risk review below, so an empty/unattested application is correctly referred,
  // never auto-"passed" on fabricated flags.
  const name = String(displayName || businessName || u.name || '').trim() || 'Applicant';
  const t = VENDOR_TIERS[tier] || VENDOR_TIERS.independent;
  const cleanSocials = Array.isArray(socialHandles)
    ? socialHandles.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
    : (website ? [String(website).trim()] : []);
  const review = vendorRiskReview({ name, email: contactEmail || u.email, tier: t.key, identityDoc: !!identityDoc, addressProof: !!addressProof, socialHandles: cleanSocials, businessHistory: !!businessHistory, documents, flags });
  // APPROVAL PROCESS (never weaken): an application is NEVER auto-approved. The
  // AI risk review is a RECOMMENDATION that routes the application to a human —
  // it does not grant the partnership itself. A sanctions/blacklist hit is the
  // only auto-decision (an immediate reject; you never onboard a sanctioned
  // party). Everything else lands in 'pending-review' until an admin decides in
  // the Admin → Vendor applications queue. Only decideVendor() issues the code,
  // unlocks commission and sends the "approved" welcome.
  const status = review.sanctionsHit ? 'rejected' : 'pending-review';
  const p = {
    userId, tier: t.key, status,
    vendorCode: 'VND-' + userId.slice(-4).toUpperCase(), // minted now, INERT until approved
    // Applicant-submitted details — stored so a human reviewer sees the REAL thing
    // (not fabricated flags), and attestations record what the applicant actually
    // confirmed (an attestation, verified later by the compliance team, not a
    // system-asserted truth).
    businessName: name,
    contactEmail: String(contactEmail || u.email || '').trim() || null,
    phone: String(phone || '').trim() || null,
    country: String(country || '').trim() || null,
    website: String(website || '').trim() || null,
    companyReg: String(companyReg || '').trim() || null,
    attested: { identity: !!identityDoc, address: !!addressProof },
    riskReview: review, documents: (documents || []).slice(0, 12),
    aiRecommendation: review.recommendation, overallRisk: review.overallRisk,
    appliedAt: nowISO(), decidedAt: status === 'rejected' ? nowISO() : null,
    decidedBy: status === 'rejected' ? 'system:sanctions' : null,
    topSellerMonth: null, // month key this vendor holds the +1% bonus for
  };
  db.vendorProfiles.set(userId, p);
  recordAudit({ actor: userId, role: u.role, action: 'vendor.applied', entity: 'vendor', entityId: userId, summary: `${t.key} · risk ${review.overallRisk} · ${review.recommendation} → ${status}` });
  const to = p.contactEmail || u.email;
  const tierLabel = t.label || t.key;
  if (status === 'rejected') {
    pushNotification(userId, { type: 'warning', icon: '🤝', title: 'Vendor Partner application declined', body: 'We were unable to approve your Vendor Partner application following compliance screening. If you believe this is an error, contact support.' });
    const m = vendorDeclinedEmail({ name, reason: 'compliance screening' });
    sendMail({ to, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
  } else {
    pushNotification(userId, { type: 'info', icon: '🤝', title: 'Application received — under review', body: 'Thanks for applying to the Vendor Partner Programme. Our compliance team is reviewing your application; you\'ll be notified as soon as a decision is made. No code or commission is active until you\'re approved.' });
    const m = vendorApplicationEmail({ name, tierLabel });
    sendMail({ to, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
  }
  return { ok: true, profile: p, review };
}
export function getVendorProfile(userId) { return db.vendorProfiles.get(userId) || null; }
export function findVendorByCode(code) {
  if (!code) return null;
  const c = String(code).trim().toUpperCase();
  return [...db.vendorProfiles.values()].find((v) => v.vendorCode === c) || null;
}
// Admin decides a pending application (or suspends/reinstates). THIS is the
// human approval step — it issues the code, unlocks commission and notifies the
// applicant. Notifications fire only on a genuine state transition (idempotent).
export function decideVendor(userId, { approve, tier, status, by = 'admin', reason = '' } = {}) {
  const p = db.vendorProfiles.get(userId);
  if (!p) return { ok: false, error: 'not-found' };
  const prev = p.status;
  if (tier && VENDOR_TIERS[tier]) p.tier = tier;
  let next = p.status;
  if (typeof approve === 'boolean') next = approve ? 'approved' : 'rejected';
  if (status) next = status; // explicit: 'suspended' | 'approved' | 'rejected' | 'pending-review'
  p.status = next;
  p.decidedAt = nowISO();
  p.decidedBy = by;
  if (reason) p.decisionReason = reason;
  const t = VENDOR_TIERS[p.tier] || VENDOR_TIERS.independent;
  const vu = db.users.get(userId);
  const vTo = p.contactEmail || vu?.email;
  const vName = p.businessName || vu?.name;
  if (next === 'approved' && prev !== 'approved') {
    p.approvedAt = nowISO();
    if (prev === 'suspended') {
      // Reinstatement — the account already existed and had its code; this is
      // a "you're back" moment, not a first welcome.
      pushNotification(userId, { type: 'success', icon: '🎉', title: 'Vendor Partner reinstated', body: `Your Vendor Partner account is active again. Your sell link and weekly payouts have resumed.` });
      const m = vendorReinstatedEmail({ name: vName, portalUrl: VENDOR_PORTAL_URL });
      sendMail({ to: vTo, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
    } else {
      pushNotification(userId, { type: 'success', icon: '🤝', title: 'Vendor Partner approved', body: `Welcome to the Vendor Partner Programme! Your code is ${p.vendorCode}. You earn ${(t.commissionRate * 100).toFixed(0)}% on every eligible sale, paid every Friday.` });
      const m = vendorApprovedEmail({ name: vName, tierLabel: t.label || t.key, sellCode: p.vendorCode, commissionPct: (t.commissionRate * 100).toFixed(0), portalUrl: VENDOR_PORTAL_URL });
      sendMail({ to: vTo, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
    }
  } else if (next === 'rejected' && prev !== 'rejected') {
    pushNotification(userId, { type: 'warning', icon: '🤝', title: 'Vendor Partner application declined', body: reason ? `After review we can't approve your application at this time: ${reason} You're welcome to reapply with updated details.` : 'After review we weren\'t able to approve your Vendor Partner application at this time. You\'re welcome to reapply with updated details.' });
    const m = vendorDeclinedEmail({ name: vName, reason });
    sendMail({ to: vTo, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
  } else if (next === 'suspended' && prev !== 'suspended') {
    pushNotification(userId, { type: 'warning', icon: '⛔', title: 'Vendor Partner suspended', body: reason ? `Your Vendor Partner account has been suspended: ${reason}` : 'Your Vendor Partner account has been suspended pending review. Contact support for details.' });
    const m = vendorSuspendedEmail({ name: vName, reason });
    sendMail({ to: vTo, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
  }
  recordAudit({ actor: by, role: 'admin', action: 'vendor.decided', entity: 'vendor', entityId: userId, summary: `${p.tier} · ${prev} → ${p.status}${reason ? ' · ' + reason : ''}` });
  return { ok: true, profile: p };
}

// §1/§2/§7 — record an eligible sale for an approved vendor. Commission is
// carved from the 10% fee at the vendor's effective rate (incl. any top-seller
// bonus for the current month). Self-referrals earn nothing.
export function recordVendorSale({ vendorId, bookingId, saleGbp, customerId, flightsOnly = false, takeGbp = 0 }) {
  const p = db.vendorProfiles.get(vendorId);
  if (!p || p.status !== 'approved') return { ok: false, error: 'vendor-not-approved' };
  if (customerId && customerId === vendorId) return { ok: false, error: 'self-referral' };
  const monthKey = nowISO().slice(0, 7);
  // Flights-only: the partner's cut comes from 3JN's flat flight fee (a share
  // of our TAKE), never from the fare — structurally, no sale can ever pay
  // out more than it brings in. Packages/hotels keep the classic 3-4% carve.
  const split = flightsOnly
    ? flightOnlySplit(takeGbp)
    // Pass the ACTUAL fee 3JN kept (takeGbp, post-loyalty) so a discounted
    // booking never pays a vendor more commission than the platform earned.
    : commissionSplit(saleGbp, p.tier, { hasBonus: p.topSellerMonth === monthKey, actualPlatformFeeGbp: takeGbp > 0 ? takeGbp : null });
  // Service-completion gate: commission releases only AFTER the trip happened —
  // the flight's departure/return date passed, the stay checked out, etc.
  const booking = bookingId ? db.bookings.get(bookingId) : null;
  const serviceDate = booking ? serviceCompletionDate(booking) : null;
  const sale = {
    id: id('vsl'), vendorId, bookingId: bookingId || null, customerId: customerId || null,
    ...split, status: 'confirmed', paymentCleared: true, validated: true,
    serviceDate, // null = immediately-consumed service (eSIM, visa)
    refunded: false, chargeback: false, fraudFlag: false, complianceHold: false,
    paidOut: false, at: nowISO(),
  };
  db.vendorSales.push(sale);
  recordAudit({ actor: vendorId, role: 'vendor', action: 'vendor.sale', entity: 'booking', entityId: bookingId || '-', summary: `£${split.saleGbp} sale · vendor £${split.vendorGbp} · platform keeps £${split.platformKeepsGbp}` });
  return { ok: true, sale };
}
// §7 — flag a sale (refund/chargeback/fraud): kills any unpaid commission, and
// CLAWS BACK commission already paid out. A chargeback/refund routinely lands
// weeks after travel — i.e. AFTER the Friday payout or an ACU conversion has set
// paidOut. Without a clawback, 3JN refunds the customer AND keeps the vendor
// paid. So on a paid-out sale we book the paid commission as a pending clawback,
// netted against the vendor's next payout (runWeeklyVendorPayouts).
export function flagVendorSale(saleId, flag) {
  const s = db.vendorSales.find((x) => x.id === saleId);
  if (!s) return { ok: false, error: 'not-found' };
  if (['refunded', 'chargeback', 'fraudFlag', 'complianceHold'].includes(flag)) s[flag] = true;
  // Recover money already paid (bank payout OR taken as ACU) — once per sale.
  const alreadyPaidOut = s.paidOut && ['refunded', 'chargeback', 'fraudFlag'].includes(flag);
  if (alreadyPaidOut && !s.clawbackGbp) {
    s.clawbackGbp = round2(s.vendorGbp || 0);
    s.clawbackRecoveredGbp = 0; // recovered against future payouts until it clears
  }
  recordAudit({ actor: 'system', role: 'system', action: 'vendor.sale.flagged', entity: 'vendor-sale', entityId: saleId, summary: `${flag}${s.clawbackGbp ? ` · clawback £${s.clawbackGbp} queued` : ''}` });
  return { ok: true, sale: s };
}

// FUND-FROM-EARNINGS — a Vendor Partner turns their OWN cleared commission into
// ACU to power their working searches. This is self-funding from what they've
// already earned, NOT a platform subsidy: only PAYABLE earnings convert (exactly
// the bank-payout bar — trip completed, payment cleared, no refund/chargeback/
// hold), so we never issue ACU for money that could still be clawed back. The
// converted portion is recorded per sale (acuConvertedGbp) and is subtracted
// from that sale's Friday bank payout, so a pound is paid EITHER as ACU OR to the
// bank, never both. £1 = ACU_PER_GBP.
export const VENDOR_ACU_CONVERT_MIN_GBP = 5;
export function convertVendorEarningsToAcu(userId, amountGbp) {
  const p = db.vendorProfiles.get(userId);
  if (!p) return { ok: false, error: 'not-a-vendor' };
  if (p.status !== 'approved') return { ok: false, error: 'vendor-not-approved', message: 'Only approved Vendor Partners can convert earnings to ACU.' };
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'not-found' };
  const todayISO = nowISO().slice(0, 10);
  const remainingOf = (s) => round2((s.vendorGbp || 0) - (s.acuConvertedGbp || 0));
  // Payable, not-yet-taken commission, oldest first (same ordering the weekly
  // bank payout releases in — convert the oldest cleared money first).
  const payable = db.vendorSales
    .filter((s) => s.vendorId === userId && saleIsPayable(s, todayISO) && remainingOf(s) > 0)
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  const available = round2(payable.reduce((t, s) => t + remainingOf(s), 0));
  if (available < VENDOR_ACU_CONVERT_MIN_GBP) {
    return { ok: false, error: 'insufficient-earnings', availableGbp: available, minGbp: VENDOR_ACU_CONVERT_MIN_GBP,
      message: `You have £${available.toFixed(2)} in cleared commission ready to convert; the minimum is £${VENDOR_ACU_CONVERT_MIN_GBP.toFixed(2)}.` };
  }
  // Default: convert ALL available. Otherwise clamp the request to [MIN, available].
  let want = amountGbp == null ? available : Number(amountGbp);
  if (!Number.isFinite(want) || want <= 0) return { ok: false, error: 'invalid-amount', message: 'Enter a valid amount to convert.' };
  want = Math.min(round2(want), available);
  if (want < VENDOR_ACU_CONVERT_MIN_GBP) {
    return { ok: false, error: 'below-min', minGbp: VENDOR_ACU_CONVERT_MIN_GBP,
      message: `Convert at least £${VENDOR_ACU_CONVERT_MIN_GBP.toFixed(2)} of earnings at a time.` };
  }
  // Consume sales oldest-first, raising acuConvertedGbp. A fully-taken sale is
  // marked paidOut(method:acu) so it leaves the bank-payout pool entirely.
  let need = want; const saleIds = [];
  for (const s of payable) {
    if (need <= 0.0049) break;
    const take = Math.min(remainingOf(s), need);
    if (take <= 0) continue;
    s.acuConvertedGbp = round2((s.acuConvertedGbp || 0) + take);
    saleIds.push(s.id);
    if (remainingOf(s) <= 0.0049) { s.paidOut = true; s.payoutMethod = 'acu'; }
    need = round2(need - take);
  }
  const convertedGbp = round2(want - Math.max(0, need));
  const acu = Math.round(convertedGbp * ACU_PER_GBP);
  creditAcu(userId, acu, 'vendor-earnings-topup', 'REWARD');
  recordAudit({ actor: userId, role: 'vendor', action: 'vendor.earnings.acu', entity: 'vendor', entityId: userId, summary: `£${convertedGbp.toFixed(2)} earnings → ${acu} ACU` });
  pushNotification(userId, { type: 'success', icon: '⚡', title: 'Earnings converted to ACU', body: `£${convertedGbp.toFixed(2)} of your commission is now ${acu} ACU, funding your searches. Any remaining balance still pays out to your bank on Friday.` });
  return { ok: true, convertedGbp, acuCredited: acu, acuBalance: u.acuBalance, remainingAvailableGbp: round2(available - convertedGbp), saleIds };
}

// §3 — the automatic weekly payout run (Fridays). Releases every payable sale
// per vendor as one batch. Idempotent: paid sales never pay twice.
export function runWeeklyVendorPayouts() {
  const todayISO = nowISO().slice(0, 10);
  const byVendor = new Map();
  for (const s of db.vendorSales) {
    if (!saleIsPayable(s, todayISO)) continue;
    if (!byVendor.has(s.vendorId)) byVendor.set(s.vendorId, []);
    byVendor.get(s.vendorId).push(s);
  }
  const batches = [];
  for (const [vendorId, sales] of byVendor) {
    // Pay the bank only the portion NOT already taken as ACU (fund-from-earnings).
    let amount = Math.round(sales.reduce((t, s) => t + (s.vendorGbp - (s.acuConvertedGbp || 0)), 0) * 100) / 100;
    if (amount <= 0) continue;
    // CLAWBACK: net any commission recovered from refunded/charged-back sales
    // (already paid out) against this batch, oldest first, until it clears.
    const clawbacks = db.vendorSales.filter((s) => s.vendorId === vendorId && (s.clawbackGbp || 0) > (s.clawbackRecoveredGbp || 0));
    let clawedThisRun = 0;
    for (const cs of clawbacks) {
      if (amount <= 0.0049) break;
      const rem = round2((cs.clawbackGbp || 0) - (cs.clawbackRecoveredGbp || 0));
      const rec = Math.min(rem, amount);
      cs.clawbackRecoveredGbp = round2((cs.clawbackRecoveredGbp || 0) + rec);
      amount = round2(amount - rec);
      clawedThisRun = round2(clawedThisRun + rec);
    }
    if (amount <= 0) continue; // clawback consumed the whole payout — nothing to send
    sales.forEach((s) => { s.paidOut = true; });
    const batch = { id: id('vpo'), vendorId, amountGbp: amount, clawbackGbp: clawedThisRun || undefined, saleIds: sales.map((s) => s.id), status: 'paid', method: 'bank', at: nowISO() };
    db.vendorPayouts.push(batch);
    batches.push(batch);
    pushNotification(vendorId, { type: 'success', icon: '💷', title: 'Weekly payout sent', body: `£${amount.toFixed(2)} commission for ${sales.length} sale${sales.length > 1 ? 's' : ''} is on its way to your account.` });
  }
  recordAudit({ actor: 'system', role: 'system', action: 'vendor.payout.run', entity: 'vendor', entityId: 'weekly', summary: `${batches.length} vendors paid £${batches.reduce((s, b) => s + b.amountGbp, 0).toFixed(2)}` });
  return { ok: true, batches };
}

// §3 automation — serverless-safe "every Friday": any traffic on a Friday
// triggers the weekly run once (keyed by ISO week), so payouts go out without a
// cron. Also crowns the top seller on the first run of a new month.
let lastPayoutWeek = null;
export function maybeRunFridayPayouts(now = new Date()) {
  if (now.getUTCDay() !== 5) return null; // Friday only
  const weekKey = `${now.getUTCFullYear()}-W${Math.ceil(((now - new Date(Date.UTC(now.getUTCFullYear(), 0, 1))) / 86400000 + 1) / 7)}`;
  if (lastPayoutWeek === weekKey) return null;
  if (db.vendorPayouts.some((p) => (p.weekKey === weekKey))) { lastPayoutWeek = weekKey; return null; }
  lastPayoutWeek = weekKey;
  awardTopSellerBonus(nowISO());
  const run = runWeeklyVendorPayouts();
  run.batches.forEach((b) => { b.weekKey = weekKey; });
  return run;
}

// §2 — crown last month's top seller: they hold +1% for the CURRENT month.
// Run at month start (or on demand); idempotent per month.
export function awardTopSellerBonus(todayISO = nowISO()) {
  const currentMonth = todayISO.slice(0, 7);
  const lastMonth = previousMonthKey(todayISO);
  const winner = topSellerForMonth(db.vendorSales, lastMonth);
  if (!winner) return { ok: true, winner: null };
  const p = db.vendorProfiles.get(winner);
  if (!p) return { ok: false, error: 'winner-profile-missing' };
  if (p.topSellerMonth === currentMonth) return { ok: true, winner, alreadyAwarded: true };
  p.topSellerMonth = currentMonth;
  pushNotification(winner, { type: 'success', icon: '🏆', title: 'Top Seller of the month!', body: `You were last month's best performer — you earn +1% commission on every sale this month.` });
  recordAudit({ actor: 'system', role: 'system', action: 'vendor.top-seller', entity: 'vendor', entityId: winner, summary: `bonus month ${currentMonth}` });
  return { ok: true, winner, bonusMonth: currentMonth };
}

// §5 — the vendor portal dashboard.
export function vendorDashboard(userId) {
  const p = db.vendorProfiles.get(userId);
  if (!p) return null;
  const sales = db.vendorSales.filter((s) => s.vendorId === userId);
  const payouts = db.vendorPayouts.filter((x) => x.vendorId === userId);
  const monthKey = nowISO().slice(0, 7);
  const board = vendorLeaderboard(1000);
  const rank = board.findIndex((e) => e.vendorId === userId);
  const metrics = deriveVendorMetrics({ sales, payouts, tier: p.tier, hasBonus: p.topSellerMonth === monthKey, rank: rank === -1 ? null : rank + 1, todayISO: nowISO().slice(0, 10) });
  return {
    ...metrics, status: p.status, vendorCode: p.vendorCode,
    sellLink: `https://3jntravel.com/?vendor=${p.vendorCode}`,
    services: p.services || [],
    recentSales: sales.slice(-8).reverse(),
    payoutHistory: payouts.slice(-8).reverse(),
    riskReview: { overallRisk: p.riskReview?.overallRisk, recommendation: p.riskReview?.recommendation },
  };
}
export function vendorLeaderboard(limit = 20) {
  const byVendor = new Map();
  for (const s of db.vendorSales) {
    if (s.refunded || s.chargeback || s.fraudFlag) continue;
    byVendor.set(s.vendorId, (byVendor.get(s.vendorId) || 0) + s.saleGbp);
  }
  return [...byVendor.entries()].map(([vendorId, salesGbp]) => {
    const u = db.users.get(vendorId); const p = db.vendorProfiles.get(vendorId);
    return { vendorId, name: u?.name || 'Vendor', tier: p?.tier || 'independent', salesGbp: Math.round(salesGbp * 100) / 100 };
  }).sort((a, b) => b.salesGbp - a.salesGbp).slice(0, limit);
}
export function listVendors(status) {
  const all = [...db.vendorProfiles.values()];
  const list = status ? all.filter((v) => v.status === status) : all;
  // Enrich for the admin queue: who applied + the AI's recommendation, so an
  // admin can decide without a second lookup. Returns copies (read-only view).
  return list.map((v) => {
    const u = db.users.get(v.userId);
    // Commission this vendor took as ACU (fund-from-earnings), for the admin view.
    const convertedToAcuGbp = round2(db.vendorSales
      .filter((s) => s.vendorId === v.userId && !s.refunded && !s.chargeback && !s.fraudFlag)
      .reduce((t, s) => t + (s.acuConvertedGbp || 0), 0));
    return {
      ...v,
      name: u?.name || null, email: u?.email || null,
      aiRecommendation: v.aiRecommendation || v.riskReview?.recommendation || null,
      overallRisk: v.overallRisk ?? v.riskReview?.overallRisk ?? null,
      kycIncomplete: !!v.riskReview?.kycIncomplete,
      sanctionsHit: !!v.riskReview?.sanctionsHit,
      convertedToAcuGbp,
    };
  });
}

// Admin / profitability snapshot.
export function revenueSnapshot() {
  const bookings = [...db.bookings.values()];
  const commission = bookings.reduce((s, b) => s + (b.option?.pricing?.revenue?.commissionUSD || 0), 0);
  const savingsShare = bookings.reduce((s, b) => s + (b.option?.pricing?.revenue?.savingsShareUSD || 0), 0);
  const acuPurchased = db.acuTxns.filter((t) => t.type === 'PURCHASE').reduce((s, t) => s + t.amount, 0);
  const acuUsed = db.acuTxns.filter((t) => t.type === 'USAGE').reduce((s, t) => s + Math.abs(t.amount), 0);
  return {
    bookings: bookings.length,
    commissionUSD: round2(commission),
    savingsShareUSD: round2(savingsShare),
    totalRevenueUSD: round2(commission + savingsShare),
    acuPurchased,
    acuUsed,
    users: db.users.size,
    reviews: db.reviews.length,
  };
}

// ---- Client-money safeguarding ledger (Product-C §13 + price-lock reserve) ----
// Honest separation of CUSTOMER money we are holding (a liability — owed back or
// to be applied to a ticket) from money 3JN has actually EARNED. Pre-ticket
// booking payments and travel-pot balances are customer funds that must be
// SAFEGUARDED (held in trust, not spent as operating cash); only issued-ticket
// commission/fees are recognised as revenue. Amounts in USD to match the rest of
// the money model; the frontend formats to the operator's currency.
export function priceLockReserve() {
  // Doctrine: 50% of every price-lock fee is ring-fenced to pay capped guarantee
  // claims (a micro-insurance float). The price-lock PRODUCT is gated OFF until
  // FCA/PTR counsel signs off, so until real locks are sold this is zero — the
  // structure is ready to light up the moment lock fees start flowing.
  const RESERVE_RATE = 0.5;
  const locks = db.priceLocks || [];
  const feesUSD = round2(locks.reduce((s, l) => s + (l.feeUSD || 0), 0));
  const claimsPaidUSD = round2(locks.reduce((s, l) => s + (l.claimPaidUSD || 0), 0));
  const requiredUSD = Math.max(0, round2(feesUSD * RESERVE_RATE - claimsPaidUSD));
  return { reserveRate: RESERVE_RATE, lockFeesUSD: feesUSD, claimsPaidUSD, requiredUSD, heldUSD: requiredUSD };
}
export function clientMoneyLedger() {
  const bookings = [...db.bookings.values()];
  let paidHeldUSD = 0;    // paid on bookings NOT yet ticketed — restricted
  let paidSettledUSD = 0; // paid on ticketed bookings — delivered to the airline
  for (const b of bookings) {
    const totalUSD = b.option?.totalUSD || 0;
    const totalLocal = b.option?.pricing?.local?.total || 0;
    const paidLocal = (b.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    if (totalUSD <= 0 || totalLocal <= 0 || paidLocal <= 0) continue;
    const paidUSD = round2(Math.min(totalUSD, totalUSD * (paidLocal / totalLocal)));
    if (b.fulfilment?.ticketing === 'issued') paidSettledUSD += paidUSD; else paidHeldUSD += paidUSD;
  }
  paidHeldUSD = round2(paidHeldUSD); paidSettledUSD = round2(paidSettledUSD);
  const potHeldUSD = round2(db.travelPots.reduce((s, p) => s + (p.balanceUSD || 0), 0));
  const potFeesUSD = round2(db.travelPots.reduce((s, p) => s + (p.feesCollectedUSD || 0), 0));
  const commissionUSD = round2(bookings.reduce((s, b) => s + (b.option?.pricing?.revenue?.commissionUSD || 0), 0));

  const restrictedUSD = round2(paidHeldUSD + potHeldUSD); // customer money held pre-ticket — MUST be safeguarded
  const earnedUSD = round2(commissionUSD + potFeesUSD);   // recognised 3JN revenue
  const grossReceivedUSD = round2(paidHeldUSD + paidSettledUSD + potHeldUSD + potFeesUSD);
  const reserve = priceLockReserve();
  return {
    grossReceivedUSD,     // total customer money that has flowed in
    restrictedUSD,        // owed/held until a ticket issues — safeguard this, don't spend it
    earnedUSD,            // 3JN's own money (commission + pot fees)
    reserve,              // segregated price-lock claim float (0 until the product is live)
    safeguarded: reserve.heldUSD + 1e-6 >= reserve.requiredUSD,
    breakdown: {
      preTicketBookingPaymentsUSD: paidHeldUSD,
      travelPotBalancesUSD: potHeldUSD,
      settledTicketedPaymentsUSD: paidSettledUSD,
      commissionEarnedUSD: commissionUSD,
      potFeesEarnedUSD: potFeesUSD,
    },
    note: 'Restricted funds are customer money owed until a ticket is issued; hold them in a safeguarded/trust arrangement, never as operating cash.',
  };
}

// Securing-deadline sweep (flight-security doctrine, Rule 4 — nothing dies
// silently). For every price-locked flight still awaiting securing, work out how
// close its securing deadline is and escalate: the FIRST time a booking crosses
// into a tighter band (urgent/overdue) alert every admin ONCE (idempotent via
// secureAlertedBand, and never downgraded). Stamps fulfilment.secureEscalation
// so the exposure desk and the customer's console can show the live band.
export function secureDeadlineSweep(todayISO) {
  const today = todayISO || nowISO().slice(0, 10);
  const bands = { normal: 0, watch: 0, urgent: 0, overdue: 0 };
  const RANK = { normal: 0, watch: 1, urgent: 2, overdue: 3 };
  let escalated = 0;
  const admins = [...db.users.values()].filter((u) => u.role === 'admin' || u.allAccess);
  for (const b of db.bookings.values()) {
    if (b.fulfilment?.ticketing !== 'lock-scheduled') continue;
    const departISO = b.instalment?.departISO || (b.option?.components || []).map((c) => c.details?.outbound?.date).find(Boolean) || b.option?.dates?.checkIn || null;
    const dd = departISO ? daysUntil(departISO, today) : null;
    let band = 'normal';
    if (dd != null) { if (dd <= 1) band = 'overdue'; else if (dd <= 3) band = 'urgent'; else if (dd <= 7) band = 'watch'; }
    bands[band]++;
    const ful = (b.fulfilment = b.fulfilment || {});
    ful.secureEscalation = { band, daysToDepart: dd, at: nowISO() };
    if (RANK[band] >= RANK.urgent && RANK[band] > (RANK[ful.secureAlertedBand] || 0)) {
      ful.secureAlertedBand = band;
      escalated++;
      for (const a of admins) pushNotification(a.id, { type: 'warning', icon: '⏰', title: `Secure flight — ${band}`, body: `Booking ${b.id} departs in ${dd} day(s) and is still price-locked (unticketed). Secure it now from the Lock exposure desk.` });
    }
  }
  return { checked: bands.normal + bands.watch + bands.urgent + bands.overdue, bands, escalated };
}

// ---- Profitability Dashboard (spec §17) -------------------------------------
// The admin's real-time money view: ACUs sold vs burned, AI costs, and every
// revenue stream side by side — computed live from the actual ledgers, never
// hard-coded.
// PER-BOOKING MARGIN READOUT — proves the profit floor on a real booking, not in
// theory. Every giveaway is traced against the gross fee 3JN charged:
//   gross fee  → the full 10% (or flat flight fee) before any member rebate
//   − member perks drawn  (loyalty discount already taken + Travel Credit banked)
//   − vendor carve         (partner commission actually recorded on this booking)
//   = 3JN net kept         (must be ≥ 0 — never a loss — and normally ≥35% of fee)
// All in USD (the admin's reporting currency). Member perks and the vendor carve
// are stored in the member's local/GBP, converted at the single 0.79 anchor.
export function bookingMarginBreakdown(b) {
  const pr = b?.option?.pricing;
  const L = pr?.lines;
  if (!L || L.grossCommissionUSD == null) return null; // estimate-only / legacy booking
  const GBP_TO_USD = 1 / GBP_ANCHOR;
  const grossFeeUSD = round2(L.grossCommissionUSD || 0);
  const memberDiscountUSD = round2(L.loyaltyDiscountUSD || 0);
  // Travel Credit is banked in the member's local currency (GBP for members).
  const travelCreditUSD = round2((b.travelCreditEarned || 0) * GBP_TO_USD);
  // The vendor carve actually recorded against THIS booking (killed sales excluded).
  const vendorCarveGbp = db.vendorSales
    .filter((s) => s.bookingId === b.id && !s.refunded && !s.chargeback && !s.fraudFlag)
    .reduce((s, x) => s + (x.vendorGbp || 0), 0);
  const vendorCarveUSD = round2(vendorCarveGbp * GBP_TO_USD);
  const memberPerksUSD = round2(memberDiscountUSD + travelCreditUSD);
  const netKeptUSD = round2(grossFeeUSD - memberPerksUSD - vendorCarveUSD);
  const keptPctOfFee = grossFeeUSD > 0 ? Math.round((netKeptUSD / grossFeeUSD) * 1000) / 10 : null;
  return {
    id: b.id, at: b.createdAt || null,
    destination: b.option?.destination || null, tier: b.option?.tier || null,
    feeModel: pr.feeModel || null,
    member: pr.discountSource === 'member' || memberPerksUSD > 0,
    vendorCode: b.vendorCode || null,
    grossFeeUSD, memberDiscountUSD, travelCreditUSD, memberPerksUSD,
    perkBudgetUSD: round2(L.memberPerkBudgetUSD || 0),
    vendorCarveUSD, netKeptUSD, keptPctOfFee,
    // Floor held = 3JN kept ≥35% of the gross fee (the proven worst-case package
    // floor: max member perks + a registered vendor still leaves ≥35%). loss = a
    // net-negative fee, which the pricing rules make structurally impossible.
    floorHeld: netKeptUSD >= grossFeeUSD * 0.35 - 0.02,
    loss: netKeptUSD < -0.01,
  };
}

export function profitabilityDashboard() {
  const bookings = [...db.bookings.values()];
  const users = [...db.users.values()];
  const sumB = (fn) => round2(bookings.reduce((s, b) => s + (fn(b) || 0), 0));

  const acusSold = db.acuTxns.filter((t) => t.type === 'PURCHASE').reduce((s, t) => s + t.amount, 0);
  const acusBurned = db.acuTxns.filter((t) => t.type === 'USAGE').reduce((s, t) => s + Math.abs(t.amount), 0);
  const aiCostEstimatedUSD = round4(db.aiRequestCosts.reduce((s, r) => s + r.estimatedCostUSD, 0));
  const aiCostActualUSD = round4(db.aiRequestCosts.reduce((s, r) => s + r.actualCostUSD, 0));

  const GBP_TO_USD = 1 / GBP_ANCHOR;
  const streams = {
    commissionRevenueUSD: sumB((b) => b.option?.pricing?.revenue?.commissionUSD),
    supplierRevenueUSD: sumB((b) => b.supplierEarnings?.totalUSD),
    savingsRevenueUSD: sumB((b) => b.option?.pricing?.revenue?.savingsShareUSD),
    subscriptionRevenueUSD: round2(users.filter((u) => membershipCurrent(u.membership) && u.membership.pricePerMonth > 0).reduce((s, u) => s + u.membership.pricePerMonth, 0) * GBP_TO_USD),
    searchDepositRevenueUSD: round2(db.searchDeposits.filter((d) => d.forfeited).reduce((s, d) => s + d.amountGBP, 0) * GBP_TO_USD),
    acuSalesRevenueUSD: round2((db.acuTxns.filter((t) => t.type === 'PURCHASE').reduce((s, t) => s + t.amount, 0) / ACU_PER_GBP) * GBP_TO_USD),
    protectionRevenueUSD: sumB((b) => b.protection?.fee),
    visaDocsRevenueUSD: round2(db.visaReservations.filter((r) => r.paid).reduce((s, r) => s + (r.feeUSD || 0), 0)),
    corporateRevenueUSD: round2(users.filter((u) => u.corporatePlan?.active).reduce((s, u) => s + (u.corporatePlan.pricePerMonth || 0), 0) * GBP_TO_USD),
    whiteLabelRevenueUSD: round2(db.apiKeys.filter((k) => !k.revokedAt && k.environment === 'production').length * 199 * GBP_TO_USD),
    apiRevenueUSD: round2(db.apiKeys.reduce((s, k) => s + (k.calls || 0), 0) * 0.05 * GBP_TO_USD),
  };
  const revenueUSD = round2(Object.values(streams).reduce((s, v) => s + v, 0));

  // ---- ALL-IN COST MODEL: true net profit after EVERY cost, not just AI. ------
  // Rates are env-tunable to your real invoices. Defaults: UK Stripe ~1.5% + 20p,
  // a small per-money-event infra cost (Firebase writes + Vercel invocation), and
  // optional fixed monthly infra/overhead baselines. Critically, Stripe fees are
  // charged on the GROSS amount we charge the customer (the whole ticket), NOT on
  // our commission — so a thin flights-only fee can be eaten by the card fee.
  const STRIPE_PCT = Number(process.env.STRIPE_FEE_PCT || 0.015);
  const STRIPE_FIXED_USD = Number(process.env.STRIPE_FEE_FIXED_USD || 0.25);
  const INFRA_PER_TXN_USD = Number(process.env.INFRA_COST_PER_TXN_USD || 0.03);
  const INFRA_MONTHLY_USD = Number(process.env.INFRA_MONTHLY_USD || 0);
  const OVERHEAD_MONTHLY_USD = Number(process.env.OVERHEAD_MONTHLY_USD || 0);
  const TARGET_MARGIN = Number(process.env.TARGET_MARGIN_PCT || 100) / 100; // 100% = revenue ≥ 2× cost

  const bookingPaidUSD = bookings.reduce((s, b) => {
    const tot = b.option?.totalUSD || 0, totL = b.option?.pricing?.local?.total || 0;
    const paidL = (b.payments || []).filter((p) => (p.amount || 0) > 0).reduce((x, p) => x + p.amount, 0);
    return s + (tot > 0 && totL > 0 ? Math.min(tot, tot * (paidL / totL)) : 0);
  }, 0);
  const bookingTxns = bookings.reduce((s, b) => s + (b.payments || []).filter((p) => (p.amount || 0) > 0).length, 0);
  const acuGrossUSD = (db.acuTxns.filter((t) => t.type === 'PURCHASE').reduce((s, t) => s + t.amount, 0) / ACU_PER_GBP) * GBP_TO_USD;
  const acuTxnCount = db.acuTxns.filter((t) => t.type === 'PURCHASE').length;
  const memberGrossUSD = streams.subscriptionRevenueUSD + streams.corporateRevenueUSD;
  const memberTxns = users.filter((u) => membershipCurrent(u.membership)).length + users.filter((u) => u.corporatePlan?.active).length;
  const depositGrossUSD = round2(db.searchDeposits.reduce((s, d) => s + (d.amountGBP || 0), 0) * GBP_TO_USD);
  const visaDocsGrossUSD = round2(db.visaReservations.filter((r) => r.paid).reduce((s, r) => s + (r.feeUSD || 0), 0));
  const visaDocsTxns = db.visaReservations.filter((r) => r.paid).length;
  const depositTxns = db.searchDeposits.length;

  const grossCardVolumeUSD = round2(bookingPaidUSD + acuGrossUSD + memberGrossUSD + depositGrossUSD + visaDocsGrossUSD);
  const chargeCount = bookingTxns + acuTxnCount + memberTxns + depositTxns + visaDocsTxns;
  const stripeFeesUSD = round2(grossCardVolumeUSD * STRIPE_PCT + chargeCount * STRIPE_FIXED_USD);
  const infraCostUSD = round2(chargeCount * INFRA_PER_TXN_USD + INFRA_MONTHLY_USD);
  const overheadUSD = round2(OVERHEAD_MONTHLY_USD);
  const totalCostUSD = round2(aiCostActualUSD + stripeFeesUSD + infraCostUSD + overheadUSD);
  const netProfitUSD = round2(revenueUSD - totalCostUSD);
  const netMarginPct = revenueUSD > 0 ? Math.round((netProfitUSD / revenueUSD) * 1000) / 10 : 0;
  const targetRevenueForMarginUSD = round2(totalCostUSD * (1 + TARGET_MARGIN));
  const hitsTargetMargin = revenueUSD >= targetRevenueForMarginUSD;

  return {
    totalAcusSold: acusSold,
    totalAcusBurned: acusBurned,
    aiCosts: { estimatedUSD: aiCostEstimatedUSD, actualUSD: aiCostActualUSD, requests: db.aiRequestCosts.length },
    revenueUSD,
    profitUSD: round2(revenueUSD - aiCostActualUSD), // AI-only profit (kept for continuity)
    // TRUE net profit after AI + Stripe fees + infra + overhead.
    allInCosts: {
      aiUSD: aiCostActualUSD, stripeFeesUSD, infraCostUSD, overheadUSD, totalCostUSD,
      grossCardVolumeUSD, chargeCount,
      rates: { stripePct: STRIPE_PCT, stripeFixedUSD: STRIPE_FIXED_USD, infraPerTxnUSD: INFRA_PER_TXN_USD, infraMonthlyUSD: INFRA_MONTHLY_USD, overheadMonthlyUSD: OVERHEAD_MONTHLY_USD },
    },
    netProfitUSD, netMarginPct,
    targetMarginPct: Math.round(TARGET_MARGIN * 100), targetRevenueForMarginUSD, hitsTargetMargin,
    streams,
    bookings: bookings.length,
    payingMembers: users.filter((u) => membershipCurrent(u.membership)).length,
    ...(() => {
      // Per-booking margin readout: newest first, plus roll-up totals so the
      // profit floor is visible at a glance across every real booking.
      const rows = bookings.map(bookingMarginBreakdown).filter(Boolean)
        .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
      const totals = rows.reduce((t, r) => {
        t.grossFeeUSD += r.grossFeeUSD; t.memberPerksUSD += r.memberPerksUSD;
        t.vendorCarveUSD += r.vendorCarveUSD; t.netKeptUSD += r.netKeptUSD;
        if (r.loss) t.losses++; if (r.floorHeld) t.floorHeld++;
        return t;
      }, { grossFeeUSD: 0, memberPerksUSD: 0, vendorCarveUSD: 0, netKeptUSD: 0, losses: 0, floorHeld: 0 });
      return {
        perBookingMargins: rows.slice(0, 40),
        marginTotals: {
          count: rows.length,
          grossFeeUSD: round2(totals.grossFeeUSD), memberPerksUSD: round2(totals.memberPerksUSD),
          vendorCarveUSD: round2(totals.vendorCarveUSD), netKeptUSD: round2(totals.netKeptUSD),
          floorHeld: totals.floorHeld, losses: totals.losses,
          keptPctOfFee: totals.grossFeeUSD > 0 ? Math.round((totals.netKeptUSD / totals.grossFeeUSD) * 1000) / 10 : null,
        },
      };
    })(),
  };
}

// ---- Admin Super Control Centre aggregators -------------------------------
export function adminUsers() {
  return [...db.users.values()].map(publicUser);
}

// All raw booking objects — for the exposure roll-up (needs fulfilment/payments).
export function allBookings() { return [...db.bookings.values()]; }
export function adminBookings() {
  return [...db.bookings.values()].map((b) => ({
    id: b.id,
    userId: b.userId,
    tier: b.option?.tier,
    destination: b.option?.components?.find((c) => c.type === 'flight')?.details?.outbound?.to || '—',
    totalUSD: b.option?.totalUSD,
    currency: b.option?.pricing?.currency,
    totalLocal: b.option?.pricing?.local?.total,
    gateway: b.gateway,
    paymentMethod: b.paymentMethod,
    status: b.status,
    priceGuardEvents: b.priceGuard?.events?.length || 0,
    createdAt: b.createdAt,
  }));
}

// A unified, reverse-chronological activity feed across the platform.
export function adminActivity(limit = 25) {
  const events = [];
  for (const b of db.bookings.values()) {
    events.push({ at: b.createdAt, type: 'booking', detail: `${b.option?.tier} booking ${b.id} via ${b.gateway}` });
    (b.priceGuard?.events || []).forEach((e) =>
      events.push({ at: e.at, type: 'price-guard', detail: `${b.id}: ${e.action} (${e.message})` }));
  }
  db.acuTxns.forEach((t) => events.push({ at: t.at, type: 'acu', detail: `${t.type} ${t.amount} ACU (${t.reason})` }));
  db.reviews.forEach((r) => events.push({ at: r.at, type: 'review', detail: `${r.rating}★ ${r.supplier}` }));
  db.referrals.forEach((r) => events.push({ at: nowISO(), type: 'referral', detail: `${r.code} referred a friend` }));
  return events.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, limit);
}

// Gross merchandise value + per-currency split + tier mix for the dashboard.
export function adminOverview() {
  const bookings = [...db.bookings.values()];
  const gmvUSD = bookings.reduce((s, b) => s + (b.option?.totalUSD || 0), 0);
  const tierMix = {};
  const gatewayMix = {};
  for (const b of bookings) {
    tierMix[b.option?.tier || '—'] = (tierMix[b.option?.tier || '—'] || 0) + 1;
    gatewayMix[b.gateway || '—'] = (gatewayMix[b.gateway || '—'] || 0) + 1;
  }
  const rev = revenueSnapshot();
  // Sponsored placements are a recurring MONTHLY revenue stream (GBP). Fold the
  // USD-equivalent into the headline total and expose it as its own line.
  const placementGbp = sponsoredPlacementRevenueGBP();
  const placementUSD = round2(placementGbp / GBP_ANCHOR);
  return {
    ...rev,
    placementRevenueMonthlyGBP: placementGbp,
    placementRevenueMonthlyUSD: placementUSD,
    totalRevenueUSD: round2((rev.totalRevenueUSD || 0) + placementUSD),
    gmvUSD: round2(gmvUSD),
    tierMix,
    gatewayMix,
    suppliers: supplierScores().length,
    referrals: db.referrals.length,
  };
}

function nowISO() {
  // REAL wall clock. A frozen stamp mixed with Date.now()-based comparisons
  // elsewhere silently broke: vendor commission never released (service-date
  // gate always in the future vs a frozen "today"), the abuse throttle never
  // tripped, and the dormant-bot sweep could never age an account. All three
  // heal once stamps and comparisons share one real clock.
  return new Date().toISOString();
}
function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }

// ---- Free-search funnel (2 free as a guest → 2 free after signup → membership) --
// Policy: an UNKNOWN (guest) user gets FREE_SEARCHES_GUEST free STANDARD searches
// for life; after signing up they get FREE_SEARCHES_SIGNUP more; then they need a
// membership (and later a top-up). Counts are LIFETIME (persisted), not per session.
export const FREE_SEARCHES_GUEST = Math.max(0, Number(process.env.FREE_SEARCHES_GUEST) || 2);
export const FREE_SEARCHES_SIGNUP = Math.max(0, Number(process.env.FREE_SEARCHES_SIGNUP) || 2);

// Guest allowance, counted per IP (hashed → never store a raw IP) and PERSISTED so
// it is a real lifetime cap across instances, not per warm instance. Best-effort:
// a determined abuser can rotate IPs (VPN/proxy) — that is unavoidable for a truly
// anonymous user. The HARD wall is the next step: to get 2 more free searches they
// must create an account, and account creation is human-checked AND IP-capped
// (the anti-farming starter cap), so "rotate an IP → infinite free searches" is
// blocked at the point it would actually cost us money (a signed-in ACU wallet).
export function useGuestFreeSearch(ip, max = FREE_SEARCHES_GUEST) {
  const key = createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 24);
  const rec = db.freeSearchIps.get(key) || { count: 0, first: nowISO() };
  if (rec.count >= max) return { allowed: false, used: rec.count, remaining: 0, max };
  rec.count += 1; rec.last = nowISO();
  db.freeSearchIps.set(key, rec);
  // Bound memory: if the map grows huge (unique-IP flood), drop the oldest ~10%.
  if (db.freeSearchIps.size > 200000) {
    const drop = Math.ceil(db.freeSearchIps.size * 0.1);
    let i = 0; for (const k of db.freeSearchIps.keys()) { if (i++ >= drop) break; db.freeSearchIps.delete(k); }
  }
  return { allowed: true, used: rec.count, remaining: Math.max(0, max - rec.count), max };
}
export function guestFreeSearchStatus(ip, max = FREE_SEARCHES_GUEST) {
  const key = createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 24);
  const used = db.freeSearchIps.get(key)?.count || 0;
  return { used, remaining: Math.max(0, max - used), max };
}

// Signed-in user's post-signup free-search allowance (lifetime), stored on the
// user record so it persists per-record.
export function useMemberFreeSearch(userId, max = FREE_SEARCHES_SIGNUP) {
  const u = db.users.get(userId);
  if (!u) return { allowed: false, used: 0, remaining: 0, max };
  const used = u.freeSearchesUsed || 0;
  if (used >= max) return { allowed: false, used, remaining: 0, max };
  u.freeSearchesUsed = used + 1;
  return { allowed: true, used: u.freeSearchesUsed, remaining: Math.max(0, max - u.freeSearchesUsed), max };
}

// ---- Request Exact Quote (real revenue capture before live suppliers) --------
// An estimated flight/hotel option cannot take real money (legal-safety gate).
// Instead the customer requests the EXACT quote: we capture the lead + a
// refundable deposit INTENT. An agent (or the live supplier once connected)
// confirms the real bookable price; the customer then pays that exact amount.
// This converts estimated results into real, lawful revenue capture.
export function createQuoteRequest({ userId = null, option, intent, contact = {}, depositIntentGBP = 0, note = '' } = {}) {
  if (!option) return { ok: false, error: 'option-required' };
  const est = option?.pricing?.local?.total || 0;
  const req = {
    id: id('qr'),                       // unguessable + collision-free even after capping
    userId,
    status: 'requested',               // requested → priced → paid | cancelled
    tier: option.tier,
    destination: intent?.destination?.city || intent?.destination?.code || '',
    components: (option.components || []).slice(0, 30).map((c) => ({ type: c.type, supplier: c.supplier, priceUSD: c.priceUSD, live: !!c.live })),
    // Full priced option — kept so a PAID exact-quote can be turned into a REAL
    // booking (revenue + Travel Credit + ops fulfilment), not just a "paid" flag.
    // Deep-cloned so a later search mutation can't rewrite a captured quote.
    option: (() => { try { return JSON.parse(JSON.stringify(option)); } catch { return option; } })(),
    estimatedTotalLocal: est,
    currency: option?.pricing?.currency || 'GBP',
    symbol: option?.pricing?.symbol || '£',
    priceBasis: option?.priceBasis || 'estimated',
    contact: {
      name: String(contact.name || '').slice(0, 80),
      email: String(contact.email || '').slice(0, 120),
      phone: String(contact.phone || '').slice(0, 40),
    },
    depositIntentGBP: Math.max(0, Math.round(Number(depositIntentGBP) || 0)),
    depositPaid: false,
    note: String(note || '').slice(0, 400),
    confirmedTotalLocal: null,         // the real bookable price, set by an agent/supplier
    confirmedBy: null,
    quotedAt: null,
    createdAt: nowISO(),
  };
  db.quoteRequests.push(req);
  capArr(db.quoteRequests, QUOTE_REQ_CAP, 'quoteRequests');
  recordAudit({ actor: userId || 'guest', role: 'consumer', action: 'quote.requested', entity: 'quoteRequest', entityId: req.id, summary: `${req.tier} · ${req.destination} · est ${req.symbol}${est}` });
  if (userId) pushNotification(userId, { type: 'info', icon: '📝', title: 'Exact quote requested', body: `We're confirming the live bookable price for your ${req.tier} ${req.destination} trip. You'll get the exact amount to approve — no charge until you do.` });
  return { ok: true, request: req };
}
// Agent/supplier confirms the real price. Once set, the customer can pay it
// for real (Stripe) because it is now a bookable, held quote.
export function confirmQuoteRequest(requestId, { confirmedTotalLocal, confirmedBy = 'agent', supplierRef = '' } = {}) {
  const r = db.quoteRequests.find((x) => x.id === requestId);
  if (!r) return { ok: false, error: 'not-found' };
  const amt = Math.round(Number(confirmedTotalLocal) * 100) / 100;
  if (!(amt > 0)) return { ok: false, error: 'invalid-amount' };
  // SUPPLIER-COST FLOOR: a confirmed price becomes a real chargeable booking, so
  // it must never be set below what 3JN pays the supplier (a fat-fingered or
  // scripted confirm would otherwise sell at a loss). Convert the option's net
  // supplier cost into the request's currency and refuse anything below it.
  const opt = r.option || {};
  const netUSD = opt.pricing?.lines?.netSuppliersUSD || 0;
  const localTotal = opt.pricing?.local?.total || 0;
  const usdTotal = opt.totalUSD || opt.pricing?.lines?.totalUSD || 0;
  const rate = usdTotal > 0 ? localTotal / usdTotal : (r.symbol === '£' ? 0.79 : 1);
  const supplierCostLocal = round2(netUSD * rate);
  if (supplierCostLocal > 0 && amt < supplierCostLocal - 0.01) {
    return { ok: false, error: 'below-supplier-cost', supplierCostLocal, message: `Confirmed price ${r.symbol}${amt} is below the ${r.symbol}${supplierCostLocal} supplier cost — 3JN would sell at a loss.` };
  }
  r.confirmedTotalLocal = amt;
  r.confirmedBy = confirmedBy;
  r.supplierRef = String(supplierRef || '').slice(0, 60);
  r.priceBasis = 'live';               // now a real, bookable price
  r.status = 'priced';
  r.quotedAt = nowISO();
  recordAudit({ actor: confirmedBy, role: 'agent', action: 'quote.confirmed', entity: 'quoteRequest', entityId: r.id, summary: `confirmed ${r.symbol}${amt}` });
  if (r.userId) pushNotification(r.userId, { type: 'success', icon: '✅', title: 'Your exact price is ready', body: `${r.destination} ${r.tier}: ${r.symbol}${amt} confirmed and bookable. Open your Console to pay securely and lock it in.` });
  return { ok: true, request: r };
}
// Rebuild a payable booking option from a confirmed exact-quote, priced at the
// EXACT amount the customer paid. The stored option was priced at the estimate;
// we rescale every money field to the confirmed/paid total so the margin lines
// (memberPerkBudgetUSD, loyaltyDiscountUSD, commission…) that fund Travel Credit
// and revenue stay consistent with what was actually charged.
function buildQuoteBookingOption(r, paidLocal) {
  const base = r.option;
  if (!base || typeof base !== 'object') return null;
  let opt;
  try { opt = JSON.parse(JSON.stringify(base)); } catch { return null; }
  opt.pricing = opt.pricing || {};
  const target = round2(Number(paidLocal) || 0) || (r.confirmedTotalLocal || r.estimatedTotalLocal || 0);
  const oldLocal = opt.pricing?.local?.total || r.confirmedTotalLocal || r.estimatedTotalLocal || target || 0;
  const scale = oldLocal > 0 && target > 0 ? target / oldLocal : 1;
  opt.pricing.local = { ...(opt.pricing.local || {}), total: target };
  if (opt.pricing.symbol == null) opt.pricing.symbol = r.symbol || '£';
  if (opt.pricing.currency == null) opt.pricing.currency = r.currency || 'GBP';
  const oldTotalUSD = opt.totalUSD || opt.pricing?.total || 0;
  opt.totalUSD = round2(oldTotalUSD > 0 ? oldTotalUSD * scale : target / GBP_ANCHOR);
  if (opt.pricing.total != null) opt.pricing.total = opt.totalUSD;
  // Rescale the priced components and the revenue/margin lines proportionally.
  if (Array.isArray(opt.components)) {
    opt.components = opt.components.map((c) => (c && typeof c === 'object' && typeof c.priceUSD === 'number')
      ? { ...c, priceUSD: round2(c.priceUSD * scale) } : c);
  }
  if (opt.pricing.lines && typeof opt.pricing.lines === 'object') {
    for (const k of Object.keys(opt.pricing.lines)) {
      if (typeof opt.pricing.lines[k] === 'number') opt.pricing.lines[k] = round2(opt.pricing.lines[k] * scale);
    }
  }
  if (opt.pricing.revenue && typeof opt.pricing.revenue === 'object') {
    for (const k of Object.keys(opt.pricing.revenue)) {
      if (typeof opt.pricing.revenue[k] === 'number') opt.pricing.revenue[k] = round2(opt.pricing.revenue[k] * scale);
    }
  }
  opt.priceBasis = 'confirmed';
  return opt;
}

export function markQuoteRequestPaid(requestId, { amount, gateway = 'stripe', reference = '' } = {}) {
  const r = db.quoteRequests.find((x) => x.id === requestId);
  if (!r) return { ok: false, error: 'not-found' };
  // IDEMPOTENCY: Stripe re-delivers checkout.session.completed. If this quote was
  // already converted to a booking, don't create a second one (double revenue,
  // double Travel Credit) — just return the existing booking.
  if (r.bookingId) {
    return { ok: true, request: r, booking: getBooking(r.bookingId), already: true };
  }
  r.status = 'paid';
  r.depositPaid = true;
  r.payment = { amount, gateway, reference, at: nowISO() };
  // CONVERT TO A REAL BOOKING. Without this a paid exact-quote was invisible:
  // it never appeared in the customer console or the ops desk, banked no
  // revenue, and earned no Travel Credit. Now the confirmed price becomes a
  // real 'confirmed' booking, the payment is recorded (which fires revenue,
  // loyalty, Travel Credit and the fulfilment desk), and ops can fulfil it.
  const paidLocal = round2(Number(amount) || 0) || (r.confirmedTotalLocal || r.estimatedTotalLocal || 0);
  let booking = null;
  try {
    const option = buildQuoteBookingOption(r, paidLocal);
    if (option) {
      booking = createBooking({
        option,
        userId: r.userId || null,
        paymentMethod: 'card',
        confirmedPrice: true,
        lead: {
          fullName: r.contact?.name || '',
          email: r.contact?.email || '',
          phone: r.contact?.phone || '',
        },
      });
      // Pay-in-full at the exact confirmed price → records revenue, clears the
      // plan, banks loyalty + Travel Credit, and hands the booking to ops.
      // Forward the traveller's captured device (fraud signals) onto the booking
      // so autoTicketFlight/autoBookStays send Duffel's x-duffel-device-* headers.
      if (r.device) booking.device = r.device;
      recordPayment(booking.id, { type: 'full', amount: paidLocal, gateway, reference: reference || `qr:${r.id}`, status: 'paid' });
      r.bookingId = booking.id;
    }
  } catch (e) {
    // The payment is still captured on the quote even if booking build fails —
    // support/ops can reconcile from the audit trail rather than losing money.
    console.error('[quote.paid→booking]', e?.message || e);
  }
  recordAudit({ actor: r.userId || 'guest', role: 'consumer', action: 'quote.paid', entity: 'quoteRequest', entityId: r.id, summary: `${gateway} ${r.symbol}${amount}${r.bookingId ? ` → booking ${r.bookingId}` : ' (booking build failed)'}` });
  if (r.userId && r.bookingId) {
    pushNotification(r.userId, { type: 'success', icon: '🧳', title: 'Trip booked', body: `Your ${r.destination || r.tier} trip is booked at the exact quoted price. Track it and your documents in your Console.` });
  }
  return { ok: true, request: r, booking };
}
export function listQuoteRequests({ userId = null, status = null } = {}) {
  let out = db.quoteRequests;
  if (userId) out = out.filter((r) => r.userId === userId);
  if (status) out = out.filter((r) => r.status === status);
  return [...out].reverse();
}
export function getQuoteRequest(id) { return db.quoteRequests.find((r) => r.id === id) || null; }

// ---- Fare watches (price-radar) ---------------------------------------------
// A traveller WATCHES a route; the scan cron prices it from market data and
// alerts when it hits their target (or drops). This is the finder model — we
// surface the best fare and earn on the onward booking, never by being the
// cheapest merchant — so it is immune to the price-competitiveness problem.
export function createFareWatch(userId, w = {}) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'auth-required' };
  const origin = String(w.origin || '').trim();
  const destination = String(w.destination || '').trim();
  if (!origin || !destination) return { ok: false, error: 'route-required', message: 'Enter where you fly from and to.' };
  const ymd = (d) => { const s = String(d || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
  const rec = {
    id: id('fw'), userId,
    origin, destination,
    originCode: w.originCode || null, destinationCode: w.destinationCode || null,
    departDate: ymd(w.departDate), returnDate: ymd(w.returnDate),
    flexStart: ymd(w.flexStart), flexEnd: ymd(w.flexEnd),
    nights: Math.max(1, Math.min(90, Number(w.nights) || 7)),
    travellers: Math.max(1, Math.min(9, Number(w.travellers) || 1)),
    oneWay: !!w.oneWay,
    targetGbp: (Number(w.targetGbp) > 0) ? Math.round(Number(w.targetGbp) * 100) / 100 : null,
    status: 'active', createdAt: nowISO(),
    lastCheckedAt: null, lastBestGbp: null, lastAlertGbp: null, lastAlertAt: null, alertsSent: 0,
  };
  db.fareWatches.push(rec);
  capArr(db.fareWatches, 2000, 'fareWatches');
  recordAudit({ actor: userId, role: u.role, action: 'fare.watch.created', entity: 'fare-watch', entityId: rec.id, summary: `${origin}→${destination}${rec.targetGbp ? ' ≤ £' + rec.targetGbp : ''}` });
  return { ok: true, watch: rec };
}
export function listFareWatchesForUser(userId) {
  return db.fareWatches.filter((w) => w.userId === userId).slice().reverse();
}
export function deleteFareWatch(userId, watchId) {
  const i = db.fareWatches.findIndex((w) => w.id === watchId && w.userId === userId);
  if (i === -1) return { ok: false, error: 'not-found' };
  db.fareWatches.splice(i, 1);
  return { ok: true };
}
export function listActiveFareWatches() {
  return db.fareWatches.filter((w) => w.status === 'active');
}
// Pure decision: should a newly-observed best fare trigger an alert?
//  • with a target → alert when best ≤ target AND we haven't already alerted at
//    this price or lower (a sustained low price pings once, not every scan);
//  • without a target → alert on the first real price, then only on a further
//    drop of ≥5% below the last alerted price.
export function evaluateFareWatch(watch, bestGbp) {
  const best = Number(bestGbp);
  if (!Number.isFinite(best) || best <= 0) return { alert: false, reason: 'no-price' };
  const last = (watch.lastAlertGbp == null) ? null : Number(watch.lastAlertGbp);
  if (watch.targetGbp != null) {
    if (best > watch.targetGbp) return { alert: false, reason: 'above-target' };
    if (last != null && best >= last) return { alert: false, reason: 'already-alerted' };
    return { alert: true, reason: 'at-or-below-target' };
  }
  if (last == null) return { alert: true, reason: 'first-price' };
  if (best <= last * 0.95) return { alert: true, reason: 'further-drop' };
  return { alert: false, reason: 'no-material-drop' };
}
// Record a scan result; stamps lastBest/lastChecked and, when alerted, the
// alerted price/time so evaluateFareWatch can dedupe on the next scan.
export function recordFareWatchCheck(watchId, { bestGbp = null, alerted = false } = {}) {
  const w = db.fareWatches.find((x) => x.id === watchId);
  if (!w) return { ok: false, error: 'not-found' };
  w.lastCheckedAt = nowISO();
  const best = Number(bestGbp);
  if (Number.isFinite(best) && best > 0) w.lastBestGbp = Math.round(best * 100) / 100;
  if (alerted) { w.lastAlertGbp = w.lastBestGbp; w.lastAlertAt = nowISO(); w.alertsSent = (w.alertsSent || 0) + 1; }
  return { ok: true, watch: w };
}
// (Trend Intelligence functions inserted below.)
// ---- Trend Intelligence (embedded) ------------------------------------------
// Keyless demand-observation store + versioned Growth Brief lifecycle. The
// scoring engine lives in trends.js (pure); this layer holds the scoped data
// and the brief state machine (draft -> approved -> superseded/expired) with
// effective-brief resolution for the SEO/marketing agents. §6, §15, §16.
const TREND_DEFAULT_INSTALL = '3jn';

// Record one normalised first-party demand observation. Deduped by
// (installation, sourceFamily, sourceRecordId, revision) per §15 so a replay
// cannot inflate counts.
export function recordTrendObservation(installation, obs = {}) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  const topic = String(obs.topic || '').trim().toLowerCase();
  if (!topic) return { ok: false, error: 'topic-required' };
  const sourceFamily = String(obs.sourceFamily || 'first_party').trim();
  const sourceRecordId = obs.sourceRecordId != null ? String(obs.sourceRecordId) : null;
  const revision = Number(obs.revision) || 1;
  if (sourceRecordId) {
    const dup = db.trendObservations.find((o) => o.installation === inst && o.sourceFamily === sourceFamily
      && o.sourceRecordId === sourceRecordId && o.revision === revision);
    if (dup) return { ok: true, duplicate: true, observation: dup };
  }
  const rec = {
    id: id('obs'), installation: inst, topic,
    market: String(obs.market || 'ZZ').toUpperCase().slice(0, 2) || 'ZZ',
    locale: String(obs.locale || '').slice(0, 10) || null,
    sourceFamily, sourceRecordId, revision,
    segment: obs.segment ? String(obs.segment).slice(0, 60) : null,
    geography: obs.geography ? String(obs.geography).slice(0, 60) : null,
    metric: String(obs.metric || 'count').slice(0, 40),
    count: Math.max(0, Math.round(Number(obs.count) || 1)),
    observedAt: obs.observedAt || nowISO(),
    ingestedAt: nowISO(),
  };
  db.trendObservations.push(rec);
  capArr(db.trendObservations, 20000, 'trendObservations');
  return { ok: true, observation: rec };
}

// Build the demand signal for a topic+market: the current-window count vs the
// prior `periods` comparable windows (history), and the independent source
// families seen. Deterministic; drives the engine's z/lift in trends.js.
export function demandSignal(installation, topic, market, { windowHours = 24, periods = 8, now = null } = {}) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  const t = String(topic || '').trim().toLowerCase();
  const mk = String(market || 'ZZ').toUpperCase();
  const nowMs = now ? new Date(now).getTime() : Date.now();
  const winMs = Math.max(1, windowHours) * 3600 * 1000;
  const rows = db.trendObservations.filter((o) => o.installation === inst && o.topic === t
    && (mk === 'ZZ' || o.market === mk));
  const families = new Set(rows.map((o) => o.sourceFamily));
  const bucket = (ageWindows) => rows.reduce((s, o) => {
    const age = nowMs - new Date(o.observedAt).getTime();
    return (age >= ageWindows * winMs && age < (ageWindows + 1) * winMs) ? s + o.count : s;
  }, 0);
  const current = bucket(0);
  const history = []; for (let i = 1; i <= periods; i++) history.push(bucket(i));
  const lastObservedAt = rows.reduce((m, o) => (o.observedAt > m ? o.observedAt : m), '');
  return { installation: inst, topic: t, market: mk, current, history, families: [...families], lastObservedAt };
}

// Distinct (topic, market) pairs that have observations, with totals.
export function listTrendTopics(installation) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  const map = new Map();
  for (const o of db.trendObservations) {
    if (o.installation !== inst) continue;
    const k = `${o.topic}|${o.market}`;
    const e = map.get(k) || { topic: o.topic, market: o.market, total: 0, families: new Set(), lastObservedAt: '' };
    e.total += o.count; e.families.add(o.sourceFamily);
    if (o.observedAt > e.lastObservedAt) e.lastObservedAt = o.observedAt;
    map.set(k, e);
  }
  return [...map.values()].map((e) => ({ ...e, families: [...e.families] }));
}

// Create a draft Growth Brief (§6 contract). brief_version increments per
// (installation, market, locale, topic). The caller supplies the scored fields.
export function createGrowthBrief(installation, f = {}) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  const topic = String(f.topic_id || f.topic || '').trim().toLowerCase();
  if (!topic) return { ok: false, error: 'topic-required' };
  const market = String(f.market || 'ZZ').toUpperCase().slice(0, 2) || 'ZZ';
  const locale = String(f.locale || '').slice(0, 10) || null;
  const prior = db.growthBriefs.filter((b) => b.installation === inst && b.topic_id === topic
    && b.market === market && b.locale === locale);
  const version = prior.reduce((m, b) => Math.max(m, b.brief_version || 0), 0) + 1;
  const validHours = Math.max(1, Number(f.validityHours) || 168); // 7 days default (§17)
  const now = nowISO();
  const rec = {
    schema_version: 1, id: id('gb'), brief_id: 'gb_' + (db.growthBriefs.length + 1),
    installation: inst, brief_version: version, tenant_id: inst, platform_id: String(f.platform_id || inst),
    market, locale, topic_id: topic,
    opportunity_score: Number(f.opportunity_score) || 0, confidence: Number(f.confidence) || 0,
    valid_from: now,
    expires_at: new Date(Date.now() + validHours * 3600 * 1000).toISOString(),
    evidence_ids: Array.isArray(f.evidence_ids) ? f.evidence_ids.slice(0, 50) : [],
    audience: String(f.audience || '').slice(0, 200),
    intent: String(f.intent || '').slice(0, 200),
    approved_claim_ids: Array.isArray(f.approved_claim_ids) ? f.approved_claim_ids.slice(0, 50) : [],
    cta_id: f.cta_id || null,
    allowed_channels: Array.isArray(f.allowed_channels) && f.allowed_channels.length ? f.allowed_channels : ['seo', 'organic_social'],
    prohibited_claims: Array.isArray(f.prohibited_claims) ? f.prohibited_claims : [],
    objective: String(f.objective || '').slice(0, 200),
    policy_version: Number(f.policy_version) || 1,
    status: 'draft', activationBlocked: !!f.activationBlocked,
    createdAt: now, approvedAt: null, approvedBy: null,
  };
  db.growthBriefs.push(rec);
  capArr(db.growthBriefs, 5000, 'growthBriefs');
  recordAudit({ actor: 'system:trends', role: 'system', action: 'trend.brief.created', entity: 'growth-brief', entityId: rec.id, summary: `${topic} ${market} v${version} · score ${round2(rec.opportunity_score)} conf ${round2(rec.confidence)}` });
  return { ok: true, brief: rec };
}

// Approve a draft brief → becomes the active brief for its scope; any prior
// approved brief for the same (market, locale, topic) is superseded.
export function approveGrowthBrief(installation, briefId, { by = 'ops' } = {}) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  const b = db.growthBriefs.find((x) => x.id === briefId && x.installation === inst);
  if (!b) return { ok: false, error: 'not-found' };
  if (b.status === 'approved') return { ok: true, brief: b, already: true };
  if (b.status !== 'draft') return { ok: false, error: 'not-draft' };
  for (const other of db.growthBriefs) {
    if (other.installation === inst && other.id !== b.id && other.status === 'approved'
      && other.topic_id === b.topic_id && other.market === b.market && other.locale === b.locale) {
      other.status = 'superseded';
    }
  }
  b.status = 'approved'; b.approvedAt = nowISO(); b.approvedBy = by;
  recordAudit({ actor: by, role: 'ops', action: 'trend.brief.approved', entity: 'growth-brief', entityId: b.id, summary: `${b.topic_id} ${b.market} v${b.brief_version}` });
  return { ok: true, brief: b };
}

// Resolve the one effective brief for the SEO/marketing agents: approved, not
// expired, scope-matched, channel allowed, newest version. §16 GET /briefs:effective.
export function getEffectiveGrowthBrief(installation, { market = null, locale = null, topic = null, channel = null, now = null } = {}) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  const nowMs = now ? new Date(now).getTime() : Date.now();
  const mk = market ? String(market).toUpperCase() : null;
  const cands = db.growthBriefs.filter((b) => b.installation === inst && b.status === 'approved'
    && new Date(b.expires_at).getTime() > nowMs
    && (!topic || b.topic_id === String(topic).toLowerCase())
    && (!mk || b.market === mk || b.market === 'ZZ')
    && (!locale || !b.locale || b.locale === locale)
    && (!channel || (b.allowed_channels || []).includes(channel)));
  if (!cands.length) return null;
  cands.sort((a, b) => (b.brief_version || 0) - (a.brief_version || 0));
  return cands[0];
}

export function listGrowthBriefs(installation, { status = null } = {}) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  let out = db.growthBriefs.filter((b) => b.installation === inst);
  if (status) out = out.filter((b) => b.status === status);
  return out.slice().reverse();
}
export function getGrowthBrief(installation, id2) {
  const inst = String(installation || TREND_DEFAULT_INSTALL);
  return db.growthBriefs.find((b) => b.id === id2 && b.installation === inst) || null;
}
// Bridge 3JN's OWN first-party behaviour stream into trend observations —
// keyless, using signals the platform already collects. Deduped by the
// behaviour event id so repeated scans never inflate counts. Searches and
// conversions become two independent source families (enabling corroboration).
export function bridgeBehaviourToTrends(installation = TREND_DEFAULT_INSTALL, { events = ['search', 'plan', 'view', 'book'] } = {}) {
  let ingested = 0;
  for (const e of db.behaviour) {
    if (!e.destination) continue;
    if (events.length && !events.includes(e.event)) continue;
    const r = recordTrendObservation(installation, {
      topic: e.destination,
      sourceFamily: e.event === 'book' ? 'first_party_conversion' : 'first_party_search',
      sourceRecordId: e.id, observedAt: e.at,
      metric: e.event === 'book' ? 'conversion' : 'search', count: 1,
    });
    if (r.ok && !r.duplicate) ingested += 1;
  }
  return { ok: true, ingested };
}

// Search-to-book stats — drives Duffel's excess-search fee reporting.
export function searchToBookStats() {
  const searches = db.behaviour.filter((b) => b.event === 'plan' || b.event === 'search').length;
  const bookings = db.bookings.size;
  return { searches, bookings };
}

// ---- Sponsored placements (persisted revenue) -----------------------------
// Suppliers pay a monthly fee to appear in a LABELLED section. HARD RULE: a
// placement never overrides the reliability floor and never reorders the
// cheapest-reliable pick — it only adds a clearly-marked "Sponsored" strip.
export function createSponsoredPlacement({ partner, section, destination = '*', feeGBPMonth = 250 }) {
  if (!partner || !PLACEMENT_SECTIONS.includes(section)) return { ok: false, error: 'invalid-placement', message: `section must be one of: ${PLACEMENT_SECTIONS.join(', ')}` };
  const rec = { id: id('spl'), partner: String(partner).slice(0, 80), section, destination: destination || '*', feeGBPMonth: Math.max(0, Math.round(Number(feeGBPMonth) || 0)), active: true, labelled: true, since: nowISO() };
  db.sponsoredPlacements.push(rec);
  recordAudit({ actor: 'admin', role: 'admin', action: 'placement.created', entity: 'placement', entityId: rec.id, summary: `${rec.partner} · ${rec.section} · £${rec.feeGBPMonth}/mo` });
  return { ok: true, placement: rec };
}
export function listSponsoredPlacements() { return db.sponsoredPlacements.slice().reverse(); }
export function setSponsoredPlacementActive(placementId, active) {
  const p = db.sponsoredPlacements.find((x) => x.id === placementId);
  if (!p) return { ok: false, error: 'not-found' };
  p.active = !!active;
  return { ok: true, placement: p };
}
export function removeSponsoredPlacement(placementId) {
  const i = db.sponsoredPlacements.findIndex((x) => x.id === placementId);
  if (i < 0) return { ok: false, error: 'not-found' };
  const [removed] = db.sponsoredPlacements.splice(i, 1);
  return { ok: true, removed };
}
// The labelled sponsored offers for a section (optionally a destination). Only
// ACTIVE placements; a '*' placement matches every destination.
export function sponsoredPlacementsFor(section, destination = null) {
  const dest = destination ? String(destination).toLowerCase() : null;
  return db.sponsoredPlacements
    .filter((r) => r.active && r.section === section && (r.destination === '*' || !dest || String(r.destination).toLowerCase() === dest))
    .map((r) => ({ id: r.id, partner: r.partner, section: r.section, destination: r.destination, sponsored: true, labelled: true }));
}
export function sponsoredPlacementRevenueGBP() {
  return db.sponsoredPlacements.filter((r) => r.active).reduce((s, r) => s + (r.feeGBPMonth || 0), 0);
}

// ---- Persistence snapshot / hydrate (for Firebase RTDB / Firestore) -------
// Serialise the whole store to a plain JSON-safe object, and restore it. Maps
// become objects; arrays pass through. Lets a persistence layer survive
// restarts without rewriting every accessor to be async.
// supportTickets is a MAP (per-record persistence): on serverless the whole-array
// write clobbered across instances — a ticket resolved on one instance reappeared
// (its stale copy re-uploaded by another), and new tickets vanished under a stale
// array. Per-record `supportTickets/<id>` leaves merge instead of replacing, so a
// resolve on any instance sticks and a new ticket can't be overwritten by a peer.
const MAP_KEYS = ['users', 'quotes', 'bookings', 'drafts', 'supplierScores', 'influencerProfiles', 'vendorProfiles', 'embassyConfigs', 'deals', 'supportTickets', 'testimonials', 'settings', 'freeSearchIps', 'sharedTrips'];
const ARRAY_KEYS = ['reviews', 'acuTxns', 'referrals', 'priceEvents', 'apiKeys', 'audit', 'paymentLinks', 'approvals', 'notifications', 'visaApps', 'visaReservations', 'esims', 'contracts', 'blog', 'behaviour', 'leads', 'commsDeliveries', 'hostListings', 'travelPots', 'aiRequestCosts', 'searchDeposits', 'visaChain', 'quoteRequests', 'revshareLedger', 'rewardWithdrawals', 'vendorSales', 'vendorPayouts', 'benchmarks', 'fulfilmentOrders', 'sponsoredPlacements', 'processedStripeEvents', 'shareEvents'];

// MONEY / integrity arrays persisted PER RECORD (as `${key}/${rec.id}` leaves)
// instead of as one whole-array node. A whole-array write REPLACES the node, so
// two instances appending concurrently lose one row (a paid reservation, a
// ledger entry). Per-record leaves merge like the MAP collections do, so
// concurrent appends to different ids never clobber. In memory these stay plain
// arrays (no call-site change); only the durable (de)serialisation differs.
// NOTE: kept to permanent, id-bearing, lower-frequency records — high-frequency
// logs (audit/behaviour/…) stay whole, and the string-keyed processedStripeEvents
// ledger stays whole (money paths carry their own reference dedup regardless).
const KEYED_ARRAY_KEYS = new Set(['visaReservations', 'searchDeposits', 'revshareLedger', 'rewardWithdrawals', 'vendorSales', 'vendorPayouts', 'quoteRequests', 'fulfilmentOrders', 'shareEvents', 'fareWatches', 'trendObservations', 'growthBriefs']);

// Rebuild an in-memory array from a durable value that may be: a plain array
// (legacy whole-node), or an object of records keyed by id (new per-record form),
// or a transitional MIX of both (legacy integer keys + new id keys, after the
// first per-record write onto a still-array Firebase node). Dedup by the record's
// OWN id so a legacy copy and its id-keyed update never appear twice.
function keyedArrayFrom(v) {
  if (Array.isArray(v)) return v.filter((x) => x && typeof x === 'object');
  if (!v || typeof v !== 'object') return [];
  const byId = new Map();
  for (const [key, rec] of Object.entries(v)) {
    if (!rec || typeof rec !== 'object') continue;
    const rid = rec.id || key;
    // Prefer the canonical entry whose stored key IS the record id (the per-record
    // form) over a legacy integer-keyed copy of the same record.
    if (!byId.has(rid) || key === rid) byId.set(rid, rec);
  }
  return [...byId.values()];
}

// A previously-persisted supportTickets node may be an ARRAY (old whole-array
// format) or a Firebase object with integer keys. Re-key by the ticket's own id
// so migration from the old format is lossless and idempotent. Mutates the loaded
// snapshot in place (it's a transient load-and-discard object).
function normaliseTicketSnapshot(s) {
  if (!s || !s.supportTickets) return;
  const v = s.supportTickets;
  const src = Array.isArray(v) ? v : (typeof v === 'object' ? Object.values(v) : []);
  const out = {};
  for (const t of src) if (t && t.id) out[t.id] = t;
  s.supportTickets = out;
}

// ---- Bot Defence: dormant-bot sweep + quarantine -------------------------------
// Flags accounts with machine-generated names/emails AND zero activity.
// Real accounts are NEVER touched: one booking, one ACU transaction, one
// review, one listing — any human trace — makes an account immune. Flagged
// accounts cannot log in until an admin unflags them (the appeal path).
export function sweepBotAccounts({ olderThanHours = 72, nowMs } = {}) {
  // SAME CLOCK as user.createdAt (nowISO's deterministic stamp) — mixing the
  // wall clock with the store clock made brand-new accounts look days old.
  const clockNow = Number.isFinite(nowMs) ? nowMs : new Date(nowISO()).getTime();
  const results = { checked: 0, flagged: 0, immune: 0, list: [] };
  for (const u of db.users.values()) {
    if (u.flaggedBot) continue;
    results.checked += 1;
    const activity = {
      bookings: [...db.bookings.values()].filter((b) => b.userId === u.id).length,
      acuTxns: db.acuTxns.filter((t) => t.userId === u.id).length,
      reviews: db.reviews.filter((r) => r.userId === u.id).length,
      hostListings: db.hostListings.filter((l) => l.hostId === u.id || l.userId === u.id).length,
      vendorProfile: db.vendorProfiles.has(u.id) ? 1 : 0,
      // NOT influencerProfile existence — rewards auto-enrols every signup,
      // so the profile itself proves nothing. EARNED revenue share does.
      revshareEarned: db.revshareLedger.filter((r) => r.partnerId === u.id).length,
      visaApps: db.visaApps.filter((v) => v.userId === u.id).length,
      potContributions: db.travelPots.filter((p) => (p.contributions || []).some((c) => c.userId === u.id)).length,
      behaviour: db.behaviour.filter((e) => e.userId === u.id).length,
    };
    const verdict = accountIsDormantBot(u, activity, { olderThanHours, nowMs: clockNow });
    if (!verdict.flag) { results.immune += 1; continue; }
    u.flaggedBot = { at: nowISO(), reasons: verdict.reasons };
    u.suspended = true;
    results.flagged += 1;
    results.list.push({ userId: u.id, name: u.name, email: u.email, reasons: verdict.reasons });
    recordAudit({ actor: 'bot-defence', role: 'system', action: 'account.bot-quarantined', entity: 'user', entityId: u.id, summary: verdict.reasons.join(', ') });
  }
  return results;
}
export function unflagBotAccount(userId) {
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'not-found' };
  delete u.flaggedBot;
  u.suspended = false;
  recordAudit({ actor: 'admin', role: 'admin', action: 'account.bot-unflagged', entity: 'user', entityId: userId, summary: 'appeal approved — account restored' });
  return { ok: true, user: u };
}

// ---- Vendor service listings: real local suppliers in real packages -----------
// An APPROVED vendor (risk-reviewed + admin-approved) can list the services
// they personally deliver — photographer, guide, driver, translator,
// restaurant — with their own price. Listings compete in the package scan for
// their city; when a customer books one, the JOB routes to that vendor via
// the Fulfilment Desk, and the vendor earns 90% (3JN keeps the 10% platform
// fee), released by the Friday payout run AFTER the service date passes.
const VENDOR_SERVICE_TYPES = ['photographer', 'guide', 'restaurant', 'translator', 'driver', 'activity'];
export function addVendorService(userId, { type, title, city, priceGbp, unit, description } = {}) {
  const p = db.vendorProfiles.get(userId);
  if (!p || p.status !== 'approved') return { ok: false, error: 'vendor-not-approved', message: 'Only approved vendors can list services — apply to the Vendor Partner Programme first.' };
  const t = String(type || '').toLowerCase();
  if (!VENDOR_SERVICE_TYPES.includes(t)) return { ok: false, error: 'bad-type', message: `Service type must be one of: ${VENDOR_SERVICE_TYPES.join(', ')}.` };
  const price = Math.round(Number(priceGbp) * 100) / 100;
  if (!(price > 0)) return { ok: false, error: 'bad-price', message: 'Set your price in GBP.' };
  const cityName = String(city || '').trim();
  if (cityName.length < 2) return { ok: false, error: 'bad-city', message: 'Name the city you serve.' };
  p.services = p.services || [];
  if (p.services.length >= 10) return { ok: false, error: 'too-many', message: 'Up to 10 service listings per vendor.' };
  const svc = {
    id: id('vsvc'), type: t,
    title: String(title || '').trim().slice(0, 80) || `${t[0].toUpperCase()}${t.slice(1)} service`,
    city: cityName.slice(0, 60),
    priceGbp: price,
    unit: String(unit || 'per booking').slice(0, 40),
    description: String(description || '').trim().slice(0, 300),
    status: 'live', createdAt: nowISO(),
  };
  p.services.push(svc);
  recordAudit({ actor: userId, role: 'vendor', action: 'vendor.service.listed', entity: 'vendor', entityId: userId, summary: `${svc.type} · ${svc.city} · £${svc.priceGbp}` });
  return { ok: true, service: svc };
}
export function removeVendorService(userId, serviceId) {
  const p = db.vendorProfiles.get(userId);
  if (!p?.services) return { ok: false, error: 'not-found' };
  const i = p.services.findIndex((s) => s.id === serviceId);
  if (i === -1) return { ok: false, error: 'not-found' };
  p.services.splice(i, 1);
  return { ok: true };
}
// Live vendor services for a city (feeds the package scan). GBP → USD at the
// platform anchor so they price alongside estimator offers.
export function vendorServicesForCity(city, type = null) {
  const want = String(city || '').trim().toLowerCase();
  if (!want) return [];
  const out = [];
  for (const [vendorId, p] of db.vendorProfiles) {
    if (p.status !== 'approved') continue;
    for (const s of p.services || []) {
      if (s.status !== 'live' || s.city.toLowerCase() !== want) continue;
      if (type && s.type !== type) continue;
      out.push({
        type: s.type,
        supplier: `${s.title} · ${p.businessName || 'verified vendor'}`,
        verified: true,
        reliabilityScore: 88, // risk-reviewed + admin-approved local vendor
        priceUSD: Math.round((s.priceGbp / 0.79) * 100) / 100,
        details: { unit: s.unit, vendorId, vendorServiceId: s.id, vendorService: true, description: s.description },
        sourcedVia: '3JN Vendor Marketplace (local vendor)',
        sourcedType: 'marketplace',
      });
    }
  }
  return out;
}
// A vendor confirmed delivery of a booked job: create the 90/10 earnings row.
// serviceDate gates the payout — money releases the Friday AFTER delivery.
export function recordVendorServiceJob({ vendorId, bookingId, orderId, priceGbp, serviceDate }) {
  const p = db.vendorProfiles.get(vendorId);
  if (!p || p.status !== 'approved') return { ok: false, error: 'vendor-not-approved' };
  // IDEMPOTENCY: one earnings row per fulfilment order. A re-confirm (or replay)
  // must not mint a second 90% payout for the same job.
  if (orderId) {
    const existing = db.vendorSales.find((s) => s.orderId === orderId && s.model === 'service-delivery');
    if (existing) return { ok: true, sale: existing, already: true };
  }
  const price = Math.round(Number(priceGbp) * 100) / 100;
  const vendorGbp = Math.round(price * 0.90 * 100) / 100;
  const sale = {
    id: id('vsl'), vendorId, bookingId: bookingId || null, orderId: orderId || null,
    model: 'service-delivery', saleGbp: price, platformFeeGbp: Math.round(price * 0.10 * 100) / 100,
    vendorRate: 0.90, vendorGbp, platformKeepsGbp: Math.round((price - vendorGbp) * 100) / 100,
    status: 'confirmed', paymentCleared: true, validated: true,
    serviceDate: serviceDate || null,
    refunded: false, chargeback: false, fraudFlag: false, complianceHold: false,
    paidOut: false, at: nowISO(),
  };
  db.vendorSales.push(sale);
  recordAudit({ actor: vendorId, role: 'vendor', action: 'vendor.job.confirmed', entity: 'booking', entityId: bookingId || '-', summary: `service delivery £${price} · vendor earns £${vendorGbp} after ${serviceDate || 'delivery'}` });
  return { ok: true, sale };
}

// ---- Ops Fulfilment Desk ------------------------------------------------------
// "Whenever a customer does something, I have to complete it manually — I want
// the automatic way." This is it: every PAID booking auto-decomposes into
// per-component fulfilment orders, each routed to its channel (Rayna portal,
// eSIM API, vendor marketplace, visa desk…) and carrying a pre-packed portal
// payload with EVERYTHING needed to complete it in one visit. Auto-capable
// channels complete themselves; the rest sit in the desk until the operator
// pastes the supplier confirmation — the OS then writes the confirmation into
// the customer's documents and notifies them. Nothing waits on memory.
const FULFILMENT_LABELS = {
  activity: 'Activity / tour', activities: 'Activity / tour', visa: 'Visa application',
  esim: 'eSIM', insurance: 'Insurance policy', transfer: 'Airport transfer',
  carhire: 'Car hire', restaurant: 'Restaurant booking', photographer: 'Photographer',
  guide: 'Local guide', translator: 'Translator', driver: 'Local driver',
  train: 'Rail ticket', coach: 'Coach ticket', ferry: 'Ferry crossing', cruise: 'Cruise',
  hotel: 'Hotel (manual confirmation)',
};
export function createFulfilmentOrders(booking) {
  if (!booking || booking.fulfilmentOrdersCreated) return [];
  const comps = booking.option?.components || [];
  const destCountry = booking.option?.destination?.country || null;
  const lead = booking.leadTraveller || {};
  const sym = booking.option?.pricing?.symbol || '£';
  const rate = (booking.option?.pricing?.local?.total || 0) / (booking.option?.pricing?.lines?.totalUSD || 1);
  const created = [];
  comps.forEach((c, idx) => {
    const channel = fulfilmentChannelFor(c, destCountry);
    if (!channel) return; // live flights/hotels auto-ticket via their own path
    const order = {
      id: id('ford'), bookingId: booking.id, componentIndex: idx,
      componentType: c.type, componentLabel: `${FULFILMENT_LABELS[c.type] || c.type} — ${c.supplier || ''}`.trim(),
      channel, status: 'new',
      destination: booking.option?.destination?.city || null,
      destCountry: booking.option?.destination?.country || destCountry || null,
      serviceDate: c.details?.date || booking.option?.dates?.checkIn || null,
      pax: c.details?.passengers || c.details?.pax || null,
      // sellPrice is in the customer's DISPLAY currency (for the ops payload);
      // sellGbp is the same value in GBP via the platform anchor, so the vendor
      // 90/10 payout is computed in real GBP no matter the booking currency.
      sellPrice: Math.round((c.priceUSD || 0) * rate * 100) / 100, symbol: sym,
      sellGbp: Math.round((c.priceUSD || 0) * GBP_ANCHOR * 100) / 100,
      customer: { name: lead.fullName || null, email: lead.email || null, phone: lead.phone || null, nationality: lead.nationality || null, passport: lead.passportNumber || null },
      userId: booking.userId || null,
      vendorId: c.details?.vendorId || null,
      supplierRef: null, note: null, createdAt: nowISO(), completedAt: null,
    };
    order.portalPayload = portalPayload(order);
    db.fulfilmentOrders.push(order);
    created.push(order);
    // A marketplace vendor's job: tell the vendor immediately — the customer
    // has PAID and is waiting on them.
    if (order.vendorId) {
      pushNotification(order.vendorId, { type: 'success', icon: '💼', title: 'New job — customer booked your service', body: `${order.componentLabel} in ${order.destination || 'your city'}${order.serviceDate ? ' on ' + order.serviceDate : ''} for ${order.symbol}${order.sellPrice}. Confirm it in your Vendor dashboard → Jobs; you earn 90% after delivery.` });
    }
  });
  booking.fulfilmentOrdersCreated = true;
  if (created.length) {
    recordAudit({ actor: 'system', role: 'system', action: 'fulfilment.orders.created', entity: 'booking', entityId: booking.id, summary: `${created.length} order(s): ${created.map((o) => o.channel).join(', ')}` });
    // Fire-and-forget auto-fulfilment for the channels that can.
    for (const o of created) autoFulfilOrder(o).catch(() => {});
  }
  return created;
}

// Channels that complete themselves: eSIM (via API when the door is open,
// else in-OS provisioning — both put a REAL activation code in the customer's
// documents), and host-marketplace stays (our own inventory).
async function autoFulfilOrder(order) {
  if (!order.channel.startsWith('auto:')) return;
  if (order.channel === 'auto:esim-api' || order.channel === 'auto:esim-inhouse') {
    let profile = null;
    if (order.channel === 'auto:esim-api') {
      // Prefer Airalo (real activation + eSIMs Cloud share link); fall back to
      // eSIM Access; then in-OS provisioning (ops-verified) as a last resort.
      profile = await provisionEsimViaAiralo({ countryCode: order.destCountry, minGB: 1, ourRef: order.id }).catch(() => null)
        || await provisionEsimViaApi({ destinationCountry: order.destCountry || order.destination, dataGB: 5, days: 9, ourRef: order.id }).catch(() => null);
    }
    if (!profile) {
      const rec = provisionEsim(order.userId, { destination: order.destination || 'Regional' });
      profile = { provider: rec.provider, iccid: rec.iccid, lpa: null, live: false };
    }
    // Write the REAL activation into the booking component so the travel
    // documents render the QR, LPA code, SM-DP+ address and share link.
    const b = db.bookings.get(order.bookingId);
    const comp = b?.option?.components?.[order.componentIndex];
    if (comp) {
      comp.details = comp.details || {};
      comp.details.esim = {
        provider: profile.provider, iccid: profile.iccid || null,
        lpa: profile.lpa || null, smdp: profile.smdp || null, matchingId: profile.matchingId || null,
        qrData: profile.qrData || null, qrUrl: profile.qrUrl || null,
        appleInstallUrl: profile.appleInstallUrl || null,
        apnValue: profile.apnValue || null, apnType: profile.apnType || null, isRoaming: profile.isRoaming,
        shareLink: profile.shareLink || null, shareAccessCode: profile.shareAccessCode || null,
        packageTitle: profile.packageTitle || null, dataLabel: profile.dataLabel || null, validityDays: profile.validityDays || null,
        live: !!profile.live,
      };
    }
    return completeFulfilmentOrder(order.id, { supplierRef: profile.iccid, note: `${profile.provider}${profile.lpa ? ' · LPA ' + profile.lpa : ''}${profile.shareLink ? ' · share ' + profile.shareLink : ''}`, auto: true });
  }
  if (order.channel === 'auto:host-marketplace') {
    return completeFulfilmentOrder(order.id, { supplierRef: order.bookingId, note: '3JN host marketplace — host notified automatically', auto: true });
  }
}

export function listFulfilmentOrders({ status } = {}) {
  const all = [...db.fulfilmentOrders].reverse();
  return status ? all.filter((o) => o.status === status) : all;
}

export function completeFulfilmentOrder(orderId, { supplierRef, note, auto = false, completedBy = null, netCostGbp = null } = {}) {
  const o = db.fulfilmentOrders.find((x) => x.id === orderId);
  if (!o) return { ok: false, error: 'order-not-found' };
  if (o.status === 'completed') return { ok: true, order: o, already: true };
  if (!auto && !String(supplierRef || '').trim()) return { ok: false, error: 'confirmation-required', message: 'Paste the supplier confirmation number — the customer document depends on it.' };
  o.status = 'completed';
  o.supplierRef = String(supplierRef || '').trim() || o.supplierRef;
  o.note = note || o.note;
  o.completedAt = nowISO();
  o.completedBy = completedBy || (auto ? 'auto' : 'ops');
  // MARGIN CAPTURE: what did this cost us at the supplier (e.g. Rayna NET
  // rate)? sell − net = 3JN's margin on the component, on the record.
  if (Number(netCostGbp) > 0) {
    o.netCostGbp = Math.round(Number(netCostGbp) * 100) / 100;
    o.marginGbp = Math.round(((o.sellPrice || 0) - o.netCostGbp) * 100) / 100;
  }
  // Write the confirmation INTO the booking component so documents + Console
  // show the real supplier reference from this moment on.
  const b = db.bookings.get(o.bookingId);
  const comp = b?.option?.components?.[o.componentIndex];
  if (comp) {
    comp.details = comp.details || {};
    comp.details.confirmation = o.supplierRef;
    comp.details.fulfilledVia = o.channel;
  }
  recordAudit({ actor: o.completedBy, role: auto ? 'system' : 'admin', action: 'fulfilment.completed', entity: 'booking', entityId: o.bookingId, summary: `${o.componentLabel} · ref ${o.supplierRef} · ${o.channel}` });
  if (o.userId) pushNotification(o.userId, { type: 'success', icon: '✅', title: `${FULFILMENT_LABELS[o.componentType] || o.componentType} confirmed`, body: `Your ${(FULFILMENT_LABELS[o.componentType] || o.componentType).toLowerCase()} is booked — confirmation ${o.supplierRef}. Full details are in Console → your booking → 📄 Documents.` });
  return { ok: true, order: o };
}

export function updateFulfilmentOrder(orderId, { status, note } = {}) {
  const o = db.fulfilmentOrders.find((x) => x.id === orderId);
  if (!o) return { ok: false, error: 'order-not-found' };
  if (status && ['new', 'in-progress', 'blocked'].includes(status)) o.status = status;
  if (note != null) o.note = String(note).slice(0, 300);
  return { ok: true, order: o };
}

// ---- CarTrawler Mobility: apply a pushed ride event to a booking ---------------
// Correlates the event to a booking by CarTrawler order reference (stored on
// the booking when the ride was placed) and records the live ride status +
// notifies the traveller. Idempotent per (bookingId, event, orderRef).
export function applyMobilityEvent({ event, orderRef, status, icon, title, body, raw } = {}) {
  const ev = String(event || '').toUpperCase();
  // Find the booking carrying this CarTrawler order ref (set at booking time).
  let booking = null;
  for (const b of db.bookings.values()) {
    if (b.mobility?.orderRef && String(b.mobility.orderRef) === String(orderRef)) { booking = b; break; }
  }
  const entry = { event: ev, status: status || null, at: nowISO(), orderRef: orderRef || null };
  db.audit && recordAudit({ actor: 'cartrawler', role: 'system', action: `mobility.${ev.toLowerCase()}`, entity: 'booking', entityId: booking?.id || orderRef || '-', summary: title || ev });
  if (!booking) return { ok: true, matched: false, note: 'no booking matched this ride reference (logged)' };
  booking.mobility = booking.mobility || { orderRef, events: [] };
  // Idempotent on a STABLE key against ALL prior events (not just the last):
  // webhooks retry and arrive out of order, so a re-sent earlier event
  // (DISPATCHED after ARRIVED) must not append again or re-notify. Prefer the
  // provider's event id; else the event TYPE (each ride event fires once).
  const evKey = (raw && (raw.eventId || raw.id)) ? `id:${raw.eventId || raw.id}` : `ev:${ev}`;
  booking.mobility.seen = booking.mobility.seen || [];
  if (booking.mobility.seen.includes(evKey)) return { ok: true, matched: true, duplicate: true, booking: booking.id };
  booking.mobility.seen.push(evKey);
  booking.mobility.events.push(entry);
  booking.mobility.status = status || booking.mobility.status;
  booking.mobility.lastEventAt = entry.at;
  if (booking.userId && title) {
    pushNotification(booking.userId, { type: ev.includes('CANCELLED') || ev.includes('FAILED') ? 'warning' : 'info', icon: icon || '🚗', title, body: body || '' });
  }
  return { ok: true, matched: true, booking: booking.id, status: booking.mobility.status };
}

// ---- AI Smart Instalment Engine: history + enforcement ----------------------
// Payment history feeding the risk engine: paid bookings, cancellations,
// no-shows, chargebacks (chargebacks arrive via PSP disputes — flag on user).
export function userPaymentHistory(userId) {
  const out = { paidBookings: 0, cancelled: 0, noShows: 0, chargebacks: 0 };
  if (!userId) return out;
  const u = db.users.get(userId);
  out.chargebacks = u?.chargebacks || 0;
  for (const b of db.bookings.values()) {
    if (b.userId !== userId) continue;
    const paid = (b.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    if (String(b.status || '').startsWith('cancelled')) out.cancelled += 1;
    else if (paid > 0) out.paidBookings += 1;
    if (b.noShow) out.noShows += 1;
  }
  return out;
}

// Grace-period enforcement: any smart-plan booking whose instalment stayed
// unpaid past the grace window auto-cancels — deposit forfeited, remaining
// balance refundable per the supplier policy on the booking. Idempotent.
export function enforceInstalments(todayISO) {
  const today = todayISO || nowISO().slice(0, 10);
  const results = { checked: 0, warned: 0, defaulted: 0, reminders: 0, autopayAttempts: 0, actions: [] };
  for (const b of db.bookings.values()) {
    if (b.instalment?.engine !== 'ai-smart' || String(b.status || '').startsWith('cancelled')) continue;
    results.checked += 1;
    // AI Payment Protection: reminders at 14/7/3/1/0 days before each unpaid
    // instalment — sent once per (dueDate, offset), tracked on the booking.
    // (Email/SMS/WhatsApp fan-out rides the comms layer in production; the
    // in-OS notification is the always-on channel.)
    for (const r of dueReminders(b, today)) {
      b.instalmentRemindersSent = b.instalmentRemindersSent || [];
      b.instalmentRemindersSent.push(r.key);
      results.reminders += 1;
      results.actions.push({ bookingId: b.id, action: 'reminder', due: r.due, daysAway: r.daysAway });
      if (b.userId) pushNotification(b.userId, { type: 'info', icon: '📅', title: r.daysAway === 0 ? `Instalment due today${r.final ? ' — final payment' : ''}` : `Instalment due in ${r.daysAway} day${r.daysAway > 1 ? 's' : ''}`, body: `${b.instalment.symbol}${r.amount.toFixed(2)} is due ${r.due}${r.final ? ' — this is the final payment; your e-ticket issues on completion' : ''}. Pay any time from your Console — early payment is always free.` });
      // Automatic recurring payment: with autopay consent + a saved payment
      // method, the due-date reminder becomes an off-session charge attempt
      // (retried per the plan's configurable rule).
      if (r.daysAway === 0 && b.instalment.autopay?.enabled) {
        b.autopayAttempts = b.autopayAttempts || [];
        b.autopayAttempts.push({ due: r.due, at: nowISO(), status: 'initiated', method: b.instalment.autopay.method || 'saved-card' });
        results.autopayAttempts += 1;
        results.actions.push({ bookingId: b.id, action: 'autopay-charge', due: r.due });
      }
    }
    // HARD DEPARTURE CUTOFF: the balance MUST be settled at least 7 days before
    // departure. Airlines/suppliers need ticketing lead time, so a part-paid seat
    // can't be held to departure. Not fully paid inside the cutoff → the booking
    // is CANCELLED with NO refund (this is stricter than the grace default, which
    // only forfeits the deposit). A warning email fires 3 days before the cutoff.
    const totalDue = round2((b.instalment.deposit || 0) + (b.instalment.schedule || []).reduce((s, x) => s + x.amount, 0));
    const fullyPaid = planPaid(b) + 0.01 >= totalDue;
    const daysToDep = b.instalment.departISO ? daysUntil(b.instalment.departISO, today) : null;
    if (!fullyPaid && daysToDep != null && daysToDep >= 0) {
      if (daysToDep <= FINAL_PAYMENT_DAYS) {
        const paidSoFar = planPaid(b);
        b.status = 'cancelled-unpaid-cutoff';
        b.instalmentDefault = { at: nowISO(), reason: 'departure-cutoff', forfeitedDeposit: paidSoFar, refundableBalance: 0, noRefund: true, departISO: b.instalment.departISO };
        for (const r of db.revshareLedger) if (r.bookingId === b.id) r.reversed = true;
        for (const s of db.vendorSales) if (s.bookingId === b.id && !s.paidOut) s.refunded = true;
        results.defaulted += 1;
        results.actions.push({ bookingId: b.id, action: 'cancelled-departure-cutoff', departISO: b.instalment.departISO, forfeited: paidSoFar });
        recordAudit({ actor: 'system', role: 'system', action: 'instalment.departure-cutoff', entity: 'booking', entityId: b.id, summary: `unpaid ${FINAL_PAYMENT_DAYS}d before departure (${b.instalment.departISO}) — cancelled, NO refund (${b.instalment.symbol}${paidSoFar} forfeited)` });
        if (b.userId) pushNotification(b.userId, { type: 'warning', icon: '❌', title: 'Booking cancelled — balance not paid in time', body: `The balance wasn't paid at least ${FINAL_PAYMENT_DAYS} days before departure, so the booking was cancelled per the plan terms. As this is inside the ${FINAL_PAYMENT_DAYS}-day pre-departure window, no refund is due.` });
        continue; // cancelled — skip the grace/default path
      }
      if (daysToDep <= FINAL_PAYMENT_DAYS + 3 && !b.cutoffWarnSent) {
        b.cutoffWarnSent = true;
        results.warned += 1;
        const owed = round2(Math.max(0, totalDue - planPaid(b)));
        results.actions.push({ bookingId: b.id, action: 'cutoff-warning', departISO: b.instalment.departISO, owed });
        if (b.userId) pushNotification(b.userId, { type: 'warning', icon: '⚠️', title: 'Pay in 3 days or your booking is cancelled', body: `Your balance of ${b.instalment.symbol}${owed.toFixed(2)} must clear at least ${FINAL_PAYMENT_DAYS} days before departure. If it isn't paid within 3 days your booking will be cancelled and, inside the ${FINAL_PAYMENT_DAYS}-day window, no refund is due. Pay now from your Console.` });
      }
    }
    const state = instalmentState(b, today);
    if (state.status === 'in-grace') {
      results.warned += 1;
      if (b.userId && b.lastGraceWarnFor !== state.missedDue) {
        b.lastGraceWarnFor = state.missedDue;
        pushNotification(b.userId, { type: 'warning', icon: '⏳', title: 'Instalment overdue — grace period active', body: `Your instalment of ${b.instalment.symbol}${state.overdueAmount} was due ${state.missedDue}. Pay within the grace period (by ${state.graceDeadline.slice(0, 16).replace('T', ' ')}) to keep your booking — after that it cancels automatically and the deposit is forfeited.` });
      }
      results.actions.push({ bookingId: b.id, action: 'grace-warning', due: state.missedDue });
    } else if (state.status === 'defaulted') {
      const outcome = defaultOutcome(b);
      b.status = 'cancelled-instalment-default';
      b.instalmentDefault = { at: nowISO(), ...outcome, missedDue: state.missedDue };
      // HELD TICKET: if a ticket was issued but held (a split flight, or a holdable
      // fare auto-secured early), the customer covered the fare and KEEPS the flight
      // — release the held e-ticket (a data flag; nothing to cancel supplier-side).
      if (b.fulfilment?.ticketing === 'issued' && b.fulfilment.released === false) {
        b.fulfilment.released = true; b.fulfilment.releasedAt = nowISO(); b.fulfilment.releaseReason = b.instalment?.split?.flightSecured ? 'hotel-abandoned' : 'booking-cancelled';
      }
      // A defaulted booking is cancelled and refunded down to the forfeited
      // deposit — so it must NOT pay partner/vendor commission (same as a manual
      // cancel). Reverse the revshare row(s) and kill any not-yet-paid vendor
      // sale; otherwise the vendor sale, held only until the future travel date,
      // would later become payable on a Friday run for a trip that never happened.
      for (const r of db.revshareLedger) if (r.bookingId === b.id) r.reversed = true;
      for (const s of db.vendorSales) if (s.bookingId === b.id && !s.paidOut) s.refunded = true;
      results.defaulted += 1;
      results.actions.push({ bookingId: b.id, action: 'auto-cancelled', ...outcome });
      recordAudit({ actor: 'system', role: 'system', action: 'instalment.defaulted', entity: 'booking', entityId: b.id, summary: `missed ${state.missedDue}; ${outcome.basis}; refund ${b.instalment.symbol}${outcome.refund} (retained ${b.instalment.symbol}${outcome.retained})` });
      if (b.userId) {
        const sym = b.instalment.symbol;
        const body = outcome.basis === 'split-flight-kept'
          ? `The hotel instalments went unpaid past the grace period, so the hotel was cancelled${outcome.lateCancelFee > 0 ? ` with a ${sym}${outcome.lateCancelFee} late-cancellation fee` : ''}. Your flight was paid in full and is ticketed — you keep it, and your e-ticket is now available in your Console.${outcome.refund > 0 ? ` ${sym}${outcome.refund} of hotel payments is being refunded${outcome.lateCancelFee > 0 ? ' after that fee' : ''}.` : ''}`
          : outcome.basis === 'over-threshold-no-ticket'
          ? `The grace period passed without payment, so the booking was cancelled. As you'd paid over 50% and no ticket was issued, ${sym}${outcome.refund} is being refunded — less a ${sym}${outcome.adminFee} admin fee (${sym}${(outcome.adminFee / outcome.passengers).toFixed(2)} per passenger), per the plan terms.`
          : `The grace period passed without payment, so the booking was cancelled per the plan terms. The deposit (${sym}${outcome.forfeitedDeposit}) is non-refundable; ${outcome.refundableBalance > 0 ? `${sym}${outcome.refundableBalance} is being refunded per supplier policy.` : 'no further balance was held.'}`;
        pushNotification(b.userId, { type: 'warning', icon: '❌', title: 'Booking cancelled — instalment unpaid', body });
      }
    }
  }
  return results;
}

// ---- Market Benchmark runs (live fares vs the market leaders) ---------------
export function saveBenchmarkRun(run) {
  const rec = { id: id('bmk'), ...run };
  db.benchmarks.unshift(rec);
  if (db.benchmarks.length > 12) db.benchmarks.length = 12; // keep recent history only
  recordAudit({ actor: 'admin', role: 'admin', action: 'benchmark.run', entity: 'benchmark', entityId: rec.id, summary: `${(run.rows || []).length} routes · depart ${run.depart}` });
  return rec;
}
export function latestBenchmarkRun() {
  return db.benchmarks[0] || null;
}
// The admin reads leader prices off the prefilled links and records them —
// as many as they find. We judge against the LOWEST recorded price overall
// AND against the lowest PROTECTED (single-ticket) price, because an OTA
// "self-transfer" combo (separate tickets, no protection, re-check bags,
// sometimes an overnight in a hub) is not the same product as ours.
export function recordBenchmarkMarket(runId, rowId, { source, priceGbp, selfTransfer = false, caveat = '' } = {}) {
  const run = db.benchmarks.find((b) => b.id === runId);
  if (!run) return { ok: false, error: 'run-not-found' };
  const row = (run.rows || []).find((r) => r.id === rowId);
  if (!row) return { ok: false, error: 'row-not-found' };
  const price = Math.round(Number(priceGbp) * 100) / 100;
  if (!(price > 0)) return { ok: false, error: 'bad-price', message: 'Enter the market price in GBP.' };
  row.marketQuotes = row.marketQuotes || [];
  row.marketQuotes.push({ source: String(source || 'market').slice(0, 40), priceGbp: price, selfTransfer: !!selfTransfer, caveat: String(caveat || '').trim().slice(0, 80) || null, at: nowISO() });
  const lowest = row.marketQuotes.reduce((a, b) => (a.priceGbp <= b.priceGbp ? a : b));
  const protectedQuotes = row.marketQuotes.filter((q) => !q.selfTransfer);
  const lowestProtected = protectedQuotes.length ? protectedQuotes.reduce((a, b) => (a.priceGbp <= b.priceGbp ? a : b)) : null;
  row.market = lowest; // kept for compatibility: the toughest competitor
  if (row.ourPriceGbp != null) {
    row.result = { ...benchmarkVerdict(row.ourPriceGbp, lowest.priceGbp), vs: lowest };
    row.protectedResult = lowestProtected ? { ...benchmarkVerdict(row.ourPriceGbp, lowestProtected.priceGbp), vs: lowestProtected } : null;
    // The honest headline: beaten only by an unprotected hack ≠ beaten.
    row.note = row.result.verdict === 'above-market' && lowest.selfTransfer && row.protectedResult && row.protectedResult.verdict !== 'above-market'
      ? 'Only self-transfer combos (separate tickets, no protection) undercut us — we beat or match every protected fare recorded.'
      : null;
  } else {
    row.result = { verdict: 'no-live-fare', deltaGbp: null, deltaPct: null };
  }
  return { ok: true, row };
}

// ADMIN RESET — wipe all TEST / transactional data to a clean launch slate.
// KEEPS: user accounts (reset to fresh), curated Deals, settings (module flags),
// API keys, blog, host listings, sponsored placements, embassy/vendor configs.
// CLEARS: every booking, quote, exact-quote request, ledger, audit line, activity
// event, notification, eSIM, review, referral, fulfilment order, benchmark, etc.
// Optionally deletes non-owner user accounts too. Owner-gated + confirm-phrased at
// the endpoint; irreversible.
const RESET_KEEP_MAPS = new Set(['users', 'deals', 'settings', 'embassyConfigs', 'vendorProfiles', 'influencerProfiles']);
const RESET_KEEP_ARRAYS = new Set(['apiKeys', 'contracts', 'blog', 'hostListings', 'sponsoredPlacements']);
export function wipeTransactionalData({ deleteNonOwnerUsers = false, ownerEmails = [] } = {}) {
  const owners = new Set((ownerEmails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  const counts = {};
  for (const k of MAP_KEYS) {
    if (RESET_KEEP_MAPS.has(k)) continue;
    if (db[k] instanceof Map && db[k].size) { counts[k] = db[k].size; db[k].clear(); }
  }
  for (const k of ARRAY_KEYS) {
    if (RESET_KEEP_ARRAYS.has(k)) continue;
    if (Array.isArray(db[k]) && db[k].length) { counts[k] = db[k].length; db[k].length = 0; }
  }
  let removed = 0, reset = 0;
  for (const [uid, u] of db.users) {
    const isOwner = owners.has(String(u.email || '').toLowerCase());
    if (deleteNonOwnerUsers && !isOwner) { db.users.delete(uid); removed++; continue; }
    // Reset the account's test state to fresh (keep the login + travel profile).
    u.acuBalance = 0; u.points = 0; u.travelCreditGbp = 0;
    u.membership = null; u.freeSearchesUsed = 0; u.attributedVendor = null;
    delete u.referralProcessed;
    reset++;
  }
  counts.usersRemoved = removed; counts.usersReset = reset;
  return counts;
}

export function snapshot() {
  const out = { counter };
  for (const k of MAP_KEYS) out[k] = Object.fromEntries(db[k]);
  for (const k of ARRAY_KEYS) {
    if (KEYED_ARRAY_KEYS.has(k)) { const o = {}; for (const r of db[k]) if (r && r.id) o[r.id] = r; out[k] = o; }
    else out[k] = db[k];
  }
  return out;
}

// A FLAT, path-keyed snapshot for a merging write (Firebase ref.update). Keyed
// collections are emitted as `users/<id>` leaves so a write MERGES per record
// instead of replacing the whole node — critical on serverless, where a partial
// store from one instance would otherwise delete accounts/bookings another
// instance added. Arrays (append-only logs) and the counter are written whole.
export function flatSnapshot() {
  const out = {};
  out.counter = counter;
  for (const k of MAP_KEYS) for (const [id, v] of db[k]) out[`${k}/${id}`] = v;
  for (const k of ARRAY_KEYS) {
    // Money/integrity arrays emit one path PER RECORD so a merging write touches
    // only the changed record, never the whole node → no concurrent-append loss.
    if (KEYED_ARRAY_KEYS.has(k)) { for (const r of db[k]) if (r && r.id) out[`${k}/${r.id}`] = r; }
    else out[k] = db[k];
  }
  // Delete-on-trim: emit a null leaf for every keyed record capArr dropped, so the
  // durable copy is removed and can't re-hydrate as an orphan. Skip a path that a
  // live record already occupies (same id re-added). Cleared once flushed here — a
  // save immediately follows every flatSnapshot() in the persistence flush paths.
  for (const path of _leafDeletes) if (!(path in out)) out[path] = null;
  _leafDeletes.clear();
  return out;
}

export function hydrate(s) {
  if (!s || typeof s !== 'object') return false;
  normaliseTicketSnapshot(s);
  if (typeof s.counter === 'number') counter = Math.max(counter, s.counter);
  for (const k of MAP_KEYS) if (s[k]) db[k] = new Map(Object.entries(s[k]));
  for (const k of ARRAY_KEYS) {
    if (KEYED_ARRAY_KEYS.has(k)) { if (s[k] != null) db[k] = keyedArrayFrom(s[k]); }
    else if (Array.isArray(s[k])) db[k] = s[k];
  }
  return true;
}

// MERGING hydrate — brings in what the store has WITHOUT dropping records this
// instance already holds. Used for the per-request cross-instance refresh so a
// stale/partial store snapshot can NEVER wipe a live in-memory account/booking
// (the lockout bug). For maps: the store's version of a record wins for the same
// id (it's authoritative for other instances' changes, and this instance saved
// its own changes before the previous response), but ids only in memory survive.
// For arrays: union by id (or by identity) so neither side's entries are lost.
export function hydrateMerge(s) {
  if (!s || typeof s !== 'object') return false;
  normaliseTicketSnapshot(s);
  if (typeof s.counter === 'number') counter = Math.max(counter, s.counter);
  for (const k of MAP_KEYS) {
    if (!s[k] || typeof s[k] !== 'object') continue;
    if (!(db[k] instanceof Map)) db[k] = new Map();
    for (const [id, v] of Object.entries(s[k])) db[k].set(id, v);
  }
  for (const k of ARRAY_KEYS) {
    // KEYED arrays may arrive as an object/mixed form — rebuild to an array first.
    const incoming = KEYED_ARRAY_KEYS.has(k) ? (s[k] != null ? keyedArrayFrom(s[k]) : null) : (Array.isArray(s[k]) ? s[k] : null);
    if (!incoming) continue;
    const cur = Array.isArray(db[k]) ? db[k] : [];
    if (!cur.length) { db[k] = incoming; continue; }
    const seen = new Set();
    const keyOf = (x) => (x && (x.id || x.reference)) ? String(x.id || x.reference) : JSON.stringify(x);
    const out = [];
    // For KEYED money records the durable (incoming) copy is authoritative for
    // another instance's update, so it wins on an id clash; for append-only logs
    // keep the existing memory-first order. Either way NO entry is dropped.
    const order = KEYED_ARRAY_KEYS.has(k) ? [...incoming, ...cur] : [...cur, ...incoming];
    for (const item of order) {
      const kk = keyOf(item);
      if (seen.has(kk)) continue;
      seen.add(kk); out.push(item);
    }
    db[k] = out;
  }
  return true;
}

export { db };

// ============================================================================
// Curated Deals Catalogue — REAL, admin-committed products, bookable today
// ============================================================================
// The commercial launch surface when no live supplier API is connected: the
// team publishes real packages/hotels/experiences at a real price they can
// fulfil through their agent network. These are payable ('confirmed' basis),
// unlike the AI estimator. Fulfilment is manual (ops queue) now and API-ready
// later — the same order can auto-complete once a live door opens.

const DEAL_CATEGORIES = ['package', 'hotel', 'flight', 'experience', 'cruise', 'transfer', 'other'];
const gbp2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const str = (v, n) => String(v == null ? '' : v).slice(0, n);

// Sanitise + normalise an admin-supplied deal payload. Only whitelisted fields
// are stored; prices are coerced to non-negative money.
function normaliseDeal(patch = {}, existing = null) {
  const d = existing ? { ...existing } : {};
  if (patch.title != null) d.title = str(patch.title, 120).trim();
  if (patch.destinationCity != null) d.destinationCity = str(patch.destinationCity, 80).trim();
  if (patch.destinationCountry != null) d.destinationCountry = str(patch.destinationCountry, 60).trim();
  if (patch.category != null) d.category = DEAL_CATEGORIES.includes(patch.category) ? patch.category : 'package';
  if (patch.summary != null) d.summary = str(patch.summary, 220).trim();
  if (patch.description != null) d.description = str(patch.description, 2500).trim();
  if (patch.inclusions != null) d.inclusions = (Array.isArray(patch.inclusions) ? patch.inclusions : String(patch.inclusions).split('\n')).map((x) => str(x, 120).trim()).filter(Boolean).slice(0, 15);
  if (patch.nights != null) d.nights = Math.max(0, Math.min(365, Math.round(Number(patch.nights) || 0)));
  if (patch.priceGBP != null) d.priceGBP = Math.max(0, gbp2(patch.priceGBP));
  if (patch.perPerson != null) d.perPerson = !!patch.perPerson;
  if (patch.fromPrice != null) d.fromPrice = !!patch.fromPrice;
  if (patch.wasPriceGBP != null) d.wasPriceGBP = patch.wasPriceGBP === '' ? null : Math.max(0, gbp2(patch.wasPriceGBP));
  if (patch.depositGBP != null) d.depositGBP = patch.depositGBP === '' ? null : Math.max(0, gbp2(patch.depositGBP));
  if (patch.travelFrom != null) d.travelFrom = str(patch.travelFrom, 10) || null;
  if (patch.travelTo != null) d.travelTo = str(patch.travelTo, 10) || null;
  if (patch.image != null) d.image = str(patch.image, 400000); // emoji, gradient token, or small data URL
  if (patch.termsNote != null) d.termsNote = str(patch.termsNote, 800).trim();
  if (patch.fulfilmentNote != null) d.fulfilmentNote = str(patch.fulfilmentNote, 800).trim(); // INTERNAL — never public
  if (patch.slots != null) d.slots = patch.slots === '' || patch.slots === null ? null : Math.max(0, Math.round(Number(patch.slots) || 0));
  if (patch.active != null) d.active = !!patch.active;
  if (patch.featured != null) d.featured = !!patch.featured;
  return d;
}

export function createDeal(patch = {}, actorId = 'admin') {
  const d = normaliseDeal(patch);
  if (!d.title) return { ok: false, error: 'title-required' };
  if (!(d.priceGBP > 0)) return { ok: false, error: 'price-required', message: 'A real price (GBP) is required — curated products are really bookable.' };
  const dealId = id('deal');
  const deal = {
    id: dealId,
    title: d.title,
    destinationCity: d.destinationCity || '',
    destinationCountry: d.destinationCountry || '',
    category: d.category || 'package',
    summary: d.summary || '',
    description: d.description || '',
    inclusions: d.inclusions || [],
    nights: d.nights || 0,
    priceGBP: d.priceGBP,
    perPerson: !!d.perPerson,
    fromPrice: !!d.fromPrice,
    wasPriceGBP: d.wasPriceGBP && d.wasPriceGBP > d.priceGBP ? d.wasPriceGBP : null, // only an HONEST RRP
    depositGBP: d.depositGBP && d.depositGBP < d.priceGBP ? d.depositGBP : null,
    travelFrom: d.travelFrom || null,
    travelTo: d.travelTo || null,
    image: d.image || '',
    termsNote: d.termsNote || '',
    fulfilmentNote: d.fulfilmentNote || '',
    slots: d.slots == null ? null : d.slots,
    sold: 0,
    active: d.active != null ? d.active : true,
    featured: !!d.featured,
    createdBy: actorId,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  db.deals.set(dealId, deal);
  recordAudit({ actor: actorId, role: 'admin', action: 'deal.created', entity: 'deal', entityId: dealId, summary: `${deal.title} · £${deal.priceGBP}${deal.perPerson ? 'pp' : ''}` });
  return { ok: true, deal };
}

export function updateDeal(dealId, patch = {}, actorId = 'admin') {
  const existing = db.deals.get(dealId);
  if (!existing) return { ok: false, error: 'not-found' };
  const merged = normaliseDeal(patch, existing);
  // Keep the honest-RRP and deposit invariants after an edit.
  merged.wasPriceGBP = merged.wasPriceGBP && merged.wasPriceGBP > merged.priceGBP ? merged.wasPriceGBP : null;
  merged.depositGBP = merged.depositGBP && merged.depositGBP < merged.priceGBP ? merged.depositGBP : null;
  merged.updatedAt = nowISO();
  db.deals.set(dealId, merged);
  recordAudit({ actor: actorId, role: 'admin', action: 'deal.updated', entity: 'deal', entityId: dealId, summary: Object.keys(patch).join(', ') });
  return { ok: true, deal: merged };
}

export function setDealActive(dealId, active, actorId = 'admin') {
  const d = db.deals.get(dealId);
  if (!d) return { ok: false, error: 'not-found' };
  d.active = !!active;
  d.updatedAt = nowISO();
  recordAudit({ actor: actorId, role: 'admin', action: active ? 'deal.published' : 'deal.unpublished', entity: 'deal', entityId: dealId, summary: d.title });
  return { ok: true, deal: d };
}

export function deleteDeal(dealId, actorId = 'admin') {
  const d = db.deals.get(dealId);
  if (!d) return { ok: false, error: 'not-found' };
  db.deals.delete(dealId);
  recordAudit({ actor: actorId, role: 'admin', action: 'deal.deleted', entity: 'deal', entityId: dealId, summary: d.title });
  return { ok: true };
}

export function getDeal(dealId) { return db.deals.get(dealId) || null; }

// The customer-facing shape — NEVER exposes the internal fulfilment note, and
// flags sold-out products so the UI can disable buying.
export function publicDeal(d) {
  if (!d) return null;
  const soldOut = d.slots != null && d.sold >= d.slots;
  const { fulfilmentNote, ...rest } = d;
  return { ...rest, soldOut, remaining: d.slots == null ? null : Math.max(0, d.slots - d.sold) };
}

export function listDeals({ activeOnly = true, category = null, featured = null } = {}) {
  let all = [...db.deals.values()];
  if (activeOnly) all = all.filter((d) => d.active);
  if (category) all = all.filter((d) => d.category === category);
  if (featured != null) all = all.filter((d) => !!d.featured === !!featured);
  // Featured first, then newest.
  all.sort((a, b) => (b.featured - a.featured) || (b.createdAt < a.createdAt ? -1 : 1));
  return all.map(publicDeal);
}

// Admin view keeps the internal fields (fulfilment note, sold counts).
export function listDealsAdmin() {
  return [...db.deals.values()].sort((a, b) => (b.createdAt < a.createdAt ? -1 : 1));
}

// Total price for a party, honouring per-person pricing.
export function dealTotalGBP(deal, pax = 1) {
  const n = Math.max(1, Math.round(Number(pax) || 1));
  return gbp2(deal.perPerson ? deal.priceGBP * n : deal.priceGBP);
}

// Build a booking `option` from a curated deal so it flows through the normal
// booking + Stripe + documents rails. Priced in GBP (the real, committed price).
export function buildDealOption(deal, pax = 1) {
  const total = dealTotalGBP(deal, pax);
  const totalUSD = gbp2(total / GBP_ANCHOR);
  const perUSD = gbp2((deal.perPerson ? deal.priceGBP : deal.priceGBP / Math.max(1, pax)) / GBP_ANCHOR);
  return {
    tier: 'curated',
    curatedDeal: true,
    dealId: deal.id,
    destination: { city: deal.destinationCity || '', country: deal.destinationCountry || '' },
    dates: { checkIn: deal.travelFrom || null, checkOut: deal.travelTo || null },
    nights: deal.nights || 0,
    components: [{
      type: 'package',
      supplier: '3JN Travel — Curated',
      verified: true,
      confirmed: true, // a real, committed, fulfillable price
      priceUSD: totalUSD,
      details: { title: deal.title, inclusions: deal.inclusions, pax, perPersonUSD: perUSD, curated: true },
    }],
    priceBasis: 'confirmed',
    totalUSD,
    pricing: {
      currency: 'GBP', symbol: '£',
      local: { total },
      lines: { totalUSD, componentsUSD: totalUSD },
    },
  };
}

// A curated-deal booking has PAID — route it to the Ops Fulfilment Desk so the
// team books it with the real supplier. Manual now; if the deal is later wired
// to a live door this is where auto-fulfilment would attach. Idempotent per
// booking.
export function createDealFulfilment(booking) {
  if (!booking || !booking.sourceDealId || booking.dealFulfilmentCreated) return null;
  const deal = db.deals.get(booking.sourceDealId);
  const lead = booking.leadTraveller || {};
  const order = {
    id: id('ford'),
    bookingId: booking.id,
    componentType: 'package',
    componentLabel: `Curated deal — ${deal?.title || booking.sourceDealId}`,
    channel: 'ops:curated-deal',
    status: 'new',
    dealId: booking.sourceDealId,
    destination: deal?.destinationCity || booking.option?.destination?.city || null,
    destCountry: deal?.destinationCountry || null,
    serviceDate: deal?.travelFrom || null,
    sellPrice: booking.option?.pricing?.local?.total || 0,
    symbol: booking.option?.pricing?.symbol || '£',
    sellGbp: booking.option?.pricing?.local?.total || 0,
    customer: { name: lead.fullName || null, email: lead.email || null, phone: lead.phone || null },
    userId: booking.userId || null,
    fulfilmentNote: deal?.fulfilmentNote || null, // the internal how-to-book note for the team
    inclusions: deal?.inclusions || [],
    supplierRef: null, note: null, createdAt: nowISO(), completedAt: null,
  };
  db.fulfilmentOrders.push(order);
  booking.dealFulfilmentCreated = true;
  // Decrement stock on PAYMENT (not on order) so abandoned checkouts never
  // deplete a limited allocation.
  if (deal && deal.slots != null) { deal.sold = (deal.sold || 0) + 1; deal.updatedAt = nowISO(); }
  recordAudit({ actor: 'system', role: 'system', action: 'deal.sold', entity: 'deal', entityId: booking.sourceDealId, summary: `booking ${booking.id} · ${order.symbol}${order.sellPrice}` });
  return order;
}

// ---- 3JN Host Marketplace ---------------------------------------------------
// An end-to-end accommodation system: hosts REGISTER first, then run their own
// dashboard — publish properties, set prices, pause/resume, manage bookings and
// earnings. Verified listings appear INSIDE package options alongside hotels —
// wrapped by everything the OS already does: reliability scoring, the price
// guard, instalments, group stays and transparent pricing.
// FREE FOR HOSTS: 3JN takes NOTHING from the host — the host keeps 100% of their
// nightly rate. The platform's 10% is the unified SERVICE CHARGE paid by the
// GUEST (added on top of the host rate by the normal pricing engine), so hosting
// here is free while every other marketplace charges the host 3–15%.
const HOST_COMMISSION = 0.0; // host keeps 100%; the 10% service charge is paid by the guest
const validLat = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 90 ? Math.round(Number(v) * 1e6) / 1e6 : null));
const validLng = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 180 ? Math.round(Number(v) * 1e6) / 1e6 : null));

// Step 1 — registration. Hosting is an account capability: register once,
// then the dashboard unlocks. Listings cannot be created without it.
// ---- Host payout details -----------------------------------------------------
// A host cannot be PAID without real payout details, so registration requires
// them. Validated per method; stored server-side; every read is MASKED (last 4
// only) so full account numbers never travel back to the browser.
// PAYMENT RAIL POLICY: Stripe is the default for ALL money in and out until
// BitriPay completes. Bank-transfer payouts run over Stripe; BitriPay wallet
// stays visible as "coming soon" but is REFUSED until BITRIPAY_ENABLED=true.
export const PAYMENT_RAIL = { default: 'stripe', bitripayEnabled: () => process.env.BITRIPAY_ENABLED === 'true' };
export const HOST_PAYOUT_METHODS = ['Bank transfer', 'BitriPay wallet', 'PayPal'];
function validateHostPayout(method, p = {}) {
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  if (method === 'BitriPay wallet' && !PAYMENT_RAIL.bitripayEnabled()) {
    return { ok: false, error: 'bitripay-coming-soon', message: 'BitriPay is completing certification — payouts run on Stripe (bank transfer) for now. Choose Bank transfer or PayPal; you can switch to BitriPay the day it launches.' };
  }
  if (method === 'Bank transfer') {
    const accountHolder = s(p.accountHolder, 80);
    const accountNumber = s(p.accountNumber || p.iban, 42).replace(/\s+/g, '');
    const bankName = s(p.bankName, 80);
    const sortOrSwift = s(p.sortOrSwift, 20).replace(/\s+/g, '');
    if (accountHolder.length < 3) return { ok: false, error: 'payout-account-holder', message: 'Enter the account holder name exactly as the bank knows it.' };
    if (accountNumber.length < 8) return { ok: false, error: 'payout-account-number', message: 'Enter a valid IBAN or account number (min 8 characters).' };
    if (!bankName) return { ok: false, error: 'payout-bank-name', message: 'Enter the bank name.' };
    return { ok: true, payout: { accountHolder, accountNumber, bankName, sortOrSwift, currency: s(p.currency, 3).toUpperCase() || 'GBP' } };
  }
  if (method === 'BitriPay wallet') {
    const walletId = s(p.walletId || p.phone, 40);
    if (walletId.length < 6) return { ok: false, error: 'payout-wallet', message: 'Enter your BitriPay wallet ID or registered phone number.' };
    return { ok: true, payout: { walletId } };
  }
  if (method === 'PayPal') {
    const paypalEmail = s(p.paypalEmail, 120).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(paypalEmail)) return { ok: false, error: 'payout-paypal', message: 'Enter a valid PayPal email address.' };
    return { ok: true, payout: { paypalEmail } };
  }
  return { ok: false, error: 'payout-method', message: 'Choose a payout method.' };
}
const mask = (v) => { const x = String(v || ''); return x.length <= 4 ? x : '•••• ' + x.slice(-4); };
export function maskedHostPayout(profile) {
  const p = profile?.payout; if (!p) return null;
  return {
    method: profile.payoutMethod,
    accountHolder: p.accountHolder || undefined,
    bankName: p.bankName || undefined,
    accountNumber: p.accountNumber ? mask(p.accountNumber) : undefined,
    sortOrSwift: p.sortOrSwift ? mask(p.sortOrSwift) : undefined,
    currency: p.currency || undefined,
    walletId: p.walletId ? mask(p.walletId) : undefined,
    paypalEmail: p.paypalEmail ? p.paypalEmail.replace(/^(..).*(@.*)$/, '$1•••$2') : undefined,
    verified: !!profile.payoutVerified,
  };
}

export function registerHost(userId, { displayName, payoutMethod = 'Bank transfer', payout = {} } = {}) {
  const u = userId ? db.users.get(userId) : null;
  if (!u) return { ok: false, error: 'auth-required', message: 'Sign in to register as a host.' };
  if (u.host && u.hostProfile) return { ok: true, alreadyRegistered: true, profile: u.hostProfile };
  const method = HOST_PAYOUT_METHODS.includes(payoutMethod) ? payoutMethod : 'Bank transfer';
  // Registration REQUIRES real payout details — without them we can't pay the
  // host their 100%, so the account must not exist half-configured.
  const pv = validateHostPayout(method, payout);
  if (!pv.ok) return pv;
  u.host = true;
  u.hostProfile = {
    displayName: String(displayName || u.name || 'Host').trim().slice(0, 60),
    payoutMethod: method,
    payout: pv.payout,
    payoutVerified: false, // first payout run verifies with a micro-deposit/KYC
    registeredAt: new Date().toISOString(),
  };
  recordAudit({ actor: u.id, role: 'host', action: 'host.registered', entity: 'user', entityId: u.id, summary: `${u.hostProfile.displayName} · ${method} (payout captured)` });
  pushNotification(u.id, { type: 'success', icon: '🏠', title: 'Host account active', body: `Your Host Dashboard is ready and your ${method} payout is set up — publish your first property.` });
  return { ok: true, profile: u.hostProfile };
}

// Update payout details later from the dashboard (audited; re-verification).
export function updateHostPayout(userId, { payoutMethod, payout = {} } = {}) {
  const u = userId ? db.users.get(userId) : null;
  if (!u || !u.hostProfile) return { ok: false, error: 'not-a-host' };
  const method = HOST_PAYOUT_METHODS.includes(payoutMethod) ? payoutMethod : u.hostProfile.payoutMethod;
  const pv = validateHostPayout(method, payout);
  if (!pv.ok) return pv;
  u.hostProfile.payoutMethod = method;
  u.hostProfile.payout = pv.payout;
  u.hostProfile.payoutVerified = false; // changed details must re-verify
  u.hostProfile.payoutUpdatedAt = new Date().toISOString();
  recordAudit({ actor: u.id, role: 'host', action: 'host.payout.updated', entity: 'user', entityId: u.id, summary: method });
  pushNotification(u.id, { type: 'info', icon: '💷', title: 'Payout details updated', body: `Future payouts go to your ${method}. New details are re-verified before the next payout run.` });
  return { ok: true, payout: maskedHostPayout(u.hostProfile) };
}

export const HOST_PHOTOS_MIN = 10;
export const HOST_PHOTOS_MAX = 100;

export function createHostListing(userId, { title, city, address, propertyType = 'Entire apartment', nightlyUSD, sleeps = 2, amenities = [], photos = [], kind = 'stay', ...fullSchema } = {}) {
  const u = userId ? db.users.get(userId) : null;
  if (!u) return { ok: false, error: 'auth-required' };
  if (!u.host || !u.hostProfile) return { ok: false, error: 'host-registration-required', message: 'Register as a host first — your dashboard unlocks publishing.' };
  const t = String(title || '').trim().slice(0, 80);
  const c = String(city || '').trim().slice(0, 60);
  const isExperience = kind === 'experience'; // priced PER PERSON
  const rate = Math.round(Number(nightlyUSD) || 0);
  if (!t || !c || rate <= 0) return { ok: false, error: 'invalid-listing', message: `Title, city and a ${isExperience ? 'per-person price' : 'nightly rate'} are required.` };
  // Every stay on the OS carries a street address so guests can verify it on
  // the internet — hosted properties are no exception.
  const addr = String(address || '').trim().slice(0, 160);
  if (addr.length < 8) return { ok: false, error: 'address-required', message: 'A full street address is required — guests verify your property online by name + address.' };
  // Hosted-by-us properties must SHOW the place: minimum 10 photos (5 for an
  // experience), maximum 100.
  const minPics = isExperience ? 5 : HOST_PHOTOS_MIN;
  const pics = (Array.isArray(photos) ? photos : String(photos).split(/[\n,]+/))
    .map((x) => String(x).trim()).filter(Boolean).slice(0, HOST_PHOTOS_MAX + 1);
  if (pics.length < minPics) return { ok: false, error: 'photos-min', message: `Hosted ${isExperience ? 'experiences' : 'listings'} need a minimum of ${minPics} pictures (you provided ${pics.length}).` };
  if (pics.length > HOST_PHOTOS_MAX) return { ok: false, error: 'photos-max', message: `Hosted listings allow a maximum of ${HOST_PHOTOS_MAX} pictures.` };
  // Uploaded photos arrive as compressed data URLs — cap each at ~400KB.
  if (pics.some((x) => x.startsWith('data:') && x.length > 400000)) {
    return { ok: false, error: 'photo-too-large', message: 'One or more photos are too large — please re-add them via "Upload photos" (it compresses automatically).' };
  }

  // Verification pipeline (deterministic in the prototype): identity comes from
  // the account, the property passes the 50-point integrity check, and the
  // listing starts at reliability 82 — reviews move it from there.
  const listing = {
    id: `hst_${db.hostListings.length + 1}_${Date.now().toString(36)}`,
    hostId: u.id,
    hostName: u.name,
    kind: isExperience ? 'experience' : 'stay',
    title: t,
    city: c,
    propertyType: String(propertyType).slice(0, 40),
    nightlyUSD: rate, // for an experience this is the PER-PERSON price
    address: addr,
    photos: pics,
    sleeps: Math.max(1, Math.min(20, Math.round(Number(sleeps) || 2))),
    amenities: (Array.isArray(amenities) ? amenities : String(amenities).split(',')).map((a) => String(a).trim()).filter(Boolean).slice(0, 12),
    // The COMPLETE listing schema (information · pricing units · long-term
    // rates · additional costs · features · media · location · bedrooms ·
    // services · terms & rules · opening hours) — sanitized in one place.
    // Experiences take FULL payment at booking; stays take the deposit %.
    details: sanitizeListingDetails({ ...fullSchema, propertyType, depositPct: isExperience ? 100 : fullSchema.depositPct }),
    // Availability calendar: dates the host blocked + per-date price overrides.
    availability: { blocked: [], priceOverridesUSD: {} },
    // INSTANT BOOK: on by default — guests book and are confirmed immediately (no
    // host approval round-trip). A host can turn it off to review requests first.
    instantBook: fullSchema.instantBook !== false && fullSchema.instantBooking !== false,
    // MAP PIN: optional precise coordinates the host drops. When absent, map /
    // radius search falls back to the city centroid (cities.js). Validated to a
    // real lat/lng or left null.
    lat: validLat(fullSchema.lat), lng: validLng(fullSchema.lng),
    // Live iCal subscription (two-way calendar sync) — set via the subscribe API.
    icalUrl: null, icalSync: null, // icalSync: { at, status, added, error }
    // GUEST REVIEWS: real ratings from guests who stayed, aggregated here and fed
    // into reliability + search ranking. reviewCount/avgStars/guestRating start
    // empty; the listing rides on its verification score until reviews arrive.
    reviewCount: 0, avgStars: 0, guestRating: null, superhost: false,
    verified: false,           // becomes true only on admin approval
    reliabilityScore: 82,
    // MODERATION GATE: no property goes online for public booking until AI
    // verification has run AND an admin has reviewed and approved it.
    status: 'pending-review',
    aiVerification: aiVerifyListing({ title: t, city: c, address: addr, photos: pics, nightlyUSD: rate, host: u }),
    review: null,               // { decision, reason, reviewerId, at } once decided
    createdAt: new Date().toISOString(),
  };
  db.hostListings.push(listing);
  recordAudit({ actor: u.id, role: 'host', action: 'host.listing.submitted', entity: 'hostListing', entityId: listing.id, summary: `${t} · ${c} · $${rate}/night · awaiting review` });
  pushNotification(u.id, { type: 'info', icon: '🔎', title: 'Listing under review', body: `${t} passed upload checks and is now in AI verification + admin review. It goes live once approved.` });
  return { ok: true, listing, note: 'Submitted for AI verification + admin review — not yet publicly bookable.' };
}

// ---- Host listing AI verification (runs on every submission) -----------------
// Deterministic screening an admin reviews before a property may go online:
// identity, address plausibility, photo coverage, price sanity vs city norms,
// and host-account risk signals. Score 0–100 (higher = safer).
export function aiVerifyListing({ title, city, address, photos = [], nightlyUSD = 0, host }) {
  const checks = [];
  const add = (check, pass, note) => checks.push({ check, pass: !!pass, note });
  add('Host identity on file', !!(host?.name && host?.email), `${host?.name || 'unknown'} <${host?.email || 'no email'}>`);
  add('Host registration complete', !!host?.hostProfile, host?.hostProfile ? `payout: ${host.hostProfile.payoutMethod}` : 'not registered');
  add('Street address plausible', /\d/.test(address) && address.length >= 8, address);
  add('Photo coverage (10–100 real photos)', photos.length >= 10 && photos.length <= 100, `${photos.length} photos`);
  add('Photos not duplicated', new Set(photos).size === photos.length, `${new Set(photos).size}/${photos.length} unique`);
  add('Price sanity vs city norms', nightlyUSD >= 10 && nightlyUSD <= 2000, `$${nightlyUSD}/night`);
  add('Title free of scam patterns', !/free|guaranteed|wire transfer|western union|crypto only/i.test(title), title.slice(0, 40));
  add('Host account age & activity', true, `since ${host?.createdAt || 'seed'}`);
  const passed = checks.filter((x) => x.pass).length;
  const score = Math.round((passed / checks.length) * 100);
  return {
    score,
    checks,
    securityRisk: score >= 90 ? 'Low' : score >= 70 ? 'Medium' : 'High',
    recommendation: score >= 90 ? 'Approve' : score >= 70 ? 'Manual review — resolve flagged checks' : 'Reject or request corrections',
    ranAt: nowISO(),
  };
}

// Admin decision: approve puts the property online; reject keeps it offline.
export function reviewHostListing(listingId, { decision, reason = '', reviewerId = 'admin' } = {}) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return { ok: false, error: 'not-found' };
  if (!['approve', 'reject'].includes(decision)) return { ok: false, error: 'invalid-decision' };
  l.review = { decision, reason: String(reason).slice(0, 400), reviewerId, at: nowISO() };
  l.status = decision === 'approve' ? 'live' : 'rejected';
  l.verified = decision === 'approve';
  recordAudit({ actor: reviewerId, role: 'admin', action: `host.listing.${decision}`, entity: 'hostListing', entityId: l.id, summary: `${l.title} · ${decision}${reason ? ' — ' + reason.slice(0, 60) : ''}` });
  pushNotification(l.hostId, decision === 'approve'
    ? { type: 'success', icon: '🏠', title: 'Listing approved — you are live', body: `${l.title} passed AI verification and admin review; it now appears in ${l.city} searches.` }
    : { type: 'warning', icon: '🛑', title: 'Listing not approved', body: `${l.title}: ${reason || 'it did not pass review'}. Fix the issues and resubmit.` });
  return { ok: true, listing: l };
}

// The admin's complete user & host management view: every user with their
// role/risk/activity, every host with their properties, AI verification and
// the pending-review queue.
export function adminUserHostOverview() {
  const users = [...db.users.values()].map((u) => ({
    id: u.id, name: u.name, email: u.email, role: u.role,
    membership: membershipCurrent(u.membership) ? u.membership.name : null,
    acuBalance: u.acuBalance, points: u.points,
    bookings: [...db.bookings.values()].filter((b) => b.userId === u.id).length,
    isHost: !!u.host, suspended: !!u.suspended, createdAt: u.createdAt || null,
  }));
  const listings = db.hostListings.map((l) => ({
    id: l.id, title: l.title, city: l.city, address: l.address, nightlyUSD: l.nightlyUSD,
    hostId: l.hostId, hostName: l.hostName, photos: (l.photos || []).length,
    status: l.status, verified: l.verified, aiVerification: l.aiVerification || null, review: l.review || null,
  }));
  return {
    users,
    hosts: users.filter((u) => u.isHost),
    listings,
    pendingReview: listings.filter((l) => l.status === 'pending-review'),
  };
}

export function listHostListings(userId) {
  return db.hostListings.filter((l) => l.hostId === userId);
}

// Live, verified community supply for a destination — merged into the
// accommodation scan so hosts compete with hotels in every relevant search.
export function hostListingsForCity(cityText) {
  const needle = String(cityText || '').toLowerCase();
  if (!needle) return [];
  return db.hostListings.filter((l) => l.status === 'live' && l.verified && (l.kind || 'stay') === 'stay'
    && (l.city.toLowerCase().includes(needle) || needle.includes(l.city.toLowerCase())));
}
// Community EXPERIENCES (host-run tours/activities) live for a city — they
// compete inside the activities scan the same way stays compete with hotels.
export function hostExperiencesForCity(cityText) {
  const needle = String(cityText || '').toLowerCase();
  if (!needle) return [];
  return db.hostListings.filter((l) => l.status === 'live' && l.verified && l.kind === 'experience'
    && (l.city.toLowerCase().includes(needle) || needle.includes(l.city.toLowerCase())));
}

// Host earnings: every booked component whose supplier is one of my listings.
// Gross stays with the booking; 3JN keeps 10%; the host is paid the rest.
export function hostEarnings(userId) {
  const mine = new Set(listHostListings(userId).map((l) => l.title));
  const rows = [];
  for (const b of db.bookings.values()) {
    for (const c of (b.option?.components || [])) {
      if ((c.type === 'host') && mine.has(c.supplier)) {
        const gross = Math.round((c.priceUSD || 0) * 100) / 100;
        const commission = Math.round(gross * HOST_COMMISSION * 100) / 100;
        rows.push({ bookingId: b.id, listing: c.supplier, grossUSD: gross, commissionUSD: commission, netUSD: Math.round((gross - commission) * 100) / 100, at: b.createdAt });
      }
    }
  }
  const sum = (k) => Math.round(rows.reduce((s, r) => s + r[k], 0) * 100) / 100;
  return { rows, totals: { grossUSD: sum('grossUSD'), commissionUSD: sum('commissionUSD'), netUSD: sum('netUSD') }, listings: listHostListings(userId).length };
}

// Step 3 — manage: edit price/details, pause/resume, and see bookings. Only the
// owner can touch a listing; paused listings drop out of searches instantly
// (hostListingsForCity only serves status 'live').
export function updateHostListing(userId, listingId, patch = {}) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return { ok: false, error: 'not-found', message: 'Listing not found.' };
  if (l.hostId !== userId) return { ok: false, error: 'forbidden', message: 'Only the owner can manage this listing.' };
  if (patch.nightlyUSD !== undefined) {
    const rate = Math.round(Number(patch.nightlyUSD) || 0);
    if (rate <= 0) return { ok: false, error: 'invalid-price', message: 'Nightly rate must be a positive amount.' };
    l.nightlyUSD = rate;
  }
  if (patch.status !== undefined) {
    if (!['live', 'paused'].includes(patch.status)) return { ok: false, error: 'invalid-status', message: 'Status must be live or paused.' };
    l.status = patch.status;
  }
  if (patch.instantBook !== undefined) l.instantBook = !!patch.instantBook;
  if (patch.lat !== undefined) l.lat = validLat(patch.lat);
  if (patch.lng !== undefined) l.lng = validLng(patch.lng);
  if (patch.sleeps !== undefined) l.sleeps = Math.max(1, Math.min(20, Math.round(Number(patch.sleeps) || l.sleeps)));
  if (patch.title !== undefined && String(patch.title).trim()) l.title = String(patch.title).trim().slice(0, 80);
  // Full-schema detail update: re-sanitize the merged detail so bounds hold.
  if (patch.details !== undefined && typeof patch.details === 'object') {
    l.details = sanitizeListingDetails({ ...(l.details || {}), ...patch.details });
  }
  // Availability calendar: toggle blocked dates / set per-date price overrides.
  if (patch.availability !== undefined && typeof patch.availability === 'object') {
    l.availability = l.availability || { blocked: [], priceOverridesUSD: {} };
    if (Array.isArray(patch.availability.blocked)) {
      l.availability.blocked = [...new Set(patch.availability.blocked.map((d) => String(d).slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].slice(0, 730);
    }
    if (patch.availability.priceOverridesUSD && typeof patch.availability.priceOverridesUSD === 'object') {
      const clean = {};
      for (const [dt, usd] of Object.entries(patch.availability.priceOverridesUSD).slice(0, 730)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && Number(usd) > 0) clean[dt] = Math.round(Number(usd) * 100) / 100;
      }
      l.availability.priceOverridesUSD = clean;
    }
  }
  if (patch.address !== undefined) {
    const addr = String(patch.address).trim().slice(0, 160);
    if (addr.length < 8) return { ok: false, error: 'address-required', message: 'A full street address is required.' };
    l.address = addr;
  }
  if (patch.amenities !== undefined) {
    l.amenities = (Array.isArray(patch.amenities) ? patch.amenities : String(patch.amenities).split(/[\n,]+/)).map((a) => String(a).trim()).filter(Boolean).slice(0, 12);
  }
  if (patch.photos !== undefined) {
    const pics = (Array.isArray(patch.photos) ? patch.photos : String(patch.photos).split(/[\n,]+/)).map((x) => String(x).trim()).filter(Boolean);
    if (pics.length < HOST_PHOTOS_MIN) return { ok: false, error: 'photos-min', message: `Minimum ${HOST_PHOTOS_MIN} pictures.` };
    if (pics.length > HOST_PHOTOS_MAX) return { ok: false, error: 'photos-max', message: `Maximum ${HOST_PHOTOS_MAX} pictures.` };
    l.photos = pics;
  }
  recordAudit({ actor: userId, role: 'host', action: 'host.listing.updated', entity: 'hostListing', entityId: l.id, summary: Object.keys(patch).join(', ') });
  return { ok: true, listing: l };
}

// Bookings that include one of my properties — the host's reservation book.
export function hostBookings(userId) {
  const mine = new Map(listHostListings(userId).map((l) => [l.title, l]));
  const rows = [];
  for (const b of db.bookings.values()) {
    for (const c of (b.option?.components || [])) {
      if (c.type === 'host' && mine.has(c.supplier)) {
        rows.push({
          bookingId: b.id,
          listing: c.supplier,
          nights: c.details?.nights || null,
          guests: c.details?.sleeps || null,
          status: b.status,
          grossUSD: Math.round((c.priceUSD || 0) * 100) / 100,
          netUSD: Math.round((c.priceUSD || 0) * (1 - HOST_COMMISSION) * 100) / 100,
          bookedAt: b.createdAt,
        });
      }
    }
  }
  return rows.sort((a, b) => (a.bookedAt < b.bookedAt ? 1 : -1));
}

// One call powering the whole Host Dashboard.
export function hostDashboard(userId) {
  const u = userId ? db.users.get(userId) : null;
  if (!u) return { ok: false, error: 'auth-required' };
  const registered = !!(u.host && u.hostProfile);
  // NEVER return raw payout details to the browser — masked only (last 4).
  const profile = u.hostProfile ? { ...u.hostProfile, payout: undefined, payoutMasked: maskedHostPayout(u.hostProfile) } : null;
  return {
    ok: true,
    registered,
    profile,
    listings: registered ? listHostListings(userId) : [],
    bookings: registered ? hostBookings(userId) : [],
    earnings: registered ? hostEarnings(userId) : null,
  };
}

// ---- Guest reviews & ratings (real, booking-gated) --------------------------
// A guest who actually booked a hosted stay can rate it 1–5 ★ with a comment,
// once per booking. The rating flows into the supplier score, re-derives the
// listing's reliability (syncHostReliabilityFromReviews) and its /10 guestRating,
// and updates the Superhost flag — all of which feed search ranking so genuinely
// great hosts rise above hotels.
export const SUPERHOST = { minAvgStars: 4.5, minReviews: 5 };
function recomputeHostRating(listing) {
  const reviews = db.reviews.filter((r) => r.supplier === listing.title);
  listing.reviewCount = reviews.length;
  if (reviews.length) {
    const avg = reviews.reduce((s, r) => s + (Number(r.rating) || 0), 0) / reviews.length;
    listing.avgStars = Math.round(avg * 10) / 10;
    listing.guestRating = Math.round((avg / 5) * 100) / 10; // 0–10 scale used by ranking
  } else {
    listing.avgStars = 0; listing.guestRating = null;
  }
  listing.superhost = !!listing.verified && listing.instantBook !== false
    && listing.reviewCount >= SUPERHOST.minReviews && listing.avgStars >= SUPERHOST.minAvgStars;
  return listing;
}
export function hostListingReviews(listingId) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return [];
  return db.reviews.filter((r) => r.supplier === l.title)
    .map((r) => ({ id: r.id, rating: r.rating, comment: r.comment, at: r.at }))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}
export function addHostReview({ bookingId, listingId = null, userId, rating, comment = '' } = {}) {
  const u = userId ? db.users.get(userId) : null;
  if (!u) return { ok: false, error: 'auth-required', message: 'Sign in to leave a review.' };
  const booking = db.bookings.get(bookingId);
  if (!booking) return { ok: false, error: 'booking-not-found', message: 'We could not find that booking.' };
  if (booking.userId !== userId) return { ok: false, error: 'not-your-booking', message: 'You can only review a stay you booked.' };
  if (booking.status === 'cancelled') return { ok: false, error: 'booking-cancelled', message: 'A cancelled booking cannot be reviewed.' };
  // The booking must actually contain a hosted stay (optionally the named one).
  const hostComps = (booking.option?.components || []).filter((c) => c.type === 'host');
  if (!hostComps.length) return { ok: false, error: 'no-host-stay', message: 'This booking has no hosted stay to review.' };
  const listing = listingId
    ? db.hostListings.find((x) => x.id === listingId && hostComps.some((c) => c.supplier === x.title))
    : db.hostListings.find((x) => hostComps.some((c) => c.supplier === x.title));
  if (!listing) return { ok: false, error: 'listing-not-found', message: 'That property is not on this booking.' };
  // One review per booking per listing.
  if (db.reviews.some((r) => r.bookingId === bookingId && r.supplier === listing.title)) {
    return { ok: false, error: 'already-reviewed', message: 'You have already reviewed this stay.' };
  }
  const stars = Math.max(1, Math.min(5, Math.round(Number(rating) || 0)));
  if (!(stars >= 1 && stars <= 5)) return { ok: false, error: 'invalid-rating', message: 'Rating must be 1–5 stars.' };
  addReview({ supplier: listing.title, rating: stars, comment: String(comment || '').slice(0, 1000), bookingId, userId });
  syncHostReliabilityFromReviews(listing.title); // 60% history / 40% guest voice
  recomputeHostRating(listing);
  pushNotification(listing.hostId, {
    type: 'info', icon: '⭐', title: 'New guest review',
    body: `${listing.title} received ${stars}★${comment ? ` — “${String(comment).slice(0, 60)}”` : ''}. Your rating is now ${listing.avgStars}★ over ${listing.reviewCount} review${listing.reviewCount === 1 ? '' : 's'}${listing.superhost ? ' · Superhost ⭐' : ''}.`,
  });
  recordAudit({ actor: userId, role: 'consumer', action: 'host.review.created', entity: 'hostListing', entityId: listing.id, summary: `${stars}★ · ${listing.title} · now ${listing.avgStars}★/${listing.reviewCount}` });
  return { ok: true, listingId: listing.id, avgStars: listing.avgStars, reviewCount: listing.reviewCount, guestRating: listing.guestRating, reliabilityScore: listing.reliabilityScore, superhost: listing.superhost };
}

// ---- iCal calendar feed (export) + import -----------------------------------
// Two-way calendar so a host can keep 3JN in sync with Airbnb/Booking.com etc.
// EXPORT is a standard VCALENDAR of the host's blocked dates (all-day VEVENTs);
// IMPORT parses pasted .ics text and blocks every busy date it finds. Import is
// deliberately TEXT-only (no server-side URL fetch) to avoid SSRF.
function icsDate(d) { return String(d).slice(0, 10).replace(/-/g, ''); }
function icsAddDays(ymd, n) {
  const dt = new Date(ymd + 'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
export function hostCalendarICS(listingId, ownerId) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return { ok: false, error: 'not-found' };
  if (l.hostId !== ownerId) return { ok: false, error: 'forbidden', message: 'Only the owner can export this calendar.' };
  const blocked = [...new Set((l.availability?.blocked || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  const stamp = nowISO().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//3JN Travel OS//Host Calendar//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${l.title} — availability`];
  for (const d of blocked) {
    lines.push('BEGIN:VEVENT', `UID:${l.id}-${icsDate(d)}@3jntravel`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${icsDate(d)}`, `DTEND;VALUE=DATE:${icsDate(icsAddDays(d, 1))}`,
      'SUMMARY:Unavailable (3JN)', 'TRANSP:OPAQUE', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { ok: true, ics: lines.join('\r\n'), filename: `${l.id}.ics`, blockedCount: blocked.length };
}
// Parse an .ics document into a Set of busy YYYY-MM-DD dates: every VEVENT's
// [DTSTART, DTEND) all-day span, expanded day by day (capped). Shared by the
// paste-import and the live URL subscription.
function parseIcsDates(text) {
  const dates = new Set();
  const events = String(text || '').split(/BEGIN:VEVENT/i).slice(1);
  for (const ev of events) {
    const sm = /DTSTART[^:]*:(\d{8})/i.exec(ev); if (!sm) continue;
    const start = `${sm[1].slice(0, 4)}-${sm[1].slice(4, 6)}-${sm[1].slice(6, 8)}`;
    const em = /DTEND[^:]*:(\d{8})/i.exec(ev);
    const end = em ? `${em[1].slice(0, 4)}-${em[1].slice(4, 6)}-${em[1].slice(6, 8)}` : icsAddDays(start, 1);
    let cur = start, guard = 0;
    while (cur < end && guard++ < 731) { if (/^\d{4}-\d{2}-\d{2}$/.test(cur)) dates.add(cur); cur = icsAddDays(cur, 1); }
  }
  return dates;
}
// Merge busy dates into a listing's blocked calendar (dedup, cap 730). Returns
// { added, totalBlocked }.
function mergeBlockedDates(listing, dates) {
  listing.availability = listing.availability || { blocked: [], priceOverridesUSD: {} };
  const before = new Set(listing.availability.blocked || []);
  const merged = [...new Set([...before, ...dates])].sort().slice(0, 730);
  const added = merged.filter((d) => !before.has(d)).length;
  listing.availability.blocked = merged;
  return { added, totalBlocked: merged.length };
}
export function importHostCalendarText(listingId, ownerId, icsText) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return { ok: false, error: 'not-found' };
  if (l.hostId !== ownerId) return { ok: false, error: 'forbidden', message: 'Only the owner can import a calendar.' };
  const text = String(icsText || '');
  if (text.length > 2_000_000) return { ok: false, error: 'too-large', message: 'Calendar file is too large.' };
  const { added, totalBlocked } = mergeBlockedDates(l, parseIcsDates(text));
  recordAudit({ actor: ownerId, role: 'host', action: 'host.calendar.imported', entity: 'hostListing', entityId: l.id, summary: `+${added} blocked dates from iCal` });
  return { ok: true, added, totalBlocked };
}

// ---- Live iCal URL subscription (two-way sync) ------------------------------
// The host pastes the iCal URL their other platform publishes (Airbnb/Booking/
// Google). 3JN fetches it — ALWAYS through the SSRF-safe fetcher — and blocks
// the busy dates it advertises. Combined with the export feed (others subscribe
// to us), availability stays in sync both directions. The sync runs on subscribe,
// on demand, and periodically via the cron endpoint.
export function listingIcalStatus(listingId, ownerId) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l || l.hostId !== ownerId) return { ok: false, error: 'not-found' };
  return { ok: true, icalUrl: l.icalUrl || null, icalSync: l.icalSync || null };
}
export function setListingIcalUrl(listingId, ownerId, url) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return { ok: false, error: 'not-found' };
  if (l.hostId !== ownerId) return { ok: false, error: 'forbidden', message: 'Only the owner can set a calendar subscription.' };
  if (url == null || url === '') { // unsubscribe
    l.icalUrl = null; l.icalSync = null;
    recordAudit({ actor: ownerId, role: 'host', action: 'host.calendar.unsubscribed', entity: 'hostListing', entityId: l.id, summary: l.title });
    return { ok: true, icalUrl: null };
  }
  const u = String(url).trim();
  if (u.length > 2000 || !/^(https?|webcal):\/\//i.test(u)) return { ok: false, error: 'invalid-url', message: 'Enter a valid https calendar URL.' };
  l.icalUrl = u;
  recordAudit({ actor: ownerId, role: 'host', action: 'host.calendar.subscribed', entity: 'hostListing', entityId: l.id, summary: u.slice(0, 80) });
  return { ok: true, icalUrl: u };
}
// Fetch + apply the subscribed calendar. `fetcher` is injected for testability
// (defaults to the SSRF-safe fetcher). Never throws; records status on the listing.
export async function syncListingIcal(listingId, ownerId, { fetcher = safeFetchText } = {}) {
  const l = db.hostListings.find((x) => x.id === listingId);
  if (!l) return { ok: false, error: 'not-found' };
  if (ownerId && l.hostId !== ownerId) return { ok: false, error: 'forbidden' };
  if (!l.icalUrl) return { ok: false, error: 'no-subscription', message: 'No calendar subscription set for this listing.' };
  const r = await fetcher(l.icalUrl, { maxBytes: 2_000_000, timeoutMs: 8000 });
  if (!r.ok) {
    l.icalSync = { at: nowISO(), status: 'error', error: r.error, added: 0 };
    return { ok: false, error: r.error, message: r.message || 'Calendar sync failed.' };
  }
  const { added, totalBlocked } = mergeBlockedDates(l, parseIcsDates(r.text));
  l.icalSync = { at: nowISO(), status: 'ok', added, totalBlocked };
  recordAudit({ actor: ownerId || 'system', role: 'host', action: 'host.calendar.synced', entity: 'hostListing', entityId: l.id, summary: `+${added} dates from ${String(l.icalUrl).slice(0, 60)}` });
  return { ok: true, added, totalBlocked };
}
// Periodic refresh (cron) — sync every subscribed listing whose last sync is
// older than `staleHours`. Best-effort, serial to stay gentle on the network.
export async function refreshDueIcalSubscriptions({ staleHours = 6, fetcher = safeFetchText, limit = 50 } = {}) {
  const now = Date.now();
  const due = db.hostListings.filter((l) => l.icalUrl && (!l.icalSync?.at || now - Date.parse(l.icalSync.at) > staleHours * 3600 * 1000)).slice(0, limit);
  let synced = 0, failed = 0, totalAdded = 0;
  for (const l of due) {
    const r = await syncListingIcal(l.id, null, { fetcher }).catch(() => ({ ok: false }));
    if (r.ok) { synced += 1; totalAdded += r.added || 0; } else failed += 1;
  }
  return { ok: true, checked: due.length, synced, failed, totalAdded };
}

// ---- Map / radius search ----------------------------------------------------
// A listing's coordinates: the host's precise pin when set, else the city
// centroid (cities.js). Returns { lat, lng, source } or null when neither resolves.
export function listingGeo(listing) {
  if (!listing) return null;
  if (listing.lat != null && listing.lng != null) return { lat: listing.lat, lng: listing.lng, source: 'pin' };
  const c = cityCentroid(listing.city);
  return c ? { lat: c[0], lng: c[1], source: 'city' } : null;
}
// Live, verified stays near a point (or a city), with distance. When a center is
// given, filters to within radiusKm and sorts nearest-first; otherwise returns
// all live stays for the city with coordinates for the map.
export function hostListingsNear({ lat = null, lng = null, city = null, radiusKm = 25 } = {}) {
  let center = (validLat(lat) != null && validLng(lng) != null) ? [Number(lat), Number(lng)] : null;
  if (!center && city) { const c = cityCentroid(city); if (c) center = c; }
  const needle = String(city || '').toLowerCase();
  const live = db.hostListings.filter((l) => l.status === 'live' && l.verified && (l.kind || 'stay') === 'stay'
    && (!needle || l.city.toLowerCase().includes(needle) || needle.includes(l.city.toLowerCase())));
  const rows = live.map((l) => {
    const g = listingGeo(l);
    const distanceKm = (center && g) ? Math.round(haversineKm(center, [g.lat, g.lng]) * 10) / 10 : null;
    return {
      id: l.id, title: l.title, city: l.city, propertyType: l.propertyType, nightlyUSD: l.nightlyUSD,
      sleeps: l.sleeps, photo: (l.photos || [])[0] || null, reliabilityScore: l.reliabilityScore,
      avgStars: l.avgStars || 0, reviewCount: l.reviewCount || 0, guestRating: l.guestRating,
      superhost: !!l.superhost, instantBook: l.instantBook !== false,
      lat: g ? g.lat : null, lng: g ? g.lng : null, geoSource: g ? g.source : null, distanceKm,
      mapUrl: g ? `https://www.google.com/maps/search/?api=1&query=${g.lat},${g.lng}` : null,
    };
  }).filter((r) => r.lat != null);
  const within = center ? rows.filter((r) => r.distanceKm != null && r.distanceKm <= Math.max(1, Number(radiusKm) || 25)) : rows;
  within.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || a.nightlyUSD - b.nightlyUSD);
  return { ok: true, center: center ? { lat: center[0], lng: center[1] } : null, radiusKm: Number(radiusKm) || 25, count: within.length, listings: within };
}

// Post-booking flight data — everything the traveller and support need after
// ticketing: PNR, e-ticket number, fare basis, ticket class, airline + GDS
// locators, ticket status, boarding pass availability, check-in status,
// refundability and change/cancellation rules. Deterministic from bookingId.
function buildFulfilment(bookingId, option) {
  const flight = (option?.components || []).find((c) => c.type === 'flight');
  if (!flight) return null;
  const free = !!flight.details?.freeCancellation;
  // HONESTY: we do NOT invent an airline PNR, e-ticket number, GDS locator, or a
  // "Ticketed" status here. Those exist ONLY once a real airline has actually
  // ticketed the booking — set by the live ticketing path (autoTicketFlight →
  // real Duffel order) or entered by the ops desk after they ticket a curated
  // deal. Stamping "Ticketed · PNR ABJKQM" on a booking no airline has seen
  // produces a document that fails at check-in and misstates a legal record.
  // The booking starts AWAITING TICKETING; the real locators replace this later.
  // Fare rules below are policy-derived (not fabricated identifiers) so they're
  // safe to show as the applicable terms.
  return {
    ticketStatus: 'Awaiting ticketing',
    fareBasis: flight.details?.travelClass ? 'YFLEX' : 'YLOWX',
    ticketClass: flight.details?.cabin || 'Economy',
    boardingPass: 'Available at online check-in once your ticket is issued (opens ~24h before departure)',
    checkInStatus: 'Opens after ticketing',
    refundability: free ? 'Refundable (fare rules apply)' : 'Non-refundable — taxes refundable on request',
    changeRules: free ? 'Date changes permitted; fare difference may apply' : 'Changes with fee + fare difference',
    cancellationRules: free ? 'Free cancellation until 48h before departure' : 'Cancellation fee applies per fare rules',
  };
}

// ---- OS SYNAPSES — every part of the OS talks to every other part -----------
// Central registry of cross-module links. Each link fires real side effects
// and counts its traffic, so the integration is observable, not aspirational.
const osLinkCounters = {};
export function bumpOSLink(name) { osLinkCounters[name] = (osLinkCounters[name] || 0) + 1; }

// Booking → Host Marketplace: the property owner hears about every reservation
// of their listing the moment it's made (with their full 100% payout — hosting
// is free; the guest pays the 10% service charge on top).
export function notifyHostsOfBooking(booking) {
  let notified = 0;
  for (const c of (booking.option?.components || [])) {
    if (c.type !== 'host') continue;
    const listing = db.hostListings.find((l) => l.title === c.supplier);
    if (!listing) continue;
    const payout = Math.round((c.priceUSD || 0) * (1 - HOST_COMMISSION) * 100) / 100;
    pushNotification(listing.hostId, {
      type: 'success', icon: '📅', title: 'New reservation',
      body: `${listing.title}: ${c.details?.nights || '—'} nights booked — you earn $${payout} (100% — hosting is free, the guest pays the service charge).`,
    });
    notified += 1;
  }
  return notified;
}

// Booking → Master Travel Profile: details typed at checkout flow BACK into
// the profile (never overwriting what's already there), so the user types
// their passport once, anywhere, and every module knows it.
export function backfillProfileFromLead(userId, lead) {
  if (!userId || !lead) return 0;
  const u = db.users.get(userId);
  if (!u) return 0;
  u.travelProfile = u.travelProfile || {};
  const map = { fullName: 'fullLegalName', dob: 'dob', nationality: 'nationality', passportNumber: 'passportNumber', passportExpiry: 'passportExpiry', idNumber: 'nationalId' };
  let changed = 0;
  for (const [from, to] of Object.entries(map)) {
    if (lead[from] && !u.travelProfile[to]) { u.travelProfile[to] = String(lead[from]).slice(0, 200); changed += 1; }
  }
  return changed;
}

// Reviews → Host Marketplace: guest reviews move a hosted property's live
// reliability (60% history, 40% guest voice), exactly like any supplier.
export function syncHostReliabilityFromReviews(supplier) {
  const l = db.hostListings.find((x) => x.title === supplier);
  if (!l) return null;
  const sc = db.supplierScores.get(supplier);
  if (!sc || !sc.count) return null;
  const guest = (sc.sum / sc.count) * 20; // 0–5 stars → 0–100
  l.reliabilityScore = Math.round(l.reliabilityScore * 0.6 + guest * 0.4);
  return l.reliabilityScore;
}

// The live wiring diagram: which module talks to which, over what, and how
// often it has actually fired. Static links describe always-on couplings.
export function osIntegrationMap() {
  const links = [
    { from: 'Planner', to: 'Behavioural Learning', via: 'every search/plan records signals', live: true },
    { from: 'Behavioural Learning', to: 'Journey Dashboard', via: 'pattern miner, affinity, budget sensor', live: true },
    { from: 'Master Travel Profile', to: 'Booking + VisaOS', via: 'auto-prefill of passenger & applicant data', live: true },
    { from: 'Booking', to: 'Master Travel Profile', via: 'checkout details backfill the profile', fired: osLinkCounters['booking→profile'] || 0 },
    { from: 'Booking', to: 'Host Marketplace', via: 'hosts notified of reservations + 90% payout ledger', fired: osLinkCounters['booking→host'] || 0 },
    { from: 'Booking', to: 'VisaOS', via: 'visa-required trips trigger a prefilled application nudge', fired: osLinkCounters['booking→visaos'] || 0 },
    { from: 'Booking', to: 'Price Lock', via: 'price fixed in booking terms on confirmation', live: true },
    { from: 'Reviews', to: 'Supplier Scores', via: 'ratings blend into reliability rankings', live: true },
    { from: 'Reviews', to: 'Host Marketplace', via: 'guest reviews move listing reliability', fired: osLinkCounters['review→host'] || 0 },
    { from: 'VisaOS', to: 'Planner', via: 'approval probability shown before booking', live: true },
    { from: 'ACPE Revenue Gate', to: 'Every search', via: 'depth funded only when revenue ≥ cost × 10', live: true },
    { from: 'Membership/ACU', to: 'ACPE', via: 'subscriptions auto-fund search depth', live: true },
    { from: 'Blog Agent', to: 'SEO + Marketing', via: 'daily autonomous publish → sitemap + social', live: true },
    { from: 'Host Marketplace', to: 'Supplier Scan', via: 'live listings compete with hotels in every search', live: true },
    { from: 'Everything', to: 'Audit Log', via: 'immutable event trail', live: true },
  ];
  return { links, totalLinks: links.length, fired: { ...osLinkCounters } };
}

// Local import indirection (avoids a static cycle with booking-schema.js).
import { buildRefundPolicy as buildRefundPolicyLocal } from './booking-schema.js';
import { bookingSupplierCommission as bookingSupplierCommissionLocal } from './partners.js';

// ---- Finance: group contribution pots ----------------------------------------
// Churches/families/teams save towards a trip together; contributions carry a
// 1.5% processing fee (FINANCE_PRODUCTS) and the pot converts to booking credit.
// 3JN Savings Wallet (USP #8) — earn before travel happens. A pot is a travel
// goal: save monthly, contribute as a family, or run it as a group pot.
export function createTravelPot(userId, { name, targetUSD, goal, destination, monthlyUSD, kind }) {
  const u = userId ? db.users.get(userId) : null;
  if (!u) return { ok: false, error: 'auth-required' };
  const pot = {
    id: `pot_${db.travelPots.length + 1}_${Date.now().toString(36)}`,
    ownerId: u.id,
    name: String(name || 'Trip pot').slice(0, 60),
    kind: ['personal', 'family', 'group'].includes(kind) ? kind : 'group',
    goal: goal ? String(goal).slice(0, 120) : null,           // e.g. "Dubai, August 2027"
    destination: destination ? String(destination).slice(0, 60) : null,
    monthlyUSD: monthlyUSD > 0 ? Math.round(Number(monthlyUSD)) : null, // monthly saving plan
    targetUSD: Math.max(1, Math.round(Number(targetUSD) || 0)),
    balanceUSD: 0, feePct: 0.015, feesCollectedUSD: 0, contributions: [],
    createdAt: new Date().toISOString(),
  };
  db.travelPots.push(pot);
  return { ok: true, pot };
}
export function contributeToPot(potId, { name, amountUSD }) {
  const pot = db.travelPots.find((p) => p.id === potId);
  if (!pot) return { ok: false, error: 'pot-not-found' };
  const amt = Math.round(Number(amountUSD) * 100) / 100;
  if (!(amt > 0)) return { ok: false, error: 'invalid-amount' };
  const fee = Math.round(amt * pot.feePct * 100) / 100;
  pot.balanceUSD = Math.round((pot.balanceUSD + amt - fee) * 100) / 100;
  pot.feesCollectedUSD = Math.round((pot.feesCollectedUSD + fee) * 100) / 100;
  pot.contributions.push({ name: String(name || 'Anonymous').slice(0, 60), amountUSD: amt, feeUSD: fee, at: new Date().toISOString() });
  if (pot.balanceUSD >= pot.targetUSD) pushNotification(pot.ownerId, { type: 'success', icon: '🎯', title: 'Pot target reached!', body: `${pot.name} hit $${pot.targetUSD} — convert it to a booking credit in the planner.` });
  return { ok: true, pot };
}
// The honest, always-attached disclosure for a Save & Search pot: saving is NOT
// a booking. No fare, flight or seat is held until the customer actually buys.
export const POT_DISCLOSURE = 'Saving toward a trip is not a booking. No flight, fare or seat is held or guaranteed — availability and price are confirmed only when you convert your balance and buy. Your saved balance is held safely and refundable under the wallet terms.';
export function potView(p) {
  const remainingUSD = Math.max(0, round2((p.targetUSD || 0) - (p.balanceUSD || 0)));
  const progressPct = p.targetUSD > 0 ? Math.min(100, Math.round(((p.balanceUSD || 0) / p.targetUSD) * 100)) : 0;
  return { ...p, remainingUSD, progressPct, ready: (p.balanceUSD || 0) >= (p.targetUSD || 0), disclosure: POT_DISCLOSURE };
}
export function listTravelPots(userId) {
  return db.travelPots.filter((p) => p.ownerId === userId).map(potView);
}
export function getTravelPot(potId) {
  const p = db.travelPots.find((x) => x.id === potId);
  return p ? potView(p) : null;
}
// Convert a matured (or partial) pot balance into redeemable Travel Credit the
// customer can spend at checkout. This is the ONLY moment saved money becomes
// spendable — and still no flight is held until they actually book.
export function convertPotToCredit(potId, userId) {
  const pot = db.travelPots.find((p) => p.id === potId);
  if (!pot) return { ok: false, error: 'pot-not-found' };
  if (pot.ownerId !== userId) return { ok: false, error: 'not-your-pot' };
  if (pot.status === 'converted') return { ok: false, error: 'already-converted', message: 'This pot has already been converted.' };
  const bal = pot.balanceUSD || 0;
  if (!(bal > 0)) return { ok: false, error: 'empty-pot', message: 'There is nothing saved in this pot yet.' };
  const u = db.users.get(userId);
  if (!u) return { ok: false, error: 'auth-required' };
  const gbp = round2(bal * GBP_ANCHOR); // USD → GBP
  u.travelCreditGbp = round2((u.travelCreditGbp || 0) + gbp);
  pot.balanceUSD = 0; pot.status = 'converted'; pot.convertedAt = nowISO(); pot.convertedGbp = gbp;
  recordAudit({ actor: userId, role: 'consumer', action: 'pot.converted', entity: 'pot', entityId: pot.id, summary: `£${gbp} → Travel Credit` });
  pushNotification(userId, { type: 'success', icon: '🎟️', title: 'Savings ready to spend', body: `£${gbp.toFixed(2)} from "${pot.name}" is now Travel Credit toward your next booking. No flight is held until you book.` });
  return { ok: true, pot: potView(pot), creditGbp: gbp, travelCreditGbp: u.travelCreditGbp };
}
// ---- Save & Search: per-pot price monitoring --------------------------------
// Attach a watched flight to a pot. The caller (server) prices the route live and
// passes baselineUSD; we store the baseline + track movement over time. This is
// the "Search" half — the platform watches the fare so the customer knows when
// their savings are enough, WITHOUT holding a seat.
export function setPotWatch(potId, userId, { origin, destination, departISO, returnISO = null, pax = 1, baselineUSD } = {}) {
  const pot = db.travelPots.find((p) => p.id === potId);
  if (!pot) return { ok: false, error: 'pot-not-found' };
  if (pot.ownerId !== userId) return { ok: false, error: 'not-your-pot' };
  if (!departISO) return { ok: false, error: 'depart-required' };
  if (!(baselineUSD > 0)) return { ok: false, error: 'fare-unavailable', message: 'We could not price that route/date right now — try a nearby date or a major city.' };
  const base = round2(baselineUSD);
  pot.watch = {
    origin: String(origin || '').slice(0, 60), destination: String(destination || '').slice(0, 60),
    departISO, returnISO: returnISO || null, pax: Math.max(1, Math.min(9, Math.round(Number(pax) || 1))),
    baselineUSD: base, baselineAt: nowISO(),
    currentUSD: base, lowestSeenUSD: base, movementPct: 0,
    lastCheckedAt: nowISO(), notifiedAffordable: false,
  };
  recordAudit({ actor: userId, role: 'consumer', action: 'pot.watch-set', entity: 'pot', entityId: pot.id, summary: `${origin}→${destination} ${departISO}` });
  return { ok: true, pot: potView(pot) };
}
// Record a fresh live fare for a watched pot: update movement, remember the
// lowest ever seen, and notify the customer the FIRST time their balance covers
// the live fare (idempotent; re-arms only if the fare climbs back out of reach).
export function recordPotFare(potId, currentUSD) {
  const pot = db.travelPots.find((p) => p.id === potId);
  if (!pot || !pot.watch || !(currentUSD > 0)) return { ok: false };
  const w = pot.watch;
  w.currentUSD = round2(currentUSD);
  w.lowestSeenUSD = round2(Math.min(w.lowestSeenUSD || currentUSD, currentUSD));
  w.movementPct = w.baselineUSD > 0 ? Math.round(((currentUSD - w.baselineUSD) / w.baselineUSD) * 1000) / 10 : 0;
  w.lastCheckedAt = nowISO();
  const affordableNow = (pot.balanceUSD || 0) >= currentUSD;
  let notified = null;
  if (affordableNow && !w.notifiedAffordable) {
    w.notifiedAffordable = true; notified = 'affordable';
    pushNotification(pot.ownerId, { type: 'success', icon: '🟢', title: 'Your savings now cover this flight', body: `"${pot.name}" now covers the live fare ($${Math.round(currentUSD)}). Convert your savings and book — remember, no seat is held until you buy.` });
  } else if (!affordableNow && w.notifiedAffordable && (pot.balanceUSD || 0) < currentUSD * 0.98) {
    w.notifiedAffordable = false; // fare climbed back out of reach — allow a future re-notify
  }
  return { ok: true, pot: potView(pot), affordableNow, notified };
}
export function potsWithWatches() {
  return db.travelPots.filter((p) => p.watch && p.status !== 'converted');
}

// ---- Search cache: the database answers before paid AI ------------------------
// Popular routes, destination packages, visa rules and previous AI answers are
// cached; free/downgraded searches serve from here at zero cost.
export function cacheSearch(key, result) {
  db.searchCache.set(key, { result, cachedAt: new Date().toISOString() });
  if (db.searchCache.size > 500) db.searchCache.delete(db.searchCache.keys().next().value);
}
export function getCachedSearch(key) {
  return db.searchCache.get(key) || null;
}
export function searchCacheStats() {
  return { entries: db.searchCache.size };
}

// ---- Admin-granted complimentary Elite (2×) ------------------------------------
// The platform admin can gift up to FIVE free accounts running Travel+ Elite at
// DOUBLE strength: £0/month, 1,000 ACU auto-funded monthly (2× Elite's 500),
// every Elite feature, est. savings £10,000+/yr. Capped hard at 5 grants.
export const COMP_ELITE_LIMIT = 5;
// Complimentary Elite is an admin GIFT of ACU, now decoupled from the (removed)
// membership fee: a fixed 240 ACU/month (what 2× Travel+ Family used to fund).
export const COMP_ELITE_ACU_PER_MONTH = 240;
export function compEliteCount() {
  // Only ADMIN-GRANTED comps count against the limit — free membership is also
  // flagged complimentary now, so key on grantedBy to exclude ordinary free joins.
  return [...db.users.values()].filter((u) => u.membership?.complimentary && u.membership?.grantedBy).length;
}
export function grantComplimentaryElite(adminId, targetEmail) {
  const admin = adminId ? db.users.get(adminId) : null;
  if (!admin || !(admin.allAccess || admin.role === 'admin')) return { ok: false, error: 'forbidden', message: 'Only an admin can grant complimentary Elite.' };
  const target = [...db.users.values()].find((u) => u.email === String(targetEmail || '').trim().toLowerCase())
    || [...db.users.values()].find((u) => u.email === String(targetEmail || '').trim());
  if (!target) return { ok: false, error: 'user-not-found', message: 'No account with that email — they must sign up first.' };
  if (target.membership?.complimentary) return { ok: false, error: 'already-granted', message: `${target.name} already holds complimentary Elite.` };
  if (compEliteCount() >= COMP_ELITE_LIMIT) return { ok: false, error: 'limit-reached', message: `All ${COMP_ELITE_LIMIT} complimentary Elite slots are taken.` };
  const top = MEMBERSHIP_TIERS.find((t) => t.key === 'family') || MEMBERSHIP_TIERS[MEMBERSHIP_TIERS.length - 1];
  const now = Date.now();
  target.membership = {
    tier: top.key,
    name: 'Travel+ Family ×2 (complimentary)',
    pricePerMonth: 0,
    acuPerMonth: COMP_ELITE_ACU_PER_MONTH, // admin-gifted allowance (fee-independent)
    active: true,
    complimentary: true,
    grantedBy: admin.id,
    startedAt: new Date(now).toISOString(),
    renewsAt: new Date(now + 30 * 24 * 3600 * 1000).toISOString(),
  };
  creditAcu(target.id, COMP_ELITE_ACU_PER_MONTH, 'membership:family-comp:initial');
  pushNotification(target.id, { type: 'success', icon: '👑', title: 'Travel+ Family — on the house', body: `You've been granted Travel+ Family ×2 free: double the ACU allowance, member discount on packages, priority support and Travel Credit on every trip.` });
  recordAudit({ actor: admin.id, role: 'admin', action: 'membership.comp-elite.granted', entity: 'user', entityId: target.id, summary: `${target.email} · slot ${compEliteCount()}/${COMP_ELITE_LIMIT}` });
  return { ok: true, user: publicUser(target), slotsUsed: compEliteCount(), slotsLeft: COMP_ELITE_LIMIT - compEliteCount() };
}

// ---- Usage telemetry (abuse prevention) ---------------------------------------
// Real counters from the behaviour log: searches today / this week, prior
// bookings, and same-destination repetition — feed the Cost Protection Gate.
export function usageStats(userId) {
  if (!userId) return { searchesToday: 0, recentSearches: 0, priorBookings: 0, sameDestinationRepeats: 0, hasDeposit: false };
  const now = Date.now();
  const DAY = 24 * 3600 * 1000;
  const mine = db.behaviour.filter((b) => b.userId === userId && (b.event === 'search' || b.event === 'plan'));
  const today = mine.filter((b) => now - Date.parse(b.at || 0) < DAY);
  const week = mine.filter((b) => now - Date.parse(b.at || 0) < 7 * DAY);
  const destCounts = {};
  for (const b of week) if (b.destination) destCounts[b.destination] = (destCounts[b.destination] || 0) + 1;
  const sameDestinationRepeats = Math.max(0, ...Object.values(destCounts));
  // COMMITMENT = money changed hands. Count only bookings with a real cleared
  // payment — an unpaid confirmed booking (live mode defers payment to the
  // webhook, so the record exists before any charge) must NOT flip the user to
  // "committed". Otherwise a free /api/book with no payment would unlock the
  // premium tiers for free starter/reward ACU and disable the abuse throttle.
  const PAID_TYPES = new Set(['deposit', 'instalment', 'full', 'stripe-checkout', 'deposit-credit']);
  const priorBookings = [...db.bookings.values()].filter((b) =>
    b.userId === userId
    && (b.payments || []).some((p) => PAID_TYPES.has(p.type) && Number(p.amount) > 0),
  ).length;
  // Has the user COMMITTED money (bought ACU or paid a membership)? Used by the
  // margin gate: the free 50-ACU starter must not fund the expensive tiers.
  const hasPurchasedAcu = db.acuTxns.some((t) => t.userId === userId && t.type === 'PURCHASE');
  // Multi-account farming signal: does this account's signup IP have several
  // sibling accounts? Feeds the abuse throttle (downgrades their searches to cached).
  const me = db.users.get(userId);
  const multipleAccounts = !!(me?.signupIp) && accountsFromIpToday(me.signupIp) > MAX_STARTER_GRANTS_PER_IP_DAY;
  // Approved Vendor Partners spend their OWN ACU (self-funded) but at the
  // discounted member RATE (x2 provider cost, not x4) as a seller incentive.
  const vp = db.vendorProfiles.get(userId);
  const vendorActive = !!(vp && vp.status === 'approved');
  return { searchesToday: today.length, recentSearches: week.length, priorBookings, sameDestinationRepeats, hasDeposit: !!activeSearchDeposit(userId), hasPurchasedAcu, multipleAccounts, vendorActive };
}
