# Production schema compatibility manifest (RC7 security release candidate)

This is a static contract inventory derived from the base SQL and migration files through `20261024`. It is not evidence that production has these objects or that migrations were applied in this order. No production database was accessed. Obtain and compare a read-only production catalog export before approval.

## Bootstrap SQL and ordered migration inventory

Bootstrap SQL is outside `supabase/migrations` and therefore is not represented by the timestamp history. The application historically documents `supabase/auth.sql` followed by `supabase/leaderboard.sql`; `supabase/friends.sql` follows auth; `supabase/moderation.sql` follows friends; `supabase/tournaments.sql` is required only when enabling tournaments. Confirm the exact production installation state before assuming any base object exists.

The current release candidate tracks the following migrations, including the Phase 5 P0 multiplayer and social/privacy updates, progression ACL correction, forward-only Daily Puzzle fixture retirement, and RC7.10 profile/RPC containment candidates.

| File(s) | Required purpose / dependencies to verify |
| --- | --- |
| `20260721_add_friend_presence.sql` | Auth users/friend foundation; adds owner-scoped presence and authenticated directory/touch RPCs. |
| `20260730_add_matchmaking_queue.sql` | Existing profiles and game challenge/friend schema; queue, pairing/status/leave RPCs, queue RLS and constraints. |
| `20260811_social_dependency_foundation.sql` | Declares privacy/block/rate-limit/notification prerequisites so following social migrations can be installed against the expected composite shape. |
| `20260812_activity_feed.sql` | Social activity, privacy and idempotent event feed; semantically documented after messaging and Store. |
| `20260812_messaging_privacy.sql` | Conversations/messages and privacy; documented after friend-security hardening. |
| `20260812_social_privacy_schema_repair.sql` | Conditional repair for old/partially-applied privacy row shape; only use when its preconditions are confirmed. |
| `20260812_store_authority_gifting.sql` | Store catalog, transactions, wallet ledger, inventory, purchases, gifts and service-only admin catalog RPC; depends on auth/profile and social primitives. |
| `20260812_strengthen_friend_security.sql` | Friend/challenge/chat/privacy security triggers and policy hardening; documented after base friends and moderation. |
| `20260813_multiplayer_production_readiness.sql` | Game challenge/move authority and multiplayer hardening; verify exact prerequisites against its SQL header and objects. |
| `20260814_intelligent_quick_match.sql` | Upgrades matchmaking queue state/heartbeat, serialized pairing and fallback; requires the 20260730 queue plus server-authoritative challenge RPCs. |
| `20260815_social_presence_profiles.sql` | Social profile/presence surface; requires profiles/friend directory objects. |
| `20260816_messaging_realtime_recovery.sql` | Messaging realtime/publication recovery; requires 20260812 conversation schema and publication privileges. |
| `20260817_tournaments_base.sql` | Tournament tables, pairing/results/host/chat/presence RPCs; requires profiles and game challenges. |
| `20260818_tournament_academy_expansion.sql` | Tournament academy expansion; requires tournament base and lesson/content catalog. |
| `20260819_premium_piano_store.sql` | Store catalog evolution and legacy compatibility; requires Store authority tables. |
| `20260819_release_candidate_security_hardening.sql` | Chess move validation, challenge position settlement, rating-safe game result and security functions; requires friend/challenge base plus tournament pairing references when enabled. |
| `20260821_social_oauth_profile_safety.sql` | Profile/OAuth identity safety; requires profile trigger/table and existing account lifecycle. |
| `20260821_store_catalog_arrow_skin.sql` | Store catalog entry/constraint compatibility; requires Store authority. |
| `20260908_matchmaking_pairing_security.sql` | Authenticated queue caller ownership aligned to server-created challenge identity; requires 20260730 and 20260814. |
| `20260908_matchmaking_rating_hardening.sql` | Rated-only Elo settlement; requires authoritative matchmaking/result settlement. |
| `20260912_multiplayer_fen_en_passant_contract.sql` | Chess FEN/en-passant contract used by server move verifier; requires chess helpers from security hardening. |
| `20260914_phase5_p0_multiplayer_integrity.sql` | Corrects castling rights, promotion validation, pre-move-two abort, and mandatory terminal settlement; requires the 20260912 FEN contract. |
| `20260914_phase5_p0_social_search_privacy.sql` | Owner-only raw profile reads, allowlisted key-based social RPCs, and privacy-safe search; requires social privacy/presence functions and profile/friend schema. |
| `20260915_phase5_p0_castling_square_type_fix.sql` | Recovered historical correction to castling transit-square arithmetic in `ns_chess_apply_move(text,text)`. Its function, ACL, and transaction statements were recovered from read-only E2E migration-ledger evidence and parity-checked against the preceding multiplayer function, with the required integer cast. Do not infer it is unapplied; verify both the migration row and function body before applying on any existing installation. |
| `20260919_canonical_player_progression.sql` | User-scoped progression snapshot/event ledger, authenticated snapshot/settlement RPC, competitive XP observer/trigger. |
| `20260920_competitive_xp_ledger_chunking.sql` | Forward correction to keep competitive observer ledger rows bounded and exact/idempotent. |
| `20260921_daily_puzzle_trust_boundary.sql` | Private Daily catalog/assignment and lesson reward identity catalog, RLS/revokes, authenticated assignment RPC; requires canonical progression. |
| `20260921_daily_puzzle_trust_boundary_anon_execute_correction.sql` | Exact-signature ACL correction for stale direct anon grant on `get_daily_puzzle()`. |
| `20260922_daily_puzzle_server_verifier.sql` | Server-side chess move verification, assignment revisions/constraints, private settlement helper and public submit RPC; requires chess apply-move helper and 20260921 objects. |
| `20260923_daily_puzzle_public_rpc_anon_execute_correction.sql` | Forward correction for anon EXECUTE on Daily public RPC signatures. |
| `20260924_daily_puzzle_progression_settlement_anon_execute_correction.sql` | Forward correction for anon EXECUTE on canonical progression settlement. |
| `20260925_interactive_lesson_task_foundation.sql` | Private lesson task catalog/assignments, authenticated task read/move RPCs, verified fixed reward settlement; requires 20260921 lesson identity catalog/progression. |
| `20260926_interactive_lesson_capabilities_pawn.sql` | Server-owned capability allowlist for the first verified lesson wave. |
| `20260927_block_generic_verified_lesson_settlement.sql` | Blocks generic settlement for server-verified lesson identities; requires capability/catalog state. |
| `20260928_lesson_capability_task_fk.sql` | FK binding enabled verification capability to task version; requires task catalog + capability tables. |
| `20260929_interactive_lesson_wave_opening.sql` | Expands server-verified lesson task catalog/capability rows for opening lessons. |
| `20260930_lesson_task_capability_enable_guard.sql` | Trigger enforces compatibility of enabled lesson task and verification capability. |
| `20261001_interactive_lesson_wave_expansion.sql` | Additional task/capability wave; must match client supported catalog and verifier contracts. |
| `20261002_interactive_lesson_choice_verifier.sql` | Choice-task verifier/RPC and final capability/catalog rules; requires prior task foundation, waves and capability guard. |
| `20261004_progression_snapshot_anon_execute_correction.sql` | Removes a stale direct anon EXECUTE grant from `get_player_progression()` and keeps it authenticated-only; requires canonical progression. |
| `20261021_daily_puzzle_disable_development_seed.sql` | Disables only the three exact legacy development puzzle rows after checking their full puzzle identity; retains catalog rows and assignments; aborts if a fixture key has different content. Requires the Daily catalog from the 20260921 migration. |
| `20261022_rc77_profile_and_rpc_security_forward.sql` | Replays the reviewed 20260914 key-based social/privacy contract under a unique version, clears raw profile table and column ACLs for browser roles, restores owner-only reads and limited profile updates, and revokes reviewed unnecessary anon RPC grants. Fails before changes if expected schema, routine signatures, or profile-policy inventory differ. Requires the verified social, multiplayer, and progression schema. |
| `20261023_rc710_public_rpc_privilege_boundary.sql` | Forward-only privileged-RPC ACL correction. It removes global `PUBLIC` default EXECUTE for future `postgres` functions and direct browser grants in `public`, preserving only reviewed authenticated client RPCs. Requires the authoritative game finalizer and reviewed `postgres`-owned SECURITY DEFINER inventory; use only after a disposable rehearsal and DBA approval. |
| `20261023053227_rc710_p0_profile_isolation.sql` | Narrow P0 profile containment independent of the broader RC7.7 social replay. It removes raw anonymous/cross-account profile access, preserves authenticated owner profile access and the reviewed legacy sanitized profile RPC, and aborts if the deployed profile relation, policies, roles, columns, or routine identity differ. |
| `20261024_release_signup_username_availability.sql` | Narrow release-signup repair. After the P0 profile containment postflight, it creates only the bounded `username_exists(text)` boolean RPC, exposes it to anon/authenticated callers, and aborts on unknown schema, ACL, policy, or pre-existing-function state. |

