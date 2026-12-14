# Public Beta release owner runbook

Status: preparation only. The reviewed v241 product and CI candidate is committed on local `main` and has not been pushed or deployed; see [RELEASE-READINESS-PLAN.md](RELEASE-READINESS-PLAN.md) for exact commit verification and the limited public GET probe. The frozen commit `e51be2e31a815eb4ef52183bfb5a8934e18b16cb` is the source baseline used by the preparation-overlay mode, not the proposed current candidate. This document does not assert that a Vercel project, production schema, secrets, backups, or approvals have been verified. No production credentials, account, owner dashboard, database operation, or deployment were used while preparing it.

## Hosting boundary and proposed configuration

Repository documentation and the Android TWA identify `https://nschessn.vercel.app` as the intended production origin and describe Vercel + Supabase. That is design evidence only; it does not prove that the Vercel project/domain is active or correctly linked. Confirm the actual Vercel project, team, repository, production branch, domain ownership, and deployment protections in the owner dashboard before release.

The application requires both the static site and Node API functions. The frozen RC's `scripts/build-pages.js` deliberately creates a static-only `dist/` and omits `api/`; its `.github/workflows/deploy-pages.yml` grants Pages deploy permissions and publishes that artifact on pushes to `main`/`master`. GitHub Pages cannot execute the repository's `/api/*` handlers. The prepared change converts this workflow into a read-only static-artifact check; it does not deploy Pages. The owner must also verify in repository Settings that no branch-based Pages publishing remains enabled.

Proposed Vercel project settings, pending owner confirmation:

| Setting | Required value / check |
| --- | --- |
| Repository | This Nschess repository, verified in the Vercel dashboard |
| Root directory | Repository root (`.`), so `api/*.js` are discovered as functions |
| Framework preset | Other / static site with functions |
| Build command | No static-only `build-pages.js` command for production functions |
| Output directory | Do not set to `dist`; that directory intentionally excludes `/api` |
| Install command | `npm ci` if the project build configuration requires dependency installation; verify no build step prunes root API files |
| Node runtime | The prepared candidate declares `engines.node: 24.x` and CI uses Node 24; verify Vercel build and function runtime report Node 24 |
| Production branch | Confirm and protect the intended branch; do not infer from repository default |
| Domain | Verify the approved production domain and TLS in Vercel; docs currently name `nschessn.vercel.app` |
| Routing | Preserve native `/api/<filename>` function routing; do not rewrite API paths to static HTML |

No `vercel.json` or `.vercel/project.json` in the frozen RC proves project binding/configuration. Current Vercel documentation says a root `api/` directory is sufficient for Node.js functions and supports `engines.node` to select a major runtime; project/domain/root/branch settings remain dashboard facts. Do not add a routing config until the owner confirms settings and a preview deployment proves routing. See [Vercel Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js), [Node.js runtime versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions), and [Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-json).

### Known API mismatch

The client calls `/api/auth-config`, `/api/health`, `/api/leaderboard`, and `api/account-delete`; corresponding handlers exist in the RC. The legacy Admin UI refers to `/api/admin/session`, `/api/admin/login`, `/api/admin/bootstrap`, `/api/admin/logout`, and dynamic `/api/admin/<action>` routes, but the RC contains no `api/admin/*` handlers. The prepared candidate disables the Admin panel, rejects direct `#admin` routing, and omits its deferred initialization; it does not create fake endpoints or claim that an admin authorization system exists. The public beta release boundary excludes Admin. The owner must verify this disabled candidate is the one deployed.

### Pages and CI deployment collision

`deploy-pages.yml` in the candidate no longer grants `pages: write`/`id-token: write` or invokes Pages deployment actions; it only verifies a static artifact. However, a read-only GitHub settings check on 2026-10-20 found Pages actively built in legacy mode from branch `main`, path `/`, at `https://nschess.github.io/Nschessn/` (HTTPS enforced, no custom domain). Branch-based publishing is therefore still enabled independently of this workflow and can publish when `main` changes. The owner must disable branch publishing or record that this static-only site is intentionally isolated and acceptable. GitHub documents Pages Actions deployments as requiring Pages write and OIDC permissions; verify the repository configuration directly ([GitHub custom Pages workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)).

