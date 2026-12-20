import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { latestLocalRiotIds, parseLocalRiotId, withLocalRiotIds } from "../scripts/recorded-riot-id.mjs";

const a = "11111111-2222-3333-4444-555555555555";
const b = "22222222-3333-4444-5555-666666666666";
const c = "33333333-4444-5555-6666-777777777777";
const record = (name, owner, local = true) =>
  "000002.000| ALWAYS| ROST| CONNECTION READY | Player 3) '" + name +
  "' " + (local ? "**LOCAL**" : "**REMOTE**") + " - Champion(Sett) SkinID(0) PUUID(" + owner + ")";
const session = (account = a, start = 1000) => ({ account, start });

test("parse only a complete quoted local ID tied to the same verified PUUID", () => {
  const x = parseLocalRiotId(record("Example#00017", a) + "\n" + record("Another#99999", b, false), session());
  assert.deepEqual(x, { account: a, at: 1000, fullId: "Example#00017" });
  const afterMarker = "000002.000| ALWAYS| ROST| CONNECTION READY | TeamOrder 0) 'Example#00017' **LOCAL** - Champion(Sett) PUUID(" + a + ")";
  assert.deepEqual(parseLocalRiotId(afterMarker, session()), { account: a, at: 1000, fullId: "Example#00017" });
  assert.equal(parseLocalRiotId(record("Another#99999", b), session()), undefined);
  assert.equal(parseLocalRiotId(record("Another#99999", b, false), session(b)), undefined);
  assert.equal(parseLocalRiotId(record("No Tag", a), session()), undefined);
  assert.equal(parseLocalRiotId(record("Fake#123#45678", a), session()), undefined);
  assert.equal(parseLocalRiotId(record("Extra#123456", a), session()), undefined);
  assert.equal(parseLocalRiotId(record("Example#00017", a).replace("**LOCAL**", "**LOCAL** **LOCAL**"), session()), undefined);
  assert.equal(parseLocalRiotId(record("Example#00017", a), undefined), undefined);
});

test("reject conflicting local claims at the newest timestamp without using a neighbor or stale title", () => {
  const older = parseLocalRiotId(record("Before#10000", a), session(a, 1000));
  const localConflict = parseLocalRiotId(
    record("After#40000", a) + "\n" + record("After#50000", a), session(a, 2000));
  assert.deepEqual(localConflict, { account: a, at: 2000, fullId: null });
  const secondCopy = parseLocalRiotId(record("After#50000", a), session(a, 2000));
  assert.equal(latestLocalRiotIds([older, localConflict, secondCopy]).has(a), false);
  assert.equal(latestLocalRiotIds([secondCopy, older, { ...secondCopy, fullId: "After#40000" }]).has(a), false);
  assert.deepEqual(latestLocalRiotIds([older, secondCopy, { ...secondCopy }]).get(a),
    { at: 2000, fullId: "After#50000" });
});

test("latest rename overrules old ID only for its exact account; VAL, unknown and alias data stay intact", () => {
  const idA = parseLocalRiotId(record("OldName#86753", a), session(a, 1000));
  const renamedA = parseLocalRiotId(record("NewName#54739", a), session(a, 3000));
  const idB = parseLocalRiotId(record("NewName#00042", b), session(b, 2000));
  const cut = latestLocalRiotIds([renamedA, idB, idA]);
  const va = { game: "lol", account: a, displayName: "OldName#86753", alias: "custom" };
  const vb = { game: "lol", account: b, displayName: "NewName" };
  const vc = { game: "lol", account: c, displayName: "NewName" };
  const vv = { ...va, game: "val" };
  const result = withLocalRiotIds([va, vb, vc, vv], cut);
  assert.deepEqual(result[0], { ...va, verifiedRiotId: "NewName#54739" });
  assert.deepEqual(result[1], { ...vb, verifiedRiotId: "NewName#00042" });
  assert.equal(result[2], vc);
  assert.equal(result[3], vv);
  assert.deepEqual(result.map(x => [x.game, x.account]), [va, vb, vc, vv].map(x => [x.game, x.account]));
});

const stageModule = new URL("../ui/model.ts", import.meta.url);
const resolveRoot = process.env.MYMOMENT_TEST_RESOLVE_ROOT || fileURLToPath(new URL("../", import.meta.url));
const { buildSync } = createRequire(path.join(resolveRoot, "package.json"))("esbuild");
const result = buildSync({
  stdin: { contents: readFileSync(stageModule, "utf8"), loader: "ts", resolveDir: path.join(resolveRoot, "ui") },
  bundle: true, write: false, format: "esm", platform: "node",
});
const { account, matchIdentity, testFilter, prefs } =
  await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));

test("shared display uses one exact suffix, preserves identity keys and old alias search", () => {
  const original = { game: "lol", account: a, displayName: "OldName#86753", alias: "My Nick",
    id: 71, match: "123456789012", tags: [], mtime: 1930000000000, online: true };
  const verified = { ...original, verifiedRiotId: "NewName#54739" };
  assert.equal(account(verified), "NewName#54739");
  assert.deepEqual(matchIdentity(original), matchIdentity(verified));
  assert.equal(account(original), "My Nick");
  assert.equal(account({ ...verified, verifiedRiotId: "New#Name#99999" }), "My Nick");
  assert.equal(account({ ...verified, game: "val" }), "My Nick");
  assert.ok(testFilter(verified, prefs, "My Nick"));
  assert.ok(testFilter(verified, prefs, "#54739"));
  assert.ok(testFilter(verified, prefs, "NewName#54739"));
});
