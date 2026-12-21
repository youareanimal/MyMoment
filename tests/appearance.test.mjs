import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { changeLolMapPicture, lolMapPictureCatalog, parseLolMapPictures, selectedLolMapPictureKeys } from "../ui/lol-map-pictures.ts";
import { matchMapView } from "../ui/match-map.ts";
import { artworkUrl } from "../ui/online-art.ts";
import {
  appearanceFormat, appearanceRevision, defaultAppearance, defaultConfig, defaultMatchSpotlight,
  defaultMatchSpotlightOpacity, defaultPair, isRasterData,
  parseAppearance, serializeAppearance, wallpaperSource,
} from "../ui/appearance-model.ts";

const doc = (lol, val, revision = 4) => JSON.stringify({ format: appearanceFormat, revision, games: { lol, val } });

test("two distinct built-in wallpapers, no remote dependencies", () => {
  const pair = defaultPair();
  assert.equal(wallpaperSource("lol", pair.lol), "/default-art/lol-default.webp");
  assert.equal(wallpaperSource("val", pair.val), "/default-art/val-red-streaks.png");
  assert.equal(wallpaperSource("val", {...pair.val, paper:"val-ribbon"}), "/default-art/val-red-ribbon.png");
  assert.equal(wallpaperSource("val", {...pair.val, paper:"val-legacy"}), "/default-art/val-default.webp");
  assert.equal(wallpaperSource("val", {...pair.val, paper:"off"}), "");
  assert.equal(wallpaperSource("lol", {...pair.lol, paper:"off"}), "");
  assert.equal(wallpaperSource("lol", {...pair.lol, paper:"val-legacy"}), "/default-art/lol-default.webp");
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
  const { profiles, layout, replacedLegacyWallpaper } = parseAppearance(doc({ shade: 56, paper: "C", typography: "original", font: 117 }, { paper: "off" }, 2));
  assert.deepEqual([profiles.lol.sidebarScrim, profiles.lol.headerScrim, profiles.lol.workspaceScrim], [81, 84, 64]);
  assert.equal(profiles.lol.panelOpacity, 100);
  assert.equal(layout.typography, "original");
  assert.equal(layout.font, 117);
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
  const { profiles, layout } = parseAppearance(doc({ panelOpacity: -1, spacing: 1000, base: "url(https://example.com/track)" }, {}));
  assert.equal(profiles.lol.panelOpacity, 0);
  assert.equal(layout.spacing, 140);
  assert.equal(profiles.lol.base, defaultAppearance("lol").base);
});

test("user changes, colors and custom image survive a local round trip", () => {
  const p = defaultConfig();
  p.layout = { typography: "original", chineseTypography: "original", font: 118, spacing: 90, gameTabPressRangeBoost: 20, gameTabPressOpacityBoost: 20 };
  p.panelBlur = 17;
  p.profiles.lol = { ...p.profiles.lol, accent: "#767d4c", panelOpacity: 4 };
  const one = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  p.profiles.val = { ...p.profiles.val, paper: "personal", custom: one, brightness: 72, workspaceScrim: 0 };
  const raw = serializeAppearance(p);
  const { profiles, layout, panelBlur, migratedLayout } = parseAppearance(raw, "val");
  assert.deepEqual({ profiles, layout, panelBlur }, p);
  assert.equal(migratedLayout, false);
  assert.equal(wallpaperSource("val", profiles.val), one);
  const saved = JSON.parse(raw);
  assert.equal(saved.revision, appearanceRevision);
  assert.deepEqual(saved.layout, p.layout);
  for (const style of Object.values(saved.games))
    for (const key of ["typography", "font", "spacing"]) assert.equal(Object.hasOwn(style, key), false);
});

test("an older configuration keeps the active game's layout; themes remain independent", () => {
  const raw = doc(
    { font: 93, spacing: 87, typography: "original", accent: "#7a7c9d", paper: "off" },
    { font: 117, spacing: 122, typography: "official", accent: "#a23344", workspaceScrim: 0 }
  );
  const lol = parseAppearance(raw, "lol");
  const val = parseAppearance(raw, "val");
  assert.equal(lol.migratedLayout, true);
  assert.deepEqual(lol.layout, { typography: "original", chineseTypography: "original", font: 93, spacing: 87, gameTabPressRangeBoost: 20, gameTabPressOpacityBoost: 20 });
  assert.deepEqual(val.layout, { typography: "official", chineseTypography: "original", font: 117, spacing: 122, gameTabPressRangeBoost: 20, gameTabPressOpacityBoost: 20 });
  assert.deepEqual(lol.profiles, val.profiles);
  assert.equal(val.profiles.lol.accent, "#7a7c9d");
  assert.equal(val.profiles.lol.paper, "off");
  assert.equal(val.profiles.val.workspaceScrim, 0);
  assert.deepEqual(parseAppearance(serializeAppearance(val), "lol").layout, val.layout);
});

