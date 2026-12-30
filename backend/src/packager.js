// Package optimiser — turns a raw supplier scan into transparent, comparable
// package options and recommends the best value.
//
// The brief requires: filter to reliable + verified suppliers, find the
// cheapest reliable combination, build a complete package, and present
// transparent options. The session added: produce multiple tiers
// (Standard / Premium / Luxury) and recommend the best.

import { RELIABILITY_FLOOR, INTEGRITY_CHECKS } from './suppliers.js';
import { priceBreakdown } from './pricing.js';

// Keep only verified suppliers at or above the reliability floor. A finite
// priceUSD is mandatory: every downstream picker sorts on priceUSD, and a NaN/
// undefined price poisons the sort AND the package total (the customer would
// see "£NaN"). Drop such an offer rather than let it reach a quote.
function reliableVerified(offers) {
  return offers.filter((o) => o && o.verified && o.reliabilityScore >= RELIABILITY_FLOOR && Number.isFinite(o.priceUSD));
}
// A flight with an OVERNIGHT airport layover (or an absurd >8h wait) is a poor
// leisure experience — you lose a night/day in a terminal. It's kept only as a
// LAST resort (see preferDirect): a reasonable connection always beats it, but
// if it's genuinely the only thing available we still show it (no starvation).
function hasBadLayover(f) {
  if (f.type !== 'flight') return false;
  const lays = [...(f.details?.outbound?.layovers || []), ...(f.details?.inbound?.layovers || [])];
  return lays.some((l) => l && (l.overnight === true || (l.minutes != null && l.minutes > 480)));
}

// ---- Accommodation privilege rule -------------------------------------------
// The HOTEL holds the privileged slot in every package. A private host may
// take it ONLY by earning it on all three counts:
//   1. good online reviews (guest rating ≥ 8.5 from a real review base),
//   2. no security concern (3JN-verified + reliability ≥ 85 + no flags),
//   3. a good price (cheaper than the best competing hotel).
// Where no host exists the hotel simply stands; where a host fails any test,
// the hotel keeps the slot regardless of price.
const HOST_PRIVILEGE = { minGuestRating: 8.5, minReviews: 25, minReliability: 85, communityMinRating: 8.0, communityMinReliability: 78 };
function hostEarnsPrivilege(host, bestHotel) {
  const d = host.details || {};
  const goodPrice = !bestHotel || (host.priceUSD || Infinity) < bestHotel.priceUSD;
  if (!goodPrice || host.securityFlag || d.securityConcern) return false;
  if (d.community) {
    // 3JN's OWN marketplace: a listing is only `verified` after AI security
    // verification + admin approval — that IS the security check. Its guest
    // rating starts from that vetting and moves with REAL guest reviews, so a
    // badly-reviewed property drops below the bar and loses the slot.
    return !!host.verified
      && (host.reliabilityScore || 0) >= HOST_PRIVILEGE.communityMinReliability
      && (d.guestRating || 0) >= HOST_PRIVILEGE.communityMinRating;
  }
  // External private hosts: a REAL review base is mandatory — strong guest
  // rating over enough reviews, plus verification and high reliability.
  return !!host.verified
    && (d.guestRating || 0) >= HOST_PRIVILEGE.minGuestRating
    && (d.reviews || 0) >= HOST_PRIVILEGE.minReviews
    && (host.reliabilityScore || 0) >= HOST_PRIVILEGE.minReliability;
}
// Drop hosts that haven't earned the slot; hotels always stay in the pool.
function accommodationPool(list) {
  const hotels = list.filter((x) => x.type !== 'host');
  const bestHotel = cheapest(hotels);
  const earned = list.filter((x) => x.type === 'host' && hostEarnsPrivilege(x, bestHotel));
  return [...hotels, ...earned];
}

