// Shared constants — the single source of truth for values used by BOTH the
// backend logic and the frontend display. Backend modules import these
// directly; the frontend receives them through the API (/api/context) and the
// /shared static mount, so the two never drift.
//
// Pure data only (no Node or browser APIs) so it is safe to import anywhere.

// ---- Commission & savings (3JN's headline economics) ----------------------
// UNIFIED SERVICE CHARGE: a single, flat percentage charged to the customer on
// every booking — flights, hotels, packages and hosted stays alike — replacing
// the old split of a 2% flights fee and a 10% package fee, and replacing the old
// paid monthly membership (membership is now free; the platform earns from this
// service charge + the per-payment processing fee instead). One knob to tune.
export const SERVICE_CHARGE_RATE = 0.10;  // 10% service charge (pay now)
export const SERVICE_CHARGE_RATE_PAYLATER = 0.13; // 13% when the customer pays later (instalments)
// Cap on the flights-only service charge (£20). It caps the MARGIN, not our cost:
// a break-even floor still applies, so a long-haul whose card cost alone tops £20
// recovers cost and is never sold at a loss. Packages/hotels are uncapped (that is
// where the margin lives). 0 would mean "no cap".
export const SERVICE_CHARGE_CAP_GBP = 20;
export const COMMISSION_RATE = SERVICE_CHARGE_RATE; // packages/hotels take-rate (= unified)
// BEDBANK / NET-RATE HOTEL MARGIN — the real profit engine. Contracted net (whole-
// sale) hotel rates sit ~20–40% below retail, so 3JN marks them up to a still-
// competitive retail price and keeps the spread. This applies ONLY to components
// flagged `netRate: true` (TBO/RateHawk bedbank); retail hotels keep the 10%. It
// lets flights stay a near-free hook while hotels carry the margin. No-op until
// net rates flow (Duffel Stays retail isn't net). Override with HOTEL_MARGIN_RATE.
export const HOTEL_MARGIN_RATE = 0.20;
// FLIGHTS carry the unified 10% service charge, with a £4.99 FLOOR and a £20 CAP
// (SERVICE_CHARGE_CAP_GBP). The cap limits the MARGIN only: a never-below-cost
// break-even guard still applies, so a long-haul whose card cost alone exceeds £20
// recovers cost rather than selling at a loss. Active Travel+ members keep a
// reduced FLAT flight fee (also never below cost) as a free tier perk.
export const FLIGHT_ONLY_FEE_RATE = SERVICE_CHARGE_RATE; // flat unified % (was 2%)
export const FLIGHT_ONLY_FEE_GBP = 4.99;    // floor — never below supplier/booking cost
export const FLIGHT_ONLY_FEE_CAP_GBP = SERVICE_CHARGE_CAP_GBP; // £20 cap on the flight service charge (margin only; cost floor still applies)
// GOLDEN RULE — every booking must EARN; 3JN never funds a membership. Members pay
// a small FLAT flight fee (no % markup), so a member flight is always profitable —
// cheaper than the non-member 2% on anything above the floor, but never £0/a loss.
export const FLIGHT_ONLY_MEMBER_FEE_GBP = 4.99;
export const FLIGHT_ONLY_MEMBER_FREE = false;

