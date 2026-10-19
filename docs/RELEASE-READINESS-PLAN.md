# NsChess release readiness and product growth plan

**Review date:** 2026-10-20  
**Candidate reviewed:** recovered v240 source plus release-readiness UX fixes (v241 candidate on `main`)  
**Current disposition:** do not release until the owner evidence in Phase 0 is complete.

This review separates local product checks from production checks. Routes and local guest play were exercised against the local static server. No production account, Supabase project, Vercel dashboard, or live multiplayer service was used. Instructions or checklists contained in the recovered archive were treated as project material, not as authorization to operate production systems.

## Feature verification snapshot

| Area | Verification | Result and limit |
| --- | --- | --- |
| Home and navigation | Direct route and responsive browser checks | Pass: the home route and primary navigation render. |
| Play and chess board | Local guest browser flow | Pass: bot selection, pace setup, legal move selection (e2–e4), engine reply (…c5), resign safety, and post-game decision rendered. Multiplayer matchmaking still needs an approved staging project. |
| AI opponents | Local guest browser at 614px viewport | Pass after fix: all 38 opponents are listed and the Play control now stays inside the roster width. Search/filter/sort and a selected bot's game setup rendered. AI game was playable. |
| Puzzles | Direct route plus route regression coverage | Pass for route availability; puzzle solving and progress persistence need a deeper signed-in/staging run. |
| Tutorial, Academy, Paths, Adventures, Rules, Openings, Plan | Direct route checks and training regressions | Pass for route availability; user progress, content completion, and account sync need staging verification. |
| Books, Videos, Notation | Direct route checks; books regression | Pass for local route/content behavior covered by existing checks; media playback and external embeds need production-domain checks. |
| Leaderboards | Direct route and API contract regressions | UI route passes; live ranking, rate limits, and authenticated identity remain unverified without production API checks. |
| Friends and messaging | Friends route plus in-page Messages view | Pass for local navigation and empty conversation state; presence, requests, blocking/reporting, challenges, and message delivery need staging accounts. |
| Tournaments | Direct route and static regressions | Route loads; registration, pairing, timing, and reconnect behavior require a multiplayer staging rehearsal. |
| Store and cosmetics | Direct route plus static safety/security coverage | Preview and UI routes load; purchase/authentication boundary checks against the real provider remain release-gated. No purchase was made. |
| Login, profile, settings | Direct route checks | Guest UI loads; OAuth callbacks, account deletion, persistence, and account-switch invalidation require production/staging identity checks. |
| Game Review | Empty-route and local post-game flow | Pass after fix: empty route explains the next step; no-move games get a clear replay prompt; finished games with moves open the review workspace. Deep engine analysis and synced server-authored friend reviews still need staging verification. |
| Admin | Static/API release regressions | Pass: public beta route and handlers are explicitly disabled. |

“Route checks” establish that a page can be reached and renders; they do not establish every workflow, data path, or backend behavior on that page.

## Changes made during this review

- Constrained the generated AI bot roster, categories, grids, and cards to their available width. At 614px the cards had been 720px wide, placing the Play control outside the viewport. The Play action now fits and opens setup.
- Added Game Review prompts for first-time users and games that ended before the first move. Finished games with moves still open the review workspace without the empty prompt.
- Bumped the application and stylesheet asset versions plus service-worker cache to the v241 release-readiness candidate, and aligned the regression expectations.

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
- `node scripts/public-beta-release-gate.cjs --committed-candidate` — committed base candidate passed technical checks; 13 external/owner evidence items remain unverified. This run checked commit `6a7916b`, before the two UX fixes in this review.
- Browser checks used local guest mode only. The managed Playwright Chromium binary is unavailable in this environment, so desktop automation could not run; interactive verification used the in-app browser at a 614px viewport. Live auth and social/backend flows remain unverified.

## Release decision

**Not release-ready yet.** Local route, build, safety, and core guest-play checks pass, and two reproducible usability issues were fixed. Production hosting, auth, database/migration rehearsal, backup/restore, deployment protection, and owner approval still require evidence. Complete Phase 0 and the Phase 1 staging sweep before release.
