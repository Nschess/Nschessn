# Staging and production deployment checklist

## Build and assets

- [ ] Run `node --check assets/app.js`.
- [ ] Run `node scripts/verify-site.js`.
- [ ] Run `node scripts/build-pages.js`.
- [ ] Run `node scripts/check-deploy-assets.js dist`.
- [ ] Run `node scripts/multiplayer-regression.js`.
- [ ] Run `npm run test:social-search-privacy` and `npm run test:player-progression`.
- [ ] Run `git diff --check`.
- [ ] Confirm `review-v200-global-board-recovery` is present in `index.html`, `assets/app.js`, and `service-worker.js`.
- [ ] Publish `dist/` (or the repository root for GitHub Pages) with `offline.html`, `site.webmanifest`, icons, piece assets, and `data/puzzles.json`.

## Supabase migrations

- [ ] Review `docs/PRODUCTION-SCHEMA-COMPATIBILITY.md` and obtain the DBA's written one-file-at-a-time order for the exact target schema/history. The repository has duplicate migration version prefixes; do not bulk-run `supabase db push`, `migration up`, or `migration repair`.
- [ ] Back up the staging database.
- [ ] Apply the legacy foundation scripts required by the project (`auth.sql`, `leaderboard.sql`, and `friends.sql`) in a clean database.
- [ ] Apply `supabase/migrations/20260819_release_candidate_security_hardening.sql` after `friends.sql` and before enabling multiplayer; this replaces the foundation move-position RPC with server-authoritative legal-FEN validation.
- [ ] Apply `supabase/migrations/20260908_matchmaking_rating_hardening.sql` after the security hardening and Quick Match migrations; this keeps Elo updates exclusive to rated multiplayer games.
- [ ] Apply `supabase/migrations/20260908_matchmaking_pairing_security.sql` after the Quick Match migrations; this keeps the authenticated queue caller aligned with the protected challenge creator identity during server pairing.
- [ ] Apply `supabase/migrations/20260912_multiplayer_fen_en_passant_contract.sql` after the security hardening migration; this keeps server-authoritative move validation compatible with the bundled chess.js FEN serialization.
- [ ] Apply `supabase/migrations/20260914_phase5_p0_multiplayer_integrity.sql` after the 20260912 FEN migration; this preserves opponent castling rights, rejects non-pawn promotion, enforces server-owned early aborts, and atomically settles mandatory terminal positions with their validated termination reason.
- [ ] Apply `supabase/migrations/20260914_phase5_p0_social_search_privacy.sql` after the social privacy/presence foundation; verify owner-only raw profile access, allowlisted search/profile RPCs, and all three online visibility settings with two staging accounts.
- [ ] Apply `supabase/migrations/20261004_progression_snapshot_anon_execute_correction.sql` after canonical progression and lesson verifier definitions; verify anon has no effective EXECUTE privilege and authenticated access remains intact.
- [ ] Apply `supabase/migrations/20261021_daily_puzzle_disable_development_seed.sql` after validating the three reserved fixture keys still match their exact development content. Confirm only those rows have `enabled=false`, no catalog rows or assignments were deleted, and the complete ordered migration set was replayed before exposing the app.
- [ ] Apply `moderation.sql`, `tournaments.sql` when enabled, then the ordered migrations documented in `README.md`.
- [ ] Apply the privacy-schema repair before the Activity Feed migration when upgrading a database with the older privacy composite shape.
- [ ] Apply Quick Match queue migrations in order when Quick Match is enabled.
- [ ] Verify every migration on both a clean database and a copy of the current production schema; record RPC signatures, RLS policies, triggers, and indexes.
- [ ] Confirm service-role-only writes for rewards, ratings, inventory, tournament settlement, and leaderboard updates.

## Authenticated staging tests

- [ ] Copy `.env.e2e.example` to the ignored `.env.e2e`, configure only the dedicated non-production target, and run `npm run test:environment` before live/integration work.
- [ ] Confirm the CI `Live Stability Gate` has all `NSCHESS_E2E_*` and `NSCHESS_SUPABASE_SECRET_KEY` secrets; missing secrets must fail as `BLOCKED/ENVIRONMENT`.
- [ ] Login/logout and refresh preserve the session.
- [ ] Two users complete friend request, challenge, white move, black move, rapid moves, refresh, temporary disconnect/reconnect, checkmate, resign, draw, timeout, rematch, and Review Game.
- [ ] Verify no duplicate moves, rollback after server acknowledgement, stale realtime overwrite, clock drift, or duplicate subscriptions.
- [ ] Verify promotion, castling, en passant, spectators, chat privacy, and blocked-user behavior.
- [ ] Verify Quick Match human pairing, cancellation, disconnect cleanup, and AI fallback timeout.
- [ ] Verify Store purchase/equip, gifting, inventory, and server-authoritative coin/reward rejection.

## Accessibility and responsive QA

- [ ] Keyboard-only navigation reaches every active control and board square; focus is visible and Escape closes dialogs/overlays.
- [ ] Screen reader announces board position, move feedback, connectivity state, errors, and empty states.
- [ ] Run Lighthouse Accessibility at 1920×1080, 1366×768, and 375×812; target >95 and investigate every audit failure.
- [ ] Verify reduced-motion, forced-colors/high-contrast, touch targets, and no horizontal overflow.

## Performance and PWA QA

- [ ] Capture Chrome Performance traces for Home, Play, Puzzle, Game Review, Friends, Messaging, Store, Tournament, Academy, and Videos.
- [ ] Record FPS, long tasks, layout shifts, memory/heap growth, paint cost, and Stockfish startup on a low-end device.
- [ ] Install the PWA, verify offline shell and offline announcement, update to the next cache version, and confirm old `nschess-*` caches are removed.
- [ ] Test repeated route navigation for listener/timer/subscription leaks.

## Release decision

- [ ] A live test reported `PASS` only after the environment gate passed; `BLOCKED/ENVIRONMENT` is not a Stability Gate pass and `FAIL` is a regression.
- [ ] No console errors/warnings or missing assets in staging.
- [ ] No unresolved security, migration, or multiplayer synchronization blockers.
- [ ] Record rollback owner, Supabase backup, deployment commit, and cache version before production rollout.
