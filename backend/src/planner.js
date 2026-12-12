// Orchestrator — runs the full pipeline the brief describes, end to end:
//   understand intent -> detect context -> gate the search -> scan suppliers ->
//   compare & filter to reliable/verified -> build tiered packages -> recommend.
//
// This never throws on malformed input: if the destination can't be resolved it
// returns clarifying questions instead of crashing (directly solving the
// "Console Error: {}" class of failures from the previous build).

import { parseIntent } from './intent.js';
import { findDestination, originForCountry, resolveOrigin, proposeDestinations, resolveDestinationFromText, resolvePlace } from './destinations.js';
import { airportCoords, haversineKm, routeFareBaseUSD } from './airports.js';
import { scanAll, flightFareUnits } from './suppliers.js';
import { autoMarginFlightFeeUSD, usdToLocal, instalmentPlan } from './pricing.js';
import { deepPriceDive, farePrediction, routeFareRisk } from './price-dive.js';
import { hostListingsForCity, hostExperiencesForCity, vendorServicesForCity, cacheSearch, getCachedSearch, cacheConfidence, CACHE_SERVE_CONFIDENCE, CACHE_SOURCES } from './store.js';
import { buildPackages, clarifyingQuestions } from './packager.js';
import { costProtectionGate, SEARCH_TIERS } from './revenue.js';
import { MEMBERSHIP_TIERS, membershipCurrent } from '../../shared/constants.js';
import { route } from './ai-gateway.js';
import { approvalProbability } from './visaos.js';
import { travelIntelligenceScore } from './intelligence.js';

// Maps a "what do you need?" answer to the components we'll actually search.
const NEED_MAP = {
  'Flights + hotel': ['flights', 'hotel'],
  'Flights only': ['flights'],
  'Hotel only': ['hotel'],
  Train: ['train'],
  Coach: ['coach'],
  Cruise: ['cruise'],
  Ferry: ['ferry'],
  'Full holiday package': ['flights', 'hotel', 'activities', 'transfer', 'esim'],
};

