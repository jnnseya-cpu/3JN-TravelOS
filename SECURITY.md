# Security Policy

3JN Travel OS handles travellers' personal data and payments, so security is
treated as a first-class, continuous concern — not a one-off audit.

## Reporting a vulnerability

Please report suspected vulnerabilities privately to **info@3jntravel.com**
(use the subject line `SECURITY`). Do **not** open a public issue for a security
bug.

Include, where you can: what you found, the steps to reproduce it, the impact
you think it has, and any proof-of-concept. We aim to acknowledge within
**3 working days** and to agree a remediation timeline with you from there.

**Safe harbour:** we will not pursue or support legal action against researchers
who act in good faith — who avoid privacy violations, data destruction and
service degradation, test only against accounts they own, and give us a
reasonable chance to fix an issue before disclosing it.

## What runs automatically

Security is enforced by the pipeline, so a regression can't quietly ship:

| Layer | What it does | When |
| --- | --- | --- |
| **CI tests** (`ci.yml`) | Full suite must stay green | Every push & PR |
| **Dependency audit** (`ci.yml`) | Build fails on any **high/critical** CVE | Every push & PR |
| **Dependabot** (`dependabot.yml`) | Opens auto-fix PRs for vulnerable/outdated deps (and GitHub Actions) | On new CVE + weekly |
| **Semgrep SAST** (`security.yml`) | Static analysis: OWASP Top-Ten, injection, XSS, secrets | Every push/PR + weekly |
| **Gitleaks** (`security.yml`) | Scans the working tree **and full git history** for leaked secrets | Every push/PR + weekly |
| **Deploy gate** (`firebase-deploy.yml`) | Tests must pass before anything deploys | On merge to `main` |

The deploy pipeline only runs on `main`; CI and security scanning run on **every
branch**, so problems are caught before they can ever reach a release.

## One-time settings to enable (free on private repos)

Code can't toggle these — enable them once under **Settings → Code security**:

- **Dependabot alerts** and **Dependabot security updates** — turns on the
  automatic vulnerability-fix PRs that `dependabot.yml` is built to support.
- **Secret scanning** + **push protection** (if your plan includes it) — adds a
  second, server-side net on top of the Gitleaks job and blocks a secret at
  `git push` time.

## Runtime defences already in the application

Defence-in-depth is built into the server, independent of the CI layer above:

- Strict, app-aware **Content-Security-Policy**, HSTS, `X-Content-Type-Options`,
  `X-Frame-Options`, Referrer-Policy and a locked-down Permissions-Policy.
- **Same-origin CORS** — never a wildcard; cross-origin is allowed only for an
  explicitly configured trusted origin.
- **Rate limiting** on auth, live-search and every inbox-emailing endpoint, with
  a real-client-IP resolver behind the trusted proxy.
- A **threat shield** (request inspection + IP quarantine), **bot defence** on
  signup, and **human-verification** challenges.
- **PII encryption at rest** for the durable store, constant-time secret
  comparison for API keys, role-gated admin surfaces, and fail-closed
  credential-gated integrations (a missing key disables a feature, never bypasses
  a check).

## A note on "impenetrable"

No system is impenetrable, and we don't claim it is. The goal of everything above
is **defence-in-depth**: make a breach hard, catch regressions automatically, and
contain the blast radius if an attempt is ever made. Security is maintained
continuously, not declared finished.