The candidate `verify.yml` uses Node 24 and adds network-stubbed API plus Admin route regressions. Its live `stability-gate` performs one environment validation and then invokes the already-guarded matchmaking runner with `--environment-preflighted`, avoiding the `test:matchmaking-live` npm alias that would run the reset/preflight a second time. No live job was run in this preparation. A read-only GitHub settings check on 2026-10-20 found `main` unprotected, `staging` with one required reviewer and a branch policy, and `Production`/`Preview` without environment protection rules; administrators may bypass configured environment protection. The latest listed staging deployment was successful but came from `codex/play768-staging-fix` at `04e463a1f14c271f7b4bd5e9e54912c0a27be52d` and had no environment URL in its status. It is not evidence for this RC. Required-check selection, candidate-specific hosted CI status, secret availability, and release-owner approval remain unverified.

No staging URL or configured E2E target was present in the tracked release configuration or local E2E settings on 2026-10-20. Do not run account-resetting live acceptance until the owner supplies the verified staging project/domain and confirms disposable accounts and cleanup.

## Environment and authentication contracts

Configure values only in the Vercel project's protected environment-variable settings; never commit them or put server-only credentials into browser variables.

| Variable | Scope | Contract |
| --- | --- | --- |
| `SUPABASE_URL` | Vercel server/runtime | HTTPS URL for the approved production Supabase project |
| `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY` | Vercel server/runtime | Public client key matching the same project; the browser receives it through `/api/auth-config` |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Vercel runtime | Required by the frozen RC account-delete endpoint; never exposed by `auth-config`, static assets, logs, or browser bundles |
| `AUTH_SITE_URL` | Vercel server/runtime | Exact canonical production origin, no path/query |
| `AUTH_REDIRECT_ORIGINS` | Vercel server/runtime | Comma-separated, explicit reviewed origins only; no broad wildcard |

The checked-in `.env.example` and Google OAuth guide document `https://nschessn.vercel.app` and the Supabase callback currently written there, but production project identity and provider configuration must be checked directly by the authorized owner. Confirm Supabase Auth **Site URL**, exact allowed redirect URLs, Google authorized origin/redirect URI, and that production OAuth returns to the canonical origin with `/?auth=oauth`. Do not add preview wildcards. `/api/auth-config` must return `Cache-Control: no-store` and only the public URL/key plus trusted origins.

Do not paste any credential into this repository, a report, issue, chat, command output, or release evidence file. Record only boolean owner attestations in the optional gate evidence JSON described below.

## Deterministic local release gate

Run from the reviewed release-preparation checkout using Node 24:

```powershell
node scripts/public-beta-release-gate.cjs --prepared-candidate
```

The gate requires the exact RC SHA underneath the preparation, applies only enumerated review-owned overlays to a temporary archive (never to the working tree), requires Node 24, runs site/build/asset/API syntax and network-stubbed route contracts, checks Admin reachability, package/CI runtime declarations, required API routes, Pages deployment permissions, migration inventory and manifest coverage, and lists missing external release evidence. It never reads local environment values, performs network calls, calls Supabase, mutates migration history, or touches the working tree. It removes only its uniquely created temporary archive directory. Without `--prepared-candidate`, it audits the untouched frozen source and is expected to identify known RC gaps.

After creating a reviewed checkpoint commit descended from the frozen RC, validate that exact committed tree (not the dirty worktree) with:

```powershell
node scripts/public-beta-release-gate.cjs --committed-candidate
```

This mode archives `HEAD` and refuses to run candidate checks unless the frozen RC is an ancestor. It reads the migration manifest only from that archived commit, so unrelated working-tree files cannot satisfy or alter the committed-candidate result. The gate remains read-only; a blocked Node runtime or unverified owner evidence remains blocked after commit.

