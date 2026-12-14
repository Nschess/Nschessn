# Production Daily Puzzle catalog — draft

Status: candidate content only; **not approved for production activation**.
The `20260921_daily_puzzle_trust_boundary.sql` file is retained as historical
migration source and includes three legacy development/E2E rows (`dailydev…`).
The forward-only `20261021_daily_puzzle_disable_development_seed.sql` migration
disables those exact rows after validating their content. It preserves catalog
rows and assignments and stops new users from receiving those fixtures. The
deterministic local browser/security tests now read the separate
`scripts/fixtures/daily-puzzle-development.json` file and do not depend on a
production seed. Do not copy puzzle content from `data/puzzles.json` or a
third-party collection to fill the production catalog.

## Candidate compositions

These three mate-in-one positions were composed afresh for this candidate from
piece placement and legal chess moves. They were not copied or transcribed from
an external puzzle collection or the repository puzzle pack. The keys below
are server-private catalog keys and must never be returned by the Daily RPC.

| Candidate key | Starting FEN | Solution UCI | Engine result | XP draft |
| --- | --- | --- | --- | ---: |
| `nsOriginalDailyMateA2026` | `7k/8/5KQ1/8/8/8/8/8 w - - 0 1` | `g6g7` | `Qg7#` | 10 |
| `nsOriginalDailyMateB2026` | `k7/8/1QK5/8/8/8/8/8 w - - 0 1` | `b6b7` | `Qb7#` | 10 |
| `nsOriginalDailyMateC2026` | `7k/8/6K1/8/8/8/8/R7 w - - 0 1` | `a1a8` | `Ra8#` | 10 |

The bundled `assets/vendor/chess.js-1.0.0.mjs` was used to validate each FEN,
confirm neither king is illegally in check before White's turn, confirm the
listed UCI move is legal, and confirm it is the sole mate-in-one move. This is
technical chess validation, not legal review or a claim that these common chess
motifs are unprecedented.

## Rights and activation gate

The source process is documented, but the organization has not yet recorded
that it accepts these assistant-composed positions as original Nschess content
or that it has the necessary rights to publish them. Therefore this draft does
**not** authorize enabling them. Keep production Daily unavailable until the
content owner explicitly approves this catalog under the organization's
content/rights policy, or supplies a separately documented rights-cleared
catalog. No third-party source is silently substituted.

The exact forward-only fixture retirement is fail-closed: it updates only the
`enabled` flag for the three known fixture keys when every identifying puzzle
field matches; it raises an exception if an operator has repurposed one of
those keys. It does not delete or update any assignment, progression row, or
other catalog entry. Existing assignments to a retired fixture remain
resumable, so this correction stops new fixture assignment but does not revoke
already-issued assignments. The schema/ledger rehearsal must confirm this
migration is applied before the app is exposed. The migration does not rewrite
the Daily RPC, move verifier, XP amount, or assignment behavior.

No production puzzle catalog has been approved. Keep production Daily Puzzle
unavailable until the content owner approves this catalog under the
organization's content/rights policy or supplies separately documented,
rights-cleared content. A future content migration must be forward-only,
idempotent, and must insert approved entries disabled unless activation is
explicitly approved. Verify the final enabled set without altering any existing
production puzzle or assignment.
