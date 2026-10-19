# Production Daily Puzzle catalog — draft

Status: candidate content only; **not approved for production activation**. The
`20260921_daily_puzzle_trust_boundary.sql` seed rows are explicitly development
/ E2E fixtures (`dailydev…`) and must not remain enabled in a production
catalog. Do not copy puzzle content from `data/puzzles.json` or a third-party
collection to fill the production catalog.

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

The smallest intended data correction, after schema preflight and content
approval, is forward-only: disable all `dailydev%` catalog rows; refuse to
proceed if any existing assignment references one; insert the approved
production catalog idempotently; and verify the final enabled set. Preserve all
assignment and progression rows. The migration must not rewrite the Daily RPC,
move verifier, XP amount, assignment state, or progression behavior. If content
approval is still pending, insert approved candidates disabled (or omit them)
and leave no development fixture selectable in production.