// Tier blurb ADAPTED to the trip's actual transport — never promise "a higher-rated
// airline" or "premium cabins" on a rail/ferry/coach or stay-only trip (that copy
// read as broken on e.g. Dover→Amsterdam by train). Flights keep the original
// wording; ground/sea trips say "travel"; a stay-only trip drops transport entirely.
function tierBlurb(tierName, selections) {
  const has = (t) => selections.some((s) => s.type === t);
  const hasFlight = has('flight');
  const hasTransport = ['flight', 'train', 'coach', 'ferry', 'cruise'].some((t) => has(t));
  const hasStay = has('hotel') || has('host');
  if (tierName === 'Premium') {
    const travel = hasFlight ? 'a higher-rated airline' : hasTransport ? 'a higher-rated travel option' : null;
    const stay = hasStay ? 'a real 4★ hotel' : null;
    const bits = [travel, stay].filter(Boolean).join(' and ');
    return `A step up — ${bits || 'higher-rated verified options'}, for a modest uplift.`;
  }
  if (tierName === 'Luxury') {
    const stay = hasStay ? '5★ stays' : null;
    const travel = hasFlight ? 'premium cabins' : hasTransport ? 'top-rated travel' : null;
    const bits = [stay, travel].filter(Boolean).join(' and ');
    return `The highest-rated, most premium verified options${bits ? ' — ' + bits : ''}.`;
  }
  return (TIERS[tierName] || {}).blurb || 'The lowest total price across verified, reliable suppliers.';
}
// Selection strategy per tier.
const TIERS = {
  Standard: {
    label: 'Standard — Cheapest Reliable',
    blurb: 'The lowest total price across verified, reliable suppliers.',
    pickFlight: (list) => preferDirect(list, cheapest),
    pickHotel: (list) => cheapest(accommodationPool(list)),
    pickPerSupplier: (list) => cheapest(list),
    marketMultiplier: 1.18, // public price we beat
  },
  Premium: {
    label: 'Premium — Best Balance',
    blurb: 'A step up — a higher-rated airline and a real 4★ hotel, for a modest uplift.',
    // A genuine comfort upgrade: the highest-RATED ECONOMY direct flight (a
    // full-service carrier over a budget LCC), NOT the business cabin — that's
    // Luxury's. So Premium is a better airline than Standard, below Luxury.
    pickFlight: (list) => preferDirect(list, (l) => {
      const econ = l.filter((f) => !/business|first/i.test(f.details?.cabin || ''));
      return topRated(econ.length ? econ : l);
    }),
    // A real, well-rated 4★ HOTEL (branded stay) — not the budget private host
    // Standard already picked — so Premium is visibly a step up.
    pickHotel: (list) => topByStars(list, 4),
    pickPerSupplier: (list) => topRated(list), // better-rated extras, not the cheapest
    marketMultiplier: 1.22,
  },
  Luxury: {
    label: 'Luxury — Top Rated',
    blurb: 'The highest-rated, most premium verified options — 5★ stays and premium cabins.',
    // A REAL premium cabin (Business/First from the live search) outranks a
    // relabelled economy fare — Luxury must actually be luxury; then the most
    // premium carrier, then the top-rated.
    pickFlight: (list) => preferDirect(list, (l) => {
      const prem = l.filter((f) => /business|first/i.test(f.details?.cabin || ''));
      if (prem.length) return topRated(prem);
      const premiumCarrier = l.filter((f) => f.premium);
      return topRated(premiumCarrier.length ? premiumCarrier : l);
    }),
    pickHotel: (list) => topByStars(list, 5),
    pickPerSupplier: (list) => topRated(list),
    marketMultiplier: 1.30,
  },
};