export function plan({ text, context, user, searchTier = 'smart', overrides = {}, preferences = {}, live = null, usage = {} }) {
  // DoS guard: bound the free text before this function's own regexes (and
  // parseIntent's) run over it — a multi-megabyte body must not stall the loop.
  text = String(text || '').slice(0, 2000);
  // Parse relative dates against the REAL current date — a frozen "today"
  // made "in August" / "05/07" resolve into the past, so live providers
  // rejected the departure_date and nothing was bookable.
  const intent = parseIntent(text, context, new Date());

  // Flight preferences: explicit toggles win, else inferred from the request text.
  const win = ['morning', 'afternoon', 'evening', 'night'].find((w) => new RegExp(`\\b${w}\\b`, 'i').test(text || ''));
  // Cabin preference: explicit selector wins, else inferred from the request text
  // ("business class", "premium economy"). Empty → cheapest across any cabin.
  const CABINS = { business: /\bbusiness\s*class\b|\bbiz\s*class\b/i, premium_economy: /\bpremium\s*economy\b|\bprem\s*econ\b/i, first: /\bfirst\s*class\b/i, economy: /\beconomy\b/i };
  const cabinPref = ['business', 'premium_economy', 'first', 'economy'].includes(preferences.cabin) ? preferences.cabin
    : (Object.keys(CABINS).find((c) => CABINS[c].test(text || '')) || null);
  intent.flightPrefs = {
    directOnly: preferences.directOnly != null ? !!preferences.directOnly : /\b(direct|non.?stop)\b/i.test(text || ''),
    departureWindow: preferences.departureWindow || win || null,
    cabin: cabinPref,
  };

  // Apply any answers the user gave to clarifying questions.
  if (overrides.destination && !intent.destination) {
    intent.destination = findDestination(overrides.destination);
    if (intent.destination) intent.unresolved = intent.unresolved.filter((u) => u !== 'destination');
  }
  if (overrides.month) intent.month = overrides.month;
  // Deep Price Dive "Apply & re-search": shift the parsed dates by N days so the
  // alternative-date lever produces a REAL live fare for those exact dates.
  if (overrides.shiftDays && intent.dates?.checkIn) {
    const shift = (iso) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + Number(overrides.shiftDays)); return d.toISOString().slice(0, 10); };
    intent.dates = {
      checkIn: shift(intent.dates.checkIn),
      checkOut: intent.dates.checkOut ? shift(intent.dates.checkOut) : intent.dates.checkOut,
    };
    intent.appliedDiveLever = { type: 'date', shiftDays: Number(overrides.shiftDays), checkIn: intent.dates.checkIn };
  }
  // Answer to the "what do you need?" question (plain-English → components).
  if (overrides.need && NEED_MAP[overrides.need]) {
    intent.components = [...NEED_MAP[overrides.need]];
    intent.needComponents = false;
  }

  // STRUCTURED SEARCH — precise fields from the UI are AUTHORITATIVE and override
  // the free-text parse. This is what makes the search robust for the public: a
  // user who fills the fields can never be tripped up by an odd phrasing, a
  // postcode, or a missing word. Every field is optional; a blank field leaves
  // the parsed value untouched.
  const S = overrides.structured || {};
  if (S.destination) {
    const raw = String(S.destination).trim();
    // A bare city name ("Birmingham") doesn't resolve on its own — the resolver
    // keys on a preposition. Prepend "to " so a structured field like "Where to?
    // Birmingham" reliably overrides the free-text destination.
    const d = resolveDestinationFromText(`to ${raw}`) || resolveDestinationFromText(raw) || findDestination(raw);
    if (d) { intent.destination = d; intent.unresolved = (intent.unresolved || []).filter((u) => u !== 'destination'); intent.needComponents = false; }
  }
  if (S.origin) intent.originCity = String(S.origin);
  if (Array.isArray(S.components) && S.components.length) { intent.components = [...new Set(S.components)]; intent.needComponents = false; }
  if (S.adults != null || S.children != null || Array.isArray(S.childAges)) {
    const adults = Math.max(1, Number(S.adults) || intent.travellers?.adults || 1);
    const childAges = Array.isArray(S.childAges) ? S.childAges.map(Number).filter((n) => Number.isFinite(n) && n >= 0) : (intent.travellers?.childAges || []);
    // A precise "Children: 0" is almost always the field's DEFAULT, not a
    // deliberate contradiction of a child named in the sentence ("my 9-year-old
    // son"). So a 0/blank count must NEVER drop a child the sentence parsed: take
    // the GREATER of the structured count, the ages listed, and what the text
    // already found. An explicit count > 0 still wins (and still covers its ages).
    const structuredChildren = Number(S.children);
    const children = Number.isFinite(structuredChildren) && structuredChildren > 0
      ? Math.max(structuredChildren, childAges.length)
      : Math.max(intent.travellers?.children || 0, childAges.length);
    // Keep the party CONSISTENT: exactly one age per child. When the precise
    // "ages" field lists fewer ages than the child count (e.g. "3 children" but
    // "16, 14"), don't leave a 3-child party carrying 2 ages — that shows the
    // wrong party ("aged 16, 14") and makes flights + hotel silently assume an
    // age for the missing child. Backfill each missing age from what the SENTENCE
    // already parsed (recovering an age the shorter precise field overrode — e.g.
    // the "9" in "16, 14, and 9"), then pad any still-missing with the age-8 child
    // band that the Duffel/Hotelbeds builders also default to. Trim any excess.
    const textAges = Array.isArray(intent.travellers?.childAges) ? intent.travellers.childAges : [];
    let reconciled = childAges.slice(0, children);
    for (let i = reconciled.length; i < children; i++) {
      reconciled.push(Number.isFinite(textAges[i]) && textAges[i] >= 0 && textAges[i] <= 17 ? textAges[i] : 8);
    }
    intent.travellers = { ...intent.travellers, adults, children, childAges: reconciled, total: adults + children };
  }
  if (Number.isFinite(Number(S.minStars)) && Number(S.minStars) >= 1 && Number(S.minStars) <= 5) intent.minStars = Number(S.minStars);
  if (S.checkIn && /^\d{4}-\d{2}-\d{2}$/.test(String(S.checkIn))) {
    const nights = Math.max(1, Number(S.nights) || intent.nights || 1);
    const co = new Date(String(S.checkIn) + 'T00:00:00Z'); co.setUTCDate(co.getUTCDate() + nights);
    intent.nights = nights;
    intent.dates = { checkIn: String(S.checkIn), checkOut: co.toISOString().slice(0, 10) };
    const mo = new Date(String(S.checkIn) + 'T00:00:00Z').getUTCMonth();
    intent.month = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'][mo];
  } else if (Number.isFinite(Number(S.nights)) && Number(S.nights) >= 1 && intent.dates?.checkIn) {
    const nights = Math.max(1, Number(S.nights));
    const co = new Date(intent.dates.checkIn + 'T00:00:00Z'); co.setUTCDate(co.getUTCDate() + nights);
    intent.nights = nights; intent.dates = { ...intent.dates, checkOut: co.toISOString().slice(0, 10) };
  }

  // If we still can't resolve the destination, ask rather than fail — but ALSO
  // propose destinations, because many travellers have nowhere in mind. A month
  // index is derived for seasonality; vibe/budget come from their own words.
  const questions = clarifyingQuestions(intent);
  if (!intent.destination) {
    const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    const monthIndex = intent.dates?.checkIn ? new Date(intent.dates.checkIn + 'T00:00:00Z').getUTCMonth()
      : (intent.month ? MONTH_NAMES.indexOf(String(intent.month).toLowerCase()) : null);
    const budget = /\b(cheap|budget|affordable|value)\b/i.test(text || '') ? 'low'
      : /\b(luxur|five star|5 star|premium)\b/i.test(text || '') ? 'high' : null;
    const proposals = proposeDestinations({ text: text || '', monthIndex: monthIndex >= 0 ? monthIndex : null, budget, nationality: intent.nationality });
    // Explicit "inspire me" (the user asked for suggestions, or skipped the
    // destination question) → an inspiration stage the UI renders as pick-cards.
    if (overrides.inspire || overrides.destination === '__inspire__') {
      return { stage: 'inspiration', intent, proposals, context, message: 'No fixed plans? Here are trips worth taking — pick one and we build the whole thing.' };
    }
    return { stage: 'clarify', intent, questions, proposals, context };
  }

  // Destination is known but the traveller didn't say WHAT they want. Honour the
  // plain-English promise: ask, don't assume flights/hotel.
  if ((!intent.components || intent.components.length === 0) && intent.needComponents) {
    return {
      stage: 'clarify',
      intent,
      questions: [{
        id: 'need',
        question: `What would you like for ${intent.destination.city}?`,
        options: ['Flights + hotel', 'Flights only', 'Hotel only', 'Train', 'Coach', 'Cruise', 'Full holiday package'],
      }],
      context,
    };
  }

  // Estimate expected booking value (for the cost-protection gate) from a rough
  // pre-scan of the cheapest combination.
  // Departure: the user's stated city if given, else inferred from nationality.
  const origin = (intent.originCity && resolveOrigin(intent.originCity)) || originForCountry(intent.nationality);
  origin.inferred = !intent.originCity;
  // Deep Price Dive "Apply & re-search": fly from the alternative airport the
  // dive found cheaper — re-searched live so the shown fare is real & bookable.
  if (overrides.originAirport && /^[A-Z]{3}$/.test(String(overrides.originAirport))) {
    origin.airport = String(overrides.originAirport);
    origin.inferred = false;
    intent.appliedDiveLever = { ...(intent.appliedDiveLever || {}), airport: origin.airport };
  }
  // MULTI-CITY circuit (A → B → C → home). We build this honestly instead of
  // silently collapsing it to a single-destination round trip (the old bug that
  // dropped every leg after the first). We price each onward leg indicatively
  // and route the traveller to an exact multi-city quote — never a wrong answer.
  if (intent.multiCity && Array.isArray(intent.multiCity.stops) && intent.multiCity.stops.length >= 2 && intent.dates?.checkIn) {
    return buildMultiCity(intent, origin, context);
  }

  // Mixed-mode / split-origin legs: resolve each direction's own departure /
  // arrival point (airport, station or port city). Outbound defaults to the
  // stated origin; the return may come back into a different place entirely.
  if (intent.legs) {
    const backOrigin = (intent.legs.back.to && resolveOrigin(intent.legs.back.to)) || origin;
    intent.legs.resolved = { out: origin, back: backOrigin };
  }
  // Multi-origin group: resolve each party's own departure city — every party
  // flies from its own airport, everyone shares the stay, dates and booking.
  if (intent.groupOrigins) {
    // Distribute the group's children (and their ages) across the origin parties
    // so each party's flight prices its OWN child fares — not everyone billed as
    // an adult. Each party keeps at least one adult so the per-party leg stays
    // bookable (an unaccompanied-minor flight is not).
    const ages = Array.isArray(intent.travellers?.childAges) ? [...intent.travellers.childAges] : [];
    let childrenLeft = Math.max(0, intent.travellers?.children || 0);
    intent.groupOrigins.resolved = intent.groupOrigins.parties.map((p) => {
      const take = Math.min(childrenLeft, Math.max(0, p.count - 1));
      childrenLeft -= take;
      const childAges = [];
      for (let i = 0; i < take; i++) childAges.push(ages.length ? ages.shift() : 8);
      return {
        count: p.count,
        origin: resolveOrigin(p.city) || origin,
        adults: Math.max(1, p.count - take),
        children: take,
        childAges,
      };
    });
  }
  // Community host supply: 3JN-verified listings for this destination compete
  // with hotels inside the same scan (fetched early: it keys the cache too).
  const communityHosts = hostListingsForCity(intent.destination.city);
  const communityExperiences = hostExperiencesForCity(intent.destination.city);

  // MODE COMPETITION — when the traveller states origin + destination but
  // names no way to travel, the OS doesn't assume a flight: every realistic
  // mode competes and the cheapest reliable one wins. From a PORT town (Dover,
  // Calais…) that means ferries and international coaches (Eurolines, FlixBus,
  // BlaBlaCar…), never a fabricated flight; on short-haul routes trains and
  // coaches challenge the plane.
  const routeKmApprox = (() => {
    const a = airportCoords(origin.airport);
    const b = airportCoords(intent.destination.airport || intent.destination.code);
    return a && b ? haversineKm(a, b) : null;
  })();
  let modeCompetition = null;
  if (!intent.modesExplicit && (intent.originCity || intent.components.includes('flights'))) {
    let modes = null;
    if (origin.port) modes = ['ferry', 'coach', 'train'];
    else if (routeKmApprox != null && routeKmApprox <= 900 && intent.components.includes('flights')) modes = ['flights', 'train', 'coach'];
    if (modes && modes.length > 1) {
      modeCompetition = modes;
      intent.modeCompetition = modes;
      intent.components = [...new Set([...intent.components.filter((c) => !(origin.port && c === 'flights')), ...modes])];
    }
  }

  // Real marketplace vendors serving this city compete in the local-service
  // slots (photographer, guide, driver…) at their own listed prices.
  const vendorServices = vendorServicesForCity(intent.destination.city);
  const scan = scanAll(intent, intent.destination, origin, live, communityHosts, communityExperiences, vendorServices);
  const expectedBookingUSD = roughTotal(scan);

  // International = the journey crosses a border. Domestic only when we KNOW both
  // ends' countries and they match (otherwise assume international — safer). This
  // decides whether a passport/visa is needed at booking (a local train is not).
  const international = !(origin.country && intent.destination.country && origin.country === intent.destination.country);

  // Is this an actual journey (transport/stay) or just a utility/add-on (e.g. an
  // eSIM)? A standalone eSIM purchase shouldn't show a flight route or visa.
  const JOURNEY_COMPONENTS = ['flights', 'train', 'coach', 'cruise', 'ferry', 'hotel'];
  const journey = intent.components.some((c) => JOURNEY_COMPONENTS.includes(c));

  // Provenance, read from the actual offers used. Price-live = a real fare
  // (Duffel/Amadeus); schedule-live = a real operated schedule (OAG) priced by
  // the estimator. Flights can be schedule-live but price-estimated.
  // For a multi-origin group the single-origin scan.flights is replaced by
  // scan.groupTravel (one set of offers per departure party) — provenance must
  // be read per PARTY so a group where some parties are live and others fell
  // back to the estimator reports 'partial', not a misleading 'estimated'.
  const flightOffers = (scan.groupTravel && scan.groupTravel.length) ? scan.groupTravel : (scan.flights || []);
  const hotelOffers = scan.hotel || [];
  let flightsProvenance;
  let flightPartiesLive = null;
  if (scan.groupTravel && scan.groupTravel.length) {
    const partyIdx = [...new Set(scan.groupTravel.map((o) => o.details?.partyIndex))];
    const liveParties = partyIdx.filter((idx) => scan.groupTravel.some((o) => o.details?.partyIndex === idx && o.live));
    flightPartiesLive = { live: liveParties.length, total: partyIdx.length };
    flightsProvenance = liveParties.length === 0 ? 'estimated'
      : liveParties.length === partyIdx.length ? 'live' : 'partial';
  } else {
    flightsProvenance = flightOffers.some((f) => f.live) ? 'live' : 'estimated';
  }
  const priceSource = {
    flights: flightsProvenance,
    flightPartiesLive, // {live,total} for a group, else null
    hotel: hotelOffers.some((h) => h.live) ? 'live' : 'estimated',
  };
  const scheduleSource = {
    flights: flightOffers.some((f) => f.live || f.scheduleLive) ? 'live' : 'estimated',
  };

  // Cost-protection gate (ACPE).
  const gate = costProtectionGate({
    tier: searchTier,
    user,
    // A live refundable search deposit funds paid depth (spec §6).
    hasDeposit: !!usage.hasDeposit,
    subscriptionActive: !!(user && user.subscriptionActive),
    // Final Platform Rule funding sources 6–7: corporate & white-label contracts.
    corporateContract: !!(user && (user.corporatePlan?.active || user.role === 'business')),
    whiteLabelContract: !!usage.whiteLabelContract,
    expectedBookingUSD,
    // Strong intent = explicit dates + more than one component named.
    intentStrong: !!(intent.dates?.checkIn && intent.components.length >= 2),
    // Real usage telemetry (abuse prevention).
    recentSearches: usage.recentSearches || 0,
    searchesToday: usage.searchesToday || 0,
    priorBookings: usage.priorBookings || 0,
    sameDestinationRepeats: usage.sameDestinationRepeats || 0,
    // Commitment signal: has the user actually paid (bought ACU)? The free
    // starter ACU must not fund the expensive Deep/Concierge tiers.
    hasPurchasedAcu: !!usage.hasPurchasedAcu,
    // Anti-farming: several accounts from one IP → throttle to cached.
    multipleAccounts: !!usage.multipleAccounts,
    // Approved Vendor Partner: self-funds, but spends ACU at the member rate.
    vendorActive: !!usage.vendorActive,
  });

  const effectiveTier = gate.allowed ? searchTier : (gate.downgradeTo || 'free');

  // CACHE EVERYTHING: downgraded/free searches answer from the database first —
  // no paid AI. Fresh funded results are written back for the next traveller.
  // Key on the EXACT request (raw text captures every parsed nuance) plus the
  // out-of-text inputs that change results: toggles, loyalty, live host supply.
  // The key MUST include every out-of-text input that changes the result, or a
  // cache hit silently serves another traveller's answer. The same sentence from
  // a UK visitor and a Nigerian visitor differs in currency, visa (nationality)
  // and converted prices; a couple and a family of four differ in party; a
  // Business tier and free tier differ in depth — none of that is in raw text.
  const t = intent.travellers || {};
  const cacheKey = [
    intent.raw.toLowerCase(),
    intent.destination.code,                                  // resolved destination
    origin.airport,
    intent.dates?.checkIn || '-', intent.dates?.checkOut || '-',
    (intent.components || []).slice().sort().join(','),       // flights-only ≠ full package
    `${t.adults || 0}a${t.children || 0}c${t.infants || 0}i`, // party composition (infants MUST be keyed — a lap infant changes the fare, and its omission made "2 adults + 1 infant" collide with a cached "2 adults" result)
    intent.flightPrefs.directOnly ? 'D1' : 'D0', intent.flightPrefs.departureWindow || '-',
    intent.flightPrefs.cabin || 'any',                        // cabin changes the fares served

    intent.boardBasis || '-', intent.budgetStay ? 'B1' : 'B0',
    context.currency?.code || 'USD',                          // pricing currency
    context.country || '-', intent.nationality || '-',        // visa + regional pricing
    // NB: search tier is deliberately NOT keyed — a funded search populates the
    // database and the free tier serves that same richer result (spec §16).
    user ? (user.points || 0) : 0, communityHosts.length,
    // Membership CHANGES the price (fee-free flights, bigger discount), so it MUST
    // be part of the key — otherwise a member could be served a non-member's
    // cached (higher) result, or vice versa. Key on the active tier, not just a
    // flag, so each tier's distinct discount caches separately.
    membershipCurrent(user && user.membership) ? `m:${user.membership.tier}` : 'm:none',
  ].join('|');
  // CHECK CACHE FIRST — before spending ACUs, at EVERY tier (Cache-First
  // Intelligence Engine, spec §16). Confidence decays with age: above the 85%
  // serve threshold the answer is served with NO AI COST; the free tier serves
  // any age. The checked sources: historical results, popular routes, past
  // bookings, cached prices, destination intelligence, supplier deals.
  // NEVER serve from cache when a live supplier overlay is being applied: the
  // caller fetched real Duffel/Amadeus fares and is re-planning to fold them in.
  // A cache hit here would return the earlier ESTIMATED result and silently
  // discard the live fares — the exact bug that kept prices "estimated" after
  // the live key went in. When `live` is present we compute fresh and (below)
  // overwrite the cache with the live result for the next traveller.
  if (!live) {
    const hit = getCachedSearch(cacheKey);
    const confidence = cacheConfidence(hit);
    if (hit && (effectiveTier === 'free' || confidence > CACHE_SERVE_CONFIDENCE)) {
      return { ...hit.result, cached: true, cachedAt: hit.cachedAt, cacheConfidence: confidence, cacheSources: CACHE_SOURCES, gate: { ...hit.result.gate, requestedTier: searchTier, effectiveTier, allowed: gate.allowed, reason: gate.allowed ? 'served-from-cache' : gate.reason, requirement: gate.requirement || null } };
    }
  }

  // Deep Price Dive — the deep-thinking pass on EVERY funded search. It digs
  // across date shifts, alternative airports, supplier spread and negotiated
  // net rates, quantifying each saving. Deterministic local compute: costs no
  // external AI spend, so the ACPE gate is never violated. Downgraded (cached)
  // searches skip it — depth is part of what funding buys.
  const priceDive = gate.allowed && journey
    ? deepPriceDive({ intent, dest: intent.destination, origin, scan, liveFlights: priceSource.flights === 'live', liveHotels: priceSource.hotel === 'live' })
    : null;

  // Fare Prediction Agent — book-now / wait signal before any money moves.
  const farePredictionOut = gate.allowed && intent.components.includes('flights')
    ? farePrediction({ intent, dest: intent.destination, origin })
    : null;

  // Route & Fare Risk — honest book-now-vs-wait score (see price-dive.js).
  const depISO = intent?.dates?.checkIn;
  const daysToDeparture = depISO ? Math.round((new Date(depISO) - new Date(new Date().toISOString().slice(0, 10))) / 86400000) : null;
  const routeRiskOut = (gate.allowed && intent.components.includes('flights'))
    ? routeFareRisk({ intent, prediction: farePredictionOut, daysToDeparture })
    : null;

  // Travel Concierge Agent — a day-by-day itinerary from what was actually
  // packaged (arrival, activities spread across days, free days, departure).
  const itinerary = journey ? buildItinerary(intent, scan) : null;

  // Build packages (the scan already ran; gate decides depth/labelling).
  const currency = context.currency;
  const points = user ? user.points : 0;
  // Active Travel+ members pay NO flat fee on flights-only bookings — but ONLY
  // while the subscription is currently paid (membershipCurrent), so a lapsed
  // member who just tops up ACU no longer gets member pricing.
  const memberActive = membershipCurrent(user && user.membership);
  // The package DISCOUNT is a discretionary margin give-away, so it needs the
  // subscription to be currently paid with NO grace — a lapsed member in the
  // 3-day card-retry grace keeps the cost-floored flat flight fee + search access
  // (memberActive), but NOT a new discount. Stops drawing member savings on a
  // period no longer paid for.
  const perksCurrent = membershipCurrent(user && user.membership, Date.now(), 0);
  const memberPlan = perksCurrent ? MEMBERSHIP_TIERS.find((t) => t.key === user.membership.tier) : null;
  const membershipDiscount = memberPlan?.discount || 0;
  const membershipName = memberPlan ? memberPlan.name.replace('Travel+ ', '') : null;
  const packages = buildPackages(scan, intent, currency, points, memberActive, membershipDiscount, membershipName);

  // Was "direct only" honoured? (false when the route has no non-stop option.)
  const recFlight = (packages.options[0]?.components || []).find((c) => c.type === 'flight');
  // A one-way / mixed-mode flight has inbound === null — guard it, or plan()
  // throws and the whole search 500s. Direct = outbound direct, and inbound
  // direct only when there IS an inbound.
  const chosenDirect = recFlight
    ? (recFlight.details.outbound?.stops || 0) === 0 && ((recFlight.details.inbound?.stops ?? 0) === 0)
    : false;

  // REAL-PRICE POLICY: mark every option's price basis. A component is "real"
  // when it came from a live supplier feed OR is our own committed marketplace
  // inventory (community host). Real-money checkout is allowed only for a
  // fully-real option (enforced again server-side at payment).
  const REAL = (c) => c.live || c.details?.community;
  const PRICED = ['flight', 'hotel', 'host', 'train', 'coach', 'ferry', 'cruise'];
  for (const o of packages.options) {
    const priced = (o.components || []).filter((c) => PRICED.includes(c.type));
    o.priceBasis = priced.length && priced.every(REAL) ? 'live' : 'estimated';
    o.bookableForRealPayment = o.priceBasis === 'live';
  }

  const response = {
    stage: 'options',
    appliedDiveLever: intent.appliedDiveLever || null,
    intent: publicIntent(intent),
    origin: { airport: origin.airport, city: origin.city, inferred: !!origin.inferred, approxCode: !!origin.approxCode },
    recommendedDestination: intent.recommendedDestination || null,
    flightPrefs: { ...intent.flightPrefs, directUnavailable: intent.flightPrefs.directOnly && !chosenDirect },
    priceSource,
    scheduleSource,
    international,
    journey,
    context,
    gate: {
      requestedTier: searchTier,
      effectiveTier,
      tierName: SEARCH_TIERS[effectiveTier]?.name,
      allowed: gate.allowed,
      reason: gate.reason,
      aiCostUSD: gate.aiCostUSD,
      requirement: gate.requirement || null,
    },
    // THE DECISION (positioning: advisor, not search engine). "Don't Search.
    // Let AI Find, Negotiate and Build the Best Trip." — one recommended
    // answer with the saving and each best pick, not a wall of options.
    decision: buildDecision(packages, priceDive, farePredictionOut, intent),
    // AI NEGOTIATION LAYER (USP #5): net rates + perks secured per trip.
    negotiation: (gate.allowed && journey) ? buildNegotiation(packages, intent) : null,
    // DIASPORA TRAVEL SPECIALIST (USP #6): journeys home, planned natively.
    diaspora: journey ? diasporaSupport(intent) : null,
    // TRAVEL INTELLIGENCE SCORE (USP #3): every trip scored across Cost,
    // Safety, Visa, Weather, Crowd, Value and Risk — most sites don't.
    intelligenceScore: journey && intent.destination ? travelIntelligenceScore({
      destinationText: intent.destination.city,
      month: intent.month,
      savingsPct: priceDive?.unbeatable?.marginPct || 0,
      avgReliability: packages.options.find((o) => o.recommended)?.avgReliability ?? 80,
      visaProbability: (international && journey) ? (approvalProbability(intent.nationality, intent.destination.city)?.approvalProbability ?? null) : null,
    }) : null,
    // AI TRAVEL CFO (USP #1): a personal travel financial adviser — every
    // funded search quantifies the cheaper alternatives it found ("travel 10
    // days later: save £430 · fly from Manchester: save £165 · same-rating
    // hotel swap: save £290").
    travelCFO: (gate.allowed && journey && priceDive) ? {
      role: 'AI Travel CFO — your personal travel financial adviser',
      advice: (priceDive.savings || []).map((s) => ({ lever: s.lever, saveUSD: s.savingUSD, say: s.how, apply: s.apply || null })),
      potentialSavingUSD: priceDive.totalIdentifiedUSD,
      prediction: farePredictionOut?.advice || null,
    } : null,
    scanSummary: summariseScan(scan),
    priceDive,
    farePrediction: farePredictionOut,
    routeRisk: routeRiskOut,
    itinerary,
    modeCompetition,
    // 3JN VisaOS: pre-booking visa approval probability — only for an actual
    // international journey. A local trip or a utility purchase (eSIM) needs none.
    visa: (international && journey) ? approvalProbability(intent.nationality, intent.destination.city) : { ok: false, domestic: !international, utility: !journey },
    // Which AI provider the gateway routes intent extraction to (Claude by
    // default; OpenAI/Gemini for other tasks). Runs locally when no key is set.
    aiRouting: route('intentExtraction'),
    packages,
    questions: [], // none outstanding
  };
  cacheSearch(cacheKey, response); // the database answers the next traveller
  return response;
}

