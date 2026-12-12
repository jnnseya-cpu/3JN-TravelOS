// Natural-language travel intent parser.
//
// The brief asks the system to "understand the travel intent" from a sentence
// like:
//   "I want to travel to Dubai with my family in August for 7 nights. I want
//    flights, hotel, visa, activities, internet abroad, airport transfer,
//    instalments and the cheapest reliable price."
//
// A production system would route this through an LLM. To keep the prototype
// fully self-contained and deterministic we use a rule-based parser that is
// good enough to demonstrate the full pipeline. It returns a normalised intent
// object the rest of the OS consumes.

import { findDestination, resolveDestinationFromText, airportForCity, resolveOrigin } from './destinations.js';

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

// Component requests we recognise, with the phrases that trigger them. The OS is
// multi-modal: a traveller can search trains, coaches, cruises or ferries — and
// must see ONLY what they ask for (no auto flights/hotel/activities).
const COMPONENT_TRIGGERS = {
  flights: ['flight', 'flights', 'fly', 'flying', 'airfare', 'plane'],
  train: ['train', 'trains', 'rail', 'eurostar', 'by rail', 'tgv', 'railway'],
  coach: ['coach', 'bus', 'megabus', 'flixbus', 'national express', 'by coach'],
  cruise: ['cruise', 'cruises', 'cruising', 'cruise ship', 'ocean liner'],
  ferry: ['ferry', 'ferries', 'crossing', 'by sea'],
  hotel: ['hotel', 'accommodation', 'stay', 'resort', 'apartment', 'host', 'airbnb', 'hostel', 'lodge', 'villa'],
  visa: ['visa'],
  activities: ['activity', 'activities', 'tours', 'excursion', 'things to do', 'experiences'],
  esim: ['internet', 'esim', 'e-sim', 'roaming', 'data abroad', 'sim card', 'sim'],
  transfer: ['transfer', 'airport pickup', 'airport pick-up', 'chauffeur', 'taxi'],
  carhire: ['car rental', 'car hire', 'rent a car', 'hire a car', 'bike rental', 'bike hire', 'scooter', 'self drive', 'self-drive'],
  tickets: ['event ticket', 'concert', 'show ticket', 'match ticket', 'attraction ticket', 'theatre', 'sports ticket'],
  boat: ['yacht', 'boat', 'sailing', 'catamaran', 'dhow', 'yacht charter'],
  insurance: ['insurance', 'cover', 'protection'],
  // Marketplace basket services — every add-on chip is a REAL searchable component.
  photographer: ['photographer', 'photo shoot', 'photoshoot', 'photography'],
  guide: ['tour guide', 'local guide', 'private guide', 'guide'],
  restaurant: ['restaurant', 'restaurants', 'dinner reservation', 'table booking', 'fine dining'],
  translator: ['translator', 'interpreter', 'translation'],
  driver: ['local driver', 'private driver', 'driver for the day', 'day driver', 'personal driver'],
};

