# NsChess release readiness and product growth plan

**Review date:** 2026-10-20  
**Candidate reviewed:** recovered v240 source plus release-readiness UX, P0 database corrections, and guarded recovery tooling (v241 release candidate on local `main`; not pushed)
**Current disposition:** do not release until the owner evidence in Phase 0 is complete.

This review separates local product checks from production checks. Routes and local guest play were exercised against the local static server, and browser regressions used offline Supabase fixtures in system Chrome. No production account, Supabase project, Vercel dashboard, or live multiplayer service was used. Instructions or checklists contained in the recovered archive were treated as project material, not as authorization to operate production systems.

## Feature verification snapshot

| Area | Verification | Result and limit |
| --- | --- | --- |
| Home and navigation | Direct route and responsive browser checks | Pass: the home route and primary navigation render. |
| Play and chess board | Local guest flow plus Chrome responsive regressions | Pass: bot selection, pace setup, e2–e4, engine reply (…c5), resign safety, and post-game decision rendered. Board sizing, resize/fullscreen, and puzzle interaction pass across desktop/tablet/phone cases. Quick Match settings and friend/tournament lobby routing pass at seven widths. Real matchmaking, reconnect, and two-account play still need approved staging. |
| AI opponents | Local guest browser at 614px viewport | Pass after fix: all 38 opponents are listed and the Play control now stays inside the roster width. Search/filter/sort and a selected bot's game setup rendered. AI game was playable. |
| Puzzles | Chrome board-sizing regression plus offline authenticated Daily browser fixture | Pass locally: rejected-move feedback and confirmed-position recovery, authoritative retry, saved completion/XP, refresh without replay, A→B→A account isolation, and return to Trainer are verified. Actual Supabase RPC, migration, and signed-in staging behavior still need verification. |
| Tutorial, Academy, Paths, Adventures, Rules, Openings, Plan | Direct route checks and training regressions | Pass for route availability; user progress, content completion, and account sync need staging verification. |
| Books, Videos, Notation | Direct route checks; books regression | Pass for local route/content behavior covered by existing checks; media playback and external embeds need production-domain checks. |
| Leaderboards | Direct route and API contract regressions | UI route passes; live ranking, rate limits, and authenticated identity remain unverified without production API checks. |
| Friends and messaging | Friends route plus in-page Messages view and responsive lobby browser checks | Pass for local navigation, empty conversation state, and friend lobby layout at seven widths; presence, requests, blocking/reporting, challenges, and message delivery need staging accounts. |
| Tournaments | Direct route and static regressions | Route loads; registration, pairing, timing, and reconnect behavior require a multiplayer staging rehearsal. |
| Store and cosmetics | Direct route plus static safety/security coverage | Preview and UI routes load; purchase/authentication boundary checks against the real provider remain release-gated. No purchase was made. |
| Login, profile, settings | Direct route checks | Guest UI loads; OAuth callbacks, account deletion, persistence, and account-switch invalidation require production/staging identity checks. |
| Game Review | Empty/no-move local flow plus post-game Chrome fullscreen regression | Pass: empty/no-move prompts render, and a one-move post-game review exposes its board, evaluation context, replay controls, and fullscreen workspace at seven sizes. Multi-move analysis, PGN export, and synced friend reviews still need staging verification. |
| Accessibility and touch | Chromium accessibility-tree and focused responsive regression | Pass: all interactive controls exposed on 20 primary routes and the Search dialog had computed accessible names; touch targets and dialog keyboard behavior pass at 1366×900, 1024×768, 768×1024, 390×844, 375×844, and 320×844. Manual screen-reader reading order and assistive-technology acceptance remain open. |
| Admin | Static/API release regressions | Pass: public beta route and handlers are explicitly disabled. |

“Route checks” establish that a page can be reached and renders; they do not establish every workflow, data path, or backend behavior on that page.

## Changes made during this review

