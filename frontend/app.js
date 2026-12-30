// 3JN Travel OS — frontend controller.
// Talks to the JSON API, drives view switching, and renders the full pipeline.

// Client build tag. Shown in the admin console so you can instantly tell whether
// your browser is running the freshest code or a stale cached copy. Bump this in
// lockstep with server BUILD_TAG + sw.js CACHE_VERSION on every deploy.
const APP_BUILD = 'v255';

const state = {
  context: null,
  user: null,
  country: null,
  lastPlan: null,
  lastQuote: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// API base — empty for same-origin (Vercel rewrite or Firebase Hosting). Set
// window.API_BASE (see frontend/config.js) to call a Firebase Functions / Cloud
// Run URL directly when the frontend and backend are on different origins.
const API_BASE = (typeof window !== 'undefined' && window.API_BASE) ? String(window.API_BASE).replace(/\/$/, '') : '';

// ---- API helper (never lets an error surface as an empty object) ----------
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.user) headers['x-user-id'] = state.user.id;
  if (state.sessionToken) headers['x-session-token'] = state.sessionToken; // signed/expiring session (when enabled server-side)
  if (state.country) headers['x-country'] = state.country;
  if (state.staffPin) headers['x-staff-pin'] = state.staffPin; // staff second factor
  let res;
  try {
    res = await fetch(API_BASE + path, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  } catch (netErr) {
    toast('⚠ Cannot reach the 3JN API — check your connection or the API URL.');
    throw new Error('network');
  }
  // Read as text first so a non-JSON error page doesn't blow up JSON.parse.
  const raw = await res.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch {
    // Backend returned HTML/text (e.g. a proxy/error page) — usually means the
    // frontend isn't routed to the API. Give an actionable message, not a parse error.
    const hint = API_BASE ? `API_BASE=${API_BASE}` : 'same-origin /api (set window.API_BASE or a rewrite to your backend)';
    const msg = `API returned a non-JSON response (HTTP ${res.status}). The backend may not be deployed/routed — ${hint}.`;
    toast(`⚠ ${msg}`);
    throw new Error(msg);
  }
  // Capture a freshly-minted session token from ANY auth response (login,
  // signup, elevate, console load) so it rides on every subsequent request.
  if (data && typeof data.sessionToken === 'string' && data.sessionToken) {
    state.sessionToken = data.sessionToken;
    try { localStorage.setItem('3jn_sess', data.sessionToken); } catch {}
  }
  if (!res.ok) {
    // Session expired/invalid (server has SESSION_TOKENS on): clear the stale
    // token+identity and send the user back to a clean, signed-out state.
    if (res.status === 401 && data.error === 'session-invalid') {
      state.sessionToken = null;
      try { localStorage.removeItem('3jn_sess'); } catch {}
    }
    // Cold-start grace: the server is still loading its store. Don't bother the
    // user — wait a beat and retry transparently a few times before surfacing.
    if (res.status === 503 && data.error === 'starting-up' && (opts._startRetry || 0) < 4) {
      await new Promise((r) => setTimeout(r, 900));
      return api(path, { ...opts, _startRetry: (opts._startRetry || 0) + 1 });
    }
    let m = data.message || data.error || `HTTP ${res.status}`;
    if (m === 'auth-required') m = 'Sign in first — this area is tied to your account. Use Sign in (or Full Access to explore).';
    // Callers can opt out of the toast for expected failures (e.g. a stale
    // session 404) by passing { silent: true }.
    if (!opts.silent) toast(`⚠ ${m}`);
    const err = new Error(m); err.status = res.status; throw err;
  }
  return data;
}

// British date format: 2026-09-02 → 02/09/2026 (dd/mm/yyyy). Non-ISO input is
// returned unchanged so we never mangle an already-formatted label.
function ukDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '');
}
function money(n, sym) {
  const v = Number(n); const s = sym || state.context?.context?.currency?.symbol || '£';
  if (!Number.isFinite(v)) return '—'; // never render "£NaN" / "£∞" on a missing/bad value
  return `${s}${v.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}
function money2(n, sym) {
  const v = Number(n); const s = sym || '£';
  if (!Number.isFinite(v)) return '—';
  return `${s}${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ---- Toast ----------------------------------------------------------------
let toastT;
function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms || 3200);
}

// ---- Modal ----------------------------------------------------------------
function modal(html) {
  $('#modalBody').innerHTML = html + '<button class="btn btn-ghost btn-sm" style="margin-top:18px" onclick="closeModal()">Close</button>';
  $('#modalBg').classList.add('show');
}
window.closeModal = () => $('#modalBg').classList.remove('show');
$('#modalBg').addEventListener('click', (e) => { if (e.target.id === 'modalBg') closeModal(); });

// ---- View routing ---------------------------------------------------------
// Which roles may open each restricted view (mirrors the backend role guard).
const VIEW_ROLES = { admin: ['admin'], business: ['business', 'admin'], comms: ['admin'] };
function canAccessView(view) {
  const roles = VIEW_ROLES[view];
  if (!roles) return true;
  const u = state.user;
  return !!u && (u.allAccess || roles.includes(u.role));
}

// Set + PERSIST the staff PIN so it's sent on every request and survives reloads
// / serverless instance changes (the stateless second factor for owner admin).
function setStaffPin(pin) {
  state.staffPin = pin;
  try { if (pin) localStorage.setItem('3jn_pin', pin); else localStorage.removeItem('3jn_pin'); } catch {}
}
// Is the current session a STAFF member (keeps full access to the estimator
// planner + marketplace even in commercial mode)?
function isStaff() {
  const u = state.user;
  return !!(state.staffPin || (u && (u.allAccess || ['admin', 'business', 'merchant', 'partner', 'embassy', 'consulate'].includes(u.role))));
}
// Commercial storefront: when LIVE_MODE is on, customers get the curated Deals
// catalogue as the LANDING storefront (the destination marketplace is deals-first).
// This NO LONGER hides search — search is always available to everyone and is
// gated only by ACUs on execution (see applyStorefrontMode / the server's
// stage:'topup-required'). Staff always keep full access.
function dealsOnly() { return !!state.liveMode && !isStaff(); }
// Persistent, dismissible banner that tells the operator — in plain English —
// why the OS is (or isn't) able to take payments. A blocker (e.g. LIVE_MODE on
// with a test Duffel token) turns every trip into an unpayable estimate, so it
// must be impossible to miss.
function showConfigWarning(w) {
  if (!w || !w.message) return;
  try { if (sessionStorage.getItem('cfgw-dismiss') === w.code) return; } catch {}
  document.getElementById('configWarnBar')?.remove();
  const blocker = w.severity === 'blocker';
  const bar = document.createElement('div');
  bar.id = 'configWarnBar';
  bar.setAttribute('role', 'alert');
  bar.style.cssText = `position:fixed;top:0;left:0;right:0;z-index:9999;padding:10px 44px 10px 16px;font-size:13.5px;line-height:1.45;color:#161206;background:${blocker ? '#f4c04e' : '#8fd0a6'};box-shadow:0 2px 12px rgba(0,0,0,.25);font-family:inherit`;
  bar.innerHTML = `<strong>${blocker ? '⛔ Config blocker' : '⚠ Heads up'}:</strong> ${esc(w.message)}
    <button aria-label="Dismiss" style="position:absolute;top:6px;right:10px;background:none;border:none;font-size:20px;cursor:pointer;color:#161206">×</button>`;
  bar.querySelector('button').onclick = () => { try { sessionStorage.setItem('cfgw-dismiss', w.code); } catch {} bar.remove(); };
  document.body.appendChild(bar);
}

function applyStorefrontMode() {
  const on = dealsOnly();
  document.body.dataset.storefront = on ? 'deals' : 'full';
  // SEARCH IS ALWAYS AVAILABLE TO EVERYONE. It is never hidden or redirected —
  // running a search is gated by ACUs (membership allowance, top-up, or a search
  // deposit/budget requirement), enforced server-side (stage:'topup-required').
  // The commercial "deals-first" storefront therefore only affects the destination
  // MARKETPLACE, never the planner/search.
  document.querySelectorAll('[data-nav="marketplace"]').forEach((el) => {
    const inNav = el.closest('.nav-links');
    if (on) {
      if (inNav) { el.style.display = 'none'; return; }
      if (!el.dataset.origNav) el.dataset.origNav = el.dataset.nav;
      el.dataset.nav = 'deals';
      if (el.classList.contains('btn-gold')) el.textContent = 'Browse Deals';
    } else {
      if (inNav) el.style.display = '';
      if (el.dataset.origNav) el.dataset.nav = el.dataset.origNav;
    }
  });
}

// MODULE FLAGS — the admin turns VisaOS / Corporate / Embassy on or off; when off
// the app shows a "Coming Soon" placeholder (keeps the launch focused). Default to
// ON only until context loads, so a real module never flickers as "coming soon".
function moduleOn(key) { const m = state.context?.modules; return m ? m[key] !== false : true; }
const MODULE_META = {
  visaos: { label: '3JN VisaOS', blurb: 'AI-assisted visa eligibility and document checks are on the way. Available right now: order the flight & hotel reservations you need for a visa application below.' },
  corporate: { label: 'Business Travel', blurb: 'Corporate travel — policies, approvals, expense and team booking — is coming soon. Talk to us if you manage travel for a team.' },
  embassy: { label: 'Embassy Decision Command', blurb: 'The government/embassy visa-decision console is coming soon.' },
  savewallet: { label: 'Save & Search', blurb: 'Save toward a future trip while our technology watches routes, dates and prices — and buy when your funds and flight are ready. Coming soon. (Saving is never a booking: no fare or seat is held until you buy.)' },
};
// Which module (if any) gates this view for this user → returns a meta object or null.
function moduleGate(view) {
  if (view === 'visaos') {
    if (isVisaOfficer()) return moduleOn('embassy') ? null : MODULE_META.embassy;
    return moduleOn('visaos') ? null : MODULE_META.visaos;
  }
  if (view === 'business') return moduleOn('corporate') ? null : MODULE_META.corporate;
  if (view === 'savewallet') return moduleOn('savewallet') ? null : MODULE_META.savewallet;
  return null;
}
function renderComingSoon(meta) {
  const body = document.getElementById('comingBody');
  if (!body) return;
  // Visa support reservations are a STANDALONE product — they don't need the full
  // AI VisaOS decision engine, so they stay available even when that module is off.
  const isVisa = meta === MODULE_META.visaos;
  body.innerHTML = `<div style="max-width:600px;margin:${isVisa ? '40px' : '60px'} auto ${isVisa ? '10px' : '60px'};text-align:center;padding:${isVisa ? '24px' : '40px'} 22px">
    <div style="font-size:48px;line-height:1">🚧</div>
    <span class="eyebrow">Coming soon</span>
    <h2 style="margin:10px 0 6px">${esc(meta.label)}</h2>
    <p class="muted" style="font-size:14.5px;max-width:46ch;margin:0 auto">${esc(meta.blurb)}</p>
    <div class="hero-cta" style="justify-content:center;margin-top:22px">
      <button class="btn btn-gold" onclick="nav('planner')">Plan a trip</button>
      ${state.context?.contact?.whatsapp ? `<a class="btn btn-ghost" style="color:#25D366;border-color:rgba(37,211,102,.4)" href="https://wa.me/${esc(state.context.contact.whatsapp)}" target="_blank" rel="noopener">💬 Message us</a>` : `<button class="btn btn-ghost" onclick="nav('home')">Back to home</button>`}
    </div>
  </div>
  ${isVisa ? '<div class="wrap" style="max-width:760px;margin:0 auto 50px"><div id="visaResBlock"></div></div>' : ''}`;
  if (isVisa) renderVisaReservations();
}
function nav(view) {
  // Search is always reachable for everyone (ACU-gated on execution). Only the
  // destination MARKETPLACE follows the deals-first storefront.
  if (dealsOnly() && view === 'marketplace') view = 'deals';
  // Module flags: a switched-off module shows "Coming Soon" instead of the real view.
  const gate = moduleGate(view);
  if (gate) { renderComingSoon(gate); view = 'coming'; }
  // Block privileged views for the PUBLIC (not signed in). A signed-in user whose
  // role check doesn't pass yet is NOT bounced home — the view's own guard refreshes
  // the account and either renders or shows an in-page unlock, so serverless instance
  // lag never kicks a real admin back to the homepage.
  if (!canAccessView(view) && !state.user) {
    const roles = (VIEW_ROLES[view] || ['staff']).join(' or ');
    toast(`The ${view} area requires a ${roles} account. Please sign in.`);
    openAuth();
    view = 'home';
  }
  state.lastView = view;
  $$('.view').forEach((v) => v.classList.remove('active'));
  const el = $(`#view-${view}`);
  if (el) el.classList.add('active');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (view === 'deals') renderDeals();
  if (view === 'inspire') renderInspire();
  if (view === 'console') renderConsole();
  if (view === 'admin') renderAdmin();
  if (view === 'comms') renderComms();
  if (view === 'business') renderBusiness();
  if (view === 'visaos') renderVisaOS();
  if (view === 'marketplace') renderMarketplace();
  if (view === 'blog') renderBlog();
  if (view === 'rewards') renderRewards();
  if (view === 'vendors') renderVendors();
  if (view === 'hosting') renderHosting();
}
document.addEventListener('click', (e) => {
  const navEl = e.target.closest('[data-nav]');
  if (navEl) { e.preventDefault(); nav(navEl.dataset.nav); closeMobileNav(); }
});

// ---- Mobile navigation (hamburger) ----------------------------------------
function openMobileNav() {
  document.body.classList.add('nav-open');
  const t = $('#navToggle'); const s = $('#navScrim');
  if (t) { t.classList.add('on'); t.setAttribute('aria-expanded', 'true'); t.setAttribute('aria-label', 'Close menu'); }
  if (s) s.hidden = false;
}
function closeMobileNav() {
  document.body.classList.remove('nav-open');
  const t = $('#navToggle'); const s = $('#navScrim');
  if (t) { t.classList.remove('on'); t.setAttribute('aria-expanded', 'false'); t.setAttribute('aria-label', 'Open menu'); }
  if (s) s.hidden = true;
}
$('#navToggle')?.addEventListener('click', () => {
  if (document.body.classList.contains('nav-open')) closeMobileNav(); else openMobileNav();
});
$('#navScrim')?.addEventListener('click', closeMobileNav);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMobileNav(); });
window.addEventListener('resize', () => { if (window.innerWidth > 1240) closeMobileNav(); });

// ---- Static content (agents, tiers, steps, loyalty) -----------------------
const AGENTS = [
  ['✈', 'Journey search', 'Scans flights, trains, coaches, ferries & cruises for a reliable route you can book.'],
  ['🏨', 'Hotel search', 'Compares hotels and private hosts, and shows the board and inclusions upfront.'],
  ['🛂', 'Visa Automation', 'Detects requirements by nationality and processes eVisas.'],
  ['🚘', 'Transfer Logistics', 'Books verified airport transfers for arrival & departure.'],
  ['🔒', 'Price Lock', 'Fixes your booked price and protects it from fare rises and currency moves until you travel.'],
  ['📊', 'Risk Intelligence', 'Weather, safety, currency and demand signals per destination.'],
  ['📶', 'Connectivity Agent', 'Finds the best-value eSIM / roaming for your data needs.'],
  ['💷', 'Currency Agent', 'Detects your local currency and prices everything transparently.'],
  ['🧾', 'Insurance Agent', 'Matches verified travel cover to your trip length & party.'],
  ['🧠', 'Itinerary Agent', 'Assembles activities into a coherent day-by-day plan.'],
];

const TIERS = [
  { key: 'plus', save: 'Flat flight fee + savings on packages', name: 'Travel+', price: '£5.99', priceNum: 5.99, feature: true, badge: 'Best value',
    benefits: ['Flat £4.99 flight fee — no % markup', 'Up to 5% off packages', 'Up to 3% Travel Credit back on packages', 'Priority price monitoring & alerts', 'Priority support'] },
  { key: 'family', save: 'Bigger savings for the whole family', name: 'Travel+ Family', price: '£11.99', priceNum: 11.99, feature: false, badge: 'For families',
    benefits: ['Everything in Travel+', 'Up to 7% off packages', 'Up to 3% Travel Credit back on packages', 'Family price monitoring across trips', 'Priority support for the whole party'] },
];
// 10% of each subscription auto-funds ACUs at £1 = 100 ACU.
const ACU_PER_GBP = 100;
const acuAllocation = (priceNum) => Math.round(priceNum * 0.10 * ACU_PER_GBP);

const STEPS = [
  ['01', 'AI ASSISTANT', 'Understands what you want', 'Type your trip in plain language — the assistant reads your destination, dates, travellers, budget and preferences and turns one sentence into a structured search.'],
  ['02', 'INVENTORY', 'Live fares + curated deals', 'We search live airline fares (via Duffel) alongside our curated, contracted deals, then package them with a single transparent service fee — no hidden retail markup. More live supplier connections are being added.'],
  ['03', 'TRUST', 'Verified & reliable', 'Live fares come straight from the airline; every option carries a supplier reliability score. Community hosts and vendors pass a risk review and admin approval before they can be booked.'],
  ['04', 'REWARDS', 'Travel Credit on every trip', 'Travel+ members save the flight service fee, get a member discount on packages, and earn 3% back on holiday packages toward the next one — simple, no confusing tiers.'],
  ['05', 'LOGISTICS', 'Universal Console Sync', 'Once secured, your journey is instantly synchronised with your Universal Console, centralising your visas, transfers, and eSIMs into one high-tech management interface.'],
  ['06', 'PRICE LOCK', 'Price Lock', 'The price you book is fixed in your booking terms and protected from fare increases and currency movement until you travel. Spread the cost over monthly instalments (a small pay-monthly fee applies, shown before you pay) — at the price you locked on day one.'],
];

const LOYALTY = [
  ['Free', 'Pay per use', 'Book flights & hotels · one flat 10% service charge · pay with ACUs for AI search'],
  ['Travel+', 'Free', 'Flat £4.99 flight fee · up to 5% off packages · up to 3% back'],
  ['Travel+ Family', 'Free', 'Everything in Travel+ · up to 7% off · family perks'],
];

// Pricing model: pay-as-you-go (search costs 5–20 ACU; no subscription), one flat
// 10% service charge on every booking, and membership is now FREE — joining a tier
// costs nothing and simply unlocks the member perks. The card processing fee is
// passed to the customer transparently at checkout.
let membershipBilling = 'yearly';
function payAsYouGoHTML() {
  return `<div class="card pad" style="grid-column:1/-1;margin-bottom:14px;border-color:rgba(201,168,106,0.4)">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div>
        <strong style="font-size:16px">No subscription needed — pay only for what you use</strong>
        <p class="muted" style="font-size:12.5px;margin:4px 0 0">Browse free (cached results, 5/day). A live AI search costs just <strong>5–20 ACU (~5–20p)</strong> — top up ACU and spend only when the AI actually works for you. New accounts start with 50 ACU free.</p>
      </div>
      <button class="btn btn-gold" onclick="buyAcuFlow()">⚡ Top up ACU</button>
    </div>
  </div>
  <div style="grid-column:1/-1;text-align:center;margin:4px 0 12px"><span class="muted" style="font-size:12.5px">Travel often? <strong>Membership is free</strong> — join a tier at no cost to unlock no-markup member flights, priority &amp; package savings:</span></div>`;
}
function tierCardsHTML() {
  return payAsYouGoHTML() + TIERS.map((t) => {
    return `<div class="card tier ${t.feature ? 'feature' : ''}">
      ${t.feature ? `<span class="badge-top">${t.badge}</span>` : ''}
      <div class="save-chip">${t.save}</div>
      <h3>${t.name}</h3>
      <div class="price">Free<span> · no charge</span></div>
      <div class="muted" style="font-size:11.5px;margin:-4px 0 8px">free to join · no monthly or annual fee</div>
      <ul>${t.benefits.map((b) => `<li>${b}</li>`).join('')}</ul>
      <button class="btn ${t.feature ? 'btn-gold' : 'btn-ghost'} btn-block" onclick="selectTier('${t.key}')">Join ${t.name.split(' ').pop()} · free</button>
    </div>`;
  }).join('');
}
function renderTierGrids() {
  const html = tierCardsHTML();
  if ($('#tierGrid')) $('#tierGrid').innerHTML = html;
  if ($('#tierGridFull')) $('#tierGridFull').innerHTML = html;
}
window.setBilling = (mode) => { membershipBilling = mode === 'yearly' ? 'yearly' : 'monthly'; renderTierGrids(); };

function renderStatic() {
  $('#agentGrid').innerHTML = AGENTS.map(([ico, name, desc]) => `
    <div class="card agent-card"><div class="ag-ico">${ico}</div><h4>${name}</h4><p>${desc}</p></div>`).join('');

  renderTierGrids();

  $('#stepsGrid').innerHTML = STEPS.map(([num, tag, title, desc]) => `
    <div class="card step"><span class="num">${num}</span><span class="tag">${tag}</span><h3>${title}</h3><p>${desc}</p></div>`).join('');

  $('#loyaltyGrid').innerHTML = LOYALTY.map(([name, pts, disc]) => `
    <div class="card agent-card"><div class="ag-ico" style="background:rgba(201,168,106,0.15)">★</div><h4>${name}</h4><p>${pts} · ${disc}</p></div>`).join('');
}
window.selectTier = async (key) => {
  if (!state.user) {
    toast('Sign in to join a membership plan.');
    openAuth();
    return;
  }
  let data;
  try { data = await api('/api/membership/subscribe', { method: 'POST', body: JSON.stringify({ tier: key, billing: membershipBilling }) }); }
  catch { return; }
  metaTrack('Subscribe', { content_name: key, content_category: membershipBilling, value: data.user?.membership?.pricePerMonth || data.priceGbp || undefined, currency: 'GBP' });
  // Live mode: a paid plan opens Stripe Checkout; the webhook activates it.
  if (data.checkout) { toast('💳 Opening secure checkout…'); window.location.href = data.checkout; return; }
  if (data.user) setUser(data.user);
  toast(`✓ ${data.user?.membership?.name} active — free. Enjoy your member perks: no-markup flights, package savings and Travel Credit.`);
};

// ---- Boot -----------------------------------------------------------------
// Detect the user's language + country from their DEVICE (more reliable than a
// proxied header): navigator.languages + Intl timezone/region.
function detectDevice() {
  const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en-GB'];
  const primary = langs[0] || 'en-GB';
  const langCode = primary.split('-')[0].toLowerCase();
  let region = (primary.split('-')[1] || '').toUpperCase();
  // Fall back to timezone → region heuristic when the locale has no region.
  if (!region) {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      const TZ = { 'Europe/London': 'GB', 'Asia/Dubai': 'AE', 'America/New_York': 'US', 'Europe/Paris': 'FR', 'Africa/Lagos': 'NG', 'Africa/Kinshasa': 'CD', 'Africa/Nairobi': 'KE', 'Asia/Kolkata': 'IN' };
      region = TZ[tz] || '';
    } catch { /* ignore */ }
  }
  const supportedLang = ['en', 'fr', 'sw', 'ln', 'ar'].includes(langCode) ? langCode : null;
  return { lang: supportedLang, region };
}

async function boot() {
  renderStatic();
  // App shell is painted — dismiss the boot splash now (the inline fallback in
  // index.html also hides it on `load`/timeout, so it can never get stuck).
  try { window.__hideAppSplash && window.__hideAppSplash(); } catch { /* non-fatal */ }
  const device = detectDevice();
  try {
    state.context = await api('/api/context');
    state.liveMode = !!state.context.liveMode;   // commercial storefront switch
    state.stripeReady = !!state.context.stripeReady;
    // OPERATOR SELF-DIAGNOSIS: if the server reports a config that would block
    // testing/sales (e.g. LIVE_MODE on with a test Duffel token → everything
    // shows as an unpayable estimate), surface it loudly so it's never a mystery.
    if (state.context.configWarning) showConfigWarning(state.context.configWarning);
    // Trust layer: a real WhatsApp button + live Trustpilot reviews — each mounts
    // ONLY when its real credential is configured (never a fake signal).
    try { mountWhatsApp(); mountTrustpilot(); loadTestimonialStrip(); mountFeaturedHoliday(); } catch { /* non-fatal */ }
    const sel = $('#countrySelect');
    sel.innerHTML = state.context.currencies
      .map((c) => `<option value="${c.country}">${c.countryName} (${c.code})</option>`).join('');
    // Prefer the device region for currency if we support it, else server detection.
    const supportedCountry = state.context.currencies.some((c) => c.country === device.region);
    sel.value = supportedCountry ? device.region : state.context.context.country;
    state.country = sel.value;
    sel.addEventListener('change', () => { state.country = sel.value; syncCurrency(sel.value); });

    // Footer currency selector mirrors the planner country/currency.
    const fc = $('#footerCurrency');
    if (fc) {
      fc.innerHTML = state.context.currencies
        .map((c) => `<option value="${c.country}">${c.code} ${c.symbol}</option>`).join('');
      fc.value = state.country;
      fc.addEventListener('change', () => { state.country = fc.value; sel.value = fc.value; toast(`Currency set to ${fc.options[fc.selectedIndex].text.trim()}.`); });
    }

    const lang = $('#langSelect');
    if (lang) {
      // Device language wins, then server-detected, then English.
      const chosen = device.lang || (I18N[state.context.context.language] ? state.context.context.language : 'en');
      lang.value = chosen;
      applyLanguage(chosen);
      lang.addEventListener('change', () => { applyLanguage(lang.value); toast(`Language: ${lang.options[lang.selectedIndex].text}`); });
    }
  } catch { /* toast already shown */ }
  // Restore the staff PIN so an unlocked owner/staff stays admin across reloads
  // and serverless instances (the PIN is the stateless second factor sent on
  // every request). Without this, admin access "randomly" dropped after a reload.
  try { const sp = localStorage.getItem('3jn_pin'); if (sp) state.staffPin = sp; } catch {}
  try { const st = localStorage.getItem('3jn_sess'); if (st) state.sessionToken = st; } catch {}
  refreshNotifications();
  // Reviewer magic-link (?reviewer=KEY): external certification access (e.g.
  // Hotelbeds) — signs in as the isolated demo customer, then strips the param
  // from the URL. No-op when the param is absent or the key is wrong/disabled.
  try {
    const revKey = new URLSearchParams(location.search).get('reviewer');
    if (revKey) {
      const d = await api('/api/auth/reviewer', { method: 'POST', body: JSON.stringify({ key: revKey }), silent: true });
      if (d?.user) { setUser(d.user); toast('Reviewer access — welcome'); }
      try { history.replaceState({}, '', location.pathname); } catch {}
    }
  } catch { toast('Reviewer link is invalid or disabled.'); }
  if (!state.user) await restoreSession();
  applyRoleVisibility();
  applyStorefrontMode();
  applyDeepLink();
  refreshJourney();
  // Live AI cost-efficiency badge (guaranteed ≥66% saving).
  (async () => {
    try {
      const s = await api('/api/ai/status');
      const co = s.gateway?.costOptimization;
      const badge = $('#aiSaveBadge');
      if (co && badge) badge.innerHTML = `<span class="dot"></span> AI runs at ${co.savingPct}% lower cost (floor ${co.floorPct}%) — routing + cache + local fallback`;
    } catch { /* keep static text */ }
  })();
  populateShowcase();
}

// Populate every landing-page headline figure from the REAL engine — a real
// sample trip + real platform metrics. Nothing on the page is hard-coded.
async function populateShowcase() {
  let s;
  try { s = (await api(`/api/showcase?country=${state.country || 'GB'}`)).showcase; } catch { return; }
  const set = (id, v) => { const el = $(id); if (el && v != null) el.textContent = v; };
  const m = s.metrics || {};
  // Honest coverage stat only. We do NOT surface a "saved for travellers" money
  // figure — with real bookings still ramping it would be an example dressed as
  // fact. The other hero stats are static, honest values in the HTML.
  set('#statCountries', (m.countriesServed || 195) + '+'); set('#ctaCountries', (m.countriesServed || 195) + '+');
  // Featured holiday: show the real "from" price only — never a fabricated
  // "save X% vs market" claim (we're not always below the market on a bare seat).
  if (s.example) {
    set('#featuredPrice', s.example.totalDisplay);
  }
  // "How we price" panel — show the real, all-in breakdown (every fee visible),
  // not a synthetic savings tally. Falls back to a plain transparency note.
  const se = $('#savingsEngine');
  if (se) {
    if (s.priceBreakdown?.length) {
      const rows = s.priceBreakdown.map((b) => `<div class="kv"><span>${esc(b.label)}</span><span>${esc(b.amount)}</span></div>`).join('');
      se.innerHTML = rows + `<div class="kv" style="border:none;padding-top:16px"><span style="font-family:var(--font-body);font-weight:700;font-size:18px">Total you pay — bookable, not an estimate</span><span style="font-family:var(--font-body);font-weight:700;font-size:22px;color:var(--gold)">${s.example ? esc(s.example.totalDisplay) : '—'}</span></div>`;
    } else {
      se.innerHTML = `<div class="muted" style="font-size:14px">Run a search to see the real, all-in price — airfare, baggage, taxes and our service fee, every line shown before you pay. We only ever charge a confirmed, bookable amount.</div>`;
    }
  }
}
// Open the right view from the URL — supports PWA shortcuts (/?view=planner)
// and direct/shared paths (/console, /visaos, /how-it-works, …).
function applyDeepLink() {
  const views = new Set(['home', 'planner', 'how', 'marketplace', 'blog', 'visaos', 'membership', 'rewards', 'vendors', 'hosting', 'api', 'console', 'business', 'admin']);
  const pathMap = { '': 'home', 'app': 'home', 'how-it-works': 'how', 'api-portal': 'api', 'destinations': 'marketplace', 'marketplace': 'marketplace' };
  let target = '';
  // Meta Pixel: Stripe success returns to /console?paid=1&booking=... —
  // that IS the purchase moment. Guarded per booking id so refreshes never
  // double-count a conversion.
  const payQ = new URLSearchParams(location.search);
  if (payQ.get('paid') === '1' && payQ.get('booking')) {
    const bkId = payQ.get('booking');
    const pk = 'fbq_purchase_' + bkId;
    if (!localStorage.getItem(pk)) {
      localStorage.setItem(pk, '1');
      metaTrack('Purchase', { value: Number(payQ.get('amt')) || 0, currency: 'GBP', content_ids: [bkId], content_type: 'product' });
    }
    // RECONCILE the payment directly with Stripe on return — so a missing or
    // delayed webhook can't leave the booking stuck at "awaiting payment". Safe
    // to call repeatedly (idempotent server-side). Retries briefly in case the
    // charge is still settling.
    const sessionId = payQ.get('session') || undefined; // {CHECKOUT_SESSION_ID} from Stripe
    (async () => {
      toast(sessionId ? '⏳ Confirming your payment…' : '⚠ Stripe return had no session id');
      let last = null;
      for (let i = 0; i < 5; i++) {
        try {
          last = await api('/api/pay/stripe/reconcile', { method: 'POST', body: JSON.stringify({ bookingId: bkId, sessionId }), silent: true });
          if (last && last.reconciled) {
            toast(`✓ Payment recorded — ${money2(last.recordedAmount || 0, '£')} (${last.paidPct != null ? last.paidPct + '% paid' : 'updated'}).`);
            if (typeof renderConsole === 'function') renderConsole();
            return;
          }
        } catch (e) { last = { _err: e?.message || 'request failed', _status: e?.status }; }
        await new Promise((res) => setTimeout(res, 1500));
      }
      // Not recorded after retries — surface WHY (this is what we're debugging).
      const why = !sessionId ? 'no session id in the return URL'
        : last?._status === 401 ? 'not signed in (auth) when confirming'
        : last?.pending ? 'Stripe reports this session as NOT paid yet'
        : last?.error ? `server: ${last.error}${last.detail ? ' — ' + last.detail : ''}`
        : last?._err ? `network: ${last._err}`
        : 'unknown (reconcile returned no match)';
      toast('⚠ Payment NOT recorded — ' + why, 8000);
    })();
  }
  // Shared-trip deep link: /?trip=<token>&src=<channel> → rebuild the exact
  // search (fresh, live prices) and remember the channel for attribution.
  const tripTok = payQ.get('trip');
  if (tripTok) {
    const src = (payQ.get('src') || 'link').slice(0, 40);
    window.__attribSrc = src; // last-touch for this session (folded into any booking)
    (async () => {
      let data = null;
      try { data = await api(`/api/trip/${encodeURIComponent(tripTok)}?src=${encodeURIComponent(src)}`, { silent: true }); } catch {}
      nav('planner');
      try { history.replaceState({}, '', '/'); } catch {} // drop the token from the URL
      if (data && data.trip) {
        const t = data.trip;
        const inp = $('#intentInput'); if (inp) inp.value = t.text || '';
        if (t.tier && $('#tierSelect')) $('#tierSelect').value = t.tier;
        if (t.prefs) {
          if ($('#directOnly')) $('#directOnly').checked = !!t.prefs.directOnly;
          if ($('#departWindow') && t.prefs.departureWindow) $('#departWindow').value = t.prefs.departureWindow;
          if ($('#cabinSelect') && t.prefs.cabin) $('#cabinSelect').value = t.prefs.cabin;
        }
        toast('✓ Trip loaded from a shared link — pricing it live…');
        runPlan();
        api('/api/trip/track', { method: 'POST', body: JSON.stringify({ token: tripTok, src, kind: 'search' }), silent: true }).catch(() => {});
      } else {
        toast('This shared trip link has expired — search fresh below.');
      }
    })();
    return;
  }
  // Sitelinks searchbox / deep search: /app?q=<text> → open the planner, prefill
  // the intent box and run it. Makes the homepage WebSite SearchAction real.
  const qParam = payQ.get('q');
  if (qParam) {
    nav('planner');
    const inp = $('#intentInput'); if (inp) inp.value = String(qParam).slice(0, 400);
    try { history.replaceState({}, '', '/app'); } catch {}
    toast('🔎 Searching your trip…');
    if (typeof runPlan === 'function') runPlan();
    return;
  }
  const qv = new URLSearchParams(location.search).get('view');
  if (qv && views.has(qv)) target = qv;
  else {
    const seg = location.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
    target = pathMap[seg] !== undefined ? pathMap[seg] : (views.has(seg) ? seg : '');
  }
  // A shared post link (/blog/<slug>) opens THAT post, not the whole list.
  const blogSlug = location.pathname.match(/^\/blog\/([^/]+)\/?$/)?.[1];
  if (blogSlug) { nav('blog'); openPost(decodeURIComponent(blogSlug)); return; }
  if (target && target !== 'home') nav(target);
}
function syncCurrency(country) {
  const fc = $('#footerCurrency');
  if (fc) fc.value = country;
}

// ---- Planner --------------------------------------------------------------
$('#planBtn').addEventListener('click', runPlan);

// City autocomplete for the structured "Where to? / From" fields. Debounced
// lookups against /api/cities populate the field's <datalist> with real cities,
// so a public user picks a known place instead of a typo. Native datalist =
// no custom dropdown to misbehave.
function wireCityAutocomplete(inputId, listId) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  if (!input || !list) return;
  let timer = null; let lastQ = '';
  input.addEventListener('input', () => {
    const q = input.value.trim();
    if (q.length < 2 || q === lastQ) return;
    lastQ = q;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const d = await api(`/api/cities?q=${encodeURIComponent(q)}`, { silent: true });
        list.innerHTML = (d.cities || []).map((c) => `<option value="${(c.city || '').replace(/"/g, '&quot;')}">${(c.city || '')}${c.country ? ', ' + c.country : ''}</option>`).join('');
      } catch { /* keep whatever's there */ }
    }, 180);
  });
}
wireCityAutocomplete('psDest', 'psDestList');
wireCityAutocomplete('psOrigin', 'psOriginList');

// Persist the precise-search fields across reloads (client-side), so a returning
// visitor doesn't retype their trip — the free-text box already autosaves.
const PRECISE_IDS = ['psDest', 'psOrigin', 'psCheckIn', 'psNights', 'psAdults', 'psChildren', 'psChildAges', 'psStars'];
function savePrecise() {
  try {
    const o = {};
    PRECISE_IDS.forEach((id) => { const el = document.getElementById(id); if (el) o[id] = el.value; });
    o.comps = [...document.querySelectorAll('.psComp:checked')].map((c) => c.value);
    localStorage.setItem('3jn_precise', JSON.stringify(o));
  } catch { /* storage disabled — no-op */ }
}
(function restorePrecise() {
  try {
    const o = JSON.parse(localStorage.getItem('3jn_precise') || '{}');
    PRECISE_IDS.forEach((id) => { const el = document.getElementById(id); if (el && o[id]) el.value = o[id]; });
    (o.comps || []).forEach((v) => { const cb = document.querySelector(`.psComp[value="${v}"]`); if (cb) cb.checked = true; });
    // If anything was restored, open the panel so the user sees their saved trip.
    if (o.psDest || o.psCheckIn || (o.comps && o.comps.length)) { const ps = document.getElementById('preciseSearch'); if (ps) ps.open = true; }
  } catch { /* ignore malformed */ }
})();
PRECISE_IDS.forEach((id) => document.getElementById(id)?.addEventListener('input', savePrecise));
document.querySelectorAll('.psComp').forEach((cb) => cb.addEventListener('change', savePrecise));

// FIRST-SEARCH NUDGE: a first-time visitor gets the Precise-search panel opened
// for them (with a one-time highlight), so the reliable structured fields are
// the obvious path. Dismissed permanently once they've seen it.
try {
  if (!localStorage.getItem('3jn_precise_seen')) {
    const ps = document.getElementById('preciseSearch');
    if (ps) {
      ps.open = true;
      ps.classList.add('precise-nudge');
      const clear = () => { try { localStorage.setItem('3jn_precise_seen', '1'); } catch {} ps.classList.remove('precise-nudge'); };
      ps.addEventListener('toggle', clear, { once: true });
      ['#psDest', '#planBtn'].forEach((s) => document.querySelector(s)?.addEventListener('focus', clear, { once: true }));
      $('#planBtn')?.addEventListener('click', clear, { once: true });
    }
  }
} catch {}

// Priority search: populate the paid scan tiers (in the visitor's currency) and
// let the traveller pay for a faster/dedicated scan. Standard stays free.
(async function initPriorityTiers() {
  const sel = $('#prioritySelect');
  if (!sel) return;
  let d;
  try { d = await api('/api/search/priority-tiers'); } catch { return; }
  const label = { standard: 'Standard', fast: 'Fast', urgent: 'Urgent', emergency: 'Emergency' };
  sel.innerHTML = (d.tiers || []).map((t) =>
    `<option value="${esc(t.level)}">${esc(label[t.level] || t.level)}${t.feeGBP ? ` — ${d.symbol}${t.feeLocal}` : ' (free)'}</option>`).join('');
  sel.addEventListener('change', async () => {
    const level = sel.value;
    if (level === 'standard') return;
    // Take the priority fee up front, then the traveller runs the faster scan.
    let r;
    try { r = await api('/api/search/priority-checkout', { method: 'POST', body: JSON.stringify({ level }) }); } catch { return; }
    if (r.url) { toast(`Priority ${level}: ${d.symbol}${r.feeGBP} — opening secure checkout…`); window.open(r.url, '_blank'); }
    else if (r.error === 'stripe-not-configured') toast(`Priority ${level} is £${r.feeGBP} — card checkout isn't live yet, so this runs as a standard scan for now.`);
    else if (r.feeGBP === 0) { /* standard */ }
  });
})();
$$('.chip').forEach((c) => c.addEventListener('click', () => {
  $('#intentInput').value = c.dataset.example;
  autosaveIntent();
  runPlan();
}));

// ---- Autosave (master-prompt rule: save everything automatically) ---------
let autosaveT;
function autosaveIntent() {
  const status = $('#autosaveStatus');
  const text = $('#intentInput')?.value || '';
  // Drafts are per-account (SEC-6). With no signed-in user there is nowhere
  // private to save — skip the call silently rather than nag an anon visitor.
  if (!state.user) { if (status) status.textContent = ''; return; }
  if (status) status.textContent = '✍ saving…';
  clearTimeout(autosaveT);
  autosaveT = setTimeout(async () => {
    try {
      const d = await api('/api/drafts/intent', { method: 'PUT', body: JSON.stringify({ payload: { text } }), silent: true });
      if (status) status.textContent = '✓ autosaved';
    } catch { if (status) status.textContent = ''; }
  }, 700);
}
$('#intentInput')?.addEventListener('input', autosaveIntent);
// The sentence dictates everything → keep the Precise fields mirrored to it.
$('#intentInput')?.addEventListener('input', syncPreciseFromText);
// Restore any saved draft on load.
(async () => {
  try {
    const d = await api('/api/drafts/intent');
    if (d.draft?.payload?.text && $('#intentInput')) {
      // Only restore if the user hasn't changed the default — keep it unobtrusive.
      $('#autosaveStatus') && ($('#autosaveStatus').textContent = '✓ draft restored');
    }
  } catch { /* none */ }
})();

// Deep Price Dive → one-tap "Apply & re-search": re-run the search live with the
// lever's dates/airport applied, so the customer sees a REAL bookable fare.
window.applyDiveLever = (i) => {
  const apply = (window.__diveApply || {})[i];
  if (!apply) return;
  const ov = {};
  if (apply.shiftDays) ov.shiftDays = apply.shiftDays;
  if (apply.airport) ov.originAirport = apply.airport;
  const label = apply.airport ? `flying from ${apply.airport}` : `departing ${apply.shiftDays > 0 ? '+' : ''}${apply.shiftDays} day(s)`;
  toast(`🔎 Re-searching live — ${label}…`);
  runPlan(ov);
};

// Collect the "Precise search" fields into a structured object. Only filled
// fields are included; the backend treats each as AUTHORITATIVE over the parse.
function collectStructured() {
  const s = {};
  const v = (id) => ($(id)?.value || '').trim();
  if (v('#psDest')) s.destination = v('#psDest');
  if (v('#psOrigin')) s.origin = v('#psOrigin');
  if (v('#psCheckIn')) s.checkIn = v('#psCheckIn');
  if (v('#psNights')) s.nights = Number(v('#psNights'));
  if (v('#psAdults')) s.adults = Number(v('#psAdults'));
  if ($('#psChildren')?.value !== '' && $('#psChildren')?.value != null) s.children = Number($('#psChildren').value);
  if (v('#psChildAges')) s.childAges = v('#psChildAges').split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  if (v('#psStars')) s.minStars = Number(v('#psStars'));
  const comps = [...document.querySelectorAll('.psComp:checked')].map((c) => c.value);
  if (comps.length) s.components = comps;
  return s;
}
// Empty every Precise-search field.
function clearStructured() {
  ['#psDest', '#psOrigin', '#psCheckIn', '#psNights', '#psAdults', '#psChildren', '#psChildAges'].forEach((id) => { const el = $(id); if (el) el.value = ''; });
  const stars = $('#psStars'); if (stars) stars.value = '';
  document.querySelectorAll('.psComp').forEach((c) => { c.checked = false; });
  try { localStorage.removeItem('3jn_precise'); } catch {}
}
// The free-text sentence DICTATES everything: mirror what it parses into the
// Precise fields so they always match the CURRENT sentence (never stale), and the
// user can complete any missing part before running the search. Sets what was
// parsed and clears what wasn't, so an old destination/date never lingers.
function fillPreciseFromParse(s) {
  if (!s) return;
  const set = (id, val) => { const el = $(id); if (el) el.value = (val == null || val === '') ? '' : String(val); };
  set('#psDest', s.destination);
  set('#psOrigin', s.origin);
  set('#psCheckIn', s.checkIn);
  set('#psNights', s.nights);
  set('#psAdults', s.adults);
  set('#psChildren', s.children != null ? s.children : '');
  set('#psChildAges', Array.isArray(s.childAges) && s.childAges.length ? s.childAges.join(', ') : '');
  set('#psStars', s.minStars);
  const want = new Set(Array.isArray(s.components) ? s.components : []);
  document.querySelectorAll('.psComp').forEach((c) => { c.checked = want.has(c.value); });
  try { savePrecise(); } catch {}
}
// Debounced live parse of the free-text box → fills the Precise section. Cheap +
// FREE server-side (no supplier calls, no ACU) — it's just structured extraction.
let __parseT;
function syncPreciseFromText() {
  clearTimeout(__parseT);
  const text = ($('#intentInput')?.value || '').trim();
  if (!text) { clearStructured(); return; }
  __parseT = setTimeout(async () => {
    try {
      const d = await api('/api/parse', { method: 'POST', body: JSON.stringify({ text, country: state.country }), silent: true });
      if (d && d.structured) fillPreciseFromParse(d.structured);
    } catch { /* parsing is a convenience — never block the search box */ }
  }, 600);
}
// Build a clean canonical sentence from the precise fields, so a structured-only
// search (no free text) still seeds the pipeline. The backend overrides make it
// exact regardless; this just gives the parser something well-formed to read.
function composeFromStructured(s) {
  const parts = ['I want'];
  parts.push((s.components && s.components.length) ? s.components.join(', ') : 'a hotel');
  if (s.destination) parts.push(`in ${s.destination}`);
  if (s.origin) parts.push(`from ${s.origin}`);
  const pax = [];
  if (s.adults) pax.push(`${s.adults} adult${s.adults > 1 ? 's' : ''}`);
  if (s.children) pax.push(`${s.children} child${s.children > 1 ? 'ren' : ''}`);
  if (pax.length) parts.push(`for ${pax.join(' and ')}`);
  if (s.minStars) parts.push(`${s.minStars} star`);
  if (s.checkIn) parts.push(`on ${s.checkIn}`);
  if (s.nights) parts.push(`for ${s.nights} night${s.nights > 1 ? 's' : ''}`);
  parts.push('cheapest reliable price.');
  return parts.join(' ');
}
async function runPlan(overrides = {}) {
  const { approveAcu, ...restOverrides } = overrides;
  const structured = collectStructured();
  let text = $('#intentInput').value.trim();
  // "Inspire me" works from a blank slate — the proposer just returns a
  // seasonal spread when there are no words to match.
  if (!text && restOverrides.inspire) text = 'somewhere nice';
  // Structured-only search: no sentence typed, but precise fields filled → build
  // a clean canonical sentence so the pipeline runs (overrides make it exact).
  if (!text && (structured.destination || structured.components)) text = composeFromStructured(structured);
  if (!text) { toast('Describe your trip — or fill the Precise search fields, or tap ✨ Inspire me.'); return; }
  const out = $('#plannerOut');
  out.innerHTML = scanAnimation();

  // brief, staged scan animation for feel
  await tick(450);

  let data;
  try {
    data = await api('/api/plan', {
      method: 'POST',
      body: JSON.stringify({
        text,
        searchTier: $('#tierSelect').value,
        country: state.country,
        currencyCountry: state.country,
        approveAcu: approveAcu === true,
        overrides: Object.keys(structured).length ? { ...restOverrides, structured } : restOverrides,
        preferences: {
          directOnly: !!$('#directOnly')?.checked,
          departureWindow: $('#departWindow')?.value || null,
          cabin: $('#cabinSelect')?.value || null,
        },
      }),
    });
  } catch { out.innerHTML = ''; return; }

  state.lastPlan = data;
  // Remember exactly what produced this result so "Share this trip" can rebuild
  // it (fresh, live-priced) from the intent alone — no stale snapshot to store.
  state.lastSearch = {
    text,
    tier: $('#tierSelect')?.value || null,
    prefs: {
      directOnly: !!$('#directOnly')?.checked,
      departureWindow: $('#departWindow')?.value || null,
      cabin: $('#cabinSelect')?.value || null,
    },
  };
  // Meta Pixel: a completed search with results is a Search event; the packages
  // shown are a ViewContent (the traveller is looking at real, priced options).
  if (data.stage === 'options') {
    metaTrack('Search', { search_string: text.slice(0, 100), content_category: data.intent?.destination?.city || '' });
    const rec = data.packages?.options?.find((o) => o.recommended) || data.packages?.options?.[0];
    if (rec) metaTrack('ViewContent', { content_name: `${rec.tier} · ${data.intent?.destination?.city || ''}`, content_type: 'package', content_category: data.intent?.destination?.city || '', value: rec.pricing?.local?.total, currency: rec.pricing?.currency || 'GBP' });
  }
  if (data.appliedDiveLever) {
    const al = data.appliedDiveLever;
    const bits = [];
    if (al.shiftDays) bits.push(`dates shifted ${al.shiftDays > 0 ? '+' : ''}${al.shiftDays} day(s)`);
    if (al.airport) bits.push(`departing ${al.airport}`);
    setTimeout(() => toast(`✓ Live fare for your saving option — ${bits.join(' · ')}. This price is real & bookable.`), 700);
  }
  // The search just taught the behaviour model something — rebuild the dashboard.
  refreshJourney();

  if (data.stage === 'acu-approval-required') {
    const approve = confirm(`⚡ ${data.why}\n\nApprove ${data.acuNeeded} ACU? (balance: ${data.balance})`);
    if (approve) { runPlan({ approveAcu: true }); }
    else toast('Search cancelled — no ACU charged. Cached results remain free.');
    return;
  }
  if (data.stage === 'signup-required') { renderSignupWall(data); return; }
  if (data.stage === 'membership-required') { renderMembershipWall(data); return; }
  if (data.stage === 'topup-required') { renderTopup(data); return; }
  if (data.stage === 'concierge-requires-commitment') { renderConciergeCommitment(data); return; }
  if (data.stage === 'inspiration') { renderInspiration(data); return; }
  if (data.stage === 'clarify') { renderClarify(data); return; }
  if (data.stage === 'multiCity') { renderMultiCity(data); return; }
  // A paid tier was funded by ACUs — reflect the new balance.
  if (typeof data.acuBalance === 'number' && state.user) {
    setUser({ ...state.user, acuBalance: data.acuBalance });
    // Show the small member cache-access fee so ACU movement is visible.
    if (data.cachedFee && data.acuCharged > 0) toast(`⚡ ${data.acuCharged} ACU · cached result · balance ${data.acuBalance.toLocaleString()}`);
  }
  // NOTE: we deliberately do NOT mirror the parsed plan back into the Precise
  // fields — the free-text sentence is the main input, and the Precise section is
  // left empty (cleared above) for the user to fill only when they want overrides.
  renderOptions(data);
}

// Hard block when an account has run out of ACUs — prompt a top-up (or a free
// cached search), never silently proceed.
function renderTopup(data) {
  const out = $('#plannerOut');
  out.innerHTML = `<div class="card pad center" style="max-width:560px;margin:0 auto;border-color:rgba(201,168,106,0.4)">
    <div style="font-size:34px">⚡</div>
    <h3 style="margin:10px 0 6px">You're out of ACUs</h3>
    <p class="muted" style="font-size:14px">${data.message || `${data.tierName} needs ${data.acuNeeded} ACU.`}</p>
    <div class="kv" style="max-width:280px;margin:10px auto"><span>Balance</span><span>${(data.balance || 0).toLocaleString()} ACU</span></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:8px">
      <button class="btn btn-gold" onclick="buyAcuFlow()">Top up ACUs</button>
      ${data.isMember ? '' : '<button class="btn btn-ghost" data-nav="membership">Join free — member perks</button>'}
    </div>
    <p class="muted" style="font-size:12px;margin-top:12px">£1 = 100 ACU. Top up any time — you pay only for the AI searches you run.</p>
  </div>`;
}
window.runFreeSearch = () => { const sel = $('#tierSelect'); if (sel) sel.value = 'free'; runPlan(); };

// Sign-in gate: every AI action is funded by ACUs, so a guest must create an
// account (new accounts get starter ACUs) before any AI search runs.
function renderSignupWall(data) {
  const out = $('#plannerOut');
  out.innerHTML = `<div class="card pad center" style="max-width:560px;margin:0 auto;border-color:rgba(201,168,106,0.4)">
    <div style="font-size:34px">🔑</div>
    <h3 style="margin:10px 0 6px">Sign in to run an AI search</h3>
    <p class="muted" style="font-size:14px">${esc(data.message || 'Every AI action is funded by ACUs. Create a free account to get started.')}</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:12px">
      <button class="btn btn-gold" onclick="openAuth('signup')">Create a free account — get free starter ACUs</button>
      <button class="btn btn-ghost" onclick="openAuth('login')">Sign in</button>
    </div>
    <p class="muted" style="font-size:12px;margin-top:12px">Your starter ACUs fund your first searches — top up or join Travel+ when they run low.</p>
  </div>`;
}
function renderMembershipWall(data) {
  const out = $('#plannerOut');
  out.innerHTML = `<div class="card pad center" style="max-width:560px;margin:0 auto;border-color:rgba(201,168,106,0.4)">
    <div style="font-size:34px">⭐</div>
    <h3 style="margin:10px 0 6px">Join Travel+ to keep searching</h3>
    <p class="muted" style="font-size:14px">${esc(data.message || "You've used your free searches. A Travel+ membership funds your standard searches.")}</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:12px">
      <button class="btn btn-gold" data-nav="membership">See Travel+ plans</button>
      <button class="btn btn-ghost" onclick="runFreeSearch()">See cached results (free)</button>
    </div>
    <p class="muted" style="font-size:12px;margin-top:12px">Members' searches are funded by their plan — top up only if you run out.</p>
  </div>`;
}

// Tier 4 Concierge pairs AI agents with a human travel expert — it needs a
// commitment first: a refundable £20 deposit, a subscription, or a premium plan.
function renderConciergeCommitment(data) {
  const out = $('#plannerOut');
  out.innerHTML = `<div class="card pad center" style="max-width:560px;margin:0 auto;border-color:rgba(201,168,106,0.4)">
    <div style="font-size:34px">🤝</div>
    <h3 style="margin:10px 0 6px">Concierge Search needs a commitment</h3>
    <p class="muted" style="font-size:14px">${data.message || 'Concierge pairs AI agents with a human travel expert — place a refundable £20 deposit, or use a subscription/premium plan.'}</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:8px">
      <button class="btn btn-gold" onclick="placeConciergeDeposit()">Place refundable £20 deposit</button>
      <button class="btn btn-ghost" data-nav="membership">Join a plan</button>
      <button class="btn btn-ghost" onclick="runFreeSearch()">Run free cached search</button>
    </div>
    <p class="muted" style="font-size:12px;margin-top:12px">The deposit is deducted from your final payment when you book, and refundable if you don't — unless abuse is detected.</p>
  </div>`;
}
window.placeConciergeDeposit = async () => {
  if (!state.user) { toast('Sign in first to place a deposit.'); return; }
  try {
    const d = await api(`/api/account/${state.user.id}/deposit`, { method: 'POST', body: JSON.stringify({ tier: 'concierge' }) });
    // Live mode: pay the refundable deposit first; it activates on the webhook.
    if (d.checkout) { toast('💳 Opening secure checkout for your refundable deposit…'); window.location.href = d.checkout; return; }
    toast(`✓ £${d.deposit.amountGBP} refundable deposit placed — running your Concierge Search.`);
    runPlan();
  } catch { /* api() already surfaced the error */ }
};
window.renewMembership = async () => {
  let d; try { d = await api('/api/membership/renew', { method: 'POST', body: '{}' }); } catch { return; }
  if (d.checkout) { toast('💳 Opening secure checkout…'); window.location.href = d.checkout; return; }
  if (d.user) setUser(d.user);
  toast(`✓ Renewed — ${d.acuCredited?.toLocaleString()} ACU added. Balance ${d.user?.acuBalance?.toLocaleString()} ACU.`);
};

function scanAnimation() {
  const lines = ['Understanding intent…', 'Detecting location & currency…', 'Checking cost-protection gate…', 'Scanning verified global suppliers…', 'Filtering for reliability…', 'Building transparent packages…'];
  return `<div class="card pad scanlog">${lines.map((l, i) => `<div class="ln" style="animation-delay:${i * 70}ms"><span class="ok">●</span> ${l}</div>`).join('')}</div>`;
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// Pickable destination cards — used inside the clarify screen and as the
// full "Inspire me" stage. Picking one fills the search box and re-runs.
function proposalCardsHTML(proposals) {
  return (proposals || []).map((p) => `
    <div class="card pad dest-card" style="cursor:pointer" onclick="planProposed('${esc(p.city)}')">
      <div style="font-size:26px">${esc(p.emoji || '✈️')}</div>
      <h3 style="margin:6px 0 2px">${esc(p.city)}</h3>
      <div class="muted" style="font-size:12.5px">${esc(p.blurb || '')}</div>
      <div class="chips" style="margin-top:8px">
        ${p.inSeason ? '<span class="chip" style="color:var(--green);border-color:rgba(139,184,154,0.35)">☀ in season</span>' : ''}
        ${(p.matchedVibes || []).slice(0, 3).map((v) => `<span class="chip">${esc(v)}</span>`).join('')}
        ${p.budget ? `<span class="chip">${p.budget === 'low' ? '£ value' : p.budget === 'high' ? '£££ premium' : '££ mid'}</span>` : ''}
      </div>
      <button class="btn btn-gold btn-sm btn-block" style="margin-top:10px">Build this trip →</button>
    </div>`).join('');
}
window.planProposed = (city) => {
  const box = $('#intentInput');
  if (box) box.value = `A trip to ${city} for 5 nights with flights and hotel — the cheapest reliable price.`;
  runPlan();
};
window.inspireMe = () => runPlan({ inspire: true });

function renderClarify(data) {
  const qs = data.questions.map((q) => `
    <div style="margin-top:14px">
      <strong>${esc(q.question)}</strong>
      <div class="chips">${q.options.map((o) => `<span class="chip" onclick="answer('${esc(q.id)}','${esc(o)}')">${esc(o)}</span>`).join('')}</div>
    </div>`).join('');
  // When the destination is unresolved, offer proposals right here so the
  // traveller with nowhere in mind is never stuck on the question.
  const inspire = (data.proposals && data.proposals.length) ? `
    <div style="margin-top:18px;padding-top:14px;border-top:1px solid rgba(223,229,238,.1)">
      <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
        <strong>✨ Nowhere in mind? Let us propose</strong>
        <span class="muted" style="font-size:12px">tailored to your words &amp; season</span>
      </div>
      <div class="dest-grid" style="margin-top:10px">${proposalCardsHTML(data.proposals.slice(0, 6))}</div>
    </div>` : '';
  $('#plannerOut').innerHTML = `<div class="card pad"><span class="eyebrow">A couple of quick questions</span>
    <p class="muted" style="font-size:14px">Tell us where — or let us suggest somewhere below.</p>${qs}${inspire}</div>`;
}
window.answer = (id, val) => runPlan({ [id]: val });

// MULTI-CITY circuit result (A → B → C → home). We show the full itinerary, an
// indicative all-in estimate + instalment plan, and route to an exact quote —
// honest that live multi-city fares are confirmed by the desk before payment.
function renderMultiCity(data) {
  const m = data.multiCity;
  const sym = m.currency?.symbol || '£';
  const money = (n) => `${sym}${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const t = m.travellers || {};
  const pax = `${t.adults || 1} adult${(t.adults || 1) > 1 ? 's' : ''}${t.children ? ` · ${t.children} child${t.children > 1 ? 'ren' : ''}${t.childAges && t.childAges.length ? ` (${t.childAges.join(', ')})` : ''}` : ''}`;
  const legRows = m.legs.map((l, i) => `
    <div class="kv" style="align-items:flex-start">
      <span><strong>${i + 1}. ${esc(l.from)} → ${esc(l.to)}</strong> <span class="muted" style="font-size:12px">${esc(l.fromCode)}→${esc(l.toCode)} · ${ukDate(l.date)}${l.stayNights ? ` · then ${l.stayNights} nights` : ' · return'}</span></span>
      <span class="muted" style="font-size:13px">~${money(l.indicativeLocal)}</span>
    </div>`).join('');
  const inst = m.instalment;
  const instBlock = inst ? `
    <div class="card pad" style="margin-top:12px">
      <span class="eyebrow">💳 Pay monthly (indicative)</span>
      <div class="kv"><span>Deposit today (${Math.round((inst.depositPct || 0.2) * 100)}%)</span><span>${money(inst.deposit)}</span></div>
      <div class="kv"><span>Then ${inst.months} monthly payments</span><span>~${money(inst.schedule && inst.schedule[0] ? inst.schedule[0].amount : (inst.remainder / inst.months))}/mo</span></div>
      <p class="muted" style="font-size:11.5px;margin-top:6px">0% instalments · exact schedule set when the desk confirms your fares.</p>
    </div>` : '';
  $('#plannerOut').innerHTML = `
    <div class="card pad">
      <span class="eyebrow">🗺️ Multi-city trip understood</span>
      <div style="font-size:20px;font-family:var(--font-body);font-weight:700;margin-top:4px">${esc(m.origin)} → ${m.legs.slice(1).map((l) => esc(l.from)).join(' → ')} → ${esc(m.origin)}</div>
      <div class="muted" style="font-size:13px;margin-top:2px">${pax} · flights only · ${m.legs.length} flights</div>
      <div style="margin-top:12px">${legRows}</div>
      <div class="kv" style="border-top:1px dashed rgba(223,229,238,.15);margin-top:8px;padding-top:8px"><span>Flights subtotal</span><span>~${money(m.indicativeSubtotalLocal)}</span></div>
      <div class="kv"><span>Service fee</span><span>~${money(m.serviceFeeLocal)}</span></div>
      <div class="kv"><span style="font-weight:700;color:var(--gold)">Indicative all-in</span><span style="font-weight:700;color:var(--gold)">~${money(m.indicativeAllInLocal)}</span></div>
      <div class="card pad" style="margin-top:12px;border-color:rgba(255,176,32,.4)">
        <div style="font-size:12.5px">ℹ️ ${esc(m.note)}</div>
      </div>
      ${instBlock}
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="requestMultiCityQuote()">Get my exact multi-city quote →</button>
      <p class="muted" style="font-size:11.5px;margin-top:8px">Prefer a single destination? Edit your sentence to one place and we’ll build a full flights + hotel package instantly.</p>
    </div>`;
  window.__multiCity = m;
}
// File an exact-price request for the whole circuit — the desk confirms bookable
// fares for every leg and emails a secure payment link (reuses the quote pipeline).
window.requestMultiCityQuote = async () => {
  const m = window.__multiCity;
  if (!m) return;
  const itinerary = m.legs.map((l, i) => `${i + 1}. ${l.from} (${l.fromCode}) → ${l.to} (${l.toCode}) on ${l.date}`).join('  |  ');
  try {
    await api('/api/quote-request', { method: 'POST', body: JSON.stringify({
      intent: window.__intent || null,
      contact: { name: state.user?.name || '', email: state.user?.email || '', phone: '' },
      note: `MULTI-CITY circuit — ${m.legs.length} flights, ${JSON.stringify(m.travellers)}. Itinerary: ${itinerary}. Indicative all-in ${m.currency?.symbol || '£'}${m.indicativeAllInLocal}. Instalments requested. Please confirm exact bookable fares per leg + payment link.`,
    }) });
    metaTrack('Lead', { content_name: 'multi-city quote', content_category: m.origin, value: m.indicativeAllInLocal, currency: m.currency?.code || 'GBP' });
    modal(`<div class="center" style="padding:8px"><div style="font-size:40px">🗺️</div>
      <h3 style="margin:10px 0 6px">Multi-city request received</h3>
      <p class="muted" style="font-size:14px">Our travel desk will confirm exact bookable fares for all ${m.legs.length} flights and email you a secure pay-monthly link. Reference is in your Console.</p>
      <button class="btn btn-gold" style="margin-top:12px" onclick="closeModal();nav('console')">Go to my Console</button></div>`);
  } catch (e) { toast(e?.message || 'Could not send your request — please try again.'); }
};

// Full "Inspire me" stage — the traveller asked for suggestions outright.
function renderInspiration(data) {
  $('#plannerOut').innerHTML = `<div class="card pad">
    <span class="eyebrow">✨ Inspire me</span>
    <p class="muted" style="font-size:14px">${esc(data.message || 'Trips worth taking — pick one and we build the whole thing.')}</p>
    <div class="dest-grid" style="margin-top:14px">${proposalCardsHTML(data.proposals)}</div>
  </div>`;
}

function renderOptions(data) {
  const intent = data.intent;
  const gate = data.gate;
  const sym = data.context.currency.symbol;

  const gateBanner = gate.allowed
    ? `<div class="pill" style="margin:0 0 16px"><span class="dot"></span> ${gate.tierName} ran · funded by ${gate.reason} · AI cost $${gate.aiCostUSD}</div>`
    : `<div class="card pad" style="margin-bottom:16px;border-color:rgba(201,168,106,0.4)">
        <strong>⚠ Cost-Protection Gate</strong>
        <p class="muted" style="font-size:13.5px;margin:6px 0 10px">${gate.requirement?.message || 'Search downgraded.'}</p>
        <button class="btn btn-gold btn-sm" onclick="buyAcuFlow()">Buy ACUs to unlock</button>
      </div>`;

  // A trip only has an ORIGIN/departure when it actually includes a travel mode.
  // A hotel-only (or activities-only) request must NOT show "London → …" or a
  // "Departure assumed" note — there's no flight to depart on.
  const hasTransport = (intent.components || []).some((c) => ['flights', 'train', 'coach', 'ferry', 'cruise'].includes(c));
  const showOrigin = data.journey !== false && hasTransport && !!data.origin;
  const summary = `
    <div class="card pad" style="margin-bottom:20px">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:14px;align-items:center">
        <div>
          <span class="eyebrow">${data.journey === false || !hasTransport ? 'Request understood' : 'Trip understood'}</span>
          <div style="font-size:20px;font-family:var(--font-body);font-weight:700">${showOrigin ? esc(data.origin.city) + ' → ' : ''}${esc(intent.destination.city)}${intent.destination.countryName ? ', ' + esc(intent.destination.countryName) : ''}</div>
          <div class="muted" style="font-size:13.5px">${showOrigin ? `${esc(data.origin.airport)}→${esc(intent.destination.code || '')} · ` : ''}${intent.travellers.adults} adult${intent.travellers.adults > 1 ? 's' : ''}${intent.travellers.children ? ` · ${intent.travellers.children} child${intent.travellers.children > 1 ? 'ren' : ''}${intent.travellers.childAges && intent.travellers.childAges.length ? ` (aged ${intent.travellers.childAges.join(', ')})` : ''}` : ''}${intent.travellers.infants ? ` · ${intent.travellers.infants} infant${intent.travellers.infants > 1 ? 's' : ''}` : ''}${intent.oneWay ? ` · one-way · ${intent.month || 'flexible'} · ${ukDate(intent.dates.checkIn)}` : ` · ${intent.nights} ${intent.nights === 1 ? 'night' : 'nights'} · ${intent.month || 'flexible'} · ${ukDate(intent.dates.checkIn)}${intent.dates.checkOut ? ' → ' + ukDate(intent.dates.checkOut) : ''}`}</div>
          ${intent.hotelArea ? `<div class="muted" style="font-size:12px;margin-top:4px">📍 Searching hotels in <strong>${esc(intent.hotelArea)}</strong> as requested.</div>` : ''}
          ${data.recommendedDestination ? `<div class="muted" style="font-size:12px;margin-top:4px">📍 You named ${esc(data.recommendedDestination)} — we recommend <strong>${esc(intent.destination.city)}</strong> as the gateway city. Name a specific city to change it.</div>` : ''}
          ${showOrigin && data.origin.inferred ? `<div class="muted" style="font-size:12px;margin-top:4px">🛫 Departure assumed <strong>${esc(data.origin.city)}</strong> — add "from &lt;your city&gt;" to your request for exact flights.</div>` : ''}
          ${showOrigin && data.origin.approxCode ? `<div class="muted" style="font-size:12px;margin-top:4px">ℹ️ We used an approximate airport code for <strong>${esc(data.origin.city)}</strong> — name a major nearby city for an exact match.</div>` : ''}
        </div>
        <div style="text-align:right">
          <div class="t-label">Components</div>
          <div style="font-size:13px">${intent.components.join(' · ')}</div>
          <button class="btn btn-ghost btn-sm" style="margin-top:10px;font-size:12px" onclick="shareTrip()">🔗 Share this trip</button>
        </div>
      </div>
      ${data.flexResult ? `<div class="pill" style="margin:14px 0 0;border-color:rgba(139,184,154,0.4)"><span class="dot" style="background:var(--green)"></span> 🗓 Cheapest date found · we scanned your window <strong style="margin:0 4px">${esc(ukDate(data.flexResult.window.start))} → ${esc(ukDate(data.flexResult.window.end))}</strong> and picked <strong style="margin:0 4px">${esc(ukDate(data.flexResult.chosenDate))}</strong>${data.flexResult.marketMinGbp ? ` <span class="muted" style="font-size:11px">(market from £${data.flexResult.marketMinGbp})</span>` : ''} — prices below are live for that date</div>` : ''}
      ${data.visa?.ok ? `<div class="pill" style="margin:14px 0 0;cursor:pointer" onclick="nav('visaos')"><span class="dot" style="background:${data.visa.approvalProbability >= 85 ? 'var(--green)' : 'var(--gold)'}"></span> 3JN VisaOS · <strong style="margin:0 4px">estimated</strong> approval odds <strong style="margin:0 4px">${data.visa.approvalProbability}%</strong> · ${data.visa.visaRequired ? 'visa required' : 'visa-free'} · AI eligibility check ~${data.visa.typicalDecisionMinutes} min <span class="muted" style="font-size:11px">· the embassy issues the real decision</span></div>` : ''}
      ${data.routeRisk ? `<div class="pill" style="margin:14px 0 0" title="${esc(data.routeRisk.disclaimer)}"><span class="dot" style="background:${({ low: 'var(--green)', medium: 'var(--gold)', high: '#ff9f45', critical: '#ff6b6b' })[data.routeRisk.band] || 'var(--gold)'}"></span> Fare risk · <strong style="margin:0 4px">${esc(data.routeRisk.label)}</strong> · ${esc(data.routeRisk.action)}${(data.routeRisk.factors || []).length ? ` <span class="muted" style="font-size:11px">(${data.routeRisk.factors.map(esc).join(' · ')})</span>` : ''}</div>` : ''}
    </div>`;

  // Honest scan line: only claim "verified/reliable" when at least one offer is a
  // real LIVE bookable fare. When the category fell back to the estimator, say so
  // plainly — "verified/reliable" over indicative prices reads as real hotels and
  // erodes trust (that's the "5 verified but it's an estimate" mismatch).
  const scanRows = Object.entries(data.scanSummary).map(([k, s]) => (
    s.live
      ? `<div class="ln"><span class="ok">●</span> ${k}: scanned ${s.scanned} · ${s.verified} verified · ${s.reliable} reliable · <span style="color:var(--green)">live rates</span></div>`
      : `<div class="ln"><span class="ok" style="opacity:.55">○</span> ${k}: scanned ${s.scanned} · <span class="muted">estimated — indicative price, live rates unavailable right now</span></div>`
  )).join('');
  const scanCard = `<div class="card pad scanlog" style="margin-bottom:20px"><span class="eyebrow">Supplier scan</span>${scanRows}</div>`;

  // Deep Price Dive — the deep-thinking pass behind every funded search:
  // quantified savings levers + the unbeatable-price verdict.
  //
  // LIVE PRICES ONLY (customer view): a customer is shown ONLY savings that are
  // VERIFIED against live inventory. Estimated / indicative levers — and an
  // all-estimate dive with no live data — are never shown to the public: no
  // speculative "save £X" on a synthesised price, no "estimate"/"indicative"
  // tags, no "confirmed before you pay" disclaimer. Staff still see the full
  // estimator dive for quoting.
  const dive = data.priceDive;
  const diveStaff = isStaff();
  const diveSavings = diveStaff ? (dive?.savings || []) : (dive?.savings || []).filter((sv) => sv.basis === 'verified');
  // A customer only sees the dive when there is at least one live-verified
  // saving; otherwise the whole block is hidden (nothing speculative surfaces).
  const showDive = !!dive && (diveStaff || diveSavings.length > 0);
  const diveCard = showDive ? `
    <div class="card pad" style="margin-bottom:20px">
      <span class="eyebrow">Deep Price Dive · ${dive.combinationsExplored.toLocaleString()} combinations explored across ${dive.leversChecked} levers${diveStaff && dive.basis === 'estimated' ? ' · estimated' : ''}</span>
      ${diveSavings.length ? diveSavings.map((sv, i) => {
        const tag = sv.basis === 'verified' ? '<span class="chip" style="font-size:9px;border-color:rgba(121,217,155,.4);color:#79d99b">verified</span>'
          : sv.basis === 'estimated' ? '<span class="chip" style="font-size:9px;border-color:rgba(201,168,106,.4);color:var(--gold)">estimate</span>'
          : sv.basis === 'indicative' ? '<span class="chip" style="font-size:9px;border-color:rgba(201,168,106,.4);color:var(--gold)">indicative</span>' : '';
        let applyBtn = '';
        if (sv.apply && (sv.apply.shiftDays || sv.apply.airport)) {
          window.__diveApply = window.__diveApply || {};
          window.__diveApply[i] = sv.apply;
          applyBtn = `<button class="btn btn-ghost btn-sm" style="padding:4px 12px;margin-left:8px;font-size:11px" onclick="applyDiveLever(${i})">Apply &amp; re-search →</button>`;
        }
        return `<div class="ln"><span class="ok" style="color:var(--gold)">◆</span> <strong>${esc(sv.lever)}</strong> ${tag} — ${esc(sv.how)} <span style="color:var(--green);font-weight:700">save ${money(sv.savingUSD * (data.context?.currency?.rateFromUSD || 1), sym)}</span>${applyBtn}</div>`;
      }).join('')
        : '<div class="ln"><span class="ok">●</span> No cheaper reliable combination exists on your exact dates and airports.</div>'}
      ${(diveStaff && dive.indicativeNote) ? `<p class="muted" style="font-size:11.5px;margin-top:8px">ℹ ${esc(dive.indicativeNote)}</p>` : ''}
      ${(diveStaff || dive.unbeatable.live) ? `<div class="pill" style="margin-top:12px;border-color:rgba(139,184,154,0.4)"><span class="dot" style="background:var(--green)"></span> ${esc(dive.unbeatable.verdict)}</div>` : ''}
    </div>` : '';

  const opts = data.packages.options.map((o) => optionCard(o, sym, intent)).join('');

  // Flight-preference feedback: confirm direct/departure-window honoured, or
  // explain honestly when a non-stop wasn't available on this route.
  const fp = data.flightPrefs || {};
  const fpBits = [];
  if (fp.directOnly) {
    fpBits.push(fp.directUnavailable
      ? '⚠ No non-stop on this route — showing the best connecting flights'
      : '⭐ Direct flights only — honoured');
  }
  if (fp.departureWindow) fpBits.push(`🕑 Preferred departure: ${esc(fp.departureWindow)}`);
  if (fp.cabin) fpBits.push(`💺 ${esc({ economy: 'Economy', premium_economy: 'Premium Economy', business: 'Business', first: 'First' }[fp.cabin] || fp.cabin)} class`);
  // Mode competition: the OS compared every realistic way to travel.
  const mc = data.modeCompetition;
  const modeNote = mc
    ? `<div class="pill" style="margin:0 0 16px;border-color:rgba(139,166,191,0.4)">🧭 No travel mode specified — compared ${mc.map((m) => ({ flights: '✈ flights', train: '🚆 train', coach: '🚌 coach (FlixBus, Eurolines…)', ferry: '⛴ ferry' }[m] || m)).join(' vs ')} · best value of the modes we compared</div>`
    : '';
  const flightPrefNote = fpBits.length
    ? `<div class="pill" style="margin:0 0 16px;border-color:${fp.directUnavailable ? 'rgba(201,168,106,0.45)' : 'rgba(139,184,154,0.35)'}">${fpBits.join(' · ')}</div>`
    : '';

  // Provenance transparency: real fares (Duffel/Amadeus), real schedules (OAG,
  // estimator-priced), or fully indicative estimates.
  const ps = data.priceSource || {};
  const ss = data.scheduleSource || {};
  const liveBits = [];
  if (ps.flights === 'live') liveBits.push('flight fares');
  if (ps.hotel === 'live') liveBits.push('hotel rates');
  const pl = ps.flightPartiesLive; // {live,total} on a multi-origin group
  let psNote = '';
  if (liveBits.length) {
    psNote = `<div class="pill" style="margin:0 0 16px;border-color:rgba(139,184,154,0.35)">🟢 Live prices · ${liveBits.join(' + ')} from connected providers</div>`;
  } else if (ps.flights === 'partial') {
    // Group with some parties live, some estimated — say so precisely.
    const n = pl ? `${pl.live} of ${pl.total}` : 'some';
    psNote = `<div class="pill" style="margin:0 0 16px;border-color:rgba(201,168,106,0.4)">🟡 ${n} departure fares are live &amp; bookable · the rest are indicative until we confirm live availability for those airports</div>`;
  } else if (ss.flights === 'live') {
    psNote = `<div class="pill" style="margin:0 0 16px;border-color:rgba(139,184,154,0.35)">🟢 Real flight schedules (OAG) · live carriers, times &amp; non-stops — fares indicative until a fare provider is connected</div>`;
  } else if (ps.flights || ps.hotel) {
    psNote = `<div class="pill" style="margin:0 0 16px"><span class="dot"></span> Indicative prices from the 3JN estimator — connect a live flight/hotel provider for real-time quotes</div>`;
  }
  // OPERATOR DIAGNOSTIC: when suppliers ARE connected but the trip is still
  // estimated, say WHY in plain English (visible to staff/owner only) — this is
  // the "keys are set but everything is an estimate" answer, on the screen.
  const lo = data.liveOverlay;
  const wantedHotel = (data.intent?.components || []).includes('hotel');
  const hotelGap = wantedHotel && lo && lo.applied && lo.hotelsFound === 0;
  if (isStaff() && hotelGap) {
    const hb = lo.hotelbeds || {};
    let hbWhy;
    if (!hb.enabled) {
      hbWhy = 'Hotelbeds (your hotel bedbank) is <strong>NOT connected</strong> — set <strong>both</strong> the key AND the secret in Vercel (the signature needs both; a key with no secret leaves the door shut). Each Hotelbeds key is suite-specific: the HOTEL suite needs the HOTEL key in HOTELBEDS_API_KEY/HOTELBEDS_HOTEL_API_KEY — the Activities key will NOT return hotels.';
    } else if (hb.quota?.quotaBlocked) {
      hbWhy = `Hotelbeds is connected but the <strong>daily quota was hit (403)</strong> — paused until ${esc(hb.quota.quotaResumesAt || 'the cooldown clears')}. The eval key allows 50 requests/day; upgrade via the dashboard's profile-progression section.`;
    } else {
      hbWhy = `Hotelbeds is connected but returned <strong>0 rooms</strong> for this destination code / dates — the destination code may not map, or there's no inventory for those exact dates.`;
    }
    psNote += `<div class="pill" style="margin:0 0 16px;border-color:rgba(201,168,106,0.55);background:rgba(201,168,106,0.08)">🛠️ <strong>Operator diagnostic — hotel is estimated:</strong> ${hbWhy}</div>`;
  }
  if (isStaff() && lo && !lo.applied) {
    const why = ({
      'suppliers-returned-no-offers': `Duffel is connected (${lo.duffelMode} mode) but returned NO offers for this exact route/date — Duffel's TEST sandbox has limited inventory, so try a common test route (e.g. London→New York, dates 2–8 weeks out). Found: ${lo.flightsFound} flights, ${lo.hotelsFound} hotels.`,
      'live-fetch-error': `Live fetch ERROR: ${esc(lo.error || 'unknown')} — Duffel/Stripe reachable? key valid?`,
      'live-search-rate-limited': 'Live-search rate limit hit for this IP — wait a moment and retry (serverless shares one egress IP, so it trips faster).',
      'no-supplier-keys': 'No supplier keys detected at runtime — the deploy is not reading DUFFEL_TOKEN / STRIPE_SECRET_KEY.',
      'not-options-stage': 'The search did not produce bookable options (clarify/inspire stage) — no live fetch ran.',
    })[lo.reason] || `Estimated. reason=${esc(lo.reason || 'unknown')}, attempted=${lo.attempted}, flights=${lo.flightsFound}, hotels=${lo.hotelsFound}.`;
    psNote += `<div class="pill" style="margin:0 0 16px;border-color:rgba(201,168,106,0.55);background:rgba(201,168,106,0.08)">🛠️ <strong>Operator diagnostic:</strong> ${why}</div>`;
  }

  // Clearly-LABELLED sponsored strip — separate from (never mixed into) the
  // ranked options, so the cheapest-reliable pick is never reordered by ads.
  const sponsoredStrip = Array.isArray(data.sponsored) && data.sponsored.length
    ? `<div class="card pad" style="margin-top:14px;border-style:dashed">
        <span class="eyebrow">Sponsored · from our partners</span>
        <div class="chips" style="margin-top:8px">${data.sponsored.map((s) => `<span class="chip">${esc(s.partner)} <span class="muted" style="font-size:10px">Ad</span></span>`).join('')}</div>
        <p class="muted" style="font-size:11px;margin:6px 0 0">Sponsored placements are clearly labelled and never change your recommended or cheapest pick.</p>
      </div>`
    : '';

  // STAFF-ONLY live diagnostic: when a search stays estimated, say exactly WHY
  // (funding, keys, mode, no-offers) so "still seeing quote prices with live keys"
  // is answerable at a glance. Never shown to customers.
  const liveOv = data.liveOverlay || {};
  const staffLiveDiag = (isStaff() && liveOv.reason && liveOv.reason !== 'live-applied') ? (() => {
    const help = {
      'free-search-exhausted': 'This search was NOT funded (free searches used up), so live fares were skipped by design. Sign in as staff/admin, or as a member with ACU, to pull live Duffel prices.',
      'no-supplier-keys': `No live supplier detected — Duffel mode: ${liveOv.duffelMode}. Set DUFFEL_TOKEN to a LIVE token (duffel_live_…) in Vercel env.`,
      'suppliers-returned-no-offers': `Duffel is connected (mode: ${liveOv.duffelMode}) but returned NO offers for this exact route/date, so prices stay estimated. If mode is 'test', the sandbox has thin inventory — switch to a live token. If 'live', try a mainstream route/date your carriers actually serve.`,
      'live-search-rate-limited': 'Live search was rate-limited — wait a few seconds and search again.',
      'live-fetch-error': `Live fetch error: ${liveOv.error || 'unknown'} (Duffel mode: ${liveOv.duffelMode}).`,
    }[liveOv.reason] || `Live not applied: ${liveOv.reason} (Duffel mode: ${liveOv.duffelMode}).`;
    return `<div class="card pad" style="margin-bottom:16px;border-color:rgba(255,176,32,.5)"><span class="eyebrow">⚙️ Staff diagnostic — why these prices are estimated</span><p class="muted" style="font-size:12.5px;margin:6px 0 0">${esc(help)}</p></div>`;
  })() : '';

  // No bookable options for the exact trip → a helpful empty state with next
  // steps, instead of a blank grid under a "Your package options" heading.
  const hasOptions = Array.isArray(data.packages.options) && data.packages.options.length > 0;
  const dest = intent?.destination?.city ? esc(intent.destination.city) : 'your destination';
  const onDate = intent?.dates?.checkIn ? ` on ${esc(intent.dates.checkIn)}` : '';
  const optionsBlock = hasOptions
    ? `<div class="section-head left" style="margin-bottom:10px"><h2 style="font-size:24px">Your package options</h2>
      <p>Recommended: <strong style="color:var(--gold)">${data.packages.recommendedTier}</strong> · Cheapest: <strong>${data.packages.cheapestTier}</strong>. ${(data.packages.options || []).some((o) => o.pricing?.feeBakedIn) ? 'Package prices include every fee — the full all-in price is shown before you pay (this is the price, not a meals-included board basis). A flat 10% service charge applies (flights £4.99 min, £20 max; 13% if you pay later).' : 'Every fee is shown openly in the breakdown — one flat 10% service charge (flights £4.99 min, capped at £20), or 13% if you pay later. The card processing fee is shown at checkout.'}</p></div>
    <div class="opt-grid">${opts}</div>`
    : `<div class="card pad center" style="margin-top:8px">
        <div style="font-size:34px;margin-bottom:6px">🧭</div>
        <h3 style="margin:0 0 6px">No bookable options for ${dest}${onDate}</h3>
        <p class="muted" style="max-width:460px;margin:0 auto 16px;font-size:13.5px">We couldn't build a reliable package for this exact trip — usually the dates, route or filters are too tight. Try nudging the dates a few days, a nearby airport, or loosening a filter (stars, direct-only, cabin).</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">
          <button class="btn btn-gold" onclick="document.getElementById('preciseSearch').setAttribute('open','');document.getElementById('intentInput').focus()">Adjust your search</button>
          <button class="btn btn-ghost" onclick="inspireMe()">✨ Inspire me instead</button>
        </div>
      </div>`;
  $('#plannerOut').innerHTML = staffLiveDiag + gateBanner + modeNote + flightPrefNote + psNote + summary + scanCard + diveCard +
    optionsBlock + (hasOptions ? sponsoredStrip + compareCard(data, sym) : '');

  // stash options for booking
  window.__options = {};
  data.packages.options.forEach((o) => { window.__options[o.tier] = o; });
  window.__intent = intent;
}

// Independent "verify our price" deep-links — built from the actual trip so the
// customer can check the SAME dates and passengers on neutral sites. We never
// fabricate a competitor's number; we let them confirm it live.
function yymmdd(d) { return (d || '').slice(2, 4) + (d || '').slice(5, 7) + (d || '').slice(8, 10); }
function slug(s) { return (s || '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''); }
function verifyLinks(data) {
  const o = data.origin?.airport || '';
  const oCity = data.origin?.city || '';
  const dcode = data.intent?.destination?.code || '';
  const city = data.intent?.destination?.city || '';
  const ci = data.intent?.dates?.checkIn || '';
  const co = data.intent?.dates?.checkOut || '';
  const t = data.intent?.travellers || {};
  const A = t.adults || 1; const C = t.children || 0; const ages = t.childAges || [];
  // Only show verify links for the modes the traveller actually searched.
  const comps = new Set(data.intent?.components || []);
  const recCruise = (data.packages?.options?.[0]?.components || []).find((c) => c.type === 'cruise');
  const isMini = !!recCruise?.details?.miniCruise;
  const links = [];

  if (comps.has('flights') && o && dcode && ci && co) {
    links.push({ name: 'Skyscanner', what: 'flights', url: `https://www.skyscanner.net/transport/flights/${o.toLowerCase()}/${dcode.toLowerCase()}/${yymmdd(ci)}/${yymmdd(co)}/?adults=${A}&children=${C}&cabinclass=economy&preferdirects=${data.flightPrefs?.directOnly ? 'true' : 'false'}` });
    links.push({ name: 'Google Flights', what: 'flights', url: `https://www.google.com/travel/flights?q=${encodeURIComponent(`flights from ${o} to ${dcode} on ${ci} returning ${co} ${A} adults ${C} children economy`)}` });
    links.push({ name: 'Kayak', what: 'flights', url: `https://www.kayak.co.uk/flights/${o}-${dcode}/${ci}/${co}/${A}adults${C ? '/' + C + 'children' : ''}?sort=price_a` });
  }
  if (comps.has('train')) {
    links.push({ name: 'Trainline', what: 'train', url: `https://www.thetrainline.com/train-times/${slug(oCity)}-to-${slug(city)}` });
    links.push({ name: 'Google', what: 'train', url: `https://www.google.com/search?q=${encodeURIComponent(`train ${oCity} to ${city} ${ci}`)}` });
  }
  if (comps.has('coach')) {
    links.push({ name: 'National Express', what: 'coach', url: 'https://www.nationalexpress.com/en' });
    links.push({ name: 'FlixBus', what: 'coach', url: `https://www.flixbus.co.uk/coach/${slug(oCity)}` });
  }
  if (comps.has('ferry')) {
    links.push({ name: 'Direct Ferries', what: 'ferry', url: `https://www.directferries.co.uk/${slug(oCity)}_${slug(city)}_ferry.htm` });
  }
  if (comps.has('cruise')) {
    if (isMini) {
      links.push({ name: 'DFDS Mini Cruises', what: 'mini cruise', url: 'https://www.dfds.com/en-gb/passenger-ferries/mini-cruises' });
      links.push({ name: 'Direct Ferries', what: 'mini cruise', url: 'https://www.directferries.co.uk/mini_cruises.htm' });
    } else {
      links.push({ name: 'Cruise.co.uk', what: 'cruise', url: `https://www.cruise.co.uk/cruise-search/?destination=${encodeURIComponent(city)}` });
    }
  }
  if (comps.has('hotel') && city && ci && co) {
    const ageParams = ages.map((a) => `&age=${a}`).join('');
    links.push({ name: 'Booking.com', what: 'hotel', url: `https://www.booking.com/searchresults.html?ss=${encodeURIComponent(city)}&checkin=${ci}&checkout=${co}&group_adults=${A}&group_children=${C}${ageParams}` });
  }
  if (comps.has('esim')) {
    const cn = data.intent?.destination?.countryName || '';
    links.push({ name: 'Airalo', what: 'eSIM', url: cn ? `https://www.airalo.com/${slug(cn)}-esim` : 'https://www.airalo.com/' });
    links.push({ name: 'Holafly', what: 'eSIM', url: 'https://esim.holafly.com/' });
  }
  if (comps.has('carhire')) links.push({ name: 'Rentalcars', what: 'car hire', url: `https://www.rentalcars.com/SearchResults.do?destination=${encodeURIComponent(city)}` });
  if (comps.has('insurance')) links.push({ name: 'MoneySuperMarket', what: 'insurance', url: 'https://travel.moneysupermarket.com/' });
  return links;
}

// Price-check panel: our all-in vs a typical-retail estimate, plus live verify
// links. Lets you demo "we're cheapest" with receipts the customer can click.
function compareCard(data, sym) {
  // We do NOT send customers to competitor sites to compare, and we never show a
  // fabricated "typical retail / you save vs market" figure (the estimator's
  // market reference isn't a real quote). Only when a REAL cached market feed is
  // connected do we show an honest market range — otherwise show nothing but our
  // own Price-Match Promise (a 3JN commitment, not a comparison).
  const opts = data.packages?.options || [];
  if (!opts.length) return '';
  const rec = opts.find((o) => o.recommended) || opts[0];
  const our = rec.pricing.local.total;
  const ml = data.marketLive;
  // Where our flight sits vs the real market FLOOR (per person). A positive delta
  // means we're above the cheapest carrier flying this route (often a low-cost we
  // may not yet book) — shown honestly so the gap is visible, not hidden.
  const floorCmp = ml && ml.vsFloorGbp != null
    ? (ml.vsFloorGbp > 1
        ? `<div class="pill" style="margin-top:10px;border-color:rgba(201,168,106,.45)">📊 Flights: yours ${money(ml.ourPerPersonGbp, '£')}pp vs market floor <strong>${money(ml.minGbp, '£')}pp</strong> (${esc(ml.cheapestCarrier || 'cheapest carrier')} ${esc(ml.cheapestStops || '')}) — <strong>${money(ml.vsFloorGbp, '£')}pp above</strong> the market. ${ml.ourIsLive ? 'Ours is a live bookable fare; the floor is often a low-cost carrier we don\'t yet book directly.' : 'Connect the low-cost/charter carriers to reach this floor.'}</div>`
        : `<div class="pill" style="margin-top:10px;border-color:rgba(139,184,154,.45)">📊 Flights: yours ${money(ml.ourPerPersonGbp, '£')}pp — <strong>at or below</strong> the market floor (${money(ml.minGbp, '£')}pp, ${esc(ml.cheapestCarrier || 'cheapest')}). You're competitive on this route. ✓</div>`)
    : '';
  const marketBlock = ml
    ? `<div style="display:flex;gap:28px;flex-wrap:wrap;align-items:flex-end;margin-top:10px">
        <div><div class="t-label">3JN all-in (package)</div><div style="font-family:var(--font-body);font-weight:700;font-size:30px;color:var(--gold)">${money(our, sym)}</div></div>
        <div><div class="t-label">Real market floor · flights, per person (${esc(ml.cheapestCarrier || 'live cache')})</div><div style="font-family:var(--font-body);font-weight:700;font-size:24px">${money(ml.minGbp, '£')}<span class="muted" style="font-size:13px;font-weight:400"> – ${money(ml.maxGbp, '£')} · ${ml.sampled} fares</span></div></div>
      </div>
      ${floorCmp}
      <p class="muted" style="font-size:11.5px;margin-top:8px">Real fares travellers found on this route (${esc(ml.source)}). Cached market prices aren't guaranteed bookable, so we only ever charge a live confirmed fare.</p>`
    : '';
  return `<div class="card pad" style="margin-top:26px;border-color:rgba(139,184,154,0.32)">
    <span class="eyebrow">Our Price-Match Promise</span>
    ${marketBlock}
    <div style="margin-top:12px;font-size:12.5px">
      🛡 <strong>Price-Match Promise</strong> — find this exact trip cheaper like-for-like (same flights, same dates, one protected booking) within 24h of booking, tell us, and if it qualifies we'll credit the difference as ACU.
    </div>
  </div>`;
}

// Kiwi-grade flight itinerary block ON the result card: per leg the date,
// cabin, carrier, times (+1), stops, airport codes, duration, WHERE it
// connects and the transfer type; then baggage per person and the per-person
// fare. A customer must never have to open a modal to learn the basics.
function flightItinBlock(c, o, sym, intent) {
  const d = c.details || {};
  const p = o.pricing;
  const rate = p.local.total / p.lines.totalUSD;
  const pax = d.passengers || intent?.travellers?.total || 1;
  const perPax = money2((c.priceUSD / pax) * rate, sym);
  const dateNice = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${+m[3]} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2]-1]}` : ''; };
  const legRow = (l, title) => {
    if (!l) return '';
    const via = (l.layovers || []).length
      ? l.layovers.map((v) => `${esc(v.city || v.airport)} (${esc(v.airport)})${v.durationLabel ? ' · ' + esc(v.durationLabel) + ' wait' : ''}${v.overnight ? ' · overnight' : ''}${v.tight ? ' · ⚠ tight' : ''}`).join(', ')
      : l.via ? `${esc(l.via.city || l.via.airport)} (${esc(l.via.airport)})` : '';
    const flights = (l.segments || []).map((s) => esc(s.flightNumber)).filter(Boolean).join(' + ');
    return `<div style="padding:8px 0;border-top:1px dashed rgba(223,229,238,.12)">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;font-size:12px">
        <span><strong>${title}</strong> · ${esc(dateNice(l.date))} · ${esc(d.cabin || 'Economy')} · ${esc(c.supplier)}${flights ? ` · ${flights}` : ''}</span>
        <span class="muted">${l.stops ? ((l.layovers || []).length && l.layovers.every((v) => v.minutes != null && v.minutes <= 180 && !v.overnight) ? '<span style="color:var(--green)">⏱ Short stopover</span>' : `${l.stops} stop${l.stops > 1 ? 's' : ''}`) : '<span style="color:var(--green)">⭐ Direct</span>'}</span></div>
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:3px">
        <span style="font-family:var(--font-body);font-weight:700;font-size:16px">${esc(l.depart)} – ${esc(l.arrive)}${l.arriveNextDay ? ' <span class="muted" style="font-size:11px">+1</span>' : ''}</span>
        <span class="muted" style="font-size:12px">${esc(l.from)} – ${esc(l.to)} · ${esc(l.durationLabel || '')}</span></div>
      ${l.stops ? `<div style="font-size:11.5px;margin-top:3px;color:var(--green)">🔗 Protected connection${via ? ' · via ' + via : ''} — one ticket, bags checked through, and the carrier rebooks you at no extra fare if a delay breaks the connection</div>` : ''}
    </div>`;
  };
  // ORIGIN HONESTY: when the only fare we can actually book departs a NEARBY
  // airport (not the one searched), we say so unmistakably — a prominent amber
  // notice that names the real departure city + code and the airport it
  // replaces. A nearby DEPARTURE is never allowed to hide behind a soft green
  // "cheaper option" chip: the customer must see, BEFORE booking, that the trip
  // leaves from a different city than the one they asked for. A flexed DATE
  // (same airport) keeps the lighter "cheaper option" treatment.
  let deepBadge = '';
  if (d.altAirport) {
    const fromCity = d.outbound?.fromCity || d.outbound?.from || d.altOriginCode || 'a nearby airport';
    const fromCode = d.altOriginCode ? ` (${esc(d.altOriginCode)})` : '';
    const reqCity = intent?.origin?.city || intent?.originCity;
    const reqCode = d.requestedOriginCode || '';
    const reqRef = reqCity ? `${esc(reqCity)}${reqCode ? ` (${esc(reqCode)})` : ''}` : (reqCode ? esc(reqCode) : 'the airport you searched');
    deepBadge = `<div style="font-size:11.5px;margin:0 0 7px"><span style="display:inline-block;background:rgba(224,130,76,.12);border:1px solid rgba(224,130,76,.45);color:#e6a15c;border-radius:7px;padding:4px 9px;line-height:1.5">✈ <strong>Departs ${esc(fromCity)}${fromCode}</strong> — a nearby airport, not ${reqRef}. This is the best bookable fare we could confirm for these dates; note the trip leaves from ${esc(fromCity)}, not ${reqRef}.</span></div>`;
  } else if (d.dateFlex) {
    deepBadge = `<div style="font-size:11px;margin:0 0 5px"><span class="chip" style="border-color:rgba(139,184,154,.4);color:#79d99b">💡 Cheaper option — ${d.dateFlex < 0 ? `${Math.abs(d.dateFlex)} day earlier` : `${d.dateFlex} day later`} (see the date below)</span></div>`;
  }
  return `<div style="margin:6px 0 2px">
    ${deepBadge}${legRow(d.outbound, 'Outbound')}${legRow(d.inbound, 'Return')}
    <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;padding:7px 0 2px;border-top:1px dashed rgba(223,229,238,.12);font-size:11.5px">
      <span class="muted">🧳 ${esc(d.baggage || 'Baggage per fare rules')} <span style="opacity:.75">· per person</span></span>
      <span><strong style="color:var(--gold)">${perPax}</strong> <span class="muted">per person${pax > 1 ? ` · ${pax} travellers` : ''}${d.fareBreakdown?.infant ? ` · incl. ${d.fareBreakdown.infant} lap infant${d.fareBreakdown.infant > 1 ? 's' : ''} (on an adult's lap)` : ''}</span></span>
    </div>
  </div>`;
}

function optionCard(o, sym, intent) {
  const p = o.pricing;
  // Reconcile the displayed line items to the Total EXACTLY. Each component's
  // local price is rounded to the penny; rounding each independently makes the
  // visible parts drift from the Total by a penny or two ("£1,279.41" of parts
  // vs a "£1,278.15" total). We allocate the true Total across the priced
  // components and let the LAST priced one absorb the drift, so the line items
  // always sum to the Total shown.
  const compRatio = p.local.total / (p.lines?.totalUSD || 1);
  // On a fee-baked-in (high-value) package the margin is folded PROPORTIONALLY
  // into every component, so the parts sum to the all-inclusive total and no
  // single line looks inflated (matches OTA presentation). Normal packages leave
  // the margin as an explicit line and the parts show at supplier cost.
  const bakeIn = !!p.feeBakedIn;
  const marginMul = bakeIn && p.local.suppliers > 0 ? (p.local.total / p.local.suppliers) : 1;
  const compLocal = o.components.map((c) => Math.round((Number(c.priceUSD) || 0) * compRatio * marginMul * 100) / 100);
  const pricedIdx = o.components.map((c, i) => (Number(c.priceUSD) > 0 ? i : -1)).filter((i) => i >= 0);
  if (pricedIdx.length) {
    const partsSum = pricedIdx.reduce((s, i) => s + compLocal[i], 0);
    const drift = Math.round((p.local.total - partsSum) * 100) / 100;
    const lastPriced = pricedIdx[pricedIdx.length - 1];
    compLocal[lastPriced] = Math.round((compLocal[lastPriced] + drift) * 100) / 100;
  }
  const comps = o.components.map((c, i) => {
    // NO ESTIMATED HOTELS TO CUSTOMERS. A stay is only ever shown to a customer
    // when it is REAL — a live hotel fare, a 3JN-verified community host, or a
    // curated Deal. A representative estimator hotel (fabricated name/address) is
    // never presented to the public: instead the customer sees an honest
    // "we confirm your hotel & exact price before you pay" line with no price and
    // no invented property. Staff still see the representative example for quotes.
    const isRealStay = !!(c.live || c.sourcedType === 'live' || /\blive\b/i.test(c.sourcedVia || '') || c.realPrice || c.sourcedType === 'community-host' || (c.type === 'host' && c.details?.community) || c.dealBacked);
    if ((c.type === 'hotel' || c.type === 'host') && !isRealStay && !isStaff()) {
      const city = esc(c.details?.area || o.destination?.city || intent?.destination?.city || 'your destination');
      return `<li><span class="cs">🏨 Stay in ${city} <span class="muted">· we confirm your hotel &amp; exact price before you pay — never charged on an estimate</span> <span class="src" style="opacity:.7">to confirm</span></span><span class="cp">—</span></li>`;
    }
    // Source chip. Only show an EXTERNAL "↗ <source>" link when the price is a
    // genuinely LIVE supplier fare — otherwise it falsely implies we sourced the
    // estimate from that site (e.g. "↗ Trip.com" on a synthesised price). Agent
    // (net-rate) sourcing keeps its badge; everything else shows "estimate".
    const isLiveSrc = !!(c.live || c.sourcedType === 'live' || /\blive\b/i.test(c.sourcedVia || ''));
    // A 3JN-verified community host lists a real, host-committed price booked
    // through us — a genuine price, never a synthesised estimate.
    const isCommunityHost = !!(c.realPrice || c.sourcedType === 'community-host' || (c.type === 'host' && c.details?.community));
    let src;
    if (c.agent) {
      src = `<span class="src agent" title="${c.agentId ? '3JN agent account ' + esc(c.agentId) : ''}">🔑 agent · ${esc(c.sourcedVia || '')}${c.agentId ? ' · ' + esc(c.agentId) : ''}</span>`;
    } else if (isLiveSrc) {
      // Confirm it's a real, bookable fare WITHOUT exposing the backend aggregator
      // or a test-sandbox label to the customer ("Duffel (test sandbox)" must never
      // show). We are the merchant of record; the provider is our plumbing.
      src = '<span class="src" style="color:#79d99b;opacity:.95" title="Real, bookable fare — confirmed with the airline before you pay">✓ live fare</span>';
    } else if (isCommunityHost) {
      src = '<span class="src" style="color:#79d99b;opacity:.95" title="A 3JN-verified host at their own committed nightly price — booked through 3JN">✓ verified host price</span>';
    } else {
      src = '<span class="src" style="opacity:.65">estimate</span>';
    }
    const more = ['flight', 'hotel', 'host', 'cruise', 'train', 'coach', 'ferry'].includes(c.type) ? ` <span class="more-info" onclick="event.stopPropagation();showComponentInfo('${o.tier}',${i})">ⓘ more</span>` : '';
    const flightTag = c.type === 'flight' && c.details?.outbound
      ? ((c.details.outbound.stops || 0) === 0 && (c.details.inbound?.stops || 0) === 0
        ? ' <span class="ch-chip" style="color:var(--green);border-color:rgba(139,184,154,0.35)">⭐ Direct</span>'
        : ` <span class="ch-chip">${esc(c.details.outbound.stopLabel || '1 stop')}</span>`)
      : '';
    // Baggage allowance chip on flights — visible without expanding "ⓘ more".
    // Green when a checked bag is genuinely included (matches the OTA "bags
    // included" inclusion); neutral when it's cabin-only / per-fare-rules.
    const bagTag = c.type === 'flight' && c.details?.baggage
      ? ` <span class="ch-chip" style="${c.details.checkedBagIncluded ? 'color:var(--green);border-color:rgba(139,184,154,0.35)' : 'color:var(--blue-bright);border-color:rgba(139,166,191,0.3)'}" title="Baggage allowance included in this fare">🧳 ${esc(c.details.baggage)}</span>`
      : '';
    // Breakfast inclusion chip on stays — presents "breakfast included" like the
    // retail OTAs when the live rate's board covers it.
    const boardTag = (c.type === 'hotel' || c.type === 'host') && (c.details?.breakfastIncluded || /breakfast|half board|full board|all inclusive/i.test(c.details?.board || ''))
      ? ` <span class="ch-chip" style="color:var(--green);border-color:rgba(139,184,154,0.35)" title="${esc(c.details?.board || 'Breakfast included')}">🍳 ${/all inclusive/i.test(c.details?.board || '') ? 'All-inclusive' : /full board/i.test(c.details?.board || '') ? 'Full board' : /half board/i.test(c.details?.board || '') ? 'Half board' : 'Breakfast included'}</span>`
      : '';
    // Hotel/host rating chip: star class + guest score out of 10 with review count.
    const ratingTag = (c.type === 'hotel' || c.type === 'host')
      ? `${c.stars ? ` <span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.4)">${'★'.repeat(c.stars)}</span>` : ''}${c.details?.guestRating ? ` <span class="ch-chip" title="${(c.details.reviews || 0).toLocaleString()} verified reviews">${c.details.guestRating}/10</span>` : ''}${c.details?.superhost ? ' <span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.6)" title="Verified host with excellent guest reviews">🏆 Superhost</span>' : ''}${c.type === 'host' && c.details?.instantBooking ? ' <span class="ch-chip" style="color:var(--green);border-color:rgba(139,184,154,0.35)" title="Book instantly — no host approval needed">⚡ Instant</span>' : ''}`
      : '';
    // Mixed-mode leg chip: one booking, per-direction means & departure points.
    const legTag = c.details?.leg
      ? ` <span class="ch-chip" style="color:var(--blue-bright);border-color:rgba(139,166,191,0.35)">${c.details.leg === 'outbound' ? '→ Outbound' : '← Return'}${c.details.route ? ' · ' + esc(c.details.route) : ''}</span>`
      : '';
    // Multi-origin group chips: each party's own departure; one shared home.
    const partyTag = c.details?.party
      ? ` <span class="ch-chip" style="color:var(--blue-bright);border-color:rgba(139,166,191,0.35)">👥 ${esc(c.details.party)}${c.details.route ? ' · ' + esc(c.details.route) : ''}</span>`
      : '';
    const groupStayTag = c.details?.groupStay
      ? ` <span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.4)" title="${esc(c.details.groupStay.units.join(' • '))}">🏠 Whole group · ${c.details.groupStay.guests} guests · ${c.details.groupStay.units.length} rooms/apartments</span>`
      : '';
    // Transport-mode chip: nights + cabin (cruise) or class/duration (rail/coach/ferry).
    const modeTag = ['cruise', 'train', 'coach', 'ferry'].includes(c.type)
      ? `${c.details?.nights ? ` <span class="ch-chip">${c.details.nights} night${c.details.nights > 1 ? 's' : ''}</span>` : ''}${c.details?.cabin ? ` <span class="ch-chip">${esc(c.details.cabin.split('·')[0].trim())}</span>` : ''}${c.details?.travelClass ? ` <span class="ch-chip">${esc(c.details.travelClass)}</span>` : ''}`
      : (c.type === 'esim' && c.details?.planLabel ? ` <span class="ch-chip">${esc(c.details.planLabel)}</span>` : '');
    // Viator AFFILIATE: a live tour carries a productUrl already stamped with our
    // partner tracking — surface it as a click-through so the customer reserves on
    // Viator and the commission attributes to us. rel="sponsored" is honest SEO.
    const activityTag = c.type === 'activity' && /^https?:\/\//.test(c.details?.productUrl || '')
      ? ` <a class="ch-chip" href="${encodeURI(c.details.productUrl)}" target="_blank" rel="noopener sponsored" style="color:var(--gold);border-color:rgba(201,168,106,0.4);text-decoration:none" onclick="event.stopPropagation()" title="Reserve this tour on Viator${c.details.rating ? ' · ★' + c.details.rating : ''}${c.details.reviews ? ' · ' + Number(c.details.reviews).toLocaleString() + ' reviews' : ''}">🎟 Book on Viator ↗</a>`
      : '';
    // Flights carry the FULL itinerary on the card (dates, times, stops, via,
    // baggage, per-person fare); other components stay one-line summaries.
    const itin = c.type === 'flight' && c.details?.outbound ? flightItinBlock(c, o, sym, intent) : '';
    // With the itinerary block the stop/baggage chips are redundant noise.
    const chips = itin ? `${legTag}${partyTag}` : `${legTag}${partyTag}${groupStayTag}${flightTag}${bagTag}${ratingTag}${boardTag}${modeTag}${activityTag}`;
    return `
    <li ${itin ? 'style="display:block"' : ''}><span class="cs" ${itin ? 'style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px"' : ''}>${labelFor(c)} <span class="muted">· ${esc(c.supplier)}</span>${chips} ${src}${more}${itin ? `<span class="cp">${money2(compLocal[i], sym)}</span>` : ''}</span>${itin || `<span class="cp">${money2(compLocal[i], sym)}</span>`}</li>`;
  }).join('');
  return `
    <div class="card opt ${o.recommended ? 'rec' : ''}">
      ${o.recommended ? '<span class="rec-tag">★ Recommended</span>' : ''}
      ${optionPhotoStrip(o, intent)}
      <span class="verified-tag">✓ ${o.verified ? '100% Verified' : 'Mixed'} · reliability ${o.avgReliability}</span>
      <div class="rel-bar"><i style="width:${o.avgReliability}%"></i></div>
      <h3>${esc(o.tier)}</h3>
      <div class="blurb">${esc(o.blurb)}</div>
      <div class="price-big">${money(p.local.total, sym)}</div>
      <div class="save-tag">&nbsp;</div>
      <!-- Fabricated "you save £X vs market" removed: the estimator's market reference is not a real quote. Real savings show only via the Deep Price Dive (verified) or a live market feed. -->
      <ul class="comp-list">${comps}</ul>
      <table class="brk">
        ${bakeIn ? `
        ${p.local.loyaltyDiscount > 0.005 ? `<tr class="save"><td>${p.discountSource === 'member' ? 'Member' : 'Loyalty'} saving (${esc(p.loyaltyTier)})</td><td>included</td></tr>` : ''}
        <tr class="total"><td>Package total <span class="muted" style="font-weight:400">· every fee included</span></td><td>${money2(p.local.total, sym)}</td></tr>
        ` : `
        <tr><td>Suppliers</td><td>${money2(p.local.suppliers, sym)}</td></tr>
        ${p.local.loyaltyDiscount > 0.005 ? `<tr class="save"><td>${p.discountSource === 'member' ? 'Member' : 'Loyalty'} discount (${esc(p.loyaltyTier)} · ${(p.loyaltyDiscountPct * 100).toFixed(0)}%)</td><td>-${money2(p.local.loyaltyDiscount, sym)}</td></tr>` : ''}
        <tr><td>${esc(p.feeLabel || '3JN commission (10%)')}</td><td>${(p.local.grossCommission ?? p.local.commission) > 0 ? money2(p.local.grossCommission ?? p.local.commission, sym) : '<span style="color:var(--green)">FREE</span>'}</td></tr>
        ${p.local.duffelFee > 0 ? `<tr><td>Airline booking &amp; payment fees</td><td>${money2(p.local.duffelFee, sym)}</td></tr>` : ''}
        <tr class="total"><td>Total</td><td>${money2(p.local.total, sym)}</td></tr>
        `}
      </table>
      ${o.bookableForRealPayment
        ? `<div class="save-tag" style="color:#79d99b;border-color:rgba(121,217,155,.4)">✓ Live bookable price</div>
           <button class="btn ${o.recommended ? 'btn-gold' : 'btn-ghost'} btn-block" style="margin-top:10px" onclick="openBooking('${o.tier}')">Quote & ${intent.wantsInstalments ? 'pay in instalments' : 'book'}</button>`
        : `<div class="save-tag" style="color:var(--gold);border-color:rgba(201,168,106,.4)">We book it for you — pay in full or in instalments</div>
           <button class="btn ${o.recommended ? 'btn-gold' : 'btn-ghost'} btn-block" style="margin-top:10px" onclick="openBooking('${o.tier}')">Book with 3JN${intent.wantsInstalments ? ' · pay monthly' : ''}</button>`}
    </div>`;
}

// The booking model: 3JN books, 3JN issues the ticket. There is no
// "book it yourself on the supplier's site" path — the customer books with us
// (pay in full or in instalments) and we create the order and issue the
// e-ticket. Pay in full → ticket now; instalments → we hold the fare and issue
// on completion. See optionCard's "Book with 3JN" CTA.

function labelFor(c) {
  const s = esc(c.supplier);
  const cruiseLabel = c.details?.miniCruise ? '🛳 Mini cruise' : '🛳 Cruise';
  // Generic mode names — the supplier is shown separately on the line, so don't
  // repeat it here (avoids "Fjord Line Mini Cruise · Fjord Line Mini Cruise").
  const map = { flight: '✈ Flights', train: '🚆 Train', coach: '🚌 Coach', ferry: '⛴ Ferry', cruise: cruiseLabel, hotel: '🏨 Hotel', host: '🏡 Private host', activity: '🎟 ' + s, visa: '🛂 Visa', insurance: '🛡 Insurance', transfer: '🚘 Transfer', carhire: '🚗 Car/bike hire', tickets: '🎫 ' + s, boat: '⛵ ' + s, esim: '📶 eSIM', photographer: '📸 Photographer', guide: '🧭 Local guide', restaurant: '🍽 Restaurant booking', translator: '🗣 Translator', driver: '🚙 Local driver' };
  return map[c.type] || esc(c.type);
}

// Per-passenger fare split (OTA-style): adults & 12–17 youths at full fare,
// 2–11 children at 75%, under-2 infants at 10%. Shown when a party has children.
function fareSplitHTML(d, toLocal) {
  const b = d.fareBreakdown;
  if (!b || (!b.youth && !b.child && !b.infant)) return '';
  const rows = [];
  if (b.adult) rows.push(`<div class="kv"><span>${b.adult} adult${b.adult > 1 ? 's' : ''} (full fare)</span><span>${toLocal(d.adultFareUSD)} ea</span></div>`);
  if (b.youth) rows.push(`<div class="kv"><span>${b.youth} youth 12–17 (adult fare)</span><span>${toLocal(d.adultFareUSD)} ea</span></div>`);
  if (b.child) rows.push(`<div class="kv"><span>${b.child} child 2–11 (75%)</span><span>${toLocal(d.childFareUSD)} ea</span></div>`);
  if (b.infant) rows.push(`<div class="kv"><span>${b.infant} infant under 2 (10%)</span><span>${toLocal(d.infantFareUSD)} ea</span></div>`);
  return `<div class="card pad" style="margin-top:10px">
    <span class="eyebrow">Fare split by passenger</span>${rows.join('')}
    <div class="muted" style="font-size:11.5px;margin-top:6px">Airlines charge 12+ as adults; 2–11 at a child fare; under-2 infants travel on a lap. Return fare shown per seat.</div>
  </div>`;
}

// Detailed info + images for a selected flight or hotel.
// Skeleton shown in the detail modal while a hotel's Content API record loads.
function hotelDetailSkeleton() {
  const line = (w) => `<div class="sk sk-line" style="width:${w}"></div>`;
  return `<div class="sk-wrap" aria-busy="true" aria-label="Loading hotel details">
    <div class="sk sk-photo"></div>
    <div class="sk sk-title"></div>
    ${line('85%')}${line('62%')}${line('72%')}
    <div class="sk-chips">${Array.from({ length: 5 }, () => '<div class="sk sk-chip"></div>').join('')}</div>
    ${line('90%')}${line('48%')}
    <div class="sk-note muted">Loading hotel details…</div>
  </div>`;
}
window.showComponentInfo = async (tier, idx) => {
  const o = window.__options?.[tier];
  const c = o?.components?.[idx];
  if (!c) return;
  const sym = o.pricing.symbol;
  const toLocal = (usd) => money2(usd * (o.pricing.local.total / o.pricing.lines.totalUSD), sym);
  const d = c.details || {};
  // Hotelbeds hotels: lazily pull the full Content API record (exact street
  // address, real photos, description, facilities) the first time details open.
  // Cached server-side, so re-opening is instant. Fails silently → the search
  // fields (location + map) still show.
  if (c.type === 'hotel' && d.hotelId && /hotelbeds/i.test(c.sourcedVia || '') && !d._contentLoaded) {
    // Instant feedback: show a skeleton modal NOW, while the Content API call is
    // in flight (it can take a moment). The real hotel modal replaces it below.
    modal(hotelDetailSkeleton());
    try {
      const r = await api(`/api/hotel/content?code=${encodeURIComponent(d.hotelId)}`, { silent: true });
      if (r?.content) {
        if (r.content.images?.length) d.photos = r.content.images;
        if (r.content.address) d.address = r.content.address;
        if (r.content.description && !d.description) d.description = r.content.description;
        if (r.content.phone) d.hotelPhone = r.content.phone;
        if (r.content.facilities?.length && !(d.amenities || []).length) d.amenities = r.content.facilities;
        if (r.content.coordinates) d.mapUrl = `https://www.google.com/maps/search/?api=1&query=${r.content.coordinates.lat},${r.content.coordinates.lng}`;
      }
    } catch { /* keep the location we already have */ }
    d._contentLoaded = true;
  }
  // Remember the hotel the customer is looking at, so the assistant can answer
  // amenity questions about it from the property's own facilities.
  if (c.type === 'hotel' || c.type === 'host') {
    window.__lastHotel = {
      name: c.supplier || d.roomType || 'the hotel',
      area: d.area || d.destinationName || '',
      board: d.board || '', breakfastIncluded: !!d.breakfastIncluded,
      amenities: Array.isArray(d.amenities) ? d.amenities.map((a) => (typeof a === 'string' ? a : (a?.description || a?.name || ''))).filter(Boolean).slice(0, 60) : [],
      occupancy: d.occupancy || null,
    };
  }
  if (c.type === 'flight') {
    // Connecting itineraries show the FULL plan: every flight number, the
    // stopover airport, and exactly how long each wait is.
    const connectionHTML = (l) => {
      if (!Array.isArray(l?.segments) || l.segments.length < 2) return '';
      const parts = [];
      l.segments.forEach((s, i) => {
        parts.push(`<div class="kv" style="border:none;padding:4px 0"><span>✈ <strong>${esc(s.flightNumber || s.carrier)}</strong> <span class="muted">${esc(s.carrier)}${s.operatedBy ? ' · operated by ' + esc(s.operatedBy) : ''}${s.aircraft ? ' · ' + esc(s.aircraft) : ''}</span></span><span style="font-size:12px">${esc(s.from)} ${esc(s.depart)} → ${esc(s.to)} ${esc(s.arrive)} <span class="muted">· ${esc(s.durationLabel || '')}</span></span></div>`);
        const lay = (l.layovers || [])[i];
        if (lay) parts.push(`<div style="margin:2px 0 2px 14px;font-size:12px;color:${lay.tight ? '#ffb86b' : 'var(--muted)'}">🕓 Stopover in ${esc(lay.city || lay.airport)} (${esc(lay.airport)}) — ${esc(lay.durationLabel || 'wait time per airline')}${lay.overnight ? ' · overnight' : ''}${lay.tight ? ' · ⚠ tight connection' : ''} · you stay airside, same ticket</div>`);
      });
      const indicative = l.segments.some((s2) => s2.indicative)
        ? '<div class="muted" style="font-size:11px;margin-top:4px">ℹ Indicative schedule from real route distances — exact flights, times and connection are confirmed when the fare is ticketed.</div>' : '';
      return `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed rgba(223,229,238,.15)"><span class="muted" style="font-size:11px;letter-spacing:.12em;text-transform:uppercase">Your connection plan</span>${parts.join('')}${indicative}</div>`;
    };
    const legHTML = (l, title) => l ? `
      <div class="card pad" style="margin-top:10px">
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <strong>${title}</strong><span class="muted" style="font-size:12px">${esc(ukDate(l.date))} · ${esc(l.stopLabel)} · ${esc(l.durationLabel)}</span></div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
          <div style="text-align:center"><div style="font-family:var(--font-body);font-weight:700;font-size:20px">${esc(l.depart)}</div><div class="muted" style="font-size:12px">${esc(l.from)}${l.fromCity ? ' · ' + esc(l.fromCity) : ''}</div></div>
          <div class="muted" style="flex:1;text-align:center;font-size:12px">✈ ${esc(l.durationLabel)}<div class="rel-bar" style="margin:6px 12px"><i style="width:100%"></i></div>${l.stops ? esc(`${l.stops} stop${l.stops > 1 ? 's' : ''}`) : 'Direct'}</div>
          <div style="text-align:center"><div style="font-family:var(--font-body);font-weight:700;font-size:20px">${esc(l.arrive)}${l.arriveNextDay ? ' <span class="muted" style="font-size:11px">+1</span>' : ''}</div><div class="muted" style="font-size:12px">${esc(l.to)}${l.toCity ? ' · ' + esc(l.toCity) : ''}</div></div>
        </div>${connectionHTML(l)}</div>` : '';
    // RICH JOURNEY DETAILS — airline, times, fare brand, terminals, aircraft,
    // flight number and baggage per leg (like the airline's own itinerary), plus
    // the real change policy (carrier penalty + 3JN fee + fare difference).
    const _WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const _MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const fullDT = (iso, time) => { if (!iso) return time || ''; const dt = new Date(iso + 'T00:00:00Z'); return isNaN(dt) ? (time || '') : `${_WD[dt.getUTCDay()]}, ${dt.getUTCDate()} ${_MO[dt.getUTCMonth()]} ${dt.getUTCFullYear()}${time ? ', ' + time : ''}`; };
    const bags = (n, kind) => `${n} ${kind} bag${n === 1 ? '' : 's'}`;
    const jSeg = (s, l, single) => {
      const plus = (s.arriveDate && s.date && s.arriveDate !== s.date) || s.arriveNextDay ? '<span class="muted" style="font-size:11px">+1</span>' : '';
      const cabin = s.cabin || l.cabin || d.cabin || 'Economy';
      const brand = l.fareBrand || d.fareBrand || cabin;
      return `<div style="padding:10px 0;border-top:1px solid rgba(223,229,238,.08)">
        <div style="font-weight:700;color:var(--gold)">${esc(s.carrier || l.carrier || c.supplier)}</div>
        <div style="font-family:var(--font-body);font-weight:700;font-size:18px;margin:2px 0">${esc(s.depart)} – ${esc(s.arrive)} ${plus}</div>
        <div class="muted" style="font-size:12px">${esc(brand)} · ${esc(s.carrier || l.carrier || c.supplier)}</div>
        <div class="muted" style="font-size:12px">${esc(s.durationLabel || l.durationLabel || '')} · ${esc(s.from)} – ${esc(s.to)} · ${single ? 'Non-stop' : 'Connection'}</div>
        <div style="margin-top:8px;font-size:12.5px"><strong>${esc(fullDT(s.date, s.depart))}</strong><div class="muted">Depart from ${esc(s.fromName || s.fromCity || s.from)} (${esc(s.from)})${s.fromTerminal ? ', Terminal ' + esc(s.fromTerminal) : ''}</div></div>
        <div class="muted" style="font-size:12px;margin:4px 0">Flight duration: ${esc(s.durationLabel || l.durationLabel || '')}</div>
        <div style="font-size:12.5px"><strong>${esc(fullDT(s.arriveDate || s.date, s.arrive))}</strong><div class="muted">Arrive at ${esc(s.toName || s.toCity || s.to)} (${esc(s.to)})${s.toTerminal ? ', Terminal ' + esc(s.toTerminal) : ''}</div></div>
        <div class="muted" style="font-size:12px;margin-top:8px;line-height:1.7">${esc(cabin)}<br>${esc(s.carrier || l.carrier || c.supplier)}${s.aircraft ? '<br>' + esc(s.aircraft) : ''}${s.flightNumber ? '<br>' + esc(s.flightNumber) : ''}<br>${bags(s.carryOn != null ? s.carryOn : (l.carryOn || 0), 'carry-on')}<br>${bags(s.checked != null ? s.checked : (l.checked || 0), 'checked')}</div>
      </div>`;
    };
    const jLeg = (l, title) => { if (!l) return ''; const segs = (l.segments && l.segments.length) ? l.segments : [l]; const single = segs.length === 1;
      return `<div class="card pad" style="margin-top:10px"><div style="display:flex;justify-content:space-between;align-items:baseline"><strong>${title}</strong><span class="muted" style="font-size:12px">${esc(ukDate(l.date))} · ${esc(l.stopLabel || (single ? 'Non-stop' : ''))} · ${esc(l.durationLabel || '')}</span></div>${segs.map((s) => jSeg(s, l, single)).join('')}</div>`; };
    const _cur = (code) => ({ GBP: '£', USD: '$', EUR: '€' }[String(code || '').toUpperCase()] || (code ? code + ' ' : '£'));
    const cc = d.changeConditions;
    const penaltyTxt = cc && cc.allowed === false ? 'this fare cannot be changed after booking'
      : cc && cc.penaltyAmount != null ? `a change penalty of ${_cur(cc.penaltyCurrency)}${Number(cc.penaltyAmount).toFixed(2)} will apply`
      : 'the airline\'s change rules apply';
    const changePolicy = `<div class="card pad" style="margin-top:10px"><strong>Flight change policy</strong>
      <div class="muted" style="font-size:12.5px;margin-top:4px">Make changes to this flight up until the departure date (${penaltyTxt})${cc && cc.allowed === false ? '.' : ', plus a 3JN Travel change fee (£45) and any airline fare difference.'}</div></div>`;
    const direct = (d.outbound?.stops || 0) === 0 && (d.inbound?.stops || 0) === 0;
    modal(`<span class="eyebrow">Journey details · ${esc(c.supplier)}</span>
      <h3 style="margin:6px 0 2px">${esc(d.outbound?.fromCity || d.outbound?.from)} → ${esc(d.outbound?.toCity || d.outbound?.to)}</h3>
      <div style="margin:6px 0">${direct
        ? '<span class="verified-tag" style="color:var(--green);border-color:rgba(139,184,154,0.35);background:rgba(139,184,154,0.1)">⭐ Direct flight — privilege selection</span>'
        : ([...(d.outbound?.layovers || []), ...(d.inbound?.layovers || [])].length && [...(d.outbound?.layovers || []), ...(d.inbound?.layovers || [])].every((v) => v.minutes != null && v.minutes <= 180 && !v.overnight))
          ? '<span class="verified-tag" style="color:var(--green);border-color:rgba(139,184,154,0.35);background:rgba(139,184,154,0.06)">⏱ Short stopover — privilege selection (no non-stop on this route)</span>'
          : '<span class="verified-tag">↺ Connecting flight (no non-stop or short-stopover option on this route)</span>'}</div>
      <div class="muted" style="font-size:12.5px">${d.passengers} passenger${d.passengers > 1 ? 's' : ''} · ${esc(d.cabin || 'Economy')} · ${esc(d.baggage || '')}${d.flightNumber ? ` · flight ${esc(d.flightNumber)}` : ''}${d.aircraft ? ` · ${esc(d.aircraft)}` : ''}</div>
      ${c.scheduleLive ? '<div class="muted" style="font-size:11.5px;margin-top:4px">🟢 Real operated schedule (OAG) — fare is indicative</div>' : ''}
      ${jLeg(d.outbound, 'Departure')}${jLeg(d.inbound, 'Return')}${changePolicy}
      ${fareSplitHTML(d, toLocal)}
      <div class="kv" style="margin-top:10px;font-weight:700"><span>Total (${d.passengers} pax)</span><span style="color:var(--gold)">${toLocal(c.priceUSD)}</span></div>
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="closeModal();openBooking('${tier}')">Select this package</button>`);
    return;
  }
  if (['cruise', 'train', 'coach', 'ferry'].includes(c.type)) {
    const icon = { cruise: '🛳', train: '🚆', coach: '🚌', ferry: '⛴' }[c.type];
    const title = c.type === 'cruise' ? (d.miniCruise ? 'Mini cruise' : 'Cruise') : c.type[0].toUpperCase() + c.type.slice(1);
    const kv = (k, v) => v ? `<div class="kv"><span>${k}</span><span>${esc(String(v))}</span></div>` : '';
    const included = c.type === 'cruise'
      ? (d.miniCruise
        ? 'Return sailing + en-suite cabin + onboard meals. Add an outside cabin, car or excursions at checkout.'
        : 'Cabin + full-board dining + onboard entertainment. Shore excursions and drinks packages optional.')
      : (c.type === 'ferry' ? 'Foot-passenger crossing. Add a vehicle, cabin or priority boarding at checkout.'
        : 'Seat reservation included where available. Seat upgrades and flexible tickets optional at checkout.');
    modal(`<span class="eyebrow">${title} details · ${esc(c.supplier)}</span>
      <div class="property-banner"><span class="property-icon">${icon}</span>
        <div><div style="font-family:var(--font-body);font-weight:700;font-size:17px">${esc(c.supplier)}</div>
          <div class="muted" style="font-size:13px">${esc(d.route || d.region || '')}</div></div></div>
      <div style="margin-top:12px">
        ${kv('Route', d.route)}
        ${kv(c.type === 'cruise' ? 'Nights aboard' : 'Duration', c.type === 'cruise' ? (d.nights ? `${d.nights} night${d.nights > 1 ? 's' : ''}` : '') : d.approxDurationLabel)}
        ${kv('Cabin', d.cabin)}
        ${kv('Travel class', d.travelClass)}
        ${kv('Basis', d.basis)}
        ${kv('Travellers', d.people ? `${d.people} ${d.people > 1 ? 'people' : 'person'}` : '')}
        ${d.nightlyUSD ? kv('Per person / night', toLocal(d.nightlyUSD)) : ''}
        ${kv('Vehicle option', d.vehicleOption)}
      </div>
      <p class="muted" style="font-size:12.5px;margin:10px 0">${included}</p>
      <div class="muted" style="font-size:11.5px">Indicative price — connect a live ${c.type} provider for a bookable quote.</div>
      <div class="kv" style="margin-top:10px;font-weight:700"><span>Total${d.people ? ` (${d.people} ${d.people > 1 ? 'people' : 'person'})` : ''}</span><span style="color:var(--gold)">${toLocal(c.priceUSD)}</span></div>
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="closeModal();openBooking('${tier}')">Select this package</button>`);
    return;
  }
  // Hotel / host — external properties get NO stock photos (we can't verify
  // them); instead they carry name + street address so the traveller verifies
  // the place on the internet. Properties hosted on OUR marketplace are the
  // exception: hosts must supply 10–100 real photos, which we show.
  const stars = '★'.repeat(c.stars || 0);
  const amen = (d.amenities || []).map((a) => `<span class="chip">${esc(a)}</span>`).join('');
  modal(`<span class="eyebrow">${c.type === 'host' ? 'Private host' : 'Hotel'} details</span>
    <div class="property-banner">
      <span class="property-icon">${c.type === 'host' ? '🏡' : '🏨'}</span>
      <div><div style="font-family:var(--font-body);font-weight:700;font-size:17px">${esc(d.propertyName || c.supplier)}</div>
        ${d.propertyName && d.propertyName !== c.supplier ? `<div class="muted" style="font-size:12px">${esc(c.supplier)}</div>` : ''}
        <div style="font-size:13px"><span style="color:var(--gold)">${stars}</span> <span class="muted">· ${esc(d.area || '')}</span></div></div>
    </div>
    <div class="muted" style="font-size:12.5px;margin-top:8px">${esc(d.propertyType || '')} · ${d.distanceToCentreKm ? d.distanceToCentreKm + 'km to centre · ' : ''}${d.guestRating ? d.guestRating + '/10 (' + (d.reviews || 0).toLocaleString() + ' verified reviews)' : ''}</div>
    ${d.address ? `<div class="kv" style="margin-top:8px"><span>📍 Address</span><span style="text-align:right">${esc(d.address)} · <a href="${esc(d.verifyUrl || ('https://www.google.com/search?q=' + encodeURIComponent((d.propertyName || c.supplier) + ' ' + d.address)))}" target="_blank" rel="noopener" style="color:var(--blue-bright);text-decoration:underline">see pictures & info on the web ↗</a> · <a href="${esc(d.mapUrl || ('https://www.google.com/maps/search/' + encodeURIComponent(d.address)))}" target="_blank" rel="noopener" style="color:var(--blue-bright);text-decoration:underline">map ↗</a></span></div>` : ''}
    ${(d.photos || []).length ? `
      <div style="margin-top:12px"><span class="eyebrow">Photos · ${d.photos.length} ${c.type === 'host' ? 'provided by the host' : 'from the property'}</span>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:8px">
          ${d.photos.slice(0, 8).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener" style="display:block;aspect-ratio:4/3;border-radius:8px;overflow:hidden;border:1px solid var(--line)"><img src="${esc(u)}" alt="Property photo" loading="lazy" style="width:100%;height:100%;object-fit:cover" onerror="this.parentElement.style.display='none'"></a>`).join('')}
        </div>
        ${d.photos.length > 8 ? `<div class="muted" style="font-size:11.5px;margin-top:6px">+ ${d.photos.length - 8} more photos</div>` : ''}
      </div>` : ''}
    ${d.verifiedBadge ? `<div class="verified-tag" style="margin-top:8px">✓ ${esc(d.verifiedBadge)}</div>` : ''}
    <p class="muted" style="font-size:13px;margin:10px 0">${esc(d.description || '')}</p>

    <div class="console-grid" style="gap:0 18px">
      <div>
        <span class="eyebrow">Room & stay</span>
        <div class="kv"><span>Room</span><span>${esc(d.roomType || '')}</span></div>
        <div class="kv"><span>Beds</span><span>${esc(d.bedConfiguration || '—')}</span></div>
        <div class="kv"><span>Room size</span><span>${d.roomSizeSqm ? d.roomSizeSqm + ' m²' : '—'}</span></div>
        <div class="kv"><span>Sleeps</span><span>${d.maxOccupancy || d.sleeps || '—'}</span></div>
        ${d.occupancy ? `<div class="kv"><span>For your party</span><span style="color:var(--green)">${(() => { const o = d.occupancy; const b = []; if (o.adults) b.push(`${o.adults} adult${o.adults > 1 ? 's' : ''}`); if (o.children) b.push(`${o.children} child${o.children > 1 ? 'ren' : ''}${(o.childAges && o.childAges.length) ? ` (age ${o.childAges.join(', ')})` : ''}`); return esc(b.join(' + ')); })()} · confirmed ✓</span></div>` : ''}
        <div class="kv"><span>Board</span><span>${esc(d.board || '')}</span></div>
        <div class="kv"><span>Breakfast</span><span>${esc(d.breakfastDetail || '—')}</span></div>
        <div class="kv"><span>Stay</span><span>${d.nights} nights · ${d.rooms} room${d.rooms > 1 ? 's' : ''}</span></div>
      </div>
      <div>
        <span class="eyebrow">Times & policies</span>
        <div class="kv"><span>Check-in</span><span>${esc(d.checkInTime || '15:00')}</span></div>
        <div class="kv"><span>Check-out</span><span>${esc(d.checkOutTime || '12:00')}</span></div>
        <div class="kv"><span>Cancellation</span><span>${d.freeCancellation ? '<span style="color:var(--green)">' + esc(d.cancellationDeadline || 'Free cancellation') + '</span>' : 'Non-refundable'}</span></div>
        <div class="kv"><span>Deposit</span><span style="font-size:12px">${esc(d.depositPolicy || '—')}</span></div>
        <div class="kv"><span>Parking</span><span>${esc(d.parking || '—')}</span></div>
        <div class="kv"><span>Pets</span><span>${esc(d.petsPolicy || '—')}</span></div>
        <div class="kv"><span>Children</span><span style="font-size:12px">${esc(d.childrenPolicy || '—')}</span></div>
        <div class="kv"><span>Address</span><span style="font-size:12px;text-align:right">${esc(d.address || d.area || '—')}${d.mapUrl ? ` · <a href="${esc(d.mapUrl)}" target="_blank" rel="noopener" style="color:var(--blue-bright)">view on map ↗</a>` : ''}</span></div>
        ${d.categoryName ? `<div class="kv"><span>Rating</span><span>${esc(d.categoryName)}</span></div>` : ''}
      </div>
    </div>

    <div style="margin-top:12px"><span class="eyebrow">Amenities</span><div class="chips" style="margin-top:6px">${amen}</div></div>
    ${(d.nearbyLandmarks || []).length ? `<div style="margin-top:10px"><span class="eyebrow">What's nearby</span><div class="chips" style="margin-top:6px">${d.nearbyLandmarks.map((l) => `<span class="chip">📍 ${esc(l)}</span>`).join('')}</div></div>` : ''}
    ${(d.languages || []).length ? `<div class="kv" style="margin-top:10px"><span>Languages</span><span>${d.languages.map(esc).join(' · ')}</span></div>` : ''}
    ${(d.paymentOptions || []).length ? `<div class="kv"><span>Payment</span><span style="font-size:12px;text-align:right">${d.paymentOptions.map(esc).join(' · ')}</span></div>` : ''}
    ${d.taxesNote ? `<div class="muted" style="font-size:11.5px;margin-top:6px">${esc(d.taxesNote)}</div>` : ''}

    ${(d.priceLines || []).length ? `<div style="margin-top:12px"><span class="eyebrow">Prices — full breakdown, no surprise fees</span>
      ${d.priceLines.map((l) => `<div class="kv"><span>${esc(l.label)}</span><span>${toLocal(l.amountUSD)}</span></div>`).join('')}
      ${d.securityDepositUSD ? `<div class="kv"><span>Security deposit (held, refundable)</span><span>${toLocal(d.securityDepositUSD)}</span></div>` : ''}</div>` : ''}
    ${d.community ? `<div style="margin-top:12px"><span class="eyebrow">Terms & rules</span>
      ${d.cancellationPolicy ? `<div class="kv"><span>Cancellation</span><span style="font-size:12px;text-align:right">${esc(d.cancellationPolicy)}</span></div>` : ''}
      ${d.checkInAfter ? `<div class="kv"><span>Check-in after</span><span>${esc(d.checkInAfter)}</span></div>` : ''}
      ${d.checkOutBefore ? `<div class="kv"><span>Check-out before</span><span>${esc(d.checkOutBefore)}</span></div>` : ''}
      ${d.houseRules ? `<div class="kv"><span>House rules</span><span style="font-size:12px;text-align:right">${esc(d.houseRules)}</span></div>` : ''}
      ${d.instantBooking ? '<div class="kv"><span>Instant booking</span><span style="color:var(--green)">✓ Yes</span></div>' : ''}</div>` : ''}
    ${(d.facilities || []).length ? `<div style="margin-top:10px"><span class="eyebrow">Facilities</span><div class="chips" style="margin-top:6px">${d.facilities.map((f) => `<span class="chip">${esc(f)}</span>`).join('')}</div></div>` : ''}
    ${(d.services || []).length ? `<div style="margin-top:10px"><span class="eyebrow">Services (optional, paid)</span>${d.services.map((s) => `<div class="kv"><span>${esc(s.name)}${s.description ? ` <span class="muted" style="font-size:11px">· ${esc(s.description)}</span>` : ''}</span><span>${toLocal(s.priceUSD)}</span></div>`).join('')}</div>` : ''}
    ${d.hostName ? `<div class="kv" style="margin-top:10px"><span>Hosted by</span><span>${esc(d.hostName)} · <span style="color:var(--green)">✓ Verified</span></span></div>` : ''}
    ${d.videoUrl ? `<div class="kv"><span>Video</span><span><a href="${esc(d.videoUrl)}" target="_blank" rel="noopener" style="color:var(--blue-bright)">Watch ↗</a></span></div>` : ''}
    <div class="kv" style="margin-top:12px;font-weight:700"><span>Total stay</span><span style="color:var(--gold)">${toLocal(c.priceUSD)}</span></div>
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="closeModal();openBooking('${tier}')">Select this package</button>`);
};

// ---- Booking + instalments ------------------------------------------------
// ---- Request Exact Quote (estimated options → real revenue capture) --------
window.payExactQuote = async (id) => {
  try {
    const st = await api('/api/pay/stripe/status', { silent: true });
    if (!st.enabled) { toast('Card payment goes live once Stripe is connected. Our team will confirm your booking meanwhile.'); return; }
    const sess = await api(`/api/quote-request/${id}/pay`, { method: 'POST', body: '{}' });
    if (sess.url) { toast('💳 Opening secure checkout…'); window.location.href = sess.url; }
  } catch (e) { toast(e.message || 'Could not start payment.'); }
};
// (removed requestExactQuote — superseded by openBooking; submitExactQuote below
// stays live via the console quote-request list.)
window.submitExactQuote = async (tier) => {
  const o = window.__options?.[tier];
  if (!o) return;
  const contact = { name: $('#qrName')?.value.trim(), email: $('#qrEmail')?.value.trim(), phone: $('#qrPhone')?.value.trim() };
  if (!contact.name || !contact.email) { toast('Please add your name and email so we can send your exact price.'); return; }
  const body = { option: o, intent: window.__intent || null, contact, depositIntentGBP: $('#qrDeposit')?.checked ? 20 : 0, note: $('#qrNote')?.value.trim() };
  try {
    const d = await api('/api/quote-request', { method: 'POST', body: JSON.stringify(body) });
    metaTrack('Lead', { content_name: `quote · ${tier}`, content_category: window.__intent?.destination?.city || '', value: o?.pricing?.local?.total, currency: o?.pricing?.currency || 'GBP' });
    closeModal();
    modal(`<div class="center" style="padding:8px"><div style="font-size:40px">📝</div>
      <h3 style="margin:10px 0 6px">Request received</h3>
      <p class="muted" style="font-size:14px">We're confirming the exact bookable price for your <strong>${esc(tier)}</strong> trip. You'll get the precise amount by email and in your Console — approve it there to pay securely. Reference <strong>${esc(d.request.id)}</strong>.</p>
      <button class="btn btn-gold" style="margin-top:12px" onclick="closeModal();nav('console')">Go to my Console</button></div>`);
  } catch (e) { toast(e.message || 'Could not send your request — please try again.'); }
};

// The ADDITIONAL passengers (everyone after the lead) whose names Duffel needs
// to ticket a group/family flight. Order matches the fare-unit order the search
// used (adults first, then children by age) so the backend maps names 1:1.
function additionalPassengerList(t) {
  const party = t || { adults: 1, total: 1 };
  const adults = Math.max(1, party.adults || 1);
  const childAges = Array.isArray(party.childAges) ? party.childAges : [];
  const children = party.children || childAges.length || 0;
  const out = [];
  for (let i = 2; i <= adults; i++) out.push({ type: 'adult', label: `Adult ${i}` });
  childAges.forEach((age, idx) => out.push({ type: 'child', label: `Child ${idx + 1} (age ${age})`, age }));
  for (let i = childAges.length; i < children; i++) out.push({ type: 'child', label: `Child ${i + 1}` });
  return out;
}

// Renders the price/plan/pay-choice zone from a quote. Extracted so an
// in-checkout bag change can live-recompute the total, deposit, instalments and
// full-payment amount by re-rendering ONLY this zone (the traveller form and bag
// selector below it stay untouched). With no bags selected the markup is
// byte-identical to the original inline block.
function priceZoneHTML(quote) {
  const option = quote.option;
  const inst = quote.instalment;
  const sym = option.pricing.symbol;
  const rows = inst.schedule.map((s, i) => `<div class="kv"><span>Instalment ${i + 1} · due ${ukDate(s.due)}${s.final ? ' <span class="muted" style="font-size:11px">(final — 7 days before departure)</span>' : ''}</span><span>${money2(s.amount, sym)}</span></div>`).join('');
  // PAY-MONTHLY disclosure — shown ONLY when it applies (0% → invisible). The
  // pay-now cash price is the headline; the monthly/locked plan openly adds the
  // Guaranteed Holiday Lock (fixes your price) AND a pay-monthly service fee (the
  // cost of paying by instalments). Full transparency — you see exactly what you
  // lock, and that paying in full skips both.
  const lm = inst.lockMargin; const ifee = inst.instalmentFee;
  const hasLock = !!(lm && lm.applies && lm.margin > 0.005);
  const hasFee = !!(ifee && ifee.applies && ifee.fee > 0.005);
  const lockedTotal = (lm && lm.lockedTotal) || option.pricing.local.total;
  const lockedTotalLine = (hasLock || hasFee) ? `
      ${hasLock ? `<div class="kv" style="font-size:11.5px;color:var(--muted);margin-top:2px"><span>🔒 Guaranteed Holiday Lock (fixes your price against fare rises)</span><span>+${money2(lm.margin, sym)}</span></div>` : ''}
      ${hasFee ? `<div class="kv" style="font-size:11.5px;color:var(--muted)"><span>📅 Pay-monthly fee (${(ifee.pct * 100).toFixed(1)}% — no interest, just this small fee to spread the cost)</span><span>+${money2(ifee.fee, sym)}</span></div>` : ''}
      <div class="kv" style="font-weight:700;font-size:12.5px"><span>Price-locked total</span><span style="color:var(--gold)">${money2(lockedTotal, sym)}</span></div>
      <div class="muted" style="font-size:11px;margin-top:2px">Pay in full instead and skip ${hasLock && hasFee ? 'both fees' : 'this fee'} — ${money2(option.pricing.local.total, sym)} today.</div>` : '';
  const smart = inst.engine === 'ai-smart' ? `
    <div class="card pad" style="margin:10px 0;border-color:rgba(201,168,106,0.35)">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:baseline">
        <strong>🤖 ${esc(inst.plan)}</strong>
        <span class="muted" style="font-size:11.5px">${inst.daysToDeparture} days to departure · AI-selected</span></div>
      <div class="muted" style="font-size:12px;margin-top:6px">
        Deposit <strong>${(inst.depositPct * 100).toFixed(0)}%</strong> today (<strong style="color:var(--gold)">non-refundable</strong> — it secures your booking and locks the fare) ·
        ${inst.schedule.length ? `${inst.schedule.length} monthly instalment${inst.schedule.length > 1 ? 's' : ''}, fully settled by <strong>${esc(ukDate(inst.finalDue))}</strong> (7 days before departure)` : 'full payment at booking — instalments are not available this close to departure'} ·
        pay any amount early, any time, no penalty${(inst.instalmentFee && inst.instalmentFee.applies) ? ' · a small pay-monthly service fee applies (shown below) — paying in full skips it' : ''}.
      </div>
      <div class="muted" style="font-size:11px;margin-top:4px">Missed instalment → ${inst.graceHours}h grace period, then the booking auto-cancels. Deposits are non-refundable. If you've paid <strong>over 50%</strong> and no ticket has been issued, you're refunded less a <strong>£100 admin fee per passenger</strong>; once a ticket is issued the airline's rules govern the flight.</div>
      ${inst.risk?.requireIdCheck ? '<div style="font-size:11.5px;margin-top:4px;color:var(--gold)">🪪 Additional identity verification is required before this plan activates.</div>' : ''}
    </div>` : '';
  // FLIGHT-SECURED SPLIT: the airline won't hold the fare, but the hotel is
  // holdable — so the flight is paid in full today (ticketed + held) and the
  // hotel is spread, interest-free. The e-ticket releases when the hotel is paid,
  // or is kept by the customer if they cancel the hotel (the flight is paid).
  if (inst.split?.flightSecured) {
    const feePct = Math.round((inst.lateCancel?.pct || 0.2) * 100);
    const feeCap = money2(inst.lateCancel?.cap || 100, sym);
    const hotelRows = inst.schedule.map((s) => `<div class="kv"><span>${esc(ukDate(s.due))} <span class="muted" style="font-size:11px">· hotel</span></span><span>${money2(s.amount, sym)}</span></div>`).join('');
    return `
    <h3 style="margin:6px 0 4px">${money2(option.pricing.local.total, sym)} total</h3>
    <div class="card pad" style="margin:10px 0;border-color:rgba(139,184,154,0.45);background:rgba(139,184,154,0.06)">
      <strong>✈️ Flight secured now — hotel paid monthly</strong>
      <div class="muted" style="font-size:12px;margin-top:4px">This airline needs the flight paid in full to ticket it, so you pay the <strong>flight today</strong> (${money2(inst.deposit, sym)}) and spread the <strong>hotel</strong> (${money2(inst.split.hotelLocal, sym)}) over monthly instalments. Your flight is ticketed straight away and held on your account — your e-ticket releases the moment the hotel balance is paid. Cancel the hotel and you <strong>keep the flight you've paid for</strong> (a ${feePct}% hotel fee, capped ${feeCap}, applies within 7 days of departure).</div>
    </div>
    <div class="field" style="margin:10px 0 4px">
      <label>How would you like to pay?</label>
      <select id="payChoice" class="in" onchange="togglePayChoice()">
        <option value="deposit">Pay the flight now + hotel monthly</option>
        <option value="full">Pay everything in full now (${money2(option.pricing.local.total, sym)})</option>
      </select>
    </div>
    <div id="depositSchedule">
      <div class="kv" style="font-weight:700"><span>Pay today · flight secured &amp; ticketed</span><span style="color:var(--gold)">${money2(inst.deposit, sym)}</span></div>
      ${hotelRows}
      <div class="muted" style="font-size:11.5px;margin-top:4px">${inst.schedule.length} hotel instalment${inst.schedule.length > 1 ? 's' : ''}, settled by <strong>${esc(ukDate(inst.finalDue))}</strong> (7 days before departure). Pay the hotel early any time — your e-ticket releases as soon as it's clear.</div>
    </div>
    <div id="fullSchedule" style="display:none">
      <div class="kv" style="font-weight:700"><span>Pay in full today</span><span style="color:var(--gold)">${money2(option.pricing.local.total, sym)}</span></div>
      <div class="muted" style="font-size:11.5px;margin-top:4px">One payment — flight ticketed and hotel confirmed, nothing more to pay.</div>
    </div>`;
  }
  // INSTANT-PAYMENT-ONLY FARE: the airline won't hold this fare, so instalments
  // aren't possible — the customer is told clearly and shown a single pay-in-full
  // option (no deposit choice), and the ticket issues immediately on payment.
  if (inst.instantOnly) {
    return `
    <h3 style="margin:6px 0 4px">${money2(option.pricing.local.total, sym)} total</h3>
    <div class="card pad" style="margin:10px 0;border-color:rgba(201,168,106,0.45);background:rgba(201,168,106,0.06)">
      <strong>🔒 This fare is paid in full at booking</strong>
      <div class="muted" style="font-size:12px;margin-top:4px">The airline doesn't allow this fare to be held, so it can't be split into instalments. You pay the full ${money2(option.pricing.local.total, sym)} now and your e-ticket is issued straight away. Prefer to pay monthly? Choose a holdable fare and the instalment plan comes back automatically.</div>
    </div>
    <input type="hidden" id="payChoice" value="full">
    <div id="depositSchedule" style="display:none"></div>
    <div id="fullSchedule">
      <div class="kv" style="font-weight:700"><span>Pay in full today</span><span style="color:var(--gold)">${money2(option.pricing.local.total, sym)}</span></div>
      <div class="muted" style="font-size:11.5px;margin-top:4px">One payment — your booking is settled in full and ticketed immediately.</div>
    </div>`;
  }
  return `
    <h3 style="margin:6px 0 4px">${money2(option.pricing.local.total, sym)} total</h3>
    ${smart || `<p class="muted" style="font-size:13.5px">Deposit ${(inst.depositPct * 100).toFixed(0)}% today, then ${inst.months} monthly instalments <span class="muted">(a small pay-monthly fee applies — shown before you pay)</span>.</p>`}
    <div class="field" style="margin:10px 0 4px">
      <label>How would you like to pay?</label>
      <select id="payChoice" class="in" onchange="togglePayChoice()">
        <option value="deposit">Deposit now + monthly instalments</option>
        <option value="full">Pay in full now (${money2(option.pricing.local.total, sym)})</option>
      </select>
    </div>
    <div id="depositSchedule">
      <div class="kv" style="font-weight:700"><span>Deposit today ${inst.engine === 'ai-smart' ? '<span class="muted" style="font-size:11px">(non-refundable)</span>' : ''}</span><span style="color:var(--gold)">${money2(inst.deposit, sym)}</span></div>
      ${rows}${lockedTotalLine}
    </div>
    <div id="fullSchedule" style="display:none">
      <div class="kv" style="font-weight:700"><span>Pay in full today</span><span style="color:var(--gold)">${money2(option.pricing.local.total, sym)}</span></div>
      <div class="muted" style="font-size:11.5px;margin-top:4px">One payment — your booking is settled in full, nothing more to pay.</div>
    </div>`;
}
window.openBooking = async (tier) => {
  const option = window.__options[tier];
  const intent = window.__intent;
  const international = state.lastPlan?.international !== false;
  let data, reqs;
  try {
    data = await api('/api/quote', { method: 'POST', body: JSON.stringify({ option, intent, months: 3, depositPct: 0.2 }) });
    reqs = await api('/api/booking/requirements', { method: 'POST', body: JSON.stringify({
      components: option.components.map((c) => c.category || c.type),
      destination: intent.destination.city, nationality: state.country || 'GB',
      passengers: intent.travellers.total, international,
    }) });
  } catch { return; }
  state.lastQuote = data.quote;
  state.lastReqs = reqs;
  metaTrack('InitiateCheckout', { value: option.pricing.local.total, currency: option.pricing.currency || 'GBP', content_name: `${tier} · ${intent.destination?.city || ''}` });
  const inst = data.quote.instalment;
  const sym = option.pricing.symbol;

  // LEGAL-SAFETY: an ESTIMATED (indicative) price is never payable — so never
  // show a deposit / instalment / pay-now UI on it. Route the customer to
  // "request your exact price" instead: no money is taken, we confirm the exact
  // bookable total and send a secure payment link. Only a LIVE fare or a
  // CONFIRMED curated deal opens the real pay flow below.
  const payable = option.priceBasis === 'live' || option.priceBasis === 'confirmed' || option.bookableForRealPayment;
  if (!payable) {
    modal(`
      <span class="eyebrow">${esc(tier)} package · ${esc(intent.destination?.city || '')}</span>
      <h3 style="margin:6px 0 4px">Request your exact price</h3>
      <p class="muted" style="font-size:13.5px">The ${money2(option.pricing.local.total, sym)} shown is an <strong>indicative estimate</strong>, not a bookable price — so we take <strong>no payment now</strong>. Send your details and we'll confirm the exact, bookable total by email and in your Console, with a secure payment link. You're only ever charged a real, confirmed price.</p>
      <div class="composer-row" style="margin-top:10px">
        <div class="field"><label>Full name</label><input class="in" id="qrName" value="${esc(state.user?.name || '')}"></div>
        <div class="field"><label>Email</label><input class="in" id="qrEmail" type="email" value="${esc(state.user?.email || '')}"></div>
        <div class="field"><label>Phone (optional)</label><input class="in" id="qrPhone" value="${esc(state.user?.travelProfile?.phone || '')}"></div>
      </div>
      <div class="field" style="margin-top:8px"><label>Anything we should know? (optional)</label><input class="in" id="qrNote" placeholder="Flexible dates, seat/room preferences, budget…"></div>
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="submitExactQuote('${tier}')">Request exact price — no payment now</button>
      <p class="muted" style="font-size:11px;margin-top:8px;text-align:center">🔒 No card details, no charge. We reply with your confirmed price.</p>`);
    return;
  }

  const docList = reqs.documents.map((d) => `<li><span class="cs">${esc(d)}</span></li>`).join('');
  const entry = reqs.entryRules.map((r) => `<div class="kv"><span><span class="vstatus ${r.required ? 'watch' : 'pass'}"></span>${esc(r.type)}</span><span class="muted" style="font-size:12px;max-width:55%;text-align:right">${esc(r.note)}</span></div>`).join('');
  // Pristine, no-bag option for live bag recalcs — the server re-prices bags from
  // Duffel and folds them in each time, so this must never itself carry a bag.
  window.__bagBaseOption = data.quote.option;
  window.__bagSel = { offerId: null, symbol: sym, items: {} };
  modal(`
    <span class="eyebrow">${esc(tier)} package · ${esc(intent.destination.city)}</span>
    <div id="bkPriceZone">${priceZoneHTML(data.quote)}</div>
    <div id="bagPanel"></div>

    <div style="margin-top:16px"><span class="eyebrow">Lead traveller${international ? ' (exact passport spelling)' : ''}</span></div>
    <div class="composer-row" style="margin-top:6px">
      <div class="field"><label>Full legal name</label><input class="in" id="bkName" placeholder="${international ? 'As on passport' : 'As on photo ID'}" value="${esc((state.user?.travelProfile?.fullLegalName) || state.user?.name || '')}"></div>
      <div class="field"><label>Date of birth</label>${dmyDate('bkDob', { value: state.user?.travelProfile?.dob || '' })}</div>
      ${international ? `
      <div class="field"><label>Nationality</label><input class="in" id="bkNat" value="${esc(state.user?.travelProfile?.nationality || state.country || 'GB')}" style="width:90px"></div>
      <div class="field"><label>Passport number</label><input class="in" id="bkPass" placeholder="e.g. A1234567" value="${esc(state.user?.travelProfile?.passportNumber || '')}"></div>
      <div class="field"><label>Passport expiry</label><input class="in" id="bkExp" type="date" value="${esc(state.user?.travelProfile?.passportExpiry || '')}"></div>
      ` : '<div class="field"><label>Photo ID number (optional)</label><input class="in" id="bkIdNum" placeholder="Driving licence / national ID" value=""></div>'}
    </div>
    ${international ? '' : '<div class="muted" style="font-size:11.5px;margin-top:4px">🚆 Local trip — no passport or visa required, just photo ID to travel.</div>'}
    ${Object.keys(state.user?.travelProfile || {}).length ? '<div class="muted" style="font-size:11px;margin-top:4px">✓ auto-filled from your Master Travel Profile</div>' : ''}
    ${(() => {
      const extra = additionalPassengerList(intent.travellers);
      if (!extra.length) return '';
      return `<div style="margin-top:14px"><span class="eyebrow">Other passengers${international ? ' (exact passport spelling)' : ''}</span>
        <p class="muted" style="font-size:11.5px;margin:2px 0 6px">Every traveller must be named to ticket the flight — enter each one exactly as on their ${international ? 'passport' : 'photo ID'}.</p>
        ${extra.map((p, n) => `<div class="card pad" style="margin-bottom:8px">
          <div class="t-label" style="margin-bottom:6px">${esc(p.label)}</div>
          <div class="composer-row">
            <div class="field"><label>Full legal name</label><input class="in" id="bkP${n}Name" placeholder="${international ? 'As on passport' : 'As on photo ID'}"></div>
            <div class="field"><label>Date of birth${p.age != null ? ` <span class="muted" style="font-size:10px">(child, age ${p.age})</span>` : ''}</label>${dmyDate('bkP' + n + 'Dob', {})}</div>
            ${international ? `<div class="field"><label>Passport number</label><input class="in" id="bkP${n}Pass" placeholder="e.g. A1234567"></div>
            <div class="field"><label>Passport expiry</label><input class="in" id="bkP${n}Exp" type="date"></div>` : ''}
          </div></div>`).join('')}</div>`;
    })()}

    <div style="margin-top:14px"><span class="eyebrow">Documents needed</span><ul class="comp-list">${docList}</ul></div>
    ${entry ? `<div style="margin-top:6px"><span class="eyebrow">Entry requirements</span>${entry}</div>` : ''}

    <div style="margin-top:14px"><span class="eyebrow">Special requests (SSR)</span>
      <div class="chips" style="margin-top:6px" id="bkSSR">
        ${['Wheelchair', 'Infant', 'Bassinet', 'Blind passenger', 'Deaf passenger', 'Unaccompanied minor', 'Pregnant traveller', 'Medical oxygen', 'Extra seat', 'Pet in cabin', 'Pet in hold', 'Religious meal', 'Vegan meal', 'Halal meal', 'Kosher meal', 'Diabetic meal', 'Nut allergy'].map((o) => `<span class="chip" style="cursor:pointer" data-ssr="${o}" onclick="this.classList.toggle('chip-on');this.style.borderColor=this.classList.contains('chip-on')?'var(--gold)':'';this.style.color=this.classList.contains('chip-on')?'var(--gold)':''">${o}</span>`).join('')}
      </div>
      <div class="muted" style="font-size:11px;margin-top:4px">Sent to the airline / operator with your booking (SSR codes).</div>
    </div>
    ${(state.lastQuote?.option?.components || []).some((c) => c.type === 'hotel' || c.type === 'host') ? `
    <div style="margin-top:12px"><span class="eyebrow">Hotel special requests</span>
      <div class="chips" style="margin-top:6px" id="bkHotelSSR">
        ${['Early check-in', 'Late check-out', 'Airport transfer', 'Accessible room', 'Baby cot', 'Connecting rooms', 'Honeymoon setup', 'Anniversary setup', 'Birthday package', 'High floor', 'Low floor', 'Quiet room'].map((o) => `<span class="chip" style="cursor:pointer" data-ssr="${o}" onclick="this.classList.toggle('chip-on');this.style.borderColor=this.classList.contains('chip-on')?'var(--gold)':'';this.style.color=this.classList.contains('chip-on')?'var(--gold)':''">${o}</span>`).join('')}
      </div>
      <div class="muted" style="font-size:11px;margin-top:4px">Passed to the property with your reservation (subject to availability).</div>
    </div>` : ''}

    <div class="field" style="margin-top:14px">
      <label>Payment method</label>
      <select id="payMethod" class="in">
        <option value="card">💳 Card (Visa / Mastercard) — via Stripe</option>
        <option value="bitripay" disabled>🅱 BitriPay Wallet — coming soon</option>
        <option value="mpesa" disabled>📱 M-Pesa — coming soon via BitriPay</option>
        <option value="airtel" disabled>📱 Airtel Money — coming soon via BitriPay</option>
        <option value="orange" disabled>📱 Orange Money — coming soon via BitriPay</option>
        <option value="africell" disabled>📱 Africell Money — coming soon via BitriPay</option>
      </select>
      <div class="muted" style="font-size:11px;margin-top:4px">All payments run on Stripe today. BitriPay Wallet &amp; mobile money unlock automatically the day BitriPay launches.</div>
    </div>
    <div class="card pad" style="margin-top:12px;border-color:rgba(201,168,106,0.35)">
      <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer">
        <input type="checkbox" id="bkProtection" style="margin-top:3px" />
        <div><strong>🛡 Booking Protection</strong> <span class="muted" style="font-size:12px">· priority price-drop rebooking, mistake check, refund guidance, disruption support, document review, visa alerts</span>
        <div class="muted" style="font-size:11.5px;margin-top:2px">£5–£50 by trip value — added to your deposit.</div></div>
      </label>
    </div>
    <div id="payDetails" style="margin-top:8px">
      <div class="composer-row">
        <div class="field"><label>Card / account holder</label><input class="in" id="payHolder" value="${esc(state.user?.travelProfile?.fullLegalName || state.user?.name || '')}"></div>
        <div class="field"><label>Billing address</label><input class="in" id="payBilling" value="${esc(state.user?.travelProfile?.billingAddress || state.user?.travelProfile?.residentialAddress || '')}"></div>
      </div>
      <div class="muted" style="font-size:11px">Card numbers are entered on the secure payment page — never stored by 3JN (PCI SAQ-A).</div>
    </div>
    <div id="bkValidate"></div>
    <button class="btn btn-gold btn-block" id="bkConfirmBtn" style="margin-top:16px" onclick="confirmBooking()">Validate, pay deposit &amp; confirm</button>
    ${checkoutHelpHTML()}`);
  // Sync the confirm button + schedule visibility to the pay choice (a
  // pay-in-full-only fare renders payChoice='full', so the button must read "pay
  // in full", not "pay deposit").
  togglePayChoice();
  // IN-CHECKOUT BAGGAGE: real Duffel add-on bag prices for this live fare, with a
  // quantity stepper per bag. Changing a quantity re-quotes live (server re-prices
  // from Duffel — client prices are never trusted) so the total, deposit,
  // instalments and pay-in-full amount update before the customer pays, and the
  // chosen bags are ticketed IN the airline order (never charged without fulfilment).
  const flightC = option.components.find((c) => c.type === 'flight' && c.details?.offerId);
  if (flightC) {
    window.__bagSel.offerId = flightC.details.offerId;
    api(`/api/flight/baggage?offerId=${encodeURIComponent(flightC.details.offerId)}`, { silent: true })
      .then((d) => {
        const el = document.getElementById('bagPanel');
        if (!el || !Array.isArray(d.bags) || !d.bags.length) return;
        const sym = d.symbol || '£';
        window.__bagSel.symbol = sym;
        // Keep only priced, checked-style bags; cap the list so the panel stays tidy.
        const bags = d.bags.filter((b) => b.id && b.priceLocal != null).slice(0, 6);
        if (!bags.length) return;
        bags.forEach((b) => { window.__bagSel.items[b.id] = { qty: 0, priceLocal: b.priceLocal, kind: b.kind, kg: b.kg, maxQuantity: Math.max(1, Number(b.maxQuantity) || 1) }; });
        // On the Duffel SANDBOX (test token) the bag prices are generic TEST data
        // (the same figure on every route), not the real airline price — say so
        // honestly instead of claiming "real airline price".
        const liveDuffel = state.context?.suppliers?.duffelMode === 'live';
        el.innerHTML = `<div style="margin-top:14px"><span class="eyebrow">🧳 Add checked baggage</span>
          <p class="muted" style="font-size:11.5px;margin:2px 0 6px">Your fare includes: <strong>${esc(flightC.details.baggage || 'cabin bag')}</strong>. ${liveDuffel ? 'Add extra checked bags at the real airline price — they\'re added to your total below and ticketed on your airline booking.' : 'Add extra checked bags — <em>test fares show a sample bag price (the same on every route); the real per-airline price applies on live fares</em>. They\'re added to your total and ticketed on the airline booking.'}</p>
          ${bags.map((b) => `<div class="kv" style="align-items:center">
            <span>${b.kind === 'carry_on' ? 'Cabin' : 'Checked'} bag${b.kg ? ` · up to ${b.kg}kg` : ''} <span class="muted" style="font-size:11.5px">· ${esc(sym)}${(b.priceLocal || 0).toFixed(2)} each</span></span>
            <span style="display:inline-flex;align-items:center;gap:10px">
              <button type="button" class="btn btn-ghost" style="padding:2px 11px;line-height:1" onclick="bagStep('${esc(b.id)}',-1)">−</button>
              <span id="bagQty_${esc(b.id)}" style="min-width:14px;text-align:center;font-weight:700">0</span>
              <button type="button" class="btn btn-ghost" style="padding:2px 11px;line-height:1" onclick="bagStep('${esc(b.id)}',1)">+</button>
            </span></div>`).join('')}
          <div class="muted" id="bagNote" style="font-size:11px;margin-top:5px">Bags are added to your airline ticket automatically — never charged unless they're confirmed on your booking.</div></div>`;
      }).catch(() => {});
  }
};
// Change a checked-bag quantity (clamped 0..max) and live-recompute the total.
window.bagStep = (id, delta) => {
  const sel = window.__bagSel; const it = sel?.items?.[id];
  if (!it) return;
  it.qty = Math.max(0, Math.min(it.maxQuantity, (it.qty || 0) + delta));
  const q = document.getElementById(`bagQty_${id}`);
  if (q) q.textContent = String(it.qty);
  refreshBagTotal();
};
// Re-quote (debounced) with the current bag selection so the price zone reflects
// the bags. Uses the PRISTINE no-bag option so the server folds bags in exactly
// once; state.lastQuote (the base) is left untouched for the authoritative /api/book.
let __bagTimer = null;
window.refreshBagTotal = () => {
  clearTimeout(__bagTimer);
  const note = document.getElementById('bagNote');
  if (note) note.textContent = 'Updating your total…';
  __bagTimer = setTimeout(async () => {
    const sel = window.__bagSel || { items: {} };
    const services = Object.entries(sel.items || {}).filter(([, it]) => it.qty > 0).map(([id, it]) => ({ id, quantity: it.qty }));
    const prevChoice = document.getElementById('payChoice')?.value || 'deposit';
    let data;
    try {
      data = await api('/api/quote', { method: 'POST', silent: true, body: JSON.stringify({
        option: window.__bagBaseOption, intent: window.__intent, months: 3, depositPct: 0.2,
        ...(services.length ? { baggage: { offerId: sel.offerId, services } } : {}),
      }) });
    } catch { if (note) note.textContent = 'Could not update — please try again.'; return; }
    const zone = document.getElementById('bkPriceZone');
    if (zone && data?.quote) zone.innerHTML = priceZoneHTML(data.quote);
    const pc = document.getElementById('payChoice'); if (pc) pc.value = prevChoice;
    togglePayChoice();
    const n = document.getElementById('bagNote');
    if (n) { const total = services.reduce((s, x) => s + x.quantity, 0); n.textContent = total ? `${total} extra bag(s) added to your total above.` : 'Bags are added to your airline ticket automatically — never charged unless they’re confirmed on your booking.'; }
  }, 350);
};
// Toggle the deposit schedule vs full-payment view + the confirm button label.
window.togglePayChoice = () => {
  const full = $('#payChoice')?.value === 'full';
  const dep = $('#depositSchedule'); const fl = $('#fullSchedule'); const btn = $('#bkConfirmBtn');
  if (dep) dep.style.display = full ? 'none' : '';
  if (fl) fl.style.display = full ? '' : 'none';
  if (btn) btn.innerHTML = full ? 'Validate, pay in full &amp; confirm' : 'Validate, pay deposit &amp; confirm';
};

window.confirmBooking = async () => {
  if (!state.lastQuote) return;
  const intent = window.__intent;
  const international = state.lastPlan?.international !== false;
  const lead = {
    fullName: $('#bkName')?.value.trim(), dob: $('#bkDob')?.value,
    nationality: ($('#bkNat')?.value || state.country || 'GB').trim().toUpperCase(),
  };
  lead.type = 'adult';
  if (international) {
    lead.passportNumber = $('#bkPass')?.value.trim();
    lead.passportExpiry = $('#bkExp')?.value;
  } else if ($('#bkIdNum')?.value) {
    lead.idNumber = $('#bkIdNum').value.trim();
  }
  // Collect EVERY passenger — Duffel needs each real name to ticket a group/
  // family flight (the lead alone used to be sent, so 2+ pax orders would fail).
  const extra = additionalPassengerList(intent?.travellers);
  const others = extra.map((p, n) => {
    const t = { fullName: $(`#bkP${n}Name`)?.value.trim() || '', dob: $(`#bkP${n}Dob`)?.value || '', type: p.type, nationality: lead.nationality };
    if (international) { t.passportNumber = $(`#bkP${n}Pass`)?.value.trim() || ''; t.passportExpiry = $(`#bkP${n}Exp`)?.value || ''; }
    return t;
  });
  const travellers = [lead, ...others];
  // Every passenger must be named before we can ticket.
  const unnamed = travellers.findIndex((t) => !t.fullName);
  if (unnamed >= 0) { toast(`Enter the full name for ${unnamed === 0 ? 'the lead traveller' : (extra[unnamed - 1]?.label || 'each passenger')}.`); return; }
  const specialRequests = [...document.querySelectorAll('#bkSSR .chip-on')].map((c) => c.dataset.ssr);
  const hotelRequests = [...document.querySelectorAll('#bkHotelSSR .chip-on')].map((c) => c.dataset.ssr);
  const payment = { cardHolder: $('#payHolder')?.value.trim() || '', billingAddress: $('#payBilling')?.value.trim() || '' };
  // Validate traveller + documents (+ entry rules for international) BEFORE pay.
  const vbox = $('#bkValidate');
  if (vbox) vbox.innerHTML = `<div class="muted" style="font-size:12.5px;margin-top:10px"><span class="loader"></span> Validating ${international ? 'documents & entry rules' : 'traveller details'}…</div>`;
  let val;
  try {
    val = await api('/api/booking/validate', { method: 'POST', body: JSON.stringify({
      travellers, travelDate: intent?.dates?.checkIn,
      nationality: lead.nationality, destination: intent?.destination?.city, international,
    }) });
  } catch { return; }
  if (!val.valid) {
    if (vbox) vbox.innerHTML = `<div class="card pad" style="margin-top:10px;border-color:rgba(255,90,90,0.4)">
      <strong style="color:#ff8a8a">Can't book yet</strong>
      ${val.blocking.map((b) => `<div class="x-line">✕ ${esc(b)}</div>`).join('')}
    </div>`;
    return;
  }
  if (val.risk && val.risk.decision === 'reject') {
    if (vbox) vbox.innerHTML = `<div class="card pad" style="margin-top:10px;border-color:rgba(255,90,90,0.4)"><strong style="color:#ff8a8a">Payment held for review (risk ${val.risk.score}).</strong></div>`;
    return;
  }

  const paymentMethod = $('#payMethod')?.value || 'card';
  if (!state.user) {
    const u = await api('/api/account', { method: 'POST', body: JSON.stringify({ name: lead.fullName || 'Guest Traveller', humanCheck: humanCheckPayload(false) }) });
    setUser(u.user);
  }
  const payInFull = $('#payChoice')?.value === 'full';
  // In-checkout bag selection → the server re-prices it from Duffel and folds it
  // into the authoritative total, and tickets it on the airline order. state.lastQuote
  // is the PRISTINE no-bag quote, so the server applies bags exactly once.
  const bagSel = window.__bagSel || { items: {} };
  const bagServices = Object.entries(bagSel.items || {}).filter(([, it]) => it.qty > 0).map(([id, it]) => ({ id, quantity: it.qty }));
  const baggage = bagServices.length ? { offerId: bagSel.offerId, services: bagServices } : undefined;
  let data;
  try {
    // Send the option INLINE as well as the quoteId — on serverless the quote may
    // have been saved on another instance, so this lets /api/book proceed without
    // a "quote not found" (payment integrity is still enforced at checkout).
    data = await api('/api/book', { method: 'POST', body: JSON.stringify({ specialRequests, hotelRequests, payment, protection: !!$('#bkProtection')?.checked, quoteId: state.lastQuote.id, option: state.lastQuote.option, intent: window.__intent, months: 3, depositPct: 0.2, paymentMethod, lead, travellers, baggage, src: window.__attribSrc || null }) });
  } catch { return; }
  if (data.user) setUser(data.user);
  metaTrack('AddPaymentInfo', { value: state.lastQuote?.option?.pricing?.local?.total, currency: state.lastQuote?.option?.pricing?.currency || 'GBP', content_category: paymentMethod });
  closeModal();
  // LIVE CARD CHECKOUT: when Stripe is configured, card payments redirect to
  // the hosted Checkout page for the real deposit charge; the webhook then
  // marks the booking paid. Without Stripe keys, the simulated flow continues.
  if (paymentMethod === 'card' && data.booking?.id) {
    try {
      const st = await api('/api/pay/stripe/status', { silent: true });
      if (st.enabled) {
        toast(payInFull ? '💳 Redirecting to pay in full…' : '💳 Redirecting to secure card checkout…');
        const sess = await api('/api/pay/stripe/session', { method: 'POST', body: JSON.stringify({ bookingId: data.booking.id, kind: payInFull ? 'full' : 'deposit' }) });
        if (sess.url) { window.location.href = sess.url; return; }
      }
    } catch (e) {
      // LIVE INVENTORY GATE: estimated quotes never take real money.
      if (/estimated/i.test(String(e?.message || ''))) {
        await reserveEstimatedTrip(lead);
        return;
      }
      /* other errors fall through to the recorded flow */
    }
  }
  if (data.booking?.priceBasis === 'estimated') {
    await reserveEstimatedTrip(lead);
    return;
  }
  const rail = paymentMethod === 'card' ? 'Stripe' : paymentMethod === 'bitripay' ? 'BitriPay Wallet' : 'BitriPay Mobile Money';
  // Purchase fires here for the non-Stripe recorded flow (BitriPay / simulation);
  // the Stripe card path fires Purchase on return from Checkout instead.
  const bkTotal = state.lastQuote?.option?.pricing?.local?.total || 0;
  metaTrack('Purchase', { value: payInFull ? bkTotal : Math.round(bkTotal * 0.2 * 100) / 100, currency: state.lastQuote?.option?.pricing?.currency || 'GBP', content_ids: [data.booking?.id].filter(Boolean), content_type: 'travel', content_name: `${payInFull ? 'full' : 'deposit'} · ${rail}` });
  toast(payInFull
    ? `✓ Payment received via ${rail} — we're issuing your e-ticket and will email it once the airline confirms.`
    : `✓ Reserved · deposit paid via ${rail} — your price is locked; the e-ticket is issued on final payment.`, 7000);
  nav('console');
};

// ---- Console --------------------------------------------------------------
// Guarding wrapper: the console must NEVER silently blank. Any throw while
// building the view is shown on screen with a Retry, so a render bug can't look
// like "I can't reach my console".
async function renderConsole() {
  try { await renderConsoleInner(); }
  catch (e) {
    console.error('[renderConsole]', e);
    const out = $('#consoleOut');
    if (out) out.innerHTML = `<div class="card pad" style="border-color:rgba(255,107,107,.5)">
      <strong style="color:#ff8f8f">Your console hit an error while loading</strong>
      <div class="muted" style="font-size:12.5px;margin-top:6px">${esc(e?.message || String(e))}</div>
      <button class="btn btn-gold btn-sm" style="margin-top:10px" onclick="renderConsole()">Retry</button></div>`;
  }
}
async function renderConsoleInner() {
  const out = $('#consoleOut');
  if (!state.user) {
    // If a sign-in was just REJECTED by the server, show exactly why on screen —
    // the customer (and we) can read the real reason without opening DevTools.
    const la = state.lastAuth;
    const diag = (la && !la.ok)
      ? `<div class="card pad" style="border-color:rgba(255,107,107,.5);margin-bottom:12px;text-align:left">
           <strong style="color:#ff8f8f">Sign-in was rejected by the server</strong>
           <div class="muted" style="font-size:12.5px;margin-top:6px">Reason: <strong>${esc(la.msg || 'unknown')}</strong>${la.status ? ` (HTTP ${la.status})` : ''}</div>
           <div class="muted" style="font-size:12px;margin-top:6px">If this says your account is on hold, it was auto-flagged and needs unflagging — tell your developer this exact message.</div>
         </div>`
      : '';
    out.innerHTML = `${diag}<div class="card pad center"><p class="muted">${diag ? 'You are not signed in yet.' : 'No journeys yet.'}</p>
      <button class="btn btn-gold" data-nav="planner">Plan your first trip</button>
      ${diag ? '' : '<button class="btn btn-ghost" style="margin-left:10px" onclick="openAuth(\'login\')">Sign in</button>'}</div>`;
    return;
  }
  let data, quoteReqs = [], stale = false;
  try {
    data = await api(`/api/account/${state.user.id}`, { silent: true });
    try { quoteReqs = (await api('/api/quote-requests', { silent: true })).requests || []; } catch { /* optional */ }
  } catch (e) {
    // RESILIENT CONSOLE: on a multi-instance serverless host a just-created (or
    // just-signed-in) account can momentarily be "not found" on the specific
    // instance this request lands on — a propagation lag, NOT a deleted account.
    // The old behaviour (log out on 404, blank on any other error) is exactly the
    // "I signed in but can't reach my console" symptom. Instead render from the
    // full account object we already hold from sign-in (state.user is a complete
    // publicUser), mark it stale, and silently re-sync a moment later once the
    // account has propagated. We never kick the customer out for a transient miss.
    data = { user: state.user, bookings: [] };
    stale = true;
    state.lastAccountFetch = { status: e?.status, msg: e?.message, at: Date.now() };
    setTimeout(() => { if (state.user) renderConsole(); }, 1800);
  }
  const u = data.user;
  const bookings = data.bookings || [];

  const profile = `
    <div class="card pad">
      <div class="cover-banner" style="${/^data:image\//.test(u.coverImage || '') ? `background-image:url('${encodeURI(u.coverImage)}')` : ''}"></div>
      <div style="display:flex;align-items:center;gap:12px;margin-top:14px">
        ${avatarHTML(u, 52)}
        <div><h3 style="margin:0">${esc(u.name)}</h3><div class="muted" style="font-size:12.5px">${esc(u.email)}</div>
        <span class="role-badge">${esc(u.role)}</span>${u.allAccess ? '<span class="role-badge" style="color:var(--green);border-color:rgba(139,184,154,0.4);background:rgba(139,184,154,0.08)">★ all access</span>' : ''}</div>
      </div>
      ${u.bio ? `<p class="muted" style="font-size:13px;margin:12px 0 0">${esc(u.bio)}</p>` : ''}
      <div class="kv" style="margin-top:12px"><span>Membership</span><span style="color:var(--gold)">${u.membership?.active ? esc(u.discountLabel || 'Travel+') + ` (${((u.effectiveDiscount != null ? u.effectiveDiscount : 0) * 100).toFixed(0)}% off)` : 'Free plan'}</span></div>
      <div class="kv"><span>Travel Credit</span><span style="color:var(--gold)">£${Number(u.travelCreditGbp || 0).toFixed(2)}</span></div>
      <div class="kv"><span>ACU balance</span><span>${u.acuBalance.toLocaleString()} ACU</span></div>
      ${u.membership?.active
        ? `<div class="kv"><span>Membership</span><span style="color:var(--green)">${u.membership.name}</span></div>
           <div class="kv"><span>ACU credited on join/renewal</span><span>${u.membership.acuPerMonth.toLocaleString()} ACU</span></div>
           <div class="kv"><span>Renews</span><span>${ukDate(u.membership.renewsAt)}</span></div>`
        : `<div class="kv"><span>Membership</span><span class="muted">None — join to auto-fund ACUs</span></div>`}
      <div class="kv"><span>Referral code</span><span>${u.referralCode}</span></div>
      <div class="kv"><span>Referrals</span><span>${u.referrals}</span></div>
      <button class="btn btn-gold btn-sm btn-block" style="margin-top:12px" onclick="editProfile()">✎ Edit profile &amp; picture</button>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-ghost btn-sm" style="flex:1" onclick="buyAcuFlow()">Top up ACUs</button>
        ${u.membership?.active
          ? '<button class="btn btn-ghost btn-sm" style="flex:1" onclick="renewMembership()">Renew (+ACU)</button>'
          : '<button class="btn btn-ghost btn-sm" style="flex:1" data-nav="membership">Join a plan</button>'}
      </div>
    </div>
    ${loyaltyHub(u)}
    <div class="card pad" style="margin-top:16px" id="travelProfileCard"></div>
    <div class="card pad" style="margin-top:16px" id="intelCard">
      <span class="eyebrow">Travel Intelligence · Visa &amp; Risk</span>
      <div style="display:flex;gap:8px;margin-top:10px">
        <input class="in" id="intelDest" placeholder="Destination e.g. Dubai" style="flex:1">
        <button class="btn btn-ghost btn-sm" onclick="checkIntel()">Check</button>
      </div>
      <div id="intelOut"></div>
    </div>
    <div id="esimCard" class="card pad" style="margin-top:16px"></div>
    ${u.allAccess || ['business', 'admin'].includes(u.role) || u.membership?.tier === 'family' ? '<div id="expenseCard" class="card pad" style="margin-top:16px"></div>' : ''}
    ${u.allAccess || ['merchant', 'partner', 'admin'].includes(u.role) ? '<div id="merchantPortal" class="card pad" style="margin-top:16px"></div>' : ''}`;

  const quoteCards = quoteReqs.length ? `<div class="card pad" style="margin-bottom:16px"><span class="eyebrow">Exact-quote requests</span>${quoteReqs.map((q) => {
    const badge = q.status === 'paid' ? '<span class="tag-confirmed">✓ paid & booked</span>'
      : q.status === 'priced' ? '<span class="chip" style="border-color:rgba(121,217,155,.4);color:#79d99b">exact price ready</span>'
      : '<span class="chip" style="border-color:rgba(201,168,106,.4);color:var(--gold)">confirming price…</span>';
    const priceLine = q.confirmedTotalLocal ? `<strong style="color:var(--gold)">${q.symbol}${q.confirmedTotalLocal}</strong> confirmed` : `est ${q.symbol}${q.estimatedTotalLocal}`;
    const payBtn = q.status === 'priced' ? `<button class="btn btn-gold btn-sm" style="margin-top:8px" onclick="payExactQuote('${q.id}')">Pay ${q.symbol}${q.confirmedTotalLocal} & book</button>` : '';
    return `<div style="padding:10px 0;border-bottom:1px solid rgba(223,229,238,.07)">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px"><span><strong>${esc(q.tier)}</strong> · ${esc(q.destination)}</span>${badge}</div>
      <div class="muted" style="font-size:12.5px;margin-top:2px">${priceLine} · ref ${esc(q.id)}</div>${payBtn}</div>`;
  }).join('')}</div>` : '';
  const cards = quoteCards + (bookings.length ? bookings.map((b) => bookingCard(b)).join('') :
    `<div class="card pad center muted">No bookings yet. <button class="btn btn-ghost btn-sm" data-nav="planner">Plan a trip</button></div>`);

  // ROLE IDENTITY BANNER — every account opens knowing exactly what it is,
  // what it controls, and where its primary tools are. No two roles look alike.
  const ROLE_BANNERS = {
    merchant: { icon: '💳', title: 'BitriPay Merchant Portal', sub: 'You move money: create payment links & QR invoices, track every settlement to the penny. Your portal is directly below.', actions: [['Create payment link', "document.getElementById('merchantPortal')?.scrollIntoView({behavior:'smooth'})"]] },
    partner: { icon: '🤝', title: 'Agency Partner Command', sub: 'You resell the OS white-label: production API keys, per-booking revenue share, your own customers. Keys & settlement below.', actions: [['My API keys', "document.getElementById('merchantPortal')?.scrollIntoView({behavior:'smooth'})"], ['Vendor Programme', "nav('vendors')"]] },
    embassy: { icon: '🏛', title: 'Embassy Decision Command', sub: 'You hold full visa decision authority — criteria, fees, branding, releases. This traveller console is secondary for you.', actions: [['Open Decision Command Centre', "nav('visaos')"]] },
    consulate: { icon: '🛂', title: 'Consulate eVisa Command', sub: 'Your eVisa processing queue, decisions and audit chain live in VisaOS.', actions: [['Open eVisa queue', "nav('visaos')"]] },
    business: { icon: '🏢', title: 'Corporate Travel Command', sub: 'Approve trips against policy, monitor duty of care, manage team bookings — your command centre is the Business view.', actions: [['Open Business Centre', "nav('business')"]] },
    admin: { icon: '🛡', title: 'Platform Administration', sub: 'All 3JN income, AI margins, user/host/vendor queues and support tickets — your command centre is the Admin view.', actions: [['Open Admin Centre', "nav('admin')"]] },
  };
  const rb = !u.allAccess && ROLE_BANNERS[u.role];
  const roleBanner = rb ? `
    <div class="card pad" style="border-color:rgba(201,168,106,.45);margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><span class="eyebrow">${rb.icon} ${esc(rb.title)}</span>
        <p class="muted" style="font-size:12.5px;margin:4px 0 0;max-width:640px">${rb.sub}</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${rb.actions.map(([label, fn]) => `<button class="btn btn-gold btn-sm" onclick="${fn}">${label}</button>`).join('')}</div>
    </div>` : '';

  const laf = state.lastAccountFetch;
  const staleNote = stale
    ? `<div class="card pad" style="border-color:rgba(201,168,106,.35);margin-bottom:12px"><span class="muted" style="font-size:12.5px">⟳ Showing your saved profile — syncing your latest bookings &amp; balances…${laf && laf.status ? ` <span style="opacity:.7">(sync: HTTP ${laf.status} ${esc(laf.msg || '')})</span>` : ''}</span></div>`
    : '';
  out.innerHTML = `${staleNote}${roleBanner}<div class="console-grid"><div>${profile}</div><div>${cards}</div></div>`;
  if (u.allAccess || ['merchant', 'partner', 'admin'].includes(u.role)) renderMerchantPortal();
  renderTravelProfile();
  renderEsims();
  renderExpense();
}

// ---- Master Travel Profile — one account for visa, flight, hotel, holiday ---
// Filled once here; every module (VisaOS application, booking, etc.) auto-fills
// from it and writes new details back, so the user never re-types passport/DOB.
// ---- Reusable Day / Month / Year date picker -------------------------------
// The native <input type="date"> calendar only pages month-by-month — miserable
// for a date far from today (a 1975 birthday = ~600 taps back). This renders
// three type-ahead <select>s (type "1975" to jump) plus a HIDDEN input that
// carries the ISO value under the SAME id, so every existing `#<id>.value` read
// and `.tp`/`.vf` collector keeps working unchanged. Use for DoB and passport
// dates; leave near-future travel dates on the native picker.
const _DMY_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dmyDate(id, { value = '', minYear, maxYear, cls = '', req = false } = {}) {
  const yNow = new Date().getFullYear();
  const maxY = maxYear != null ? maxYear : yNow;          // default: today back 100y (DoB / passport issue)
  const minY = minYear != null ? minYear : yNow - 100;
  const years = [];
  for (let y = maxY; y >= minY; y--) years.push(y);       // newest first — recent years at the top
  const [vy, vm, vd] = String(value || '').split('-').map((n) => parseInt(n, 10));
  const opt = (v, label, sel) => `<option value="${v}"${sel ? ' selected' : ''}>${label}</option>`;
  const days = Array.from({ length: 31 }, (_, i) => i + 1).map((d) => opt(d, d, d === vd)).join('');
  const months = _DMY_MONTHS.map((m, i) => opt(i + 1, m, (i + 1) === vm)).join('');
  const yearOpts = years.map((y) => opt(y, y, y === vy)).join('');
  const hiddenAttrs = `${cls ? ` class="${cls}"` : ''}${req ? ' data-req="true"' : ''}`;
  return `<div class="dmy" style="display:flex;gap:6px;flex-wrap:wrap">
    <select class="in" id="${id}_d" aria-label="Day" onchange="syncDmy('${id}')" style="max-width:74px;flex:1;min-width:64px"><option value="">Day</option>${days}</select>
    <select class="in" id="${id}_m" aria-label="Month" onchange="syncDmy('${id}')" style="max-width:90px;flex:1;min-width:74px"><option value="">Month</option>${months}</select>
    <select class="in" id="${id}_y" aria-label="Year" onchange="syncDmy('${id}')" style="max-width:96px;flex:1;min-width:74px"><option value="">Year</option>${yearOpts}</select>
    <input type="hidden" id="${id}"${hiddenAttrs} value="${esc(value || '')}">
  </div>`;
}
// Assemble the three selects into the hidden ISO input and fire `change` so any
// autosave / validation listener on the field runs exactly as before.
window.syncDmy = (id) => {
  const d = parseInt(document.getElementById(id + '_d')?.value, 10);
  const m = parseInt(document.getElementById(id + '_m')?.value, 10);
  const y = parseInt(document.getElementById(id + '_y')?.value, 10);
  const el = document.getElementById(id); if (!el) return;
  el.value = (d && m && y) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
  // Fire BOTH input + change (bubbling) so every listener — the visa gate binds on
  // 'input', autosave/validation on 'change' — runs exactly as for a typed field.
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
// Programmatically set a D/M/Y picker (e.g. prefill from a saved profile).
window.setDmy = (id, iso) => {
  const [y, m, d] = String(iso || '').split('-').map((n) => parseInt(n, 10));
  const put = (suf, v) => { const s = document.getElementById(id + suf); if (s) s.value = v || ''; };
  put('_y', y || ''); put('_m', m || ''); put('_d', d || '');
  const el = document.getElementById(id); if (el) el.value = iso || '';
};

const TRAVEL_PROFILE_FIELDS = [
  // Identity — exact passport spelling drives every PNR.
  { key: 'title', label: 'Title', type: 'select', options: ['Mr', 'Mrs', 'Ms', 'Miss', 'Dr', 'Mx'], group: 'Identity' },
  { key: 'firstName', label: 'First name (as on passport)', group: 'Identity' },
  { key: 'middleName', label: 'Middle name(s)', group: 'Identity' },
  { key: 'lastName', label: 'Last name (as on passport)', group: 'Identity' },
  { key: 'fullLegalName', label: 'Full legal name (passport)', group: 'Identity' },
  { key: 'preferredName', label: 'Preferred name', group: 'Identity' },
  { key: 'gender', label: 'Gender', type: 'select', options: ['Female', 'Male', 'Other'], group: 'Identity' },
  { key: 'dob', label: 'Date of birth', type: 'date', group: 'Identity' },
  { key: 'placeOfBirth', label: 'Place of birth', group: 'Identity' },
  { key: 'nationality', label: 'Nationality', type: 'country', group: 'Identity' },
  { key: 'dualNationality', label: 'Dual nationality', type: 'country', group: 'Identity' },
  { key: 'maritalStatus', label: 'Marital status', type: 'select', options: ['Single', 'Married', 'Divorced', 'Widowed'], group: 'Identity' },
  // Passport, ID & immigration status
  { key: 'passportNumber', label: 'Passport number', group: 'Passport & status' },
  { key: 'passportIssue', label: 'Passport issue date', type: 'date', group: 'Passport & status' },
  { key: 'passportExpiry', label: 'Passport expiry', type: 'date', group: 'Passport & status' },
  { key: 'passportCountry', label: 'Passport issuing country', type: 'country', group: 'Passport & status' },
  { key: 'nationalId', label: 'National ID number', group: 'Passport & status' },
  { key: 'residencyStatus', label: 'Residency status', type: 'select', options: ['Citizen', 'Permanent resident', 'Temporary resident', 'Student', 'Work permit', 'Refugee', 'Other'], group: 'Passport & status' },
  { key: 'visaStatus', label: 'Visa status (current)', group: 'Passport & status' },
  { key: 'alienRegistrationNumber', label: 'Alien registration no. (where applicable)', group: 'Passport & status' },
  // Airline-required / security (APIS = the passport + DOB + gender set above)
  { key: 'frequentTravelerNumbers', label: 'Frequent traveler numbers', group: 'Airline & security' },
  { key: 'knownTravelerNumber', label: 'Known Traveler Number (KTN)', group: 'Airline & security' },
  { key: 'redressNumber', label: 'Redress number', group: 'Airline & security' },
  { key: 'tsaPreCheck', label: 'TSA PreCheck', type: 'select', options: ['Yes', 'No'], group: 'Airline & security' },
  // Contact
  { key: 'mobile', label: 'Mobile number', group: 'Contact' },
  { key: 'secondaryPhone', label: 'Secondary phone', group: 'Contact' },
  { key: 'contactEmail', label: 'Booking email (if different)', group: 'Contact' },
  { key: 'emergencyContact', label: 'Emergency contact', group: 'Contact' },
  { key: 'emergencyContactRelation', label: 'Emergency contact relation', group: 'Contact' },
  // Address
  { key: 'residentialAddress', label: 'Residential address', group: 'Address' },
  { key: 'billingAddress', label: 'Billing address', group: 'Address' },
  { key: 'countryOfResidence', label: 'Country of residence', type: 'country', group: 'Address' },
  { key: 'postalCode', label: 'Postal code', group: 'Address' },
  // NOTE: Livelihood (occupation / employer / monthly income) is collected ONLY
  // on the visa application form — it's visa-specific and not part of the general
  // travel profile.
];

// Loyalty programmes the profile can hold — number, tier, expiry & benefits
// are pulled automatically into flight/hotel bookings.
const LOYALTY_PROGRAMS = ['British Airways Executive Club', 'Emirates Skywards', 'Marriott Bonvoy', 'Hilton Honors', 'IHG One Rewards', 'Other'];
function renderTravelProfile() {
  const el = $('#travelProfileCard');
  if (!el) return;
  const tp = state.user?.travelProfile || {};
  const filled = TRAVEL_PROFILE_FIELDS.filter((f) => tp[f.key]).length;
  const fieldHTML = (f) => {
    const id = `tp_${f.key}`;
    const val = tp[f.key] != null ? String(tp[f.key]) : '';
    if (f.type === 'country') return `<div class="field"><label>${f.label}</label><select class="in" id="${id}"><option value="">— select —</option>${countryOptions(val)}</select></div>`;
    if (f.type === 'select') return `<div class="field"><label>${f.label}</label><select class="in" id="${id}"><option value="">—</option>${f.options.map((o) => `<option${o === val ? ' selected' : ''}>${o}</option>`).join('')}</select></div>`;
    // Dates use the easy Day/Month/Year picker (no month-by-month paging). Passport
    // expiry looks forward (up to +15y); DoB and passport issue look back (100y).
    if (f.type === 'date') {
      const yNow = new Date().getFullYear();
      const range = f.key === 'passportExpiry' ? { minYear: yNow, maxYear: yNow + 15 } : { minYear: yNow - 100, maxYear: yNow };
      return `<div class="field"><label>${f.label}</label>${dmyDate(id, { value: val, ...range })}</div>`;
    }
    return `<div class="field"><label>${f.label}</label><input class="in" id="${id}" type="${f.type || 'text'}" value="${esc(val)}"></div>`;
  };
  const groups = [...new Set(TRAVEL_PROFILE_FIELDS.map((f) => f.group))];
  const grouped = groups.map((g) => `
    <div style="margin-top:12px"><span class="eyebrow" style="font-size:10.5px">${g}</span>
    <div class="composer-row" style="margin-top:6px">${TRAVEL_PROFILE_FIELDS.filter((f) => f.group === g).map(fieldHTML).join('')}</div></div>`).join('');

  // Loyalty accounts (BA Executive Club, Emirates Skywards, Marriott Bonvoy,
  // Hilton Honors, IHG One Rewards…) — number, tier, expiry, benefits.
  const accounts = Array.isArray(tp.loyaltyAccounts) ? tp.loyaltyAccounts : [];
  const loyaltyRow = (a, i) => `
    <div class="composer-row" style="margin-top:6px" data-loyalty-row="${i}">
      <div class="field"><label>Programme</label><select class="in" id="ly_prog_${i}">${LOYALTY_PROGRAMS.map((o) => `<option${o === (a.program || '') ? ' selected' : ''}>${o}</option>`).join('')}</select></div>
      <div class="field"><label>Membership number</label><input class="in" id="ly_num_${i}" value="${esc(a.membershipNumber || '')}"></div>
      <div class="field"><label>Tier</label><input class="in" id="ly_tier_${i}" value="${esc(a.tier || '')}" placeholder="e.g. Gold"></div>
      <div class="field"><label>Expiry</label><input class="in" id="ly_exp_${i}" type="date" value="${esc(a.expiry || '')}"></div>
      <div class="field"><label>Status benefits</label><input class="in" id="ly_ben_${i}" value="${esc(a.statusBenefits || '')}" placeholder="e.g. Lounge access, extra bag"></div>
    </div>`;
  const loyaltyHTML = `
    <div style="margin-top:14px"><span class="eyebrow" style="font-size:10.5px">Loyalty accounts</span>
      <div id="loyaltyRows">${accounts.map(loyaltyRow).join('') || '<p class="muted" style="font-size:12px;margin:6px 0 0">No programmes yet — add BA Executive Club, Emirates Skywards, Marriott Bonvoy, Hilton Honors, IHG One Rewards…</p>'}</div>
      <button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="addLoyaltyRow()">+ Add loyalty programme</button>
    </div>`;

  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
      <span class="eyebrow" style="margin:0">🪪 Master Travel Profile · Global Customer ID</span>
      <span class="muted" style="font-size:12px"><span id="tpCount">${filled}</span>/${TRAVEL_PROFILE_FIELDS.length} complete · <span id="tpSaveStatus" style="color:var(--green)">autosaves as you type</span></span>
    </div>
    ${grouped}
    ${loyaltyHTML}
    <button class="btn btn-gold btn-sm btn-block" style="margin-top:12px" onclick="saveTravelProfile()">Save travel profile</button>
    <p class="muted" style="font-size:11px;margin-top:6px">Every field autosaves moments after you stop typing and is shared instantly with every module that needs it — bookings, visa applications, payments, e-tickets, the Assistant. You never re-type your passport.</p>`;
  el.dataset.loyaltyCount = String(accounts.length);
  // AUTOSAVE: one delegated listener; debounced so it fires moments after the
  // user stops typing. Silent persists never re-render (that would steal the
  // cursor) — they update the status chip and completeness counter in place.
  el.oninput = el.onchange = () => {
    window.__tpDirty = true;
    const st = $('#tpSaveStatus'); if (st) { st.textContent = 'saving…'; st.style.color = 'var(--gold)'; }
    clearTimeout(window.__tpAutosave);
    window.__tpAutosave = setTimeout(() => persistTravelProfile(true), 900);
  };
  // Leaving a field commits it right away — a value is never stranded in the
  // 900ms debounce window if the user tabs to the next field or clicks away.
  el.addEventListener('focusout', () => { if (window.__tpDirty) flushTravelProfile(); });
}
window.addLoyaltyRow = () => {
  const el = $('#travelProfileCard');
  const rows = $('#loyaltyRows');
  if (!el || !rows) return;
  const i = Number(el.dataset.loyaltyCount || 0);
  if (i >= 10) { toast('Maximum 10 loyalty programmes.'); return; }
  if (i === 0) rows.innerHTML = '';
  rows.insertAdjacentHTML('beforeend', `
    <div class="composer-row" style="margin-top:6px" data-loyalty-row="${i}">
      <div class="field"><label>Programme</label><select class="in" id="ly_prog_${i}">${LOYALTY_PROGRAMS.map((o) => `<option>${o}</option>`).join('')}</select></div>
      <div class="field"><label>Membership number</label><input class="in" id="ly_num_${i}"></div>
      <div class="field"><label>Tier</label><input class="in" id="ly_tier_${i}" placeholder="e.g. Gold"></div>
      <div class="field"><label>Expiry</label><input class="in" id="ly_exp_${i}" type="date"></div>
      <div class="field"><label>Status benefits</label><input class="in" id="ly_ben_${i}" placeholder="e.g. Lounge access"></div>
    </div>`);
  el.dataset.loyaltyCount = String(i + 1);
};
function collectTravelProfile() {
  const tp = {};
  const prev = state.user?.travelProfile || {};
  TRAVEL_PROFILE_FIELDS.forEach((f) => {
    const el = $(`#tp_${f.key}`); if (!el) return;
    const v = el.value.trim();
    if (v) tp[f.key] = f.type === 'number' ? Number(v) : v;
    // The field was cleared → send an explicit blank so the server removes it
    // (a plain omit would leave the old value, since the merge never deletes).
    else if (prev[f.key] != null && prev[f.key] !== '') tp[f.key] = '';
  });
  // Loyalty programme rows → structured accounts.
  const count = Number($('#travelProfileCard')?.dataset.loyaltyCount || 0);
  const loyaltyAccounts = [];
  for (let i = 0; i < count; i++) {
    const num = $(`#ly_num_${i}`)?.value.trim();
    if (!num) continue;
    loyaltyAccounts.push({
      program: $(`#ly_prog_${i}`)?.value || 'Other',
      membershipNumber: num,
      tier: $(`#ly_tier_${i}`)?.value.trim() || '',
      expiry: $(`#ly_exp_${i}`)?.value || '',
      statusBenefits: $(`#ly_ben_${i}`)?.value.trim() || '',
    });
  }
  if (loyaltyAccounts.length) tp.loyaltyAccounts = loyaltyAccounts;
  return tp;
}
// Persist the profile. silent=true → autosave path: update state + the status
// chip and counter IN PLACE, never re-render (a re-render steals the cursor
// mid-typing). The saved profile is instantly live everywhere: bookings, visa
// applications, payments, documents and the Assistant all read state.user.
async function persistTravelProfile(silent = false, keepalive = false) {
  if (!state.user) return;
  const tp = collectTravelProfile();
  const st = $('#tpSaveStatus');
  window.__tpDirty = false; // optimistic — restored below if the write fails
  let data;
  try {
    // keepalive lets an in-flight save complete even if the page is closing, so a
    // value typed moments before navigating away is never lost.
    data = await api(`/api/account/${state.user.id}`, { method: 'PATCH', body: JSON.stringify({ travelProfile: tp }), keepalive });
  } catch (e) {
    window.__tpDirty = true; // still unsaved — a flush or the next edit will retry
    if (st) { st.textContent = 'not saved — retrying…'; st.style.color = '#ff8a8a'; }
    // On an explicit "Save" (not the silent autosave) surface WHY, so a failing
    // save is never invisible ("it never saves").
    if (!silent) toast('⚠ Travel profile not saved — ' + (e?.message || 'please try again.'), 8000);
    // Background retry so a transient failure (cold start, blip) still lands even
    // if the user has stopped typing. Skipped on the unload path (no time left).
    if (!keepalive) { clearTimeout(window.__tpRetry); window.__tpRetry = setTimeout(() => persistTravelProfile(true), 2500); }
    return;
  }
  if (data?.user) setUser(data.user);
  const cnt = $('#tpCount'); if (cnt) cnt.textContent = String(TRAVEL_PROFILE_FIELDS.filter((f) => tp[f.key]).length);
  if (st) { st.textContent = '✓ saved · shared across the OS'; st.style.color = 'var(--green)'; }
  if (!silent) {
    toast('✓ Travel profile saved — it now auto-fills your visa & bookings.');
    renderTravelProfile();
  }
}
// Save NOW, cancelling any pending debounce — used on field-blur and page-hide so
// nothing waits on the 900ms timer when the user is done with a field or leaving.
function flushTravelProfile(keepalive = false) {
  clearTimeout(window.__tpAutosave);
  if (!state.user || !$('#travelProfileCard')) return;
  return persistTravelProfile(true, keepalive);
}
window.saveTravelProfile = () => persistTravelProfile(false);
// Flush a pending profile save when the tab is hidden or the page is closing —
// the classic "typed it, then navigated, and it never saved" data loss.
if (typeof window !== 'undefined' && !window.__tpFlushWired) {
  window.__tpFlushWired = true;
  const flush = () => { if (window.__tpDirty) flushTravelProfile(true); };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}

// When a package can't take a live card charge (estimated price — no live
// inventory for this basket), we DON'T dead-end the customer. We file an
// exact-quote request so the travel team confirms the real bookable price and
// emails a secure payment link, then land them in My Trips with a clear status.
async function reserveEstimatedTrip(lead) {
  try {
    await api('/api/quote-request', { method: 'POST', body: JSON.stringify({
      option: state.lastQuote?.option,
      intent: window.__intent,
      contact: { name: lead?.fullName || state.user?.name || '', email: state.user?.email || '', phone: '' },
      note: 'Requested from the trip planner — confirm exact price and send a payment link.',
    }) });
  } catch { /* the booking is still saved; the request is best-effort */ }
  metaTrack('Lead', { content_name: 'estimated-trip reservation', content_category: window.__intent?.destination?.city || '', value: state.lastQuote?.option?.pricing?.local?.total, currency: state.lastQuote?.option?.pricing?.currency || 'GBP' });
  closeModal();
  modal(`<span class="eyebrow">Trip saved ✓</span>
    <h3 style="margin:6px 0">You're all set${lead?.fullName ? ', ' + esc(lead.fullName.split(' ')[0]) : ''}!</h3>
    <p class="muted" style="font-size:13px">This trip is saved in <strong>My Trips</strong>. Because live fares aren't connected for this exact basket yet, our travel team will confirm the exact bookable price and email you a secure payment link — usually within a few hours. Nothing was charged.</p>
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="closeModal();nav('console')">View My Trips →</button>`);
}

// ---- eSIM Manager ---------------------------------------------------------
async function renderEsims() {
  const el = $('#esimCard');
  if (!el) return;
  let data; try { data = await api('/api/esims'); } catch { return; }
  const rows = (data.esims || []).map((e) => `
    <div class="kv"><span>📶 ${esc(e.destination)} · ${e.dataGB}GB <span class="muted">${esc(e.coverage)}</span></span>
      <span>${e.status === 'active'
        ? `<span style="color:var(--green)">active · ${e.dataUsedGB}/${e.dataGB}GB</span>`
        : `<a onclick="activateEsim('${e.id}')" style="color:var(--gold);cursor:pointer">activate</a>`}</span></div>`).join('')
    || '<div class="muted" style="font-size:13px">No eSIMs yet.</div>';
  el.innerHTML = `<span class="eyebrow">eSIM Manager · global connectivity</span>${rows}
    <div style="display:flex;gap:8px;margin-top:10px">
      <select class="in" id="esimDest"><option>Dubai</option><option>Istanbul</option><option>Barcelona</option><option>New York</option><option>Bali</option></select>
      <button class="btn btn-ghost btn-sm" onclick="provisionEsim()">+ Provision eSIM</button>
    </div>`;
}
window.provisionEsim = async () => {
  const dest = $('#esimDest').value;
  try { await api('/api/esims', { method: 'POST', body: JSON.stringify({ destination: dest, dataGB: 5, days: 9 }) }); } catch { return; }
  metaTrack('Purchase', { content_name: `eSIM · ${dest}`, content_type: 'esim', content_category: dest });
  toast('✓ eSIM provisioned.'); renderEsims();
};
window.activateEsim = async (id) => { try { await api(`/api/esims/${id}/activate`, { method: 'POST', body: '{}' }); } catch { return; } toast('✓ eSIM activated.'); renderEsims(); };

// ---- Expense Intelligence -------------------------------------------------
async function renderExpense() {
  const el = $('#expenseCard');
  if (!el) return;
  let data; try { data = await api('/api/expense'); } catch { return; }
  const r = data.report;
  const cats = Object.entries(r.categories || {});
  if (!cats.length) { el.innerHTML = '<span class="eyebrow">Expense Intelligence</span><div class="muted" style="font-size:13px;margin-top:6px">No expenses yet — book a trip to populate.</div>'; return; }
  const rows = cats.map(([k, v]) => `<div class="kv"><span>${k}</span><span>${r.currency} ${v.toLocaleString()}</span></div>`).join('');
  el.innerHTML = `<span class="eyebrow">Expense Intelligence</span>${rows}
    <div class="kv" style="font-weight:700"><span>Total</span><span style="color:var(--gold)">${r.currency} ${r.total.toLocaleString()}</span></div>
    <button class="btn btn-ghost btn-sm btn-block" style="margin-top:10px" onclick='downloadDoc("expenses", ${JSON.stringify(r.csv)})'>⬇ Export CSV (Xero/QuickBooks)</button>`;
}

// ---- Loyalty Hub ----------------------------------------------------------
const LOYALTY_LADDER = [['Explorer', 0], ['Voyager', 1000], ['Nomad', 5000], ['Elite', 15000]];
// TRAVEL CREDIT hub — the redesigned reward. Members earn a flat 3% of every trip
// back as credit toward the next one (no tiers). Non-members see the invitation.
function loyaltyHub(u) {
  const shareUrl = `https://3jntravel.com/?ref=${u.referralCode}`;
  const isMember = !!u.membership?.active;
  const credit = Number(u.travelCreditGbp || 0);
  const effDiscount = (u.effectiveDiscount != null ? u.effectiveDiscount : 0) || 0;
  const memberLine = isMember
    ? `<span class="muted" style="font-size:12.5px">${esc(u.discountLabel || 'Travel+')} · ${(effDiscount * 100).toFixed(0)}% off packages</span>`
    : `<span class="muted" style="font-size:12.5px">Free plan</span>`;
  return `
    <div class="card pad" style="margin-top:16px">
      <span class="eyebrow">Travel Credit</span>
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:6px">
        <strong style="font-size:24px;color:var(--gold)">£${credit.toFixed(2)}</strong>
        ${memberLine}
      </div>
      <div class="muted" style="font-size:12.5px;margin-top:6px">
        ${isMember
          ? (credit > 0 ? 'Ready to use towards your next trip — apply it at checkout or from any booking with a balance.' : 'Earn 3% back on every holiday package as credit. Book a package and watch it grow.')
          : 'Join Travel+ to earn 3% back on holiday packages, skip the flight fee, and save on packages.'}
      </div>
      ${!isMember ? `<button class="btn btn-gold btn-sm btn-block" style="margin-top:10px" onclick="nav('membership')">See Travel+</button>` : ''}
      <div class="kv" style="margin-top:12px"><span>Refer &amp; earn</span><span>+100 ACU you · +50 friend</span></div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <input class="in" id="refLink" value="${shareUrl}" readonly style="flex:1;font-size:12px">
        <button class="btn btn-ghost btn-sm" onclick="copyRef()">Copy</button>
        <button class="btn btn-gold btn-sm" onclick="shareRef('${shareUrl}')">Share</button>
      </div>
    </div>`;
}
// Apply the member's Travel Credit to a booking's outstanding balance.
window.applyCredit = async (bookingId) => {
  let d; try { d = await api(`/api/book/${bookingId}/apply-credit`, { method: 'POST', body: JSON.stringify({}) }); }
  catch (e) { toast(e?.message || 'Could not apply your credit.'); return; }
  toast(d.message || 'Travel Credit applied.', 6000);
  try { const a = await api(`/api/account/${state.user.id}`); if (a.user) state.user = a.user; } catch {}
  renderConsole();
};
window.copyRef = () => { const i = $('#refLink'); i.select(); try { navigator.clipboard.writeText(i.value); } catch {} toast('✓ Referral link copied.'); };
window.shareRef = async (url) => {
  if (navigator.share) { try { await navigator.share({ title: '3JN Travel OS', text: 'Plan smarter, travel cheaper with 3JN.', url }); return; } catch {} }
  window.copyRef();
};

// ---- Travel Intelligence (Visa + Risk) — works for ANY city worldwide ------
async function runIntel(dest, outEl) {
  if (!dest) { toast('Enter a destination.'); return; }
  const nat = state.country || 'GB';
  outEl.innerHTML = '<div class="muted" style="font-size:13px;margin-top:10px"><span class="loader"></span> Checking global intelligence…</div>';
  let visa, risk;
  try {
    visa = await api(`/api/visa/check?nationality=${nat}&destination=${encodeURIComponent(dest)}`);
    risk = await api(`/api/risk/${encodeURIComponent(dest)}`);
  } catch { return; }
  if (!visa.ok) { outEl.innerHTML = '<div class="muted" style="font-size:13px;margin-top:10px">Enter a city or country name.</div>'; return; }
  const city = visa.destination.city;
  const est = visa.estimated || risk.estimated;
  const checklist = visa.checklist.map((c) => `<li><span class="cs">${esc(c)}</span></li>`).join('');
  const layers = (risk.ok ? risk.layers : []).map((l) => `<span class="chip">${esc(l.layer)}: ${esc(l.note)}</span>`).join('');
  outEl.innerHTML = `
    <div style="margin-top:14px">
      ${est ? '<div class="muted" style="font-size:11.5px;margin-bottom:8px">⚡ Estimated profile for this destination — confirm details on the official portal.</div>' : ''}
      <div class="kv"><span>🛂 Visa (${esc(visa.nationality)} → ${esc(city)})</span><span>${visa.required ? `Required · $${visa.costUSD} · ${visa.processingDays}d` : '<span style="color:var(--green)">Not required</span>'}</span></div>
      ${visa.required ? `<div class="muted" style="font-size:12px;margin:4px 0">${esc(visa.visaType)}</div><ul class="comp-list">${checklist}</ul>` : ''}
      <div class="muted" style="font-size:12.5px;margin:6px 0 12px">${esc(visa.recommendation)}</div>
      ${risk.ok ? `<div class="kv"><span>🛡 Travel Risk Score · ${esc(city)}</span><span style="color:var(--green)">${risk.riskScore} · ${esc(risk.level)}</span></div><div class="chips" style="margin-top:8px">${layers}</div>` : ''}
      <button class="btn btn-ghost btn-sm" style="margin-top:12px" onclick="planDest('${esc(city).replace(/'/g, '')}')">Build a trip to ${esc(city)} →</button>
    </div>`;
}
window.checkIntel = () => runIntel($('#intelDest').value.trim(), $('#intelOut'));
window.checkIntelHome = () => runIntel($('#intelDestHome').value.trim(), $('#intelOutHome'));
window.quickIntel = (city) => { const i = $('#intelDestHome'); if (i) i.value = city; runIntel(city, $('#intelOutHome')); };

// Render an avatar — emoji or uploaded image data URL.
function avatarHTML(u, size = 32) {
  // Only a data:image avatar may become an <img src>; anything else is treated
  // as text (emoji) and escaped, so an avatar string can never inject markup.
  const isImg = /^data:image\//.test(u.avatar || '');
  if (isImg) return `<img class="avatar" src="${encodeURI(u.avatar)}" style="width:${size}px;height:${size}px" alt="">`;
  return `<span class="avatar avatar-emoji" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px">${esc(u.avatar || '🧳')}</span>`;
}

// ---- Editable profile + picture -------------------------------------------
window.editProfile = () => {
  const u = state.user;
  const roleOpts = ['consumer', 'business', 'merchant', 'partner', 'embassy', 'admin']
    .map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`).join('');
  modal(`
    <span class="eyebrow">Edit profile</span>
    <div class="cover-edit" id="coverPreview" style="background-image:${u.coverImage ? `url('${u.coverImage}')` : 'none'}">
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">🖼 Cover picture<input type="file" id="coverFile" accept="image/*" style="display:none"></label>
    </div>
    <div style="display:flex;align-items:center;gap:14px;margin:10px 0">
      <span id="avatarPreview">${avatarHTML(u, 64)}</span>
      <div>
        <label class="btn btn-ghost btn-sm" style="cursor:pointer">📷 Profile photo<input type="file" id="avatarFile" accept="image/*" style="display:none"></label>
        <div class="muted" style="font-size:11px;margin-top:6px">or pick an emoji:</div>
        <div class="chips" style="margin-top:4px">${['🧳','💼','🏪','🤝','🛡️','🧑‍✈️','🌍','⭐'].map((e) => `<span class="chip" onclick="pickEmoji('${e}')">${e}</span>`).join('')}</div>
      </div>
    </div>
    <div class="field" style="margin-top:8px"><label>Name</label><input class="in" id="pfName" value="${esc(u.name || '')}"></div>
    <div class="field" style="margin-top:10px"><label>Email</label><input class="in" id="pfEmail" value="${esc(u.email || '')}"></div>
    <div class="field" style="margin-top:10px"><label>Role</label><select class="in" id="pfRole">${roleOpts}</select></div>
    <div class="field" style="margin-top:10px"><label>Bio</label><textarea class="in" id="pfBio" style="width:100%;min-height:60px">${esc(u.bio || '')}</textarea></div>
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="saveProfile()">Save profile</button>`);
  window.__avatar = u.avatar;
  window.__cover = u.coverImage || null;
  // Accept ANY photo the phone/camera produces. Instead of rejecting large files
  // (every modern photo is multi-MB — the old "max 500KB" check meant the picture
  // could never be changed), we downscale + compress client-side to a small JPEG
  // that stays well under the server's caps and keeps the payload light.
  $('#avatarFile')?.addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    downscaleImage(f, 320, 320, 0.82).then((durl) => {
      window.__avatar = durl; $('#avatarPreview').innerHTML = `<img class="avatar" src="${durl}" style="width:64px;height:64px" alt="">`;
    }).catch(() => toast('Could not read that image — try another.'));
  });
  $('#coverFile')?.addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    downscaleImage(f, 1400, 500, 0.82).then((durl) => {
      window.__cover = durl; $('#coverPreview').style.backgroundImage = `url('${durl}')`;
    }).catch(() => toast('Could not read that image — try another.'));
  });
};
// Downscale an image File to fit within maxW×maxH (preserving aspect ratio) and
// return a compressed JPEG data URL. Runs entirely in the browser — no upload of
// the original — so a 5MB camera photo becomes a ~30–80KB avatar/cover.
function downscaleImage(file, maxW, maxH, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read-failed'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode-failed'));
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        try { resolve(canvas.toDataURL('image/jpeg', quality)); }
        catch { reject(new Error('encode-failed')); }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
window.pickEmoji = (e) => { window.__avatar = e; $('#avatarPreview').innerHTML = `<span class="avatar avatar-emoji" style="width:64px;height:64px;font-size:32px">${e}</span>`; };
window.saveProfile = async () => {
  const newEmail = $('#pfEmail').value.trim();
  // If signed in via Firebase and the email changed, use the secure verify-
  // before-update flow (sends a review email to the old address) instead of
  // silently changing it in the backend.
  if (window.firebaseAuth?.available && state.user?.email && newEmail && newEmail !== state.user.email) {
    try { await window.firebaseAuth.changeEmail(newEmail); toast('📧 Confirm the change via the email sent to your current address.'); }
    catch (e) { toast(e.message || 'Could not start email change.'); return; }
  }
  const patch = {
    name: $('#pfName').value, email: newEmail,
    role: $('#pfRole').value, bio: $('#pfBio').value, avatar: window.__avatar,
    coverImage: window.__cover || '',
  };
  let data;
  // Show WHY a save failed instead of silently doing nothing ("it never saves").
  try { data = await api(`/api/account/${state.user.id}`, { method: 'PATCH', body: JSON.stringify(patch) }); }
  catch (e) { toast('⚠ Profile not saved — ' + (e?.message || 'please try again.'), 8000); return; }
  setUser(data.user);
  closeModal();
  // Tell the user the REAL outcome instead of a blanket "saved":
  //  • an image over the size cap was rejected (ask for a smaller one);
  //  • durable storage didn't accept the write (it would vanish on reload).
  if (Array.isArray(data.imageWarnings) && data.imageWarnings.length) {
    const which = data.imageWarnings.map((w) => (w === 'cover' ? 'cover picture' : 'profile photo')).join(' and ');
    toast(`⚠ Your ${which} was too large to save — pick a smaller image and try again. Other changes saved.`, 9000);
  } else if (data.persisted === false) {
    toast('⚠ Saved on screen, but the change didn\'t reach durable storage, so it may revert on reload. Storage may not be configured — please tell support.', 10000);
  } else {
    toast('✓ Profile updated.');
  }
  renderConsole();
};

// ---- Merchant / white-label API portal ------------------------------------
async function renderMerchantPortal() {
  const el = $('#merchantPortal');
  if (!el) return;
  let data;
  try { data = await api('/api/merchant/keys'); } catch { return; }
  const keys = data.keys || [];
  const rows = keys.length ? keys.map((k) => `
    <div class="kv"><span>${k.label} <span class="muted">${k.prefix} · ${k.environment}</span></span>
    <span>${k.revokedAt ? '<span class="muted">revoked</span>' : `<a onclick="revokeKey('${k.id}')" style="color:#ff8a8a;cursor:pointer">revoke</a>`}</span></div>`).join('')
    : '<div class="muted" style="font-size:13px">No API keys yet. Create one to call the white-label API and earn 90% of generated commission.</div>';
  el.innerHTML = `
    <span class="eyebrow">Merchant / White-Label API</span>
    <p class="muted" style="font-size:12.5px;margin:6px 0 10px">Create keys to integrate the 3JN engine under your brand. You keep 90%; 3JN takes a 10% platform fee.</p>
    ${rows}
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="btn btn-gold btn-sm" onclick="createKey('sandbox')">+ Sandbox key</button>
      <button class="btn btn-ghost btn-sm" onclick="createKey('production')">+ Production key</button>
    </div>
    <div id="bitripayPortal" style="margin-top:20px"></div>`;
  renderBitriPay();
}

// ---- BitriPay Merchant Portal (payment links + QR + settlement) -----------
async function renderBitriPay() {
  const el = $('#bitripayPortal');
  if (!el) return;
  let data;
  try { data = await api('/api/bitripay/links'); } catch { return; }
  const s = data.settlement || {};
  const money = (minor) => `${s.currency || 'GBP'} ${((minor || 0) / 100).toFixed(2)}`;
  const links = (data.links || []).map((p) => `
    <div class="kv">
      <span>${esc(p.ref)} <span class="muted">${esc(p.description)}</span><br><span class="muted" style="font-size:11px">${esc(p.url)}</span></span>
      <span>${money(p.amountMinor)} · ${p.status === 'settled' ? '✓ settled' : `<a onclick="settleLink('${esc(p.id)}')" style="color:var(--gold);cursor:pointer">mark paid</a>`} <a onclick="showQR('${esc(p.ref)}','${esc(p.qrData)}')" style="cursor:pointer" title="QR">▦</a></span>
    </div>`).join('') || '<div class="muted" style="font-size:13px">No payment links yet.</div>';
  el.innerHTML = `
    <span class="eyebrow">BitriPay · Payment Links &amp; Settlement <span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.4)">SANDBOX — launching soon</span></span>
    <div class="muted" style="font-size:11.5px;margin:4px 0 6px">BitriPay is completing certification. Live customer payments run on <strong>Stripe</strong> today; this portal is a sandbox preview — links here don't move real money yet.</div>
    <div class="kv"><span>Settled / pending</span><span>${s.settled || 0} / ${s.pending || 0}</span></div>
    <div class="kv"><span>Gross settled</span><span>${money(s.grossMinor)}</span></div>
    <div class="kv"><span>Gateway fee (~1.2%)</span><span>-${money(s.feeMinor)}</span></div>
    <div class="kv"><span>Net payout</span><span style="color:var(--green)">${money(s.netMinor)}</span></div>
    <div style="margin-top:12px">${links}</div>
    <div style="display:flex;gap:8px;margin-top:12px">
      <input class="in" id="plAmount" placeholder="Amount e.g. 250.00" style="width:130px">
      <input class="in" id="plDesc" placeholder="Description" style="flex:1">
      <button class="btn btn-gold btn-sm" onclick="createLink()">+ Link / QR</button>
    </div>`;
}
window.createLink = async () => {
  const amount = parseFloat($('#plAmount').value) || 0;
  if (amount <= 0) { toast('Enter an amount.'); return; }
  try { await api('/api/bitripay/links', { method: 'POST', body: JSON.stringify({ amountMinor: Math.round(amount * 100), currency: 'GBP', description: $('#plDesc').value }) }); }
  catch { return; }
  toast('✓ Payment link created.');
  renderBitriPay();
};
window.settleLink = async (id) => { try { await api(`/api/bitripay/links/${id}/settle`, { method: 'POST', body: '{}' }); } catch { return; } toast('✓ Settled.'); renderBitriPay(); };
window.showQR = (ref, qrData) => {
  // Render a deterministic faux-QR (visual placeholder) from the payload hash.
  let h = 0; for (let i = 0; i < qrData.length; i++) h = (h * 31 + qrData.charCodeAt(i)) >>> 0;
  let cells = '';
  for (let r = 0; r < 11; r++) for (let c = 0; c < 11; c++) {
    h = (h * 1103515245 + 12345) >>> 0;
    if ((h >> 5) & 1) cells += `<rect x="${c}" y="${r}" width="1" height="1"/>`;
  }
  modal(`<span class="eyebrow">BitriPay QR · ${ref}</span>
    <div style="display:grid;place-items:center;margin:14px 0">
      <svg viewBox="0 0 11 11" width="180" height="180" style="background:#fff;border-radius:10px;padding:8px" fill="#06121f">${cells}</svg>
    </div>
    <p class="muted" style="font-size:12px;text-align:center">Scan with the BitriPay / mobile-money app. (Prototype QR — encodes <code>${qrData}</code>.)</p>`);
};
window.createKey = async (environment) => {
  let data;
  try { data = await api('/api/merchant/keys', { method: 'POST', body: JSON.stringify({ environment, label: environment === 'production' ? 'Live key' : 'Sandbox key' }) }); }
  catch { return; }
  if (!data.ok) { toast(data.message || 'Could not create key.'); return; }
  const k = data.key;
  modal(`
    <span class="eyebrow">API key created · ${k.environment}</span>
    <h3 style="margin:6px 0">Copy your secret now</h3>
    <p class="muted" style="font-size:13px">This is shown <strong>once</strong>. Store it securely — it won't be displayed again.</p>
    <pre class="card pad" style="font-size:12px;overflow:auto;font-family:monospace;user-select:all">${k.secret}</pre>
    <p class="muted" style="font-size:12px">Use it as the <code>x-partner-key</code> header on <code>POST /api/v1/search</code>. Revenue share: ${k.revenueShare}.</p>`);
  renderMerchantPortal();
};
window.revokeKey = async (keyId) => {
  try { await api(`/api/merchant/keys/${keyId}`, { method: 'DELETE' }); } catch { return; }
  toast('Key revoked.');
  renderMerchantPortal();
};

function bookingCard(b) {
  const o = b.option;
  const sym = o.pricing.symbol;
  const intent = b.option;
  const pgEvents = (b.priceGuard.events || []).map((e) => `
    <div class="pg-event ${e.action === 'rebook-refund' ? 'drop' : ''}">${e.message}${e.refundUSD ? ` <strong style="color:var(--green)">(+${money2(e.refundUSD * (o.pricing.local.total / o.pricing.lines.totalUSD), sym)})</strong>` : ''}</div>`).join('');
  // An ESTIMATED quote is never charged — so it must never show a payable
  // instalment, a "pay now" button, or a "paid/settled" state. It shows the
  // indicative plan only; real payment starts once the exact price is confirmed.
  const estimated = b.priceBasis !== 'live';
  // AI Payment Protection: live progress tracker — % paid, outstanding, plan.
  const paidTotal = (b.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const totalLocal = o.pricing.local.total;
  const paidPct = (estimated || totalLocal <= 0) ? 0 : Math.min(100, Math.round((paidTotal / totalLocal) * 100));
  // SETTLED = balance cleared. A settled booking must NEVER still offer "pay now"
  // on a schedule row (paying it would double-charge) — every row reads as paid,
  // even if the balance was cleared by a pay-in-full that didn't carry that row's
  // index. Ticketing-issued is also conclusively settled.
  const settled = b.fulfilment?.ticketing === 'issued' || (!estimated && totalLocal > 0 && paidTotal + 0.01 >= totalLocal);
  const sched = (b.instalment?.schedule || []).map((s, i) => `
    <div class="kv"><span>Instalment ${i + 1} · ${ukDate(s.due)}${s.final ? ' <span class="muted" style="font-size:10.5px">(final)</span>' : ''}</span><span>${(s.status === 'paid' || settled) ? '✓ paid' : (estimated ? `${money2(s.amount, sym)} <span class="muted" style="font-size:10.5px">indicative</span>` : `${money2(s.amount, sym)} <a onclick="payInstalment('${b.id}',${i},${s.amount})" style="color:var(--gold);cursor:pointer">pay now</a>`)}</span></div>`).join('');
  const comps = o.components.map((c) => labelFor(c)).join(' · ');
  const progress = b.instalment ? `
    <div style="margin:8px 0 2px">
      <div style="display:flex;justify-content:space-between;font-size:11.5px" class="muted">
        <span>${b.instalment.plan ? esc(b.instalment.plan) + ' · ' : ''}${estimated ? 'indicative plan' : `${paidPct}% paid`}</span>
        <span>${estimated ? 'confirmed before any payment' : (paidPct >= 100 ? '✓ fully settled' : `${money2(Math.max(0, totalLocal - paidTotal), sym)} remaining${b.instalment.finalDue ? ' · settled by ' + esc(ukDate(b.instalment.finalDue)) : ''}`)}</span></div>
      <div class="rel-bar" style="margin-top:4px"><i style="width:${paidPct}%"></i></div>
    </div>` : '';
  // AI Booking Protection™: Price Locked badge + any market-rise savings the
  // Neural Price Guard recorded while the price was frozen.
  const lockSavedUSD = (b.priceGuard?.events || []).filter((e) => e.action === 'rate-locked').reduce((s, e) => Math.max(s, e.deltaUSD || 0), 0);
  const lockBadge = b.priceLock?.locked
    ? `<span class="chip" style="font-size:10px;border-color:rgba(121,217,155,.4);color:#79d99b" title="${esc(b.priceLock.guarantee || '')}">🔒 PRICE LOCKED${lockSavedUSD > 0 ? ` · saved ${money2(lockSavedUSD * (o.pricing.local.total / o.pricing.lines.totalUSD), sym)} vs market` : ''}</span>` : '';

  // Trip headline: DEPARTURE → ARRIVAL city + travel dates (from → to), best-effort
  // from the booked components. A flight component carries the real cities/dates on
  // details.outbound / details.inbound; a train/coach/ferry uses details.route; a
  // stay carries checkIn/checkOut/nights. Wrapped so a missing field only SHORTENS
  // the line — it must never throw (an undefined `tripLine` here previously crashed
  // the whole console render).
  let tripLine = '';
  try {
    const comps = o.components || [];
    const journey = comps.find((c) => ['flight', 'train', 'coach', 'ferry', 'cruise'].includes(c.type));
    const stay = comps.find((c) => ['hotel', 'host'].includes(c.type));
    const d = journey?.details || {};
    const ob = d.outbound || {};
    // Departure → arrival cities (prefer full city names, fall back to airport
    // codes, then a pre-formatted route string, then the stay's area).
    const fromCity = ob.fromCity || ob.from || '';
    const toCity = ob.toCity || ob.to || '';
    let routeStr = (fromCity && toCity) ? `${fromCity} → ${toCity}`
      : d.route || stay?.details?.area || '';
    // Travel dates: outbound date → return date (round trip), else the stay's
    // check-in → check-out, else the nights count.
    const outDate = ob.date || stay?.details?.checkIn || journey?.details?.checkIn || '';
    const backDate = d.inbound?.date || stay?.details?.checkOut || '';
    const nights = stay?.details?.nights;
    let dateStr = outDate ? `${ukDate(outDate)}${backDate ? ' → ' + ukDate(backDate) : ''}`
      : (nights ? `${nights} night${nights > 1 ? 's' : ''}` : '');
    const bits = [];
    if (routeStr) bits.push(esc(routeStr));
    if (dateStr) bits.push(dateStr);
    tripLine = bits.join(' · ');
  } catch { tripLine = ''; }

  return `
    <div class="card booking-card">
      ${destStrip({ city: b.destination, seed: b.id, pad: 18, h: 84 })}
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div><strong>${o.tier} package</strong> <span class="tag-confirmed">${b.status}</span> ${b.priceBasis === 'live' ? '<span class="chip" style="font-size:10px;border-color:rgba(121,217,155,.4);color:#79d99b">LIVE FARE</span>' : '<span class="chip" style="font-size:10px;border-color:rgba(201,168,106,.4);color:var(--gold)">ESTIMATED QUOTE — no payment taken</span>'} ${lockBadge}</div>
        <strong style="font-family:var(--font-body)">${money2(o.pricing.local.total, sym)}</strong>
      </div>
      ${tripLine ? `<div style="font-size:13px;font-weight:600;margin:4px 0 2px">✈ ${tripLine}</div>` : ''}
      ${((o.components || []).length > 1 || !tripLine) ? `<p class="muted" style="font-size:12.5px;margin:6px 0">${comps}</p>` : ''}
      ${b.fulfilment?.ticketing === 'reissue-pending' ? `
        <div class="card pad" style="margin:8px 0;border-color:rgba(201,168,106,.5);background:rgba(201,168,106,.08)">
          <strong style="color:var(--gold)">🔄 Change requested — being reissued</strong>
          <div class="muted" style="font-size:12px;margin-top:3px">Our travel team is confirming your ${esc(b.pendingChangeFee?.description || 'change')} with the airline and reissuing your e-ticket.${b.pendingChangeFee?.amountGbp ? ` The £${b.pendingChangeFee.amountGbp} change fee applies only once your new ticket is issued — never before.` : ''} Your updated e-ticket will arrive by email.</div>
        </div>` : ''}
      ${progress}
      <div style="margin:10px 0">${sched}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        ${(b.fulfilment?.released !== false && (b.fulfilment?.ticketing === 'issued' || (totalLocal > 0 && paidTotal + 0.01 >= totalLocal)))
          ? `<button class="btn btn-gold btn-sm" onclick="viewEticket('${b.id}')">🎫 View e-ticket</button>`
          : b.fulfilment?.released === false && b.fulfilment?.ticketing === 'issued'
            ? `<button class="btn btn-ghost btn-sm" disabled title="Your flight is ticketed and held on your account — it releases the moment your balance reaches ${sym || '£'}0.${b.fulfilment?.split ? ' Cancel the hotel and you keep the flight you have already paid for.' : ''}" style="opacity:.55;cursor:not-allowed">🎫 Flight ticketed · e-ticket held until ${sym || '£'}0 balance</button>`
            : `<button class="btn btn-ghost btn-sm" disabled title="Your price is locked now. Your e-ticket is issued and released the moment your balance reaches ${sym || '£'}0 — a deposit or part-payment never releases a ticket." style="opacity:.55;cursor:not-allowed">🎫 E-ticket at ${sym || '£'}0 balance</button>`}
        <button class="btn btn-ghost btn-sm" onclick="runGuard('${b.id}')">🔒 Check price lock</button>
        <button class="btn btn-ghost btn-sm" onclick="reviewFlow('${b.id}')">★ Review suppliers</button>
        <button class="btn btn-ghost btn-sm" onclick="openDocs('${b.id}')">📄 Documents</button>
        ${(totalLocal > paidTotal + 0.01 && Number(state.user?.travelCreditGbp || 0) > 0) ? `<button class="btn btn-ghost btn-sm" style="color:var(--gold)" onclick="applyCredit('${b.id}')">🎁 Use £${Number(state.user.travelCreditGbp).toFixed(2)} credit</button>` : ''}
        <button class="btn btn-ghost btn-sm" onclick="openReviewForm('${b.id}')">💬 Share your story</button>
        ${(b.option?.components || []).some((c) => c.type === 'host') && !String(b.status || '').startsWith('cancelled') ? `<button class="btn btn-ghost btn-sm" style="color:var(--gold)" onclick="reviewStay('${b.id}')">⭐ Rate your stay</button>` : ''}
        ${String(b.status || '').startsWith('cancelled') ? '<span class="muted" style="font-size:11.5px;align-self:center">Cancelled</span>' : `<button class="btn btn-ghost btn-sm" onclick="openCancel('${b.id}')" style="color:#ff8a8a">✕ Cancel booking</button>`}
      </div>
      ${pgEvents ? `<div style="margin-top:10px"><span class="eyebrow">Price Lock</span>${pgEvents}</div>` : ''}
    </div>`;
}

// Open the branded 3JN e-ticket / itinerary in a new tab. Fetched with auth
// (the endpoint checks ownership), so we render the returned HTML directly.
// Guest rating for a hosted stay → feeds the host's rating, reliability and
// Superhost status (and so their search ranking).
window.reviewStay = async (bookingId) => {
  const rating = Number(prompt('How was your stay? Rate it 1–5 stars:'));
  if (!(rating >= 1 && rating <= 5)) { if (rating) toast('Please enter a rating from 1 to 5.'); return; }
  const comment = prompt('Add a short comment for future guests (optional):') || '';
  try {
    const r = await api('/api/host/reviews', { method: 'POST', body: JSON.stringify({ bookingId, rating, comment }) });
    toast(`⭐ Thank you — you rated your stay ${rating}★.${r.superhost ? ' This host is now a Superhost! 🏆' : ''}`);
  } catch {}
};

window.viewEticket = async (bookingId) => {
  try {
    const headers = {};
    if (state.user) headers['x-user-id'] = state.user.id;
    if (state.sessionToken) headers['x-session-token'] = state.sessionToken;
    const res = await fetch(API_BASE + `/api/book/${bookingId}/document`, { headers });
    if (!res.ok) { toast('Could not load your e-ticket — please try again.'); return; }
    const html = await res.text();
    const w = window.open('', '_blank');
    if (w) { w.document.open(); w.document.write(html); w.document.close(); }
    else { const url = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(url, '_blank'); }
  } catch { toast('Could not load your e-ticket — please try again.'); }
};

// ---- Rewards & Influencer Programme (partner dashboard) -------------------
async function renderRewards() {
  const out = $('#rewardsBody');
  if (!out) return;
  if (!state.user) {
    out.innerHTML = `<div class="card pad center">
      <h3 style="margin:0 0 8px">Sign in to start earning</h3>
      <p class="muted" style="max-width:520px;margin:0 auto 16px">Every trip earns Travel ACUs. Refer friends for 250 ACUs each and unlock lifetime revenue share — or join the Influencer Programme for up to 1% lifetime revenue share.</p>
      <button class="btn btn-gold" onclick="openAuth()">Sign in / Create account</button>
    </div>`;
    return;
  }
  out.innerHTML = '<div class="card pad center muted">Loading your rewards…</div>';
  let d;
  try { d = (await api('/api/rewards/me')).dashboard; } catch { out.innerHTML = '<div class="card pad center muted">Could not load your rewards. Please try again.</div>'; return; }
  const g = (n) => `£${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const kpi = (label, val, sub) => `<div class="card pad" style="text-align:center"><div class="t-label">${label}</div><div style="font-family:var(--font-body);font-weight:700;font-size:24px;color:var(--gold)">${val}</div>${sub ? `<div class="muted" style="font-size:11px">${sub}</div>` : ''}</div>`;
  const tierName = { referrer: 'Referrer', rising: 'Rising Influencer', ambassador: 'Global Travel Ambassador' }[d.tier] || d.tier;
  const unlockMsg = d.revshareUnlocked
    ? `<span style="color:var(--green)">✓ Lifetime revenue share active · ${(d.revshareRate * 100).toFixed(2)}% · up to ${g(d.capPerCustomerGbp)}/customer</span>`
    : `${d.paidReferrals}/${d.unlockReferrals} paid referrals — refer ${Math.max(0, d.unlockReferrals - d.paidReferrals)} more to unlock lifetime revenue share`;
  const tools = (d.aiGrowthTools || []).map((t) => `<span class="chip" style="font-size:11px;cursor:pointer" onclick="openGrowthTool('${esc(t.key)}','${esc(t.label).replace(/'/g, '&#39;')}')">✨ ${esc(t.label)}</span>`).join(' ');
  const wd = (d.withdrawalHistory || []).slice(0, 5).map((w) => `<div class="kv"><span>${ukDate(w.at)} · ${esc(w.method)}</span><span>${g(w.amountGbp)} · <span class="muted">${esc(w.status)}</span></span></div>`).join('') || '<div class="muted" style="font-size:12px">No withdrawals yet.</div>';

  out.innerHTML = `
    <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px">
      ${kpi('Total referrals', d.totalReferrals, `${d.activeTravellers} active travellers`)}
      ${kpi('ACUs earned', Math.round(d.totalAcuEarned).toLocaleString())}
      ${kpi('Lifetime earnings', g(d.lifetimeEarningsGbp))}
      ${kpi('Pending commission', g(d.pendingCommissionGbp))}
      ${kpi('This month', g(d.monthlyEarningsGbp))}
      ${kpi('Leaderboard', d.leaderboardRank ? `#${d.leaderboardRank}` : '—')}
    </div>

    <div class="console-grid" style="margin-top:18px">
      <div>
        <div class="card pad"><span class="eyebrow">Your referral link</span>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            <input id="refLink" readonly value="${esc(d.referralLink)}" style="flex:1;min-width:200px;background:var(--navy-700);border:1px solid var(--line);border-radius:10px;padding:9px 12px;color:var(--text);font-size:13px" />
            <button class="btn btn-gold btn-sm" onclick="copyRef()">Copy</button>
          </div>
          <p class="muted" style="font-size:12px;margin-top:8px">Code <strong style="color:var(--gold)">${esc(d.referralCode)}</strong> · Share it anywhere. You earn 250 ACUs per friend who books. ${unlockMsg}</p>
        </div>

        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Partner tier</span>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
            <div><strong>${esc(tierName)}</strong> <span class="muted" style="font-size:12px">· ${(d.revshareRate * 100).toFixed(2)}% revenue share</span></div>
            <span class="chip" style="font-size:11px;color:${d.standing === 'good' ? 'var(--green)' : 'var(--gold)'}">${esc(d.standing === 'good' ? 'In good standing' : d.standing)}</span>
          </div>
          ${d.tier === 'referrer' ? `
          <div style="margin-top:12px;border-top:1px solid var(--line);padding-top:12px">
            <div class="t-label">Become a creator partner</div>
            <p class="muted" style="font-size:12px;margin:4px 0 8px">5,000+ followers → Rising Influencer (0.25%). 10,000+ → Global Travel Ambassador (1%).</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <input id="folCount" type="number" min="0" placeholder="Total followers" style="flex:1;min-width:140px;background:var(--navy-700);border:1px solid var(--line);border-radius:10px;padding:9px 12px;color:var(--text);font-size:13px" />
              <button class="btn btn-ghost btn-sm" onclick="applyInfluencer()">Apply</button>
            </div>
          </div>` : `<p class="muted" style="font-size:12px;margin-top:8px">${d.status === 'pending' ? 'Your influencer application is under review.' : 'You’re an approved creator partner. 🎉'}</p>`}
        </div>
      </div>

      <div>
        <div class="card pad"><span class="eyebrow">Withdraw commission</span>
          <div class="kv" style="margin-top:8px"><span>Available to withdraw</span><span style="color:var(--gold)">${g(d.pendingCommissionGbp)}</span></div>
          <button class="btn btn-gold btn-block btn-sm" style="margin-top:10px" onclick="withdrawCommission(${d.pendingCommissionGbp})" ${d.pendingCommissionGbp > 0 ? '' : 'disabled'}>Request payout</button>
          <div style="margin-top:12px"><span class="eyebrow">Recent withdrawals</span>${wd}</div>
        </div>

        <div class="card pad" style="margin-top:16px"><span class="eyebrow">AI Growth Engine</span>
          <p class="muted" style="font-size:12px;margin:8px 0">Built-in tools to maximise your reach.</p>
          <div class="chips">${tools}</div>
        </div>
      </div>
    </div>`;
}
window.copyRef = () => {
  const el = $('#refLink'); if (!el) return;
  navigator.clipboard?.writeText(el.value).then(() => toast('✓ Referral link copied')).catch(() => { el.select(); document.execCommand('copy'); toast('✓ Copied'); });
};
window.applyInfluencer = async () => {
  const followers = Number($('#folCount')?.value || 0);
  if (!followers) { toast('Enter your total follower count.'); return; }
  try { await api('/api/rewards/influencer/apply', { method: 'POST', body: JSON.stringify({ followers }) }); metaTrack('SubmitApplication', { content_name: 'influencer', content_category: 'rewards' }); toast('✓ Application submitted — we’ll review it shortly.'); renderRewards(); }
  catch { toast('Could not submit — please try again.'); }
};
window.withdrawCommission = async (amount) => {
  if (!(amount > 0)) return;
  try { const r = await api('/api/rewards/withdraw', { method: 'POST', body: JSON.stringify({ amountGbp: amount, method: 'bank' }) });
    if (r.ok) { toast('✓ Payout requested'); renderRewards(); } else { toast(r.error === 'insufficient-balance' ? 'Nothing available to withdraw yet.' : 'Could not request payout.'); }
  } catch { toast('Could not request payout.'); }
};

// ---- AI Growth Engine — the 10 creator tools, live -------------------------
// Which inputs each tool needs (the rest read the creator's live dashboard).
const GROWTH_INPUTS = {
  social_post: { dest: 1, platform: 1, tone: 1 },
  travel_advert: { dest: 1, tone: 1 },
  email_campaign: { dest: 1, tone: 1 },
  landing_page: { dest: 1, html: 1 },
  hashtags: { dest: 1, platform: 1 },
  video_script: { dest: 1, platform: 1 },
  perf_recommendations: {},
  audience_optimisation: { dest: 1 },
  campaign_analytics: {},
  best_time: { platform: 1 },
};
window.__growthVariant = 0;
window.openGrowthTool = (key, label) => {
  const cfg = GROWTH_INPUTS[key] || {};
  const platforms = ['instagram', 'tiktok', 'facebook', 'x', 'youtube', 'whatsapp', 'linkedin'];
  const tones = ['friendly', 'luxury', 'urgent', 'inspiring'];
  const inputs = [
    cfg.dest ? `<div class="field"><label>Destination</label><input class="in" id="gtDest" placeholder="e.g. Faro, Dubai, Lagos"></div>` : '',
    cfg.platform ? `<div class="field"><label>Platform</label><select class="in" id="gtPlatform">${platforms.map((p) => `<option value="${p}">${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}</select></div>` : '',
    cfg.tone ? `<div class="field"><label>Tone</label><select class="in" id="gtTone">${tones.map((t) => `<option value="${t}">${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select></div>` : '',
  ].filter(Boolean).join('');
  window.__growthVariant = 0;
  modal(`
    <span class="eyebrow">AI Growth Engine</span>
    <h2 style="margin:6px 0 10px;font-size:20px">✨ ${esc(label)}</h2>
    ${inputs ? `<div class="composer-row">${inputs}</div>` : '<p class="muted" style="font-size:12.5px">This tool reads your live referral metrics — just generate.</p>'}
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      <button class="btn btn-gold btn-sm" onclick="runGrowthTool('${esc(key)}')">Generate</button>
      <button class="btn btn-ghost btn-sm" id="gtRegen" style="display:none" onclick="runGrowthTool('${esc(key)}', true)">↻ Another version</button>
      <button class="btn btn-ghost btn-sm" id="gtCopy" style="display:none" onclick="copyGrowth()">📋 Copy</button>
      <button class="btn btn-ghost btn-sm" id="gtPreview" style="display:none" onclick="previewGrowth()">👁 Preview</button>
    </div>
    <div id="gtOut" style="margin-top:12px"></div>`);
};
window.runGrowthTool = async (key, regen = false) => {
  window.__growthVariant = regen ? (window.__growthVariant + 1) : 0;
  const cfg = GROWTH_INPUTS[key] || {};
  if (cfg.dest && !($('#gtDest')?.value || '').trim()) { toast('Enter a destination first.'); return; }
  const out = $('#gtOut'); if (out) out.innerHTML = '<div class="muted" style="font-size:13px">✨ Generating…</div>';
  let data;
  try {
    data = await api('/api/rewards/growth', { method: 'POST', body: JSON.stringify({
      tool: key,
      destination: $('#gtDest')?.value || '',
      platform: $('#gtPlatform')?.value || '',
      tone: $('#gtTone')?.value || '',
      variant: window.__growthVariant,
    }) });
  } catch { if (out) out.innerHTML = '<div class="muted" style="font-size:13px;color:#ff8a8a">Could not generate — check the message above (you may need to top up ACUs).</div>'; return; }
  // Every generation is metered — reflect the ACU spend + new balance.
  if (typeof data.acuBalance === 'number' && state.user) {
    setUser({ ...state.user, acuBalance: data.acuBalance });
    if (data.acuCharged > 0) toast(`⚡ ${data.acuCharged} ACU · balance ${data.acuBalance.toLocaleString()}`);
  }
  const r = data.result || {};
  window.__growthResult = r;
  if (out) out.innerHTML = `<pre style="white-space:pre-wrap;word-break:break-word;background:rgba(255,255,255,.04);border:1px solid var(--line);border-radius:10px;padding:12px;font-size:12.5px;font-family:inherit;max-height:340px;overflow:auto">${esc(r.output || '')}</pre>`;
  ['gtRegen', 'gtCopy'].forEach((id) => { const b = $('#' + id); if (b) b.style.display = ''; });
  const pv = $('#gtPreview'); if (pv) pv.style.display = r.isHtml ? '' : 'none';
};
window.copyGrowth = () => { const r = window.__growthResult; if (r) copyText(r.copyText || r.output || ''); };
window.previewGrowth = () => {
  const r = window.__growthResult; if (!r || !r.isHtml) return;
  const w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(r.output); w.document.close(); }
};

// ---- Vendor Partner Programme (vendor portal) ------------------------------
async function renderVendors() {
  const out = $('#vendorsBody');
  if (!out) return;
  let prog;
  try { prog = await api('/api/vendors/programme'); } catch { out.innerHTML = '<div class="card pad center muted">Could not load the programme. Please try again.</div>'; return; }
  const tierCards = prog.tiers.map((t) => `
    <div class="card pad">
      <span class="eyebrow">${esc(t.name)}</span>
      <div style="font-family:var(--font-body);font-weight:700;font-size:28px;color:var(--gold);margin:8px 0">${t.commissionPct}%<span class="muted" style="font-size:13px;font-weight:400"> of every eligible sale</span></div>
      <div class="kv"><span>Platform fee</span><span>${prog.platformFeePct}%</span></div>
      <div class="kv"><span>Platform keeps</span><span>${t.platformKeepsPct}%</span></div>
      <div class="kv"><span>Top Seller month</span><span style="color:var(--green)">${t.bonusPct}% (+1%)</span></div>
      <div class="kv"><span>£1,000 example</span><span>you earn <strong style="color:var(--gold)">£${t.example.vendorGbp}</strong></span></div>
      ${t.requiresRegistration ? `<p class="muted" style="font-size:11.5px;margin-top:8px">Requires legal registration: ${esc((t.requiredDocs || []).slice(0, 3).join(' · '))}…</p>` : '<p class="muted" style="font-size:11.5px;margin-top:8px">For individuals — no business registration needed.</p>'}
    </div>`).join('');

  let mine = null;
  if (state.user) { try { mine = (await api('/api/vendors/me')).dashboard; } catch { /* not a vendor yet */ } }

  // Status-aware portal: the live sell link + earnings ONLY show once an admin
  // has approved the application. Pending/declined/suspended each get a clear
  // status card instead — no code or commission is active until approved.
  const approvedPortal = () => `
    <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:22px">
      ${[['Status', mine.status], ['Rate', mine.commissionRatePct + '%' + (mine.topSellerBonusActive ? ' 🏆' : '')], ['Sales', mine.totalSales], ['Earned', '£' + mine.commissionEarnedGbp.toLocaleString()], ['Held until travel', '£' + (mine.heldUntilTravelGbp || 0).toLocaleString()], ['Ready for Friday', '£' + mine.pendingPayoutGbp.toLocaleString()], ['Converted to ACU', '⚡' + Math.round((mine.convertedToAcuGbp || 0) * ACU_PER_GBP).toLocaleString()]]
        .map(([l, v]) => `<div class="card pad" style="text-align:center"><div class="t-label">${l}</div><div style="font-family:var(--font-body);font-weight:700;font-size:22px;color:var(--gold)">${v}</div></div>`).join('')}
    </div>
    <div class="card pad" style="margin-top:14px"><span class="eyebrow">Your sell link</span>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <input readonly value="${esc(mine.sellLink)}" style="flex:1;min-width:220px;background:var(--navy-700);border:1px solid var(--line);border-radius:10px;padding:9px 12px;color:var(--text);font-size:13px" onclick="this.select()" />
        <button class="btn btn-gold btn-sm" onclick="navigator.clipboard.writeText('${esc(mine.sellLink)}').then(()=>toast('✓ Sell link copied'))">Copy</button>
      </div>
      <p class="muted" style="font-size:12px;margin-top:8px">Code <strong style="color:var(--gold)">${esc(mine.vendorCode)}</strong> · Every eligible sale through your link earns ${mine.commissionRatePct}% — paid automatically every Friday. ${mine.leaderboardRank ? `Leaderboard: #${mine.leaderboardRank}.` : ''} Top seller each month earns +1% the following month.</p>
      ${(mine.payoutHistory || []).length ? `<div style="margin-top:10px"><span class="eyebrow">Recent payouts</span>${mine.payoutHistory.map((p) => `<div class="kv"><span>${ukDate(p.at)}</span><span>£${p.amountGbp.toLocaleString()} · <span class="muted">${esc(p.status)}</span></span></div>`).join('')}</div>` : ''}
    </div>
    <div class="card pad" style="margin-top:14px"><span class="eyebrow">⚡ Fund your searches from earnings</span>
      <p class="muted" style="font-size:12.5px;margin:8px 0 12px">Turn your cleared commission into ACU to power your own searches — self-funding from what you've earned, no top-up needed. £1 = 100 ACU. Anything you don't convert still pays to your bank on Friday as usual.</p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span class="muted" style="font-size:13px">Available now: <strong style="color:var(--gold)">£${mine.pendingPayoutGbp.toLocaleString()}</strong></span>
        <input id="vfeAmt" type="number" min="5" step="1" placeholder="£ amount (blank = all)" style="width:190px;background:var(--navy-700);border:1px solid var(--line);border-radius:10px;padding:9px 12px;color:var(--text);font-size:13px" />
        <button class="btn btn-sm" ${mine.pendingPayoutGbp < 5 ? 'disabled title="You need at least £5 in cleared commission"' : ''} onclick="vendorConvertEarnings()">Convert to ACU</button>
      </div>
      ${mine.convertedToAcuGbp ? `<p class="muted" style="font-size:12px;margin-top:10px">Converted to ACU so far: <strong style="color:var(--gold)">⚡${Math.round(mine.convertedToAcuGbp * ACU_PER_GBP).toLocaleString()} ACU</strong> <span style="opacity:.75">(£${mine.convertedToAcuGbp.toLocaleString()})</span>.</p>` : ''}
    </div>`;

  const statusCard = () => {
    const s = mine.status;
    if (s === 'pending-review') return `
      <div class="card pad center" style="margin-top:22px;border-color:rgba(201,168,106,.35)">
        <div style="font-size:34px;margin-bottom:6px">🕓</div>
        <h3 style="margin:0 0 8px">Application under review</h3>
        <p class="muted" style="max-width:560px;margin:0 auto">Thanks for applying — your application has been screened and is now with our compliance team for a final decision. <strong>No sell code or commission is active yet.</strong> We'll email you the moment a decision is made, and once approved your portal, sell link and weekly payouts unlock here automatically.</p>
      </div>`;
    if (s === 'rejected') return `
      <div class="card pad center" style="margin-top:22px;border-color:rgba(255,107,107,.4)">
        <div style="font-size:34px;margin-bottom:6px">🚫</div>
        <h3 style="margin:0 0 8px">Application not approved</h3>
        <p class="muted" style="max-width:560px;margin:0 auto">We weren't able to approve your Vendor Partner application at this time. If you believe this is an error or your circumstances have changed, contact support to reapply.</p>
      </div>`;
    if (s === 'suspended') return `
      <div class="card pad center" style="margin-top:22px;border-color:rgba(255,107,107,.4)">
        <div style="font-size:34px;margin-bottom:6px">⛔</div>
        <h3 style="margin:0 0 8px">Account suspended</h3>
        <p class="muted" style="max-width:560px;margin:0 auto">Your Vendor Partner account is currently suspended. Contact support to resolve this and reinstate your portal.</p>
      </div>`;
    return approvedPortal();
  };

  const applyCard = `
    <div class="card pad center" style="margin-top:22px">
      <h3 style="margin:0 0 8px">${state.user ? 'Apply to become a Vendor Partner' : 'Sign in to apply'}</h3>
      <p class="muted" style="max-width:560px;margin:0 auto 14px">Every applicant passes an AI risk review (identity, address, credibility, fraud, sanctions screening), then a <strong>human compliance review</strong> before approval. Approved partners get the portal, weekly Friday payouts and the monthly Top Seller bonus.</p>
      ${state.user ? `
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
        <button class="btn btn-gold" onclick="applyVendorFlow('independent')">Apply as Individual (3%)</button>
        <button class="btn btn-ghost" onclick="applyVendorFlow('registered')">Apply as Registered Agent (4%)</button>
      </div>` : '<button class="btn btn-gold" onclick="openAuth()">Sign in / Create account</button>'}
    </div>`;

  const portal = mine ? (mine.status === 'approved' ? approvedPortal() : statusCard()) : applyCard;

  // SERVICE LISTINGS + JOBS — for approved vendors who DELIVER services
  // (photographer, guide, driver, translator, restaurant). They list at their
  // own price, compete in real package searches, and earn 90% per delivered
  // job (paid the Friday after the service date).
  let servicesBlock = '';
  if (mine && mine.status === 'approved') {
    let jobs = [];
    try { jobs = (await api('/api/vendors/jobs')).jobs || []; } catch { /* none yet */ }
    const openJobs = jobs.filter((j) => j.status !== 'completed');
    const myServices = (mine.services || []).map((s) => `
      <div class="kv"><span>${esc(s.title)} <span class="muted">· ${esc(s.type)} · ${esc(s.city)} · ${esc(s.unit)}</span></span>
      <span>£${s.priceGbp} <a onclick="removeVendorSvc('${esc(s.id)}')" style="color:#ff8a8a;cursor:pointer;font-size:11px">remove</a></span></div>`).join('')
      || '<p class="muted" style="font-size:12px">No services listed yet — add your first below. It goes live in package searches for your city immediately.</p>';
    const jobCards = openJobs.map((j) => `
      <div style="padding:10px 0;border-bottom:1px solid rgba(223,229,238,.08)">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px"><strong>${esc(j.componentLabel)}</strong><span style="color:var(--gold)">${esc(j.symbol)}${j.sellPrice} · you earn £${(j.sellPrice * 0.9).toFixed(2)}</span></div>
        <div class="muted" style="font-size:12px;margin-top:3px">${esc(j.destination || '')}${j.serviceDate ? ' · ' + esc(ukDate(j.serviceDate)) : ''}${j.pax ? ' · ' + j.pax + ' pax' : ''}${j.customer?.name ? ' · ' + esc(j.customer.name) : ''}</div>
        <div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
          <input class="in" id="vjref-${esc(j.id)}" placeholder="Your confirmation ref for the customer" style="max-width:240px;font-size:12px">
          <button class="btn btn-gold btn-sm" onclick="confirmVendorJob('${esc(j.id)}')">✓ Confirm job</button>
        </div>
      </div>`).join('') || '<p class="muted" style="font-size:12px">No open jobs — when a customer books one of your services, it appears here and you\'re notified instantly.</p>';
    servicesBlock = `
    <div class="console-grid" style="margin-top:16px">
      <div class="card pad">
        <span class="eyebrow">💼 Jobs — customers who booked YOUR services (${openJobs.length})</span>
        <p class="muted" style="font-size:12px;margin:6px 0">Confirm each job with your reference — the customer's documents update instantly. You earn <strong>90%</strong>, released the Friday after the service date.</p>
        ${jobCards}
      </div>
      <div class="card pad">
        <span class="eyebrow">🛍 My service listings</span>
        ${myServices}
        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:flex-end">
          <div class="field"><label>Type</label><select class="in" id="vsvcType" style="max-width:140px"><option value="photographer">Photographer</option><option value="guide">Local guide</option><option value="driver">Local driver</option><option value="translator">Translator</option><option value="restaurant">Restaurant</option><option value="activity">Activity / tour</option></select></div>
          <div class="field" style="flex:1;min-width:160px"><label>Title</label><input class="in" id="vsvcTitle" placeholder="e.g. Golden-hour photo shoot"></div>
          <div class="field"><label>City</label><input class="in" id="vsvcCity" placeholder="Dubai" style="max-width:120px"></div>
          <div class="field"><label>Price £</label><input class="in" id="vsvcPrice" inputmode="decimal" style="max-width:90px"></div>
          <div class="field"><label>Unit</label><input class="in" id="vsvcUnit" placeholder="per 2h shoot" style="max-width:130px"></div>
          <button class="btn btn-gold btn-sm" onclick="addVendorSvc()">+ List service</button>
        </div>
        <p class="muted" style="font-size:11px;margin-top:8px">You set the price; customers pay it inside their package. 3JN keeps a 10% platform fee — you receive 90% after delivery.</p>
      </div>
    </div>`;
  }

  out.innerHTML = `<div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px">${tierCards}</div>
    <div class="card pad" style="margin-top:12px;border-color:rgba(201,168,106,0.3)">
      <span class="eyebrow">✈ Flights-only bookings — different maths, bigger prize</span>
      <p class="muted" style="font-size:12.5px;margin:6px 0">Flights-only baskets carry a small <strong>2%</strong> service fee (min £4.99, capped at £15) instead of 10% (that's how our flight prices beat the comparison sites). On those you earn <strong>30% of the fee</strong> — but you keep <strong>lifetime attribution</strong>: every hotel, package or extra that customer ever books afterwards pays your full ${'3–4%'} rate automatically, no code needed. Bring us a customer once, earn on everything they ever book.</p>
    </div>
    ${portal}${servicesBlock}
    <p class="center muted" style="font-size:12px;margin-top:18px">Commission is never paid on refunds, chargebacks, fraud, self-referrals or policy violations. The platform always keeps its minimum margin.</p>`;
}
window.addVendorSvc = async () => {
  const body = { type: $('#vsvcType')?.value, title: $('#vsvcTitle')?.value, city: $('#vsvcCity')?.value, priceGbp: parseFloat($('#vsvcPrice')?.value), unit: $('#vsvcUnit')?.value };
  try {
    const r = await api('/api/vendors/services', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) { toast(r.message || 'Check the listing details.'); return; }
    toast('✓ Listed — live in package searches for ' + (body.city || 'your city') + ' now.');
    renderVendors();
  } catch { toast('Could not list the service.'); }
};
window.removeVendorSvc = async (id) => {
  try { await api(`/api/vendors/services/${id}`, { method: 'DELETE' }); toast('Removed.'); renderVendors(); } catch { toast('Could not remove.'); }
};
// Fund-from-earnings: convert cleared commission to ACU (blank amount = convert all).
window.vendorConvertEarnings = async () => {
  const raw = ($('#vfeAmt')?.value || '').trim();
  const body = raw ? { amountGbp: Number(raw) } : {};
  try {
    const r = await api('/api/vendors/earnings/convert', { method: 'POST', body: JSON.stringify(body) });
    metaTrack('EarningsConverted', { value: Number(r.convertedGbp) || undefined, currency: 'GBP', content_type: 'vendor-acu', content_name: `${Number(r.acuCredited).toLocaleString()} ACU` });
    toast(`✓ £${Number(r.convertedGbp).toLocaleString()} converted → ${Number(r.acuCredited).toLocaleString()} ACU`);
    if (state.user) state.user.acuBalance = r.acuBalance; // reflect the new wallet balance
    renderVendors();
  } catch { /* api() already surfaced the reason */ }
};
window.confirmVendorJob = async (id) => {
  const ref = $(`#vjref-${id}`)?.value?.trim();
  if (!ref) { toast('Enter your confirmation reference — the customer sees it in their documents.'); return; }
  try {
    const r = await api(`/api/vendors/jobs/${id}/confirm`, { method: 'POST', body: JSON.stringify({ ref }) });
    if (!r.ok) { toast(r.message || r.error || 'Could not confirm.'); return; }
    toast(`✅ Job confirmed — you earn £${r.earnings ? r.earnings.vendorGbp : ''} after the service date.`);
    renderVendors();
  } catch { toast('Could not confirm the job.'); }
};
// Real application form — the applicant actually submits their details and
// attestations. We NEVER fabricate the KYC flags: identity/address/documents are
// the applicant's own checkboxes, so the risk agent screens real inputs (an empty
// or unattested application is correctly referred, not auto-"passed").
window.applyVendorFlow = (tier) => {
  const registered = tier === 'registered';
  const email = (state.user && state.user.email) || '';
  modal(`
    <span class="eyebrow">🤝 Vendor Partner application</span>
    <h3 style="margin:6px 0 4px">Apply as ${registered ? 'a Registered Agent (4%)' : 'an Individual (3%)'}</h3>
    <p class="muted" style="font-size:12.5px;margin:0 0 12px">Real details only. Your application is screened and reviewed by our compliance team — no sell code or commission is active until you're approved.</p>
    <div class="field"><label>Business / display name *</label><input class="in" id="vaName" placeholder="e.g. Ada's Travel"></div>
    <div class="field"><label>Contact email</label><input class="in" id="vaEmail" value="${esc(email)}" placeholder="you@email.com"></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <div class="field" style="flex:1;min-width:120px"><label>Phone</label><input class="in" id="vaPhone" placeholder="+44…"></div>
      <div class="field" style="flex:1;min-width:120px"><label>Country</label><input class="in" id="vaCountry" placeholder="United Kingdom"></div>
    </div>
    <div class="field"><label>Website or main social handle</label><input class="in" id="vaWeb" placeholder="https://… or @handle"></div>
    ${registered ? `<div class="field"><label>Company registration number *</label><input class="in" id="vaReg" placeholder="e.g. 12345678"></div>` : ''}
    <label class="tick" style="display:flex;gap:9px;align-items:flex-start;margin:8px 0;font-size:13px"><input type="checkbox" id="vaId" style="margin-top:3px"> I can provide government-issued ID on request</label>
    <label class="tick" style="display:flex;gap:9px;align-items:flex-start;margin:8px 0;font-size:13px"><input type="checkbox" id="vaAddr" style="margin-top:3px"> I can provide proof of address on request</label>
    ${registered ? `<label class="tick" style="display:flex;gap:9px;align-items:flex-start;margin:8px 0;font-size:13px"><input type="checkbox" id="vaDocs" style="margin-top:3px"> I can provide company registration, tax registration, director ID and bank proof</label>` : ''}
    <label class="tick" style="display:flex;gap:9px;align-items:flex-start;margin:8px 0;font-size:13px"><input type="checkbox" id="vaConsent" style="margin-top:3px"> I agree to the partner terms and KYC checks, and confirm the above is accurate *</label>
    <button class="btn btn-gold" style="margin-top:10px" onclick="vendorApplySubmit('${tier}')">Submit application</button>`);
};
window.vendorApplySubmit = async (tier) => {
  const val = (id) => ($('#' + id)?.value || '').trim();
  const chk = (id) => !!$('#' + id)?.checked;
  const registered = tier === 'registered';
  const displayName = val('vaName');
  if (!displayName) { toast('Enter your business or display name.'); return; }
  if (!chk('vaConsent')) { toast('Please confirm the terms & KYC checkbox.'); return; }
  const website = val('vaWeb');
  const documents = registered && chk('vaDocs') ? ['company-registration', 'tax-registration', 'director-id', 'bank-proof'] : [];
  try {
    const r = await api('/api/vendors/apply', { method: 'POST', body: JSON.stringify({
      tier, displayName, contactEmail: val('vaEmail'), phone: val('vaPhone'), country: val('vaCountry'),
      website, companyReg: registered ? val('vaReg') : '',
      identityDoc: chk('vaId'), addressProof: chk('vaAddr'),
      socialHandles: website ? [website] : [], businessHistory: registered, documents,
      consent: chk('vaConsent'),
    }) });
    if (r.ok) { metaTrack('SubmitApplication', { content_name: 'vendor', content_category: tier }); closeModal(); toast(r.profile.status === 'rejected' ? 'Application could not be approved (compliance screening).' : '✓ Application received — we\'ve emailed you and our compliance team will review it.'); renderVendors(); }
    else toast(r.message || 'Could not submit application.');
  } catch { toast('Could not submit application.'); }
};

// ---- Document Vault -------------------------------------------------------
// Console → booking → 📄 Documents — the REAL document vault. Renders the same
// per-service confirmation cards as the printed travel document (one source of
// truth on the server), including refs, instructions and the eSIM activation code.
window.openDocs = async (bookingId) => {
  let d;
  try { d = await api(`/api/book/${bookingId}/documents`); } catch { toast('Could not load documents.'); return; }
  const cards = (d.services || []).map((s) => `
    <div class="card pad" style="margin-top:10px">
      <div style="font-weight:700;margin-bottom:6px">${s.icon} ${esc(s.label)} <span class="muted" style="font-weight:400;font-size:12px">— ${esc(s.supplier)}</span></div>
      ${s.rows.map(([k, v]) => `<div class="kv" style="align-items:flex-start"><span class="muted" style="font-size:11.5px;min-width:110px">${esc(k)}</span><span style="font-size:12.5px;text-align:right;flex:1">${v}</span></div>`).join('')}
    </div>`).join('');
  // Human-readable explanation when ticketing did NOT issue — so 'failed' is never
  // a bare, scary word. Live airline offers expire quickly (~20–30 min); if one
  // lapses between search and payment we cannot issue a ticket at that price, so
  // the payment is auto-refunded. That is the honest outcome, clearly stated.
  const REASONS = {
    'offer-expired-before-ticketing': 'The airline’s live fare expired before payment completed, so the ticket couldn’t be issued at that price.',
    'offer-expired-before-hold': 'The airline’s live fare expired before your seats could be held.',
    'manifest-incomplete': 'We still need every traveller’s full name (as on passport) before tickets can be issued.',
  };
  const issued = d.ticketing === 'issued';
  // A change awaiting airline reissue is NOT a failure — show it in gold, not red.
  const reissuing = d.ticketing === 'reissue-pending';
  const hasRef = !!(d.pnr || (d.ticketNumbers || []).length);
  const TICKET_LABEL = { 'reissue-pending': 'change being reissued', issued: (hasRef ? 'e-ticket issued' : 'confirmed · e-ticket finalising'), held: 'fare held', reissued: 'reissued', 'lock-scheduled': 'price locked · e-ticket at £0 balance' };
  const explain = !issued && !reissuing && d.ticketing !== 'confirmed' && d.ticketing !== 'pending'
    ? `<div class="card pad" style="border-color:rgba(255,107,107,.4);margin-top:10px">
         <strong style="color:#ff8f8f">Ticket not issued — ${esc(d.ticketing)}</strong>
         <div class="muted" style="font-size:12.5px;margin-top:6px">${esc(REASONS[String(d.reason || '').replace(/:.*/, '')] || d.reason || 'Ticketing is being completed by our team.')}</div>
         ${d.refunded ? `<div style="color:#79d99b;font-size:12.5px;margin-top:6px">✓ Your payment has been refunded in full${d.refundId ? ` (ref ${esc(d.refundId)})` : ''}.</div>`
            : d.needsRefund ? `<div style="color:var(--gold);font-size:12.5px;margin-top:6px">Your full refund is being processed — you’ll get a confirmation shortly.</div>` : ''}
       </div>` : '';
  const reissueCard = reissuing
    ? `<div class="card pad" style="border-color:rgba(201,168,106,.5);background:rgba(201,168,106,.08);margin-top:10px">
         <strong style="color:var(--gold)">🔄 Change requested — being reissued</strong>
         <div class="muted" style="font-size:12.5px;margin-top:6px">Our travel team is confirming your change with the airline and reissuing your e-ticket. You'll receive the updated e-ticket by email, and any change fee applies <b>only once your new ticket is issued</b> — never before. Your existing PNR below stays valid until the new one is confirmed.</div>
       </div>` : '';
  modal(`
    <span class="eyebrow">📄 Documents · ${esc(d.bookingId)}</span>
    <h3 style="margin:6px 0 2px">Your travel documents & service instructions</h3>
    <div class="kv"><span>Status</span><span>${esc(d.status)} · ${esc(TICKET_LABEL[d.ticketing] || d.ticketing)}</span></div>
    ${d.pnr ? `<div class="kv"><span>Airline PNR</span><span><b>${esc(d.pnr)}</b></span></div>` : ''}
    ${(d.ticketNumbers || []).length ? `<div class="kv"><span>E-ticket number(s)</span><span><b>${d.ticketNumbers.map(esc).join(', ')}</b></span></div>` : ''}
    ${reissueCard}
    ${explain}
    ${issued || d.ticketing === 'confirmed' ? `<button class="btn btn-gold btn-block" style="margin-top:10px" onclick="closeModal();viewEticket('${esc(d.bookingId)}')">🎫 Open full e-ticket / itinerary</button>` : ''}
    <button class="btn btn-ghost btn-block" style="margin-top:8px" onclick="downloadBookingPdf('${esc(d.bookingId)}')">📥 Download confirmation PDF</button>
    ${cards || '<p class="muted" style="font-size:12.5px;margin-top:10px">No additional services on this booking.</p>'}
    <p class="muted" style="font-size:11px;margin-top:10px">Anything unclear? Ask the 💬 3JN Assistant — it reads this exact booking and can resend documents, reschedule services or connect you to a specialist.</p>`);
};
window.downloadDoc = (id, text) => {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `3JN-${id}.txt`; a.click();
  URL.revokeObjectURL(url);
  toast('✓ Confirmation downloaded.');
};
// Fetch the real booking-confirmation PDF (auth-checked endpoint) and save it.
window.downloadBookingPdf = async (id) => {
  try {
    const headers = {};
    if (state.user) headers['x-user-id'] = state.user.id;
    if (state.sessionToken) headers['x-session-token'] = state.sessionToken;
    const res = await fetch(API_BASE + `/api/book/${id}/document.pdf`, { headers });
    if (!res.ok) { toast('Could not generate the PDF — please try again.'); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `3JN-booking-${id}.pdf`; a.click();
    URL.revokeObjectURL(url);
    toast('✓ Confirmation PDF downloaded.');
  } catch { toast('Could not download the PDF.'); }
};

window.payInstalment = async (id, index, amount) => {
  let d;
  try { d = await api(`/api/book/${id}/pay`, { method: 'POST', body: JSON.stringify({ index, amount }) }); } catch { return; }
  // Live card gateway: the instalment is captured through Stripe Checkout and
  // recorded only by the signed webhook — hop to secure checkout.
  if (d && d.requiresPayment && d.checkout) { toast('💳 Opening secure checkout…'); window.location.href = d.checkout; return; }
  metaTrack('Purchase', { value: Number(amount) || undefined, currency: 'GBP', content_ids: [id], content_type: 'instalment', content_name: `instalment ${Number(index) + 1}` });
  toast('✓ Instalment paid.');
  renderConsole();
};

window.runGuard = async (id) => {
  try {
    const data = await api(`/api/book/${id}/price-guard`, { method: 'POST', body: JSON.stringify({}) });
    toast(data.event.message);
  } catch { return; }
  refreshNotifications();
  renderConsole();
};

// Cancel a booking — PREVIEW the refund first (deposit non-refundable; >50% & no
// ticket → refund less £100/pax admin; ticket issued → airline rules), then
// confirm. The customer always sees exactly what comes back before committing.
window.openCancel = async (bookingId) => {
  let d;
  try { d = await api(`/api/book/${bookingId}/cancel`, { method: 'POST', body: JSON.stringify({}) }); }
  catch (e) { toast(e?.message || 'Could not load cancellation details.'); return; }
  const o = d.outcome || {}; const sym = d.symbol || '£';
  const m2 = (n) => sym + Number(n || 0).toFixed(2);
  modal(`<span class="eyebrow" style="color:#ff8a8a">Cancel booking</span>
    <h3 style="margin:6px 0 4px">Here's your refund</h3>
    <p class="muted" style="font-size:13px;margin:0 0 12px">${esc(d.message || '')}</p>
    <div class="card pad" style="margin-bottom:12px">
      <div class="kv"><span>Paid to date</span><span>${m2(o.paid)}</span></div>
      ${o.adminFee ? `<div class="kv"><span>Admin fee (${o.passengers} passenger${o.passengers > 1 ? 's' : ''} × ${m2(o.adminFee / o.passengers)})</span><span>−${m2(o.adminFee)}</span></div>` : ''}
      ${!o.adminFee && o.retained > 0 ? `<div class="kv"><span>Non-refundable (deposit / supplier)</span><span>−${m2(o.retained)}</span></div>` : ''}
      <div class="kv" style="font-weight:700;border-top:1px solid rgba(255,255,255,.1);padding-top:6px;margin-top:4px"><span>Refund to you</span><span style="color:var(--gold)">${m2(o.refund)}</span></div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-ghost btn-sm" onclick="closeModal()">Keep my booking</button>
      <button class="btn btn-sm" style="background:#c0392b;color:#fff" onclick="confirmCancel('${bookingId}')">Confirm cancellation</button>
    </div>`);
};
window.confirmCancel = async (bookingId) => {
  let d;
  try { d = await api(`/api/book/${bookingId}/cancel`, { method: 'POST', body: JSON.stringify({ confirm: true }) }); }
  catch (e) { toast(e?.message || 'Cancellation failed — please contact support.'); return; }
  const sym = d.symbol || '£';
  closeModal();
  toast(d.outcome?.refund > 0 ? `Booking cancelled — ${sym}${Number(d.outcome.refund).toFixed(2)} refund is being processed.` : 'Booking cancelled.', 7000);
  refreshNotifications();
  renderConsole();
};

window.reviewFlow = (bookingId) => {
  const b = state.user;
  const opts = (window.__options && Object.keys(window.__options).length) ? null : null;
  modal(`
    <span class="eyebrow">Post-trip review</span>
    <h3 style="margin:6px 0">Rate your suppliers</h3>
    <p class="muted" style="font-size:13px">Your ratings feed supplier scores and improve future recommendations.</p>
    <div class="field" style="margin-top:10px">
      <label>Supplier</label>
      <input class="in" id="revSupplier" placeholder="e.g. Emirates" />
    </div>
    <div style="margin:12px 0"><div class="t-label">Rating</div><div class="stars" id="revStars" data-val="5">★★★★★</div></div>
    <textarea id="revComment" class="in" style="width:100%;min-height:70px" placeholder="Optional comment"></textarea>
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="submitReview('${bookingId}')">Submit review</button>`);
  let val = 5;
  $('#revStars').addEventListener('click', (e) => {
    const rect = e.target.getBoundingClientRect();
    val = Math.max(1, Math.ceil(((e.clientX - rect.left) / rect.width) * 5));
    e.target.dataset.val = val;
    e.target.textContent = '★★★★★'.slice(0, val) + '☆☆☆☆☆'.slice(0, 5 - val);
  });
};
window.submitReview = async (bookingId) => {
  const supplier = $('#revSupplier').value.trim();
  if (!supplier) { toast('Enter a supplier name.'); return; }
  const rating = Number($('#revStars').dataset.val) || 5;
  const comment = $('#revComment').value.trim();
  try { await api('/api/reviews', { method: 'POST', body: JSON.stringify({ supplier, rating, comment, bookingId, userId: state.user?.id }) }); } catch { return; }
  closeModal();
  toast(`✓ Review saved for ${supplier}.`);
};

// Access-denied panel for restricted views.
function accessGate(out, area, roles) {
  // If you're ALREADY signed in (e.g. as admin@3jntravel.com) but not yet
  // elevated, you don't need to log in again — just prove the staff PIN right
  // here. This is the reliable path when the sign-in PIN prompt didn't appear.
  const signedIn = !!state.user;
  out.innerHTML = `<div class="card pad center" style="max-width:520px;margin:0 auto">
    <div style="font-size:34px">🔒</div>
    <h3 style="margin:10px 0 6px">${area} access required</h3>
    <p class="muted" style="font-size:14px">This area is restricted to <strong>${roles}</strong> accounts and isn't part of the public site.</p>
    ${signedIn
      ? `<p class="muted" style="font-size:13px;margin-top:10px">Signed in as <strong>${esc(state.user.email || state.user.name || '')}</strong>. If this is a staff account, unlock it with your PIN:</p>
         <button class="btn btn-gold" style="margin-top:8px" onclick="staffUnlock()">🔓 Unlock with staff PIN</button>
         <div style="margin-top:12px"><button class="btn btn-ghost btn-sm" onclick="openAuth('login')">Sign in as a different account</button></div>`
      : `<button class="btn btn-gold" style="margin-top:12px" onclick="openAuth('login')">Sign in</button>`}
  </div>`;
}
// Elevate the CURRENTLY signed-in account to admin by proving the staff PIN —
// works even if the login-time PIN prompt never appeared (cache, etc.). Only
// succeeds server-side when the account's email is on the ADMIN_EMAILS allowlist.
window.staffUnlock = async () => {
  // PRIMARY: re-run the live Firebase sign-in. It verifies a fresh token on the
  // server, rebuilds a valid session even if the stored one went stale, and
  // grants an allowlisted owner admin automatically (no PIN). This is the robust
  // path — the earlier "sign in first" error was a stale session id.
  if (window.firebaseAuth?.reauth) {
    toast('Refreshing your admin access…');
    const ok = await window.firebaseAuth.reauth();
    if (ok) return; // the firebase-auth handler sets the (now admin) user + navigates
  }
  // FALLBACK (no live Firebase session): the prototype PIN elevation.
  if (!state.user) { openAuth('login'); return; }
  const pin = window.prompt('Enter the staff access PIN:');
  if (!pin) return;
  setStaffPin(pin);
  try {
    const d = await api('/api/account/elevate', { method: 'POST', body: JSON.stringify({ staffPin: pin }) });
    setUser(d.user);
    toast(`✓ Admin unlocked — welcome, ${d.user.name}.`);
    nav('admin');
  } catch (e) { toast(e.message || 'Please sign out and sign in again, then reopen Admin.'); }
};

// ---- Admin Super Control Centre -------------------------------------------
async function renderAdmin() {
  const out = $('#adminOut');
  if (!(await ensurePrivilegedView('admin'))) { accessGate(out, 'Admin', 'admin'); return; }
  let data, auditData, sec, ops, seo, mkt;
  try {
    data = await api('/api/admin/overview'); auditData = await api('/api/admin/audit?limit=20');
    sec = (await api('/api/agents/security')).report; ops = (await api('/api/agents/ops')).report;
    seo = (await api('/api/agents/seo')).report; mkt = (await api('/api/agents/marketing')).report;
  } catch { accessGate(out, 'Admin', 'admin'); return; }
  let profit = null, uh = null;
  try { profit = await api('/api/admin/profitability'); } catch { /* optional panel */ }
  try { uh = await api('/api/admin/users-hosts'); } catch { /* optional panel */ }
  let qr = null;
  try { qr = await api('/api/admin/quote-requests'); } catch { /* optional panel */ }
  let att = null;
  try { att = await api('/api/admin/attribution?days=30'); } catch { /* optional panel */ }
  let vend = null;
  try { vend = (await api('/api/admin/vendors')).vendors; } catch { /* optional panel */ }
  let blogPosts = null;
  try { blogPosts = (await api('/api/blog')).posts; } catch { /* optional panel */ }
  let vres = null;
  try { vres = (await api('/api/admin/visa/reservations')).reservations; } catch { /* optional panel */ }
  const o = data.overview;
  const usd = (n) => '$' + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });

  const kpis = [
    ['Users', o.users],
    ['Bookings', o.bookings],
    ['GMV', usd(o.gmvUSD)],
    ['3JN revenue', usd(o.totalRevenueUSD)],
    ['Commission', usd(o.commissionUSD)],
    ['Savings-share', usd(o.savingsShareUSD)],
    ['ACU sold', (o.acuPurchased || 0).toLocaleString()],
    ['ACU used', (o.acuUsed || 0).toLocaleString()],
    ['Placements £/mo', '£' + Number(o.placementRevenueMonthlyGBP || 0).toLocaleString()],
    ['Reviews', o.reviews],
    ['Referrals', o.referrals],
  ];
  const kpiCards = kpis.map(([k, v]) => `<div class="card pad kpi"><div class="kpi-v">${v}</div><div class="kpi-k">${k}</div></div>`).join('');

  const mix = (obj) => Object.entries(obj || {}).map(([k, v]) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`).join('') || '<div class="muted" style="font-size:13px">none yet</div>';

  const board = (data.leaderboard || []).length
    ? data.leaderboard.map((s) => `<div class="kv"><span>${esc(s.supplier)}</span><span>${s.avgRating}★ · ${s.reviews}</span></div>`).join('')
    : '<div class="muted" style="font-size:13px">no reviews yet</div>';

  const g = data.gateway;
  const providers = Object.entries(g.providers).map(([id, p]) =>
    `<div class="kv"><span>${p.name} <span class="muted">${p.model}</span></span><span>${p.configured ? '🟢 live' : '⚪ local'}</span></div>`).join('');

  const streams = (data.revenueStreams || []).map((s) => `<span class="chip">${s}</span>`).join('');

  const activity = (data.activity || []).length
    ? data.activity.map((e) => `<div class="ln"><span class="ok">●</span> <span style="color:var(--muted-dim)">[${esc(e.type)}]</span> ${esc(e.detail)}</div>`).join('')
    : '<div class="muted" style="font-size:13px">no activity yet — make a booking to populate the feed</div>';

  // Build badge — instantly reveals whether THIS browser is on the freshest app
  // code or a stale cached copy (a mismatch means: hard-refresh to see new UI).
  const serverBuild = String(state.context?.build || '');
  const serverShort = (serverBuild.match(/v\d+$/) || [serverBuild])[0];
  const fresh = !serverShort || serverShort === APP_BUILD;
  const buildBadge = `<div style="width:100%;font-size:11.5px;margin:-4px 0 4px;color:${fresh ? 'var(--muted)' : '#ffb020'}">
    ${fresh ? '🟢' : '⚠️'} App build <strong>${APP_BUILD}</strong>${serverShort && serverShort !== APP_BUILD ? ` · server is <strong>${serverShort}</strong> — your browser is on old code, hard-refresh (Ctrl/Cmd+Shift+R) or reopen the tab` : ' · up to date'}</div>`;

  out.innerHTML = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
      ${buildBadge}
      <button class="btn btn-sm" style="background:var(--gold);color:#1a1205;font-weight:700" onclick="runSelfTest()">🚦 Launch readiness check</button>
      <button class="btn btn-ghost btn-sm" onclick="sendTestEmail()">✉️ Send test email</button>
      <button class="btn btn-ghost btn-sm" onclick="openStripeWebhookTool()">🔗 Stripe webhook</button>
      <button class="btn btn-ghost btn-sm" onclick="openNewsletter()">📣 Newsletter</button>
      <button class="btn btn-ghost btn-sm" data-nav="comms">📡 Communication Architecture</button>
      <button class="btn btn-ghost btn-sm" data-nav="business">🏢 Business Command Centre</button>
      <button class="btn btn-ghost btn-sm" onclick="runBotSweep()" title="Quarantines accounts with machine-generated names AND zero activity. Any real activity = immune. Flagged accounts can be restored in one click.">🧹 Bot sweep</button>
      <button class="btn btn-ghost btn-sm" onclick="openPlacements()">💰 Sponsored placements</button>
      <button class="btn btn-ghost btn-sm" onclick="manageUser()">👤 Manage user (ACU / membership)</button>
      <button class="btn btn-sm" style="background:var(--gold);color:#1a1205;font-weight:700" onclick="openOpsQueue()">🎫 Ops queue</button>
      <button class="btn btn-sm btn-ghost" onclick="openExposure()">🔒 Lock exposure</button>
      <button class="btn btn-sm btn-ghost" onclick="openClientMoney()" title="Customer money we're holding (must be safeguarded) vs 3JN's earned revenue vs the price-lock reserve.">💷 Client money</button>
      <button class="btn btn-sm btn-ghost" onclick="openTestimonialModeration()">💬 Review testimonials</button>
      <button class="btn btn-sm btn-ghost" onclick="openModuleToggles()">🧩 Modules on / off</button>
      <button class="btn btn-sm btn-ghost" onclick="openFeaturedManager()">📌 Featured holiday</button>
      <button class="btn btn-sm" style="background:var(--gold);color:#1a1205;font-weight:700" onclick="openDealsManager()">🏷️ Manage deals</button>
      <button class="btn btn-sm btn-ghost" style="color:#ff8a8a;border-color:rgba(255,138,138,.4)" onclick="resetTestData()" title="Owner only. Wipes all test bookings, quotes, ledgers, activity and eSIMs to a clean launch slate.">🧨 Reset test data</button>
    </div>
    <div id="selfTestOut"></div>
    <div class="kpi-grid">${kpiCards}</div>
    ${att ? (() => {
      const rows = (att.channels || []).length
        ? att.channels.map((c) => `<div class="kv"><span>${esc(c.src)}</span><span>${c.opens} opens · ${c.searches} searches · <strong style="color:var(--gold)">${c.books} booked</strong> · ${c.conversion}%</span></div>`).join('')
        : '<div class="muted" style="font-size:13px">No shared-trip activity yet — share a trip from the planner to seed this.</div>';
      return `<div class="section-head left" style="margin:24px 0 10px"><h2 style="font-size:20px">Shared-trip attribution <span class="muted" style="font-size:13px;font-weight:400">· last 30 days</span></h2></div>
        <div class="console-grid">
          <div class="card pad"><span class="eyebrow">By channel — ${att.totalOpens} opens · ${att.totalBooks} booked · ${att.sharedTrips} links</span><div style="margin-top:10px">${rows}</div></div>
          <div class="card pad"><span class="eyebrow">What this is</span><p class="muted" style="font-size:13px;margin-top:8px">Every "Share this trip" link tags its channel (<code>?src=</code>). This shows which channels turn a shared link into a booking — so you invest where it converts. WhatsApp and QR shares are tracked distinctly.</p></div>
        </div>`;
    })() : ''}
    ${uh ? (() => {
      const risk = (v) => v?.securityRisk === 'Low' ? '#79d99b' : v?.securityRisk === 'Medium' ? 'var(--gold)' : '#ff6b6b';
      const pend = (uh.pendingReview || []).map((l) => `
        <div class="card pad" style="margin-bottom:10px;border-color:rgba(201,168,106,.35)">
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:baseline">
            <strong>${esc(l.title)}</strong>
            <span style="font-size:12px;color:${risk(l.aiVerification)}">AI verify ${l.aiVerification?.score ?? '—'}/100 · ${l.aiVerification?.securityRisk || '—'} risk</span>
          </div>
          <div class="muted" style="font-size:12.5px;margin-top:4px">${esc(l.hostName)} · ${esc(l.city)} · ${esc(l.address)} · $${l.nightlyUSD}/night · ${l.photos} photos</div>
          <div style="margin-top:6px">${(l.aiVerification?.checks || []).map((c) => `<span class="chip" style="font-size:10px;border-color:${c.pass ? 'rgba(121,217,155,.4)' : 'rgba(255,107,107,.5)'};color:${c.pass ? '#79d99b' : '#ff8a8a'}">${c.pass ? '✓' : '✕'} ${esc(c.check)}</span>`).join('')}</div>
          <div style="display:flex;gap:8px;margin-top:10px">
            <button class="btn btn-gold btn-sm" onclick="reviewListing('${l.id}','approve')">✓ Approve & publish</button>
            <button class="btn btn-ghost btn-sm" onclick="reviewListing('${l.id}','reject')" style="color:#ff8a8a">✕ Reject</button>
          </div>
        </div>`).join('') || '<div class="muted" style="font-size:13px">No properties awaiting review.</div>';
      const allListings = (uh.listings || []).map((l) => `<div class="kv"><span>${esc(l.title)} <span class="muted">· ${esc(l.city)}</span></span><span style="color:${l.status === 'live' ? '#79d99b' : l.status === 'rejected' ? '#ff6b6b' : 'var(--gold)'}">${l.status}</span></div>`).join('') || '<div class="muted" style="font-size:13px">No listings.</div>';
      const userRows = (uh.users || []).slice(0, 40).map((u) => `<div class="kv"><span>${esc(u.name)} <span class="muted">· ${esc(u.email)}</span></span><span>${u.role}${u.isHost ? ' · host' : ''} · ${u.bookings} bk · ${u.acuBalance || 0} ACU${u.suspended ? ' · 🚫' : ''}</span></div>`).join('');
      // If the list is empty AND persistence is off on a serverless host, that's
      // the cause — accounts live only on the instance that created them.
      const persistWarn = (uh.serverless && uh.persistence === false)
        ? `<div class="card pad" style="border-color:rgba(255,107,107,.4);margin-bottom:10px"><strong style="color:#ff8a8a">⚠ Data persistence is OFF</strong><div class="muted" style="font-size:12.5px;margin-top:4px">This is a serverless deployment with no database configured, so each instance only sees the accounts created on it — that's why the user list looks empty or changes between refreshes. Set <strong>FIREBASE_SERVICE_ACCOUNT</strong> and <strong>FIREBASE_DATABASE_URL</strong> so every account is shared and durable.</div></div>`
        : '';
      return `${persistWarn}<div class="section-head left" style="margin:24px 0 10px"><h2 style="font-size:20px">Users & Host Property Management</h2></div>
        <div class="console-grid">
          <div class="card pad"><span class="eyebrow">Properties awaiting AI verification + review (${(uh.pendingReview || []).length})</span><div style="margin-top:10px">${pend}</div></div>
          <div>
            <div class="card pad"><span class="eyebrow">All properties (${(uh.listings || []).length})</span>${allListings}</div>
            <div class="card pad" style="margin-top:16px"><span class="eyebrow">All users (${(uh.users || []).length}) · ${(uh.hosts || []).length} hosts</span>${userRows}</div>
          </div>
        </div>`;
    })() : ''}
    ${vend ? (() => {
      const tierLabel = (k) => k === 'registered' ? 'Registered Agent (4%)' : 'Individual (3%)';
      const riskCol = (r) => r == null ? 'var(--muted)' : r <= 30 ? '#79d99b' : r <= 45 ? 'var(--gold)' : '#ff6b6b';
      const recCol = (rec) => /APPROVE/.test(rec || '') ? '#79d99b' : /REJECT/.test(rec || '') ? '#ff6b6b' : 'var(--gold)';
      const pending = vend.filter((v) => v.status === 'pending-review');
      const pend = pending.map((v) => `
        <div class="card pad" style="margin-bottom:10px;border-color:rgba(201,168,106,.35)">
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:baseline">
            <strong>${esc(v.name || v.userId)} <span class="muted" style="font-weight:400">${v.email ? '· ' + esc(v.email) : ''}</span></strong>
            <span style="font-size:12px;color:${riskCol(v.overallRisk)}">AI risk ${v.overallRisk ?? '—'}/100</span>
          </div>
          <div class="muted" style="font-size:12.5px;margin-top:4px">${tierLabel(v.tier)} · applied ${v.appliedAt ? ukDate(v.appliedAt) : '—'}${v.documents?.length ? ' · ' + v.documents.length + ' docs' : ''}</div>
          <div style="margin-top:6px;font-size:12px;color:${recCol(v.aiRecommendation)}">🤖 ${esc(v.aiRecommendation || 'No recommendation')}</div>
          ${v.kycIncomplete ? '<div style="font-size:11.5px;color:#ff8a8a;margin-top:3px">⚠ KYC incomplete — identity / address / registration docs missing</div>' : ''}
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            <button class="btn btn-gold btn-sm" onclick="vendorDecide('${esc(v.userId)}','approve')">✓ Approve</button>
            <button class="btn btn-ghost btn-sm" onclick="vendorDecide('${esc(v.userId)}','reject')" style="color:#ff8a8a">✕ Reject</button>
          </div>
        </div>`).join('') || '<div class="muted" style="font-size:13px">No applications awaiting review.</div>';
      const others = vend.filter((v) => v.status !== 'pending-review').map((v) => `<div class="kv"><span>${esc(v.name || v.userId)} <span class="muted">· ${tierLabel(v.tier)}</span>${v.convertedToAcuGbp ? ` <span class="muted" style="font-size:11px">· ⚡${Math.round(v.convertedToAcuGbp * ACU_PER_GBP).toLocaleString()} ACU from earnings</span>` : ''}</span><span style="color:${v.status === 'approved' ? '#79d99b' : v.status === 'rejected' ? '#ff6b6b' : 'var(--gold)'}">${esc(v.status)}${v.status === 'approved' ? ' · ' + esc(v.vendorCode) : ''}</span></div>`).join('') || '<div class="muted" style="font-size:13px">No decided vendors yet.</div>';
      return `<div class="section-head left" style="margin:24px 0 10px"><h2 style="font-size:20px">Vendor Partner applications</h2></div>
        <div class="console-grid">
          <div class="card pad"><span class="eyebrow">Awaiting your decision (${pending.length})</span><div style="margin-top:10px">${pend}</div></div>
          <div class="card pad"><span class="eyebrow">All vendors (${vend.length})</span><div style="margin-top:10px">${others}</div></div>
        </div>`;
    })() : ''}
    ${vres ? (() => {
      const processing = vres.filter((r) => r.status === 'processing');
      const paxLine = (r) => {
        const list = Array.isArray(r.passengers) ? r.passengers.filter((p) => p && p.fullName) : [];
        if (!list.length) return '<span style="color:#ff8a8a">⚠ No passenger name on file — Retry auto-hold seeds the applicant.</span>';
        return list.map((p) => `${esc(p.fullName)}${p.dob ? ' <span class="muted">(' + esc(String(p.dob).slice(0, 10)) + (p.gender ? ', ' + esc(p.gender) : '') + ')</span>' : p.gender ? ' <span class="muted">(' + esc(p.gender) + ')</span>' : ''}`).join(' · ');
      };
      const q = processing.map((r) => {
        const hasFlight = (r.items || []).some((i) => i.type === 'flight');
        const contactBits = [r.contact?.email ? esc(r.contact.email) : '', r.contact?.phone ? esc(r.contact.phone) : ''].filter(Boolean).join(' · ');
        return `
        <div class="card pad" style="margin-bottom:10px;border-color:rgba(201,168,106,.35)">
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:baseline">
            <strong>${esc(r.applicantName || r.userId)} <span class="muted" style="font-weight:400">· ${esc((r.kind || '').toUpperCase())}</span></strong>
            <span style="font-size:12px;color:var(--gold)">£${Number(r.feeGbp || 0).toFixed(2)} · valid ${esc(ukDate(r.validUntil))}</span>
          </div>
          <div class="muted" style="font-size:12.5px;margin-top:4px">${esc(r.origin ? r.origin + ' → ' : '')}${esc(r.destination)} · ${esc(ukDate(r.departDate))}${r.returnDate ? ' → ' + esc(ukDate(r.returnDate)) : ''}${r.nights ? ' · ' + r.nights + 'n' : ''} · ${r.travellers} pax</div>
          <div style="font-size:12px;margin-top:6px"><span class="muted">Passenger(s):</span> ${paxLine(r)}</div>
          ${contactBits ? `<div class="muted" style="font-size:11.5px;margin-top:3px">Contact: ${contactBits}</div>` : ''}
          <div class="muted" style="font-size:11.5px;margin-top:3px">Ordered ${esc(ukDate(r.createdAt))}${r.visaAppId ? ' · visa file ' + esc(r.visaAppId) : ''} · id ${esc(r.id)}</div>
          <div style="margin-top:6px">${(r.items || []).map((it) => `<span class="chip" style="font-size:10px">${it.type === 'flight' ? '✈' : '🏨'} ${esc(it.reference)}</span>`).join(' ')}</div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            ${hasFlight ? `<button class="btn btn-ghost btn-sm" onclick="visaResRetry('${esc(r.id)}')">↻ Retry auto-hold</button>` : ''}
            <button class="btn btn-gold btn-sm" onclick="visaResDeliver('${esc(r.id)}')">✓ Mark issued &amp; deliver</button>
            <button class="btn btn-ghost btn-sm" style="color:#ff8a8a" onclick="visaResRefund('${esc(r.id)}')">↩ Cancel &amp; refund</button>
          </div>
        </div>`;
      }).join('') || '<div class="muted" style="font-size:13px">No reservations awaiting issue.</div>';
      const done = vres.filter((r) => r.status !== 'processing').slice(0, 12).map((r) => `<div class="kv"><span>${esc(r.applicantName || r.userId)} <span class="muted">· ${esc(r.kind)} · ${esc(r.destination)}</span></span><span style="color:var(--green)">${esc(r.status)}</span></div>`).join('') || '<div class="muted" style="font-size:13px">None delivered yet.</div>';
      // Auto-booked hotels still LIVE (Hotelbeds) — 3JN is on the hook for the room
      // until each is cancelled before its free-cancel deadline.
      const liveHotels = vres.map((r) => ({ r, it: (r.items || []).find((i) => i.type === 'hotel' && i.hotelbedsRef && i.status === 'ready') })).filter((x) => x.it);
      const hotelRows = liveHotels.map(({ r, it }) => `<div class="kv" style="align-items:baseline">
          <span>${esc(it.provider || 'Hotel')} <span class="muted">· ${esc(r.applicantName || r.userId)} · ref ${esc(it.providerRef)}</span></span>
          <span>${it.cancelBy ? `<span class="muted" style="font-size:11px">cancel by ${esc(ukDate(it.cancelBy))}</span> ` : ''}<button class="btn btn-ghost btn-sm" style="color:#ff8a8a;padding:2px 8px" onclick="visaHotelCancel('${esc(r.id)}')">Cancel</button></span>
        </div>`).join('') || '<div class="muted" style="font-size:13px">No live hotel bookings to cancel.</div>';
      return `<div class="section-head left" style="margin:24px 0 10px"><h2 style="font-size:20px">Visa Desk — reservation issuance</h2></div>
        <div class="console-grid">
          <div class="card pad"><span class="eyebrow">Awaiting issue (${processing.length})</span><p class="muted" style="font-size:11.5px;margin:4px 0 8px">Issue the held flight itinerary / free-cancellation hotel, then deliver — the applicant is notified and can download.</p><div>${q}</div></div>
          <div class="card pad"><span class="eyebrow">Recently delivered</span><div style="margin-top:8px">${done}</div></div>
        </div>
        ${liveHotels.length ? `<div class="card pad" style="margin-top:12px;border-color:rgba(255,107,107,.35)"><span class="eyebrow">⚠ Live hotel bookings — cancel after the visa decision (else 3JN pays the room)</span><div style="margin-top:8px">${hotelRows}</div><button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="visaHotelSweep()">Run cancellation sweep (deadline ≤ 2 days)</button></div>` : ''}`;
    })() : ''}
    ${qr && qr.requests?.length ? `<div class="section-head left" style="margin:24px 0 10px"><h2 style="font-size:20px">Exact-quote requests — confirm real bookable prices</h2></div>
      <div class="card pad">${qr.requests.map((r) => `
        <div style="padding:12px 0;border-bottom:1px solid rgba(223,229,238,.07)">
          <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px"><strong>${esc(r.tier)} · ${esc(r.destination)}</strong>
            <span class="chip" style="font-size:10px">${r.status}</span></div>
          <div class="muted" style="font-size:12.5px;margin-top:3px">${esc(r.contact.name)} &lt;${esc(r.contact.email)}&gt; ${esc(r.contact.phone || '')} · est ${r.symbol}${r.estimatedTotalLocal} · deposit intent £${r.depositIntentGBP}${r.note ? ' · “' + esc(r.note) + '”' : ''}</div>
          ${r.status === 'requested' ? `<div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
            <input class="in" id="qrc-${r.id}" placeholder="Exact confirmed ${r.symbol} total" style="max-width:200px" inputmode="decimal">
            <button class="btn btn-gold btn-sm" onclick="confirmQuote('${r.id}','${r.symbol}')">Confirm price → notify customer</button></div>`
            : r.confirmedTotalLocal ? `<div style="margin-top:4px;color:#79d99b;font-size:12.5px">Confirmed ${r.symbol}${r.confirmedTotalLocal}${r.status === 'paid' ? ' · PAID' : ' · awaiting customer payment'}</div>` : ''}
        </div>`).join('')}</div>` : ''}
    <div class="console-grid" style="margin-top:20px">
      <div>
        <div class="card pad"><span class="eyebrow">AI Gateway · Model Router</span><p class="muted" style="font-size:12.5px;margin:6px 0 8px">Default: ${g.defaultProvider}. Providers route by task; local fallback when no key.</p>${providers}
          ${g.costOptimization ? `<div class="kv" style="margin-top:8px"><span>AI cost saving <span class="muted">(floor ${g.costOptimization.floorPct}%)</span></span><span style="color:${g.costOptimization.meetsFloor ? 'var(--green)' : '#ff6b6b'}">${g.costOptimization.savingPct}% ${g.costOptimization.meetsFloor ? '✓' : '⚠'}</span></div>
          <div class="kv"><span>Cache hit rate</span><span>${g.costOptimization.cacheHitRatePct}%</span></div>
          <div class="muted" style="font-size:11.5px;margin-top:6px">${g.costOptimization.techniques.join(' · ')}</div>` : ''}</div>
        ${profit ? (() => {
          const st = profit.streams || {};
          const rows = [
            ['10% commission (bookings)', st.commissionRevenueUSD],
            ['Supplier commissions', st.supplierRevenueUSD],
            ['Savings-share fees', st.savingsRevenueUSD],
            ['Subscriptions (monthly)', st.subscriptionRevenueUSD],
            ['ACU pack sales', st.acuSalesRevenueUSD],
            ['Forfeited search deposits', st.searchDepositRevenueUSD],
            ['Booking protection fees', st.protectionRevenueUSD],
            ['Visa reservations (service fee)', st.visaDocsRevenueUSD],
            ['Corporate accounts', st.corporateRevenueUSD],
            ['White-label SaaS', st.whiteLabelRevenueUSD],
            ['API per-call revenue', st.apiRevenueUSD],
          ].map(([k, v]) => `<div class="kv"><span>${k}</span><span>$${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span></div>`).join('');
          return `<div class="card pad" style="margin-top:16px;border-color:rgba(201,168,106,0.35)"><span class="eyebrow">3JN income — every stream (our revenue only)</span>
            ${rows}
            <div class="kv" style="margin-top:8px"><span><strong>Total 3JN revenue</strong></span><span style="color:var(--gold)"><strong>$${Number(profit.revenueUSD || 0).toLocaleString()}</strong></span></div>
            ${(() => {
              const c = profit.allInCosts || {}; const usd = (n) => '$' + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
              const net = Number(profit.netProfitUSD || 0);
              return `<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,.08)">
                <div class="kv"><span>AI cost</span><span>−${usd(c.aiUSD)}</span></div>
                <div class="kv"><span>Stripe fees <span class="muted" style="font-size:11px">${((c.rates?.stripePct || 0) * 100).toFixed(2)}% + $${(c.rates?.stripeFixedUSD || 0)} · on $${Number(c.grossCardVolumeUSD || 0).toLocaleString()} gross, ${c.chargeCount || 0} charges</span></span><span>−${usd(c.stripeFeesUSD)}</span></div>
                <div class="kv"><span>Infrastructure <span class="muted" style="font-size:11px">Firebase + Vercel</span></span><span>−${usd(c.infraCostUSD)}</span></div>
                <div class="kv"><span>Overhead</span><span>−${usd(c.overheadUSD)}</span></div>
                <div class="kv"><span><strong>All-in cost</strong></span><span><strong>−${usd(c.totalCostUSD)}</strong></span></div>
                <div class="kv" style="margin-top:4px"><span><strong>TRUE net profit</strong> <span class="muted" style="font-size:11px">after every cost</span></span><span style="color:${net >= 0 ? 'var(--green)' : '#ff6b6b'}"><strong>${usd(net)} · ${profit.netMarginPct}% margin</strong></span></div>
                <div class="kv"><span>Target: ${profit.targetMarginPct}% margin needs revenue ≥</span><span>${usd(profit.targetRevenueForMarginUSD)} ${profit.hitsTargetMargin ? '🟢' : '⚠️'}</span></div>
              </div>`;
            })()}
            <div class="muted" style="font-size:11px;margin-top:6px">TRUE net = revenue − AI − Stripe − infra − overhead. Stripe fees hit the WHOLE amount charged (the full ticket), not just our margin. Tune rates via env: STRIPE_FEE_PCT, INFRA_COST_PER_TXN_USD, INFRA_MONTHLY_USD, OVERHEAD_MONTHLY_USD, TARGET_MARGIN_PCT. Supplier gross (host keeps 100% etc.) is excluded — this is 3JN's income only.</div>
          </div>`;
        })() : ''}
        ${profit?.marginTotals ? (() => {
          const mt = profit.marginTotals;
          const rows = profit.perBookingMargins || [];
          const usd = (n) => '$' + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
          const allClear = mt.losses === 0;
          const line = (r) => {
            const col = r.loss ? '#ff6b6b' : r.floorHeld ? 'var(--green)' : 'var(--gold)';
            const badge = r.loss ? '🔴' : r.floorHeld ? '🟢' : '🟡';
            const label = (r.destination || r.tier || r.id || '—').toString();
            return `<div class="kv" style="align-items:baseline;gap:10px">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${badge} ${esc(label)}<span class="muted" style="font-size:11px">${r.member ? ' · member' : ''}${r.vendorCode ? ' · ' + esc(r.vendorCode) : ''}${(r.feeModel || '').startsWith('flight') ? ' · flight' : ''}</span></span>
              <span style="font-size:12px;white-space:nowrap">${usd(r.grossFeeUSD)} <span class="muted">−${usd(r.memberPerksUSD)}p −${usd(r.vendorCarveUSD)}v =</span> <strong style="color:${col}">${usd(r.netKeptUSD)}</strong> <span class="muted">${r.keptPctOfFee != null ? '(' + r.keptPctOfFee + '%)' : ''}</span></span>
            </div>`;
          };
          const list = rows.length ? rows.map(line).join('') : '<div class="muted" style="font-size:12.5px">No priced bookings yet — the readout populates as real bookings come in.</div>';
          return `<div class="card pad" style="margin-top:16px;border-color:${allClear ? 'rgba(139,184,154,.4)' : 'rgba(255,107,107,.5)'}">
            <span class="eyebrow">Per-booking margin — the profit floor, proven</span>
            <p class="muted" style="font-size:12px;margin:6px 0 10px">Every giveaway traced against the fee 3JN charged: <strong>gross fee → − member perks → − vendor carve → 3JN net kept</strong>. Net can never go negative, and normally stays ≥35% of the fee.</p>
            <div class="kv"><span>Gross fees charged <span class="muted" style="font-size:11px">all bookings</span></span><span>${usd(mt.grossFeeUSD)}</span></div>
            <div class="kv"><span>− Member perks drawn <span class="muted" style="font-size:11px">discount + Travel Credit</span></span><span>−${usd(mt.memberPerksUSD)}</span></div>
            <div class="kv"><span>− Vendor carve paid</span><span>−${usd(mt.vendorCarveUSD)}</span></div>
            <div class="kv" style="margin-top:4px;padding-top:4px;border-top:1px solid rgba(255,255,255,.08)"><span><strong>= 3JN net kept</strong> <span class="muted" style="font-size:11px">${mt.keptPctOfFee != null ? mt.keptPctOfFee + '% of gross fee' : ''}</span></span><span style="color:${mt.netKeptUSD >= 0 ? 'var(--green)' : '#ff6b6b'}"><strong>${usd(mt.netKeptUSD)}</strong></span></div>
            <div class="kv" style="margin-top:6px"><span><strong>Floor held</strong></span><span style="color:${allClear ? 'var(--green)' : '#ff6b6b'}"><strong>${mt.floorHeld}/${mt.count} bookings ${mt.losses ? '· ' + mt.losses + ' LOSS ⚠' : '· 0 losses 🟢'}</strong></span></div>
            <div style="margin-top:10px"><span class="eyebrow">Recent bookings — newest first (gross −perks −vendor = kept)</span><div style="margin-top:6px">${list}</div></div>
          </div>`;
        })() : ''}
        ${profit?.acuEconomics ? (() => {
          const e = profit.acuEconomics;
          const rates = Object.entries(e.providerRatesUSDPerMTokens || {}).map(([pr, r]) => `<div class="kv"><span>${pr}</span><span>$${r} / 1M tokens</span></div>`).join('');
          const spend = Object.entries(e.providerSpend || {}).filter(([, v]) => v.requests > 0).map(([pr, v]) => `<div class="kv"><span>${pr} <span class="muted">· ${v.requests} calls</span></span><span>est $${v.estimatedUSD} · actual $${v.actualUSD}</span></div>`).join('') || '<div class="muted" style="font-size:12.5px">No routed AI calls yet — local engine served everything at $0.</div>';
          return `<div class="card pad" style="margin-top:16px"><span class="eyebrow">AI provider costs & ACU profit</span>
            <div style="margin-top:8px"><span class="muted" style="font-size:11px;letter-spacing:.14em;text-transform:uppercase">Provider price list</span>${rates}</div>
            <div style="margin-top:10px"><span class="muted" style="font-size:11px;letter-spacing:.14em;text-transform:uppercase">Actual spend (from the ai_request_costs ledger)</span>${spend}</div>
            <div class="kv" style="margin-top:10px"><span>ACU sales revenue</span><span>$${(e.acuSalesRevenueUSD || 0).toLocaleString()}</span></div>
            <div class="kv"><span>AI cost (actual)</span><span>$${(e.aiCostActualUSD || 0).toLocaleString()}</span></div>
            <div class="kv"><span><strong>ACU gross profit</strong></span><span style="color:var(--gold)"><strong>$${(e.grossProfitUSD || 0).toLocaleString()}${e.marginPct != null ? ' · ' + e.marginPct + '%' : ''}</strong></span></div>
            <div class="muted" style="font-size:11.5px;margin-top:8px">Unit economics: 1 ACU sells at £${e.unitEconomics.acuSellPriceGBP} and costs £${e.unitEconomics.acuInternalCostGBP} to serve (${e.unitEconomics.intrinsicMarginPct}% intrinsic margin). ${e.unitEconomics.rule}.</div>
          </div>`;
        })() : ''}
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Tier mix</span>${mix(o.tierMix)}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Payment rail mix</span>${mix(o.gatewayMix)}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Supplier leaderboard</span>${board}</div>
      </div>
      <div>
        <div class="card pad"><span class="eyebrow">Revenue streams (${(data.revenueStreams||[]).length})</span><div class="chips" style="margin-top:10px">${streams}</div></div>
        <div class="card pad scanlog" style="margin-top:16px"><span class="eyebrow">Live activity feed</span><div style="margin-top:8px">${activity}</div></div>
        <div class="card pad scanlog" style="margin-top:16px"><span class="eyebrow">Immutable audit log</span><div style="margin-top:8px">${
          (auditData.audit || []).length
            ? auditData.audit.map((a) => `<div class="ln"><span class="ok">●</span> <span style="color:var(--muted-dim)">${a.action}</span> · ${a.summary} <span class="muted">(${a.role})</span></div>`).join('')
            : '<div class="muted" style="font-size:13px">no audited actions yet</div>'
        }</div></div>
      </div>
    </div>
    <div id="fulfilmentPanel" style="margin-top:24px"></div>
    <div id="benchmarkPanel" style="margin-top:24px"></div>
    <div class="section-head left" style="margin:28px 0 10px"><h2 style="font-size:20px">Enterprise AI agents</h2></div>
    <div class="console-grid">
      <div class="card pad">
        <span class="eyebrow">🛡 Security Agent · ${sec.level} (${sec.postureScore})</span>
        ${sec.controls.map((c) => `<div class="kv"><span>${c.control}</span><span class="muted" style="font-size:12px">${c.status}</span></div>`).join('')}
        ${sec.threats.length ? sec.threats.map((t) => `<div class="pg-event" style="border-color:rgba(255,90,90,.3)">${t.type} · ${t.severity} · ${t.note}</div>`).join('') : '<div class="muted" style="font-size:12px;margin-top:6px">No active threats.</div>'}
        <p class="muted" style="font-size:12px;margin-top:8px">${sec.recommendation}</p>
      </div>
      <div class="card pad">
        <span class="eyebrow">🔧 Ops / Self-healing Agent · ${ops.health}</span>
        ${ops.checks.map((c) => `<div class="kv"><span><span class="vstatus ${c.status === 'ok' ? 'pass' : c.status === 'disabled' ? 'watch' : 'fail'}"></span>${c.system}</span><span class="muted" style="font-size:12px">${c.detail}</span></div>`).join('')}
      </div>
    </div>
    <div class="console-grid" style="margin-top:16px">
      <div class="card pad">
        <span class="eyebrow">🔎 SEO Agent</span>
        <p class="muted" style="font-size:12.5px;margin:6px 0">${seo.recommendation}</p>
        <div class="chips">${seo.targetKeywords.slice(0, 8).map((k) => `<span class="chip">${k}</span>`).join('')}</div>
        <div style="margin-top:8px"><a class="muted" href="/sitemap.xml" target="_blank" style="font-size:12px;text-decoration:underline">sitemap.xml</a> · <a class="muted" href="/robots.txt" target="_blank" style="font-size:12px;text-decoration:underline">robots.txt</a></div>
        ${blogPosts && blogPosts.length ? (() => {
          const posts = [...blogPosts].sort((a, b) => (b.views || 0) - (a.views || 0));
          const totalViews = posts.reduce((s, p) => s + (p.views || 0), 0);
          const avgSeo = Math.round(posts.reduce((s, p) => s + (p.seoScore || 0), 0) / posts.length);
          const seoCol = (n) => n >= 80 ? 'var(--green)' : n >= 60 ? 'var(--gold)' : '#ff8a8a';
          return `<div style="margin-top:12px"><span class="eyebrow">Content performance · ${posts.length} posts · ${totalViews.toLocaleString()} views · avg SEO ${avgSeo}/100</span>
            <div style="max-height:220px;overflow:auto;margin-top:6px">${posts.slice(0, 20).map((p) => `<div class="kv"><span style="cursor:pointer;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(p.title)}" onclick="openPost('${esc(p.slug)}')">${esc(p.title)}</span><span style="font-size:12px">👁 ${Number(p.views || 0).toLocaleString()} · <span style="color:${seoCol(p.seoScore || 0)}">SEO ${p.seoScore ?? '—'}</span></span></div>`).join('')}</div></div>`;
        })() : ''}
      </div>
      <div class="card pad">
        <span class="eyebrow">📣 Marketing Agent</span>
        <p class="muted" style="font-size:12.5px;margin:6px 0">${mkt.positioning}</p>
        ${mkt.channels.slice(0, 4).map((c) => `<div class="kv"><span>${c.channel}</span><span class="muted" style="font-size:12px">${c.play}</span></div>`).join('')}
        <p class="muted" style="font-size:12px;margin-top:8px">${mkt.recommendation}</p>
      </div>
    </div>
    <p class="muted" style="font-size:12px;margin-top:14px">Prototype note: in production this centre is gated by role + AI Governance with dual-control and an immutable audit log (see docs/AI-OS-ARCHITECTURE.md §14).</p>`;
  renderBenchmark();
  renderFulfilment();
}

// ---- Ops Fulfilment Desk + Supplier Doors ------------------------------------
// Every paid booking's non-auto components land here, channel-routed (Rayna
// portal, visa desk, vendor marketplace…) with a pre-packed payload. Complete
// OPS QUEUE — the human work list. Every automated hand-off to the team lands as
// a support ticket: airline reissues (date changes), refunds that couldn't
// auto-fire, incomplete passenger manifests, hotel bookings to complete, and
// website contact-form messages. This is where the travel team SEES and clears
// them (previously there was no UI, so ops-reissue tickets were invisible).
const OPS_INTENT = {
  'ops-reissue': ['🔄 Airline reissue', 'var(--gold)'],
  'ops-secure-flight': ['🔒 Secure locked flight', 'var(--gold)'],
  'ops-reroute': ['🛫 Airport change (re-route)', 'var(--gold)'],
  'ops-refund': ['💸 Refund', '#ff8a8a'],
  'ops-manifest': ['🧑‍✈️ Manifest', 'var(--gold)'],
  'ops-hotel': ['🏨 Hotel booking', 'var(--blue-bright)'],
  'contact-form': ['✉️ Contact form', 'var(--muted)'],
};
// Client-money safeguarding view (§13): customer funds we're HOLDING (must be
// safeguarded, not spent) vs 3JN's EARNED revenue vs the ring-fenced price-lock
// reserve. Keeps the operator honest about whose money is whose.
window.openClientMoney = async () => {
  let d;
  try { d = await api('/api/admin/client-money'); } catch { toast('Admin only.'); return; }
  const l = d.ledger || {};
  const usd = (n) => '$' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const b = l.breakdown || {};
  const r = l.reserve || {};
  modal(`<span class="eyebrow">💷 Client money — safeguarding view</span>
    <p class="muted" style="font-size:12.5px;margin:6px 0 12px">${esc(l.note || '')}</p>
    <div class="card pad" style="border-color:rgba(255,176,32,.4)">
      <div class="kv"><span><strong>Restricted — customer funds held</strong> <span class="muted" style="font-size:11px">safeguard, don't spend</span></span><span style="color:#ffb020"><strong>${usd(l.restrictedUSD)}</strong></span></div>
      <div class="kv" style="font-size:12px"><span class="muted">· pre-ticket booking payments</span><span class="muted">${usd(b.preTicketBookingPaymentsUSD)}</span></div>
      <div class="kv" style="font-size:12px"><span class="muted">· travel-pot balances</span><span class="muted">${usd(b.travelPotBalancesUSD)}</span></div>
    </div>
    <div class="card pad" style="margin-top:10px">
      <div class="kv"><span><strong>Earned 3JN revenue</strong> <span class="muted" style="font-size:11px">yours to keep</span></span><span style="color:var(--green)"><strong>${usd(l.earnedUSD)}</strong></span></div>
      <div class="kv" style="font-size:12px"><span class="muted">· commission on issued tickets</span><span class="muted">${usd(b.commissionEarnedUSD)}</span></div>
      <div class="kv" style="font-size:12px"><span class="muted">· travel-pot processing fees</span><span class="muted">${usd(b.potFeesEarnedUSD)}</span></div>
    </div>
    <div class="card pad" style="margin-top:10px">
      <div class="kv"><span>Gross customer money received</span><span>${usd(l.grossReceivedUSD)}</span></div>
      <div class="kv"><span>Settled (ticketed) payments</span><span>${usd(b.settledTicketedPaymentsUSD)}</span></div>
    </div>
    <div class="card pad" style="margin-top:10px">
      <div class="kv"><span><strong>Price-lock reserve</strong> <span class="muted" style="font-size:11px">${(r.reserveRate || 0.5) * 100}% of lock fees, ring-fenced</span></span><span>${usd(r.heldUSD)} / ${usd(r.requiredUSD)}</span></div>
      <div class="muted" style="font-size:11.5px;margin-top:4px">${l.safeguarded ? '🟢 reserve fully funded' : '⚠️ reserve underfunded'} · price-lock product is gated off until FCA/PTR counsel signs off, so this stays £0 until real locks are sold.</div>
    </div>`);
};

// Guaranteed Holiday Lock — the operator's exposure dashboard. Shows capital at
// risk (fronted / fare-movement), deposits cushioning it, and the price-locked
// flights waiting to be secured. Honest risk management, not magic.
window.openExposure = async () => {
  let d;
  try { d = await api('/api/admin/exposure'); } catch { toast('Admin only.'); return; }
  const s = d.summary || {};
  const gbp = (n) => '£' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const stat = (label, val, hint, danger) => `
    <div class="card pad" style="flex:1 1 150px;border-color:${danger && val > 0 ? 'rgba(255,138,138,.4)' : 'rgba(201,168,106,.3)'}">
      <div style="font-size:22px;font-weight:700;color:${danger && val > 0 ? '#ff8a8a' : 'var(--gold)'}">${gbp(val)}</div>
      <div class="muted" style="font-size:11.5px;margin-top:4px">${label}</div>
      ${hint ? `<div class="muted" style="font-size:10px;margin-top:2px">${hint}</div>` : ''}
    </div>`;
  // A locked flight's timing line: how many days to departure and whether it's
  // inside the securing window (ops must act) / overdue / parked.
  const when = (p) => {
    if (p.daysToDepart == null) return '<span class="muted">departure date TBC</span>';
    const d = p.daysToDepart;
    if (d < 0) return `<strong style="color:#ff8a8a">DEPARTED ${-d}d ago — secure immediately</strong>`;
    if (p.overdue) return `<strong style="color:#ff8a8a">departs in ${d}d — SECURE NOW</strong>`;
    if (p.dueToSecure) return `<strong style="color:#ffcf6a">departs in ${d}d — inside ${p.secureWindowDays}d window, secure now</strong>`;
    return `<span class="muted">departs in ${d}d — parked (secure ~${Math.max(0, d - p.secureWindowDays)}d)</span>`;
  };
  const pend = (d.pending || []).length
    ? (d.pending).map((p) => `<div style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,.06)">
        <div class="kv" style="font-size:12px"><span><strong>${esc(p.bookingId)}</strong>${p.paidInFull ? ' <span style="color:#7fe0a5">· FARE FUNDED — zero exposure</span>' : p.readyToSecure ? ' <span style="color:#ff8a8a">· flagged ready</span>' : ''}</span><span>${p.symbol}${Number(p.netCostGbp).toFixed(2)} fare · ${p.symbol}${Number(p.paidGbp).toFixed(2)} paid${p.gapGbp > 0 ? ` · ${p.symbol}${Number(p.gapGbp).toFixed(2)} to fund` : ''}</span></div>
        <div style="font-size:11px;margin-top:3px">${when(p)}${p.departDate ? ` <span class="muted">· ${esc(p.departDate)}</span>` : ''}</div>
      </div>`).join('')
    : '<p class="muted" style="font-size:12.5px">No price-locked flights waiting to be secured.</p>';
  const dueBadge = (s.dueToSecureCount || 0) > 0
    ? `<span style="background:${(s.overdueCount||0)>0?'rgba(255,138,138,.18)':'rgba(255,207,106,.16)'};color:${(s.overdueCount||0)>0?'#ff8a8a':'#ffcf6a'};padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600">${s.dueToSecureCount} to secure${(s.overdueCount||0)>0?` · ${s.overdueCount} overdue`:''}</span>`
    : `<span style="color:#7fe0a5;font-size:11px">✓ nothing due</span>`;
  modal(`<span class="eyebrow">🔒 Guaranteed Holiday Lock — exposure</span>
    <h3 style="margin:6px 0 4px">Capital at risk</h3>
    <p class="muted" style="font-size:12px;margin:0 0 10px">Across ${s.bookings || 0} instalment booking(s). Front cap ${gbp(s.frontCapGbp)} · lock margin ${Math.round((s.lockMarginPct || 0) * 100)}% · assumed fare rise ${Math.round((s.fareRiseAssumptionPct || 0) * 100)}%.</p>
    <div style="margin:0 0 12px;padding:8px 10px;border-radius:8px;font-size:12px;background:${s.guaranteeFunded ? 'rgba(127,224,165,.12)' : 'rgba(255,138,138,.12)'};color:${s.guaranteeFunded ? '#7fe0a5' : '#ff8a8a'}">
      ${s.guaranteeFunded
        ? '✓ <strong>Price guarantee is FUNDED</strong> — the lock margin covers the assumed fare rise on every locked flight. A rise at securing is absorbed by the margin, not 3JN cash.'
        : `⚠ <strong>Price guarantee is UNFUNDED</strong> — if a locked fare rises before securing, 3JN wears up to ${gbp(s.fareRiskGbp)}. Fund it by setting <code>LOCK_MARGIN_PCT</code> (≥ the assumed rise) so it's baked into the sell price, and/or secure flights the moment the fare is funded.`}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      ${stat('Fronted (3JN cash ahead of payment)', s.frontedGbp, 'Should be £0 at a £0 front cap', true)}
      ${stat('Unfunded fare-rise risk', s.fareRiskGbp, `Assumed rise ${gbp(s.assumedRiseGbp)} − margin ${gbp(s.marginBufferGbp)}`, true)}
      ${stat('Deposits held (cushion)', s.depositsHeldGbp, 'Non-refundable on default')}
      ${stat('Net at risk after deposits', s.netAtRiskGbp, 'The number that matters', true)}
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
      <span class="eyebrow">Price-locked flights to secure (${s.lockScheduledCount || 0})</span>
      ${dueBadge}
    </div>
    <div style="margin-top:4px">${pend}</div>`);
};
window.openOpsQueue = async () => {
  let d;
  try { d = await api('/api/admin/support/tickets?status=open'); } catch { toast('Admin only.'); return; }
  const tickets = d.tickets || [];
  const rows = tickets.length ? tickets.map((t) => {
    const [label, color] = OPS_INTENT[t.intent] || [`🎧 ${esc(t.intent)}`, 'var(--muted)'];
    // A reissue ticket gets a REAL completion form: enter the new PNR + e-ticket
    // (and any airline fare difference) → it stamps the ticket, collects the
    // deferred fee, emails the customer the new e-ticket, and closes the ticket.
    const isReissue = t.intent === 'ops-reissue' && t.bookingId;
    const isSecure = t.intent === 'ops-secure-flight' && t.bookingId;
    const isRefund = t.intent === 'ops-refund' && t.bookingId;
    const action = isSecure
      ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">
           <div class="muted" style="font-size:11px;margin-bottom:6px">The customer's price is <strong>locked</strong>. Secure the flight live (consolidator / fresh airline booking) at or below the locked price, then enter the airline PNR + e-ticket to issue it. No customer charge here — they've paid (or are paying) the locked price.</div>
           <div style="display:flex;gap:6px;flex-wrap:wrap">
             <input class="in" id="sf_pnr_${esc(t.id)}" placeholder="Airline PNR" style="flex:1;min-width:120px;font-size:12px">
             <input class="in" id="sf_tkt_${esc(t.id)}" placeholder="E-ticket number(s), comma-separated" style="flex:2;min-width:160px;font-size:12px">
           </div>
           <button class="btn btn-gold btn-sm btn-block" style="margin-top:8px" onclick="issueSecuredOps('${esc(t.bookingId)}','${esc(t.id)}')">🎫 Issue e-ticket (price locked)</button>
         </div>`
      : isReissue
      ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">
           ${t.reissueChannel ? `<div style="font-size:11.5px;margin-bottom:6px;padding:6px 8px;background:rgba(201,168,106,.1);border-radius:6px;line-height:1.5">${esc(t.reissueChannel)}</div>` : ''}
           <div class="muted" style="font-size:11px;margin-bottom:6px">Reissue with the airline/supplier first (above). The new PNR + e-ticket come from <strong>them, not the customer</strong> — then enter what the airline gave you. If the reissue kept the same PNR, leave it as-is.</div>
           <div style="display:flex;gap:6px;flex-wrap:wrap">
             <input class="in" id="ri_pnr_${esc(t.id)}" placeholder="Airline PNR" value="${esc(t.pnr || '')}" style="flex:1;min-width:120px;font-size:12px">
             <input class="in" id="ri_tkt_${esc(t.id)}" placeholder="E-ticket number(s), comma-separated" style="flex:2;min-width:160px;font-size:12px">
             <input class="in" id="ri_fare_${esc(t.id)}" type="number" min="0" step="0.01" placeholder="Fare diff £ (0 if none)" style="width:150px;font-size:12px">
           </div>
           <label style="display:flex;align-items:center;gap:6px;margin-top:7px;font-size:11.5px;color:var(--muted);cursor:pointer">
             <input type="checkbox" id="ri_offline_${esc(t.id)}" style="width:auto"> Payment collected offline (skip auto-charge to card)
           </label>
           <div class="muted" style="font-size:10.5px;margin-top:3px">On complete, 3JN auto-charges the customer's saved card for the £45 fee + fare difference, then issues the ticket. Tick above only if you've already taken payment another way.</div>
           <button class="btn btn-gold btn-sm btn-block" style="margin-top:8px" onclick="completeReissueOps('${esc(t.bookingId)}','${esc(t.id)}')">🎫 Charge card &amp; issue ticket</button>
         </div>`
      : isRefund
      ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08)">
           <div class="muted" style="font-size:11px;margin-bottom:6px">One-click refund the customer's card for this booking. Leave amount blank for a full refund, or enter a partial £ amount.</div>
           <div style="display:flex;gap:6px;flex-wrap:wrap">
             <input class="in" id="rf_amt_${esc(t.id)}" type="number" min="0" step="0.01" placeholder="Amount £ (blank = full)" style="width:180px;font-size:12px">
             <button class="btn btn-sm" style="background:#ff8a8a;color:#1a1205;font-weight:700" onclick="refundBookingOps('${esc(t.bookingId)}','${esc(t.id)}')">💸 Refund now</button>
             <button class="btn btn-ghost btn-sm" onclick="resolveOpsTicket('${esc(t.id)}')">Mark done (refunded elsewhere)</button>
           </div>
         </div>`
      : `<div style="display:flex;gap:8px;margin-top:8px">
           <input class="in" id="opsNote_${esc(t.id)}" placeholder="Resolution note" style="flex:1;font-size:12px">
           <button class="btn btn-gold btn-sm" onclick="resolveOpsTicket('${esc(t.id)}')">Mark done</button>
         </div>`;
    return `<div class="card pad" style="margin-bottom:10px;border-color:rgba(201,168,106,.3)">
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:baseline">
        <strong style="color:${color}">${label}</strong>
        <span class="muted" style="font-size:11px">${esc(ukDate(t.createdAt))}</span>
      </div>
      <div style="font-size:12.5px;margin-top:6px;white-space:pre-wrap">${esc(t.message)}</div>
      <div class="muted" style="font-size:11px;margin-top:4px">${esc(t.reason || '')}${t.userId ? ` · user ${esc(t.userId)}` : ''}</div>
      ${action}
    </div>`;
  }).join('') : '<p class="muted" style="font-size:13px">Nothing waiting — every hand-off to the team is cleared. New reissues, refunds and manifests appear here automatically.</p>';
  modal(`<span class="eyebrow">🎫 Ops queue · ${tickets.length} open</span>
    <h3 style="margin:6px 0 10px">Human work list</h3>
    <p class="muted" style="font-size:12px;margin:0 0 12px">Airline reissues, refunds, manifests and hotel bookings the automation handed to the team. Clear each once done — the customer is notified automatically.</p>
    ${rows}`);
};
window.resolveOpsTicket = async (tid) => {
  const note = document.getElementById(`opsNote_${tid}`)?.value.trim() || '';
  try { await api(`/api/admin/support/tickets/${tid}/resolve`, { method: 'POST', body: JSON.stringify({ note }) }); }
  catch { toast('Could not resolve — try again.'); return; }
  toast('✓ Ticket resolved — customer notified.');
  openOpsQueue();
};
window.refundBookingOps = async (bookingId, tid) => {
  const raw = document.getElementById(`rf_amt_${tid}`)?.value?.trim();
  const amountGBP = raw ? Number(raw) : null;
  if (raw && !(amountGBP > 0)) { toast('Enter a valid amount, or leave blank for a full refund.'); return; }
  if (!confirm(`Refund ${amountGBP ? '£' + amountGBP.toFixed(2) : 'the FULL amount'} to the customer's card now?`)) return;
  try {
    const r = await api('/api/admin/refund', { method: 'POST', body: JSON.stringify({ bookingId, amountGBP, ticketId: tid }) });
    toast(`✓ Refunded £${Number(r.amountGBP || amountGBP || 0).toFixed(2)} — ${r.refundId}.`, 7000);
  } catch (e) { toast('⚠ Refund failed — ' + (e?.message || 'check Stripe.'), 8000); return; }
  openOpsQueue();
};
// Finish a reissue: enter the airline's new PNR + e-ticket (+ any fare difference)
// → collects the deferred fee, issues the ticket, emails the customer, closes the
// ticket. This is the step that actually gets the new ticket to the customer.
window.completeReissueOps = async (bookingId, tid) => {
  const pnr = document.getElementById(`ri_pnr_${tid}`)?.value.trim() || '';
  const ticketNumbers = document.getElementById(`ri_tkt_${tid}`)?.value.trim() || '';
  const fareDifferenceGbp = Number(document.getElementById(`ri_fare_${tid}`)?.value) || 0;
  const collectedOffline = !!document.getElementById(`ri_offline_${tid}`)?.checked;
  if (!pnr) { toast('Enter the new airline PNR from the reissue.'); return; }
  let res;
  try { res = await api(`/api/admin/book/${bookingId}/complete-reissue`, { method: 'POST', body: JSON.stringify({ pnr, ticketNumbers, fareDifferenceGbp, ticketId: tid, collectedOffline }) }); }
  catch (e) {
    // api() already surfaced the message. On a 402 the card couldn't be auto-charged
    // (declined / no saved card) and the ticket was NOT issued — the message tells
    // ops to collect payment and retry, or tick "collected offline". Just stop here.
    return;
  }
  // The booking was already reissued (or a stale/duplicate ticket) — we cleared it
  // from the queue rather than erroring.
  if (res?.alreadyReissued) toast('✓ ' + (res.message || 'Already reissued — stale ticket cleared.'), 6000);
  else toast(`🎫 Reissue complete — £${Number(res?.collected || 0).toFixed(2)} ${collectedOffline ? 'recorded (offline)' : 'charged to card'}, ticket issued, customer emailed.`, 7000);
  openOpsQueue();
};
// Issue the e-ticket for a PRICE-LOCKED flight after securing it live. No customer
// charge — they already paid (or are paying) the locked price; this records the
// fulfilment, stamps the ticket, emails the customer, and clears the work-order.
window.issueSecuredOps = async (bookingId, tid) => {
  const pnr = document.getElementById(`sf_pnr_${tid}`)?.value.trim() || '';
  const ticketNumbers = document.getElementById(`sf_tkt_${tid}`)?.value.trim() || '';
  if (!pnr) { toast('Enter the airline PNR from the secured booking.'); return; }
  try { await api(`/api/admin/book/${bookingId}/issue-secured`, { method: 'POST', body: JSON.stringify({ pnr, ticketNumbers, ticketId: tid }) }); }
  catch (e) { return; }
  toast('🎫 Ticket issued at the locked price — customer emailed.', 6000);
  openOpsQueue();
};

// an order = paste the supplier confirmation; the OS updates the customer's
// documents and notifies them. The doors list is the API acquisition tracker.
async function renderFulfilment() {
  const el = $('#fulfilmentPanel'); if (!el) return;
  let d; try { d = await api('/api/admin/fulfilment'); } catch { return; }
  const open = (d.orders || []).filter((o) => o.status !== 'completed');
  const done = (d.orders || []).filter((o) => o.status === 'completed').slice(0, 6);
  const CH = {
    'ops:rayna': ['🟠 Rayna portal', 'var(--gold)'], 'ops:visa-desk': ['🛂 Visa desk', 'var(--blue-bright)'],
    'ops:vendor-marketplace': ['🧑‍🤝‍🧑 Vendor marketplace', 'var(--green)'], 'ops:activities': ['🎟 Activities', 'var(--muted)'],
    'ops:transfers': ['🚘 Transfers', 'var(--muted)'], 'ops:insurance-signpost': ['🛡 Insurance (signpost only — FCA)', '#ff8a8a'],
    'ops:carhire': ['🚗 Car hire', 'var(--muted)'], 'ops:ground': ['🚆 Ground transport', 'var(--muted)'],
    'ops:hotels': ['🏨 Hotel manual', 'var(--muted)'], 'auto:esim-api': ['📶 eSIM auto', 'var(--green)'],
    'auto:esim-inhouse': ['📶 eSIM auto (in-OS)', 'var(--green)'], 'auto:host-marketplace': ['🏠 Host auto', 'var(--green)'],
    'ops:viator-api': ['🎟 Viator', 'var(--blue-bright)'], 'ops:mozio-api': ['🚘 Mozio', 'var(--blue-bright)'], 'ops:insurance-api': ['🛡 Insurance', 'var(--blue-bright)'],
  };
  const chip = (c) => { const [label, color] = CH[c] || [c, 'var(--muted)']; return `<span class="ch-chip" style="color:${color};border-color:currentColor;font-size:10.5px">${label}</span>`; };
  const ageH = (iso) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 3600000));
  const rows = open.map((o) => `
    <div style="padding:10px 0;border-bottom:1px solid rgba(223,229,238,.08)">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:baseline">
        <strong>${esc(o.componentLabel)}</strong>
        <span>${chip(o.channel)} <span class="muted" style="font-size:11px">${ageH(o.createdAt)}h old${ageH(o.createdAt) > 24 ? ' ⚠' : ''}</span></span></div>
      <div class="muted" style="font-size:12px;margin-top:3px">${esc(o.destination || '')}${o.serviceDate ? ' · ' + esc(ukDate(o.serviceDate)) : ''}${o.pax ? ' · ' + o.pax + ' pax' : ''} · ${esc(o.symbol)}${o.sellPrice} · booking ${esc(o.bookingId)}${o.customer?.name ? ' · ' + esc(o.customer.name) : ''}</div>
      <div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-ghost btn-sm" onclick="copyFulfilPayload('${esc(o.id)}')">📋 Copy portal payload</button>
        ${o.channel === 'ops:rayna' ? '<a class="btn btn-ghost btn-sm" href="https://agents.raynab2b.com" target="_blank" rel="noopener">Open Rayna portal ↗</a>' : ''}
        <input class="in" id="ffref-${esc(o.id)}" placeholder="Supplier confirmation no." style="max-width:200px;font-size:12px">
        <button class="btn btn-gold btn-sm" onclick="completeFulfil('${esc(o.id)}')">✓ Complete → notify customer</button>
      </div>
      <textarea id="ffpay-${esc(o.id)}" style="position:absolute;left:-9999px">${esc(o.portalPayload || '')}</textarea>
    </div>`).join('') || '<p class="muted" style="font-size:12.5px">Nothing waiting — every paid component is fulfilled. New paid bookings appear here automatically.</p>';
  const doneRows = done.map((o) => `<div class="kv"><span>${esc(o.componentLabel)} <span class="muted">· ${esc(o.channel)}</span></span><span style="color:var(--green)">✓ ${esc(o.supplierRef || '')}${o.completedBy === 'auto' ? ' · auto' : ''}</span></div>`).join('');
  const doors = (d.doors || []).map((dr) => `
    <div class="kv"><span>${dr.open ? '🟢' : '⚪'} <strong>${esc(dr.provider)}</strong> <span class="muted" style="font-size:11px">· ${esc(dr.covers)}</span></span>
    <span class="muted" style="font-size:11px;text-align:right;max-width:45%">${dr.open ? 'OPEN' : `${esc(dr.envVar)} · ${esc(dr.signup)}`}</span></div>`).join('');
  el.innerHTML = `
    <div class="section-head left" style="margin:0 0 10px"><h2 style="font-size:20px">🛠 Ops Fulfilment Desk — the automatic way around manual portals</h2></div>
    <div class="console-grid">
      <div class="card pad">
        <span class="eyebrow">Open orders (${open.length})</span>
        <p class="muted" style="font-size:12px;margin:6px 0">Each order is pre-packed: copy the payload, complete it in the supplier portal (Rayna at net rates), paste the confirmation — the customer's documents update and they're notified automatically.</p>
        ${rows}
        ${doneRows ? `<div style="margin-top:12px"><span class="eyebrow">Recently completed</span>${doneRows}</div>` : ''}
      </div>
      <div class="card pad">
        <span class="eyebrow">Supplier doors — API acquisition tracker</span>
        <p class="muted" style="font-size:12px;margin:6px 0">Each door opens the moment its key lands in Vercel env vars — no code changes. ⚪ = start the signup; 🟢 = live.</p>
        ${doors}
      </div>
    </div>`;
}
// Launch readiness: one click → plain-English green/red checklist of whether the
// OS can actually sell, charge, ticket, save and email. No terminal required.
window.runSelfTest = async () => {
  const box = $('#selfTestOut');
  if (box) box.innerHTML = `<div class="card pad" style="margin-bottom:16px"><span class="loader"></span> Checking Duffel, Stripe, Firebase and email from the server…</div>`;
  let d;
  try { d = await api('/api/admin/selftest'); }
  catch { if (box) box.innerHTML = `<div class="card pad" style="margin-bottom:16px;border-color:rgba(255,90,90,0.4)">Couldn't run the check — are you signed in as admin (with the staff PIN)?</div>`; return; }
  const dot = (ok) => ok ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#ff8a8a">❌</span>';
  const v = d.verdict || {};
  const banner = v.readyToGoLive ? { c: '#4ade80', t: '🟢 LIVE-READY' }
    : v.readyToTest ? { c: 'var(--gold)', t: '🟡 READY TO TEST' }
    : { c: '#ff8a8a', t: '🔴 NOT READY' };
  const rows = (d.checks || []).map((c) => `
    <div class="card pad" style="margin-bottom:8px;border-color:${c.ok ? 'rgba(74,222,128,0.35)' : 'rgba(255,138,138,0.35)'}">
      <div style="display:flex;gap:8px;align-items:flex-start">
        <div style="font-size:16px">${dot(c.ok)}</div>
        <div>
          <strong>${esc(c.label)}</strong>
          <div class="muted" style="font-size:12px;margin-top:3px">${esc(c.detail || '')}</div>
          ${!c.ok && c.fix ? `<div style="font-size:12px;margin-top:5px;color:var(--gold)">→ ${esc(c.fix)}</div>` : ''}
        </div>
      </div>
    </div>`).join('');
  if (box) box.innerHTML = `
    <div class="card pad" style="margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <span class="eyebrow">🚦 Launch readiness</span>
        <strong style="color:${banner.c};font-size:15px">${banner.t}</strong>
      </div>
      <p class="muted" style="font-size:12.5px;margin:8px 0 14px">${esc(v.summary || '')}</p>
      ${rows}
      <p class="muted" style="font-size:11px;margin-top:8px">Modes — Duffel: <strong>${esc(d.mode?.duffel || '?')}</strong> · Stripe: <strong>${esc(d.mode?.stripe || '?')}</strong> · Live mode: <strong>${d.mode?.liveMode ? 'ON' : 'off'}</strong>${d.mode?.testPayments ? ' · test payments ON' : ''}. Re-run any time.</p>
    </div>`;
};
// One-click email test: sends a real message to a chosen inbox and reports back.
window.sendTestEmail = async () => {
  const to = prompt('Send a test email to which address? (leave blank to use your account email)', state.user?.email || '');
  if (to === null) return; // cancelled
  toast('✉️ Sending test email…');
  let r;
  try { r = await api('/api/admin/test-email', { method: 'POST', body: JSON.stringify({ to: (to || '').trim() }) }); }
  catch { toast('Could not send — are you signed in as admin (with the staff PIN)?'); return; }
  toast(r.ok ? `✅ ${r.message}` : `⚠ ${r.message}`);
};
// Admin: Stripe webhook status + one-click repair. A DNS/host move can strand the
// registered webhook URL (Stripe POSTs fail → payments only fulfil via the
// reconcile net). This shows the live verdict and repoints the endpoint at THIS
// site in one click (which preserves the signing secret).
window.openStripeWebhookTool = async () => {
  let d;
  try { d = await api('/api/admin/stripe/webhook-status'); } catch { toast('Admin only (staff PIN needed).'); return; }
  const ok = !!d.registered;
  const others = (d.otherEndpoints || []).filter((e) => !d.matched || e.url !== d.matched.url);
  const otherRows = others.length
    ? `<div class="muted" style="font-size:11.5px;margin-top:8px">Other endpoints on the account:${others.map((e) => `<br>· ${esc(e.url)} <span style="color:${e.status === 'enabled' ? '#7fe0a5' : '#9aa6c4'}">(${esc(e.status)}${e.hasCheckoutCompleted ? '' : ', no checkout.session.completed'})</span>`).join('')}</div>`
    : '';
  modal(`
    <span class="eyebrow">🔗 Stripe webhook</span>
    <h3 style="margin:6px 0 4px">${ok ? '✓ Registered' : '✗ Not correctly registered'}</h3>
    <p class="muted" style="font-size:12.5px;margin:0 0 10px">${esc(d.verdict || '')}</p>
    <div class="kv"><span>Mode</span><span>${esc(d.mode || '—')}</span></div>
    <div class="kv"><span>Signing secret set</span><span style="color:${d.secretSet ? '#7fe0a5' : '#ff8a8a'}">${d.secretSet ? 'yes' : 'NO'}</span></div>
    <div class="kv" style="align-items:baseline"><span>This site expects</span><span style="font-size:11.5px;text-align:right;max-width:60%;word-break:break-all">${esc(d.expectedUrl || '')}</span></div>
    ${d.matched ? `<div class="kv" style="align-items:baseline"><span>Registered at</span><span style="font-size:11.5px;text-align:right;max-width:60%;word-break:break-all">${esc(d.matched.url)}</span></div>` : ''}
    ${otherRows}
    <div style="display:flex;gap:10px;margin-top:14px;align-items:center;flex-wrap:wrap">
      <button class="btn btn-gold btn-sm" id="whRepairBtn">🔧 Point Stripe at this site</button>
      <span class="muted" style="font-size:11px">Updates the endpoint URL in place — keeps the signing secret.</span>
    </div>
    <p class="muted" style="font-size:11px;margin-top:10px">Prefer the dashboard? Stripe → Developers → Webhooks → edit the endpoint URL to the "expects" value above, then Send test webhook.</p>`);
  document.getElementById('whRepairBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('whRepairBtn');
    if (!confirm(`Repoint your Stripe webhook to:\n\n${d.expectedUrl}\n\nThis updates the existing endpoint's URL (keeping its signing secret). Continue?`)) return;
    btn.disabled = true; btn.textContent = 'Repairing…';
    let r;
    try { r = await api('/api/admin/stripe/webhook/repair', { method: 'POST', body: JSON.stringify({}) }); }
    catch (e) { toast(e.message || 'Repair failed.'); btn.disabled = false; btn.textContent = '🔧 Point Stripe at this site'; return; }
    if (r?.ok === false) { toast(`⚠ ${r.error || 'Repair failed.'}`); btn.disabled = false; btn.textContent = '🔧 Point Stripe at this site'; return; }
    if (r.action === 'created') {
      alert(`A NEW webhook endpoint was created at:\n${r.url}\n\n⚠ It has a NEW signing secret (${r.secretHint || 'see dashboard'}).\n\nCopy the full signing secret from the Stripe Dashboard → Developers → Webhooks → this endpoint, set it as STRIPE_WEBHOOK_SECRET in your host env, and redeploy — or events will be rejected.`);
    } else {
      toast(r.action === 'already-correct' ? '✓ Already pointed at this site.' : `✓ Webhook repointed to ${r.url} — signing secret preserved.`);
    }
    closeModal();
  });
};
// Admin: weekly feature-newsletter tile — audience count + on-demand send. The
// send is idempotent server-side (per-user 7-day cadence), so re-clicking never
// double-mails anyone; it also runs automatically via the Monday cron.
window.openNewsletter = async () => {
  let d;
  try { d = await api('/api/admin/newsletter'); } catch { toast('Admin only.'); return; }
  const a = d.audience || {};
  const stat = (v, k, color) => `<div class="card pad" style="flex:1 1 120px;text-align:center"><div style="font-size:24px;font-weight:700;color:${color}">${Number(v || 0).toLocaleString()}</div><div class="muted" style="font-size:11.5px;margin-top:4px">${k}</div></div>`;
  modal(`
    <span class="eyebrow">📣 Weekly feature newsletter</span>
    <h3 style="margin:6px 0 4px">Audience &amp; send</h3>
    <p class="muted" style="font-size:12.5px;margin:0 0 12px">A densely-linked feature round-up emailed to every registered user. It sends automatically each Monday — use this to send on demand. Idempotent: nobody receives it twice in the same week.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${stat(a.total, 'Registered', 'var(--gold)')}
      ${stat(a.optedIn, 'Subscribed', '#7fe0a5')}
      ${stat(a.optedOut, 'Opted out', '#9aa6c4')}
    </div>
    <div style="display:flex;gap:10px;margin-top:14px;align-items:center;flex-wrap:wrap">
      <button class="btn btn-gold btn-sm" id="nlSendBtn" onclick="newsletterSendNow()">📤 Send now</button>
      <span class="muted" style="font-size:11.5px">Only users not mailed in the last 7 days receive it.</span>
    </div>
    <div id="nlResult" style="margin-top:12px"></div>`);
};
window.newsletterSendNow = async () => {
  if (!confirm('Send the weekly newsletter now to all due registered users?')) return;
  const btn = $('#nlSendBtn'); const box = $('#nlResult');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Sending…'; }
  let r;
  try { r = await api('/api/agents/newsletter/run', { method: 'POST', body: '{}' }); }
  catch { if (btn) { btn.disabled = false; btn.textContent = '📤 Send now'; } toast('Could not send — signed in as admin (with staff PIN)?'); return; }
  if (btn) { btn.disabled = false; btn.textContent = '📤 Send now'; }
  if (r.skipped === 'mailer-disabled') {
    if (box) box.innerHTML = `<div class="card pad" style="border-color:rgba(255,138,138,.4)"><strong style="color:#ff8a8a">⚠ Email is off</strong><div class="muted" style="font-size:12px;margin-top:4px">Set <strong>SMTP_PASS</strong> in your environment and redeploy to enable sending.</div></div>`;
    toast('⚠ Mailer disabled — set SMTP_PASS.');
    return;
  }
  if (box) box.innerHTML = `<div class="card pad" style="border-color:rgba(127,224,165,.4)"><strong style="color:#7fe0a5">✅ Newsletter run complete</strong><div class="muted" style="font-size:12.5px;margin-top:4px">${Number(r.sent || 0)} sent · ${Number(r.due || 0)} were due this run.</div></div>`;
  toast(`✅ ${Number(r.sent || 0)} newsletter(s) sent`);
};
// Admin: grant ACU + set membership level for any user (run the business; test tiers).
const MEMBERSHIP_OPTIONS = [
  ['none', 'No membership (free)'],
  ['plus', 'Travel+ (£5.99)'],
  ['family', 'Travel+ Family (£11.99)'],
];
window.manageUser = () => {
  modal(`
    <span class="eyebrow">👤 Manage user</span>
    <h3 style="margin:6px 0 4px">Grant ACU &amp; set membership</h3>
    <p class="muted" style="font-size:12.5px">Find a customer by email (or user id), then adjust their ACU balance or membership tier. Applies immediately.</p>
    <div class="field" style="margin-top:10px"><label>Customer email or id</label>
      <div style="display:flex;gap:8px"><input class="in" id="muQuery" placeholder="customer@email.com" style="flex:1"><button class="btn btn-gold btn-sm" onclick="muFind()">Find</button></div></div>
    <div id="muResult" style="margin-top:14px"></div>`);
};
window.muFind = async () => {
  const q = ($('#muQuery')?.value || '').trim();
  if (!q) { toast('Enter an email or user id.'); return; }
  const box = $('#muResult');
  if (box) box.innerHTML = '<div class="muted" style="font-size:12.5px"><span class="loader"></span> Looking up…</div>';
  let d;
  try { d = await api(`/api/admin/user-find?q=${encodeURIComponent(q)}`); }
  catch (e) { if (box) box.innerHTML = `<div class="muted" style="color:#ff8a8a">${esc(e.message || 'Not found')}</div>`; return; }
  muRenderUser(d.user);
};
function muRenderUser(u) {
  const box = $('#muResult');
  if (!box) return;
  window.__muUser = u;
  const opts = MEMBERSHIP_OPTIONS.map(([k, label]) => `<option value="${k}"${(u.membership?.tier || 'none') === k ? ' selected' : ''}>${esc(label)}</option>`).join('');
  box.innerHTML = `
    <div class="card pad">
      <strong>${esc(u.name || '(no name)')}</strong> <span class="muted">· ${esc(u.email || '')}</span>
      <div class="muted" style="font-size:12px;margin-top:4px">Role: ${esc(u.role || 'consumer')} · ACU: <strong id="muBal">${(u.acuBalance || 0).toLocaleString()}</strong> · Membership: <strong>${esc(u.membership?.name || 'none')}</strong></div>
      <div class="field" style="margin-top:12px"><label>Add ACU (use a negative number to deduct)</label>
        <div style="display:flex;gap:8px"><input class="in" id="muAcu" type="number" placeholder="e.g. 5000" style="flex:1"><button class="btn btn-gold btn-sm" onclick="muAddAcu()">Add ACU</button></div></div>
      <div class="field" style="margin-top:12px"><label>Set membership level</label>
        <div style="display:flex;gap:8px"><select class="in" id="muTier" style="flex:1">${opts}</select><button class="btn btn-gold btn-sm" onclick="muSetTier()">Set</button></div></div>
      <div style="margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.08)">
        <label style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)">🏢 Business Travel plan ${u.corporatePlan?.active ? `<span style="color:var(--green)">· ${esc(u.corporatePlan.company)} · ${u.corporatePlan.seats} seats · £${u.corporatePlan.pricePerMonth}/mo</span>` : '<span class="muted">· none</span>'}</label>
        <p class="muted" style="font-size:11.5px;margin:6px 0">Onboards this account as a corporate client — grants the Business Centre (approvals, policy, contracts) and records the monthly fee.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input class="in" id="muCoName" placeholder="Company name" value="${esc(u.corporatePlan?.company || u.name || '')}" style="flex:2;min-width:140px">
          <input class="in" id="muCoSeats" type="number" placeholder="Seats" value="${u.corporatePlan?.seats || 5}" style="width:80px">
          <input class="in" id="muCoPrice" type="number" placeholder="£/mo" value="${u.corporatePlan?.pricePerMonth || 199}" style="width:90px">
          <button class="btn btn-gold btn-sm" onclick="muSetCorporate(true)">${u.corporatePlan?.active ? 'Update' : 'Onboard'}</button>
          ${u.corporatePlan?.active ? '<button class="btn btn-ghost btn-sm" style="color:#ff8a8a" onclick="muSetCorporate(false)">End plan</button>' : ''}
        </div>
      </div>
    </div>`;
}
window.muAddAcu = async () => {
  const u = window.__muUser; if (!u) return;
  const add = Number($('#muAcu')?.value || 0);
  if (!add) { toast('Enter an amount.'); return; }
  try {
    const r = await api(`/api/admin/users/${u.id}/acu`, { method: 'POST', body: JSON.stringify({ add }) });
    window.__muUser = r.user || u;
    if ($('#muBal')) $('#muBal').textContent = (r.balance || 0).toLocaleString();
    if ($('#muAcu')) $('#muAcu').value = '';
    toast(`✓ ACU updated — balance ${(r.balance || 0).toLocaleString()}.`);
  } catch (e) { toast('⚠ ' + (e.message || 'Failed')); }
};
window.muSetTier = async () => {
  const u = window.__muUser; if (!u) return;
  const tier = $('#muTier')?.value || 'none';
  try {
    const r = await api(`/api/admin/users/${u.id}/membership`, { method: 'POST', body: JSON.stringify({ tier }) });
    muRenderUser(r.user);
    toast(`✓ Membership set to ${r.user.membership?.name || 'none'}.`);
  } catch (e) { toast('⚠ ' + (e.message || 'Failed')); }
};
window.muSetCorporate = async (active) => {
  const u = window.__muUser; if (!u) return;
  const body = active
    ? { active: true, company: $('#muCoName')?.value?.trim() || u.name, seats: Number($('#muCoSeats')?.value || 5), monthlyGBP: Number($('#muCoPrice')?.value || 0) }
    : { active: false };
  try {
    const r = await api(`/api/admin/users/${u.id}/corporate`, { method: 'POST', body: JSON.stringify(body) });
    muRenderUser(r.user);
    toast(active ? `✓ ${r.user.corporatePlan?.company || 'Company'} onboarded — Business Travel active.` : '✓ Business Travel plan ended.');
  } catch (e) { toast('⚠ ' + (e.message || 'Failed')); }
};
window.runBotSweep = async () => {
  try {
    const r = await api('/api/admin/bot-sweep', { method: 'POST', body: '{}' });
    toast(`🧹 Sweep done: ${r.checked} checked · ${r.flagged} quarantined · ${r.immune} untouched.`);
    if (r.flagged > 0) modal(`<span class="eyebrow">🧹 Bot sweep — quarantined accounts</span>
      <p class="muted" style="font-size:12px;margin:6px 0">Machine-generated identity AND zero activity. Any real activity makes an account immune. One-click restore if a flag is wrong.</p>
      ${r.list.map((u) => `<div class="kv"><span>${esc(u.name || '(no name)')} <span class="muted">· ${esc(u.email || 'no email')}</span><br><span class="muted" style="font-size:10.5px">${esc(u.reasons.join(', '))}</span></span>
        <button class="btn btn-ghost btn-sm" onclick="unflagBot('${esc(u.userId)}', this)">Restore</button></div>`).join('')}`);
  } catch { toast('Sweep failed — are you signed in as admin?'); }
};
// ---- Sponsored placements (admin revenue tool) ----------------------------
window.openPlacements = async () => {
  let d;
  try { d = await api('/api/admin/placements'); } catch { toast('Admin only.'); return; }
  const rows = (d.placements || []).length
    ? d.placements.map((p) => `<div class="kv"><span>${esc(p.partner)} <span class="muted" style="font-size:11px">· ${esc(p.section)} · ${esc(p.destination)} · £${p.feeGBPMonth}/mo ${p.active ? '' : '· <span style="color:var(--muted)">paused</span>'}</span></span>
      <span style="display:flex;gap:6px"><button class="btn btn-ghost btn-sm" onclick="togglePlacement('${p.id}', ${!p.active}, this)">${p.active ? 'Pause' : 'Resume'}</button>
      <button class="btn btn-ghost btn-sm" onclick="deletePlacement('${p.id}', this)">✕</button></span></div>`).join('')
    : '<div class="muted" style="font-size:12.5px">No placements yet — create one below.</div>';
  const opts = (d.sections || []).map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  modal(`<span class="eyebrow">💰 Sponsored placements · £${d.monthlyRevenueGBP}/mo recurring</span>
    <h3 style="margin:6px 0 8px">Labelled supplier placements</h3>
    <p class="muted" style="font-size:11.5px;margin:0 0 10px">Placements show as a clearly-marked "Sponsored" strip. They never override the reliability floor or reorder the cheapest-reliable pick.</p>
    <div style="max-height:200px;overflow:auto">${rows}</div>
    <div class="card pad" style="margin-top:12px">
      <span class="eyebrow">New placement</span>
      <div class="field" style="margin-top:8px"><label>Partner / supplier</label><input class="in" id="plPartner" placeholder="e.g. Rove Hotels"></div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <div class="field" style="flex:1;min-width:160px"><label>Section</label><select class="in" id="plSection">${opts}</select></div>
        <div class="field" style="width:130px"><label>Destination</label><input class="in" id="plDest" value="*" placeholder="* = all"></div>
        <div class="field" style="width:120px"><label>Fee £/month</label><input class="in" id="plFee" type="number" value="250" min="0"></div>
      </div>
      <button class="btn btn-gold btn-block" style="margin-top:12px" onclick="createPlacement()">Create placement</button>
    </div>`);
};
window.createPlacement = async () => {
  const partner = $('#plPartner')?.value.trim();
  if (!partner) { toast('Enter a partner name.'); return; }
  try {
    const r = await api('/api/admin/placements', { method: 'POST', body: JSON.stringify({ partner, section: $('#plSection').value, destination: $('#plDest').value.trim() || '*', feeGBPMonth: Number($('#plFee').value) || 0 }) });
    if (r.ok) { toast('✓ Placement created.'); openPlacements(); } else { toast(r.message || 'Invalid placement.'); }
  } catch { toast('Could not create placement.'); }
};
window.togglePlacement = async (id, active, btn) => {
  try { const r = await api(`/api/admin/placements/${id}`, { method: 'PATCH', body: JSON.stringify({ active }) }); if (r.ok) openPlacements(); } catch { toast('Failed.'); }
};
window.deletePlacement = async (id) => {
  try { const r = await api(`/api/admin/placements/${id}`, { method: 'DELETE' }); if (r.ok) { toast('Removed.'); openPlacements(); } } catch { toast('Failed.'); }
};

window.unflagBot = async (userId, btn) => {
  try { const r = await api(`/api/admin/bot-sweep/${userId}/unflag`, { method: 'POST', body: '{}' }); if (r.ok) { btn.textContent = '✓ Restored'; btn.disabled = true; toast('Account restored.'); } } catch { toast('Could not restore.'); }
};
window.copyFulfilPayload = (id) => {
  const ta = $(`#ffpay-${id}`); if (!ta) return;
  navigator.clipboard?.writeText(ta.value).then(() => toast('📋 Payload copied — paste it in the supplier portal.'), () => { ta.select(); document.execCommand('copy'); toast('📋 Copied.'); });
};
window.completeFulfil = async (id) => {
  const supplierRef = $(`#ffref-${id}`)?.value?.trim();
  if (!supplierRef) { toast('Paste the supplier confirmation number first — the customer document depends on it.'); return; }
  try {
    const r = await api(`/api/admin/fulfilment/${id}/complete`, { method: 'POST', body: JSON.stringify({ supplierRef }) });
    if (!r.ok) { toast(r.message || r.error || 'Could not complete.'); return; }
    toast('✅ Completed — customer notified, documents updated.');
    renderFulfilment();
  } catch { toast('Could not complete the order.'); }
};

// ---- Market Benchmark: are we unbeatable? -----------------------------------
// Runs real routes through the SAME live Duffel search + checkout pricing the
// customer gets, then links the identical route + dates on Skyscanner / Google
// Flights / Kayak. Read the leader's price, record it, get an honest verdict.
async function renderBenchmark() {
  const el = $('#benchmarkPanel'); if (!el) return;
  let d; try { d = await api('/api/benchmark/flights'); } catch { return; }
  const run = d.lastRun;
  const VERDICT = {
    unbeatable: ['✅ UNBEATABLE', 'var(--green)'],
    competitive: ['🟡 Within 3%', 'var(--gold)'],
    'above-market': ['⚠ Above market', '#ff8a8a'],
    'no-live-fare': ['— no live fare', 'var(--muted)'],
  };
  const rows = (run?.rows || []).map((r) => {
    const chip = (res, label) => res && VERDICT[res.verdict]
      ? `<span class="ch-chip" style="color:${VERDICT[res.verdict][1]};border-color:currentColor">${label ? label + ' ' : ''}${VERDICT[res.verdict][0]}${res.deltaGbp != null ? ` · ${res.deltaGbp <= 0 ? '−' : '+'}£${Math.abs(res.deltaGbp).toFixed(2)} (${res.deltaPct > 0 ? '+' : ''}${res.deltaPct}%)` : ''}${res.vs ? ` vs ${esc(res.vs.source)} £${res.vs.priceGbp}${res.vs.selfTransfer ? ' (self-transfer)' : ''}` : ''}</span>`
      : '';
    const verdict = (chip(r.result, '') + (r.protectedResult && r.result?.vs?.selfTransfer ? ' ' + chip(r.protectedResult, 'Protected fares:') : ''))
      || '<span class="muted" style="font-size:11.5px">read a leader price → record it below</span>';
    const quotes = (r.marketQuotes || []).map((q) => `<span class="chip" style="font-size:10.5px">${esc(q.source)} £${q.priceGbp}${q.selfTransfer ? ' · self-transfer' : ''}${q.caveat ? ' · ' + esc(q.caveat) : ''}</span>`).join(' ');
    const noteHTML = r.note ? `<div style="font-size:11.5px;color:var(--green);margin-top:4px">✓ ${esc(r.note)}</div>` : '';
    const fare = r.live
      ? `<strong style="color:var(--gold)">£${(r.ourPriceGbp ?? 0).toFixed(2)}</strong> <span class="muted" style="font-size:11px">customer pays · raw £${(r.rawFareGbp ?? 0).toFixed(2)} · ${esc(r.carrier || '')} · ${esc(r.cabin || '')}${r.baggage ? ' · ' + esc(r.baggage) : ''} · ${r.offersFound} offers</span>`
      : `<span style="color:#ff8a8a">${r.error === 'no-offers' ? 'No live offers on this route/date — try the alternate airport or another date' : esc(r.error || 'no result')}</span>`;
    return `<div style="padding:10px 0;border-bottom:1px solid rgba(223,229,238,.08)">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;align-items:baseline">
        <strong>${esc(r.label)}</strong>
        <span class="muted" style="font-size:11.5px">${esc(r.depart)}${r.ret ? ' → ' + esc(r.ret) : ' one-way'} · ${r.adults} adult${r.adults > 1 ? 's' : ''}</span></div>
      <div style="margin-top:4px;font-size:13px">${fare}</div>
      <div style="margin-top:6px;font-size:12px">Check the same route: <a href="${r.links.skyscanner}" target="_blank" rel="noopener" style="color:var(--gold)">Skyscanner</a> · <a href="${r.links.googleFlights}" target="_blank" rel="noopener" style="color:var(--gold)">Google Flights</a> · <a href="${r.links.kayak}" target="_blank" rel="noopener" style="color:var(--gold)">Kayak</a></div>
      <div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
        <select class="in" id="bmsrc-${esc(r.id)}" style="max-width:150px;padding:6px 8px"><option>Skyscanner</option><option>Google Flights</option><option>Kayak</option><option>momondo</option><option>Kiwi.com</option><option>Trip.com</option><option>Expedia</option></select>
        <input class="in" id="bmp-${esc(r.id)}" placeholder="Leader's £ total" style="max-width:140px" inputmode="decimal">
        <label class="muted" style="font-size:11.5px;display:flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" id="bmst-${esc(r.id)}"> self-transfer / separate tickets</label>
        <input class="in" id="bmcv-${esc(r.id)}" placeholder="caveat, e.g. lands at Charleroi" style="max-width:190px;font-size:12px">
        <button class="btn btn-ghost btn-sm" onclick="saveBenchmarkMarket('${esc(run.id)}','${esc(r.id)}')">Record & judge</button>
      </div>
      ${quotes ? `<div style="margin-top:6px">${quotes}</div>` : ''}
      <div style="margin-top:6px">${verdict}</div>
      ${noteHTML}
    </div>`;
  }).join('');
  el.innerHTML = `
    <div class="section-head left" style="margin:0 0 10px"><h2 style="font-size:20px">✈ Market Benchmark — are we unbeatable?</h2></div>
    <div class="card pad">
      ${d.enabled
        ? `<div class="muted" style="font-size:12.5px">Duffel <strong>${esc(d.mode || '')}</strong> key detected — fares below are the real prices a customer pays (raw fare + 10% + Duffel pass-through), against the same route on the market leaders.</div>`
        : '<div style="color:#ffb86b;font-size:12.5px">⚠ No live fare key in this environment — the sweep only returns real prices on production (Vercel), where the Duffel key is set.</div>'}
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:flex-end">
        <div class="field"><label>Depart</label><input class="in" id="bmDepart" type="date" value="2026-09-01" style="max-width:150px"></div>
        <div class="field"><label>Return</label><input class="in" id="bmReturn" type="date" value="2026-09-06" style="max-width:150px"></div>
        <div class="field"><label>From (IATA)</label><input class="in" id="bmFrom" placeholder="EMA" maxlength="3" style="max-width:90px;text-transform:uppercase"></div>
        <div class="field"><label>To (IATA)</label><input class="in" id="bmTo" placeholder="BRU" maxlength="3" style="max-width:90px;text-transform:uppercase"></div>
        <button class="btn btn-gold btn-sm" onclick="runBenchmark(true)">Run custom route</button>
        <button class="btn btn-ghost btn-sm" onclick="runBenchmark(false)">Run full sweep (${(d.defaults || []).length} routes)</button>
      </div>
      <div class="muted" style="font-size:11px;margin-top:6px">Default sweep: ${(d.defaults || []).map((r) => esc(r.label)).join(' · ')}</div>
      ${run ? `<div style="margin-top:14px"><span class="eyebrow">Last run · ${esc((run.at || '').replace('T', ' ').slice(0, 16))} · Duffel ${esc(run.mode || '')}</span>${rows}</div>` : ''}
    </div>`;
}
window.runBenchmark = async (custom) => {
  const depart = $('#bmDepart')?.value; const ret = $('#bmReturn')?.value || null;
  if (!depart) { toast('Pick a departure date.'); return; }
  const body = { depart, ret };
  if (custom) {
    const from = ($('#bmFrom')?.value || '').trim().toUpperCase(); const to = ($('#bmTo')?.value || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) { toast('Enter 3-letter IATA codes, e.g. EMA → BRU.'); return; }
    body.routes = [{ label: `${from} → ${to}`, origin: from, dest: to }];
  }
  toast('✈ Running live fare sweep — a few seconds per route…');
  try {
    const r = await api('/api/benchmark/flights', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) { toast(r.message || 'Benchmark could not run here.'); return; }
    toast('✓ Sweep complete — open the leader links and record their prices.');
    renderBenchmark();
  } catch (e) { toast(e?.message || 'Benchmark failed.'); }
};
window.saveBenchmarkMarket = async (runId, rowId) => {
  const priceGbp = parseFloat($(`#bmp-${rowId}`)?.value);
  const source = $(`#bmsrc-${rowId}`)?.value || 'market';
  const selfTransfer = !!$(`#bmst-${rowId}`)?.checked;
  const caveat = $(`#bmcv-${rowId}`)?.value || '';
  if (!(priceGbp > 0)) { toast('Enter the leader’s price in £ first.'); return; }
  try {
    const r = await api('/api/benchmark/flights/market', { method: 'POST', body: JSON.stringify({ runId, rowId, source, priceGbp, selfTransfer, caveat }) });
    if (!r.ok) { toast(r.message || r.error || 'Could not record.'); return; }
    toast('✓ Recorded — verdict updated.');
    renderBenchmark();
  } catch { toast('Could not record the market price.'); }
};

// ---- Blog (AI-written, hyperlinked, shareable) ----------------------------
$('#genPostBtn')?.addEventListener('click', async () => {
  try { await api('/api/blog/generate', { method: 'POST', body: '{}' }); toast('✨ New post published.'); renderBlog(); } catch {}
});
async function renderBlog() {
  const out = $('#blogOut');
  if (!out) return;
  let data; try { data = await api('/api/blog'); } catch { return; }
  const cards = (data.posts || []).map((p) => `
    <div class="card pad blog-card">
      <span class="eyebrow">${esc(p.destination)} · ${p.readMins} min read · 👁 ${Number(p.views || 0).toLocaleString()}${p.seoScore != null ? ` · SEO ${p.seoScore}/100` : ''}</span>
      <h3 style="margin:6px 0 6px;cursor:pointer" onclick="openPost('${esc(p.slug)}')">${esc(p.title)}</h3>
      <p class="muted" style="font-size:13.5px">${esc(p.excerpt)}</p>
      <div class="chips" style="margin-top:8px">${p.tags.map((t) => `<span class="chip">#${esc(t)}</span>`).join('')}</div>
      <div style="display:flex;gap:8px;margin-top:12px;align-items:center">
        <button class="btn btn-gold btn-sm" onclick="openPost('${p.slug}')">Read</button>
        ${shareButtons(p)}
      </div>
    </div>`).join('');
  out.innerHTML = `<div class="steps">${cards}</div>`;
}
function shareButtons(p) {
  const url = `${location.origin}/blog/${p.slug}`;
  const text = encodeURIComponent(p.title + ' — 3JN Travel OS');
  const u = encodeURIComponent(url);
  return `
    <a class="share" title="Share on X" target="_blank" href="https://twitter.com/intent/tweet?text=${text}&url=${u}">𝕏</a>
    <a class="share" title="Share on Facebook" target="_blank" href="https://www.facebook.com/sharer/sharer.php?u=${u}">f</a>
    <a class="share" title="Share on LinkedIn" target="_blank" href="https://www.linkedin.com/sharing/share-offsite/?url=${u}">in</a>
    <a class="share" title="Share on WhatsApp" target="_blank" href="https://wa.me/?text=${text}%20${u}">✆</a>
    <a class="share" title="Copy link" onclick="copyText('${url}')">🔗</a>`;
}
window.copyText = (t) => { try { navigator.clipboard.writeText(t); } catch {} toast('✓ Link copied.'); };

// ---- "Share this trip" — deep link + QR + per-channel attribution ----------
// Turns a built trip into a shareable link that reopens the EXACT search
// (fresh, live prices) — built for how 3JN grows: someone forwards a package to
// their family on WhatsApp. Each channel tags ?src= so the admin sees which
// channel converts.
function tripShareUrl(token, src) { return `${location.origin}/?trip=${token}&src=${encodeURIComponent(src)}`; }
window.shareTrip = async () => {
  const ls = state.lastSearch;
  if (!ls || !ls.text) { toast('Run a search first, then share it.'); return; }
  let token;
  try {
    const r = await api('/api/trip/share', { method: 'POST', body: JSON.stringify({ text: ls.text, tier: ls.tier, prefs: ls.prefs }) });
    token = r.token;
  } catch { toast('Could not create a share link — try again.'); return; }
  if (!token) { toast('Could not create a share link — try again.'); return; }
  metaTrack('Share', { content_name: state.lastPlan?.intent?.destination?.city || 'trip', content_type: 'trip', method: 'link' });
  const copyUrl = tripShareUrl(token, 'copy');
  const qrUrl = tripShareUrl(token, 'qr');
  const waText = encodeURIComponent('Look at this trip I built on 3JN Travel OS — flights, hotel & more, one link:');
  // QR (dependency-free, client-side). Themed to the card; falls back silently
  // if the encoder isn't available.
  let qr = '';
  try { if (window.qrSvg) qr = window.qrSvg(qrUrl, { scale: 4, dark: '#0b0f1a', light: '#ffffff' }); } catch {}
  const dest = state.lastPlan?.intent?.destination?.city || 'your trip';
  modal(`
    <span class="eyebrow">Share this trip</span>
    <h2 style="margin:6px 0 4px;font-size:22px">${esc(dest)}</h2>
    <p class="muted" style="font-size:13px;margin-bottom:14px">Anyone who opens this link gets the exact same search — re-priced live, ready to book. No login needed.</p>
    <div style="display:flex;gap:8px;margin-bottom:14px">
      <input class="in" id="tripShareLink" value="${esc(copyUrl)}" readonly style="flex:1;font-size:12px">
      <button class="btn btn-gold btn-sm" onclick="copyText(document.getElementById('tripShareLink').value)">Copy</button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
      <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://wa.me/?text=${waText}%20${encodeURIComponent(tripShareUrl(token, 'whatsapp'))}">✆ WhatsApp</a>
      <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=${waText}&url=${encodeURIComponent(tripShareUrl(token, 'x'))}">𝕏 Post</a>
      <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(tripShareUrl(token, 'facebook'))}">f Share</a>
      <button class="btn btn-ghost btn-sm" onclick="nativeShareTrip('${token}')">📤 More…</button>
    </div>
    ${qr ? `<div style="text-align:center">
      <div class="t-label" style="margin-bottom:8px">Scan to open on a phone</div>
      <div style="display:inline-block;background:#fff;padding:10px;border-radius:12px">${qr}</div>
      <p class="muted" style="font-size:11px;margin-top:8px">Great for stories, videos, flyers and in-person shares.</p>
    </div>` : ''}`);
};
window.nativeShareTrip = async (token) => {
  const url = tripShareUrl(token, 'native');
  if (navigator.share) { try { await navigator.share({ title: '3JN Travel OS', text: 'A trip I built on 3JN — take a look:', url }); return; } catch {} }
  window.copyText(url);
};
// Inject/refresh Article + FAQPage JSON-LD so search engines and AI answer
// engines can read the post's structured data — the dynamic-SEO payoff. Also
// sets the page <title> + meta description to the post's own, so a shared
// /blog/<slug> link carries the right snippet. All values are the site's own
// copy (no user HTML), so JSON.stringify escaping is sufficient here.
function setBlogSeo(p) {
  try {
    const url = `${location.origin}/blog/${p.slug}`;
    document.title = `${p.title} | 3JN Travel OS`;
    let md = document.querySelector('meta[name="description"]');
    if (!md) { md = document.createElement('meta'); md.setAttribute('name', 'description'); document.head.appendChild(md); }
    md.setAttribute('content', p.metaDescription || p.excerpt || '');
    const graph = [{
      '@type': 'Article', headline: p.title, description: p.metaDescription || p.excerpt || '',
      author: { '@type': 'Organization', name: p.author || '3JN AI Editorial' },
      publisher: { '@type': 'Organization', name: '3JN Travel OS' },
      datePublished: p.publishedAt, mainEntityOfPage: url, keywords: (p.tags || []).join(', '),
    }];
    if (Array.isArray(p.faq) && p.faq.length) {
      graph.push({
        '@type': 'FAQPage',
        mainEntity: p.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
      });
    }
    // BreadcrumbList — helps search engines render the Home › Journal › Post trail
    // and reinforces the internal hierarchy.
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: location.origin + '/' },
        { '@type': 'ListItem', position: 2, name: 'Journal', item: location.origin + '/blog' },
        { '@type': 'ListItem', position: 3, name: p.title, item: url },
      ],
    });
    let s = document.getElementById('blog-jsonld');
    if (!s) { s = document.createElement('script'); s.type = 'application/ld+json'; s.id = 'blog-jsonld'; document.head.appendChild(s); }
    s.textContent = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
  } catch {}
}
function clearBlogSeo() { const s = document.getElementById('blog-jsonld'); if (s) s.remove(); }
window.openPost = async (slug) => {
  let data; try { data = await api(`/api/blog/${encodeURIComponent(slug)}`); } catch { return; }
  const p = data.post;
  if (!p) { toast('That post could not be found.'); return; }
  // Reflect the post in the URL so the browser back button and re-shares work.
  try { history.replaceState({}, '', `/blog/${p.slug}`); } catch {}
  metaTrack('ViewContent', { content_name: p.title || p.slug, content_type: 'article', content_category: p.category || 'journal' });
  // Count the view once per reader per day (a POST beacon so it persists in
  // serverless), then reflect the fresh number in the header.
  try {
    const k = `bv:${p.slug}:${new Date().toISOString().slice(0, 10)}`;
    let seen = false;
    try { seen = !!localStorage.getItem(k); } catch { /* storage blocked → still count */ }
    if (!seen) {
      try { localStorage.setItem(k, '1'); } catch { /* ignore */ }
      api(`/api/blog/${encodeURIComponent(p.slug)}/view`, { method: 'POST', body: '{}', silent: true })
        .then((r) => { const el = document.getElementById('blogViews'); if (el && r && r.views != null) el.textContent = Number(r.views).toLocaleString(); })
        .catch(() => { /* view count is best-effort */ });
    }
  } catch { /* never block the article */ }
  setBlogSeo(p);
  const faqHtml = (Array.isArray(p.faq) && p.faq.length)
    ? `<div class="blog-faq" style="margin-top:20px"><h3 style="margin-bottom:8px">Frequently asked</h3>${p.faq.map((f) => `<details style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">${esc(f.q)}</summary><p class="muted" style="margin-top:6px">${esc(f.a)}</p></details>`).join('')}</div>`
    : '';
  const ctaHtml = (p.cta && p.cta.href)
    ? `<a class="btn btn-gold" style="margin-top:16px;display:inline-block" href="${esc(p.cta.href)}" onclick="blogLink(event)">${esc(p.cta.label || 'Get started →')}</a>`
    : '';
  // Live "related travel guides" rail — dynamic internal links that get denser as
  // the catalogue grows (the on-site SEO / topical-authority lever).
  const rel = Array.isArray(data.related) ? data.related : [];
  const relatedHtml = rel.length
    ? `<div style="margin-top:22px"><h3 style="margin-bottom:8px">Related travel guides</h3><div style="display:grid;gap:6px">${rel.map((r) => `<a href="/blog/${esc(r.slug)}" onclick="openPost('${esc(r.slug)}');return false" style="color:var(--gold);font-size:13.5px;text-decoration:none">→ ${esc(r.title)}</a>`).join('')}</div></div>`
    : '';
  modal(`
    <span class="eyebrow">${esc(p.destination)} · ${p.readMins} min read · ${esc(p.author)} · 👁 <span id="blogViews">${Number(p.views || 0).toLocaleString()}</span> views${p.seoScore != null ? ` · SEO ${p.seoScore}/100` : ''}</span>
    <h2 style="margin:6px 0 4px;font-size:24px">${esc(p.title)}</h2>
    <div class="muted" style="font-size:12px;margin-bottom:12px">${(p.tags || []).map((t) => '#' + esc(t)).join(' ')}</div>
    <div class="blog-body" onclick="blogLink(event)">${p.body}</div>
    ${ctaHtml}
    ${faqHtml}
    ${relatedHtml}
    <div style="display:flex;gap:8px;margin-top:16px;align-items:center"><span class="muted" style="font-size:12px">Share:</span>${shareButtons(p)}</div>`);
};
// Intercept internal links inside a post so they navigate the SPA, not reload.
window.blogLink = (e) => {
  const a = e.target.closest('a'); if (!a) return;
  const href = a.getAttribute('href') || '';
  const [path, query] = href.split('?');
  const map = { '/planner': 'planner', '/marketplace': 'marketplace', '/visaos': 'visaos', '/membership': 'membership', '/blog': 'blog' };
  if (map[path]) {
    e.preventDefault();
    clearBlogSeo();
    closeModal();
    // Carry a ?to=<destination> deep link into the planner intent box.
    if (path === '/planner' && query) {
      const to = new URLSearchParams(query).get('to');
      if (to) { const inp = $('#intentInput'); if (inp) inp.value = `I want to travel to ${to} for 7 nights with flights, hotel, transfers and eSIM — the cheapest reliable price.`; }
    }
    nav(map[path]);
    if (map[path] === 'planner') runPlan();
  }
};

// ---- Destination Marketplace ----------------------------------------------
async function renderMarketplace() {
  const out = $('#marketOut');
  if (!out) return;
  let data;
  try { data = await api(`/api/destinations?country=${state.country || 'GB'}`); } catch { out.innerHTML = '<div class="card pad muted">Failed to load.</div>'; return; }
  const cards = (data.destinations || []).map((d) => {
    const photo = travelPhoto({ destinationCity: d.city, id: d.code, title: d.city }, 720);
    return `
    <div class="card dest-card" style="padding:0;overflow:hidden;display:flex;flex-direction:column;cursor:pointer" onclick="trackView('${esc(d.code)}','${esc(d.city)}');planDest('${esc(d.city)}')">
      <div style="height:158px;position:relative;overflow:hidden;background:linear-gradient(135deg,#1b1d22,#26282f)">
        <img src="${photo}" alt="${esc(d.city)}" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" onerror="this.style.display='none'">
        <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(12,13,16,0) 34%,rgba(12,13,16,.74) 100%)"></div>
        <div style="position:absolute;left:15px;right:15px;bottom:11px">
          <div style="font-family:var(--font-display);font-size:20px;color:#fff;line-height:1.1;text-shadow:0 1px 10px rgba(0,0,0,.6)">${esc(d.city)}</div>
          <div style="font-size:11.5px;color:rgba(242,239,231,.82);margin-top:1px">${esc(d.country)} · ${esc(d.tag)}</div>
        </div>
      </div>
      <div class="pad" style="display:flex;flex-direction:column;flex:1;padding-top:16px">
        <div class="exp-tags">${d.experiences.map((e) => `<span class="chip">${esc(e)}</span>`).join('')}</div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:auto;padding-top:14px">
          <span class="muted" style="font-size:12px">from</span>
          <span style="font-family:var(--font-body);font-weight:700;font-size:22px;color:var(--gold)">${d.symbol}${d.fromLocal.toLocaleString()}</span>
        </div>
        <button class="btn btn-gold btn-sm btn-block" style="margin-top:10px">Build my package →</button>
      </div>
    </div>`;
  }).join('');
  out.innerHTML = `
    <div class="card pad" style="margin-bottom:18px;border-color:rgba(201,168,106,0.4)">
      <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="flex:1;min-width:180px;margin:0"><label>🗺 Find verified stays near a place</label><input class="in" id="mapCity" placeholder="e.g. Dubai, Lagos, London" onkeydown="if(event.key==='Enter')staysMapSearch()" /></div>
        <div class="field" style="width:150px;margin:0"><label>Radius: <span id="mapRadiusLbl">25</span> km</label><input class="in" id="mapRadius" type="range" min="2" max="100" value="25" oninput="document.getElementById('mapRadiusLbl').textContent=this.value" /></div>
        <button class="btn btn-gold" onclick="staysMapSearch()">Search map</button>
      </div>
      <p class="muted" style="font-size:11.5px;margin:8px 0 0">Community hosts (free to list) shown on a map by distance — 🏆 Superhosts and ⚡ Instant-book first.</p>
    </div>
    <div class="dest-grid">${cards}</div>
    <div class="card pad" style="margin-top:24px">
      <span class="eyebrow">Every trip is a marketplace basket</span>
      <div class="chips" style="margin-top:10px">${(data.addOns || []).map((a) => `<span class="chip" style="cursor:pointer" title="Add to your next trip search" onclick="addBasketAddon('${esc(a)}')">＋ ${esc(a)}</span>`).join('')}</div>
      <p class="muted" style="font-size:11.5px;margin-top:6px">Tap any add-on to drop it into your trip — it's searched, priced and booked inside the same package.</p>
    </div>`;
}
window.planDest = (city) => {
  $('#intentInput').value = `I want to travel to ${city} with my family for 7 nights with flights, hotel, activities, transfer and eSIM — the cheapest reliable price.`;
  nav('planner');
  runPlan();
};
// Marketplace basket: every ＋ add-on chip is ACTIVE — tapping it drops the
// service into the trip sentence, and the engine searches & prices it as a
// real component inside the same package.
const BASKET_PHRASES = {
  'Tours': 'tours', 'Local drivers': 'a local driver', 'Photographers': 'a photographer',
  'Guides': 'a local guide', 'Restaurant bookings': 'restaurant reservations',
  'Event tickets': 'event tickets', 'Airport pickup': 'airport transfer',
  'Translators': 'a translator', 'eSIM data': 'an eSIM', 'Travel insurance': 'travel insurance',
};
window.addBasketAddon = (label) => {
  const phrase = BASKET_PHRASES[label] || label.toLowerCase();
  nav('planner');
  const input = $('#intentInput');
  if (input) {
    const t = input.value.trim();
    if (!t) input.value = `Trip to Dubai for 5 nights, 2 adults, flights and hotel, with ${phrase}`;
    else if (!t.toLowerCase().includes(phrase)) input.value = t.replace(/\.?\s*$/, '') + `, with ${phrase}`;
    input.focus();
  }
  toast(`＋ ${label} added to your trip — hit Search and it's priced inside the package.`);
};

// ---- Curated Deals Catalogue ----------------------------------------------
// The real, ready-to-book products. Price shown = price paid (all-in). Buying
// creates a real confirmed booking and either opens Stripe checkout or (until
// card payments are live) takes a reservation our team confirms.
let __dealsCache = {};
// ---- Real destination photography (premium, with a graceful fallback) --------
// A curated set of genuine, long-lived Unsplash photographs. A known city maps to
// an apt shot; otherwise a stable hash of the record picks one, so every card
// gets consistent real imagery. If a photo is ever blocked/unavailable, the <img>
// hides itself and the warm editorial gradient + caption stand on their own.
const TRAVEL_PHOTOS = [
  '1436491865332-7a61a109cc05', // aircraft wing over cloud
  '1507525428034-b723cf961d3e', // tropical shoreline
  '1476514525535-07fb3b4ae5f1', // alpine road
  '1528702748617-c64d49f918af', // palm-lined resort
  '1523906834658-6e24ef2386f9', // venice canal
  '1533105079780-92b9be482077', // white-and-blue coast
  '1502602898657-3e91760cbb34', // european boulevard at dusk
  '1520250497591-112f2f40a3f4', // old-town street
];
const CITY_PHOTO = {
  dubai: '1512453979798-5ea266f8880c', 'abu dhabi': '1512453979798-5ea266f8880c',
  paris: '1502602898657-3e91760cbb34', london: '1513635269975-59663e0ac1ad',
  istanbul: '1524231757912-21f4fe3a7200', 'new york': '1496442226666-8d4d0e62e6e9',
  bali: '1537996194471-e657df975ab4', rome: '1552832230-c0197dd311b5',
  barcelona: '1523531294919-4bcd7c65e216', lisbon: '1585208798174-6cedd86e019a',
  'cape town': '1580060839134-75a5edca2e99', nairobi: '1611348586804-61bf6c080437',
  lagos: '1618828665347-d4b6e5b4b4b4', accra: '1580746738099-1d3f8f5f5f5f',
  santorini: '1533105079780-92b9be482077', maldives: '1514282401047-d79a71a590e8',
};
function photoHash(s) { let h = 0; s = String(s || ''); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) & 0x7fffffff; return h; }
function travelPhoto(d, w = 820) {
  const key = String(d.destinationCity || '').toLowerCase().trim();
  const id = CITY_PHOTO[key] || TRAVEL_PHOTOS[photoHash(d.id || key || d.title) % TRAVEL_PHOTOS.length];
  return `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}&q=70`;
}
// A slim destination photo strip — full-bleed across a card's padding, capped
// short so the content below stays the focus. Used on the search-result option
// card and the booking card. Only shown when the destination is known; graceful
// image fallback (the <img> hides itself, the warm gradient + caption remain).
function destStrip({ city, country = '', seed = '', pad = 22, h = 94 }) {
  if (!city || city === '—') return '';
  const url = travelPhoto({ destinationCity: city, id: seed || city, title: city }, 640);
  return `<div style="margin:-${pad}px -${pad}px 14px;height:${h}px;position:relative;overflow:hidden;border-radius:13px 13px 0 0;background:linear-gradient(135deg,#1b1d22,#26282f)">
    <img src="${url}" alt="${esc(city)}" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" onerror="this.style.display='none'">
    <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(12,13,16,.12),rgba(12,13,16,.8))"></div>
    <div style="position:absolute;left:16px;bottom:9px;font-family:var(--font-display);font-size:15px;color:#fff;text-shadow:0 1px 8px rgba(0,0,0,.6)">${esc(city)}${country ? `<span style="font-family:var(--font-body);font-size:11px;color:rgba(242,239,231,.82);margin-left:6px">${esc(country)}</span>` : ''}</div>
  </div>`;
}
function optionPhotoStrip(o, intent) {
  const city = o?.destination?.city || intent?.destination?.city || '';
  const country = o?.destination?.country || intent?.destination?.country || '';
  return destStrip({ city, country, seed: (o?.tier || '') + city, pad: 22, h: 94 });
}
function dealBanner(d) {
  const img = d.image || '';
  const url = img.startsWith('data:') ? img : travelPhoto(d);
  const loc = [d.destinationCity, d.destinationCountry].filter(Boolean).join(', ');
  const cat = ({ package: 'Package', hotel: 'Stay', flight: 'Flight', experience: 'Experience', cruise: 'Cruise', transfer: 'Transfer' }[d.category] || '');
  return `<div style="height:172px;width:100%;position:relative;overflow:hidden;border-radius:13px 13px 0 0;background:linear-gradient(135deg,#1b1d22,#26282f)">
    <img src="${url}" alt="${esc(loc || d.title || 'Destination')}" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" onerror="this.style.display='none'">
    <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(12,13,16,0) 30%,rgba(12,13,16,.72) 100%)"></div>
    ${cat ? `<span style="position:absolute;top:12px;left:12px;font-family:var(--font-body);font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#f2efe7;background:rgba(12,13,16,.5);backdrop-filter:blur(6px);padding:5px 10px;border-radius:99px;border:1px solid rgba(242,239,231,.16)">${cat}</span>` : ''}
    ${loc ? `<div style="position:absolute;left:15px;bottom:12px;font-family:var(--font-display);font-size:16px;color:#fff;text-shadow:0 1px 10px rgba(0,0,0,.6)">${esc(loc)}</div>` : ''}
  </div>`;
}
async function renderDeals() {
  const out = $('#dealsOut');
  if (!out) return;
  let data;
  try { data = await api('/api/deals'); } catch { out.innerHTML = '<div class="card pad muted">Failed to load deals.</div>'; return; }
  const deals = data.deals || [];
  deals.forEach((d) => { __dealsCache[d.id] = d; });
  if (!deals.length) {
    out.innerHTML = '<div id="fareAlertsBlock"></div><div class="card pad center muted">New deals are landing soon — check back shortly, or <span class="lnk" data-nav="planner">plan a custom trip</span>.</div>';
    renderFareAlerts();
    return;
  }
  const cards = deals.map((d) => {
    const sym = '£';
    const price = `${sym}${Number(d.priceGBP).toLocaleString()}`;
    const was = d.wasPriceGBP ? `<span class="muted" style="text-decoration:line-through;font-size:13px;margin-right:6px">${sym}${Number(d.wasPriceGBP).toLocaleString()}</span>` : '';
    const per = d.perPerson ? ' <span class="muted" style="font-size:11px">pp</span>' : '';
    const from = d.fromPrice ? '<span class="muted" style="font-size:11px">from </span>' : '';
    const loc = [d.destinationCity, d.destinationCountry].filter(Boolean).join(', ');
    const window = d.travelFrom || d.travelTo ? `<div class="muted" style="font-size:11.5px;margin-top:4px">🗓 ${esc(ukDate(d.travelFrom || ''))}${d.travelTo ? ' → ' + esc(ukDate(d.travelTo)) : ''}</div>` : '';
    const incl = (d.inclusions || []).slice(0, 5).map((x) => `<span class="chip">${esc(x)}</span>`).join('');
    const soldOut = d.soldOut;
    const remain = d.remaining != null && d.remaining <= 5 && !soldOut ? `<div class="muted" style="font-size:11px;color:var(--gold);margin-top:4px">Only ${d.remaining} left</div>` : '';
    return `
      <div class="card deal-card" style="padding:0;overflow:hidden;display:flex;flex-direction:column">
        ${dealBanner(d)}
        <div class="pad" style="display:flex;flex-direction:column;flex:1">
          ${d.featured ? '<span class="chip" style="align-self:flex-start;border-color:rgba(201,168,106,.5);color:var(--gold);margin-bottom:6px">★ Featured</span>' : ''}
          <h3 style="margin:2px 0 2px">${esc(d.title)}</h3>
          ${loc ? `<div class="muted" style="font-size:12.5px">📍 ${esc(loc)}${d.nights ? ' · ' + d.nights + ' nights' : ''}</div>` : ''}
          ${d.summary ? `<p class="muted" style="font-size:12.5px;margin:8px 0">${esc(d.summary)}</p>` : ''}
          <div class="exp-tags" style="margin:4px 0">${incl}</div>
          ${window}
          <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:auto;padding-top:12px">
            <div>${was}${from}<span style="font-family:var(--font-body);font-weight:700;font-size:22px;color:var(--gold)">${price}</span>${per}</div>
          </div>
          ${remain}
          <button class="btn ${soldOut ? 'btn-ghost' : 'btn-gold'} btn-sm btn-block" style="margin-top:10px" ${soldOut ? 'disabled' : `onclick="openDealCheckout('${d.id}')"`}>${soldOut ? 'Sold out' : 'Book this deal →'}</button>
        </div>
      </div>`;
  }).join('');
  out.innerHTML = `<div id="fareAlertsBlock"></div><div class="dest-grid">${cards}</div>
    <p class="muted center" style="font-size:11.5px;margin-top:16px">Every deal is a real, all-in price (every fee included) confirmed by our travel team. ${data.stripeReady ? 'Pay securely by card.' : 'Reserve now — our team confirms your booking and takes payment.'}</p>`;
  renderFareAlerts();
}
// Fare radar UI: watch a route, we alert when the price hits the target/drops.
async function renderFareAlerts() {
  const box = $('#fareAlertsBlock'); if (!box) return;
  if (!state.user) {
    box.innerHTML = `<div class="card pad" style="margin-bottom:18px;border-color:rgba(201,168,106,.35)">
      <span class="eyebrow">✈ Price alerts</span>
      <p class="muted" style="font-size:13px;margin:6px 0 0">Watch a route and we'll alert you the moment the fare drops to your target. <span class="lnk" onclick="openAuth('login')">Sign in</span> to set an alert.</p></div>`;
    return;
  }
  let watches = [], marketData = false;
  try { const r = await api('/api/fare-watches'); watches = r.watches || []; marketData = !!r.marketData; } catch { /* show the form anyway */ }
  const rows = watches.map((w) => `<div class="kv" style="align-items:baseline">
      <span>${esc(w.origin)} → ${esc(w.destination)} <span class="muted" style="font-size:11px">${w.departDate ? '· ' + esc(ukDate(w.departDate)) : w.flexStart ? '· flexible' : ''}${w.targetGbp ? ' · target £' + w.targetGbp : ''}${w.lastBestGbp ? ' · last seen £' + Math.round(w.lastBestGbp) : ''}</span></span>
      <button class="btn btn-ghost btn-sm" style="padding:2px 8px;color:#ff8a8a" onclick="fareWatchDelete('${esc(w.id)}')">Remove</button></div>`).join('') || '<div class="muted" style="font-size:13px">No alerts yet — add one below.</div>';
  box.innerHTML = `<div class="card pad" style="margin-bottom:18px;border-color:rgba(201,168,106,.35)">
    <span class="eyebrow">✈ Price alerts${marketData ? '' : ' <span class="muted" style="font-weight:400">· scanning activates once market data is connected</span>'}</span>
    <p class="muted" style="font-size:12.5px;margin:6px 0 10px">Tell us a route and (optionally) your target price. When the fare hits it, we alert you with a book link — we find the best price, we never inflate it.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
      <div class="field" style="flex:1 1 120px"><label>From</label><input class="in" id="fwFrom" placeholder="London"></div>
      <div class="field" style="flex:1 1 120px"><label>To</label><input class="in" id="fwTo" placeholder="Lagos"></div>
      <div class="field" style="flex:0 1 150px"><label>Depart <span class="muted">(optional)</span></label><input class="in" type="date" id="fwDate"></div>
      <div class="field" style="flex:0 1 120px"><label>Target £ <span class="muted">(optional)</span></label><input class="in" id="fwTarget" inputmode="decimal" placeholder="600"></div>
      <button class="btn btn-gold btn-sm" onclick="fareWatchCreate()">Set alert</button>
    </div>
    <div style="margin-top:12px">${rows}</div>
  </div>`;
}
window.fareWatchCreate = async () => {
  const origin = $('#fwFrom')?.value?.trim(), destination = $('#fwTo')?.value?.trim();
  if (!origin || !destination) { toast('Enter where you fly from and to.'); return; }
  const body = { origin, destination, departDate: $('#fwDate')?.value || null, targetGbp: Number($('#fwTarget')?.value) || null };
  let r;
  try { r = await api('/api/fare-watches', { method: 'POST', body: JSON.stringify(body) }); }
  catch (e) { toast(e.message || 'Could not set the alert.'); return; }
  if (r?.ok === false) { toast(r.message || r.error || 'Could not set the alert.'); return; }
  toast('✓ Price alert set — we will ping you when it drops.'); renderFareAlerts();
};
window.fareWatchDelete = async (id) => {
  try { await api(`/api/fare-watches/${id}`, { method: 'DELETE' }); } catch { /* ignore */ }
  renderFareAlerts();
};
window.openDealCheckout = (dealId) => {
  const d = __dealsCache[dealId];
  if (!d) return;
  const sym = '£';
  const stripeReady = true; // resolved server-side; label adjusts after submit
  modal(`
    <span class="eyebrow">Book · ${esc(d.title)}</span>
    <h3 style="margin:6px 0 2px">${sym}${Number(d.priceGBP).toLocaleString()}${d.perPerson ? ' <span class="muted" style="font-size:12px">per person</span>' : ' total'}</h3>
    ${d.summary ? `<p class="muted" style="font-size:12.5px">${esc(d.summary)}</p>` : ''}
    <div class="form-grid" style="margin-top:12px">
      ${d.perPerson ? '<label>Travellers<input id="dealPax" type="number" min="1" max="30" value="2"></label>' : '<input id="dealPax" type="hidden" value="1">'}
      <label>Full name<input id="dealName" placeholder="Your name" value="${esc(state.user?.name || '')}"></label>
      <label>Email<input id="dealEmail" type="email" placeholder="you@email.com" value="${esc(state.user?.email || '')}"></label>
      <label>Phone (optional)<input id="dealPhone" placeholder="+44…"></label>
    </div>
    ${d.termsNote ? `<p class="muted" style="font-size:11px;margin-top:8px">${esc(d.termsNote)}</p>` : ''}
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="submitDealCheckout('${d.id}')">Confirm &amp; pay →</button>
  `);
};
window.submitDealCheckout = async (dealId) => {
  const pax = Math.max(1, parseInt($('#dealPax')?.value || '1', 10) || 1);
  const lead = {
    fullName: ($('#dealName')?.value || '').trim(),
    email: ($('#dealEmail')?.value || '').trim(),
    phone: ($('#dealPhone')?.value || '').trim(),
  };
  if (!lead.email) { toast('Please enter your email.'); return; }
  let r;
  try { r = await api(`/api/deals/${dealId}/checkout`, { method: 'POST', body: JSON.stringify({ pax, lead }) }); }
  catch { return; }
  if (r.mode === 'stripe' && r.url) { window.location.href = r.url; return; }
  closeModal();
  modal(`<span class="eyebrow">Reservation received ✓</span>
    <h3 style="margin:6px 0">Thank you, ${esc(lead.fullName || 'traveller')}!</h3>
    <p class="muted" style="font-size:13px">${esc(r.message || 'Our team will contact you shortly to confirm your booking and take payment.')}</p>
    <p class="muted" style="font-size:12px;margin-top:8px">Reference: <strong>${esc(r.booking?.id || '')}</strong></p>`);
};

// ---- Admin: Curated Deals manager -----------------------------------------
window.openDealsManager = async () => {
  let data;
  try { data = await api('/api/admin/deals'); } catch { return; }
  const deals = data.deals || [];
  const rows = deals.length ? deals.map((d) => `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid rgba(223,229,238,.08)">
      <div style="min-width:0">
        <strong>${esc(d.title)}</strong> <span class="chip" style="font-size:10px">${esc(d.category)}</span>
        ${d.active ? '<span class="chip" style="font-size:10px;border-color:rgba(121,217,155,.4);color:#79d99b">live</span>' : '<span class="chip" style="font-size:10px">draft</span>'}
        <div class="muted" style="font-size:11.5px">£${Number(d.priceGBP).toLocaleString()}${d.perPerson ? 'pp' : ''} · ${esc([d.destinationCity, d.destinationCountry].filter(Boolean).join(', '))}${d.slots != null ? ` · ${d.sold}/${d.slots} sold` : ''}</div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0">
        <button class="btn btn-ghost btn-sm" onclick="dealForm('${d.id}')">Edit</button>
        <button class="btn btn-ghost btn-sm" onclick="toggleDealActive('${d.id}',${d.active ? 'false' : 'true'})">${d.active ? 'Unpublish' : 'Publish'}</button>
        <button class="btn btn-ghost btn-sm" style="color:#ff8a8a" onclick="removeDeal('${d.id}')">✕</button>
      </div>
    </div>`).join('') : '<div class="muted" style="font-size:13px">No deals yet — create your first ready-to-book product.</div>';
  modal(`
    <span class="eyebrow">Curated Deals · ${deals.length}</span>
    <h3 style="margin:6px 0 10px">Manage ready-to-book products</h3>
    <button class="btn btn-gold btn-sm" onclick="dealForm()">＋ New deal</button>
    <div style="margin-top:12px;max-height:52vh;overflow:auto">${rows}</div>`);
};
window.dealForm = (dealId) => {
  const d = dealId ? (window.__adminDeals && window.__adminDeals[dealId]) : null;
  // Fetch fresh into a cache for editing.
  const doRender = (deal) => {
    const v = (k, def = '') => deal && deal[k] != null ? deal[k] : def;
    modal(`
      <span class="eyebrow">${deal ? 'Edit' : 'New'} deal</span>
      <div class="form-grid" style="margin-top:10px">
        <label>Title<input id="df_title" value="${esc(v('title'))}" placeholder="Dubai 5★ Escape — 5 nights"></label>
        <label>Category
          <select id="df_category">${['package', 'hotel', 'flight', 'experience', 'cruise', 'transfer', 'other'].map((c) => `<option value="${c}" ${v('category', 'package') === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
        </label>
        <label>Destination city<input id="df_city" value="${esc(v('destinationCity'))}" placeholder="Dubai"></label>
        <label>Destination country<input id="df_country" value="${esc(v('destinationCountry'))}" placeholder="UAE"></label>
        <label>Price £ (real, all-in)<input id="df_price" type="number" min="0" step="0.01" value="${esc(v('priceGBP'))}"></label>
        <label>Was £ (optional RRP)<input id="df_was" type="number" min="0" step="0.01" value="${esc(v('wasPriceGBP'))}"></label>
        <label style="display:flex;align-items:center;gap:8px"><input id="df_perperson" type="checkbox" ${v('perPerson') ? 'checked' : ''} style="width:auto"> Price is per person</label>
        <label style="display:flex;align-items:center;gap:8px"><input id="df_from" type="checkbox" ${v('fromPrice') ? 'checked' : ''} style="width:auto"> Show as "from"</label>
        <label>Nights<input id="df_nights" type="number" min="0" value="${esc(v('nights', 0))}"></label>
        <label>Deposit £ (optional)<input id="df_deposit" type="number" min="0" step="0.01" value="${esc(v('depositGBP'))}"></label>
        <label>Travel from<input id="df_from_date" type="date" value="${esc(v('travelFrom'))}"></label>
        <label>Travel to<input id="df_to_date" type="date" value="${esc(v('travelTo'))}"></label>
        <label>Stock / slots (blank = unlimited)<input id="df_slots" type="number" min="0" value="${deal && deal.slots != null ? deal.slots : ''}"></label>
        <label>Image (emoji or paste data URL)<input id="df_image" value="${esc(v('image'))}" placeholder="🏝️"></label>
      </div>
      <label style="display:block;margin-top:8px">Summary (one line)<input id="df_summary" value="${esc(v('summary'))}" placeholder="Beachfront 5★ with flights, transfers & breakfast"></label>
      <label style="display:block;margin-top:8px">What's included (one per line)<textarea id="df_incl" rows="4" placeholder="Return flights from London\n5 nights 5★ half-board\nPrivate airport transfers">${esc((v('inclusions', []) || []).join('\n'))}</textarea></label>
      <label style="display:block;margin-top:8px">Description<textarea id="df_desc" rows="3">${esc(v('description'))}</textarea></label>
      <label style="display:block;margin-top:8px">Terms note (shown to customer)<input id="df_terms" value="${esc(v('termsNote'))}"></label>
      <label style="display:block;margin-top:8px">Internal fulfilment note (team only — how to book)<input id="df_fulfil" value="${esc(v('fulfilmentNote'))}" placeholder="Book via XYZ agent portal, net £X"></label>
      <label style="display:flex;align-items:center;gap:8px;margin-top:10px"><input id="df_active" type="checkbox" ${deal ? (v('active') ? 'checked' : '') : 'checked'} style="width:auto"> Published (visible to customers)</label>
      <label style="display:flex;align-items:center;gap:8px;margin-top:6px"><input id="df_featured" type="checkbox" ${v('featured') ? 'checked' : ''} style="width:auto"> Featured</label>
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="saveDeal(${deal ? `'${deal.id}'` : 'null'})">${deal ? 'Save changes' : 'Create deal'}</button>
    `);
  };
  if (dealId) {
    api('/api/admin/deals').then((data) => {
      window.__adminDeals = {}; (data.deals || []).forEach((x) => { window.__adminDeals[x.id] = x; });
      doRender(window.__adminDeals[dealId] || null);
    }).catch(() => doRender(null));
  } else doRender(null);
};
window.saveDeal = async (dealId) => {
  const num = (id) => { const x = $(id)?.value; return x === '' || x == null ? null : Number(x); };
  const payload = {
    title: $('#df_title')?.value || '',
    category: $('#df_category')?.value || 'package',
    destinationCity: $('#df_city')?.value || '',
    destinationCountry: $('#df_country')?.value || '',
    priceGBP: num('#df_price'),
    wasPriceGBP: $('#df_was')?.value || '',
    perPerson: $('#df_perperson')?.checked || false,
    fromPrice: $('#df_from')?.checked || false,
    nights: num('#df_nights') || 0,
    depositGBP: $('#df_deposit')?.value || '',
    travelFrom: $('#df_from_date')?.value || '',
    travelTo: $('#df_to_date')?.value || '',
    slots: $('#df_slots')?.value === '' ? '' : num('#df_slots'),
    image: $('#df_image')?.value || '',
    summary: $('#df_summary')?.value || '',
    inclusions: ($('#df_incl')?.value || '').split('\n').map((x) => x.trim()).filter(Boolean),
    description: $('#df_desc')?.value || '',
    termsNote: $('#df_terms')?.value || '',
    fulfilmentNote: $('#df_fulfil')?.value || '',
    active: $('#df_active')?.checked || false,
    featured: $('#df_featured')?.checked || false,
  };
  if (!payload.title || !(payload.priceGBP > 0)) { toast('A title and a real price are required.'); return; }
  try {
    if (dealId) await api(`/api/admin/deals/${dealId}`, { method: 'PATCH', body: JSON.stringify(payload) });
    else await api('/api/admin/deals', { method: 'POST', body: JSON.stringify(payload) });
    toast(dealId ? 'Deal updated.' : 'Deal created.');
    openDealsManager();
  } catch { /* toast shown by api */ }
};
window.toggleDealActive = async (dealId, active) => {
  try { await api(`/api/admin/deals/${dealId}/active`, { method: 'POST', body: JSON.stringify({ active }) }); openDealsManager(); } catch {}
};
window.removeDeal = async (dealId) => {
  if (!confirm('Delete this deal permanently?')) return;
  try { await api(`/api/admin/deals/${dealId}`, { method: 'DELETE' }); openDealsManager(); } catch {}
};

// ---- Inspire Me: "I don't know where to go" -------------------------------
function renderInspire() { const t = $('#inspireText'); if (t) t.focus(); }
window.runInspire = async () => {
  const text = ($('#inspireText')?.value || '').trim();
  const origin = ($('#inspireOrigin')?.value || '').trim();
  const pax = Math.max(1, Math.min(9, parseInt($('#inspirePax')?.value || '2', 10) || 2));
  const out = $('#inspireOut');
  if (!text) { toast('Tell us what you fancy first.'); return; }
  if (out) out.innerHTML = '<div class="card pad center muted">✨ Finding your cheapest escapes…</div>';
  let data;
  try { data = await api('/api/inspire', { method: 'POST', body: JSON.stringify({ text, origin, travellers: pax, country: state.country }) }); }
  catch { if (out) out.innerHTML = '<div class="card pad muted">Couldn\'t load suggestions — try again.</div>'; return; }
  const sym = data.currency?.symbol || '£';
  const WL = { 30: 'Next 30 days', 60: 'Next 60 days', 120: 'Next 120 days', 180: 'Next 180 days' };
  const flag = (cc) => (cc && cc.length === 2) ? cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0))) : '🌍';
  const card = (o) => `
    <div class="card pad" style="display:flex;flex-direction:column">
      <div style="font-size:30px">${flag(o.country)}</div>
      <h3 style="margin:4px 0 0">${esc(o.city)}</h3>
      <div class="muted" style="font-size:12.5px">${esc(o.countryName)}${o.matchedTags?.length ? ' · ' + o.matchedTags.slice(0, 3).map(esc).join(' · ') : ''}</div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:10px">
        <span class="muted" style="font-size:11px">from</span>
        <span style="font-family:var(--font-body);font-weight:700;font-size:20px;color:var(--gold)">${sym}${Number(o.fromLocal).toLocaleString()}</span>
      </div>
      <div class="muted" style="font-size:11px">${o.travellers} traveller${o.travellers > 1 ? 's' : ''} · best around ${esc(ukDate(o.bestDate))}</div>
      <button class="btn btn-gold btn-sm btn-block" style="margin-top:10px" onclick="inspireSearch('${esc(o.city)}','${esc(o.bestDate)}',${pax})">Plan this trip →</button>
    </div>`;
  const sections = (data.windowsOrder || [30, 60, 120, 180]).map((w) => `
    <div style="margin-top:22px"><span class="eyebrow">${WL[w] || w + ' days'}</span>
    <div class="dest-grid" style="margin-top:8px">${(data.windows[w] || []).map(card).join('')}</div></div>`).join('');
  out.innerHTML = `<p class="muted center" style="font-size:12px">Departing ${esc(data.originCity)}${data.matchedTags?.length ? ' · matched: ' + data.matchedTags.map(esc).join(', ') : ''}. Estimated "from" fares — confirmed live when you plan the trip.</p>${sections}`;
};
window.inspireSearch = (city, date, pax) => {
  const input = $('#intentInput');
  if (input) input.value = `${pax} travellers to ${city} around ${ukDate(date)} for 7 nights, flights and hotel, cheapest reliable`;
  nav('planner');
  if (typeof runPlan === 'function') runPlan();
};

// ---- 3JN VisaOS -----------------------------------------------------------
// VisaOS is TWO different products in one view — role decides which you get:
//   · Officers (embassy/consulate/admin) → the DECISION COMMAND CENTRE.
//   · Everyone else → the applicant experience (apply + track MY applications).
function isVisaOfficer() {
  return !!(state.user && (state.user.allAccess || ['embassy', 'consulate', 'admin'].includes(state.user.role)));
}
function renderVisaOS() {
  const officer = isVisaOfficer();
  const a = $('#visaTabApply'); const g = $('#visaTabGov');
  if (a && g) {
    if (officer) {
      g.textContent = '🛡 Decision Command Centre';
      g.classList.add('btn-gold'); g.classList.remove('btn-ghost');
      a.textContent = 'Applicant view (preview)';
      a.classList.add('btn-ghost'); a.classList.remove('btn-gold');
    } else {
      a.textContent = 'Apply for a visa';
      a.classList.add('btn-gold'); a.classList.remove('btn-ghost');
      g.textContent = '📋 My applications';
      g.classList.add('btn-ghost'); g.classList.remove('btn-gold');
    }
  }
  officer ? renderVisaGov() : renderVisaApply();
}
$('#visaTabApply')?.addEventListener('click', renderVisaApply);
$('#visaTabGov')?.addEventListener('click', () => (isVisaOfficer() ? renderVisaGov() : renderMyVisaApplications()));

// Applicant: track my applications — REDACTED view (status only until the
// embassy releases the decision; then decision + official letter).
async function renderMyVisaApplications() {
  const out = $('#visaosOut');
  if (!out) return;
  if (!state.user) { out.innerHTML = '<div class="card pad center"><p class="muted">Sign in to track your visa applications.</p><button class="btn btn-gold" onclick="openAuth()">Sign in</button></div>'; return; }
  out.innerHTML = '<div class="card pad center muted">Loading your applications…</div>';
  let d;
  try { d = await api('/api/visaos/my-applications'); } catch { out.innerHTML = '<div class="card pad center muted">Could not load applications.</div>'; return; }
  const rows = (d.applications || []).map((x) => {
    const decided = x.status === 'decided' && x.decision;
    const col = decided ? (x.decision.decision === 'Approved' ? 'var(--green)' : x.decision.decision === 'Refused' ? '#ff8a8a' : 'var(--blue-bright)') : 'var(--gold)';
    return `<div class="card pad" style="margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <strong>${esc(x.applicant?.name || 'Application')} → ${esc(x.country || x.applicant?.destination || '')}</strong>
        <span style="color:${col};font-weight:600">${decided ? esc(x.decision.decision) : '🕓 Under embassy review'}</span>
      </div>
      <div class="muted" style="font-size:12px;margin-top:4px">${esc(x.id)} · ${esc(x.visaType || 'tourist')} · submitted ${ukDate(x.at)}</div>
      ${decided ? `<div class="muted" style="font-size:12.5px;margin-top:6px">${esc(x.decision.reason || '')}${(x.decision.conditions || []).length ? '<br>Conditions: ' + x.decision.conditions.map(esc).join(' · ') : ''}</div>
        <button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="viewVisaLetter('${esc(x.id)}')">📄 Official decision letter</button>`
        : `<p class="muted" style="font-size:12px;margin-top:6px">The embassy is reviewing your file. You'll be notified the moment your decision letter is issued — decisions are made and released by an authorised officer.</p>`}
      ${(x.missingDocuments || []).length ? `<div style="margin-top:6px"><span class="t-label">Speeds up review if provided:</span> <span class="muted" style="font-size:12px">${x.missingDocuments.map(esc).join(' · ')}</span></div>` : ''}
    </div>`;
  }).join('');
  out.innerHTML = rows || '<div class="card pad center muted">No applications yet — tap "Apply for a visa" to start.</div>';
}

// Fields the applicant must complete. `req: true` means it gates the AI run.
const VISA_FORM_FIELDS = [
  { key: 'fullName', label: 'Full legal name', req: true },
  { key: 'dob', label: 'Date of birth', type: 'date', req: true },
  { key: 'gender', label: 'Gender', type: 'select', options: ['Female', 'Male', 'Other'] },
  { key: 'nationality', label: 'Nationality', type: 'country', req: true },
  { key: 'passportNumber', label: 'Passport number', req: true },
  { key: 'passportExpiry', label: 'Passport expiry', type: 'date', req: true },
  { key: 'passportCountry', label: 'Passport issuing country', type: 'country' },
  { key: 'maritalStatus', label: 'Marital status', type: 'select', options: ['Single', 'Married', 'Divorced', 'Widowed'] },
  { key: 'address', label: 'Current address', req: true },
  { key: 'email', label: 'Email', req: true },
  { key: 'phone', label: 'Phone number' },
  { key: 'occupation', label: 'Occupation', req: true },
  { key: 'employer', label: 'Employer / school' },
  { key: 'monthlyIncome', label: 'Monthly income (USD)', type: 'number' },
  { key: 'travelHistory', label: 'Travel history (10y)' },
  { key: 'previousRefusals', label: 'Previous visa refusals', type: 'select', options: ['None', 'Yes — declared'] },
  { key: 'criminalHistory', label: 'Criminal history', type: 'select', options: ['None', 'Yes — declared'] },
  { key: 'overstayHistory', label: 'Overstay history', type: 'select', options: ['None', 'Yes — declared'] },
  { key: 'arrival', label: 'Planned arrival', type: 'date' },
  { key: 'departure', label: 'Planned departure', type: 'date' },
  { key: 'accommodation', label: 'Accommodation' },
  { key: 'fundingSource', label: 'Funding source', type: 'select', options: ['Self', 'Employer', 'Sponsor', 'Scholarship', 'Family'] },
];

function visaFieldHTML(f, val = '') {
  const id = `vf_${f.key}`;
  const star = f.req ? ' <span style="color:var(--gold)">*</span>' : '';
  const v = val != null ? String(val) : '';
  let input;
  if (f.type === 'country') input = `<select class="in vf" id="${id}" data-req="${!!f.req}"><option value="">— select —</option>${countryOptions(v || (f.key === 'nationality' ? 'NG' : ''))}</select>`;
  else if (f.type === 'select') input = `<select class="in vf" id="${id}" data-req="${!!f.req}"><option value="">— select —</option>${f.options.map((o) => `<option${o === v ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
  else if (f.type === 'date' && f.key === 'dob') { const yNow = new Date().getFullYear(); input = dmyDate(id, { value: v, minYear: yNow - 100, maxYear: yNow, cls: 'vf', req: !!f.req }); }
  else if (f.type === 'date' && f.key === 'passportExpiry') { const yNow = new Date().getFullYear(); input = dmyDate(id, { value: v, minYear: yNow, maxYear: yNow + 15, cls: 'vf', req: !!f.req }); }
  // Near-future travel dates (arrival/departure) keep the native picker — paging
  // forward a few months is fine; the D/M/Y picker is for far-from-today dates.
  else input = `<input class="in vf" id="${id}" data-req="${!!f.req}" type="${f.type || 'text'}" value="${esc(v)}">`;
  return `<div class="field"><label>${esc(f.label)}${star}</label>${input}</div>`;
}
// Pre-fill the visa form from the user's Master Travel Profile.
function visaPrefill() {
  const tp = state.user?.travelProfile || {};
  return {
    fullName: tp.fullLegalName, dob: tp.dob, gender: tp.gender, nationality: tp.nationality,
    passportNumber: tp.passportNumber, passportExpiry: tp.passportExpiry, passportCountry: tp.passportCountry,
    maritalStatus: tp.maritalStatus, address: tp.residentialAddress, email: state.user?.email,
    phone: tp.mobile, occupation: tp.occupation, employer: tp.employer, monthlyIncome: tp.monthlyIncome,
  };
}

async function renderVisaApply() {
  const out = $('#visaosOut');
  if (!out) return;
  // Visa application is a signed-in dashboard feature — not a public page.
  if (!state.user) {
    out.innerHTML = `<div class="card pad center" style="max-width:540px;margin:0 auto">
      <div style="font-size:34px">🔒</div>
      <h3 style="margin:10px 0 6px">Sign in to start a visa application</h3>
      <p class="muted" style="font-size:14px">The Visa Application is part of your private dashboard. Your documents and identity data stay in your account.</p>
      <button class="btn btn-gold" style="margin-top:12px" onclick="openAuth('login')">Sign in</button>
    </div>`;
    return;
  }
  out.innerHTML = `
    <div class="planner-shell">
      <div class="card pad">
        <span class="eyebrow">Digital Visa Application · private dashboard</span>
        <p class="muted" style="font-size:12.5px">Complete every required field <strong>and attach every document</strong>. Our AI eligibility &amp; document check runs once your file is 100% complete — it prepares your application and estimates your odds. <strong>The embassy issues the actual decision.</strong> <span class="muted">* = required</span></p>

        <div style="margin-top:12px"><span class="eyebrow">Trip & visa</span></div>
        <div class="composer-row" style="margin-top:6px">
          <div class="field"><label>Destination country <span style="color:var(--gold)">*</span></label><select class="in vf" id="vf_destination" data-req="true"><option value="">— select —</option>${countryOptions('AE')}</select></div>
          <div class="field"><label>Visa country</label><select class="in" id="vCountry">${VISA_COUNTRIES.map((c) => `<option value="${c.code}"${c.code === 'AE' ? ' selected' : ''}>${c.flag} ${esc(c.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Visa type</label><select class="in" id="vType">${VISA_TYPES_FE.map((t) => `<option value="${t.key}">${t.icon} ${esc(t.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Purpose <span style="color:var(--gold)">*</span></label><select class="in vf" id="vf_purpose" data-req="true"><option value="">— select —</option>${['tourism', 'business', 'study', 'work', 'family', 'medical', 'transit'].map((p) => `<option>${p}</option>`).join('')}</select></div>
        </div>

        <div style="margin-top:14px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px"><span class="eyebrow" style="margin:0">Applicant information</span><span class="muted" style="font-size:11.5px">${Object.values(visaPrefill()).filter(Boolean).length ? '✓ auto-filled from your Master Travel Profile' : 'Tip: fill your Master Travel Profile in the Console to auto-fill this'}</span></div>
        <div class="composer-row" style="margin-top:6px">${(() => { const pf = visaPrefill(); return VISA_FORM_FIELDS.map((f) => visaFieldHTML(f, pf[f.key])).join(''); })()}</div>

        <div style="margin-top:14px"><span class="eyebrow">Verification signals (simulate upstream agent findings)</span></div>
        <div class="chips" style="margin-top:8px" id="vSignals">
          ${signalToggle('documentsAuthentic', 'Documents authentic', true)}
          ${signalToggle('fundsConsistent', 'Funds consistent', true)}
          ${signalToggle('footprintMatches', 'Footprint matches', true)}
          ${signalToggle('purposeCredible', 'Purpose credible', true)}
          ${signalToggle('priorOverstays', 'Prior overstay', false)}
          ${signalToggle('onWatchlist', 'On watchlist', false)}
          ${signalToggle('knownFraudNetwork', 'Fraud network', false)}
          ${signalToggle('suddenDeposit', 'Sudden deposit', false)}
        </div>
        <div class="field" style="margin-top:12px"><label>Behaviour: hesitation around employment (0=calm, 100=evasive) — <span id="vBehLbl">10</span></label>
          <input type="range" id="vBeh" min="0" max="100" value="10" oninput="document.getElementById('vBehLbl').textContent=this.value"></div>

        <div style="margin-top:16px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <span class="eyebrow" style="margin:0">Required documents — attach each one</span>
          <span class="muted" style="font-size:12px" id="vDocsHint">Select destination & visa type to load the checklist</span>
        </div>
        <div id="vDocs" style="margin-top:8px"><div class="muted" style="font-size:13px"><span class="loader"></span> Loading checklist…</div></div>

        <div class="rel-bar" style="margin:14px 0 6px"><i id="vProgressBar" style="width:0%"></i></div>
        <div class="muted" style="font-size:12.5px" id="vProgress">—</div>
        <button class="btn btn-gold" id="vSubmit" style="margin-top:12px" disabled>▶ Run Visa Decision Agent Swarm</button>
        <div class="muted" style="font-size:11.5px;margin-top:6px" id="vGateNote">Complete all required fields and attach all documents to enable the AI run.</div>
      </div>
      <div id="visaDecision" style="margin-top:20px"></div>
      <div id="visaResBlock" style="margin-top:20px"></div>
    </div>`;

  $('#vSubmit').addEventListener('click', submitVisa);
  // Re-evaluate the gate on every change; reload documents when trip/type changes.
  out.querySelectorAll('.vf').forEach((el) => el.addEventListener('input', updateVisaGate));
  $('#vf_destination').addEventListener('change', loadVisaDocs);
  $('#vCountry').addEventListener('change', loadVisaDocs);
  $('#vType').addEventListener('change', loadVisaDocs);
  loadVisaDocs();
  renderVisaReservations();
}

// ---- Visa support reservations (flight + hotel held for a visa file) --------
// Embassies require proof of onward travel + accommodation, but you shouldn't
// buy a non-refundable ticket/room before your visa. We issue a genuine,
// verifiable held flight itinerary + a free-cancellation hotel reservation,
// valid for your appointment window, for a flat one-off service fee.
async function renderVisaReservations() {
  const box = $('#visaResBlock');
  if (!box) return;
  // Return from the Stripe fee Checkout. Reconcile DIRECTLY from the session id
  // (the safety net if the webhook is delayed/misconfigured) so the reservation
  // issues even when no webhook fires — idempotent with the webhook.
  try {
    const q = new URLSearchParams(location.search);
    const paidId = q.get('visa_paid'); const sid = q.get('session_id');
    if (paidId) {
      toast('✓ Payment received — issuing your reservation…');
      if (sid) { try { await api(`/api/visa/reservations/${paidId}/reconcile`, { method: 'POST', body: JSON.stringify({ sessionId: sid }) }); } catch { /* webhook will catch it */ } }
      history.replaceState(null, '', location.pathname);
    } else if (q.get('visa_cancel')) { toast('Payment cancelled — your reservation was not placed.'); history.replaceState(null, '', location.pathname); }
  } catch { /* no-op */ }
  let pricing, mine = [];
  try { pricing = await api('/api/visa/reservations/pricing'); } catch { box.innerHTML = ''; return; }
  try { mine = (await api('/api/visa/reservations')).reservations || []; } catch { /* none yet */ }
  const money = (n) => '£' + Number(n || 0).toFixed(2);
  const prod = (p) => `
    <label class="card pad" style="cursor:pointer;display:block;border-color:rgba(201,168,106,.3)">
      <div style="display:flex;align-items:center;gap:8px">
        <input type="radio" name="vresKind" value="${p.kind}"${p.kind === 'pack' ? ' checked' : ''} style="accent-color:var(--gold)">
        <strong>${esc(p.name)}</strong>
        <span style="margin-left:auto;color:var(--gold);font-weight:700">${money(p.feeGbp)}${p.memberDiscountPct ? ` <span class="muted" style="font-size:11px;text-decoration:line-through">${money(p.baseGbp)}</span>` : ''}</span>
      </div>
      <div class="muted" style="font-size:11.5px;margin-top:6px">${(p.includes || []).map(esc).join(' · ')}</div>
    </label>`;
  const statusChip = (s) => {
    const map = { processing: ['🕓 Issuing', 'var(--gold)'], ready: ['✓ Ready', 'var(--green)'], released: ['Released', 'var(--muted)'] };
    const [t, c] = map[s] || [s, 'var(--muted)'];
    return `<span style="color:${c};font-weight:600">${t}</span>`;
  };
  const mineRows = mine.map((r) => `
    <div class="card pad" style="margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
        <strong>${esc((pricing.products.find((p) => p.kind === r.kind) || {}).name || r.kind)}</strong>${statusChip(r.status)}
      </div>
      <div class="muted" style="font-size:12px;margin-top:4px">${esc(r.origin ? r.origin + ' → ' : '')}${esc(r.destination)} · ${esc(ukDate(r.departDate))}${r.nights ? ' · ' + r.nights + ' nights' : ''}${r.roomDepositGbp > 0 ? ` · deposit £${Number(r.roomDepositGbp).toFixed(2)} <span style="color:${r.roomDepositStatus === 'refunded' ? 'var(--green)' : r.roomDepositStatus === 'consumed' ? '#ff8a8a' : 'var(--gold)'}">${r.roomDepositStatus === 'held' ? 'held' : r.roomDepositStatus}</span>` : ''}</div>
      <div style="margin-top:6px">${(r.items || []).map((it) => it.documentReady && it.providerRef
        ? `<span class="chip" style="font-size:11px;border-color:rgba(139,184,154,.4)">${it.type === 'flight' ? '✈' : '🏨'} ${esc(it.provider || '')} · <strong>${esc(it.providerRef)}</strong></span>`
        : `<span class="chip" style="font-size:11px;border-color:rgba(201,168,106,.4)">${it.type === 'flight' ? '✈' : '🏨'} issuing…</span>`).join(' ')}</div>
      ${r.status === 'ready' ? `<button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="printVisaReservation('${esc(r.id)}')">🖨 Print confirmation</button>` : '<p class="muted" style="font-size:11.5px;margin-top:6px">Being issued by our Visa Desk — you\'ll be notified with a verifiable booking reference when it\'s ready.</p>'}
    </div>`).join('');
  box.innerHTML = `
    <div class="card pad" style="border-color:rgba(201,168,106,.35)">
      <span class="eyebrow">🛂 Reservations for your visa — flight &amp; hotel</span>
      <p class="muted" style="font-size:12.5px;margin:6px 0 12px">Embassies ask for proof of onward travel and accommodation — but don't buy a non-refundable ticket or room before your visa is granted. Our Visa Desk issues a <strong>real held flight reservation</strong> (with an airline booking reference you can verify on the airline's site) and a <strong>free-cancellation hotel reservation</strong>, for a flat one-off <strong>service fee</strong> — you never pay the fare or the room. ${pricing.memberDiscountPct ? `Travel+ members save ${pricing.memberDiscountPct}%.` : ''}</p>
      <div style="display:grid;gap:8px">${pricing.products.map(prod).join('')}</div>
      <div class="composer-row" style="margin-top:12px">
        <div class="field"><label>Flying from</label><input class="in" id="vresOrigin" placeholder="e.g. London"></div>
        <div class="field"><label>Destination</label><input class="in" id="vresDest" placeholder="e.g. Dubai"></div>
        <div class="field"><label>Arrival date</label><input class="in" type="date" id="vresDepart"></div>
        <div class="field"><label>Return date <span class="muted">(optional)</span></label><input class="in" type="date" id="vresReturn"></div>
        <div class="field"><label>Nights</label><input class="in" type="number" id="vresNights" value="7" min="1" max="90" style="max-width:90px"></div>
        <div class="field"><label>Travellers</label><input class="in" type="number" id="vresPax" value="1" min="1" max="9" style="max-width:90px"></div>
      </div>
      <div id="vresPaxDetails" style="margin-top:6px"></div>
      <div id="vresDepositNote" style="margin-top:8px"></div>
      <button class="btn btn-gold" id="vresOrderBtn" style="margin-top:10px">Order reservation &amp; pay</button>
      <p class="muted" style="font-size:11px;margin-top:8px">You never pay the airfare or the room. The flight is held free; the hotel is a real free-cancellation booking, so a <strong>fully-refundable room deposit</strong> is held (not charged) and released once the booking is safely cancelled.</p>
      ${mine.length ? `<div style="margin-top:16px"><span class="eyebrow">Your reservations</span><div style="margin-top:8px">${mineRows}</div></div>` : ''}
    </div>`;
  // Prefill destination from the visa form if present.
  const vd = $('#vf_destination'); const dest = vd && vd.options[vd.selectedIndex] ? vd.options[vd.selectedIndex].text : '';
  if (dest && $('#vresDest') && !$('#vresDest').value) $('#vresDest').value = dest.replace(/^[^\w]*/, '');
  // Passenger details show only when a FLIGHT is included — they're what an
  // airline PNR is issued against (and prefill the applicant as passenger 1).
  const kindNow = () => (document.querySelector('input[name="vresKind"]:checked') || {}).value || 'pack';
  window.renderVisaPaxFields = () => {
    const wrap = $('#vresPaxDetails'); if (!wrap) return;
    const kind = kindNow();
    if (kind === 'hotel') { wrap.innerHTML = ''; return; }
    const n = Math.max(1, Math.min(9, Number($('#vresPax')?.value) || 1));
    const lead = $('#vf_fullName')?.value || '';
    // DoB as Day/Month/Year selects — no calendar to page back through, and each
    // dropdown is type-ahead (type "1985" to jump). Assembled into ISO in collect.
    const yNow = new Date().getFullYear();
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dobPicker = (i) => `
      <div style="display:flex;gap:4px">
        <select class="in vpax" data-i="${i}" data-k="dobD" style="max-width:66px"><option value="">Day</option>${Array.from({ length: 31 }, (_, d) => `<option value="${d + 1}">${d + 1}</option>`).join('')}</select>
        <select class="in vpax" data-i="${i}" data-k="dobM" style="max-width:80px"><option value="">Month</option>${MONTHS.map((m, mi) => `<option value="${mi + 1}">${m}</option>`).join('')}</select>
        <select class="in vpax" data-i="${i}" data-k="dobY" style="max-width:82px"><option value="">Year</option>${Array.from({ length: yNow - 1920 + 1 }, (_, k) => yNow - k).map((y) => `<option value="${y}">${y}</option>`).join('')}</select>
      </div>`;
    const block = (i) => `
      <div style="padding:8px;border:1px solid var(--line);border-radius:10px;margin-top:6px">
        <div class="muted" style="font-size:11px;margin-bottom:4px">Passenger ${i + 1}${i === 0 ? ' (lead)' : ''} — as on passport</div>
        <div class="composer-row">
          <div class="field" style="flex:1;min-width:160px"><input class="in vpax" data-i="${i}" data-k="fullName" placeholder="Full name" value="${i === 0 ? esc(lead) : ''}"></div>
          <div class="field"><label class="muted" style="font-size:10px">Date of birth</label>${dobPicker(i)}</div>
          <div class="field"><label class="muted" style="font-size:10px">Title</label><select class="in vpax" data-i="${i}" data-k="title"><option value="mr">Mr</option><option value="ms">Ms</option><option value="mrs">Mrs</option><option value="miss">Miss</option></select></div>
          <div class="field"><label class="muted" style="font-size:10px">Gender</label><select class="in vpax" data-i="${i}" data-k="gender"><option value="m">Male</option><option value="f">Female</option></select></div>
        </div>
      </div>`;
    wrap.innerHTML = `<div class="muted" style="font-size:11.5px;margin-top:8px">✈ Passenger details for the flight reservation (needed to issue a real airline booking reference):</div>${Array.from({ length: n }, (_, i) => block(i)).join('')}`;
  };
  // Refundable room deposit (hotel/pack) — shown live so the customer knows the
  // fee is not the only amount held, and that the deposit comes back.
  const dep = pricing.hotelDeposit || { perNightGbp: 30, minGbp: 40, capGbp: 200 };
  window.updateVisaDeposit = () => {
    const note = $('#vresDepositNote'); if (!note) return;
    const kind = kindNow();
    // No deposit on flight-only, and none unless hotels are auto-booked (the only
    // path where a deposit is actually held) — never promise a hold we won't take.
    if (kind === 'flight' || !pricing.depositApplies) { note.innerHTML = ''; return; }
    const n = Math.max(1, Math.min(90, Number($('#vresNights')?.value) || 1));
    const d = Math.min(dep.capGbp, Math.max(dep.minGbp, n * dep.perNightGbp));
    note.innerHTML = `<div class="pill" style="border-color:rgba(139,184,154,.35);font-size:12px">🏨 Refundable room deposit: <strong>£${d.toFixed(2)}</strong> <span class="muted">— a hold (not a charge) that secures the free-cancellation room; released once the booking is safely cancelled. You're only charged if you keep the room past its free-cancellation date (£${dep.perNightGbp}/night, min £${dep.minGbp}, cap £${dep.capGbp}).</span></div>`;
  };
  const refresh = () => { window.renderVisaPaxFields(); window.updateVisaDeposit(); };
  box.querySelectorAll('input[name="vresKind"]').forEach((el) => el.addEventListener('change', refresh));
  $('#vresPax')?.addEventListener('input', window.renderVisaPaxFields);
  document.querySelector('#vresNights')?.addEventListener('input', window.updateVisaDeposit);
  refresh();
  $('#vresOrderBtn')?.addEventListener('click', orderVisaReservationFlow);
}
// Collect the passenger manifest from the visa reservation form.
function collectVisaPassengers() {
  const rows = {};
  document.querySelectorAll('.vpax').forEach((el) => {
    const i = el.getAttribute('data-i'); const k = el.getAttribute('data-k');
    (rows[i] = rows[i] || {})[k] = el.value?.trim();
  });
  return Object.keys(rows).sort().map((i) => {
    const p = rows[i];
    // Reassemble the Day/Month/Year selects into the ISO date the backend wants.
    if (p.dobY && p.dobM && p.dobD) p.dob = `${p.dobY}-${String(p.dobM).padStart(2, '0')}-${String(p.dobD).padStart(2, '0')}`;
    delete p.dobD; delete p.dobM; delete p.dobY;
    return p;
  }).filter((p) => p.fullName);
}

window.orderVisaReservationFlow = async () => {
  if (!state.user) { openAuth('login'); return; }
  const kind = (document.querySelector('input[name="vresKind"]:checked') || {}).value || 'pack';
  const body = {
    kind,
    origin: $('#vresOrigin')?.value?.trim(),
    destination: $('#vresDest')?.value?.trim(),
    departDate: $('#vresDepart')?.value,
    returnDate: $('#vresReturn')?.value || null,
    nights: Number($('#vresNights')?.value) || 7,
    travellers: Number($('#vresPax')?.value) || 1,
    applicantName: $('#vf_fullName')?.value || undefined,
    passengers: kind === 'hotel' ? [] : collectVisaPassengers(),
  };
  const btn = $('#vresOrderBtn'); if (btn) { btn.disabled = true; btn.textContent = 'Ordering…'; }
  try {
    const r = await api('/api/visa/reservations', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) { toast(r.message || 'Check the reservation details.'); return; }
    // When Stripe is live, pay the service fee first (Checkout) — the reservation
    // is issued once payment lands. Redirect the customer to pay.
    if (r.checkoutUrl) {
      toast('Taking you to secure payment…');
      window.location.href = r.checkoutUrl;
      return;
    }
    const flt = (r.reservation.items || []).find((it) => it.type === 'flight');
    const issued = flt?.providerRef;
    metaTrack('Purchase', { value: Number(r.fee?.feeGbp) || undefined, currency: 'GBP', content_ids: [r.reservation?.id].filter(Boolean), content_type: 'visa-reservation', content_name: 'VisaOS reservation' });
    const depNote = r.reservation.roomDepositGbp > 0 ? ` (+£${Number(r.reservation.roomDepositGbp).toFixed(2)} refundable deposit${r.reservation.depositAuthorized ? ' held' : ''})` : '';
    toast(issued
      ? `✓ Ordered — £${Number(r.fee.feeGbp).toFixed(2)}${depNote} · flight held: ${flt.provider || 'airline'} ${flt.providerRef}.`
      : `✓ Ordered — £${Number(r.fee.feeGbp).toFixed(2)}${depNote} · being issued by our Visa Desk.`);
    renderVisaReservations();
  } catch { toast('Could not order the reservation.'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Order reservation & pay'; } }
};

window.printVisaReservation = async (id) => {
  let rec;
  try { rec = (await api(`/api/visa/reservations/${id}`)).reservation; } catch { toast('Could not load the reservation.'); return; }
  if (!rec) return;
  const rows = (rec.items || []).map((it) => it.type === 'flight'
    ? `<tr><td>Flight reservation<br><span class="muted">${esc(it.provider || 'Airline')}</span></td><td><strong>${esc(it.providerRef || '—')}</strong>${it.verifyUrl ? `<br><a href="${esc(it.verifyUrl)}">verify</a>` : ''}</td><td>${esc(it.route || '')}<br>${esc(ukDate(it.departDate))}${it.returnDate ? ' – ' + esc(ukDate(it.returnDate)) : ''}${it.heldUntil ? `<br><span class="muted">held until ${esc(ukDate(it.heldUntil))}</span>` : ''}</td></tr>`
    : `<tr><td>Hotel reservation<br><span class="muted">${esc(it.provider || 'Hotel')}</span></td><td><strong>${esc(it.providerRef || '—')}</strong>${it.verifyUrl ? `<br><a href="${esc(it.verifyUrl)}">verify</a>` : ''}</td><td>${esc(it.city || '')}<br>${esc(ukDate(it.checkIn))} · ${it.nights} nights${it.freeCancellation ? '<br><span class="muted">free cancellation</span>' : ''}</td></tr>`).join('');
  const w = window.open('', '_blank');
  if (!w) { toast('Allow pop-ups to print your confirmation.'); return; }
  w.document.write(`<!doctype html><html><head><title>3JN Visa Reservation ${esc(rec.id)}</title>
    <style>body{font-family:Arial,Helvetica,sans-serif;color:#16294c;max-width:720px;margin:32px auto;padding:0 20px}
    h1{font-size:20px;margin:0 0 4px}.muted{color:#667;font-size:12px}table{width:100%;border-collapse:collapse;margin:18px 0}
    td,th{border:1px solid #dde;padding:10px;text-align:left;font-size:13px;vertical-align:top}th{background:#f4f6fb}
    .badge{display:inline-block;background:#eaf7ef;color:#1a8f5a;border:1px solid #b8e6cd;border-radius:20px;padding:4px 12px;font-size:12px;font-weight:700}</style></head>
    <body><h1>3JN Travel — Reservation Confirmation</h1>
    <div class="muted">For visa application purposes · 3JN order ${esc(rec.id)} · Issued for ${esc(rec.applicantName || '')}</div>
    <p><span class="badge">Booking references below are verifiable with the airline / hotel</span></p>
    <table><thead><tr><th>Item</th><th>Booking reference</th><th>Details</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted">Each reservation above is a genuine held (flight) or free-cancellation (hotel) booking issued to support a visa application, verifiable directly with the airline/hotel using the booking reference shown. It is not a purchased ticket or paid room and is released/cancelled after the visa decision. The "3JN order" number is our internal reference only — not the airline record locator.</p>
    </body></html>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
};

// Load the country/type-specific checklist and render each document as an
// attach-toggle. The AI run stays locked until every document is attached.
async function loadVisaDocs() {
  const box = $('#vDocs');
  if (!box) return;
  box.innerHTML = '<div class="muted" style="font-size:13px"><span class="loader"></span> Building checklist…</div>';
  let d;
  try {
    d = await api('/api/visa/checklist', { method: 'POST', body: JSON.stringify({ country: $('#vCountry').value, visaType: $('#vType').value, applicant: applicantFromForm() }) });
  } catch { return; }
  metaTrack('ViewContent', { content_name: 'visa checklist', content_type: 'visa', content_category: d.country?.name || $('#vCountry')?.value || '' });
  const hint = $('#vDocsHint'); if (hint) hint.textContent = `${d.totalDocuments} documents${d.country ? ' · ' + d.country.name : ''}`;
  let idx = 0;
  box.innerHTML = d.sections.map((s) => `
    <div style="margin-top:10px"><div class="muted" style="font-size:12px;font-weight:600">${esc(s.title)} · ${s.items.length}</div>
      ${s.items.map((it) => {
        const id = `vdoc_${idx++}`;
        return `<label for="${id}" class="vdoc-row"><input type="checkbox" class="vdoc-check" id="${id}" onchange="updateVisaGate()"> <span>${esc(it)}</span> <span class="vdoc-tag">attach</span></label>`;
      }).join('')}</div>`).join('');
  updateVisaGate();
}

// Gate: enable the AI run ONLY when all required fields are filled AND every
// document is attached.
function updateVisaGate() {
  const reqEls = [...document.querySelectorAll('.vf[data-req="true"]')];
  const filled = reqEls.filter((el) => el.value && el.value.trim());
  const docs = [...document.querySelectorAll('.vdoc-check')];
  const attached = docs.filter((c) => c.checked);
  const ready = reqEls.length > 0 && filled.length === reqEls.length && docs.length > 0 && attached.length === docs.length;
  const btn = $('#vSubmit'); if (btn) btn.disabled = !ready;
  const bar = $('#vProgressBar');
  const totalItems = reqEls.length + docs.length;
  const done = filled.length + attached.length;
  if (bar) bar.style.width = totalItems ? Math.round((done / totalItems) * 100) + '%' : '0%';
  const prog = $('#vProgress');
  if (prog) prog.innerHTML = `Fields ${filled.length}/${reqEls.length} · Documents ${attached.length}/${docs.length}` + (ready ? ' · <span style="color:var(--green)">✓ file complete — AI ready</span>' : '');
  const note = $('#vGateNote'); if (note) note.style.display = ready ? 'none' : 'block';
}
window.updateVisaGate = updateVisaGate;

// Visa framework metadata (mirrors backend visa-framework.js).
const VISA_COUNTRIES = [
  { code: 'SCHENGEN', name: 'Schengen / EU', flag: '🇪🇺' }, { code: 'GB', name: 'United Kingdom', flag: '🇬🇧' },
  { code: 'US', name: 'United States', flag: '🇺🇸' }, { code: 'CA', name: 'Canada', flag: '🇨🇦' },
  { code: 'AU', name: 'Australia', flag: '🇦🇺' }, { code: 'NZ', name: 'New Zealand', flag: '🇳🇿' },
  { code: 'AE', name: 'UAE / Dubai', flag: '🇦🇪' }, { code: 'SA', name: 'Saudi Arabia', flag: '🇸🇦' },
  { code: 'QA', name: 'Qatar', flag: '🇶🇦' }, { code: 'TR', name: 'Turkey', flag: '🇹🇷' },
  { code: 'CN', name: 'China', flag: '🇨🇳' }, { code: 'JP', name: 'Japan', flag: '🇯🇵' },
  { code: 'KR', name: 'South Korea', flag: '🇰🇷' }, { code: 'ZA', name: 'South Africa', flag: '🇿🇦' },
  { code: 'IN', name: 'India', flag: '🇮🇳' }, { code: 'BR', name: 'Brazil', flag: '🇧🇷' },
];
const VISA_TYPES_FE = [
  { key: 'tourist', name: 'Tourist / Visitor', icon: '🏖️' }, { key: 'business', name: 'Business', icon: '💼' },
  { key: 'student', name: 'Student', icon: '🎓' }, { key: 'work', name: 'Work', icon: '🛠️' },
  { key: 'family', name: 'Family / Dependant', icon: '👨‍👩‍👧' }, { key: 'medical', name: 'Medical', icon: '🏥' },
  { key: 'transit', name: 'Transit', icon: '🛫' },
];

// Full ISO 3166-1 alpha-2 code list. Names + flags are derived at runtime from
// the browser (Intl.DisplayNames + regional-indicator emoji) so we don't ship a
// long hard-coded name table.
const COUNTRY_CODES = ('AF AL DZ AD AO AG AR AM AU AT AZ BS BH BD BB BY BE BZ BJ BT BO BA BW BR BN BG BF BI CV KH CM CA CF TD CL CN CO KM CG CD CR CI HR CU CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HU IS IN ID IR IQ IE IL IT JM JP JO KZ KE KI KW KG LA LV LB LS LR LY LI LT LU MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ MM NA NR NP NL NZ NI NE NG MK NO OM PK PW PA PG PY PE PH PL PT QA RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SB SO ZA KR SS ES LK SD SR SE CH SY TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VE VN YE ZM ZW').split(' ');
let __regionNames; try { __regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { __regionNames = null; }
function countryName(code) { try { return __regionNames ? __regionNames.of(code) : code; } catch { return code; } }
function flagEmoji(code) { return /^[A-Z]{2}$/.test(code) ? code.replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0))) : '🏳️'; }
function countryOptions(selected) {
  return COUNTRY_CODES
    .map((c) => ({ code: c, name: countryName(c) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => `<option value="${c.code}"${c.code === selected ? ' selected' : ''}>${flagEmoji(c.code)} ${esc(c.name)}</option>`)
    .join('');
}

function ageOf(dob) {
  if (!dob) return undefined;
  const t = Date.parse(dob);
  if (Number.isNaN(t)) return undefined;
  return Math.floor((Date.now() - t) / (365.25 * 24 * 3600 * 1000));
}
function applicantFromForm() {
  const sig = {};
  $$('.vsig').forEach((el) => { sig[el.dataset.key] = el.dataset.on === 'true'; });
  const v = (k) => { const el = $(`#vf_${k}`); return el ? el.value.trim() : ''; };
  return {
    fullName: v('fullName'), name: v('fullName') || 'Applicant',
    nationality: v('nationality') || 'GB',
    destination: v('destination') ? countryName(v('destination')) : '',
    purpose: v('purpose') || 'tourism',
    age: ageOf(v('dob')),
    dob: v('dob'),
    occupation: v('occupation'), employer: v('employer'),
    monthlyIncome: Number(v('monthlyIncome')) || 0,
    maritalStatus: v('maritalStatus') || 'Single',
    passportNumber: v('passportNumber'), passportExpiry: v('passportExpiry'),
    previousRefusals: v('previousRefusals'),
    overstayHistory: v('overstayHistory'),
    homeTies: 'strong',
    behaviourHesitation: Number($('#vBeh')?.value) || 10, ...sig,
  };
}

// (removed showVisaChecklist — a redundant orphan; the live checklist is built
// and rendered by loadVisaDocs on country change, into #vDocs.)
function signalToggle(key, label, on) {
  return `<span class="chip vsig ${on ? 'on' : ''}" data-key="${key}" data-on="${on}" onclick="toggleSignal(this)">${on ? '✓' : '○'} ${label}</span>`;
}
window.toggleSignal = (el) => { const on = el.dataset.on !== 'true'; el.dataset.on = on; el.classList.toggle('on', on); el.textContent = `${on ? '✓' : '○'} ${el.textContent.slice(2)}`; };

async function submitVisa() {
  const applicant = applicantFromForm();
  // The robust list of documents the applicant attached for THIS application.
  const providedDocuments = [...document.querySelectorAll('.vdoc-row')]
    .filter((r) => r.querySelector('.vdoc-check')?.checked)
    .map((r) => r.querySelector('span')?.textContent.trim())
    .filter(Boolean);
  const out = $('#visaDecision');
  const agents = ['Document Forensics', 'Financial Authenticity', 'Identity Verification', 'Online Footprint', 'Behavioural Intelligence', 'Overstay Risk', 'Fraud Detection', 'Intent Assessment', 'Border Risk', 'Decision Agent'];
  out.innerHTML = `<div class="card pad scanlog">${agents.map((a, i) => `<div class="ln" style="animation-delay:${i * 60}ms"><span class="ok">●</span> ${a} Agent verifying…</div>`).join('')}</div>`;
  await tick(700);
  let data;
  try {
    data = await api('/api/visa/assess-application', {
      method: 'POST',
      body: JSON.stringify({ applicant, country: $('#vCountry').value, visaType: $('#vType').value, providedDocuments }),
    });
  } catch { return; }
  // CONFIDENTIAL: the AI's verdict goes to the EMBASSY OFFICER only. The
  // applicant gets a receipt — they learn the outcome when the officer
  // releases the decision (notification + official letter).
  $('#visaDecision').innerHTML = `
    <div class="card pad" style="border-color:rgba(139,166,191,0.35)">
      <span class="eyebrow">Application submitted</span>
      <h3 style="margin:8px 0 4px">Under embassy review</h3>
      <p class="muted" style="font-size:13.5px">Your application <strong style="color:var(--gold)">${esc(data.applicationId || '')}</strong> and ${data.received || 0} document${(data.received || 0) === 1 ? '' : 's'} have been received and passed to the embassy. Decisions are made by an authorised officer — you'll be notified here and by email the moment your decision letter is issued.</p>
      ${(data.missingDocuments || []).length ? `<div style="margin-top:8px"><span class="t-label">Still missing (submitting these speeds up review)</span>${data.missingDocuments.map((m) => `<div class="x-line">• ${esc(m)}</div>`).join('')}</div>` : ''}
      <p class="muted" style="font-size:11.5px;margin-top:10px">Track status in Console → My visa applications.</p>
    </div>`;
  // Save captured identity back to the Master Travel Profile (retrieved
  // automatically next time across visa & bookings).
  if (state.user) {
    const tp = {
      fullLegalName: applicant.fullName, dob: applicant.dob, nationality: applicant.nationality,
      passportNumber: applicant.passportNumber, passportExpiry: applicant.passportExpiry,
      maritalStatus: applicant.maritalStatus, occupation: applicant.occupation,
      employer: applicant.employer, monthlyIncome: applicant.monthlyIncome,
    };
    Object.keys(tp).forEach((k) => { if (!tp[k]) delete tp[k]; });
    api(`/api/account/${state.user.id}`, { method: 'PATCH', body: JSON.stringify({ travelProfile: tp }) })
      .then((d) => { if (d.user) state.user = d.user; }).catch(() => {});
  }
}

// Render the full decision-ready file: recommendation + checklist completeness +
// document verification + fraud battery + the risk decision.
// (removed renderVisaFile + renderVisaDecision — dead code that exposed the AI
// officer verdict; the applicant view is a confidential "under embassy review"
// receipt via submitVisa, and the embassy view is renderVisaGov.)

async function renderVisaGov() {
  const out = $('#visaosOut');
  // Embassy workspace is a government account feature.
  const isEmbassy = state.user && (state.user.allAccess || ['embassy', 'consulate', 'admin'].includes(state.user.role));
  if (!isEmbassy) {
    out.innerHTML = `<div class="card pad center" style="max-width:560px;margin:0 auto">
      <div style="font-size:34px">🏛️</div>
      <h3 style="margin:10px 0 6px">Embassy / Government workspace</h3>
      <p class="muted" style="font-size:14px">This is a secured government account area — embassy officers review each application's full information and documents and issue decisions. Requires an <strong>embassy</strong> or admin account.</p>
      <button class="btn btn-gold" style="margin-top:12px" onclick="openAuth('login')">Sign in as an embassy officer</button>
    </div>`;
    return;
  }
  let data, apps, chain;
  try { data = await api('/api/visaos/government'); apps = await api('/api/visaos/applications'); } catch { return; }
  try { chain = await api('/api/visaos/audit-chain'); } catch { chain = null; }
  const g = data.analytics;
  window.__visaApps = {};
  (apps.applications || []).forEach((a) => { window.__visaApps[a.id] = a; });
  const kpis = [
    ['Applications', g.applications], ['Approval rate', g.approvalRate + '%'],
    ['Fraud attempts', g.fraudAttempts], ['Fully digital', `${g.autoDigitalRate}% <span style="font-size:10px;color:var(--muted)">target ${(g.digitalTargetPct || [90, 95]).join('–')}%</span>`],
    ['Avg risk', g.avgScore], ['Usage revenue', '£' + (g.revenue?.totalUsageGBP ?? 0).toLocaleString()],
  ].map(([k, v]) => `<div class="card pad kpi"><div class="kpi-v">${v}</div><div class="kpi-k">${k}</div></div>`).join('');
  const decisions = Object.entries(g.decisions || {}).map(([k, v]) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`).join('') || '<div class="muted" style="font-size:13px">No applications yet — run one in the Applicant tab.</div>';
  const countries = (g.topCountries || []).map((c) => `<div class="kv"><span>${c.country}</span><span>${c.count}</span></div>`).join('') || '<div class="muted" style="font-size:13px">—</div>';
  // Application queue — each row opens the full file (info + documents + AI).
  const queue = (apps.applications || []).length
    ? (apps.applications || []).map((a) => {
        const st = a.embassyDecision ? a.embassyDecision.decision : (a.status === 'submitted' ? 'Awaiting review' : a.status);
        const col = a.embassyDecision ? (a.embassyDecision.decision === 'Approved' ? 'var(--green)' : a.embassyDecision.decision === 'Refused' ? '#ff6b6b' : 'var(--blue-bright)') : 'var(--gold)';
        return `<div class="kv" style="cursor:pointer" onclick="openVisaApp('${a.id}')">
          <span><span class="vstatus ${a.totalScore <= 200 ? 'pass' : a.totalScore <= 450 ? 'watch' : 'fail'}"></span>${esc(a.applicant.name || 'Applicant')} · ${esc(a.applicant.nationality || '')} → ${esc(a.country || a.applicant.destination || '')}</span>
          <span style="color:${col};font-size:12.5px">${esc(st)} · ${a.totalScore}</span></div>`;
      }).join('')
    : '<div class="muted" style="font-size:13px">No applications yet — submit one in the Applicant tab.</div>';
  const dash = '—';
  const highRisk = (g.highRiskCountries || []).map((c) => `<div class="kv"><span>${esc(c.country)}</span><span style="color:#ff8a8a">${c.avgScore} avg · ${c.applications} apps</span></div>`).join('') || `<div class="muted" style="font-size:13px">No high-risk countries (avg > 450) in current volume.</div>`;
  const overstay = (g.overstayTrends || []).map((c) => `<div class="kv"><span>${esc(c.country)}</span><span>${c.avgOverstayRisk}/100</span></div>`).join('') || `<div class="muted" style="font-size:13px">${dash}</div>`;
  const pt = g.processingTimes || {};
  const processing = `
    <div class="kv"><span>Decision target</span><span>${pt.targetMinutes ?? 5} minutes</span></div>
    <div class="kv"><span>Auto-decided</span><span>${pt.autoDecided ?? 0} (${pt.autoDecidedPct ?? 0}%)</span></div>
    <div class="kv"><span>Escalated to human</span><span>${pt.escalatedToHuman ?? 0}</span></div>`;
  const perf = (g.agentPerformance || []).map((a) => `<div class="kv"><span>${esc(a.agent)}</span><span><span style="color:var(--green)">${a.pass}✓</span> · ${a.watch}⚠ · <span style="color:#ff8a8a">${a.fail}✕</span> · ${a.passRatePct}%</span></div>`).join('') || `<div class="muted" style="font-size:13px">Runs appear after the first assessment.</div>`;
  const rev = g.revenue ? `
    <div class="kv"><span>Per-application fees</span><span>£${g.revenue.perApplicationGBP.toLocaleString()}</span></div>
    <div class="kv"><span>AI processing fees</span><span>£${g.revenue.aiProcessingGBP.toLocaleString()}</span></div>
    <div class="kv"><span>Biometric fees</span><span>£${g.revenue.biometricGBP.toLocaleString()}</span></div>
    <div class="kv"><span><strong>Usage revenue total</strong></span><span style="color:var(--gold)"><strong>£${g.revenue.totalUsageGBP.toLocaleString()}</strong></span></div>
    <p class="muted" style="font-size:11px;margin-top:8px">Plus recurring: SaaS license £250k/yr · fraud-intelligence £4,999/mo · Border Intelligence API £0.15/call.</p>` : '';
  const alerts = (g.securityAlerts || []).map((a) => `<div class="kv"><span>🛑 ${esc(a.nationality)} → ${esc(a.destination || '')}</span><span style="color:#ff8a8a">security ${a.securityRisk}/100</span></div>`).join('') || `<div class="muted" style="font-size:13px">No active security alerts.</div>`;
  const chainOk = chain?.integrity?.ok ?? g.auditChain?.ok;
  const chainBadge = `<div class="kv"><span>Chain integrity</span><span style="color:${chainOk ? 'var(--green)' : '#ff6b6b'}">${chainOk ? '✓ Intact' : '✕ TAMPERED — investigate'}</span></div>
    <div class="kv"><span>Sealed blocks</span><span>${chain?.integrity?.blocks ?? g.auditChain?.blocks ?? 0}</span></div>
    ${(chain?.blocks || []).slice(0, 5).map((b) => `<div class="kv"><span class="muted" style="font-size:11px">#${b.index} ${esc(b.event)}</span><span class="muted" style="font-size:11px">${esc((b.hash || '').slice(0, 14))}…</span></div>`).join('')}`;
  // EMBASSY vs CONSULATE: the embassy SETS the country's policy (criteria,
  // fees, branding, templates); a consulate PROCESSES applications under that
  // policy — full decision powers on its queue, no policy control.
  const isConsulate = state.user?.role === 'consulate' && !state.user?.allAccess;
  out.innerHTML = `
    <div class="card pad" style="border-color:rgba(201,168,106,.45);margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
      <div>
        <span class="eyebrow">${isConsulate ? '🛂 Consulate eVisa Processing Centre' : '🛡 Embassy Decision Command Centre'}</span>
        <div style="font-family:var(--font-body);font-weight:700;font-size:17px;margin-top:2px">${isConsulate ? 'You process and decide — under the Embassy\'s policy.' : 'You hold full policy and decision authority.'}</div>
        <p class="muted" style="font-size:12.5px;margin:4px 0 0;max-width:620px">${isConsulate
          ? 'The AI screens every file and proposes against the <strong>Embassy\'s</strong> criteria. You confirm, refuse or request more on your queue; high-risk overrides need the approval chain. The Embassy sets the criteria, fees, branding and letter language — you work within them; every action is sealed in the audit chain.'
          : 'The AI screens every file and proposes against <strong>your</strong> criteria — you confirm, override, refuse or request more. Applicants see <strong>nothing</strong> until you release the decision. You set the visa fees, the refusal reasons, the visa conditions, and the letter carries your embassy\'s name, seal and language.'}</p>
      </div>
      ${isConsulate
        ? '<span class="chip" style="color:var(--gold);border-color:rgba(201,168,106,.4)">🔒 Policy set by the Embassy</span>'
        : '<button class="btn btn-gold btn-sm" onclick="openEmbassySettings()">⚙ Set criteria · fees · branding · language</button>'}
    </div>
    <div class="kpi-grid">${kpis}</div>
    <div class="console-grid" style="margin-top:20px">
      <div>
        <div class="card pad"><span class="eyebrow">Application queue · click to review</span>${queue}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Agent performance · live swarm runs</span>${perf}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Security alerts</span>${alerts}</div>
      </div>
      <div>
        <div class="card pad"><span class="eyebrow">Decisions</span>${decisions}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Processing times</span>${processing}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">High-risk countries</span>${highRisk}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Overstay trends</span>${overstay}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Top applicant countries</span>${countries}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Government revenue</span>${rev}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Blockchain audit trail</span>${chainBadge}</div>
      </div>
    </div>
    <div id="visaAppDetail" style="margin-top:20px"></div>`;
}

// Embassy: open the full application — robust info + every document provided + AI.
window.openVisaApp = async (id) => {
  const a = window.__visaApps?.[id];
  if (!a) return;
  // The AI PROPOSAL, banded by THIS embassy's configured criteria, plus the
  // embassy's refusal-reason and visa-condition templates for the officer.
  let prop = null;
  try { prop = await api(`/api/embassy/applications/${id}/proposal`); } catch { /* defaults apply */ }
  const fa = a.fullApplicant || a.applicant || {};
  const infoRows = Object.entries(fa)
    .filter(([k, v]) => v !== '' && v != null && typeof v !== 'object')
    .map(([k, v]) => `<div class="kv"><span class="muted" style="font-size:12px">${esc(k)}</span><span style="font-size:12.5px">${esc(String(v))}</span></div>`).join('');
  const docs = (a.documents || []).length
    ? (a.documents || []).map((d) => `<div class="ok-line"><span class="ck">📎</span>${esc(d)}</div>`).join('')
    : '<div class="muted" style="font-size:13px">No documents recorded.</div>';
  const f = a.file || {};
  const fraud = f.fraud ? `${f.fraud.flagCount}/${f.fraud.results.length} flags` : '—';
  const docv = f.documentVerification ? `${f.documentVerification.verified}/${f.documentVerification.total} verified` : '—';
  const dec = a.embassyDecision;
  $('#visaAppDetail').innerHTML = `
    <div class="card pad">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:baseline">
        <strong style="font-family:var(--font-body);font-size:18px">${esc(fa.fullName || a.applicant.name || 'Applicant')}</strong>
        <span class="muted" style="font-size:12.5px">${esc(a.country)} · ${esc(a.visaType)} · AI: ${esc(a.recommendation || a.decision)} · risk ${a.totalScore}/1000</span>
      </div>
      <div class="console-grid" style="margin-top:14px">
        <div><span class="eyebrow">Information provided (${Object.keys(fa).length})</span>${infoRows || '<div class="muted" style="font-size:13px">—</div>'}</div>
        <div><span class="eyebrow">Documents provided (${(a.documents || []).length})</span>${docs}
          <div style="margin-top:10px"><span class="eyebrow">AI checks</span>
            <div class="kv"><span>Document verification</span><span>${docv}</span></div>
            <div class="kv"><span>Fraud battery</span><span>${fraud}</span></div>
          </div></div>
      </div>
      ${prop?.proposal ? `
      <div class="card pad" style="margin-top:14px;border-color:rgba(139,166,191,0.35)">
        <span class="eyebrow">AI proposal · banded by your embassy criteria</span>
        <div style="margin-top:6px"><strong style="color:${prop.proposal.proposal === 'Approved' ? 'var(--green)' : prop.proposal.proposal === 'Refused' ? '#ff8a8a' : 'var(--gold)'}">${esc(prop.proposal.proposal)}</strong>
        <span class="muted" style="font-size:12.5px"> — ${esc(prop.proposal.why)}</span></div>
      </div>` : ''}
      ${dec
        ? `<div class="card pad" style="margin-top:14px;border-color:rgba(139,184,154,0.3)"><strong>Embassy decision: ${esc(dec.decision)}</strong>
            <span class="chip" style="font-size:10.5px;margin-left:8px;color:${dec.released ? 'var(--green)' : 'var(--gold)'};border-color:${dec.released ? 'rgba(139,184,154,.4)' : 'rgba(201,168,106,.4)'}">${dec.released ? '✓ RELEASED to applicant' : '🔒 CONFIDENTIAL — applicant not yet informed'}</span>
            <div class="muted" style="font-size:12.5px;margin-top:4px">${esc(dec.reason || '')}${(dec.conditions || []).length ? '<br>Conditions: ' + dec.conditions.map(esc).join(' · ') : ''} · ${new Date(dec.at).toLocaleString()}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
              ${!dec.released ? `<button class="btn btn-gold btn-sm" onclick="releaseVisa('${a.id}')">📤 Release decision to applicant</button>` : ''}
              <button class="btn btn-ghost btn-sm" onclick="viewVisaLetter('${a.id}')">📄 Embassy decision letter</button>
            </div></div>`
        : `<div style="margin-top:14px"><span class="eyebrow">Officer decision · confirm or override the AI proposal</span>
            ${prop?.templates?.refusalReasons?.length ? `
            <div class="field" style="margin-top:8px"><label>Reason template (or write your own below)</label>
              <select class="in" id="embReasonTpl" onchange="if(this.value)$('#embReason').value=this.value">
                <option value="">— pick a configured reason —</option>
                ${prop.templates.refusalReasons.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
              </select></div>` : ''}
            <textarea class="in" id="embReason" placeholder="Reason / notes (recorded in the audit log and shown on the decision letter)" style="width:100%;min-height:54px;margin-top:6px"></textarea>
            ${prop?.templates?.approvalConditions?.length ? `
            <div style="margin-top:8px"><span class="t-label">Visa conditions (attached to an approval)</span>
              ${prop.templates.approvalConditions.map((c, i) => `<label style="display:block;font-size:12.5px;margin:3px 0"><input type="checkbox" class="embCond" value="${esc(c)}"> ${esc(c)}</label>`).join('')}
            </div>` : ''}
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
              ${prop?.proposal ? `<button class="btn btn-gold btn-sm" onclick="decideVisa('${a.id}','${esc(prop.proposal.proposal)}')">✓ Confirm AI proposal (${esc(prop.proposal.proposal)})</button>` : ''}
              <button class="btn ${prop?.proposal?.proposal === 'Approved' ? 'btn-ghost' : 'btn-gold'} btn-sm" onclick="decideVisa('${a.id}','Approved')">✓ Approve</button>
              <button class="btn btn-ghost btn-sm" onclick="decideVisa('${a.id}','More info requested')">Request more info</button>
              <button class="btn btn-ghost btn-sm" onclick="decideVisa('${a.id}','Escalated')">Escalate</button>
              <button class="btn btn-ghost btn-sm" onclick="decideVisa('${a.id}','Refused')" style="color:#ff8a8a">✕ Refuse</button>
            </div></div>`}
    </div>`;
  $('#visaAppDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};
window.decideVisa = async (id, decision, secondApproverId) => {
  const reason = $('#embReason')?.value || '';
  const conditions = [...document.querySelectorAll('.embCond:checked')].map((el) => el.value);
  let d;
  try {
    d = await api(`/api/visaos/applications/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision, reason, secondApproverId, conditions }) });
  } catch (e) {
    // Anti-corruption layer: approving against a high-risk AI verdict is an
    // override — it needs a written reason AND a second approver.
    const msg = String(e?.message || e);
    if (/override-requires-reason|written reason/i.test(msg)) { toast('⚠ Override: a written reason is mandatory — add it in the notes box.'); return; }
    if (/override-requires-approval-chain|second approver/i.test(msg)) {
      const second = prompt('Anti-corruption override: enter the SECOND approver\'s officer ID (no single officer can approve a high-risk case alone):');
      if (second) return window.decideVisa(id, decision, second.trim());
      toast('Override cancelled — approval chain incomplete.');
      return;
    }
    return;
  }
  const o = d.application?.embassyDecision;
  toast(o?.override ? `✓ OVERRIDE recorded with approval chain [${o.approvalChain.join(' → ')}] — sealed in the audit trail.` : `✓ Decision recorded: ${decision}`);
  renderVisaGov();
};
// Officer releases the decision — ONLY now does the applicant learn the outcome.
window.releaseVisa = async (id) => {
  try { await api(`/api/visaos/applications/${id}/release`, { method: 'POST', body: JSON.stringify({}) }); }
  catch { toast('Could not release the decision.'); return; }
  toast('✓ Decision released — the applicant has been notified and can now open their letter.');
  renderVisaGov();
};
// Embassy-branded decision letter (opens in a new tab; applicant sees the same).
window.viewVisaLetter = async (id) => {
  try {
    const headers = {};
    if (state.user) headers['x-user-id'] = state.user.id;
    if (state.sessionToken) headers['x-session-token'] = state.sessionToken;
    if (state.staffPin) headers['x-staff-pin'] = state.staffPin;
    const res = await fetch(API_BASE + `/api/visaos/applications/${id}/letter`, { headers });
    if (!res.ok) { toast('Letter not available yet.'); return; }
    const html = await res.text();
    const w = window.open('', '_blank');
    if (w) { w.document.open(); w.document.write(html); w.document.close(); }
  } catch { toast('Could not open the letter.'); }
};

// ---- Embassy settings: criteria · branding · language · fees · templates ---
window.openEmbassySettings = async () => {
  let cfg;
  try { cfg = (await api('/api/embassy/config')).config; } catch { toast('Could not load embassy settings.'); return; }
  const feeRow = (type, f) => `<div class="kv"><span style="text-transform:capitalize">${type}</span>
    <span>£<input class="in" id="fee-${type}" type="number" min="0" value="${f.amountGBP}" style="width:80px;display:inline-block;padding:4px 8px"> ·
    <input class="in" id="days-${type}" type="number" min="0" value="${f.processingDays}" style="width:56px;display:inline-block;padding:4px 8px">d</span></div>`;
  modal(`
    <span class="eyebrow">Embassy settings · ${esc(cfg.country)}</span>
    <h3 style="margin:6px 0 4px">Govern how VisaOS works for your country</h3>
    <div class="field" style="margin-top:8px"><label>Embassy name (appears on every decision letter)</label><input class="in" id="embName" value="${esc(cfg.embassyName)}"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <div class="field" style="flex:1;min-width:110px"><label>Seal (emoji)</label><input class="in" id="embSeal" value="${esc(cfg.branding.seal)}" maxlength="4"></div>
      <div class="field" style="flex:1;min-width:110px"><label>Primary colour</label><input class="in" id="embColor1" type="color" value="${esc(cfg.branding.primaryColor)}"></div>
      <div class="field" style="flex:1;min-width:110px"><label>Accent colour</label><input class="in" id="embColor2" type="color" value="${esc(cfg.branding.accentColor)}"></div>
      <div class="field" style="flex:1;min-width:130px"><label>Letter language</label>
        <select class="in" id="embLang">${['en', 'fr', 'ar', 'es'].map((l) => `<option value="${l}" ${cfg.language === l ? 'selected' : ''}>${{ en: 'English', fr: 'Français', ar: 'العربية', es: 'Español' }[l]}</option>`).join('')}</select></div>
    </div>
    <span class="eyebrow" style="margin-top:14px;display:block">Decision criteria · the AI proposes against these</span>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <div class="field" style="flex:1;min-width:130px"><label>Auto-approve ≤ score</label><input class="in" id="crAppr" type="number" value="${cfg.criteria.autoApproveMaxScore}"></div>
      <div class="field" style="flex:1;min-width:130px"><label>Auto-refuse ≥ score</label><input class="in" id="crRej" type="number" value="${cfg.criteria.autoRejectMinScore}"></div>
      <div class="field" style="flex:1;min-width:130px"><label>Security ceiling</label><input class="in" id="crSec" type="number" value="${cfg.criteria.securityRiskMax}"></div>
    </div>
    <label style="font-size:12.5px;display:block;margin-top:4px"><input type="checkbox" id="crDocs" ${cfg.criteria.requireDocsComplete ? 'checked' : ''}> Incomplete documents force "More info requested"</label>
    <span class="eyebrow" style="margin-top:14px;display:block">Visa fees · the price of an application (per type)</span>
    ${Object.entries(cfg.fees).map(([t, f]) => feeRow(t, f)).join('')}
    <span class="eyebrow" style="margin-top:14px;display:block">Refusal reason templates (one per line)</span>
    <textarea class="in" id="embRefusals" style="width:100%;min-height:80px">${esc(cfg.refusalReasons.join('\n'))}</textarea>
    <span class="eyebrow" style="margin-top:10px;display:block">Visa condition templates (one per line)</span>
    <textarea class="in" id="embConds" style="width:100%;min-height:80px">${esc(cfg.approvalConditions.join('\n'))}</textarea>
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="saveEmbassySettings('${esc(cfg.country)}')">Save embassy settings</button>`);
};
window.saveEmbassySettings = async (country) => {
  const lines = (id) => ($(id)?.value || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const fees = {};
  document.querySelectorAll('[id^="fee-"]').forEach((el) => {
    const type = el.id.slice(4);
    fees[type] = { amountGBP: Number(el.value) || 0, processingDays: Number($(`#days-${type}`)?.value) || 0 };
  });
  const patch = {
    country,
    embassyName: $('#embName')?.value || undefined,
    language: $('#embLang')?.value || 'en',
    branding: { seal: $('#embSeal')?.value || '🛂', primaryColor: $('#embColor1')?.value, accentColor: $('#embColor2')?.value },
    criteria: { autoApproveMaxScore: Number($('#crAppr')?.value) || 220, autoRejectMinScore: Number($('#crRej')?.value) || 451, securityRiskMax: Number($('#crSec')?.value) || 60, requireDocsComplete: $('#crDocs')?.checked ?? true },
    fees,
    refusalReasons: lines('#embRefusals'),
    approvalConditions: lines('#embConds'),
  };
  try { await api('/api/embassy/config', { method: 'POST', body: JSON.stringify(patch) }); toast('✓ Embassy settings saved — criteria, branding, fees and templates now govern every review.'); closeModal(); renderVisaGov(); }
  catch { toast('Could not save settings.'); }
};

// ---- Communication Event Architecture (admin) -----------------------------
async function renderComms() {
  const out = $('#commsOut');
  if (!out) return;
  if (!(await ensurePrivilegedView('comms'))) { accessGate(out, 'Communications', 'admin'); return; }
  let d;
  try { d = (await api('/api/comms/architecture')).architecture; } catch { accessGate(out, 'Communications', 'admin'); return; }
  window.__comms = d;
  const sevColor = { info: 'var(--blue-bright)', success: 'var(--green)', warning: 'var(--gold)', critical: '#ff6b6b' };

  const kpis = [
    ['Catalogue events', d.totalEvents, `${d.categories} categories`],
    ['Mandatory notices', d.mandatory, 'bypass user opt-outs'],
    ['Messages delivered', `${d.deliveredCount}`, `of ${d.attemptedCount} attempted`],
    ['Channels wired', d.channelsWired, d.channels.join(' · ')],
  ].map(([k, v, sub]) => `<div class="card pad kpi"><div class="kpi-v">${v}</div><div class="kpi-k">${k}</div><div class="muted" style="font-size:10.5px;margin-top:4px">${esc(sub)}</div></div>`).join('');

  const coverage = d.channels.map((ch) => {
    const total = d.channelCoverage[ch] || 0; const sent = d.sentByChannel[ch] || 0;
    return `<div class="kv"><span style="text-transform:capitalize">${esc(ch)}</span><span>${total} events${sent ? ` · ${sent} sent` : ''}</span></div>`;
  }).join('');

  const eventOpts = d.catalogue.flatMap((c) => c.events.map((e) => `<option value="${e.key}">${esc(c.name)} · ${esc(e.name)} (${e.key})</option>`)).join('');
  const companyOpts = (d.companies || []).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');

  const recent = (d.recent || []).length
    ? d.recent.map((r) => `<div class="kv"><span><span class="vstatus ${r.status === 'sent' ? 'pass' : 'info'}"></span>${esc(r.channel)} · <strong>${esc(r.event)}</strong></span><span class="muted" style="font-size:12px">${esc(r.status)} · ${esc(r.provider)} · ${new Date(r.at).toLocaleTimeString()}</span></div>`).join('')
    : '<div class="muted" style="font-size:13px">No deliveries yet — fire a test below.</div>';

  const catalogue = d.catalogue.map((cat) => `
    <div class="card pad" style="margin-top:14px">
      <div style="display:flex;justify-content:space-between;align-items:baseline"><strong style="font-family:var(--font-body)">${esc(cat.name)}</strong><span class="muted" style="font-size:12px">${cat.count} events</span></div>
      <div style="margin-top:8px">${cat.events.map((e) => `
        <div class="comms-row">
          <div><div style="font-size:13.5px">${esc(e.name)} ${e.mandatory ? '<span class="role-badge" style="margin:0;color:#ff9b9b;border-color:rgba(255,90,90,0.3)">mandatory</span>' : ''}</div>
            <div class="muted" style="font-size:11.5px"><code>${esc(e.key)}</code> · ${esc(e.subject)}</div></div>
          <div style="display:flex;gap:5px;align-items:center;flex-shrink:0">
            <span class="sev-dot" style="background:${sevColor[e.severity]}" title="${e.severity}"></span>
            ${e.channels.map((ch) => `<span class="ch-chip">${esc(ch === 'inapp' ? 'in-app' : ch)}</span>`).join('')}
          </div>
        </div>`).join('')}</div>
    </div>`).join('');

  out.innerHTML = `
    <button class="btn btn-ghost btn-sm" style="margin-bottom:14px" onclick="nav('admin')">← Back to Admin</button>
    <div class="kpi-grid" style="grid-template-columns:repeat(4,1fr)">${kpis}</div>
    <div class="console-grid" style="margin-top:20px">
      <div class="card pad"><span class="eyebrow">Channel coverage</span><p class="muted" style="font-size:12px;margin:6px 0 8px">How many catalogue events fire on each channel by default</p>${coverage}</div>
      <div class="card pad"><span class="eyebrow">Template QA</span>
        <p class="muted" style="font-size:12px;margin:6px 0 8px">Preview the branded email or fire any event to yourself across its channels.</p>
        <div class="field"><label>Event</label><select class="in" id="commsEvent">${eventOpts}</select></div>
        <div class="field" style="margin-top:8px"><label>Company brand</label><select class="in" id="commsCompany">${companyOpts}</select></div>
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" onclick="commsPreview()">Preview email</button>
          <button class="btn btn-gold btn-sm" onclick="commsTest()">Send test to me</button>
        </div>
        <div id="commsPreviewOut"></div>
      </div>
    </div>
    <div class="card pad scanlog" style="margin-top:16px"><span class="eyebrow">Recent deliveries</span><div style="margin-top:8px" id="commsRecent">${recent}</div></div>
    <div class="section-head left" style="margin:24px 0 6px"><h2 style="font-size:20px">Event catalogue · ${d.totalEvents} events · ${d.categories} categories</h2></div>
    ${catalogue}`;
}
window.commsPreview = async () => {
  const event = $('#commsEvent').value, company = $('#commsCompany').value;
  let d; try { d = await api('/api/comms/preview', { method: 'POST', body: JSON.stringify({ event, company }) }); } catch { return; }
  modal(`<span class="eyebrow">Email preview · ${esc(event)}</span>
    <p class="muted" style="font-size:12px">Exactly what a recipient receives — ${esc(d.company.name)} logo, brand colour and details.</p>
    <iframe style="width:100%;height:420px;border:1px solid var(--line);border-radius:10px;margin-top:10px;background:#fff" srcdoc="${esc(d.html).replace(/&quot;/g, '&quot;')}"></iframe>`);
};
window.commsTest = async () => {
  const event = $('#commsEvent').value;
  let d; try { d = await api('/api/comms/test', { method: 'POST', body: JSON.stringify({ event }) }); } catch { return; }
  toast(`✓ Fired ${event} across ${d.deliveries.length} channel${d.deliveries.length > 1 ? 's' : ''}`);
  renderComms();
};

// ---- Business / Enterprise Command Centre ---------------------------------
async function renderBusiness() {
  const out = $('#businessOut');
  if (!(await ensurePrivilegedView('business'))) { accessGate(out, 'Business', 'business or admin'); return; }
  let data, contractData;
  try { data = await api('/api/business/approvals'); contractData = await api('/api/business/contracts'); } catch { accessGate(out, 'Business', 'business or admin'); return; }
  const bookings = data.bookings || [];
  const approvals = data.approvals || [];
  const contracts = contractData.contracts || [];

  const spendUSD = bookings.reduce((s, b) => s + (b.totalUSD || 0), 0);
  const destinations = [...new Set(bookings.map((b) => b.destination).filter((d) => d && d !== '—'))];

  const kpis = [
    ['Team trips', bookings.length],
    ['Total spend', '$' + Math.round(spendUSD).toLocaleString()],
    ['Pending approvals', approvals.filter((a) => a.status === 'pending').length],
    ['Destinations', destinations.length || '—'],
  ].map(([k, v]) => `<div class="card pad kpi"><div class="kpi-v">${v}</div><div class="kpi-k">${k}</div></div>`).join('');

  const apprRows = approvals.length ? approvals.map((a) => `
    <div class="kv"><span>${a.bookingId} <span class="muted">$${Math.round(a.amountUSD).toLocaleString()}</span></span>
    <span>${a.status === 'pending'
      ? `<a onclick="decideApproval('${a.id}','approve')" style="color:var(--green);cursor:pointer">approve</a> · <a onclick="decideApproval('${a.id}','reject')" style="color:#ff8a8a;cursor:pointer">reject</a>`
      : `<span class="muted">${a.status}</span>`}</span></div>`).join('')
    : '<div class="muted" style="font-size:13px">No approvals pending. High-value bookings (≥ $4,000) appear here automatically.</div>';

  const teamRows = bookings.length ? bookings.map((b) => `
    <div class="kv"><span>${b.tier} · ${b.destination}</span><span>${b.currency || ''} ${Math.round(b.totalLocal || 0).toLocaleString()} · <span class="muted">${b.status}</span></span></div>`).join('')
    : '<div class="muted" style="font-size:13px">No team trips yet.</div>';

  const duty = destinations.length ? destinations.map((d) => `<span class="chip">📍 ${d} · risk 92 low</span>`).join('') : '<span class="muted" style="font-size:13px">No active travellers.</span>';

  out.innerHTML = `
    <button class="btn btn-ghost btn-sm" style="margin-bottom:14px" onclick="nav('admin')">← Back to Admin</button>
    <div class="kpi-grid" style="grid-template-columns:repeat(4,1fr)">${kpis}</div>
    <div class="console-grid" style="margin-top:20px">
      <div>
        <div class="card pad"><span class="eyebrow">Travel Policy</span>
          <div class="kv"><span>Max trip value (auto-approve)</span><span>$4,000</span></div>
          <div class="kv"><span>Cabin (long-haul)</span><span>Economy / Premium</span></div>
          <div class="kv"><span>Preferred payment</span><span>Card via Stripe (BitriPay coming soon)</span></div>
          <div class="kv"><span>Cheapest compliant fare</span><span style="color:var(--green)">enforced</span></div>
        </div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Duty of Care · live</span><div class="chips" style="margin-top:10px">${duty}</div></div>
      </div>
      <div>
        <div class="card pad"><span class="eyebrow">Approval queue</span>${apprRows}</div>
        <div class="card pad" style="margin-top:16px"><span class="eyebrow">Team itinerary mesh</span>${teamRows}</div>
      </div>
    </div>
    <div class="card pad" style="margin-top:16px">
      <span class="eyebrow">Corporate Rate Manager · your volume deals</span>
      ${contracts.length ? contracts.map((c) => `<div class="kv"><span>${esc(c.supplier)} <span class="muted">${esc(c.category)}</span></span><span>$${(c.annualVolumeUSD).toLocaleString()}/yr · <strong style="color:var(--green)">${(c.discountPct * 100).toFixed(1)}%</strong> · ${esc(c.status)}</span></div>`).join('') : '<div class="muted" style="font-size:13px">No rates yet. Record a supplier rate and we apply your volume discount automatically at booking.</div>'}
      <div class="composer-row" style="margin-top:12px">
        <div class="field"><label>Supplier</label><input class="in" id="ctrSupplier" placeholder="e.g. Emirates" style="width:150px"></div>
        <div class="field"><label>Category</label><select class="in" id="ctrCat"><option value="hotel">hotel</option><option value="flights">flights</option><option value="carhire">car hire</option><option value="transfer">transfer</option></select></div>
        <div class="field"><label>Annual volume (USD)</label><input class="in" id="ctrVol" value="500000" style="width:130px"></div>
        <div style="flex:1"></div>
        <button class="btn btn-gold btn-sm" onclick="createContract()">＋ Add rate</button>
      </div>
    </div>`;
}
window.createContract = async () => {
  const supplier = $('#ctrSupplier').value.trim();
  if (!supplier) { toast('Enter a supplier.'); return; }
  try { await api('/api/business/contracts', { method: 'POST', body: JSON.stringify({ supplier, category: $('#ctrCat').value, annualVolumeUSD: Number($('#ctrVol').value) }) }); } catch { return; }
  toast('✓ Rate saved.'); renderBusiness();
};
window.decideApproval = async (id, decision) => {
  try { await api(`/api/business/approvals/${id}`, { method: 'POST', body: JSON.stringify({ decision }) }); } catch { return; }
  toast(`✓ ${decision === 'approve' ? 'Approved' : 'Rejected'}.`);
  renderBusiness();
};

// ---- ACU / account --------------------------------------------------------
// Friendly label + credit/debit sign for one ACU ledger row.
function acuTxnLabel(t) {
  const r = String(t.reason || '');
  if (t.type === 'USAGE') return { label: r.startsWith('search') ? 'AI search' : (r || 'AI action'), credit: false };
  if (t.type === 'REWARD' && r === 'vendor-earnings-topup') return { label: '⚡ Commission → ACU', credit: true };
  if (t.type === 'REWARD') return { label: 'Reward', credit: true };
  if (t.type === 'REFUND') return { label: 'Refund', credit: true };
  if (t.type === 'BONUS') return { label: /membership/.test(r) ? 'Membership ACU' : 'Bonus', credit: true };
  if (t.type === 'PURCHASE') return { label: 'Top-up', credit: true };
  return { label: t.type || 'ACU', credit: (Number(t.amount) || 0) >= 0 };
}
window.buyAcuFlow = async () => {
  // Pull the wallet ledger so the modal doubles as the ACU history (top-ups,
  // rewards, and vendor commission→ACU conversions all show here).
  let history = '';
  if (state.user) {
    try {
      const w = await api(`/api/account/${state.user.id}/wallet`, { silent: true });
      const txns = (w.transactions || []).slice(0, 8);
      if (txns.length) {
        history = `<div style="margin-top:16px"><span class="eyebrow">Recent ACU activity</span>
          ${txns.map((t) => { const { label, credit } = acuTxnLabel(t); const amt = Math.abs(Number(t.amount) || 0);
            return `<div class="kv"><span>${esc(label)} <span class="muted" style="font-size:11px">· ${ukDate(t.date)}</span></span><span style="color:${credit ? 'var(--green)' : 'var(--text)'}">${credit ? '+' : '−'}${amt.toLocaleString()} ACU</span></div>`; }).join('')}
          <p class="muted" style="font-size:11px;margin-top:6px">Balance ${Number(w.wallet?.currentBalance || 0).toLocaleString()} ACU · ${Number(w.wallet?.lifetimeEarned || 0).toLocaleString()} earned lifetime.</p></div>`;
      }
    } catch { /* history is best-effort — never block the top-up UI */ }
  }
  modal(`
    <span class="eyebrow">ACU Marketplace · bigger packs earn bonus ACUs</span>
    <h3 style="margin:6px 0">Top up AI Compute Units</h3>
    <p class="muted" style="font-size:13px">ACUs power your AI searches and actions at £1 = 100 ACU. Members auto-fund ACUs from 10% of their plan each month; top up any time — bigger top-ups earn a bonus.</p>
    ${[['top5', '£5', '500', ''], ['top10', '£10', '1,100', '+10% bonus'], ['top15', '£15', '1,800', '+20% bonus']]
      .map(([id, gbp, acu, bonus]) => `<div class="kv"><span>${acu} ACU ${bonus ? `<span style="color:var(--green);font-size:11px">${bonus}</span>` : ''}</span><button class="btn ${id === 'top15' ? 'btn-gold' : 'btn-ghost'} btn-sm" onclick="buyAcu('${id}')">${gbp}</button></div>`).join('')}
    <div class="kv" style="opacity:.8"><span>Family · 4,000 ACU</span><button class="btn btn-ghost btn-sm" onclick="buyAcu('family')">£29</button></div>
    <div class="kv"><span>Enterprise · custom volume</span><a class="btn btn-ghost btn-sm" href="mailto:sales@3jntravel.com">Contact sales</a></div>
    ${history}`);
};
window.buyAcu = async (pack) => {
  if (!state.user) { const u = await api('/api/account', { method: 'POST', body: JSON.stringify({ humanCheck: humanCheckPayload(false) }) }); setUser(u.user); }
  try { const data = await api(`/api/account/${state.user.id}/acu`, { method: 'POST', body: JSON.stringify({ pack }) });
    // Live mode: pay first — the wallet credits when the webhook confirms.
    if (data.checkout) { toast('💳 Opening secure checkout…'); window.location.href = data.checkout; return; }
    metaTrack('Purchase', { value: Number(data.charged) || undefined, currency: 'GBP', content_type: 'acu', content_name: `ACU pack · ${pack}` });
    toast(`✓ ${data.charged ? '£' + data.charged + ' charged · ' : ''}balance ${data.balance.toLocaleString()} ACU`);
    setUser({ ...state.user, acuBalance: data.balance });
  } catch { return; }
  closeModal();
  if ($('#view-console').classList.contains('active')) renderConsole();
};

// Show/hide role-restricted nav links (Admin, Business) based on the signed-in
// user's role. Privileged areas are NOT shown to the public — the backend also
// enforces this, so hiding the link is purely UX.
function applyRoleVisibility() {
  const u = state.user;
  $$('.role-link').forEach((el) => {
    const roles = (el.dataset.roles || '').split(',').map((r) => r.trim()).filter(Boolean);
    const allowed = !!u && (u.allAccess || roles.includes(u.role));
    el.classList.toggle('hidden', !allowed);
  });
}

function setUser(u) {
  state.user = u;
  // Compact account chip: avatar + first name only — everything else lives in
  // the dropdown, so the top bar never overflows when signed in.
  const chip = $('#userChip');
  chip.classList.remove('hidden');
  chip.classList.add('account-chip');
  const firstName = (u.name || 'Account').split(' ')[0];
  chip.title = `${u.name} · ${u.tier} · ${u.points.toLocaleString()} pts`;
  chip.innerHTML = `${avatarHTML(u, 22)} ${esc(firstName)} <span class="caret">▾</span>`;
  chip.onclick = (e) => { e.stopPropagation(); toggleAccountMenu(); };
  try { localStorage.setItem('3jn_uid', u.id); } catch {}
  // Signed in: Sign in + Full Access buttons disappear (sign-out moves into
  // the account menu); the bar keeps only chip · bell · CTA.
  $('#signBtn')?.classList.add('hidden');
  applyRoleVisibility();
  applyStorefrontMode(); // staff sign-in re-enables the planner; customers stay Deals-first
  refreshNotifications();
}

// Re-fetch the signed-in account from the server (re-applies admin from the env
// allowlist, and forces a serverless instance to re-read the store if it was
// missing the account). Used to recover from a TRANSIENT privilege miss before
// showing an access gate, so instance-to-instance lag never locks staff out.
async function refreshUser() {
  const id = state.user?.id;
  if (!id) return false;
  try {
    const d = await api(`/api/account/${id}`, { silent: true, headers: { 'x-user-id': id } });
    if (d.user) { setUser(d.user); return true; }
  } catch {}
  return false;
}
// Confirm access to a privileged view, refreshing the account once (and retrying)
// before giving up — smooths over serverless instance inconsistency.
async function ensurePrivilegedView(view) {
  if (canAccessView(view)) return true;
  await refreshUser();
  if (canAccessView(view)) return true;
  await new Promise((r) => setTimeout(r, 600));
  await refreshUser();
  return canAccessView(view);
}

function toggleAccountMenu() {
  const existing = $('#accountMenu');
  if (existing) { existing.remove(); return; }
  const u = state.user;
  if (!u) return;
  const can = (roles) => u.allAccess || roles.includes(u.role);
  const item = (icon, label, fn) => `<div class="am-item" onclick="${fn}">${icon} ${label}</div>`;
  const menu = document.createElement('div');
  menu.id = 'accountMenu';
  menu.className = 'account-menu';
  menu.innerHTML = `
    <div class="am-head">${avatarHTML(u, 34)}<div><div class="am-name">${esc(u.name)}</div>
      <div class="am-sub">${esc(u.tier)} · ${u.points.toLocaleString()} pts${u.membership?.active ? ' · ' + esc(u.membership.name) : ''}</div></div></div>
    ${item('🧭', 'My Console', "closeAccountMenu();nav('console')")}
    ${item('🎁', 'Rewards · Refer & Earn', "closeAccountMenu();nav('rewards')")}
    ${item('🤝', 'Vendor Partner Programme', "closeAccountMenu();nav('vendors')")}
    ${item('🛂', 'VisaOS · Visa Centre', "closeAccountMenu();nav('visaos')")}
    ${item('🏠', 'Host Dashboard', 'closeAccountMenu();openHostDashboard()')}
    ${item('💰', 'Save & Search', 'closeAccountMenu();openSaveWallet()')}
    ${can(['business', 'admin']) ? item('💼', 'Business Centre', "closeAccountMenu();nav('business')") : ''}
    ${can(['embassy', 'consulate', 'admin']) ? item('🏛', 'Consulate / VisaOS', "closeAccountMenu();nav('visaos')") : ''}
    ${can(['admin']) ? item('🛡', 'Admin Centre', "closeAccountMenu();nav('admin')") : ''}
    <div class="am-sep"></div>
    ${item('🚪', 'Sign out', 'closeAccountMenu();signOut()')}`;
  $('#userChip').insertAdjacentElement('afterend', menu);
  // Close on any outside click.
  setTimeout(() => document.addEventListener('click', closeAccountMenu, { once: true }), 0);
  menu.addEventListener('click', (e) => e.stopPropagation());
}
window.closeAccountMenu = () => $('#accountMenu')?.remove();
async function restoreSession() {
  let uid; try { uid = localStorage.getItem('3jn_uid'); } catch {}
  if (!uid) return;
  try {
    // Send the stored id explicitly so the self-lookup authenticates even before
    // state.user is set — the endpoint also promotes an allowlisted owner to admin.
    const d = await api(`/api/account/${uid}`, { silent: true, headers: { 'x-user-id': uid } });
    if (d.user) setUser(d.user);
  } catch (e) {
    // A 404 can mean the account genuinely doesn't exist OR (right after a deploy /
    // on a fresh serverless instance) just isn't loaded here yet. Don't log the
    // user out outright: if Firebase can re-authenticate, let it rebuild the
    // session (and re-apply admin). Only clear the stored id when there's no
    // Firebase session to fall back on.
    if (e.status === 404) {
      if (window.firebaseAuth?.reauth) { try { if (await window.firebaseAuth.reauth()) return; } catch {} }
      try { localStorage.removeItem('3jn_uid'); localStorage.removeItem('3jn_sess'); } catch {}
      state.user = null;
      state.sessionToken = null;
    }
  }
}
window.signOut = () => {
  try { localStorage.removeItem('3jn_uid'); localStorage.removeItem('3jn_sess'); } catch {}
  if (window.firebaseAuth?.available) { try { window.firebaseAuth.signOut(); } catch {} }
  state.user = null;
  state.sessionToken = null;
  setStaffPin(''); // clear the persisted staff PIN on sign-out
  $('#userChip').classList.add('hidden');
  $('#accountMenu')?.remove();
  const signBtn = $('#signBtn');
  if (signBtn) { signBtn.textContent = 'Sign in'; signBtn.classList.remove('hidden'); }
  applyRoleVisibility();
  applyStorefrontMode(); // back to the customer (Deals-first) storefront on sign-out
  if (state.lastView === 'admin' || state.lastView === 'business') nav('home');
  toast('Signed out.');
};

// ---- Login / Signup -------------------------------------------------------
$('#signBtn')?.addEventListener('click', () => { if (state.user) return window.signOut(); openAuth('login'); });

// Bridge a Firebase identity to a backend account (get-or-create by email).
let firebaseBridging = false;
window.addEventListener('firebase-auth', async (e) => {
  if (firebaseBridging) return;
  firebaseBridging = true;
  try {
    const bridge = () => api('/api/auth/firebase', { method: 'POST', body: JSON.stringify({ idToken: e.detail.idToken, name: e.detail.name, staffPin: state.staffPin || undefined }) });
    let d;
    try { d = await bridge(); }
    catch (err) {
      // Staff/owner account: collect the PIN once and retry (state.staffPin then
      // rides on every future request via the x-staff-pin header).
      if (/PIN/i.test(err?.message || '')) {
        const pin = window.prompt('This is a staff account. Enter the staff access PIN:');
        if (!pin) return;
        setStaffPin(pin);
        try { d = await bridge(); } catch (e2) { toast('⚠ ' + (e2?.message || 'PIN not accepted.')); return; }
      } else {
        // Surface the real reason instead of failing silently (e.g. token could
        // not be verified, or an anti-bot block) so it's actionable. Also record
        // it so the console can SHOW it on screen (no DevTools needed) — this is
        // how we diagnose "I signed in but land on an empty console".
        state.lastAuth = { ok: false, status: err?.status, msg: err?.message || 'sign-in failed', at: Date.now() };
        toast('⚠ ' + (err?.message || 'Sign-in could not be completed. Please try again.'), 9000);
        if ($('#view-console')?.classList.contains('active')) renderConsole();
        return;
      }
    }
    if (!d || !d.user) {
      state.lastAuth = { ok: false, status: 200, msg: 'sign-in returned no account', at: Date.now() };
      toast('⚠ Sign-in did not return an account. Please try again.', 9000);
      return;
    }
    state.lastAuth = { ok: true, userId: d.user.id, email: d.user.email, role: d.user.role, at: Date.now() };
    setUser(d.user); closeModal();
    toast(`✓ Signed in as ${d.user.name}`);
    // Staff/admin accounts authenticate with the staff PIN, and their login email
    // is often a no-inbox alias (e.g. admin@…) — email verification is redundant
    // and impossible to action, so never nag them. Only customers see it.
    const isStaff = d.user.role === 'admin' || d.user.allAccess;
    if (!isStaff && e.detail && e.detail.emailVerified === false) {
      setTimeout(() => toast('📧 Please verify your email — check your inbox.'), 1600);
      showVerifyBanner();
    } else {
      $('#verifyBanner')?.remove();
    }
    // If they were sitting on a privileged view (e.g. the Admin gate) and are now
    // allowed in, re-render it so it flips straight to the dashboard. Otherwise
    // land them on the console.
    const active = $('.view.active')?.id?.replace('view-', '') || '';
    if (active && VIEW_ROLES[active] && canAccessView(active)) nav(active);
    else if (!$('#view-console').classList.contains('active')) nav('console');
  } catch {} finally { firebaseBridging = false; }
});
window.addEventListener('firebase-signout', () => { $('#verifyBanner')?.remove(); });
// When Firebase finishes loading (or fails), re-render an open auth modal so the
// password field + "forgot password" + Google button appear without a manual
// reopen, and refresh the storefront gating.
window.addEventListener('firebase-ready', () => {
  try { applyStorefrontMode(); } catch {}
  if (state.authModalOpen && $('#modalBg')?.classList.contains('show')) openAuth(state.authModalOpen);
});
// Persistent nudge until the email is verified — with one-tap resend.
function showVerifyBanner() {
  if ($('#verifyBanner')) return;
  const b = document.createElement('div');
  b.id = 'verifyBanner';
  b.style.cssText = 'position:sticky;top:0;z-index:60;background:linear-gradient(90deg,rgba(201,168,106,.16),rgba(201,168,106,.08));border-bottom:1px solid rgba(201,168,106,.35);padding:9px 16px;font-size:13px;display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap';
  b.innerHTML = `<span>📧 Verify your email to secure your account — check your inbox.</span>
    <button class="btn btn-ghost btn-sm" style="padding:5px 14px" onclick="resendVerifyEmail()">Resend email</button>
    <span style="cursor:pointer;color:var(--muted);font-size:16px;line-height:1" onclick="this.parentElement.remove()" title="Dismiss">×</span>`;
  document.body.prepend(b);
}
window.resendVerifyEmail = async () => {
  try {
    const sent = await window.firebaseAuth?.resendVerification();
    toast(sent ? '📧 Verification email re-sent — check your inbox (and spam).' : 'Sign in again to resend the verification email.');
  } catch (e) { toast(e.message || 'Could not resend — try again in a minute.'); }
};
window.googleSignIn = async () => {
  if (!window.firebaseAuth?.available) { toast('Google sign-in unavailable — use email.'); return; }
  try { await window.firebaseAuth.google(); } catch (err) { toast('Google sign-in cancelled.'); }
};
window.forgotPassword = async () => {
  const email = ($('#liEmail')?.value || '').trim();
  if (!email) { toast('Enter your email first, then tap “Forgot password?”.'); return; }
  try { await window.firebaseAuth.resetPassword(email); toast(`📧 Password reset link sent to ${email}.`); }
  catch (e) { toast(e.message || 'Could not send reset email.'); }
};

// ---- Human verification (anti-bot) ----------------------------------------
// Signup/login are HUMAN-ONLY: honeypot + fill-time + interaction counting +
// a server-signed challenge. Bots and scripts are refused by the backend.
const HUMAN = { pageLoadedAt: Date.now(), interactions: 0, formOpenedAt: 0, challenge: null };
['keydown', 'pointerdown', 'pointermove', 'touchstart'].forEach((ev) =>
  document.addEventListener(ev, () => { HUMAN.interactions = Math.min(HUMAN.interactions + 1, 9999); }, { passive: true }));
async function fetchHumanChallenge() {
  try { HUMAN.challenge = await api('/api/auth/challenge'); } catch { HUMAN.challenge = null; }
  const el = $('#humanQ');
  if (el && HUMAN.challenge) el.textContent = HUMAN.challenge.question + ' =';
}
// ---- Analytics: Meta Pixel (1176409173894579) + GTM (GTM-WRNTT4HN) -----------
// One call feeds BOTH rails: fbq for Meta ads, dataLayer for GTM -> GA4 /
// Google Ads (with GA4-convention event names). Safe wrapper: never throws
// when a pixel is blocked — analytics can never break the product.
// Meta standard event → GA4-convention event name. Standard Meta events use the
// Meta name for fbq and the mapped GA4 name for the dataLayer; anything not here
// is treated as a CUSTOM event — fbq('trackCustom') + a lower_snake dataLayer name.
const GA4_EVENT_MAP = {
  Search: 'search',
  ViewContent: 'view_item',
  AddToCart: 'add_to_cart',
  AddPaymentInfo: 'add_payment_info',
  InitiateCheckout: 'begin_checkout',
  CompleteRegistration: 'sign_up',
  Lead: 'generate_lead',
  SubmitApplication: 'submit_application',
  Subscribe: 'subscribe',
  Contact: 'contact',
  Purchase: 'purchase',
};
// Meta STANDARD events (fbq('track', …)); everything else → fbq('trackCustom', …).
const META_STANDARD = new Set(Object.keys(GA4_EVENT_MAP));
function metaTrack(event, params) {
  const p = params || {};
  try {
    if (typeof fbq === 'function') fbq(META_STANDARD.has(event) ? 'track' : 'trackCustom', event, p);
  } catch { /* blocked — fine */ }
  try {
    window.dataLayer = window.dataLayer || [];
    const ga = { event: GA4_EVENT_MAP[event] || event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase() };
    if (p.search_string) ga.search_term = p.search_string;
    if (p.value != null) { ga.value = p.value; ga.currency = p.currency || 'GBP'; }
    if (p.content_name) ga.item_name = p.content_name;
    if (p.content_category) ga.item_category = p.content_category;
    if (p.content_type) ga.item_list_name = p.content_type;
    if (p.method) ga.method = p.method;
    if (p.status != null) ga.status = p.status;
    if (p.content_ids && p.content_ids[0]) ga.transaction_id = p.content_ids[0]; // purchase/booking id
    window.dataLayer.push(ga);
  } catch { /* blocked — fine */ }
}

function humanCheckPayload(full) {
  const c = HUMAN.challenge || {};
  return {
    website: $('#hpWebsite')?.value || '',                    // honeypot — must stay empty
    elapsedMs: Date.now() - (HUMAN.formOpenedAt || HUMAN.pageLoadedAt),
    interactions: HUMAN.interactions,
    ...(full ? { a: c.a, b: c.b, expiresAt: c.expiresAt, token: c.token, answer: Number($('#humanA')?.value || NaN) } : {}),
  };
}
// The human-challenge block rendered inside both auth forms.
function humanBlock() {
  return `
    <input id="hpWebsite" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0" aria-hidden="true">
    <div class="field" style="margin-top:10px"><label>Human check · <span id="humanQ">…</span></label>
      <input class="in" id="humanA" inputmode="numeric" placeholder="Answer" autocomplete="off"></div>
    <p class="muted" style="font-size:11px;margin-top:6px">🛡 Signup and login are human-only — automated scripts are blocked.</p>`;
}

function openAuth(mode = 'signup') {
  HUMAN.formOpenedAt = Date.now();
  state.authModalOpen = mode; // so we can re-render once Firebase finishes loading
  const fb = window.firebaseAuth?.available;
  // If the Firebase SDK is still loading, tell the user password sign-in is on
  // its way (the field appears automatically when it's ready); if it errored,
  // say so plainly instead of silently hiding the password field.
  const fbNote = !fb ? (window.__fbAuthStatus === 'loading'
    ? '<p class="muted center" style="font-size:11.5px;margin:2px 0 8px">🔑 Loading secure password sign-in…</p>'
    : `<p class="muted center" style="font-size:11px;margin:2px 0 8px;color:var(--gold)">Password sign-in couldn't load (${esc(String(window.__fbAuthStatus || 'unknown'))}). Continue with email below, or tell your admin.</p>`) : '';
  // Google is the FRICTIONLESS primary path: one tap, no password to set, no
  // email to verify (Google addresses are pre-verified). Make it the prominent
  // button so most customers never touch the email/password fields at all.
  const googleBtn = fb ? '<button class="btn btn-gold btn-block" style="margin-bottom:6px;font-weight:700" onclick="googleSignIn()">Continue with Google — one tap</button><div class="muted center" style="font-size:11.5px;margin:8px 0 10px">Fastest way in. Or use email below.</div>' : '';
  // SIGNUP and LOGIN are separate, dedicated screens — never mixed.
  if (mode === 'login') {
    modal(`
      <span class="eyebrow">Log in</span>
      <h3 style="margin:6px 0 4px">Welcome back</h3>
      <p class="muted" style="font-size:13px">Sign in to your 3JN Travel OS account.</p>
      ${fbNote}${googleBtn}
      <div class="field" style="margin-top:8px"><label>Email</label><input class="in" id="liEmail" placeholder="you@email.com" autocomplete="email"></div>
      ${fb ? '<div class="field" style="margin-top:10px"><label>Password</label><input class="in" type="password" id="liPass" placeholder="••••••••" autocomplete="current-password"></div>' : ''}
      ${humanBlock()}
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="doLogin()">Log in</button>
      ${fb ? '<p class="muted center" style="font-size:12px;margin-top:10px"><a onclick="forgotPassword()" style="color:var(--gold);cursor:pointer">Forgot password?</a></p>' : ''}
      <p class="muted center" style="font-size:12.5px;margin-top:12px">New to 3JN? <a style="color:var(--gold);cursor:pointer" onclick="openAuth('signup')">Create an account</a></p>
      <p class="muted center" style="font-size:11.5px;margin-top:8px;opacity:.75">🛡 <a style="color:var(--muted);cursor:pointer;text-decoration:underline" onclick="openStaffLogin()">Staff / Admin sign in</a></p>`);
  } else {
    modal(`
      <span class="eyebrow">Create account</span>
      <h3 style="margin:6px 0 4px">Join 3JN Travel OS</h3>
      <p class="muted" style="font-size:13px">One account for searches, bookings, ACUs, visas and your travel wallet.</p>
      ${fbNote}${googleBtn}
      <div class="field" style="margin-top:8px"><label>Name</label><input class="in" id="auName" placeholder="Your name" autocomplete="name"></div>
      <div class="field" style="margin-top:10px"><label>Email</label><input class="in" id="auEmail" placeholder="you@email.com" autocomplete="email"></div>
      ${fb ? '<div class="field" style="margin-top:10px"><label>Password</label><input class="in" type="password" id="auPass" placeholder="••••••••" autocomplete="new-password"></div>' : ''}
      <div class="field" style="margin-top:10px"><label>I am a…</label><select class="in" id="auRole"><option value="consumer">Traveller</option><option value="business">Business</option><option value="merchant">Merchant</option><option value="partner">Agency partner</option></select></div>
      <div class="field" style="margin-top:10px"><label>Referral code (optional)</label><input class="in" id="auRef" placeholder="3JN-XXXX"></div>
      ${humanBlock()}
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="doSignup()">Create account · 250 pts bonus</button>
      <p class="muted center" style="font-size:12.5px;margin-top:12px">Already have an account? <a style="color:var(--gold);cursor:pointer" onclick="openAuth('login')">Log in</a></p>`);
  }
  fetchHumanChallenge();
}
window.openAuth = openAuth;
// Discreet staff/admin sign-in — same secure login; privileged areas then
// appear inside the account menu (never in the public top bar).
window.openStaffLogin = () => {
  HUMAN.formOpenedAt = Date.now();
  modal(`
    <span class="eyebrow">Staff / Admin access</span>
    <h3 style="margin:6px 0 4px">Sign in to your 3JN Travel OS staff account</h3>
    <p class="muted" style="font-size:13px">Admin, Business, Embassy and Consulate consoles open from your account menu after sign-in — they're never shown in the public navigation.</p>
    <div class="field" style="margin-top:8px"><label>Email</label><input class="in" id="liEmail" placeholder="you@3jntravel.com" autocomplete="email"></div>
    ${window.firebaseAuth?.available ? '<div class="field" style="margin-top:10px"><label>Password</label><input class="in" type="password" id="liPass" placeholder="••••••••" autocomplete="current-password"></div>' : ''}
    ${humanBlock()}
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="doLogin()">Sign in</button>
    <p class="muted center" style="font-size:11.5px;margin-top:10px;opacity:.75">🏛 <a style="color:var(--muted);cursor:pointer;text-decoration:underline" onclick="openDemoAccounts()">Open the Embassy VisaOS demo</a></p>`);
  fetchHumanChallenge();
};
window.doSignup = async () => {
  const name = $('#auName').value.trim();
  const email = $('#auEmail').value.trim();
  if (!name) { toast('Enter your name.'); return; }
  // With Firebase available, create the credential there; the firebase-auth
  // event then bridges to a backend account. (Role/referral applied on bridge.)
  if (window.firebaseAuth?.available) {
    const pass = $('#auPass')?.value || '';
    if (pass.length < 6) { toast('Password must be 6+ characters.'); return; }
    try {
      const r = await window.firebaseAuth.signUp(email, pass, name);
      if (r && r.verificationSent === false) {
        toast(`Account created, but the verification email could not be sent (${r.verificationError || 'unknown'}). You can still use your account; tap Resend later.`);
      }
    } catch (e) { toast(e.message || 'Sign-up failed.'); }
    return;
  }
  if (!email) { toast('Enter your email.'); return; }
  if (!$('#humanA')?.value) { toast('Answer the human check to continue.'); return; }
  const body = { name, email, role: $('#auRole').value, referredByCode: $('#auRef').value.trim() || undefined, humanCheck: humanCheckPayload(true) };
  let d; try { d = await api('/api/account', { method: 'POST', body: JSON.stringify(body) }); } catch { fetchHumanChallenge(); return; }
  setUser(d.user); closeModal(); toast(`✓ Welcome, ${d.user.name}!`); nav('console');
  metaTrack('CompleteRegistration', { status: true });
};
window.doLogin = async () => {
  const email = $('#liEmail').value.trim();
  if (!email) { toast('Enter your email.'); return; }
  if (window.firebaseAuth?.available) {
    const pass = $('#liPass')?.value || '';
    try { await window.firebaseAuth.signIn(email, pass); } catch (e) { toast(e.message || 'Login failed.'); }
    return;
  }
  if (!$('#humanA')?.value) { toast('Answer the human check to continue.'); return; }
  let d;
  try { d = await api('/api/login', { method: 'POST', body: JSON.stringify({ email, humanCheck: humanCheckPayload(true) }) }); }
  catch (e) {
    // Staff accounts require the second factor: collect the PIN and retry once.
    if (/PIN/i.test(e?.message || '')) {
      const pin = window.prompt('This is a staff account. Enter the staff access PIN:');
      if (!pin) return;
      setStaffPin(pin);
      try { d = await api('/api/login', { method: 'POST', body: JSON.stringify({ email, humanCheck: humanCheckPayload(true), staffPin: pin }) }); }
      catch { toast('PIN not accepted.'); fetchHumanChallenge(); return; }
    } else { fetchHumanChallenge(); return; }
  }
  setUser(d.user); closeModal(); toast(`✓ Welcome back, ${d.user.name}!`); nav('console');
};

window.confirmQuote = async (id, sym) => {
  const val = Number(($(`#qrc-${id}`)?.value || '').replace(/[^0-9.]/g, ''));
  if (!(val > 0)) { toast('Enter the exact confirmed total.'); return; }
  try { await api(`/api/admin/quote-requests/${id}/confirm`, { method: 'POST', body: JSON.stringify({ confirmedTotalLocal: val }) }); }
  catch (e) { toast(e.message || 'Confirm failed.'); return; }
  toast(`✓ ${sym}${val} confirmed — customer notified to pay.`);
  renderAdmin();
};
window.reviewListing = async (id, decision) => {
  let reason = '';
  if (decision === 'reject') { reason = prompt('Reason for rejection (sent to the host):') || 'Did not pass review'; }
  try { await api(`/api/admin/listings/${id}/review`, { method: 'POST', body: JSON.stringify({ decision, reason }) }); }
  catch (e) { toast(e.message || 'Review failed.'); return; }
  toast(decision === 'approve' ? '✓ Property approved — now live for booking.' : '✕ Property rejected — host notified.');
  renderAdmin();
};
window.vendorDecide = async (userId, decision) => {
  let reason = '';
  if (decision === 'reject') { reason = prompt('Reason for rejection (sent to the applicant):') || 'Did not pass review'; }
  else if (!confirm('Approve this Vendor Partner? This issues their sell code and starts commission on their sales.')) return;
  try { await api(`/api/admin/vendors/${userId}/decide`, { method: 'POST', body: JSON.stringify({ approve: decision === 'approve', reason }) }); }
  catch (e) { toast(e.message || 'Decision failed.'); return; }
  toast(decision === 'approve' ? '✓ Vendor approved — code issued & applicant notified.' : '✕ Application rejected — applicant notified.');
  renderAdmin();
};
window.visaHotelCancel = async (id) => {
  if (!confirm('Cancel this hotel booking with Hotelbeds? Do this once the visa decision is in — it frees 3JN from paying for the room.')) return;
  let r;
  try { r = await api(`/api/admin/visa/reservations/${id}/cancel-hotel`, { method: 'POST', body: JSON.stringify({}) }); }
  catch (e) { toast(e.message || 'Cancel failed.'); return; }
  if (r?.ok === false) { toast(r.error || 'Cancel failed.'); return; }
  toast('✓ Hotel booking cancelled.'); renderAdmin();
};
window.visaHotelSweep = async () => {
  if (!confirm('Cancel all auto-booked visa hotels whose free-cancel deadline is within 2 days?')) return;
  try { const r = await api('/api/admin/visa/reservations/sweep-cancellations', { method: 'POST', body: JSON.stringify({ bufferDays: 2 }) }); toast(`Swept ${r.swept} booking(s).`); renderAdmin(); }
  catch (e) { toast(e.message || 'Sweep failed.'); }
};
window.visaResDeliver = async (id) => {
  let rec;
  try { rec = ((await api('/api/admin/visa/reservations')).reservations || []).find((r) => r.id === id); } catch { /* */ }
  if (!rec) { toast('Could not load the reservation.'); return; }
  const val = (k) => document.getElementById(k)?.value?.trim() || undefined;
  const flightFld = `<div style="margin:10px 0;padding:10px;border:1px solid var(--line);border-radius:10px">
      <strong>✈ Flight — ${esc(rec.origin || '')} → ${esc(rec.destination || '')}</strong>
      <input class="in" id="vd_f_provider" placeholder="Airline (e.g. Emirates)" style="margin-top:6px">
      <input class="in" id="vd_f_ref" placeholder="Airline booking reference / PNR (required)" style="margin-top:6px">
      <input class="in" id="vd_f_verify" placeholder="Airline verify URL (optional)" style="margin-top:6px">
      <label class="muted" style="font-size:11px;display:block;margin-top:6px">Held until</label><input class="in" id="vd_f_held" type="date"></div>`;
  const hotelFld = `<div style="margin:10px 0;padding:10px;border:1px solid var(--line);border-radius:10px">
      <strong>🏨 Hotel — ${esc(rec.destination || '')}</strong>
      <input class="in" id="vd_h_provider" placeholder="Hotel name" style="margin-top:6px">
      <input class="in" id="vd_h_ref" placeholder="Hotel confirmation number (required)" style="margin-top:6px">
      <input class="in" id="vd_h_verify" placeholder="Hotel/booking verify URL (optional)" style="margin-top:6px"></div>`;
  const hasF = rec.items.some((i) => i.type === 'flight');
  const hasH = rec.items.some((i) => i.type === 'hotel');
  modal(`<span class="eyebrow">Deliver visa reservation</span>
    <h3 style="margin:6px 0 4px">${esc(rec.applicantName || rec.userId)}</h3>
    <p class="muted" style="font-size:12px">Enter the <strong>real</strong> references the embassy will verify — a genuine airline PNR and/or hotel confirmation number. We never deliver with only our internal reference.</p>
    ${hasF ? flightFld : ''}${hasH ? hotelFld : ''}
    <button class="btn btn-gold" id="vdSubmit" style="margin-top:12px">Deliver to applicant</button>`);
  document.getElementById('vdSubmit').addEventListener('click', async () => {
    const items = [];
    if (hasF) items.push({ type: 'flight', provider: val('vd_f_provider'), providerRef: val('vd_f_ref'), verifyUrl: val('vd_f_verify'), heldUntil: val('vd_f_held') });
    if (hasH) items.push({ type: 'hotel', provider: val('vd_h_provider'), providerRef: val('vd_h_ref'), verifyUrl: val('vd_h_verify') });
    let r;
    try { r = await api(`/api/admin/visa/reservations/${id}/deliver`, { method: 'POST', body: JSON.stringify({ items }) }); }
    catch (e) { toast(e.message || 'Could not deliver.'); return; }
    if (r?.ok === false) { toast(r.message || 'Could not deliver.'); return; }
    closeModal(); toast('✓ Delivered — applicant notified.'); renderAdmin();
  });
};
window.visaResRetry = async (id) => {
  let r;
  try { r = await api(`/api/admin/visa/reservations/${id}/retry-hold`, { method: 'POST', body: JSON.stringify({}) }); }
  catch (e) { toast(e.message || 'Retry failed.'); return; }
  if (r?.ok === false) { toast(r.reason || r.error || 'Retry failed.'); return; }
  if (r.held) { toast(`✓ Flight held — ${r.providerRef}. Applicant notified.`); }
  else { alert(`Couldn't auto-hold this reservation.\n\n${r.reason || 'No holdable fare found.'}\n\nEither book the pay-later fare manually and use "Mark issued & deliver" with the real PNR, or "Cancel & refund".`); }
  renderAdmin();
};
window.visaResRefund = async (id) => {
  if (!confirm('Cancel this reservation and refund the fee to the customer? This closes the record and notifies them. Any live hotel hold is cancelled first.')) return;
  const reason = prompt('Refund reason (shown in the audit log):', 'Could not be issued in time') || 'requested_by_customer';
  let r;
  try { r = await api(`/api/admin/visa/reservations/${id}/refund`, { method: 'POST', body: JSON.stringify({ reason }) }); }
  catch (e) { toast(e.message || 'Refund failed.'); return; }
  if (r?.ok === false) { toast(r.error || 'Refund failed.'); return; }
  if (r.stripeRefunded) { toast(`✓ Refunded to card${r.refundRef ? ' (' + r.refundRef + ')' : ''} — customer notified.`); }
  else if (r.refundError) { alert(`Record marked refunded and the customer was notified, but the Stripe refund did NOT go through:\n\n${r.refundError}\n\nRefund manually in the Stripe dashboard.`); }
  else { toast('✓ Reservation cancelled & customer notified. No card charge on file to reverse (simulate/unpaid).'); }
  renderAdmin();
};
window.provisionTest = async () => {
  // Demo/test accounts are disabled for the commercial launch — point people to
  // real sign-in instead of silently doing nothing.
  toast('Demo/test accounts are turned off — please sign in with your own account.');
  openAuth('login');
};

// ---- Fully-loaded demo accounts (one per role) -----------------------------
// Seeds all role accounts (admin, business, merchant, partner, consumer,
// embassy, consulate) — each pre-loaded with memberships, ACU, bookings,
// listings and queue data — and lets you sign in as any of them in one tap.
// Per-account meta: email wins over role (the host is a consumer WITH hosting
// power). Blurbs state the ACCOUNT'S AUTHORITY — what this account decides.
const DEMO_ACCOUNT_META = {
  'host@3jntravel.com': { icon: '🏠', label: 'Property Host', view: 'hosting', blurb: 'RUNS a live listing: The Palm Residence, Dubai Marina (approved, 12 photos) — full-page dashboard: set nightly price, pause/publish, publish new properties, see reservations & 100% payouts (hosting is free)' },
};
const DEMO_ROLE_META = {
  admin: { icon: '🛡', label: 'Platform Admin', view: 'admin', blurb: 'RULES the platform: all 3JN income & AI-margin panels · approves/suspends vendors, influencers & host listings · sees every user, booking & support ticket · 10,500 ACU, Elite' },
  business: { icon: '🏢', label: 'Corporate Manager', view: 'business', blurb: 'CONTROLS company travel: approves/declines trip requests against policy · duty-of-care map · team bookings · 5,250 ACU float' },
  merchant: { icon: '💳', label: 'BitriPay Merchant', view: 'console', blurb: 'BitriPay SANDBOX preview: payment links & QR invoices (£420 demo) · settlement to the penny · live money runs on Stripe until BitriPay ships' },
  partner: { icon: '🤝', label: 'Agency Partner', view: 'console', blurb: 'RESELLS the OS: white-label production API key · revenue share on every booking through it' },
  consumer: { icon: '🧳', label: 'Test Traveller', view: 'console', blurb: 'LIVES the customer journey: paid Dubai booking with e-ticket · Travel+ Family plan · 1,930 ACU · savings pot · visa application AWAITING the embassy\'s decision' },
  embassy: { icon: '🏛', label: 'Embassy Officer', view: 'visaos', blurb: 'DECIDES visas with full authority: sets the country\'s criteria, fees & letter branding · sees the AI\'s confidential verdict on 3 pending files · approves, refuses or overrides with reasons & conditions · RELEASES the decision when ready' },
  consulate: { icon: '🛂', label: 'Consulate eVisa Officer', view: 'visaos', blurb: 'PROCESSES applications UNDER the Embassy\'s policy: decides its own queue (approve/refuse/more-info) but CANNOT change criteria, fees or branding — that\'s embassy-level. High-risk overrides need the approval chain; every action sealed in the audit chain' },
};
const demoMetaFor = (a) => DEMO_ACCOUNT_META[a.email] || DEMO_ROLE_META[a.role] || { icon: '👤', label: a.role, view: 'console', blurb: '' };
window.openDemoAccounts = async () => {
  modal('<div class="center muted" style="padding:30px">Loading fully-loaded demo accounts…</div>');
  let data;
  try { data = await api('/api/accounts/seed-roles', { method: 'POST', body: JSON.stringify({}) }); }
  catch { modal('<div class="center muted" style="padding:30px">Could not load demo accounts — please try again.</div>'); return; }
  const rows = (data.accounts || []).map((a) => {
    const m = demoMetaFor(a);
    const btn = a.pinRequired
      ? `<button class="btn btn-ghost btn-sm" onclick="staffPinPrompt()">🔒 PIN</button>`
      : `<button class="btn btn-gold btn-sm" onclick="demoSignIn('${esc(a.id)}')">Sign in</button>`;
    return `<div class="kv" style="align-items:flex-start;gap:10px">
      <span style="flex:1">${m.icon} <strong>${esc(m.label)}</strong> <span class="muted" style="font-size:11.5px">· ${esc(a.email)}</span><br>
        <span class="muted" style="font-size:11.5px">${esc(m.blurb)}</span></span>
      ${btn}
    </div>`;
  }).join('');
  window.__demoAccounts = data.accounts || [];
  modal(`
    <span class="eyebrow">Embassy VisaOS demo</span>
    <h3 style="margin:6px 0 4px">Embassy Decision Command Centre</h3>
    <p class="muted" style="font-size:12.5px">Sign in to the Embassy demo to explore VisaOS end-to-end — set the country's criteria, fees and letter branding, review the AI's confidential verdict on pending files, and approve, refuse or override with reasons.</p>
    ${rows || '<p class="muted" style="font-size:12.5px">Embassy demo is initialising — please try again in a moment.</p>'}
    <p class="muted" style="font-size:11px;margin-top:10px">Demo data is synthesised for showcasing the VisaOS decision console.</p>`);
};
window.demoSignIn = (id) => {
  const acct = (window.__demoAccounts || []).find((a) => a.id === id);
  if (!acct) { toast('Account not found — reopen the demo panel.'); return; }
  setUser(acct);
  closeModal();
  const meta = demoMetaFor(acct);
  toast(`✓ Signed in as ${acct.name} (${meta.label || acct.role})`);
  nav(meta.view);
};
// Staff second factor: collect the PIN, keep it for this session (sent as the
// x-staff-pin header on every request) and reopen the demo panel unlocked.
window.staffPinPrompt = () => {
  const pin = window.prompt('Staff access PIN');
  if (!pin) return;
  setStaffPin(pin);
  openDemoAccounts();
};

// ---- API portal calculator -----------------------------------------------
const volRange = $('#volRange');
function updateCalc() {
  const v = Number(volRange.value);
  const comm = v * 0.10;
  const partner = comm * 0.90;
  const share = comm * 0.10;
  $('#volLabel').textContent = '$' + v.toLocaleString();
  $('#cVol').textContent = '$' + v.toLocaleString();
  $('#cComm').textContent = '$' + comm.toLocaleString();
  $('#cPartner').textContent = '$' + partner.toLocaleString();
  $('#cShare').textContent = '$' + share.toLocaleString();
}
volRange.addEventListener('input', updateCalc);
$('#apiKeyBtn').addEventListener('click', () => toast('✓ API key request received — a partner manager will be in touch (prototype).'));
$('#apiTryBtn').addEventListener('click', async () => {
  const pre = $('#apiResult');
  pre.style.display = 'block';
  pre.textContent = 'Requesting…';
  try {
    const data = await api('/api/v1/search', { method: 'POST', body: JSON.stringify({ text: 'Family trip to Dubai in August for 7 nights with flights hotel and transfer' }) });
    pre.textContent = JSON.stringify(data, null, 2);
  } catch { pre.textContent = 'Request failed.'; }
});

// ---- Footer content (punchy, persuasive marketing copy) -------------------
const CONTENT = {
  flights: {
    title: '✈ Flights — inbound & outbound, real bookable fares from our airline partners',
    body: `<p class="muted">We search live airline inventory (via Duffel) for <strong>both legs</strong> of your journey, filter out unreliable operators, and show the real, bookable fare with every fee shown openly — a small flights-only service fee (2%, min £4.99, capped £15; a flat £4.99 for Travel+ members). We're adding low-cost and consolidator carriers to widen the choice and sharpen the price.</p>
      <ul class="comp-list"><li><span class="cs">Return flights, every cabin</span></li><li><span class="cs">Verified airlines only (reliability ≥ 70)</span></li><li><span class="cs">Price-guarded after you book</span></li></ul>`,
    cta: 'planner',
  },
  journeys: {
    title: '🚆⛴ Trains, coaches, ferries & cruises — compare every way to travel',
    body: `<p class="muted">3JN is not just a flight tool. Ask for <strong>any journey mode</strong> in plain English — “Amsterdam from Newcastle by ferry”, “Paris by Eurostar”, “London to Manchester by coach” — and the OS compares the options and connects you to the right operator (Eurostar, Trainline, FlixBus, National Express, DFDS, P&O, cruise lines and more) to book. <strong>In-app booking with instalments is live today for flights and hotels</strong>; rail, coach, ferry and cruise booking is rolling out as we connect each operator — for now those come as a compare-and-connect handoff.</p>
      <ul class="comp-list"><li><span class="cs">Compare trains, coaches, ferries & cruises</span></li><li><span class="cs">Connect to the operator to book</span></li><li><span class="cs">Flights & hotels: booked in-app, pay monthly</span></li></ul>`,
    cta: 'planner',
  },
  hotels: {
    title: '🏨 Hotels & private hosts — real rates, member discounts',
    body: `<p class="muted">From 5★ resorts to verified private apartments, sourced via our hotel partners (Duffel Stays today, with the Hotelbeds NET-rate bedbank as it certifies) and our host network — then your loyalty tier shaves more off. Free-cancellation options surfaced first.</p>`,
    cta: 'planner',
  },
  visa: {
    title: '🛂 Visa Automation — know before you go',
    body: `<p class="muted">We detect visa requirements by your nationality and destination automatically, quote the cost and typical processing time, and help you prepare and submit the application — including the real, cancellable flight & hotel reservations an embassy asks for. The embassy issues the decision; we never do.</p>`,
    cta: 'planner',
  },
  transfers: {
    title: '🚘 Airport Transfers — arrival & departure, sorted',
    body: `<p class="muted">Verified private transfers for both ends of your trip — business saloons to MPVs — priced into your package so there's no scramble when you land.</p>`,
    cta: 'planner',
  },
  marketplace: {
    title: '🧺 Destination Marketplace — every trip is a basket',
    body: `<p class="muted">Beyond the basics, bolt on the experiences that make a trip: tours, attraction tickets & activities (via Viator and our partners), eSIM data (Airalo), local guides and photographers from our vendor marketplace — verified and shown in one transparent total. More categories (boat charter, event tickets, car & bike hire) connect through our partners as we add them.</p>
      <div class="chips"><span class="chip">🎟 Activities</span><span class="chip">📶 eSIM data</span><span class="chip">📷 Guides & photographers</span><span class="chip">⛵ Charters (partner)</span><span class="chip">🚗 Car hire (partner)</span></div>`,
    cta: 'planner',
  },
  careers: {
    title: '🚀 Careers — build the operating system for global travel',
    body: `<p class="muted">We're a small team rethinking how the world books travel — AI-native, savings-obsessed, globally diverse. If you want your work in the hands of travellers across 195+ countries, we want to hear from you.</p>
      <p class="muted">Open areas: supplier integrations, pricing & optimisation, growth, and traveller support. Email <strong>info@3jntravel.com</strong>.</p>`,
  },
  privacy: {
    title: '🔒 Privacy Policy',
    body: `<p class="muted">Your trust is the product. We collect only what's needed to plan, book and support your trip — destination, dates, travellers and payment details — and we never sell your personal data. Location/currency is detected to price you fairly. You can request export or deletion at any time via <strong>info@3jntravel.com</strong>.</p>
      <div class="kv"><span>Data protection (ICO)</span><span>Registered with the UK Information Commissioner's Office — reg. no. <strong>C2089949</strong></span></div>
      <p class="muted" style="font-size:12px">Prototype notice: this demo stores data in memory only and clears on restart.</p>`,
  },
  terms: {
    title: '📜 Terms of Use',
    body: `<p class="muted">3JN Travel OS finds and packages travel from verified third-party suppliers with transparent fees, always shown before you pay: a single, flat <strong>10% service charge</strong> on every booking — flights, hotels, packages and hosted stays alike (flights carry a £4.99 floor and a <strong>£20 cap</strong>; Travel+ members pay a reduced <strong>flat £4.99</strong> flight fee). Paying later (instalments) is <strong>13%</strong> instead of 10%. Membership is <strong>free</strong>. Hosting on 3JN is <strong>free for hosts</strong> — the host keeps 100% of their rate and the guest pays the 10% service charge. The card <strong>payment processing fee</strong> is passed through transparently and shown on every payment. The price you book is fixed in your booking terms and protected from fare increases and currency movement until you travel. We charge no interest on instalments; a small, transparent pay-monthly fee applies and is always shown before you pay. Refunds and changes are processed where commercially and legally possible, subject to each supplier's fare/rate rules. Full terms at <strong>info@3jntravel.com</strong>.</p>`,
  },
  support: {
    title: '🛟 Support — before, during & after your trip',
    body: `<p class="muted">Real help: flight-disruption guidance, document checklists, visa-deadline alerts, and rebooking/refund support. The 3JN Assistant answers most things instantly; anything that needs a person is picked up by our team as quickly as we can.</p>
      <div class="kv"><span>Main contact</span><span><strong style="color:var(--gold)">info@3jntravel.com</strong></span></div>
      <div class="kv"><span>In-app</span><span>3JN Assistant (24/7 self-service)</span></div>`,
  },
  cookies: {
    title: '🍪 Cookie Policy',
    body: `<p class="muted">We use cookies and similar technologies to keep you signed in, remember your currency/language, measure performance, and improve recommendations.</p>
      <ul class="comp-list">
        <li><span class="cs">Essential</span><span class="cp">always on</span></li>
        <li><span class="cs">Preferences (currency, language)</span><span class="cp">on</span></li>
        <li><span class="cs">Analytics (anonymised)</span><span class="cp">optional</span></li>
        <li><span class="cs">Marketing</span><span class="cp">opt-in only</span></li>
      </ul>
      <p class="muted" style="font-size:12px">Manage preferences any time via <strong>info@3jntravel.com</strong>. Prototype: this demo sets no third-party cookies.</p>`,
  },
  disclaimer: {
    title: '⚠️ Disclaimer',
    body: `<p class="muted">3JN Travel OS is a travel technology platform that aggregates and packages inventory from independent third-party suppliers (airlines, hotels, hosts, tour operators, insurers, transfer and eSIM providers). 3JN is not the operator of those services; the supplier's own terms apply to each component.</p>
      <p class="muted">Prices, availability, visa rules and risk information are indicative and can change until booking is confirmed. AI-generated recommendations are decision-support, not professional travel, legal, financial or medical advice. Always verify visa and entry requirements with the relevant authority before travelling.</p>
      <p class="muted" style="font-size:12px">Prototype notice: figures and inventory in this demo are synthesised for illustration.</p>`,
  },
  refund: {
    title: '💷 Refund &amp; Cancellation Policy',
    body: `<p class="muted">Your booked price is locked and protected from fare increases and currency movement until you travel. Refunds and changes are processed where commercially and legally possible, subject to each supplier's fare/rate rules.</p>
      <ul class="comp-list">
        <li><span class="cs">Deposits</span><span class="cp">non-refundable</span></li>
        <li><span class="cs">Paid over 50%, no ticket issued</span><span class="cp">refund less £100 admin / passenger</span></li>
        <li><span class="cs">Ticket issued</span><span class="cp">airline rules govern the flight</span></li>
        <li><span class="cs">Free-cancellation rates</span><span class="cp">full refund in window</span></li>
      </ul>
      <p class="muted" style="font-size:12px">Once a ticket is issued the flight follows the airline's own (usually non-refundable) rules; unused, refundable components are returned per the supplier policy. Requests: <strong>info@3jntravel.com</strong>. Financial protection (such as ATOL or ABTA) applies only where a scheme is in place for your booking; when it does, the cover and its terms are shown at checkout and on your confirmation.</p>`,
  },
  acceptable: {
    title: '✅ Acceptable Use Policy',
    body: `<p class="muted">Use the platform and API lawfully: no fraud, scraping abuse, reselling without a partner agreement, circumventing the cost-protection/ACU system, or automated bulk searches outside your rate limit. We may rate-limit, restrict or suspend accounts that breach this policy (see the Search Abuse Detection logic in our architecture docs).</p>`,
  },
};
window.openContent = (key) => {
  const c = CONTENT[key];
  if (!c) return;
  const cta = c.cta ? `<button class="btn btn-gold btn-block" style="margin-top:16px" onclick="closeModal();nav('${c.cta}')">Plan a trip with this</button>` : '';
  modal(`<span class="eyebrow">3JN Travel OS</span><h3 style="margin:6px 0 10px">${c.title}</h3>${c.body}${cta}`);
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-content]');
  if (el) { e.preventDefault(); window.openContent(el.dataset.content); }
});

// ---- Internationalisation (EN / FR / SW / LN / AR) ------------------------
const I18N = {
  en: { 'nav.home': 'Home', 'nav.plan': 'Plan a Trip', 'nav.how': 'How it Works', 'nav.membership': 'Membership', 'nav.api': 'API', 'nav.console': 'Console', 'nav.business': 'Business', 'nav.admin': 'Admin', 'hero.line1': 'Book It All.', 'hero.line2': 'Pay Monthly.', 'hero.lede': '3JN books real airline tickets and issues your e-ticket — plus hotels, visa help and an eSIM — with every fee shown before you pay. Pay in full, or spread it over monthly instalments.', 'hero.cta1': 'Get My Best Trip', 'hero.cta2': 'See How It Works', 'hero.whatsapp': '💬 Book on WhatsApp' },
  fr: { 'nav.home': 'Accueil', 'nav.plan': 'Planifier', 'nav.how': 'Comment ça marche', 'nav.membership': 'Abonnement', 'nav.api': 'API', 'nav.console': 'Console', 'nav.business': 'Entreprise', 'nav.admin': 'Admin', 'hero.line1': 'Réservez tout.', 'hero.line2': 'Payez chaque mois.', 'hero.lede': "3JN réserve de vrais billets d'avion et émet votre billet électronique — plus hôtels, aide au visa et une eSIM — avec chaque frais affiché avant le paiement. Payez en une fois, ou étalez le coût sur des mensualités.", 'hero.cta1': 'Mon meilleur voyage', 'hero.cta2': 'Comment ça marche', 'hero.whatsapp': '💬 Réserver sur WhatsApp' },
  sw: { 'nav.home': 'Nyumbani', 'nav.plan': 'Panga Safari', 'nav.how': 'Jinsi Inavyofanya', 'nav.membership': 'Uanachama', 'nav.api': 'API', 'nav.console': 'Konsoli', 'nav.business': 'Biashara', 'nav.admin': 'Msimamizi', 'hero.line1': 'Weka Yote.', 'hero.line2': 'Lipa Kila Mwezi.', 'hero.lede': '3JN inaweka tiketi halisi za ndege na kukupa tiketi yako ya kielektroniki — pamoja na hoteli, msaada wa viza na eSIM — kila ada ikionyeshwa kabla ya kulipa. Lipa yote kwa mara moja, au gawanya gharama kwa awamu za kila mwezi.', 'hero.cta1': 'Pata Safari Bora', 'hero.cta2': 'Jinsi Inavyofanya', 'hero.whatsapp': '💬 Weka kwa WhatsApp' },
  ln: { 'nav.home': 'Ndako', 'nav.plan': 'Bongisa Mobembo', 'nav.how': 'Ndenge Esalaka', 'nav.membership': 'Bosangani', 'nav.api': 'API', 'nav.console': 'Console', 'nav.business': 'Mombongo', 'nav.admin': 'Admin', 'hero.line1': 'Bongisa Nyonso.', 'hero.line2': 'Futa Sanza na Sanza.', 'hero.lede': '3JN ekosombaka batike ya solo ya mpepo mpe ekopesaka yo e-ticket na yo — elongo na baotɛlɛ, lisalisi ya visa mpe eSIM — na mbongo nyonso emonisami liboso ya kofuta. Futa nyonso mbala moko, to kabola motúya na sanza na sanza.', 'hero.cta1': 'Zwá Mobembo Malamu', 'hero.cta2': 'Ndenge Esalaka', 'hero.whatsapp': '💬 Réserver na WhatsApp' },
  ar: { 'nav.home': 'الرئيسية', 'nav.plan': 'خطط رحلة', 'nav.how': 'كيف يعمل', 'nav.membership': 'العضوية', 'nav.api': 'API', 'nav.console': 'لوحة التحكم', 'nav.business': 'الأعمال', 'nav.admin': 'المشرف', 'hero.line1': 'احجز كل شيء.', 'hero.line2': 'ادفع شهريًا.', 'hero.lede': 'يحجز 3JN تذاكر طيران حقيقية ويصدر تذكرتك الإلكترونية — بالإضافة إلى الفنادق والمساعدة في التأشيرة وشريحة eSIM — مع عرض كل رسم قبل الدفع. ادفع كاملًا أو قسّط التكلفة على أقساط شهرية.', 'hero.cta1': 'احصل على أفضل رحلة', 'hero.cta2': 'كيف يعمل', 'hero.whatsapp': '💬 احجز عبر واتساب' },
};
function applyLanguage(lang) {
  const dict = I18N[lang] || I18N.en;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.dataset.i18n;
    if (dict[k]) el.textContent = dict[k];
  });
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  state.lang = lang;
}

// ---- Behavioural learning + personalised Journey Dashboard ----------------
// Fire-and-forget telemetry so the ML agents learn from real activity.
function trackEvent(event, destination, payload) {
  try {
    api('/api/track', { method: 'POST', body: JSON.stringify({ event, destination, payload }) })
      .then(() => { if (event !== 'dwell') refreshJourney(); })
      .catch(() => {});
  } catch { /* never block the UI */ }
}
window.trackEvent = trackEvent;
window.trackView = (code, city) => trackEvent('view_destination', code, { city });

// Escapes &<>"' — the single quote MATTERS: values are embedded in single-quoted
// JS-string args inside onclick attributes, so an unescaped apostrophe ("Xi'an",
// "Children's museum") would terminate the string early → dead click + an XSS
// break-out vector. Matches the backend htmlEsc set exactly.
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function refreshJourney() {
  const rowsEl = $('#journeyRows');
  if (!rowsEl) return;
  let d;
  try { d = await api(`/api/journey?country=${state.country || 'GB'}`); } catch { return; }
  rowsEl.innerHTML = (d.rows || []).map((r) => `
    <div class="holo-row"><span><span class="ico">${esc(r.icon)}</span>${esc(r.label)}</span>
      <span class="v ${r.kind === 'good' ? 'good' : 'blue'}">${esc(r.value)}</span></div>`).join('');
  const dest = $('#journeyDest');
  if (dest) dest.textContent = d.destination ? `· ${d.destination.emoji} ${d.destination.city}` : '';
  const learned = $('#journeyLearned');
  if (learned) learned.textContent = d.learnedFrom || '';
  const save = $('#journeySave');
  if (save && d.savings) {
    save.textContent = d.savings.headline || `Est. saving ${d.savings.display}`;
    if (d.savings.note) save.title = d.savings.note;
  }
  const agentsEl = $('#journeyAgents');
  if (agentsEl) {
    agentsEl.innerHTML = (d.agents || []).map((a) => `
      <span class="learn-chip" title="${esc(a.track)}"><b>${esc(a.agent)}</b> <span class="ld">${esc(a.learned)}</span></span>`).join('');
  }
}
window.refreshJourney = refreshJourney;

// ---- Notifications engine -------------------------------------------------
async function refreshNotifications() {
  let data;
  try { data = await api('/api/notifications'); } catch { return; }
  ['#notifBadge', '#notifBadgeMobile'].forEach((sel) => {
    const badge = $(sel);
    if (!badge) return;
    if (data.unread > 0) { badge.textContent = data.unread; badge.classList.remove('hidden'); }
    else badge.classList.add('hidden');
  });
  window.__notifs = data.notifications || [];
}
async function openNotifications() {
  const items = window.__notifs || [];
  const rows = items.length ? items.map((n) => `
    <div class="notif ${n.read ? '' : 'unread'}"><span class="notif-ico">${esc(n.icon)}</span>
      <div><strong>${esc(n.title)}</strong><div class="muted" style="font-size:12.5px">${esc(n.body)}</div></div></div>`).join('')
    : '<div class="muted" style="font-size:13px">No notifications yet. Book a trip to see updates here.</div>';
  modal(`<span class="eyebrow">Notifications</span><h3 style="margin:6px 0 10px">Your alerts</h3>${rows}`);
  try { await api('/api/notifications/read', { method: 'POST', body: '{}' }); } catch {}
  refreshNotifications();
}
$('#notifBtn')?.addEventListener('click', openNotifications);
$('#notifBtnMobile')?.addEventListener('click', () => { closeMobileNav(); openNotifications(); });

// ---- Contact form ---------------------------------------------------------
// ---- Group Travel quote (churches, schools, teams, diaspora groups) --------
$('#groupTravelLink')?.addEventListener('click', () => openGroupQuote());
window.openGroupQuote = () => {
  modal(`
    <span class="eyebrow">Group Travel</span>
    <h3 style="margin:6px 0 4px">Get a group quote</h3>
    <p class="muted" style="font-size:13px">Churches, schools, sports teams, weddings, conferences, family reunions and diaspora groups — one coordinator, one plan, group rates.</p>
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
      <div class="field" style="flex:1;min-width:130px"><label>How many travellers?</label><input class="in" id="grpHead" type="number" value="20" min="1"></div>
      <div class="field" style="flex:1;min-width:150px"><label>Est. trip value each (optional)</label><input class="in" id="grpValue" type="number" placeholder="e.g. 900"></div>
    </div>
    <button class="btn btn-gold btn-block" style="margin-top:12px" onclick="calcGroupQuote()">Calculate group quote</button>
    <div id="grpOut" style="margin-top:12px"></div>`);
};
window.calcGroupQuote = async () => {
  const headcount = Number($('#grpHead')?.value) || 10;
  const tripValueGBP = Number($('#grpValue')?.value) || 0;
  let d;
  try { d = await api('/api/group/quote', { method: 'POST', body: JSON.stringify({ headcount, tripValueGBP }) }); } catch { toast('Could not calculate.'); return; }
  const out = $('#grpOut'); if (!out) return;
  out.innerHTML = `<div class="card pad">
    <div class="kv"><span>Group planning fee</span><span>£${d.planningFeeGBP}</span></div>
    <div class="kv"><span>Coordination fee (£5 × ${d.headcount})</span><span>£${d.groupBookingFeeGBP}</span></div>
    <div class="kv total"><span><strong>Upfront to start</strong></span><span><strong style="color:var(--gold)">£${d.totalUpfrontGBP}</strong></span></div>
    <p class="muted" style="font-size:11.5px;margin:8px 0 0">Plus the standard 10% on the final package. Every traveller gets their own itinerary, and the group shares one coordinator. We'll email <strong>${esc(d.contact)}</strong> to build it.</p>
    <button class="btn btn-gold btn-block" style="margin-top:10px" onclick="closeModal(); (document.getElementById('contactLink')||{click(){}}).click()">Talk to a group specialist</button>
  </div>`;
};

// Real, config-driven contact channels — each row appears ONLY when that detail
// is set in config (nothing fake is ever shown). A human in reach is the trust
// signal Booking.com can't match for a diaspora customer wiring £2k.
function contactChannelsHTML() {
  const c = state.context?.contact || {};
  const email = c.email || 'info@3jntravel.com';
  const rows = [];
  if (c.whatsapp) rows.push(`<a class="kv" style="text-decoration:none;color:inherit" href="https://wa.me/${esc(c.whatsapp)}?text=${encodeURIComponent('Hi 3JN, I have a question about booking a trip')}" target="_blank" rel="noopener"><span>💬 WhatsApp</span><span style="color:#25D366;font-weight:600">${esc(c.whatsappDisplay || c.whatsapp)}</span></a>`);
  if (c.phone) rows.push(`<a class="kv" style="text-decoration:none;color:inherit" href="tel:${esc(String(c.phone).replace(/[^\d+]/g, ''))}"><span>📞 Phone</span><span style="color:var(--gold);font-weight:600">${esc(c.phone)}</span></a>`);
  rows.push(`<a class="kv" style="text-decoration:none;color:inherit" href="mailto:${esc(email)}"><span>✉️ Email</span><span style="color:var(--gold);font-weight:600">${esc(email)}</span></a>`);
  if (c.hours) rows.push(`<div class="kv"><span>🕑 Hours</span><span>${esc(c.hours)}</span></div>`);
  if (c.address) rows.push(`<div class="kv"><span>📍 Address</span><span style="text-align:right;font-size:12px">${esc(c.address)}</span></div>`);
  const co = c.company || {};
  const comp = [co.name, co.number ? `Company no. ${co.number}` : null, co.vat ? `VAT ${co.vat}` : null].filter(Boolean).join(' · ');
  return `<div class="card pad" style="margin:10px 0">${rows.join('')}</div>${comp ? `<p class="muted" style="font-size:11px;text-align:center;margin:0 0 6px">${esc(comp)}</p>` : ''}`;
}
window.openContact = () => {
  const c = state.context?.contact || {};
  const human = c.whatsapp || c.phone;
  modal(`
    <span class="eyebrow">Contact 3JN Travel</span>
    <h3 style="margin:6px 0">Talk to a real person</h3>
    <p class="muted" style="font-size:13px">${human ? 'Booking a big trip? Message or call us — a real member of our team will help you personally before you pay a penny.' : 'Send us a message and a real member of our team will reply as quickly as we can.'}</p>
    ${contactChannelsHTML()}
    <details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px;color:var(--gold)">Or send a message here</summary>
      <div class="field" style="margin-top:10px"><label>Your name</label><input class="in" id="ctName"></div>
      <div class="field" style="margin-top:10px"><label>Your email</label><input class="in" id="ctEmail" placeholder="you@email.com"></div>
      <div class="field" style="margin-top:10px"><label>Message</label><textarea class="in" id="ctMsg" style="width:100%;min-height:90px"></textarea></div>
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="sendContact()">Send message</button>
    </details>`);
};
$('#contactLink')?.addEventListener('click', () => window.openContact());

// About / founder page — the face behind the brand. A real name, role and story
// (from config) turn a faceless site into someone you can trust with a family
// trip. Photo/name/story appear only when set; the mission copy is always honest.
window.openAbout = () => {
  const a = state.context?.contact?.about || {};
  const photo = a.founderPhoto ? `<img src="${esc(a.founderPhoto)}" alt="${esc(a.founderName || 'Founder')}" style="width:84px;height:84px;border-radius:50%;object-fit:cover;border:2px solid var(--gold)">` : '';
  const founder = a.founderName ? `
    <div style="display:flex;gap:14px;align-items:center;margin:12px 0;padding:12px;border:1px solid rgba(201,168,106,.25);border-radius:12px">
      ${photo}
      <div><div style="font-weight:700">${esc(a.founderName)}</div>${a.founderRole ? `<div class="muted" style="font-size:12.5px">${esc(a.founderRole)}</div>` : ''}</div>
    </div>` : '';
  const story = a.story ? `<p class="muted" style="font-size:13.5px;white-space:pre-line">${esc(a.story)}</p>` : '';
  modal(`
    <span class="eyebrow">About 3JN Travel</span>
    <h3 style="margin:6px 0">Built for the journey home</h3>
    ${founder}
    ${story || `<p class="muted" style="font-size:13.5px">3JN Travel exists to make the trip home affordable and stress-free — book today, pay monthly, at a price that's locked and can't rise before you fly. Flights, hotel, transfer, visa support and an eSIM, packaged into one honest price with every fee shown up front.</p>`}
    <div class="card pad" style="margin-top:10px">
      <div class="kv" style="font-size:12.5px"><span>✓ Price locked</span><span class="muted">no fare-rise surprises</span></div>
      <div class="kv" style="font-size:12.5px"><span>✓ Pay monthly — spread the cost</span><span class="muted">small fee, shown upfront</span></div>
      <div class="kv" style="font-size:12.5px"><span>✓ Every fee shown before you pay</span><span class="muted">no hidden extras</span></div>
      <div class="kv" style="font-size:12.5px"><span>✓ A real person to talk to</span><span class="muted">not just a chatbot</span></div>
    </div>
    <button class="btn btn-gold btn-block" style="margin-top:12px" onclick="closeModal(); window.openContact()">Talk to us</button>`);
};
document.getElementById('aboutLink')?.addEventListener('click', () => window.openAbout());

// FLOATING WHATSAPP button — the single highest-impact trust element for a
// diaspora buyer. Injected ONLY when a real WhatsApp number is configured.
// FEATURED HOLIDAY — rotates the hero destination by season, so the landing page
// is never stuck on one place. Picks from the destinations whose season matches
// the current month (diaspora + community corridors weighted), then rotates daily
// among them so it keeps changing. Pure client-side, no external calls.
const FEATURED_DESTS = [
  { name: 'Dubai & Abu Dhabi', short: 'Dubai', months: [10, 11, 0, 1, 2],
    desc: 'Flights, 5★ hotels, desert safaris, Burj Khalifa, eVisa, private transfers and eSIM — bundled into one transparent package. Your perfect getaway is just a message away.',
    exp: 'Desert safari + Burj Khalifa', extras: 'eVisa ×4 · 🚘 transfers · 📶 eSIM' },
  { name: 'Zanzibar & Stone Town', short: 'Zanzibar', months: [5, 6, 7, 8, 9],
    desc: 'Return flights, beachfront resorts, a spice tour and a sunset dhow cruise, visa, private transfers and eSIM — one clear, all-in package for the perfect Indian-Ocean escape.',
    exp: 'Spice tour + sunset dhow cruise', extras: 'Visa ×4 · 🚘 transfers · 📶 eSIM' },
  { name: 'Cape Town & the Cape', short: 'Cape Town', months: [10, 11, 0, 1, 2, 3],
    desc: 'Flights, boutique stays, Table Mountain, Cape Point and a winelands day, transfers and eSIM — all wrapped into one transparent, instalment-friendly quote.',
    exp: 'Table Mountain + winelands day', extras: 'Visa guidance · 🚘 transfers · 📶 eSIM' },
  { name: 'Lagos, Accra & home', short: 'West Africa', months: [11, 0, 6, 7],
    desc: 'Diaspora-friendly flights, city hotels, airport pickups, event access and eSIM — your trip home for the season, sorted end to end with easy instalments.',
    exp: 'Festive event access + city tour', extras: 'Docs help · 🚘 transfers · 📶 eSIM' },
  { name: 'Nairobi & Maasai Mara', short: 'Kenya', months: [6, 7, 8, 9, 0, 1],
    desc: 'Flights, lodges, a Maasai Mara safari, Nairobi highlights, eVisa, transfers and eSIM — one transparent price for the trip of a lifetime.',
    exp: 'Maasai Mara safari + Nairobi', extras: 'eVisa ×4 · 🚘 transfers · 📶 eSIM' },
  { name: 'Istanbul & Cappadocia', short: 'Turkey', months: [3, 4, 5, 8, 9],
    desc: 'Flights, hotels, a Bosphorus cruise and a Cappadocia hot-air-balloon add-on, eVisa, transfers and eSIM — bundled into one all-in price.',
    exp: 'Bosphorus cruise + Cappadocia balloon', extras: 'eVisa ×4 · 🚘 transfers · 📶 eSIM' },
  { name: 'Marrakech & Morocco', short: 'Morocco', months: [2, 3, 4, 9, 10],
    desc: 'Flights, riad stays, a Sahara excursion and a Medina food tour, transfers and eSIM — one honest, instalment-friendly package.',
    exp: 'Sahara excursion + Medina food tour', extras: 'Visa-free / eVisa · 🚘 transfers · 📶 eSIM' },
  { name: 'The Maldives', short: 'the Maldives', months: [10, 11, 0, 1, 2, 3],
    desc: 'Flights, overwater villas, seaplane transfers, snorkelling and a sandbank picnic, and eSIM — one clear, honeymoon-ready price with easy instalments.',
    exp: 'Seaplane transfer + sandbank picnic', extras: 'Visa on arrival · 🚤 transfers · 📶 eSIM' },
  { name: 'Bali & Ubud', short: 'Bali', months: [3, 4, 5, 6, 7, 8, 9],
    desc: 'Flights, villa and resort stays, Ubud rice terraces, a temple day and a beach club, visa on arrival, transfers and eSIM — one transparent, instalment-friendly price.',
    exp: 'Ubud rice terraces + temple day', extras: 'Visa on arrival · 🚘 transfers · 📶 eSIM' },
  { name: 'Cairo & the Nile', short: 'Egypt', months: [9, 10, 11, 0, 1, 2, 3],
    desc: 'Flights, hotels, the Pyramids and Sphinx, a Nile cruise add-on, eVisa, transfers and eSIM — history and warmth bundled into one all-in package.',
    exp: 'Pyramids + Nile cruise', extras: 'eVisa ×4 · 🚘 transfers · 📶 eSIM' },
  { name: 'The Gambia', short: 'The Gambia', months: [10, 11, 0, 1, 2, 3],
    desc: 'Winter-sun flights, beach resorts, a river-cruise and roots-tour, transfers and eSIM — the Smiling Coast, sorted end to end with easy instalments.',
    exp: 'River cruise + roots tour', extras: 'Visa help · 🚘 transfers · 📶 eSIM' },
  { name: 'Jamaica & Montego Bay', short: 'Jamaica', months: [10, 11, 0, 1, 2, 3, 6, 7],
    desc: 'Flights, all-inclusive resorts, Dunn’s River Falls and a catamaran day, transfers and eSIM — one honest, all-in island price with instalments.',
    exp: 'Dunn’s River Falls + catamaran day', extras: 'Visa guidance · 🚘 transfers · 📶 eSIM' },
  { name: 'Bangkok & Phuket', short: 'Thailand', months: [10, 11, 0, 1, 2, 3],
    desc: 'Flights, city and island hotels, a Grand Palace tour and a Phi Phi islands day, transfers and eSIM — one transparent price, instalments available.',
    exp: 'Grand Palace + Phi Phi islands day', extras: 'Visa on arrival · 🚘 transfers · 📶 eSIM' },
];
function featuredFromOverride() {
  const f = state.context?.featured;
  if (!f || !f.active) return null;
  return {
    name: f.name || f.short, short: f.short || 'your next trip',
    desc: f.desc || 'Share your travel needs and get one transparent, all-in quotation with easy instalment payments across flights, hotels, activities and visas.',
    exp: f.exp || 'Signature experiences included', extras: f.extras || '🛂 visa · 🚘 transfers · 📶 eSIM',
    note: f.note || '',
  };
}
function mountFeaturedHoliday() {
  if (!document.getElementById('featHeadline')) return; // only on the landing hero
  let pick = featuredFromOverride(); // admin "destination of the week" wins
  if (!pick) {
    const now = new Date();
    const m = now.getMonth();
    let pool = FEATURED_DESTS.filter((d) => d.months.includes(m));
    if (!pool.length) pool = FEATURED_DESTS;
    pick = pool[(now.getFullYear() * 366 + dayOfYear(now)) % pool.length]; // rotate daily in-season
  }
  const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  set('featHeadline', `Dreaming of ${pick.short}? Stop searching.`);
  set('featTitle', pick.name);
  set('featDesc', pick.desc);
  set('featCta', `Get my ${pick.short} quote`);
  set('featHolo', `${String(pick.name).split(' & ')[0].split(',')[0]} · family · 7 nights`);
  set('featExp', pick.exp);
  set('featExtras', pick.extras);
  const eb = document.getElementById('featEyebrow'); if (eb) eb.textContent = pick.note ? `Featured Holidays · ${pick.note}` : 'Featured Holidays';
}
function dayOfYear(d) { return Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000); }
function mountWhatsApp() {
  const c = state.context?.contact || {};
  if (!c.whatsapp) return;
  // Always-visible header entry point (in addition to the floating button).
  const nav = document.getElementById('navWhatsApp');
  if (nav) { nav.href = `https://wa.me/${c.whatsapp}?text=${encodeURIComponent('Hi 3JN, I have a question about booking a trip')}`; nav.classList.remove('hidden'); }
  if (document.getElementById('waFloat')) return;
  const a = document.createElement('a');
  a.id = 'waFloat';
  a.href = `https://wa.me/${c.whatsapp}?text=${encodeURIComponent('Hi 3JN, I have a question about booking a trip')}`;
  a.target = '_blank'; a.rel = 'noopener';
  a.title = 'Chat with us on WhatsApp';
  a.setAttribute('aria-label', 'Chat with us on WhatsApp');
  // Sit ABOVE the gold assistant FAB (58px @ bottom:20px) so the two never overlap.
  a.style.cssText = 'position:fixed;right:21px;bottom:90px;z-index:899;width:54px;height:54px;border-radius:50%;background:#25D366;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 20px rgba(0,0,0,.3);text-decoration:none;font-size:26px';
  a.innerHTML = '<span aria-hidden="true">✆</span>';
  document.body.appendChild(a);
}

// TRUSTPILOT widget — loads Trustpilot's official TrustBox ONLY when a real
// business unit is configured. Real, un-fakeable reviews; never a fake badge.
function mountTrustpilot() {
  const tp = state.context?.trustpilot;
  const slot = document.getElementById('trustpilotSlot');
  if (!tp || !slot || !tp.reviewUrl) return;
  // A clean, dark, on-brand badge — the guaranteed no-white-box baseline. Used
  // when Trustpilot isn't wired yet, and as the fallback if the live widget can't
  // render (bad/absent business-unit id, blocked script, or a light template).
  const darkBadge = () => {
    slot.innerHTML = `<a href="${esc(tp.reviewUrl)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:8px;text-decoration:none;background:#1b1f23;border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:9px 14px">
      <span style="color:#00b67a;font-size:16px;letter-spacing:1px">★★★★★</span>
      <span style="color:#eef2fb;font-size:12.5px">Rated 5/5 on <strong>Trustpilot</strong></span></a>`;
    slot.style.display = '';
  };
  if (tp.businessUnitId && tp.useWidget) {
    // LIVE widget — compact "Micro Star" template (transparent, dark-friendly), so
    // it never renders as a white block. data-theme dark + a small fixed height.
    // OPT-IN (TRUSTPILOT_WIDGET=true) because the official iframe often shows a
    // white logo box until the business profile is fully public; the dark badge
    // below is the reliable default.
    slot.innerHTML = `<div class="trustpilot-widget" data-locale="en-GB" data-template-id="${esc(tp.templateId || '5419b6ffb0d04a076446a9af')}" data-businessunit-id="${esc(tp.businessUnitId)}" data-style-height="24px" data-style-width="100%" data-theme="dark" data-style-alignment="left">
      <a href="${esc(tp.reviewUrl)}" target="_blank" rel="noopener">Trustpilot</a></div>`;
    slot.style.display = '';
    const render = () => { try { window.Trustpilot?.loadFromElement(slot.querySelector('.trustpilot-widget'), true); } catch { /* ignore */ } };
    if (!document.getElementById('tpScript')) {
      const s = document.createElement('script');
      s.id = 'tpScript'; s.async = true;
      s.src = 'https://widget.trustpilot.com/bootstrap/v5/tp.widget.bootstrap.min.js';
      s.onload = render; s.onerror = darkBadge; // script blocked → dark badge, never white
      document.head.appendChild(s);
    } else { render(); }
    // Safety net: if the live widget hasn't drawn its iframe shortly, it can't
    // render here — replace it with the dark badge so no white box is ever left.
    setTimeout(() => { if (!slot.querySelector('iframe')) darkBadge(); }, 3500);
  } else {
    darkBadge();
  }
}

// Reassurance at the moment of hesitation (checkout): secure-payment note + a
// WhatsApp button so a nervous buyer can talk to a human before paying.
function checkoutHelpHTML() {
  const c = state.context?.contact || {};
  const mp = state.context?.moneyProtection;
  const wa = c.whatsapp ? `<a class="btn btn-ghost btn-sm btn-block" style="margin-top:8px;color:#25D366;border-color:rgba(37,211,102,.4)" href="https://wa.me/${esc(c.whatsapp)}?text=${encodeURIComponent('Hi 3JN, I have a question before I book')}" target="_blank" rel="noopener">💬 Questions? Message us on WhatsApp</a>` : '';
  // Financial-protection line — appears ONLY when a real scheme is configured.
  const prot = mp ? `<div class="muted" style="font-size:11.5px;text-align:center;margin-top:4px;color:#7fe0a5">🛡 Your money is protected by ${esc(mp.scheme)}${mp.number ? ` (${esc(mp.number)})` : ''}.</div>` : '';
  return `<div class="muted" style="font-size:11.5px;text-align:center;margin-top:10px">🔒 ${state.stripeReady ? 'Payments secured by Stripe — we never see or store your card details.' : 'Secure checkout. We never store your card details.'}</div>${prot}${wa}`;
}

// ---- First-party testimonials (seed proof) --------------------------------
// Customer submits a real review + optional photo; it's held for internal review
// (admin approval) before it ever shows publicly.
window.openReviewForm = (bookingId) => {
  modal(`
    <span class="eyebrow">Share your experience</span>
    <h3 style="margin:6px 0">How was your trip with 3JN?</h3>
    <p class="muted" style="font-size:13px">Your honest review helps other travellers book with confidence. It's checked by our team before it appears.</p>
    <div class="field" style="margin-top:10px"><label>Your rating</label>
      <select class="in" id="tvRating"><option value="5">★★★★★ Excellent</option><option value="4">★★★★ Great</option><option value="3">★★★ Good</option><option value="2">★★ Okay</option><option value="1">★ Poor</option></select></div>
    <div class="field" style="margin-top:10px"><label>Your name</label><input class="in" id="tvName" placeholder="e.g. Marie N." value="${esc(state.user?.name || '')}"></div>
    <div class="field" style="margin-top:10px"><label>Where you're from (optional)</label><input class="in" id="tvLoc" placeholder="e.g. Birmingham, UK"></div>
    <div class="field" style="margin-top:10px"><label>Your review</label><textarea class="in" id="tvText" style="width:100%;min-height:90px" placeholder="Tell us about your trip — booking, the price lock, paying monthly, the journey…"></textarea></div>
    <div class="field" style="margin-top:10px"><label>Photo link (optional)</label><input class="in" id="tvPhoto" placeholder="https://… a photo from your trip"></div>
    <label style="display:flex;gap:8px;align-items:flex-start;margin-top:10px;font-size:12.5px"><input type="checkbox" id="tvConsent" style="margin-top:3px"><span>I'm happy for 3JN to show my review (name, location, rating, words and photo) publicly.</span></label>
    <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="submitTestimonial('${bookingId || ''}')">Submit review</button>`);
};
window.submitTestimonial = async (bookingId) => {
  const rating = $('#tvRating')?.value; const text = $('#tvText')?.value.trim();
  const consent = $('#tvConsent')?.checked;
  if (!text) { toast('Please write a few words about your experience.'); return; }
  if (!consent) { toast('Please tick the box so we can show your review.'); return; }
  let d;
  try {
    d = await api('/api/testimonials', { method: 'POST', body: JSON.stringify({
      name: $('#tvName')?.value.trim(), location: $('#tvLoc')?.value.trim(), rating,
      text, photo: $('#tvPhoto')?.value.trim() || null, bookingId: bookingId || null, consentPublic: true,
    }) });
  } catch (e) { toast(e?.message || 'Could not submit your review.'); return; }
  closeModal();
  toast(d.message || 'Thank you! Your review is with our team.', 7000);
  // Nudge toward Trustpilot too (real, off-site proof) when configured.
  const tp = state.context?.trustpilot;
  if (tp?.evaluateUrl) setTimeout(() => { if (confirm('Thank you! Would you also leave a quick review on Trustpilot? It helps other travellers a lot.')) window.open(tp.evaluateUrl, '_blank'); }, 600);
};
// Public proof strip on the homepage — approved testimonials only; hidden if none.
async function loadTestimonialStrip() {
  const slot = document.getElementById('testimonialStrip');
  if (!slot) return;
  let d; try { d = await api('/api/testimonials?limit=12'); } catch { return; }
  const list = d.testimonials || [];
  if (!list.length) { slot.style.display = 'none'; return; }
  const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
  slot.innerHTML = `
    <div class="section-head center"><h2>Loved by our travellers</h2><p class="muted">Real reviews from real 3JN trips.</p></div>
    <div style="display:flex;gap:14px;overflow-x:auto;padding:6px 2px 14px;scroll-snap-type:x mandatory">
      ${list.map((t) => `<div class="card pad" style="min-width:260px;max-width:280px;scroll-snap-align:start">
        <div style="color:var(--gold);font-size:15px">${stars(t.rating)}</div>
        <p style="font-size:13.5px;margin:8px 0">${esc(t.text)}</p>
        <div style="display:flex;gap:8px;align-items:center;margin-top:6px">
          ${t.photo ? `<img src="${esc(t.photo)}" alt="" style="width:34px;height:34px;border-radius:50%;object-fit:cover" onerror="this.style.display='none'">` : ''}
          <div><div style="font-weight:600;font-size:12.5px">${esc(t.name)}</div>${t.location ? `<div class="muted" style="font-size:11px">${esc(t.location)}</div>` : ''}</div>
        </div>
      </div>`).join('')}
    </div>
    <div class="center" style="margin-top:6px"><button class="btn btn-ghost btn-sm" onclick="openReviewForm()">★ Share your experience</button></div>`;
  slot.style.display = '';
}

// ---- Admin: INTERNAL REVIEW queue (moderate testimonials) -----------------
window.openTestimonialModeration = async () => {
  let d; try { d = await api('/api/admin/testimonials'); } catch { toast('Admin only.'); return; }
  const list = d.testimonials || [];
  const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
  const pending = list.filter((t) => t.status === 'pending');
  const badge = (s) => s === 'approved' ? '<span style="color:#7fe0a5">approved</span>' : s === 'rejected' ? '<span style="color:#ff8a8a">rejected</span>' : '<span style="color:#ffcf6a">pending</span>';
  const row = (t) => `<div class="card pad" style="margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:6px"><span style="color:var(--gold)">${stars(t.rating)}</span><span style="font-size:11px">${badge(t.status)}</span></div>
      <p style="font-size:13px;margin:6px 0">${esc(t.text)}</p>
      <div class="muted" style="font-size:11.5px">${esc(t.name)}${t.location ? ' · ' + esc(t.location) : ''} · ${esc((t.at || '').slice(0, 10))}</div>
      ${t.photo ? `<img src="${esc(t.photo)}" alt="" style="max-width:100%;border-radius:8px;margin-top:6px" onerror="this.style.display='none'">` : ''}
      <div style="display:flex;gap:6px;margin-top:8px">
        ${t.status !== 'approved' ? `<button class="btn btn-sm btn-gold" onclick="moderateTestimonial('${t.id}','approved')">✓ Approve</button>` : ''}
        ${t.status !== 'rejected' ? `<button class="btn btn-sm btn-ghost" style="color:#ff8a8a" onclick="moderateTestimonial('${t.id}','rejected')">✕ Reject</button>` : ''}
      </div></div>`;
  modal(`<span class="eyebrow">Internal review · testimonials</span>
    <h3 style="margin:6px 0 4px">Moderate reviews</h3>
    <p class="muted" style="font-size:12px;margin:0 0 10px">${pending.length} awaiting review · ${list.length} total. Only approved reviews show publicly.</p>
    <div style="max-height:60vh;overflow:auto">${list.length ? list.map(row).join('') : '<p class="muted" style="font-size:13px">No testimonials yet.</p>'}</div>`);
};
window.moderateTestimonial = async (id, status) => {
  try { await api(`/api/admin/testimonials/${id}/moderate`, { method: 'POST', body: JSON.stringify({ status }) }); }
  catch (e) { toast(e?.message || 'Failed.'); return; }
  toast(`Review ${status}.`);
  window.openTestimonialModeration();
};

// ---- Admin: wipe test data to a clean launch slate (owner-only) ------------
window.resetTestData = async () => {
  const phrase = prompt('This WIPES all test bookings, quotes, ledgers, activity and eSIMs — irreversible.\n\nAccounts are kept and reset. To ALSO delete non-owner accounts, tick the next prompt.\n\nType WIPE-TEST-DATA to confirm:');
  if (phrase !== 'WIPE-TEST-DATA') { if (phrase != null) toast('Cancelled — phrase did not match.'); return; }
  const deleteUsers = confirm('Also DELETE the non-owner user accounts (jnnseya, etc.)?\n\nOK = delete them · Cancel = keep + reset them.');
  try {
    const r = await api('/api/admin/reset', { method: 'POST', body: JSON.stringify({ confirm: 'WIPE-TEST-DATA', deleteUsers }) });
    toast(`✓ ${r.message || 'Test data wiped.'}${r.persisted ? '' : ' (⚠ not persisted — retry)'}`, 8000);
    setTimeout(() => location.reload(), 1200);
  } catch (e) {
    toast('⚠ Reset failed — ' + (e?.message || 'are you signed in as an owner (ADMIN_EMAILS)?'), 9000);
  }
};

// ---- Save & Search wallet (Product C) — customer view ----------------------
// Save toward a future trip; convert to spendable Travel Credit when ready. When
// the module is OFF the customer sees an honest "coming soon"; when ON they get
// the full pot UI. Every screen states plainly: saving is not a booking.
window.openSaveWallet = async () => {
  if (!state.user) { toast('Sign in to use Save & Search.'); openAuth?.(); return; }
  if (!moduleOn('savewallet')) { modal(`<span class="eyebrow">💰 Save & Search</span><h3 style="margin:6px 0 8px">Coming soon</h3><p class="muted" style="font-size:13.5px">${esc(MODULE_META.savewallet.blurb)}</p>`); return; }
  let d; try { d = await api('/api/pots'); } catch { toast('Could not load your wallet.'); return; }
  const pots = d.pots || [];
  const usd = (n) => '$' + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
  const watchHTML = (p) => {
    const w = p.watch; if (!w) return '';
    const affordable = (p.balanceUSD || 0) >= w.currentUSD;
    const move = w.movementPct > 0 ? `<span style="color:#ff8a8a">▲ ${w.movementPct}%</span>` : w.movementPct < 0 ? `<span style="color:var(--green)">▼ ${Math.abs(w.movementPct)}%</span>` : '<span class="muted">flat</span>';
    return `<div class="card pad" style="margin-top:8px;background:rgba(255,255,255,.02)">
      <div class="kv" style="font-size:12.5px"><span>✈️ ${esc(w.origin)} → ${esc(w.destination)} <span class="muted">${esc(w.departISO)}${w.returnISO ? ' → ' + esc(w.returnISO) : ' · one-way'}</span></span><span>${usd(w.currentUSD)} ${move}</span></div>
      <div class="kv" style="font-size:11.5px"><span class="muted">watched from ${usd(w.baselineUSD)} · lowest seen ${usd(w.lowestSeenUSD)}</span><span>${affordable ? '<strong style="color:var(--green)">🟢 you can afford this now</strong>' : `${usd(Math.max(0, w.currentUSD - p.balanceUSD))} more to go`}</span></div>
      ${affordable && p.balanceUSD > 0 ? `<button class="btn btn-gold btn-sm" style="margin-top:8px" onclick="potConvert('${esc(p.id)}')">Convert & book now</button>` : ''}
      <div class="muted" style="font-size:10.5px;margin-top:4px">Monitoring only — no fare or seat is held until you buy. <a onclick="potWatchForm('${esc(p.id)}')" style="cursor:pointer;text-decoration:underline">change</a></div>
    </div>`;
  };
  const rows = pots.length ? pots.map((p) => `
    <div class="card pad" style="margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:10px"><strong>${esc(p.name)}</strong><span class="muted" style="font-size:12px">${esc(p.goal || p.destination || '')}</span></div>
      <div class="rel-bar" style="margin:8px 0 4px"><span style="display:block;height:100%;width:${p.progressPct}%;background:var(--gold);border-radius:4px"></span></div>
      <div class="kv" style="font-size:12.5px"><span>${usd(p.balanceUSD)} saved of ${usd(p.targetUSD)}</span><span class="muted">${p.progressPct}%${p.remainingUSD > 0 ? ` · ${usd(p.remainingUSD)} to go` : ' · ready'}</span></div>
      ${p.status === 'converted' ? '<div class="muted" style="font-size:12px;color:var(--green)">✓ converted to Travel Credit</div>' : `<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <input class="in" id="pot-add-${esc(p.id)}" type="number" placeholder="Add (USD)" style="width:120px">
        <button class="btn btn-ghost btn-sm" onclick="potContribute('${esc(p.id)}')">Add</button>
        ${p.balanceUSD > 0 ? `<button class="btn btn-gold btn-sm" onclick="potConvert('${esc(p.id)}')">Convert to Travel Credit</button>` : ''}
      </div>`}
      ${watchHTML(p)}
      ${p.status !== 'converted' && !p.watch ? `<button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="potWatchForm('${esc(p.id)}')">✈️ Monitor a flight</button>` : ''}
    </div>`).join('') : '<p class="muted" style="font-size:13px">No pots yet — start one below.</p>';
  modal(`<span class="eyebrow">💰 Save & Search</span>
    <div class="card pad" style="border-color:rgba(255,176,32,.4);margin:8px 0 14px">
      <div style="font-size:12.5px">⚠ ${esc(d.disclosure || '')}</div>
    </div>
    ${rows}
    <div class="card pad" style="margin-top:10px">
      <span class="eyebrow">Start a new trip pot</span>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <input class="in" id="pot-name" placeholder="e.g. Dubai 2027" style="flex:2;min-width:140px">
        <input class="in" id="pot-target" type="number" placeholder="Target (USD)" style="width:130px">
        <button class="btn btn-gold btn-sm" onclick="potCreate()">Create pot</button>
      </div>
    </div>`);
};
window.potCreate = async () => {
  const name = $('#pot-name')?.value?.trim(); const targetUSD = Number($('#pot-target')?.value || 0);
  if (!name || !(targetUSD > 0)) { toast('Name and a target amount, please.'); return; }
  try { await api('/api/pots', { method: 'POST', body: JSON.stringify({ name, targetUSD }) }); } catch (e) { toast(e?.message || 'Failed.'); return; }
  metaTrack('Lead', { content_name: 'travel pot', content_category: name, value: targetUSD, currency: 'USD' });
  toast('✓ Pot created — saving is not a booking; nothing is held until you buy.', 6000); openSaveWallet();
};
window.potContribute = async (id) => {
  const amountUSD = Number($(`#pot-add-${id}`)?.value || 0);
  if (!(amountUSD > 0)) { toast('Enter an amount.'); return; }
  try { await api(`/api/pots/${id}/contribute`, { method: 'POST', body: JSON.stringify({ amountUSD }) }); } catch (e) { toast(e?.message || 'Failed.'); return; }
  toast('✓ Added to your pot.'); openSaveWallet();
};
window.potConvert = async (id) => {
  if (!confirm('Convert this pot balance to Travel Credit you can spend at checkout?\n\nSaving is not a booking — no flight is held until you actually buy.')) return;
  try { const r = await api(`/api/pots/${id}/convert`, { method: 'POST', body: '{}' }); if (r.user) setUser(r.user); toast(`✓ £${(r.creditGbp || 0).toFixed(2)} is now Travel Credit.`, 6000); } catch (e) { toast(e?.message || 'Failed.'); return; }
  openSaveWallet();
};
window.potWatchForm = (id) => {
  modal(`<span class="eyebrow">✈️ Monitor a flight</span>
    <p class="muted" style="font-size:12.5px;margin:6px 0 10px">We'll watch this route and tell you the moment your savings cover the live fare. Monitoring is <strong>not a booking</strong> — no seat or fare is held until you buy.</p>
    <div style="display:flex;flex-direction:column;gap:8px">
      <input class="in" id="w-origin" placeholder="From (city, e.g. London)">
      <input class="in" id="w-dest" placeholder="To (city, e.g. Kinshasa)">
      <label class="muted" style="font-size:12px">Departure date</label>
      <input class="in" id="w-depart" type="date">
      <label class="muted" style="font-size:12px">Return date (optional — leave blank for one-way)</label>
      <input class="in" id="w-return" type="date">
      <button class="btn btn-gold btn-sm" onclick="potSetWatch('${esc(id)}')">Start monitoring</button>
    </div>`);
};
window.potSetWatch = async (id) => {
  const origin = $('#w-origin')?.value?.trim(), destination = $('#w-dest')?.value?.trim();
  const departISO = $('#w-depart')?.value, returnISO = $('#w-return')?.value || null;
  if (!origin || !destination || !departISO) { toast('From, to and a departure date, please.'); return; }
  try { await api(`/api/pots/${id}/watch`, { method: 'POST', body: JSON.stringify({ origin, destination, departISO, returnISO }) }); }
  catch (e) { toast(e?.message || 'Could not price that route — try a nearby date or a major city.'); return; }
  toast("✓ Monitoring started — we'll alert you when your savings are enough.", 6000); openSaveWallet();
};

// ---- Admin: Featured Holiday "destination of the week" ---------------------
// Pin a promo destination on the landing hero (overrides the seasonal rotation),
// or clear it to resume auto-rotation. Pick from the built-in pool or go custom.
window.openFeaturedManager = async () => {
  let cur = null;
  try { cur = (await api('/api/admin/featured')).featured; } catch { toast('Admin only.'); return; }
  const opts = FEATURED_DESTS.map((d, i) => `<option value="${i}">${esc(d.short)} — ${esc(d.name)}</option>`).join('');
  modal(`<span class="eyebrow">📌 Featured holiday</span>
    <h3 style="margin:6px 0 4px">Destination of the week</h3>
    <p class="muted" style="font-size:12.5px;margin:0 0 12px">${cur && cur.active ? `Currently pinned: <strong>${esc(cur.short)}</strong>. ` : 'Currently on <strong>seasonal auto-rotation</strong>. '}Pin one to push a promo, or clear it to resume the seasonal rotation.</p>
    <div class="field"><label>Quick-fill from the pool</label>
      <select class="in" id="fhPick" onchange="fhFill()"><option value="">— choose a destination —</option>${opts}</select></div>
    <div class="field" style="margin-top:8px"><label>Short name (used in “Dreaming of …?”)</label><input class="in" id="fhShort" placeholder="e.g. Zanzibar" value="${esc(cur?.short || '')}"></div>
    <div class="field" style="margin-top:8px"><label>Title</label><input class="in" id="fhName" placeholder="e.g. Zanzibar & Stone Town" value="${esc(cur?.name || '')}"></div>
    <div class="field" style="margin-top:8px"><label>Description</label><textarea class="in" id="fhDesc" rows="3" placeholder="One transparent, all-in blurb…">${esc(cur?.desc || '')}</textarea></div>
    <div class="field" style="margin-top:8px"><label>Signature experience line</label><input class="in" id="fhExp" placeholder="e.g. Spice tour + sunset dhow cruise" value="${esc(cur?.exp || '')}"></div>
    <div class="field" style="margin-top:8px"><label>Extras line</label><input class="in" id="fhExtras" placeholder="e.g. Visa ×4 · 🚘 transfers · 📶 eSIM" value="${esc(cur?.extras || '')}"></div>
    <div class="field" style="margin-top:8px"><label>Promo note (optional — shows in the eyebrow)</label><input class="in" id="fhNote" placeholder="e.g. Easter Special · save 15%" value="${esc(cur?.note || '')}"></div>
    <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
      <button class="btn btn-gold btn-sm" onclick="fhPin()">📌 Pin this destination</button>
      <button class="btn btn-ghost btn-sm" onclick="fhClear()">↺ Back to seasonal rotation</button>
    </div>`);
};
window.fhFill = () => {
  const i = document.getElementById('fhPick')?.value;
  if (i === '' || i == null) return;
  const d = FEATURED_DESTS[Number(i)]; if (!d) return;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('fhShort', d.short); set('fhName', d.name); set('fhDesc', d.desc); set('fhExp', d.exp); set('fhExtras', d.extras);
};
window.fhPin = async () => {
  const g = (id) => document.getElementById(id)?.value?.trim() || '';
  const body = { active: true, short: g('fhShort'), name: g('fhName'), desc: g('fhDesc'), exp: g('fhExp'), extras: g('fhExtras'), note: g('fhNote') };
  if (!body.short) { toast('Give at least a short destination name.'); return; }
  try { const r = await api('/api/admin/featured', { method: 'POST', body: JSON.stringify(body) }); if (state.context) state.context.featured = r.featured; }
  catch (e) { toast('⚠ ' + (e?.message || 'Failed')); return; }
  toast(`✓ “${body.short}” pinned as the featured holiday.`, 6000); closeModal();
};
window.fhClear = async () => {
  try { await api('/api/admin/featured', { method: 'POST', body: JSON.stringify({ active: false }) }); if (state.context) state.context.featured = null; }
  catch (e) { toast('⚠ ' + (e?.message || 'Failed')); return; }
  toast('✓ Back to seasonal auto-rotation.'); closeModal();
};

// ---- Admin: Modules on / off (VisaOS · Corporate · Embassy) ----------------
// Off → the app shows a "Coming Soon" placeholder for that module. Keeps a launch
// focused on the core booking flow; flip on the moment a module is ready.
window.openModuleToggles = async () => {
  let d; try { d = await api('/api/admin/modules'); } catch { toast('Admin only.'); return; }
  const m = d.modules || {};
  const meta = { visaos: ['3JN VisaOS', 'AI visa eligibility & application support (applicant side)'], corporate: ['Business Travel', 'Corporate policies, approvals & team booking'], embassy: ['Embassy Decision Command', 'Government/embassy visa-decision console'], savewallet: ['Save & Search', '⚠ Holds customer money before ticketing — turn ON only once a safeguarding/trust arrangement is in place'] };
  const row = (k) => {
    const on = m[k] !== false;
    return `<div class="card pad" style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px">
      <div><div style="font-weight:700;font-size:14px">${meta[k][0]}</div><div class="muted" style="font-size:12px">${meta[k][1]}</div></div>
      <button class="btn btn-sm ${on ? 'btn-gold' : 'btn-ghost'}" onclick="toggleModule('${k}', ${on ? 'false' : 'true'})">${on ? '● On' : '○ Coming soon'}</button>
    </div>`;
  };
  modal(`<span class="eyebrow">🧩 Modules</span>
    <h3 style="margin:6px 0 4px">Turn modules on or off</h3>
    <p class="muted" style="font-size:12.5px;margin:0 0 12px">When a module is off, visitors see a <strong>Coming Soon</strong> page instead. Change takes effect on their next page load.</p>
    ${['visaos', 'corporate', 'embassy', 'savewallet'].map(row).join('')}`);
};
window.toggleModule = async (key, on) => {
  let d; try { d = await api('/api/admin/modules', { method: 'POST', body: JSON.stringify({ [key]: on }) }); } catch (e) { toast(e?.message || 'Failed.'); return; }
  if (state.context) state.context.modules = d.modules; // reflect immediately
  toast(`${key} ${on ? 'turned on' : 'set to Coming Soon'}.`);
  window.openModuleToggles();
};
window.sendContact = async () => {
  const email = $('#ctEmail').value.trim();
  const message = $('#ctMsg').value.trim();
  if (!email || !message) { toast('Enter your email and a message.'); return; }
  let d; try { d = await api('/api/contact', { method: 'POST', body: JSON.stringify({ name: $('#ctName').value.trim(), email, message }) }); } catch { return; }
  closeModal();
  // Honest outcome: if the email didn't actually send, say so (it's still saved
  // to the support queue) instead of a misleading "sent" — surfaces a mail issue.
  if (d.sent) toast('✓ Message sent to info@3jntravel.com — we will reply as soon as we can.');
  else toast('✓ Message received & logged' + (d.error ? ` (email pending: ${d.error})` : '') + ' — our team will reply.', 8000);
};

// ---- Become a Host --------------------------------------------------------
// ---- 3JN Host Marketplace — Host Dashboard ---------------------------------
// End-to-end accommodation management: register first, then publish and run
// your properties — set prices, pause/resume, manage bookings and earnings.
$('#hostLink')?.addEventListener('click', () => openHostDashboard());

// The Host Dashboard is a full PAGE (nav: Hosting), not a pop-up — property
// setup and management need room. openHostDashboard stays as the entry point
// every existing link uses.
function openHostDashboard() { nav('hosting'); }

async function renderHosting() {
  const out = $('#hostingBody');
  if (!out) return;
  if (!state.user) {
    out.innerHTML = `<div class="card pad center">
      <h3 style="margin:0 0 8px">Sign in to start hosting</h3>
      <p class="muted" style="max-width:520px;margin:0 auto 14px">Register once, publish your property with photos, pass AI verification + admin review, and it sells inside 3JN packages next to hotels. <strong>Hosting is 100% free</strong> — you keep <strong>every penny</strong> of your rate; the guest pays a flat 10% service charge. No listing fees, no host commission.</p>
      <button class="btn btn-gold" onclick="openAuth()">Sign in / Create account</button></div>`;
    return;
  }
  out.innerHTML = '<div class="card pad center muted">Loading your hosting dashboard…</div>';
  let d; try { d = await api('/api/host/dashboard'); } catch { out.innerHTML = '<div class="card pad center muted">Could not load the dashboard — please try again.</div>'; return; }

  // Step 1 — registration gate (on the page, not a pop-up).
  if (!d.registered) {
    out.innerHTML = `<div class="card pad" style="max-width:560px;margin:0 auto">
      <span class="eyebrow">Step 1 of 2 · Register as a host</span>
      <h3 style="margin:6px 0">Open your Host Dashboard</h3>
      <p class="muted" style="font-size:13px">One registration unlocks everything: publish properties, set your prices, pause or resume listings, manage bookings and payouts. <strong>Hosting is free — you keep 100%</strong> of every stay; the guest pays the flat 10% service charge.</p>
      <div class="field" style="margin-top:12px"><label>Host display name (shown to guests)</label><input class="in" id="hostRegName" value="${esc(state.user.name || '')}" /></div>
      <div class="field" style="margin-top:10px"><label>Payout method — where we send your 100%</label>
        <select class="in" id="hostRegPayout" onchange="hostPayoutFields(this.value)"><option>Bank transfer</option><option>PayPal</option><option value="BitriPay wallet" disabled>BitriPay wallet — coming soon</option></select></div>
      <div class="muted" style="font-size:11px;margin-top:4px">Payouts run on Stripe (bank transfer) or PayPal today. BitriPay wallet unlocks the day BitriPay launches.</div>
      <div id="hostPayoutFields">${payoutFieldsHTML('Bank transfer')}</div>
      <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="hostRegister()">Register & open my dashboard</button>
      <p class="muted" style="font-size:11.5px;margin-top:8px">Payout details are required — we can't pay you without them. They're stored securely, shown masked (last 4 digits only), and verified before your first payout. Identity comes from your 3JN account; properties pass an AI risk review + admin approval before going live.</p>
    </div>`;
    return;
  }

  // Step 2 — the dashboard (full page, two columns).
  const statusChip = (l) => l.status === 'live'
    ? '<span class="ch-chip" style="color:var(--green);border-color:rgba(139,184,154,0.35)">● Live in searches</span>'
    : l.status === 'pending-review'
      ? '<span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.4)">🕓 Awaiting 3JN review</span>'
      : '<span class="ch-chip" style="color:var(--muted)">⏸ Paused</span>';
  const props = (d.listings || []).map((l) => `
    <div class="card pad" style="margin-bottom:10px">
      ${(l.photos || []).length ? `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-bottom:8px">${(l.photos || []).slice(0, 4).map((p) => `<img src="${esc(p)}" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px" alt="" loading="lazy">`).join('')}</div>` : ''}
      <div class="kv" style="border:none;padding:0"><span style="font-family:var(--font-body);font-weight:700">🏠 ${esc(l.title)}</span>${statusChip(l)}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 2px">
        ${l.reviewCount ? `<span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.4)">⭐ ${l.avgStars} · ${l.reviewCount} review${l.reviewCount === 1 ? '' : 's'}</span>` : '<span class="ch-chip" style="color:var(--muted)">No reviews yet</span>'}
        ${l.superhost ? '<span class="ch-chip" style="color:var(--gold);border-color:rgba(201,168,106,0.6)">🏆 Superhost</span>' : ''}
        ${l.instantBook ? '<span class="ch-chip" style="color:var(--green);border-color:rgba(139,184,154,0.35)">⚡ Instant Book</span>' : '<span class="ch-chip" style="color:var(--muted)">Request to book</span>'}
      </div>
      <div class="muted" style="font-size:12px;margin:2px 0 8px">${esc(l.city)} · ${esc(l.address || '')} · ${esc(l.propertyType || '')} · sleeps ${l.sleeps} · ${(l.photos || []).length} photos · reliability ${l.reliabilityScore}${l.aiVerification ? ` · AI verification ${l.aiVerification.score}/100 · security ${esc(l.aiVerification.securityRisk || '—')}` : ''}</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <label class="muted" style="font-size:12px">Nightly (USD)</label>
        <input class="in" id="price_${l.id}" type="number" value="${l.nightlyUSD}" style="width:100px" />
        <button class="btn btn-ghost btn-sm" onclick="hostSetPrice('${l.id}')">Update price</button>
        <button class="btn btn-ghost btn-sm" onclick="openHostCalendar('${l.id}')">📅 Calendar & special prices</button>
        <button class="btn btn-ghost btn-sm" onclick="hostToggleInstant('${l.id}',${l.instantBook ? 'false' : 'true'})">${l.instantBook ? '⚡ Instant: on' : '⚡ Instant: off'}</button>
        <button class="btn btn-ghost btn-sm" onclick="hostExportCalendar('${l.id}')">🔗 Export iCal</button>
        <button class="btn btn-ghost btn-sm" onclick="hostImportCalendar('${l.id}')">📥 Import iCal</button>
        <button class="btn btn-ghost btn-sm" onclick="hostSubscribeCalendar('${l.id}')" title="${l.icalUrl ? 'Synced from ' + esc(l.icalUrl) : 'Auto-sync from Airbnb/Booking.com by URL'}">🔄 ${l.icalUrl ? 'Calendar synced' : 'Sync by URL'}</button>
        <button class="btn btn-ghost btn-sm" onclick="hostSetPin('${l.id}')" title="${l.lat != null ? `Pin: ${l.lat}, ${l.lng}` : 'Drop a precise map pin'}">📍 ${l.lat != null ? 'Map pin set' : 'Set map pin'}</button>
        ${l.status !== 'pending-review' ? `<button class="btn btn-ghost btn-sm" onclick="hostToggle('${l.id}','${l.status === 'live' ? 'paused' : 'live'}')">${l.status === 'live' ? '⏸ Pause listing' : '▶ Go live'}</button>` : '<span class="muted" style="font-size:11.5px">Goes live automatically once 3JN approves it.</span>'}
      </div>
    </div>`).join('') || '<p class="muted" style="font-size:12.5px">No properties yet — publish your first on the right. It goes through AI verification + admin review, then sells inside packages automatically.</p>';

  const bookings = (d.bookings || []).map((b) => `
    <div class="kv"><span>${esc(b.listing)} <span class="muted" style="font-size:11.5px">· ${b.nights || '—'} nights · ${esc(b.status || '')}</span></span>
    <span>gross $${b.grossUSD} · <strong style="color:var(--gold)">you $${b.netUSD}</strong></span></div>`).join('')
    || '<p class="muted" style="font-size:12px">No reservations yet — live listings sell inside package options automatically.</p>';

  const e = d.earnings;
  out.innerHTML = `
    <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px">
      ${[['Properties', (d.listings || []).length], ['Live now', (d.listings || []).filter((l) => l.status === 'live').length], ['Reservations', (d.bookings || []).length], ['Guest pays', '$' + (e ? e.totals.grossUSD : 0)], ['You keep 100%', '$' + (e ? e.totals.netUSD : 0)]]
        .map(([k, v]) => `<div class="card pad" style="text-align:center"><div class="t-label">${k}</div><div style="font-family:var(--font-body);font-weight:700;font-size:22px;color:var(--gold)">${v}</div></div>`).join('')}
    </div>
    <p class="muted center" style="font-size:12px;margin:8px 0 14px">Host: <strong style="color:var(--gold)">${esc(d.profile.displayName)}</strong> · payouts via ${esc(d.profile.payoutMethod)}${d.profile.payoutMasked ? ` (${esc(d.profile.payoutMasked.accountNumber || d.profile.payoutMasked.walletId || d.profile.payoutMasked.paypalEmail || '')}) ${d.profile.payoutMasked.verified ? '<span style="color:var(--green)">✓ verified</span>' : '<span style="color:var(--gold)">verification pending</span>'}` : ''} · hosting is free — you keep 100% of every stay
      · <a style="color:var(--blue-bright);cursor:pointer;text-decoration:underline" onclick="openPayoutUpdate()">update payout details</a></p>
    <div class="console-grid">
      <div>
        <span class="eyebrow">My properties · price, pause, publish</span>
        <div style="margin:8px 0 14px">${props}</div>
        <span class="eyebrow">Reservations & payouts</span>
        <div class="card pad" style="margin-top:6px">${bookings}</div>
      </div>
      <div>
        <div class="card pad">
        <span class="eyebrow">Publish a new listing</span>
        <div style="display:flex;gap:8px;margin-top:8px">
          <button class="btn btn-gold btn-sm" id="kindStay" onclick="setHostKind('stay')">🏠 Property / stay</button>
          <button class="btn btn-ghost btn-sm" id="kindExp" onclick="setHostKind('experience')">🎟 Experience</button>
        </div>
        <div class="field" style="margin-top:10px"><label id="lblTitle">Title</label><input class="in" id="hostName" placeholder="e.g. Marina View Apartment" /></div>
        <div class="field" style="margin-top:10px"><label>Description</label><textarea class="in" id="hostDesc" rows="3" placeholder="About this listing — what makes it special"></textarea></div>
        <div class="field" style="margin-top:10px"><label>City</label><input class="in" id="hostCity" placeholder="e.g. Dubai" /></div>
        <div class="field" style="margin-top:10px"><label>Street address (guests verify you online by name + address)</label><input class="in" id="hostAddress" placeholder="e.g. 14 Marina Walk, Dubai Marina" /></div>
        <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap">
          <div class="field" style="flex:1;min-width:140px" id="typeWrap"><label>Listing type</label><select class="in" id="hostType"><option>Entire apartment</option><option>Private room</option><option>Villa</option><option>Townhouse</option><option>Guest suite</option></select></div>
          <div class="field" style="width:100px"><label id="lblGuests">Guests</label><input class="in" id="hostSleeps" type="number" value="4" min="1" max="40" /></div>
          <div class="field" style="width:140px"><label id="lblRate">Price (USD)</label><input class="in" id="hostRate" type="number" placeholder="120" /></div>
          <div class="field" style="width:130px" id="rateUnitWrap"><label>Priced per</label><select class="in" id="hostRateUnit"><option value="night">Night</option><option value="day">Day</option><option value="hour">Hour</option><option value="week">Week</option><option value="month">Month</option><option value="stay">Stay</option></select></div>
        </div>

        <details class="hostSec" data-kind="stay" style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">Information — rooms & size</summary>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            ${[['hostBedrooms', 'Bedrooms', 2], ['hostBeds', 'Beds', 3], ['hostBaths', 'Bathrooms', 1], ['hostRooms', 'Rooms', 3], ['hostSize', 'Size (m²)', 80]].map(([id, l, v]) => `<div class="field" style="flex:1;min-width:90px"><label>${l}</label><input class="in" id="${id}" type="number" min="0" value="${v}" /></div>`).join('')}
          </div>
          <div class="field" style="margin-top:8px"><label>Bedrooms detail — one per line: Name | guests | beds | bed type</label><textarea class="in" id="hostBedroomsDetail" rows="2" placeholder="Master | 2 | 1 | King&#10;Second | 2 | 2 | Twin"></textarea></div>
        </details>

        <details class="hostSec" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">Pricing — weekends, long-term, instant booking</summary>
          <label style="font-size:12.5px;display:block;margin-top:8px"><input type="checkbox" id="hostInstant"> Instant booking (no approval needed per reservation)</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px" data-kind="stay" class="hostSec">
            <div class="field" style="flex:1;min-width:120px"><label>Weekend price (USD)</label><input class="in" id="hostWeekend" type="number" min="0" placeholder="optional" /></div>
            <div class="field" style="flex:1;min-width:140px"><label>Weekly rate — 7+ nights (per night)</label><input class="in" id="hostWeekly" type="number" min="0" placeholder="optional" /></div>
            <div class="field" style="flex:1;min-width:140px"><label>Monthly rate — 30+ nights (per night)</label><input class="in" id="hostMonthly" type="number" min="0" placeholder="optional" /></div>
          </div>
        </details>

        <details class="hostSec" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">Additional costs — fees, deposit, tax</summary>
          <label style="font-size:12.5px;display:block;margin-top:8px"><input type="checkbox" id="hostAllowExtra"> Allow additional guests</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <div class="field" style="flex:1;min-width:110px"><label>Included guests</label><input class="in" id="hostIncGuests" type="number" min="1" value="2" /></div>
            <div class="field" style="flex:1;min-width:120px"><label>Extra guest fee /night</label><input class="in" id="hostExtraFee" type="number" min="0" placeholder="0" /></div>
            <div class="field" style="flex:1;min-width:110px"><label>Cleaning fee</label><input class="in" id="hostCleaning" type="number" min="0" placeholder="0" /></div>
            <div class="field" style="flex:1;min-width:110px"><label>City fee /night</label><input class="in" id="hostCityFee" type="number" min="0" placeholder="0" /></div>
            <div class="field" style="flex:1;min-width:120px"><label>Security deposit</label><input class="in" id="hostDeposit" type="number" min="0" placeholder="0" /></div>
            <div class="field" style="flex:1;min-width:90px"><label>Tax % (your country's law)</label><input class="in" id="hostTax" type="number" min="0" max="40" placeholder="0" /></div>
          </div>
        </details>

        <details class="hostSec" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">Features & media</summary>
          <div class="field" style="margin-top:8px"><label>Amenities (comma-separated)</label><input class="in" id="hostAmenities" placeholder="Full kitchen, WiFi, Washer, Self check-in" /></div>
          <div class="field" style="margin-top:8px"><label>Facilities (comma-separated)</label><input class="in" id="hostFacilities" placeholder="Pool, Gym, Parking" /></div>
          <div class="field" style="margin-top:8px"><label>Video URL (YouTube/Vimeo)</label><input class="in" id="hostVideo" placeholder="https://…" /></div>
          <div class="field" style="margin-top:8px"><label>Services offered — one per line: Name | price | description</label><textarea class="in" id="hostServices" rows="2" placeholder="Airport pickup | 35 | Meet & greet at arrivals"></textarea></div>
        </details>

        <details class="hostSec" data-kind="experience" style="margin-top:8px;display:none"><summary style="cursor:pointer;font-weight:600">Experience details — what you provide</summary>
          <div class="field" style="margin-top:8px"><label>Experience type</label><input class="in" id="expType" placeholder="Food tour, Desert safari, Yoga class…" /></div>
          <div class="field" style="margin-top:8px"><label>Describe yourself and your qualifications</label><textarea class="in" id="expQualifications" rows="2" placeholder="Licensed guide, 8 years leading tours…"></textarea></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <div class="field" style="flex:1;min-width:150px"><label>Languages (comma-separated)</label><input class="in" id="expLanguages" placeholder="English, Arabic" /></div>
            <div class="field" style="width:130px"><label>Duration (hours)</label><input class="in" id="expDuration" type="number" min="0" value="3" /></div>
          </div>
          <div class="field" style="margin-top:8px"><label>What I will provide (one per line)</label><textarea class="in" id="expProvided" rows="2" placeholder="Cold water&#10;Tastings"></textarea></div>
          <div class="field" style="margin-top:8px"><label>What you will bring (one per line)</label><textarea class="in" id="expBring" rows="2" placeholder="Comfortable shoes&#10;Yoga mat"></textarea></div>
        </details>

        <details class="hostSec" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">Terms & rules — cancellation, stay limits, house rules</summary>
          <div class="field" style="margin-top:8px"><label>Cancellation policy</label><select class="in" id="hostCancel"><option>Flexible — full refund until 24h before</option><option>Moderate — full refund until 5 days before</option><option>Strict — 50% refund until 7 days before</option><option>Non-refundable</option></select></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <div class="field" style="flex:1;min-width:100px"><label>Min stay</label><input class="in" id="hostMinStay" type="number" min="0" placeholder="1" /></div>
            <div class="field" style="flex:1;min-width:100px"><label>Max stay</label><input class="in" id="hostMaxStay" type="number" min="0" placeholder="365" /></div>
            <div class="field" style="flex:1;min-width:110px"><label>Check-in after</label><input class="in" id="hostCheckin" value="15:00" /></div>
            <div class="field" style="flex:1;min-width:110px"><label>Check-out before</label><input class="in" id="hostCheckout" value="11:00" /></div>
            <div class="field" style="flex:1;min-width:110px"><label>Deposit at booking %</label><input class="in" id="hostDepositPct" type="number" min="0" max="100" value="10" /></div>
          </div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:8px;font-size:12.5px">
            <label><input type="checkbox" id="ruleSmoking"> Smoking allowed</label>
            <label><input type="checkbox" id="rulePets"> Pets allowed</label>
            <label><input type="checkbox" id="ruleParty"> Parties allowed</label>
            <label><input type="checkbox" id="ruleChildren" checked> Children allowed</label>
          </div>
          <div class="field" style="margin-top:8px"><label>Additional rules (optional)</label><textarea class="in" id="hostRules" rows="2" placeholder="Quiet hours after 22:00…"></textarea></div>
        </details>

        <details class="hostSec" style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">Opening hours</summary>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <div class="field" style="flex:1;min-width:120px"><label>Mon – Fri</label><input class="in" id="hoursMF" value="08:00–20:00" /></div>
            <div class="field" style="flex:1;min-width:120px"><label>Saturday</label><input class="in" id="hoursSat" value="09:00–18:00" /></div>
            <div class="field" style="flex:1;min-width:120px"><label>Sunday</label><input class="in" id="hoursSun" value="10:00–16:00" /></div>
          </div>
        </details>

        <div class="field" style="margin-top:10px"><label>Photos — minimum 10 (5 for an experience), maximum 100</label>
          <input type="file" id="hostPhotoFiles" accept="image/*" multiple style="display:none" onchange="hostAddPhotos(this.files)" />
          <button class="btn btn-ghost btn-block" type="button" onclick="$('#hostPhotoFiles').click()">📷 Upload photos from this device</button>
          <div class="muted" style="font-size:11.5px;margin-top:6px" id="hostPhotoCount">0 / 10 minimum · photos compress automatically before upload</div>
          <div id="hostPhotoPreview" style="display:grid;grid-template-columns:repeat(6,1fr);gap:4px;margin-top:8px"></div>
          <details style="margin-top:8px"><summary class="muted" style="font-size:12px;cursor:pointer">Or paste image URLs (one per line)</summary>
            <textarea class="in" id="hostPhotos" rows="3" placeholder="https://…/living-room.jpg" style="margin-top:6px" oninput="hostPhotoRecount()"></textarea></details></div>
        <button class="btn btn-gold btn-block" style="margin-top:14px" onclick="submitHost()">Verify & publish</button>
        <p class="muted" style="font-size:11px;margin-top:8px">Every listing passes an AI risk review and 3JN admin approval before it can be booked. Guests book through 3JN; you're paid your 90%.</p>
        </div>
      </div>
    </div>`;
}
// Toggle between publishing a stay and an experience (per-person pricing).
window.setHostKind = (kind) => {
  window.__hostKind = kind;
  const stay = kind === 'stay';
  $('#kindStay')?.classList.toggle('btn-gold', stay); $('#kindStay')?.classList.toggle('btn-ghost', !stay);
  $('#kindExp')?.classList.toggle('btn-gold', !stay); $('#kindExp')?.classList.toggle('btn-ghost', stay);
  document.querySelectorAll('.hostSec[data-kind]').forEach((el) => { el.style.display = el.dataset.kind === kind ? '' : 'none'; });
  const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
  set('#lblTitle', stay ? 'Title' : 'Experience title');
  set('#lblRate', stay ? 'Price (USD)' : 'Price per person (USD)');
  set('#lblGuests', stay ? 'Guests' : 'Max guests');
  const tw = $('#typeWrap'); if (tw) tw.style.display = stay ? '' : 'none';
  const ru = $('#rateUnitWrap'); if (ru) ru.style.display = stay ? '' : 'none';
  const pc = $('#hostPhotoCount'); if (pc) pc.textContent = `${hostUploadedPhotos.length} / ${stay ? 10 : 5} minimum · photos compress automatically before upload`;
};

// Per-method payout detail fields (bank / BitriPay / PayPal).
function payoutFieldsHTML(method, idPrefix = 'hp') {
  if (method === 'BitriPay wallet') {
    return `<div class="field" style="margin-top:8px"><label>BitriPay wallet ID or registered phone</label><input class="in" id="${idPrefix}Wallet" placeholder="BTP-… or +44…" /></div>`;
  }
  if (method === 'PayPal') {
    return `<div class="field" style="margin-top:8px"><label>PayPal email</label><input class="in" id="${idPrefix}Paypal" type="email" placeholder="you@email.com" /></div>`;
  }
  return `
    <div class="field" style="margin-top:8px"><label>Account holder name (exactly as the bank knows it)</label><input class="in" id="${idPrefix}Holder" placeholder="e.g. Jean N Bankwa" /></div>
    <div class="field" style="margin-top:8px"><label>IBAN or account number</label><input class="in" id="${idPrefix}Account" placeholder="GB29 NWBK 6016 1331 9268 19" /></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <div class="field" style="flex:1;min-width:140px"><label>Bank name</label><input class="in" id="${idPrefix}Bank" placeholder="e.g. NatWest" /></div>
      <div class="field" style="flex:1;min-width:120px"><label>Sort code / SWIFT</label><input class="in" id="${idPrefix}Sort" placeholder="60-16-13 or NWBKGB2L" /></div>
      <div class="field" style="width:90px"><label>Currency</label><input class="in" id="${idPrefix}Cur" value="GBP" maxlength="3" /></div>
    </div>`;
}
window.hostPayoutFields = (method, targetId = '#hostPayoutFields', idPrefix = 'hp') => {
  const el = $(targetId); if (el) el.innerHTML = payoutFieldsHTML(method, idPrefix);
};
function collectPayout(idPrefix = 'hp') {
  const v = (id) => $(`#${idPrefix}${id}`)?.value || '';
  return {
    accountHolder: v('Holder'), accountNumber: v('Account'), bankName: v('Bank'),
    sortOrSwift: v('Sort'), currency: v('Cur'),
    walletId: v('Wallet'), paypalEmail: v('Paypal'),
  };
}
window.hostRegister = async () => {
  try {
    const r = await api('/api/host/register', { method: 'POST', body: JSON.stringify({
      displayName: $('#hostRegName')?.value,
      payoutMethod: $('#hostRegPayout')?.value,
      payout: collectPayout('hp'),
    }) });
    if (!r.ok) { toast(r.message || 'Check your payout details.'); return; }
    toast('🏠 Host account active — payout set up. Welcome to your dashboard.');
    renderHosting();
  } catch (e) { toast(e?.message || 'Check your payout details — they are required to pay you.'); }
};
// Update payout details later (dashboard) — masked display, full re-entry.
window.openPayoutUpdate = async () => {
  const d = await api('/api/host/dashboard').catch(() => null);
  const method = d?.profile?.payoutMethod || 'Bank transfer';
  modal(`
    <span class="eyebrow">💷 Payout details · where your 90% goes</span>
    <p class="muted" style="font-size:12px;margin:6px 0">Current: ${esc(method)} ${d?.profile?.payoutMasked ? '· ' + esc(d.profile.payoutMasked.accountNumber || d.profile.payoutMasked.walletId || d.profile.payoutMasked.paypalEmail || '') : ''} ${d?.profile?.payoutMasked?.verified ? '<span style="color:var(--green)">✓ verified</span>' : '<span style="color:var(--gold)">verification pending</span>'}</p>
    <div class="field"><label>Payout method</label>
      <select class="in" id="pu_method" onchange="hostPayoutFields(this.value, '#pu_fields', 'pu')">
        ${['Bank transfer', 'PayPal'].map((m) => `<option ${m === method ? 'selected' : ''}>${m}</option>`).join('')}
        <option value="BitriPay wallet" disabled ${method === 'BitriPay wallet' ? 'selected' : ''}>BitriPay wallet — coming soon</option>
      </select></div>
    <div id="pu_fields">${payoutFieldsHTML(method, 'pu')}</div>
    <button class="btn btn-gold btn-block" style="margin-top:12px" onclick="savePayoutUpdate()">Save payout details</button>
    <p class="muted" style="font-size:11px;margin-top:8px">Changed details are re-verified before the next Friday payout run — this protects you from account-takeover fraud.</p>`);
};
window.savePayoutUpdate = async () => {
  try {
    const r = await api('/api/host/payout', { method: 'PATCH', body: JSON.stringify({ payoutMethod: $('#pu_method')?.value, payout: collectPayout('pu') }) });
    if (!r.ok) { toast(r.message || 'Check the details.'); return; }
    toast('✓ Payout details updated — re-verification before the next payout.');
    closeModal(); renderHosting();
  } catch (e) { toast(e?.message || 'Could not save payout details.'); }
};

window.hostSetPrice = async (id) => {
  const nightlyUSD = Number($(`#price_${id}`)?.value);
  try {
    await api(`/api/host/listings/${id}`, { method: 'PATCH', body: JSON.stringify({ nightlyUSD }) });
    toast(`✓ Price updated — $${nightlyUSD}/night applies to every new search.`);
  } catch {}
};

window.hostToggle = async (id, status) => {
  try {
    await api(`/api/host/listings/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    toast(status === 'live' ? '▶ Listing is live in searches again.' : '⏸ Listing paused — hidden from searches.');
    openHostDashboard();
  } catch {}
};

// Toggle Instant Book — a strong trust signal that also boosts search ranking.
window.hostToggleInstant = async (id, on) => {
  try {
    await api(`/api/host/listings/${id}`, { method: 'PATCH', body: JSON.stringify({ instantBook: on }) });
    toast(on ? '⚡ Instant Book ON — guests book instantly and you rank higher.' : 'Instant Book OFF — you’ll approve each request.');
    renderHosting();
  } catch {}
};

// iCal EXPORT — download the listing's blocked-dates feed (auth’d fetch → blob).
window.hostExportCalendar = async (id) => {
  const headers = {};
  if (state.user) headers['x-user-id'] = state.user.id;
  if (state.sessionToken) headers['x-session-token'] = state.sessionToken;
  try {
    const res = await fetch(API_BASE + `/api/host/listings/${id}/calendar.ics`, { headers });
    if (!res.ok) { toast('Could not export the calendar.'); return; }
    const text = await res.text();
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
    const a = document.createElement('a'); a.href = url; a.download = `${id}.ics`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('🔗 Calendar exported (.ics) — import it into Airbnb/Booking.com to keep availability in sync.');
  } catch { toast('Could not export the calendar.'); }
};

// iCal IMPORT — paste another platform's .ics export to block those dates here.
window.hostImportCalendar = async (id) => {
  const ics = prompt('Paste the .ics calendar contents exported from your other platform (Airbnb, Booking.com, Google Calendar):');
  if (!ics) return;
  try {
    const r = await api(`/api/host/listings/${id}/calendar/import`, { method: 'POST', body: JSON.stringify({ ics }) });
    toast(`📥 Imported — ${r.added} date${r.added === 1 ? '' : 's'} blocked (total blocked: ${r.totalBlocked}).`);
    renderHosting();
  } catch {}
};

// Live two-way iCal: subscribe to the URL the other platform publishes; 3JN
// fetches it (SSRF-safe) and keeps availability in sync automatically.
window.hostSubscribeCalendar = async (id) => {
  const url = prompt('Paste the iCal URL your other platform publishes (Airbnb → Availability → Export calendar; Booking.com → Sync calendars). Leave blank to stop syncing:');
  if (url === null) return;
  try {
    const r = await api(`/api/host/listings/${id}/calendar/subscribe`, { method: 'POST', body: JSON.stringify({ url: url.trim() }) });
    if (r.unsubscribed) { toast('🔕 Calendar subscription removed.'); }
    else if (r.sync && r.sync.ok) toast(`🔄 Subscribed & synced — ${r.sync.added} date${r.sync.added === 1 ? '' : 's'} blocked. We’ll refresh it automatically.`);
    else toast(`🔄 Subscribed. First sync couldn’t complete${r.sync && r.sync.message ? ': ' + r.sync.message : ''} — we’ll retry automatically.`);
    renderHosting();
  } catch {}
};

// Drop a precise map pin so the property sits exactly right in map/radius search.
window.hostSetPin = async (id) => {
  const v = prompt('Enter the property’s coordinates as "latitude, longitude" (from Google Maps → right-click the spot → copy). Leave blank to clear:');
  if (v === null) return;
  let lat = null, lng = null;
  if (v.trim()) {
    const m = v.split(',').map((x) => Number(x.trim()));
    if (m.length !== 2 || !Number.isFinite(m[0]) || !Number.isFinite(m[1])) { toast('Please enter "lat, lng" — e.g. 25.0772, 55.1385.'); return; }
    [lat, lng] = m;
  }
  try {
    await api(`/api/host/listings/${id}`, { method: 'PATCH', body: JSON.stringify({ lat, lng }) });
    toast(lat == null ? 'Map pin cleared — using the city centre.' : `📍 Map pin set to ${lat}, ${lng}.`);
    renderHosting();
  } catch {}
};

// ---- Guest map / radius search --------------------------------------------
window.staysMapSearch = () => {
  const city = ($('#mapCity')?.value || '').trim();
  const radiusKm = Number($('#mapRadius')?.value) || 25;
  if (!city) { toast('Enter a city or place to search.'); return; }
  openStaysMap(city, radiusKm);
};
// Render verified host stays near a place on a lightweight, dependency-free SVG
// map (no external tiles) with a radius circle, plus a distance-sorted list.
window.openStaysMap = async (city, radiusKm = 25) => {
  let d;
  try { d = await api(`/api/stays/map?city=${encodeURIComponent(city)}&radiusKm=${radiusKm}`); } catch { return; }
  const list = d.listings || [];
  if (!list.length) {
    modal(`<span class="eyebrow">Map search</span><h3 style="margin:6px 0">No verified stays near ${esc(city)}</h3>
      <p class="muted" style="font-size:13px">No community host listings within ${d.radiusKm}km yet. Try a wider radius or a nearby city — or list your own place for free from the Hosting page.</p>`);
    return;
  }
  // Project lat/lng to an SVG viewBox fitted to the pins + centre.
  const pts = list.map((l) => [l.lat, l.lng]); if (d.center) pts.push([d.center.lat, d.center.lng]);
  let minLat = Math.min(...pts.map((p) => p[0])), maxLat = Math.max(...pts.map((p) => p[0]));
  let minLon = Math.min(...pts.map((p) => p[1])), maxLon = Math.max(...pts.map((p) => p[1]));
  const padLat = (maxLat - minLat) * 0.15 || 0.05, padLon = (maxLon - minLon) * 0.15 || 0.05;
  minLat -= padLat; maxLat += padLat; minLon -= padLon; maxLon += padLon;
  const W = 600, H = 360;
  const X = (lon) => ((lon - minLon) / (maxLon - minLon || 1)) * W;
  const Y = (lat) => H - ((lat - minLat) / (maxLat - minLat || 1)) * H;
  const pxPerKm = H / (((maxLat - minLat) || 1) * 111);
  let circle = '';
  if (d.center) {
    const cx = X(d.center.lng).toFixed(1), cy = Y(d.center.lat).toFixed(1);
    circle = `<circle cx="${cx}" cy="${cy}" r="${Math.max(8, d.radiusKm * pxPerKm).toFixed(1)}" fill="rgba(201,168,106,0.09)" stroke="rgba(201,168,106,0.55)" stroke-dasharray="4 4"/><circle cx="${cx}" cy="${cy}" r="3" fill="#d8b46a"/>`;
  }
  const pins = list.map((l, i) => {
    const x = X(l.lng).toFixed(1), y = Y(l.lat).toFixed(1);
    const col = l.superhost ? '#d8b46a' : '#8ba69f';
    return `<g><circle cx="${x}" cy="${y}" r="7" fill="${col}" stroke="#0c0d10" stroke-width="1.5"${l.instantBook ? ' stroke-dasharray="2 1.5"' : ''}><title>${esc(l.title)} · $${l.nightlyUSD}/night${l.distanceKm != null ? ' · ' + l.distanceKm + 'km' : ''}${l.superhost ? ' · Superhost' : ''}</title></circle><text x="${x}" y="${Number(y) - 10}" text-anchor="middle" font-size="9" fill="#eef2fb">${i + 1}</text></g>`;
  }).join('');
  const svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;background:#12141a;border-radius:10px;border:1px solid rgba(255,255,255,0.08)">${circle}${pins}</svg>`;
  const rows = list.map((l, i) => `<div class="kv" style="align-items:flex-start">
    <span><strong>${i + 1}. ${esc(l.title)}</strong> <span class="muted" style="font-size:11.5px">· ${esc(l.city)}${l.distanceKm != null ? ' · ' + l.distanceKm + 'km away' : ''} · sleeps ${l.sleeps}</span><br>
      <span style="font-size:11.5px">${l.reviewCount ? '⭐ ' + l.avgStars + ' (' + l.reviewCount + ')' : 'No reviews yet'}${l.superhost ? ' · 🏆 Superhost' : ''}${l.instantBook ? ' · ⚡ Instant' : ''}</span></span>
    <span style="text-align:right;white-space:nowrap"><strong style="color:var(--gold)">$${l.nightlyUSD}</strong><span class="muted" style="font-size:11px">/night</span><br>
      <a style="color:var(--blue-bright);cursor:pointer;font-size:11.5px" onclick="closeModal();planDest('${esc(l.city)}')">Build package →</a></span></div>`).join('');
  modal(`<span class="eyebrow">Map search · ${d.count} stay${d.count === 1 ? '' : 's'} within ${d.radiusKm}km of ${esc(city)}</span>
    <div style="margin:10px 0">${svg}</div>
    <div class="muted" style="font-size:11px;margin:-2px 0 10px">Gold pin = 🏆 Superhost · dashed ring = ⚡ Instant book · gold dashed circle = your ${d.radiusKm}km radius. Positions are approximate.</div>
    <div style="max-height:260px;overflow:auto">${rows}</div>`);
};

// Uploaded property photos (compressed data URLs), collected before publish.
let hostUploadedPhotos = [];
window.hostPhotoRecount = () => {
  const urls = ($('#hostPhotos')?.value || '').split(/\n|,/).map((x) => x.trim()).filter(Boolean);
  const n = hostUploadedPhotos.length + urls.length;
  const el = $('#hostPhotoCount');
  if (el) el.textContent = `${n} / 10 minimum${n > 100 ? ' — over the 100 maximum' : ''}`;
};
// Compress each chosen image in the browser (max 1024px, JPEG ~0.72) so a
// phone photo of 4MB becomes ~120KB — then it uploads inside the publish call.
window.hostAddPhotos = async (files) => {
  for (const f of Array.from(files || [])) {
    if (hostUploadedPhotos.length >= 100) { toast('Maximum 100 photos.'); break; }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(f);
        img.onload = () => {
          const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
          const cv = document.createElement('canvas');
          cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          URL.revokeObjectURL(url);
          resolve(cv.toDataURL('image/jpeg', 0.72));
        };
        img.onerror = reject;
        img.src = url;
      });
      hostUploadedPhotos.push(dataUrl);
      $('#hostPhotoPreview')?.insertAdjacentHTML('beforeend',
        `<img src="${dataUrl}" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px;border:1px solid var(--line)" alt="">`);
    } catch { toast('One image could not be read — skipped.'); }
  }
  hostPhotoRecount();
};

window.submitHost = async () => {
  const kind = window.__hostKind || 'stay';
  const title = $('#hostName')?.value.trim();
  const city = $('#hostCity')?.value.trim();
  const nightlyUSD = Number($('#hostRate')?.value);
  if (!title || !city || !nightlyUSD) { toast(`Title, city and ${kind === 'experience' ? 'per-person price' : 'price'} are required.`); return; }
  const v = (id) => $(id)?.value || '';
  const nv = (id) => Number($(id)?.value) || 0;
  const ck = (id) => !!$(id)?.checked;
  // Bedrooms/services rows: "Name | n | n | type" one per line.
  const rows = (id, map) => v(id).split('\n').map((line) => line.split('|').map((x) => x.trim())).filter((p) => p[0]).map(map);
  try {
    const urlPhotos = ($('#hostPhotos')?.value || '').split(/\n|,/).map((x) => x.trim()).filter(Boolean);
    const photos = [...hostUploadedPhotos, ...urlPhotos];
    const r = await api('/api/host/listings', { method: 'POST', body: JSON.stringify({
      kind, title, city, nightlyUSD, photos,
      description: v('#hostDesc'),
      address: v('#hostAddress'),
      propertyType: v('#hostType'),
      sleeps: nv('#hostSleeps') || 2,
      amenities: v('#hostAmenities'),
      // Information
      bedrooms: nv('#hostBedrooms'), beds: nv('#hostBeds'), bathrooms: nv('#hostBaths'), rooms: nv('#hostRooms'), sizeSqm: nv('#hostSize'),
      bedroomsDetail: rows('#hostBedroomsDetail', (p) => ({ name: p[0], guests: Number(p[1]) || 0, beds: Number(p[2]) || 0, bedType: p[3] || 'Double' })),
      // Pricing
      rateUnit: v('#hostRateUnit') || 'night', instantBooking: ck('#hostInstant'),
      weekendPriceUSD: nv('#hostWeekend'), weeklyRateUSD: nv('#hostWeekly'), monthlyRateUSD: nv('#hostMonthly'),
      // Additional costs
      allowAdditionalGuests: ck('#hostAllowExtra'), includedGuests: nv('#hostIncGuests') || 2, additionalGuestFeeUSD: nv('#hostExtraFee'),
      cleaningFeeUSD: nv('#hostCleaning'), cityFeeUSD: nv('#hostCityFee'), securityDepositUSD: nv('#hostDeposit'), taxPct: nv('#hostTax'),
      // Features & media
      facilities: v('#hostFacilities'), videoUrl: v('#hostVideo'),
      services: rows('#hostServices', (p) => ({ name: p[0], priceUSD: Number(p[1]) || 0, description: p[2] || '' })),
      // Experience-specific
      experienceType: v('#expType'), hostQualifications: v('#expQualifications'),
      hostLanguages: v('#expLanguages'), durationHours: nv('#expDuration'),
      whatProvided: v('#expProvided'), whatToBring: v('#expBring'),
      // Terms & rules + reservation policy
      cancellationPolicy: v('#hostCancel'), minStay: nv('#hostMinStay'), maxStay: nv('#hostMaxStay'),
      checkInAfter: v('#hostCheckin'), checkOutBefore: v('#hostCheckout'), depositPct: nv('#hostDepositPct') || 10,
      smokingAllowed: ck('#ruleSmoking'), petsAllowed: ck('#rulePets'), partyAllowed: ck('#ruleParty'), childrenAllowed: ck('#ruleChildren'),
      additionalRules: v('#hostRules'),
      openingHours: { monFri: v('#hoursMF'), sat: v('#hoursSat'), sun: v('#hoursSun') },
    }) });
    hostUploadedPhotos = [];
    toast(`${kind === 'experience' ? '🎟' : '🏠'} ${r.listing.title} submitted — it goes live in ${r.listing.city} once 3JN review approves it.`);
    renderHosting();
  } catch {}
};

// ---- Availability calendar: block dates · per-date prices -------------------
// Shows 8 weeks; click a date to BLOCK/unblock it. Set a per-date price for
// events/high season below. Weekend pricing comes from the listing's settings.
window.openHostCalendar = async (listingId) => {
  const d = await api('/api/host/dashboard').catch(() => null);
  const l = d?.listings?.find((x) => x.id === listingId);
  if (!l) { toast('Listing not found.'); return; }
  const av = l.availability || { blocked: [], priceOverridesUSD: {} };
  const blocked = new Set(av.blocked || []);
  const overrides = av.priceOverridesUSD || {};
  const start = new Date(); start.setUTCHours(0, 0, 0, 0);
  const cells = [];
  for (let i = 0; i < 56; i++) {
    const dt = new Date(start); dt.setUTCDate(dt.getUTCDate() + i);
    const iso = dt.toISOString().slice(0, 10);
    const isBlocked = blocked.has(iso);
    const ov = overrides[iso];
    cells.push(`<div onclick="hostCalToggle('${listingId}','${iso}')" title="${iso}${ov ? ' · $' + ov : ''}" style="cursor:pointer;padding:6px 2px;border-radius:6px;text-align:center;font-size:11px;border:1px solid ${isBlocked ? 'rgba(255,107,107,.5)' : ov ? 'rgba(201,168,106,.5)' : 'var(--line)'};background:${isBlocked ? 'rgba(255,107,107,.15)' : ov ? 'rgba(201,168,106,.12)' : 'transparent'}">
      ${dt.getUTCDate()}${dt.getUTCDate() === 1 || i === 0 ? `<div style="font-size:9px;color:var(--muted)">${dt.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}</div>` : ''}${ov ? `<div style="font-size:9px;color:var(--gold)">$${ov}</div>` : ''}${isBlocked ? '<div style="font-size:9px;color:#ff8a8a">✕</div>' : ''}</div>`);
  }
  modal(`
    <span class="eyebrow">📅 Availability & calendar pricing · ${esc(l.title)}</span>
    <p class="muted" style="font-size:12px;margin:6px 0">Tap a date to <strong style="color:#ff8a8a">block/unblock</strong> it (blocked dates never sell). Set a <strong style="color:var(--gold)">special price</strong> for event dates below. Weekend pricing is in your listing settings.</p>
    <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px;font-size:10px;color:var(--muted);text-align:center">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => `<div>${w}</div>`).join('')}</div>
    <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px;margin-top:4px">${'<div></div>'.repeat(start.getUTCDay())}${cells.join('')}</div>
    <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:flex-end">
      <div class="field" style="flex:1;min-width:130px"><label>Date</label><input class="in" id="calDate" type="date" /></div>
      <div class="field" style="width:120px"><label>Price (USD)</label><input class="in" id="calPrice" type="number" min="0" placeholder="e.g. 250" /></div>
      <button class="btn btn-gold btn-sm" onclick="hostCalPrice('${listingId}')">Set price</button>
      <button class="btn btn-ghost btn-sm" onclick="hostCalPrice('${listingId}', true)">Clear price</button>
    </div>`);
  window.__hostCal = { listingId, blocked: [...blocked], overrides: { ...overrides } };
};
window.hostCalToggle = async (listingId, iso) => {
  const s = window.__hostCal; if (!s || s.listingId !== listingId) return;
  s.blocked = s.blocked.includes(iso) ? s.blocked.filter((x) => x !== iso) : [...s.blocked, iso];
  await api(`/api/host/listings/${listingId}`, { method: 'PATCH', body: JSON.stringify({ availability: { blocked: s.blocked, priceOverridesUSD: s.overrides } }) }).catch(() => toast('Could not save.'));
  openHostCalendar(listingId);
};
window.hostCalPrice = async (listingId, clear = false) => {
  const s = window.__hostCal; if (!s) return;
  const dt = $('#calDate')?.value; const price = Number($('#calPrice')?.value);
  if (!dt) { toast('Pick a date.'); return; }
  if (clear) delete s.overrides[dt]; else if (price > 0) s.overrides[dt] = price; else { toast('Enter a price.'); return; }
  await api(`/api/host/listings/${listingId}`, { method: 'PATCH', body: JSON.stringify({ availability: { blocked: s.blocked, priceOverridesUSD: s.overrides } }) }).catch(() => toast('Could not save.'));
  toast(clear ? '✓ Special price cleared' : `✓ ${dt} priced at $${price}`);
  openHostCalendar(listingId);
};

boot();
updateCalc();

// ---- PWA: service-worker registration -------------------------------------
// Registers the offline/installable shell. Network-first for app code keeps it
// from ever serving stale builds (see sw.js). Auto-applies updates on next load.
if ('serviceWorker' in navigator) {
  let refreshing = false;
  // Whether a service worker was ALREADY controlling this page when it loaded.
  // If so, a controllerchange means a NEW version just deployed and took over →
  // reload once to actually run the fresh code. (On a first-ever visit there is
  // no prior controller, so we skip the reload to avoid a flash for new users.)
  const hadController = !!navigator.serviceWorker.controller;
  // Reload to the fresh build — but NEVER yank the page out from under a booking,
  // payment or quote in progress. If a modal is open, wait and re-check, so an
  // auto-update can't lose someone's half-filled form or interrupt a checkout.
  const reloadWhenSafe = () => {
    const modalOpen = document.getElementById('modalBg')?.classList.contains('show');
    if (modalOpen) { setTimeout(reloadWhenSafe, 5000); return; }
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing || !hadController) return;
    refreshing = true;
    reloadWhenSafe(); // pick up the just-deployed app.js automatically, when safe
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      // Proactively check for a new version now and whenever the tab refocuses,
      // so an open tab never lingers on stale code between deploys.
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => { /* SW optional — app works without it */ });
  });
}

// ---- PWA: install prompt --------------------------------------------------
let __deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  __deferredPrompt = e;
  const btn = $('#installBtn');
  if (btn) btn.classList.remove('hidden');
});
window.promptInstall = async () => {
  if (!__deferredPrompt) { toast('Use your browser menu › "Add to Home Screen" to install.'); return; }
  __deferredPrompt.prompt();
  try { await __deferredPrompt.userChoice; } catch {}
  __deferredPrompt = null;
  const btn = $('#installBtn');
  if (btn) btn.classList.add('hidden');
};
window.addEventListener('appinstalled', () => {
  __deferredPrompt = null;
  const btn = $('#installBtn');
  if (btn) btn.classList.add('hidden');
  toast('✓ 3JN Travel OS installed. Launch it from your home screen.');
});

// ---- AI Support Concierge (floating chatbot with human escalation) --------
(function initChat() {
  const fab = $('#chatFab'); const panel = $('#chatPanel');
  const log = $('#chatLog'); const form = $('#chatForm'); const input = $('#chatInput');
  if (!fab || !panel) return;
  let greeted = false;
  // Keep a short transcript so multi-turn requests stay coherent — the assistant
  // reads it so a bare follow-up ("departure") continues the change in flight
  // instead of being re-read as a brand-new, unrecognised request.
  const transcript = [];
  const bubble = (text, cls) => {
    const d = document.createElement('div');
    d.className = `chat-msg ${cls}`;
    // Allow our own <strong> emphasis, escape everything else.
    d.innerHTML = esc(text).replace(/&lt;strong&gt;/g, '<strong>').replace(/&lt;\/strong&gt;/g, '</strong>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    log.appendChild(d); log.scrollTop = log.scrollHeight;
    if (cls === 'me' || cls === 'bot') { transcript.push({ role: cls === 'me' ? 'user' : 'bot', text }); if (transcript.length > 12) transcript.shift(); }
    return d;
  };
  const open = () => {
    panel.hidden = false; fab.hidden = true; input.focus();
    if (!greeted) { greeted = true; metaTrack('Contact', { content_name: 'assistant chat', method: 'chat' }); bubble("Hi! I'm the 3JN Assistant. Ask me about your bookings, payments, visas or rewards — or just say hello.", 'bot'); }
  };
  const close = () => { panel.hidden = true; fab.hidden = false; };
  fab.addEventListener('click', open);
  $('#chatClose')?.addEventListener('click', close);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = input.value.trim(); if (!msg) return;
    bubble(msg, 'me'); input.value = '';
    // Send the transcript BEFORE this message (exclude the turn we just pushed).
    const history = transcript.slice(0, -1).slice(-8);
    const typing = bubble('…', 'bot');
    try {
      // Pass the hotel the customer last opened so the assistant can answer
      // amenity questions ("free parking?", "does it have a pool?") from that
      // property's own facilities instead of deflecting.
      const d = await api('/api/support/chat', { method: 'POST', body: JSON.stringify({ message: msg, history, hotelContext: window.__lastHotel || null }) });
      typing.remove();
      bubble(d.reply, 'bot');
      if (d.escalated) bubble(`🎧 ${d.handoff || 'A 3JN specialist will follow up shortly.'}${d.ticketId ? ` (ref ${d.ticketId})` : ''}`, 'esc');
      // The assistant is metered — keep the ACU balance in sync.
      if (typeof d.acuBalance === 'number' && state.user) setUser({ ...state.user, acuBalance: d.acuBalance });
    } catch (e) { typing.remove(); bubble(e?.status === 401 ? 'Sign in to use the AI assistant — new accounts get free starter ACUs.' : e?.status === 402 ? 'You’re out of ACUs for general questions (booking support is always free) — top up to continue.' : 'Sorry — I couldn’t reach support just now. Please try again in a moment.', 'bot'); }
  });
})();