function parseTravellers(text) {
  const lower = text.toLowerCase();
  let adults = 1;
  let children = 0;

  let infants = 0;

  const adultMatch = lower.match(/(\d+)\s*adult/);
  const childMatch = lower.match(/(\d+)\s*(child|children|kid)/);
  if (adultMatch) adults = parseInt(adultMatch[1], 10);
  if (childMatch) children = parseInt(childMatch[1], 10);

  // Infants / lap babies (under 2) — a distinct fare band (~10% of the adult
  // fare, on an adult's lap), so they must be counted, not dropped. "2 adults
  // and 1 infant", "with a baby", "an infant".
  const infantNum = lower.match(/(\d+)\s*(?:infants?|babies|baby|lap\s*infants?)\b/);
  if (infantNum) infants = parseInt(infantNum[1], 10);
  else if (/\b(?:a|an|one|1)\s+(?:infant|baby|lap\s*infant)\b/.test(lower) || /\bwith\s+(?:a\s+)?(?:infant|baby)\b/.test(lower)) infants = 1;

  // Child ages — "children 16,13 and 9 years old", "aged 16, 13, 9", and the
  // common typo "aged 16.13 and 9" (period instead of comma). The separator class
  // includes '.' so a mistyped list still captures every age, not just the first.
  // The separator is repeatable ((?:...)+): an Oxford-comma list "16, 14, and 9"
  // puts TWO separator tokens (", and") between the last two ages, which the old
  // single-token separator couldn't cross — so it silently dropped the final age.
  let childAges = [];
  const ageBlock = lower.match(/(?:child|children|kid|kids|aged?|ages)[^.\d]*?((?:\d{1,2}\s*(?:,|and|&|\/|\.|\s)+\s*){1,}\d{1,2}|\d{1,2})\s*(?:year|yr|yo|y\.?o\.?|years?\s*old)?/);
  if (ageBlock) {
    childAges = (ageBlock[1].match(/\d{1,2}/g) || []).map(Number).filter((a) => a >= 0 && a <= 17);
  }
  // Loose "N-year-old" ages stated WITHOUT a child/aged keyword — "my 9-year-old
  // son", "a 6 year old", "twins aged 4" — are children too. Capture them when the
  // keyword-anchored block above found nothing.
  if (!childAges.length) {
    childAges = [...lower.matchAll(/\b(\d{1,2})[\s-]*(?:year|yr)s?[\s-]*old\b|\b(\d{1,2})\s*yo\b/g)]
      .map((m) => Number(m[1] || m[2])).filter((a) => a >= 0 && a <= 17);
  }
  // RELATIONAL FAMILY TERMS: "with my wife and my 9-year-old son" must resolve to
  // 2 adults + 1 child WITHOUT needing "2 adults and 1 child" phrasing. Each
  // son/daughter is a child (a wife/husband/partner adds the second adult below).
  const relChildren = (lower.match(/\b(sons?|daughters?)\b/g) || []).length;
  // A child count is only INFERRED (never when the sentence gave an explicit "N
  // children") — take the greatest signal so no child is dropped or double-counted.
  if (!childMatch) children = Math.max(children, relChildren, childAges.length);

  if (!adultMatch && !childMatch) {
    // "family of 5", "group of 4", "party of 6" — an explicit headcount wins.
    const groupOf = lower.match(/\b(family|group|party)\s+of\s+(\d+)\b/);
    const peopleMatch = lower.match(/(\d+)\s*(?:people|persons|pax|travellers|travelers|of us|of you)\b/);
    if (groupOf) {
      const n = Math.max(1, parseInt(groupOf[2], 10));
      if (groupOf[1] === 'family') { adults = Math.min(2, n); children = Math.max(children, n - Math.min(2, n)); } // 2 adults + the rest children
      else { adults = n; }
    } else if (peopleMatch) {
      adults = Math.max(1, parseInt(peopleMatch[1], 10));
    } else if (/\bfamily\b/.test(lower)) {
      adults = 2;
      if (children === 0 && !childAges.length) children = 2; // an unspecified "family" → 2 children (don't override a child already found)
    } else if (/\bcouple\b|\bwife\b|\bhusband\b|\bpartner\b|\bspouse\b|\bfianc/.test(lower)) {
      adults = 2;
    } else if (/\bsolo\b|\balone\b|\bmyself\b|\bjust me\b/.test(lower)) {
      adults = 1;
    }
  }

  return { adults, children, infants, total: adults + children, childAges };
}

function parseNights(text) {
  const lower = text.toLowerCase();
  const nightMatch = lower.match(/(\d+)\s*night/);
  if (nightMatch) return parseInt(nightMatch[1], 10);
  const dayMatch = lower.match(/(\d+)\s*day/);
  if (dayMatch) return Math.max(1, parseInt(dayMatch[1], 10) - 1);
  const weekMatch = lower.match(/(\d+)\s*week/);
  if (weekMatch) return parseInt(weekMatch[1], 10) * 7;
  if (/\blong weekend\b/.test(lower)) return 3;
  if (/\bweekend\b/.test(lower)) return 2;
  return 7; // sensible default
}

function parseMonth(text) {
  const lower = text.toLowerCase();
  for (let i = 0; i < MONTHS.length; i++) {
    if (lower.includes(MONTHS[i])) return { index: i, name: MONTHS[i] };
  }
  return null;
}

// Minimum hotel star rating from the request ("4 or 5 star", "5-star", "4*",
// "four star"). Returns the LOWEST star mentioned (so "4 or 5 stars" → 4, and
// a stay below it is filtered out), or null when no star preference is stated.
function parseMinStars(text) {
  const t = text.toLowerCase();
  const nums = [];
  // digit forms: "5 star", "4-star", "4 or 5 stars", "4 and 5 star", "4*"
  let m; const re = /(\d)\s*(?:\*|stars?\b|(?:or|and|[-–])\s*(\d)\s*(?:\*|stars?\b))/g;
  while ((m = re.exec(t))) { if (m[1]) nums.push(+m[1]); if (m[2]) nums.push(+m[2]); }
  // word forms: "four star", "five-star"
  const W = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const wre = /\b(one|two|three|four|five)[\s-]?stars?\b/g;
  while ((m = wre.exec(t))) nums.push(W[m[1]]);
  const valid = nums.filter((n) => n >= 1 && n <= 5);
  return valid.length ? Math.min(...valid) : null;
}