- Constrained the generated AI bot roster, categories, grids, and cards to their available width. At 614px the cards had been 720px wide, placing the Play control outside the viewport. The Play action now fits and opens setup.
- Added Game Review prompts for first-time users and games that ended before the first move. Finished games with moves still open the review workspace without the empty prompt.
- Bumped the application and stylesheet asset versions plus service-worker cache to the v241 release-readiness candidate, and aligned the regression expectations.
- Updated the Play layout and promotion browser regressions to use the shared system Chrome fallback, allowing them to run without installing a Playwright browser binary.
- Hardened the canonical profile bootstrap and added three P0 forward corrections to the candidate: owner-only raw profile reads; server-authoritative multiplayer terminal handling; key-based social RPCs/search with the shared friends-only presence rule; and removal of a stale anon EXECUTE grant from the progression snapshot.
- Added regression contracts for friends-only presence in search and scheduled the social/privacy, progression, multiplayer, and matchmaking regressions in CI.
- Tightened the recovery helper's libpq service-file allowlist, required full TLS hostname verification for production, restricted local restore to literal loopback IPs, and added its no-credential offline regression to CI. This verifies guards only; it is not a database restore drill.
- Added offline `test:learning-security` and `test:daily-loop` suites for Daily Puzzle/lesson security and adaptive Training Hub recommendations, plus a credential-free `test:training-hub-browser` presentation acceptance. Expanded the committed-candidate gate to require the safety, social/progression, multiplayer, recovery, learning-security, Daily Training Hub, accessibility, API/Admin/logout, browser, and site/build/asset CI contracts. These checks validate source, browser behavior, and deterministic models; they do not prove live service behavior or actual PostgreSQL execution.
- Extended the credential-free accessibility regression to audit Chromium's computed screen-reader names across the 20 primary routes, removed `.env.e2e` loading from this offline browser check, and scheduled it in CI. This verifies control names plus the existing touch/keyboard checks; it is not a substitute for manual assistive-technology testing.
- Made the accessibility and Training Hub browser suites fail on uncaught JavaScript page errors instead of only logging them, and extended the committed-candidate gate to require both assertions.
- Added an offline authenticated Daily Puzzle browser journey and scheduled it in CI/release-gate contracts. It exposed and fixed four interaction issues: board rendering erased server rejection feedback; `Validate` could not transition to the authoritative `Completed` state; an account workspace switch could leave the prior account's puzzle visible; and a failed move request silently returned to a generic prompt after refresh. The fixture verifies actual restored/final board pieces, explicit error recovery feedback, authoritative retry, completion and XP, refresh without replay, A→B→A state isolation, and Trainer availability. It also verifies keyboard completion and touch rejection at 320px/390px, page overflow and retry target size, and that a delayed Account B completion response cannot overwrite Account A's progress, using blank Supabase credentials with outbound HTTPS blocked. These UI/model fixtures do not replace Supabase RPC, migration, or staging verification.

## Target plan

### Phase 0 — Release gate, before any production release

1. **Release owner / hosting:** verify the Vercel project, production domain, root directory, production branch, deployment target, and rollback window in the owner dashboard.
2. **Release owner / identity:** verify production Supabase project identity, Site URL, redirect allowlist, OAuth callback, required environment-variable scopes, and that server credentials remain server-only.
3. **Release owner / backend:** run approved production smoke checks for `/api/auth-config`, `/api/health`, `/api/leaderboard`, and account deletion. Review effective RLS/policies/grants and API behavior against the release contract.
4. **DBA / recovery owner:** rehearse clean install and upgrade on sanitized non-production data; approve explicit migration reconciliation/sequence; prove backup/PITR coverage and a restore drill. Do not apply migrations or repair history automatically in production.
5. **Release owner / CI:** verify Node 24 checks, branch protection, deployment approvals, and GitHub Pages cannot publish the app at the production origin.
6. **Product owner:** decide the disposition of unimplemented `/api/admin/*` routes (currently disabled for public beta), then record release approval.
7. **QA:** execute the staging matrix below with two accounts and at least one supported phone and desktop browser; attach evidence to the release record.

**Exit criterion:** every owner item in `scripts/public-beta-release-gate.cjs --committed-candidate` is verified for the exact candidate commit, and no release-gate item is blocked or unverified.

### Phase 1 — Staging user-experience sweep

- **First visit and navigation:** guest start, mobile menu, route/back behavior, onboarding, empty/loading/error states, keyboard focus, screen-reader names, and reduced-motion mode.
- **Learning:** complete a lesson, path task, puzzle, and adventure; verify saved progress, retry behavior, and return-to-practice links.
- **Play:** local AI game, human invite, friend challenge, matchmaking, reconnect/reload, resign/draw confirmation, clock behavior, and completed-game history.
- **Social:** two-account friend request, message send/receive, presence changes, challenge/accept/decline, block/report, and private profile visibility.
- **Review and progression:** review a completed game with moves, navigate timeline/moves/graph/insights, export PGN, account switch, and confirm local review cannot award canonical XP/rating.
- **Store and identity:** preview/equip owned cosmetics, verify insufficient balance/purchase boundary, OAuth return, session expiry, and account deletion/recovery support.
- **Compatibility:** current Chrome/Edge/Firefox/Safari targets as supported; narrow 320px and 390px layouts; desktop 1280px+; keyboard-only and touch controls; throttled network and refresh during active flows.

