# Release owner runbook

## Decision

The release baseline is local candidate `a3f6817`. Local source checks pass,
but NsChess must not be deployed until the P0 hosted containment and a
disposable migration rehearsal pass. The application now fails closed for every
currently unrehearsed RPC group.

For the first public release, enable only `username-availability` after its
targeted migration and live acceptance pass. Leave `social`, `daily-puzzle`,
`lessons`, and `progression` disabled in the deployment environment until their
separate contracts have been rehearsed and accepted. This preserves offline
Play versus AI and existing Quick Match code paths while preventing calls to
known-missing backend contracts.

Set the public deployment variable only after its corresponding tests pass:

```text
NSCHESS_RELEASE_BACKEND_CAPABILITIES=username-availability
```

The variable is a client safety gate, not a database authorization mechanism.
RLS, table privileges, function ownership, and EXECUTE grants remain required.

## Isolated rehearsal choices

| Option | Setup and cost | Hardware and compatibility | Recovery safety | Decision |
| --- | --- | --- | --- | --- |
| Existing E2E `aecmlskxvhosslnbebui` | No setup or charge | Full hosted Supabase, but shared test data and no verified restore | Unsafe for destructive rehearsal | Do not use as disposable. |
| Production attached branch | No new cost | Attached to production and already reports migration failure | Not isolated | Do not use. |
| New Supabase Free project | Usually no recurring charge | Full Supabase compatibility | Best hosted rehearsal if independently owned | Currently unavailable: the owner account has already reached the two active free-project limit. Do not upgrade or delete a project for this purpose. |
| Supabase branch | Full Supabase compatibility | No local hardware | Provider quote was nonzero hourly | Not authorized. |
| Portable PostgreSQL 17 on encrypted local VHDX | About 30 to 60 minutes after approval; no cloud charge | Current computer is Windows 10 Pro with 91.31 GiB free; no PostgreSQL, Docker, Podman, or Supabase CLI is installed. PostgreSQL provides Windows binary archives, but this validates PostgreSQL/RLS/ACL/backup behavior only, not Auth, PostgREST, Storage, or Realtime. | Safe only after a separate BitLocker-protected data VHDX is mounted and the cluster, dumps, logs, and temporary files stay inside it. | Best currently available fallback after explicit approval. |
| Owner-provided disposable PostgreSQL 17 or Supabase project | Fastest if already available | Must be isolated from E2E and production; PostgreSQL-only is partial Supabase coverage | Must have a named recovery owner and a restore target | Preferred over a new local setup if supplied at zero cost. |