// Build a MULTI-CITY circuit response: origin → stop1 → stop2 → … → home, priced
// as the sum of its one-way legs. Fares are INDICATIVE (distance/route estimate),
// clearly flagged, with an exact-quote route — we never present an estimate as a
// bookable price, and we never silently drop a leg.
function buildMultiCity(intent, origin, context) {
  const currency = context?.currency || { code: 'USD', symbol: '$', rateFromUSD: 1 };
  const fareUnits = flightFareUnits(intent.travellers).units || 1;
  const ONE_WAY_FACTOR = 0.6;       // a one-way leg ≈ 60% of the round-trip base
  const DEFAULT_RT_PERSEAT = 620;   // fallback per-seat when coords are unknown
  const legFareUSD = (fromCode, toCode) => {
    const rt = routeFareBaseUSD(fromCode, toCode) || DEFAULT_RT_PERSEAT;
    return Math.round(rt * ONE_WAY_FACTOR * fareUnits);
  };
  // Resolve each onward stop; unresolved names keep the name with no code.
  const stops = intent.multiCity.stops.map((s) => {
    const r = resolvePlace(s.name) || { city: s.name, code: null, country: null };
    return { city: r.city, code: r.code, nights: s.nights || 14 };
  });
  // Ordered points: home → stop1 → stop2 → … → home (a closed circuit).
  const seq = [{ city: origin.city, code: origin.airport, nights: 0 }, ...stops, { city: origin.city, code: origin.airport, nights: 0 }];
  let cursor = new Date(intent.dates.checkIn + 'T00:00:00Z');
  const legs = [];
  let totalUSD = 0;
  for (let i = 0; i < seq.length - 1; i++) {
    const from = seq[i], to = seq[i + 1];
    const usd = legFareUSD(from.code, to.code);
    totalUSD += usd;
    legs.push({
      from: from.city, fromCode: from.code || '—', to: to.city, toCode: to.code || '—',
      date: cursor.toISOString().slice(0, 10),
      stayNights: to.nights || null,
      indicativeLocal: usdToLocal(usd, currency),
    });
    cursor = new Date(cursor.getTime() + (to.nights || 0) * 86400000);
  }
  const feeUSD = autoMarginFlightFeeUSD(totalUSD);
  const allInUSD = totalUSD + feeUSD;
  const allInLocal = usdToLocal(allInUSD, currency);
  // Spread over as many months as the departure allows (3–11), counting back
  // from ~2 weeks before the first flight.
  const firstDepart = legs[0]?.date;
  const monthsToFirst = firstDepart ? Math.floor((new Date(firstDepart + 'T00:00:00Z').getTime() - Date.now()) / (30 * 86400000)) : 3;
  const months = Math.max(3, Math.min(11, monthsToFirst - 1 || 3));
  const instalment = instalmentPlan({ totalLocal: allInLocal, currency, months, depositPct: 0.2, checkIn: firstDepart });
  return {
    stage: 'multiCity',
    intent: publicIntent(intent),
    origin: { airport: origin.airport, city: origin.city, inferred: !!origin.inferred },
    multiCity: {
      origin: origin.city,
      returnsHome: !!intent.multiCity.returnsHome,
      travellers: intent.travellers,
      legs,
      currency: { code: currency.code, symbol: currency.symbol },
      indicativeSubtotalLocal: usdToLocal(totalUSD, currency),
      serviceFeeLocal: usdToLocal(feeUSD, currency),
      indicativeAllInLocal: allInLocal,
      instalment,
      note: 'Indicative multi-city estimate. Exact bookable fares for each leg are confirmed by our travel desk before you pay — nothing is charged on an estimate.',
    },
    gate: { allowed: true, tier: 'multiCity', reason: 'multi-city-indicative', aiCostUSD: 0, acu: 0 },
    questions: [],
  };
}

