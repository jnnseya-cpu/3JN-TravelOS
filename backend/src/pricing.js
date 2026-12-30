// Pricing, commission, savings-share, loyalty, instalments and ACU costing.
//
// Everything internally is computed in USD then converted to the traveller's
// currency for presentation, so the maths stays consistent.

// Canonical economic constants live in shared/ so the frontend and backend
// share one source of truth. Re-exported here for existing call sites.
import {
  COMMISSION_RATE, SAVINGS_SHARE_RATE, SAVINGS_SHARE_MIN_USD, LOYALTY_TIERS, POINTS_PER_USD, SIGNUP_BONUS_POINTS,
  FLIGHT_ONLY_FEE_RATE, FLIGHT_ONLY_FEE_GBP, FLIGHT_ONLY_FEE_CAP_GBP, FLIGHT_ONLY_MEMBER_FREE, FLIGHT_ONLY_MEMBER_FEE_GBP,
  HOTEL_MARGIN_RATE, MEMBER_PERK_MARGIN_SHARE,
} from '../../shared/constants.js';

export { COMMISSION_RATE, SAVINGS_SHARE_RATE, LOYALTY_TIERS, POINTS_PER_USD, SIGNUP_BONUS_POINTS, FLIGHT_ONLY_FEE_RATE, FLIGHT_ONLY_FEE_GBP, FLIGHT_ONLY_FEE_CAP_GBP };

// The fee-model tag a priced basket carries (`pricing.feeModel`). A flights-only
// basket uses a flight-fee model — 'flight-service-fee' (non-member 2% min/cap) or
// 'flight-flat-member' (Travel+ flat £4.99); everything else is 'commission-10'.
// SINGLE SOURCE OF TRUTH: every consumer must test membership of this set via the
// predicate, not a hard-coded literal. A drifted literal ('flight-flat-member-free',
// which is never produced) once made a member flights-only booking count as a 10%
// package in vendor attribution — overpaying the partner and risking the keep-floor.
export const FLIGHT_ONLY_FEE_MODELS = ['flight-service-fee', 'flight-flat-member'];
export function isFlightOnlyFeeModel(feeModel) { return FLIGHT_ONLY_FEE_MODELS.includes(feeModel); }

// AUTO-MARGIN FLIGHT FEE — the smallest flights-only service fee (USD) that still
// clears, after 100%(target) margin, the card fee charged on the WHOLE amount the
// customer pays (ticket + fee), plus a per-booking AI+infra allowance. Because the
// card fee is levied on (fare + fee), the fee appears on both sides — we solve for
// it: F = m·(p·C + k + t) / (1 − m·p), where C=fare, p=card%, k=card fixed,
// t=per-txn cost, m=(1+targetMargin). Falls back to 10% if the config is
// pathological (m·p ≥ 1). All inputs are env-tunable to real invoices.
export function autoMarginFlightFeeUSD(fareUSD, marginPct = null) {
  const C = Math.max(0, Number(fareUSD) || 0);
  const p = Number(process.env.FLIGHT_FEE_STRIPE_PCT || process.env.STRIPE_FEE_PCT || 0.029); // worst-case card by default
  const k = Number(process.env.STRIPE_FEE_FIXED_USD || 0.25);
  const t = Number(process.env.FLIGHT_FEE_PERTXN_USD || 0.10); // AI + infra per booking
  // Target margin: default 100% (2× cost) for non-members; callers pass a smaller
  // value for the discounted member floor (still above break-even, never a loss).
  const pct = marginPct != null ? marginPct : Number(process.env.TARGET_MARGIN_PCT || 100);
  const m = 1 + pct / 100;
  const denom = 1 - m * p;
  if (denom <= 0.05) return round2(C * 0.10); // config would never converge → safe 10%
  return round2((m * (p * C + k + t)) / denom);
}

export function tierForPoints(points = 0) {
  let tier = LOYALTY_TIERS[0];
  for (const t of LOYALTY_TIERS) if (points >= t.minPoints) tier = t;
  return tier;
}

export function usdToLocal(usd, currency) {
  return Math.round(usd * currency.rateFromUSD * 100) / 100;
}