Windows 10 Pro supports BitLocker and data-volume VHD use. PostgreSQL's Windows
page offers an advanced-user binary ZIP option. A full local Supabase stack on
Windows requires Docker or Podman and the official CLI recommends at least 7
GiB RAM; neither runtime is installed. See [BitLocker support](https://learn.microsoft.com/en-us/windows/security/operating-system-security/data-protection/bitlocker/), [BitLocker VHD guidance](https://learn.microsoft.com/en-us/windows/security/operating-system-security/data-protection/bitlocker/faq), [PostgreSQL Windows downloads](https://www.postgresql.org/download/windows/), and [Supabase local-development requirements](https://supabase.com/docs/guides/local-development).

## Forward-only release database plan

Never bulk-run `supabase/migrations`, edit migration history, renumber duplicate
prefixes, or use `db push` or `migration repair` on either hosted project.
Every step below must first pass on a disposable database whose ledger and
schema state match the intended target.

1. Apply the reviewed project-specific P0 containment transaction only after a
   recovery rehearsal and explicit write authorization. For production this is
   `supabase/emergency/20261023_production_p0_containment.sql`, SHA-256
   `7492094B63377D8F7AE75289468BBE5AF28F80B5B102E5828D1B443915BA7AE7`.
   It is not a migration-history repair and must not be substituted with the
   E2E script.
2. Rehearse and apply
   `20261024_release_signup_username_availability.sql`. It requires the P0
   owner-only profile postflight, creates only `username_exists(text)`, has
   bounded lock/statement timeouts, and aborts on an unexpected schema, ACL,
   policy, or existing routine. It does not mutate user data.
3. Verify anonymous registration-name checks, authenticated registration,
   login, owner-only profile access, and the absence of direct `PUBLIC`
   EXECUTE on the new function. Only then set
   `NSCHESS_RELEASE_BACKEND_CAPABILITIES=username-availability`.
4. Keep the following groups disabled until their full, separately rehearsed
   source chains are accepted:

| Group | Missing contracts | Required source chain |
| --- | --- | --- |
| Social | 9 key-based profile, friend, message, report, and friend-challenge RPCs | `20260919`, `20260920`, `20261004`, the moderation/report prerequisite, then `20261022_rc77_profile_and_rpc_security_forward.sql` after its complete preflight. |
| Daily Puzzle | `get_daily_puzzle`, `submit_daily_puzzle_move` | Daily trust boundary, server verifier, ACL corrections, and development-fixture retirement. Never expose fixtures as production content. |
| Lessons | `get_lesson_task`, task move, task choice | Daily private schema plus the complete lesson task/capability/verifier chain from `20260925` through `20261002`. |
| Progression | `get_player_progression`, `settle_player_progression` | Canonical progression plus competitive-XP and authenticated-ACL corrections. |

The broader chains are not launch prerequisites while the capability gate is
off. They must not be replayed partially or used to bypass the duplicate-version
reconciliation requirement.

## Focused live acceptance

Run these only against an explicitly approved, non-production staging target
with two disposable accounts. Record PASS, FAIL, or BLOCKED; do not replace a
live result with a static test.

1. **Security and account boundary:** anonymous raw-profile request is denied;
   Account A cannot read or modify Account B; privileged game/tournament RPCs
   reject anonymous execution; bounded `username_exists` returns only a
   boolean.
2. **Registration and authentication:** unique and duplicate username paths,
   signup, confirmation/resend, login, logout, password reset, and redirect
   allowlist behave correctly. Do not enable public signup until this passes.
3. **Chess core:** guest Play versus AI, legal moves, checkmate/draw/promotion,
   fullscreen/board resizing, keyboard/touch controls, and reload recovery.
4. **Online match:** Account A and B Quick Match, server-owned match creation,
   move synchronization, illegal/cross-account move rejection, resign/draw,
   rating/result settlement, browser refresh, and Realtime reconnection.
5. **Mobile:** at 320px and 390px widths, no horizontal overflow, primary
   controls have usable touch targets, and board interaction remains correct.
6. **Enabled capability groups only:** repeat the relevant social, Daily,
   lesson, and progression tests before adding each name to
   `NSCHESS_RELEASE_BACKEND_CAPABILITIES`.

Use the existing guarded runner after staging variables and test accounts are
configured:

```powershell
npm run test:environment
node scripts/e2e-runner.cjs full --required --environment-preflighted
```

It rejects the production project by design. Stop if the target reference is
not the approved non-production project, a security assertion fails, Realtime
is unhealthy, or a recovery test fails.

## Owner checklist

1. Provide an existing disposable PostgreSQL 17/Supabase-compatible target at
   zero cost, or approve creation of a BitLocker-protected local VHDX and a
   download of the official PostgreSQL 17 binary ZIP. This approval does not
   authorize production access or hosted writes.
2. Name the recovery owner and approve a rehearsal that proves: clean install,
   upgrade from the intended ledger state, backup, restore into a separate
   disposable cluster, and synthetic-data integrity checks.
3. After that rehearsal, separately authorize the exact E2E containment
   script, if desired. E2E remains non-disposable; no rollback is automatic.
4. After E2E passes, separately authorize the exact production containment
   SQL/hash and its maintenance window. Stop on any preflight or postflight
   mismatch; do not weaken assertions or run rollback without a separate
   incident decision.
5. Configure staging with only the verified public capability names, create
   two disposable accounts, and run the focused live acceptance suite.
6. Verify deployment repository/branch protections, Pages isolation, hosted
   environment variable scopes, Supabase Auth URLs/redirects, licensing, and
   release owner approval before any push or deployment.

No production mutation, hosted migration, credential reset, deployment, push,
or data export is authorized by this runbook.