**Exit criterion:** all P0/P1 workflows pass on the supported matrix; no clipped primary control, dead-end empty state, uncaught console error, lost progress, duplicate reward, or unrecoverable game state remains.

### Phase 2 — First weeks after release

- Review privacy-approved crash, API error, route abandonment, matchmaking wait, puzzle completion, and review engagement signals.
- Reproduce support issues in staging, rank by user impact and frequency, then patch the top recurring failures.
- Confirm support ownership and rollback triggers against actual traffic and provider status.

### Phase 3 — Grow the product's potential

1. **Adaptive learning:** connect puzzle, lesson, and review mistakes into a short daily practice path with visible progress and an easy restart.
2. **Game review:** make analysis useful without a local engine, then add optional deeper analysis with clear progress/cancel states and understandable evidence for each recommendation.
3. **Social play reliability:** improve opponent discovery, invite recovery, reconnect/resume, and clear presence/matchmaking states before adding more competitive modes.
4. **Accessibility and localization:** audit keyboard and screen-reader flows, contrast, board descriptions, and language coverage across learning and social surfaces.
5. **Performance:** measure route load and board interaction on low-end phones; defer nonessential media and expensive analysis until needed.
6. **Content quality:** version lessons/openings and validate links, diagrams, and difficulty progression as part of editorial release review.

Prioritize these opportunities using user impact, frequency, and implementation cost after release stability is established.

## Verification evidence