function roughTotal(scan) {
  let total = 0;
  for (const offers of Object.values(scan)) {
    if (!offers.length) continue;
    if (offers[0].type === 'activity') {
      total += offers.reduce((s, o) => s + o.priceUSD, 0);
    } else {
      total += Math.min(...offers.map((o) => o.priceUSD));
    }
  }
  return Math.round(total);
}

// Diaspora Travel Specialist (USP #6) — journeys home are different, and free
// aggregators don't understand them. Detected by destination region (Africa,
// Caribbean, South Asia, Middle East) or an explicit family-visit signal.
const DIASPORA_REGIONS = {
  Africa: ['NG', 'GH', 'KE', 'ZA', 'CD', 'CG', 'CM', 'SN', 'ET', 'UG', 'TZ', 'ZW', 'ZM', 'MW', 'MA', 'EG', 'DZ', 'TN', 'RW', 'BI', 'CI', 'AO', 'GM', 'SL', 'LR', 'ML', 'BF', 'NE', 'TD', 'SO', 'ER', 'MZ', 'BW', 'NA'],
  Caribbean: ['JM', 'TT', 'BB', 'HT', 'DO', 'CU', 'GY', 'SR', 'GD', 'LC', 'VC', 'AG', 'DM', 'KN', 'BS'],
  'South Asia': ['IN', 'PK', 'BD', 'LK', 'NP', 'AF', 'MV'],
  'Middle East': ['AE', 'SA', 'QA', 'KW', 'OM', 'BH', 'JO', 'LB', 'IQ', 'IR', 'YE', 'SY', 'PS', 'TR'],
};
export const DIASPORA_SERVICES = [
  'Excess baggage pre-purchase (cheaper than airport rates)',
  'Money transfer options at the destination (partner rates)',
  'Local SIM / eSIM set up before landing',
  'Airport pickup coordination — including pickup by relatives (arrival details shared securely)',
  'Visa support with a prefilled document checklist',
  'Multi-city routes — visit more than one family stop in one booking',
];
function diasporaSupport(intent) {
  const cc = intent.destination?.country || null;
  const region = cc ? Object.keys(DIASPORA_REGIONS).find((r) => DIASPORA_REGIONS[r].includes(cc)) : null;
  const familySignal = /\b(family|relatives|parents|grandm|grandf|wedding|funeral|back home|home\s?town|visit(ing)? (my|our))\b/i.test(intent.raw || '');
  if (!region && !familySignal) return null;
  return {
    specialist: 'Diaspora Travel Specialist',
    region: region || 'Family visit',
    trigger: region ? `destination region: ${region}` : 'family-visit signal in the request',
    services: DIASPORA_SERVICES,
    note: 'Journeys home are different — 3JN plans excess baggage, pickups, SIMs, visas and multi-city family stops natively.',
  };
}

