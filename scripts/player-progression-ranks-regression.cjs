const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const app = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "assets", "app.css"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  const end = app.indexOf(endMarker, start);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return app.slice(start, end);
}

const levelsSource = sourceBetween("const learnerLevels = [", "const competitiveLeagueBands");
const helpersSource = sourceBetween("const competitiveLeagueBands", "// `profiles.public_id`");
const context = { Object, Number, Math };
vm.createContext(context);
vm.runInContext(`${levelsSource}\n${helpersSource}\nthis.progression = { getNsChessLeague, getNsChessPlayerLevel, learnerLevels, competitiveLeagueBands };`, context);
const { getNsChessLeague, getNsChessPlayerLevel, learnerLevels, competitiveLeagueBands } = context.progression;

assert.deepEqual(JSON.parse(JSON.stringify(learnerLevels)), [
  ["Level 1 Explorer", 0], ["Level 5 Adventurer", 80], ["Level 10 Knight", 180], ["Level 20 Guardian", 360],
  ["Level 35 Champion", 700], ["Level 50 Master", 1100], ["Level 75 Grandmaster", 1700], ["Level 100 Legend", 2500]
], "existing authoritative XP thresholds must remain unchanged");
assert.deepEqual(JSON.parse(JSON.stringify(competitiveLeagueBands.map(({ key, min, max }) => ({ key, min, max })))), [
  { key: "bronze", min: 400, max: 699 }, { key: "silver", min: 700, max: 999 },
  { key: "gold", min: 1000, max: 1299 }, { key: "platinum", min: 1300, max: 1599 },
  { key: "diamond", min: 1600, max: 1899 }, { key: "master", min: 1900, max: 2199 },
  { key: "grandmaster", min: 2200, max: 2499 }, { key: "legend", min: 2500, max: 3000 }
], "league boundaries must match the approved rules exactly");

[
  [400, "Bronze III"], [499, "Bronze III"], [500, "Bronze II"], [599, "Bronze II"], [600, "Bronze I"], [699, "Bronze I"],
  [700, "Silver III"], [999, "Silver I"], [1000, "Gold III"], [1299, "Gold I"], [1300, "Platinum III"], [1599, "Platinum I"],
  [1600, "Diamond III"], [1899, "Diamond I"], [1900, "Master III"], [2199, "Master I"], [2200, "Grandmaster III"], [2499, "Grandmaster I"],
  [2500, "Legend"], [3000, "Legend"]
].forEach(([rating, label]) => assert.equal(getNsChessLeague(rating)?.label, label, `${rating} should map to ${label}`));
[null, undefined, "", 399, 3001, Number.NaN, Number.POSITIVE_INFINITY].forEach((value) => {
  assert.equal(getNsChessLeague(value), null, `unverified rating ${String(value)} must not create a League`);
});

[
  [0, 1, "Explorer", "explorer"], [79, 1, "Explorer", "explorer"], [80, 5, "Adventurer", "explorer"], [180, 10, "Knight", "explorer"],
  [360, 20, "Guardian", "guardian"], [700, 35, "Champion", "guardian"], [1100, 50, "Master", "master"],
  [1700, 75, "Grandmaster", "grandmaster"], [2500, 100, "Legend", "legend"]
].forEach(([xp, level, title, prestige]) => {
  const resolved = getNsChessPlayerLevel(xp);
  assert.equal(resolved?.level, level, `${xp} XP must preserve Player Level ${level}`);
  assert.equal(resolved?.title, title, `${xp} XP must preserve ${title}`);
  assert.equal(resolved?.prestige, prestige, `${xp} XP must map to ${prestige} Player Level artwork`);
});
[null, undefined, "", -1, Number.NaN, Number.NEGATIVE_INFINITY].forEach((value) => assert.equal(getNsChessPlayerLevel(value), null, "unverified XP must not create a Player Level"));

assert.match(app, /profileData\.public_id/, "badge authority must require an authenticated profile row");
assert.match(app, /type === "puzzles" \|\| !account\.__globalLeaderboard \? null : gameRating/, "puzzle/local data must never create a competitive League");
assert.doesNotMatch(sourceBetween("function getAuthoritativeAccountProgression", "const profileAvatars"), /\b(fetch|rpc|PATCH|POST|saveProfile|settle)\b/i, "display authority helper must not write or request data");
assert.match(html, /data-player-progression-badges="header"/, "authenticated header progression mount is required");
assert.match(html, /data-player-progression-badges="profile"/, "profile progression mount is required");
assert.match(app, /createCompetitiveLeagueBadge\(league, \{ variant: "leaderboard" \}\)/, "verified leaderboard League rendering is required");
assert.match(app, /variant: "result", showLabel: false/, "match-result League marker is required");
assert.match(app, /getAuthoritativeAccountProgression\(\)\.rating/, "match-result League marker must use the verified signed-in account rating");
assert.match(app, /Your current League · \$\{currentLeague\.label\}/, "match-result League presentation must disclose that it is the player's current League, not historical");
assert.match(app, /not a historical rank at the time of this match/, "match-result League tooltip must prevent a historical-rank claim");
["bronze", "silver", "gold", "platinum", "diamond", "master", "grandmaster", "legend"].forEach((key) => {
  assert.match(css, new RegExp(`data-league=\\"${key}\\"`), `${key} badge styling is required`);
  assert.match(app, new RegExp(`${key}: \\"M`), `${key} needs an original silhouette path`);
});
assert.match(css, /progression-badge--level/, "Player Level artwork must remain visually distinct from League artwork");
assert.match(app, /progression-level-metal-frame/, "Player Level prestige needs a reusable metallic frame");
assert.match(app, /progression-level-laurel/, "higher Player Levels need an original laurel ornament");
assert.match(app, /progression-level-legend-rays/, "Legend Player Level needs a distinct static accent");
assert.match(app, /progression-level-number/, "compact Player Level badges require a readable level number");
["guardian", "master", "grandmaster", "legend"].forEach((prestige) => {
  assert.match(css, new RegExp(`data-level-prestige=\\"${prestige}\\"`), `${prestige} Player Level styling is required`);
});
assert.match(css, /prefers-reduced-motion/, "badge treatment must respect reduced-motion settings");

console.log("player-progression-ranks-regression: approved boundaries, authority gates, display-only behavior, accessibility hooks, and original badge variants passed");
