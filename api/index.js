// Vercel Serverless Function entry.
//
// Exposes the full Express API on the SAME Vercel deployment as the frontend,
// so `/api/*` works with no separate backend host. Vercel routes `/api/*` here
// via vercel.json; the static frontend is served by Vercel's CDN from frontend/.
//
// IMPORTANT: depending on the rewrite, Vercel may hand the function a URL with
// the `/api` prefix stripped (e.g. `/plan` instead of `/api/plan`). We normalise
// it back so the Express routes (defined as `/api/...`) always match — and we
// guarantee a JSON response even if anything throws.
//
// EXCEPTION — SEO/marketing routes that Express serves at their REAL path (no
// `/api` prefix): /sitemap.xml, /robots.txt, the RSS feeds, the destination and
// route landing pages, the trust page, and the Google Search Console HTML-file
// verification. These are routed to this function by vercel.json but must reach
// Express unprefixed, or the sitemap and every organic landing page would 404 in
// production. Keep this list in sync with the matching rewrites in vercel.json.

// SERVERLESS RESILIENCE (Vercel): the app starts a background store-load +
// Firebase RTDB connection at import. If that connection rejects on a cold start
// (e.g. a credential/token hiccup), the unhandled rejection crashes the whole
// function process — which Vercel surfaces as an opaque 500 FUNCTION_INVOCATION_FAILED
// with NO response body, even though every HTTP route is otherwise healthy.
// Catch these at the process level so the function stays up and each request is
// still served by Express (its own error middleware handles per-request errors).
if (!globalThis.__3jnFnGuards) {
  globalThis.__3jnFnGuards = true;
  process.on('unhandledRejection', (reason) => {
    console.error('[fn] unhandledRejection (contained):', (reason && reason.message) || reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[fn] uncaughtException (contained):', (err && err.message) || err);
  });
}

// Paths Express owns at their non-`/api` path — passed through untouched.
function isSeoPassthrough(pathOnly) {
  return (
    pathOnly === '/sitemap.xml' ||
    pathOnly === '/robots.txt' ||
    pathOnly === '/blog.xml' || pathOnly === '/rss.xml' || pathOnly === '/feed.xml' ||
    pathOnly === '/why-3jn' ||
    pathOnly === '/destinations' || pathOnly.startsWith('/destinations/') ||
    pathOnly === '/flights' || pathOnly.startsWith('/flights/') ||
    pathOnly === '/blog' || pathOnly.startsWith('/blog/') ||
    /^\/google[0-9a-f]+\.html$/i.test(pathOnly)
  );
}

// Lazily import the Express app on the FIRST request instead of at module load.
// A failure here (a module throwing while it initialises on Vercel's runtime) is
// then CAUGHT and returned as a readable JSON error with the real stack — instead
// of crashing the whole function into an opaque 500 FUNCTION_INVOCATION_FAILED that
// hides the cause. nft still statically traces this string-literal dynamic import,
// so the full backend is bundled. Deferring init also keeps cold start lean.
let appPromise;
function loadApp() {
  if (!appPromise) appPromise = import('../backend/src/server.js').then((m) => m.app);
  return appPromise;
}

export default async function handler(req, res) {
  let app;
  try {
    app = await loadApp();
  } catch (err) {
    // The backend failed to initialise — surface the ACTUAL reason (this is what
    // was invisible behind FUNCTION_INVOCATION_FAILED) so it can be diagnosed.
    appPromise = undefined; // let the next request retry a fresh load
    console.error('[fn] app init failed:', err && err.stack || err);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      error: 'app-init-failed',
      message: String((err && err.message) || err),
      where: String((err && err.stack) || '').split('\n').slice(0, 6).join(' | '),
    }));
    return;
  }
  try {
    if (req.url) {
      const pathOnly = req.url.split('?')[0];
      if (!pathOnly.startsWith('/api') && !pathOnly.startsWith('/shared') && !isSeoPassthrough(pathOnly)) {
        req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
      }
    }
    return app(req, res);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'function-error', message: String((err && err.message) || err) }));
  }
}
