// 3JN Travel OS — Express server.
// Serves the premium frontend and the full JSON API that drives the pipeline.

import express from 'express';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { detectContext, listCurrencies } from './geo.js';
import { parseIntent } from './intent.js';
import { destinationsCatalog, findDestination, resolveOrigin, resolveDestination, originForCountry, searchCities } from './destinations.js';
import { inspireDestinations, INSPIRE_WINDOWS } from './inspire.js';
import { plan } from './planner.js';
import { instalmentPlan, protectionFee, DUFFEL_FEES } from './pricing.js';
import { buildSmartInstalmentPlan, assessInstalmentRisk, daysUntil, INSTALMENT_TIERS, INSTALMENT_GRACE_HOURS, planPaid, cashPaid as cashPaidOf, FINAL_PAYMENT_DAYS, refundOutcome, isBookingFullyPaid, CANCEL_ADMIN_FEE_PER_PAX_GBP, CANCEL_REFUND_THRESHOLD_PCT, buildFlightSecuredSplit, splitHotelCancelFee } from './instalments.js';
import {
  createUser, getUser, markEmailVerified, buyAcu, ACU_PACKS, saveQuote, getQuote, createBooking,
  getBooking, listBookings, allBookings, recordPayment, revenueSnapshot, addPoints, cancelBookingWithRefund, redeemTravelCredit, restoreTravelCredit,
  adminOverview, adminUsers, adminBookings, adminActivity, adminAdjustAcu, adminSetMembership, adminSetCorporatePlan,
  updateUser, seedAllRoles, ROLES,
  createApiKey, listApiKeys, revokeApiKey, useApiKey,
  adminAudit, saveDraft, getDraft,
  createPaymentLink, listPaymentLinks, settlePaymentLink, merchantSettlement,
  listApprovals, decideApproval,
  listNotifications, markNotificationsRead, pushNotification,
  notifyHostsOfBooking, backfillProfileFromLead, syncHostReliabilityFromReviews, bumpOSLink, osIntegrationMap,
  recordVisaApplication, govAnalytics,
  recordVisaFile, listVisaApplications, listVisaApplicationsForUser, getVisaApplication, decideVisaApplication,
  orderVisaReservation, listVisaReservationsForUser, getVisaReservation, listVisaReservations, deliverVisaReservation, applyVisaFlightHold,
  ensureVisaPassengers, refundVisaReservation, listStuckVisaReservations, alertStuckVisaReservations,
  createFareWatch, listFareWatchesForUser, deleteFareWatch, listActiveFareWatches, evaluateFareWatch, recordFareWatchCheck,
  recordTrendObservation, demandSignal, listTrendTopics, createGrowthBrief, approveGrowthBrief, getEffectiveGrowthBrief, listGrowthBriefs, getGrowthBrief, bridgeBehaviourToTrends,
  applyVisaHotelBooking, markVisaHotelCancelled, visaHotelsToCancel, setVisaDepositIntent, userSavedCardIntent, markVisaReservationPaid, setVisaFeeSession, visaReservationsAwaitingPayment,
  findUserByEmail, provisionEsim, provisionEsimLive, listEsims, activateEsim, refreshEsimUsage, expenseReport,
  createContract, listContracts, recordBehaviour, recordAudit,
  subscribeMembership, renewMembership, cancelMembership, spendAcu, creditAcu,
  createHostListing, listHostListings, hostEarnings,
  registerHost, updateHostListing, hostBookings, hostDashboard, updateHostPayout,
  addHostReview, hostListingReviews, hostCalendarICS, importHostCalendarText,
  hostListingsNear, setListingIcalUrl, syncListingIcal, listingIcalStatus, refreshDueIcalSubscriptions,
  grantComplimentaryElite, compEliteCount, COMP_ELITE_LIMIT, usageStats,
  acuWallet, acuTransactions, aiCostReport, recordAiRequestCost,
  placeSearchDeposit, refundSearchDeposit, listSearchDeposits, convertDepositToBooking, applyDepositCreditToBooking, forfeitSearchDeposit, SEARCH_DEPOSIT_GBP,
  profitabilityDashboard, claimSavingsGuarantee, verifyVisaChain, visaChainBlocks,
  clientMoneyLedger, secureDeadlineSweep,
  createTravelPot, contributeToPot, listTravelPots, getTravelPot, convertPotToCredit, POT_DISCLOSURE, setPotWatch, recordPotFare, potsWithWatches, reviewHostListing, adminUserHostOverview,
  createQuoteRequest, confirmQuoteRequest, markQuoteRequestPaid, listQuoteRequests, getQuoteRequest, claimStripeEvent,
  useGuestFreeSearch, useMemberFreeSearch, guestFreeSearchStatus, FREE_SEARCHES_GUEST, FREE_SEARCHES_SIGNUP, SIGNUP_STARTER_ACU,
  searchToBookStats,
  earnAcu, applyInfluencer, decideInfluencer, partnerDashboard,
  rewardsLeaderboard, requestWithdrawal,
  createSupportTicket, listSupportTickets, supportTicketsForUser, resolveSupportTicket, completeReissue,
  applyVendor, decideVendor, vendorDashboard, vendorLeaderboard, convertVendorEarningsToAcu,
  addVendorService, removeVendorService, recordVendorServiceJob,
  listVendors, runWeeklyVendorPayouts, awardTopSellerBonus, flagVendorSale, maybeRunFridayPayouts,
  getEmbassyConfig, saveEmbassyConfig, redactVisaForApplicant, releaseVisaDecision,
  saveBenchmarkRun, latestBenchmarkRun, recordBenchmarkMarket,
  userPaymentHistory, enforceInstalments,
  listFulfilmentOrders, completeFulfilmentOrder, updateFulfilmentOrder,
  sweepBotAccounts, unflagBotAccount, applyMobilityEvent,
  createDeal, updateDeal, setDealActive, deleteDeal, getDeal, publicDeal,
  listDeals, listDealsAdmin, dealTotalGBP, buildDealOption, createDealFulfilment,
  createTestimonial, listTestimonials, publicTestimonials, moderateTestimonial,
  getModuleFlags, setModuleFlags, wipeTransactionalData, getFeaturedOverride, setFeaturedOverride,
  createSharedTrip, getSharedTrip, recordShareEvent, shareAttribution,
  captureLead, unsubscribeLead, listLeads, leadStats, leadsDueForAlert, markLeadAlerted,
  usersDueForNewsletter, markUserNewslettered, unsubscribeUserNewsletter, newsletterAudience,
} from './store.js';
import { supplierDoors, viatorEnabled, viatorActivitiesForScan, viatorMerchantEnabled, bookViatorTour, viatorCancellationQuote, cancelViatorBooking, mozioEnabled, mozioTransfersForScan, cartrawlerEnabled, cartrawlerWebhookSecret, cartrawlerWebhookOptions, cartrawlerWebhookInspect, cartrawlerWebhookUpdate, CARTRAWLER_EVENT_STATUS, syncAiraloPackages, airaloCatalogueStatus, hotelbedsActivitiesForScan, hotelbedsActivitiesEnabled } from './extras-suppliers.js';
import { botSignupVerdict } from './bot-defence.js';
import { runFlightBenchmark, DEFAULT_BENCHMARK_ROUTES } from './benchmark.js';
import { embassyProposal, visaDecisionLetter } from './embassy.js';
import { VENDOR_TIERS, PLATFORM_FEE_RATE, commissionSplit } from './vendors.js';
import { REWARD_ACTIONS, REDEEM_CATEGORIES, PARTNER_TIERS, AI_GROWTH_TOOLS, REVSHARE_CAP_GBP, REFERRER_REVSHARE_UNLOCK, REFERRAL_ACU } from './rewards.js';
import { assist } from './assistant.js';
import { classifySupport } from './chatbot.js';
import { bookingDocument, bookingPdf, includedServices } from './documents.js';
import { MEMBERSHIP_TIERS, ACU_PER_GBP, MEMBERSHIP_ACU_FUND_RATE, membershipCurrent } from '../../shared/constants.js';
import { learnProfile, journeyDashboard } from './learning.js';
import { visaCheck, riskFeed } from './intelligence.js';
import { assessVisa, approvalProbability, VISAOS_MANIFEST, AGENT_CHECKS, ZERO_TRUST, ANTI_CORRUPTION, DIGITAL_JOURNEY, VISAOS_REVENUE_MODEL, TRAVEL_OS_INTEGRATION } from './visaos.js';
import { visaFramework, buildChecklist, assessApplication, validateApplicant } from './visa-framework.js';
import { visaDocPricing } from './visa-docs.js';
import { bookingSchema, bookingRequirements, validateBooking, bookingRiskScore } from './booking-schema.js';
import { liveShowcase } from './showcase.js';
import { architecture as commsArchitecture, renderEmail as commsRenderEmail, emit as commsEmit, EVENTS as COMMS_EVENTS } from './comms.js';
import { dispatchStatus as commsDispatchStatus } from './comms-providers.js';
import { geocode, weather, fxRate, advisory, liveDataEnabled } from './live-data.js';
import { fetchLiveOffers, fetchLiveFlights, fetchLiveHotels, fetchMarketFares, marketDataEnabled, liveSuppliersConfigured, liveFlightsEnabled, lccFlightsEnabled, liveHotelsEnabled, oagScheduleEnabled, validateDuffelOffer, validateTequilaOffer, travelfusionEnabled, validateTravelfusionOffer, travelfusionDiagnostic, duffelMode, duffelDiagnostic, createDuffelOrder, createDuffelHoldOrder, payDuffelOrder, duffelOrderPassengers, duffelStaysEnabled, duffelStaysDiagnostic, bookDuffelStay, getDuffelOfferBaggage, getDuffelOrder, duffelOrderChangeQuote, duffelOrderChangeCommit, verifyDuffelSignature, duffelWebhookConfigured, hotelbedsHotelsEnabled, bookHotelbedsHotel, cancelHotelbedsBooking, hotelbedsBookingDetail, hotelbedsBookingList, hotelbedsAvailabilityStatus, hotelbedsDiagnostic, tboAirEnabled, tboAirDiagnostic, bookTboAirFlight, hotelbedsContent, visaAutoHoldEnabled, issueVisaFlightHold, visaAutoHotelEnabled, issueVisaHotelReservation, cheapestDepartureInWindow, affiliateFlightLink } from './live-suppliers.js';
import { hotelbedsMtlsConfigured } from './hotelbeds-mtls.js';
import { countFeedGate, scoreCandidate, corroborationScore, round2 as trendRound2 } from './trends.js';
import { scanMarketplaceAddons } from './suppliers.js';
import { scanPotFareUSD } from './price-dive.js';
import { computeBaggageSurcharge, applyBaggageToOption } from './baggage.js';
import { runPriceGuard, runDisruptionGuard } from './monitor.js';
import { applyLockMargin, lockMarginOn, applyInstalmentPricing, instalmentPricing, instalmentFeeRate, flightSecuringPlan, portfolioExposure, bookingExposure, lockMarginPct, autoFrontCapGbp, fareAbsorbCeiling } from './pricelock.js';
import { submitReview, leaderboard } from './reviews.js';
import { whiteLabelPayout, REVENUE_STREAMS, SEARCH_TIERS, SAVINGS_GUARANTEE, prioritySearchFee, PRIORITY_SEARCH_FEES, groupTravelFees, GROUP_SEGMENTS, cachedSearchAcu } from './revenue.js';
import { createSponsoredPlacement, listSponsoredPlacements, setSponsoredPlacementActive, removeSponsoredPlacement, sponsoredPlacementsFor, sponsoredPlacementRevenueGBP } from './store.js';
import { PLACEMENT_SECTIONS as PLACEMENT_SECTIONS_LIST } from './partners.js';
import { gatewayStatus, PROVIDER_TOKEN_RATES, aiMarginReport, MIN_AI_MARGIN, runText, aiConfigured } from './ai-gateway.js';
import { securityReport, opsDiagnostics, seoReport, marketingPlan, createPost, listPosts, getPost, recordBlogView, blogSeoScore, ensureDailyPublish, startPublishingLoop, relatedPosts, blogRssFeed, seoAutopilot, linkGraphStats, regenerateBlog } from './agents.js';
import { generateGrowthContent, GROWTH_TOOL_KEYS } from './growth.js';
import { snapshot, flatSnapshot, hydrate, hydrateMerge } from './store.js';
import { initPersistence, isEnabled, persistenceBackend, persistenceInitError, persistenceSelfTest, load, save, saveMerge, scheduleSave, verifyFirebaseIdToken, firebaseAdminReady } from './persistence.js';
import { initMailer, isMailerEnabled, sendMail, bookingEmail, MAIN_CONTACT, leadWelcomeEmail, cheapestDateAlertEmail, featureNewsletterEmail } from './mailer.js';
import { issueHumanChallenge, verifyHumanCheck, verifyLightHuman, rateLimitAuth, rateLimitLiveSearch } from './human-verify.js';
import { inspectRequest, registerThreat, isThreatBlocked, threatStats } from './threat-shield.js';
import { sessionTokensEnabled, sessionSecretConfigured, issueSessionToken, verifySessionToken } from './session.js';
import { isCrawler, renderHome, renderBlogIndex, renderBlogPost, renderDestinationPage, renderDestinationIndex, renderWhy, renderRoutePage, renderRouteIndex, destinationSlugs, routeSlugs } from './seo-render.js';
import { stripeEnabled, createCheckoutSession, createRefund, verifyStripeSignature, stripeDiagnostic, retrieveCheckoutSession, chargeSavedCard, authorizeSavedCard, captureAuthorization, releaseAuthorization, createDepositCheckoutSession, webhookRegistration, repairWebhookEndpoint } from './stripe.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Don't advertise the framework/version to attackers (removes "X-Powered-By:
// Express" — free reconnaissance that helps fingerprint known-CVE versions).
app.disable('x-powered-by');
// Trust exactly ONE proxy hop (Vercel / Cloud Run / the agent proxy sit directly
// in front). This makes req.ip the real client address that the platform appends
// to X-Forwarded-For, instead of whatever a caller stuffs into that header.
// Without this, X-Forwarded-For is fully attacker-controlled — defeating the
// per-IP auth rate limiter AND the anti-farming starter-ACU cap (rotate a fake
// IP per request → unlimited accounts, each with 50 free ACU).
app.set('trust proxy', 1);
// The real client IP for rate-limiting / anti-farming. With `trust proxy: 1`
// above, Express derives req.ip from the address the trusted platform proxy
// appends to X-Forwarded-For — which a caller CANNOT forge. We deliberately do
// NOT read the raw X-Forwarded-For / X-Real-IP headers: their left-hand entries
// are fully attacker-controlled, so trusting them let a script rotate a fake IP
// per request and defeat both the auth rate limiter and the per-IP starter-ACU
// cap (unlimited accounts × 50 free ACU). req.ip stays per-client because the
// proxy hop count is trusted, so this does not collapse everyone into one bucket.
const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;
// The canonical public base URL for building redirect/return URLs (Stripe
// success/cancel etc.). SECURITY: prefer a configured, trusted origin so a spoofed
// Origin/Host header can never redirect a post-payment flow (carrying booking/
// session params) to an attacker domain. Falls back to the request header only
// when PUBLIC_BASE_URL / CORS_ORIGIN are unset (dev/prototype). Trailing slash
// trimmed so `${origin}/path` never doubles up.
const trimSlash = (s) => String(s || '').replace(/\/+$/, '');
const safeOrigin = (req) => trimSlash(process.env.PUBLIC_BASE_URL || process.env.CORS_ORIGIN || req.headers.origin || `https://${req.headers.host}`);
// A LIVE supplier order (real airline ticket / hotel / activity / eSIM) may only
// be placed when real money can actually be captured — i.e. Stripe is configured.
// Guards the asymmetric-config hole: a deployment with supplier keys (Duffel etc.)
// but NO Stripe uses the simulated-payment path, which would otherwise issue real,
// paid inventory for £0. ALLOW_TEST_PAYMENTS overrides for sandbox/staging.
const liveFulfilmentAllowed = () => stripeEnabled() || process.env.ALLOW_TEST_PAYMENTS === 'true';
// Payload limit: host property photos travel as compressed data URLs in JSON
// (10–100 images ≈ 100–150KB each after client-side compression), so the body
// cap is generous. Individual photos are size-capped again server-side.
app.use(express.json({
  limit: '30mb',
  // Keep the exact request bytes for webhook signature verification (Stripe
  // signs the raw payload — re-serialised JSON would never match).
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));

// Security headers — applied to EVERY response (API JSON and the HTML the API
// serves, e.g. booking documents). Safe, non-breaking hardening: HSTS (the site
// is HTTPS-only on Vercel), nosniff, clickjacking protection, a tight referrer
// policy, and a modest permissions policy. The Content-Security-Policy below is
// authored against the actual frontend and emitted on every response; it defaults
// to REPORT-ONLY (violations POSTed to /api/csp-report) and becomes blocking when
// CSP_ENFORCE=true, so it can be rolled out without risking the live app.
// App-aware Content-Security-Policy. Allows exactly what the frontend loads —
// Firebase (gstatic SDK + googleapis/RTDB + cloud functions), Google Fonts, GTM
// and the Facebook pixel — while hard-locking the highest-risk vectors
// (object-src none, base-uri self, frame-ancestors self, form-action self).
// 'unsafe-inline' is retained for script-src/style-src ONLY because the frontend
// renders ~250 inline event handlers (onclick=…) and a few inline <script> blocks;
// a CSP cannot allow those without 'unsafe-inline' (a nonce/hash does not cover
// inline handlers), so removing it requires migrating every handler to
// addEventListener — a dedicated frontend refactor, tracked separately. 'unsafe-eval'
// is NOT needed (the codebase contains no eval/new Function) and has been removed,
// shrinking the injection surface. The real value enforced here is locking every
// high-risk SINK/EXFIL vector: object-src none, base-uri/frame-ancestors/form-action
// self, and a strict connect-src allowlist (so injected script still cannot
// exfiltrate to an arbitrary origin). upgrade-insecure-requests blocks mixed content.
// DEFAULTS TO REPORT-ONLY so it can never break the live app; violations are POSTed
// to /api/csp-report. Set CSP_ENFORCE=true to switch to blocking once the report
// stream is confirmed clean.
const CSP_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self' https://checkout.stripe.com",
  "script-src 'self' 'unsafe-inline' https://www.gstatic.com https://www.googletagmanager.com https://connect.facebook.net https://apis.google.com https://widget.trustpilot.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self' https://*.googleapis.com https://*.firebasedatabase.app wss://*.firebasedatabase.app https://*.cloudfunctions.net https://*.google-analytics.com https://www.googletagmanager.com https://connect.facebook.net https://www.facebook.com https://api.3jntravel.com https://*.trustpilot.com",
  "frame-src 'self' https://www.googletagmanager.com https://td.doubleclick.net https://checkout.stripe.com https://widget.trustpilot.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "upgrade-insecure-requests",
  "report-uri /api/csp-report",
  "report-to csp-endpoint",
].join('; ');
const CSP_ENFORCE = process.env.CSP_ENFORCE === 'true';

app.use((req, res, next) => {
  res.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.header('X-Content-Type-Options', 'nosniff');
  res.header('X-Frame-Options', 'SAMEORIGIN');
  res.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.header('Permissions-Policy', 'browsing-topics=(), interest-cohort=()');
  // Modern reporting channel for the report-to directive above (legacy report-uri
  // kept for older browsers). Points back to our own collector endpoint.
  res.header('Reporting-Endpoints', 'csp-endpoint="/api/csp-report"');
  res.header(CSP_ENFORCE ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only', CSP_POLICY);
  next();
});

// CSP violation collector. Browsers POST a small JSON report here on any policy
// violation. We acknowledge fast (204) and log at most a SAMPLED fraction so the
// endpoint can't be turned into a log-flood DoS, giving the operator visibility
// into real violations before flipping CSP_ENFORCE=true. Never stores anything.
let __cspReportSeen = 0;
app.post('/api/csp-report', express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '64kb' }), (req, res) => {
  res.status(204).end();
  try {
    __cspReportSeen++;
    if (__cspReportSeen % 25 !== 1) return; // sample ~1 in 25
    const b = req.body || {};
    const r = b['csp-report'] || (Array.isArray(b) ? b[0]?.body : b.body) || b;
    const directive = String(r?.['violated-directive'] || r?.effectiveDirective || '?').slice(0, 60);
    const blocked = String(r?.['blocked-uri'] || r?.blockedURL || '?').slice(0, 120);
    console.warn(`[csp-report] ${directive} blocked ${blocked} (sampled 1/25; ${__cspReportSeen} total this instance)`);
  } catch { /* never let a malformed report throw */ }
});

// CORS — the frontend is served from the SAME origin as this API (Vercel rewrites
// /api/* to the function on the same domain), so no cross-origin grant is needed
// for the app to work. We therefore emit Access-Control-Allow-Origin ONLY when
// CORS_ORIGIN is explicitly set to a trusted origin — never a wildcard default,
// which would let any website read authenticated API responses if an id leaked.
app.use((req, res, next) => {
  const allowed = process.env.CORS_ORIGIN;
  if (allowed) {
    res.header('Access-Control-Allow-Origin', allowed);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Headers', 'Content-Type, x-user-id, x-country, x-partner-key, x-staff-pin, x-session-token');
    res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ANTI-HACKING THREAT SHIELD — the active perimeter agent. Runs before any
// route so an attack signature is stopped before it can touch application logic
// or the persistence layer. Two gates:
//   1. If this IP is already quarantined (tripped repeatedly), reject fast.
//   2. Fingerprint THIS request (scanner UA, secret-file/traversal path probe,
//      NoSQL/prototype-pollution operator in the JSON body shape). On a hit we
//      log to the immutable audit trail, register the offence (which may
//      quarantine the IP), and return a flat 403 — no app internals leak.
// Deliberately conservative: it inspects paths, user-agents and JSON KEYS only,
// never free-text values, so a normal human search/booking is never blocked.
app.use((req, res, next) => {
  const ip = clientIp(req) || 'unknown';
  try {
    if (isThreatBlocked(ip)) {
      return res.status(403).json({ error: 'forbidden', message: 'Request blocked by the security perimeter.' });
    }
    const verdict = inspectRequest(req);
    if (verdict.block) {
      const quarantined = registerThreat(ip);
      try {
        recordAudit({
          actor: 'security-agent', role: 'system', action: 'security.threat-blocked',
          entity: 'request', entityId: ip,
          summary: `${verdict.code}: ${verdict.reason} — ${req.method} ${String(req.path || req.url || '').slice(0, 120)}${quarantined ? ' · IP quarantined' : ''}`,
        });
      } catch { /* audit must never break the block */ }
      return res.status(403).json({ error: 'forbidden', message: 'Request blocked by the security perimeter.' });
    }
  } catch { /* the shield must never take the app down — fail open on its own error */ }
  next();
});

// PRODUCTION READINESS GATE (fail-closed) — turns the two biggest launch blockers
// into HARD gates instead of hopeful config. In a production deployment we REFUSE
// customer API traffic until the launch-critical configuration is present:
//   • a DURABLE store  — else every booking/payment/user is ephemeral and lost on
//     the next cold start / redeploy (the store is in-memory; durability is the
//     external Firebase/KV backend, which fails OPEN to memory when unset).
//   • LIVE_MODE=true   — else demo/passwordless/free-AI affordances are live.
// The static SPA/SEO and a short diagnostics allowlist stay reachable so an
// operator can SEE why it is refusing. Explicit escape hatch for a controlled
// test: ALLOW_UNSAFE_PROD=true. Off entirely outside NODE_ENV=production, so the
// dev/test/demo flow is untouched.
const PROD_GATE_DIAGNOSTICS = new Set(['/api/health', '/api/persistence-test', '/api/context', '/api/auth/precheck']);
app.use((req, res, next) => {
  if (process.env.NODE_ENV !== 'production' || process.env.ALLOW_UNSAFE_PROD === 'true') return next();
  if (!req.path.startsWith('/api')) return next();          // let the SPA/SEO shell load
  if (PROD_GATE_DIAGNOSTICS.has(req.path)) return next();   // operators must be able to diagnose
  const missing = [];
  if (!isEnabled()) missing.push('durable-store');          // Firebase RTDB / Vercel KV not configured
  if (process.env.LIVE_MODE !== 'true') missing.push('LIVE_MODE');
  if (missing.length) {
    return res.status(503).json({
      error: 'not-ready-for-production',
      missing,
      message: 'This deployment is missing launch-critical configuration and is refusing customer traffic to protect data and accounts. Configure a durable store and set LIVE_MODE=true — or set ALLOW_UNSAFE_PROD=true to override during a controlled test.',
    });
  }
  next();
});

// LIVE persistence round-trip test — writes then reads a value through the real
// backend and returns the ACTUAL reason if it fails (bad service-account JSON,
// wrong DB URL, permissions, unreachable). Public + unauthenticated on purpose
// so it can be checked from a browser during setup; it exposes no secrets and no
// user data. e.g. open /api/persistence-test
app.get('/api/persistence-test', async (req, res) => {
  try {
    const result = await persistenceSelfTest();
    res.json({ ...result, serverless: IS_SERVERLESS, initError: persistenceInitError() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// Build marker — lets an operator confirm WHICH build is actually live (deploys
// can lag or silently fail). If /api/health shows an older `build` than the code
// you just pushed, your deployment is STALE — redeploy.
const BUILD_TAG = '2026-08-13-feature-money-pages-v255';
// Health check for Cloud Run / Firebase / load balancers.
app.get('/api/health', (req, res) => res.json({
  ok: true, service: '3jn-travel-os', build: BUILD_TAG,
  persistence: isEnabled(), persistenceBackend: persistenceBackend(),
  serverless: IS_SERVERLESS, email: isMailerEnabled(),
  liveData: liveDataEnabled(), liveFlights: liveFlightsEnabled(), liveHotels: liveHotelsEnabled(),
  liveSchedules: oagScheduleEnabled(),
}));

// Admin-login PRECHECK — visit in a browser to diagnose why admin login fails,
// WITHOUT being admin and WITHOUT a terminal. Reveals only yes/no config states
// (never any secret value). e.g. /api/auth/precheck?email=admin@3jntravel.com
app.get('/api/auth/precheck', (req, res) => {
  // Rate-limit: this endpoint reveals an allowlist verdict ONLY to a caller who
  // proves the staff PIN, so without a throttle it is an unauthenticated PIN
  // brute-force + owner-email enumeration oracle. Cap attempts per IP.
  if (!rateLimitAuth(clientIp(req)).ok) return res.status(429).json({ error: 'too-many-requests' });
  const email = String(req.query.email || '').trim().toLowerCase();
  const firebaseVerifyReady = firebaseAdminReady();
  const staffPinConfigured = Boolean(staffPin());
  const adminEmailsConfigured = String(process.env.ADMIN_EMAILS || '').trim().length > 0;
  // Whether a given email is on the admin allowlist is a SECRET (it would let an
  // attacker enumerate the owner addresses to target). Only reveal the per-email
  // allowlist verdict when the caller proves the staff PIN. Use the CONSTANT-TIME
  // comparison (secretEq via staffPinOk) — header/body only, never the query
  // string (which would leak the PIN into access logs / Referer).
  const pinProven = staffPinConfigured && staffPinOk(req);
  const emailAllowlisted = email && pinProven ? isOwnerEmail(email) : null;
  // Plain-English verdict so a non-technical operator knows the exact fix.
  let readyForAdminLogin = firebaseVerifyReady && staffPinConfigured && adminEmailsConfigured;
  const problems = [];
  if (!firebaseVerifyReady) problems.push('FIREBASE_SERVICE_ACCOUNT is missing or invalid — the server cannot verify your sign-in (you would see "could not be verified").');
  if (!adminEmailsConfigured) problems.push('ADMIN_EMAILS is not set — no email can become admin.');
  else if (email && pinProven && !emailAllowlisted) problems.push(`${email} is NOT in ADMIN_EMAILS — this email will log in as a normal customer, not admin.`);
  if (!staffPinConfigured) problems.push('STAFF_ACCESS_PIN is not set — the second factor is missing, so privileged login is denied.');
  res.json({
    firebaseVerifyReady, persistence: isEnabled(), mailerReady: isMailerEnabled(),
    staffPinConfigured, adminEmailsConfigured, emailAllowlisted, liveMode: LIVE_MODE(),
    // Which security-critical production secrets are still missing (names only,
    // never values) — so the operator can finish go-live config from the browser.
    productionSecretGaps: prodSecretGaps(),
    readyForAdminLogin: (email && pinProven) ? (readyForAdminLogin && emailAllowlisted === true) : readyForAdminLogin,
    verdict: problems.length ? problems : ['All admin-login prerequisites are set. If login still fails, the Firebase user (email+password) may not exist, or your browser is running a cached old version — hard-refresh.'],
  });
});

// Persist the store to Firebase RTDB shortly after any successful mutation
// (debounced). No-op when persistence is disabled (offline / no credentials).
// Also the serverless-safe scheduler tick: on Fridays the first request of the
// week triggers the automatic vendor payout run (+ monthly top-seller award).
// Startup readiness: until the persisted store has loaded, block MUTATING
// requests and suppress saves. A write that lands before hydrate() replaces the
// collections would be silently erased, and an early save would persist an empty
// store over good data. Reads may proceed. Tests run on a fresh store (ready).
let storeReady = process.env.NODE_ENV === 'test';
// A promise that RESOLVES the moment the initial Firebase load settles. Mutating
// requests await THIS (bounded) instead of being turned away with a 503 — the
// load takes ~1-2s, so the user just waits a beat rather than seeing "the
// service is loading, please retry". Set by initPersistence below; a resolved
// promise by default (tests / no persistence → nothing to wait for).
let storeReadyPromise = Promise.resolve();
// Resolve when ready, or after `ms`, whichever comes first — so a genuinely
// hung load can never wedge every write forever (we then fail soft below).
function waitForStoreReady(ms = 8000) {
  if (storeReady) return Promise.resolve(true);
  return Promise.race([
    storeReadyPromise.then(() => true),
    new Promise((r) => setTimeout(() => r(storeReady), ms)),
  ]);
}
// The in
// On a serverless host the instance FREEZES the moment it sends a response, so a
// debounced/background save (setTimeout) never runs and the write is lost — the
// account/booking vanishes and the user is logged out on the next request. When
// serverless, flush to Firebase SYNCHRONOUSLY before the response is sent so the
// write always completes. Long-lived hosts keep the efficient debounced save.
// Detect a serverless / freeze-between-requests host so we flush SYNCHRONOUSLY
// before responding (a debounced save is lost when the instance freezes → the
// #1 cause of "my payment/ACU/profile didn't save"). Covers the common
// providers; FORCE_SERVERLESS_PERSIST=true is a manual override for any host not
// auto-detected (safe to set anywhere — it only makes saves synchronous). When
// a durable store is configured but we can't tell the host is long-lived, we
// DEFAULT to the safe synchronous path rather than risk silent data loss.
const IS_SERVERLESS = !!(
  process.env.FORCE_SERVERLESS_PERSIST === 'true' ||
  process.env.VERCEL || process.env.K_SERVICE || process.env.FUNCTION_TARGET ||
  process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV || process.env.LAMBDA_TASK_ROOT ||
  process.env.NETLIFY || process.env.FLY_APP_NAME || process.env.RENDER || process.env.RAILWAY_ENVIRONMENT ||
  process.env.DENO_DEPLOYMENT_ID || process.env.CF_PAGES || process.env.NOW_REGION
);
// SERVERLESS persistence path (read-modify-write + rehydrate). Gated on real
// detection: forcing it on a host whose durable store is stale/empty makes the
// pre-handler LOAD overwrite working in-memory accounts (a lockout). The
// synchronous SAVE below is what prevents write-loss; it does NOT require the
// risky pre-handler load, so it is applied on its own condition.
app.use(async (req, res, next) => {
  try { maybeRunFridayPayouts(); } catch { /* payouts must never break a request */ }
  try { maybeRunLeadAlerts(req); } catch { /* lifecycle alerts must never break a request */ }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    // Don't turn the user away while the store loads — WAIT for it (bounded).
    // The load settles in ~1-2s; awaiting it here means the write just proceeds
    // a beat later instead of failing with "the service is loading". Only if the
    // load is genuinely stuck past the timeout do we fall back to the 503.
    if (!storeReady) {
      await waitForStoreReady();
      if (!storeReady) return res.status(503).json({ error: 'starting-up', message: 'The service is loading — please retry in a moment.' });
    }
    // KNOWN-GOOD serverless path: read-modify-write. Hydrate the latest store
    // before mutating (so this instance sees other instances' changes and never
    // clobbers them), then flush synchronously before the response.
    if (IS_SERVERLESS && isEnabled()) {
      // MERGING refresh (union-by-id) — never wipes a record this instance holds
      // but the just-loaded snapshot lacks (the cross-instance lockout bug), and
      // makes the per-record diff-flush below write supersets rather than replacing.
      try { const snap = await load(); if (snap) hydrateMerge(snap); } catch { /* keep memory */ }
      // Snapshot the store BEFORE the handler runs. Many POSTs are effectively
      // read-only (search, telemetry, chat, checkout-session creation) — if the
      // handler changed nothing, we must NOT do a Firebase write, or every such
      // request pays a full-store save it doesn't need (cost + amplifiable DoS).
      // Snapshot each record's BEFORE state (per flat key: 'users/<id>',
      // 'bookings/<id>', 'audit', 'counter', …) so we can persist ONLY what this
      // request actually changed.
      const beforeByKey = {};
      try { const b = flatSnapshot(); for (const k of Object.keys(b)) beforeByKey[k] = JSON.stringify(b[k]); } catch { /* first write */ }
      const origJson = res.json.bind(res);
      res.json = (body) => {
        // CRITICAL: persist ONLY the records this handler changed — NOT the whole
        // store. Writing every record from a request-start snapshot lets a request
        // that touched one booking overwrite NEWER records another instance wrote
        // in parallel (that is how a just-made payment "disappears"). A per-record
        // diff means a payment write only touches that one booking + user, so it
        // can never clobber unrelated (or newer) records.
        let changed = null;
        if (res.statusCode < 400) {
          try {
            const after = flatSnapshot();
            changed = {};
            for (const k of Object.keys(after)) {
              const a = JSON.stringify(after[k]);
              if (a !== beforeByKey[k]) changed[k] = after[k];
            }
          } catch { changed = null; }
        }
        if (changed && Object.keys(changed).length) {
          // MERGING write of just the changed records, flushed BEFORE the response.
          // CRITICAL (serverless correctness): the durable write must actually LAND
          // before we answer. On Vercel the instance can freeze the instant the
          // response is sent, killing an in-flight save — so a just-recorded
          // instalment payment, an issued-ticket status, or a profile edit would
          // silently revert on the next request ("I paid but it still says I owe /
          // no ticket", "my profile won't save"). The old code raced the save
          // against a 4s timer and answered on whichever won; a cold firebase-admin
          // first-write on a fresh instance regularly exceeds 4s, so the very first
          // money/profile write on each new instance was the one that got dropped.
          // Now we AWAIT the merge (with one retry on a soft failure) and only fall
          // back to answering after a generous 9s guard, so a real store outage
          // can't hang the request past the function budget but a normal (even
          // cold) write always completes first.
          const flush = saveMerge(changed)
            .then((ok) => (ok ? ok : saveMerge(changed)))
            .catch((e) => { console.error('[persist] saveMerge failed', e?.message || e); return false; });
          Promise.race([flush, new Promise((r) => setTimeout(r, 9000))]).finally(() => origJson(body));
        } else {
          origJson(body);
        }
        return res;
      };
    } else {
      res.on('finish', () => { if (res.statusCode < 400) scheduleSave(snapshot); });
    }
  }
  next();
});

// Serverless freshness: a warm instance hydrates its store once at cold start and
// never re-reads Firebase, so data created/updated on ANOTHER instance is invisible
// here — a signed-in user looks "not found" (403 / logout), and a newly registered
// customer never appears in the admin lists. Keep every instance fresh: re-hydrate
// from Firebase when this instance can't find the caller's account, OR periodically
// (every few seconds) so cross-instance changes converge quickly.
let rehydrating = false;
let lastRehydrateAt = 0;
app.use(async (req, res, next) => {
  const uid = req.headers['x-user-id'];
  if (IS_SERVERLESS && isEnabled() && storeReady && !rehydrating) {
    const missingCaller = uid && !getUser(uid);
    const stale = Date.now() - lastRehydrateAt > 5000;
    if (missingCaller || stale) {
      rehydrating = true;
      // MERGING refresh so a stale/partial snapshot can never wipe a live record.
      try { const snap = await load(); if (snap) hydrateMerge(snap); } catch { /* keep serving from memory */ }
      lastRehydrateAt = Date.now();
      rehydrating = false;
    }
  }
  next();
});

// SESSION TOKEN enforcement (opt-in via SESSION_TOKENS=true; default OFF → no
// behaviour change). When enabled, any request that presents an identity
// (`x-user-id`) must ALSO carry a valid, unexpired `x-session-token` the server
// minted for that same id — raising a stale/leaked id alone from "is this user
// forever" to "needs a live, signed, expiring token". Unauthenticated/public
// requests (no x-user-id) are untouched, as are the login endpoints that MINT the
// token (they are called before an id exists). A bad/expired token fails closed
// with 401 session-invalid so the client re-authenticates.
app.use((req, res, next) => {
  if (!sessionTokensEnabled()) return next();
  const uid = req.headers['x-user-id'];
  if (!uid) return next();
  const v = verifySessionToken(req.headers['x-session-token']);
  if (!v || v.uid !== String(uid)) {
    return res.status(401).json({ error: 'session-invalid', message: 'Your session has expired — please sign in again.' });
  }
  next();
});

// Attach a freshly-minted session token to an auth response payload when the
// feature is on (no-op otherwise). Called from the login/elevation endpoints so
// the client receives a token the moment it authenticates, and on account reads
// so the session slides forward while in active use.
function attachSession(payload, uid) {
  if (sessionTokensEnabled() && uid && payload && typeof payload === 'object') {
    payload.sessionToken = issueSessionToken(uid);
  }
  return payload;
}

// Resolve the active user from a header (prototype "auth").
// Overlay admin role from the ADMIN_EMAILS allowlist. This is computed from the
// environment on EVERY request, so an allowlisted owner is admin consistently on
// every (stateless / serverless) instance — even if a stored role change hasn't
// propagated across instances. The env allowlist is the source of truth for owner
// admin; it never DEMOTES (only promotes), so normal roles are untouched.
function applyOwnerRole(user, pinOk = false) {
  // Promote an ADMIN_EMAILS owner to admin when a SECOND factor is present:
  //  - the request carries the valid staff PIN (pinOk) — STATELESS, so it works
  //    on every serverless instance the moment the PIN is supplied (this is the
  //    reliable path; the frontend persists the PIN and sends it on every call), OR
  //  - the account is emailVerified (set only by the Firebase bridge / PIN
  //    elevation) — a durable flag for a verified owner.
  // The email alone is never enough, and an owner-email account can't be forged:
  // public signup and profile email-edits both refuse owner emails, and the
  // Firebase bridge requires a verified token. When no STAFF_ACCESS_PIN is
  // configured, staffPinOk() is true by design (dev/prototype) and the allowlist
  // promotes on its own — matching the original robust behaviour.
  //
  // HARDENED (opt-in, ADMIN_REQUIRE_VERIFIED_EMAIL=true): require a DURABLE
  // email-verification flag before promoting — the bare PIN-only shortcut (which
  // in a no-PIN deployment promotes any owner-email account automatically) no
  // longer elevates on its own. The flag is set only by a real verification step:
  //  - "Continue with Google" / any Firebase-verified sign-in (markEmailVerified
  //    when decoded.email_verified === true), or
  //  - proving the staff PIN once via /api/login or /api/account/elevate (both
  //    call markEmailVerified), which records verification durably.
  // So there is no lockout: the owner signs in with Google or unlocks once with
  // the PIN, and stays admin thereafter across instances. Default OFF (unchanged).
  if (!user || !isOwnerEmail(user.email) || user.role === 'admin') return user;
  const requireVerified = process.env.ADMIN_REQUIRE_VERIFIED_EMAIL === 'true';
  const secondFactor = requireVerified ? (user.emailVerified === true) : (pinOk || user.emailVerified === true);
  if (secondFactor) return { ...user, role: 'admin' };
  return user;
}
function currentUser(req) {
  const uid = req.headers['x-user-id'];
  const u = uid ? getUser(uid) : null;
  return applyOwnerRole(u, staffPinOk(req));
}

// A booking with NO owner (userId null) must not be readable by an anonymous
// caller — its passport/passenger PII would leak by id enumeration. The creator
// already holds the object from the POST response; anything else needs admin.
// (The app always provisions a user before booking, so this only blocks abuse.)
function ownerlessBookingBlocked(req, res, booking) {
  if (booking.userId) return false; // owned bookings use the normal owner check
  const user = currentUser(req);
  if (user && (user.allAccess || user.role === 'admin')) return false;
  res.status(403).json({ error: 'not-your-booking' });
  return true;
}

// Role guard for privileged endpoints (admin / business / partner consoles).
// Returns true if the caller may proceed; otherwise sends a 403 JSON and returns
// false so the handler can `if (!requireRole(...)) return;`. allAccess accounts
// (the Full-Access demo profile) bypass the role check by design.
// ---- Staff access PIN -------------------------------------------------------
// Set STAFF_ACCESS_PIN in the environment to lock every privileged role behind
// a second factor: privileged email login, demo sign-in AND every privileged
// API call must then carry the PIN (x-staff-pin header or body.staffPin).
// With the PIN unset the prototype behaviour is unchanged — set it in
// production BEFORE going live.
const PRIVILEGED_ROLES = new Set(['admin', 'business', 'merchant', 'partner', 'embassy', 'consulate']);
const staffPin = () => process.env.STAFF_ACCESS_PIN || '';
// ADMIN_EMAILS is the ONLY way to mint a real admin in production (public signup
// can never self-elevate). Any email in this comma-separated allowlist IS an admin
// on every request (env-based, so it's consistent across serverless instances).
// The two factors are the allowlist (env, not user-settable) + an authenticated
// session for that email (Firebase password), so knowing the email alone is never
// enough. e.g.  ADMIN_EMAILS=info@3jntravel.com,ops@3jntravel.com
const isOwnerEmail = (email) => {
  const list = String(process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const e = String(email || '').trim().toLowerCase();
  return !!e && list.includes(e);
};
// Go-live switch: LIVE_MODE=true removes every demo/free-AI affordance —
// guests get cached results only, all AI actions are ACU-funded, and demo
// account surfaces fail closed unless the staff PIN is configured AND supplied.
const LIVE_MODE = () => process.env.LIVE_MODE === 'true';

// PRODUCTION SECRET AUDIT — one place that checks every security-critical env
// secret is set before real traffic. Returns the list of gaps (empty = all good)
// so it can drive both a loud startup warning and the /api/auth/precheck verdict.
// Each gap degrades a specific defence; none is fatal on its own, so the default
// is to WARN (never crash a live deploy). Set STRICT_PROD_SECRETS=true to instead
// fail closed — refuse to boot — for operators who want a hard gate.
function prodSecretGaps() {
  const gaps = [];
  if (!String(process.env.ADMIN_EMAILS || '').trim()) gaps.push('ADMIN_EMAILS is unset — no account can be promoted to admin.');
  if (!String(process.env.STAFF_ACCESS_PIN || '').trim()) gaps.push('STAFF_ACCESS_PIN is unset — the privileged-area second factor is missing.');
  if (!String(process.env.HUMAN_CHECK_SECRET || '').trim()) gaps.push('HUMAN_CHECK_SECRET is unset — anti-bot challenge tokens use a per-process key that resets on every cold start.');
  if (!String(process.env.DATA_ENCRYPTION_KEY || process.env.PII_ENCRYPTION_KEY || '').trim()) gaps.push('DATA_ENCRYPTION_KEY is unset — passport / DOB / national-ID / address are stored in PLAINTEXT at rest.');
  if (!String(process.env.PUBLIC_BASE_URL || process.env.CORS_ORIGIN || '').trim()) gaps.push('PUBLIC_BASE_URL (or CORS_ORIGIN) is unset — post-payment redirect/return URLs fall back to attacker-influenceable request headers.');
  if (sessionTokensEnabled() && !sessionSecretConfigured()) gaps.push('SESSION_TOKENS is on but SESSION_TOKEN_SECRET is unset — every cold start invalidates all sessions.');
  return gaps;
}
// Run once at boot. Warn (or, under STRICT_PROD_SECRETS, hard-fail) only in a
// production / live deployment — dev and test run freely on defaults.
(function auditProdSecretsAtBoot() {
  if (!(process.env.NODE_ENV === 'production' || LIVE_MODE())) return;
  const gaps = prodSecretGaps();
  if (!gaps.length) return;
  const banner = '[prod-secrets] Missing/weak production configuration:\n  - ' + gaps.join('\n  - ');
  if (process.env.STRICT_PROD_SECRETS === 'true') {
    console.error(banner + '\n[prod-secrets] STRICT_PROD_SECRETS=true → refusing to start.');
    throw new Error('prod-secret-audit-failed');
  }
  console.warn(banner + '\n[prod-secrets] Set these in your host (e.g. Vercel → Project → Settings → Environment Variables), then redeploy. Set STRICT_PROD_SECRETS=true to make this fatal.');
})();
// FLIGHT-SECURED SPLIT PAY (staged): when a package's flight must be paid in
// full at booking (instant-only fare) but the hotel is holdable, pay the flight
// now (ticket held) and spread the hotel over instalments. OFF until proven with
// a live test — set SPLIT_PAY_INSTANT_FARES=true to enable.
const splitPayEnabled = () => process.env.SPLIT_PAY_INSTANT_FARES === 'true';
// NO FREE AI ACTION: every AI action is metered + gated by the user's ACU balance.
// Searches keep their per-tier cost (SEARCH_TIERS); these cover the smaller AI
// actions. Guests (no balance) must sign in — new accounts get SIGNUP_STARTER_ACU.
const AI_ACTION_ACU = { growth: 5, assistant: 2, cached: 1 };
// Constant-time secret compare (length-checked) — avoids leaking the secret via
// response-timing, matching the reviewer-key path. Never throws on odd input.
function secretEq(given, expected) {
  const a = Buffer.from(String(given == null ? '' : given));
  const b = Buffer.from(String(expected == null ? '' : expected));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}
function staffPinOk(req) {
  const pin = staffPin();
  if (!pin) return true; // gate not configured
  return secretEq(req.headers['x-staff-pin'], pin) || (req.body && secretEq(req.body.staffPin, pin));
}

function requireRole(req, res, roles) {
  const u = currentUser(req);
  if (u && (u.allAccess || roles.includes(u.role))) {
    // Privileged areas require the staff PIN when one is configured — even a
    // correct role/user id is not enough (ids are not secrets). An allowlisted
    // OWNER (ADMIN_EMAILS) is exempt: their env-allowlist + authenticated session
    // is already the second factor, so they don't also need the PIN (this is what
    // kept the owner locked out of admin API calls).
    if (roles.some((r) => PRIVILEGED_ROLES.has(r)) && !isOwnerEmail(u.email) && !staffPinOk(req)) {
      res.status(403).json({ error: 'staff-pin-required', message: 'This area requires the staff access PIN.' });
      return false;
    }
    return true;
  }
  res.status(403).json({
    error: 'forbidden',
    message: u
      ? `This area requires a ${roles.join(' or ')} account. Your role is ${u.role}.`
      : `Sign in with a ${roles.join(' or ')} account to access this area.`,
  });
  return false;
}

// Escape a string for safe interpolation into outbound HTML email.
function htmlEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// OWNERSHIP GUARD: the caller must be the account identified by `ownerId`,
// or an all-access/admin. Returns the caller on success; writes a 401/403 and
// returns null otherwise. Used on every endpoint that reads/mutates data keyed
// by a user id in the URL (ids are enumerable — they are NOT secrets).
function requireOwner(req, res, ownerId) {
  const u = currentUser(req);
  if (!u) { res.status(401).json({ error: 'auth-required' }); return null; }
  if (u.id !== ownerId && !u.allAccess && u.role !== 'admin') {
    res.status(403).json({ error: 'not-yours', message: 'You can only access your own account data.' });
    return null;
  }
  return u;
}

// Wrap handlers so a thrown error always returns clean JSON — never the empty
// "{}" serialization failure the previous build suffered from.
const safe = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error('[api error]', req.path, err);
    // Log the detail server-side, but never leak internal field names / code
    // shape to the client in production — a generic message only. Dev/test keep
    // the detail for debugging.
    const detail = process.env.NODE_ENV === 'production' ? undefined : String(err.message || err);
    res.status(500).json({ error: 'internal', ...(detail ? { message: detail } : {}) });
  }
};

// ---- Auto-ticketing: create the Duffel order after payment (issue the ticket)
// Is the booking fully paid (total covered by payments)? Instalment bookings
// are NOT fully paid until the final instalment lands.
// Count ONLY plan-funding payments (deposit/instalment/full) — a booking
// change-charge must NOT push a still-owed instalment plan to "fully paid" and
// release the ticket/room/deal early. Single source of truth in instalments.js
// so the ticket-release gate can be unit-tested independently of the server.
function bookingFullyPaid(booking) {
  return isBookingFullyPaid(booking);
}
// FLIGHT-SECURED SPLIT helpers. In a split, the flight (= the deposit) is fully
// paid at booking so it may be ticketed immediately; the ticket is HELD and only
// released on full payment or on hotel-abandonment (the flight is already paid).
function isSplitBooking(booking) { return !!booking?.instalment?.split?.flightSecured; }
function flightPortionFunded(booking) {
  const fl = Number(booking?.instalment?.split?.flightLocal);
  return fl > 0 && planPaid(booking) + 0.01 >= fl;
}
// Has the customer's usable e-ticket been released? A held split ticket is
// released once the booking is paid in full, or explicitly on abandonment.
function ticketReleased(booking) {
  return booking?.fulfilment?.released === true || bookingFullyPaid(booking);
}
// Release a HELD split e-ticket to the customer (full payment reached, or the
// flight is being handed over on hotel-abandonment). Idempotent + notifies once.
function releaseHeldTicket(booking, reason) {
  const ful = booking?.fulfilment;
  if (!ful || ful.ticketing !== 'issued' || ful.released === true) return;
  ful.released = true;
  ful.releasedAt = new Date().toISOString();
  ful.releaseReason = reason || (bookingFullyPaid(booking) ? 'paid-in-full' : 'hotel-abandoned');
  recordAudit({ actor: 'system', role: 'system', action: 'ticketing.released', entity: 'booking', entityId: booking.id, summary: `held e-ticket released (${ful.releaseReason})` });
  if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎫', title: 'Your e-ticket is released', body: ful.releaseReason === 'hotel-abandoned' ? 'Your hotel booking was cancelled, but your flight was paid in full — your e-ticket is now available in your Console.' : 'Your balance is settled — your flight e-ticket is now available in your Console and on its way by email.' });
  try { emailBookingConfirmation(booking); } catch {}
}
// Email the FULL branded booking document (the same printable, "Save as PDF"
// record shown in the Console) once a booking is paid IN FULL — on top of the
// Console copy. Idempotent (claims a flag before the await), so a redelivered
// webhook or a repeated call sends it exactly once. Fires only on a COMPLETED
// booking: fully paid, or a pay-in-full booking with no outstanding instalment.
async function emailBookingConfirmation(booking) {
  if (!booking || booking.confirmationEmailSent) return;
  const completed = bookingFullyPaid(booking) || (!booking.instalment && booking.pointsAwarded);
  if (!completed) return;
  // DEFER: a live flight that's ticketed but whose PNR/e-ticket is still syncing
  // from Duffel → hold the confirmation so the PDF carries the REAL reference, not
  // "e-ticket finalising". It re-fires from the booking-read sync once the PNR
  // lands (never set the send-once flag while deferring).
  const ful = booking.fulfilment || {};
  const liveFlight = (booking.option?.components || []).some((c) => c.type === 'flight' && c.live);
  if (liveFlight && ful.ticketing === 'issued' && (ful.ticketSyncPending || !ful.pnr)) return;
  const lead = booking.leadTraveller || booking.lead || {};
  // Prefer the traveller's own email; fall back to the account owner's email so a
  // booking made without a captured traveller email STILL gets its confirmation
  // PDF (the customer is signed in, so we always have an address to reach them).
  const to = lead.email || booking.lead?.email || (booking.userId ? getUser(booking.userId)?.email : null);
  if (!to) return;
  booking.confirmationEmailSent = true; // claim before await → send-once
  try {
    const sym = booking.option?.pricing?.symbol || '£';
    // Pass the account so the document can fall back to the account name if the
    // booking's lead traveller name is somehow missing (belt-and-braces on top of
    // the booking-creation backfill).
    const acct = booking.userId ? getUser(booking.userId) : null;
    const html = bookingDocument(booking, { user: acct, currencySymbol: sym });
    const ref = booking.fulfilment?.pnr || booking.id;
    // Attach a REAL PDF of the confirmation (not just "print this yourself"). Built
    // by the dependency-free writer so it works on serverless; if it ever throws,
    // the email still goes out with the HTML body (never block the confirmation).
    let attachments;
    try {
      const pdf = bookingPdf(booking, { user: acct, currencySymbol: sym });
      if (pdf && pdf.length) attachments = [{ filename: `3JN-booking-${ref}.pdf`, content: pdf, contentType: 'application/pdf' }];
    } catch (e) { console.error('[confirm-pdf]', e?.message || e); }
    await sendMail({
      to,
      subject: `Your 3JN booking confirmation — ${ref}`,
      text: `Your ${booking.option?.tier || ''} trip is confirmed and paid in full (3JN reference ${booking.id}). Your booking confirmation is attached as a PDF and the full document is in your Console.`,
      html,
      attachments,
      // Trustpilot AFS: BCC the invite address so Trustpilot sends the customer a
      // VERIFIED review invitation (timing controlled in the Trustpilot dashboard).
      // No-op until TRUSTPILOT_AFS_EMAIL is set.
      bcc: trustpilotAfsEmail() || undefined,
    });
    recordAudit({ actor: 'system', role: 'system', action: 'booking.confirmation-emailed', entity: 'booking', entityId: booking.id, summary: `full document emailed to ${to}` });
  } catch (e) { booking.confirmationEmailSent = false; console.error('[confirm-email]', e?.message || e); }
}
// Ticketing failed AFTER money was captured. Actually refund the customer (not
// just tell them we did — there was no refund code before), and ALWAYS raise an
// ops ticket so a human reconciles if the auto-refund can't fire (e.g. multiple
// PaymentIntents from instalments, or Stripe unreachable). Never silently strand
// a paid, unticketed customer.
async function failTicketingWithRefund(booking, reason) {
  const ful = (booking.fulfilment = booking.fulfilment || {});
  ful.ticketing = 'failed'; ful.reason = reason; ful.needsRefund = true;
  let refunded = false;
  if (stripeEnabled() && booking.stripePaymentIntent) {
    const r = await createRefund({ paymentIntentId: booking.stripePaymentIntent }).catch(() => ({ ok: false }));
    if (r.ok) {
      refunded = true; ful.refundId = r.refundId; ful.refundedAt = new Date().toISOString();
      try { recordPayment(booking.id, { type: 'refund', amount: -((r.amount || 0) / 100), gateway: 'stripe', reference: `refund:${r.refundId}` }); } catch {}
    }
  }
  try { createSupportTicket({ userId: booking.userId, intent: 'ops-refund', message: `Ticketing FAILED for booking ${booking.id} (${reason}). ${refunded ? `Auto-refund issued (${ful.refundId}).` : 'AUTO-REFUND DID NOT FIRE — refund the customer manually and check for partial/instalment captures.'}`, reason: 'ticketing-failed' }); } catch {}
  recordAudit({ actor: 'system', role: 'system', action: 'ticketing.failed', entity: 'booking', entityId: booking.id, summary: `${reason}${refunded ? ' · refunded' : ' · ops-refund-queued'}` });
  if (booking.userId) pushNotification(booking.userId, { type: 'warning', icon: '⚠️', title: 'Refund in progress', body: `We couldn't issue your ticket (${reason}). ${refunded ? 'Your payment has been refunded in full.' : 'Our team is processing your full refund now — you will get a confirmation shortly.'}` });
}

// The passenger manifest is short of the number of seats on the fare (a group
// or family flight where not every traveller's name was captured). NEVER
// fabricate names — a ticket issued as "Guest2 Traveller" is a denied-boarding
// at the airport. Instead HOLD the booking for ops, ask the customer for the
// missing traveller details, and let a human complete the manifest before any
// ticket is issued. No refund: the booking is valid, it just needs names.
async function failManifestToOps(booking, offerCount, manifestCount) {
  const ful = (booking.fulfilment = booking.fulfilment || {});
  if (ful.ticketing === 'manifest-hold') return; // idempotent
  ful.ticketing = 'manifest-hold';
  ful.reason = `manifest-incomplete:${manifestCount}/${offerCount}`;
  ful.manifestHeldAt = new Date().toISOString();
  try { createSupportTicket({ userId: booking.userId, intent: 'ops-manifest', message: `Booking ${booking.id} is paid but the passenger manifest is incomplete (${manifestCount} of ${offerCount} names). Collect the full traveller list from the customer, complete the manifest, then release for ticketing. DO NOT issue with placeholder names.`, reason: 'manifest-incomplete' }); } catch {}
  recordAudit({ actor: 'system', role: 'system', action: 'ticketing.manifest-hold', entity: 'booking', entityId: booking.id, summary: `${manifestCount}/${offerCount} names — held for ops` });
  if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: '📝', title: 'One more step — traveller names', body: `Your booking is secured. We just need the full name (as on passport) for every traveller before we can issue tickets. Please add them in your Console or reply to our team — your seats are held.` });
}

// Duffel single-use offers: a second attempt to book an offer we already booked
// returns "...offers ... has already been booked...". That error is PROOF the
// ticket exists — it must be handled as success, never as a failure/refund.
const offerAlreadyBooked = (e) => /already\s+(been\s+)?booked/i.test(String(e || ''));

// The booking → ticket lifecycle (the model: WE book, WE issue the ticket).
//   • Pay in full  → issue the ticket now (Duffel order, instant).
//   • Instalments  → HOLD the fare now (Duffel hold order); issue the ticket
//     automatically when the final instalment is paid.
async function autoTicketFlight(booking) {
  // Never issue a real ticket unless real money can be captured (Stripe on).
  // Stops the DUFFEL-on / STRIPE-off config from ticketing on simulated payment.
  if (!liveFulfilmentAllowed()) return;
  // Kiwi Tequila (LCC) fares have a bookingToken instead of a Duffel offerId.
  // They are ticketed by the OPS DESK through Kiwi's booking flow — money is
  // captured only after check_flights re-validation, and the customer is told
  // exactly what happens next. Never silent, never fabricated.
  const lccFlight = (booking.option?.components || []).find((c) => c.type === 'flight' && c.live && c.details?.bookingToken && !c.details?.offerId);
  if (lccFlight) {
    const ful = (booking.fulfilment = booking.fulfilment || {});
    if (ful.ticketing === 'issued' || ful.ticketing === 'ops-queue') return;
    ful.source = 'kiwi-tequila';
    ful.bookingToken = lccFlight.details.bookingToken;
    ful.opsDeepLink = lccFlight.details.deepLink || null;
    // DEPOSIT / INSTALMENT: never release the ticket on a part-payment. Reserve
    // the fare and HOLD — the ops desk issues the ticket ONLY once the balance is
    // paid in full. (The final instalment re-fires this handler, and by then
    // bookingFullyPaid is true, so it falls through to the ops-queue below.)
    if (!bookingFullyPaid(booking)) {
      if (ful.ticketing === 'ops-hold') return; // idempotent
      ful.ticketing = 'ops-hold';
      ful.heldAt = new Date().toISOString();
      recordAudit({ actor: 'system', role: 'system', action: 'ticketing.deposit-hold', entity: 'booking', entityId: booking.id, summary: `${lccFlight.supplier} — held on deposit, ticket issues on full payment` });
      if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: '🎟️', title: 'Seats reserved — pay the balance to ticket', body: `Your ${lccFlight.supplier} fare is reserved at the price you locked. Your e-ticket is issued the moment the balance is paid in full — that protects both your seat and your price.` });
      return;
    }
    // FULLY PAID: queue the ops desk to issue the ticket.
    ful.ticketing = 'ops-queue';
    ful.queuedAt = new Date().toISOString();
    createSupportTicket({
      userId: booking.userId, intent: 'ops-ticketing',
      message: `Issue LCC ticket for booking ${booking.id} — ${lccFlight.supplier}, paid IN FULL · token ${String(lccFlight.details.bookingToken).slice(0, 24)}…`,
      reason: 'LCC fare (Kiwi Tequila) — ticket via Kiwi booking flow',
    });
    recordAudit({ actor: 'system', role: 'system', action: 'ticketing.ops-queued', entity: 'booking', entityId: booking.id, summary: `${lccFlight.supplier} via Kiwi Tequila — ops desk issues` });
    if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎟️', title: 'Booking confirmed — ticket on its way', body: `Your ${lccFlight.supplier} fare is confirmed at the charged price. Our ops desk is issuing the ticket now — your airline reference arrives shortly (normally under an hour).` });
    return;
  }
  // TBO Air (consolidator) fares carry a TBO TraceId/ResultIndex instead of a
  // Duffel offerId. Until the TBO FareQuote→Book→Ticket flow is certified, they
  // are ticketed by the OPS DESK through TBO — same safe pattern as the LCC path:
  // hold on a deposit, queue ops on full payment. A paid TBO fare is never left
  // silently unticketed.
  const tboFlight = (booking.option?.components || []).find((c) => c.type === 'flight' && c.live && c.details?.tboResultIndex && !c.details?.offerId);
  if (tboFlight) {
    const ful = (booking.fulfilment = booking.fulfilment || {});
    if (ful.ticketing === 'issued' || ful.ticketing === 'ops-queue') return;
    ful.source = 'tbo-air';
    ful.tboTraceId = tboFlight.details.tboTraceId || null;
    ful.tboResultIndex = tboFlight.details.tboResultIndex || null;
    if (!bookingFullyPaid(booking)) {
      if (ful.ticketing === 'ops-hold') return;
      ful.ticketing = 'ops-hold';
      ful.heldAt = new Date().toISOString();
      recordAudit({ actor: 'system', role: 'system', action: 'ticketing.deposit-hold', entity: 'booking', entityId: booking.id, summary: `${tboFlight.supplier} (TBO Air) — held on deposit, ticket issues on full payment` });
      if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: '🎟️', title: 'Seats reserved — pay the balance to ticket', body: `Your ${tboFlight.supplier} fare is reserved at the price you locked. Your e-ticket is issued the moment the balance is paid in full.` });
      return;
    }
    // FULLY PAID — attempt live ticketing via TBO (FareQuote → Book → Ticket).
    // On ANY failure we fall through to the ops desk, so a paid fare is never left
    // silently unticketed. Never ticket with placeholder names (denied boarding):
    // require a real name for every seat, exactly like the Duffel path.
    ful.ticketing = 'issuing';
    const acct = booking.userId ? getUser(booking.userId) : null;
    const tp = acct?.travelProfile || {};
    const named = (Array.isArray(booking.travellers) ? booking.travellers : [])
      .filter((t) => t && String(t.fullName || `${t.firstName || ''} ${t.lastName || ''}`).trim());
    if (!named.length && (tp.fullLegalName || acct?.name)) {
      named.push({ fullName: tp.fullLegalName || [tp.firstName, tp.middleName, tp.lastName].filter(Boolean).join(' ') || acct.name, dob: tp.dob, gender: tp.gender, passportNumber: tp.passportNumber, passportExpiry: tp.passportExpiry, nationality: tp.nationality });
    }
    const paxTotal = tboFlight.details.passengers || named.length || 1;
    const lead = booking.leadTraveller || booking.lead || {};
    const contactEmail = lead.email || acct?.email || tp.email || '';
    const contactPhone = lead.phone || tp.mobile || tp.secondaryPhone || '';
    if (named.length >= paxTotal && tboAirEnabled()) {
      const r = await bookTboAirFlight({
        traceId: tboFlight.details.tboTraceId, resultIndex: tboFlight.details.tboResultIndex,
        isLCC: tboFlight.details.tboIsLCC === true, manifest: named, contactEmail, contactPhone,
        maxAmountUSD: tboFlight.priceUSD || null,
      }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
      if (r.ok) {
        ful.ticketing = 'issued'; ful.source = 'tbo-air'; ful.ticketedAt = new Date().toISOString();
        ful.pnr = r.pnr || null; ful.ticketNumbers = r.ticketNumbers || []; ful.tboBookingId = r.bookingId ?? null;
        recordAudit({ actor: 'system', role: 'system', action: 'ticketing.issued', entity: 'booking', entityId: booking.id, summary: `${tboFlight.supplier} via TBO Air — PNR ${r.pnr || 'n/a'}` });
        if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎟️', title: 'E-ticket issued', body: `Your ${tboFlight.supplier} ticket is issued${r.pnr ? ` — PNR ${r.pnr}` : ''}. Your e-ticket is in your Console.` });
        return;
      }
      recordAudit({ actor: 'system', role: 'system', action: 'ticketing.tbo-fallback', entity: 'booking', entityId: booking.id, summary: `${tboFlight.supplier} TBO auto-ticket failed (${r.error}) → ops desk` });
    }
    // FALLBACK: ops desk issues via the TBO portal (auto-ticket off, not enough
    // real names, or a TBO failure). Paid-but-unticketed is impossible — queued.
    ful.ticketing = 'ops-queue';
    ful.queuedAt = new Date().toISOString();
    createSupportTicket({
      userId: booking.userId, intent: 'ops-ticketing',
      message: `Issue TBO Air ticket for booking ${booking.id} — ${tboFlight.supplier}, paid IN FULL · TraceId ${String(tboFlight.details.tboTraceId || '').slice(0, 24)} · ResultIndex ${String(tboFlight.details.tboResultIndex || '').slice(0, 40)}. FareQuote to re-validate, then Book/Ticket in the TBO Air portal.`,
      reason: 'TBO Air consolidator fare — ticket via TBO booking flow',
    });
    recordAudit({ actor: 'system', role: 'system', action: 'ticketing.ops-queued', entity: 'booking', entityId: booking.id, summary: `${tboFlight.supplier} via TBO Air — ops desk issues` });
    if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎟️', title: 'Booking confirmed — ticket on its way', body: `Your ${tboFlight.supplier} fare is confirmed at the charged price. Our ops desk is issuing the ticket now — your airline reference arrives shortly.` });
    return;
  }
  const flight = (booking.option?.components || []).find((c) => c.type === 'flight' && c.live && c.details?.offerId);
  if (!flight || !liveFlightsEnabled()) return;
  const ful = () => (booking.fulfilment = booking.fulfilment || {});
  // HELD TICKET: a ticket that's been ISSUED but not yet released (a split flight,
  // or a holdable fare auto-secured early once payments covered the fare) is
  // RELEASED when the balance is fully paid. This runs BEFORE the idempotency
  // return below, because a held booking re-enters here on each later instalment.
  if (booking.fulfilment?.ticketing === 'issued' && booking.fulfilment?.released === false) {
    if (bookingFullyPaid(booking)) releaseHeldTicket(booking, 'paid-in-full');
    return;
  }
  // CONCURRENCY CLAIM: two redelivered webhooks can enter here at the same time;
  // the async createDuffelOrder means both could pass an 'issued' check that is
  // only set AFTER the await → double order/charge. Claim the booking
  // SYNCHRONOUSLY (before any await) so only the first proceeds.
  const stage = booking.fulfilment?.ticketing;
  // STRONG IDEMPOTENCY: a completed Duffel order (issued, or a real order id) is
  // final — never re-enter and re-book its single-use offer.
  if (stage === 'issued' || stage === 'issuing' || booking.fulfilment?.duffelOrderId) return;
  // BUILD the passenger manifest and REFUSE to fabricate names — a group ticket
  // issued with placeholder names ("Guest2 Traveller") means denied boarding.
  const offerPax = flight.details.offerPassengers || [];
  const manifest = Array.isArray(booking.travellers) && booking.travellers.length ? booking.travellers : (booking.leadTraveller ? [booking.leadTraveller] : []);
  if (offerPax.length > 1 && manifest.filter((t) => t && String(t.fullName || '').trim()).length < offerPax.length) {
    await failManifestToOps(booking, offerPax.length, manifest.length);
    return;
  }
  // Booking contact for Duffel (required): the account owner's email + profile
  // mobile, so even a booking with no traveller phone still tickets.
  const acct = booking.userId ? getUser(booking.userId) : null;
  // NAME/IDENTITY BACKFILL: never ticket as the "Lead traveller" placeholder — a
  // ticket must carry the real passport name or it's a denied-boarding. When the
  // booking's lead has no real name, pull it (and DOB/passport) from the saved
  // Master Travel Profile, and persist it back onto the booking so the document,
  // e-ticket and PNR all show the correct traveller.
  const tp = acct?.travelProfile || {};
  const profileName = (tp.fullLegalName || [tp.firstName, tp.middleName, tp.lastName].filter(Boolean).join(' ') || acct?.name || '').trim();
  booking.leadTraveller = booking.leadTraveller || booking.lead || {};
  const lt = booking.leadTraveller;
  if (!String(lt.fullName || '').trim() && profileName) lt.fullName = profileName;
  if (!lt.dob && tp.dob) lt.dob = tp.dob;
  if (!lt.email && acct?.email) lt.email = acct.email;
  if (!lt.phone && (tp.mobile || tp.secondaryPhone)) lt.phone = tp.mobile || tp.secondaryPhone;
  if (!lt.passportNumber && tp.passportNumber) lt.passportNumber = tp.passportNumber;
  if (!lt.passportExpiry && tp.passportExpiry) lt.passportExpiry = tp.passportExpiry;
  if (!lt.nationality && tp.nationality) lt.nationality = tp.nationality;
  const contactEmail = lt.email || acct?.email || '';
  const contactPhone = lt.phone || tp.mobile || tp.secondaryPhone || '';
  const passengers = duffelOrderPassengers(offerPax, lt, { departureDate: flight.details.outbound?.date, travellers: booking.travellers, contactEmail, contactPhone });
  // FLIGHT-SECURED SPLIT: the flight portion (= the deposit) is paid at booking,
  // so the flight may be ticketed now even though the whole booking (hotel) isn't
  // paid. issueNow drives ticketing; the ticket is then HELD (released === false)
  // until full payment or hotel-abandonment.
  const split = isSplitBooking(booking);
  const flightFunded = split && flightPortionFunded(booking);
  const fullyPaid = bookingFullyPaid(booking);
  const issueNow = fullyPaid || flightFunded;
  // TICKETED BAGGAGE: bags the customer paid for at checkout are added to the
  // Duffel order (so they issue) and the airline is paid for them in the offer
  // currency alongside the fare. If the order/pay rejects with them, the whole
  // booking refunds via the paths below — never charged-without-fulfilment.
  const bagServices = Array.isArray(booking.baggageServices) ? booking.baggageServices : [];
  const bagOfferAmt = bagServices.length ? (Number(booking.baggageOfferAmount) || 0) : 0;

  // --- INSTALMENT: hold the fare (once), issue later on completion ----------
  // A flight-secured split with the flight funded skips this hold branch and
  // goes straight to issuance below (the ticket is then held, not released).
  if (!issueNow) {
    if (booking.fulfilment?.holdOrderId || booking.fulfilment?.ticketing === 'issued' || booking.fulfilment?.ticketing === 'holding') return;
    ful().ticketing = 'holding'; // claim before the await
    const check = await validateDuffelOffer(flight.details.offerId);
    if (check.ok && (check.expired || check.live === false)) {
      await failTicketingWithRefund(booking, 'offer-expired-before-hold');
      return;
    }
    // SAFETY NET: never hold a fare the airline requires paid in full — the hold
    // would create a PNR that can never be paid later (money taken, no ticket).
    // The plan gate normally forces pay-in-full for these, so we should only get
    // here on a stale/legacy booking: DON'T hold and DON'T refund the deposit —
    // mark it awaiting full payment and tell the customer so they can settle it.
    if (flight.details.requiresInstantPayment || check.requiresInstantPayment) {
      ful().ticketing = 'instant-required';
      booking.fulfilment.reason = 'fare-requires-full-payment';
      if (booking.userId) pushNotification(booking.userId, { type: 'warning', icon: '💳', title: 'Pay in full to ticket this fare', body: 'This airline requires this fare to be paid in full to issue the ticket — it cannot be held on instalments. Pay the remaining balance in your Console and your e-ticket issues immediately.' });
      return;
    }
    // GUARANTEED HOLIDAY LOCK + TICKET-RELEASE GATE — the anti-abuse rule:
    // an instalment booking is NEVER ticketed while a balance remains. Paying 3/4
    // and abandoning the last 1/4 can NOT yield a ticket worth more than was paid —
    // because no ticket is issued until the balance is £0. The PRICE is locked and
    // the fare is secured (consolidator/allocation near departure, funded by the
    // customer's own completed payments); the e-ticket issues only at full payment.
    // We NEVER front 3JN cash for a ticket the customer hasn't finished paying.
    const rate = booking.option?.pricing?.rateFromUSD || 0.79;
    const sym = booking.option?.pricing?.symbol || '£';
    const plan = flightSecuringPlan(booking, { rateFromUSD: rate });
    const fareFunded = plan.action === 'ticket-now'; // payments already cover the net fare
    // AUTO-SECURE WHEN FUNDED (staged): the customer's instalments now cover the
    // net fare (front cap £0 → not a penny of 3JN cash) AND the offer is still
    // live — so BUY the ticket now and HOLD it. This locks price + seat early with
    // the customer's OWN money; the e-ticket still releases only at £0 balance (or
    // on abandonment — they keep what they've paid for). If the purchase fails, we
    // fall through to the safe lock-scheduled/ops path (a funded booking is never
    // refunded away).
    // FARE-ABSORB CEILING: never auto-pay the airline above the funded ceiling —
    // for this price-locked instalment booking that's the collected fare PLUS the
    // lock margin we banked to absorb movement (the customer's own money, capped
    // at the disclosed guarantee). Above it the rise is UNFUNDED → fall through to
    // the safe lock-scheduled/ops path instead of eating the difference blind.
    const collectedUSD = Number(flight.priceUSD) || 0;
    const absorbCeil = fareAbsorbCeiling(collectedUSD, { locked: true });
    const fareOverCollected = collectedUSD > 0 && typeof check.priceUSD === 'number' && check.priceUSD > absorbCeil.ceilingUSD;
    if (splitPayEnabled() && fareFunded && check.ok && !check.expired && check.live !== false && !fareOverCollected) {
      const baseAmt = Number(check.amount != null ? check.amount : flight.details.liveAmount) || 0;
      const secured = await createDuffelOrder({ offerId: flight.details.offerId, passengers, paymentAmount: Math.round((baseAmt + bagOfferAmt) * 100) / 100, paymentCurrency: check.currency || flight.details.liveCurrency || 'GBP', idempotencyKey: `order:${booking.id}`, services: bagServices, device: booking.device }).catch((e) => ({ ok: false, error: e?.message || 'exception' }));
      if (secured.ok) {
        ful();
        booking.fulfilment.ticketing = 'issued';
        booking.fulfilment.duffelOrderId = secured.order.id;
        booking.fulfilment.pnr = secured.order.bookingReference;
        booking.fulfilment.ticketNumbers = secured.order.ticketNumbers;
        booking.fulfilment.issuedAt = new Date().toISOString();
        booking.fulfilment.securedEarly = true;
        booking.fulfilment.released = false; // HELD until the balance is £0
        booking.fulfilment.heldReason = 'awaiting-balance';
        booking.fulfilment.ticketSyncPending = !(secured.order.bookingReference && (secured.order.ticketNumbers || []).length);
        recordAudit({ actor: 'system', role: 'system', action: 'ticketing.secured-early', entity: 'booking', entityId: booking.id, summary: `payments cover the fare (${sym}${plan.paidGbp} ≥ ${sym}${plan.netGbp}) — ticket bought & HELD; releases at ${sym}0` });
        if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🔒', title: 'Your flight is secured', body: `Your payments now cover the flight, so we've locked your ticket in — held on your account and released the moment your balance reaches ${sym}0. No price risk from here.` });
        return;
      }
      // Purchase failed → fall through to the safe lock-scheduled path (no refund).
    }
    const firstLock = booking.fulfilment?.ticketing !== 'lock-scheduled';
    ful().ticketing = 'lock-scheduled';
    booking.fulfilment.lockScheduled = { netGbp: plan.netGbp, paidGbp: plan.paidGbp, gapGbp: plan.gapGbp, fareFunded, at: new Date().toISOString() };
    // Raise the ops "secure the flight" work-order ONCE (a later instalment
    // re-enters this path; don't stack duplicate tickets).
    if (firstLock) try {
      createSupportTicket({ userId: booking.userId, bookingId: booking.id, intent: 'ops-secure-flight',
        message: `SECURE FLIGHT before departure — booking ${booking.id}. Price is LOCKED for the customer at their booked rate. Net fare ≈ ${sym}${plan.netGbp}, paid so far ${sym}${plan.paidGbp}, shortfall ${sym}${plan.gapGbp}. The e-ticket is issued ONLY when the balance is £0 (anti-abuse gate). Secure via consolidator/allocation near departure once fully paid — re-price within the lock margin (${Math.round(lockMarginPct() * 100)}%). Do NOT exceed the locked customer price, and do NOT issue before full payment.`,
        reason: 'guaranteed-lock: flight to be secured before departure' });
    } catch { /* still confirm the booking */ }
    if (firstLock && booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🔒', title: 'Booking confirmed — price locked', body: `Your trip is confirmed and your price is locked at ${sym}${Number(booking.option?.pricing?.local?.total || 0).toFixed(2)}. Pay monthly, interest-free — no increases before you travel. Your e-ticket is issued and released the moment your balance reaches ${sym}0.` });
    if (firstLock) recordAudit({ actor: 'system', role: 'system', action: 'ticketing.lock-scheduled', entity: 'booking', entityId: booking.id, summary: `price locked · fare ${sym}${plan.netGbp} · paid ${sym}${plan.paidGbp} · e-ticket gated until balance £0` });
    return;
  }

  // --- FULLY PAID: issue the ticket ----------------------------------------
  // IDEMPOTENCY: Stripe legitimately re-delivers checkout.session.completed. If
  // the ticket is already issued, stop — otherwise we'd create a SECOND Duffel
  // order (double ticket + double charge), or re-pay an already-paid hold order
  // and wrongly flag a correctly-ticketed booking for refund.
  if (booking.fulfilment?.ticketing === 'issued') return;
  // MONEY-SAFETY + RELEASE GATE (the "paid 3/4, walk on the rest" abuse): NEVER
  // issue a ticket unless what's paid covers the flight. For a NORMAL booking
  // that means the whole balance is £0. For a FLIGHT-SECURED SPLIT the flight IS
  // fully paid (it's the deposit) even though the hotel isn't — so the flight may
  // ticket, but the ticket is HELD (released only at full payment / abandonment).
  // Either way, no ticket ever exists worth more than has been paid for it.
  if (!issueNow) return;
  let order;
  if (booking.fulfilment?.holdOrderId) {
    // Pay off the held order → issues the ticket. Pay the HELD ORDER'S total
    // (which already includes any held bags); fall back to fare + bags if unknown.
    const holdAmount = booking.fulfilment.holdTotalAmount != null
      ? booking.fulfilment.holdTotalAmount
      : Math.round(((Number(flight.details.liveAmount) || 0) + bagOfferAmt) * 100) / 100;
    const pay = await payDuffelOrder({ orderId: booking.fulfilment.holdOrderId, amount: holdAmount, currency: booking.fulfilment.holdTotalCurrency || flight.details.liveCurrency || 'GBP', idempotencyKey: `pay:${booking.id}`, device: booking.device });
    order = pay.ok ? { ok: true, order: { id: booking.fulfilment.holdOrderId, bookingReference: pay.order.bookingReference || booking.fulfilment.pnr, ticketNumbers: pay.order.ticketNumbers } } : pay;
  } else {
    const check = await validateDuffelOffer(flight.details.offerId);
    if (check.ok && (check.expired || check.live === false)) {
      // A LOCK-SCHEDULED booking's original offer always expires before departure —
      // that's expected. NEVER refund a price-locked (often fully-paid) customer;
      // the ops desk secures the fare live (consolidator / fresh booking) and issues
      // the ticket. Keep it in the secure-flight queue with the payment status.
      const wasLocked = booking.fulfilment?.ticketing === 'lock-scheduled' || booking.fulfilment?.lockScheduled;
      if (wasLocked) {
        ful().ticketing = 'lock-scheduled';
        booking.fulfilment.readyToSecure = bookingFullyPaid(booking);
        try { for (const t of listSupportTickets('open')) if (t.intent === 'ops-secure-flight' && t.bookingId === booking.id) { /* keep the existing work-order */ } } catch {}
        if (booking.userId && bookingFullyPaid(booking)) pushNotification(booking.userId, { type: 'info', icon: '🔒', title: 'Paid in full — securing your ticket', body: 'Your balance is paid and your price is locked. Our team is securing your e-ticket now — it will be emailed to you shortly.' });
        recordAudit({ actor: 'system', role: 'system', action: 'ticketing.secure-pending', entity: 'booking', entityId: booking.id, summary: `price-locked · ${bookingFullyPaid(booking) ? 'PAID IN FULL — secure now' : 'awaiting balance'}` });
        return;
      }
      await failTicketingWithRefund(booking, 'offer-expired-before-ticketing');
      return;
    }
    // FARE-ABSORB CEILING: never auto-pay the airline above the funded ceiling.
    // A price-locked booking banked the lock margin to absorb movement, so its
    // ceiling is collected × (1 + lockMargin); a non-locked instant fare gets only
    // the thin drift tolerance. Above the ceiling the rise is UNFUNDED:
    //   • price-locked  → NEVER auto-refund (that breaks the guarantee). Hand to
    //     ops to secure within the locked price via consolidator/alternative.
    //   • non-locked    → refund/ops as before (no guarantee was sold).
    const collectedUSD = Number(flight.priceUSD) || 0;
    const isLocked = booking.fulfilment?.ticketing === 'lock-scheduled' || !!booking.fulfilment?.lockScheduled || !!booking.instalment;
    const absorbCeil = fareAbsorbCeiling(collectedUSD, { locked: isLocked });
    if (collectedUSD > 0 && typeof check.priceUSD === 'number' && check.priceUSD > absorbCeil.ceilingUSD) {
      if (isLocked) {
        ful().ticketing = 'lock-scheduled';
        booking.fulfilment.readyToSecure = bookingFullyPaid(booking);
        booking.fulfilment.fareRiseUnfunded = { collectedUSD, liveUSD: check.priceUSD, ceilingUSD: absorbCeil.ceilingUSD, at: new Date().toISOString() };
        try {
          createSupportTicket({ userId: booking.userId, bookingId: booking.id, intent: 'ops-secure-flight',
            message: `FARE ROSE ABOVE THE FUNDED CEILING for price-locked booking ${booking.id}. Collected ≈ $${collectedUSD.toFixed(2)}, funded ceiling $${absorbCeil.ceilingUSD.toFixed(2)} (+${Math.round(absorbCeil.pct * 100)}% lock margin), live fare $${Number(check.priceUSD).toFixed(2)}. The customer's price is GUARANTEED — do NOT refund and do NOT charge them more. Secure within the locked price via consolidator/allocation or an equivalent alternative, and escalate if none exists.`,
            reason: 'fare-rose-above-funded-ceiling' });
        } catch {}
        if (booking.userId && bookingFullyPaid(booking)) pushNotification(booking.userId, { type: 'info', icon: '🔒', title: 'Paid in full — securing your ticket', body: 'Your balance is paid and your price is locked. Our team is securing your e-ticket now — it will be emailed to you shortly.' });
        recordAudit({ actor: 'system', role: 'system', action: 'ticketing.secure-pending', entity: 'booking', entityId: booking.id, summary: `fare above funded ceiling ($${Number(check.priceUSD).toFixed(2)} > $${absorbCeil.ceilingUSD.toFixed(2)}) · guarantee held · ops securing` });
        return;
      }
      await failTicketingWithRefund(booking, 'fare-rose-above-collected');
      return;
    }
    // Pay the fare + the ticketed bags (offer currency).
    const baseAmt = Number(check.amount != null ? check.amount : flight.details.liveAmount) || 0;
    order = await createDuffelOrder({ offerId: flight.details.offerId, passengers, paymentAmount: Math.round((baseAmt + bagOfferAmt) * 100) / 100, paymentCurrency: check.currency || flight.details.liveCurrency || 'GBP', idempotencyKey: `order:${booking.id}`, services: bagServices, device: booking.device });
  }
  if (!order.ok) {
    // Same guard on the issue path: an "already booked" offer means we already
    // ticketed it — treat as issued, never refund a correctly-ticketed customer.
    if (offerAlreadyBooked(order.error)) { ful(); if (booking.fulfilment.ticketing !== 'issued') { booking.fulfilment.ticketing = 'issued'; booking.fulfilment.ticketSyncPending = !booking.fulfilment.pnr; } return; }
    await failTicketingWithRefund(booking, order.error || 'ticket-issue-failed');
    return;
  }
  ful();
  booking.fulfilment.ticketing = 'issued';
  booking.fulfilment.duffelOrderId = order.order.id;
  booking.fulfilment.pnr = order.order.bookingReference;
  booking.fulfilment.ticketNumbers = order.order.ticketNumbers;
  booking.fulfilment.issuedAt = new Date().toISOString();
  // FLIGHT-SECURED SPLIT: the flight is ticketed but the e-ticket is HELD until
  // the hotel balance is paid (or released on abandonment). A normal booking
  // (paid in full) releases immediately.
  booking.fulfilment.split = split || undefined;
  booking.fulfilment.released = !(split && !fullyPaid);
  if (split && !fullyPaid) booking.fulfilment.heldReason = 'awaiting-hotel-balance';
  // Duffel may still be populating the PNR / e-ticket documents — flag it so a
  // later booking read re-syncs them onto the customer's record.
  booking.fulfilment.ticketSyncPending = !(order.order.bookingReference && (order.order.ticketNumbers || []).length);
  recordAudit({ actor: 'system', role: 'system', action: 'ticketing.issued', entity: 'booking', entityId: booking.id, summary: `PNR ${order.order.bookingReference || '(syncing)'} · ${(order.order.ticketNumbers || []).length} e-ticket(s)${booking.fulfilment.released ? '' : ' · HELD (split, awaiting hotel balance)'}` });
  const ref = order.order.bookingReference;
  // HELD split ticket: confirm the flight is secured but DON'T hand over the
  // e-ticket yet — it releases when the hotel balance is settled.
  if (!booking.fulfilment.released) {
    if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🔒', title: 'Flight secured & ticketed', body: `Your flight is paid in full and ticketed${ref ? ` (airline reference ${ref})` : ''}. Your e-ticket is held on your account and released the moment your hotel balance is paid — pay it early anytime.` });
    return;
  }
  // Only tell the customer "ticketed" with a REAL airline reference — never send
  // "reference: null". If Duffel hasn't populated the PNR yet, the booking-read
  // sync fires this once it lands (via the deferred confirmation).
  if (ref) {
    if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎫', title: 'Ticket issued', body: `Your flight is ticketed — airline reference ${ref}. E-tickets are in your Console and on their way by email.` });
    if (booking.lead?.email) {
      try { await sendMail({ to: booking.lead.email, subject: `Your ticket is confirmed — ${ref}`, text: `Your flight is ticketed. Airline booking reference: ${ref}. E-ticket(s): ${(order.order.ticketNumbers || []).join(', ')}.`, html: `<p>Your flight is ticketed.</p><p><strong>Airline booking reference:</strong> ${htmlEsc(ref)}</p>` }); } catch {}
    }
  }
}

// Re-sync a Duffel order's PNR + e-ticket numbers onto the booking. Duffel issues
// them ASYNCHRONOUSLY, so an instant order can be created before they exist — the
// data is "in Duffel but not on the customer". Called on a booking read while
// ticketSyncPending. Best-effort; never throws.
async function syncDuffelTicket(booking) {
  const ful = booking?.fulfilment;
  if (!ful || !ful.duffelOrderId || !liveFlightsEnabled()) return false;
  // Sync whenever an issued order is still missing its PNR or e-ticket numbers —
  // covers both the freshly-flagged case AND older bookings issued before the
  // sync existed (their pnr/tickets were captured empty from the create response).
  const needs = ful.ticketSyncPending || (ful.ticketing === 'issued' && (!ful.pnr || !(ful.ticketNumbers || []).length));
  if (!needs) return false;
  const synced = (await getDuffelOrder(ful.duffelOrderId).catch(() => null))?.order;
  if (!synced) return false;
  let changed = false;
  if (synced.bookingReference && !ful.pnr) { ful.pnr = synced.bookingReference; changed = true; }
  if (synced.ticketNumbers?.length && !(ful.ticketNumbers || []).length) { ful.ticketNumbers = synced.ticketNumbers; changed = true; }
  if (ful.pnr && (ful.ticketNumbers || []).length) { ful.ticketSyncPending = false; changed = true; }
  if (changed) recordAudit({ actor: 'system', role: 'system', action: 'ticketing.synced', entity: 'booking', entityId: booking.id, summary: `PNR ${ful.pnr || '—'} · ${(ful.ticketNumbers || []).length} e-ticket(s)` });
  return changed;
}

// AUTO-BOOK the hotel via Duffel Stays once payment is captured — the hotel
// equivalent of autoTicketFlight. Idempotent; on any failure it hands the room
// to the ops desk (support ticket) so a paid stay is never left unbooked.
async function autoBookStays(booking) {
  if (!liveFulfilmentAllowed()) return; // no real capture → never place a real order
  const hotel = (booking.option?.components || []).find((c) => c.type === 'hotel' && c.live && c.details?.staysSearchResultId);
  if (!hotel || !duffelStaysEnabled()) return;
  const ful = (booking.fulfilment = booking.fulfilment || {});
  if (ful.stayStatus === 'booked') return; // idempotent — webhooks redeliver
  // DEPOSIT / INSTALMENT: don't commit the room on a part-payment. Reserve only;
  // the room is actually booked once the balance is paid in full (the final
  // instalment re-fires this handler with bookingFullyPaid === true).
  if (!bookingFullyPaid(booking)) {
    if (ful.stayStatus !== 'reserved') {
      ful.stayStatus = 'reserved';
      recordAudit({ actor: 'system', role: 'system', action: 'stays.deposit-hold', entity: 'booking', entityId: booking.id, summary: `${hotel.supplier} — reserved on deposit, books on full payment` });
    }
    return;
  }
  const lead = booking.leadTraveller || booking.lead || {};
  // Build the FULL guest list — Duffel Stays rejects a room booked for fewer
  // guests than the rate was quoted for. Use every named traveller on the
  // booking (a family/group stay), falling back to the lead when that's all we
  // have. Names are split into given/family the same way the flight manifest is.
  const toGuest = (t) => {
    const parts = String(t?.fullName || '').trim().split(/\s+/).filter(Boolean);
    return { given_name: parts[0] || 'Guest', family_name: parts.slice(1).join(' ') || (parts[0] ? parts[0] : 'Traveller') };
  };
  const named = (Array.isArray(booking.travellers) && booking.travellers.length ? booking.travellers : [lead]).filter((t) => t && String(t.fullName || '').trim());
  const guests = (named.length ? named : [lead]).map(toGuest);
  const r = await bookDuffelStay({
    searchResultId: hotel.details.staysSearchResultId,
    guests, email: lead.email, phone: lead.phone,
    maxAmountUSD: hotel.priceUSD || null,
    device: booking.device,
  }).catch((e) => ({ ok: false, error: e?.message || 'exception' }));
  if (r.ok) {
    ful.stayStatus = 'booked';
    ful.stayReference = r.reference;
    ful.stayBookingId = r.bookingId;
    hotel.details.confirmation = r.reference;
    hotel.details.fulfilledVia = 'auto:stays-api';
    recordAudit({ actor: 'system', role: 'system', action: 'stays.booked', entity: 'booking', entityId: booking.id, summary: `hotel ref ${r.reference} · ${hotel.supplier}` });
    if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🏨', title: 'Hotel confirmed', body: `${hotel.supplier} is booked — confirmation ${r.reference}. Details are in your Console.` });
    if (lead.email) { try { await sendMail({ to: lead.email, subject: `Your hotel is confirmed — ${r.reference}`, text: `${hotel.supplier} is booked. Confirmation: ${r.reference}.`, html: `<p>${htmlEsc(hotel.supplier)} is booked.</p><p><strong>Confirmation:</strong> ${htmlEsc(r.reference)}</p>` }); } catch {} }
  } else {
    // Fail SAFE: hand the paid room to the ops desk to complete on Duffel.
    ful.stayStatus = 'ops-fallback';
    ful.stayError = r.error;
    try { createSupportTicket({ userId: booking.userId, intent: 'ops-hotel', message: `Book hotel for booking ${booking.id} — Duffel Stays auto-book failed (${r.error}). Complete it manually on the Duffel dashboard (search result ${hotel.details.staysSearchResultId}).`, reason: 'stays-auto-book-failed' }); } catch {}
    recordAudit({ actor: 'system', role: 'system', action: 'stays.ops-fallback', entity: 'booking', entityId: booking.id, summary: `auto-book failed (${r.error}) → ops desk` });
    if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: '🏨', title: 'Hotel being confirmed', body: 'Your payment is secured — our team is finalising your hotel booking now and your confirmation will appear shortly.' });
  }
}

// AUTO-BOOK a live Hotelbeds bedbank room once payment is captured — the
// Hotelbeds equivalent of autoBookStays. Runs the certified workflow: the
// rateKey is already held from search (no re-Availability); CheckRate fires only
// for a RECHECK rate inside bookHotelbedsHotel; then Booking confirms. Idempotent
// (webhooks redeliver); a deposit RESERVES and books on full payment; on ANY
// failure it fails SAFE to the ops:hotels desk so a paid room is never left
// silently unbooked. Stores the voucher-ready supplier tag for the mandatory
// "Payable through …" text (cert §4.5).
async function autoBookHotelbeds(booking) {
  if (!liveFulfilmentAllowed()) return; // no real capture → never place a real order
  const hotel = (booking.option?.components || []).find((c) => c.type === 'hotel' && c.live && c.details?.hotelbedsRateKey);
  if (!hotel || !hotelbedsHotelsEnabled()) return;
  const ful = (booking.fulfilment = booking.fulfilment || {});
  if (ful.stayStatus === 'booked') return; // idempotent
  if (!bookingFullyPaid(booking)) {
    if (ful.stayStatus !== 'reserved') {
      ful.stayStatus = 'reserved';
      recordAudit({ actor: 'system', role: 'system', action: 'hotelbeds.deposit-hold', entity: 'booking', entityId: booking.id, summary: `${hotel.supplier} — reserved on deposit, books on full payment` });
    }
    return;
  }
  const lead = booking.leadTraveller || booking.lead || {};
  const splitName = (full) => {
    const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
    return { name: parts[0] || 'Guest', surname: parts.slice(1).join(' ') || parts[0] || 'Traveller' };
  };
  const rooms = Math.max(1, Number(hotel.details.rooms) || 1);
  // Build the pax list (cert §4.3: ≥1 pax name per room; children carry age) and
  // distribute across roomIds 1..rooms.
  const named = (Array.isArray(booking.travellers) && booking.travellers.length ? booking.travellers : [lead]).filter((t) => t && String(t.fullName || '').trim());
  const paxes = (named.length ? named : [lead]).map((t, i) => {
    const nm = splitName(t.fullName || `${lead.fullName || 'Guest'}`);
    const isChild = Number.isFinite(Number(t.age)) && Number(t.age) < 18;
    return { roomId: (i % rooms) + 1, type: isChild ? 'CH' : 'AD', name: nm.name, surname: nm.surname, ...(isChild ? { age: Number(t.age) } : {}) };
  });
  const holder = splitName(lead.fullName || (named[0]?.fullName) || 'Guest');
  const roomNodes = Array.from({ length: rooms }, (_, r) => ({ rateKey: hotel.details.hotelbedsRateKey, paxes: paxes.filter((p) => p.roomId === r + 1).length ? paxes.filter((p) => p.roomId === r + 1) : [{ roomId: r + 1, type: 'AD', name: holder.name, surname: holder.surname }] }));
  const r = await bookHotelbedsHotel({
    rateKey: hotel.details.hotelbedsRateKey, rateType: hotel.details.rateType || 'BOOKABLE',
    holder, rooms: roomNodes, clientReference: booking.id, maxAmountUSD: hotel.priceUSD || null,
    remark: 'Booked via 3JN Travel OS',
  }).catch((e) => ({ ok: false, error: e?.message || 'exception' }));
  if (r.ok) {
    ful.stayStatus = 'booked';
    ful.stayReference = r.reference;
    ful.hotelbedsReference = r.reference;
    hotel.details.confirmation = r.reference;
    hotel.details.fulfilledVia = 'auto:hotelbeds-api';
    // Voucher data (cert §4.5): supplier name + VAT drive the "Payable through" line.
    if (r.supplier) hotel.details.hotelbedsSupplier = { name: r.supplier.name || null, vat: r.supplier.vatNumber || r.supplier.vat || null };
    if (r.hotel?.address) hotel.details.hotelAddress = r.hotel.address;
    if (r.hotel?.phone) hotel.details.hotelPhone = r.hotel.phone;
    recordAudit({ actor: 'system', role: 'system', action: 'hotelbeds.booked', entity: 'booking', entityId: booking.id, summary: `hotel ref ${r.reference} · ${hotel.supplier}` });
    if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🏨', title: 'Hotel confirmed', body: `${hotel.supplier} is booked — confirmation ${r.reference}. Your voucher is in your Console.` });
    if (lead.email) { try { await sendMail({ to: lead.email, subject: `Your hotel is confirmed — ${r.reference}`, text: `${hotel.supplier} is booked. Confirmation: ${r.reference}.`, html: `<p>${htmlEsc(hotel.supplier)} is booked.</p><p><strong>Confirmation:</strong> ${htmlEsc(r.reference)}</p>` }); } catch {} }
  } else {
    ful.stayStatus = 'ops-fallback';
    ful.stayError = r.error;
    try { createSupportTicket({ userId: booking.userId, intent: 'ops-hotel', message: `Book hotel for booking ${booking.id} — Hotelbeds auto-book failed (${r.error}). Complete it in the Hotelbeds portal (rateKey ${hotel.details.hotelbedsRateKey}).`, reason: 'hotelbeds-auto-book-failed' }); } catch {}
    recordAudit({ actor: 'system', role: 'system', action: 'hotelbeds.ops-fallback', entity: 'booking', entityId: booking.id, summary: `auto-book failed (${r.error}) → ops desk` });
    if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: '🏨', title: 'Hotel being confirmed', body: 'Your payment is secured — our team is finalising your hotel booking now and your confirmation will appear shortly.' });
  }
}

// AUTO-BOOK live Viator tours as a MERCHANT once payment is captured — the
// activity equivalent of autoBookStays. Only runs when VIATOR_PARTNER_TIER=
// merchant (affiliate never books here — the customer clicks through to Viator).
// Idempotent per tour; on any failure it fails SAFE to the ops desk so a paid
// activity is never left unbooked. Books each tour, stores the voucher on the
// component (which the documents renderer surfaces), and tells the customer.
async function autoBookActivities(booking) {
  if (!liveFulfilmentAllowed()) return; // no real capture → never place a real order
  if (!viatorMerchantEnabled()) return;
  const activities = (booking.option?.components || []).filter((c) => c.type === 'activity' && c.details?.viatorProductCode);
  if (!activities.length) return;
  const ful = (booking.fulfilment = booking.fulfilment || {});
  // Deposit / instalment: don't commit tours on a part-payment — reserve only;
  // the final instalment re-fires this with bookingFullyPaid === true.
  if (!bookingFullyPaid(booking)) {
    if (ful.activityStatus !== 'reserved') {
      ful.activityStatus = 'reserved';
      recordAudit({ actor: 'system', role: 'system', action: 'activities.deposit-hold', entity: 'booking', entityId: booking.id, summary: `${activities.length} tour(s) reserved on deposit, book on full payment` });
    }
    return;
  }
  const lead = booking.leadTraveller || booking.lead || {};
  const t = booking.option?.travellers || {};
  const adults = Math.max(1, Number(t.adults) || Number(t.total) || 1);
  const childAges = Array.isArray(t.childAges) ? t.childAges : [];
  const currency = booking.option?.pricing?.currency || 'GBP';
  let anyFail = false;
  for (const act of activities) {
    if (act.details.confirmation) continue; // idempotent — already booked
    const r = await bookViatorTour({
      productCode: act.details.viatorProductCode,
      travelDate: act.details.viatorDate || booking.option?.dates?.checkIn || null,
      currency, adults, childAges,
      booker: { fullName: lead.fullName, email: lead.email, phone: lead.phone },
      maxPriceGbp: act.priceUSD ? Math.round(act.priceUSD * 0.79 * 100) / 100 : null,
    }).catch((e) => ({ ok: false, error: e?.message || 'exception' }));
    if (r.ok) {
      act.details.confirmation = r.bookingRef;
      act.details.voucherUrl = r.voucherUrl || null;
      act.details.fulfilledVia = 'auto:viator-merchant';
      recordAudit({ actor: 'system', role: 'system', action: 'activities.booked', entity: 'booking', entityId: booking.id, summary: `Viator ${r.bookingRef} · ${act.supplier}` });
    } else {
      anyFail = true;
      act.details.fulfilmentError = r.error;
      try { createSupportTicket({ userId: booking.userId, bookingId: booking.id, intent: 'ops-activity', message: `Book Viator tour ${act.details.viatorProductCode} for booking ${booking.id} — merchant auto-book failed (${r.error}). Complete it on the Viator partner dashboard.`, reason: 'viator-auto-book-failed' }); } catch { /* still record status */ }
      recordAudit({ actor: 'system', role: 'system', action: 'activities.ops-fallback', entity: 'booking', entityId: booking.id, summary: `auto-book failed (${r.error}) → ops desk` });
    }
  }
  ful.activityStatus = anyFail ? 'ops-fallback' : 'booked';
  if (booking.userId) pushNotification(booking.userId, anyFail
    ? { type: 'info', icon: '🎟️', title: 'Activities being confirmed', body: 'Your payment is secured — our team is finalising your tour booking(s) now; your vouchers will appear shortly.' }
    : { type: 'success', icon: '🎟️', title: 'Tours confirmed', body: 'Your activities are booked — vouchers are in your Console.' });
}

// ---- Context / config -----------------------------------------------------
// Public, config-driven contact + trust details. Everything is env-gated so the
// site NEVER shows a channel or credential that isn't real — a WhatsApp button
// only appears when CONTACT_WHATSAPP is set, the Trustpilot widget only when
// TRUSTPILOT_DOMAIN is set, etc. (the honesty rule: no fabricated trust signal).
function publicContact() {
  const e = process.env;
  const clean = (v) => { const s = String(v || '').trim(); return s || null; };
  // Real business defaults (public info) so the trust layer shows without any env
  // setup; a Vercel env var still overrides each one.
  const waRaw = clean(e.CONTACT_WHATSAPP) || '+44 7493216101';
  return {
    email: clean(e.CONTACT_EMAIL) || MAIN_CONTACT || 'info@3jntravel.com',
    whatsapp: waRaw ? waRaw.replace(/[^\d]/g, '') : null, // digits for wa.me/<n>
    whatsappDisplay: waRaw,
    phone: clean(e.CONTACT_PHONE) || '+44 7493216101',
    hours: clean(e.CONTACT_HOURS) || 'Mon–Sat 9am–7pm GMT',
    address: clean(e.CONTACT_ADDRESS) || 'One Great George Street, Westminster, London SW1P 3AA',
    company: { name: clean(e.COMPANY_NAME) || 'JNN Global Ltd', number: clean(e.COMPANY_NUMBER) || '15405437', vat: clean(e.COMPANY_VAT) },
    about: {
      founderName: clean(e.ABOUT_FOUNDER_NAME),
      founderRole: clean(e.ABOUT_FOUNDER_ROLE),
      founderPhoto: clean(e.ABOUT_FOUNDER_PHOTO),
      story: clean(e.ABOUT_STORY),
    },
  };
}
// Financial-protection scheme (ATOL / TTA / trust account) — shown ONLY when
// really held. Until CONFIG is set, NO protection claim appears anywhere (never
// claim cover you don't have). Set MONEY_PROTECTION_SCHEME (+ optional number/url).
function moneyProtection() {
  const scheme = String(process.env.MONEY_PROTECTION_SCHEME || '').trim();
  if (!scheme) return null;
  return {
    scheme,
    number: String(process.env.MONEY_PROTECTION_NUMBER || '').trim() || null,
    url: String(process.env.MONEY_PROTECTION_URL || '').trim() || null,
  };
}
// The Trustpilot Automatic Feedback Service (AFS) BCC address — BCC it on a
// transactional email and Trustpilot sends the customer a VERIFIED review
// invitation. Kept server-side only (it carries an account secret); never sent
// to the browser.
function trustpilotAfsEmail() {
  const e = String(process.env.TRUSTPILOT_AFS_EMAIL || '').trim();
  return /@invite\.trustpilot\.com$/i.test(e) ? e : null;
}
function trustpilotConfig() {
  // Default the domain to the business's own so the review link + badge work with
  // zero setup; a live star widget still needs the business-unit id (env).
  const domain = String(process.env.TRUSTPILOT_DOMAIN || '3jntravel.com').trim();
  const afs = trustpilotAfsEmail();
  if (!domain && !afs) return null; // nothing configured → no widget, no invites
  return {
    domain: domain || null,
    businessUnitId: String(process.env.TRUSTPILOT_BUSINESS_UNIT_ID || '').trim() || null,
    templateId: String(process.env.TRUSTPILOT_TEMPLATE_ID || '').trim() || null,
    // The official TrustBox iframe often renders as a white logo box until the
    // business profile is fully public/verified. So it is OPT-IN: set
    // TRUSTPILOT_WIDGET=true only once you've confirmed it shows real stars.
    // Otherwise we show a clean, on-brand dark 5★ badge linking to the real page.
    useWidget: process.env.TRUSTPILOT_WIDGET === 'true',
    reviewUrl: domain ? `https://www.trustpilot.com/review/${domain}` : null,
    evaluateUrl: domain ? `https://www.trustpilot.com/evaluate/${domain}` : null,
    verifiedInvites: !!afs, // the browser only learns IF verified invites are on
  };
}

app.get('/api/context', safe((req, res) => {
  res.json({
    build: BUILD_TAG, // lets the client flag a stale cached app.js vs the live server
    context: detectContext(req),
    contact: publicContact(),
    trustpilot: trustpilotConfig(),
    moneyProtection: moneyProtection(), // null until a real ATOL/TTA/trust scheme is set
    modules: getModuleFlags(), // VisaOS / Corporate / Embassy on-off (else "Coming Soon")
    featured: getFeaturedOverride(), // admin "destination of the week" override, else null → seasonal rotation
    currencies: listCurrencies(),
    searchTiers: SEARCH_TIERS,
    membershipTiers: MEMBERSHIP_TIERS,
    acu: { perGbp: ACU_PER_GBP, fundRate: MEMBERSHIP_ACU_FUND_RATE },
    // Commercial storefront switch: when LIVE_MODE is on, the customer-facing
    // site leads with the curated Deals catalogue and hides the AI estimator
    // planner/marketplace (so no fabricated trip is ever shown). Staff keep
    // full access. stripeReady tells the UI whether card checkout is available.
    liveMode: LIVE_MODE(),
    stripeReady: stripeEnabled(),
    // One-glance supplier status so an operator can see WHY trips are estimated
    // without a terminal: is Duffel connected, are live flights/hotels flowing?
    suppliers: {
      duffelMode: duffelMode(),           // 'live' | 'test' | 'off'
      flightsLive: liveFlightsEnabled(),
      hotelsLive: liveHotelsEnabled(),
      stripe: stripeEnabled() ? (String(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_live') ? 'live' : 'test') : 'off',
      stripeWebhook: !!process.env.STRIPE_WEBHOOK_SECRET,
    },
    // Plain-English self-diagnosis of a config that would silently block testing
    // or sales — surfaced to the operator so a misconfig never wastes their time.
    configWarning: (() => {
      const dm = duffelMode(); // 'live' | 'test' | 'off'
      if (LIVE_MODE() && dm === 'test') return { severity: 'blocker', code: 'livemode-with-test-token', message: 'LIVE_MODE is ON but your Duffel token is a TEST key — so Duffel (flights AND hotels) is switched OFF and EVERY trip shows as an unpayable estimate. To TEST end-to-end: set LIVE_MODE=false and keep the test token. To SELL for real: use a live duffel_live_… token.' };
      if (dm === 'off') return { severity: 'warn', code: 'no-duffel', message: 'No Duffel token set — flights and hotels are estimates only (no bookable price). Set DUFFEL_TOKEN to enable live inventory.' };
      if (!stripeEnabled()) return { severity: 'warn', code: 'no-stripe', message: 'Stripe is not configured — card checkout is unavailable. Set STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET so tickets issue and the PDF sends after payment).' };
      if (stripeEnabled() && !process.env.STRIPE_WEBHOOK_SECRET) return { severity: 'warn', code: 'no-webhook', message: 'Stripe is on but STRIPE_WEBHOOK_SECRET is not set — a payment would capture but the ticket would never issue and no confirmation PDF would send. Add the webhook secret.' };
      return null;
    })(),
  });
}));

// ---- Inspire Me: "I don't know where to go" -------------------------------
// The traveller describes what they want in plain English; the OS returns the 3
// CHEAPEST matching destinations (country + city) for each of the next
// 30/60/120/180 days. Origin-aware, distance-derived estimates — a real fare is
// confirmed when they run the full search on the chosen destination + date.
app.post('/api/inspire', safe((req, res) => {
  const body = req.body || {};
  const context = detectContext(req, { country: body.country, currencyCountry: body.country });
  const cur = context.currency || { code: 'GBP', symbol: '£', rateFromUSD: 0.79 };
  // Departure airport: from a named city if given, else the traveller's country.
  // Coerce to string so a numeric/object `origin` can't throw in resolveOrigin.
  const originResolved = (body.origin != null && body.origin !== '') ? resolveOrigin(String(body.origin)) : null;
  const countryOrigin = originForCountry(context.country) || { airport: 'LHR', city: 'London' };
  const originCode = (originResolved?.airport) || countryOrigin.airport || 'LHR';
  const originCity = originResolved?.city || countryOrigin.city || 'your city';
  const pax = Math.max(1, Math.min(9, Math.round(Number(body.travellers) || 1)));
  const result = inspireDestinations({ text: body.text, originCode, travellers: pax, perPerson: !!body.perPerson });
  // Convert USD → the traveller's currency and stamp a real best-departure date
  // (nudged to a cheaper mid-week day) per option.
  const now = new Date();
  const stampDate = (offsetDays) => {
    const d = new Date(now.getTime() + offsetDays * 86400000);
    const day = d.getUTCDay();
    if (day === 0) d.setUTCDate(d.getUTCDate() + 2); // Sun → Tue
    else if (day === 6) d.setUTCDate(d.getUTCDate() + 3); // Sat → Tue
    return d.toISOString().slice(0, 10);
  };
  const windows = {};
  for (const w of INSPIRE_WINDOWS) {
    windows[w] = (result.windows[w] || []).map((o) => ({
      code: o.code, city: o.city, country: o.country, countryName: o.countryName,
      tags: o.tags, matchedTags: o.matchedTags, travellers: o.travellers,
      fromLocal: Math.round(o.fromUSD * cur.rateFromUSD),
      perSeatLocal: Math.round(o.perSeatUSD * cur.rateFromUSD),
      bestDate: stampDate(o.offsetDays),
    }));
  }
  res.json({ windows, windowsOrder: INSPIRE_WINDOWS, currency: cur, matchedTags: result.matchedTags, originCity, originCode });
}));

// ---- Communication Event Architecture (admin only) ------------------------
// One event engine: 177 events × 15 categories fan out over email/in-app/sms/
// push/whatsapp; mandatory notices bypass opt-outs.
app.get('/api/comms/architecture', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ architecture: commsArchitecture() });
}));
app.post('/api/comms/preview', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { event, company, vars } = req.body || {};
  if (!COMMS_EVENTS[event]) return res.status(400).json({ error: 'unknown-event' });
  res.json(commsRenderEmail(event, { company, vars: vars || {} }));
}));
app.post('/api/comms/test', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const user = currentUser(req);
  const { event, vars } = req.body || {};
  const result = commsEmit(event, { userId: user?.id, recipient: user?.email, vars: vars || { enterprise: 'Groupe Nseya', item: 'Sample', name: user?.name, actor: '3JN AI', amount: '£420', number: 'INV-1042', plan: 'Travel+ Family', project: 'Dubai 2026', task: 'Confirm visa', date: '12 Aug' } });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// ---- Live showcase: real engine-computed numbers for the landing page ------
app.get('/api/showcase', safe((req, res) => {
  const context = detectContext(req, { country: req.query.country, currencyCountry: req.query.country });
  res.json({ showcase: liveShowcase(context), liveData: liveDataEnabled() });
}));

// Overlay live weather + travel advisory onto a deterministic risk feed.
async function enrichRiskLive(feed, destinationText) {
  if (!feed?.ok) return feed;
  try {
    const geo = await geocode(feed.destination.city || destinationText);
    if (geo) {
      const [wx, adv] = await Promise.all([weather(geo.lat, geo.lon), advisory(geo.countryCode)]);
      if (wx) {
        const wl = feed.layers.find((l) => l.layer === 'Weather');
        if (wl) wl.note = `${wx.tempC}°C, ${wx.condition.toLowerCase()}`;
        feed.weatherSource = 'live';
      }
      if (adv) {
        feed.riskScore = Math.round((5 - adv.score) / 5 * 100); // higher = safer
        feed.level = adv.level === 'Low' ? 'Low' : adv.level === 'Moderate' ? 'Moderate' : 'Elevated';
        feed.advisory = adv.message;
        feed.riskSource = 'live';
        feed.estimated = false;
      }
      if (geo.country) feed.destination.country = geo.country;
    }
  } catch { /* keep deterministic feed */ }
  if (!feed.riskSource) feed.riskSource = 'estimated';
  return feed;
}

// Overlay live weather + FX onto the personalised Journey Dashboard.
async function enrichJourneyLive(dash, fromCode) {
  try {
    const city = dash?.destination?.city;
    const geo = city ? await geocode(city) : null;
    if (geo) {
      const wx = await weather(geo.lat, geo.lon);
      if (wx) {
        const row = dash.rows.find((r) => /Weather/.test(r.label));
        if (row) { row.value = `${wx.tempC}°C, ${wx.condition.toLowerCase()}`; row.live = true; }
      }
      const curRow = dash.rows.find((r) => /Currency/.test(r.label));
      const m = curRow && curRow.label.match(/([A-Z]{3})→([A-Z]{3})/);
      if (m) {
        const rate = await fxRate(m[1], m[2]);
        if (rate) { curRow.value = `${rate.toFixed(2)} live`; curRow.live = true; }
      }
    }
  } catch { /* keep deterministic dashboard */ }
  return dash;
}

// ---- Destination Marketplace ----------------------------------------------
app.get('/api/destinations', safe((req, res) => {
  const ctx = detectContext(req, { country: req.query.country, currencyCountry: req.query.country });
  const cur = ctx.currency;
  const catalog = destinationsCatalog().map((d) => ({ ...d, fromLocal: Math.round(d.fromUSD * cur.rateFromUSD), currency: cur.code, symbol: cur.symbol }));
  // Clearly-LABELLED sponsored placements for the destination-pages section
  // (never reorders the catalogue — a separate marked strip).
  res.json({ destinations: catalog, sponsored: sponsoredPlacementsFor('destination pages'), addOns: ['Tours', 'Local drivers', 'Photographers', 'Guides', 'Restaurant bookings', 'Event tickets', 'Airport pickup', 'Translators', 'eSIM data', 'Travel insurance'] });
}));

// ---- Sponsored placements (labelled supplier ads — a real revenue stream) ---
// Admin creates/pauses placements; they surface as a clearly-marked "Sponsored"
// strip in curated sections. HARD RULE (enforced in store): a placement never
// overrides the reliability floor or reorders the cheapest-reliable pick.
app.get('/api/admin/placements', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ placements: listSponsoredPlacements(), sections: PLACEMENT_SECTIONS_LIST, monthlyRevenueGBP: sponsoredPlacementRevenueGBP() });
}));
app.post('/api/admin/placements', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { partner, section, destination, feeGBPMonth } = req.body || {};
  const r = createSponsoredPlacement({ partner, section, destination, feeGBPMonth });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
app.patch('/api/admin/placements/:id', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = setSponsoredPlacementActive(req.params.id, req.body?.active !== false);
  if (!r.ok) return res.status(404).json(r);
  res.json(r);
}));
app.delete('/api/admin/placements/:id', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = removeSponsoredPlacement(req.params.id);
  if (!r.ok) return res.status(404).json(r);
  res.json(r);
}));

// ---- Priority search (paid fast/urgent/emergency scan tiers) ----------------
app.get('/api/search/priority-tiers', safe((req, res) => {
  const ctx = detectContext(req);
  const tiers = Object.entries(PRIORITY_SEARCH_FEES)
    .filter(([, t]) => !t.aliasOf)
    .map(([level, t]) => ({ level, feeGBP: t.feeGBP, feeLocal: Math.round(t.feeGBP / 0.79 * ctx.currency.rateFromUSD), note: t.note }));
  res.json({ tiers, currency: ctx.currency.code, symbol: ctx.currency.symbol });
}));
// Create a Stripe checkout for a paid priority-search tier (credential-gated).
app.post('/api/search/priority-checkout', safe(async (req, res) => {
  const fee = prioritySearchFee(req.body?.level);
  if (!fee.feeGBP) return res.json({ ok: true, level: fee.level, feeGBP: 0, note: 'Standard search is free — no payment needed.' });
  if (!stripeEnabled()) return res.status(400).json({ error: 'stripe-not-configured', level: fee.level, feeGBP: fee.feeGBP });
  const user = currentUser(req);
  const origin = safeOrigin(req);
  const session = await createCheckoutSession({
    amountMinor: Math.round(fee.feeGBP * 100), currency: 'GBP',
    description: `3JN priority search — ${fee.level} (${fee.note})`,
    bookingId: `pri_${fee.level}`, userId: user?.id || '', customerEmail: user?.email,
    successUrl: `${origin}/?priority=${fee.level}&paid=1`, cancelUrl: `${origin}/?priority=0`,
  });
  if (!session.ok) return res.status(400).json(session);
  res.json({ ...session, level: fee.level, feeGBP: fee.feeGBP });
}));

// ---- Group travel quote (churches, schools, teams, diaspora groups) ---------
app.post('/api/group/quote', safe((req, res) => {
  const headcount = Math.max(1, Math.min(2000, Number(req.body?.headcount) || 10));
  const tripValueGBP = Math.max(0, Number(req.body?.tripValueGBP) || 0);
  const fees = groupTravelFees(headcount, tripValueGBP);
  const ctx = detectContext(req);
  res.json({
    headcount, tripValueGBP, segments: GROUP_SEGMENTS,
    ...fees,
    currency: ctx.currency.code, symbol: ctx.currency.symbol,
    contact: MAIN_CONTACT,
  });
}));

// ---- Contact form → emails info@3jntravel.com (reply-to sender) -----------
app.post('/api/contact', safe(async (req, res) => {
  // Each call emails the business inbox — rate-limit per IP so it can't be used
  // as an email bomb, and cap every field so a huge payload can't be relayed.
  const rl = rateLimitAuth(clientIp(req));
  if (!rl.ok) return res.status(429).json(rl);
  let { name, email, message } = req.body || {};
  if (!email || !message) return res.status(400).json({ error: 'email-and-message-required' });
  name = String(name || '').slice(0, 80);
  email = String(email).slice(0, 120);
  message = String(message).slice(0, 4000);
  const r = await sendMail({
    to: MAIN_CONTACT,
    replyTo: email,
    subject: `Contact form — ${name || email}`,
    text: `From: ${name || ''} <${email}>\n\n${message}`,
    html: `<p><strong>From:</strong> ${htmlEsc(name || '')} &lt;${htmlEsc(email)}&gt;</p><p>${htmlEsc(String(message))}</p>`,
  });
  // Always record the enquiry as a support ticket so it is NEVER lost even if
  // SMTP is down or the self-addressed mail is filtered — the admin sees it in
  // the support queue regardless of email delivery.
  try { createSupportTicket({ userId: currentUser(req)?.id || null, intent: 'contact-form', message: `From ${name || ''} <${email}>\n\n${message}`, reason: `Website contact form${r.ok ? '' : ' (email NOT delivered — reply manually)'}` }); } catch { /* best-effort */ }
  // Report the outcome honestly (and the reason on failure) so a non-delivering
  // contact form is diagnosable instead of silently "received".
  res.json({ sent: r.ok, to: MAIN_CONTACT, queued: !r.ok && r.skipped ? 'email-disabled' : undefined, error: r.ok ? undefined : (r.error || r.reason || 'send-failed') });
}));

// ---- Testimonials (first-party social proof, admin-moderated) -------------
// Seed proof for the community launch: a real customer submits a review + photo;
// it stays PENDING until an admin approves it (internal review). Only approved
// testimonials are ever served publicly — no fabricated proof.
app.post('/api/testimonials', safe((req, res) => {
  const rl = rateLimitAuth(clientIp(req)); // stop testimonial spam / bombs
  if (!rl.ok) return res.status(429).json(rl);
  const { name, location, rating, text, photo, bookingId, consentPublic } = req.body || {};
  const user = currentUser(req);
  const result = createTestimonial({ name, location, rating, text, photo, bookingId, userId: user?.id || null, consentPublic });
  if (!result.ok) {
    const msg = result.error === 'consent-required' ? 'Please tick the box to allow us to show your review publicly.'
      : result.error === 'text-required' ? 'Please write a few words about your experience.' : 'Could not submit your review.';
    return res.status(400).json({ ok: false, error: result.error, message: msg });
  }
  // Notify ops there's a testimonial to review.
  try { createSupportTicket({ userId: user?.id || null, intent: 'testimonial-review', message: `New ${result.testimonial.rating}★ testimonial from ${result.testimonial.name} awaiting approval.`, reason: 'internal review — approve/reject before it shows publicly' }); } catch { /* best-effort */ }
  res.json({ ok: true, message: 'Thank you! Your review is with our team and appears once approved.', id: result.testimonial.id });
}));
// Public: approved testimonials for the homepage proof strip.
app.get('/api/testimonials', safe((req, res) => {
  res.json({ testimonials: publicTestimonials(Math.min(48, Number(req.query.limit) || 24)) });
}));
// Admin INTERNAL REVIEW queue — all testimonials (or ?status=pending) to moderate.
app.get('/api/admin/testimonials', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ testimonials: listTestimonials(req.query.status || null) });
}));
app.post('/api/admin/testimonials/:id/moderate', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const status = String(req.body?.status || '').trim();
  const result = moderateTestimonial(req.params.id, { status, by: currentUser(req)?.name || 'admin' });
  if (!result.ok) return res.status(result.error === 'not-found' ? 404 : 400).json(result);
  res.json(result);
}));

// ---- Module flags: admin turns VisaOS / Corporate / Embassy on or off ------
// Off → the app shows a "Coming Soon" placeholder for that module (keeps the
// launch focused on the core booking flow). Read from /api/context.modules.
app.get('/api/admin/modules', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ modules: getModuleFlags() });
}));
app.post('/api/admin/modules', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const modules = setModuleFlags(req.body || {}, currentUser(req)?.name || 'admin');
  res.json({ ok: true, modules });
}));
// Featured Holiday "destination of the week": pin a promo destination on the
// landing hero, or clear it to resume the seasonal rotation. Admin only.
app.get('/api/admin/featured', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ featured: getFeaturedOverride() });
}));
app.post('/api/admin/featured', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ ok: true, featured: setFeaturedOverride(req.body || {}, currentUser(req)?.name || 'admin') });
}));

// ---- Save & Search wallet (Product C) — gated behind the 'savewallet' module --
// Save toward a future trip; the platform monitors prices; convert the balance to
// spendable Travel Credit when ready. HOLDS CUSTOMER MONEY, so the money-moving
// routes are hard-gated on the module being ON (kept OFF until a safeguarding
// arrangement is in place). Read routes are always honest about "not booked".
const saveWalletOn = () => getModuleFlags().savewallet === true;
function requireSaveWallet(req, res) {
  if (saveWalletOn()) return true;
  res.status(403).json({ error: 'module-off', message: 'Save & Search is coming soon.' });
  return false;
}
app.get('/api/pots', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ enabled: saveWalletOn(), disclosure: POT_DISCLOSURE, pots: listTravelPots(user.id) });
}));
app.post('/api/pots', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  if (!requireSaveWallet(req, res)) return;
  const r = createTravelPot(user.id, req.body || {});
  if (!r.ok) return res.status(400).json(r);
  res.json({ ok: true, pot: getTravelPot(r.pot.id), disclosure: POT_DISCLOSURE });
}));
app.post('/api/pots/:id/contribute', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  if (!requireSaveWallet(req, res)) return;
  const pot = getTravelPot(req.params.id);
  if (!pot) return res.status(404).json({ error: 'pot-not-found' });
  if (pot.ownerId !== user.id && !user.allAccess) return res.status(403).json({ error: 'not-your-pot' });
  const amountUSD = Number(req.body?.amountUSD);
  if (!(amountUSD > 0)) return res.status(400).json({ error: 'invalid-amount' });
  // A pot balance is REAL money — it converts to Travel Credit that pays real
  // bookings. So it must be FUNDED through Checkout; the balance is credited ONLY
  // by the signed webhook. NEVER credit a pot from an unpaid request (that let a
  // user mint spendable value for free and pay a whole trip with it).
  if (stripeEnabled()) {
    const origin = safeOrigin(req);
    const session = await createCheckoutSession({
      amountMinor: Math.round(amountUSD * 0.79 * 100), currency: 'gbp',
      description: `3JN Travel Pot — ${(getTravelPot(req.params.id)?.name || 'Trip pot')}`,
      userId: user.id, customerEmail: user.email,
      metadata: { kind: 'pot', potId: req.params.id, amountUSD: String(amountUSD), userId: user.id, name: user.name || '' },
      successUrl: `${origin}/console?pot=1`, cancelUrl: `${origin}/console?pot=0`,
    });
    if (!session.ok) return res.status(400).json(session);
    return res.json({ ok: true, checkout: session.url, requiresPayment: true });
  }
  return res.status(400).json({ ok: false, error: 'payment-unavailable', message: 'Adding to a pot requires card payment, which is not configured on this deployment.' });
}));
app.post('/api/pots/:id/convert', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  if (!requireSaveWallet(req, res)) return;
  const r = convertPotToCredit(req.params.id, user.id);
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
// Attach a watched flight to a pot — the "Search" half. We price the route live
// (same scan engine the planner uses) to set the baseline; a daily sweep then
// tracks movement and tells the customer when their savings cover the fare.
app.post('/api/pots/:id/watch', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  if (!requireSaveWallet(req, res)) return;
  const { origin, destination, departISO, returnISO, pax } = req.body || {};
  if (!origin || !destination || !departISO) return res.status(400).json({ error: 'route-required', message: 'Give a from city, a to city and a departure date.' });
  const baselineUSD = scanPotFareUSD({ origin, destination, departISO, returnISO, pax });
  if (!(baselineUSD > 0)) return res.status(422).json({ error: 'fare-unavailable', message: 'We could not price that route/date right now — try a nearby date or a major city.' });
  const r = setPotWatch(req.params.id, user.id, { origin, destination, departISO, returnISO, pax, baselineUSD });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));

// DANGER — wipe all TEST / transactional data to a clean launch slate. Double
// gated: an ADMIN_EMAILS OWNER only (not any admin), PLUS an explicit confirm
// phrase. Keeps accounts (reset to fresh), curated Deals, settings, API keys;
// clears every booking, quote, exact-quote request, ledger, audit line, activity
// event, notification and eSIM. Optional { deleteUsers:true } also removes
// non-owner accounts. Irreversible — persisted immediately so it can't rehydrate.
app.post('/api/admin/reset', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const caller = currentUser(req);
  if (!isOwnerEmail(caller?.email)) return res.status(403).json({ error: 'owner-only', message: 'Only an allowlisted owner (ADMIN_EMAILS) can reset platform data.' });
  if ((req.body?.confirm) !== 'WIPE-TEST-DATA') return res.status(400).json({ error: 'confirm-required', message: 'Irreversible. Send { "confirm": "WIPE-TEST-DATA" } (and optionally { "deleteUsers": true }) to proceed.' });
  const ownerEmails = String(process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim()).filter(Boolean);
  const deleteUsers = req.body?.deleteUsers === true;
  const wiped = wipeTransactionalData({ deleteNonOwnerUsers: deleteUsers, ownerEmails });
  recordAudit({ actor: caller.id, role: 'admin', action: 'admin.reset', entity: 'platform', entityId: 'all', summary: `test data wiped${deleteUsers ? ' + non-owner users deleted' : ' (accounts reset)'}` });
  let persisted = false;
  if (isEnabled()) { try { persisted = await save(snapshot()); } catch (e) { console.error('[reset-persist]', e?.message || e); } }
  res.json({ ok: true, wiped, persisted, deleteUsers, message: `Test data wiped. ${wiped.usersRemoved || 0} account(s) removed, ${wiped.usersReset || 0} reset.` });
}));

// ---- Account / loyalty / ACU ---------------------------------------------
// Human gate: signup and login are HUMAN-ONLY. Explicit signups (an email is
// provided) must pass the full check (honeypot + timing + interaction +
// signed challenge); guest auto-provisioning passes the light check. Bots and
// scripts are refused with a structured reason.
app.get('/api/auth/challenge', safe((req, res) => {
  res.json(issueHumanChallenge());
}));
app.post('/api/account', safe(async (req, res) => {
  const body = req.body || {};
  const ip = clientIp(req);
  const rl = rateLimitAuth(ip);
  if (!rl.ok) return res.status(429).json(rl);
  const check = body.humanCheck || {};
  const verdict = body.email ? verifyHumanCheck(check) : verifyLightHuman(check);
  if (!verdict.ok) return res.status(403).json({ ...verdict, human: false });
  // BOT DEFENCE: machine-generated names/emails, honeypot hits and disposable
  // domains are refused at the door. Conservative on purpose — a slightly
  // unusual name alone never blocks a real person.
  const bot = botSignupVerdict({ name: body.name, email: body.email, honeypot: check.website, elapsedMs: check.elapsedMs, interactions: check.interactions });
  if (bot.block) {
    recordAudit({ actor: 'bot-defence', role: 'system', action: 'signup.blocked', entity: 'user', entityId: body.email || '-', summary: bot.reasons.join(', ') });
    return res.status(403).json({ error: 'bot-suspected', reasons: bot.reasons, message: bot.message });
  }
  delete body.humanCheck;
  // Public signup can NEVER mint a privileged account — role/allAccess are
  // granted only through admin paths. Force a plain consumer.
  delete body.role; delete body.allAccess;
  delete body.emailVerified; // only the Firebase bridge / PIN elevation may set this
  delete body.signupIp; // caller can't spoof the anti-farming IP
  // An owner/admin email may only enter through the verified Firebase sign-in
  // bridge. Refuse to mint an owner-email account here so nobody can squat the
  // owner's address (which the admin overlay keys on) via unauthenticated signup.
  if (isOwnerEmail(body.email)) {
    return res.status(403).json({ error: 'use-admin-login', message: 'This email is reserved. Please sign in with your password on the admin login.' });
  }
  const user = createUser({ ...body, signupIp: ip }); // ip → per-IP starter-ACU cap
  await sendWelcomeEmail(user); // AWAIT: complete the send before the serverless freeze
  res.json(attachSession({ user }, user.id));
}));

// Welcome email on first registration. MUST be AWAITED by the caller before the
// response is sent: on a serverless host the instance freezes the moment the
// response goes out, which would kill an un-awaited (fire-and-forget) SMTP send
// before it completes — the classic "welcome email never arrives" bug. The
// transporter timeouts above bound the wait, so a slow/dead SMTP can't hang
// signup. Skips placeholder guest addresses and no-ops when SMTP isn't set.
async function sendWelcomeEmail(user) {
  try {
    const to = user?.email;
    if (!to || /@guest\.3jn$/i.test(to)) return { ok: false, skipped: true };
    const name = (user.name || 'traveller').split(' ')[0];
    return await sendMail({
      to,
      subject: 'Welcome to 3JN Travel OS ✈️',
      text: `Hi ${name}, welcome to 3JN Travel OS! Your account is ready — search flights, hotels and packages, earn loyalty points, and manage everything in your Console. Questions? Just reply to this email. — The 3JN team`,
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;background:#0a1020;color:#eef2fb;padding:26px;border-radius:12px">
        <h2 style="color:#d8b46a;margin:0 0 6px">Welcome to 3JN Travel OS ✈️</h2>
        <p>Hi ${htmlEsc(name)}, your account is ready.</p>
        <p style="color:#9aa6c4">Search flights, hotels and complete packages, earn loyalty points on every trip, and manage it all from your Console.</p>
        <p style="color:#6b7799;font-size:12px">Questions? Just reply to this email or contact info@3jntravel.com.<br/>Powered by Artificial Intelligence · Built for Better Travel.</p>
      </div>`,
    });
  } catch { return { ok: false }; /* welcome email is best-effort */ }
}

// OWNERSHIP: an account holds passport/PII — only the owner (or an all-access
// admin) may read it, and never another user's raw bookings.
app.get('/api/account/:id', safe(async (req, res) => {
  // FRESHNESS (must run BEFORE the auth check): a brand-new sign-in — or a profile
  // autosave — may have landed on ANOTHER serverless instance moments ago. If we
  // resolve the caller from THIS instance's memory first, a freshly-created
  // customer is wrongly seen as unauthenticated (401) and their console comes up
  // empty ("I signed in but can't reach my console"). Hydrate the latest store up
  // front, then resolve the caller, so cross-instance lag can't 401 a real user or
  // show a stale/empty profile. One load serves both the auth check and the read.
  if (IS_SERVERLESS && isEnabled()) {
    try { const snap = await load(); if (snap) hydrate(snap); } catch { /* serve from memory */ }
  }
  const caller = currentUser(req);
  if (!caller) return res.status(401).json({ error: 'auth-required' });
  if (caller.id !== req.params.id && !caller.allAccess && caller.role !== 'admin') {
    return res.status(403).json({ error: 'not-your-account' });
  }
  const stored = getUser(req.params.id);
  if (!stored) return res.status(404).json({ error: 'not-found' });
  // Overlay admin from the env allowlist so loading the site while signed in as
  // the owner reliably lands in admin — consistent on every serverless instance
  // (the staff PIN in the request is the stateless second factor).
  const user = applyOwnerRole(stored, staffPinOk(req));
  // Console load: opportunistically pull any PNR/e-ticket Duffel has issued since
  // the order was created (it populates them asynchronously). Sync + persist so the
  // console and e-ticket show the real reference, not "finalising".
  const mine = listBookings(stored.id);
  try {
    // Run the Duffel PNR pulls in PARALLEL (was serial) so a user with several
    // freshly-issued live flights can never sum ~6s calls past the 30s function
    // cap — wall-clock is now the slowest single call. syncDuffelTicket
    // short-circuits already-synced bookings cheaply, so this stays light.
    const synced = await Promise.all(mine.map((b) => syncDuffelTicket(b).catch(() => false)));
    const any = synced.some(Boolean);
    if (any) { for (let i = 0; i < mine.length; i++) { if (synced[i]) { try { await emailBookingConfirmation(mine[i]); } catch { /* best-effort */ } } } }
    if (any && IS_SERVERLESS && isEnabled()) await saveMerge(Object.fromEntries(mine.map((b) => [`bookings/${b.id}`, b])));
  } catch (e) { console.error('[console-ticket-sync]', e?.message || e); }
  // Slide the session forward while the console is in active use (the caller
  // already passed session enforcement to get here, so this only extends a valid
  // session; no-op when the feature is off).
  res.json(attachSession({ user, bookings: mine }, caller.id === stored.id ? stored.id : null));
}));

// Edit an account profile (name, email, bio, avatar, travel profile).
// OWNERSHIP: only the signed-in account itself (or an all-access admin) may
// edit — the Master Travel Profile holds passport data. Role changes are
// stripped here; roles are granted through admin paths only.
app.patch('/api/account/:id', safe(async (req, res) => {
  const caller = currentUser(req);
  if (!caller) return res.status(401).json({ error: 'auth-required' });
  if (caller.id !== req.params.id && !caller.allAccess && caller.role !== 'admin') {
    return res.status(403).json({ error: 'not-your-account', message: 'You can only edit your own profile.' });
  }
  const body = { ...(req.body || {}) };
  // Self-edits can NEVER change privilege — strip role AND allAccess (leaving
  // allAccess was a privilege-escalation hole: {allAccess:true} = instant admin).
  if (!caller.allAccess && caller.role !== 'admin') { delete body.role; delete body.allAccess; }
  // IMAGE SIZE: a photo over the store's cap was previously dropped SILENTLY —
  // updateUser just skipped it, so the client showed "saved" while the picture
  // never changed. Detect it here, strip it, and tell the client which image was
  // too big so it can ask for a smaller one instead of failing invisibly.
  const imageWarnings = [];
  if (typeof body.avatar === 'string' && body.avatar.length > 600000) { imageWarnings.push('avatar'); delete body.avatar; }
  if (typeof body.coverImage === 'string' && body.coverImage.length > 900000) { imageWarnings.push('cover'); delete body.coverImage; }
  // Nobody may set their email to an ADMIN_EMAILS owner address via a profile
  // edit — that would forge an owner-email account and (with the PIN) reach the
  // admin overlay. Owner emails only ever enter through the Firebase bridge.
  if (body.email && isOwnerEmail(body.email) && !isOwnerEmail(caller.email)) {
    return res.status(403).json({ error: 'reserved-email', message: 'That email address is reserved.' });
  }
  const user = updateUser(req.params.id, body);
  if (!user) return res.status(404).json({ error: 'not-found' });
  // Belt-and-braces durable write for the profile: persist THIS account record now
  // and REPORT whether it landed. The request middleware also flushes, but on
  // serverless a large avatar/cover write on a cold instance can race the freeze;
  // awaiting the merge here (uncapped) guarantees the edit is durable before we
  // answer, so name/photo/cover can never silently revert on the next reload. If
  // the durable store is unreachable we tell the client instead of pretending.
  let persisted = true;
  if (IS_SERVERLESS) {
    if (!isEnabled()) {
      // DURABLE STORAGE NOT CONFIGURED on a serverless deploy → this edit lives
      // ONLY in the memory of the instance that served the request and WILL be
      // lost on the next cold start or when another instance serves the reload.
      // Report it honestly (persisted:false) so the client never shows a false
      // success — this was the "my name/photo/cover didn't stick" symptom when
      // Firebase creds are missing in production. Fix: set FIREBASE_SERVICE_ACCOUNT
      // (+ RTDB URL). Verify at /api/health (persistence:true) or /api/persistence-test.
      persisted = false;
    } else {
      try {
        const leaf = flatSnapshot()[`users/${req.params.id}`];
        persisted = leaf ? await saveMerge({ [`users/${req.params.id}`]: leaf }) : false;
      } catch (e) { console.error('[profile-persist]', e?.message || e); persisted = false; }
    }
  }
  res.json({ user, persisted, ...(imageWarnings.length ? { imageWarnings } : {}) });
}));

// Provision one account per role (consumer/business/merchant/partner/admin).
// FULLY LOADED: each demo account ships with live data — memberships, ACU,
// bookings, pots, API keys, payment links, a published host listing and a
// populated visa queue — so every command centre demos end-to-end.
// A demo booking is a SHOWCASE FIXTURE, not a real customer transaction — the
// "Test Traveller" account. It must present as a fully-paid, confirmed, ticketed
// journey (with documents) INDEPENDENT of live supplier/payment keys, so the demo
// shows what a completed booking really looks like instead of an empty estimate.
// (Real customer bookings still correctly take no money on an estimate — this
// override applies ONLY to seeded demo accounts.)
function completeDemoBooking(booking) {
  if (!booking) return booking;
  const total = booking.option?.pricing?.local?.total || 0;
  booking.priceBasis = 'confirmed';        // a demo fixture we stand behind → payable
  booking.status = 'confirmed';
  booking.payments = [{ type: 'full', amount: total, gateway: 'demo', method: 'card', at: booking.createdAt || new Date().toISOString(), status: 'paid' }];
  booking.pointsAwarded = true;            // points seeded separately; don't double-count
  booking.awaitExternalCapture = false;
  const tail = String(booking.id).replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase() || 'DEMO01';
  booking.fulfilment = {
    ...(booking.fulfilment || {}),
    source: 'demo', demo: true,
    ticketing: 'issued',
    pnr: '3JN' + tail.slice(0, 3),
    ticketNumbers: ['SAMPLE-' + tail],     // clearly a sample e-ticket, not a real airline number
    issuedAt: booking.createdAt || new Date().toISOString(),
  };
  return booking;
}

function fullyLoadDemoAccounts() {
  const byEmail = (e) => findUserByEmail(e);
  const loaded = [];
  const step = (label, fn) => { try { fn(); loaded.push(label); } catch (err) { console.warn('[demo-load]', label, err?.message); } };
  const ctx = { currency: { code: 'GBP', symbol: '£', rateFromUSD: 0.79 }, country: 'GB' };
  const bookFor = (userId, text, tier = 'smart') => {
    const r = plan({ text, context: ctx, user: getUser(userId), searchTier: tier, usage: usageStats(userId) });
    if (r.stage !== 'options') return null;
    const option = r.packages.options.find((o) => o.recommended) || r.packages.options[0];
    const quote = saveQuote({ option, intent: r.intent, instalment: instalmentPlan({ totalLocal: option.pricing.local.total, currency: ctx.currency, months: 3, depositPct: 0.2 }) });
    const booking = createBooking({ quoteId: quote.id, option, instalment: quote.instalment, userId, paymentMethod: 'card', lead: { fullName: getUser(userId)?.name, email: getUser(userId)?.email } });
    // Present the seeded demo journey as a completed, paid, ticketed booking.
    return completeDemoBooking(booking);
  };

  // Consumer — the flagship demo journey.
  const t = byEmail('tester@3jntravel.com');
  if (t && listBookings(t.id).length === 0) {
    step('consumer: Travel+ Family Saver membership', () => subscribeMembership(t.id, 'family'));
    step('consumer: Traveller ACU pack (1,750)', () => buyAcu(t.id, 'traveller'));
    step('consumer: loyalty points (Voyager)', () => addPoints(t.id, 1400));
    step('consumer: Dubai family booking', () => bookFor(t.id, 'All inclusive holiday to Dubai from London for 2 adults and 1 child in August, 7 nights', 'deep'));
    step('consumer: family savings pot', () => {
      const pot = createTravelPot(t.id, { name: 'Dubai 2027 family pot', targetUSD: 3000, goal: 'Dubai, August 2027', destination: 'Dubai', monthlyUSD: 250, kind: 'family' });
      if (pot.ok) contributeToPot(pot.pot.id, { name: 'Demo Family', amountUSD: 450 });
    });
    step('consumer: visa application on file', () => recordVisaApplication(assessVisa({ name: t.name, nationality: 'GB', destination: 'Dubai', purpose: 'tourism' })));
    step('consumer: eSIM provisioned', () => provisionEsim(t.id, { destination: 'Dubai', dataGB: 5, days: 7 }));
  }

  // Business — corporate demo.
  const b = byEmail('business@3jntravel.com');
  if (b && listBookings(b.id).length === 0) {
    step('business: Travel+ membership', () => subscribeMembership(b.id, 'plus'));
    step('business: 5,000 ACU float', () => creditAcu(b.id, 5000, 'corporate-demo-float'));
    step('business: Paris team booking', () => bookFor(b.id, 'Flights and hotel to Paris from London for 3 adults, 2 nights', 'smart'));
  }

  // Merchant — BitriPay portal demo.
  const m = byEmail('merchant@3jntravel.com');
  if (m && listApiKeys(m.id).length === 0) {
    step('merchant: sandbox API key', () => createApiKey(m.id, { label: 'Demo sandbox key', environment: 'sandbox' }));
    step('merchant: payment link £420', () => createPaymentLink(m.id, { amountMinor: 42000, currency: 'GBP', description: 'Dubai excursion — demo invoice' }));
  }

  // Partner — white-label demo.
  const pn = byEmail('partner@3jntravel.com');
  if (pn && listApiKeys(pn.id).length === 0) {
    step('partner: production API key', () => createApiKey(pn.id, { label: 'White-label production key', environment: 'production' }));
  }

  // Host — marketplace demo with a published, photo-complete listing.
  let h = byEmail('host@3jntravel.com');
  if (!h) { step('host: account created', () => createUser({ name: 'Demo Host', email: 'host@3jntravel.com', role: 'consumer' })); h = byEmail('host@3jntravel.com'); }
  if (h && listHostListings(h.id).length === 0) {
    step('host: registered + listing published (12 photos)', () => {
      // Stripe is the live payout rail until BitriPay ships, so the demo host
      // registers with bank details (paid out via Stripe).
      registerHost(h.id, { displayName: 'Demo Host', payoutMethod: 'Bank transfer', payout: { accountHolder: 'Demo Host', accountNumber: 'GB29DEMO60161331926819', bankName: 'Demo Bank UK', sortOrSwift: '601613', currency: 'GBP' } });
      const demoListing = createHostListing(h.id, {
        title: 'The Palm Residence — Marina View Apartment',
        city: 'Dubai',
        address: '14 Palm Avenue, Dubai Marina, Dubai',
        propertyType: 'Entire apartment',
        nightlyUSD: 120, sleeps: 4,
        amenities: ['Full kitchen', 'Free WiFi', 'Pool', 'Washing machine', 'Self check-in', 'Workspace'],
        photos: Array.from({ length: 12 }, (_, i) => `https://picsum.photos/seed/3jn-demo-${i}/800/600`),
      });
      if (demoListing.ok) reviewHostListing(demoListing.listing.id, { decision: 'approve', reason: 'Demo listing — pre-approved', reviewerId: 'demo-admin' });
    });
  }

  // Embassy / consulate — a populated visa decision queue (safe + risky).
  const e1 = byEmail('embassy@3jntravel.com');
  if (e1 && listVisaApplications().length < 3) {
    step('visa queue: clean applicant', () => recordVisaApplication(assessVisa({ name: 'Amina Okafor', nationality: 'NG', destination: 'Paris', purpose: 'tourism' })));
    step('visa queue: conditional case', () => recordVisaApplication(assessVisa({ name: 'Jean Mbala', nationality: 'CD', destination: 'Dubai', purpose: 'business', fundsConsistent: false, homeTies: 'moderate' })));
    step('visa queue: high-risk case', () => recordVisaApplication(assessVisa({ name: 'Flagged Applicant', nationality: 'GB', destination: 'Dubai', purpose: 'tourism', documentsAuthentic: false, knownFraudNetwork: true })));
  }

  // Admin — funded and comped.
  const a = byEmail('admin@3jntravel.com');
  if (a && (getUser(a.id)?.acuBalance || 0) < 1000) {
    step('admin: 10,000 ACU + Travel+ Family', () => { creditAcu(a.id, 10000, 'admin-demo-float'); subscribeMembership(a.id, 'family'); });
  }
  return loaded;
}
app.post('/api/accounts/seed-roles', safe((req, res) => {
  // Fail closed whenever a staff PIN is configured (production always sets one)
  // OR we're in live mode — seeding demo identities into a live store must
  // require the PIN, not just live mode. Only a pure local dev box with no PIN
  // and not live may seed freely.
  if ((LIVE_MODE() || staffPin()) && (!staffPin() || !staffPinOk(req))) {
    return res.status(403).json({ error: 'demo-disabled', message: 'Demo accounts require the staff access PIN.' });
  }
  // COMMERCIAL LAUNCH: only the Embassy demo is exposed (to showcase VisaOS to
  // embassy/consular partners). No other demo identities are seeded/returned, and
  // the customer demo ecosystem (host listing, consumer booking, etc.) is NOT
  // loaded — the live platform ships with no throwaway customer/staff accounts.
  const accounts = seedAllRoles(['embassy']);
  // Staff-PIN protection: the privileged Embassy id is ONLY revealed when a PIN is
  // configured AND supplied. "No PIN configured" must NOT unlock it — the id IS
  // the session credential in this architecture.
  const unlocked = !!staffPin() && staffPinOk(req);
  const rows = accounts.map((u) => {
    const full = getUser(u.id) || u;
    if (!unlocked && (PRIVILEGED_ROLES.has(full.role) || full.allAccess)) {
      return { ...full, id: null, pinRequired: true };
    }
    return full;
  });
  res.json({ roles: ROLES, accounts: rows, staffPinConfigured: !!staffPin() });
}));

// One-click FULL-ACCESS account — a single account that can use every section of
// the OS (admin, business, merchant, consumer, VisaOS government).
app.post('/api/account/test', safe((req, res) => {
  // COMMERCIAL LAUNCH: full-access demo/test accounts are permanently DISABLED —
  // the live platform never mints a throwaway all-access account. Customers use
  // their own account; staff reach admin via the ADMIN_EMAILS allowlist + PIN.
  return res.status(410).json({ error: 'demo-disabled', message: 'Demo/test accounts are turned off. Please sign in with your own account.' });
}));

app.post('/api/account/:id/acu', safe(async (req, res) => {
  if (!requireOwner(req, res, req.params.id)) return;
  const pack = (req.body || {}).pack;
  // SEC-4: an ACU top-up is a PURCHASE. When Stripe is live it must be paid for
  // through Checkout — the wallet is credited only by the signed webhook. Never
  // hand out ACU (which unlock paid features and discounts) for free in
  // production. Offline/prototype (no Stripe) keeps the simulated instant credit.
  if (stripeEnabled()) {
    const p = ACU_PACKS[pack];
    if (!p) return res.status(400).json({ ok: false, error: 'invalid' });
    if (p.custom) return res.status(400).json({ ok: false, error: 'contact-sales', message: 'Enterprise ACU volume is priced individually — contact sales@3jntravel.com.' });
    const origin = safeOrigin(req);
    const user = currentUser(req);
    const session = await createCheckoutSession({
      amountMinor: Math.round(p.gbp * 100), currency: 'gbp',
      description: `3JN Travel OS — ${p.name} (${p.acu} ACU)`,
      userId: req.params.id, customerEmail: user?.email,
      metadata: { kind: 'acu', pack, userId: req.params.id },
      successUrl: `${origin}/console?acu=1`, cancelUrl: `${origin}/console?acu=0`,
    });
    if (!session.ok) return res.status(400).json(session);
    return res.json({ ok: true, checkout: session.url, requiresPayment: true });
  }
  const result = buyAcu(req.params.id, pack);
  res.json(result);
}));

// ---- ACU Economy (spec §4): wallet view + typed transaction ledger --------
app.get('/api/account/:id/wallet', safe((req, res) => {
  if (!requireOwner(req, res, req.params.id)) return;
  const wallet = acuWallet(req.params.id);
  if (!wallet) return res.status(404).json({ error: 'unknown-user' });
  res.json({ wallet, transactions: acuTransactions(req.params.id) });
}));

// ---- Refundable search deposits (spec §6): place / list / refund ----------
// Deep £5 · Luxury £20 · Corporate £50 — refundable; a booking converts the
// deposit and deducts it from the final payment.
app.post('/api/account/:id/deposit', safe(async (req, res) => {
  if (!requireOwner(req, res, req.params.id)) return;
  const tier = (req.body || {}).tier || 'deep';
  const searchId = (req.body || {}).searchId || null;
  // A search deposit is real money that later comes OFF the booking total, so if
  // it is never charged the platform simply collects less on the trip (a loss).
  // Live mode: take it through Checkout and record it only on the signed webhook.
  if (stripeEnabled()) {
    const amountGBP = SEARCH_DEPOSIT_GBP[tier];
    if (!amountGBP) return res.status(400).json({ ok: false, error: 'invalid', schedule: SEARCH_DEPOSIT_GBP });
    const origin = safeOrigin(req);
    const user = currentUser(req);
    const session = await createCheckoutSession({
      amountMinor: Math.round(amountGBP * 100), currency: 'gbp',
      description: `3JN Travel OS — refundable ${tier} search deposit`,
      userId: req.params.id, customerEmail: user?.email,
      metadata: { kind: 'deposit', tier, userId: req.params.id, searchId: searchId || '' },
      successUrl: `${origin}/?deposit=1`, cancelUrl: `${origin}/?deposit=0`,
    });
    if (!session.ok) return res.status(400).json(session);
    return res.json({ ok: true, checkout: session.url, requiresPayment: true, schedule: SEARCH_DEPOSIT_GBP });
  }
  const result = placeSearchDeposit({ userId: req.params.id, tier, searchId });
  if (!result.ok) return res.status(400).json({ ...result, schedule: SEARCH_DEPOSIT_GBP });
  res.json({ ...result, schedule: SEARCH_DEPOSIT_GBP });
}));
app.get('/api/account/:id/deposits', safe((req, res) => {
  if (!requireOwner(req, res, req.params.id)) return;
  res.json({ deposits: listSearchDeposits(req.params.id), schedule: SEARCH_DEPOSIT_GBP });
}));
app.post('/api/deposits/:id/refund', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  // A deposit belongs to a user — only its owner (or admin) may refund it.
  const dep = listSearchDeposits(user.id).find((d) => d.id === req.params.id);
  if (!dep && !user.allAccess && user.role !== 'admin') return res.status(403).json({ error: 'not-yours' });
  const result = refundSearchDeposit(req.params.id);
  if (!result.ok) return res.status(400).json(result);
  // SECURITY (pre-launch B2): the deposit was really captured through Stripe, so
  // a "refund" must return the money — not merely mark the record refunded. When
  // the deposit carries a Stripe PaymentIntent, issue the real refund. If Stripe
  // rejects it, roll the flag back so the deposit isn't silently "refunded" with
  // no money moved (the owner/support can retry).
  if (stripeEnabled() && result.deposit?.paymentIntent) {
    const refund = await createRefund({ paymentIntentId: result.deposit.paymentIntent, amountMinor: Math.round((result.deposit.amountGBP || 0) * 100) }).catch(() => ({ ok: false }));
    if (!refund.ok) {
      result.deposit.refunded = false; result.deposit.refundedAt = null;
      return res.status(502).json({ ok: false, error: 'refund-failed', message: 'We could not process the refund with the card gateway. Please try again or contact support.' });
    }
    result.deposit.stripeRefundId = refund.refundId || refund.id || null;
  }
  res.json(result);
}));

// ---- AI Cost Estimator (spec §3): the finance view of AI spend -------------
app.get('/api/admin/ai-costs', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(aiCostReport());
}));
// Minimum AI profit margin (business rule: never below 100%) — proves every
// metered AI action sells for at least 2× its provider cost.
app.get('/api/admin/ai-margin', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ minMarginPct: MIN_AI_MARGIN * 100, ...aiMarginReport(req.query.provider) });
}));

// Is the Stripe webhook REGISTERED (not just the secret set)? Asks Stripe for the
// account's webhook endpoints and confirms one points at THIS handler with
// checkout.session.completed enabled. The definitive go-live check.
app.get('/api/admin/stripe/webhook-status', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const HANDLER_PATH = '/api/pay/stripe/webhook';
  const reg = await webhookRegistration(HANDLER_PATH);
  const origin = `${req.protocol}://${req.get('host')}`;
  const expectedUrl = `${origin}${HANDLER_PATH}`;
  const registered = !!reg.matched;
  const verdict = !stripeEnabled()
    ? 'Stripe is not configured — nothing to register yet.'
    : !reg.ok
      ? `Could not read your Stripe webhook endpoints: ${reg.reason}.`
      : registered
        ? `✓ Webhook REGISTERED and enabled at ${reg.matched.url} with checkout.session.completed${reg.secretSet ? '' : ' — but STRIPE_WEBHOOK_SECRET is NOT set on the server, so its signature will be rejected. Set it from the endpoint\'s "Signing secret".'}. ${reg.secretSet ? 'Primary path is live.' : ''}`.trim()
        : reg.endpoints.length
          ? `✗ No registered endpoint matches ${expectedUrl} with checkout.session.completed. Found ${reg.endpoints.length} other endpoint(s) — check the URL/events. (Payments still issue via the return-reconcile safety net, but fix this for the clean primary path.)`
          : `✗ No webhook endpoints registered on this Stripe account. Add one → Stripe Dashboard · Developers · Webhooks · "Add endpoint": URL ${expectedUrl}, event checkout.session.completed. (Payments still issue via the return-reconcile safety net meanwhile.)`;
  res.json({ mode: reg.mode, registered, secretSet: reg.secretSet, expectedUrl, matched: reg.matched, otherEndpoints: reg.endpoints, verdict });
}));
// One-click webhook repair: repoint the Stripe endpoint at THIS deployment's host
// (the host the admin is actually using) so a DNS/host move can't leave payments
// unfulfilled. Updating in place preserves the signing secret; see stripe.js. The
// target defaults to this origin but an explicit `url` can override.
app.post('/api/admin/stripe/webhook/repair', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const path = '/api/pay/stripe/webhook';
  // Force https (Stripe requires it; a proxied req.protocol can read "http").
  const targetUrl = String(req.body?.url || `https://${req.get('host')}${path}`);
  const out = await repairWebhookEndpoint(targetUrl, { path });
  res.json({ ...out, target: targetUrl });
}));
// Live-supplier status: is Duffel connected, and is it a TEST or LIVE key?
app.get('/api/admin/live-status', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  // Live probe (opt-out with ?probe=0) tells us the REAL reason flights show
  // estimated: no token, test token, network can't reach Duffel, auth rejected,
  // or simply no offers on the probe route.
  const probe = req.query.probe !== '0';
  const [diag, staysDiag, hbDiag] = await Promise.all([
    probe ? duffelDiagnostic() : Promise.resolve(null),
    probe ? duffelStaysDiagnostic().catch((e) => ({ ok: false, reason: 'exception', message: e?.message || 'stays probe failed' })) : Promise.resolve(null),
    probe ? hotelbedsDiagnostic().catch((e) => ({ ok: false, verdict: `Hotelbeds probe threw: ${e?.message || e}` })) : Promise.resolve(null),
  ]);
  res.json({
    flights: { provider: 'Duffel', enabled: liveFlightsEnabled(), mode: duffelMode(), diagnostic: diag, tboAir: probe ? await tboAirDiagnostic().catch((e) => ({ ok: false, verdict: `TBO Air probe threw: ${e?.message || e}` })) : { enabled: tboAirEnabled() } },
    lccFlights: {
      provider: 'Kiwi Tequila', enabled: lccFlightsEnabled(),
      note: lccFlightsEnabled()
        ? 'LCC door OPEN — Ryanair/Jet2/Wizz fares flow live on regional routes (EMA, etc.).'
        : 'Kiwi Tequila is now INVITATION-ONLY (B2B partnerships). Alternatives: Duffel already carries easyJet/Vueling LCC content; for bookable Ryanair/Jet2 apply to Travelfusion (sales-led) or Ryanair\'s approved-OTA programme. The adapter activates the moment any partner key lands in TEQUILA_API_KEY.',
    },
    // Travelfusion LCC consolidator — the price-competitive European short-haul
    // source (Ryanair/easyJet/Jet2/Wizz/Vueling). The adapter is BUILT and wired;
    // it activates when TRAVELFUSION_LOGIN_ID + TRAVELFUSION_PASSWORD are set and
    // the account is certified. Live probe shows the real auth/reachability state.
    travelfusion: {
      provider: 'Travelfusion', enabled: travelfusionEnabled(),
      diagnostic: probe ? await travelfusionDiagnostic().catch((e) => ({ ok: false, verdict: `Travelfusion probe threw: ${e?.message || e}` })) : { enabled: travelfusionEnabled() },
      note: travelfusionEnabled()
        ? 'Travelfusion door OPEN — bookable Ryanair/easyJet/Jet2 fares flow into the live search and undercut Duffel on European short-haul.'
        : 'Adapter BUILT + wired (fail-closed). Apply to Travelfusion for the Flight API, then set TRAVELFUSION_LOGIN_ID + TRAVELFUSION_PASSWORD (optionally TRAVELFUSION_MODE=live after certification). See docs/travelfusion-application.md.',
    },
    notifications: {
      // Outbound message channels. Adapters are BUILT + wired (comms-providers.js),
      // fail-closed until each provider's keys are set. Email/in-app are separate.
      channels: commsDispatchStatus(),
      note: 'WhatsApp (Meta Cloud API), SMS (Twilio) and push (OneSignal) adapters are built and fire automatically once keyed: WHATSAPP_PROVIDER_KEY+WHATSAPP_PHONE_ID · SMS_PROVIDER_KEY(SID:token)+SMS_FROM · PUSH_PROVIDER_KEY+PUSH_APP_ID.',
    },
    marketData: {
      provider: 'Travelpayouts (Aviasales)', enabled: marketDataEnabled(),
      note: marketDataEnabled()
        ? 'Market-data door OPEN — real cached fares (incl. Ryanair/Jet2) calibrate estimates and auto-fill the Market Benchmark.'
        : 'SELF-SERVE and free: sign up at travelpayouts.com, copy the API token (Tools → API), set TRAVELPAYOUTS_TOKEN. Gives real market prices incl. Ryanair/Jet2 for estimate calibration and automatic benchmark quotes (cached market data — never charged as live).',
    },
    hotels: {
      provider: hotelbedsHotelsEnabled() ? 'Hotelbeds' : duffelStaysEnabled() ? 'Duffel Stays' : 'Amadeus',
      enabled: liveHotelsEnabled(),
      diagnostic: staysDiag,
      hotelbeds: {
        enabled: hotelbedsHotelsEnabled(),
        availability: hotelbedsAvailabilityStatus(),
        probe: hbDiag, // ACTIVE probe: the plain-English reason hotels are/aren't live
        note: hotelbedsHotelsEnabled()
          ? (hotelbedsAvailabilityStatus().quotaBlocked
            ? `Hotelbeds is connected but the daily quota was hit (403) — paused until ${hotelbedsAvailabilityStatus().quotaResumesAt}. On the eval key you get 50 requests/day; upgrade in the Hotelbeds dashboard's profile-progression section.`
            : 'Hotelbeds is CONNECTED — live NET rates flow where it has inventory. A search still showing an estimate had no Hotelbeds rooms for that exact destination code / dates.')
          : 'Hotelbeds is NOT connected — set HOTELBEDS_API_KEY *and* HOTELBEDS_SECRET (both are required to build the X-Signature; a key with no secret leaves the door shut).',
      },
      note: staysDiag?.ok
        ? 'Duffel Stays LIVE — live hotels flow where Duffel has coverage; a search still showing an estimate had no Stays inventory for that exact place/dates.'
        : staysDiag?.reason === 'stays-not-enabled'
          ? 'Your Duffel token works for FLIGHTS but not STAYS — Stays is a separate Duffel product. Request Stays access in the Duffel dashboard; until then hotels stay as confirm-before-you-pay estimates.'
          : (staysDiag?.message || 'Hotels fall back to confirm-before-you-pay estimates.'),
    },
    schedules: { provider: 'OAG', enabled: oagScheduleEnabled() },
    note: duffelMode() === 'test'
      ? (LIVE_MODE()
        ? 'Duffel token is a TEST key and LIVE_MODE is on — its sandbox "Duffel Airways" (ZZ) fares are HIDDEN from customers, so flights show as estimates. Set a real duffel_live_… token to sell real fares.'
        : 'Duffel is in TEST mode — searches return sandbox "Duffel Airways" offers for internal testing and no real tickets are issued. Switch to a live Duffel token (and LIVE_MODE=true) to sell real fares.')
      : duffelMode() === 'live'
        ? (diag?.ok
          ? 'Duffel LIVE and reachable — real bookable fares are flowing. We hold the fare (instalments) or issue the e-ticket (paid in full) automatically.'
          : `Duffel LIVE token set, but the live probe did not return bookable fares: ${diag?.message || 'unknown'} — flights fall back to estimated until this clears.`)
        : 'Duffel not configured — flights are estimated.',
  });
}));

// ---- One-click LAUNCH READINESS self-test (admin) -------------------------
// Answers "am I ready to test / go live?" in plain English, from the SERVER —
// so a non-technical operator never needs a terminal. Actively probes Duffel
// and Stripe (reachability + key validity), reports Firebase/email/config, and
// returns a ready/not-ready verdict per capability with a human next-step.
app.get('/api/admin/selftest', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const [duffel, stripe, hbDiag] = await Promise.all([
    duffelDiagnostic().catch((e) => ({ ok: false, reason: 'exception', message: e?.message || 'probe failed' })),
    stripeDiagnostic().catch((e) => ({ ok: false, reason: 'exception', message: e?.message || 'probe failed' })),
    hotelbedsHotelsEnabled() ? hotelbedsDiagnostic().catch((e) => ({ ok: false, verdict: `Hotelbeds probe threw: ${e?.message || e}` })) : Promise.resolve(null),
  ]);
  const liveMode = process.env.LIVE_MODE === 'true';
  const staffPinSet = Boolean(staffPin());
  const persistence = isEnabled();
  const email = isMailerEnabled();
  const testPayments = process.env.ALLOW_TEST_PAYMENTS === 'true';

  const check = (ok, label, detail, fix = null) => ({ ok, label, detail, fix });
  const hotelsLive = duffelStaysEnabled() || liveHotelsEnabled();
  const checks = [
    check(duffel.ok, 'Flights (Duffel) can sell real fares',
      duffel.message,
      duffel.ok ? null : 'Set a valid DUFFEL_TOKEN and make sure this host can reach api.duffel.com.'),
    check(hotelsLive, 'Hotels can be booked',
      duffelStaysEnabled() ? 'Duffel Stays is ON (uses your existing Duffel token) — hotels auto-book on payment, like flights.'
        : liveHotelsEnabled() ? 'Amadeus hotels are connected.'
        : 'No live hotel source — hotels show ESTIMATED prices and cannot be booked for real payment, so a package may show flight-only.',
      hotelsLive ? null : 'Duffel Stays uses the DUFFEL_TOKEN you already have — just make sure DUFFEL_STAYS is not set to "false" (or add AMADEUS_CLIENT_ID + AMADEUS_CLIENT_SECRET).'),
    // Hotelbeds ACTIVE probe — the definitive "why is the hotel still estimate?" answer.
    ...(hbDiag ? [check(hbDiag.ok, 'Hotelbeds hotels return live rates', hbDiag.verdict, hbDiag.ok ? null : (hbDiag.verdict || 'See the Hotelbeds probe detail.'))] : [check(false, 'Hotelbeds hotels return live rates', 'Hotelbeds hotel door is OFF — set HOTELBEDS_HOTEL_API_KEY + HOTELBEDS_HOTEL_SECRET (or shared HOTELBEDS_API_KEY/SECRET) and redeploy.', 'Add the hotel-suite key AND its secret, then redeploy.')]),
    check(stripe.ok && stripe.webhookSet, 'Card payments fulfil end-to-end',
      stripe.ok ? (stripe.webhookSet ? stripe.message : 'Stripe key works, but STRIPE_WEBHOOK_SECRET is missing — payments would capture but never issue the ticket.') : stripe.message,
      stripe.ok && stripe.webhookSet ? null : (!stripe.ok ? 'Set STRIPE_SECRET_KEY and make sure this host can reach api.stripe.com.' : 'Add STRIPE_WEBHOOK_SECRET (from your Stripe webhook endpoint) and redeploy.')),
    check(persistence, 'Data is shared + survives a restart',
      persistence ? `Durable store is ON (${persistenceBackend() === 'kv' ? 'Vercel KV / Upstash Redis' : 'Firebase RTDB'}) — accounts/quotes/bookings are shared across instances and saved.` : 'NO durable store — on a serverless host each instance is isolated, so users/quotes "vanish", admin sees no users, and checkout can\'t find the quote.',
      persistence ? null : 'Turn on EITHER: (easiest) the Vercel KV / Upstash integration → it sets KV_REST_API_URL + KV_REST_API_TOKEN; OR set FIREBASE_SERVICE_ACCOUNT + FIREBASE_DATABASE_URL.'),
    check(email, 'Customers get confirmation emails',
      email ? 'Email is configured — ticket/refund confirmations send.' : 'No email transport — confirmations are logged only, not sent.',
      email ? null : 'Set SMTP_PASS (and SMTP_FROM); host/port default to Hostinger:465.'),
    check(staffPinSet, 'Staff areas are protected',
      staffPinSet ? 'STAFF_ACCESS_PIN is set — admin/embassy areas require it.' : 'No staff PIN — privileged login fails closed, but set one so your team can get in.',
      staffPinSet ? null : 'Set STAFF_ACCESS_PIN to a long random value.'),
  ];
  const readyToTest = duffel.ok && (stripe.ok || testPayments);
  const readyToGoLive = duffel.mode === 'live' && stripe.mode === 'live' && stripe.ok && stripe.webhookSet && persistence && staffPinSet && liveMode;

  res.json({
    generatedAt: new Date().toISOString(),
    mode: { liveMode, duffel: duffel.mode, stripe: stripe.mode, testPayments },
    probes: { duffel, stripe },
    checks,
    verdict: {
      readyToTest,
      readyToGoLive,
      summary: readyToGoLive
        ? 'LIVE-READY — every capability is green in live mode. You can advertise.'
        : readyToTest
          ? 'READY TO TEST — run one booking end-to-end (search → pay with a test card → confirm the ticket), then a cancellation to confirm the refund. Not yet in full live mode.'
          : `NOT READY — ${checks.filter((c) => !c.ok).map((c) => c.label).join('; ') || 'see checks'}.`,
    },
  });
}));

// Send a real test email so the operator can confirm confirmations actually
// ARRIVE in an inbox — one click, no SMTP debugging. Defaults to the admin's own
// address; accepts an explicit `to` for sending to a personal inbox.
app.post('/api/admin/test-email', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  if (!isMailerEnabled()) {
    return res.json({ ok: false, reason: 'not-configured', message: 'Email is not configured yet — set SMTP_PASS (and SMTP_FROM) so confirmations can send.' });
  }
  const admin = currentUser(req);
  const to = String((req.body || {}).to || admin?.email || '').trim();
  if (!to || /@guest\.3jn$/.test(to)) {
    return res.json({ ok: false, reason: 'no-recipient', message: 'No real email address to send to — add an email to your account or pass one in.' });
  }
  const when = new Date().toISOString();
  const r = await sendMail({
    to,
    subject: '3JN Travel OS — test email ✅',
    text: `This is a 3JN Travel OS test email sent at ${when}. If you received it, your customer confirmations (tickets, refunds) will send correctly.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a1020;color:#eef2fb;padding:24px;border-radius:12px"><h2 style="color:#d8b46a;margin:0 0 8px">3JN Travel OS</h2><p>✅ Your email is working. Customer confirmations (tickets, refunds) will send correctly.</p><p style="color:#6b7799;font-size:12px">Test sent ${when}.</p></div>`,
  }).catch((e) => ({ ok: false, error: e?.message || 'send-failed' }));
  if (r.ok) return res.json({ ok: true, to, message: `Test email sent to ${to} — check the inbox (and spam). If it arrives, confirmations are working.` });
  return res.json({ ok: false, reason: 'send-failed', to, message: `Email is configured but the send failed: ${r.error || 'unknown error'}. Check the SMTP credentials/host.` });
}));

// ---- Market Benchmark: prove live fares against the market leaders ---------
// Runs real routes through the SAME live Duffel search + checkout pricing the
// customer gets, and hands the admin prefilled Skyscanner/Google Flights/Kayak
// links for the identical route + dates. The admin records the leader's price
// and gets an honest verdict: unbeatable / competitive / above-market.
app.get('/api/benchmark/flights', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ enabled: liveFlightsEnabled(), mode: duffelMode(), defaults: DEFAULT_BENCHMARK_ROUTES, lastRun: latestBenchmarkRun() });
}));
app.post('/api/benchmark/flights', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { routes, depart, ret, adults } = req.body || {};
  const out = await runFlightBenchmark({
    routes: Array.isArray(routes) && routes.length ? routes : undefined,
    depart, ret, adults,
  });
  if (!out.ok) return res.json(out);
  const saved = saveBenchmarkRun(out.run);
  res.json({ ok: true, run: saved });
}));
app.post('/api/benchmark/flights/market', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { runId, rowId, source, priceGbp, selfTransfer, caveat } = req.body || {};
  res.json(recordBenchmarkMarket(runId, rowId, { source, priceGbp, selfTransfer, caveat }));
}));

// ---- Bot Defence: dormant-bot sweep + appeal ---------------------------------
app.post('/api/admin/bot-sweep', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(sweepBotAccounts({ olderThanHours: Number(req.body?.olderThanHours) || 72 }));
}));
app.post('/api/admin/bot-sweep/:userId/unflag', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(unflagBotAccount(req.params.userId));
}));

// ---- CarTrawler Mobility: ride-event webhook receiver + admin config --------
// CarTrawler PUSHES ride lifecycle events (ORDER_CREATED → CAR_DISPATCHED →
// CAR_ARRIVED → SERVICE_COMPLETED …) here. We validate an inbound shared
// secret (never trust an unauthenticated status change), map the event to a
// customer-facing status on the booking, and notify the traveller live.
app.post('/api/webhooks/cartrawler', safe((req, res) => {
  const secret = cartrawlerWebhookSecret();
  // FAIL CLOSED when the door is OPEN: if CarTrawler is live but no secret is
  // configured, refuse — otherwise anyone could flip a real ride's status. When
  // CarTrawler is disabled (dev/test), there is no real ride to hijack, so the
  // event is processed as a harmless simulation.
  if (secret) {
    const got = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    if (!secretEq(got, secret)) return res.status(401).json({ error: 'bad-webhook-secret' });
  } else if (cartrawlerEnabled()) {
    return res.status(503).json({ error: 'webhook-secret-unconfigured', message: 'CarTrawler is live but CARTRAWLER_WEBHOOK_SECRET is not set — inbound events are refused until it is.' });
  }
  const body = req.body || {};
  const event = String(body.event || body.eventType || body.state || '').toUpperCase();
  const orderRef = body.orderRef || body.orderId || body.reference || body.order?.id || null;
  const map = CARTRAWLER_EVENT_STATUS[event] || null;
  const result = applyMobilityEvent({
    event, orderRef,
    status: map?.status, icon: map?.icon, title: map?.title, body: map?.body, raw: body,
  });
  res.json({ received: true, ...result });
}));
app.get('/api/admin/cartrawler/webhooks', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const [options, inspect] = await Promise.all([cartrawlerWebhookOptions(), cartrawlerWebhookInspect()]);
  res.json({ enabled: cartrawlerEnabled(), options, inspect });
}));
app.patch('/api/admin/cartrawler/webhooks', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const out = await cartrawlerWebhookUpdate(req.body?.webhooks || {});
  res.json(out || { error: 'cartrawler-not-configured' });
}));

// ---- Ops Fulfilment Desk + Supplier Doors -----------------------------------
// The "automatic way" around manual supplier portals (Rayna, etc.): paid
// bookings decompose into channel-routed orders with pre-packed payloads; the
// operator completes each in one visit; the OS confirms to the customer.
app.get('/api/admin/fulfilment', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ orders: listFulfilmentOrders({ status: req.query.status || undefined }), doors: supplierDoors(), airaloCatalogue: airaloCatalogueStatus(), hotelbedsAvailability: hotelbedsAvailabilityStatus(), hotelbedsMtls: hotelbedsMtlsConfigured() ? 'live-cert' : 'test/api-key' });
}));
app.post('/api/admin/fulfilment/:id/complete', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(completeFulfilmentOrder(req.params.id, { supplierRef: req.body?.supplierRef, note: req.body?.note }));
}));
app.post('/api/admin/fulfilment/:id', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(updateFulfilmentOrder(req.params.id, { status: req.body?.status, note: req.body?.note }));
}));

// ---- Profitability Dashboard (spec §17): real-time money view --------------
app.get('/api/admin/profitability', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const dash = profitabilityDashboard();
  const costs = aiCostReport();
  // ACU economics: what each AI provider costs us vs what ACUs earn.
  const GBP_TO_USD = 1 / 0.79; // platform anchor reciprocal (≈1.266) — consistent everywhere
  const acuRevenueUSD = dash.streams.acuSalesRevenueUSD || 0;
  const aiActualUSD = costs.totalActualUSD || 0;
  const grossProfitUSD = Math.round((acuRevenueUSD - aiActualUSD) * 100) / 100;
  res.json({
    ...dash,
    acuEconomics: {
      // Provider price list (USD per 1M tokens, blended) — the estimator basis.
      providerRatesUSDPerMTokens: PROVIDER_TOKEN_RATES,
      // What each provider has actually been asked to do (from the ledger).
      providerSpend: costs.byProvider,
      requests: costs.requests,
      aiCostEstimatedUSD: costs.totalEstimatedUSD,
      aiCostActualUSD: aiActualUSD,
      acuSalesRevenueUSD: acuRevenueUSD,
      grossProfitUSD,
      marginPct: acuRevenueUSD > 0 ? Math.round((grossProfitUSD / acuRevenueUSD) * 1000) / 10 : null,
      unitEconomics: {
        acuSellPriceGBP: 0.01,       // £1 = 100 ACU (customer rate)
        acuInternalCostGBP: 0.003,   // ACU_GBP — what 1 ACU costs to serve
        intrinsicMarginPct: 70,      // sell 1p, serve at 0.3p
        rule: 'Expected Revenue >= AI Cost x 10 (Cost Protection Gate) — AI never runs unfunded',
      },
    },
    duffelFees: (() => {
      // Search-to-book ratio drives Duffel's excess-search fee (£0.004 per
      // search beyond 1500 searches per confirmed booking).
      const stb = searchToBookStats();
      const searches = stb.searches;
      const bookings = stb.bookings;
      const allowance = bookings * DUFFEL_FEES.searchToBookRatio;
      const excess = Math.max(0, searches - allowance);
      return {
        schedule: DUFFEL_FEES,
        perOrderGBP: DUFFEL_FEES.orderGBP,
        managedContentPct: DUFFEL_FEES.managedContentPct,
        ancillaryGBP: DUFFEL_FEES.ancillaryGBP,
        searchToBook: { searches, bookings, ratio: bookings ? Math.round(searches / bookings) : searches, limit: DUFFEL_FEES.searchToBookRatio, excessSearches: excess, excessFeeGBP: Math.round(excess * DUFFEL_FEES.excessSearchGBP * 100) / 100 },
        note: 'All Duffel fees are recovered on top of the 10% commission on live flight bookings — margin protected.',
      };
    })(),
  });
}));

// ---- Admin: users, hosts & property moderation -----------------------------
app.get('/api/admin/users-hosts', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  // FRESHNESS: on serverless this instance may hold only the accounts created on
  // IT. Pull the latest store from Firebase before answering so the admin always
  // sees EVERY user, not just this instance's. If persistence is disabled there
  // is nothing to pull — surface that so the operator knows why the list is thin.
  if (IS_SERVERLESS && isEnabled()) {
    try { const snap = await load(); if (snap) hydrate(snap); } catch { /* serve from memory */ }
  }
  res.json({ ...adminUserHostOverview(), persistence: isEnabled(), serverless: IS_SERVERLESS });
}));
app.post('/api/admin/listings/:id/review', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { decision, reason } = req.body || {};
  const result = reviewHostListing(req.params.id, { decision, reason, reviewerId: currentUser(req).id });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// ---- Request Exact Quote (real revenue capture on estimated options) --------
// A customer on an estimated flight/hotel option requests the exact bookable
// price. We capture the lead + deposit intent; an agent (or the live supplier)
// confirms the real price; the customer then pays it for real.
app.post('/api/quote-request', safe((req, res) => {
  // Emails the team inbox — rate-limit per IP so it can't be weaponised as an
  // email bomb / lead-spam flood.
  const rl = rateLimitAuth(clientIp(req));
  if (!rl.ok) return res.status(429).json(rl);
  const { option, intent, contact, depositIntentGBP, note } = req.body || {};
  const user = currentUser(req);
  const result = createQuoteRequest({ userId: user?.id || null, option, intent, contact, depositIntentGBP, note });
  if (!result.ok) return res.status(400).json(result);
  // Notify the team by email so no lead is missed (no-op if email disabled).
  const r = result.request;
  sendMail({
    to: MAIN_CONTACT,
    subject: `New exact-quote request — ${r.destination} (${r.tier})`,
    text: `Lead: ${r.contact.name} <${r.contact.email}> ${r.contact.phone}
Trip: ${r.tier} to ${r.destination}
Estimated total: ${r.symbol}${r.estimatedTotalLocal}
Deposit intent: £${r.depositIntentGBP}
Note: ${r.note}
Request id: ${r.id}`,
    html: `<p><strong>${r.contact.name}</strong> &lt;${r.contact.email}&gt; ${r.contact.phone}</p><p>${r.tier} → ${r.destination}. Est ${r.symbol}${r.estimatedTotalLocal}. Deposit intent £${r.depositIntentGBP}.</p><p>${r.note || ''}</p><p>ID: ${r.id}</p>`,
  }).catch(() => {});
  res.json(result);
}));
app.get('/api/quote-requests', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ requests: listQuoteRequests({ userId: user.id }) });
}));

// ---- "Share this trip" deep links + attribution ---------------------------
// Create a short, shareable token for a built trip. Public: anyone who searched
// can share their own trip. Stores the exact intent so the link reconstructs a
// FRESH, live-priced search (not a stale snapshot).
app.post('/api/trip/share', safe((req, res) => {
  const { text, tier, prefs } = req.body || {};
  const rec = createSharedTrip({ text, tier, prefs, userId: currentUser(req)?.id || null });
  if (!rec) return res.status(400).json({ error: 'empty-trip', message: 'Nothing to share — run a search first.' });
  res.json({ token: rec.token, createdAt: rec.createdAt });
}));

// Resolve a shared token → the search to rebuild. Logs an attribution 'open'
// tagged with the channel (?src=) so the operator sees which channels convert.
app.get('/api/trip/:token', safe((req, res) => {
  const rec = getSharedTrip(req.params.token);
  if (!rec) return res.status(404).json({ error: 'not-found', message: 'This shared trip link has expired or is invalid.' });
  recordShareEvent({ token: rec.token, src: req.query.src, kind: 'open' });
  res.json({ trip: { text: rec.text, tier: rec.tier, prefs: rec.prefs } });
}));

// Lightweight attribution beacon for the search step (fired when a shared link
// actually runs a plan). Token optional; src is the channel.
app.post('/api/trip/track', safe((req, res) => {
  const { token, src, kind } = req.body || {};
  recordShareEvent({ token, src, kind: kind === 'book' ? 'book' : kind === 'search' ? 'search' : 'open' });
  res.json({ ok: true });
}));
// Admin: see and price every quote request.
app.get('/api/admin/quote-requests', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ requests: listQuoteRequests({ status: req.query.status || null }) });
}));
app.post('/api/admin/quote-requests/:id/confirm', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { confirmedTotalLocal, supplierRef } = req.body || {};
  const result = confirmQuoteRequest(req.params.id, { confirmedTotalLocal, confirmedBy: currentUser(req).id, supplierRef });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));
// Pay a CONFIRMED quote for real (Stripe). The price is now bookable, so this
// is lawful real payment — the same rail flights use once Duffel is live.
app.post('/api/quote-request/:id/pay', safe(async (req, res) => {
  if (!stripeEnabled()) return res.status(400).json({ error: 'stripe-not-configured' });
  const qr = getQuoteRequest(req.params.id);
  if (!qr) return res.status(404).json({ error: 'not-found' });
  if (qr.status !== 'priced' || !(qr.confirmedTotalLocal > 0)) {
    return res.status(409).json({ error: 'not-yet-priced', message: 'This quote has not been confirmed with an exact bookable price yet.' });
  }
  // Capture the traveller's device now (payment is initiated from their browser);
  // markQuoteRequestPaid copies it onto the booking for Duffel's fraud headers.
  qr.device = { ip: clientIp(req), userAgent: String(req.headers['user-agent'] || '').slice(0, 512) };
  const origin = safeOrigin(req);
  const session = await createCheckoutSession({
    amountMinor: Math.round(qr.confirmedTotalLocal * 100),
    currency: qr.currency,
    description: `3JN Travel OS — ${qr.tier} to ${qr.destination} (confirmed quote)`,
    bookingId: qr.id,
    userId: qr.userId || '',
    customerEmail: qr.contact?.email,
    successUrl: `${origin}/console?quotePaid=1&qr=${qr.id}`,
    cancelUrl: `${origin}/console?quotePaid=0&qr=${qr.id}`,
  });
  if (!session.ok) return res.status(400).json(session);
  res.json(session);
}));

// ============================================================================
// Curated Deals Catalogue — the real, bookable products for commercial launch
// ============================================================================
// Public: browse active deals + view one.
app.get('/api/deals', safe((req, res) => {
  res.json({
    deals: listDeals({ activeOnly: true, category: req.query.category || null, featured: req.query.featured === '1' ? true : null }),
    stripeReady: stripeEnabled(),
  });
}));
app.get('/api/deals/:id', safe((req, res) => {
  const d = getDeal(req.params.id);
  if (!d || !d.active) return res.status(404).json({ error: 'not-found' });
  res.json({ deal: publicDeal(d), stripeReady: stripeEnabled() });
}));

// Buy a curated deal. Creates a real, 'confirmed' booking then either returns a
// Stripe checkout URL (self-serve card payment) or — when Stripe isn't live yet
// — records a reservation the ops team collects payment for and fulfils. Either
// way the order is REAL and lands in the fulfilment desk once paid.
app.post('/api/deals/:id/checkout', safe(async (req, res) => {
  const deal = getDeal(req.params.id);
  if (!deal || !deal.active) return res.status(404).json({ error: 'not-found', message: 'This deal is no longer available.' });
  if (deal.slots != null && deal.sold >= deal.slots) return res.status(409).json({ error: 'sold-out', message: 'This deal has just sold out.' });
  const body = req.body || {};
  const pax = Math.max(1, Math.min(30, Math.round(Number(body.pax) || 1)));
  const user = currentUser(req);
  const lead = body.lead && typeof body.lead === 'object' ? {
    fullName: String(body.lead.fullName || body.lead.name || user?.name || '').slice(0, 80),
    email: String(body.lead.email || user?.email || '').slice(0, 120),
    phone: String(body.lead.phone || '').slice(0, 40),
  } : { fullName: user?.name || '', email: user?.email || '', phone: '' };
  if (!lead.email) return res.status(400).json({ error: 'contact-required', message: 'A contact email is required to book.' });
  const option = buildDealOption(deal, pax);
  const kind = body.kind === 'deposit' && deal.depositGBP ? 'deposit' : 'full';
  const booking = createBooking({ option, userId: user?.id || null, lead, sourceDealId: deal.id, stripeLive: stripeEnabled() });
  const payNowGBP = kind === 'deposit' && deal.depositGBP ? deal.depositGBP : (option.pricing.local.total);

  if (stripeEnabled()) {
    const origin = safeOrigin(req);
    const session = await createCheckoutSession({
      amountMinor: Math.round(payNowGBP * 100),
      currency: 'GBP',
      description: `3JN Travel — ${deal.title}${kind === 'deposit' ? ' (deposit)' : ''}`.slice(0, 200),
      bookingId: booking.id,
      userId: user?.id || '',
      customerEmail: lead.email,
      successUrl: `${origin}/console?paid=1&booking=${booking.id}&amt=${encodeURIComponent(payNowGBP)}&session={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/?dealCancelled=1`,
    });
    if (!session.ok) return res.status(400).json(session);
    return res.json({ ok: true, mode: 'stripe', booking, url: session.url, amountGBP: payNowGBP });
  }

  // No card gateway yet → take it as a RESERVATION and hand it to the team, who
  // collect payment (bank transfer / agent) and confirm. Nothing is fulfilled
  // until payment is recorded, so this never gives product away for free.
  booking.status = 'reserved-awaiting-payment';
  createSupportTicket({
    userId: user?.id || null,
    intent: 'deal-reservation',
    message: `New reservation for "${deal.title}" (${pax} pax, £${option.pricing.local.total}). Contact ${lead.fullName || ''} <${lead.email}> ${lead.phone || ''}. Collect payment then confirm. Booking ${booking.id}.${deal.fulfilmentNote ? ' How to fulfil: ' + deal.fulfilmentNote : ''}`,
    reason: 'deal-reservation',
  });
  sendMail({
    to: MAIN_CONTACT,
    subject: `New deal reservation — ${deal.title}`,
    text: `${lead.fullName || ''} <${lead.email}> ${lead.phone || ''}\n${deal.title} · ${pax} pax · £${option.pricing.local.total}\nBooking ${booking.id}. Collect payment and confirm.`,
    html: `<p><strong>${htmlEsc(lead.fullName || '')}</strong> &lt;${htmlEsc(lead.email)}&gt; ${htmlEsc(lead.phone || '')}</p><p>${htmlEsc(deal.title)} · ${pax} pax · £${option.pricing.local.total}</p><p>Booking ${booking.id}. Collect payment and confirm.</p>`,
  }).catch(() => {});
  res.json({ ok: true, mode: 'reservation', booking, amountGBP: payNowGBP, message: 'Reservation received — our team will contact you to confirm and take payment.' });
}));

// Admin: manage the catalogue.
app.get('/api/admin/deals', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ deals: listDealsAdmin() });
}));
app.post('/api/admin/deals', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const result = createDeal(req.body || {}, currentUser(req).id);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));
app.patch('/api/admin/deals/:id', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const result = updateDeal(req.params.id, req.body || {}, currentUser(req).id);
  if (!result.ok) return res.status(result.error === 'not-found' ? 404 : 400).json(result);
  res.json(result);
}));
app.post('/api/admin/deals/:id/active', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const result = setDealActive(req.params.id, !!(req.body || {}).active, currentUser(req).id);
  if (!result.ok) return res.status(404).json(result);
  res.json(result);
}));
app.delete('/api/admin/deals/:id', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const result = deleteDeal(req.params.id, currentUser(req).id);
  if (!result.ok) return res.status(404).json(result);
  res.json(result);
}));

// ---- Guaranteed Savings Engine (USP #2) -------------------------------------
// "If we cannot beat or match your current quote, we refund your search
// credits." Compares the competing quote to our floor and refunds the ACUs.
app.post('/api/account/:id/savings-guarantee', safe((req, res) => {
  if (!requireOwner(req, res, req.params.id)) return;
  const { competitorQuoteUSD, quoteId } = req.body || {};
  const result = claimSavingsGuarantee(req.params.id, { quoteId, competitorQuoteUSD });
  if (!result.ok) return res.status(400).json(result);
  res.json({ ...result, guarantee: SAVINGS_GUARANTEE });
}));

// REVIEWER MAGIC-LINK ACCESS (external certification, e.g. Hotelbeds).
// A single, isolated DEMO CUSTOMER account an external reviewer can enter via a
// one-URL link, so they can walk the booking funnel WITHOUT a Firebase account —
// and it works in LIVE_MODE. Security:
//   • OFF unless the owner sets REVIEWER_ACCESS_KEY (a strong secret) — default
//     deployments have no reviewer access at all.
//   • The key is the gate, checked in constant time; the endpoint is rate-limited.
//   • Grants ONLY a plain-consumer demo account (no privileges, no real customer
//     data). Owner/privileged emails can never be reached this way; it fails
//     closed if the configured reviewer account somehow isn't a plain consumer.
// Rotate by changing the env var; the link then dies instantly.
app.post('/api/auth/reviewer', safe((req, res) => {
  const configured = String(process.env.REVIEWER_ACCESS_KEY || '').trim();
  if (!configured) return res.status(403).json({ error: 'reviewer-disabled', message: 'Reviewer access is not enabled.' });
  const rl = rateLimitAuth(clientIp(req));
  if (!rl.ok) return res.status(429).json(rl);
  const given = String((req.body || {}).key || '').trim();
  const a = Buffer.from(given); const b = Buffer.from(configured);
  const keyOk = a.length === b.length && timingSafeEqual(a, b);
  if (!keyOk) return res.status(403).json({ error: 'bad-key', message: 'Reviewer link is invalid.' });
  const email = String(process.env.REVIEWER_LOGIN_EMAIL || 'hotelbeds.reviewer@3jntravel.com').trim().toLowerCase();
  if (isOwnerEmail(email)) return res.status(400).json({ error: 'bad-reviewer-email' });
  let user = findUserByEmail(email);
  if (!user) user = createUser({ email, name: 'Hotelbeds Reviewer', role: 'consumer' });
  // Fail CLOSED: this path may only ever return a plain consumer demo account.
  if (!user || PRIVILEGED_ROLES.has(user.role) || user.allAccess || isOwnerEmail(user.email)) {
    return res.status(403).json({ error: 'not-a-demo-account' });
  }
  recordAudit({ actor: 'system', role: 'system', action: 'reviewer.login', entity: 'user', entityId: user.id, summary: 'reviewer magic-link sign-in' });
  res.json(attachSession({ user: getUser(user.id) || user }, user.id));
}));

// Lightweight "login" — look up an existing account by email (prototype: no
// password; a real build authenticates via Auth0/Firebase).
app.post('/api/login', safe((req, res) => {
  // SECURITY (pre-launch B3): passwordless email login is a DEMO affordance only.
  // In LIVE_MODE it is DISABLED — production authenticates exclusively through the
  // Firebase bridge (/api/auth/firebase), which proves the user actually OWNS the
  // address. Without this gate, anyone who knew a customer's email could open their
  // account with only the human-check. The frontend already prefers Firebase when
  // it's configured; this closes the fallback in production.
  // FAIL-CLOSED IN PRODUCTION: passwordless email login is a DEMO affordance and
  // an account-takeover oracle if left on. Disable it whenever LIVE_MODE is set OR
  // NODE_ENV is 'production' (Vercel sets this by default on production deploys) —
  // so a real deployment is safe even if the operator forgets LIVE_MODE=true. The
  // test/demo flow (NODE_ENV=test / unset) is unaffected.
  if (LIVE_MODE() || process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'password-login-disabled', message: 'Please sign in with your verified account (Continue with Google or your email + password).' });
  }
  const ip = clientIp(req);
  const rl = rateLimitAuth(ip);
  if (!rl.ok) return res.status(429).json(rl);
  // HUMAN-ONLY login: same full verification as signup.
  const verdict = verifyHumanCheck((req.body || {}).humanCheck || {});
  if (!verdict.ok) return res.status(403).json({ ...verdict, human: false });
  const email = ((req.body || {}).email || '').trim().toLowerCase();
  const user = findUserByEmail(email);
  if (!user) return res.status(404).json({ error: 'not-found', message: 'No account with that email. Sign up instead.' });
  // BOT DEFENCE: quarantined accounts cannot log in until an admin restores
  // them (the appeal path keeps a mistaken flag recoverable in one click).
  if (user.flaggedBot || user.suspended) {
    return res.status(403).json({ error: 'account-quarantined', message: 'This account is on hold by our automated-account protection. If you are a real person, contact info@3jntravel.com and we will restore it personally.' });
  }
  // Privileged accounts (admin, business, embassy…) can NEVER be opened by email
  // alone. Fail CLOSED: the staff PIN must be CONFIGURED and supplied — an unset
  // PIN must mean DENY, not open (otherwise a default deployment hands out admin).
  // An allowlisted owner email counts as privileged too (and is elevated below).
  const wantsAdmin = isOwnerEmail(email);
  if ((wantsAdmin || PRIVILEGED_ROLES.has(user.role) || user.allAccess) && (!staffPin() || !staffPinOk(req))) {
    return res.status(403).json({ error: 'staff-pin-required', message: 'Staff accounts require the staff access PIN.' });
  }
  // An allowlisted owner who has just proven the staff PIN has satisfied the
  // second factor — record the verification so the owner-admin overlay applies
  // (the overlay requires emailVerified, which public signup can never set). The
  // owner-email account itself can only exist via the Firebase bridge (public
  // signup rejects owner emails), so this can't promote an attacker's account.
  if (wantsAdmin && staffPin() && staffPinOk(req)) markEmailVerified(user.id);
  res.json(attachSession({ user: applyOwnerRole(getUser(user.id) || user, staffPinOk(req)) }, user.id));
}));

// ---- Membership Programme: subscribe / renew / cancel --------------------
// Joining a plan auto-funds the period's ACUs (10% of the subscription at
// £1 = 100 ACU). Requires a signed-in account.
// SEC-4: a membership is a paid subscription. When Stripe is live, joining or
// renewing must go through Checkout and is only activated by the signed webhook
// — otherwise anyone could self-grant a plan (and its monthly ACU) for free.
async function membershipCheckout(req, res, tierKey, mode, billing = 'monthly') {
  const user = currentUser(req);
  const plan = MEMBERSHIP_TIERS.find((t) => t.key === tierKey);
  if (!plan) return res.status(400).json({ ok: false, error: 'invalid-tier' });
  const yearly = billing === 'yearly';
  const price = yearly ? plan.pricePerYear : plan.pricePerMonth;
  if (!(price > 0)) { // a free tier — no payment needed
    const r = mode === 'renew' ? renewMembership(user.id) : subscribeMembership(user.id, tierKey, billing);
    return r.ok ? res.json(r) : res.status(400).json(r);
  }
  const origin = safeOrigin(req);
  const session = await createCheckoutSession({
    amountMinor: Math.round(price * 100), currency: 'gbp',
    description: `3JN Travel+ — ${plan.name} (${yearly ? 'yearly · 2 months free' : 'monthly'})`,
    userId: user.id, customerEmail: user.email,
    metadata: { kind: 'membership', tier: plan.key, mode, billing: yearly ? 'yearly' : 'monthly', userId: user.id },
    successUrl: `${origin}/console?membership=1`, cancelUrl: `${origin}/console?membership=0`,
  });
  if (!session.ok) return res.status(400).json(session);
  return res.json({ ok: true, checkout: session.url, requiresPayment: true });
}
app.post('/api/membership/subscribe', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to join a membership plan.' });
  const billing = (req.body || {}).billing === 'yearly' ? 'yearly' : 'monthly';
  if (stripeEnabled()) return membershipCheckout(req, res, (req.body || {}).tier, 'subscribe', billing);
  const result = subscribeMembership(user.id, (req.body || {}).tier, billing);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));
app.post('/api/membership/renew', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  if (stripeEnabled()) {
    if (!user.membership?.tier) return res.status(400).json({ ok: false, error: 'no-active-membership' });
    return membershipCheckout(req, res, user.membership.tier, 'renew', user.membership.billing || 'monthly');
  }
  const result = renewMembership(user.id);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));
app.post('/api/membership/cancel', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const result = cancelMembership(user.id);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// Firebase Auth bridge — get-or-create the backend account for a Firebase user.
// SECURITY: the email is taken ONLY from a server-VERIFIED Firebase ID token,
// never the request body — otherwise this is a "log in as any email" oracle
// (full account takeover). Fails closed when the token can't be verified.
app.post('/api/auth/firebase', safe(async (req, res) => {
  const { idToken, name } = req.body || {};
  const decoded = await verifyFirebaseIdToken(idToken);
  if (!decoded || !decoded.email) return res.status(401).json({ error: 'unverified', message: 'Sign-in could not be verified — please try again.' });
  const email = String(decoded.email).trim().toLowerCase();
  const existing = findUserByEmail(email);
  if (existing && (existing.flaggedBot || existing.suspended)) {
    return res.status(403).json({ error: 'account-quarantined', message: 'This account is on hold by our automated-account protection. Contact info@3jntravel.com to restore it.' });
  }
  // An allowlisted owner email is (or becomes) an admin. An allowlisted owner
  // signing in with a VERIFIED Firebase token is authenticated by two strong
  // factors already — the email is on the ADMIN_EMAILS allowlist AND they proved
  // the account's password to Firebase — so no separate staff PIN is required
  // (that would be a third factor on a login that's already secure, and it's what
  // made owner sign-in brittle). The staff PIN stays MANDATORY only for OTHER
  // privileged accounts opened via this bridge (e.g. passwordless demo identities
  // that aren't on the allowlist).
  const wantsAdmin = isOwnerEmail(email);
  const fbVerified = decoded.email_verified === true; // Firebase confirmed they own the address
  const pinProven = !!(staffPin() && staffPinOk(req));
  // An OWNER email needs a real second factor beyond merely claiming the address:
  // a Firebase-VERIFIED email (e.g. Google sign-in) OR the staff PIN. This blocks
  // an attacker who created a Firebase account claiming the owner address without
  // verifying it (email_verified=false) from gaining admin.
  if (wantsAdmin && !fbVerified && !pinProven) {
    return res.status(403).json({ error: 'owner-verify-required', message: 'Owner admin needs a Firebase-verified email (use Continue with Google) or the staff access PIN.' });
  }
  const existingPrivNonOwner = !wantsAdmin && existing && (PRIVILEGED_ROLES.has(existing.role) || existing.allAccess);
  if (existingPrivNonOwner && !pinProven) {
    return res.status(403).json({ error: 'staff-pin-required', message: 'Staff accounts require the staff access PIN.' });
  }
  // Verified email still passes the bot name/disposable-domain checks on signup.
  if (!existing) {
    const bot = botSignupVerdict({ name, email });
    if (bot.block) return res.status(403).json({ error: 'bot-suspected', reasons: bot.reasons, message: bot.message });
  }
  const created = existing || createUser({ email, name: name || decoded.name || undefined, emailVerified: fbVerified, signupIp: clientIp(req) });
  if (!existing) await sendWelcomeEmail(created); // AWAIT so it survives the serverless freeze
  // Record durable verification when Firebase verified the address, OR when an
  // allowlisted owner proved the staff PIN on this request. Both are real second
  // factors, so either should durably satisfy ADMIN_REQUIRE_VERIFIED_EMAIL — this
  // keeps the PIN path from being a soft lockout when that gate is enabled.
  if (fbVerified || (wantsAdmin && pinProven)) markEmailVerified(created.id);
  // Overlay admin from the env allowlist (consistent across serverless instances).
  const user = applyOwnerRole(getUser(created.id) || created, pinProven);
  res.json(attachSession({ user, created: !existing }, user.id));
}));

// Elevate the ALREADY signed-in account to admin by proving the staff PIN. This
// is the reliable in-app path when the login-time PIN prompt didn't appear — the
// user is signed in (x-user-id), so we just verify the PIN and that their email
// is on the ADMIN_EMAILS allowlist, then flip the role. Same two factors as
// login (allowlisted email + staff PIN); neither alone is enough.
app.post('/api/account/elevate', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in first, then unlock with your staff PIN.' });
  if (!isOwnerEmail(user.email)) {
    return res.status(403).json({ error: 'not-an-owner', message: 'This account is not on the admin allowlist (ADMIN_EMAILS).' });
  }
  if (!staffPin() || !staffPinOk(req)) {
    return res.status(403).json({ error: 'staff-pin-required', message: 'Incorrect staff access PIN.' });
  }
  // PIN + allowlisted email proven — record verification so the owner-admin
  // overlay applies to this account from here on (across serverless instances).
  markEmailVerified(user.id);
  recordAudit({ actor: user.id, role: 'admin', action: 'account.elevated', entity: 'user', entityId: user.id, summary: `${user.email} unlocked admin via staff PIN` });
  res.json(attachSession({ user: applyOwnerRole(getUser(user.id) || user, staffPinOk(req)) }, user.id));
}));

// ---- eSIM Manager ---------------------------------------------------------
app.get('/api/esims', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ esims: listEsims(user.id) });
}));
app.post('/api/esims', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  // A REAL Airalo order costs money, so only place one when it is PAID FOR:
  // bundled in a fully-paid booking (or, in future, a standalone eSIM charge).
  // A bare POST records an honest pending-issue eSIM — no supplier order, no cost.
  const bId = req.body?.bookingId;
  const b = bId ? getBooking(bId) : null;
  const paidBundled = !!(b && b.userId === user.id && isBookingFullyPaid(b) && (b.option?.components || []).some((c) => c.type === 'esim'));
  const allowLiveOrder = liveFulfilmentAllowed() && paidBundled;
  res.json({ esim: await provisionEsimLive(user.id, { ...(req.body || {}), allowLiveOrder }) });
}));
app.post('/api/esims/:id/activate', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(activateEsim(user.id, req.params.id));
}));
// Pull REAL carrier data-usage for a live eSIM (Airalo). Returns the updated eSIM,
// or ok:false with the stored record unchanged when no live usage is available —
// never a fabricated figure.
app.post('/api/esims/:id/usage', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(await refreshEsimUsage(user.id, req.params.id));
}));

// ---- Expense Intelligence -------------------------------------------------
app.get('/api/expense', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ report: expenseReport(user.id) });
}));

// Full hotel content (address, photos, description, facilities) for a Hotelbeds
// hotel, fetched lazily when a customer opens "more details". Cached server-side.
app.get('/api/hotel/content', safe(async (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) return res.status(400).json({ error: 'no-code' });
  const content = await hotelbedsContent(code).catch(() => null);
  if (!content) return res.status(404).json({ error: 'not-found', message: 'No content for this hotel (or Hotelbeds not connected).' });
  res.json({ content });
}));

// City autocomplete for the structured "Where to? / From" fields. Public read
// of the built-in city catalogue — cheap, no auth, no side effects.
app.get('/api/cities', safe((req, res) => {
  res.json({ cities: searchCities(req.query.q, Math.min(10, Number(req.query.limit) || 8)) });
}));

// ---- Plan: the core pipeline ---------------------------------------------
app.post('/api/plan', safe(async (req, res) => {
  const { text, searchTier: reqTierKey, overrides, country, currencyCountry, preferences } = req.body || {};
  // A non-string `text` (a client posting a number/array/object) must be a clean
  // 400, not a 500 from `text.trim()` deep in the parser.
  if (text != null && typeof text !== 'string') return res.status(400).json({ error: 'text-must-be-string' });
  const context = detectContext(req, { country, currencyCountry });
  const user = currentUser(req);
  // POLICY: FREE searches (guests + signed-in NON-members) always run the STANDARD
  // tier (the 'smart' tier — depth 'standard'). PAID MEMBERS (and staff) may choose
  // ANY tier — Standard / Deep / Concierge — funded by their membership (at-cost,
  // top up if needed). So the tier is only forced to standard for non-members.
  const isStaffPlan = !!(user && (user.allAccess || PRIVILEGED_ROLES.has(user.role)));
  const isMemberPlan = membershipCurrent(user && user.membership);
  const searchTier = (isStaffPlan || isMemberPlan) ? (reqTierKey || 'smart') : 'smart';
  // FLEXIBLE-DATE WINDOW: when the sentence says "cheapest anytime between today
  // and <date>", scan the window with cached market data for the cheapest
  // DEPARTURE day and search THAT day — not the deadline the parser would grab.
  // Best-effort: any miss (no market key, no fares, off-catalogue) falls straight
  // through to the normal dated search. Uses no ACU (it's cached market data).
  let effectiveOverrides = overrides;
  let flexResult = null;
  // Per-IP live-search budget — computed ONCE per request (also gates the live
  // overlay + market floor below). Guards the flexible-window scan too, which
  // makes a real external market call: an unauthenticated caller must not be able
  // to trigger it unbounded (denial-of-wallet).
  const liveBudget = rateLimitLiveSearch(clientIp(req));
  try {
    const pre = parseIntent(String(text || ''), context);
    if (pre?.flexWindow && marketDataEnabled() && liveBudget.ok && pre.destination) {
      const originR = (pre.originCity && resolveOrigin(String(pre.originCity))) || originForCountry(context.country) || { airport: 'LHR' };
      const scan = await cheapestDepartureInWindow(pre, pre.destination, originR, pre.flexWindow);
      if (scan?.dep) {
        flexResult = { window: pre.flexWindow, chosenDate: scan.dep, returnDate: scan.ret || null, marketMinGbp: scan.min, scanned: scan.scanned };
        effectiveOverrides = { ...(overrides || {}), structured: { ...((overrides && overrides.structured) || {}), checkIn: scan.dep, ...(pre.nights ? { nights: pre.nights } : {}) } };
      }
    }
  } catch { /* flexible search is best-effort — normal search proceeds */ }
  let result = plan({ text, context, user, searchTier, overrides: effectiveOverrides, preferences: preferences || {}, usage: usageStats(user?.id) });
  if (flexResult) result.flexResult = flexResult;

  // LIVE AI INTENT ASSIST (activates only with an AI provider key): when the
  // deterministic parser could not identify a destination, use the LLM to restate
  // the traveller's message as one clear booking sentence, then RE-PARSE it through
  // the SAME deterministic engine — which validates every place and date against
  // the real catalogue, so no model-invented destination can enter a booking.
  // Falls back to the original clarify response on any failure or if no real
  // destination resolves. No-op (and no cost) unless a provider key is configured.
  if (result.stage === 'clarify' && !result.intent?.destination && typeof text === 'string' && text.trim() && aiConfigured('intentExtraction')) {
    try {
      const prompt = `Restate this traveller's request as ONE clear trip-booking sentence, naming only details they actually gave — origin city, destination city, month or dates, number of nights, and traveller counts (adults/children with ages). Do NOT invent a destination or any detail they did not state; omit anything missing. Message:\n"""${text.slice(0, 800)}"""`;
      const enh = await runText({ task: 'intentExtraction', prompt, localFn: () => '', context: { userId: user?.id } });
      const sentence = String(enh.text || '').trim();
      if (sentence) {
        const retry = plan({ text: sentence, context, user, searchTier, overrides: effectiveOverrides, preferences: preferences || {}, usage: usageStats(user?.id) });
        if (retry && retry.intent?.destination) { result = retry; result.intentAssisted = true; if (flexResult) result.flexResult = flexResult; }
      }
    } catch { /* keep the original deterministic clarify response */ }
  }

  // Live provider pricing overlay: when flight/hotel provider keys are present
  // and reachable, fetch real offers and rebuild the packages from them. Any
  // failure (no keys, outbound disabled, provider down) silently keeps the
  // deterministic estimate — we never present an unconverted or invented price.
  // ABUSE GUARD: the overlays below make real external calls (paid Duffel/Viator/
  // Mozio live fares + the Aviasales market reference). Throttle them per client
  // IP so an unauthenticated caller can't hammer /api/plan to burn our supplier
  // quota / spend. The deterministic estimate above is unaffected — only the
  // expensive fetches are gated. One budget check per request; when exceeded we
  // skip the external overlays and serve the estimate.
  // DIAGNOSTIC: capture WHY a search ends up estimated instead of live, so the
  // silent fallback (below) is never a mystery to the operator. Attached to the
  // response as `liveOverlay`.
  const liveOverlay = { attempted: false, applied: false, reason: null, flightsFound: 0, hotelsFound: 0, duffelMode: duffelMode() };
  // liveBudget was computed once above (before the flexible-window scan).
  // SPEND GUARD: a NON-FUNDED user who has already used their free searches gets no
  // live-supplier call — we're going to send them to sign up / join anyway, so
  // never burn paid Duffel/AI quota on an over-limit user (read-only checks, no
  // allowance consumed). Members (funded) always get the live overlay.
  // NO FREE AI: a guest can't get AI results (they'll be sign-in-gated below), so
  // never burn paid Duffel/AI quota on a guest search.
  const overLimitFree = !isStaffPlan && !user;
  // A2 — CHARGE BEFORE BILLABLE WORK: the overlay below makes real, billable
  // supplier/market calls. A paid-tier fresh search must be ACU-APPROVED before
  // that work runs, else an unapproved caller triggers paid fetches for free. The
  // first call (no approveAcu) returns the approval prompt WITHOUT the overlay;
  // the approved second call runs it and is charged. Staff/all-access and the
  // free/cached path (cost 0) are unaffected.
  const plannedTierAcu = (() => {
    if (!user || user.allAccess || result.cached) return 0;
    const rt = SEARCH_TIERS[searchTier] || SEARCH_TIERS.smart;
    return (membershipCurrent(user.membership) && rt.acuMember ? rt.acuMember : rt.acu) || 0;
  })();
  const overlayPaidFor = isStaffPlan || plannedTierAcu === 0 || req.body?.approveAcu === true;
  if (result.stage !== 'options') {
    liveOverlay.reason = 'not-options-stage';
  } else if (overLimitFree) {
    liveOverlay.reason = 'free-search-exhausted';
  } else if (!overlayPaidFor) {
    liveOverlay.reason = 'awaiting-acu-approval';
  } else if (!liveSuppliersConfigured()) {
    liveOverlay.reason = 'no-supplier-keys';
  } else if (!liveBudget.ok) {
    liveOverlay.reason = 'live-search-rate-limited';
  }
  if (result.stage === 'options' && !overLimitFree && overlayPaidFor && liveSuppliersConfigured() && liveBudget.ok) {
    liveOverlay.attempted = true;
    try {
      const intent = result.intent;
      const dest = intent.destination;
      let live;
      // MULTI-ORIGIN GROUP: fetch live fares for EACH party's own departure
      // city so every leg in the one booking is a real bookable fare.
      // NOTE: intent.groupOrigins is { parties, resolved } — an OBJECT, not an
      // array. Iterate .parties (with each party's resolved airport). The old
      // guard tested `.length`/`.map` on the object, so this branch never ran
      // and every party silently fell back to the estimator.
      const groupParties = intent.groupOrigins && Array.isArray(intent.groupOrigins.parties)
        ? intent.groupOrigins.parties : null;
      if (groupParties && groupParties.length && liveFlightsEnabled()) {
        const resolved = intent.groupOrigins.resolved || [];
        const groupFlights = await Promise.all(groupParties.map(async (party, idx) => {
          const rp = resolved[idx] || {};
          const origin = rp.origin || resolveOrigin(party.city) || result.origin;
          const partyIntent = { ...intent, travellers: { adults: rp.adults ?? party.count, children: rp.children || 0, childAges: rp.childAges || [], total: party.count } };
          const offers = await fetchLiveFlights(partyIntent, dest, origin).catch(() => null);
          return { partyIndex: idx, city: party.city, offers: (offers && offers.length) ? offers : null };
        }));
        const withOffers = groupFlights.filter((g) => g.offers);
        const hotels = liveHotelsEnabled() ? await fetchLiveHotels(intent, dest).catch(() => null) : null;
        live = { groupFlights: withOffers.length ? withOffers : null, hotels };
      } else {
        live = await fetchLiveOffers(intent, dest, result.origin);
      }
      // LIVE tours when activities are requested and a door is open. Viator +
      // Hotelbeds run in parallel and their results are merged (cheapest-first),
      // so the customer sees the widest live activity inventory available.
      if ((result.intent?.components || []).includes('activities') && dest?.city) {
        const [viatorActs, hbActs] = await Promise.all([
          viatorEnabled() ? viatorActivitiesForScan({ destinationCity: dest.city, date: intent.dates?.checkIn, pax: intent.travellers?.total }).catch(() => null) : null,
          hotelbedsActivitiesEnabled() ? hotelbedsActivitiesForScan({ destinationCode: dest.code, destinationCity: dest.city, date: intent.dates?.checkIn, pax: intent.travellers?.total }).catch(() => null) : null,
        ]);
        const acts = [...(viatorActs || []), ...(hbActs || [])].sort((a, b) => (a.priceUSD || 0) - (b.priceUSD || 0));
        if (acts.length) live = { ...live, activities: acts };
      }
      // LIVE Mozio airport transfers when a transfer is requested and the door is open.
      if (mozioEnabled() && (result.intent?.components || []).includes('transfer') && dest?.city) {
        const trs = await mozioTransfersForScan({ destAirport: dest.airport, destCity: dest.city, dateTimeISO: intent.dates?.checkIn ? `${intent.dates.checkIn}T12:00:00` : undefined, pax: intent.travellers?.total }).catch(() => null);
        if (trs && trs.length) live = { ...live, transfers: trs };
      }
      liveOverlay.flightsFound = (live.flights?.length || 0) + (live.groupFlights?.length || 0);
      liveOverlay.hotelsFound = live.hotels?.length || 0;
      // Hotelbeds is our primary live-hotel bedbank — surface its exact state so the
      // staff diagnostic can say WHY a hotel is still estimated (door shut vs quota
      // vs no inventory) instead of blaming Duffel Stays.
      liveOverlay.hotelbeds = { enabled: hotelbedsHotelsEnabled(), quota: hotelbedsAvailabilityStatus() };
      const hasLive = (live.flights && live.flights.length) || (live.hotels && live.hotels.length) || (live.groupFlights && live.groupFlights.length) || (live.activities && live.activities.length) || (live.transfers && live.transfers.length);
      if (hasLive) {
        result = plan({ text, context, user, searchTier, overrides, preferences: preferences || {}, live, usage: usageStats(user?.id) });
        liveOverlay.applied = true;
        liveOverlay.reason = 'live-applied';
      } else {
        // Suppliers ARE connected but returned NOTHING for this exact route/date
        // (common in Duffel's TEST sandbox, which has limited inventory) — so the
        // trip stays estimated and unpayable. This is the usual "everything is an
        // estimate even though keys are set" cause.
        liveOverlay.reason = 'suppliers-returned-no-offers';
      }
    } catch (e) {
      // A live fetch threw (network/auth/provider error). Keep the estimate, but
      // record the reason so it isn't invisible.
      liveOverlay.reason = 'live-fetch-error';
      liveOverlay.error = String(e?.message || e).slice(0, 200);
    }
  }
  if (result && typeof result === 'object') result.liveOverlay = liveOverlay;

  // REAL MARKET FLOOR (Aviasales cache incl. Ryanair/Jet2/Wizz) on EVERY search —
  // so the customer always sees what the market actually charges on this route
  // next to our price, whether ours is live or estimated. This is the honest
  // benchmark: it surfaces the low-cost/charter carriers we may not yet book, so
  // "are we competitive?" is answered on-screen instead of guessed.
  if (result.stage === 'options' && result.journey && marketDataEnabled() && liveBudget.ok
      && (result.intent?.components || []).includes('flights')) { // FLIGHT market floor — only when the trip includes flights (not a hotel-only search)
    try {
      const fares = await fetchMarketFares(result.intent, result.intent.destination, result.origin);
      if (fares && fares.length) {
        const cheapest = fares.reduce((a, b) => (a.priceGbp <= b.priceGbp ? a : b));
        // Our cheapest FLIGHT per person, compared like-for-like against the market
        // fares (Aviasales prices_for_dates are per-person, in GBP). A component
        // carries only priceUSD, so convert with the option's own USD→local ratio;
        // only compare when the customer's currency IS GBP (else units wouldn't match).
        const gbp = String(result.context?.currency?.code || '').toUpperCase() === 'GBP';
        const pax = Math.max(1, Number(result.intent?.travellers?.total) || 1);
        let ourPerPerson = null;
        if (gbp) {
          for (const o of (result.packages?.options || [])) {
            const fc = (o.components || []).find((c) => c.type === 'flight');
            const ratio = (o.pricing?.local?.total && o.pricing?.lines?.totalUSD) ? (o.pricing.local.total / o.pricing.lines.totalUSD) : null;
            if (fc && fc.priceUSD != null && ratio) {
              const pp = Math.round(((fc.priceUSD * ratio) / pax) * 100) / 100;
              if (ourPerPerson == null || pp < ourPerPerson) ourPerPerson = pp;
            }
          }
        }
        result.marketLive = {
          source: 'Aviasales market data (7-day cache)',
          minGbp: cheapest.priceGbp,
          maxGbp: Math.max(...fares.map((f) => f.priceGbp)),
          cheapestCarrier: cheapest.carrier,
          cheapestStops: cheapest.stopLabel,
          sampled: fares.length,
          perPerson: true,
          // Where WE sit vs the market floor (per person). Positive delta = we're
          // above the market floor (a gap the customer sees, honestly).
          ourPerPersonGbp: ourPerPerson,
          vsFloorGbp: ourPerPerson != null ? Math.round((ourPerPerson - cheapest.priceGbp) * 100) / 100 : null,
          ourIsLive: result.priceSource?.flights === 'live',
        };
      }
    } catch { /* market reference is best-effort */ }
  }

  // NO FREE AI ACTION (customer policy): every AI search is funded by ACUs — there
  // is no free-search allowance. Guests have no ACU balance, so an AI result
  // requires an account; new accounts get SIGNUP_STARTER_ACU to try. Staff/
  // all-access are exempt. Cached and fresh results are BOTH charged below.
  if (result.stage === 'options' && !isStaffPlan && !user) {
    return res.json({
      stage: 'signup-required', reason: 'ai-requires-account',
      message: `Sign in to run an AI search — new accounts get ${SIGNUP_STARTER_ACU} free ACUs to start. Every AI action is funded by ACUs.`,
    });
  }

  // ACU enforcement: paid search tiers are funded by ACUs. A signed-in account
  // must hold enough ACU before a paid tier runs — members fund this from the
  // 10% of their subscription, everyone else tops up. The free/cached tier is
  // always allowed. Guests keep the demo via the cost-protection gate.
  if (result.stage === 'options' && result.cached && req.body?.approveAcu !== true) {
    // Served from the cache — no ACU is ever charged for a cached answer.
    // EXCEPTION: `approveAcu === true` means the user is completing an ACU
    // approval they were prompted for — and that prompt only ever appears for a
    // NON-cached (fresh) result. The first (approval-required) call already ran
    // plan() and cached its output, so this second call now finds it "cached".
    // Treating that as free lost every charge behind an approval. So a cache hit
    // that arrives WITH an approval is the round-trip artifact — fall through and
    // charge it. A genuine popular-cache hit never carries approveAcu (no prompt
    // was shown), so it stays free — EXCEPT active members, who pay a small
    // cache-access fee so their ACU keeps reflecting usage (see cachedSearchAcu).
    // NO FREE AI: a cached AI answer is metered too. Everyone (except staff/all-
    // access) pays the nominal cached fee, gated by balance — no free cached search.
    if (!user.allAccess) {
      // The member cache-access fee (cachedSearchAcu) keeps a member's ACU
      // reflecting usage; the flat AI_ACTION_ACU.cached is the "no free AI" floor
      // for everyone else. Charge the greater of the two so an active member pays
      // their proper member fee (was undercharged the flat floor) and non-members
      // still pay the floor.
      const cacheFee = Math.max(AI_ACTION_ACU.cached, cachedSearchAcu(user));
      const s = spendAcu(user.id, cacheFee, 'search:cached');
      if (!s.ok) {
        return res.json({
          stage: 'topup-required', reason: 'insufficient-acu', tierName: 'Cached search',
          acuNeeded: cacheFee, balance: typeof s.balance === 'number' ? s.balance : user.acuBalance,
          isMember: membershipCurrent(user.membership),
          message: `A cached search costs ${cacheFee} ACU. Your balance is ${typeof s.balance === 'number' ? s.balance : user.acuBalance} ACU — top up to continue.`,
        });
      }
      result.acuCharged = cacheFee; result.acuBalance = s.balance; result.cachedFee = true;
    }
  } else if (result.stage === 'options' && user && !user.allAccess) {
    const reqTier = SEARCH_TIERS[searchTier] || SEARCH_TIERS.smart;
    // MEMBERS pay the AT-COST rate (their subscription is the margin); NON-MEMBERS
    // (top-up only) pay the full 3–10× commercial rate.
    const isMember = membershipCurrent(user.membership);
    const cost = (isMember && reqTier.acuMember ? reqTier.acuMember : reqTier.acu) || 0;
    // Revenue Engine (spec §9): abuse detection forfeits the active search
    // deposit — deposits are refundable, EXCEPT when the abuse throttle trips.
    if (result.gate?.reason === 'abuse-throttle') {
      const forfeited = forfeitSearchDeposit(user.id, 'abuse-throttle');
      if (forfeited) {
        result.gate.requirement = {
          ...(result.gate.requirement || {}),
          depositForfeited: { depositId: forfeited.id, amountGBP: forfeited.amountGBP },
          message: `${result.gate.requirement?.message || ''} Your £${forfeited.amountGBP} search deposit was forfeited because abuse was detected.`.trim(),
        };
      }
    }
    // Tier 4 Concierge requires a real commitment (deposit / subscription /
    // premium plan) before AI + human-expert time runs — never ACU alone.
    if (searchTier === 'concierge' && result.gate?.reason === 'concierge-requires-commitment') {
      return res.json({
        stage: 'concierge-requires-commitment',
        tierName: reqTier.name,
        requirement: result.gate.requirement,
        depositTierGBP: 20,
        message: result.gate.requirement?.message,
      });
    }
    // ACU PRE-APPROVAL: the user must approve the charge BEFORE the paid work
    // counts. No approval = no AI cost — we return the quote, not the results.
    if (cost > 0 && req.body?.approveAcu !== true) {
      return res.json({
        stage: 'acu-approval-required',
        tierName: reqTier.name,
        acuNeeded: cost,
        balance: user.acuBalance,
        why: `This ${reqTier.name} requires ${cost} ACU because we will compare live prices across suppliers, routes and dates${searchTier !== 'smart' ? ', run risk/visa agents and deep price levers' : ''}.`,
        approveWith: { approveAcu: true },
      });
    }
    if (cost > 0) {
      const spend = spendAcu(user.id, cost, `search:${reqTier.name}`);
      if (!spend.ok) {
        return res.json({
          stage: 'topup-required',
          reason: 'insufficient-acu',
          tierName: reqTier.name,
          acuNeeded: cost,
          balance: typeof spend.balance === 'number' ? spend.balance : user.acuBalance,
          isMember: membershipCurrent(user.membership),
          message: `${reqTier.name} costs ${cost} ACU. Your balance is ${typeof spend.balance === 'number' ? spend.balance : user.acuBalance} ACU. Top up to continue, or run a free cached search.`,
        });
      }
      result.acuCharged = cost;
      result.acuBalance = spend.balance;
      // AI Cost Estimator: every funded (non-cached) search books its cost
      // into the ai_request_costs ledger, attributed to the paying user.
      recordAiRequestCost({
        provider: 'anthropic', model: 'model-router',
        agentName: `search:${searchTier}`,
        estimatedTokens: cost * 120,
        estimatedCostUSD: reqTier.aiCostUSD,
        actualCostUSD: 0, // deterministic local engine — no external spend
        mode: 'local-fallback',
        userId: user.id,
        searchId: result.intent?.destination?.code ? `${searchTier}:${result.intent.destination.code}` : null,
      });
    }
  }

  // Behavioural learning: log the search so the Journey Dashboard + ML agents
  // learn from what this user actually looks for (guests included).
  const i = result.intent;
  recordBehaviour(user?.id, {
    event: result.stage === 'options' ? 'plan' : 'search',
    destination: i?.destination?.code || null,
    payload: {
      tier: searchTier,
      party: i?.travellers?.total,
      nights: i?.nights,
      month: i?.month,
      components: i?.components,
      query: typeof text === 'string' ? text.slice(0, 140) : undefined,
    },
  });
  // Clearly-LABELLED sponsored deals for the searched destination (a marked
  // strip only — never mixed into or reordering the ranked package options).
  if (result.stage === 'options' && result.intent?.destination?.city) {
    result.sponsored = sponsoredPlacementsFor('recommended deals', result.intent.destination.city);
  }
  res.json(result);
}));

// ---- Behavioural learning + personalised Journey Dashboard ----------------
// Lightweight client telemetry: destination views, dwell, chip taps, etc.
app.post('/api/track', safe((req, res) => {
  const { event, destination, payload } = req.body || {};
  if (!event) return res.status(400).json({ error: 'event-required' });
  const user = currentUser(req);
  recordBehaviour(user?.id, { event, destination, payload });
  res.json({ ok: true });
}));

// The personalised Journey Dashboard that powers the hero panel — driven by the
// user's learned behaviour, not a hard-coded example.
app.get('/api/journey', safe(async (req, res) => {
  const context = detectContext(req, { country: req.query.country, currencyCountry: req.query.country });
  const user = currentUser(req);
  const dash = journeyDashboard(user?.id, context);
  await enrichJourneyLive(dash, context.currency.code);
  res.json(dash);
}));

// The learned profile + ML agent tracks (insight / debugging view).
app.get('/api/learning/profile', safe((req, res) => {
  const user = currentUser(req);
  res.json({ profile: learnProfile(user?.id) });
}));

// ---- Booking data architecture: requirements + validation -----------------
// After the AI finds options and the traveller proceeds, the OS collects and
// validates the data needed to actually book (traveller profile, per-passenger
// PNR data, documents, entry rules, payment).
app.get('/api/booking/schema', safe((req, res) => {
  res.json(bookingSchema());
}));
app.post('/api/booking/requirements', safe((req, res) => {
  const { components, destination, nationality, passengers, holidayType, international } = req.body || {};
  if (components != null && !Array.isArray(components)) return res.status(400).json({ error: 'components-must-be-array' });
  // DoS guard: a real booking has a handful of components — cap the array so an
  // attacker can't submit hundreds of thousands of elements to burn CPU/heap.
  if (Array.isArray(components) && components.length > 50) return res.status(400).json({ error: 'too-many-components', max: 50 });
  res.json(bookingRequirements({ components: components || [], destination, nationality, passengers, holidayType, international: international !== false }));
}));
app.post('/api/booking/validate', safe((req, res) => {
  const { travellers, travelDate, nationality, destination, fraudSignals, international } = req.body || {};
  if (travellers != null && !Array.isArray(travellers)) return res.status(400).json({ error: 'travellers-must-be-array' });
  if (Array.isArray(travellers) && travellers.length > 50) return res.status(400).json({ error: 'too-many-travellers', max: 50 });
  const validation = validateBooking({ travellers: travellers || [], travelDate, nationality, destination, international: international !== false });
  res.json({ ...validation, risk: bookingRiskScore(fraudSignals || {}) });
}));

// ---- Quote: persist a chosen option + AI Smart Instalment plan -------------
// The AI selects the plan from departure date + risk profile (spec: AI Smart
// Instalment Payment Engine). Manual months/deposit overrides are ignored —
// the customer may always pay MORE, earlier, without penalty.
function smartPlanForRequest(req, option, intent) {
  const currency = { code: option.pricing.currency, symbol: option.pricing.symbol, rateFromUSD: option.pricing.local.total / (option.pricing.lines?.totalUSD || option.pricing.local.total) };
  const user = currentUser(req);
  const departISO = intent?.dates?.checkIn;
  const totalGbp = option.pricing.currency === 'GBP' ? option.pricing.local.total : (option.pricing.lines?.totalUSD || 0) * 0.79;
  const risk = assessInstalmentRisk({
    user,
    history: userPaymentHistory(user?.id),
    totalGbp,
    daysToDeparture: departISO ? (daysUntil(departISO, new Date().toISOString().slice(0, 10)) ?? 0) : 0,
    productTypes: (option.components || []).map((c) => c.type),
  });
  const cashTotal = option.pricing.local.total;
  const todayISO = new Date().toISOString().slice(0, 10);
  const buildPlan = (totalLocal) => (departISO
    ? buildSmartInstalmentPlan({ totalLocal, currency, departISO, todayISO, risk })
    // No departure date / past date → fall back to the legacy 3-month split so a
    // quote is never blocked; real bookings always carry a checkIn.
    : instalmentPlan({ totalLocal, currency, months: 3, depositPct: 0.2, checkIn: departISO }));
  // Build once on the CASH total to learn whether this booking actually gets an
  // instalment schedule (drives whether the price-lock margin applies at all).
  let result = buildPlan(cashTotal);
  // INSTANT-PAYMENT-ONLY FARES: some live fares (often the cheapest) must be paid
  // in full at booking — the airline won't hold them. Instalments would create a
  // PNR that can never be paid later (the customer pays to £0 but no ticket ever
  // issues). Business policy: require pay-in-full for these — never front 3JN cash
  // or hold. Force a full-payment plan so the deposit IS the whole fare and the
  // ticket issues instantly, no hold path.
  if (result && optionRequiresInstantPayment(option)) {
    // FLIGHT-SECURED SPLIT (flagged): if the hotel/other components are holdable,
    // pay the flight now (its proportional, fare-covering share) and spread the
    // rest. Falls back to pay-in-full when disabled, not splittable (last-minute
    // band, flight-only trip), or the risk engine declined instalments.
    const split = splitPayEnabled()
      ? buildFlightSecuredSplit({ totalLocal: cashTotal, flightLocal: flightLocalShare(option, cashTotal), currency, departISO, todayISO, risk })
      : null;
    result = split || {
      ...result,
      plan: 'Pay in full — this fare is not held by the airline',
      depositPct: 1,
      deposit: cashTotal,
      months: 0,
      schedule: [],
      finalDue: null,
      instantOnly: true,
    };
  }
  // INSTALMENT UPLIFT — applies ONLY to a real instalment plan, never the pay-now
  // cash price (competitive headline) or a pay-in-full / instant fare:
  //  • Lock margin (Guaranteed Holiday Lock): funds the months-long price guarantee.
  //  • Pay-monthly service fee: covers the N separate card charges an instalment
  //    plan incurs (a pay-in-full booking is one charge; a 4-part plan is four).
  // Both are computed from the same cash base (no compounding) and the plan is
  // REBUILT on the locked total so the deposit + instalments the customer sees ARE
  // the locked, all-in price.
  // The pay-monthly uplift (lock margin + service fee) applies to a standard
  // instalment plan only — NEVER a flight-secured split (the flight is paid now
  // and ticketed; the short hotel tail carries no uplift), or the uplift rebuild
  // would clobber the split schedule.
  const hasInstalments = !!(result && !result.instantOnly && !result.split && result.depositPct < 1 && Array.isArray(result.schedule) && result.schedule.length > 0);
  const p = instalmentPricing(cashTotal);
  if (result && hasInstalments && p.uplift > 0) {
    result = buildPlan(p.lockedTotal) || result;
    result.lockMargin = { pct: p.lockPct, cashTotal: p.cash, margin: p.lockMargin, lockedTotal: p.lockedTotal, applies: true };
    result.instalmentFee = { pct: p.feePct, cashTotal: p.cash, fee: p.processingFee, applies: p.processingFee > 0 };
    result.payMonthlyUplift = { cashTotal: p.cash, uplift: p.uplift, lockedTotal: p.lockedTotal };
  } else if (result) {
    // No uplift (both 0%, pay-in-full, or instant fare).
    result.lockMargin = { pct: lockMarginPct(), cashTotal, margin: 0, lockedTotal: cashTotal, applies: false };
    result.instalmentFee = { pct: instalmentFeeRate(), cashTotal, fee: 0, applies: false };
  }
  return result;
}
// True when the option carries a LIVE flight the airline won't hold (must be paid
// in full at booking). Drives the pay-in-full gate above and the hold guard below.
function optionRequiresInstantPayment(option) {
  return (option?.components || []).some((c) => c.type === 'flight' && c.live && c.details?.requiresInstantPayment === true);
}
// The flight's proportional share of the ALL-IN local total (allocated by real
// supplier cost). Because the total carries commission ON TOP of cost, the
// flight's share is always ≥ the airline's actual fare — so paying it as the
// deposit always covers what 3JN pays the airline (3JN never fronts cash).
function flightLocalShare(option, totalLocal) {
  const comps = option?.components || [];
  const componentsUSD = comps.reduce((s, c) => s + (Number(c.priceUSD) || 0), 0);
  const flightUSD = comps.filter((c) => c.type === 'flight').reduce((s, c) => s + (Number(c.priceUSD) || 0), 0);
  if (!(componentsUSD > 0) || !(flightUSD > 0)) return 0;
  return Math.round(totalLocal * (flightUSD / componentsUSD) * 100) / 100;
}
// AUTHORITATIVE instant-payment stamp. Duffel SEARCH offers frequently OMIT
// payment_requirements, so the flag set in normalizeDuffelOffer can be missing —
// which let an un-holdable fare reach the instalment hold path (a PNR that can
// never be paid later). The single-offer GET (validateDuffelOffer) DOES carry it,
// so we re-fetch each live flight offer once and stamp the fare before the plan is
// derived. Idempotent + cheap: skipped when the flag is already set (so a re-quote
// on a bag change doesn't re-hit Duffel) and when Duffel isn't configured.
async function stampInstantPaymentFares(option) {
  for (const c of (option?.components || [])) {
    if (c.type === 'flight' && c.live && c.details?.offerId && c.details.requiresInstantPayment !== true) {
      try { const chk = await validateDuffelOffer(c.details.offerId); if (chk?.requiresInstantPayment) c.details.requiresInstantPayment = true; }
      catch { /* leave as-is; the hold-time safety net in autoTicketFlight still guards */ }
    }
  }
}
// A well-formed option must carry a pricing block with a positive local total and
// a components array — otherwise the pricing/quote/booking engines dereference
// undefined and 500. Guard at the edge so malformed input is a clean 400 and
// never persists a garbage booking.
function isValidOption(o) {
  return !!(o && typeof o === 'object' && !Array.isArray(o)
    && o.pricing && typeof o.pricing === 'object'
    && o.pricing.local && Number(o.pricing.local.total) > 0
    && Array.isArray(o.components));
}
// Re-fetch the live offer's real bag prices from Duffel (never trust the client)
// and compute the authoritative surcharge for the customer's selected bags. The
// math lives in ./baggage.js so it is unit-testable without Duffel.
async function baggageSurcharge(offerId, services, currency) {
  if (!offerId || !Array.isArray(services) || !services.length) return null;
  const bags = await getDuffelOfferBaggage(offerId).catch(() => []);
  return computeBaggageSurcharge(bags, services, currency?.rateFromUSD || 0.79);
}
// Cheap, FREE intent parse — NOT an AI search (no supplier calls, no generation,
// no ACU). It only extracts the structured fields from the free-text sentence so
// the UI can mirror them into the Precise-search boxes before a (metered) search,
// letting the user see the interpretation and complete any missing part.
app.post('/api/parse', safe((req, res) => {
  const { text } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return res.json({ structured: null });
  const context = detectContext(req, { country: req.body?.country });
  const intent = parseIntent(text.slice(0, 600), context);
  res.json({
    structured: {
      destination: intent.destination?.city || null,
      origin: intent.originCity || null,
      checkIn: intent.dates?.checkIn || null,
      nights: intent.nights || null,
      adults: intent.travellers?.adults || null,
      children: (intent.travellers?.children ?? null),
      childAges: Array.isArray(intent.travellers?.childAges) ? intent.travellers.childAges : [],
      minStars: intent.minStars || null,
      components: Array.isArray(intent.components) ? intent.components : [],
    },
  });
}));
app.post('/api/quote', safe(async (req, res) => {
  const { option, intent, baggage } = req.body || {};
  if (!isValidOption(option)) return res.status(400).json({ error: 'invalid-option', message: 'A valid priced option (pricing.local.total + components[]) is required.' });
  // In-checkout baggage: recompute the total live so the deposit/instalments/full
  // amounts already reflect the chosen bags.
  if (baggage?.offerId && Array.isArray(baggage.services) && baggage.services.length) {
    const ctx = detectContext(req, {});
    const bag = await baggageSurcharge(baggage.offerId, baggage.services, ctx.currency);
    if (bag) { applyBaggageToOption(option, bag); }
  }
  // Stamp any pay-in-full-only fare NOW so the quote (and the checkout banner)
  // already reflect it; the flag rides on the returned option, so a later re-quote
  // on a bag change won't re-hit Duffel.
  await stampInstantPaymentFares(option);
  const instalment = smartPlanForRequest(req, option, intent);
  const quote = saveQuote({ option, intent, instalment, userId: currentUser(req)?.id || null });
  recordBehaviour(currentUser(req)?.id, {
    event: 'quote',
    destination: intent?.destination?.code || null,
    payload: { nights: intent?.nights, party: intent?.travellers?.total, month: intent?.month, components: intent?.components },
  });
  res.json({ quote });
}));

// ---- AI Smart Instalments: public plan preview + admin enforcement ---------
// Preview: which plan does a departure date get, with the caller's own risk
// profile applied? Powers the "how would I pay?" view before any quote.
app.get('/api/instalments/preview', safe((req, res) => {
  const departISO = String(req.query.depart || '');
  const total = Number(req.query.total) || 1000;
  const user = currentUser(req);
  const risk = assessInstalmentRisk({ user, history: userPaymentHistory(user?.id), totalGbp: total, daysToDeparture: daysUntil(departISO, new Date().toISOString().slice(0, 10)) ?? 0 });
  const plan = buildSmartInstalmentPlan({ totalLocal: total, currency: { code: 'GBP', symbol: '£' }, departISO, risk });
  if (!plan) return res.status(400).json({ error: 'bad-departure-date', message: 'Pass ?depart=YYYY-MM-DD (a future date) and optional ?total=.' });
  res.json({ plan, tiers: INSTALMENT_TIERS.map((t) => ({ band: t.maxDays === Infinity ? `${t.minDays}+ days` : `${t.minDays}–${t.maxDays} days`, name: t.name, depositPct: t.depositPct, instalments: t.schedule.length })), graceHours: INSTALMENT_GRACE_HOURS });
}));
// Run the dunning sweep AND email the customer-facing actions. store.js does the
// state changes + in-OS notifications; the EMAIL fan-out lives here (store.js has
// no mailer). Emails are AWAITED so they complete before a serverless freeze.
// The latest travel date on a booking (return leg / checkout / last service) —
// used to know when a trip has actually COMPLETED so a review invite is honest.
function bookingEndISO(b) {
  const dates = [];
  for (const c of (b?.option?.components || [])) {
    const d = c.details || {};
    for (const v of [d.inbound?.date, d.outbound?.date, d.checkOut, d.date]) if (v) dates.push(v);
  }
  if (b?.option?.dates?.checkOut) dates.push(b.option.dates.checkOut);
  if (b?.instalment?.departISO) dates.push(b.instalment.departISO);
  const valid = dates.filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x)));
  return valid.length ? valid.sort().pop() : null; // latest = trip end
}
// TRUSTPILOT review invites: once a REAL trip has completed (travel date passed,
// not cancelled), email the customer a one-time invitation to review. Gated on
// TRUSTPILOT_DOMAIN — with no Trustpilot configured, nothing is ever sent. The
// `reviewInviteSent` flag is persisted per booking so it fires exactly once.
async function sendReviewInvites(today) {
  // If the Trustpilot AFS is configured, Trustpilot already sends a VERIFIED invite
  // off the confirmation BCC — don't also send our own (no double emails).
  if (trustpilotAfsEmail()) return { invited: 0, viaAfs: true };
  const tp = trustpilotConfig();
  if (!tp || !tp.evaluateUrl || !isMailerEnabled()) return { invited: 0 };
  const todayISO = today || new Date().toISOString().slice(0, 10);
  let invited = 0;
  for (const b of allBookings()) {
    if (!b || b.reviewInviteSent) continue;
    if (String(b.status || '').startsWith('cancelled')) continue;
    const endISO = bookingEndISO(b);
    if (!endISO || endISO > todayISO) continue; // trip not finished yet
    const to = b.leadTraveller?.email || b.lead?.email || (b.userId ? getUser(b.userId)?.email : null);
    if (!to || /@guest\.3jn$/.test(to)) continue;
    b.reviewInviteSent = new Date().toISOString();
    const name = b.leadTraveller?.fullName || b.lead?.fullName || 'there';
    try {
      await sendMail({
        to, subject: 'How was your trip? A quick review helps other travellers',
        text: `Hi ${name},\n\nWe hope you had a wonderful trip. An honest review helps other travellers book with confidence — it takes about 30 seconds:\n${tp.evaluateUrl}\n\nThank you for travelling with 3JN.`,
        html: `<p>Hi ${htmlEsc(name)},</p><p>We hope you had a wonderful trip. An honest review helps other travellers book with confidence — it takes about 30 seconds.</p><p><a href="${tp.evaluateUrl}" style="display:inline-block;background:#00b67a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">★ Review 3JN on Trustpilot</a></p><p style="color:#6b7799;font-size:12px">Thank you for travelling with 3JN.</p>`,
      });
      invited++;
    } catch { /* best-effort */ }
    // Persist the one-time flag NOW (the cron is a GET → no request-level flush).
    if (IS_SERVERLESS && isEnabled()) { try { await saveMerge({ [`bookings/${b.id}`]: b }); } catch { /* retry next run */ } }
  }
  return { invited };
}
// Re-price every watched Save & Search pot from the live scan engine and let the
// store record movement + notify when savings cover the fare. Pure local compute.
function sweepPotWatches() {
  const pots = potsWithWatches();
  let refreshed = 0, affordable = 0;
  for (const pot of pots) {
    try {
      const w = pot.watch;
      const fare = scanPotFareUSD({ origin: w.origin, destination: w.destination, departISO: w.departISO, returnISO: w.returnISO, pax: w.pax });
      if (fare > 0) { const r = recordPotFare(pot.id, fare); refreshed++; if (r.notified === 'affordable') affordable++; }
    } catch { /* one bad route never breaks the sweep */ }
  }
  return { watched: pots.length, refreshed, affordable };
}
async function runInstalmentEnforcement(today) {
  const results = enforceInstalments(today);
  for (const a of results.actions || []) {
    try {
      const booking = getBooking(a.bookingId);
      if (!booking) continue;
      const to = booking.leadTraveller?.email || booking.lead?.email || (booking.userId ? getUser(booking.userId)?.email : null);
      if (!to || /@guest\.3jn$/.test(to)) continue;
      const sym = booking.instalment?.symbol || booking.option?.pricing?.symbol || '£';
      const ref = booking.id;
      const amt = (v) => `${sym}${Number(v || 0).toFixed(2)}`;
      if (a.action === 'reminder' && a.daysAway === 3) {
        await sendMail({ to, subject: `Reminder — your 3JN instalment is due in 3 days`, text: `Your instalment of ${amt(a.amount)} is due on ${a.due} (3 days from now). Pay any time from your 3JN Console — early payment is always free. Booking ref ${ref}.`, html: `<p>Your instalment of <strong>${amt(a.amount)}</strong> is due on <strong>${a.due}</strong> — 3 days from now.</p><p>Pay any time from your 3JN Console; early payment is always free.</p><p style="color:#6b7799;font-size:12px">Booking ref ${ref}</p>` });
      } else if (a.action === 'cutoff-warning') {
        await sendMail({ to, subject: `Action needed — pay in 3 days or your booking is cancelled`, text: `Your balance of ${amt(a.owed)} must clear at least ${FINAL_PAYMENT_DAYS} days before departure (${a.departISO}). If it isn't paid within 3 days your booking will be cancelled and, inside the ${FINAL_PAYMENT_DAYS}-day pre-departure window, no refund is due. Pay now from your 3JN Console. Booking ref ${ref}.`, html: `<p><strong>Please pay within 3 days to keep your booking.</strong></p><p>Your balance of <strong>${amt(a.owed)}</strong> must clear at least ${FINAL_PAYMENT_DAYS} days before departure (${a.departISO}). If it isn't paid in time your booking will be cancelled and, inside the ${FINAL_PAYMENT_DAYS}-day pre-departure window, <strong>no refund is due</strong>.</p><p>Pay now from your 3JN Console.</p><p style="color:#6b7799;font-size:12px">Booking ref ${ref}</p>` });
      } else if (a.action === 'cancelled-departure-cutoff') {
        await sendMail({ to, subject: `Your 3JN booking has been cancelled`, text: `The balance wasn't paid at least ${FINAL_PAYMENT_DAYS} days before departure, so your booking (${ref}) was cancelled per the plan terms. As this is inside the ${FINAL_PAYMENT_DAYS}-day pre-departure window, no refund is due. Questions? info@3jntravel.com`, html: `<p>Your booking <strong>${ref}</strong> has been cancelled — the balance wasn't paid at least ${FINAL_PAYMENT_DAYS} days before departure.</p><p>As this is inside the ${FINAL_PAYMENT_DAYS}-day pre-departure window, no refund is due, per the plan terms you agreed at booking.</p><p>Questions? info@3jntravel.com</p>` });
      } else if (a.action === 'auto-cancelled') {
        await sendMail({ to, subject: `Your 3JN booking has been cancelled`, text: `An instalment was missed and the grace period passed, so your booking (${ref}) was cancelled. The deposit is non-refundable${a.refundableBalance > 0 ? `; ${amt(a.refundableBalance)} is being refunded per supplier policy` : ''}. Questions? info@3jntravel.com`, html: `<p>Your booking <strong>${ref}</strong> has been cancelled — an instalment was missed and the grace period passed.</p><p>The deposit is non-refundable${a.refundableBalance > 0 ? `; ${amt(a.refundableBalance)} is being refunded per supplier policy` : ''}.</p><p>Questions? info@3jntravel.com</p>` });
      }
    } catch { /* email is best-effort — never break the sweep */ }
  }
  try { const r = await sendReviewInvites(today); results.reviewInvites = r.invited; } catch { /* invites are best-effort */ }
  // Securing-deadline sweep — escalate price-locked flights before they die
  // silently (Rule 4). Best-effort; never breaks the instalment sweep.
  try { results.securing = secureDeadlineSweep(today); } catch { /* best-effort */ }
  // Save & Search price monitoring — re-price every watched pot and alert the
  // customer the first time their savings cover the live fare. Best-effort.
  try { results.potWatches = sweepPotWatches(); } catch { /* best-effort */ }
  return results;
}
// Enforcement sweep: reminders (14/7/3/1/0 days), the 3-day cancellation warning,
// the 7-day pre-departure cutoff (cancel + no refund), autopay charges, grace
// warnings + auto-cancel. Run by the admin, or the daily Vercel cron below.
app.post('/api/admin/instalments/enforce', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(await runInstalmentEnforcement(req.body?.today));
}));
// Daily scheduler target (Vercel cron → GET). Protected by CRON_SECRET when set
// (Vercel sends it as a Bearer token); open only when no secret is configured.
app.get('/api/cron/instalments', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  // Fail CLOSED — a cron endpoint must never be publicly triggerable (newsletter
  // blasts, enforcement runs). CRON_SECRET is a hard go-live item; Vercel sends
  // it automatically on scheduled runs when the env var is set.
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  const results = await runInstalmentEnforcement();
  res.json({ ok: true, checked: results.checked, reminders: results.reminders, warned: results.warned, defaulted: results.defaulted, securing: results.securing, potWatches: results.potWatches });
}));
// Periodic host iCal sync — refresh every subscribed listing's calendar from its
// source URL (SSRF-safe fetch). Protected by CRON_SECRET, same as the others.
app.get('/api/cron/ical-sync', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  const r = await refreshDueIcalSubscriptions({ staleHours: Number(req.query.staleHours) || 6 });
  res.json(r);
}));
// Weekly feature newsletter to every registered user (Vercel cron → GET, weekly).
// Protected by CRON_SECRET when set. Idempotent: each user carries a
// lastNewsletterAt, so a retry (or the admin trigger firing the same day) never
// double-sends within the cadence window.
app.get('/api/cron/newsletter', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  // Fail CLOSED — a cron endpoint must never be publicly triggerable (newsletter
  // blasts, enforcement runs). CRON_SECRET is a hard go-live item; Vercel sends
  // it automatically on scheduled runs when the env var is set.
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  const base = `${req.protocol}://${req.get('host')}`;
  res.json(await runFeatureNewsletter({ base }));
}));
// Airalo eSIM catalogue sync (Vercel cron → GET, hourly). Airalo require partners
// to pull GET /v2/packages at least once per hour so the local catalogue stays in
// step with their live inventory/pricing. Protected by CRON_SECRET when set. On
// success we cache the packages in-process; airaloPickPackage prefers this cache
// (and falls back to a live per-country call if the cache is cold/stale).
app.get('/api/cron/airalo-sync', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  // Fail CLOSED — a cron endpoint must never be publicly triggerable (newsletter
  // blasts, enforcement runs). CRON_SECRET is a hard go-live item; Vercel sends
  // it automatically on scheduled runs when the env var is set.
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  try {
    const out = await syncAiraloPackages();
    res.json(out);
  } catch (e) {
    res.status(502).json({ ok: false, error: 'airalo-sync-failed', message: String(e?.message || e) });
  }
}));
// Scheduled safety sweep: cancel every auto-booked visa hotel whose free-cancel
// deadline is near, so a forgotten booking never bills 3JN. Runs from Vercel Cron
// (CRON_SECRET-protected). The refundable room deposit means the customer carries
// any residual, but this keeps bookings from ever reaching a charge in the first
// place.
// Cancel a visa hotel booking AND settle its Stripe deposit hold: no cancel
// charge → RELEASE the hold (customer's funds freed); a charge → CAPTURE the hold
// (the deposit covers the room, so 3JN is never out of pocket). Used by the cron
// sweep and both admin actions.
async function cancelVisaHotelAndSettle(id, hotelbedsRef) {
  const cancel = await cancelHotelbedsBooking(hotelbedsRef).catch(() => ({ ok: false }));
  if (!cancel?.ok) return { ok: false, error: cancel?.error || 'cancel-failed' };
  const charge = Number(cancel.cancellationCharge) || 0;
  const chargeCurrency = String(cancel.currency || 'EUR').toUpperCase();
  const rec = getVisaReservation(id);
  let capturedGbp = 0;
  if (rec?.depositPaymentIntent && stripeEnabled()) {
    if (charge > 0) {
      // CAPTURE ONLY THE ACTUAL CHARGE, never the whole hold. The deposit was
      // authorised in GBP to COVER the room; the supplier's cancellation charge
      // comes back in the hotel's currency, so convert it to GBP first and cap it
      // at the hold. Over-capturing the full deposit when the real charge is a
      // fraction of it would overcharge the customer.
      const authorizedGbp = Number(rec.roomDepositGbp) || 0;
      let chargeGbp = null;
      if (chargeCurrency === 'GBP') chargeGbp = charge;
      else {
        const rate = await fxRate(chargeCurrency, 'GBP').catch(() => null);
        if (typeof rate === 'number' && rate > 0) chargeGbp = charge * rate;
      }
      if (chargeGbp != null) {
        const captureGbp = Math.min(authorizedGbp || chargeGbp, chargeGbp);
        // Partial capture: Stripe captures amount_to_capture and AUTOMATICALLY
        // releases the uncaptured remainder of the hold back to the customer — no
        // separate release call needed (the PI is 'succeeded' after this).
        const cap = await captureAuthorization({ paymentIntentId: rec.depositPaymentIntent, amountMinor: Math.round(captureGbp * 100) }).catch(() => ({ ok: false }));
        capturedGbp = cap?.ok ? Math.round(captureGbp * 100) / 100 : 0;
      } else {
        // FX unavailable — we can't size the capture safely. Capture the full hold
        // (3JN is never out of pocket) and raise an ops ticket to reconcile and
        // refund the customer the difference between the hold and the real charge.
        const cap = await captureAuthorization({ paymentIntentId: rec.depositPaymentIntent }).catch(() => ({ ok: false }));
        capturedGbp = cap?.ok ? authorizedGbp : 0;
        try { createSupportTicket({ userId: rec.userId, intent: 'ops-refund', message: `Visa room deposit for reservation ${rec.id}: cancellation charge ${charge} ${chargeCurrency} could not be converted to GBP, so the full £${authorizedGbp} hold was captured. Reconcile against the supplier charge and refund the customer the difference.`, reason: 'visa-deposit-fx-unavailable' }); } catch {}
      }
    } else {
      await releaseAuthorization({ paymentIntentId: rec.depositPaymentIntent }).catch(() => {});
    }
  }
  const marked = markVisaHotelCancelled(id, { cancellationRef: cancel.reference, charge });
  return { ok: true, charge, chargeCurrency, capturedGbp, reservation: marked.reservation };
}
app.get('/api/cron/visa-hotel-sweep', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  // Fail CLOSED: this sweep CANCELS real hotel bookings, so it must never be
  // publicly triggerable. Requires CRON_SECRET (Vercel auto-sends it on cron runs
  // when the env var is set — so setting CRON_SECRET is a hard go-live item).
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  // Clamp the buffer (max 3 days) so a caller can never force EARLY mass
  // cancellation of reservations before customers' embassy appointments.
  const bufferDays = Math.min(3, Math.max(0, Number(req.query.bufferDays) || 2));
  const due = visaHotelsToCancel(null, bufferDays);
  const results = [];
  for (const d of due) {
    const out = await cancelVisaHotelAndSettle(d.id, d.hotelbedsRef);
    results.push({ id: d.id, cancelled: !!out.ok });
  }
  res.json({ ok: true, due: due.length, cancelled: results.filter((r) => r.cancelled).length, results });
}));
// AUTO-RECOVERY cron: reconcile any visa reservation stuck at 'awaiting-payment'
// against its stored Checkout session. Catches the rare case where BOTH the
// webhook and the customer's return-reconcile missed — so at full-public scale a
// paid customer can never stay stuck. Fail-closed (CRON_SECRET); idempotent.
app.get('/api/cron/visa-reconcile', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  if (!stripeEnabled()) return res.json({ ok: true, checked: 0, issued: 0, note: 'Stripe not configured.' });
  const pending = visaReservationsAwaitingPayment();
  let issued = 0;
  for (const rec of pending) {
    const s = await retrieveCheckoutSession(rec.feeCheckoutSession).catch(() => ({ ok: false }));
    if (s.ok && s.paid && s.metadata?.reservationId === rec.id && Number(s.amountTotal) >= Math.round((rec.feeGbp || 0) * 100)) {
      const paid = markVisaReservationPaid(rec.id, { paymentRef: rec.feeCheckoutSession, paymentIntent: s.paymentIntent || null });
      if (paid.ok && !paid.already) { await fulfilVisaReservation(rec.id); issued += 1; }
    }
  }
  res.json({ ok: true, checked: pending.length, issued });
}));
// SELF-HEAL + ESCALATION cron: a paid visa reservation still 'processing' after a
// few hours means the automated hold never completed. First RETRY the hold on
// each (seed the applicant as passenger #1 if missing, then re-run fulfilment) —
// which fixes the exact empty-passenger bug automatically — then alert admins
// ONCE about any that remain, so a paid customer never waits silently again.
// Fail-closed (CRON_SECRET); idempotent (retry no-ops when already issued, alert
// stamps stuckAlertedAt).
app.get('/api/cron/visa-stuck-alert', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  const hours = Math.min(72, Math.max(1, Number(req.query.hours) || 4));
  const stuck = listStuckVisaReservations(hours);
  let recovered = 0;
  for (const rec of stuck) {
    try {
      ensureVisaPassengers(rec.id);
      await fulfilVisaReservation(rec.id);
      const after = getVisaReservation(rec.id);
      if (after && after.status !== 'processing') recovered += 1;
    } catch { /* leave it for the alert below */ }
  }
  const alerted = alertStuckVisaReservations(hours);
  res.json({ ok: true, checked: stuck.length, recovered, alerted });
}));
// FARE-RADAR cron: price each active fare watch from market data and alert the
// traveller when it hits their target (or drops materially). This is the finder
// model — we surface the best fare and earn on the onward booking, never by
// being the cheapest seller. Fail-closed on CRON_SECRET; needs market data
// (TRAVELPAYOUTS_TOKEN) and reports idle when it is absent.
app.get('/api/cron/fare-scan', safe(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  if (!marketDataEnabled()) return res.json({ ok: true, scanned: 0, alerted: 0, note: 'Market data not configured (set TRAVELPAYOUTS_TOKEN) — fare radar is idle.' });
  const watches = listActiveFareWatches().slice(0, Math.max(1, Math.min(500, Number(req.query.max) || 200)));
  const base = `https://${req.get('host')}`;
  let scanned = 0, alerted = 0;
  for (const w of watches) {
    try {
      if (!w.originCode || !w.destinationCode) continue;
      const origin = { airport: w.originCode };
      const dest = { code: w.destinationCode };
      let bestGbp = null, marketLink = null;
      if (w.flexStart && w.flexEnd && !w.departDate) {
        const win = await cheapestDepartureInWindow({ nights: w.nights, oneWay: w.oneWay }, dest, origin, { start: w.flexStart, end: w.flexEnd });
        if (win) bestGbp = win.min;
      } else if (w.departDate) {
        const intent = { dates: { checkIn: w.departDate, checkOut: w.oneWay ? null : w.returnDate }, oneWay: w.oneWay, nights: w.nights };
        const fares = await fetchMarketFares(intent, dest, origin);
        if (fares && fares.length) { bestGbp = fares[0].priceGbp; marketLink = fares[0].link || null; }
      }
      scanned += 1;
      const decision = evaluateFareWatch(w, bestGbp);
      if (decision.alert) {
        // Earn the referral when a marker is configured and we have a real fare
        // link; otherwise send them into our own planner. Honest either way.
        const aff = affiliateFlightLink(marketLink);
        const q = `${w.origin} to ${w.destination}${w.departDate ? ' on ' + w.departDate : ''} for ${w.travellers}`;
        const link = aff || `${base}/app?q=${encodeURIComponent(q)}`;
        const u = getUser(w.userId);
        commsEmit('deals.fare_alert', {
          userId: w.userId, recipient: u?.email || null, phone: u?.phone || null,
          vars: {
            route: `${w.origin} → ${w.destination}`,
            price: `£${Number(bestGbp).toFixed(0)}`,
            note: `${w.targetGbp ? `at or below your £${w.targetGbp} target` : 'a price drop'} — book now: ${link}`,
          },
        });
        recordFareWatchCheck(w.id, { bestGbp, alerted: true });
        alerted += 1;
      } else {
        recordFareWatchCheck(w.id, { bestGbp, alerted: false });
      }
    } catch { /* skip this watch; next scan retries */ }
  }
  res.json({ ok: true, scanned, alerted });
}));
// Consumer: create / list / delete a fare watch (price alert).
app.post('/api/fare-watches', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const b = req.body || {};
  const o = b.origin ? resolveOrigin(String(b.origin)) : null;
  const d = b.destination ? (resolveDestination(String(b.destination)) || resolveOrigin(String(b.destination))) : null;
  const out = createFareWatch(user.id, {
    origin: o?.city || String(b.origin || ''), originCode: o?.airport || null,
    destination: d?.city || String(b.destination || ''), destinationCode: d?.code || d?.airport || null,
    departDate: b.departDate, returnDate: b.returnDate, flexStart: b.flexStart, flexEnd: b.flexEnd,
    nights: b.nights, travellers: b.travellers, oneWay: b.oneWay, targetGbp: b.targetGbp,
  });
  if (!out.ok) return res.status(400).json(out);
  res.json(out);
}));
app.get('/api/fare-watches', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ watches: listFareWatchesForUser(user.id), marketData: marketDataEnabled() });
}));
app.delete('/api/fare-watches/:id', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(deleteFareWatch(user.id, req.params.id));
}));

// ---- Trend Intelligence (embedded) ------------------------------------------
// Keyless detect → score → Growth Brief, wired onto 3JN's OWN first-party demand
// (the behaviour stream), scored by the deterministic engine in trends.js (§5),
// persisted + versioned by the store (§6/§16). No new API keys. The scan is a
// cron; ops review/approve the drafts; the SEO + marketing agents read the one
// EFFECTIVE approved brief for a scope (see getEffectiveGrowthBrief usage below).

// Translate a demand signal + the resolved destination into the §5.4 opportunity
// components and the §5.5 confidence inputs. Pure/deterministic so the numbers
// are testable. The destination's catalogue status is our proxy for platform
// fit + owned-surface readiness: a curated city runs the whole pipeline
// (suppliers → pricing → visa), a synthesised one with a real airport is usable
// but thinner, an approximate placeholder blocks live activation (readiness 0).
function trendComponentsFor(signal, gate, dest) {
  const clamp01 = (n) => Math.max(0, Math.min(100, Math.round(n)));
  const z = Number(gate.z) || 0;
  const lift = Number(gate.lift) || 0;
  const families = Array.isArray(signal.families) ? signal.families : [];
  const hasConversion = families.some((f) => /conversion/.test(f));
  const totalObs = (Number(signal.current) || 0) + (signal.history || []).reduce((s, x) => s + (Number(x) || 0), 0);

  // Freshness bucket from the most recent observation.
  const ageH = signal.lastObservedAt ? (Date.now() - new Date(signal.lastObservedAt).getTime()) / 3600000 : 1e9;
  const freshness = ageH < 24 ? 92 : ageH < 72 ? 72 : ageH < 168 ? 52 : 30;

  // Destination quality → fit + readiness.
  const known = dest && !dest.synthetic;
  const usable = dest && dest.synthetic && !dest.approxCode; // synthesised but real IATA
  const fit = known ? 92 : usable ? 72 : 48;
  const readiness = known ? 86 : usable ? 56 : 0; // 0 blocks ACTIVATION (§5.4)

  const components = {
    demand: clamp01(45 + 14 * z + 8 * lift),           // §5.3 movement → demand
    fit,                                                // platform fit
    intent: clamp01(55 + (hasConversion ? 35 : 0)),    // commercial intent (conversions corroborate)
    timing: freshness,                                  // timing = freshness of the surge
    readiness,                                          // owned-surface readiness
  };
  const confidenceInputs = {
    sourceQuality: 85,                                  // first-party signals are high quality
    corroboration: corroborationScore(families.length),// §5.5 independent-family corroboration
    coverage: clamp01(100 * Math.min(1, totalObs / 50)),// sample/coverage
    freshness,
  };
  return { components, confidenceInputs, familyCount: families.length };
}

// Cron: bridge behaviour → observations, score every (topic,market), and create
// a DRAFT Growth Brief for anything that clears the §5.3 count-feed gate and the
// decision table's brief band. Drafts are inert until an admin approves them.
app.get('/api/cron/trend-scan', safe((req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secretEq(req.headers.authorization, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' });
  const install = '3jn';
  const bridged = bridgeBehaviourToTrends(install);
  const topics = listTrendTopics(install);
  const scored = [];
  let drafted = 0, activated = 0;
  for (const t of topics) {
    const signal = demandSignal(install, t.topic, t.market);
    const gate = countFeedGate(signal.current, signal.history, { minCount: 20, minZ: 2 });
    const dest = resolveDestination(t.topic);
    const { components, confidenceInputs, familyCount } = trendComponentsFor(signal, gate, dest);
    const result = scoreCandidate(components, confidenceInputs, { familyCount });
    const row = {
      topic: t.topic, market: t.market, families: signal.families,
      current: signal.current, z: trendRound2(gate.z), lift: trendRound2(gate.lift),
      gate: gate.reason, score: result.scoreRounded, confidence: result.confidenceRounded,
      action: result.decision.action, activationBlocked: result.activationBlocked,
    };
    // A brief is created only when the surge is real (gate passed) AND the
    // decision table says it is eligible. The whole pipeline is INVISIBLE and
    // autonomous: an eligible, non-activation-blocked brief is auto-approved so
    // it immediately becomes the effective brief the SEO agent silently follows.
    // Nothing is surfaced to users; the brief→activation trail lives in the audit
    // log. Only ONE approved brief is kept per scope (approve supersedes prior).
    if (gate.passed && (result.decision.action === 'brief' || result.decision.action === 'auto')) {
      const brief = createGrowthBrief(install, {
        topic_id: t.topic, market: t.market,
        opportunity_score: result.score, confidence: result.confidence,
        audience: `People searching 3JN for ${t.topic}`,
        intent: components.intent >= 85 ? 'high-commercial-intent' : 'research',
        objective: `Capture rising demand for ${t.topic}`,
        allowed_channels: ['seo', 'organic_social'],
        activationBlocked: result.activationBlocked,
        evidence_ids: signal.families,
      });
      if (brief.ok) {
        row.briefId = brief.brief.id; drafted += 1;
        // Auto-activate only what we can actually serve (readiness > 0).
        if (!result.activationBlocked) { approveGrowthBrief(install, brief.brief.id, { by: 'trend-intel' }); row.activated = true; activated += 1; }
      }
    }
    scored.push(row);
  }
  scored.sort((a, b) => b.score - a.score);
  res.json({ ok: true, bridged: bridged.ingested, topics: topics.length, drafted, activated, scored });
}));

// Admin: review the scored opportunities (same scoring as the cron, read-only).
app.get('/api/admin/trends/opportunities', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const install = '3jn';
  const topics = listTrendTopics(install);
  const rows = topics.map((t) => {
    const signal = demandSignal(install, t.topic, t.market);
    const gate = countFeedGate(signal.current, signal.history, { minCount: 20, minZ: 2 });
    const dest = resolveDestination(t.topic);
    const { components, confidenceInputs, familyCount } = trendComponentsFor(signal, gate, dest);
    const result = scoreCandidate(components, confidenceInputs, { familyCount });
    return {
      topic: t.topic, market: t.market, families: signal.families, total: t.total,
      current: signal.current, z: trendRound2(gate.z), lift: trendRound2(gate.lift),
      gatePassed: gate.passed, gateReason: gate.reason,
      components, score: result.scoreRounded, confidence: result.confidenceRounded,
      action: result.decision.action, decisionReason: result.decision.reason,
      activationBlocked: result.activationBlocked,
    };
  }).sort((a, b) => b.score - a.score);
  res.json({ ok: true, opportunities: rows });
}));

// Admin: Growth Briefs — list, read, create (manual), approve.
app.get('/api/admin/trends/briefs', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ ok: true, briefs: listGrowthBriefs('3jn', { status: req.query.status || null }) });
}));
app.get('/api/admin/trends/briefs/effective', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const b = getEffectiveGrowthBrief('3jn', {
    market: req.query.market || null, locale: req.query.locale || null,
    topic: req.query.topic || null, channel: req.query.channel || null,
  });
  res.json({ ok: true, brief: b });
}));
app.get('/api/admin/trends/briefs/:id', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const b = getGrowthBrief('3jn', req.params.id);
  if (!b) return res.status(404).json({ error: 'not-found' });
  res.json({ ok: true, brief: b });
}));
app.post('/api/admin/trends/briefs', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = createGrowthBrief('3jn', req.body || {});
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
app.post('/api/admin/trends/briefs/:id/approve', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = approveGrowthBrief('3jn', req.params.id, { by: currentUser(req)?.id || 'ops' });
  if (!r.ok) return res.status(r.error === 'not-found' ? 404 : 400).json(r);
  res.json(r);
}));
// Autopay consent: the customer opts into automatic recurring instalment
// charges (off-session charging activates when a payment method is saved
// with the PSP; consent is recorded either way).
app.post('/api/book/:id/autopay', safe((req, res) => {
  const user = currentUser(req);
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'booking-not-found' });
  if (!user || (booking.userId && booking.userId !== user.id && !user.allAccess)) return res.status(403).json({ error: 'not-your-booking' });
  if (booking.instalment?.engine !== 'ai-smart') return res.status(400).json({ error: 'no-smart-plan' });
  const enabled = req.body?.enabled !== false;
  booking.instalment.autopay = { ...booking.instalment.autopay, enabled, method: req.body?.method || booking.instalment.autopay?.method || 'saved-card', consentAt: enabled ? new Date().toISOString() : null };
  recordAudit({ actor: user.id, role: 'consumer', action: 'instalment.autopay', entity: 'booking', entityId: booking.id, summary: enabled ? 'autopay enabled' : 'autopay disabled' });
  res.json({ ok: true, autopay: booking.instalment.autopay });
}));

// ---- Book: confirm + take deposit ----------------------------------------
app.post('/api/book', safe(async (req, res) => {
  const { quoteId, option: bodyOption, intent: bodyIntent, months, depositPct, paymentMethod, lead, travellers, specialRequests, hotelRequests, payment, protection, vendorCode, baggage, flexProfile, src } = req.body || {};
  let quote = getQuote(quoteId);
  // SERVERLESS RESILIENCE: the quote may have been saved on a DIFFERENT instance
  // (or persistence isn't configured), so getQuote misses and the customer hits
  // "quote not found" and can't pay. The client still holds the full option from
  // /api/quote — fall back to it and re-save the quote on this instance. Payment
  // integrity is unaffected: an estimated price can never be charged, and a live
  // price is re-validated against the real supplier fare at checkout (loss floor).
  if (!quote) {
    if (isValidOption(bodyOption)) {
      quote = saveQuote({ option: bodyOption, intent: bodyIntent || {}, instalment: smartPlanForRequest(req, bodyOption, bodyIntent || {}) });
    } else {
      return res.status(404).json({ error: 'quote-not-found', message: 'Your quote expired — please re-run the search and try again.' });
    }
  }
  // Guard the quote's option too: a malformed option (from a stale/tampered
  // client) must be a clean 400 BEFORE we create/persist a booking — otherwise a
  // garbage booking is stored and only the confirmation email throws (500), or an
  // anonymous caller silently banks an orphan booking.
  if (!isValidOption(quote.option)) return res.status(400).json({ error: 'invalid-option', message: 'This quote is incomplete — please re-run the search.' });
  const user = currentUser(req);

  // IN-CHECKOUT BAGGAGE (authoritative): re-price the selected bags from Duffel
  // (never trust client prices) and fold the surcharge into the option BEFORE the
  // plan/total are derived — so the deposit, instalments, full-payment amount and
  // document all include the bag, and the bag is ticketed in the order.
  let bagApplied = null;
  if (baggage?.offerId && Array.isArray(baggage.services) && baggage.services.length) {
    const ctx = detectContext(req, {});
    bagApplied = await baggageSurcharge(baggage.offerId, baggage.services, ctx.currency);
    if (bagApplied) applyBaggageToOption(quote.option, bagApplied);
  }

  // AUTHORITATIVE: confirm whether any live fare must be paid in full (the search
  // offer may not have said), so the plan gate below reliably forces pay-in-full
  // and the fare is NEVER put on a doomed instalment hold.
  await stampInstantPaymentFares(quote.option);

  // The AI-selected plan from the quote stands — the schedule is re-derived
  // fresh at booking time so a quote left open for days still books on the
  // CURRENT date band (a 95-days-out quote booked at 89 days is an Easy Plan,
  // not a stale Smart Plan). Manual months/deposit overrides are not accepted;
  // paying more, earlier is always allowed.
  const instalment = smartPlanForRequest(req, quote.option, quote.intent);
  // The customer is booking on instalments → bake the combined uplift (lock margin
  // + pay-monthly service fee) into the stored option so the booked/locked total,
  // deposit, schedule, documents and exposure are all the ONE all-in number. The
  // pay-now cash headline was shown at search; instalments pay the locked price.
  if (instalment?.lockMargin?.applies || instalment?.instalmentFee?.applies) applyInstalmentPricing(quote.option, { hasInstalments: true });

  const booking = createBooking({ quoteId, option: quote.option, instalment, userId: user?.id, paymentMethod, lead, travellers, specialRequests, hotelRequests, payment, protection: protection ? protectionFee(quote.option.pricing.local.total) : null, vendorCode, stripeLive: stripeEnabled(), flexProfile });
  // ATTRIBUTION: if this booking came from a shared-trip link, credit the channel
  // (?src=) so the operator sees which shares actually convert to bookings.
  if (src) { try { recordShareEvent({ src, kind: 'book' }); } catch {} }
  // FRAUD SIGNALS: capture the END TRAVELLER's device (IP + user agent) at booking
  // time and store it on the booking, so when we later call Duffel to create the
  // order / take payment / book the stay (often on the webhook, server-to-server),
  // we can forward Duffel's x-duffel-device-* headers for chargeback protection.
  booking.device = { ip: clientIp(req), userAgent: String(req.headers['user-agent'] || '').slice(0, 512) };
  // Store the ticketed-baggage selection so autoTicketFlight adds the services to
  // the Duffel order and pays the airline for them (offer currency).
  if (bagApplied) {
    booking.baggageServices = bagApplied.lines.map((l) => ({ id: l.id, quantity: l.quantity }));
    booking.baggageOfferAmount = bagApplied.offerAmount;
    booking.baggageOfferCurrency = bagApplied.offerCurrency;
    booking.baggageLocalTotal = bagApplied.localTotal;
    const flight = (booking.option?.components || []).find((c) => c.type === 'flight');
    if (flight?.details) flight.details.baggage = `${flight.details.baggage || 'Cabin bag'} + ${bagApplied.lines.reduce((s, l) => s + l.quantity, 0)} added checked bag(s)`;
  }
  // Refundable search deposit (spec §6): a booking converts the user's active
  // deposit — its value comes OFF the final payment, never double-charged.
  if (user) {
    const depositCredit = convertDepositToBooking(user.id, booking.id);
    if (depositCredit) {
      booking.depositCredit = depositCredit;
      // Actually apply it — reduce the cash due and count it as paid (previously
      // the deposit was marked converted but never credited).
      applyDepositCreditToBooking(booking, depositCredit.amountGBP);
    }
  }
  recordBehaviour(user?.id, {
    event: 'book',
    destination: quote.intent?.destination?.code || null,
    payload: { nights: quote.intent?.nights, party: quote.intent?.travellers?.total, month: quote.intent?.month, components: quote.intent?.components },
  });
  // ---- OS synapses: every part of the OS talks on every booking ----------
  // Booking → Host Marketplace: property owners hear about their reservations.
  if (notifyHostsOfBooking(booking) > 0) bumpOSLink('booking→host');
  // Booking → Master Travel Profile: checkout details flow back to the profile.
  if (backfillProfileFromLead(user?.id, lead) > 0) bumpOSLink('booking→profile');
  // Booking → VisaOS: a visa-required trip nudges a prefilled application.
  if (user && quote.intent?.destination?.city) {
    const v = visaCheck(lead?.nationality || 'GB', quote.intent.destination.city);
    if (v.ok && v.required) {
      pushNotification(user.id, {
        type: 'info', icon: '🛂', title: `Visa needed for ${v.destination.city}`,
        body: `${v.visaType} · ~${v.processingDays} days · $${v.costUSD}. Start in VisaOS — your Master Travel Profile prefills the application.`,
      });
      bumpOSLink('booking→visaos');
    }
  }

  // Fire-and-forget confirmation email (no-op if email disabled or guest email).
  if (user?.email) {
    const { subject, html, text } = bookingEmail(quote.option, booking);
    sendMail({ to: user.email, subject, html, text }).catch(() => {});
  }
  // Paid IN FULL at booking (no instalment plan) → also email the full booking
  // document (PDF-ready). Instalment bookings get it when the balance clears.
  // AWAIT so the confirmation + PDF actually send before the serverless freeze.
  await emailBookingConfirmation(booking).catch((e) => console.error('[confirm-email]', e?.message || e));
  res.json({ booking, user: user ? getUser(user.id) : null });
}));

// ---- Pay an instalment ----------------------------------------------------
// OWNERSHIP + AMOUNT INTEGRITY: only the booking owner (or admin) may pay, the
// index must be a real unpaid scheduled instalment, and the amount is taken
// from the SCHEDULE — never a client number (a £0.01 "payment" must not clear
// an instalment or fire referral/vendor rewards).
app.post('/api/book/:id/pay', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const target = getBooking(req.params.id);
  if (!target) return res.status(404).json({ error: 'not-found' });
  if (target.userId && target.userId !== user.id && !user.allAccess && user.role !== 'admin') {
    return res.status(403).json({ error: 'not-your-booking' });
  }
  // LEGAL-SAFETY: an ESTIMATED quote is never a bookable price and must never be
  // charged — the exact bookable amount is confirmed first (quote-request flow),
  // which flips the booking to a live basis. Refuse to take money on an estimate.
  if (target.priceBasis && target.priceBasis !== 'live' && target.priceBasis !== 'confirmed') {
    return res.status(409).json({ error: 'estimate-not-payable', message: 'This is an indicative quote — we confirm the exact bookable price before any payment is taken.' });
  }
  // DOUBLE-CHARGE GUARD: never take another payment on a booking whose balance is
  // already cleared (e.g. a pay-in-full that didn't flip this row's status). This
  // is the server-side backstop for the "fully settled but still shows pay now" case.
  if (bookingFullyPaid(target)) return res.json({ booking: target, already: true, settled: true });
  const index = Number((req.body || {}).index);
  const item = target.instalment?.schedule?.[index];
  if (!item) return res.status(400).json({ error: 'bad-instalment-index' });
  if (item.status === 'paid') return res.json({ booking: target, already: true });
  // SECURITY (pre-launch B1): when a real card gateway is live, an instalment
  // must actually be CAPTURED through Stripe Checkout — never self-recorded here.
  // Otherwise this endpoint would mark instalments "paid" (and, on the final one,
  // release the ticket/room) without any money changing hands. The signed webhook
  // (meta.bookingId + meta.instalmentIndex) is the single source of truth that
  // records the payment and marks the schedule item, exactly like the deposit.
  if (stripeEnabled()) {
    const origin = safeOrigin(req);
    const sym = target.option?.pricing?.symbol || '£';
    const session = await createCheckoutSession({
      amountMinor: Math.round(Number(item.amount) * 100),
      currency: target.option?.pricing?.currency || 'GBP',
      description: `3JN Travel — instalment ${index + 1} (${target.option?.tier || 'booking'})`.slice(0, 200),
      bookingId: target.id,
      userId: user.id,
      customerEmail: user.email || undefined,
      metadata: { instalmentIndex: String(index) },
      successUrl: `${origin}/console?paid=1&booking=${target.id}&amt=${encodeURIComponent(item.amount)}&session={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/console?instalmentCancelled=1`,
    });
    if (!session.ok) return res.status(400).json(session);
    // Remember the session so the return-from-Stripe reconcile can confirm this
    // exact instalment payment without depending on the webhook.
    target.pendingCheckout = { sessionId: session.sessionId, kind: 'instalment', instalmentIndex: index, at: new Date().toISOString() };
    return res.json({ requiresPayment: true, checkout: session.url, amount: item.amount, symbol: sym });
  }
  const booking = recordPayment(req.params.id, { type: 'instalment', amount: item.amount, index });
  if (booking.instalment?.schedule?.[index]) booking.instalment.schedule[index].status = 'paid';
  // BALANCE CLEARED → FULFIL. Tickets/rooms/deals are held on a deposit and only
  // released once the fare is paid IN FULL. The final instalment lands here (not
  // via the Stripe webhook), so this is where we release fulfilment — otherwise a
  // fully-paid instalment booking would stay held forever.
  if (bookingFullyPaid(booking)) {
    if (booking.sourceDealId && !booking.dealFulfilmentCreated) {
      createDealFulfilment(booking);
      if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎟️', title: 'Balance paid — booking confirmed', body: 'Your package is now paid in full — our team is finalising your booking with the supplier and will email your documents shortly.' });
    }
    // AWAIT fulfilment: on serverless the instance freezes the instant res.json
    // returns, which would kill an in-flight Duffel ticketing call — the customer
    // pays in full but no e-ticket ever issues. Await so the ticket (and stays +
    // confirmation email) actually complete before we respond.
    await autoTicketFlight(booking).catch((e) => console.error('[ticketing]', e?.message || e));
    await syncDuffelTicket(booking).catch(() => {}); // pull the PNR/e-ticket if Duffel has issued it by now
    await autoBookStays(booking).catch((e) => console.error('[stays]', e?.message || e));
    await autoBookHotelbeds(booking).catch((e) => console.error('[hotelbeds]', e?.message || e));
    await autoBookActivities(booking).catch((e) => console.error('[activities]', e?.message || e));
    await emailBookingConfirmation(booking).catch((e) => console.error('[confirm-email]', e?.message || e));
  }
  res.json({ booking });
}));

app.get('/api/book/:id', safe(async (req, res) => {
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  // OWNERSHIP: bookings carry passport + passenger PII — owner or admin only.
  if (ownerlessBookingBlocked(req, res, booking)) return;
  const user = currentUser(req);
  if (booking.userId && (!user || (booking.userId !== user.id && !user.allAccess && user.role !== 'admin'))) {
    return res.status(403).json({ error: 'not-your-booking' });
  }
  // Opportunistically pull the real PNR + e-ticket numbers Duffel issued after the
  // order was created (it populates them asynchronously). A GET doesn't auto-persist
  // on serverless, so persist the synced reference explicitly.
  try {
    if (await syncDuffelTicket(booking)) {
      // The real PNR/e-ticket just landed — send the (previously deferred) full
      // confirmation PDF now that it carries the reference, then persist.
      try { await emailBookingConfirmation(booking); } catch (e) { console.error('[confirm-email]', e?.message || e); }
      if (IS_SERVERLESS && isEnabled()) await saveMerge({ [`bookings/${booking.id}`]: booking });
    }
  } catch (e) { console.error('[ticket-sync]', e?.message || e); }
  res.json({ booking });
}));

// CANCEL a booking (customer or admin) under the 3JN refund policy:
//   • deposit is non-refundable;
//   • paid > 50% and NO ticket issued → refund paid − £admin/passenger;
//   • ticket issued → the flight is non-refundable (airline), unused refundable
//     components returned per supplier policy.
// Two-step: without { confirm: true } it returns a PREVIEW (what you'd get back)
// so the customer sees the number before committing. With confirm, it cancels,
// reverses partner/vendor commission, best-effort auto-refunds via Stripe, and
// queues ops for any remainder.
app.post('/api/book/:id/cancel', safe(async (req, res) => {
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  if (ownerlessBookingBlocked(req, res, booking)) return;
  const user = currentUser(req);
  const isOwner = booking.userId && user && (booking.userId === user.id || user.allAccess || user.role === 'admin');
  if (booking.userId && !isOwner) return res.status(403).json({ error: 'not-your-booking' });
  if (String(booking.status || '').startsWith('cancelled')) return res.status(409).json({ error: 'already-cancelled', message: 'This booking is already cancelled.' });

  const sym = booking.instalment?.symbol || booking.option?.pricing?.symbol || '£';
  const preview = refundOutcome(booking);
  // PREVIEW (default): show the refund breakdown, don't cancel.
  if (!(req.body && req.body.confirm === true)) {
    return res.json({
      preview: true,
      policy: { adminFeePerPax: CANCEL_ADMIN_FEE_PER_PAX_GBP, thresholdPct: CANCEL_REFUND_THRESHOLD_PCT },
      outcome: preview, symbol: sym,
      message: preview.basis === 'split-flight-kept'
        ? `Your flight is paid in full and ticketed — you keep it (non-refundable). Your hotel is cancelled${preview.lateCancelFee > 0 ? ` with a ${sym}${preview.lateCancelFee.toFixed(2)} late-cancellation fee (within ${FINAL_PAYMENT_DAYS} days of departure)` : ''}, and ${preview.refund > 0 ? `${sym}${preview.refund.toFixed(2)} of hotel payments would be refunded${preview.lateCancelFee > 0 ? ' after that fee' : ''}` : 'no hotel refund is due'}.`
        : preview.basis === 'over-threshold-no-ticket'
        ? `You'd be refunded ${sym}${preview.refund.toFixed(2)} — your payments of ${sym}${preview.paid.toFixed(2)} less a ${sym}${preview.adminFee.toFixed(2)} admin fee (${sym}${CANCEL_ADMIN_FEE_PER_PAX_GBP.toFixed(2)} per passenger). No ticket has been issued.`
        : preview.basis === 'ticket-issued'
          ? `Your ticket is already issued, so the flight is non-refundable per the airline. ${preview.refund > 0 ? `${sym}${preview.refund.toFixed(2)} of unused, refundable components would be returned per supplier policy.` : 'No refundable balance remains.'}`
          : `Your deposit is non-refundable. ${preview.refund > 0 ? `${sym}${preview.refund.toFixed(2)} beyond the deposit would be returned per supplier policy.` : 'No refund is due at this stage.'} Once you've paid over 50% (and before any ticket is issued), a cancellation is refunded less a ${sym}${CANCEL_ADMIN_FEE_PER_PAX_GBP.toFixed(2)}/passenger admin fee.`,
    });
  }

  // CONFIRMED: cancel + reverse commission (store-side), then handle the money.
  const result = cancelBookingWithRefund(booking.id, { actor: user?.role === 'admin' ? 'admin' : 'customer', reason: (req.body?.reason || 'customer-cancellation') });
  if (!result.ok) return res.status(409).json({ error: result.error });
  const outcome = result.outcome;

  // HELD TICKET on cancellation: if a ticket was issued but held (a split flight,
  // or a holdable fare auto-secured early), the customer has covered the fare and
  // KEEPS the flight — release the held e-ticket to them now. Any split <7-day
  // late-cancel fee is already reflected in `outcome`.
  if (booking.fulfilment?.ticketing === 'issued' && booking.fulfilment?.released === false) {
    releaseHeldTicket(booking, isSplitBooking(booking) ? 'hotel-abandoned' : 'booking-cancelled');
  }

  // Cancel any live Viator tours booked as MERCHANT through the API (best-effort;
  // the customer's refund follows the booking policy above regardless). A failed
  // API cancel drops to the ops desk so a tour is never left live after a cancel.
  try {
    for (const c of (booking.option?.components || [])) {
      if (c.type === 'activity' && c.details?.confirmation && c.details?.fulfilledVia === 'auto:viator-merchant' && !c.details.cancelled) {
        const cr = await cancelViatorBooking(c.details.confirmation).catch(() => ({ ok: false, error: 'exception' }));
        if (cr.ok) { c.details.cancelled = true; recordAudit({ actor: user?.id || 'system', role: 'system', action: 'activities.cancelled', entity: 'booking', entityId: booking.id, summary: `Viator ${c.details.confirmation} cancelled` }); }
        else { try { createSupportTicket({ userId: booking.userId, bookingId: booking.id, intent: 'ops-activity', message: `Cancel Viator tour ${c.details.confirmation} for cancelled booking ${booking.id} — API cancel failed (${cr.error}). Cancel it on the Viator partner dashboard.`, reason: 'viator-cancel-failed' }); } catch { /* best-effort */ } }
      }
    }
  } catch (e) { console.error('[viator-cancel]', e?.message || e); }

  // Best-effort automatic refund on the primary (deposit) payment intent, for up
  // to the refundable amount. Instalments captured on other intents are settled
  // by ops from the queued refund ticket — never silently dropped.
  // CASH refunds only ever repay CASH the customer paid; the credit-funded portion
  // is returned to their Travel Credit wallet, never paid out as money.
  const cashRefund = outcome.cashRefund != null ? outcome.cashRefund : outcome.refund;
  if (outcome.creditRefund > 0) {
    try { restoreTravelCredit(booking.userId, outcome.creditRefund, `cancel:${booking.id}`); } catch {}
  }
  let autoRefunded = 0;
  if (cashRefund > 0 && stripeEnabled() && booking.stripePaymentIntent) {
    const r = await createRefund({ paymentIntentId: booking.stripePaymentIntent, amountMinor: Math.round(cashRefund * 100) }).catch(() => ({ ok: false }));
    if (r.ok) {
      autoRefunded = (r.amount || 0) / 100;
      booking.cancellation.stripeRefundId = r.refundId || r.id || null;
      booking.cancellation.autoRefunded = autoRefunded;
      try { recordPayment(booking.id, { type: 'refund', amount: -autoRefunded, gateway: 'stripe', reference: `refund:${booking.cancellation.stripeRefundId}` }); } catch {}
    }
  }
  const remainder = Math.round((cashRefund - autoRefunded) * 100) / 100;
  try {
    createSupportTicket({ userId: booking.userId, bookingId: booking.id, intent: 'ops-refund',
      message: `Cancellation refund for booking ${booking.id} (${outcome.basis}). Paid ${sym}${outcome.paid} (cash ${sym}${cashPaidOf(booking)}). CASH refund DUE ${sym}${cashRefund}${outcome.creditRefund > 0 ? `; ${sym}${outcome.creditRefund} Travel Credit restored to wallet (not cash)` : ''} (retained ${sym}${outcome.retained}${outcome.adminFee ? `, admin fee ${sym}${outcome.adminFee}` : ''}). ${autoRefunded > 0 ? `Auto-refunded ${sym}${autoRefunded} to the deposit card.` : 'No auto-refund fired.'} ${remainder > 0.01 ? `Process the remaining CASH ${sym}${remainder} to the customer's payment method(s) — do NOT refund credit-funded value as cash.` : 'Nothing further to process.'}`,
      reason: 'cancellation-refund' });
  } catch { /* booking is still cancelled */ }
  if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: '↩️', title: 'Booking cancelled', body: outcome.refund > 0 ? `Your booking is cancelled. A refund of ${sym}${outcome.refund.toFixed(2)} is being processed${outcome.adminFee ? ` (after the ${sym}${outcome.adminFee.toFixed(2)} admin fee)` : ''}${autoRefunded > 0 ? ` — ${sym}${autoRefunded.toFixed(2)} already back on your card` : ''}.` : `Your booking is cancelled. As per the terms, no refund is due at this stage.` });
  res.json({ ok: true, cancelled: true, outcome, autoRefunded, remainder, symbol: sym });
}));

// Apply a member's Travel Credit to an outstanding booking balance. If the credit
// settles the booking in full, fulfilment fires (ticket / room) just like a cash
// payment would.
app.post('/api/book/:id/apply-credit', safe(async (req, res) => {
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'sign-in-required' });
  if (booking.userId && booking.userId !== user.id && !user.allAccess && user.role !== 'admin') return res.status(403).json({ error: 'not-your-booking' });
  const result = redeemTravelCredit(user.id, booking.id, req.body?.amount != null ? req.body.amount : null);
  if (!result.ok) return res.status(400).json(result);
  const sym = booking.option?.pricing?.symbol || '£';
  try { await autoTicketFlight(booking); } catch (e) { console.error('[credit-ticket]', e?.message || e); }
  try { await autoBookStays(booking); } catch (e) { console.error('[credit-stays]', e?.message || e); }
  try { await autoBookHotelbeds(booking); } catch (e) { console.error('[credit-hotelbeds]', e?.message || e); }
  try { await autoBookActivities(booking); } catch (e) { console.error('[credit-activities]', e?.message || e); }
  res.json({ ok: true, applied: result.applied, remainingCredit: result.remainingCredit, symbol: sym, message: `${sym}${result.applied.toFixed(2)} Travel Credit applied.` });
}));

// Console → booking → 📄 Documents: the structured document vault — the SAME
// per-service confirmation cards as the printed document (single source of
// truth), so "full instructions in your Console" is literally true.
// Available ADD-ON checked bags for a live flight offer, with real prices. Used
// at booking so the customer can see (and add) real Duffel baggage before paying.
// Read-only + rate-limited (it hits Duffel); empty list when unavailable.
app.get('/api/flight/baggage', safe(async (req, res) => {
  const offerId = String(req.query.offerId || '').trim();
  if (!offerId) return res.status(400).json({ error: 'offerId-required' });
  const budget = rateLimitLiveSearch(clientIp(req));
  if (!budget.ok) return res.json({ offerId, bags: [], throttled: true });
  const cur = detectContext(req, {}).currency || { code: 'GBP', symbol: '£', rateFromUSD: 0.79 };
  const bags = await getDuffelOfferBaggage(offerId).catch(() => []);
  // Present prices in the customer's currency alongside the raw offer amount.
  const priced = bags.map((b) => ({
    id: b.id, kind: b.kind, kg: b.kg, maxQuantity: b.maxQuantity,
    priceLocal: b.priceUSD == null ? null : Math.round(b.priceUSD * (cur.rateFromUSD || 0.79) * 100) / 100,
    symbol: cur.symbol || '£', amount: b.amount, currency: b.currency,
  }));
  res.json({ offerId, symbol: cur.symbol || '£', bags: priced });
}));
app.get('/api/book/:id/documents', safe((req, res) => {
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  if (ownerlessBookingBlocked(req, res, booking)) return;
  const user = currentUser(req);
  if (booking.userId && user?.id !== booking.userId && !requireRole(req, res, ['admin'])) return;
  const ful = booking.fulfilment || {};
  // Ticketing status must reflect REALITY — never default to 'confirmed'. A
  // booking with no fulfilment and no full payment is pending, not confirmed.
  const paid = planPaid(booking);
  const total = booking.option?.pricing?.local?.total || 0;
  const isPaidInFull = total > 0 && paid + 0.01 >= total;
  const ticketingState = ful.ticketing || (isPaidInFull ? 'confirmed' : 'pending');
  res.json({
    bookingId: booking.id,
    status: booking.status,
    ticketing: ticketingState,
    // Surface WHY ticketing isn't 'issued' (and the refund state) so a failed /
    // held / ops-queued booking explains itself instead of just reading 'failed'.
    reason: ful.reason || null,
    needsRefund: !!ful.needsRefund,
    refunded: !!ful.refundId,
    refundId: ful.refundId || null,
    pnr: ful.pnr || null,
    ticketNumbers: (ful.ticketNumbers || []).filter(Boolean).length ? ful.ticketNumbers : (ful.eTicketNumber ? [ful.eTicketNumber] : []),
    services: includedServices(booking),
  });
}));

// Branded travel document — e-ticket / itinerary / confirmation. Returns a
// self-contained, printable 3JN-branded HTML page (customer can Save as PDF).
app.get('/api/book/:id/document', safe(async (req, res) => {
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  if (ownerlessBookingBlocked(req, res, booking)) return;
  const user = currentUser(req);
  // Only the owner (or an admin) may fetch a booking document.
  if (booking.userId && user?.id !== booking.userId && !requireRole(req, res, ['admin'])) return;
  // HELD TICKET: the e-ticket is issued but held (a split flight, or a holdable
  // fare auto-secured early) until the balance is settled. Return the held notice
  // instead of the e-ticket document — the flight is ticketed, just not handed over.
  if (booking.fulfilment?.ticketing === 'issued' && booking.fulfilment?.released === false) {
    const sym = booking.option?.pricing?.symbol || '£';
    const isSplit = isSplitBooking(booking);
    const owed = Math.max(0, Math.round(((booking.option?.pricing?.local?.total || 0) - planPaid(booking)) * 100) / 100);
    const balanceLabel = isSplit ? 'Hotel balance' : 'Balance';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(`<!doctype html><meta charset="utf-8"><title>E-ticket held — 3JN Travel OS</title><body style="font-family:system-ui,Segoe UI,Roboto,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;color:#1a1205"><h2>✈️ Your flight is secured &amp; ticketed</h2><p>Your flight is <strong>ticketed</strong> — you're confirmed on the flight. Your e-ticket document is <strong>held on your account</strong> and releases automatically the moment your balance is settled.</p><p style="background:#fff8e6;border:1px solid #f4b71c;border-radius:10px;padding:12px 14px"><strong>${balanceLabel}:</strong> ${sym}${owed.toFixed(2)} remaining. Pay it early any time in your Console and your e-ticket releases instantly.${isSplit ? ' If you cancel the hotel, you keep the flight you\'ve already paid for.' : ''}</p></body>`);
  }
  // Pull the real PNR/e-ticket before rendering the document (Duffel issues them
  // asynchronously), so the e-ticket never prints "finalising" once they exist.
  try { if (await syncDuffelTicket(booking) && IS_SERVERLESS && isEnabled()) await saveMerge({ [`bookings/${booking.id}`]: booking }); } catch { /* render with what we have */ }
  const html = bookingDocument(booking, { user, currencySymbol: booking.option?.pricing?.symbol });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
}));
// Same document as a downloadable PDF (Console "Download PDF" button). Same owner/
// admin auth as the HTML document above.
app.get('/api/book/:id/document.pdf', safe((req, res) => {
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  if (ownerlessBookingBlocked(req, res, booking)) return;
  const user = currentUser(req);
  if (booking.userId && user?.id !== booking.userId && !requireRole(req, res, ['admin'])) return;
  const pdf = bookingPdf(booking, { user, currencySymbol: booking.option?.pricing?.symbol });
  const ref = booking.fulfilment?.pnr || booking.id;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="3JN-booking-${ref}.pdf"`);
  res.send(pdf);
}));

// ---- Stripe Checkout: live card payments -----------------------------------
// Credential-gated: without STRIPE_SECRET_KEY the simulated flow continues.
app.get('/api/pay/stripe/status', safe((req, res) => {
  res.json({ enabled: stripeEnabled() });
}));
// Create a hosted Checkout session for a booking's deposit (or full amount).
app.post('/api/pay/stripe/session', safe(async (req, res) => {
  if (!stripeEnabled()) return res.status(400).json({ error: 'stripe-not-configured', message: 'Card checkout is not configured yet — set STRIPE_SECRET_KEY.' });
  const { bookingId, kind } = req.body || {};
  const booking = getBooking(bookingId);
  if (!booking) return res.status(404).json({ error: 'booking-not-found' });
  // ---- LIVE INVENTORY GATE (legal-safety rule, never to be weakened) -------
  // Real money may ONLY be taken for LIVE supplier fares that can actually be
  // fulfilled at the shown price. An estimated-price booking gets a quote, a
  // deposit-free hold and honest labelling — never a real charge. Charging for
  // inventory we never held is a legal and reputational red line.
  // Override for Stripe TEST-mode demos only via ALLOW_TEST_PAYMENTS=true.
  const testMode = process.env.ALLOW_TEST_PAYMENTS === 'true' && String(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test');
  // A CURATED deal is 'confirmed': a real, admin-committed price 3JN will honour
  // and fulfil, so it is payable exactly like a live fare (no invented estimate).
  if (booking.priceBasis !== 'live' && booking.priceBasis !== 'confirmed' && !testMode) {
    return res.status(409).json({
      error: 'payment-blocked-estimated-pricing',
      priceBasis: booking.priceBasis || 'estimated',
      message: 'This quote is estimated — live supplier fares are not connected yet, so we do not take real payment for it. Connect live inventory (Duffel/Amadeus) to enable secure card checkout at the exact bookable price.',
    });
  }
  // FRESH-FARE GUARD: a live flight offer expires and can reprice. Before
  // charging, re-validate it with its provider (Duffel or Kiwi Tequila). If it
  // expired or moved, refuse and ask the traveller to re-search — never charge
  // a fare we can no longer ticket.
  const flightComp = (booking.option?.components || []).find((c) => c.type === 'flight' && (c.details?.offerId || c.details?.bookingToken) && c.live);
  let validatedFlightUSD = 0; // the airline's freshly-confirmed fare (trusted), used by the loss floor
  if (flightComp && liveFlightsEnabled()) {
    // Re-price with the REAL party split (adults + children), not the combined
    // headcount — passing total-as-adults reprices a family as all-adults and
    // wrongly trips the "fare changed" guard, blocking a legitimate checkout.
    const party = booking.option?.travellers || {};
    const revAdults = party.adults || party.total || 1;
    const revChildren = party.children || 0;
    const check = flightComp.details.offerId
      ? await validateDuffelOffer(flightComp.details.offerId)
      : await validateTequilaOffer(flightComp.details.bookingToken, { adults: revAdults, children: revChildren });
    // FAIL CLOSED: if we could not reach the provider to re-validate a LIVE fare
    // (network/5xx → ok:false, reason 'unreachable'), do NOT charge and hope —
    // block checkout and ask the traveller to retry, rather than capture money
    // against a fare we could not confirm is still ticketable.
    if (!check.ok && check.reason === 'unreachable') {
      return res.status(503).json({ error: 'fare-unverifiable', message: 'We could not confirm this live fare with the airline just now — please try again in a moment. No payment was taken.' });
    }
    if (check.ok && (check.expired || check.live === false)) {
      return res.status(409).json({ error: 'fare-expired', message: 'This live fare has expired since your search — please re-search so we quote and charge the current bookable price.' });
    }
    if (check.ok && check.priceChanged) {
      return res.status(409).json({ error: 'fare-changed', message: 'The airline price changed since your search — please re-search to see and confirm the current fare before paying.' });
    }
    if (check.ok && typeof check.priceUSD === 'number') {
      validatedFlightUSD = check.priceUSD;
      const shown = flightComp.priceUSD || 0;
      const drift = shown > 0 ? Math.abs(check.priceUSD - shown) / shown : 0;
      if (drift > 0.02) {
        return res.status(409).json({ error: 'fare-changed', message: 'The airline price changed since your search — please re-search to see and confirm the current fare before paying.', wasUSD: shown, nowUSD: check.priceUSD });
      }
      // ANTI-TAMPER (loss floor): the option (incl. pricing) is client-supplied,
      // so verify the booking total covers at least the airline's REAL validated
      // fare — the one number we trust. A tampered total below supplier cost
      // would have us pay the airline more than we collect. Uses the trusted
      // Duffel amount, not the client's pricing lines.
      const totalUSD = booking.option?.pricing?.lines?.totalUSD || 0;
      if (totalUSD > 0 && totalUSD < check.priceUSD * 0.98) {
        return res.status(409).json({ error: 'price-integrity', message: 'This quote no longer reflects the current bookable fare — please re-search so we charge the correct price.' });
      }
    }
  }
  const cur = booking.option?.pricing?.currency || 'GBP';
  // "Full" settles the OUTSTANDING balance (total − already paid), not the whole
  // price again — otherwise a customer who paid a deposit and then chose to
  // settle in full would be charged the full total on top of the deposit.
  const fullTotal = booking.option?.pricing?.local?.total || 0;
  // Use the canonical planPaid — it counts EVERY plan-funding payment, including
  // applied Travel Credit ('travel-credit'). The old local filter omitted credit,
  // so a customer who applied Travel Credit and then paid "in full" was charged
  // the credit amount a second time. planPaid is the single source of truth.
  const paidSoFar = planPaid(booking);
  const total = kind === 'full'
    ? Math.max(0, Math.round((fullTotal - paidSoFar) * 100) / 100)
    : (booking.instalment?.deposit || fullTotal);
  if (total <= 0) return res.status(409).json({ error: 'nothing-to-pay', message: 'This booking is already fully settled.' });
  // ---- GENERAL LOSS FLOOR (all components, not just the flight) -------------
  // The whole option — including pricing.local.total — is client-supplied, so
  // the amount we actually charge must cover the REAL summed supplier cost of
  // every LIVE component (flight + hotel + transfer + activity). Without this a
  // caller could keep truthful component prices (so the room/seat still books)
  // but tamper pricing.local.total down to ~nothing and have us pay the supplier
  // far more than we collect. The trusted numbers are the validated flight fare
  // and each live component's priceUSD (the same figure autoBookStays caps the
  // room at). We floor the FULL total (the deposit + instalments must cover cost
  // too), converting supplier USD → the charging currency at a trusted rate.
  const liveComps = (booking.option?.components || []).filter((c) => c.live && Number(c.priceUSD) > 0);
  let supplierCostUSD = liveComps.reduce((s, c) => s + Number(c.priceUSD), 0);
  if (flightComp && validatedFlightUSD > 0) {
    // Prefer the freshly validated airline fare over the client's flight priceUSD.
    supplierCostUSD = supplierCostUSD - (Number(flightComp.priceUSD) || 0) + validatedFlightUSD;
  }
  if (supplierCostUSD > 0) {
    let usdToCur = cur === 'USD' ? 1 : await fxRate('USD', cur).catch(() => null);
    if (!usdToCur && cur === 'GBP') usdToCur = 0.79; // platform anchor fallback (£1≈$1.266)
    // Only enforce when we have a trusted rate; never block a legit booking on a
    // transient FX outage for an exotic currency (the flight floor above still ran).
    if (usdToCur) {
      const floorLocal = supplierCostUSD * usdToCur * 0.98;
      if (fullTotal > 0 && fullTotal < floorLocal) {
        return res.status(409).json({ error: 'price-integrity', message: 'This quote no longer reflects the current bookable price — please re-search so we charge the correct amount.' });
      }
    }
  }
  const origin = safeOrigin(req);
  const user = currentUser(req);
  const session = await createCheckoutSession({
    amountMinor: Math.round(total * 100),
    currency: cur,
    description: `3JN Travel OS — ${booking.option?.tier || ''} package ${kind === 'full' ? '(full payment)' : '(deposit)'}`.trim(),
    bookingId: booking.id,
    userId: user?.id || booking.userId || '',
    customerEmail: user?.email,
    // `amt` feeds the Meta Pixel Purchase event on the success page — the
    // authoritative payment record is still the signed Stripe webhook.
    successUrl: `${origin}/console?paid=1&booking=${booking.id}&amt=${encodeURIComponent(total)}&session={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${origin}/console?paid=0&booking=${booking.id}`,
  });
  if (!session.ok) return res.status(400).json(session);
  // Remember the session so the return-from-Stripe reconcile can confirm payment
  // without depending on the webhook (deposit or full).
  booking.pendingCheckout = { sessionId: session.sessionId, kind: kind === 'full' ? 'full' : 'deposit', at: new Date().toISOString() };
  res.json(session);
}));

// ---- Reconcile a Checkout return WITHOUT the webhook ----------------------
// On return from Stripe (/console?paid=1&booking=…), the app calls this to
// verify the session DIRECTLY with Stripe and record the payment if it's paid.
// This makes payment recording robust to a missing/delayed/misconfigured
// webhook — the #1 reason a paid booking gets stuck at "awaiting payment".
// Idempotent: the session id is the payment reference, the same one the webhook
// uses, so a later webhook (or a repeat reconcile) can never double-charge/-point.
app.post('/api/pay/stripe/reconcile', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const booking = getBooking((req.body || {}).bookingId);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  if (booking.userId && booking.userId !== user.id && !user.allAccess && user.role !== 'admin') {
    return res.status(403).json({ error: 'not-your-booking' });
  }
  // Prefer the session id from the return URL ({CHECKOUT_SESSION_ID}) — it needs
  // NO stored state, so it survives a serverless instance change. Fall back to
  // the session stored on the booking if the URL didn't carry one.
  const sessionId = (req.body || {}).sessionId || booking.pendingCheckout?.sessionId;
  if (!sessionId || !stripeEnabled()) return res.json({ booking, reconciled: false });
  const s = await retrieveCheckoutSession(sessionId).catch(() => ({ ok: false }));
  if (!s.ok) return res.json({ booking, reconciled: false, error: s.error });
  if (!s.paid) return res.json({ booking, reconciled: false, pending: true });
  // SECURITY (fail CLOSED): the Stripe session must carry THIS booking's id in
  // metadata (set at checkout creation). Requiring an exact match — not just
  // "present and matching" — stops a paid session with no bookingId (e.g. an ACU
  // top-up) being replayed to credit a booking it never paid for.
  if (s.metadata?.bookingId !== booking.id) {
    return res.status(409).json({ error: 'session-booking-mismatch' });
  }
  const amount = (s.amountTotal || 0) / 100;
  const idxRaw = s.metadata?.instalmentIndex ?? booking.pendingCheckout?.instalmentIndex;
  const idx = idxRaw != null && idxRaw !== '' ? Number(idxRaw) : null;
  const isInst = Number.isInteger(idx);
  // ROBUST + SELF-DIAGNOSING: recording the payment is the ONE step that must not
  // fail silently. If it throws we must NOT return an opaque 500 ("network:
  // internal") — the money moved at Stripe, so the customer needs a clear reason,
  // and we need the actual cause without server-log access. Catch it and return
  // the detail so the frontend can show exactly what went wrong.
  let updated, newlyRecorded = false;
  const paymentsBefore = (booking.payments || []).length;
  try {
    updated = recordPayment(booking.id, {
      // Match the webhook exactly (type + reference = session id) so dedup makes a
      // later webhook or a repeat reconcile a no-op — never a double charge.
      type: isInst ? 'instalment' : 'stripe-checkout',
      amount, gateway: 'stripe', reference: sessionId, paymentIntent: s.paymentIntent,
      ...(isInst ? { index: idx } : {}),
    });
    // Did THIS call actually add a payment? recordPayment dedups by reference, so a
    // repeat reconcile (the app retries up to 5×) returns the booking unchanged.
    // Only a genuinely-new payment should drive fulfilment — otherwise every retry
    // re-attempts to book the single-use Duffel offer and clobbers a good ticket.
    newlyRecorded = !!updated && (updated.payments || []).length > paymentsBefore;
    if (updated && isInst && updated.instalment?.schedule?.[idx]) updated.instalment.schedule[idx].status = 'paid';
    if (updated && s.paymentIntent) updated.stripePaymentIntent = s.paymentIntent;
  } catch (e) {
    console.error('[reconcile-record]', e);
    return res.status(200).json({ booking, reconciled: false, error: 'record-failed', detail: String(e?.message || e) });
  }
  // Mirror the webhook's fulfilment: hold on a deposit, release on paid-in-full.
  // Fulfilment is BEST-EFFORT and must NEVER break the response — the payment is
  // already recorded above, and the response MUST complete so the persistence
  // middleware flushes that payment to the durable store. Any throw here (a deal
  // fulfilment edge case, a sync error in ticketing) is logged, not propagated.
  if (updated && newlyRecorded) {
    try { if (updated.sourceDealId && bookingFullyPaid(updated) && !updated.dealFulfilmentCreated) createDealFulfilment(updated); } catch (e) { console.error('[reconcile-deal]', e?.message || e); }
    // SERVERLESS: once res.json returns, the Vercel instance FREEZES — a
    // fire-and-forget promise never runs, so the ticket/room/PDF-email would
    // silently never happen (paid-but-nothing-released). AWAIT each step (each
    // guarded so one failure can't block the others or the response), so the
    // PNR/e-ticket + confirmation email actually issue AND the booking mutations
    // (fulfilment, ticketing status) are captured by the synchronous store flush.
    // PARALLEL (matching the webhook) — these fulfilment legs are independent and
    // each mutates different booking fields, so running them together keeps the
    // wall-clock at the slowest single call (HB now capped at 20s) instead of the
    // sum, which on the customer-facing return path could otherwise blow the 30s
    // function cap. Each is individually guarded; the email waits for them so it
    // carries the real refs.
    await Promise.allSettled([
      autoTicketFlight(updated).catch((e) => console.error('[ticketing]', e?.message || e)),
      autoBookStays(updated).catch((e) => console.error('[stays]', e?.message || e)),
      autoBookHotelbeds(updated).catch((e) => console.error('[hotelbeds]', e?.message || e)),
      autoBookActivities(updated).catch((e) => console.error('[activities]', e?.message || e)),
    ]);
    try { await emailBookingConfirmation(updated); } catch (e) { console.error('[confirm-email]', e?.message || e); }
  }
  let paidPct = 0;
  try {
    const tot = (updated || booking).option?.pricing?.local?.total || 0;
    const paidNow = planPaid(updated || booking);
    paidPct = tot > 0 ? Math.round((paidNow / tot) * 100) : 0;
  } catch (e) { console.error('[reconcile-pct]', e?.message || e); }
  res.json({ booking: updated || booking, reconciled: !!updated, recordedAmount: amount, paidPct });
}));
// Webhook: signature-verified; a forged event can never mark a booking paid.
// ---- Duffel webhook (order updates: airline-initiated schedule changes /
// cancellations, and the ping Duffel sends when you create the webhook). --------
// URL to register in the Duffel dashboard: https://<your-domain>/api/webhooks/duffel
// Recommended events: order.updated, order.airline_initiated_change_detected.
// Signature-verified (X-Duffel-Signature) when DUFFEL_WEBHOOK_SECRET is set, so a
// forged event can never raise a false airline-change ticket or alert a customer.
app.post('/api/webhooks/duffel', safe(async (req, res) => {
  const sig = req.headers['x-duffel-signature'];
  if (duffelWebhookConfigured()) {
    const check = verifyDuffelSignature(req.rawBody, sig);
    if (!check.ok) return res.status(400).json({ ok: false, error: 'invalid-signature', reason: check.reason });
  }
  const event = req.body || {};
  const type = String(event.type || event.data?.type || '');
  // Duffel sends a ping when the webhook is created/tested — acknowledge it so the
  // dashboard accepts the endpoint.
  if (/ping/i.test(type) || !type) return res.json({ ok: true, pong: true });
  // FAIL CLOSED: with no signing secret we cannot prove a real event came from
  // Duffel, so we must not act on it — an unsigned POST could otherwise raise a
  // forged "your airline changed your flight" alert to a real customer or spam the
  // ops desk. The ping above still works (endpoint registration), but every real
  // event is ignored until DUFFEL_WEBHOOK_SECRET is set. Matches the Stripe
  // webhook, which always verifies.
  if (!duffelWebhookConfigured()) {
    console.warn('[duffel-webhook] event ignored — DUFFEL_WEBHOOK_SECRET is not set, cannot verify authenticity');
    return res.status(202).json({ ok: false, ignored: 'unverified', reason: 'DUFFEL_WEBHOOK_SECRET not set' });
  }
  try {
    // The reference id lives under a few shapes across Duffel event payloads
    // (flight order id, stays booking id, etc.).
    const obj = event.data?.object || event.data || {};
    const refId = obj.order_id || obj.booking_id || obj.id || event.order_id || null;
    if (refId) {
      // Match a flight ORDER (order id / hold order) OR a Duffel STAYS booking
      // (stay booking id / reference) — so airline AND hotel supplier changes both
      // reach the customer + ops.
      const booking = allBookings().find((b) => b?.fulfilment && (
        b.fulfilment.duffelOrderId === refId || b.fulfilment.holdOrderId === refId ||
        b.fulfilment.stayBookingId === refId || b.fulfilment.stayReference === refId
      ));
      if (booking) {
        const isStay = booking.fulfilment.stayBookingId === refId || booking.fulfilment.stayReference === refId;
        const kind = isStay ? 'hotel' : 'flight';
        booking.fulfilment = booking.fulfilment || {};
        booking.fulfilment.supplierChange = { type, kind, at: new Date().toISOString(), refId };
        recordAudit({ actor: 'duffel', role: 'system', action: 'supplier.change', entity: 'booking', entityId: booking.id, summary: `${kind} ${type} on ${refId}` });
        try {
          createSupportTicket({
            userId: booking.userId, bookingId: booking.id, intent: 'ops-supplier-change',
            message: `Supplier-initiated ${kind} change on booking ${booking.id} (Duffel ref ${refId}, event ${type}). Review it in the Duffel dashboard, accept/reject as needed, then contact the customer.`,
            reason: 'supplier-initiated-change',
          });
        } catch { /* still ack the webhook */ }
        if (booking.userId) pushNotification(booking.userId, { type: 'info', icon: isStay ? '🏨' : '✈️', title: `Update on your ${kind}`, body: `Your ${kind === 'hotel' ? 'hotel' : 'airline'} has made a change to your booking. Our team is reviewing it and will be in touch with your options shortly.` });
        if (IS_SERVERLESS && isEnabled()) { try { await saveMerge({ [`bookings/${booking.id}`]: booking }); } catch { /* retry next read */ } }
      }
    }
  } catch (e) { console.error('[duffel-webhook]', e?.message || e); }
  res.json({ ok: true });
}));

app.post('/api/pay/stripe/webhook', safe(async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const check = verifyStripeSignature(req.rawBody, sig);
  if (!check.ok) {
    // Surface WHY in the logs + response so a misconfigured webhook is diagnosable:
    // 'missing-signature-inputs' → STRIPE_WEBHOOK_SECRET not set (or no raw body);
    // 'signature-mismatch' → the secret doesn't match THIS endpoint (test vs live).
    console.warn('[stripe-webhook] rejected:', check.error, '· secretSet=', Boolean(process.env.STRIPE_WEBHOOK_SECRET), '· rawBodyBytes=', req.rawBody ? req.rawBody.length : 0);
    return res.status(400).json(check);
  }
  const event = req.body || {};
  if (event.type === 'checkout.session.completed') {
    const meta = event.data?.object?.metadata || {};
    const amountMinor = event.data?.object?.amount_total || 0;
    // The customer paid base + processing fee; BOOKINGS must record the BASE
    // (pre-fee) amount so payments reconcile against the quoted price. The fee is
    // the processor cost passed through, not part of the booking total.
    const baseMinor = meta.baseAmountMinor != null && meta.baseAmountMinor !== '' ? Number(meta.baseAmountMinor) : amountMinor;
    // IDEMPOTENCY: Stripe delivers this event at-least-once and redelivers on any
    // retry. The ACU / membership / deposit branches credit a wallet directly, so
    // they must fire ONCE per event id — otherwise a legitimate redelivery would
    // re-credit free ACU / re-fund a membership / re-place a deposit. The booking
    // branches below have their own reference-based dedup (recordPayment /
    // markQuoteRequestPaid), so they don't need this claim.
    const fresh = claimStripeEvent(event.data?.object?.id || event.id);
    // SEC-4 fulfilment: a paid ACU top-up / membership is credited ONLY here,
    // by a signature-verified event — never on the unauthenticated POST.
    if (meta.kind === 'acu' && meta.userId && meta.pack) {
      if (fresh) {
        const r = buyAcu(meta.userId, meta.pack);
        if (r.ok) pushNotification(meta.userId, { type: 'success', icon: '⚡', title: 'ACU added', body: `Your wallet is topped up — balance ${r.balance} ACU.` });
      }
    } else if (meta.kind === 'membership' && meta.userId && meta.tier) {
      if (fresh) {
        const r = meta.mode === 'renew' ? renewMembership(meta.userId) : subscribeMembership(meta.userId, meta.tier, meta.billing || 'monthly');
        if (r.ok) pushNotification(meta.userId, { type: 'success', icon: '⭐', title: 'Travel+ active', body: `Your membership is ${meta.mode === 'renew' ? 'renewed' : 'live'} (${meta.billing === 'yearly' ? 'annual' : 'monthly'}) — enjoy your member benefits and ACU.` });
      }
    } else if (meta.kind === 'deposit' && meta.userId && meta.tier) {
      if (fresh) {
        const r = placeSearchDeposit({ userId: meta.userId, tier: meta.tier, searchId: meta.searchId || null, paymentIntent: event.data?.object?.payment_intent || null });
        if (r.ok) pushNotification(meta.userId, { type: 'success', icon: '🔎', title: 'Search deposit placed', body: `Your refundable ${meta.tier} search deposit is active — it comes straight off your booking when you travel.` });
      }
    } else if (meta.kind === 'pot' && meta.potId && meta.amountUSD) {
      // Travel-pot funding: credit the pot ONLY on the signed, paid event.
      if (fresh) {
        const r = contributeToPot(meta.potId, { name: meta.name || 'You', amountUSD: Number(meta.amountUSD) });
        if (r.ok && meta.userId) pushNotification(meta.userId, { type: 'success', icon: '💰', title: 'Pot topped up', body: `$${meta.amountUSD} added to your trip pot.` });
      }
    } else if (meta.kind === 'visa-fee' && meta.reservationId) {
      // The visa reservation SERVICE FEE was paid → mark paid + issue it (flight
      // hold, hotel book, deposit hold). Idempotent on the event id.
      if (fresh) {
        const paid = markVisaReservationPaid(meta.reservationId, { paymentRef: event.data?.object?.id, paymentIntent: event.data?.object?.payment_intent || null });
        // Only fulfil if THIS call flipped it to paid — never when it was already
        // paid (a reconcile beat us), so the deposit hold can't be placed twice.
        if (paid.ok && !paid.already) await fulfilVisaReservation(meta.reservationId);
      }
    } else if (meta.kind === 'visa-deposit' && meta.reservationId) {
      // The customer authorized (held, not charged) their refundable room deposit
      // via Checkout — record the manual-capture PaymentIntent so we can release
      // or capture it when the hotel is cancelled.
      if (fresh) {
        const pi = event.data?.object?.payment_intent || null;
        const r = setVisaDepositIntent(meta.reservationId, { paymentIntentId: pi, authorized: true });
        if (r.ok && meta.userId) pushNotification(meta.userId, { type: 'success', icon: '🏨', title: 'Room deposit authorized', body: 'Your refundable room deposit is held (not charged) — it\'s released once your hotel booking is safely cancelled.' });
      }
    } else if (meta.bookingId && String(meta.bookingId).startsWith('qr_')) {
      // A confirmed exact-quote was paid.
      markQuoteRequestPaid(meta.bookingId, { amount: baseMinor / 100, gateway: 'stripe', reference: event.data?.object?.id });
      if (meta.userId) pushNotification(meta.userId, { type: 'success', icon: '💳', title: 'Payment received', body: `Your ${(baseMinor / 100).toFixed(2)} payment is confirmed — your trip is booked at the exact quoted price.` });
    } else if (meta.bookingId) {
      const paymentIntent = event.data?.object?.payment_intent || null;
      // An instalment payment (routed here by /api/book/:id/pay in live mode)
      // carries its schedule index — record it AS an instalment and flip that
      // schedule row to paid, so the plan progresses exactly as the simulated
      // path does. A deposit / pay-in-full has no index and stays 'stripe-checkout'.
      const instalmentIndex = meta.instalmentIndex != null && meta.instalmentIndex !== '' ? Number(meta.instalmentIndex) : null;
      const paymentType = Number.isInteger(instalmentIndex) ? 'instalment' : 'stripe-checkout';
      const wbPaymentsBefore = (getBooking(meta.bookingId)?.payments || []).length;
      const booking = recordPayment(meta.bookingId, { type: paymentType, amount: baseMinor / 100, gateway: 'stripe', reference: event.data?.object?.id, paymentIntent, ...(Number.isInteger(instalmentIndex) ? { index: instalmentIndex } : {}) });
      // Only a genuinely-new payment drives fulfilment — a redelivered event
      // dedups in recordPayment and must NOT re-attempt to book the offer.
      const wbNewlyRecorded = !!booking && (booking.payments || []).length > wbPaymentsBefore;
      if (booking && Number.isInteger(instalmentIndex) && booking.instalment?.schedule?.[instalmentIndex]) {
        booking.instalment.schedule[instalmentIndex].status = 'paid';
      }
      // Store the PaymentIntent so a failed ticketing can actually refund it.
      if (booking && paymentIntent) booking.stripePaymentIntent = paymentIntent;
      if (booking && meta.userId) {
        pushNotification(meta.userId, { type: 'success', icon: '💳', title: 'Payment received', body: `Card payment of ${(baseMinor / 100).toFixed(2)} confirmed via Stripe — your booking is secured.` });
      }
      // CURATED DEAL: route to the Ops Fulfilment Desk (team books the real
      // supplier — manual now, API-ready later) ONLY when the fare is paid IN
      // FULL. On a deposit we reserve and wait — we never book a supplier, or
      // tell the customer their trip is confirmed, on a part-payment.
      if (booking && booking.sourceDealId) {
        if (bookingFullyPaid(booking)) {
          createDealFulfilment(booking);
          if (booking.userId) pushNotification(booking.userId, { type: 'success', icon: '🎟️', title: 'Booking confirmed', body: 'Your package is confirmed and paid — our team is finalising your booking with the supplier and will email your documents shortly.' });
        } else if (booking.userId) {
          pushNotification(booking.userId, { type: 'info', icon: '🎟️', title: 'Deposit received — trip reserved', body: 'Your deposit is in and your package is reserved at the price you locked. We finalise your booking with the supplier as soon as the balance is paid in full.' });
        }
      }
      // FULFILMENT: money is captured — issue the flight ticket (Duffel order),
      // book the hotel (Duffel Stays) and any activities. These three are
      // INDEPENDENT, so run them CONCURRENTLY: awaited before we ACK Stripe (a
      // detached promise dies on a serverless host), but in parallel so their
      // latencies don't SUM — a serial chain risked pushing the response past
      // Stripe's ~20s webhook timeout ("other errors" + retries). Each failure
      // is caught and routed to the ops desk / refund path, never left silent.
      if (booking && wbNewlyRecorded) {
        await Promise.allSettled([
          autoTicketFlight(booking).catch((e) => console.error('[ticketing]', e?.message || e)),
          autoBookStays(booking).catch((e) => console.error('[stays]', e?.message || e)),
          autoBookHotelbeds(booking).catch((e) => console.error('[hotelbeds]', e?.message || e)),
          autoBookActivities(booking).catch((e) => console.error('[activities]', e?.message || e)),
        ]);
        // Email last — it references the freshly-issued ticket/documents. Idempotent.
        try { await emailBookingConfirmation(booking); } catch (e) { console.error('[confirm-email]', e?.message || e); }
      }
    }
  }
  res.json({ received: true });
}));

// ---- Notifications --------------------------------------------------------
app.get('/api/notifications', safe((req, res) => {
  const user = currentUser(req);
  const items = listNotifications(user?.id);
  res.json({ notifications: items, unread: items.filter((n) => !n.read).length });
}));
app.post('/api/notifications/read', safe((req, res) => {
  const user = currentUser(req);
  res.json(markNotificationsRead(user?.id));
}));

// ---- Global Rewards & Influencer Programme --------------------------------
// Public programme catalogue — earning actions, redemption categories, tiers.
app.get('/api/rewards/catalog', safe((req, res) => {
  res.json({
    earnActions: Object.values(REWARD_ACTIONS),
    redeemCategories: REDEEM_CATEGORIES,
    tiers: Object.values(PARTNER_TIERS),
    aiGrowthTools: AI_GROWTH_TOOLS,
    referralAcu: REFERRAL_ACU,
    revshareCapGbp: REVSHARE_CAP_GBP,
    revshareUnlockReferrals: REFERRER_REVSHARE_UNLOCK,
  });
}));
// My partner dashboard (§4) — real-time, derived from the ledgers.
app.get('/api/rewards/me', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const dash = partnerDashboard(user.id);
  if (!dash) return res.status(404).json({ error: 'not-found' });
  res.json({ dashboard: dash });
}));
// AI Growth Engine (§creator tools): generate a marketing asset personalised
// with the creator's own referral link + live dashboard metrics. Signed-in only.
app.post('/api/rewards/growth', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const { tool, destination, platform, tone, variant } = req.body || {};
  if (!GROWTH_TOOL_KEYS.includes(tool)) return res.status(400).json({ error: 'unknown-tool', tools: GROWTH_TOOL_KEYS });
  // NO FREE AI: each generation is metered + gated by ACU balance (staff exempt).
  let acuCharged = 0; let acuBalance = user.acuBalance;
  if (!user.allAccess) {
    const s = spendAcu(user.id, AI_ACTION_ACU.growth, `growth:${tool}`);
    if (!s.ok) return res.status(402).json({ error: 'insufficient-acu', acuNeeded: AI_ACTION_ACU.growth, balance: typeof s.balance === 'number' ? s.balance : user.acuBalance, message: `Each AI Growth tool costs ${AI_ACTION_ACU.growth} ACU. Top up to continue.` });
    acuCharged = AI_ACTION_ACU.growth; acuBalance = s.balance;
  }
  const dash = partnerDashboard(user.id) || {};
  const ctx = { referralLink: dash.referralLink || `https://3jntravel.com/?ref=${user.referralCode || ''}`, referralCode: dash.referralCode || user.referralCode, name: user.name, followers: dash.followers, dashboard: dash };
  const result = generateGrowthContent(tool, { destination, platform, tone, variant: Number(variant) || 0 }, ctx);
  if (!result) return res.status(400).json({ error: 'generation-failed' });
  recordAudit({ actor: user.id, role: 'partner', action: 'growth.generated', entity: 'growth', entityId: tool, summary: `${tool}${destination ? ' · ' + String(destination).slice(0, 40) : ''}` });
  res.json({ result, acuCharged, acuBalance });
}));
// Apply to the influencer programme (§3).
app.post('/api/rewards/influencer/apply', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const { followers, handles } = req.body || {};
  res.json(applyInfluencer(user.id, { followers, handles }));
}));
// Earn ACU for a user-triggerable action (share itinerary, upload photo, etc.).
// Booking/completion/referral awards fire automatically server-side.
const USER_EARN_ACTIONS = new Set(['SHARE_ITINERARY', 'UPLOAD_PHOTO', 'PROFILE_VERIFIED']);
app.post('/api/rewards/earn', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const { action, token, bookingId } = req.body || {};
  if (!USER_EARN_ACTIONS.has(action)) return res.status(400).json({ error: 'action-not-user-triggerable' });
  // Pass the artifact evidence (share token / owned bookingId) and the client IP
  // so earnAcu can bind the reward to a real artifact and apply the per-IP cap.
  res.json(earnAcu(user.id, action, { evidence: { token, bookingId }, ip: clientIp(req) }));
}));
// Request a payout of pending commission (§4/§6).
app.post('/api/rewards/withdraw', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const { amountGbp, method } = req.body || {};
  res.json(requestWithdrawal(user.id, { amountGbp, method }));
}));
// Public leaderboard (§4). SECURITY: strip the raw partnerId — a real user id is
// a bearer credential under the header-auth model, so it must never leave a public
// endpoint. Ranks + names + stats only.
app.get('/api/rewards/leaderboard', safe((req, res) => {
  const board = rewardsLeaderboard(Number(req.query.limit) || 20).map(({ partnerId, ...row }) => row);
  res.json({ leaderboard: board });
}));
// Admin: review & decide influencer applications (§3/§6).
app.get('/api/admin/rewards/influencers', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ leaderboard: rewardsLeaderboard(100) });
}));
app.post('/api/admin/rewards/influencer/:userId/decide', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { approve, tier, standing } = req.body || {};
  res.json(decideInfluencer(req.params.userId, { approve, tier, standing }));
}));

// ---- Vendor Partner Programme ----------------------------------------------
// Public programme card: tiers, rates, examples, payout terms.
app.get('/api/vendors/programme', safe((req, res) => {
  res.json({
    platformFeePct: PLATFORM_FEE_RATE * 100,
    tiers: Object.values(VENDOR_TIERS).map((t) => ({
      key: t.key, name: t.name,
      commissionPct: Math.round(t.commissionRate * 100), bonusPct: Math.round(t.bonusRate * 100),
      platformKeepsPct: Math.round((PLATFORM_FEE_RATE - t.commissionRate) * 100),
      platformKeepsBonusPct: Math.round((PLATFORM_FEE_RATE - t.bonusRate) * 100),
      requiresRegistration: t.requiresRegistration, requiredDocs: t.requiredDocs || [],
      example: commissionSplit(1000, t.key),
    })),
    payouts: 'Automatic every Friday, after: sale confirmed · payment cleared · no refund/chargeback/fraud flag · booking validated · compliance passed.',
    topSellerBonus: '+1% for the following month — re-earned monthly.',
  });
}));
// Apply. The AI risk review runs immediately as a RECOMMENDATION only — the
// application lands in 'pending-review' for an admin to decide (a sanctions hit
// is the sole auto-reject). No code or commission until an admin approves.
app.post('/api/vendors/apply', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const { tier, displayName, contactEmail, phone, country, website, companyReg, identityDoc, addressProof, socialHandles, businessHistory, documents, consent } = req.body || {};
  // Enforce a REAL application at the boundary: the applicant must submit a display
  // name and consent to the terms/KYC. This is what stops an empty one-click
  // submission the risk agent would then "assess" on fabricated inputs.
  if (!String(displayName || '').trim()) return res.status(400).json({ ok: false, error: 'incomplete', message: 'Enter your business or display name to apply.' });
  if (!consent) return res.status(400).json({ ok: false, error: 'consent-required', message: 'Please confirm you agree to the partner terms and KYC checks.' });
  const r = applyVendor(user.id, { tier, displayName, contactEmail, phone, country, website, companyReg, identityDoc, addressProof, socialHandles, businessHistory, documents });
  res.status(r.ok ? 200 : 400).json(r);
}));
// My vendor portal (§5).
app.get('/api/vendors/me', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const dash = vendorDashboard(user.id);
  if (!dash) return res.status(404).json({ error: 'not-a-vendor' });
  res.json({ dashboard: dash });
}));
// FUND-FROM-EARNINGS: an approved vendor converts their own cleared commission
// into ACU to fund their working searches. Omit amountGbp to convert all of it.
app.post('/api/vendors/earnings/convert', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const r = convertVendorEarningsToAcu(user.id, req.body?.amountGbp);
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
app.get('/api/vendors/leaderboard', safe((req, res) => {
  // SECURITY: never expose the raw vendorId (a real user id = a bearer credential
  // under header auth). Public board shows names + sales only.
  const board = vendorLeaderboard(Number(req.query.limit) || 20).map(({ vendorId, userId, ...row }) => row);
  res.json({ leaderboard: board });
}));
// Vendor SERVICE LISTINGS: an approved vendor lists what they deliver
// (photographer/guide/driver/translator/restaurant) at their own price;
// the listing competes in real package searches for their city.
app.post('/api/vendors/services', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(addVendorService(user.id, req.body || {}));
}));
app.delete('/api/vendors/services/:id', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(removeVendorService(user.id, req.params.id));
}));
// Vendor JOBS: paid bookings of the vendor's services, waiting on delivery
// confirmation. Confirming creates the 90/10 earnings row (released the
// Friday AFTER the service date) and notifies the customer.
app.get('/api/vendors/jobs', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ jobs: listFulfilmentOrders().filter((o) => o.vendorId === user.id) });
}));
app.post('/api/vendors/jobs/:id/confirm', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const order = listFulfilmentOrders().find((o) => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'job-not-found' });
  if (order.vendorId !== user.id) return res.status(403).json({ error: 'not-your-job' });
  const ref = String(req.body?.ref || '').trim();
  if (!ref) return res.status(400).json({ error: 'confirmation-required', message: 'Enter your booking/confirmation reference for the customer.' });
  const done = completeFulfilmentOrder(order.id, { supplierRef: ref, completedBy: 'vendor' });
  if (!done.ok) return res.json(done);
  // Already completed → do NOT create a second earnings row (double-payout).
  if (done.already) return res.json({ ok: true, order: done.order, already: true });
  const sale = recordVendorServiceJob({ vendorId: user.id, bookingId: order.bookingId, orderId: order.id, priceGbp: order.sellGbp ?? order.sellPrice, serviceDate: order.serviceDate });
  res.json({ ok: true, order: done.order, earnings: sale.ok ? sale.sale : null });
}));
// Admin: applications queue, decisions, weekly payout run, top-seller award.
app.get('/api/admin/vendors', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ vendors: listVendors(req.query.status) });
}));
app.post('/api/admin/vendors/:userId/decide', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { approve, tier, status, reason } = req.body || {};
  const by = currentUser(req)?.id || 'admin';
  res.json(decideVendor(req.params.userId, { approve, tier, status, by, reason }));
}));
app.post('/api/admin/vendors/payout-run', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(runWeeklyVendorPayouts());
}));
app.post('/api/admin/vendors/top-seller', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(awardTopSellerBonus());
}));
app.post('/api/admin/vendors/sales/:saleId/flag', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json(flagVendorSale(req.params.saleId, (req.body || {}).flag));
}));

// ---- AI Support Concierge (chatbot + human escalation) --------------------
// Answers customer requests; escalates to a human ONLY when required (explicit
// request, refund/dispute, complaint/safety, or low confidence). Uses the
// signed-in user's latest booking as context when available.
// LIVE AUTO-REISSUE via Duffel Order Change. When a date change is confirmed on a
// real airline ticket, ask the carrier for the true change price, pay it, and let
// the airline reissue — then collect the 3JN fee + the real airline difference and
// issue the customer's new ticket. Returns { ok, collectedGbp } on success. ANY
// problem (carrier doesn't support online change, price in a different currency,
// pay error) returns { ok:false } and the booking stays on the MANUAL reissue path
// (ops ticket already raised) — a customer is never charged without a reissue.
// Auto-charge the customer's SAVED card for a booking-change total (3JN fee +
// airline fare difference). Returns { ok, paymentIntentId } when money is actually
// collected; { ok:false, reason } otherwise — the caller must NOT reissue on a
// failure. `zero` means there was nothing to collect (fee-free change).
async function collectChangeCharge(booking, amountGbp, note) {
  const minor = Math.round((Number(amountGbp) || 0) * 100);
  if (!(minor > 0)) return { ok: true, zero: true, paymentIntentId: null };
  if (!stripeEnabled()) return { ok: false, reason: 'card payments are not configured' };
  if (!booking.stripePaymentIntent) return { ok: false, reason: 'no saved card on file for this booking' };
  const cur = (booking.option?.pricing?.currency || 'GBP').toLowerCase();
  return chargeSavedCard({ originalPaymentIntentId: booking.stripePaymentIntent, amountMinor: minor, currency: cur, description: note || `3JN change — ${booking.id}`, metadata: { bookingId: booking.id, kind: 'change-charge' } });
}

async function attemptAutoReissue(booking) {
  const ful = booking.fulfilment || (booking.fulfilment = {});
  if (ful.ticketing !== 'reissue-pending' || ful.autoReissueAttempted) return { ok: false };
  ful.autoReissueAttempted = true; // once per pending change (failure → manual path)
  const orderId = ful.duffelOrderId || ful.holdOrderId;
  if (!orderId) return { ok: false };
  const fc = (booking.option?.components || []).find((c) => c.type === 'flight');
  const departISO = fc?.details?.outbound?.date;
  const returnISO = fc?.details?.inbound?.date || null;
  if (!departISO) return { ok: false };
  const bookingCode = String(booking.option?.pricing?.currency || 'GBP').toUpperCase();
  // SELECT the airline offer (the pinned exact-total the customer approved, or a
  // fresh quote) but DO NOT commit yet — we collect the customer's payment FIRST.
  const pinned = booking.pendingChangeFee?.airlineQuote || null;
  let sel = null; // { offerId, amountGbp, currency }
  if (pinned?.offerId && String(pinned.currency || '').toUpperCase() === bookingCode) {
    sel = { offerId: pinned.offerId, amountGbp: Math.max(0, Number(pinned.amountGbp) || 0), currency: pinned.currency };
  } else {
    const quote = await duffelOrderChangeQuote({ orderId, departISO, returnISO }).catch(() => ({ ok: false }));
    if (!quote.ok || !quote.offer) return { ok: false };
    // Only auto-collect when the airline price is in the booking's own currency, so
    // we never charge a wrongly FX-converted amount; otherwise fall back to manual.
    if (String(quote.offer.changeCurrency || '').toUpperCase() !== bookingCode) return { ok: false };
    const newAmt = Math.max(0, Math.round(Number(quote.offer.changeAmount) * 100) / 100);
    // If we promised an exact total, only auto-charge a re-quote within tolerance
    // (≤ £1 or 2%); a bigger move goes manual so we never exceed the approved price.
    if (pinned && Number.isFinite(Number(pinned.amountGbp))) {
      const tol = Math.max(1, Math.round(Number(pinned.amountGbp) * 0.02 * 100) / 100);
      if (Math.abs(newAmt - Number(pinned.amountGbp)) > tol) return { ok: false, priceMoved: true };
    }
    sel = { offerId: quote.offer.id, amountGbp: newAmt, currency: quote.offer.changeCurrency };
  }
  const feeGbp = Math.max(0, Number(booking.pendingChangeFee?.amountGbp) || 0);
  const totalGbp = Math.round((feeGbp + sel.amountGbp) * 100) / 100;
  // COLLECT FIRST — auto-charge the saved card for the 3JN fee + airline difference.
  // Never reissue (and never record a charge) unless the money is actually taken.
  const pay = await collectChangeCharge(booking, totalGbp, `Change reissue ${booking.id}`);
  if (!pay.ok && !pay.zero) return { ok: false, chargeFailed: true, reason: pay.reason || 'card declined' };
  // Paid → NOW reissue with the airline.
  const commit = await duffelOrderChangeCommit({ offerId: sel.offerId, amount: sel.amountGbp, currency: sel.currency, idempotencyKey: `oc:${booking.id}`, device: booking.device }).catch(() => ({ ok: false }));
  if (!commit.ok) {
    // We took the money but the airline reissue failed — refund at once so the
    // customer is NEVER charged without receiving the change.
    if (pay.ok && pay.paymentIntentId) { try { await createRefund({ paymentIntentId: pay.paymentIntentId }); } catch (e) { console.error('[change-refund]', e?.message || e); } }
    return { ok: false };
  }
  const airlineDiff = sel.amountGbp;
  const r = completeReissue(booking.id, { pnr: commit.orderChange.bookingReference || ful.pnr, ticketNumbers: commit.orderChange.ticketNumbers || [], fareDifferenceGbp: airlineDiff, agent: 'auto-duffel', paymentRef: pay.paymentIntentId || null, paymentCollected: true });
  if (!r.ok) return { ok: false };
  try { booking.confirmationEmailSent = false; await emailBookingConfirmation(booking); } catch (e) { console.error('[auto-reissue-email]', e?.message || e); }
  try { for (const t of listSupportTickets('open')) if (t.intent === 'ops-reissue' && t.bookingId === booking.id) resolveSupportTicket(t.id, { note: `Auto-reissued via Duffel — £${r.collected} charged to card`, agent: 'auto-duffel' }); } catch { /* best-effort */ }
  recordAudit({ actor: 'system', role: 'system', action: 'booking.auto-reissued', entity: 'booking', entityId: booking.id, summary: `Duffel order-change · £${r.collected} charged (fee + £${airlineDiff} airline)` });
  return { ok: true, collectedGbp: r.collected };
}
app.post('/api/support/chat', safe(async (req, res) => {
  const { message, history, hotelContext } = req.body || {};
  if (message != null && typeof message !== 'string') return res.status(400).json({ error: 'message-must-be-string' });
  const user = currentUser(req);
  // NO FREE AI — with a support exemption: general/pre-sales chat is metered, but
  // EXISTING-BOOKING SUPPORT is free (never charge a customer to sort out a booking
  // they've paid for, or to reach a human). Guests must still sign in.
  if (!user) return res.status(401).json({ error: 'auth-required', message: `Sign in to use the AI assistant — new accounts get ${SIGNUP_STARTER_ACU} free ACUs. Every AI action is funded by ACUs.` });
  // Classify cheaply (regex, no AI spend) to decide chargeable-vs-support BEFORE
  // doing the work, so we never run the AI for free when the balance can't cover it.
  const cls = classifySupport(message || '');
  const SUPPORT_INTENTS = new Set(['booking_status', 'change', 'cancel', 'refund', 'payment']);
  const ALWAYS_FREE = new Set(['human', 'complaint', 'safety']); // human handoff / emergencies — never charged
  const hasBooking = (() => { try { return listBookings(user.id).length > 0; } catch { return false; } })();
  const supportExempt = cls.escalate || ALWAYS_FREE.has(cls.key) || (SUPPORT_INTENTS.has(cls.key) && hasBooking);
  let assistantAcu = 0; let assistantBalance = user.acuBalance;
  if (!user.allAccess && !supportExempt) {
    const s = spendAcu(user.id, AI_ACTION_ACU.assistant, 'assistant');
    if (!s.ok) return res.status(402).json({ error: 'insufficient-acu', acuNeeded: AI_ACTION_ACU.assistant, balance: typeof s.balance === 'number' ? s.balance : user.acuBalance, message: `The AI assistant costs ${AI_ACTION_ACU.assistant} ACU per message for general questions (booking support is free). Top up to continue.` });
    assistantAcu = AI_ACTION_ACU.assistant; assistantBalance = s.balance;
  }
  // Deep, system-aware agent: resolves with the user's REAL bookings, payments,
  // e-tickets, wallet, rewards and visa rules; escalates only when a human must
  // authorise an action — and hands the human a full diagnostic. The recent
  // transcript keeps multi-turn requests (e.g. a booking change) coherent.
  const out = assist(message, user?.id, Array.isArray(history) ? history.slice(-8) : [], { hotelContext });
  // EXACT TOTAL BEFORE CONFIRM: when the assistant just QUOTED a date change on a
  // real Duffel order, ask the airline for the true change price NOW and show the
  // customer the exact total (3JN fee + real airline fare difference) instead of
  // "confirmed at re-issue". We PIN the priced offer onto the pending action so a
  // CONFIRM reissues at exactly the amount shown (with an expiry/tolerance guard).
  if (user && out.intent === 'change' && /reply\s+\*\*confirm\*\*/i.test(out.reply || '')) {
    for (const b of listBookings(user.id)) {
      const pa = b.pendingAction;
      if (!pa || pa.kind !== 'change' || pa.quote?.changes?.kind !== 'date') continue;
      const orderId = b.fulfilment?.duffelOrderId || b.fulfilment?.holdOrderId;
      if (!orderId) continue; // only a real Duffel order can be priced live
      const ch = pa.quote.changes;
      const q = await duffelOrderChangeQuote({ orderId, departISO: ch.newDate, returnISO: ch.newReturnDate || null }).catch(() => ({ ok: false }));
      if (!q.ok || !q.offer) break; // fare doesn't allow an online change → keep the "confirmed at re-issue" wording
      const code = (b.option?.pricing?.currency || 'GBP').toUpperCase();
      if (String(q.offer.changeCurrency || '').toUpperCase() !== code) break; // never show an FX-converted price
      const sym = b.option?.pricing?.symbol || '£';
      const feeGbp = Number(pa.quote.totalExtraGbp) || 0;
      const airlineDiff = Math.max(0, Math.round(Number(q.offer.changeAmount) * 100) / 100);
      const total = Math.round((feeGbp + airlineDiff) * 100) / 100;
      pa.airlineQuote = { offerId: q.offer.id, amountGbp: airlineDiff, currency: q.offer.changeCurrency, expiresAt: q.offer.expiresAt || null, quotedTotalGbp: total, at: new Date().toISOString() };
      const dmy = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || ''); };
      out.reply = `I can move your trip to ${dmy(ch.newDate)}${ch.newReturnDate ? ' → ' + dmy(ch.newReturnDate) : ''} on booking ${b.id}. The airline has priced this change right now:\n• 3JN change service fee: ${sym}${feeGbp.toFixed(2)}\n• Airline fare difference: ${sym}${airlineDiff.toFixed(2)}\n**Total to pay: ${sym}${total.toFixed(2)}** — the exact amount, confirmed with the airline.\n\nReply **CONFIRM** and your ticket is reissued immediately at this price. Nothing is charged until the new ticket is issued.`;
      break;
    }
  }
  // LIVE AUTO-REISSUE: if the customer JUST confirmed a date change on a real
  // airline ticket, try to complete it with the carrier now (Duffel Order Change)
  // — real price, real reissue. Scoped to the change confirmed in THIS message
  // (reissue requested in the last few seconds). On success we tell them the new
  // ticket is issued; any failure leaves the manual ops path untouched.
  if (user && out.resolved && /reissu/i.test(out.reply || '')) {
    const now = Date.now();
    for (const b of listBookings(user.id)) {
      const f = b.fulfilment;
      if (!f || f.ticketing !== 'reissue-pending' || f.autoReissueAttempted) continue;
      if (!f.reissueRequestedAt || (now - Date.parse(f.reissueRequestedAt)) > 20000) continue;
      const auto = await attemptAutoReissue(b).catch(() => ({ ok: false }));
      if (auto.ok) out.reply = `Done — the airline has reissued your ticket for your new dates. Your updated e-ticket and confirmation are in your Console and on their way by email. ${b.option?.pricing?.symbol || '£'}${Number(auto.collectedGbp).toFixed(2)} was charged (3JN change fee + the airline's real fare difference) — nothing was taken until the new ticket was issued.`;
      else if (auto.priceMoved) out.reply = `The airline's fare difference changed since I quoted it, so I haven't charged you. Our travel team will confirm the updated price with you before reissuing — nothing is taken until you approve it and the new ticket is issued.`;
      break;
    }
  }
  // A cancellation just flagged a refund due (operatorConfirm). Actually issue
  // it via Stripe when a captured PaymentIntent is on file — idempotent (guarded
  // by refundId). The in-module ops ticket remains the fallback if this can't
  // fire, so the customer is made whole either way.
  if (user && stripeEnabled()) {
    for (const b of listBookings(user.id)) {
      const f = b.fulfilment;
      if (f && f.needsRefund && f.refundGbp > 0 && !f.refundId && b.stripePaymentIntent) {
        const r = await createRefund({ paymentIntentId: b.stripePaymentIntent, amountMinor: Math.round(f.refundGbp * 100) }).catch(() => ({ ok: false }));
        if (r.ok) {
          f.refundId = r.refundId; f.refundedAt = new Date().toISOString(); f.needsRefund = false;
          const line = (b.payments || []).find((p) => p.type === 'refund' && p.status === 'pending');
          if (line) line.status = 'refunded';
          recordAudit({ actor: 'system', role: 'system', action: 'refund.issued', entity: 'booking', entityId: b.id, summary: `£${f.refundGbp} · ${r.refundId}` });
        }
      }
    }
  }
  // A booking change was just APPLIED (non-live booking → the itinerary document
  // is the deliverable). Email the customer their UPDATED document. The change fee
  // is only ever collected once the change is fulfilled, so this email always
  // reflects a real completed change — never a charge without a document.
  if (user) {
    for (const b of listBookings(user.id)) {
      if (!b.pendingChangeEmail) continue;
      const info = b.pendingChangeEmail;
      delete b.pendingChangeEmail;
      const to = b.leadTraveller?.email || b.lead?.email || getUser(user.id)?.email;
      if (!to || /@guest\.3jn$/.test(to)) continue;
      try {
        const sym = b.option?.pricing?.symbol || '£';
        const html = bookingDocument(b, { user: getUser(user.id), currencySymbol: sym });
        await sendMail({ to, subject: `Your updated 3JN booking — ${b.id}`, text: `Your booking ${b.id} has been updated: ${info.description}.${info.extraGbp > 0 ? ` A ${sym}${Number(info.extraGbp).toFixed(2)} change fee was applied.` : ''} Your updated itinerary is in this email and in your Console.`, html });
        recordAudit({ actor: 'system', role: 'system', action: 'booking.change-emailed', entity: 'booking', entityId: b.id, summary: `updated document emailed to ${to}` });
      } catch { /* email best-effort */ }
    }
  }
  // DURABILITY of a pending quote: on serverless the CONFIRM arrives as a SEPARATE
  // request that may land on another instance, so the quote (booking.pendingAction)
  // MUST be persisted before we answer — otherwise CONFIRM finds no pending action
  // and wrongly escalates to a human. The request middleware also flushes, but we
  // persist the affected booking(s) explicitly and uncapped here so a fresh quote
  // is guaranteed durable the instant the customer can reply CONFIRM.
  if (user && IS_SERVERLESS && isEnabled()) {
    try {
      const snap = flatSnapshot();
      const leaf = {};
      for (const b of listBookings(user.id)) {
        if (b.pendingAction || b.fulfilment?.ticketing === 'reissue-pending') {
          const k = `bookings/${b.id}`;
          if (snap[k]) leaf[k] = snap[k];
        }
      }
      if (Object.keys(leaf).length) await saveMerge(leaf);
    } catch (e) { console.error('[pending-persist]', e?.message || e); }
  }
  // LIVE AI VOICE (activates only when an AI provider key is set): for soft,
  // pre-sales/conversational intents, rewrite the deterministic reply in a warmer,
  // 3JN-specific voice — GROUNDED on the deterministic answer, instructed to invent
  // nothing, with that answer as the automatic fallback. Operational intents
  // (bookings, payments, visas, refunds, escalation, confirms) keep the
  // deterministic reply VERBATIM, so no customer-facing fact is ever model-authored.
  const SOFT_ASSISTANT_INTENTS = new Set(['info', 'greeting', 'booking_new']);
  if (!out.escalate && SOFT_ASSISTANT_INTENTS.has(out.intent) && aiConfigured('chiefOfStaff')) {
    try {
      const grounded = String(out.reply || '');
      const prompt = `A customer wrote to the 3JN Travel OS assistant:\n"""${String(message || '').slice(0, 1500)}"""\n\nThe system's grounded answer is:\n"""${grounded.slice(0, 1500)}"""\n\nRewrite the grounded answer in a warm, concise, professional 3JN voice (max ~90 words). Preserve every fact, number, instruction and link exactly; do NOT invent prices, availability, bookings, discounts or promises; do NOT add facts not present in the grounded answer. If nothing can be safely improved, return the grounded answer unchanged.`;
      const enh = await runText({ task: 'chiefOfStaff', prompt, localFn: () => grounded, context: { userId: user.id } });
      if (enh.text && enh.text.length <= 1200) out.reply = enh.text;
    } catch { /* keep the deterministic reply */ }
  }
  let ticket = null;
  if (out.escalate) {
    ticket = createSupportTicket({
      userId: user?.id, intent: out.intent, message, reason: out.reason,
      // Attach what the agent already established so the specialist starts warm.
      transcript: out.diagnostic ? [{ role: 'assistant-diagnostic', booking: out.diagnostic }] : [],
    });
  }
  res.json({
    reply: out.reply,
    intent: out.intent,
    resolved: out.resolved,
    escalated: out.escalate,
    reason: out.reason,
    ticketId: ticket?.id || null,
    handoff: out.escalate ? 'A 3JN travel specialist will follow up shortly.' : null,
    acuCharged: assistantAcu,
    acuBalance: assistantBalance,
  });
}));
// My support tickets (customer view).
app.get('/api/support/tickets', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ tickets: supportTicketsForUser(user.id) });
}));
// Admin queue: open escalations + resolve.
app.get('/api/admin/support/tickets', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  // Pull the LATEST tickets from the durable store first — otherwise this instance
  // serves its own stale in-memory list, so a ticket resolved (or created) on
  // another instance looks unresolved/absent here ("cleared items come back, new
  // ones don't show"). GETs don't hydrate by default, so do it explicitly.
  if (IS_SERVERLESS && isEnabled()) {
    try { const snap = await load(); if (snap) hydrate(snap); } catch { /* serve from memory */ }
  }
  res.json({ tickets: listSupportTickets(req.query.status) });
}));
app.post('/api/admin/support/tickets/:id/resolve', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const user = currentUser(req);
  res.json(resolveSupportTicket(req.params.id, { note: req.body?.note, agent: user?.name || 'admin' }));
}));
// OPS: one-click refund a booking's card payment from the console (closes the
// gap where a refund meant leaving the app for the Stripe dashboard). Refunds
// the booking's PaymentIntent — full amount, or a partial { amountGBP } — records
// the refund on the booking, and resolves the linked ops-refund ticket.
// Hotelbeds ops: retrieve a live booking by reference (mandatory cert operation)
// and cancel one (cert §6.2 + real customer cancellations). Admin-only.
app.get('/api/admin/hotelbeds/booking/:ref', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = await hotelbedsBookingDetail(req.params.ref);
  res.status(r.ok ? 200 : 502).json(r);
}));
app.get('/api/admin/hotelbeds/bookings', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = await hotelbedsBookingList({ from: req.query.from, to: req.query.to, clientReference: req.query.clientReference });
  res.status(r.ok ? 200 : 502).json(r);
}));
app.post('/api/admin/hotelbeds/cancel', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const user = currentUser(req);
  const { reference, simulate } = req.body || {};
  if (!reference) return res.status(400).json({ error: 'no-reference' });
  const r = await cancelHotelbedsBooking(reference, { simulate: simulate === true });
  if (r.ok && !simulate) recordAudit({ actor: user.id, role: 'admin', action: 'hotelbeds.cancelled', entity: 'hotelbeds-booking', entityId: reference, summary: `cancelled ${reference} (charge ${r.cancellationCharge} ${r.currency})` });
  res.status(r.ok ? 200 : 502).json(r);
}));
app.post('/api/admin/refund', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const user = currentUser(req);
  const { bookingId, amountGBP, ticketId } = req.body || {};
  const booking = bookingId ? getBooking(bookingId) : null;
  const paymentIntentId = booking?.stripePaymentIntent || req.body?.paymentIntentId;
  if (!paymentIntentId) return res.status(400).json({ error: 'no-payment-intent', message: 'No Stripe PaymentIntent on this booking — refund manually in Stripe.' });
  const amountMinor = amountGBP != null && Number(amountGBP) > 0 ? Math.round(Number(amountGBP) * 100) : null;
  const r = await createRefund({ paymentIntentId, amountMinor });
  if (!r.ok) return res.status(502).json({ ok: false, error: r.error || 'refund-failed', message: 'Stripe refund did not go through — check the PaymentIntent in Stripe.' });
  if (booking) {
    const sym = booking.option?.pricing?.symbol || '£';
    recordPayment(booking.id, { type: 'refund', amount: -(r.amount ? r.amount / 100 : (amountGBP || 0)), gateway: 'stripe', reference: r.refundId });
    const ful = (booking.fulfilment = booking.fulfilment || {}); ful.refundId = r.refundId; ful.needsRefund = false;
    recordAudit({ actor: user?.id, role: 'admin', action: 'refund.issued', entity: 'booking', entityId: booking.id, summary: `${sym}${(r.amount ? r.amount / 100 : amountGBP) || ''} refunded (${r.refundId})` });
  }
  if (ticketId) { try { resolveSupportTicket(ticketId, { note: `Refunded via console (${r.refundId})`, agent: user?.name || 'admin' }); } catch {} }
  res.json({ ok: true, refundId: r.refundId, status: r.status, amountGBP: r.amount ? r.amount / 100 : amountGBP });
}));
// OPS: complete an airline reissue — enter the NEW PNR + e-ticket number(s) (and
// any airline fare difference) after reissuing with the carrier. This collects the
// deferred change fee, stamps the ticket 'issued', emails the updated confirmation
// + PDF, and resolves the linked ops ticket. This is what actually gets the new
// ticket to the customer.
app.post('/api/admin/book/:id/complete-reissue', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const user = currentUser(req);
  const { pnr, ticketNumbers, fareDifferenceGbp, ticketId, collectedOffline } = req.body || {};
  const nums = Array.isArray(ticketNumbers) ? ticketNumbers : String(ticketNumbers || '').split(/[,\s]+/).filter(Boolean);
  const bk = getBooking(req.params.id);
  if (!bk) return res.status(404).json({ ok: false, error: 'not-found' });
  // Stale / already-reissued ticket → clear it from the queue instead of erroring
  // (orphan from an auto-reissue that completed, or the old whole-array clobber).
  if (bk.fulfilment?.ticketing !== 'reissue-pending') {
    const done = bk.fulfilment?.ticketing === 'issued' || bk.fulfilment?.ticketing === 'reissued';
    if (ticketId) { try { resolveSupportTicket(ticketId, { note: done ? 'Booking already reissued — stale ticket cleared.' : 'No reissue pending — ticket cleared.', agent: user?.name || 'admin' }); } catch { /* best-effort */ } }
    return res.json({ ok: true, alreadyReissued: true, cleared: true, message: done ? 'This booking was already reissued — the stale ticket has been cleared.' : 'This booking is not awaiting a reissue — the ticket has been cleared.' });
  }
  // COLLECT FIRST: auto-charge the customer's saved card for the 3JN fee + the
  // airline fare difference the ops desk entered. The new ticket is issued ONLY
  // after the money is taken — unless the ops desk ticks "collected offline"
  // (they took payment another way), which records the collection without a card
  // charge. Never issue a ticket while recording a charge that didn't happen.
  const fareDiff = Math.max(0, Number(fareDifferenceGbp) || 0);
  const feeGbp = Math.max(0, Number(bk.pendingChangeFee?.amountGbp) || 0);
  const totalGbp = Math.round((feeGbp + fareDiff) * 100) / 100;
  let paymentRef = null;
  if (totalGbp > 0 && !collectedOffline) {
    const pay = await collectChangeCharge(bk, totalGbp, `Change reissue ${bk.id}`);
    if (!pay.ok && !pay.zero) {
      return res.status(402).json({ ok: false, error: 'change-charge-failed', reason: pay.reason, feeGbp, fareDiff, totalGbp,
        message: `Couldn't auto-charge the customer's card (${pay.reason}). Collect £${totalGbp.toFixed(2)} and retry — or tick "collected offline" if you took payment another way.` });
    }
    paymentRef = pay.paymentIntentId || null;
  }
  const r = completeReissue(req.params.id, { pnr, ticketNumbers: nums, fareDifferenceGbp: fareDiff, agent: user?.name || 'admin', paymentRef, paymentCollected: true, collectionMethod: collectedOffline ? 'offline' : (paymentRef ? 'stripe' : 'none') });
  if (!r.ok) return res.status(400).json(r);
  // Email the UPDATED confirmation + PDF (reset the send-once flag so the reissue
  // gets its own confirmation with the new PNR/ticket).
  try { r.booking.confirmationEmailSent = false; await emailBookingConfirmation(r.booking); } catch (e) { console.error('[reissue-email]', e?.message || e); }
  if (ticketId) { try { resolveSupportTicket(ticketId, { note: `Reissued — PNR ${pnr || 'n/a'}, £${r.collected} ${collectedOffline ? 'collected offline' : 'charged to card'}`, agent: user?.name || 'admin' }); } catch { /* best-effort */ } }
  res.json(r);
}));

// ---- Guaranteed Holiday Lock — exposure + secure-flight completion ---------
// Portfolio exposure: what capital 3JN has at risk across instalment bookings, so
// the operator MANAGES exposure honestly (never magic). Read-only, admin-only.
app.get('/api/admin/exposure', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  if (IS_SERVERLESS && isEnabled()) { try { const snap = await load(); if (snap) hydrate(snap); } catch { /* serve from memory */ } }
  const all = allBookings();
  const summary = portfolioExposure(all);
  // How many days before departure the ops desk secures a locked flight live
  // (consolidator / fresh airline booking) — the point where fares stabilise.
  const SECURE_WINDOW_DAYS = Math.max(1, Number(process.env.SECURE_WINDOW_DAYS) || 21);
  const todayISO = new Date().toISOString().slice(0, 10);
  // The individual price-locked flights waiting to be secured (the work list),
  // enriched with WHEN each one needs action so ops works the queue by urgency.
  const pending = all
    .filter((b) => b.fulfilment?.ticketing === 'lock-scheduled')
    .map((b) => {
      const departISO = b.instalment?.departISO || (b.option?.components || []).map((c) => c.details?.outbound?.date).find(Boolean) || b.option?.dates?.checkIn || null;
      const dd = departISO ? daysUntil(departISO, todayISO) : null;
      const ex = bookingExposure(b);
      const gapGbp = Math.max(0, Math.round((ex.netCostGbp - ex.paidGbp) * 100) / 100);
      const paidInFull = gapGbp <= 0.01;
      // Due to secure when inside the window OR already fully funded / flagged ready.
      const dueToSecure = !!b.fulfilment?.readyToSecure || paidInFull || (dd != null && dd <= SECURE_WINDOW_DAYS);
      // Overdue: departure is within a week (or past) and still not secured.
      const overdue = dd != null && dd <= 7;
      // Escalation band (Rule 4): overdue ≤1d · urgent ≤3d · watch ≤7d · normal.
      const secureBand = dd == null ? 'normal' : dd <= 1 ? 'overdue' : dd <= 3 ? 'urgent' : dd <= 7 ? 'watch' : 'normal';
      return { ...ex, readyToSecure: !!b.fulfilment?.readyToSecure, symbol: b.option?.pricing?.symbol || '£', departDate: departISO, daysToDepart: dd, secureWindowDays: SECURE_WINDOW_DAYS, dueToSecure, overdue, secureBand, paidInFull, gapGbp };
    })
    // Soonest departure first (unknown dates sink to the bottom).
    .sort((a, b) => (a.daysToDepart ?? 1e9) - (b.daysToDepart ?? 1e9));
  summary.dueToSecureCount = pending.filter((p) => p.dueToSecure).length;
  summary.overdueCount = pending.filter((p) => p.overdue).length;
  summary.lockScheduledCount = pending.length;
  res.json({ summary, pending });
}));

// OPS: issue the e-ticket for a PRICE-LOCKED flight after securing it live
// (consolidator / fresh airline booking). Enter the airline PNR + e-ticket
// number(s); this stamps the ticket 'issued', emails the customer, and resolves
// the secure-flight work-order. No customer charge here — they already paid (or
// are paying) the locked price; this only records the fulfilment.
app.post('/api/admin/book/:id/issue-secured', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const user = currentUser(req);
  const { pnr, ticketNumbers, ticketId } = req.body || {};
  const b = getBooking(req.params.id);
  if (!b) return res.status(404).json({ ok: false, error: 'not-found' });
  const ful = (b.fulfilment = b.fulfilment || {});
  if (ful.ticketing === 'issued') return res.json({ ok: true, already: true, message: 'This booking is already ticketed.' });
  if (ful.ticketing !== 'lock-scheduled') return res.status(400).json({ ok: false, error: 'not-lock-scheduled', message: 'This booking is not awaiting flight securing.' });
  // RELEASE GATE: do NOT issue the e-ticket until the customer's balance is £0.
  // The final instalment falls due 7 days before departure, so a genuine booking
  // is fully paid by securing time. Blocking here stops a ticket ever being
  // released for a part-paid booking (the "paid 3/4, walk on the rest" abuse).
  if (!bookingFullyPaid(b) && req.body?.overrideUnpaid !== true) {
    const total = b.option?.pricing?.local?.total || 0; const paid = planPaid(b); const sym = b.option?.pricing?.symbol || '£';
    return res.status(409).json({ ok: false, error: 'balance-outstanding', message: `Balance not settled — ${sym}${Math.max(0, (total - paid)).toFixed(2)} outstanding. The e-ticket is only issued once the customer has paid in full.` });
  }
  const cleanPnr = pnr ? String(pnr).trim().toUpperCase().slice(0, 12) : null;
  if (!cleanPnr) return res.status(400).json({ ok: false, error: 'pnr-required', message: 'Enter the airline PNR from the secured booking.' });
  const nums = (Array.isArray(ticketNumbers) ? ticketNumbers : String(ticketNumbers || '').split(/[,\s]+/)).map((t) => String(t).trim()).filter(Boolean).slice(0, 20);
  ful.pnr = cleanPnr;
  if (nums.length) ful.ticketNumbers = nums;
  ful.ticketing = 'issued';
  ful.issuedAt = new Date().toISOString();
  ful.securedBy = user?.name || 'admin';
  recordAudit({ actor: user?.name || 'admin', role: 'admin', action: 'booking.secured-issued', entity: 'booking', entityId: b.id, summary: `price-locked flight secured · PNR ${cleanPnr} · ${nums.length} e-ticket(s)` });
  if (b.userId) pushNotification(b.userId, { type: 'success', icon: '🎫', title: 'Your ticket is issued', body: `Your flight is ticketed at your locked price — airline reference ${cleanPnr}. Your e-ticket is in your Console and on its way by email.` });
  try { b.confirmationEmailSent = false; await emailBookingConfirmation(b); } catch (e) { console.error('[secure-email]', e?.message || e); }
  try { const tid = ticketId || (listSupportTickets('open').find((t) => t.intent === 'ops-secure-flight' && t.bookingId === b.id)?.id); if (tid) resolveSupportTicket(tid, { note: `Flight secured & ticketed — PNR ${cleanPnr}`, agent: user?.name || 'admin' }); } catch { /* best-effort */ }
  res.json({ ok: true, booking: b });
}));

// ---- Visa Centre + Risk Intelligence Feed ---------------------------------
app.get('/api/visa/check', safe((req, res) => {
  res.json(visaCheck(req.query.nationality, req.query.destination));
}));
app.get('/api/risk/:destination', safe(async (req, res) => {
  const feed = riskFeed(req.params.destination);
  await enrichRiskLive(feed, req.params.destination);
  res.json(feed);
}));

// ---- 3JN VisaOS — AI visa decision engine ---------------------------------
app.post('/api/visaos/assess', safe((req, res) => {
  // The AI runs on submission, but its verdict is OFFICER-ONLY: the applicant
  // gets a receipt, never the score/band/recommendation. They learn the outcome
  // only when the officer RELEASES the decision.
  const assessment = assessVisa(req.body || {});
  const record = recordVisaApplication(assessment);
  res.json({
    ok: true, applicationId: record?.id || null, status: 'under-review',
    message: 'Application received. It is being reviewed by the embassy — you will be notified when a decision is issued.',
  });
}));

// ---- Global Visa Intelligence Framework -----------------------------------
// Applicant schema, document checklists, country modules and the full
// decision-ready assessment (checklist → verification → fraud → risk → decision).
app.get('/api/visa/framework', safe((req, res) => {
  res.json(visaFramework());
}));
app.post('/api/visa/checklist', safe((req, res) => {
  const { country, visaType, applicant } = req.body || {};
  res.json(buildChecklist({ country, visaType, applicant: applicant || {} }));
}));
// Validate the applicant record against a destination's requirements — the
// UK 10-year-history / US social-handle / declaration-detail rules — before
// documents are even uploaded. Returns missing fields + completeness %.
app.post('/api/visa/validate-applicant', safe((req, res) => {
  const { applicant, country } = req.body || {};
  res.json({ report: validateApplicant(applicant || {}, country || null) });
}));
app.post('/api/visa/assess-application', safe((req, res) => {
  const { applicant, country, visaType, providedDocuments } = req.body || {};
  const file = assessApplication({ applicant: applicant || {}, country, visaType, providedDocuments });
  const user = currentUser(req);
  // Persist the FULL application (information + documents + decision file). The
  // full file is OFFICER-ONLY: the applicant receives a receipt plus their own
  // checklist feedback (what's missing) — never the AI verdict or fraud checks.
  const record = recordVisaFile({ applicant, country, visaType, documents: providedDocuments || [], file, userId: user?.id });
  res.json({
    ok: true, applicationId: record.id, status: 'under-review',
    received: (providedDocuments || []).length,
    missingDocuments: file?.checklist?.missing || record.missingDocuments || [],
    message: 'Application received and under embassy review. You will be notified when the decision is issued.',
  });
}));

// Applicant: my submitted applications — REDACTED (own data + status only; the
// AI result and officer decision appear only after the officer releases it).
app.get('/api/visaos/my-applications', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ applications: listVisaApplicationsForUser(user.id).map(redactVisaForApplicant) });
}));

// Officer: release the decision to the applicant (only now do they find out).
app.post('/api/visaos/applications/:id/release', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  const result = releaseVisaDecision(req.params.id, currentUser(req)?.id);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// ---- Embassy / Government workspace (embassy or admin only) ----------------
app.get('/api/visaos/applications', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  res.json({ applications: listVisaApplications() });
}));
app.get('/api/visaos/applications/:id', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  const app = getVisaApplication(req.params.id);
  if (!app) return res.status(404).json({ error: 'not-found' });
  res.json({ application: app });
}));
app.post('/api/visaos/applications/:id/decide', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  const { decision, reason, secondApproverId, conditions } = req.body || {};
  const result = decideVisaApplication(req.params.id, { decision, reason, secondApproverId, conditions, officerId: currentUser(req)?.id });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// ---- Embassy governance: criteria, branding, language, fees, templates -----
// The embassy CONFIGURES how VisaOS works for its country; the AI proposes
// against those criteria; officers confirm/override with reasons + conditions.
app.get('/api/embassy/config', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  const country = req.query.country || currentUser(req)?.embassyCountry || 'DEFAULT';
  res.json({ config: getEmbassyConfig(country) });
}));
app.post('/api/embassy/config', safe((req, res) => {
  // POLICY IS EMBASSY-LEVEL: only the embassy (or admin) sets criteria, fees,
  // branding and templates. A CONSULATE processes applications UNDER that
  // policy — it can read the config but never change it.
  if (!requireRole(req, res, ['embassy', 'admin'])) return;
  const { country, ...patch } = req.body || {};
  res.json(saveEmbassyConfig(country || currentUser(req)?.embassyCountry || 'DEFAULT', patch, currentUser(req)?.id));
}));
// The AI proposal for one application, banded by THIS embassy's criteria.
app.get('/api/embassy/applications/:id/proposal', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  const application = getVisaApplication(req.params.id);
  if (!application) return res.status(404).json({ error: 'not-found' });
  const config = getEmbassyConfig(req.query.country || currentUser(req)?.embassyCountry || 'DEFAULT');
  res.json({ proposal: embassyProposal(application, config), templates: { refusalReasons: config.refusalReasons, approvalConditions: config.approvalConditions } });
}));
// Embassy-branded decision letter (in the embassy's configured language).
app.get('/api/visaos/applications/:id/letter', safe((req, res) => {
  const application = getVisaApplication(req.params.id);
  if (!application) return res.status(404).json({ error: 'not-found' });
  const user = currentUser(req);
  const isOfficer = user && (user.allAccess || ['embassy', 'consulate', 'admin'].includes(user.role));
  if (!isOfficer && application.userId !== user?.id) return res.status(403).json({ error: 'forbidden' });
  if (!application.embassyDecision) return res.status(409).json({ error: 'not-decided', message: 'No decision has been issued yet.' });
  // Applicants can only read the letter once the officer has RELEASED it.
  if (!isOfficer && !application.embassyDecision.released) {
    return res.status(409).json({ error: 'not-released', message: 'Your application is still under review — the decision has not been issued yet.' });
  }
  const config = getEmbassyConfig(application.country || application.applicant?.destination || 'DEFAULT');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(visaDecisionLetter(application, config));
}));
// Public visa fee card (the price the embassy set, by visa type).
app.get('/api/visa/fees', safe((req, res) => {
  const config = getEmbassyConfig(req.query.country || 'DEFAULT');
  res.json({ country: config.country, embassyName: config.embassyName, fees: config.fees });
}));

// ---- Visa support reservations (flight + hotel held for a visa file) --------
// Storefront pricing (member-aware). Public so applicants see the price first.
app.get('/api/visa/reservations/pricing', safe((req, res) => {
  // depositApplies is true only when hotels are auto-booked (a real sweepable
  // room exists to hold a deposit against). On the manual desk path no deposit is
  // taken, so the UI must not promise one.
  res.json({ ...visaDocPricing({ memberActive: membershipCurrent(currentUser(req)?.membership) }), depositApplies: visaAutoHotelEnabled() });
}));
// FULFIL a PAID visa reservation: auto-hold the flight (Duffel), auto-book the
// hotel (Hotelbeds, if enabled), and place the refundable room-deposit HOLD on
// the card saved by the fee payment. Every step fails safe to the manual Visa
// Desk. Called after payment (webhook) or immediately in simulation.
async function fulfilVisaReservation(rid) {
  const rec = getVisaReservation(rid);
  if (!rec || !rec.paid) return;
  try {
    const hasFlight = rec.items.some((i) => i.type === 'flight' && i.status !== 'ready');
    if (hasFlight && visaAutoHoldEnabled() && Array.isArray(rec.passengers) && rec.passengers.length) {
      const o = resolveOrigin(rec.origin); const d = resolveDestination(rec.destination) || resolveOrigin(rec.destination);
      if (o?.airport && d?.airport && !o.approxCode && !d.approxCode) {
        const hold = await issueVisaFlightHold({ originCode: o.airport, destCode: d.airport, departDate: rec.departDate, returnDate: rec.returnDate, travellers: rec.travellers, passengers: rec.passengers, contactEmail: rec.contact?.email, contactPhone: rec.contact?.phone });
        if (hold?.ok && hold.providerRef) applyVisaFlightHold(rec.id, hold);
      }
    }
    const hasHotel = rec.items.some((i) => i.type === 'hotel' && i.status !== 'ready');
    if (hasHotel && visaAutoHotelEnabled()) {
      const d = resolveDestination(rec.destination) || resolveOrigin(rec.destination);
      const checkOut = (() => { const t = new Date(`${rec.departDate}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + Math.max(1, rec.nights || 1)); return t.toISOString().slice(0, 10); })();
      if (d?.airport || d?.code || d?.hotelbedsDest) {
        const hb = await issueVisaHotelReservation({ destCode: d.hotelbedsDest || d.code || d.airport, checkIn: rec.departDate, checkOut, nights: rec.nights, adults: rec.travellers, guestName: rec.applicantName, maxRoomUSD: rec.roomDepositUSD || null });
        if (hb?.ok && hb.providerRef) applyVisaHotelBooking(rec.id, hb);
      }
    }
    // Refundable room deposit as a real HOLD — ONLY when the hotel was actually
    // auto-booked with a sweepable Hotelbeds ref. That guarantees a code-driven
    // release path (the cancel sweep releases the hold on clean cancellation).
    // On the manual Visa Desk path there is no hotelbedsRef and thus no automatic
    // release, so we must NOT hold a deposit we couldn't systematically return —
    // holding a customer's £40–200 with no release path is worse than not holding.
    const sweepableHotel = rec.items.find((i) => i.type === 'hotel' && i.hotelbedsRef && i.cancelBy);
    if (rec.roomDepositGbp > 0 && sweepableHotel && stripeEnabled() && !rec.depositAuthorized) {
      const saved = rec.feePaymentIntent || userSavedCardIntent(rec.userId);
      if (saved) {
        const auth = await authorizeSavedCard({ originalPaymentIntentId: saved, amountMinor: Math.round(rec.roomDepositGbp * 100), description: `3JN visa room deposit (refundable hold) — ${rec.id}`, metadata: { kind: 'visa-deposit', reservationId: rec.id, userId: rec.userId }, idempotencyKey: `visa-deposit-${rec.id}` }).catch(() => ({ ok: false }));
        if (auth.ok && auth.paymentIntentId) setVisaDepositIntent(rec.id, { paymentIntentId: auth.paymentIntentId, authorized: true });
      }
    }
  } catch { /* manual Visa Desk fallback */ }
}
// Order a reservation. When Stripe is live the £-fee is CHARGED first (Checkout,
// which also saves the card), and the reservation is issued only after payment
// (webhook → fulfilVisaReservation). In simulation it's issued immediately.
app.post('/api/visa/reservations', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const body = req.body || {};
  // FAIL CLOSED in production: a fee'd visa reservation must NEVER auto-issue for
  // free. Normally the fee is charged via Stripe Checkout (awaiting-payment). If a
  // production/LIVE_MODE deploy runs with Stripe misconfigured, stripeEnabled()
  // would be false and the simulation path would mark the order paid and queue
  // issuance with no money taken. Forcing awaitingPayment in LIVE_MODE makes the
  // order simply wait (unpayable until Stripe is fixed) instead of issuing free.
  const liveMode = process.env.LIVE_MODE === 'true';
  const result = orderVisaReservation(user.id, body, { awaitingPayment: stripeEnabled() || liveMode });
  if (!result.ok) return res.status(400).json(result);
  const rec = result.reservation;
  if (result.awaitingPayment) {
    // Charge the service fee via Checkout (saves the card for the deposit hold).
    const origin = `${req.protocol}://${req.get('host')}`;
    const co = await createCheckoutSession({
      amountMinor: Math.round(rec.feeGbp * 100), currency: 'gbp',
      description: `3JN visa reservation — ${rec.kind}`, userId: user.id, customerEmail: user.email,
      successUrl: `${origin}/visaos?visa_paid=${rec.id}&session_id={CHECKOUT_SESSION_ID}`, cancelUrl: `${origin}/visaos?visa_cancel=${rec.id}`,
      metadata: { kind: 'visa-fee', reservationId: rec.id, userId: user.id },
    }).catch(() => ({ ok: false }));
    if (!co.ok) return res.status(502).json({ ok: false, error: 'checkout-failed', message: 'Could not start payment. Please try again.' });
    if (co.sessionId) setVisaFeeSession(rec.id, co.sessionId); // recoverable if webhook + return both miss
    return res.json({ ...result, checkoutUrl: co.url });
  }
  // Simulation (no Stripe): issue immediately.
  await fulfilVisaReservation(rec.id);
  res.json({ ...result, reservation: getVisaReservation(rec.id) });
}));
// RECONCILE a visa reservation directly from its paid Checkout session — the
// safety net for when the Stripe webhook is delayed or misconfigured. Called on
// return from Checkout (?session_id={CHECKOUT_SESSION_ID}); needs no stored
// state, so it survives a serverless instance change. Idempotent with the
// webhook: markVisaReservationPaid + fulfil both no-op if already done.
app.post('/api/visa/reservations/:id/reconcile', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const rec = getVisaReservation(req.params.id);
  if (!rec) return res.status(404).json({ error: 'not-found' });
  if (rec.userId !== user.id && user.role !== 'admin') return res.status(403).json({ error: 'not-your-reservation' });
  if (rec.paid) return res.json({ reservation: rec, reconciled: false, already: true });
  const sessionId = (req.body || {}).sessionId;
  if (!sessionId || !stripeEnabled()) return res.json({ reservation: rec, reconciled: false });
  const s = await retrieveCheckoutSession(sessionId).catch(() => ({ ok: false }));
  if (!s.ok) return res.json({ reservation: rec, reconciled: false, error: s.error });
  if (!s.paid) return res.json({ reservation: rec, reconciled: false, pending: true });
  // SECURITY (fail CLOSED): the paid session must carry THIS reservation's id in
  // metadata AND cover at least the fee. Otherwise any cheap unrelated paid
  // session (a search deposit, an ACU top-up — none of which carry reservationId)
  // could be replayed here to fulfil a reservation for free while 3JN eats the
  // live Duffel/Hotelbeds supplier cost.
  if (s.metadata?.reservationId !== rec.id) {
    return res.status(409).json({ error: 'session-reservation-mismatch' });
  }
  if (!(Number(s.amountTotal) >= Math.round((rec.feeGbp || 0) * 100))) {
    return res.status(409).json({ error: 'session-amount-insufficient' });
  }
  const paid = markVisaReservationPaid(rec.id, { paymentRef: sessionId, paymentIntent: s.paymentIntent || null });
  if (paid.ok && !paid.already) await fulfilVisaReservation(rec.id);
  res.json({ reservation: getVisaReservation(rec.id), reconciled: true });
}));
// ADMIN safety sweep: reconcile any reservation stuck at 'awaiting-payment' by
// re-checking its stored Checkout session with Stripe. Catches the last-resort
// case where the webhook never fired AND the customer never returned. Safe to
// run anytime (idempotent) — e.g. a cron or a one-click ops button.
app.post('/api/admin/visa/reconcile-pending', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  if (!stripeEnabled()) return res.json({ ok: true, checked: 0, issued: 0, note: 'Stripe not configured.' });
  const pending = visaReservationsAwaitingPayment();
  let issued = 0;
  for (const rec of pending) {
    const s = await retrieveCheckoutSession(rec.feeCheckoutSession).catch(() => ({ ok: false }));
    // Fail CLOSED: exact reservation match AND the session must cover the fee.
    if (s.ok && s.paid && s.metadata?.reservationId === rec.id && Number(s.amountTotal) >= Math.round((rec.feeGbp || 0) * 100)) {
      const paid = markVisaReservationPaid(rec.id, { paymentRef: rec.feeCheckoutSession, paymentIntent: s.paymentIntent || null });
      if (paid.ok && !paid.already) { await fulfilVisaReservation(rec.id); issued += 1; }
    }
  }
  res.json({ ok: true, checked: pending.length, issued });
}));
// My reservations (download + status).
app.get('/api/visa/reservations', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ reservations: listVisaReservationsForUser(user.id) });
}));
app.get('/api/visa/reservations/:id', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const rec = getVisaReservation(req.params.id);
  if (!rec || rec.userId !== user.id) return res.status(404).json({ error: 'not-found' });
  res.json({ reservation: rec });
}));
// Ops/admin: the Visa Desk queue + deliver (issue the held reservation).
app.get('/api/admin/visa/reservations', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ reservations: listVisaReservations(req.query.status) });
}));
app.post('/api/admin/visa/reservations/:id/deliver', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const by = currentUser(req)?.id || 'ops';
  res.json(deliverVisaReservation(req.params.id, { ...(req.body || {}), by }));
}));
// Retry the automated flight hold for a stuck reservation. The order-time hold is
// skipped when passengers weren't seeded (older records) or a place didn't resolve
// to a precise airport. This seeds the applicant as passenger #1 when needed, then
// re-runs fulfilment — and when it still can't hold, returns WHY so ops knows
// whether to book manually or refund.
app.post('/api/admin/visa/reservations/:id/retry-hold', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const rec = getVisaReservation(req.params.id);
  if (!rec) return res.status(404).json({ error: 'not-found' });
  if (!rec.paid) return res.status(409).json({ ok: false, error: 'not-paid', reason: 'This reservation is still awaiting payment — nothing to hold yet.' });
  const seeded = ensureVisaPassengers(rec.id);
  await fulfilVisaReservation(rec.id);
  const after = getVisaReservation(rec.id);
  const flight = after.items?.find((i) => i.type === 'flight');
  const held = !!(flight && flight.status === 'ready' && flight.providerRef);
  let reason = null;
  if (flight && !held) {
    if (!visaAutoHoldEnabled()) reason = 'Automated holds are off (Duffel not enabled) — book the pay-later fare manually, then deliver the real PNR.';
    else if (!seeded && !(Array.isArray(after.passengers) && after.passengers.length)) reason = 'No passenger name on file to hold under.';
    else {
      const o = resolveOrigin(after.origin); const d = resolveDestination(after.destination) || resolveOrigin(after.destination);
      if (!o?.airport || o.approxCode) reason = `Origin "${after.origin}" didn't resolve to a precise airport — check the spelling.`;
      else if (!d?.airport || d.approxCode) reason = `Destination "${after.destination}" didn't resolve to a precise airport — check the spelling.`;
      else reason = 'No holdable (pay-later) fare was available for this route and date. Book the reservation manually and deliver the real PNR, or refund.';
    }
  }
  res.json({ ok: true, held, providerRef: flight?.providerRef || null, seededPassengers: seeded, reason, reservation: after });
}));
// Cancel & refund a reservation — the fee is returned to the card (when charged
// via Stripe) and the record is closed. For a reservation that couldn't be issued
// in time this is how we make the customer whole rather than leave them owed.
app.post('/api/admin/visa/reservations/:id/refund', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const by = currentUser(req)?.id || 'ops';
  const rec = getVisaReservation(req.params.id);
  if (!rec) return res.status(404).json({ error: 'not-found' });
  const reason = String(req.body?.reason || 'requested_by_customer');
  // Cancel any still-live auto-booked hotel first, so 3JN isn't left holding a room.
  const hotel = rec.items?.find((i) => i.type === 'hotel' && i.hotelbedsRef && i.status === 'ready');
  if (hotel) { try { await cancelVisaHotelAndSettle(rec.id, hotel.hotelbedsRef); } catch { /* still record the refund */ } }
  // Return the fee to the card when it was really charged (Stripe live).
  let refundRef = null; let stripeRefunded = false; let refundError = null;
  if (rec.paid && rec.feePaymentIntent && stripeEnabled()) {
    const r = await createRefund({ paymentIntentId: rec.feePaymentIntent, reason });
    if (r.ok) { refundRef = r.refundId; stripeRefunded = true; } else { refundError = r.error || 'refund-failed'; }
  }
  const out = refundVisaReservation(rec.id, { refundRef, reason, by, note: req.body?.note || null });
  res.json({ ...out, stripeRefunded, refundRef, refundError });
}));
// Cancel an auto-booked hotel reservation (after the visa decision) so 3JN is
// never charged for a room it held for a visa file.
app.post('/api/admin/visa/reservations/:id/cancel-hotel', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const rec = getVisaReservation(req.params.id);
  const hotel = rec?.items?.find((i) => i.type === 'hotel' && i.hotelbedsRef);
  if (!hotel) return res.status(404).json({ error: 'no-hotel-booking' });
  const out = await cancelVisaHotelAndSettle(req.params.id, hotel.hotelbedsRef);
  if (!out.ok) return res.status(502).json({ ok: false, error: out.error || 'cancel-failed' });
  res.json({ ok: true, reservation: out.reservation, charge: out.charge });
}));
// SAFETY SWEEP: cancel any auto-booked visa hotel whose free-cancel deadline is
// near, so a forgotten booking never bills 3JN. Call from a cron/schedule.
app.post('/api/admin/visa/reservations/sweep-cancellations', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const due = visaHotelsToCancel(null, Number(req.body?.bufferDays) || 2);
  const results = [];
  for (const d of due) {
    const out = await cancelVisaHotelAndSettle(d.id, d.hotelbedsRef);
    results.push({ id: d.id, cancelled: !!out.ok });
  }
  res.json({ ok: true, swept: results.filter((r) => r.cancelled).length, results });
}));

app.get('/api/visaos/probability', safe((req, res) => {
  res.json(approvalProbability(req.query.nationality, req.query.destination));
}));
app.get('/api/visaos/government', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  res.json({ analytics: govAnalytics() });
}));
// The module manifest: positioning, problems solved, SLA, promise and the
// per-agent forensic checklists — the GovTech sales sheet, from the engine.
app.get('/api/visaos/manifest', safe((req, res) => {
  res.json({ ...VISAOS_MANIFEST, agentChecks: AGENT_CHECKS, zeroTrust: ZERO_TRUST, antiCorruption: ANTI_CORRUPTION, digitalJourney: DIGITAL_JOURNEY, revenueModel: VISAOS_REVENUE_MODEL, travelOsIntegration: TRAVEL_OS_INTEGRATION });
}));
// Blockchain audit trail: tamper-evident hash chain of every visa event.
app.get('/api/visaos/audit-chain', safe((req, res) => {
  if (!requireRole(req, res, ['embassy', 'consulate', 'admin'])) return;
  res.json({ integrity: verifyVisaChain(), blocks: visaChainBlocks(Number(req.query.limit) || 20) });
}));

// ---- 3JN Host Marketplace ---------------------------------------------------
// End-to-end accommodation system: register first, then run your dashboard —
// publish properties, set prices, pause/resume, manage bookings and earnings.
// Verified listings appear in searches alongside hotels with 3JN reliability,
// the price guard and instalments wrapped around every stay. Hosting is free —
// hosts keep 100%; the guest pays the 10% service charge.
app.post('/api/host/register', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to register as a host.' });
  const r = registerHost(user.id, req.body || {});
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
// Update payout details from the dashboard (validated; re-verified before the
// next payout run; only masked details ever come back).
app.patch('/api/host/payout', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const r = updateHostPayout(user.id, req.body || {});
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
app.get('/api/host/dashboard', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to open your Host Dashboard.' });
  res.json(hostDashboard(user.id));
}));
app.patch('/api/host/listings/:id', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to manage your listings.' });
  const result = updateHostListing(user.id, req.params.id, req.body || {});
  if (!result.ok) return res.status(result.error === 'forbidden' ? 403 : 400).json(result);
  res.json(result);
}));
app.get('/api/host/bookings', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to see your reservations.' });
  res.json({ bookings: hostBookings(user.id) });
}));
app.post('/api/host/listings', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to become a host.' });
  const result = createHostListing(user.id, req.body || {});
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));
app.get('/api/host/listings', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to see your listings.' });
  res.json({ listings: listHostListings(user.id) });
}));
app.get('/api/host/earnings', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to see your hosting earnings.' });
  res.json(hostEarnings(user.id));
}));
// Public: a property's guest reviews (ratings + comments), newest first.
app.get('/api/host/listings/:id/reviews', safe((req, res) => {
  res.json({ reviews: hostListingReviews(req.params.id) });
}));
// Guest leaves a review for a hosted stay they booked (1–5★, once per booking).
app.post('/api/host/reviews', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to leave a review.' });
  const { bookingId, listingId, rating, comment } = req.body || {};
  const r = addHostReview({ bookingId, listingId: listingId || null, userId: user.id, rating, comment });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
// iCal EXPORT — the host's blocked dates as a .ics feed (paste into Airbnb/etc.).
app.get('/api/host/listings/:id/calendar.ics', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const r = hostCalendarICS(req.params.id, user.id);
  if (!r.ok) return res.status(r.error === 'forbidden' ? 403 : 404).json(r);
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
  res.send(r.ics);
}));
// iCal IMPORT — block dates from a pasted .ics (text only; no server-side fetch).
app.post('/api/host/listings/:id/calendar/import', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const r = importHostCalendarText(req.params.id, user.id, (req.body || {}).ics || '');
  if (!r.ok) return res.status(r.error === 'forbidden' ? 403 : 400).json(r);
  res.json(r);
}));
// LIVE iCal URL subscription — status / subscribe (+ first sync) / sync-now /
// unsubscribe. The fetch always goes through the SSRF-safe fetcher in the store.
app.get('/api/host/listings/:id/calendar/status', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const r = listingIcalStatus(req.params.id, user.id);
  if (!r.ok) return res.status(404).json(r);
  res.json(r);
}));
app.post('/api/host/listings/:id/calendar/subscribe', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const set = setListingIcalUrl(req.params.id, user.id, (req.body || {}).url || '');
  if (!set.ok) return res.status(set.error === 'forbidden' ? 403 : 400).json(set);
  if (!set.icalUrl) return res.json({ ok: true, unsubscribed: true }); // empty url = unsubscribe
  const sync = await syncListingIcal(req.params.id, user.id);
  res.json({ ok: true, icalUrl: set.icalUrl, sync });
}));
app.post('/api/host/listings/:id/calendar/sync', safe(async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const r = await syncListingIcal(req.params.id, user.id);
  if (!r.ok) return res.status(r.error === 'forbidden' ? 403 : 400).json(r);
  res.json(r);
}));
// Map / radius search — live verified stays near a city or lat/lng, with distance.
app.get('/api/stays/map', safe((req, res) => {
  const { city, lat, lng, radiusKm } = req.query || {};
  res.json(hostListingsNear({
    city: city || null,
    lat: lat != null && lat !== '' ? Number(lat) : null,
    lng: lng != null && lng !== '' ? Number(lng) : null,
    radiusKm: radiusKm != null && radiusKm !== '' ? Number(radiusKm) : 25,
  }));
}));

// ---- Disruption Agent: monitors booked flights, rebooks automatically ------
app.post('/api/book/:id/disruption', safe((req, res) => {
  // OWNERSHIP: this mutates a booking (rebooks/refunds) — owner or admin only.
  const booking = getBooking(req.params.id);
  if (!booking) return res.status(404).json({ error: 'not-found' });
  const user = currentUser(req);
  if (booking.userId && (!user || (booking.userId !== user.id && !user.allAccess && user.role !== 'admin'))) {
    return res.status(403).json({ error: 'not-your-booking' });
  }
  const force = req.body && 'force' in req.body ? !!req.body.force : null;
  res.json(runDisruptionGuard(req.params.id, force));
}));

// ---- Destination Marketplace add-ons: every trip is a basket ----------------
app.get('/api/marketplace/addons', safe((req, res) => {
  const destText = req.query.destination || 'Dubai';
  const dest = findDestination(destText) || { city: destText, code: destText };
  res.json({ addons: scanMarketplaceAddons(dest) });
}));

// ---- Admin: complimentary Elite x2 grants (max 5) ---------------------------
app.post('/api/admin/comp-elite', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const result = grantComplimentaryElite(currentUser(req).id, req.body?.email);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));
app.get('/api/admin/comp-elite', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ slotsUsed: compEliteCount(), slotsLeft: COMP_ELITE_LIMIT - compEliteCount(), limit: COMP_ELITE_LIMIT });
}));

// ---- OS Integration Map — proof that every part talks to every other part --
app.get('/api/os/integration-map', safe((req, res) => {
  res.json(osIntegrationMap());
}));

// ---- Price guard ----------------------------------------------------------
app.post('/api/book/:id/price-guard', safe((req, res) => {
  // OWNERSHIP: mutates a booking (price-guard rebook/refund) — owner or admin only.
  const target = getBooking(req.params.id);
  if (!target) return res.status(404).json({ error: 'not-found' });
  const user = currentUser(req);
  if (target.userId && (!user || (target.userId !== user.id && !user.allAccess && user.role !== 'admin'))) {
    return res.status(403).json({ error: 'not-your-booking' });
  }
  const { drift } = req.body || {};
  const event = runPriceGuard(req.params.id, typeof drift === 'number' ? drift : undefined);
  res.json({ event, booking: getBooking(req.params.id) });
}));

// ---- Reviews & supplier scoring ------------------------------------------
app.post('/api/reviews', safe((req, res) => {
  // Signed-in only: anonymous review submission let scripts move supplier/host
  // reliability scores and the public leaderboard at will. Tie every review to
  // a real account (and stamp it) so bulk manipulation is attributable.
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', message: 'Sign in to leave a review.' });
  const result = submitReview({ ...(req.body || {}), userId: user.id });
  // Reviews → Host Marketplace: guest voice moves listing reliability live.
  if (req.body?.supplier && syncHostReliabilityFromReviews(req.body.supplier) != null) bumpOSLink('review→host');
  res.json(result);
}));
app.get('/api/suppliers/leaderboard', safe((req, res) => {
  res.json({ leaderboard: leaderboard() });
}));

// ---- Merchant / white-label API key management ----------------------------
app.post('/api/merchant/keys', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const result = createApiKey(user.id, req.body || {});
  if (!result.ok) return res.status(403).json(result);
  res.json(result); // includes the full secret ONCE
}));

app.get('/api/merchant/keys', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ keys: listApiKeys(user.id) });
}));

app.delete('/api/merchant/keys/:keyId', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(revokeApiKey(user.id, req.params.keyId));
}));

// ---- White-label API revenue calculator (admin / partner only) -----------
app.get('/api/white-label/payout', safe((req, res) => {
  if (!requireRole(req, res, ['admin', 'partner'])) return;
  const volume = Number(req.query.volume) || 100000;
  res.json({ payout: whiteLabelPayout(volume), revenueStreams: REVENUE_STREAMS });
}));

// ---- Admin Super Control Centre (admin only) -----------------------------
// These expose platform-wide PII and financials, so every route is role-gated.
app.get('/api/admin/revenue', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ snapshot: revenueSnapshot(), revenueStreams: REVENUE_STREAMS });
}));

// Client-money safeguarding view: customer funds held (restricted) vs earned
// 3JN revenue vs the ring-fenced price-lock reserve. Honest §13 accounting.
app.get('/api/admin/client-money', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ ledger: clientMoneyLedger() });
}));

app.get('/api/admin/overview', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({
    overview: adminOverview(),
    revenueStreams: REVENUE_STREAMS,
    leaderboard: leaderboard(),
    gateway: gatewayStatus(),
    activity: adminActivity(20),
  });
}));

app.get('/api/admin/users', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ users: adminUsers() });
}));

// Admin: look up one user by email or id (for the manage-user panel).
app.get('/api/admin/user-find', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'no-query' });
  const u = q.includes('@') ? findUserByEmail(q) : getUser(q);
  if (!u) return res.status(404).json({ error: 'not-found', message: 'No user with that email or id.' });
  res.json({ user: getUser(u.id) });
}));
// Admin: grant/adjust a user's ACU balance ({ add } or { setTo }).
app.post('/api/admin/users/:id/acu', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const { add, setTo } = req.body || {};
  const r = adminAdjustAcu(req.params.id, { add: add != null ? Number(add) : null, setTo: setTo != null ? Number(setTo) : null });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
// Admin: set (or clear) a user's membership tier ({ tier: 'elite' | 'none' | ... }).
app.post('/api/admin/users/:id/membership', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const r = adminSetMembership(req.params.id, (req.body || {}).tier);
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));
// Admin: onboard/off-board a company onto a paid Business Travel plan.
// { company, seats, monthlyGBP } to set (grants the business role); { active:false } to end.
app.post('/api/admin/users/:id/corporate', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const b = req.body || {};
  const r = adminSetCorporatePlan(req.params.id, { company: b.company, seats: b.seats, monthlyGBP: b.monthlyGBP, active: b.active !== false });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));

app.get('/api/admin/bookings', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ bookings: adminBookings() });
}));

app.get('/api/admin/audit', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ audit: adminAudit(Number(req.query.limit) || 50) });
}));

// Per-channel breakdown of shared-trip performance (opens → searches → books).
app.get('/api/admin/attribution', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const days = Math.min(365, Math.max(0, Number(req.query.days) || 0));
  const sinceMs = days ? Date.now() - days * 86400000 : 0;
  res.json(shareAttribution({ sinceMs }));
}));

// ---- Autosave drafts ------------------------------------------------------
// SEC-6: a draft holds half-entered booking PII (name, passport). It MUST be
// per-account — an anonymous save landed in a single shared "anon:" bucket, so
// one visitor could read another visitor's draft. Require a signed-in account;
// the app always provisions one before the booking form, so real users are
// unaffected while the cross-session leak is closed.
app.put('/api/drafts/:key', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required', saved: false });
  const rec = saveDraft(user.id, req.params.key, (req.body || {}).payload);
  res.json({ saved: true, savedAt: rec.savedAt });
}));
app.get('/api/drafts/:key', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.json({ draft: null });
  res.json({ draft: getDraft(user.id, req.params.key) });
}));

// ---- BitriPay Merchant Portal ---------------------------------------------
app.post('/api/bitripay/links', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  const result = createPaymentLink(user.id, req.body || {});
  if (!result.ok) return res.status(403).json(result);
  res.json(result);
}));
app.get('/api/bitripay/links', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json({ links: listPaymentLinks(user.id), settlement: merchantSettlement(user.id) });
}));
app.post('/api/bitripay/links/:id/settle', safe((req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'auth-required' });
  res.json(settlePaymentLink(user.id, req.params.id));
}));

// ---- Business / Enterprise approvals (business / admin only) --------------
app.get('/api/business/approvals', safe((req, res) => {
  if (!requireRole(req, res, ['business', 'admin'])) return;
  res.json({ approvals: listApprovals(), bookings: adminBookings() });
}));
app.post('/api/business/approvals/:id', safe((req, res) => {
  if (!requireRole(req, res, ['business', 'admin'])) return;
  res.json(decideApproval(req.params.id, (req.body || {}).decision));
}));

// ---- Supplier Contract Manager (business / admin only) --------------------
app.get('/api/business/contracts', safe((req, res) => {
  if (!requireRole(req, res, ['business', 'admin'])) return;
  res.json({ contracts: listContracts() });
}));
app.post('/api/business/contracts', safe((req, res) => {
  if (!requireRole(req, res, ['business', 'admin'])) return;
  const user = currentUser(req);
  res.json({ contract: createContract(user?.id, req.body || {}) });
}));

// ---- AI Gateway status (which provider handles which task) ----------------
app.get('/api/ai/status', safe((req, res) => {
  res.json({ gateway: gatewayStatus() });
}));

// ---- Enterprise AI agents: Security, Ops, SEO, Marketing ------------------
app.get('/api/agents/security', safe((req, res) => res.json({ report: securityReport() })));
app.get('/api/agents/ops', safe((req, res) => res.json({ report: opsDiagnostics({ persistence: isEnabled(), email: isMailerEnabled() }) })));

// ---- Email capture + lifecycle agent (acquisition funnel) -----------------
// Top-of-funnel: capture an email for a "cheapest-date alert" on a destination.
// Low-friction on purpose (no ACU, no login) but bot-guarded (honeypot + email
// validation + per-IP rate limit; the Threat Shield already fronts every route).
app.post('/api/leads/subscribe', safe(async (req, res) => {
  const ip = clientIp(req) || 'unknown';
  const rl = rateLimitAuth(ip);
  if (!rl.ok) return res.status(429).json(rl);
  const body = req.body || {};
  // Honeypot: hidden fields only a bot fills in (the SSR form ships "company").
  // Silently accept (200) so the bot learns nothing, but store nothing.
  if (body.company || body.website || body.hp) return res.json({ ok: true, subscribed: true });
  const email = String(body.email || '').trim().toLowerCase();
  const destination = body.destination ? String(body.destination) : null;
  const origin = body.origin ? String(body.origin) : null;
  const source = body.source ? String(body.source) : 'landing';
  const result = captureLead({ email, destination, origin, source, ip });
  if (!result.ok) return res.status(400).json(result);
  // Send ONE welcome email on first capture (async; never blocks the response).
  if (result.created && isMailerEnabled()) {
    (async () => {
      try {
        const base = `${req.protocol}://${req.get('host')}`;
        const d = destination ? (findDestination(destination) || findDestination(`to ${destination}`)) : null;
        const fromGbp = d ? Math.round((((Number(d.flightBaseUSD) || 0) + (Number(d.hotelNightBaseUSD) || 0) * 5) * 0.79) / 10) * 10 : null;
        const planUrl = `${base}/?open=planner${destination ? `&q=${encodeURIComponent('flights and hotel to ' + destination)}` : ''}`;
        const unsubUrl = `${base}/api/leads/unsubscribe?token=${result.lead.unsub}`;
        const mail = leadWelcomeEmail({ destination, fromGbp, months: [], planUrl, unsubUrl });
        await sendMail({ to: email, subject: mail.subject, html: mail.html, text: mail.text });
      } catch { /* welcome email is best-effort */ }
    })();
  }
  res.json({ ok: true, subscribed: true, created: result.created });
}));
// One-click unsubscribe (GET so it works straight from an email link).
app.get('/api/leads/unsubscribe', safe((req, res) => {
  const r = unsubscribeLead(req.query.token);
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Unsubscribed</title><body style="font-family:system-ui;max-width:520px;margin:60px auto;padding:0 20px;text-align:center"><h1>✈ 3JN Travel OS</h1><p>${r.ok ? "You've been unsubscribed. You won't receive cheapest-date alerts anymore." : 'This unsubscribe link is invalid or already used.'}</p><p><a href="/">Back to 3JN</a></p></body>`);
}));
// Admin: list + stats for the lead funnel.
app.get('/api/admin/leads', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ stats: leadStats(), leads: listLeads({ status: req.query.status || 'active', limit: 2000 }) });
}));
// Lifecycle agent — send due cheapest-date alerts. Admin-triggerable; also runs
// automatically on the weekly scheduler tick (below). Gated on the mailer.
async function runLeadAlerts({ base, cadenceDays = 7, cap = 100 } = {}) {
  if (!isMailerEnabled()) return { ok: false, skipped: 'mailer-disabled', sent: 0 };
  const due = leadsDueForAlert({ cadenceDays, limit: cap });
  let sent = 0;
  for (const lead of due) {
    try {
      const d = findDestination(lead.destination) || findDestination(`to ${lead.destination}`);
      if (!d) { markLeadAlerted(lead.id); continue; }
      const fromGbp = Math.round((((Number(d.flightBaseUSD) || 0) + (Number(d.hotelNightBaseUSD) || 0) * 5) * 0.79) / 10) * 10;
      let marketMinGbp = null; let cheapestDate = null;
      // If live market data is on, try a real cheapest-window scan for this dest.
      try {
        if (marketDataEnabled()) {
          const originR = resolveOrigin('London') || { airport: 'LHR' };
          const start = new Date(); const end = new Date(Date.now() + 120 * 86400000);
          const scan = await cheapestDepartureInWindow({ destination: lead.destination }, lead.destination, originR, { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) });
          if (scan?.min) { marketMinGbp = Math.round(scan.min); cheapestDate = scan.dep; }
        }
      } catch { /* fall back to indicative price */ }
      const planUrl = `${base}/?open=planner&q=${encodeURIComponent('flights and hotel to ' + lead.destination)}`;
      const unsubUrl = `${base}/api/leads/unsubscribe?token=${lead.unsub}`;
      const mail = cheapestDateAlertEmail({ destination: lead.destination, fromGbp, marketMinGbp, cheapestDate, planUrl, unsubUrl });
      const r = await sendMail({ to: lead.email, subject: mail.subject, html: mail.html, text: mail.text });
      markLeadAlerted(lead.id);
      if (r.ok) sent += 1;
    } catch { markLeadAlerted(lead.id); }
  }
  if (sent) recordAudit({ actor: 'lead-agent', role: 'agent', action: 'lead.alerts-sent', entity: 'lead', entityId: 'batch', summary: `${sent} cheapest-date alert(s) sent` });
  return { ok: true, due: due.length, sent };
}
app.post('/api/agents/leads/run', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const base = `${req.protocol}://${req.get('host')}`;
  res.json(await runLeadAlerts({ base }));
}));
// Serverless-safe scheduler: the first request after the weekly window elapses
// fires the lead-alert batch (fire-and-forget, self-throttled). No cron needed;
// mirrors the Friday-payouts tick. Skipped entirely when the mailer is off.
let lastLeadAlertAt = 0;
const LEAD_ALERT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
function maybeRunLeadAlerts(req) {
  if (!isMailerEnabled()) return;
  const now = Date.now();
  if (now - lastLeadAlertAt < LEAD_ALERT_INTERVAL_MS) return;
  lastLeadAlertAt = now; // claim the slot BEFORE the async work so we fire once
  const base = `${req.protocol}://${req.get('host')}`;
  runLeadAlerts({ base }).catch(() => { /* best-effort; next window retries */ });
}
// ---- Weekly feature newsletter (to registered users) ----------------------
// Sends the densely-hyperlinked feature round-up to every registered user who is
// due (real email, opted in, not mailed within the cadence). Mirrors the lead
// agent: mailer-gated, capped per run, and idempotent via markUserNewslettered.
async function runFeatureNewsletter({ base, cadenceDays = 7, cap = 500 } = {}) {
  if (!isMailerEnabled()) return { ok: false, skipped: 'mailer-disabled', sent: 0 };
  const due = usersDueForNewsletter({ cadenceDays, limit: cap });
  let posts = [];
  try { posts = listPosts().slice(0, 4); } catch { /* blog optional */ }
  let sent = 0;
  for (const u of due) {
    try {
      const unsubUrl = `${base}/api/newsletter/unsubscribe?token=${u.unsub}`;
      const mail = featureNewsletterEmail({ name: u.name, base, referralCode: u.referralCode, unsubUrl, posts });
      const r = await sendMail({ to: u.email, subject: mail.subject, html: mail.html, text: mail.text });
      markUserNewslettered(u.id); // mark regardless — a bad address waits for next week, never a retry storm
      if (r.ok) sent += 1;
    } catch { markUserNewslettered(u.id); }
  }
  if (sent) recordAudit({ actor: 'newsletter-agent', role: 'agent', action: 'newsletter.sent', entity: 'user', entityId: 'batch', summary: `${sent} weekly feature newsletter(s) sent` });
  return { ok: true, due: due.length, sent };
}
// Admin: fire the newsletter now (manual trigger, same idempotency as the cron).
app.post('/api/agents/newsletter/run', safe(async (req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  const base = `${req.protocol}://${req.get('host')}`;
  res.json(await runFeatureNewsletter({ base, cap: Number(req.body?.cap) || 500 }));
}));
// Admin: newsletter audience stats.
app.get('/api/admin/newsletter', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ audience: newsletterAudience() });
}));
// One-click newsletter unsubscribe (GET so it works straight from an email link).
app.get('/api/newsletter/unsubscribe', safe((req, res) => {
  const r = unsubscribeUserNewsletter(req.query.token);
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Unsubscribed</title><body style="font-family:system-ui;max-width:520px;margin:60px auto;padding:0 20px;text-align:center"><h1>✈ 3JN Travel OS</h1><p>${r.ok ? "You've been unsubscribed from the weekly newsletter. Your account and booking emails are unaffected." : 'This unsubscribe link is invalid or already used.'}</p><p><a href="/">Back to 3JN</a></p></body>`);
}));
app.get('/api/agents/seo', safe((req, res) => res.json({ report: seoReport() })));
// SEO Autopilot: run the autonomous cycle (publish-if-due + link-graph health)
// and return the live state. Public GET is read-only-ish (it may publish the due
// post, same as a blog read), so keep it available for the admin dashboard.
app.get('/api/agents/seo/autopilot', safe((req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.json({ autopilot: seoAutopilot(Date.now(), base), linkGraph: linkGraphStats() });
}));
app.get('/api/agents/marketing', safe((req, res) => res.json({ report: marketingPlan() })));

// ---- Blog (AI-written, hyperlinked, shareable) ---------------------------
app.get('/api/blog', safe((req, res) => {
  ensureDailyPublish(); // autonomous daily publishing — lazy check on every read
  res.json({ posts: listPosts() });
}));
app.get('/api/blog/:slug', safe((req, res) => {
  const post = getPost(req.params.slug);
  if (!post) return res.status(404).json({ error: 'not-found' });
  // Attach the live "related posts" rail — dynamic internal links that keep the
  // link graph dense as the catalogue grows (rendered under the article) — plus
  // the on-page SEO score for this post.
  res.json({ post: { ...post, seoScore: blogSeoScore(post) }, related: relatedPosts(post, 6) });
}));
// View-count beacon. A POST (not the GET above) so the increment goes through
// the serverless persistence path — a GET is never saved, so counting there
// would lose every view. The client calls this once per reader (deduped locally).
app.post('/api/blog/:slug/view', safe((req, res) => {
  const views = recordBlogView(req.params.slug);
  if (views == null) return res.status(404).json({ ok: false, error: 'not-found' });
  res.json({ ok: true, views });
}));
// Admin-only: the blog body is public HTML, so untrusted callers must never
// reach the generator (stored-XSS vector). Content is also escaped in createPost.
app.post('/api/blog/generate', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  res.json({ post: createPost(req.body || {}) });
}));
// Admin: wipe + rebuild the whole journal with fresh intent-varied posts (also
// the manual trigger if the auto-migration hasn't run yet). Returns the new set.
app.post('/api/blog/reseed', safe((req, res) => {
  if (!requireRole(req, res, ['admin'])) return;
  regenerateBlog();
  res.json({ ok: true, posts: listPosts() });
}));

// ---- Public "white-label" partner endpoint (returns a package) -----------
// Demonstrates the API other businesses would integrate.
// Productised partner APIs (API_PRODUCTS catalogue prices each per call).
function partnerAuth(req) {
  const partnerKey = req.headers['x-partner-key'];
  const keyInfo = partnerKey ? useApiKey(partnerKey) : null;
  return { partner: keyInfo ? keyInfo.userId : (partnerKey ? 'invalid-or-revoked-key' : 'demo-partner'), authenticated: Boolean(keyInfo) };
}
app.post('/api/v1/itinerary', safe((req, res) => {
  const auth = partnerAuth(req);
  const r = plan({ text: req.body?.text || '', context: detectContext(req, {}), user: null, searchTier: 'smart' });
  res.json({ ...auth, product: 'itinerary-ai', itinerary: r.itinerary || null, stage: r.stage });
}));
app.post('/api/v1/visa-checklist', safe((req, res) => {
  const auth = partnerAuth(req);
  const { country, visaType, applicant } = req.body || {};
  res.json({ ...auth, product: 'visa-checklist', checklist: buildChecklist({ country, visaType, applicant: applicant || {} }) });
}));
app.post('/api/v1/group-quote', safe((req, res) => {
  const auth = partnerAuth(req);
  const r = plan({ text: req.body?.text || '', context: detectContext(req, {}), user: null, searchTier: 'smart' });
  res.json({ ...auth, product: 'group-quote', stage: r.stage, groupOrigins: r.intent?.groupOrigins || null, packages: r.stage === 'options' ? r.packages : null });
}));
app.post('/api/v1/savings', safe((req, res) => {
  const auth = partnerAuth(req);
  const r = plan({ text: req.body?.text || '', context: detectContext(req, {}), user: null, searchTier: 'deep' });
  res.json({ ...auth, product: 'travel-savings', stage: r.stage, priceDive: r.priceDive || null, farePrediction: r.farePrediction || null });
}));
app.post('/api/v1/hotels', safe((req, res) => {
  const auth = partnerAuth(req);
  const r = plan({ text: (req.body?.text || '') + ' hotel only', context: detectContext(req, {}), user: null, searchTier: 'smart' });
  const stays = r.stage === 'options' ? r.packages.options.map((o) => o.components.find((c) => c.type === 'hotel' || c.type === 'host')).filter(Boolean) : [];
  res.json({ ...auth, product: 'hotel-comparison', stage: r.stage, hotels: stays });
}));

app.post('/api/v1/esim', safe((req, res) => {
  const auth = partnerAuth(req);
  const r = plan({ text: `esim for ${req.body?.destination || req.body?.text || 'Dubai'}`, context: detectContext(req, {}), user: null, searchTier: 'smart' });
  const esims = r.stage === 'options' ? r.packages.options.flatMap((o) => o.components.filter((c) => c.type === 'esim')) : [];
  res.json({ ...auth, product: 'esim', stage: r.stage, esims });
}));

app.post('/api/v1/search', safe((req, res) => {
  const { text } = req.body || {};
  if (text != null && typeof text !== 'string') return res.status(400).json({ error: 'text-must-be-string' });
  const partnerKey = req.headers['x-partner-key'];
  // Validate a real issued key if supplied; otherwise allow the public demo.
  const keyInfo = partnerKey ? useApiKey(partnerKey) : null;
  const context = detectContext(req, {});
  // A valid partner key = a white-label contract — funding source 7 of the
  // Final Platform Rule.
  const result = plan({ text, context, user: null, searchTier: 'smart', usage: { whiteLabelContract: Boolean(keyInfo) } });
  res.json({
    partner: keyInfo ? keyInfo.userId : (partnerKey ? 'invalid-or-revoked-key' : 'demo-partner'),
    environment: keyInfo ? keyInfo.environment : 'demo',
    authenticated: Boolean(keyInfo),
    revenueShare: '90% partner / 10% 3JN',
    result,
  });
}));

// ---- SEO: robots.txt + dynamic sitemap.xml + RSS feed ----------------------
app.get('/robots.txt', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.type('text/plain').send(`User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`);
});
app.get('/sitemap.xml', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  const staticUrls = ['/', '/how-it-works', '/membership', '/visaos', '/marketplace', '/blog', '/destinations', '/why-3jn', '/api-portal']
    .map((u) => ({ u, changefreq: 'weekly', priority: u === '/' ? '1.0' : '0.7', lastmod: null }));
  // Blog posts carry a real <lastmod> from their publish date + higher crawl
  // priority — so search engines re-crawl fresh guides and index every one.
  const blogUrls = listPosts().map((p) => ({ u: `/blog/${p.slug}`, changefreq: 'weekly', priority: '0.6', lastmod: (p.publishedAt || '').slice(0, 10) || null }));
  // Programmatic destination landing pages — the organic-acquisition net. Each
  // is a real, data-grounded, indexable page targeting high-intent long-tail
  // demand ("cheap flights & hotels to <city>, pay monthly").
  const destUrls = destinationSlugs().map((s) => ({ u: `/destinations/${s}`, changefreq: 'weekly', priority: '0.7', lastmod: null }));
  // Programmatic route pages (origin → destination) — the highest-intent tail.
  const routeUrls = routeSlugs().map((s) => ({ u: `/flights/${s}`, changefreq: 'weekly', priority: '0.8', lastmod: null }));
  const flightsIndex = [{ u: '/flights', changefreq: 'weekly', priority: '0.7', lastmod: null }];
  const urls = [...staticUrls, ...flightsIndex, ...blogUrls, ...destUrls, ...routeUrls]
    .map(({ u, changefreq, priority, lastmod }) => `  <url><loc>${base}${u}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}<changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`)
    .join('\n');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`);
});
// RSS 2.0 feed for the journal — syndication channel (feed readers, aggregators,
// auto-posters). Regenerated from db.blog on every request, so it's always live.
app.get(['/blog.xml', '/rss.xml', '/feed.xml'], (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.type('application/rss+xml').send(blogRssFeed(base));
});

// Any unmatched /api/* route returns JSON (never HTML) so the frontend's JSON
// parsing never breaks on an error page.
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'not-found', path: req.path });
});

// ---- SEO server-side rendering (get found on Google) ----------------------
// The app is a client-rendered SPA, so a crawler fetching the raw HTML of an
// SPA route would see an empty shell with a duplicate <title> on every URL —
// nothing indexes. These routes render REAL HTML (unique title/description,
// canonical, Open Graph, JSON-LD, the actual body + internal links):
//   • The home route (/) serves the rendered page ONLY to crawlers/social
//     scrapers; humans fall through to the SPA landing (next()).
//   • Blog (/blog[/:slug]), destination (/destinations[/:slug]) and route
//     (/flights[/:slug]) pages are real, data-grounded pages served to EVERYONE
//     — hundreds of high-intent, interlinked pages the SPA never had. (Served to
//     human + crawler alike = not cloaking, and the only Vercel-safe way to get
//     the SSR to Googlebot, whose rewrites can't branch on user-agent.)
const seoBase = (req) => `${req.protocol}://${req.get('host')}`;
app.get('/', (req, res, next) => {
  if (!isCrawler(req)) return next();
  try { res.type('html').send(renderHome(seoBase(req))); } catch { next(); }
});
// Blog index + posts are real, server-rendered pages served to EVERYONE (human
// and crawler alike) — same as the destination/route landing pages. This is the
// only way the SSR reaches Googlebot on Vercel, where /blog* is routed to this
// function (crawler-gating here would be invisible to Vercel's UA-blind rewrites
// and humans would get the empty SPA shell). An unknown slug renders the blog
// index rather than falling through to a disk read (which isn't Vercel-safe).
app.get('/blog', (req, res, next) => {
  try { res.type('html').send(renderBlogIndex(seoBase(req))); } catch { next(); }
});
app.get('/blog/:slug', (req, res, next) => {
  try {
    const html = renderBlogPost(req.params.slug, seoBase(req));
    if (html) return res.type('html').send(html);
    return res.status(404).type('html').send(renderBlogIndex(seoBase(req)));
  } catch { next(); }
});
// Trust page — real page for humans AND crawlers.
app.get('/why-3jn', (req, res, next) => {
  try { res.type('html').send(renderWhy(seoBase(req))); } catch { next(); }
});
// Destination landing pages — real pages for humans AND crawlers.
app.get('/destinations', (req, res, next) => {
  try { res.type('html').send(renderDestinationIndex(seoBase(req))); } catch { next(); }
});
app.get('/destinations/:slug', (req, res, next) => {
  try {
    const html = renderDestinationPage(req.params.slug, seoBase(req));
    if (html) return res.type('html').send(html);
    return res.status(404).type('html').send(renderDestinationIndex(seoBase(req)));
  } catch { next(); }
});
// Programmatic route pages (origin → destination) — highest-intent long-tail.
app.get('/flights', (req, res, next) => {
  try { res.type('html').send(renderRouteIndex(seoBase(req))); } catch { next(); }
});
app.get('/flights/:slug', (req, res, next) => {
  try {
    const html = renderRoutePage(req.params.slug, seoBase(req));
    if (html) return res.type('html').send(html);
    return res.status(404).type('html').send(renderRouteIndex(seoBase(req)));
  } catch { next(); }
});
// Google Search Console HTML-file verification (the alternative to the meta
// tag). Set GOOGLE_VERIFICATION_FILE to the exact filename Google gives you
// (e.g. "google1234abcd.html") and this serves the body Google expects.
app.get(/^\/google[0-9a-f]+\.html$/i, (req, res, next) => {
  const want = String(process.env.GOOGLE_VERIFICATION_FILE || '').trim();
  const file = req.path.replace(/^\//, '');
  if (want && file.toLowerCase() === want.toLowerCase()) {
    return res.type('text/plain').send(`google-site-verification: ${file}`);
  }
  next();
});

// ---- Static frontend ------------------------------------------------------
const FRONTEND_DIR = path.join(__dirname, '..', '..', 'frontend');
const SHARED_DIR = path.join(__dirname, '..', '..', 'shared');
app.use(express.static(FRONTEND_DIR));
// Expose shared constants to the browser so frontend and backend never drift.
app.use('/shared', express.static(SHARED_DIR));

// SPA-ish fallback for the page routes.
app.get(['/how-it-works', '/api-portal', '/membership', '/console', '/admin', '/business', '/visaos', '/marketplace', '/blog', '/blog/:slug'], (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

// Global error handler — any error reaching here (e.g. malformed JSON body,
// payload too large) returns JSON for /api so the frontend never sees HTML.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[unhandled]', req.path, err?.message || err);
  if (req.path.startsWith('/api') || req.path.startsWith('/shared')) {
    return res.status(err.status || 500).json({ error: 'internal', message: String(err?.message || err) });
  }
  res.status(500).send('Internal Server Error');
});

// Initialise Firebase RTDB persistence (credential-gated; no-op offline). Load
// any saved state into the in-memory store, then keep it flushed.
if (process.env.NODE_ENV !== 'test') {
  initMailer();
  const p = initPersistence({});
  if (p.enabled) {
    // Accept writes only AFTER the load settles (resolve or reject) — hydrate()
    // replaces the collections wholesale, so any write before it is lost.
    // Expose the load as a promise so incoming writes can AWAIT it (no 503).
    storeReadyPromise = load().then((snap) => {
      if (snap && hydrate(snap)) console.log('[persist] restored store from Firebase RTDB');
    }).catch((e) => console.error('[persist] load failed:', e?.message || e))
      .finally(() => { storeReady = true; });
    // Belt-and-braces periodic + shutdown flush — for LONG-LIVED hosts (Cloud Run)
    // ONLY. On SERVERLESS it is a CLOBBER: a warm instance holds a snapshot of the
    // store from its cold start, so when its 15s timer (or a recycle) fires it
    // writes its now-STALE copy of EVERY record — including an old profile — over
    // the fresher record another instance just saved. Even though saveMerge is
    // per-record, it still overwrites the SAME key (users/<id>) with stale data.
    // That is the intermittent "my name/photo/cover didn't stick after reload" bug
    // (it stuck when no stale flush raced it, reverted when one did). Serverless
    // persistence is fully handled per-request — hydrate the latest store, mutate,
    // then merge ONLY the records this request changed — so the blanket flush is
    // both unnecessary and harmful there. Skip it entirely on serverless.
    // GATE on storeReady so an empty pre-hydrate store never overwrites good data.
    if (!IS_SERVERLESS) {
      const flushEvery = setInterval(() => { if (storeReady) saveMerge(flatSnapshot()); }, 15000);
      if (flushEvery.unref) flushEvery.unref();
      const flush = () => {
        if (!storeReady) { process.exit(0); return; } // load never finished — save nothing over good data
        saveMerge(flatSnapshot()).finally(() => process.exit(0));
      };
      process.on('SIGTERM', flush);
      process.on('SIGINT', flush);
    }
  } else {
    storeReady = true; // no persistence configured → nothing to load, ready now
  }
}

// Start a listener for local dev and Cloud Run / containers. Skip when running
// under Firebase Functions (FUNCTION_TARGET set) — there the function wrapper
// owns the lifecycle — during tests, and whenever this module is imported rather
// than run directly (e.g. the Vercel handler or a test importing `app`).
const PORT = process.env.PORT || 3000;
const isEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry && process.env.NODE_ENV !== 'test' && !process.env.FUNCTION_TARGET && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`\n  3JN Travel OS running → http://localhost:${PORT}\n`);
  });
  // Blog/SEO/Marketing agents publish autonomously every day.
  startPublishingLoop();
}

export { app };
export default app;