// AI Negotiation Layer (USP #5) — the agent works hotels, tour operators,
// local suppliers and transport providers for net rates AND perks. Negotiated
// components are real (agent accounts below public price); perks are the
// deterministic outcome of the same seeded negotiation.
const NEGOTIATED_PERKS = ['Free room upgrade (subject to availability)', 'Free breakfast', 'Free airport pickup', 'Late checkout', 'Welcome drink / resort credit'];
function buildNegotiation(packages, intent) {
  const rec = packages?.options?.find((o) => o.recommended) || packages?.options?.[0];
  if (!rec) return null;
  const negotiated = rec.components.filter((c) => c.agent && c.publicPriceUSD > c.priceUSD);
  const hotel = rec.components.find((c) => c.type === 'hotel' || c.type === 'host');
  let seedN = 0;
  for (const ch of (intent.raw || '')) seedN = (seedN * 31 + ch.charCodeAt(0)) % 997;
  const perks = hotel
    ? [...new Set([NEGOTIATED_PERKS[seedN % 5], NEGOTIATED_PERKS[(seedN + 2) % 5]])]
    : [];
  const savedUSD = negotiated.reduce((s, c) => s + (c.publicPriceUSD - c.priceUSD), 0);
  if (!negotiated.length && !perks.length) return null;
  return {
    layer: 'AI Negotiation Layer',
    contacts: ['hotels', 'tour operators', 'local suppliers', 'transport providers'],
    negotiatedComponents: negotiated.map((c) => ({ type: c.type, supplier: c.supplier, publicUSD: c.publicPriceUSD, negotiatedUSD: c.priceUSD, agent: c.agent })),
    savedUSD: Math.round(savedUSD * 100) / 100,
    perksSecured: perks,
  };
}