Production-only evidence can be supplied as a local, non-secret JSON file outside the repository:

```powershell
node scripts/public-beta-release-gate.cjs --evidence C:\secure-local-path\nschess-release-evidence.json
```

The JSON must be an object containing only boolean properties. Accepted property names are: `hostingProjectAndDomainVerified`, `productionApiSmokeVerified`, `productionSupabaseAuthVerified`, `productionEnvironmentVerified`, `productionSchemaReadOnlyMatch`, `schemaCleanReplayAndUpgradeRehearsed`, `migrationSequenceApproved`, `backupAndRestoreDrillVerified`, `githubPagesSettingsVerified`, `ciNode24AndProtectionVerified`, `adminApiScopeResolved`, `releaseScopeVersionApproved`, `thirdPartyLicensingVerified`, and `releaseOwnerApprovalRecorded`. `hostingProjectAndDomainVerified` covers the active Vercel project/team/repository, production domain and ownership, root directory, production branch, and deployment target. `ciNode24AndProtectionVerified` covers CI runtime and branch/deployment protections. `releaseScopeVersionApproved` requires the product owner to confirm the intended release version and feature scope; the supplied recovery ZIP is v240, the local candidate is v241, and the complete v254 source is not in that ZIP. `thirdPartyLicensingVerified` requires a human review of the actual shipped assets and referenced services, including the mirrored Stockfish corresponding-source package, its applicable license terms, and the provenance/rights items in the asset ledger. `true` means an owner has completed and recorded that check; it is not cryptographically verified by the gate. Do not include secrets, user identifiers, database URLs, full SQL output, or generated evidence artifacts. Missing/false evidence blocks readiness.

The offline/read-only jobs in `.github/workflows/verify.yml` should pass on the exact candidate under Node 24. This list mirrors both the static and browser regression jobs; it deliberately excludes the live staging Stability Gate described below:

```powershell
npm ci
npm run test:e2e-safety
npm run test:social-search-privacy
npm run test:player-progression
npm run test:supabase-logical-recovery
npm run test:learning-security
npm run test:daily-loop
node scripts/verify-site.js
node --check api/_supabase.js
node --check api/auth-config.js
node --check api/health.js
node --check api/leaderboard.js
node --check api/account-delete.js
node scripts/public-admin-beta-regression.cjs
node scripts/api-release-regression.cjs
node scripts/auth-logout-regression.js
node scripts/build-pages.js
node scripts/check-deploy-assets.js dist
npx playwright install --with-deps chromium
npm run test:accessibility
npm run test:training-hub-browser
node scripts/public-admin-beta-browser-regression.cjs
npm run test:multiplayer
node scripts/review-fullscreen-regression.js
```

The separate CI `stability-gate` job runs `npm run test:environment` and then `node scripts/e2e-runner.cjs matchmaking --required --environment-preflighted`. Its preflight provisions/resets disposable accounts and social/game rows. Do not run that job or `test:matchmaking-live` locally without release-owner authorization, verified staging project identity, disposable-account confirmation, and cleanup. No production E2E or privileged credential is part of the local release gate.

## Production schema compatibility and migration reconciliation

The exact committed migration inventory and dependency notes are in [PRODUCTION-SCHEMA-COMPATIBILITY.md](PRODUCTION-SCHEMA-COMPATIBILITY.md). Production has not been inspected. Before SQL rollout, an authorized database owner must capture a read-only schema/ACL/policy inventory and compare it to that manifest, then rehearse both a clean install and the actual production upgrade path on a sanitized non-production clone.

Important: this repository has six duplicate eight-digit migration version prefixes (`20260812`, `20260819`, `20260821`, `20260908`, `20260914`, `20260921`). Some same-prefix files have semantic dependencies that cannot safely be inferred from filename order. Do **not** run `supabase db push`, `supabase migration up`, `supabase migration repair`, or bulk-apply all pending migrations. Do not repair production history during this release. A DBA must approve a one-by-one explicit order and reconcile which already-applied definitions/objects exist before any execution. Never apply unrelated/untracked P0 migrations as part of this candidate.