test("shared layout is authoritative and safely bounded on import", () => {
  const config = JSON.parse(doc({ font: 100, typography: "original" }, { spacing: 100 }, appearanceRevision));
  assert.throws(() => parseAppearance(JSON.stringify(config)), /缺少两款游戏共用/);
  config.layout = { font: 401, spacing: -5, typography: "malformed" };
  const legacyIgnored = parseAppearance(JSON.stringify(config), "val");
  assert.deepEqual(legacyIgnored.layout, { typography: "official", chineseTypography: "original", font: 118, spacing: 75, gameTabPressRangeBoost: 20, gameTabPressOpacityBoost: 20 });
});

test("match hover highlight range is shared, optional in old configs, and bounded", () => {
  const base = defaultConfig();
  assert.equal(parseAppearance(serializeAppearance(base)).layout.matchSpotlight ?? defaultMatchSpotlight, defaultMatchSpotlight);
  for (const [value, expected] of [[0, 0], [70, 70], [200, 200], [290, 200], [-6, 0], [63.4, 63]]) {
    const raw = serializeAppearance({ ...base, layout: { ...base.layout, matchSpotlight: value } });
    const json = JSON.parse(raw);
    assert.equal(json.layout.matchSpotlight, value);
    assert.equal(Object.hasOwn(json.games.lol, "matchSpotlight"), false);
    assert.equal(Object.hasOwn(json.games.val, "matchSpotlight"), false);
    for (const game of ["lol", "val"]) assert.equal(parseAppearance(raw, game).layout.matchSpotlight, expected);
  }
});

test("match hover opacity is shared, compatible with old exports, and independent of radius", () => {
  const config = defaultConfig();
  const legacy = parseAppearance(serializeAppearance(config));
  assert.equal(legacy.layout.matchSpotlightOpacity ?? defaultMatchSpotlightOpacity, defaultMatchSpotlightOpacity);
  for (const [value, expected] of [[0, 0], [35, 35], [100, 100], [175, 100], [-8, 0], [62.6, 63]]) {
    const raw = serializeAppearance({ ...config, layout: { ...config.layout, matchSpotlight: 91, matchSpotlightOpacity: value } });
    for (const game of ["lol", "val"]) {
      const { layout } = parseAppearance(raw, game);
      assert.equal(layout.matchSpotlightOpacity, expected);
      assert.equal(layout.matchSpotlight, 91);
    }
  }
});

test("top game button highlight range and opacity are shared and independent", () => {
  const config = defaultConfig();
  const previous = parseAppearance(serializeAppearance(config)).layout;
  assert.equal(previous.gameTabSpotlight, undefined);
  assert.equal(previous.gameTabSpotlightOpacity, undefined);
  const raw = serializeAppearance({
    ...config,
    layout: { ...config.layout, matchSpotlight: 85, matchSpotlightOpacity: 70, gameTabSpotlight: 251, gameTabSpotlightOpacity: -1 },
  });
  for (const game of ["lol", "val"]) {
    const { layout } = parseAppearance(raw, game);
    assert.equal(layout.gameTabSpotlight, 200);
    assert.equal(layout.gameTabSpotlightOpacity, 0);
    assert.equal(layout.matchSpotlight, 85);
    assert.equal(layout.matchSpotlightOpacity, 70);
  }
  const doc = JSON.parse(raw);
  assert.equal(doc.games.lol.gameTabSpotlight, undefined);
  assert.equal(doc.games.val.gameTabSpotlightOpacity, undefined);
  doc.layout.gameTabSpotlight = 0;
  doc.layout.gameTabSpotlightOpacity = 100;
  const preferences = parseAppearance(JSON.stringify(doc)).layout;
  assert.equal(preferences.gameTabSpotlight, 0);
  assert.equal(preferences.gameTabSpotlightOpacity, 100);
});