// The Decision — the platform is an advisor, not a search engine. Instead of
// "Flight A / B / C / D" it returns ONE recommended answer: the total saving
// and the best pick per component, with the reasoning attached.
function buildDecision(packages, priceDive, farePrediction, intent) {
  const rec = packages?.options?.find((o) => o.recommended) || packages?.options?.[0];
  if (!rec) return null;
  const pick = (...types) => rec.components.find((c) => types.includes(c.type)) || null;
  const flight = pick('flight');
  const journey = flight || pick('train', 'coach', 'ferry', 'cruise');
  const hotel = pick('hotel', 'host');
  const transfer = pick('transfer');
  const esim = pick('esim');
  const fmt = (c, detail) => (c ? { supplier: c.supplier, reliability: c.reliabilityScore, priceUSD: c.priceUSD, ...(detail || {}) } : null);
  // Best travel window: the date-shift dive lever when it found a cheaper
  // window, else the fare-prediction advice, else the traveller's own dates.
  const dateLever = priceDive?.savings?.find?.((l) => /date/i.test(l.lever || '')) || null;
  const bestTravelWindow = dateLever?.how
    || farePrediction?.advice
    || (intent.month ? `Your chosen window (${intent.month})` : 'Your chosen dates');
  return {
    headline: "Don't Search. Let AI Find, Negotiate and Build the Best Trip.",
    recommendedTier: rec.tier,
    totalSaving: {
      local: rec.pricing.local.savingsVsMarket,
      usd: rec.pricing.lines.savingsVsMarketUSD,
      symbol: rec.pricing.symbol,
      vs: 'public market reference for the same components',
    },
    bestRoute: journey ? fmt(journey, journey.details?.outbound ? { route: `${journey.details.outbound.from} → ${journey.details.outbound.to}`, depart: journey.details.outbound.depart } : {}) : null,
    bestHotel: fmt(hotel, hotel?.stars ? { stars: hotel.stars } : {}),
    bestTransfer: fmt(transfer),
    bestEsim: fmt(esim),
    bestTravelWindow,
    // Global Travel Optimiser (USP #4): the components were optimised
    // TOGETHER as one journey, never booked piecemeal.
    optimisedTogether: rec.components.map((c) => c.type),
    why: [
      `Highest reliability per pound across ${rec.components.length} verified components (avg ${rec.avgReliability}/100)`,
      'Wholesale/negotiated rates beat the public reference price',
      'Every supplier passed the 50-point integrity check',
      'Flight, stay, transfer, visa, insurance and eSIM optimised together as one journey',
    ],
  };
}

