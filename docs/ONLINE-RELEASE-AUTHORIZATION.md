# NsChess secure online release authorization

## Release source

- Application candidate: `dd11f50a6f29a5c5b9327ea4fc15362c6ff5afaf`
- Source rollback checkpoint: `d85281a259fa7860c470d23360fa1059108931f8`
- Production Supabase project: `jfrvoykwowzthlvzwsmi`

The release must preserve the existing online website. It is not an offline-only
replacement and does not replace the backend.

## Verified production database changes

The owner manually executed and independently verified each of these narrowly
scoped changes:

1. P0 containment: anonymous raw-profile access is denied; the owner-only
   `profiles` policy is present; 37 internal RPCs are restricted; 37 approved
   client RPCs retain authenticated execution; the reward RPC is service-role
   only.
2. Social connections ACL: `PUBLIC` and `anon` execution are denied while
   `authenticated` and `service_role` retain execution for exactly
   `send_friend_request(uuid)`, `remove_friend(uuid)`, `block_user(uuid)`,
   `unblock_user(uuid)`, and `get_or_create_conversation(uuid)`.
3. Registration compatibility: `username_exists(text)` passed its independent
   catalog postflight. Its observed function-definition MD5 is
   `9569bb4358f988509db2d460f142076c`; its configuration MD5 is
   `c6f7be8495fdf899dfa4063232e04cbc`.

These findings do not prove end-to-end production behavior.

## Required production configuration

In the existing production hosting project only, set the production-scoped
environment value exactly as follows:

```text
NSCHESS_RELEASE_BACKEND_CAPABILITIES=social-legacy-profiles,social-legacy-challenges,social-legacy-connections,username-availability
```

Keep the existing production values scoped correctly:

- `SUPABASE_URL` — the HTTPS origin for `jfrvoykwowzthlvzwsmi`.
- `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`) — public browser key.
- `AUTH_SITE_URL` and `AUTH_REDIRECT_ORIGINS` — only confirmed production and
  approved preview origins.
- `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) — server-only;
  never expose it to `/api/auth-config`, browser code, or GitHub.

Do not enable `social`, `social-legacy-reporting`, `daily-puzzle`, `lessons`,
or `progression`. Those features remain fail-closed until their backend
contracts have separate approval and acceptance evidence.

## Deferred evidence

- Live two-account online acceptance: **DEFERRED / UNVERIFIED**.
- End-to-end production registration: **DEFERRED / UNVERIFIED**.
- Human matchmaking pairing: **DEFERRED / UNVERIFIED**.

They must not be described as passed in release notes, approval records, or
deployment verification.

## Owner deployment sequence

1. Confirm the active hosting project, production domain, repository linkage,
   production branch, and whether a branch push can deploy publicly. Also
   confirm that legacy GitHub Pages from `main` cannot publish an unintended
   second version.
2. Set the exact capability manifest above in the Production scope; retain
   existing server-only credentials as secrets.
3. After a separate push authorization, create only the isolated review branch
   with this exact command. It does not push `main`:

   ```powershell
   git push --set-upstream origin HEAD:refs/heads/release/nschess-online-dd11f50
   ```

   Do not use `--force`, and stop if the provider indicates that this branch
   can publish to the public production origin.
4. Observe the branch deployment's routing before any promotion. Approve
   production promotion only after the deployment shows the expected commit,
   production origin, `/api/auth-config` capability manifest, and approved
   redirect origins. Use the hosting provider's protected production-promotion
   control or reviewed pull request; do not push directly to `main`.

## Recovery and rollback

- A transaction rollback protects only a failed SQL transaction. It is not a
  recovery plan for a successful hosted change.
- Do **not** run the P0 containment rollback: it would re-open the contained
  anonymous profile/RPC exposure.
- For a frontend compatibility fault, first remove only the affected capability
  from `NSCHESS_RELEASE_BACKEND_CAPABILITIES` and redeploy. This fails closed
  without changing database ACLs, policies, functions, or user records.
- For a broader frontend fault, promote the previous verified hosting deployment
  or create a new non-force Git revert after reviewing the affected commits.
  Preserve `d85281a` as the source rollback reference.
- Leave `username_exists(text)` in place unless a separately reviewed,
  forward-only database correction is authorized. It exposes only the intended
  boolean availability result and does not modify profile rows.