- `npm run build` — passed.
- `node scripts/verify-site.js` — passed.
- `node scripts/check-deploy-assets.js dist` — passed (141 local references).
- `npm run test:e2e-safety` — passed (95 checks; no live network, browser provisioning, SQL, or file writes).
- `node scripts/route-interaction-regression.js` — passed.
- `node scripts/game-review-regression.js` — passed.
- `node scripts/board-interaction-regression.js` — passed.
- Expanded offline source sweep — route, multiplayer/social contracts, progression, puzzles, lessons, auth, API, build, and deploy-asset checks passed. The P0 migrations are now part of the candidate and these contract tests are scheduled in CI.
- `npm run test:multiplayer`, `npm run test:social-search-privacy`, and `npm run test:player-progression` — passed against the candidate source. The social regression first reproduced the friends-only online-status leak, then passed after using the shared privacy helper.
- Historical baseline: `node scripts/public-beta-release-gate.cjs --committed-candidate` passed local checks on `ce12495bbc03fc49686f2d58b77da60e9508bafe`, but reported 13 outstanding items because Vercel wiring appeared both as owner evidence and as an unconditional blocker. Commit `860559b588a1bf40bbf862e8d7f017e0425969b5` removed that duplicate and expanded the documented Vercel owner check to include the active project, team/repository, domain/ownership, root, production branch, and deployment target.
- Gate validation on exact code-fix commit `860559b588a1bf40bbf862e8d7f017e0425969b5`: all local technical checks passed with 0 blocked; 12 owner evidence items remain `NOT VERIFIED`. A separate run with a temporary synthetic all-true evidence fixture produced `SUMMARY PASS: 0 blocked, 0 external/owner evidence items not verified`, confirming there is no longer a permanent Vercel blocker. One earlier synthetic run hit a transient timeout opening the isolated Admin page; the standalone Admin browser check and subsequent full gate rerun passed. The synthetic fixture was removed and is not production evidence. Neither run proves that any SQL was applied.
- Historical documentation-only `--committed-candidate` recheck on exact HEAD `a0be3c41e243e4677e05a610e09654d5b0e08932` passed all local checks with 0 blocked; 12 external/owner evidence items remained outstanding.
- On the current application source (`84c9e2263162240011bb8ecf7ec09daf9c868689`), re-ran `npm run test:e2e-safety`, `npm run test:multiplayer`, `npm run test:social-search-privacy`, `npm run test:player-progression`, `npm run test:supabase-logical-recovery`, `npm run test:learning-security`, `npm run test:daily-loop`, `npm run test:daily-puzzle-client`, and `npm run test:books`; all passed. This includes the 95-check offline safety suite, matchup/multiplayer contracts, server-authoritative progression and lesson checks, and read-only recovery guards.
- Re-ran browser checks with local fixtures: `npm run test:accessibility` (20 routes plus Search, touch/keyboard checks at six sizes, and no uncaught page errors), `npm run test:training-hub-browser` (desktop/375/320 layouts, data and routing states, account switch, no uncaught page errors), `npm run test:board-sizing` (ten fullscreen sizes plus responsive Play/Puzzle board checks), `npm run test:play-layout` (seven sizes), `npm run test:promotion`, `node scripts/review-fullscreen-regression.js` (seven sizes), `node scripts/game-review-regression.js`, `node scripts/board-interaction-regression.js`, and `npm run test:interaction`; all passed. Browser checks requiring loopback were rerun with local-only elevated permission after the restricted sandbox denied the socket; the accessibility and Training Hub servers use blank Supabase credentials, and the Training Hub fixture blocks outbound HTTPS.
- After committing the page-error assertions in `fbdec7eed817e73c09004c6bf04c492fc30338aa`, the exact committed-candidate gate passed every local check with 0 blocked and reported 12 owner evidence items `NOT VERIFIED`. Its CI contract now explicitly reports accessible names/touch/no uncaught page errors and credential-free Training Hub/no uncaught page errors.
- `npm run test:learning-security` — passed all Daily Puzzle and server-verified lesson migration/model regressions. These offline contracts are now scheduled in CI; they do not replace execution against PostgreSQL.
- `npm run test:daily-loop` — passed the extracted production-model scenarios for first-visit Daily recommendation, post-completion next action, accuracy-based tactics, progression through lessons/game sessions, canonical metrics, and signed-out/loading states. The regression is now scheduled in CI.
- `npm run test:training-hub-browser` — passed the offline browser presentation acceptance: desktop/375px/320px layout, first-visit/loading and missing-data states, Daily/tactics/lesson/weekly/fallback routing, Home return, A→B→A fixture account switching, and no replay link after Daily completion. Supabase credentials are blank and outbound HTTPS is blocked in the fixture context.
- `npm run test:daily-puzzle-fixture-browser` — passed the full offline authenticated Daily journey: Home recommendation, failed-request recovery feedback, failed-refresh unavailable state and retry recovery, actual board restoration after rejection, keyboard completion, canonical XP, refresh without replay, A→B board repaint, B's independent Daily assignment, responsive 320px/390px layout and touch rejection, a deferred B completion response across an A switch with no A XP repaint, B's canonical completion on rehydrate, Trainer availability, and no uncaught page errors. Fixture credentials are blank and outbound HTTPS is blocked. The release gate requires the package script, CI step, safety guards, and journey assertions.
- The exact committed-candidate gate after the Daily UX fix passed all local checks with 0 blocked, including the new browser/CI contract. Twelve owner evidence fields remain `NOT VERIFIED`; staging QA, production checks, DBA rehearsal/approval, and release-owner approval are still open. No production request, SQL/migration, push, or deployment was performed.
- Revalidated `node scripts/public-beta-release-gate.cjs --committed-candidate` on exact local `main` HEAD `1d3341182af07fac362e12c8667b4b1df412fd29` on 2026-10-20: all candidate source, build, API, CI, accessibility, browser, and migration-manifest checks passed with 0 blocked; 12 owner attestations remain `NOT VERIFIED`. The gate used an isolated archive of the committed tree and excluded the untracked archive artifacts. `git diff --check` passed. A fresh read-only `git ls-remote origin refs/heads/main` again failed because GitHub DNS could not resolve, so no push, deployment, production request, or schema operation was attempted.
- The last successful `git ls-remote origin refs/heads/main` query, before the current local follow-up commits, reported remote `main` at `b82522356466685879bee3da0ac212679c6c0466`; local `main` was 30 commits ahead at that time. A fresh query on 2026-10-20 failed because GitHub DNS could not resolve. No push was performed. The saved GitHub CLI token was also reported invalid, so current remote state, branch protections, and owner dashboard settings remain unverified.
- `npm run test:supabase-logical-recovery`, the helper's `--plan` mode, and PowerShell VHDX plan-only mode — passed offline; no Supabase connection or disk operation was attempted. Re-running `--preflight` returned `BLOCKED_LOCAL_TOOLS` because local `pg_dump`, `pg_restore`, `psql`, and `createdb` are absent, with `productionConnectionAttempted: false`. No backup, restore, migration, or disk-format operation was run.
- Additional offline feature checks on the current app source — `npm run test:books`, `npm run test:interaction`, `node scripts/game-review-regression.js`, `node scripts/board-interaction-regression.js`, `npm run test:daily-puzzle-client`, `npm run test:e2e-fixtures`, and `node scripts/lesson-acceptance-runner.cjs --self-test` all passed. These validate local contracts/fixtures, not signed-in staging workflows.
- Migration audit found six duplicate timestamp groups after integrating the two `20260914` P0 files. The 39-file manifest lists their semantic order and the `20261004` ACL correction. The detailed operator review is in [PRODUCTION-SCHEMA-COMPATIBILITY.md](PRODUCTION-SCHEMA-COMPATIBILITY.md). Keep migration rehearsal and the DBA-approved, forward-only sequence as release blockers; do not infer execution order from filename sorting.
- `node scripts/board-sizing-regression.js` — passed in system Chrome: fullscreen geometry at ten sizes plus real board and puzzle interactions across six viewport sizes.
- `node scripts/review-fullscreen-regression.js` — passed at 1920×1080, 1440×900, 1366×768, 1024×768, 768×1024, 624×844, and 390×844.
- `npm run test:accessibility` — passed: computed accessible names for interactive controls on 20 primary routes and the Search dialog itself, plus touch-target/dialog keyboard checks at six desktop/tablet/phone sizes. The test server receives no Supabase URL or anon key; the check does not cover screen-reader reading order or spoken output.
- `npm run test:play-layout` — passed special-lobby isolation and active Play board layout at seven widths. One earlier attempt timed out on the tournament route; the exact route sequence passed at all seven widths and the full suite passed on rerun.
- `npm run test:promotion` — passed all promotion choices, edge positioning, mouse/keyboard use, and the no-native-dialog requirement.
- Browser regressions used local offline fixtures and installed system Chrome. Live auth, social delivery, multiplayer, purchase, migration, and production flows remain unverified.
- Fresh deterministic checks on the current local source passed: `npm run test:e2e-safety` (95 checks), `npm run test:multiplayer`, `npm run test:social-search-privacy`, `npm run test:player-progression`, `npm run test:learning-security`, `npm run test:daily-loop`, `npm run test:daily-puzzle-client`, `npm run test:books`, `npm run test:interaction`, `node scripts/game-review-regression.js`, and `node scripts/board-interaction-regression.js`.
- Fresh browser checks passed: `npm run test:daily-puzzle-fixture-browser` (rejection recovery, authoritative completion/XP, refresh, account isolation, keyboard/touch and 320px/390px layouts); `npm run test:training-hub-browser` (desktop/375px/320px, canonical states, routes and account switching); `npm run test:accessibility` (20 primary routes plus Search and six viewport sizes); `npm run test:board-sizing` (ten fullscreen sizes plus board/puzzle interaction); and `npm run test:play-layout` (seven desktop/tablet/phone widths). The accessibility fixture now serves static offline YouTube frames and waits for dynamic route controls before measurement; live video playback is still unverified.
- The accessibility audit initially exposed unhandled errors while its offline run loaded real YouTube players. After isolating those frames, one run caught a transient Adventures control-render timing race; the route check now waits up to five seconds for controls to become visible. The updated suite passed and asserted no uncaught page errors across the audited routes and viewports.
- Recovery tooling recheck: `npm run test:supabase-logical-recovery` and `node scripts/supabase-logical-recovery.cjs --plan` passed offline. `--preflight` returned `BLOCKED_LOCAL_TOOLS` because `pg_dump`, `pg_restore`, `psql`, and `createdb` are absent; it reported `productionConnectionAttempted: false`. No backup, restore, migration, or database connection was performed.

## Release decision

**Not release-ready yet.** Local route, build, safety, core guest-play, and offline P0 contract checks pass. The v241 candidate is committed on local `main`; no push or deployment was performed. The latest remote-main observation is stale because the current GitHub query failed. Production hosting/auth, migration history and clean/upgrade rehearsals, backup/restore, deployment protection, and owner approval still require evidence. Complete Phase 0 and the Phase 1 staging sweep before release.