export function formatMoney(localAmount, currency) {
  const n = Number(localAmount).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${currency.symbol}${n}`;
}

// Build the transparent price breakdown for a package, in the traveller's
// currency. `componentsUSD` is the raw supplier subtotal. `marketRefUSD` is the
// public/expected price we compare against to surface savings.
// ---- Duffel pass-through fees (recovered ON TOP of 3JN commission) ----------
// Duffel charges us per confirmed order — these are OUR supplier costs, so we
// add them to the customer total on live Duffel flight bookings, preserving the
// full 10% margin. GBP fees convert to USD at the SINGLE platform anchor
// (0.79 GBP/USD → £1≈$1.266), not a separate ~1.27 rate, so every internal
// GBP↔USD conversion in the OS is consistent and reciprocal.
export const DUFFEL_FEES = {
  orderGBP: 2.20,            // per confirmed order
  managedContentPct: 0.01,  // 1% of total order value
  ancillaryGBP: 1.45,       // per paid ancillary
  excessSearchGBP: 0.004,   // per search beyond the 1500:1 search-to-book ratio
  searchToBookRatio: 1500,
};
const GBP_USD = 1 / 0.79; // platform anchor reciprocal (≈1.266), consistent everywhere
// FEE PRESENTATION on HIGH-VALUE packages: above this total, the 10% margin is
// folded into the package price (no separate fee line) — matching how retail
// OTAs present, so a big visible fee doesn't make an expensive trip look dearer.
// The margin/total is UNCHANGED; only the presentation differs. Normal trips keep
// the transparent line. Set PACKAGE_FEE_BAKEIN_ABOVE_GBP very high to disable.
const FEE_BAKEIN_ABOVE_USD = Number(process.env.PACKAGE_FEE_BAKEIN_ABOVE_GBP || 2500) * GBP_USD;
// Per-order Duffel cost we recover on a live flight booking.
export function duffelOrderFeesUSD({ orderValueUSD = 0, ancillaries = 0 } = {}) {
  const orderUSD = DUFFEL_FEES.orderGBP * GBP_USD;
  const managedUSD = orderValueUSD * DUFFEL_FEES.managedContentPct;
  const ancUSD = Math.max(0, ancillaries) * DUFFEL_FEES.ancillaryGBP * GBP_USD;
  const totalUSD = orderUSD + managedUSD + ancUSD;
  return {
    orderUSD: round2(orderUSD),
    managedContentUSD: round2(managedUSD),
    ancillariesUSD: round2(ancUSD),
    totalUSD: round2(totalUSD),
  };
}

export function priceBreakdown({ componentsUSD, marketRefUSD, currency, loyaltyPoints = 0, duffelOrder = false, ancillaries = 0, flightsOnly = false, memberActive = false, membershipDiscount = 0, membershipName = null, duffelOrderValueUSD = null, bedbankNetUSD = 0 }) {
  const pointsTier = tierForPoints(loyaltyPoints);
  // The discount a customer actually gets is the BETTER of their loyalty-points
  // tier and their paid membership's discount — so a Concierge Elite member is
  // never shown "Explorer · 0%" just because they haven't earned points yet.
  const memberBeats = membershipDiscount > pointsTier.discount;
  const effectiveDiscount = Math.max(pointsTier.discount, membershipDiscount || 0);
  const tier = { name: memberBeats ? (membershipName || 'Member') : pointsTier.name, discount: effectiveDiscount };
  const discountSource = memberBeats ? 'member' : 'loyalty';

  // TIERED TAKE-RATE: a flights-only booking pays a small % SERVICE FEE (free for
  // active Travel+ members) instead of 10%, so our flight price stands level with
  // the metasearch sites. It is 2% of the fare, floored at £4.99 (never below the
  // Duffel booking cost) and CAPPED at £15 (long-haul stays competitive — the
  // traveller never pays a runaway fee on a big-ticket fare). Packages/hotels/
  // extras keep the 10% — that is where the margin lives, invisible inside a
  // bundle that beats DIY totals. Convert with the 0.79 GBP anchor so the floor/
  // cap display as exactly £4.99/£15 after the USD round-trip.
  // COMMERCIAL MODEL: no booking ever earns 3JN £0. A member's flight carries a
  // small FLAT booking & servicing fee (no % markup) instead of the old £0 — still
  // far below the non-member 2% (£4.99 floor / £15 cap), so membership stays a real
  // saving, but every booking contributes.
  // AUTO-MARGIN: the non-member flight fee is the GREATER of the 2% take-rate, the
  // absolute £4.99 floor, and the fee that mathematically guarantees the target
  // margin after the card fee on the whole ticket + AI + infra. NO upper cap — the
  // old £15 cap could be smaller than the card fee on a big ticket, turning a
  // flights-only booking into a loss. A member's flight keeps the flat member fee
  // (the subsidy is funded by their membership; the net-margin dashboard reflects it).
  // MEMBER FEE FLOOR: a member's flight fee stays a deep discount, but is NEVER
  // sold below cost. It's the GREATER of the flat £4.99 and the auto-margin fee at
  // a small member margin (MEMBER_FLIGHT_MARGIN_PCT, default 15% vs the non-member
  // 100%) — so on a small fare the member pays the flat £4.99, and on a big fare
  // the fee rises just enough to clear the card fee on the whole ticket + infra,
  // instead of 3JN losing ~£20–50 per member long-haul.
  // COMPETITIVE FLIGHT FEE — flights are the near-free HOOK (hotels/packages carry
  // the margin), so the fee targets a SLIM margin over the true card+infra cost,
  // NOT the old 100% margin that stacked a 6%+ fee and made bare flights
  // uncompetitive. Members pay BREAK-EVEN (0% — the deepest perk, funded by their
  // membership); non-members pay break-even + a small margin. Both are floored at
  // £4.99 and NEVER sold below the card cost on the whole ticket (no loss), and
  // there is no hard £15 cap — on a long-haul the card fee alone tops £15, so a
  // cap there would be a guaranteed loss. Lower FLIGHT_FEE_STRIPE_PCT to your real
  // blended card rate (~1.5% for UK/EU consumer cards) to bring cheap flights to
  // the £4.99 floor; raise FLIGHT_ONLY_MARGIN_PCT if you want more flight margin.
  // Break-even cost recovery (0% margin) — the HARD floor under every flight fee,
  // so neither the £20 cap nor the member flat fee can ever sell below our actual
  // card + infra cost on a big-ticket long-haul.
  const breakevenUSD = autoMarginFlightFeeUSD(componentsUSD, 0);
  // £20 cap on the flight service charge (SERVICE_CHARGE_CAP_GBP). 0 = no cap. The
  // cap limits the margin only; the break-even floor below overrides it when our
  // cost on a long-haul exceeds £20 (recover cost, never a loss).
  const flightCapUSD = FLIGHT_ONLY_FEE_CAP_GBP > 0 ? FLIGHT_ONLY_FEE_CAP_GBP / 0.79 : Infinity;
  const flightFeeUSD = memberActive
    // Member perk: the reduced flat fee, but never below break-even cost.
    ? Math.max(breakevenUSD, FLIGHT_ONLY_MEMBER_FEE_GBP / 0.79)
    // Non-member: flat 10% of the fare, floored at £4.99 and capped at £20, but
    // never below break-even cost (cost recovery wins over the cap on long-haul).
    : Math.max(breakevenUSD, Math.min(flightCapUSD, Math.max(FLIGHT_ONLY_FEE_GBP / 0.79, componentsUSD * FLIGHT_ONLY_FEE_RATE)));
  // BEDBANK MARGIN: net-rate (wholesale) hotel cost is marked up at HOTEL_MARGIN_RATE
  // (the real profit) instead of the 10% — so the standard commission applies only
  // to the NON-bedbank remainder, and the bedbank spread is added on top. No-op when
  // bedbankNetUSD is 0 (retail hotels / no bedbank), so current pricing is unchanged.
  const bedbank = Math.max(0, Math.min(bedbankNetUSD || 0, componentsUSD));
  const commissionBaseUSD = Math.max(0, componentsUSD - bedbank);
  const bedbankMarginUSD = bedbank * HOTEL_MARGIN_RATE;
  const grossCommissionUSD = flightsOnly ? flightFeeUSD : (commissionBaseUSD * COMMISSION_RATE + bedbankMarginUSD);

  // LOYALTY DISCOUNT is funded ENTIRELY out of 3JN's commission and is CAPPED at
  // it — it is NEVER taken off the supplier-cost base. The full supplier cost is
  // always collected, so a package reaches break-even at the top tier but is
  // NEVER sold below what we pay the airline/hotel. (The old model discounted the
  // supplier base too, so an Elite 10% package actually sold at a ~1% LOSS while
  // still reporting a positive "commission".) The membership fee funds the
  // giveaway. Flights-only takes no fare discount — a member pays a small FLAT
  // booking fee (never £0), and there is no 10% margin to give back on a flat fee.
  // GOLDEN-RULE CAP: the member discount is funded from commission AND may never
  // exceed the member perk budget = MEMBER_PERK_MARGIN_SHARE (25%) of the gross
  // margin — so 3JN always keeps ≥3× what it gives. The headline % is delivered in
  // full only when the margin is fat enough (packages with bedbank net rates).
  const memberPerkBudgetUSD = flightsOnly ? 0 : grossCommissionUSD * MEMBER_PERK_MARGIN_SHARE;
  const loyaltyDiscountUSD = flightsOnly ? 0 : Math.min(componentsUSD * tier.discount, memberPerkBudgetUSD);
  const commissionUSD = grossCommissionUSD - loyaltyDiscountUSD; // what 3JN actually keeps
  const netComponentsUSD = componentsUSD; // supplier cost is always collected in full

  const feeModel = flightsOnly ? (memberActive ? 'flight-flat-member' : 'flight-service-fee') : 'commission-10';
  // Show the rate + the floor/cap band so the fee reads as small and predictable.
  const atFloor = flightsOnly && !memberActive && grossCommissionUSD > 0 && Math.abs(grossCommissionUSD - FLIGHT_ONLY_FEE_GBP / 0.79) < 0.02;
  const atCap = flightsOnly && !memberActive && grossCommissionUSD > 0 && Math.abs(grossCommissionUSD - FLIGHT_ONLY_FEE_CAP_GBP / 0.79) < 0.02;
  // The fee is auto-priced to guarantee margin, so show the EFFECTIVE rate the
  // customer actually pays (not the nominal 2%), staying honest on big tickets.
  const effFeePct = flightsOnly && !memberActive && componentsUSD > 0 ? (grossCommissionUSD / componentsUSD) * 100 : FLIGHT_ONLY_FEE_RATE * 100;
  const feeLabel = flightsOnly
    ? (memberActive ? (FLIGHT_ONLY_MEMBER_FEE_GBP > 0 ? `3JN member flight fee (£${FLIGHT_ONLY_MEMBER_FEE_GBP.toFixed(2)} flat · no % markup)` : 'No flight service fee — Travel+ member')
      : `3JN flight service fee (${effFeePct.toFixed(1)}%${atFloor ? ` · £${FLIGHT_ONLY_FEE_GBP.toFixed(2)} min` : ''}${atCap ? ` · £${FLIGHT_ONLY_FEE_CAP_GBP.toFixed(2)} max` : ''})`)
    : '3JN service fee (10%)';
  // Duffel pass-through — added ON TOP on a live Duffel order so our supplier
  // cost never erodes the margin. Zero on non-Duffel bookings. Customer price =
  // full supplier cost + our post-loyalty commission + Duffel fees.
  const preFeeTotalUSD = netComponentsUSD + commissionUSD;
  // Duffel's 1% managed-content fee applies to the FLIGHT ORDER VALUE only —
  // the amount that actually passes through Duffel — never to hotels or
  // activities riding in the same package. Pass-through at cost, no margin.
  const duffelBaseUSD = duffelOrderValueUSD != null ? duffelOrderValueUSD : preFeeTotalUSD;
  const duffelFees = duffelOrder ? duffelOrderFeesUSD({ orderValueUSD: duffelBaseUSD, ancillaries }) : { orderUSD: 0, managedContentUSD: 0, ancillariesUSD: 0, totalUSD: 0 };
  const duffelFeeUSD = duffelFees.totalUSD;
  const totalUSD = preFeeTotalUSD + duffelFeeUSD;

  const savingsVsMarketUSD = Math.max(0, marketRefUSD - totalUSD);
  // Savings-share model: "save more than £100 and we charge 10% of the saving"
  // — charged ONLY above the threshold; smaller savings are entirely the
  // customer's. Booking commission applies regardless.
  const savingsShareUSD = savingsVsMarketUSD > SAVINGS_SHARE_MIN_USD
    ? savingsVsMarketUSD * SAVINGS_SHARE_RATE
    : 0;

  const conv = (usd) => usdToLocal(usd, currency);

  return {
    currency: currency.code,
    symbol: currency.symbol,
    loyaltyTier: tier.name,
    loyaltyDiscountPct: tier.discount,
    discountSource, // 'member' when the membership beat the points tier, else 'loyalty'
    feeModel,
    feeLabel,
    // High-value packages present the margin folded into the price (no separate
    // fee line) like the retail OTAs — same total, cleaner presentation. Only for
    // real packages with a real margin; flights-only always show their fee.
    feeBakedIn: !flightsOnly && grossCommissionUSD > 0 && totalUSD >= FEE_BAKEIN_ABOVE_USD,
    lines: {
      suppliersUSD: round2(componentsUSD),
      loyaltyDiscountUSD: round2(loyaltyDiscountUSD),
      netSuppliersUSD: round2(netComponentsUSD),
      // gross = the full 10% (or flat fee) shown on the receipt; commission = our
      // real take after the loyalty rebate. suppliers − loyaltyDiscount + gross
      // commission = total, and commission is what we actually keep.
      grossCommissionUSD: round2(grossCommissionUSD),
      commissionUSD: round2(commissionUSD),
      memberPerkBudgetUSD: round2(memberPerkBudgetUSD), // 25% of gross — the 3:1 perk ceiling
      bedbankNetUSD: round2(bedbank),           // wholesale hotel cost in this basket
      bedbankMarginUSD: round2(bedbankMarginUSD), // 3JN margin on the net rate (the profit engine)
      duffelFeeUSD: round2(duffelFeeUSD),
      totalUSD: round2(totalUSD),
      marketRefUSD: round2(marketRefUSD),
      savingsVsMarketUSD: round2(savingsVsMarketUSD),
    },
    duffelFees,
    local: {
      suppliers: conv(componentsUSD),
      loyaltyDiscount: conv(loyaltyDiscountUSD),
      grossCommission: conv(grossCommissionUSD),
      commission: conv(commissionUSD),
      duffelFee: conv(duffelFeeUSD),
      total: conv(totalUSD),
      marketRef: conv(marketRefUSD),
      savingsVsMarket: conv(savingsVsMarketUSD),
    },
    // 3JN's earnings on this package (internal — shown in admin/dev view).
    // savingsShare is NOT added to the customer total anywhere, so it is not
    // collected — reporting it as revenue overstated income. It stays visible
    // as an eligibility figure but revenue.totalUSD counts only what we
    // actually charge (the commission / flat fee). Re-enable when a REAL
    // observed market price (not the synthetic marketRef) backs the saving.
    revenue: {
      commissionUSD: round2(commissionUSD),
      savingsShareUSD: round2(savingsShareUSD),
      savingsShareCollected: false,
      totalUSD: round2(commissionUSD),
    },
    totals: {
      totalUSD: round2(totalUSD),
      totalLocal: conv(totalUSD),
    },
  };
}

// Deposit + instalment schedule. Deposit defaults to 20%, remainder split over
// `months` equal, interest-free payments ending before departure.
export function instalmentPlan({ totalLocal, currency, months = 3, depositPct = 0.2, checkIn }) {
  const deposit = round2(totalLocal * depositPct);
  const remainder = round2(totalLocal - deposit);
  const perMonth = round2(remainder / months);

  // Schedule monthly payments counting back from ~2 weeks before departure.
  const schedule = [];
  const depart = checkIn ? new Date(checkIn + 'T00:00:00Z') : null;
  for (let i = 0; i < months; i++) {
    let dueLabel = `Month ${i + 1}`;
    if (depart) {
      const due = new Date(depart);
      due.setUTCDate(due.getUTCDate() - 14 - (months - 1 - i) * 30);
      dueLabel = due.toISOString().slice(0, 10);
    }
    // Last instalment absorbs any rounding remainder.
    const amount = i === months - 1 ? round2(remainder - perMonth * (months - 1)) : perMonth;
    schedule.push({ due: dueLabel, amount, status: 'scheduled' });
  }

  return {
    currency: currency.code,
    symbol: currency.symbol,
    depositPct,
    deposit,
    remainder,
    months,
    interestRate: 0,
    schedule,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// ---- Booking Protection (Revenue Source 7, optional add-on) ------------------
// £5–£50 scaled to trip value (~2%), covering the five protection services:
// price-drop monitoring, refund support, travel alerts, disruption assistance
// and document validation (plus the booking mistake check).
export const PROTECTION_BENEFITS = [
  'Price-drop monitoring (priority instant rebook)',
  'Refund support end-to-end',
  'Travel alerts (visa deadlines, entry-rule changes)',
  'Disruption assistance (auto-rebooking priority)',
  'Document validation before travel',
  'Booking mistake check (names, dates, routes)',
];
export function protectionFee(totalLocal) {
  const fee = Math.max(5, Math.min(50, Math.round(totalLocal * 0.02)));
  return { fee, benefits: PROTECTION_BENEFITS };
}
