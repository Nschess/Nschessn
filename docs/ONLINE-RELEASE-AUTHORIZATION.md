# NsChess secure online release authorization

## Release source

- Application candidate: `dd11f50a6f29a5c5b9327ea4fc15362c6ff5afaf`
- Source rollback checkpoint: `d85281a259fa7860c470d23360fa1059108931f8`
- Production Supabase project: `jfrvoykwowzthlvzwsmi`

The release must preserve the existing online website. It is not an offline-only
replacement and does not replace the backend.

## Live release status

**LIVE — owner-confirmed production configuration.**

The owner confirmed that `main` at
`51d18fa330d7ccdb060ce2e4d4ab9d880b7b8ca9` was deployed through the existing
production hosting arrangement and that public `/api/auth-config` now returns
exactly these approved capabilities:

- `social-legacy-profiles`
- `social-legacy-challenges`
- `social-legacy-connections`
- `username-availability`

No optional backend capability is enabled. No database change, migration,
rollback, or infrastructure change is implied by this record.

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
- Full hosted backup and recovery: **DEFERRED / UNVERIFIED**.

They must not be described as passed in release notes, approval records, or
deployment verification.

## Owner deployment sequence

1. In the existing hosting project's settings, make one combined confirmation:
   its plan and projected usage are $0 with no paid add-ons or overage
   commitment; its Git repository is `Nschess/Nschessn`; its **Production
   Branch** is `main`; and its production domain is the intended NsChess site.
   The tracked GitHub Pages workflow also uses `main`, but is static-only and
   cannot supply the online `/api` features.
2. In that same Production environment, retain the existing values for
   `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`),
   `AUTH_SITE_URL`, approved `AUTH_REDIRECT_ORIGINS`, and server-only
   `SUPABASE_SECRET_KEY` (or its legacy alias). Set only this additional
   non-secret value:

   ```text
   NSCHESS_RELEASE_BACKEND_CAPABILITIES=social-legacy-profiles,social-legacy-challenges,social-legacy-connections,username-availability
   ```

3. After explicit production-push authorization, use this direct, non-force
   command from the checked-out release commit:

   ```powershell
   git push origin HEAD:refs/heads/main
   ```

   Stop if the hosting project does not show `main` as its Production Branch,
   if its plan is not confirmed $0, or if the expected production domain is not
   shown. Do not substitute another branch or provider.
4. Observe the resulting production deployment. Its commit must match the
   pushed commit, `/api/auth-config` must return the four-capability manifest,
   and only the reviewed production origin and redirect origins may be active.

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