function cheapest(list) {
  return [...list].sort((a, b) => a.priceUSD - b.priceUSD)[0];
}
// RANK SCORE — reliability plus small trust bonuses that let a genuinely great
// host rise above an equally-reliable hotel in the quality/value tiers (NEVER in
// the cheapest-price pick, so the price guarantee is untouched). A Superhost
// (verified + ≥4.5★ over real reviews + instant-book) earns the most; instant-book
// alone earns a little. Capped at 100.
function rankScore(o) {
  return Math.min(100, (o.reliabilityScore || 0) + (o.details?.superhost ? 6 : 0) + (o.details?.instantBooking ? 2 : 0));
}
function topRated(list) {
  return [...list].sort((a, b) => rankScore(b) - rankScore(a) || a.priceUSD - b.priceUSD)[0];
}
// CONNECTION-QUALITY LADDER — the privilege order for flight selection:
//   1. DIRECT flights (non-stop both ways),
//   2. SHORT-STOPOVER connections (every layover ≤3h, none overnight),
//   3. everything else.
// Each tier is exhausted before the next is considered, so a cheap 9-hour
// overnight layover can never beat a slightly dearer 90-minute connection.
function isDirect(f) {
  return f.type === 'flight' && (f.details?.outbound?.stops || 0) === 0 && (f.details?.inbound?.stops || 0) === 0;
}
const SHORT_LAYOVER_MIN = 180; // ≤3h counts as a short stopover
function isShortStopover(f) {
  if (f.type !== 'flight' || isDirect(f)) return false;
  const lays = [...(f.details?.outbound?.layovers || []), ...(f.details?.inbound?.layovers || [])];
  if (lays.length) {
    // Live offers carry real layover data — judge every wait exactly.
    return lays.every((l) => l.minutes != null && l.minutes <= SHORT_LAYOVER_MIN && !l.overnight);
  }
  // Estimated offers know only the stop count: a single stop each way is the
  // best available proxy for a short connection.
  return (f.details?.outbound?.stops || 0) <= 1 && (f.details?.inbound?.stops || 0) <= 1;
}
function preferDirect(list, picker) {
  const direct = list.filter(isDirect);
  if (direct.length) return picker(direct);
  const short = list.filter(isShortStopover);
  if (short.length) return picker(short);
  // Prefer ANY reasonable connection over an overnight/absurd-layover red-eye —
  // a cheaper overnight fare must never beat a sane same-day connection.
  const decent = list.filter((f) => !hasBadLayover(f));
  if (decent.length) return picker(decent);
  return picker(list); // last resort: only red-eye connections exist (no starvation)
}