// ---- Payment processing fee (passed to the customer on EVERY payment) --------
// Every card payment the customer makes carries the payment-processor cost, shown
// transparently as its own line so the business nets the full booking amount.
// Defaults track a worst-case consumer-card rate (2.9% + £0.25). The gross-up
// solves total = (base + fixed) / (1 − pct) so that, after the processor takes
// its cut of the WHOLE charged amount, 3JN still receives `base`. Tunable via env
// (PROCESSING_FEE_PCT / PROCESSING_FEE_FIXED_MINOR); set PASS_PROCESSING_FEE=false
// to absorb it instead. Refundable HOLDS (room/visa deposits) never add it.
export const PROCESSING_FEE_PCT = 0.029;          // 2.9% processor rate
export const PROCESSING_FEE_FIXED_MINOR = 25;     // 25 minor units = £0.25 / $0.25 per txn
// Pure helper (safe in browser + Node): the fee, in the SAME minor unit as base.
export function processingFeeMinor(baseMinor, { pct = PROCESSING_FEE_PCT, fixedMinor = PROCESSING_FEE_FIXED_MINOR } = {}) {
  const base = Math.round(Number(baseMinor) || 0);
  if (!(base > 0)) return 0;
  const p = Math.min(0.5, Math.max(0, Number(pct) || 0));
  const f = Math.max(0, Math.round(Number(fixedMinor) || 0));
  const total = (base + f) / (1 - p); // gross-up so base survives the processor cut
  return Math.max(0, Math.round(total - base));
}
// GOLDEN-RULE PERK CAP: for every £1 of member perk 3JN gives (package discount +
// Travel Credit), it must keep at least £3 → perks may never exceed 25% of the
// gross margin on a booking (£4 gross − £1 perk = £3 kept = 3:1). This is a HARD
// cap enforced in pricing + credit, so the membership is structurally self-funding
// on every single booking, whatever the mix. Perks scale with margin: thin trips
// give little, fat-margin packages (bedbank) give the full headline savings.
export const MEMBER_PERK_MARGIN_SHARE = 0.25;
// ---- Visa support reservations (Revenue Source) -----------------------------
// A genuine, verifiable onward-flight reservation and a free-cancellation hotel
// reservation, issued for a visa application and valid long enough to cover an
// embassy appointment. Sold at a flat one-off SERVICE fee (not the fare/room
// cost — the reservations are held/refundable, never charged to the traveller).
// Members get a small discount; the service cost is near-zero so margin holds.
export const VISA_DOC_FEE_FLIGHT_GBP = 14.99; // onward/return flight reservation
export const VISA_DOC_FEE_HOTEL_GBP = 14.99;  // accommodation reservation
export const VISA_DOC_FEE_PACK_GBP = 24.99;   // both together (saves £4.99)
export const VISA_DOC_MEMBER_DISCOUNT = 0.20; // Travel+ members: 20% off the fee
export const VISA_DOC_VALIDITY_DAYS = 14;     // reservation stays valid this long
// REFUNDABLE ROOM DEPOSIT (liability transfer): a hotel reservation is a real
// booking on 3JN's bedbank account, so the customer puts down a refundable
// deposit that covers the room. It's released after the visa decision (booking
// cancelled, no charge); if the room is ever charged, the deposit covers it — so
// the customer carries the room cost, never 3JN. We only book a free-cancel room
// priced at/under this deposit, so it always covers the exposure.
export const VISA_HOTEL_DEPOSIT_PER_NIGHT_GBP = 30;
export const VISA_HOTEL_DEPOSIT_MIN_GBP = 40;
export const VISA_HOTEL_DEPOSIT_CAP_GBP = 200;
// Partners earn a share of what 3JN ACTUALLY takes on a flights-only booking
// (industry standard: affiliates get a % of the platform's commission, never
// of booking value) — plus lifetime attribution on the customer they brought.
// Trimmed 40% → 30% now the flight fee scales up to £15: 3JN keeps 70% of the
// larger take while partners still earn more per ticket on high-value fares.
export const FLIGHT_ONLY_PARTNER_SHARE = 0.30;
export const SAVINGS_SHARE_RATE = 0.10;   // 10% of value created vs market
// The savings-share only triggers when the AI creates REAL value: savings must
// exceed £100 (≈ $127 at the platform's 0.79 GBP anchor) before the 10% share
// is charged. Below that, the customer keeps 100% of the saving.
export const SAVINGS_SHARE_MIN_USD = 127;

// ---- Loyalty → Travel Credit (members only, flat, no tiers) ----------------
// REDESIGNED: the old four-rung ladder (Explorer/Voyager/Nomad/Elite) overlapped
// confusingly with the membership discount. Replaced by ONE simple mechanic:
// Travel+ members earn a flat % of what they spend back as Travel Credit toward
// their next trip. No tiers, no thresholds. Members-only (recurring-revenue
// payers), so it never bleeds the thin flight margin.
export const TRAVEL_CREDIT_RATE = 0.03; // members earn 3% of booking value as credit
export const TRAVEL_CREDIT_MEMBERS_ONLY = true;
// LOYALTY_TIERS retained as a single neutral tier for back-compat with callers
// that still read a "tier" — it grants NO discount (discounts come from
// membership only now, so the two never stack or confuse).
export const LOYALTY_TIERS = [
  { name: 'Member', minPoints: 0, discount: 0 },
];
// Points ledger kept internally for history, but points no longer grant a
// discount — Travel Credit (in £) is the member reward shown to customers.
export const POINTS_PER_USD = 0.4;
export const SIGNUP_BONUS_POINTS = 0;

// ---- ACU economy (blueprint Appendix B + §12.2) ---------------------------
export const ACU_ACTIONS = {
  intent: 6,
  flightSearch: 12,
  hotelSearch: 8,
  priceMonitor: 3,
  visaCheck: 10,
  riskBriefing: 18,
  chiefOfStaff: 12,
  expense: 5,
  privateAviation: 25,
  coworking: 8,
};
// Internal cost basis: what 1 ACU costs 3JN to serve (drives the AI-cost gate).
export const ACU_GBP = 0.003;
// Customer-facing sale/allocation rate: £1 buys 100 ACUs (members + top-ups).
export const ACU_PER_GBP = 100;
// Share of every membership fee returned as ACU on joining/renewal (the "10% of
// your fee funds your AI" rule shown on the cards). 10% keeps it consistent with
// the displayed figure AND leans profitable — members top up per search after.
export const MEMBERSHIP_ACU_FUND_RATE = 0.10;