The `20260921_daily_puzzle_trust_boundary.sql` migration is preserved as historical source because it may already exist in deployed migration history. Its three legacy fixtures are retired by the new `20261021` forward migration. Deterministic local tests read `scripts/fixtures/daily-puzzle-development.json` instead of treating the migration as a live test-data source. Apply the complete, DBA-approved migration plan before exposing the app; the latest correction cannot establish that an earlier partial migration sequence is safe.

### Migration ordering and history risk

Version prefixes are not unique: there are six duplicate groups—`20260812` (five files), `20260819` (two), `20260821` (two), `20260908` (two), `20260914` (two), and `20260921` (two). Supabase migration history commonly identifies versions by timestamp; same-version files and filename sorting cannot be treated as a reliable dependency order. The 20260812 README/header dependencies also require DBA review rather than lexical application. The 20260921 pair demonstrates why: Windows culture-aware filename sorting puts the ACL correction first, while ordinal filename sorting puts the required `get_daily_puzzle()` definition first. Follow the explicit dependency sequence below; exact behavior for same-version files still requires rehearsal with the pinned CLI and a disposable database.

#### Release blocker: duplicate versions cannot be independently represented in the normal CLI ledger

Supabase documents `supabase_migrations.schema_migrations` as the table used to track applied migration versions, and its standard history schema keys rows by `version`. That means the six duplicate groups cannot each be recorded as separate applied-version rows in the normal ledger. The actual behavior when multiple local files map to one version must still be tested with the exact CLI release and an isolated database; do not infer it from filenames or from a manual SQL sequence. See the [Supabase migration guide](https://supabase.com/docs/guides/deployment/database-migrations) and the [Supabase CLI history-schema example](https://github.com/supabase/cli/issues/1850).

The upstream [CLI issue #6036](https://github.com/supabase/cli/issues/6036) and its [merged fix #6038](https://github.com/supabase/cli/pull/6038) cover a different case: ordering collisions between an 8-digit version and a longer version that starts with those same digits. They do not establish safe handling for multiple files with exactly the same version. As of this review, neither `supabase` nor PostgreSQL client/server tools (`pg_dump`, `pg_restore`, `psql`, `createdb`) are installed in the local environment, and no disposable database or sanitized clone is available. This exact-version rehearsal is therefore **not performed**.

Before release, the DBA must select and document a durable history representation for all same-prefix files, confirm how the pinned CLI version will treat them, and rehearse both clean-install and upgrade paths on a disposable clone. Until those checks are completed, no CLI migration command, migration-history edit, renumbering, squashing, or production SQL execution is authorized by this manifest.

No `db push`, `migration up`, or `migration repair` is an approved reconciliation strategy for this repository. Do not renumber files that may already be applied. The DBA should compare version rows against actual definitions, then prepare a written one-file-at-a-time plan for each known schema state. Existing and unknown history must be preserved; history edits require separate explicit authorization and a reviewed recovery plan.

## Explicit forward-only execution sequence

This is the deterministic *proposed manual order* for a sanitized clean install or an individually approved upgrade. It is not permission to execute SQL and does not repair Supabase's migration ledger. All bootstrap prerequisites must be installed/reconciled first. The DBA must run each file only after checking its preconditions and recording the exact result. Use a separate SQL Editor transaction per file; abort on any unexpected object/constraint/ACL mismatch. Never let the CLI sort duplicate prefixes and never skip an unknown existing object just to keep going.

### Bootstrap (outside timestamp migration history)

1. `supabase/auth.sql`
2. `supabase/leaderboard.sql`
3. `supabase/friends.sql`
4. `supabase/moderation.sql`
5. `supabase/tournaments.sql` when tournaments are in scope; reconcile its objects against the later idempotent tournament-base migration before deciding whether to run it on a clean install.

### Timestamped SQL order

| Order | Exact file | Precondition / branch |
| ---: | --- | --- |
| 1 | `20260721_add_friend_presence.sql` | Bootstrap auth/friends complete. |
| 2 | `20260730_add_matchmaking_queue.sql` | Friend challenge schema exists. |
| 3 | `20260811_social_dependency_foundation.sql` | Bootstrap profile/social prerequisites complete. |
| 4 | `20260812_strengthen_friend_security.sql` | Requires base friends and moderation. |
| 5 | `20260812_messaging_privacy.sql` | Requires friend-security/privacy foundation. |
| 6 | `20260812_store_authority_gifting.sql` | Requires friend security and messaging. |
| 7 | `20260812_social_privacy_schema_repair.sql` | Conditional: inspect the privacy composite/column shape; run only if legacy/partial state matches its repair precondition. On clean schema, record the precondition as not applicable. |
| 8 | `20260812_activity_feed.sql` | Requires messaging + Store; on partial legacy schema, run step 7 first and then verify before continuing. |
| 9 | `20260813_multiplayer_production_readiness.sql` | Requires messaging and friend-security functions. |
| 10 | `20260814_intelligent_quick_match.sql` | Requires 20260730 queue and server challenge move functions. |
| 11 | `20260815_social_presence_profiles.sql` | Requires social/messaging/activity foundation. |
| 12 | `20260816_messaging_realtime_recovery.sql` | Requires conversation/message schema and realtime publication. |
| 13 | `20260817_tournaments_base.sql` | Requires profiles, friends, Store and challenge schema; reconcile with optional `tournaments.sql`. |
| 14 | `20260818_tournament_academy_expansion.sql` | Requires tournament base and content/lesson catalog. |
| 15 | `20260819_premium_piano_store.sql` | Requires Store catalog/authority tables. |
| 16 | `20260819_release_candidate_security_hardening.sql` | Requires game challenge functions and tournament pairing schema. |
| 17 | `20260821_social_oauth_profile_safety.sql` | Requires existing profile table and auth-user trigger. |
| 18 | `20260821_store_catalog_arrow_skin.sql` | Requires Store catalog and compatible item constraints. |
| 19 | `20260908_matchmaking_rating_hardening.sql` | Requires server game result and matchmaking settlement. |
| 20 | `20260908_matchmaking_pairing_security.sql` | Requires queue RPC + rating/game challenge security; verify pairing ownership behavior. |
| 21 | `20260912_multiplayer_fen_en_passant_contract.sql` | Requires chess helpers from 20260819 hardening. |
| 22 | `20260914_phase5_p0_multiplayer_integrity.sql` | Requires the 20260912 FEN contract and server challenge functions. |
| 23 | `20260914_phase5_p0_social_search_privacy.sql` | Requires the social privacy/presence foundation; includes the shared friends-only online-status rule. |
| 24 | `20260915_phase5_p0_castling_square_type_fix.sql` | Requires the prior multiplayer integrity function; verify the migration row and live function body before treating it as pending. |
| 25 | `20260919_canonical_player_progression.sql` | Requires auth/profile/friends/tournament base. |
| 26 | `20260920_competitive_xp_ledger_chunking.sql` | Requires the canonical progression observer/ledger. |
| 27 | `20260921_daily_puzzle_trust_boundary.sql` | Requires canonical progression and private schema support. |
| 28 | `20260921_daily_puzzle_trust_boundary_anon_execute_correction.sql` | Must follow creation of `get_daily_puzzle()`. |
| 29 | `20260922_daily_puzzle_server_verifier.sql` | Requires 20260921 assignment/catalog + chess apply-move helper. |
| 30 | `20260923_daily_puzzle_public_rpc_anon_execute_correction.sql` | Must follow both public Daily RPC definitions. |
| 31 | `20260924_daily_puzzle_progression_settlement_anon_execute_correction.sql` | Must follow progression settlement definition. |
| 32 | `20260925_interactive_lesson_task_foundation.sql` | Requires lesson identity catalog and canonical progression. |
| 33 | `20260926_interactive_lesson_capabilities_pawn.sql` | Requires lesson task foundation. |
| 34 | `20260927_block_generic_verified_lesson_settlement.sql` | Requires capability/verified task state. |
| 35 | `20260928_lesson_capability_task_fk.sql` | Requires task catalog and capability table. |
| 36 | `20260929_interactive_lesson_wave_opening.sql` | Requires FK/capability foundation. |
| 37 | `20260930_lesson_task_capability_enable_guard.sql` | Requires capability/task tables and existing rows compatible with trigger. |
| 38 | `20261001_interactive_lesson_wave_expansion.sql` | Requires all prior verified lesson waves and guard. |
| 39 | `20261002_interactive_lesson_choice_verifier.sql` | Requires verified lesson base and capability catalog. |
| 40 | `20261004_progression_snapshot_anon_execute_correction.sql` | Requires `get_player_progression()` from the canonical progression migration. |
| 41 | `20261021_daily_puzzle_disable_development_seed.sql` | Requires the Daily Puzzle catalog; confirms the three legacy fixture keys still have their reviewed content, disables only those fixture rows, and preserves assignments. |
| 42 | `20261022_rc77_profile_and_rpc_security_forward.sql` | Requires verified social, multiplayer, and progression objects; checks dependencies and the profile policy inventory before applying the forward-only privacy and RPC contract. |
| 43 | `20261023_rc710_public_rpc_privilege_boundary.sql` | Requires a reviewed `postgres` SECURITY DEFINER/function ACL inventory and authoritative game finalizer; must pass a disposable database rehearsal because it changes future default EXECUTE behavior. |
| 44 | `20261023053227_rc710_p0_profile_isolation.sql` | Narrow independent P0 profile containment; requires the exact reviewed profile relation, owner-aware legacy profile RPC, policy baseline, roles, and update-column contract. |
| 45 | `20261024_release_signup_username_availability.sql` | After the P0 containment postflight, creates the bounded signup availability RPC only; it returns no profile record and does not modify or delete user data. |

### Duplicate-version reconciliation rule

The table above chooses an explicit semantic order *for execution planning*. It does not make the duplicate versions representable as distinct Supabase CLI migration records. The two `20260914` files are separate SQL changes but share one version prefix; they are both listed in their reviewed dependency order. Before any environment rollout, the DBA must establish the exact product/CLI version behavior for 8-digit versions and duplicate version rows on a disposable clone, compare the proposed order to actual SQL definitions and history, then approve one durable history representation. No migration-history DML, `migration repair`, renumbering, squashing, or replacement migration is allowed under this release preparation. If existing CLI history cannot unambiguously represent all same-prefix files, stop and request a separately authorized history-reconciliation design.

## Required object families

The exact column lists and function bodies are defined by SQL source; this family list is a completeness checklist, not a replacement schema definition.

### Bootstrap/profile, social, store and competitive play

- `auth.users` integration; `public.profiles` with account identity, authoritative `rating`, game result counters and user-facing profile/wallet fields; auth-user creation/profile trigger.
- `public.leaderboard_entries` and its sync/update trigger or RPC.
- Friend requests/relationships, challenges and challenge moves; privacy settings, blocks, rate limits, notifications, presence, social activity; conversations, participants, direct messages, typing/unread state.
- Store catalog, transactions, wallet ledger, inventory, purchase history and gifts.
- Matchmaking queue plus tournament base tables: tournaments, entries, invites, pairings, awards, messages and presence.
- Chess position/FEN helper functions and server-authoritative challenge move/settlement functions.

### Canonical progression, Daily Puzzle and lessons

- `public.player_progression`, `public.player_progression_events`; competitive XP capture trigger and bounded ledger behavior.
- Private schema objects: `private.daily_puzzle_catalog`, `private.daily_puzzle_assignments`, `private.player_progression_lesson_catalog`, `private.lesson_task_catalog`, `private.lesson_task_assignments`, and `private.lesson_verification_capabilities`.
- Daily catalog/assignment uniqueness and state constraints, revision and ownership constraints, lesson completion/reward invariant, attempts/wrong-attempt constraints, task-version/capability FKs and enabled-task guard triggers.

## Critical function contracts and ACL/RLS checks

At minimum inspect `pg_get_functiondef`, `proconfig` (especially fixed safe `search_path` for SECURITY DEFINER), owner, `prosecdef`, argument/return types, and both raw and effective EXECUTE privileges for:

- `public.get_player_progression()`; `public.settle_player_progression(text,text,text,boolean,integer)`; competitive XP observer/trigger function.
- `public.get_daily_puzzle()`; `public.submit_daily_puzzle_move(uuid,text,bigint)`; `public.ns_chess_apply_move(text,text)`; private verified Daily settlement helper.
- `public.get_lesson_task(text)`; `public.submit_lesson_task_move(uuid,text,bigint)`; `public.submit_lesson_task_choice(uuid,integer,bigint)`; private verified lesson settlement helper.
- `public.save_game_challenge_position(text,text,jsonb,text,boolean,bigint)`; matchmaking queue/join/status/leave; tournament result/settlement RPCs; Store purchase/claim RPCs; social/messaging privacy RPCs.

Expected security shape for private catalog/assignment/lesson tables: RLS enabled, no direct browser table access, narrowly revoked direct grants, and access through user-scoped RPCs. Expected authenticated RPCs must be checked for direct `anon` EXECUTE ACLs and inherited `PUBLIC` privileges; a `PUBLIC` revoke alone does not remove a stale direct grant to `anon`. Service-only functions must not be callable by `anon`/`authenticated`. Compare `pg_policies` expressions and role ACL membership/effective privileges, not only migration text.

### Effective access matrix to compare against live catalogs

| Object family | Browser role expectation | Required owner-side verification |
| --- | --- | --- |
| `profiles` | Authenticated user may read/update only their own row under `auth.uid() = id`; privileged profile/rating mutations remain server-owned. | RLS enabled; owner read/update policies; no broad authenticated update grant that bypasses protected columns/trigger logic; auth-user trigger present. |
| `leaderboard_entries` | Public read of intentionally public projection; no arbitrary direct write by anon/authenticated. | Select policy/grant; sync trigger/function and writer contract; sanitized values and bounded read endpoint. |
| `game_challenges`, `game_challenge_moves` | Authenticated participants use current server-authorized RPCs; no arbitrary cross-user mutation. | RLS, participant checks, challenge security triggers, `save_game_challenge_position` exact signature/ACL, result/Elo settlement trigger/function. |
| Social, messaging, notification and privacy tables | Only policy-bounded participant/owner reads; mutations through bounded RPCs and server triggers. Sensitive blocks/rate limits remain private. | RLS/policies/grants for each relation; security-definer search paths; block/privacy checks and notification/activity trigger set. |
| Store wallet/transaction/gift tables | No client wallet-ledger write; owner-scoped inventory/history views only; catalog read as intended. | RLS and column/table grants; `credit_store_reward`/admin catalog functions service-only; purchase/gift functions authenticated, bounded and idempotent. |
| Matchmaking/tournament tables | User-scoped queue/entry visibility; pairings/results and rating changes server-owned. | RLS, identity checks, pairing ownership, rating hardening, host/admin RPCs, service-only maintenance/expiry helpers. |
| `player_progression` / `player_progression_events` | No direct browser writes; authenticated snapshot/settlement only for `auth.uid()`. | RLS and table grants; event uniqueness/bounds; exact RPC ACLs and canonical competitive-XP trigger. |
| `private.*` Daily and lesson catalog/assignment/capability tables | No direct PostgREST/browser relation access for anon/authenticated; no solution-bearing catalog data in public RPC response. | Private schema usage/table grants/RLS; role memberships; RPC ownership/search path; assignment user/date uniqueness, lesson identity uniqueness and constraints/triggers. |
| Public Daily/lesson/progression RPCs | Authenticated only; anon and PUBLIC effective EXECUTE false unless an explicitly documented endpoint says otherwise. | Check direct ACL entries and `has_function_privilege` for anon/authenticated; private settlement helpers denied to both. |

The expected client-facing security functions include authenticated `get_player_progression`, Daily issuance/move submission, lesson task hydration/move/choice submission, and the established game/matchmaking/tournament/Store/social RPCs. Exact role access is signature-specific: inventory every overload, including old overloads retained by `CREATE OR REPLACE`, and do not infer permission from function names alone.

Key authenticated-only signatures to verify explicitly (direct `PUBLIC` and `anon` ACL entries absent, plus effective `has_function_privilege` false for anon and true for authenticated):

| Signature | Intended browser caller | Additional check |
| --- | --- | --- |
| `public.get_player_progression()` | Authenticated user | Snapshot must derive user from `auth.uid()` and contain no caller-selected account ID. |
| `public.settle_player_progression(text,text,text,boolean,integer)` | Authenticated legacy-eligible lesson/progression flow only | Daily `puzzle_attempt` forgery is rejected; server-verified lesson catalog identities cannot use generic claim path. |
| `public.get_daily_puzzle()` | Authenticated user | Assignment is server-date/user-owned; response excludes catalog/source/solution fields. |
| `public.submit_daily_puzzle_move(uuid,text,bigint)` | Authenticated user | Server checks assignment owner/revision/legal move/solution; XP and correctness are not request parameters. |
| `public.get_lesson_task(text)` | Authenticated user | Only eligible catalog entries; pre-completed legacy assignments hydrate without a new reward. |
| `public.submit_lesson_task_move(uuid,text,bigint)` | Authenticated user | Assignment/revision/move only; completion/reward is server-verifier owned. |
| `public.submit_lesson_task_choice(uuid,integer,bigint)` | Authenticated user | Assignment/choice/revision only; answer and reward are private server state. |
| `private.settle_verified_lesson_task(uuid,uuid)` | No browser role | Explicitly revoked from `PUBLIC`, `anon`, and `authenticated`; invoked internally only. |

The table is an intended final contract from the source chain, not a claim about a live project's effective ACL. Check both raw ACL arrays and inherited membership paths, especially because later `CREATE OR REPLACE FUNCTION` preserves existing direct grants.

Use a read-only owner session on an approved production connection, never a browser/service credential. Example catalog queries for a separately authorized DBA run:

```sql
-- RLS state and table ACLs
select n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity,
       c.relacl, pg_catalog.pg_table_is_visible(c.oid)
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
order by 1, 2;

-- Policy expressions and role scope
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_catalog.pg_policies
where schemaname in ('public', 'private')
order by 1, 2, 3;

-- Function owner, SECURITY DEFINER, config/search_path, definition, and raw ACL
select n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_args,
       owner.rolname as owner, p.prosecdef, p.proconfig, p.proacl,
       pg_catalog.pg_get_functiondef(p.oid) as definition
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
join pg_catalog.pg_roles owner on owner.oid = p.proowner
where n.nspname in ('public', 'private')
order by 1, 2, 3;

-- Effective function EXECUTE checks; adapt the exact signatures from the manifest
select has_function_privilege('anon', 'public.get_daily_puzzle()', 'execute') as anon_daily,
       has_function_privilege('authenticated', 'public.get_daily_puzzle()', 'execute') as auth_daily,
       has_function_privilege('anon', 'public.get_player_progression()', 'execute') as anon_progression,
       has_function_privilege('authenticated', 'public.get_player_progression()', 'execute') as auth_progression;

-- Migration history only; compare rows with schema evidence, do not repair them
select version, name, statements from supabase_migrations.schema_migrations order by version, name;
```

Do not include query output with user data or credentials in the gate evidence. A DBA should produce a sanitized schema/ACL diff and sign the approval record.

## Constraints, triggers and data dependencies

Verify profile rating/win/loss settlement remains owned by existing game-result functions; game authority and Elo logic must not be replaced by UI updates. Confirm competitive XP trigger remains attached once and idempotently writes ledger entries whose sum equals the authoritative profile XP delta, with each event below its bound. Confirm progression event uniqueness, per-user snapshots, Daily user/date assignment uniqueness and state/revision checks, and lesson `(user_id, lesson_id)` reward uniqueness.

Verify auth profile creation trigger, leaderboard synchronization, social/challenge validation, activity event publication, tournament pairing/result settlement, queue pairing ownership, Daily assignment/settlement, lesson capability/task catalog triggers, and Store wallet/gift ledger triggers are present once and point to the current function definitions. Check foreign keys/indexes before any schema change; preserve historical rows and avoid destructive table rewrites.

### Critical constraints and dependency/rollback edges

| Constraint/trigger family | Invariant and dependencies | Recovery implication |
| --- | --- | --- |
| Auth profile creation + profile FK | Every profile is tied to one `auth.users` ID; downstream leaderboard, social, game and progression rows reference that identity. | Do not drop/recreate profile rows; repair via reviewed forward migration or restore. |
| Game challenge state/move chain + chess helper functions | Move/result history and rating settlement depend on current server validation, challenge participant state and FEN compatibility. | App rollback is safe only if old clients remain compatible with the current RPC; do not reverse the chess validator or rating protections. |
| Matchmaking queue uniqueness/state + challenge ownership | One live queue ticket per user and pairing caller identity consistent with created challenge. | Stop queue writes and use forward repair if state diverges; never delete live challenge data for rollback. |
| Tournament FK/pairing/result relationships | Tournament pairings may reference challenges; awards/results depend on one settled pairing. | Preserve tournament/game rows; application rollback must understand newer additive columns. |
| Progression event identity + bounded XP ledger/observer | Rewards are user-scoped/idempotent; competitive XP chunk rows reconstruct the authoritative delta without loosening event bounds. | Do not replay observer or truncate event ledger; restore/forward repair with data reconciliation. |
| Daily assignment `(user_id, server_date)` + revision/state | One server-day assignment per user; client move requests are revision checked and server validated before atomic progression settlement. | Do not reopen/delete completed assignments or reverse assignment constraints; fix forward. |
| Lesson `(user_id, lesson_id)` reward + completion state/counter checks | Supported lesson identity gets at most one fixed reward; verified task completion, attempts and capability/version links remain coherent. | Do not restore generic client lesson reward for verified identities; preserve assignments/ledger, add forward correction. |
| Private catalog/capability FKs + enable-guard triggers | Enabled task must map to an authoritative capability and existing compatible task version/choice verifier. | Disable only through a reviewed forward action; do not drop catalog/FK/guard to restore an older client. |
| Social privacy/messaging/store policies and triggers | Activity/messages/gifts and wallet changes honor block/privacy, owner and idempotency contracts. | Roll back app only while its RPC/table assumptions remain valid; database rollback requires sanitized restore plan. |

These rollback notes are dependency warnings, not executable down migrations. Forward-only corrective SQL and provider restore are the available strategies unless a separate migration explicitly documents a reversible change.

## Rollout, rollback and backup contract

1. DBA records the production schema/history state read-only and compares it to this manifest; discrepancies stop rollout.
2. DBA rehearses explicit migration steps on both clean and sanitized-upgrade clones from a current backup snapshot. Duplicate version prefixes require a written sequence; never bulk-run the directory.
3. Confirm provider PITR enabled, retention window covers the deployment, latest recovery point, and a completed restore drill. Record RPO/RTO, restore operator, application owner, and incident commander.
4. Run an additive, forward-only rollout with a stop/go checkpoint after each dependency boundary; validate RLS/grants and RPC behavior with role-scoped tests. No production migration is authorized by this manifest.
5. Deploy application only after DB compatibility and hosting/env/Auth checks are signed. Run smoke tests using disposable/approved production test identities only if policy permits.
6. If application regression is backward-compatible, roll back application code to the previous deployment and invalidate caches/service worker as appropriate. If the DB is incorrect, stop writes and use the DBA-owned forward repair or provider restore plan; there is no generic down migration.

No rollback or recovery operation was executed for this manifest.