// Departure-time windows (local outbound departure hour).
const DEPART_WINDOWS = { morning: [5, 12], afternoon: [12, 17], evening: [17, 24], night: [0, 5] };
function departHour(f) {
  const t = f.details?.outbound?.depart || '';
  const h = parseInt(t.split(':')[0], 10);
  return Number.isNaN(h) ? 12 : h;
}
// Apply traveller flight preferences: "direct only" is a hard filter (kept only
// when at least one non-stop exists), departure window is a soft preference.
export function applyFlightPrefs(pool, prefs) {
  let list = pool;
  // ORIGIN is the HARDEST constraint. A nearby-airport (altOriginCode) fare is
  // only ever a labelled suggestion — it must never become the default just
  // because it's cheaper or the only direct option. If the requested origin
  // returned ANY flights, build the package from those (a connection from the
  // customer's own airport beats a direct from a different city they didn't ask
  // for). Only when the requested origin returned nothing do nearby fares stand in.
  const requested = list.filter((f) => !f.details?.altOriginCode);
  const requestedReasonable = requested.filter((f) => !hasBadLayover(f));
  if (requestedReasonable.length) {
    list = requested;                       // home airport has a sane routing → use it
  } else if (requested.length) {
    // Home airport has ONLY unusable routings (overnight / 8h+ layovers). Let a
    // genuinely good (direct/short) NEARBY option compete — a 3h nearby direct
    // beats a 20h+ overnight connection from home — rather than recommending an
    // in-practice-unbookable red-eye. The nearby option stays clearly labelled.
    const nearbyGood = list.filter((f) => f.details?.altOriginCode && !hasBadLayover(f));
    list = nearbyGood.length ? [...requested, ...nearbyGood] : requested;
  } // else: home airport returned nothing → keep full pool (nearby stands in)
  if (prefs?.directOnly) {
    const direct = list.filter(isDirect);
    if (direct.length) list = direct; // honour the toggle within the requested origin
  }
  // Cabin preference — soft filter to the chosen cabin when the sweep found it
  // (the deep search already fetches economy / premium economy / business).
  // Economy explicitly EXCLUDES premium economy so the two never blur together.
  const cab = prefs?.cabin;
  if (cab) {
    const cabinOf = (f) => String(f.details?.cabin || '').toLowerCase();
    let inCab;
    if (cab === 'economy') inCab = list.filter((f) => /economy/.test(cabinOf(f)) && !/premium/.test(cabinOf(f)));
    else if (cab === 'premium_economy') inCab = list.filter((f) => /premium/.test(cabinOf(f)));
    else inCab = list.filter((f) => cabinOf(f).includes(cab)); // business / first
    if (inCab.length) list = inCab;
  }
  const win = prefs?.departureWindow && DEPART_WINDOWS[prefs.departureWindow];
  if (win) {
    const inWin = list.filter((f) => { const h = departHour(f); return h >= win[0] && h < win[1]; });
    if (inWin.length) list = inWin;
  }
  return list;
}
// Value = reliability per unit cost — rewards reliable suppliers that aren't the
// most expensive.
function bestValue(list) {
  return [...list].sort((a, b) => (rankScore(b) / b.priceUSD) - (rankScore(a) / a.priceUSD))[0];
}
function byStars(list, stars) {
  const exact = list.filter((h) => h.stars === stars);
  const pool = exact.length ? exact : list.filter((h) => (h.stars || 0) >= stars - 1);
  return cheapest(pool.length ? pool : list);
}
// Higher tiers get a real BRANDED HOTEL (not the budget private host) at the
// target star level, and the HIGHEST-RATED one — so Premium/Luxury are a visible
// step up from Standard's cheapest-reliable pick, not the same property.
function topByStars(list, stars) {
  const pool0 = accommodationPool(list);
  const hotels = pool0.filter((h) => h.type === 'hotel');
  const base = hotels.length ? hotels : pool0; // prefer real hotels over hosts
  const exact = base.filter((h) => (h.stars || 0) === stars);
  const atLeast = base.filter((h) => (h.stars || 0) >= stars);
  const pool = exact.length ? exact : (atLeast.length ? atLeast : base);
  return topRated(pool);
}

// Build a single package option for a given tier.
// Pick the tier's best journey from a cross-mode pool; if a flight wins,
// re-apply the traveller's flight preferences within the flight subset.
function key0PickJourney(tier, pool, scan, intent) {
  const pick = tier.pickPerSupplier(pool);
  if (pick && pick.type === 'flight' && scan.flights) {
    return tier.pickFlight(applyFlightPrefs(reliableVerified(scan.flights), intent.flightPrefs)) || pick;
  }
  return pick;
}