// ---- Membership plans (blueprint §3.1) ------------------------------------
// Each plan auto-funds ACUs every billing period: 20% of the subscription,
// converted at £1 = 100 ACU. e.g. £12.99 → £2.598 → ~260 ACU / month.
// REDESIGNED: four overlapping tiers → TWO clear ones (plus a Free tier that isn't
// listed here). `discount` = the member package discount, funded from 3JN's
// commission and capped at it, so a booking is never sold below supplier cost.
// Members also pay no flight service fee and earn Travel Credit on every trip.
// FREE MEMBERSHIP: the monthly/annual fee is removed — every Travel+ tier is now
// free to join (pricePerMonth 0). The tiers still exist and still grant their
// perks (member package discount + reduced flat flight fee); the platform's
// revenue comes from the unified service charge + processing fee, not a sub.
export const MEMBERSHIP_TIERS = [
  { key: 'plus', name: 'Travel+', pricePerMonth: 0, discount: 0.05 },
  { key: 'family', name: 'Travel+ Family', pricePerMonth: 0, discount: 0.07 },
].map((t) => ({
  ...t,
  acuPerMonth: Math.round(t.pricePerMonth * MEMBERSHIP_ACU_FUND_RATE * ACU_PER_GBP),
  // Membership is sold as a cheap ONE-OFF ANNUAL fee = 2× the old monthly price.
  // Travel is occasional, so a small once-a-year fee for the member perks
  // (fee-free flights, priority, savings, lounge, visa support) beats a recurring
  // monthly charge — the real usage revenue comes from ACU top-ups per search.
  pricePerYear: Math.round(t.pricePerMonth * 2 * 100) / 100,
  // 20% of the annual fee is credited back as ACU (£1 = 100 ACU).
  acuPerYear: Math.round(t.pricePerMonth * 2 * MEMBERSHIP_ACU_FUND_RATE * ACU_PER_GBP),
}));

export const TIER_ACU_ALLOWANCE = Object.fromEntries(
  MEMBERSHIP_TIERS.map((t) => [t.name.replace('Travel+ ', ''), t.acuPerMonth]),
);

// 3JN Travel+ membership benefits (USP #9) — recurring revenue instead of
// one-off users. Every paid tier carries these seven benefit families.
export const TRAVEL_PLUS_BENEFITS = [
  'Priority searches', 'Travel alerts', 'Price monitoring', 'Discounted fees',
  'Premium support', 'Lounge offers', 'Visa support',
];

// Subscription catalogue (Revenue Source 8) — the seven plans, spanning the
// free tier, the four Travel+ memberships and the two corporate accounts.
export const SUBSCRIPTION_PLANS = [
  { key: 'free', name: 'Free', pricePerMonth: 0, engine: 'cached search tier' },
  ...MEMBERSHIP_TIERS.map((t) => ({ key: t.key, name: t.name.replace('Travel+ ', ''), pricePerMonth: t.pricePerMonth, engine: 'MEMBERSHIP_TIERS' })),
  { key: 'business', name: 'Business Travel', pricePerMonth: 99, engine: 'CORPORATE_PLANS (Team)' },
  { key: 'enterprise', name: 'Enterprise', pricePerMonth: 299, engine: 'CORPORATE_PLANS (Enterprise)' },
];

// ---- Corporate travel platform (spec §10: separate SaaS module) ------------
// Earns three ways per account: the monthly subscription, the standard 10%
// per-booking fee, and metered ACU usage.
export const CORPORATE_PLANS = [
  { key: 'team', name: 'Corporate Team', pricePerMonth: 99, seats: 15 },
  { key: 'enterprise', name: 'Corporate Enterprise', pricePerMonth: 299, seats: 100 },
].map((p) => ({
  ...p,
  features: [
    'Travel policies', 'Approval workflows', 'Expense management',
    'Invoice management', 'Employee travel profiles', 'Budget controls',
    'Department tracking', 'Travel analytics dashboard',
    'Staff travel booking', 'Cheapest compliant fare search',
  ],
  revenueStreams: ['Monthly subscription', '10% per-booking fee', 'Metered ACU usage'],
}));

// ---- Reliability floor for "cheapest *reliable*" --------------------------
export const RELIABILITY_FLOOR = 70;

// ---- Membership currency check (revenue-leak guard) ------------------------
// A membership only confers member benefits (member ACU rate, flat flight fee,
// package/visa discounts) while it is CURRENTLY PAID. `active` alone is a sticky
// flag — without this check a user could subscribe once, stop renewing, keep
// topping up ACU, and enjoy member pricing forever. So every benefit gate must
// go through here: benefits require active AND a renewal date that hasn't passed
// (plus a short grace for card-retry). Complimentary/comped memberships and
// legacy records without a renewal date never lapse on payment.
export function membershipCurrent(membership, now = Date.now(), graceDays = 3) {
  if (!membership || !membership.active) return false;
  if (membership.complimentary) return true;
  // FAIL CLOSED: a paid membership must carry a renewal date. A missing/unparseable
  // one is treated as LAPSED (deny benefits) rather than granting them forever —
  // every real path (subscribe/renew/adminSet/comp) sets renewsAt.
  if (!membership.renewsAt) return false;
  const until = Date.parse(membership.renewsAt);
  if (!Number.isFinite(until)) return false;
  return until + graceDays * 86400000 >= now;
}