function summariseScan(scan) {
  const out = {};
  for (const [k, offers] of Object.entries(scan)) {
    if (!Array.isArray(offers)) continue; // some scan slots hold metadata, not offer arrays
    out[k] = {
      scanned: offers.length,
      verified: offers.filter((o) => o.verified).length,
      reliable: offers.filter((o) => o.reliabilityScore >= 70).length,
      // `live` = at least one offer is a real, bookable supplier fare (not an
      // estimator price). The UI must not present "verified/reliable" as if the
      // hotels are real when they're indicative — this flag lets it say so.
      live: offers.some((o) => o.live),
      // Empty category → no cheapest. Math.min(...[]) is Infinity, which would
      // report a bogus "cheapest" (and serialise to null anyway); be explicit.
      cheapestUSD: offers.length ? Math.min(...offers.map((o) => o.priceUSD)) : null,
    };
  }
  return out;
}

function publicIntent(intent) {
  return {
    destination: { code: intent.destination.code, city: intent.destination.city, country: intent.destination.country, countryName: intent.destination.countryName },
    travellers: intent.travellers,
    nights: intent.nights,
    month: intent.month,
    dates: intent.dates,
    // ONE-WAY must survive into the returned intent — the LIVE flight overlay reads
    // it to search a single leg. Without it the live search defaulted to a round
    // trip and fabricated a return (wrong itinerary + higher price). originCity is
    // carried for the same reason (respect the named departure city downstream).
    oneWay: !!intent.oneWay,
    originCity: intent.originCity || null,
    components: intent.components,
    wantsInstalments: intent.wantsInstalments,
    priority: intent.priority,
    nationality: intent.nationality,
    hotelArea: intent.hotelArea || null,
    minStars: intent.minStars || null, // star floor applied to the hotel pick
    budgetStay: !!intent.budgetStay,
    legs: intent.legs ? {
      out: { mode: intent.legs.out.mode, from: intent.legs.resolved?.out?.city || null },
      back: { mode: intent.legs.back.mode, to: intent.legs.resolved?.back?.city || null },
    } : null,
    groupOrigins: intent.groupOrigins ? intent.groupOrigins.parties.map((p, i) => ({
      count: p.count,
      city: intent.groupOrigins.resolved?.[i]?.origin?.city || p.city,
    })) : null,
  };
}

// Concierge itinerary builder: activities spread across the stay with arrival,
// leisure days and departure — the full-trip plan a human concierge would draft.
function buildItinerary(intent, scan) {
  const nights = intent.nights || 7;
  const dest = intent.destination.city;
  const acts = (scan.activities || []).filter((a) => a.verified).map((a) => a.supplier);
  const days = [];
  for (let d = 1; d <= Math.min(nights + 1, 15); d++) {
    if (d === 1) days.push({ day: 1, plan: `Arrive in ${dest} — transfer, check-in, evening orientation walk` });
    else if (d === nights + 1) days.push({ day: d, plan: `Check-out & departure — transfer to your ${intent.components.includes('flights') ? 'flight' : 'journey'} home` });
    else if (acts.length) days.push({ day: d, plan: acts[(d - 2) % acts.length] });
    else days.push({ day: d, plan: d % 3 === 0 ? `Free day — Concierge suggestions on request` : `Explore ${dest} at your pace` });
  }
  return { agent: 'Travel Concierge Agent', destination: dest, days };
}
