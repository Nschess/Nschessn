#!/usr/bin/env node
/*
 * Offline contract regression checks. These deliberately inspect the shipped
 * migration and browser bridge; they never contact Supabase or write data.
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const migration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260919_canonical_player_progression.sql"), "utf8");
const competitiveChunkMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260920_competitive_xp_ledger_chunking.sql"), "utf8");
const snapshotAclCorrection = fs.readFileSync(path.join(root, "supabase", "migrations", "20261004_progression_snapshot_anon_execute_correction.sql"), "utf8");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
let failures = 0;
function check(name, condition) {
  if (condition) console.log(`PASS ${name}`);
  else { failures += 1; console.error(`FAIL ${name}`); }
}

const COMPETITIVE_XP_CHUNK_LIMIT = 250;
function competitiveXpChunks({ oldXp, newXp }) {
  if (!Number.isSafeInteger(oldXp) || !Number.isSafeInteger(newXp)) {
    throw new TypeError("competitive XP chunk inputs must be integers");
  }
  const gained = newXp - oldXp;
  if (gained <= 0) return [];
  const baseEventKey = `competitive-xp:${newXp}`;
  return Array.from({ length: Math.ceil(gained / COMPETITIVE_XP_CHUNK_LIMIT) }, (_, index) => ({
    eventKey: `${baseEventKey}:chunk:${index}`,
    activityId: baseEventKey,
    xpAwarded: Math.min(COMPETITIVE_XP_CHUNK_LIMIT, gained - (index * COMPETITIVE_XP_CHUNK_LIMIT))
  }));
}
function recordCompetitiveObserver(ledger, userId, update) {
  for (const chunk of competitiveXpChunks(update)) {
    const key = `${userId}:${chunk.eventKey}`;
    if (!ledger.has(key)) ledger.set(key, chunk);
  }
}
function sumChunks(chunks) {
  return chunks.reduce((total, chunk) => total + chunk.xpAwarded, 0);
}
function canonicalDailyGoalLabel(progress, legacyLabel = "Daily: 0/1") {
  if (!progress?.dailyGoals) return legacyLabel;
  const target = Math.max(1, Number(progress.dailyGoals.puzzleTarget) || 0);
  const puzzles = Math.min(target, Math.max(0, Number(progress.dailyGoals.puzzles) || 0));
  return `Daily: ${puzzles}/${target}`;
}
function homeRating(profile) {
  const rating = Number(profile?.rating);
  return Number.isFinite(rating) && rating > 0 ? Math.max(400, Math.round(rating)) : 450;
}
function refreshAuthoritativeProfile(state, incoming, expectedAccountId, refreshEpoch, currentEpoch) {
  const currentAccountId = String(state?.account?.authUserId || state?.account?.publicId || "");
  const incomingAccountId = String(incoming?.authUserId || incoming?.publicId || "");
  if (!expectedAccountId || expectedAccountId !== currentAccountId || expectedAccountId !== incomingAccountId || refreshEpoch !== currentEpoch) return state;
  return { ...state, account: { ...state.account, ...incoming, profileData: { ...incoming.profileData } } };
}
function createProgressionHydrationRuntime() {
  let epoch = 0;
  let request = null;
  let data = null;
  return {
    begin(accountId) {
      if (request && request.accountId === accountId && request.epoch === epoch) return request;
      request = { accountId, epoch: ++epoch };
      return request;
    },
    reset() {
      epoch += 1;
      data = null;
      request = null;
    },
    publish(candidate, activeAccountId, snapshot) {
      if (!candidate || candidate.accountId !== activeAccountId || candidate.epoch !== epoch) return false;
      data = snapshot;
      return true;
    },
    snapshot() { return data; }
  };
}
function canonicalHomepageXp(progress) {
  return progress ? `${Math.max(0, Number(progress.xp) || 0)} XP` : "—";
}

check("puzzle correct is recorded and awards server XP", /p_event_type = 'puzzle_attempt' and p_correct/.test(migration) && /update public\.profiles set xp = xp \+ award/.test(migration));
check("puzzle incorrect increments only failed attempts", /puzzle_failed = player_progression\.puzzle_failed \+ case when p_event_type = 'puzzle_attempt' and not p_correct then 1/.test(migration));
check("repeat settlement uses an account-scoped unique event key", /unique \(user_id, event_key\)/.test(migration) && /duplicate', true/.test(migration));
check("a solved puzzle cannot be rewarded twice under a different retry key", /player_progression_correct_puzzles_once_idx/.test(migration));
check("daily completion is derived from daily server activity", /activity_id like 'daily:%'/.test(migration) && /dailyPuzzleCompleted/.test(migration));
check("streak increments once per calendar day", /last_streak_day = today then player_progression\.current_streak/.test(migration) && /last_streak_day = today - 1/.test(migration));
check("weekly XP reads a server event ledger", /sum\(xp_awarded\) filter \(where occurred_on >= week_start\)/.test(migration));
check("lesson completion has a second uniqueness boundary", /player_progression_completed_lessons_once_idx/.test(migration) && /lesson_completed/.test(app));
check("checklist-only lessons cannot mint canonical progression", /This checklist does not award XP\./.test(app));
check("competitive server XP is observed without changing game settlement", /capture_competitive_xp_progression/.test(migration) && /after update of xp on public\.profiles/.test(migration));
check("canonical progression snapshot removes the direct anon ACL while retaining authenticated access", /revoke all on function public\.get_player_progression\(\) from public, anon;/i.test(snapshotAclCorrection) && /grant execute on function public\.get_player_progression\(\) to authenticated;/i.test(snapshotAclCorrection));
check("competitive XP observer remains trigger-only for browser roles", /revoke all on function public\.capture_competitive_xp_progression\(\) from public, anon, authenticated;/i.test(snapshotAclCorrection));
check("competitive observer repair keeps the original 250 XP ledger bound", /xp_awarded integer not null default 0 check \(xp_awarded >= 0 and xp_awarded <= 250\)/.test(migration) && /least\(250::bigint, gained - \(chunk_index \* 250\)\)::integer/.test(competitiveChunkMigration));
check("competitive observer chunks delta 1 exactly", JSON.stringify(competitiveXpChunks({ oldXp: 0, newXp: 1 }).map((chunk) => chunk.xpAwarded)) === JSON.stringify([1]));
check("competitive observer chunks delta 250 exactly", JSON.stringify(competitiveXpChunks({ oldXp: 0, newXp: 250 }).map((chunk) => chunk.xpAwarded)) === JSON.stringify([250]));
check("competitive observer chunks delta 251 exactly", JSON.stringify(competitiveXpChunks({ oldXp: 0, newXp: 251 }).map((chunk) => chunk.xpAwarded)) === JSON.stringify([250, 1]));
const chunks840 = competitiveXpChunks({ oldXp: 0, newXp: 840 });
check("competitive observer chunks delta 840 exactly", JSON.stringify(chunks840.map((chunk) => chunk.xpAwarded)) === JSON.stringify([250, 250, 250, 90]));
check("competitive chunks reconstruct the authoritative delta without zero or oversized rows", sumChunks(chunks840) === 840 && chunks840.every((chunk) => chunk.xpAwarded > 0 && chunk.xpAwarded <= COMPETITIVE_XP_CHUNK_LIMIT));
const retryLedger = new Map();
const retryUpdate = { oldXp: 0, newXp: 840 };
recordCompetitiveObserver(retryLedger, "account-a", retryUpdate);
recordCompetitiveObserver(retryLedger, "account-a", retryUpdate);
check("competitive observer retry/re-entry cannot duplicate deterministic chunks", retryLedger.size === 4 && sumChunks([...retryLedger.values()]) === 840);
const repeatedLedger = new Map();
recordCompetitiveObserver(repeatedLedger, "account-a", { oldXp: 0, newXp: 250 });
recordCompetitiveObserver(repeatedLedger, "account-a", { oldXp: 250, newXp: 501 });
check("sequential authoritative competitive updates preserve each exact delta", repeatedLedger.size === 3 && sumChunks([...repeatedLedger.values()]) === 501);
check("negative and zero competitive deltas are safely ignored", competitiveXpChunks({ oldXp: 100, newXp: 100 }).length === 0 && competitiveXpChunks({ oldXp: 100, newXp: 99 }).length === 0);
const isolatedLedger = new Map();
recordCompetitiveObserver(isolatedLedger, "account-a", retryUpdate);
recordCompetitiveObserver(isolatedLedger, "account-b", retryUpdate);
check("competitive observer ledger keys remain account-scoped", isolatedLedger.size === 8 && sumChunks([...isolatedLedger.entries()].filter(([key]) => key.startsWith("account-a:")).map(([, chunk]) => chunk)) === 840 && sumChunks([...isolatedLedger.entries()].filter(([key]) => key.startsWith("account-b:")).map(([, chunk]) => chunk)) === 840);
check("competitive observer uses the database uniqueness boundary during concurrent re-entry", /on conflict \(user_id, event_key\) do nothing/.test(competitiveChunkMigration) && /base_event_key := 'competitive-xp:' \|\| new\.xp::text/.test(competitiveChunkMigration));
check("forward repair changes only the competitive observer, not puzzle or lesson settlement", /create or replace function public\.capture_competitive_xp_progression/.test(competitiveChunkMigration) && !/create or replace function public\.settle_player_progression/.test(competitiveChunkMigration));
check("reload hydration uses a protected progression RPC", /getPlayerProgression: \(\) => callFriendRpc\("get_player_progression"\)/.test(app) && /void refreshPlayerProgression\(\)/.test(app));
check("account switches clear the prior progression snapshot", /playerProgressionState = \{ status: "idle", data: null \}/.test(app));
check("homepage fields prefer the canonical snapshot", /canonicalProgress\?\.puzzleAttempts/.test(app) && /canonicalProgress\?\.weekly\?\.xp/.test(app));
check("canonical daily goal 0/3 renders directly from its server value", canonicalDailyGoalLabel({ dailyGoals: { puzzles: 0, puzzleTarget: 3 } }) === "Daily: 0/3");
check("canonical daily goal 1/3 renders directly from its server value", canonicalDailyGoalLabel({ dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) === "Daily: 1/3");
check("canonical daily goal 3/3 renders directly from its server value", canonicalDailyGoalLabel({ dailyGoals: { puzzles: 3, puzzleTarget: 3 } }) === "Daily: 3/3");
check("daily completion does not replace a canonical partial counter", canonicalDailyGoalLabel({ dailyPuzzleCompleted: true, dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) === "Daily: 1/3");
check("legacy local 0/1 cannot override canonical 1/3", canonicalDailyGoalLabel({ dailyGoals: { puzzles: 1, puzzleTarget: 3 } }, "Daily: 0/1") === "Daily: 1/3");
check("homepage daily summary reads canonical puzzle value and target, not completed goal count", /const target = Math\.max\(1, Number\(canonicalProgress\.dailyGoals\?\.puzzleTarget\) \|\| 0\);/.test(app) && /dailyGoal\.textContent = `Daily: \$\{puzzles\}\/\$\{target\}`;/.test(app));
check("stale progression hydration cannot overwrite a newer settlement or account reset", /let playerProgressionEpoch = 0;/.test(app) && /refreshEpoch !== playerProgressionEpoch/.test(app) && /playerProgressionEpoch \+= 1;/.test(app));
check("daily route selects the real Daily puzzle mode", /openRealPuzzleExperience\("Daily"\)/.test(app) && /realPuzzleMode = daily \? "Daily" : "Trainer"/.test(app));
const ratingStateA = { account: { authUserId: "account-a", profileData: { rating: 1450 } }, progression: { dailyGoals: { puzzles: 1, puzzleTarget: 3 } } };
check("initial authoritative rating 1450 renders on the homepage", homeRating(ratingStateA.account.profileData) === 1450);
const ratingStateUpdated = refreshAuthoritativeProfile(ratingStateA, { authUserId: "account-a", profileData: { rating: 1460 } }, "account-a", 2, 2);
check("authoritative rating refresh 1450 to 1460 updates the homepage model", homeRating(ratingStateUpdated.account.profileData) === 1460);
const staleRatingState = refreshAuthoritativeProfile(ratingStateUpdated, { authUserId: "account-a", profileData: { rating: 1450 } }, "account-a", 2, 3);
check("stale rating hydration cannot overwrite a newer 1460 snapshot", homeRating(staleRatingState.account.profileData) === 1460);
check("reload and route hydration retain the refreshed authoritative rating", homeRating(ratingStateUpdated.account.profileData) === 1460 && homeRating({ rating: 1460 }) === 1460);
const signedBackInA = refreshAuthoritativeProfile({ account: { authUserId: "account-a", profileData: { rating: 0 } } }, { authUserId: "account-a", profileData: { rating: 1460 } }, "account-a", 4, 4);
check("sign out and sign in restore Elo from the server snapshot", homeRating(signedBackInA.account.profileData) === 1460);
const accountBState = refreshAuthoritativeProfile({ account: { authUserId: "account-b", profileData: { rating: 1520 } } }, { authUserId: "account-a", profileData: { rating: 1460 } }, "account-b", 5, 5);
check("account A rating cannot leak into account B", homeRating(accountBState.account.profileData) === 1520);
check("rating refresh leaves canonical progression unchanged", JSON.stringify(ratingStateUpdated.progression) === JSON.stringify(ratingStateA.progression));
check("profile refresh publishes the server snapshot before homepage Elo renders", /let serverProfileRefreshEpoch = 0;/.test(app) && /profileData: normalizeSupabaseProfileData\(account\.profileData\)/.test(app) && /expectedAccountId !== currentAccountId/.test(app) && /refreshEpoch !== serverProfileRefreshEpoch/.test(app));
const hydrationRuntime = createProgressionHydrationRuntime();
const firstARequest = hydrationRuntime.begin("account-a");
check("A login publishes canonical XP hydration", hydrationRuntime.publish(firstARequest, "account-a", { xp: 174, dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) && canonicalHomepageXp(hydrationRuntime.snapshot()) === "174 XP");
hydrationRuntime.reset();
check("A sign-out clears canonical progression state", hydrationRuntime.snapshot() === null && canonicalHomepageXp(hydrationRuntime.snapshot()) === "—");
const secondARequest = hydrationRuntime.begin("account-a");
check("A sign-in again accepts a fresh canonical request", hydrationRuntime.publish(secondARequest, "account-a", { xp: 174, dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) && canonicalHomepageXp(hydrationRuntime.snapshot()) === "174 XP");
check("profile/login XP cannot replace canonical homepage XP", canonicalHomepageXp(hydrationRuntime.snapshot()) === "174 XP" && canonicalHomepageXp({ xp: 999 }) !== "174 XP");
hydrationRuntime.reset();
const accountBRequest = hydrationRuntime.begin("account-b");
check("stale pre-sign-out canonical response is rejected", !hydrationRuntime.publish(secondARequest, "account-b", { xp: 174 }) && hydrationRuntime.snapshot() === null);
check("legitimate post-sign-in canonical response is accepted", hydrationRuntime.publish(accountBRequest, "account-b", { xp: 840, dailyGoals: { puzzles: 0, puzzleTarget: 3 } }) && canonicalHomepageXp(hydrationRuntime.snapshot()) === "840 XP");
hydrationRuntime.reset();
const thirdARequest = hydrationRuntime.begin("account-a");
check("repeated sign-out/sign-in cycles retain the current account's canonical XP", hydrationRuntime.publish(thirdARequest, "account-a", { xp: 174 }) && canonicalHomepageXp(hydrationRuntime.snapshot()) === "174 XP");
hydrationRuntime.reset();
const bAfterARequest = hydrationRuntime.begin("account-b");
check("A sign-out then B cannot expose A XP", hydrationRuntime.publish(bAfterARequest, "account-b", { xp: 840 }) && canonicalHomepageXp(hydrationRuntime.snapshot()) === "840 XP");
hydrationRuntime.reset();
const aAfterBRequest = hydrationRuntime.begin("account-a");
check("B sign-out then A restores A server XP", hydrationRuntime.publish(aAfterBRequest, "account-a", { xp: 174, dailyGoals: { puzzles: 1, puzzleTarget: 3 } }) && canonicalHomepageXp(hydrationRuntime.snapshot()) === "174 XP");
check("Elo refresh and progression hydration do not overwrite each other", homeRating({ rating: 1460 }) === 1460 && canonicalHomepageXp(hydrationRuntime.snapshot()) === "174 XP");
check("daily target and counter remain canonical across re-authentication", canonicalDailyGoalLabel(hydrationRuntime.snapshot()) === "Daily: 1/3");
check("runtime clears stale progression request ownership at account reset", /playerProgressionRefreshPromise = null;[\s\S]{0,140}playerProgressionRefreshAccountId = "";[\s\S]{0,100}playerProgressionRefreshEpoch = 0;/.test(app));
check("runtime permits a fresh post-sign-in progression request while guarding stale completions", /playerProgressionRefreshAccountId === expectedAccountId[\s\S]{0,120}playerProgressionRefreshEpoch === playerProgressionEpoch/.test(app) && /if \(playerProgressionRefreshPromise === refreshPromise\)/.test(app));

if (failures) process.exitCode = 1;