test("hero text rails are set by the profile, not the row's artwork", () => {
  const styles = ["poster.css", "lol-client-banner.css"]
    .map((name) => readFileSync(new URL("../ui/" + name, import.meta.url), "utf8"))
    .join("\n");
  assert.match(styles, /@container \(width >= 1050px\)\s*\{\s*html\[data-poster-shared-text-rails\][^{}]*\.heroInfo\s*\{/);
  assert.doesNotMatch(styles,
    /:has\([^{}]*\.matchHero(?:Art|Backdrop|Avatar)\b[^{}]*\.heroInfo\b[^{}]*\{[^{}]*\b(?:inset(?:-[\w-]+)?|left|right|translate|transform)\s*:/,
    "switching between skin, champion, and portrait art must not move the hero text rail",
  );
});

test("LoL map recognition never turns a generic ARAM mode or map12 into a specific bridge", () => {
  for (const [name, id, badge] of [
    ["召唤师峡谷", "rift", "lol-badge-rift"],
    ["召唤师峡谷（经典）", "rift", undefined],
    ["Map11", "rift", undefined],
    ["Summoner’s Rift", "rift", "lol-badge-rift"],
    ["嚎哭深渊", "abyss", "lol-badge-aram"],
    ["咆哮深淵", "abyss", undefined],
    ["屠夫之橋", "butcher", undefined],
    ["Butcher’s Bridge", "butcher", "lol-badge-aram"],
    ["绽灵桥", "koeshin", undefined],
    ["莲华栈桥", "koeshin", undefined],
    ["Koeshin's Crossing", "koeshin", undefined],
  ]) {
    const view = matchMapView("lol", name, undefined, true);
    assert.equal(view.lolMap, id, name);
    assert.equal(view.inlineMapBadge, badge, name);
    assert.equal(view.mapUnknown, false, name);
  }
  for (const raw of [undefined, "", "12", "Map 12", "ARAM", "海克斯大乱斗", "未识别", "进步之桥"]) {
    const view = matchMapView("lol", raw, "大乱斗", true);
    assert.equal(view.lolMap, undefined, raw);
    assert.equal(view.inlineMapBadge, "lol-badge-aram", raw);
    assert.deepEqual(selectedLolMapPictureKeys({koeshin:"lol-map-picture-koeshin-scene"}, view.lolMap), []);
  }
  assert.equal(matchMapView("lol", "屠夫之桥", "大乱斗", false).lolMap, undefined);
  assert.equal(matchMapView("val", "Howling Abyss", "ARAM", true).lolMap, undefined);
  assert.equal(matchMapView("val", "亚海悬城", "普通", true).mapLabel, "亚海悬城");
});

test("LoL picture settings retain separate known choices and only same-map fallbacks", () => {
  const raw = JSON.stringify({
    rift: "lol-map-picture-rift-north", abyss: "lol-map-12",
    butcher: "lol-map-picture-butcher-scene", koeshin: "lol-map-picture-koeshin-minimap",
    val: "val-bogus", other: "https://example.org/img",
  });
  const prefs = parseLolMapPictures(raw);
  assert.deepEqual(Object.keys(prefs), ["rift", "abyss", "butcher", "koeshin"]);
  assert.deepEqual(parseLolMapPictures(JSON.stringify(prefs)), prefs);
  assert.deepEqual(parseLolMapPictures("bad-json"), {});
  assert.deepEqual(parseLolMapPictures('{"rift":"https://example.org/img","abyss":"lol-map-picture-koeshin-scene"}'), {});
  assert.deepEqual(selectedLolMapPictureKeys({}, "rift"), []);
  assert.deepEqual(selectedLolMapPictureKeys(prefs, "rift"), ["lol-map-picture-rift-north", "lol-map-11"]);
  assert.deepEqual(selectedLolMapPictureKeys(prefs, "abyss"), ["lol-map-12"]);
  assert.deepEqual(selectedLolMapPictureKeys(prefs, "butcher"), ["lol-map-picture-butcher-scene", "lol-map-picture-butcher-minimap"]);
  assert.deepEqual(selectedLolMapPictureKeys(prefs, "koeshin"), ["lol-map-picture-koeshin-minimap", "lol-map-picture-koeshin-scene"]);
  const reset = changeLolMapPicture(prefs, "rift", "");
  assert.deepEqual(reset, { abyss: prefs.abyss, butcher: prefs.butcher, koeshin: prefs.koeshin });
  assert.equal(changeLolMapPicture(prefs, "abyss", prefs.rift), prefs);
  for (const [id, row] of Object.entries(lolMapPictureCatalog)) {
    for (const {key} of row.choices) {
      assert.match(artworkUrl(key, 9, true), /^http:\/\/moment\.localhost\/art\/lol-map-[a-z0-9-]+\?v=9&local=1$/);
      const fallbacks = selectedLolMapPictureKeys({[id]:key}, id);
      assert.ok(fallbacks.every(name => row.choices.some(option => option.key === name)));
    }
  }
  assert.equal(artworkUrl("lol-map-picture-arbitrary-url", 0, false), undefined);
});

test("LoL map UI options have an exact native allowlist and do not widen shared visibility", () => {
  const ui = Object.values(lolMapPictureCatalog)
    .flatMap(row => row.choices.map(({key}) => key)).filter(key => key.startsWith("lol-map-picture-"));
  const backend = readFileSync(new URL("../src/artwork/lol_maps.rs", import.meta.url), "utf8");
  const mapped = [...backend.matchAll(/"(lol-map-picture-[a-z0-9-]+)" => "https:\/\/(?:raw\.communitydragon\.org|cmsassets\.rgpub\.io)\//g)]
    .map(match => match[1]);
  assert.deepEqual(new Set(mapped), new Set(ui));
  const css = readFileSync(new URL("../ui/poster.css", import.meta.url), "utf8");
  assert.match(css, /data-poster-hidden~="mapArt"[^{}]*\.matchStripeMapArt:not\(\[data-selected-lol-map-picture\]\)/);
});