function parseComponents(text) {
  const lower = ` ${text.toLowerCase()} `;
  const requested = new Set();
  for (const [component, triggers] of Object.entries(COMPONENT_TRIGGERS)) {
    // Whole-word match so "bus" doesn't fire on "business", "sim" on "simple", etc.
    if (triggers.some((t) => new RegExp(`\\b${t.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i').test(lower))) {
      requested.add(component);
    }
  }
  return requested;
}

// Parse explicit calendar dates from the request. Handles UK-style ranges the
// traveller actually types: "17/08 to 24/08", "17/08/2026 - 24/08/2026",
// "17-24 August", "August 17 to 24". Returns {checkIn, checkOut, nights,
// monthIndex} or null when no explicit date is present. DD/MM is assumed (the
// platform is UK-first); a value > 12 in the first slot confirms it.
export function parseExplicitDates(text, today = new Date()) {
  const baseYear = today.getUTCFullYear();
  const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  const rollYear = (m) => (m < today.getUTCMonth() ? baseYear + 1 : baseYear);

  // 0) ISO dates "YYYY-MM-DD" (and ISO ranges) — the format a date <input> and
  // many users type. Runs FIRST so the DD/MM matcher below never mis-reads it.
  const isoRe = /\b(\d{4})-(\d{2})-(\d{2})(?:\s*(?:to|until|till|→|➜|->|[\-–—])\s*(\d{4})-(\d{2})-(\d{2}))?/;
  const im = text.match(isoRe);
  if (im) {
    const y1 = +im[1], mo1 = +im[2], d1 = +im[3];
    if (mo1 >= 1 && mo1 <= 12 && d1 >= 1 && d1 <= 31) {
      if (im[4]) {
        const y2 = +im[4], mo2 = +im[5], d2 = +im[6];
        let ci = new Date(Date.UTC(y1, mo1 - 1, d1));
        let co = new Date(Date.UTC(y2, mo2 - 1, d2));
        if (co < ci) { const t = ci; ci = co; co = t; }
        const nights = Math.max(1, Math.round((co - ci) / 86400000));
        return { checkIn: ci.toISOString().slice(0, 10), checkOut: co.toISOString().slice(0, 10), nights, monthIndex: ci.getUTCMonth() };
      }
      return { checkIn: iso(y1, mo1 - 1, d1), checkOut: null, nights: null, monthIndex: mo1 - 1 };
    }
  }

  // 1) Numeric DD/MM[/YYYY] (optionally a range with to / - / – / until).
  const num = /\b(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\s*(?:to|until|till|→|➜|->|[\-–—])\s*(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?/i;
  let m = text.match(num);
  if (m) {
    const d1 = +m[1], mo1 = +m[2], d2 = +m[4], mo2 = +m[5];
    if (mo1 >= 1 && mo1 <= 12 && mo2 >= 1 && mo2 <= 12 && d1 <= 31 && d2 <= 31) {
      const y1 = m[3] ? normYear(m[3]) : rollYear(mo1 - 1);
      const y2 = m[6] ? normYear(m[6]) : (mo2 < mo1 ? y1 + 1 : y1);
      let ci = new Date(Date.UTC(y1, mo1 - 1, d1));
      let co = new Date(Date.UTC(y2, mo2 - 1, d2));
      // Traveller typed the range backwards ("24/08 to 17/08") — swap so check-in
      // is the earlier date, instead of a 1-night trip with an inverted date pair.
      if (co < ci) { const t = ci; ci = co; co = t; }
      const nights = Math.max(1, Math.round((co - ci) / 86400000));
      return { checkIn: ci.toISOString().slice(0, 10), checkOut: co.toISOString().slice(0, 10), nights, monthIndex: ci.getUTCMonth() };
    }
  }

  // 1b) Day range with a month name: "17-24 August" or "August 17 to 24". This
  // MUST run before the single DD/MM matcher below — otherwise "3-9 August" is
  // eaten by the DD/MM pattern as 3rd of month-9 (September), losing both the
  // real month and the checkout.
  {
    const mn = MONTHS.map((x) => x.slice(0, 3)).join('|');
    let dm = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:to|until|[\\-–—])\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(${mn})`, 'i'));
    if (!dm) dm = text.match(new RegExp(`\\b(${mn})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:to|until|[\\-–—])\\s*(\\d{1,2})`, 'i'));
    if (dm) {
      // Which alternative matched? First form starts with a day number; second
      // starts with the month name. `dm[3]` is truthy in BOTH, so it can't be
      // the discriminator — test whether group 1 is numeric.
      const firstIsDay = /^\d+$/.test(dm[1]);
      const monthTok = (firstIsDay ? dm[3] : dm[1]).toLowerCase().slice(0, 3);
      const mi = MONTHS.findIndex((x) => x.startsWith(monthTok));
      const d1 = +(firstIsDay ? dm[1] : dm[2]);
      const d2 = +(firstIsDay ? dm[2] : dm[3]);
      if (mi >= 0 && d1 && d2) {
        const y = rollYear(mi);
        const nights = Math.max(1, d2 - d1);
        return { checkIn: iso(y, mi, d1), checkOut: iso(y, mi, d2), nights, monthIndex: mi };
      }
    }
  }

  // 2) Single DD/MM[/YYYY] (no range) → use it as check-in.
  const single = /\b(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\b/;
  m = text.match(single);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] <= 31) {
    const d1 = +m[1], mo1 = +m[2];
    const y1 = m[3] ? normYear(m[3]) : rollYear(mo1 - 1);
    return { checkIn: iso(y1, mo1 - 1, d1), checkOut: null, nights: null, monthIndex: mo1 - 1 };
  }

  // 2b) Single date with a MONTH NAME: "03/october/2026", "3 October 2026",
  // "October 3 2026", "3rd of October 2026" → check-in date.
  // Match by the 3-letter root + optional trailing letters so abbreviations like
  // "sept", "oct", "3/sep/2026" parse the same as the full month name.
  const mnAll = MONTHS.map((x) => x.slice(0, 3)).join('|');
  let mnSingle = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?[\\/.\\-\\s]\\s*(${mnAll})[a-z]*[\\/.\\-\\s]\\s*(\\d{4})\\b`, 'i'));
  let dSingle, moSingle, ySingle;
  if (mnSingle) { dSingle = +mnSingle[1]; moSingle = MONTHS.findIndex((x) => x.startsWith(mnSingle[2].toLowerCase().slice(0, 3))); ySingle = +mnSingle[3]; }
  if (!mnSingle) {
    // "October 3 2026" / "October 3rd, 2026"
    mnSingle = text.match(new RegExp(`\\b(${mnAll})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\b`, 'i'));
    if (mnSingle) { dSingle = +mnSingle[2]; moSingle = MONTHS.findIndex((x) => x.startsWith(mnSingle[1].toLowerCase().slice(0, 3))); ySingle = mnSingle[3] ? +mnSingle[3] : rollYear(moSingle); }
  }
  if (!mnSingle) {
    // "3 October" / "3rd October" (no year) — day BEFORE month.
    mnSingle = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${mnAll})[a-z]*(?:\\s+(\\d{4}))?\\b`, 'i'));
    if (mnSingle) { dSingle = +mnSingle[1]; moSingle = MONTHS.findIndex((x) => x.startsWith(mnSingle[2].toLowerCase().slice(0, 3))); ySingle = mnSingle[3] ? +mnSingle[3] : rollYear(moSingle); }
  }
  if (mnSingle && moSingle >= 0 && dSingle >= 1 && dSingle <= 31) {
    return { checkIn: iso(ySingle, moSingle, dSingle), checkOut: null, nights: null, monthIndex: moSingle };
  }

  return null;
}

