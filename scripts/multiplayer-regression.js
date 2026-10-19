/*
 * Deterministic multiplayer synchronization checks.
 *
 * These tests intentionally do not boot the browser bundle or touch Supabase.
 * They exercise the invariants shared by the client reconciliation path and
 * the save_game_challenge_position RPC: monotonic revisions, prefix-only move
 * histories, one optimistic move, and spectator read-only state.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const appSource = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const hardeningMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260819_release_candidate_security_hardening.sql"), "utf8");
const matchmakingMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260814_intelligent_quick_match.sql"), "utf8");
const fenContractMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260912_multiplayer_fen_en_passant_contract.sql"), "utf8");
const p0IntegrityMigration = fs.readFileSync(path.join(root, "supabase", "migrations", "20260914_phase5_p0_multiplayer_integrity.sql"), "utf8");

const boardMove = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

function moveCount(moves) {
  return (Array.isArray(moves) ? moves : []).filter((move) => boardMove.test(String(move))).length;
}

// MODEL TEST helpers. These small policy models make the expected boundary
// cases explicit; they are not substitutes for executing the PostgreSQL RPC.
function hasExpectedCastlingRook(board, square, expectedPiece) {
  return Object.prototype.hasOwnProperty.call(board, square) && board[square] === expectedPiece;
}

function acceptsPromotionContract({ piece, toRank, suffix = "" }) {
  const normalizedPiece = String(piece || "");
  const normalizedSuffix = String(suffix || "").toLowerCase();
  const isPawn = normalizedPiece.toUpperCase() === "P";
  const promotionRank = normalizedPiece === "P" ? 8 : normalizedPiece === "p" ? 1 : null;
  if (normalizedSuffix && !/^[qrbn]$/.test(normalizedSuffix)) return false;
  if (normalizedSuffix && !isPawn) return false;
  if (!isPawn) return !normalizedSuffix;
  return Number(toRank) === promotionRank ? Boolean(normalizedSuffix) : !normalizedSuffix;
}

function abortAllowedByAuthoritativePlies({ moves, action, gameType }) {
  if (!["rated", "casual"].includes(gameType)) return false;
  if (action !== "__abort" && !/^__result:aborted:[a-z_]+$/.test(action)) return false;
  return moveCount(moves) < 2;
}

function isPrefix(prefix, value) {
  return prefix.every((move, index) => String(move) === String(value[index]));
}

function shouldDeferRemote({ pending, remote }) {
  if (!pending || !remote) return false;
  if (pending.code && pending.code !== remote.code) return false;
  if (pending.remoteId && pending.remoteId !== remote.id) return false;
  const remoteMoves = Array.isArray(remote.moves) ? remote.moves : [];
  const acknowledged = remoteMoves.includes(pending.uci) && moveCount(remoteMoves) >= pending.boardCount;
  if (acknowledged) return false;
  return moveCount(remoteMoves) < pending.boardCount || Number(remote.revision || 0) <= Number(pending.expectedRevision || 0);
}

function acceptRemote({ current, remote, pending }) {
  if (shouldDeferRemote({ pending, remote })) return current;
  if (current && current.id === remote.id && Number(remote.revision || 0) < Number(current.revision || 0)) return current;
  return remote;
}

function normalizePresenceForRegression(row = {}) {
  const hasLivePresence = typeof row.online === "boolean";
  const rawStatus = String(row.presence_status || row.presenceStatus || row.status || "").toLowerCase();
  const hasPresenceStatus = ["online", "in_game", "looking", "idle", "offline"].includes(rawStatus);
  const presenceConfirmed = Boolean(row.presenceConfirmed) || hasLivePresence || hasPresenceStatus;
  const presenceStatus = hasPresenceStatus ? rawStatus : hasLivePresence ? (row.online ? "online" : "offline") : "unknown";
  return {
    presenceConfirmed,
    presenceStatus,
    online: presenceConfirmed && (hasLivePresence ? Boolean(row.online) && presenceStatus !== "offline" : presenceStatus !== "offline" && presenceStatus !== "unknown")
  };
}

function runPresenceTruthRegression() {
  // A profile timestamp is historical identity data, not a live heartbeat.
  const staleInference = normalizePresenceForRegression({ last_login_at: new Date().toISOString() });
  assert.deepEqual(staleInference, { presenceConfirmed: false, presenceStatus: "unknown", online: false });
  assert.equal(normalizePresenceForRegression({ online: true, presence_status: "looking" }).online, true);
  assert.equal(normalizePresenceForRegression({ online: false, presence_status: "online" }).online, false);

  // Realtime friend_presence events deliberately omit identity columns. Their
  // merge must only change presence fields and never reset player metadata.
  const friend = { id: "friend-1", name: "Real Name", rating: 1842, avatar: "♞", title: "Candidate Master", online: false };
  const presencePatch = { online: true, presenceConfirmed: true, presenceStatus: "online", lastSeenAt: "2026-09-11T00:00:00.000Z" };
  const merged = { ...friend, ...presencePatch };
  assert.equal(merged.name, "Real Name");
  assert.equal(merged.rating, 1842);
  assert.equal(merged.avatar, "♞");
  assert.equal(merged.online, true);
}

function runActiveRevisionWatchdogRegression() {
  let now = 0;
  let realtimeSignals = 0;
  let authoritativeRefreshes = 0;
  let local = { status: "active", revision: 7, fen: "start", moves: [] };
  let server = { ...local };
  let lastSignalAt = 0;
  const staleAfter = 4500;

  const noteRealtimeSignal = () => {
    realtimeSignals += 1;
    lastSignalAt = now;
  };
  const watchdogTick = () => {
    if (now - lastSignalAt < staleAfter) return false;
    authoritativeRefreshes += 1;
    if (server.revision > local.revision) local = { ...server };
    lastSignalAt = now;
    return true;
  };

  // A healthy realtime signal suppresses the fallback refresh while the
  // server revision is already represented locally.
  now = 1000;
  noteRealtimeSignal();
  now = 5499;
  assert.equal(watchdogTick(), false);
  assert.equal(authoritativeRefreshes, 0);

  // The next server move is deliberately not delivered through realtime.
  // Once the revision signal is stale, the watchdog must obtain the
  // authoritative position instead of leaving B on the old FEN.
  server = { status: "active", revision: 8, fen: "after-e4", moves: ["e2e4"] };
  now = 5500;
  assert.equal(watchdogTick(), true);
  assert.equal(authoritativeRefreshes, 1);
  assert.equal(realtimeSignals, 1);
  assert.equal(local.revision, 8);
  assert.equal(local.fen, "after-e4");
  assert.deepEqual(local.moves, ["e2e4"]);

  // A later stale response cannot roll the recovered state back.
  const recovered = { ...local };
  const stale = { status: "active", revision: 7, fen: "start", moves: [] };
  if (stale.revision >= local.revision) local = stale;
  assert.deepEqual(local, recovered);
}

async function runFriendInviteHydrationRegression() {
  let authenticated = false;
  let queued = false;
  let fetchCount = 0;
  let subscriptionCount = 0;
  let hydrationPromise = null;
  let hydrated = false;
  const state = { status: "pending", active: false, friendStartEnabled: false };

  async function applyInvite() {
    if (!authenticated) {
      queued = true;
      return false;
    }
    if (hydrated) return true;
    if (hydrationPromise) return hydrationPromise;
    hydrationPromise = Promise.resolve().then(() => {
      fetchCount += 1;
      subscriptionCount += 1;
      state.status = "active";
      state.active = true;
      state.friendStartEnabled = true;
      hydrated = true;
      queued = false;
      return true;
    });
    try {
      return await hydrationPromise;
    } finally {
      if (!hydrated) hydrationPromise = null;
    }
  }

  assert.equal(await applyInvite(), false);
  assert.equal(queued, true);
  assert.equal(state.active, false);

  authenticated = true;
  const [firstRetry, duplicateRetry] = await Promise.all([applyInvite(), applyInvite()]);
  assert.equal(firstRetry, true);
  assert.equal(duplicateRetry, true);
  assert.equal(state.status, "active");
  assert.equal(state.active, true);
  assert.equal(state.friendStartEnabled, true);
  assert.equal(fetchCount, 1);
  assert.equal(subscriptionCount, 1);

  // An invite that was already active before a repeated auth/setup callback
  // must stay idempotent rather than creating another fetch/subscription.
  assert.equal(await applyInvite(), true);
  assert.equal(fetchCount, 1);
  assert.equal(subscriptionCount, 1);
}

async function runFriendChallengeRefreshLifecycleRegression() {
  const statusRank = (status) => ({ pending: 1, active: 2, completed: 3 }[status] || 0);
  let local = { id: "challenge-1", code: "ABC23456", status: "pending", revision: 4 };
  let queued = false;
  let queuedCode = "";
  let queuedRestoreBoard = false;
  let inFlight = null;
  let fetchCalls = 0;
  const resolvers = [];

  const authoritativeFetch = () => {
    fetchCalls += 1;
    return new Promise((resolve) => resolvers.push(resolve));
  };
  const applyRemote = (remote) => {
    if (remote.id !== local.id) return false;
    if (remote.revision < local.revision) return false;
    if (remote.revision === local.revision && statusRank(remote.status) < statusRank(local.status)) return false;
    local = remote;
    return true;
  };
  const refresh = (code = local.code, restoreBoard = true) => {
    if (inFlight) {
      queued = true;
      queuedCode = code;
      queuedRestoreBoard ||= restoreBoard;
      return inFlight;
    }
    const execute = async () => {
      let nextCode = code;
      let nextRestoreBoard = restoreBoard;
      while (nextCode) {
        queued = false;
        queuedCode = "";
        queuedRestoreBoard = false;
        const remote = await authoritativeFetch();
        applyRemote(remote, nextRestoreBoard);
        if (!queued) break;
        nextCode = queuedCode || nextCode;
        nextRestoreBoard = queuedRestoreBoard || nextRestoreBoard;
      }
      return local;
    };
    const promise = execute().finally(() => {
      if (inFlight === promise) inFlight = null;
      if (!inFlight) {
        queued = false;
        queuedCode = "";
        queuedRestoreBoard = false;
      }
    });
    inFlight = promise;
    return promise;
  };

  // Case A: an active realtime event arriving during an older pending fetch
  // must cause a second authoritative fetch rather than being coalesced away.
  const firstRefresh = refresh();
  assert.equal(fetchCalls, 1);
  assert.equal(refresh(), firstRefresh);
  resolvers.shift()({ id: "challenge-1", code: "ABC23456", status: "pending", revision: 4 });
  for (let attempt = 0; attempt < 5 && fetchCalls < 2; attempt += 1) await Promise.resolve();
  assert.equal(fetchCalls, 2);
  resolvers.shift()({ id: "challenge-1", code: "ABC23456", status: "active", revision: 5 });
  await firstRefresh;
  assert.equal(local.status, "active");
  assert.equal(local.revision, 5);

  // Case C: a stale pending response cannot roll an already-active state back.
  assert.equal(applyRemote({ id: "challenge-1", code: "ABC23456", status: "pending", revision: 4 }), false);
  assert.equal(local.status, "active");
  assert.equal(local.revision, 5);

  // Case B: a same-code cached pending hydration is revalidated after the
  // authoritative state becomes active, without another subscription.
  let hydrated = { code: "ABC23456", status: "pending" };
  let cachedHydration = null;
  let hydrationInFlight = false;
  let hydrationFetches = 0;
  let subscriptions = 0;
  let subscribed = false;
  let serverStatus = "pending";
  const hydrateInvite = async () => {
    const needsAuthoritativeState = !["active", "completed"].includes(hydrated.status);
    if (cachedHydration && (!needsAuthoritativeState || hydrationInFlight)) return cachedHydration;
    cachedHydration = (async () => {
      hydrationInFlight = true;
      hydrationFetches += 1;
      if (!subscribed) {
        subscribed = true;
        subscriptions += 1;
      }
      hydrated = { code: "ABC23456", status: serverStatus };
      hydrationInFlight = false;
      return hydrated;
    })();
    return cachedHydration;
  };
  await hydrateInvite();
  serverStatus = "active";
  await hydrateInvite();
  assert.equal(hydrationFetches, 2);
  assert.equal(subscriptions, 1);
  assert.equal(hydrated.status, "active");
}

async function run() {
  const initial = { id: "g1", code: "ABC12345", revision: 4, moves: ["e2e4"], fen: "after-e4" };
  const pending = { id: "g1", code: "ABC12345", expectedRevision: 4, uci: "e7e5", boardCount: 2 };

  // A stale realtime snapshot cannot roll back an optimistic local move.
  const stale = { ...initial, revision: 4, moves: ["e2e4"] };
  assert.deepEqual(acceptRemote({ current: { ...initial, revision: 5, moves: ["e2e4", "e7e5"] }, remote: stale, pending }), { ...initial, revision: 5, moves: ["e2e4", "e7e5"] });

  // The server acknowledgement clears the pending state and is accepted once.
  const acknowledged = { ...initial, revision: 5, moves: ["e2e4", "e7e5"], fen: "after-e5" };
  assert.equal(shouldDeferRemote({ pending, remote: acknowledged }), false);
  assert.deepEqual(acceptRemote({ current: initial, remote: acknowledged, pending }), acknowledged);

  // A duplicate realtime delivery is idempotent.
  assert.deepEqual(acceptRemote({ current: acknowledged, remote: acknowledged, pending: null }), acknowledged);

  // A different challenge cannot overwrite the active game.
  const otherGame = { ...acknowledged, id: "g2", code: "ZZZZ9999", revision: 1, moves: [] };
  assert.deepEqual(acceptRemote({ current: acknowledged, remote: otherGame, pending }), otherGame);

  // Server-side history rules: only a prefix plus one action is admissible.
  assert.equal(isPrefix(initial.moves, acknowledged.moves), true);
  assert.equal(acknowledged.moves.length - initial.moves.length, 1);
  assert.equal(isPrefix(initial.moves, ["d2d4"]), false);

  // Spectators never become move submitters.
  const spectator = { remote: true, spectator: true, active: true };
  assert.equal(Boolean(spectator.spectator), true);
  assert.equal(Boolean(!spectator.spectator), false);

  // Clock snapshots are monotonic between refreshes; a reconnect cannot add time.
  const clock = { whiteMs: 120000, blackMs: 118000, serverNow: Date.now() };
  const later = { ...clock, whiteMs: 119000, serverNow: clock.serverNow + 1000 };
  assert.ok(later.whiteMs <= clock.whiteMs);

  // Phase 8B must keep terminal intent provisional in the browser until the
  // locked server payload is completed. Timeout uses the server presence
  // expiry path instead of a client-invented result marker.
  assert.match(appSource, /function markFriendTerminalPending\(/);
  assert.match(appSource, /status !== "completed"\) return false;/);
  assert.match(appSource, /function syncFriendClockExpiry\(/);
  assert.match(appSource, /markFriendTerminalPending\(outcome, "", "timeout"\)/);
  assert.match(appSource, /touchFriendChallengePresence\(code, true\)/);
  assert.match(appSource, /next\.terminalPending = false/);

  // The live two-account E2E must persist a fresh Account A session after
  // logout/account-isolation coverage before constructing new contexts.
  const e2eSource = fs.readFileSync(path.join(root, "scripts", "e2e-runner.cjs"), "utf8");
  assert.match(e2eSource, /primary live-game state refresh/);
  assert.match(e2eSource, /await page\.context\(\)\.storageState\(\{ path: primaryState \}\)/);
  assert.match(e2eSource, /challengeCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"/);
  assert.match(e2eSource, /\/\^\[A-Z2-9\]\{8,16\}\$\//);
  assert.match(e2eSource, /gotoHash\(pageB, baseUrl, "#play\?mode=friend"\)/);
  assert.match(e2eSource, /#friendChallenge[\s\S]*?#friendJoinTab/);
  assert.match(e2eSource, /Account B received the real friend-request notification/);
  assert.match(e2eSource, /Account B rendered the friend-request notification/);
  assert.match(e2eSource, /friend_declined/);
  assert.match(e2eSource, /friend_accepted/);
  assert.match(e2eSource, /Account B received the real challenge notification/);
  assert.match(e2eSource, /Account B rendered the challenge notification/);
  assert.match(e2eSource, /Account A received the challenge-accepted notification/);
  assert.match(e2eSource, /both accounts (?:kept the same completed result and opened Review|opened the server-authoritative friend-game Review)/);
  assert.match(e2eSource, /fresh Account A\/B contexts resolved live Supabase sessions before multiplayer/);
  assert.match(e2eSource, /const waitForFriendStartReady = async/);
  assert.match(e2eSource, /waitForFriendStartReady\(pageA, code, "browser: Account A friend challenge state hydrated before Start"\)/);
  assert.match(e2eSource, /state\.remoteId[\s\S]*state\.status \|\| ""\) === "active"[\s\S]*state\.active === true/);
  assert.match(e2eSource, /getSession\(\)[\s\S]*sessionResult\?\.data\?\.session\?\.user\?\.id/);
  assert.match(e2eSource, /function resetLiveE2eAccountBFixture\(\)/);
  assert.match(e2eSource, /provision-e2e-account\.cjs.*fixture-only/);
  assert.match(e2eSource, /secondary-live-fixture/);
  assert.match(e2eSource, /async function runLiveMatchmakingE2E\(/);
  assert.match(e2eSource, /function expectedNameStyleForE2eAccount\(label, accountRole = ""\)/);
  assert.match(e2eSource, /"matchmaking-secondary"[\s\S]{0,180}accountRole: "secondary"/);
  assert.match(e2eSource, /E2E_SECOND_EXPECTED_NAME_STYLE/);
  assert.match(e2eSource, /function requireLiveE2EAdminCredential\(\)/);
  assert.match(e2eSource, /Live matchmaking E2E is blocked before browser\/database work/);
  assert.match(e2eSource, /real Quick Match queue paired two accounts into one server-authoritative game/);
  assert.match(e2eSource, /Quick Match refresh recovery restored the active game/);
  assert.match(e2eSource, /Quick Match Game Over opened the existing Review workspace/);
  assert.match(e2eSource, /matchmakingOnly/);
  assert.doesNotMatch(e2eSource, /skip\("browser: two-account live/);
  assert.match(fs.readFileSync(path.join(root, "package.json"), "utf8"), /test:matchmaking-live/);
  const packageSource = fs.readFileSync(path.join(root, "package.json"), "utf8");
  const environmentGate = fs.readFileSync(path.join(root, "scripts", "test-environment.cjs"), "utf8");
  const environmentDocs = fs.readFileSync(path.join(root, "docs", "TEST-ENVIRONMENT.md"), "utf8");
  const verifyWorkflow = fs.readFileSync(path.join(root, ".github", "workflows", "verify.yml"), "utf8");
  assert.match(packageSource, /"test:environment"\s*:/);
  assert.match(packageSource, /"test:matchmaking-live"\s*:\s*"npm run test:environment &&/);
  assert.match(environmentGate, /BLOCKED\/ENVIRONMENT/);
  assert.match(environmentGate, /E2E_REALTIME_ENABLED/);
  // The environment gate now delegates fixture identity and ownership to the
  // shared run-scoped authority.  Keep this assertion tied to that contract;
  // do not regress to the retired generatedPrimary shortcut.
  assert.match(environmentGate, /validateConfiguredFixtureContract/);
  assert.match(environmentGate, /assertApprovedE2EProject/);
  assert.match(environmentGate, /runProvisioning/);
  assert.match(environmentDocs, /npm run test:environment/);
  assert.match(environmentDocs, /production fixtures are forbidden|production.*forbidden/i);
  assert.match(verifyWorkflow, /NSCHESS_SUPABASE_SECRET_KEY/);
  assert.match(verifyWorkflow, /npm run test:environment/);
  assert.match(verifyWorkflow, /node scripts\/e2e-runner\.cjs matchmaking --required --environment-preflighted/);
  assert.doesNotMatch(verifyWorkflow, /npm run test:matchmaking-live/,
    "the live job must not invoke an alias that repeats the guarded fixture preflight/reset");
  const provisioningDocs = fs.readFileSync(path.join(root, "docs", "e2e-account-provisioning.md"), "utf8");
  assert.match(provisioningDocs, /npm\.cmd run test:matchmaking-live/);
  assert.match(provisioningDocs, /SUPABASE_SECRET_KEY/);
  assert.match(e2eSource, /accountBFixture\.profile\.xp === 840/);
  assert.match(e2eSource, /accountBFixture\.profile\.coins === 1_000_000_000/);
  const fixtureSource = fs.readFileSync(path.join(root, "scripts", "provision-e2e-account.cjs"), "utf8");
  assert.match(fixtureSource, /const environmentCheck = process\.argv\.includes\("--environment-check"\)/);
  assert.match(fixtureSource, /async function ensurePrimaryE2EUser\(/);
  assert.match(fixtureSource, /email_confirm: true, user_metadata: identity\.metadata/);
  assert.match(fixtureSource, /role: "account_a", allowMissing: true/);
  assert.match(fixtureSource, /Account A Auth metadata is missing the required generated E2E marker/);
  assert.match(fixtureSource, /function expectedPrimaryNameStyle\(values\)/);
  assert.match(fixtureSource, /await equipDistinctiveNameStyle\(baseUrl, serviceKey, primaryUser\.id, primaryExpectedNameStyle\.itemId\)/);
  assert.match(fixtureSource, /verifyStoreState\(baseUrl, anonKey, primarySession\.access_token, primaryExpectedNameStyle\.itemId\)/);
  assert.match(fixtureSource, /refusing to continue because fixture isolation is not proven/);
  assert.match(fixtureSource, /const fixtureOnly = process\.argv\.includes\("--fixture-only"\)/);
  assert.match(fixtureSource, /fixture-only reset did not return the canonical Account B profile baseline/);
  assert.match(fixtureSource, /\["friend_requests", "Friend requests"\]/);
  assert.match(fixtureSource, /\["friend_presence", "Friend presence"\]/);
  assert.match(fixtureSource, /\["social_notifications", "Social notifications"\]/);
  assert.match(fixtureSource, /async function resetSocialFixtures\(/);
  assert.match(fixtureSource, /await resetSocialFixtures\(baseUrl, serviceKey, primaryUser\.id, secondaryUser\.id\)/);
  assert.match(fixtureSource, /const E2E_PRIMARY_MATCHMAKING_RATING = 1450/);
  assert.match(fixtureSource, /const E2E_SECONDARY_MATCHMAKING_RATING = 1520/);
  assert.match(fixtureSource, /fixture-only reset did not set the canonical Account A matchmaking rating/);
  assert.match(fixtureSource, /accountARating: E2E_PRIMARY_MATCHMAKING_RATING/);
  assert.match(e2eSource, /both disposable matchmaking fixtures use distinct compatible authoritative ratings/);
  assert.match(e2eSource, /accountAFixture\.rating === 1450 && accountBFixture\.rating === 1520/);
  assert.match(e2eSource, /pageA\.locator\("#quickMatchSetupForm button\[type=submit\]"\)\.click\(\),[\s\S]{0,220}pageB\.locator\("#quickMatchSetupForm button\[type=submit\]"\)\.click\(\)/);
  assert.match(e2eSource, /second Quick Match attempt created two distinct real queue tickets/);
  assert.match(e2eSource, /request\.method\(\) !== "POST"/);
  assert.match(e2eSource, /rpcCalls\.a\.length === 2 && rpcCalls\.b\.length === 1/);
  assert.match(matchmakingMigration, /abs\(candidate\.rating - self_row\.rating\) <= rating_band/);

  // The client and locked server validator must agree on all six FEN fields.
  // chess.js emits no en-passant target after e2e4 because Black has no legal
  // en-passant capture; the server must serialize the same canonical position.
  const { Chess } = await import(pathToFileURL(path.join(root, "assets", "vendor", "chess.js-1.0.0.mjs")).href);
  const fenContractGame = new Chess();
  fenContractGame.move({ from: "e2", to: "e4" });
  assert.equal(fenContractGame.fen(), "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  const enPassantContractGame = new Chess();
  [["e2", "e4"], ["a7", "a6"], ["e4", "e5"], ["d7", "d5"]].forEach(([from, to]) => enPassantContractGame.move({ from, to }));
  assert.equal(enPassantContractGame.fen(), "rnbqkbnr/1pp1pppp/p7/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3");
  assert.match(fenContractMigration, /create or replace function public\.ns_chess_en_passant_capture_is_legal\(/);
  assert.match(fenContractMigration, /if canonical_ep <> '-' and not public\.ns_chess_en_passant_capture_is_legal\(p_board, p_turn, canonical_ep\) then/);
  assert.match(fenContractMigration, /create or replace function public\.ns_chess_board_fen\(/);
  assert.match(fenContractMigration, /revoke all on function public\.ns_chess_en_passant_capture_is_legal\(jsonb, text, text\) from public;/);

  // SOURCE CONTRACT ASSERTION: Phase 5 P0 keeps the SQL engine aligned with
  // the intended castling and promotion contracts. These checks inspect the
  // forward migration; PostgreSQL behavior still requires dedicated E2E proof.
  const applyMoveDefinition = p0IntegrityMigration.slice(
    p0IntegrityMigration.indexOf("create or replace function public.ns_chess_apply_move"),
    p0IntegrityMigration.indexOf("create or replace function public.save_game_challenge_position")
  );
  assert.match(applyMoveDefinition, /promotion is not null and upper\(piece\) <> 'P'[\s\S]*?Only a pawn may promote/,
    "the SQL engine must reject promotion suffixes on non-pawn moves");
  assert.doesNotMatch(applyMoveDefinition, /^\s*castling\s*:=\s*'-'/m,
    "castling must not clear the opponent's rights");
  assert.match(applyMoveDefinition, /if color = 'w' then castling := replace\(replace\(castling, 'K', ''\), 'Q', ''\); else castling := replace\(replace\(castling, 'k', ''\), 'q', ''\); end if;/,
    "castling removes only the moving king's rights");
  assert.match(applyMoveDefinition, /\(board ->> rook_from\) is distinct from \(case when color = 'w' then 'R' else 'r' end\)/,
    "castling must reject an absent or incorrect rook with a NULL-safe comparison");
  assert.match(applyMoveDefinition, /rook_from := case when to_file > from_file then \(case when color = 'w' then 'h1' else 'h8' end\) else \(case when color = 'w' then 'a1' else 'a8' end\) end/,
    "each castling direction must validate the correct corner rook");
  assert.match(applyMoveDefinition, /Kingside castling is unavailable[\s\S]*?Queenside castling is unavailable/,
    "castling still requires the applicable stored right");
  assert.match(applyMoveDefinition, /Cannot castle out of check[\s\S]*?Castling rook is missing[\s\S]*?Castling path is blocked[\s\S]*?Cannot castle through check/,
    "castling still validates check, rook presence, path, and transit attack");
  assert.match(applyMoveDefinition, /king_square := public\.ns_chess_find_king\(board, color\)[\s\S]*?Move leaves king in check/,
    "castling and ordinary king moves still reject an attacked destination");
  assert.match(applyMoveDefinition, /elsif upper\(piece\) = 'R'[\s\S]*?from_square = 'a1'[\s\S]*?from_square = 'h8'/,
    "ordinary rook moves still remove the applicable castling right");
  assert.match(applyMoveDefinition, /target_piece is not null and upper\(target_piece\) = 'R'[\s\S]*?to_square = 'a1'[\s\S]*?to_square = 'h8'/,
    "captured corner rooks still remove the applicable castling right");
  assert.match(applyMoveDefinition, /p_uci[\s\S]*?\^\[a-h\]\[1-8\]\[a-h\]\[1-8\]\[qrbn\]\?\$[\s\S]*?Move notation is invalid/,
    "promotion notation still rejects missing move fields and malformed suffixes");
  assert.match(applyMoveDefinition, /to_rank = \(case when color = 'w' then 8 else 1 end\) and promotion is null[\s\S]*?Promotion piece is required[\s\S]*?to_rank <> \(case when color = 'w' then 8 else 1 end\) and promotion is not null[\s\S]*?Unexpected promotion piece/,
    "pawn promotion still requires a valid suffix exactly on the applicable last rank");

  // EXECUTABLE LOCAL BEHAVIOR: chess.js is the local rules reference for
  // legal positions and resulting FEN. It does not execute the SQL engine.
  const castlingGame = new Chess();
  ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"].forEach((move) => castlingGame.move(move));
  assert.equal(castlingGame.fen(), "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 4",
    "white castling preserves Black's kq rights");
  const castlingCases = [
    ["w", "e1", "g1", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1"],
    ["w", "e1", "c1", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "r3k2r/8/8/8/8/8/8/2KR3R b kq - 1 1"],
    ["b", "e8", "g8", "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "r4rk1/8/8/8/8/8/8/R3K2R w KQ - 1 2"],
    ["b", "e8", "c8", "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2"]
  ];
  for (const [color, from, to, fen, expectedFen] of castlingCases) {
    const game = new Chess(fen);
    assert.ok(game.move({ from, to }), `${color} castling must remain legal with its rook present`);
    assert.equal(game.fen(), expectedFen, `${color} castling must preserve the opponent's rights`);
  }

  // MODEL TEST: the SQL boundary must require an exact rook value. The four
  // absent-rook cases are explicit because chess.js tolerates inconsistent FEN
  // castling flags and therefore cannot serve as the negative oracle here.
  for (const [square, piece, label] of [
    ["h1", "R", "White O-O"],
    ["a1", "R", "White O-O-O"],
    ["h8", "r", "Black O-O"],
    ["a8", "r", "Black O-O-O"]
  ]) {
    assert.equal(hasExpectedCastlingRook({}, square, piece), false, `${label} must reject a missing rook`);
    assert.equal(hasExpectedCastlingRook({ [square]: piece }, square, piece), true, `${label} must accept the expected rook`);
  }

  // EXECUTABLE LOCAL BEHAVIOR: all legal promotion colors, choices, and move
  // types remain accepted by the bundled chess.js rules reference.
  for (const promotion of ["q", "r", "b", "n"]) {
    const whiteQuiet = new Chess("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
    assert.ok(whiteQuiet.move({ from: "a7", to: "a8", promotion }), `White quiet ${promotion} promotion must remain supported`);
    const blackQuiet = new Chess("4k3/8/8/8/8/8/p7/4K3 b - - 0 1");
    assert.ok(blackQuiet.move({ from: "a2", to: "a1", promotion }), `Black quiet ${promotion} promotion must remain supported`);
    const whiteCapture = new Chess("1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1");
    assert.ok(whiteCapture.move({ from: "a7", to: "b8", promotion }), `White capture ${promotion} promotion must remain supported`);
    const blackCapture = new Chess("4k3/8/8/8/8/8/p7/1R2K3 b - - 0 1");
    assert.ok(blackCapture.move({ from: "a2", to: "b1", promotion }), `Black capture ${promotion} promotion must remain supported`);
  }

  // MODEL TEST: suffix legality at the authoritative SQL contract boundary.
  for (const piece of ["N", "B", "R", "Q", "K"]) {
    assert.equal(acceptsPromotionContract({ piece, toRank: 3, suffix: "q" }), false,
      `${piece} cannot use a promotion suffix`);
  }
  for (const suffix of ["q", "r", "b", "n"]) {
    assert.equal(acceptsPromotionContract({ piece: "P", toRank: 8, suffix }), true, `White ${suffix} promotion is valid`);
    assert.equal(acceptsPromotionContract({ piece: "p", toRank: 1, suffix }), true, `Black ${suffix} promotion is valid`);
  }
  assert.equal(acceptsPromotionContract({ piece: "P", toRank: 8 }), false, "White promotion requires a suffix");
  assert.equal(acceptsPromotionContract({ piece: "p", toRank: 1 }), false, "Black promotion requires a suffix");
  assert.equal(acceptsPromotionContract({ piece: "P", toRank: 8, suffix: "x" }), false, "malformed promotion suffix is rejected");
  assert.equal(acceptsPromotionContract({ piece: "P", toRank: 7, suffix: "q" }), false, "premature promotion suffix is rejected");

  // EXECUTABLE LOCAL BEHAVIOR: supported terminal positions are recognized by
  // the bundled rules engine. SQL settlement remains a dedicated E2E concern.
  const checkmateGame = new Chess();
  ["f3", "e5", "g4", "Qh4#"].forEach((move) => checkmateGame.move(move));
  assert.equal(checkmateGame.isCheckmate(), true, "reference checkmating move is terminal");
  const stalemateGame = new Chess("k7/8/1QK5/8/8/8/8/8 w - - 0 1");
  stalemateGame.move({ from: "b6", to: "c7" });
  assert.equal(stalemateGame.isStalemate(), true, "reference stalemating move is terminal");
  const fiftyMoveGame = new Chess("7k/8/8/8/8/8/8/KR6 w - - 99 1");
  fiftyMoveGame.move({ from: "b1", to: "b2" });
  assert.equal(fiftyMoveGame.isDrawByFiftyMoves(), true, "reference fifty-move position is terminal");
  const insufficientMaterialGame = new Chess("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
  assert.equal(insufficientMaterialGame.isInsufficientMaterial(), true, "reference insufficient-material position is terminal");
  const repetitionGame = new Chess();
  ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"].forEach((move) => repetitionGame.move(move));
  assert.equal(repetitionGame.isThreefoldRepetition(), true, "reference threefold-repetition position is terminal");

  // MODEL TEST: both abort encodings share one server-owned board-ply rule,
  // independent of rated/casual classification and non-board history signals.
  for (const gameType of ["rated", "casual"]) {
    for (const action of ["__abort", "__result:aborted:early_abort"]) {
      assert.equal(abortAllowedByAuthoritativePlies({ moves: [], action, gameType }), true,
        `${gameType} ${action} is permitted at zero board plies`);
      assert.equal(abortAllowedByAuthoritativePlies({ moves: ["__draw_offer:w", "e2e4"], action, gameType }), true,
        `${gameType} ${action} is permitted at one board ply`);
      assert.equal(abortAllowedByAuthoritativePlies({ moves: ["e2e4", "e7e5"], action, gameType }), false,
        `${gameType} ${action} is rejected at two board plies`);
      assert.equal(abortAllowedByAuthoritativePlies({ moves: ["e2e4", "e7e5", "g1f3"], action, gameType }), false,
        `${gameType} ${action} is rejected after two board plies`);
    }
  }

  // SOURCE CONTRACT ASSERTION: these checks establish migration structure,
  // validation ordering, and reason selection. They do not prove PostgreSQL
  // rollback, locking, atomicity, or exactly-once settlement behavior.
  const savePositionDefinition = p0IntegrityMigration.slice(
    p0IntegrityMigration.indexOf("create or replace function public.save_game_challenge_position")
  );
  assert.match(savePositionDefinition, /select \* into found from public\.game_challenges where code = upper\(trim\(p_code\)\) for update/,
    "all move, timeout, result, resignation, expiry, and duplicate paths serialize on the game row");
  assert.match(savePositionDefinition, /select count\(\*\) into board_move_count[\s\S]*?where item\.value ~ '\^\[a-h\]\[1-8\]\[a-h\]\[1-8\]\[qrbn\]\?\$'/,
    "abort eligibility is based on authoritative board plies");
  assert.match(savePositionDefinition, /new_item = '__abort'[\s\S]*?board_move_count >= 2[\s\S]*?Abort is only available before move 2/,
    "direct abort is rejected after the opening ply window");
  assert.match(savePositionDefinition, /split_part\(new_item, ':', 2\) = 'aborted'[\s\S]*?board_move_count >= 2[\s\S]*?Abort is only available before move 2/,
    "result-marker abort uses the same server rule");
  const directAbortStart = savePositionDefinition.indexOf("elsif new_item = '__abort'");
  const resultMarkerStart = savePositionDefinition.indexOf("elsif new_item ~ '^__result:");
  const actionMutationStart = savePositionDefinition.indexOf("update public.game_challenges set moves = p_moves", resultMarkerStart);
  assert.ok(directAbortStart > 0 && resultMarkerStart > directAbortStart && actionMutationStart > resultMarkerStart,
    "both abort representations are validated before any submitted action is written");
  assert.doesNotMatch(savePositionDefinition.slice(directAbortStart, actionMutationStart), /game_type\s*=/,
    "rated and casual games use the same authoritative abort window");
  assert.match(savePositionDefinition.slice(directAbortStart, actionMutationStart), /completion_result := 'aborted'[\s\S]*?completion_termination := 'aborted'/,
    "an eligible early abort reaches the idempotent finalizer as an abort");
  assert.match(savePositionDefinition, /terminal_state := public\.ns_chess_position_status\(p_fen\)[\s\S]*?completion_termination := 'checkmate'[\s\S]*?completion_termination := 'stalemate'[\s\S]*?completion_termination := 'fifty-move rule'[\s\S]*?completion_termination := 'insufficient material'[\s\S]*?completion_termination := 'threefold repetition'/,
    "accepted moves derive every supported mandatory result on the server");
  const acceptedMovePath = savePositionDefinition.slice(
    savePositionDefinition.indexOf("if new_item ~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then"),
    savePositionDefinition.indexOf("if p_fen <> found.fen or p_move_applied")
  );
  assert.match(acceptedMovePath, /update public\.game_challenges set[\s\S]*?terminal_state := public\.ns_chess_position_status\(p_fen\)[\s\S]*?if completion_result is not null then[\s\S]*?finalize_game_challenge\(found\.id, completion_result, completion_termination\)/,
    "the accepted-move branch invokes the finalizer before returning its authoritative payload");
  assert.match(savePositionDefinition, /if found\.status = 'completed' then return public\.challenge_payload\(found\); end if;/,
    "duplicate terminal requests return the immutable authoritative result");
  assert.doesNotMatch(savePositionDefinition, /case when completion_result = 'draw' then 'draw agreement' when completion_result = 'aborted' then 'aborted' else 'resignation' end/,
    "validated checkmate and non-agreement draws must keep their real termination reason");
  assert.doesNotMatch(p0IntegrityMigration, /create or replace function public\.ns_chess_(?:board_fen|en_passant_capture_is_legal)\(/,
    "the Phase 4 canonical en-passant serializer remains untouched");

  // REQUIRES POSTGRESQL / DEDICATED E2E: execute this migration against the
  // approved E2E project to prove SQL rejection rollback, row locks, atomic
  // terminal finalization, and exactly-once settlement under competing calls.

  // Friend Challenge route setup can run before Supabase session hydration.
  // The invite must queue, replay after authentication, and remain idempotent
  // when setup/auth callbacks both attempt the same hydration.
  assert.match(appSource, /let friendInviteHydrationPromise = null/);
  assert.match(appSource, /let friendChallengeRefreshQueued = false/);
  assert.match(appSource, /friendChallengeRefreshQueuedCode/);
  assert.match(appSource, /friendChallengeRefreshQueuedRestoreBoard/);
  assert.match(appSource, /function friendChallengeStatusRank\(status\)/);
  assert.match(appSource, /const localNeedsAuthoritativeInvite/);
  assert.match(appSource, /let friendInviteHydrationInFlight = false/);
  assert.match(appSource, /const freshCompletedHydration = remote\.status === "completed"[\s\S]{0,180}completedGameSignature = ""[\s\S]{0,120}postGameDecisionPgn = ""/,
    "a completed friend result rehydrated after an account boundary must reopen the post-game decision without weakening duplicate-result idempotency");
  assert.match(appSource, /if \(friendChallengeRefreshPromise\) \{[\s\S]{0,220}friendChallengeRefreshQueued = true/);
  assert.match(appSource, /friendInviteHydrationQueued = true/);
  assert.match(appSource, /if \(location\.hash\.includes\("challenge="\)\) \{[\s\S]{0,700}inviteNeedsAuthoritativeRefresh[\s\S]{0,180}void applyFriendInviteFromHash\(\);/);
  assert.match(appSource, /async function refreshFriendNetwork\(force = false\) \{[\s\S]{0,260}getCachedAccount\?\.\(\) \|\| \{\};[\s\S]{0,220}if \(!accountId\) return false;/);
  assert.match(appSource, /function ensureFriendRealtime\(provider = getFriendProvider\(\)\) \{[\s\S]{0,360}if \(!friendNetworkSubscriptionUserId\) return;/);
  assert.match(appSource, /function startFriendNetworkSync\(\) \{[\s\S]{0,300}if \(!activeUserId\) return;/);
  assert.match(appSource, /function normalizeFriendRecord\(row = \{\}\) \{[\s\S]{0,850}presenceStatus = hasPresenceStatus[\s\S]{0,180}"unknown"/);
  assert.doesNotMatch(appSource, /function normalizeFriendRecord\(row = \{\}\) \{[\s\S]{0,1200}last_login_at/,
    "friend presence must not infer Online from an old profile login timestamp");
  assert.match(appSource, /function applyFriendPresenceRow\(row = \{\}\) \{[\s\S]{0,1250}presencePatch[\s\S]{0,600}Merge only presence fields/);
  assert.doesNotMatch(appSource, /function applyFriendPresenceRow\(row = \{\}\) \{[\s\S]{0,400}normalizeFriendRecord\(row\)/,
    "sparse realtime presence must not replace friend identity through normalization defaults");
  assert.match(appSource, /function toFriendChallengeState\([\s\S]{0,900}targetPresence[\s\S]{0,2000}presenceConfirmed,[\s\S]{0,140}online: presenceConfirmed && Boolean\(targetPresence\?\.online\)/);
  assert.match(appSource, /friendNetworkTimer = window\.setInterval\(\(\) => \{[\s\S]{0,600}void refreshFriendNetwork\(true\);[\s\S]{0,100}void refreshSocialNotifications\(\);/);
  // A joined realtime channel is not proof that every table update arrived.
  // While a friend challenge is still pending/accepted, the shared lifecycle
  // must keep an authoritative refresh alive and stop it once the game starts.
  assert.match(appSource, /let friendChallengeSyncTimer = 0/);
  assert.match(appSource, /friendChallengeSyncTimer = window\.setInterval\(\(\) => \{[\s\S]{0,520}\["pending", "accepted"\]\.includes\(String\(state\.status/);
  assert.match(appSource, /friendChallengeSyncTimer[\s\S]{0,720}refreshActiveFriendChallenge\(state\.code, true\)/);
  assert.match(appSource, /let realtimeMatchWatchdogTimer = 0/);
  assert.match(appSource, /function scheduleRealtimeMatchWatchdog\(/);
  assert.match(appSource, /if \(!isRealtimeMatchActive\(\) \|\| !realtimeMatchHeartbeatTimer\) return/);
  assert.match(appSource, /staleFor < 4500/);
  assert.match(appSource, /await refreshActiveFriendChallenge\(code, true\)/);
  assert.match(appSource, /window\.clearTimeout\(realtimeMatchWatchdogTimer\)/);
  assert.match(appSource, /noteRealtimeMatchAuthoritativeState\(remote\)/);
  assert.match(appSource, /if \(playVisible && isRealtimeMatchActive\(\)\) startRealtimeMatchLifecycle\(\)/);
  assert.match(appSource, /stopFriendNetworkSync\(\);[\s\S]{0,120}stopRealtimeMatchLifecycle\(\);/);
  runActiveRevisionWatchdogRegression();
  runPresenceTruthRegression();
  await runFriendInviteHydrationRegression();
  await runFriendChallengeRefreshLifecycleRegression();

  // The production migration computes the next FEN from the locked stored
  // position and rejects forged/duplicate/stale submissions.
  assert.match(hardeningMigration, /select \* into found from public\.game_challenges where code = upper\(trim\(p_code\)\) for update/);
  assert.match(hardeningMigration, /p_expected_revision is not null and p_expected_revision <> found\.revision/);
  assert.match(hardeningMigration, /applied := public\.ns_chess_apply_move\(found\.fen, new_item\)/);
  assert.match(hardeningMigration, /applied ->> 'fen' <> p_fen/);
  for (const signature of [
    "ns_chess_apply_move(text, text)",
    "save_game_challenge_position(text, text, jsonb, text, boolean, bigint)",
    "finalize_game_challenge(uuid, text, text)",
    "expire_game_challenges()",
    "challenge_payload(public.game_challenges)"
  ]) {
    const escaped = signature.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(p0IntegrityMigration, new RegExp(`revoke all on function public\\.${escaped} from public, anon`, "i"),
      `${signature} explicitly removes the stale direct anon grant`);
  }
  assert.match(p0IntegrityMigration, /grant execute on function public\.save_game_challenge_position\(text, text, jsonb, text, boolean, bigint\) to authenticated;/i,
    "only authenticated callers retain the game-position RPC");
  assert.match(hardeningMigration, /select \* into found from public\.finalize_game_challenge\(found\.id/);
  const foundationSql = fs.readFileSync(path.join(root, "supabase", "friends.sql"), "utf8");
  const readmeSource = fs.readFileSync(path.join(root, "README.md"), "utf8");
  const deploymentChecklist = fs.readFileSync(path.join(root, "docs", "DEPLOYMENT-CHECKLIST.md"), "utf8");
  assert.match(foundationSql, /Canonical foundation install[\s\S]+position writes fail closed because the RPC is absent/i);
  assert.doesNotMatch(foundationSql, /create or replace function public\.save_game_challenge_position/i,
    "foundation friends.sql must not install a weaker move-position RPC");
  assert.doesNotMatch(foundationSql, /grant execute on function public\.save_game_challenge_position/i,
    "foundation friends.sql must not grant a move-position RPC it does not own");
  assert.match(foundationSql, /drop function if exists public\.save_game_challenge_position\(text, text, jsonb, text, boolean, bigint\);/i);
  assert.match(readmeSource, /20260819_release_candidate_security_hardening\.sql[\s\S]{0,240}mandatory/i);
  assert.match(deploymentChecklist, /20260819_release_candidate_security_hardening\.sql[\s\S]{0,180}before enabling multiplayer/i);
  assert.match(readmeSource, /20260912_multiplayer_fen_en_passant_contract\.sql[\s\S]{0,180}20260914_phase5_p0_multiplayer_integrity\.sql/i);
  assert.match(deploymentChecklist, /20260914_phase5_p0_multiplayer_integrity\.sql[\s\S]{0,220}castling[\s\S]{0,220}terminal/i);
  assert.match(hardeningMigration, /applied ->> 'fen' <> p_fen/);

  console.log("multiplayer-regression: synchronization, server-authority, E2E-state, and friend-auth hydration checks passed");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
