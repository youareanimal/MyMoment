import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appearanceFormat, appearanceRevision, defaultAppearance, defaultConfig, defaultMatchSpotlight, defaultTextAccent,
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

test("menu surface can be completely clear without changing other masks or text",async()=>{
  const {defaultConfig,serializeAppearance,parseAppearance}=await import("../ui/appearance-model.ts");
  for(const level of [0,40,100]){
    const out=defaultConfig();out.profiles.lol.menuScrim=level;out.panelBlur=11;
    const loaded=parseAppearance(serializeAppearance(out),"lol","lol");
    assert.equal(loaded.profiles.lol.menuScrim,level);assert.equal(loaded.profiles.val.menuScrim,0);
    assert.equal(loaded.panelBlur,11);
  }
});


test("one mask color per game round-trips; old configs use menu opacity and automatic color",async()=>{
  const {parseMaskColors,autoMaskColor,dominantWallpaperColor,menuMaskInk}=await import("../ui/mask-color.ts");
  assert.equal(defaultPair().lol.maskColor,undefined);
  const c=defaultConfig();
  c.profiles.lol.maskColor="#355577";
  c.profiles.val.maskColor="#220022";
  const x=parseAppearance(serializeAppearance(c),"val");
  assert.deepEqual(x.profiles,c.profiles);
  assert.deepEqual(parseMaskColors({headerScrim:"#AABBCC",workspaceScrim:"url(https://x)",unknown:"#ffffff"}),{headerScrim:"#aabbcc"});
  assert.equal(autoMaskColor(undefined,"#07131d","#ffffff"),"#07131d");
  assert.equal(dominantWallpaperColor([255,0,0,0]),undefined);
  assert.equal(dominantWallpaperColor([210,42,60,255,210,42,60,255,4,4,4,255]),"#d22a3c");
  assert.notEqual(autoMaskColor("#eb3655","#07131d","#ffffff"),"#07131d");
  assert.equal(menuMaskInk("#ffffff",100,"#001122","#eeeeee"),"#10131a");
  assert.equal(c.profiles.lol.menuScrim,0);
  const migrated=parseAppearance(doc({sidebarScrim:92,menuScrim:26,maskColors:{menuScrim:"#aabbcc"}},{workspaceScrim:100}),"lol");
  assert.equal(migrated.profiles.lol.menuScrim,26);
  assert.equal(migrated.profiles.lol.maskColor,"#aabbcc");
  assert.equal(migrated.profiles.val.menuScrim,0);
  assert.equal(migrated.profiles.val.maskColor,undefined);
});