function normYear(s) {
  const n = parseInt(s, 10);
  return n < 100 ? 2000 + n : n;
}

function isoPlusNights(checkIn, nights) {
  const d = new Date(`${checkIn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (nights || 7));
  return d.toISOString().slice(0, 10);
}

// Neighbourhood / area for the hotel ("hotel in Sheikh Zayed Road", "stay in
// Downtown"). Stops at the next clause so trailing requests aren't swallowed.
function parseHotelArea(text) {
  const m = text.match(/\b(?:hotel|stay|accommodation|apartment)\b[^.,]*?\b(?:in|on|near|at|along|around)\s+([A-Za-zÀ-ÿ' \-]+?)(?=\s*(?:,|\.|;|\band\b|\bwith\b|\bfor\b|\bplus\b|$))/i);
  if (!m) return null;
  const area = m[1].trim().replace(/\s+/g, ' ');
  // Reject generic words that aren't a place.
  if (/^(the|a|an|some|any|good|nice|cheap|best)$/i.test(area) || area.length < 3) return null;
  return area.replace(/\b\w/g, (c) => c.toUpperCase());
}

// Build a check-in date for the requested month, in the current or next year.
function buildDates(monthInfo, nights, today = new Date()) {
  const targetMonth = monthInfo ? monthInfo.index : (today.getMonth() + 1) % 12;
  let year = today.getFullYear();
  // If the month has already passed this year, roll to next year.
  if (targetMonth < today.getMonth() || (targetMonth === today.getMonth() && today.getDate() > 20)) {
    year += 1;
  }
  const checkIn = new Date(Date.UTC(year, targetMonth, 12));
  const checkOut = new Date(checkIn);
  checkOut.setUTCDate(checkOut.getUTCDate() + nights);
  return {
    checkIn: checkIn.toISOString().slice(0, 10),
    checkOut: checkOut.toISOString().slice(0, 10),
  };
}

// Departure city — "from London", "departing Paris", "leaving from Lagos".
const ORIGIN_STOP = /^(to|in|for|with|on|during|next|this|and|by|the|my|our|a|an|cheapest|cheap|reliable|best|affordable|nights?|days?|weeks?|months?|please|return|one|way|alone|solo|myself|together|only|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/i;
function parseOrigin(text) {
  // The separator after the keyword tolerates punctuation, not just spaces, so a
  // glued "from.birmingham" / "from,birmingham" (a very common typo) still detects
  // the origin instead of silently defaulting to London.
  const m = (text || '').match(/\b(?:from|departing(?:\s+from)?|leaving(?:\s+from)?|fly(?:ing)?\s+(?:from|out\s+of)|out\s+of)[\s.,:;]+(.+)/i);
  if (!m) {
    // No explicit "from" — handle a leading "<City> to <Dest>" (e.g. the user's
    // "Birmingham to Kinshasa"), where the first token is a KNOWN city.
    const lead = (text || '').match(/^\s*([A-Za-zÀ-ÿ'’\- ]{3,30}?)\s+to\s+/i);
    if (lead) {
      const cand = lead[1].trim().replace(/\s+/g, ' ');
      // Resolve through the FULL origin resolver (ports + real cities + typo
      // tolerance), not the strict airport table — otherwise "Dover to X" (a
      // port) and "birminghsm to X" (a typo) both silently default to London.
      // We only accept a CONFIDENT match (not the fabricated approxCode
      // fallback), so a non-city lead like "I want" never becomes a fake origin.
      const strong = (n) => { const r = resolveOrigin(n); return r && !r.approxCode ? r.city : null; };
      const c1 = strong(cand);
      if (c1) return c1;
      // Try just the last word of the lead (e.g. "travel Birmingham to ...").
      const lastWord = cand.split(' ').pop();
      const c2 = lastWord && strong(lastWord);
      if (c2) return c2;
    }
    return null;
  }
  const words = m[1].replace(/[.,!?].*$/, '').split(/\s+/);
  const out = [];
  for (const w of words) {
    const clean = w.replace(/[^A-Za-zÀ-ÿ'’\-]/g, '');
    if (!clean || ORIGIN_STOP.test(clean) || /^\d/.test(w)) break;
    out.push(clean);
    if (out.length >= 3) break;
  }
  const name = out.join(' ').trim();
  return name && name.length > 1 ? name : null;
}

// Mixed-mode / multi-origin legs — one booking, different means and different
// departure points per direction: "out by train from London, back by ferry
// into Newcastle", "fly from Heathrow, returning into Manchester".
const LEG_MODE = { fly: 'flights', flight: 'flights', flights: 'flights', plane: 'flights', air: 'flights', train: 'train', rail: 'train', eurostar: 'train', coach: 'coach', bus: 'coach', ferry: 'ferry', cruise: 'cruise' };
const MODE_WORDS = 'fly|flight|flights|plane|air|train|rail|eurostar|coach|bus|ferry|cruise';
function parseLegs(raw) {
  const t = raw || '';
  const norm = (w) => LEG_MODE[(w || '').toLowerCase()] || null;
  // Outbound mode: "out/going/there by train", "train out", "take the train there".
  const outBy = t.match(new RegExp(`\\b(?:out(?:bound)?|going|go|there|travel(?:ling)? out)\\s+by\\s+(${MODE_WORDS})\\b`, 'i'))
    || t.match(new RegExp(`\\b(${MODE_WORDS})\\s+(?:out|there)\\b`, 'i'));
  // Return mode: "back/returning/home by ferry", "ferry back", "fly home".
  const backBy = t.match(new RegExp(`\\b(?:back|home|return(?:ing)?|coming back|come back)\\s+by\\s+(${MODE_WORDS})\\b`, 'i'))
    || t.match(new RegExp(`\\b(${MODE_WORDS})\\s+(?:back|home)\\b`, 'i'));
  // Return arrival point: "back into Newcastle", "returning (by ferry) into
  // Manchester" — a couple of words may sit between the return cue and "into".
  const backTo = t.match(/\b(?:back|return(?:ing)?)(?:\s+[\w'’-]+){0,3}?\s+(?:in)?to\s+([A-ZÀ-Þ][\w'’-]*(?:\s+[A-ZÀ-Þ][\w'’-]*)?)/);
  const outMode = norm(outBy && outBy[1]);
  const backMode = norm(backBy && backBy[1]);
  const backToCity = backTo ? backTo[1].trim() : null;
  // Legs exist only when the directions genuinely differ — different modes, or
  // a different return arrival point (split airports/stations/ports).
  if ((outMode && backMode && outMode !== backMode) || backToCity) {
    return { out: { mode: outMode || backMode || 'flights' }, back: { mode: backMode || outMode || 'flights', to: backToCity } };
  }
  return null;
}

// Multi-city circuit: "to A for 2 weeks, then to B for 2 weeks, then back home".
// Returns the ORDERED onward destination stops (name + nights) when 2+ distinct
// destinations are named beyond the origin; else null. Airport resolution and
// leg/date building happen in the planner (which owns the destination engine).
function parseMultiCity(raw, originName) {
  const t = String(raw || '');
  if (!/\bthen\b/i.test(t)) return null; // "then" is the multi-leg cue
  const origin = String(originName || '').trim().toLowerCase();
  const nightsOf = (s) => {
    const m = s.match(/for\s+(?:another\s+|a\s+further\s+)?(\d+)\s*(night|day|week)s?/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return m[2].toLowerCase() === 'week' ? n * 7 : n; // days ≈ nights for scheduling
  };
  const lastPlace = (s) => {
    const all = [...s.matchAll(/\bto\s+([A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){0,2})/g)];
    return all.length ? all[all.length - 1][1].trim().replace(/[.,;]+$/, '') : null;
  };
  const stops = [];
  for (const chunk of t.split(/\bthen\b/i)) {
    const p = lastPlace(chunk);
    if (p) stops.push({ name: p, nights: nightsOf(chunk) });
  }
  const onward = stops.filter((s) => s.name && s.name.toLowerCase() !== origin);
  if (onward.length < 2) return null; // one destination = a normal trip, not multi-city
  const returnsHome = stops.length > 0 && stops[stops.length - 1].name.toLowerCase() === origin;
  return { stops: onward, returnsHome };
}

// Group origins — one group converging from several departure cities in the
// SAME booking: "2 will come from Birmingham, 1 from London, 4 from Manchester
// and 2 from Nottingham". Each party keeps its own origin; dates, stay and
// booking are shared.
function parseGroupOrigins(raw) {
  const parties = [];
  // "<count> [will] [come/travel/fly/depart/leave/go] from <City>" — the verb is
  // optional but constrained, so "7 nights from London" can never match.
  const re = /(\d+)\s+(?:(?:will|would)\s+)?(?:come(?:s)?|coming|travel(?:ling|ing)?|depart(?:ing)?|fly(?:ing)?|flies|leave|leaving|going|go)?\s*from\s+([A-ZÀ-Þ][A-Za-zÀ-ÿ'’-]*(?:\s+[A-ZÀ-Þ][A-Za-zÀ-ÿ'’-]*)?)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const count = parseInt(m[1], 10);
    if (count >= 1 && count <= 40) parties.push({ count, city: m[2].trim() });
  }
  // A group needs at least two distinct parties; a single "<n> from <city>"
  // is just a headcount + origin, already handled by the base parsers.
  return parties.length >= 2 ? parties : null;
}

// Longest sensible free-text travel request. Anything beyond this is capped
// BEFORE the parser's ~70 regexes scan it, so an oversized body can't pin the
// single-threaded event loop (unauthenticated CPU-exhaustion / ReDoS guard).
const MAX_INTENT_TEXT = 2000;

export function parseIntent(text, ctx = {}, today = new Date()) {
  const raw = String(text || '').trim().slice(0, MAX_INTENT_TEXT);
  // Worldwide: resolve a catalogue city OR synthesise any destination on Earth.
  const destination = resolveDestinationFromText(raw);
  const originCity = parseOrigin(raw);
  const travellers = parseTravellers(raw);

  // Multi-origin group: parties from different cities, one shared booking.
  const groupParties = parseGroupOrigins(raw);
  if (groupParties) {
    const total = groupParties.reduce((s, p) => s + p.count, 0);
    travellers.adults = Math.max(1, total - (travellers.children || 0));
    travellers.total = travellers.adults + (travellers.children || 0);
  }
  const requested = parseComponents(raw);

  // "flights only" / "flight-only" / "only flights" — an explicit ONLY qualifier
  // on a transport mode means JUST that. Drop any stay/package extra that was
  // loosely triggered (e.g. the word "stay" or "apartment" firing 'hotel'), so a
  // flights-only request is never bundled into a 10% package with a hotel. Any
  // explicitly-named utility the traveller ALSO asked for (visa, eSIM) is kept.
  const onlyMode = raw.match(/\b(flights?|trains?|coach|ferry|cruise)\s*[- ]?\s*only\b/i)
    || raw.match(/\bonly\s+(flights?|trains?|coach|ferry|cruise)\b/i);
  if (onlyMode) {
    const m = onlyMode[1].toLowerCase().replace(/s$/, '');
    const modeKey = m === 'flight' ? 'flights' : m === 'train' ? 'train' : m;
    const STAY_AND_TRIP_EXTRAS = ['hotel', 'activities', 'transfer', 'carhire', 'boat', 'photographer', 'guide', 'restaurant', 'driver', 'tickets'];
    for (const c of [...requested]) {
      if (c !== modeKey && STAY_AND_TRIP_EXTRAS.includes(c)) requested.delete(c);
    }
    requested.add(modeKey);
  }

  // Explicit calendar dates the traveller typed take priority over a bare month.
  const explicit = parseExplicitDates(raw, today);
  const monthInfo = parseMonth(raw) || (explicit ? { index: explicit.monthIndex, name: MONTHS[explicit.monthIndex] } : null);
  // A "mini cruise" is a short 2-night ferry-cruise (e.g. Newcastle→Amsterdam),
  // NOT a week-long ocean liner — price and default duration differ.
  const miniCruise = /\bmini[\s-]?cruise\b/i.test(raw);
  // Nights: an explicit range defines them; else the stated "N nights"; else
  // default (2 for a mini cruise when nothing is stated, otherwise 7).
  const nightsStated = /\d+\s*(?:night|nights|day|days|week|weeks)/i.test(raw);
  let nights = (explicit && explicit.nights) || parseNights(raw);
  if (miniCruise && !nightsStated && !(explicit && explicit.nights)) nights = 2;
  // HOTEL-ONLY on a single date ("a hotel on 31/07") means ONE night — not a
  // 7-night holiday. A stay with no flights/transport and no stated duration or
  // check-out defaults to 1 night, so a one-night room isn't priced ×7.
  const stayOnly = requested.has('hotel') && !['flights', 'train', 'coach', 'ferry', 'cruise', 'cruise'].some((m) => requested.has(m));
  if (stayOnly && !nightsStated && !(explicit && explicit.nights) && !(explicit && explicit.checkOut)) nights = 1;
  // A trip is at least 1 night — never price a £0 "0-nights" hotel onto a package.
  nights = Math.max(1, Math.round(nights) || 1);
  // "get back by / return by / be home by <date>" — the typed date is the RETURN
  // deadline, not the check-in. Anchor check-out to it and back off the nights so
  // "4 nights, back by 30 Sept" becomes 26 Sept → 30 Sept, not a trip STARTING on
  // the 30th. Only applies to a single typed date (an explicit range already has
  // both ends).
  // NB: the alternatives must NOT swallow the trailing "by" that the anchor needs
  // — so "back" here matches "in/to/home" but never "by" (the plain "back … by"
  // is covered by the `back` word plus the `\bby\b` anchor).
  const returnDeadline = /\b(?:get\s+back|be\s+back|back(?:\s+(?:in|to|home))?|return(?:ing)?|fly\s+back|come\s+back|home)\b[^.]{0,40}\bby\b/i.test(raw);
  let dates;
  if (explicit && explicit.checkIn) {
    if (returnDeadline && !explicit.checkOut) {
      dates = { checkIn: isoPlusNights(explicit.checkIn, -(nights || 7)), checkOut: explicit.checkIn };
    } else {
      dates = { checkIn: explicit.checkIn, checkOut: explicit.checkOut || isoPlusNights(explicit.checkIn, nights) };
    }
  } else {
    dates = buildDates(monthInfo, nights, today);
  }

  // FLEXIBLE DEPARTURE WINDOW: "cheapest anytime between today and <date>",
  // "travel any time in that period", "cheapest date". The typed date is the
  // LATEST departure (the window END), NOT a fixed departure — the planner scans
  // the window for the cheapest day. We keep the trip length and set a provisional
  // near-term departure (≈ next week) so downstream stays valid until the day is
  // chosen. Deliberately NOT triggered by the common "cheapest flight/ticket"
  // phrasing — only explicit window language, so a normal dated search is unaffected.
  let flexWindow = null;
  const flexDepartCue = /\bany\s?time\b|\bany\s?day\b|\bany\s?date\b|\bwhenever\b|\bflexible\s+dates?\b/i.test(raw)
    || /\bcheapest\s+(?:date|day)\b/i.test(raw)
    || /\bbetween\s+(?:today|now|this\s+week|next\s+week)\b[^.]{0,40}\band\b/i.test(raw)
    || /\bcheapest\b[^.]{0,50}\bbetween\b[^.]{0,30}\band\b/i.test(raw);
  if (flexDepartCue && explicit && explicit.checkIn && !explicit.checkOut && !returnDeadline) {
    const todayISO = today.toISOString().slice(0, 10);
    const endISO = explicit.checkIn; // the typed date = the window's LATEST departure
    if (endISO > todayISO) {
      const prov = isoPlusNights(todayISO, 7); // ≈ next week, never past the window end
      const checkIn = prov <= endISO ? prov : todayISO;
      flexWindow = { start: todayISO, end: endISO };
      dates = { checkIn, checkOut: isoPlusNights(checkIn, nights) };
    }
  }

  // Board basis — "all inclusive", "half board", "B&B", "room only"…
  const BOARD_PATTERNS = [
    [/(ultra[\s-]?all[\s-]?inclusive)/i, 'Ultra all inclusive'],
    [/all[\s-]?inclusive/i, 'All inclusive'],
    [/full[\s-]?board/i, 'Full board'],
    [/half[\s-]?board/i, 'Half board'],
    [/bed\s*(?:&|and)\s*breakfast|\bb\s*&\s*b\b|\bbnb\b|with breakfast/i, 'Bed & breakfast'],
    [/room[\s-]?only|self[\s-]?catering/i, 'Room only'],
  ];
  const boardBasis = (BOARD_PATTERNS.find(([re]) => re.test(raw)) || [])[1] || null;

  // Hotel area / neighbourhood the traveller named ("hotel in Sheikh Zayed Road").
  const hotelArea = parseHotelArea(raw);
  // Budget-stay intent: hostels, guesthouses and budget hotel chains join the
  // scan so travellers who can't stretch to 3-5★ still get a verified bed.
  const budgetStay = /\b(hostel|backpack\w*|guest\s?house|budget\s+(hotel|stay|room|accommodation)|cheap\s+(hotel|stay|room|accommodation)|affordable\s+(hotel|stay|accommodation)|\bbudget\b)/i.test(raw);

  const wantsInstalments = /instal?ment|instalments|monthly|pay later|split/i.test(raw);
  const wantsCheapestReliable = /cheapest|reliable|best price|value|affordable/i.test(raw);
  // One-way / single journey — no return leg. "single" is qualified (ticket/
  // fare/flight/journey) so it never trips on "single room".
  const oneWay = /\bone[\s-]?way\b|\bsingle\s+(?:ticket|fare|flight|journey|leg)\b|\bno\s+return\b|\bnot\s+return(?:ing)?\b|\bnot\s+coming\s+back\b|\bnot\s+flying\s+back\b/i.test(raw);

  // Deliver exactly what the traveller asked for — the plain-English promise.
  // We NEVER invent components they didn't express. When they name none, we
  // infer only the obvious: an explicit holiday/package → the full bundle; a
  // clear "travel + stay" phrasing (nights/week/trip/visit) → flights + hotel;
  // anything genuinely unspecified → ask what they need (handled in plan()).
  const wantsFullPackage = /\b(holiday|holidays|package|all.?inclusive|getaway|vacation|honeymoon|full package|complete trip|everything)\b/i.test(raw);
  const travelStaySignal = /\b(\d+\s*(?:night|nights|day|days|week|weeks)|weekend|trip|travel|travelling|traveling|visit|visiting|staying|go to|going to|getaway)\b/i.test(raw);

  // Did the traveller EXPLICITLY name how to travel? If not, the planner opens
  // the journey to mode competition (ferry vs coach vs train vs flight).
  const modesExplicit = ['flights', 'train', 'coach', 'ferry', 'cruise'].some((m) => requested.has(m));

  // Multi-city circuit (A → B → C → home), one booking, several onward legs.
  const multiCity = parseMultiCity(raw, originCity);

  // Mixed-mode / split-origin legs (one booking, per-direction means & points).
  let legs = parseLegs(raw);
  // "back to <destination>" is a round trip, not a split return point.
  if (legs && legs.back.to && destination && destination.city && legs.back.to.toLowerCase() === destination.city.toLowerCase()) {
    legs.back.to = null;
    if (legs.out.mode === legs.back.mode) legs = null;
  }
  if (legs) {
    requested.add(legs.out.mode);
    requested.add(legs.back.mode);
  }
  // A multi-origin group implies getting everyone there: default to flights
  // when no journey mode was named ("a group traveling to Morocco by plane"
  // names it; "2 from Birmingham, 4 from Manchester to Marrakech" does not).
  if (groupParties && !['flights', 'train', 'coach', 'ferry', 'cruise'].some((m) => requested.has(m))) {
    requested.add('flights');
  }

  let needComponents = false;
  if (requested.size === 0 && destination) {
    if (wantsFullPackage) ['flights', 'hotel', 'activities', 'transfer', 'esim'].forEach((c) => requested.add(c));
    else if (travelStaySignal) ['flights', 'hotel'].forEach((c) => requested.add(c)); // implied "get there + stay"
    else needComponents = true; // truly unspecified — ask rather than assume
  }

  return {
    raw,
    destination, // null if not recognised
    travellers,
    nights,
    month: monthInfo ? monthInfo.name : null,
    dates,
    oneWay, // single journey — no return leg is priced or fabricated
    flexWindow, // flexible departure window { start, end } — planner scans for the cheapest day
    components: [...requested],
    minStars: parseMinStars(raw), // hotel star floor ("4 or 5 star") or null
    needComponents, // true → user named a place but no need; ask what they want
    wantsInstalments,
    wantsCheapestReliable,
    priority: wantsCheapestReliable ? 'cheapest-reliable' : 'balanced',
    nationality: ctx.country || 'GB',
    originCity, // the user's stated departure city (null if not given)
    modesExplicit: modesExplicit || !!legs || !!groupParties, // journey mode named by the traveller
    legs, // mixed-mode / split-origin legs (null for a simple round trip)
    multiCity, // ordered onward stops for an A→B→C→home circuit (null if not one)
    groupOrigins: groupParties ? { parties: groupParties } : null, // multi-origin group, one booking
    miniCruise, // short ferry-cruise rather than an ocean liner
    hotelArea, // requested hotel neighbourhood/road (null if not given)
    budgetStay, // hostels/guesthouses/budget chains unlocked in the hotel scan
    boardBasis, // requested board (Room only … Ultra all inclusive) or null
    recommendedDestination: destination?.recommendedFromCountry || null,
    unresolved: destination ? [] : ['destination'],
  };
}

// ---- Neural Intent Extraction: the parameter register ----------------------
// The landing page promises "over 40 distinct travel parameters" — this is the
// honest list of what the extraction pipeline above actually identifies from a
// natural-language request (plus the search preferences the planner merges in).
// Pinned by a test so the marketing claim can never drift from the engine.
export const INTENT_PARAMETERS = [
  // What & where
  'raw query', 'destination city', 'destination airport code', 'destination country',
  'worldwide destination synthesis', 'recommended destination (from origin country)',
  'origin city', 'origin airport / port resolution',
  // Who
  'adults', 'children', 'child ages', 'total party size',
  'multi-origin group parties', 'per-party origin city', 'per-party headcount',
  // When & how long
  'nights', 'travel month', 'explicit check-in date', 'explicit check-out date',
  'date-range vs bare-month distinction',
  // Components requested (never invented)
  'flights', 'hotel / stay', 'train', 'coach', 'ferry', 'ocean cruise',
  'mini-cruise distinction', 'activities', 'airport transfer', 'car hire',
  'eSIM', 'travel insurance', 'visa support', 'event tickets', 'boat / yacht charter',
  // Stay preferences
  'board basis (room-only → ultra all-inclusive)', 'hotel area / neighbourhood',
  // Journey shape
  'explicit travel mode (mode competition trigger)', 'outbound leg mode',
  'return leg mode', 'split return point',
  // Money & priorities
  'instalment preference', 'cheapest-reliable priority', 'budget tier / search depth',
  'full-package (holiday) signal', 'travel + stay signal',
  // Context injected
  'traveller nationality', 'direct-only flight preference', 'departure-time window',
  'loyalty tier (discount injection)',
];
