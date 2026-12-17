import test from "node:test";
import assert from "node:assert/strict";
import {
  appearanceFormat, defaultAppearance, defaultPair, isRasterData,
  parseAppearance, serializeAppearance, wallpaperSource,
} from "../ui/appearance-model.ts";

const doc = (lol, val, revision = 4) => JSON.stringify({ format: appearanceFormat, revision, games: { lol, val } });

test("two distinct built-in wallpapers, no remote dependencies", () => {
  const pair = defaultPair();
  assert.equal(wallpaperSource("lol", pair.lol), "/default-art/lol-default.webp");
  assert.equal(wallpaperSource("val", pair.val), "/default-art/val-default.webp");
  assert.notEqual(pair.lol.accent, pair.val.accent);
});

test("retains three independent zero scrims and independent panel alpha", () => {
  const { profiles } = parseAppearance(doc(
    { sidebarScrim: 0, headerScrim: 21, workspaceScrim: 60, panelOpacity: 0 },
    { sidebarScrim: 70, headerScrim: 0, workspaceScrim: 0, panelOpacity: 49 },
  ));
  assert.deepEqual([profiles.lol.sidebarScrim, profiles.lol.headerScrim, profiles.lol.workspaceScrim, profiles.lol.panelOpacity], [0, 21, 60, 0]);
  assert.deepEqual([profiles.val.sidebarScrim, profiles.val.headerScrim, profiles.val.workspaceScrim, profiles.val.panelOpacity], [70, 0, 0, 49]);
});

test("migrates legacy shading; a missing panel control preserves existing fill", () => {
  const { profiles, replacedLegacyWallpaper } = parseAppearance(doc({ shade: 56, paper: "C", typography: "original", font: 117 }, { paper: "off" }, 2));
  assert.deepEqual([profiles.lol.sidebarScrim, profiles.lol.headerScrim, profiles.lol.workspaceScrim], [81, 84, 64]);
  assert.equal(profiles.lol.panelOpacity, 100);
  assert.equal(profiles.lol.typography, "original");
  assert.equal(profiles.lol.font, 117);
  assert.equal(replacedLegacyWallpaper, true);
  assert.equal(profiles.lol.paper, "builtin");
  assert.equal(wallpaperSource("val", profiles.val), "");
});

test("safe validation and bounds, no external image or injected style", () => {
  assert.equal(isRasterData("https://example.com/track.png"), false);
  assert.equal(isRasterData("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.throws(() => parseAppearance(doc({ paper: "personal" }, {})), /没有包含/);
  assert.throws(() => parseAppearance(doc({ custom: "file:///C:/test.png" }, {})), /不支持/);
  assert.throws(() => parseAppearance(doc({}, {}, 100)), /更新/);
  assert.throws(() => parseAppearance("x".repeat(2_000_001)), /2 MB/);
  const { profiles } = parseAppearance(doc({ panelOpacity: -1, spacing: 1000, base: "url(https://example.com/track)" }, {}));
  assert.equal(profiles.lol.panelOpacity, 0);
  assert.equal(profiles.lol.spacing, 140);
  assert.equal(profiles.lol.base, defaultAppearance("lol").base);
});

test("user changes, colors and custom image survive a local round trip", () => {
  const p = defaultPair();
  p.lol = { ...p.lol, accent: "#767d4c", spacing: 90, panelOpacity: 4, typography: "original" };
  const one = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  p.val = { ...p.val, paper: "personal", custom: one, brightness: 72, workspaceScrim: 0 };
  assert.deepEqual(parseAppearance(serializeAppearance(p)).profiles, p);
  assert.equal(wallpaperSource("val", p.val), one);
});