function buildOption(tierName, scan, intent, currency, loyaltyPoints, memberActive = false, membershipDiscount = 0, membershipName = null) {
  const tier = TIERS[tierName];
  const selections = [];
  let componentsUSD = 0;
  // groupTravel carries multi-origin group parties; outboundLeg/returnLeg carry
  // mixed-mode / split-origin journeys — one booking either way; they lead.
  const componentOrder = ['groupTravel', 'outboundLeg', 'returnLeg', 'flights', 'train', 'coach', 'ferry', 'cruise', 'hotel', 'activities', 'photographer', 'guide', 'restaurant', 'translator', 'driver', 'visa', 'insurance', 'transfer', 'carhire', 'tickets', 'boat', 'esim'];

  // MODE COMPETITION: the traveller named no way to travel, so realistic modes
  // (ferry vs coach vs train vs flight) compete and ONE wins per tier — they
  // are alternatives, never summed into the same package.
  const JOURNEY_MODE_KEYS = ['flights', 'train', 'coach', 'ferry'];
  const competing = intent.modeCompetition
    ? JOURNEY_MODE_KEYS.filter((k) => scan[k] && scan[k].length)
    : [];
  const skipKeys = new Set();
  if (competing.length > 1) {
    const pool = competing.flatMap((k) => reliableVerified(scan[k]));
    let pick = key0PickJourney(tier, pool, scan, intent);
    if (pick) {
      componentsUSD += pick.priceUSD;
      selections.push({
        ...pick,
        details: { ...pick.details, wonModeCompetition: competing.join(' vs ') },
      });
    }
    competing.forEach((k) => skipKeys.add(k));
  }

  for (const key of componentOrder) {
    if (skipKeys.has(key)) continue;
    const offers = scan[key];
    if (!offers || !offers.length) continue;

    if (key === 'groupTravel') {
      // Multi-origin group: pick the tier's best flight PER PARTY — every
      // party gets its own departure city; all land in the same package.
      const pool = reliableVerified(offers);
      const byParty = new Map();
      for (const o of pool) {
        const i = o.details?.partyIndex ?? 0;
        if (!byParty.has(i)) byParty.set(i, []);
        byParty.get(i).push(o);
      }
      for (const [, list] of [...byParty.entries()].sort((a, b) => a[0] - b[0])) {
        const pick = tier.pickFlight(applyFlightPrefs(list, intent.flightPrefs));
        if (pick) {
          componentsUSD += pick.priceUSD;
          selections.push(pick);
        }
      }
      continue;
    }

    if (key === 'activities') {
      // Activities: take all reliable+verified (they're a bundle).
      const chosen = reliableVerified(offers);
      chosen.forEach((c) => {
        componentsUSD += c.priceUSD;
        selections.push(c);
      });
      continue;
    }

    const pool = reliableVerified(offers);
    if (!pool.length) continue;

    let pick;
    if (key === 'flights') pick = tier.pickFlight(applyFlightPrefs(pool, intent.flightPrefs));
    else if (key === 'hotel') {
      // Honour a stated star floor ("4 or 5 star") — the cheapest tier must NOT
      // show a 1★ when the traveller asked for 4-5★. Fall back to the full pool
      // only if nothing meets the floor (no starvation).
      let hotelPool = pool;
      if (intent.minStars) {
        const meetsStars = pool.filter((h) => (h.stars || 0) >= intent.minStars);
        if (meetsStars.length) hotelPool = meetsStars;
      }
      pick = tier.pickHotel(hotelPool);
    } else pick = tier.pickPerSupplier(pool);

    if (pick) {
      componentsUSD += pick.priceUSD;
      selections.push(pick);
    }
  }

  const marketRefUSD = componentsUSD * tier.marketMultiplier;
  // A live Duffel flight in this package = a confirmed Duffel order, so its
  // per-order fees are recovered on top of commission (see pricing.js).
  const duffelOrder = selections.some((s2) => s2.type === 'flight' && s2.live && s2.details?.offerId);
  // The Duffel pass-through is charged on the FLIGHT value only (what Duffel
  // actually processes), not on the hotel/activities in the same basket.
  const duffelOrderValueUSD = selections.filter((s2) => s2.type === 'flight' && s2.live && s2.details?.offerId).reduce((t, s2) => t + s2.priceUSD, 0);
  // TIERED TAKE-RATE: a basket of nothing but flights pays the flat flight
  // fee (free for Travel+) instead of 10% — see pricing.js.
  const flightsOnly = selections.length > 0 && selections.every((s2) => s2.type === 'flight');
  // Bedbank margin engine: the wholesale (net-rate) hotel cost in this basket is
  // marked up at the hotel-margin rate instead of the 10% — the profit lever that
  // lets flights stay near-free. Zero unless a net-rate hotel is present.
  const bedbankNetUSD = selections.filter((s2) => s2.type === 'hotel' && (s2.details?.netRate || s2.netRate)).reduce((t, s2) => t + (s2.priceUSD || 0), 0);
  const breakdown = priceBreakdown({ componentsUSD, marketRefUSD, currency, loyaltyPoints, duffelOrder, flightsOnly, memberActive, membershipDiscount, membershipName, duffelOrderValueUSD: duffelOrder ? duffelOrderValueUSD : null, bedbankNetUSD });

  // Average reliability across selected suppliers — used for the "reliable"
  // promise and ranking.
  const avgReliability = selections.length
    ? Math.round(selections.reduce((s, x) => s + x.reliabilityScore, 0) / selections.length)
    : 0;

  return {
    tier: tierName,
    label: tier.label,
    blurb: tierBlurb(tierName, selections),
    verified: selections.every((s) => s.verified),
    // Integrity Verification Shield: every surfaced supplier passed the
    // 50-point rubric (verified + at/above the reliability floor).
    integrity: { pointsChecked: INTEGRITY_CHECKS.length, allPassed: selections.every((s) => s.verified && s.reliabilityScore >= RELIABILITY_FLOOR) },
    avgReliability,
    components: selections.map((s) => ({
      type: s.type,
      supplier: s.supplier,
      reliabilityScore: s.reliabilityScore,
      verified: s.verified,
      priceUSD: s.priceUSD,
      publicPriceUSD: s.publicPriceUSD,
      stars: s.stars,
      details: s.details,
      sourcedVia: s.sourcedVia,
      sourcedType: s.sourcedType,
      bookingUrl: s.bookingUrl,
      agent: s.agent,
      agentId: s.agentId,
      live: !!s.live,
      scheduleLive: !!s.scheduleLive,
    })),
    pricing: breakdown,
    totalUSD: breakdown.lines.totalUSD,
  };
}