The historical `20260921_daily_puzzle_trust_boundary.sql` still inserts three legacy development fixtures because its migration history may already be applied. Before exposing this app, the complete approved order must include `20261021_daily_puzzle_disable_development_seed.sql`; it validates the exact fixture content and disables only those three catalog rows while preserving their rows and all assignments. It does not revoke assignments already issued. Deterministic offline tests read `scripts/fixtures/daily-puzzle-development.json` and do not require database seed rows. Review `DAILY-PUZZLE-PRODUCTION-CATALOG.md` before enabling any production Daily content.

Suggested owner workflow (commands are examples for an isolated, reviewed clone only; they are not authorization to access production):

1. Capture provider backup/PITR status, retention window, restore point, and a named operator; perform and document a restore drill on a sanitized clone.
2. Export production schema metadata read-only through an approved owner connection. Compare required objects, column types/defaults, constraints, indexes, triggers, function bodies/config, grants, effective `PUBLIC`/`anon`/`authenticated`/`service_role` privileges, RLS flags, and policies against the manifest.
3. On a dedicated non-production clone, rehearse clean install and upgrade from a sanitized copy of the current production schema. Preserve data and validate all feature suites; do not use production credentials in CI/local shells.
4. Resolve duplicate migration versions with an approved, documented explicit sequence. Do not renumber files already applied anywhere and do not mutate the history table to suppress discrepancies.
5. Confirm the latest Daily Puzzle fixture-retirement migration is included and validate its exact-key guard in the disposable rehearsal. Keep the app unavailable until the approved sequence completes and the enabled catalog is reviewed.
6. Approve maintenance/rollout window and a forward-fix owner. Deploy the app only after schema is compatible. For additive dependencies, apply only the explicitly approved migrations in dependency order; verify object/grant/policy state after each boundary.
7. Run post-deployment health/auth/account/API smoke checks and observe database/auth/error metrics. If application health fails, roll back the application to the last compatible deployment only if schemas are backward-compatible. If database corruption or incompatible migration state is suspected, stop writes and let the named DBA restore from the approved PITR/backup or execute a separately reviewed forward repair.

There is no safe generic SQL rollback for these stateful, forward-only migrations. Do not drop tables/functions, reverse security grants, or edit migration history as an emergency response. The restore decision, downtime authority, data-loss window, and rollback operator must be agreed before rollout.

## Release approval checklist

- [ ] Vercel project/repository/root/domain/Node 24/runtime and production branch verified by owner.
- [ ] GitHub Pages auto-deployment conflict removed or explicitly isolated from the production origin.
- [ ] `/api/admin/*` route scope decided and enforced.
- [ ] Production API environment names/scopes checked without exposing values; no server key in browser or build artifacts.
- [ ] Supabase project identity, Auth Site URL, redirect allowlist, OAuth provider callback, RLS and effective RPC ACLs verified.
- [ ] Read-only production schema manifest matches; DBA has approved duplicate-prefix reconciliation and clean-install/upgrade rehearsal.
- [ ] Backup/PITR retention and successful restore drill recorded; named incident/rollback owner and recovery time/data-loss objectives approved.
- [ ] Node 24 CI passed on the exact release commit; branch protection, required checks, deployment approval, and latest CI run verified.
- [ ] Product owner approved the exact release version and feature scope; the v240 recovery ZIP and v241 local candidate are not represented as the missing full v254 source.
- [ ] Human licensing review cleared the release's shipped assets and external services; the Stockfish corresponding-source package and asset provenance/rights checks are complete.
- [ ] Vercel preview proves static routes, Node API routes, auth callbacks, and API cache headers; production domain smoke is owner-approved.
- [ ] Existing guarded non-production acceptance is current and fixture cleanup is recorded; do not re-run destructive setup unless necessary/authorized.
- [ ] Release/rollback window and monitoring owners approved.

Current status is **BLOCKED / NOT VERIFIED** until the owner evidence is established. This is a handoff checklist, not a deployment authorization.
