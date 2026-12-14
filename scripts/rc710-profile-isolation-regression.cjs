"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const migration = fs.readFileSync(
  path.join(root, "supabase", "migrations", "20261023053227_rc710_p0_profile_isolation.sql"),
  "utf8"
);
const normalized = migration.replace(/\s+/g, " ").toLowerCase();

assert.match(migration, /begin;[\s\S]*?commit;/i, "the hotfix is transactional");
assert.match(migration, /profile preflight failed: profiles has an unreviewed rls policy/i,
  "unknown policy state aborts before privilege changes");
assert.match(migration, /profile preflight failed: expected profile columns are missing/i,
  "unexpected schema versions fail closed");
assert.match(migration, /p\.prosecdef[\s\S]*?p\.proowner = 'postgres'::regrole[\s\S]*?p\.prosrc ilike '%auth\.uid\(\)%'/i,
  "legacy profile RPC must be the reviewed identity-aware definer");

assert.match(normalized, /revoke all privileges on table public\.profiles from public, anon, authenticated/,
  "raw profile table grants are reset for both browser roles");
assert.match(normalized, /grant select on table public\.profiles to authenticated/,
  "signed-in account screens retain raw access to the owner row");
assert.match(normalized, /grant update \(avatar, country_flag, title, friends, last_login_at, updated_at, display_name\)/,
  "authenticated profile writes remain limited to intended fields");
assert.match(normalized, /create policy "profile owner read" on public\.profiles for select to authenticated using \(auth\.uid\(\) = id\)/,
  "authenticated profile reads are owner-scoped");
assert.match(normalized, /create policy "profile owner update" on public\.profiles for update to authenticated using \(auth\.uid\(\) = id\) with check \(auth\.uid\(\) = id\)/,
  "authenticated profile updates are owner-scoped");
assert.match(normalized, /revoke all on function public\.get_public_player_profile\(uuid\) from public, anon/,
  "the old sanitized UUID profile endpoint is no longer anonymous");
assert.match(normalized, /grant execute on function public\.get_public_player_profile\(uuid\) to authenticated/,
  "the deployed signed-in client retains its sanitized profile endpoint");
assert.match(normalized, /profile postflight failed: anon table privileges remain/,
  "postflight checks effective anonymous table access");
assert.match(normalized,
  /for profile_column in select a\.attname from pg_attribute a where a\.attrelid = 'public\.profiles'::regclass and a\.attnum > 0 and not a\.attisdropped loop if has_column_privilege\('anon', 'public\.profiles', profile_column, 'select'\)/,
  "postflight checks inherited and direct anonymous column privileges");
assert.match(normalized,
  /profile_column = any \(array\[\s*'avatar', 'country_flag', 'title', 'friends', 'last_login_at', 'updated_at', 'display_name'\s*\]\)/,
  "postflight constrains authenticated column updates to the reviewed allowlist");
assert.match(normalized, /has_column_privilege\('authenticated', 'public\.profiles', 'coins', 'update'\)/,
  "postflight protects wallet columns from authenticated direct writes");
assert.match(normalized, /profile postflight failed: legacy profile rpc grants are incompatible/,
  "postflight checks legacy RPC role compatibility");
assert.doesNotMatch(migration, /\b(?:insert\s+into|update\s+[a-z_]+\s+set|delete\s+from|drop\s+table|truncate)\b/i,
  "the hotfix does not mutate or delete user data");

process.stdout.write("PASS: RC7.10 P0 profile isolation source contract; no database was contacted.\n");