export function buildPackages(scan, intent, currency, loyaltyPoints = 0, memberActive = false, membershipDiscount = 0, membershipName = null) {
  let options = Object.keys(TIERS)
    .map((name) => buildOption(name, scan, intent, currency, loyaltyPoints, memberActive, membershipDiscount, membershipName))
    .filter((o) => o.components.length > 0);
  // DEDUPE: when the supplier pool is thin, tiers can converge on the SAME
  // basket (identical suppliers, identical total). Showing "Premium" at the
  // Standard price with different savings claims is nonsense — keep the
  // cheapest-labelled instance and note the merge on it.
  const seen = new Map();
  options = options.filter((o) => {
    const key = `${o.pricing.lines.totalUSD}|${o.components.map((c) => `${c.type}:${c.supplier}:${c.priceUSD}`).join('|')}`;
    if (seen.has(key)) {
      const kept = seen.get(key);
      kept.mergedTiers = [...(kept.mergedTiers || []), o.tier];
      kept.baseBlurb = kept.baseBlurb || kept.blurb;
      kept.blurb = `${kept.baseBlurb} (Also the best ${kept.mergedTiers.join(' & ')} pick — the top-rated suppliers here are already the cheapest.)`;
      return false;
    }
    seen.set(key, o);
    return true;
  });

  // Recommend best value: most reliability per pound. Standard usually wins on
  // pure price, but if a higher tier is only marginally more for a big
  // reliability gain, recommend it.
  let recommended = null;
  let bestScore = -Infinity;
  for (const o of options) {
    const score = o.avgReliability / Math.max(1, o.totalUSD) * 1000;
    if (score > bestScore) {
      bestScore = score;
      recommended = o.tier;
    }
  }
  options.forEach((o) => { o.recommended = o.tier === recommended; });

  return {
    options,
    recommendedTier: recommended,
    cheapestTier: [...options].sort((a, b) => a.totalUSD - b.totalUSD)[0]?.tier || null,
  };
}

// Clarifying questions when the intent is ambiguous (the session asked for
// this). Returns an array of question objects the UI can render.
export function clarifyingQuestions(intent) {
  const qs = [];
  if (!intent.destination) {
    qs.push({
      id: 'destination',
      question: 'Where would you like to travel?',
      options: ['Dubai', 'Istanbul', 'Barcelona', 'New York', 'Bali'],
    });
  }
  if (!intent.month) {
    qs.push({
      id: 'month',
      question: 'Which month are you planning to travel?',
      options: ['August', 'September', 'October', 'December'],
    });
  }
  return qs;
}