test("top game Logo and text share parent glow states and identical filter transitions",async()=>{
  const css=await (await import("node:fs/promises")).readFile(new URL("../ui/top-game-fade.css",import.meta.url),"utf8");
  assert.match(css,/\[aria-pressed="true"\]\s*\{\s*--mm-tab-content-glow/);
  assert.match(css,/:is\(:hover,:focus-visible\)\s*\{\s*--mm-tab-content-glow/);
  assert.match(css,/:active\s*\{\s*--mm-tab-content-glow/);
  assert.match(css,/:is\(\.mm-top-game-label, img, \.glyph, \.mmGameIconSlot\)\s*\{\s*text-shadow: none;\s*filter: drop-shadow/);
  assert.deepEqual([...css.matchAll(/text-shadow:[^;]+;/g)].map(([rule])=>rule.trim()),["text-shadow: none;"]);
});


test("text emphasis remains optional, validated and separate from theme and ordinary text",()=>{
  const config=defaultConfig();
  assert.equal(config.profiles.lol.textAccent,undefined);
  assert.equal(config.profiles.val.textAccent,undefined);
  config.profiles.lol.textAccent="#64dabf";
  config.profiles.val.textAccent="#ffd07a";
  const restored=parseAppearance(serializeAppearance(config),"lol").profiles;
  assert.deepEqual(restored,config.profiles);
  const unsafe=parseAppearance(doc({textAccent:"url(https://example.com)"},{textAccent:"#AABBCC"}),"val").profiles;
  assert.equal(unsafe.lol.textAccent,undefined);
  assert.equal(unsafe.val.textAccent,"#aabbcc");
  assert.equal(unsafe.val.accent,defaultPair().val.accent);
  assert.equal(unsafe.val.ink,defaultPair().val.ink);
});

test("automatic wallpaper accent uses a representative hue; default text stays gold or white", async ()=>{
  const {wallpaperAccent}=await import("../ui/mask-color.ts");
  assert.equal(defaultTextAccent.lol,"#d2ae72");
  assert.equal(defaultTextAccent.val,"#ffffff");
  assert.equal(defaultPair().val.accentSource,"manual");
  // Dark saturated stripes still yield color; a pure gray image does not.
  const blue=wallpaperAccent([14,42,130,255,15,41,126,255,5,5,5,255],"#07131d");
  const red=wallpaperAccent([130,18,30,255,126,20,36,255,5,5,5,255],"#0e151a");
  assert.notEqual(blue,undefined);assert.notEqual(red,undefined);assert.notEqual(blue,red);
  assert.equal(wallpaperAccent([20,20,20,255,220,220,220,255],"#0e151a"),undefined);
  assert.equal(parseAppearance(doc({accent:"#79a8aa"},{accent:"#f04d61"}),"lol").profiles.lol.accentSource,"manual");
  assert.equal(parseAppearance(doc({accent:"#79a8aa",accentSource:"wallpaper"},{}),"lol").profiles.lol.accentSource,"wallpaper");
  assert.equal(parseAppearance(doc({accent:"#d2ae72",accentSource:"manual"},{}),"lol").profiles.lol.accentSource,"manual");
});

test("transparent menu contrast uses rendered wallpaper, not the dark auto mask",async()=>{
  const {contextMaskInk,visibleWallpaperTone}=await import("../ui/mask-color.ts");
  const bright=visibleWallpaperTone("#ffffff","#07131d",94);
  assert.equal(bright,"#f0f0f0");
  assert.equal(contextMaskInk("#161920",0,bright,"#f3e7d0"),"#10131a");
  assert.equal(contextMaskInk("#f8f8f8",100,"#07131d","#d2ae72"),"#10131a");
  assert.equal(contextMaskInk("#777777",100,"#07131d","#d2ae72"),"#000000");
  assert.equal(contextMaskInk("#07131d",0,"#07131d","#d2ae72"),"#d2ae72");
  assert.equal(visibleWallpaperTone(undefined,"#0e151a",94),"#0e151a");
});

test("recording preview defaults to the original and round-trips one shared choice", () => {
  const config = defaultConfig();
  const request = layout => JSON.stringify({...JSON.parse(serializeAppearance(config)), layout});
  const resolve = layout => parseAppearance(request(layout)).layout.playerLayout ?? "classic";
  assert.equal(config.layout.playerLayout ?? "classic", "classic");
  assert.equal(resolve(config.layout), "classic");
  assert.equal(resolve({...config.layout, playerLayout: "unknown"}), "classic");
  for (const choice of ["classic","dossier"]) {
    config.layout.playerLayout = choice;
    const saved = serializeAppearance(config);
    for (const game of ["lol", "val"]) assert.equal(parseAppearance(saved, game).layout.playerLayout, choice);
  }
});

test("fixed per-game factory accents do not reinterpret old wallpaper or manual preferences", () => {
  const pair = defaultPair(); // Both first launch and "恢复当前游戏外观" use defaultAppearance.
  assert.deepEqual([pair.lol.accent, pair.val.accent], ["#c2a46b", "#cd3c3c"]);
  for (const g of ["lol","val"]) {
    assert.deepEqual(defaultAppearance(g),pair[g]);
    assert.equal(pair[g].accentSource,"manual");
    assert.equal(pair[g].menuScrim,0);
  }
  for (const [game,oldHue,newHue] of [["lol","#d2ae72","#c2a46b"],["val","#f04d61","#cd3c3c"]]) {
    for (const [props,expected] of [[{}, "wallpaper"],[{accent:"broken"}, "wallpaper"],
        [{accent:oldHue.toUpperCase()},"wallpaper"],[{accent:newHue},"manual"],
        [{accent:oldHue,accentSource:"manual"},"manual"],[{accent:newHue,accentSource:"wallpaper"},"wallpaper"]]) {
      const result = parseAppearance(doc(props, props),game).profiles[game];
      assert.equal(result.accentSource,expected);
      if (/^#[a-f0-9]{6}$/i.test(props.accent)) assert.equal(result.accent,props.accent.toLowerCase());
    }
  }
});

test("poster layout settings span the appearance grid in two columns",()=>{
  const posterCss=readFileSync(new URL("../ui/poster.css",import.meta.url),"utf8");
  assert.match(posterCss,/\.mm-appearance-grid > \.posterTune\s*\{grid-column:1 \/ -1;\}/);
  assert.match(posterCss,/\.shell \.posterTuneColumns\s*\{[^}]*grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,380px\),1fr\)\)/);
  const panel=readFileSync(new URL("../ui/poster-desktop.tsx",import.meta.url),"utf8");
  assert.match(panel,/className="posterTuneColumns"/);
  assert.match(panel,/className="posterTuneColumn"/);
  assert.equal((panel.match(/className="posterTuneColumn"/g)??[]).length,2);
});

test("stronger right-click hover uses an independent tint and recalculates contrast",async()=>{
  const {contextHoverInk}=await import("../ui/mask-color.ts");
  const rgb=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16));
  const lum=c=>c.reduce((sum,v,i)=>{let x=v/255;return sum+[.2126,.7152,.0722][i]*(x<=.04045?x/12.92:((x+.055)/1.055)**2.4)},0);
  for(const [mask,opacity,backdrop,accent,ink] of [
    ["#07131d",0,"#07131d","#c2a46b","#f3e7d0"],
    ["#f8f8f8",100,"#07131d","#c2a46b","#f3e7d0"],
    ["#777777",100,"#f0f0f0","#cd3c3c","#ffffff"],
    ["#161920",0,"#f0f0f0","#ffffff","#ffffff"],
  ]){
    const a=1-(1-opacity/100)**2*.57;
    const background=rgb(mask).map((v,i)=>Math.round((v*a+rgb(backdrop)[i]*(1-a))*.72+rgb(accent)[i]*.28));
    const b=lum(background),f=lum(rgb(contextHoverInk(mask,opacity,backdrop,accent,ink)));
    assert.ok((Math.max(b,f)+.05)/(Math.min(b,f)+.05)>=4.5);
  }
});
