import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {buildSync} from "esbuild";
import {defaultConfig,parseAppearance,serializeAppearance} from "../ui/appearance-model.ts";
import {initial,initialMap,initialBackdrop,variables,backdropVariables,encode,decode,decodePair,isMoved,placementOffset,backdropPlacementVariables,placementPercent,backdropMode} from "../ui/poster-prefs.ts";

const base = fileURLToPath(new URL("../",import.meta.url));
const compiled=buildSync({stdin:{contents:`
export { nationalChampionName, nationalChampionTitle, championSearchTerms } from "./ui/champion-names";
export { centeredHero,centerPath,isFixtureMatch,matchLoLSkin } from "./ui/centered-hero";
export { heroLabel, facetValue, testFilter, prefs, title, matchDetails, matchScore } from "./ui/model";
`,resolveDir:base},bundle:true,write:false,format:"esm",platform:"node"}).outputFiles[0].text;
const {nationalChampionName,nationalChampionTitle,championSearchTerms,heroLabel,facetValue,testFilter,prefs,title,matchDetails,matchScore,centeredHero,centerPath,isFixtureMatch,matchLoLSkin}=await import("data:text/javascript;base64,"+Buffer.from(compiled).toString("base64"));
const catalog=JSON.parse(readFileSync(new URL("../ui/lol-zh-cn.json",import.meta.url),"utf-8"));

test("all pinned official CN names resolve by champion ID and numeric key",()=>{
  assert.equal(catalog.version,"16.24.1");
  assert.equal(Object.keys(catalog.champions).length,173);
  for(const [code,[key,epithet,proper]] of Object.entries(catalog.champions)){
    const name=[...new Set([epithet,proper].filter(Boolean))].join(" ");
    assert.equal(nationalChampionName(code),name);
    assert.equal(nationalChampionName(key),name);
    assert.equal(nationalChampionTitle(code),epithet || undefined);
    assert.equal(nationalChampionTitle(key),epithet || undefined);
    assert.ok(championSearchTerms(key).includes(code));
  }
  assert.equal(nationalChampionName("Syndra"),"暗黑元首 辛德拉");
  assert.equal(nationalChampionName("Wukong"),"齐天大圣 孙悟空");
  assert.equal(nationalChampionName("Cho'Gath"),"虚空恐惧 科加斯");
  assert.equal(nationalChampionName("LeapChampion"),"LeapChampion");
  assert.equal(nationalChampionName("老资料里的中文"),"老资料里的中文");
  for(const a of ["暗黑元首","辛德拉","暗黑元首 辛德拉","暗黑元首·辛德拉","134"]){
    assert.equal(nationalChampionName(a),"暗黑元首 辛德拉");
  }
  assert.equal(heroLabel({game:"val",hero:"Brimstone",heroEn:"Syndra"}),"Brimstone");
});

test("Chinese labels do not rewrite original hero or artwork metadata, and both languages can be searched",()=>{
 const a={game:"lol",hero:"Syndra",heroEn:"Syndra",tags:[],mtime:1797500000000,kind:"击杀集锦"},
 b={...a,hero:"辛德拉"};
 assert.equal(facetValue(a,"hero"),"暗黑元首 辛德拉");
 assert.equal(title(a),"暗黑元首 辛德拉 · 击杀集锦");
 for(const filter of ["辛德拉","暗黑元首","Syndra","134","暗黑元首 辛德拉"]){
   assert.ok(testFilter(a,{...prefs,hero:filter},""),filter);
   assert.ok(testFilter({...a,hero:"134",heroEn:undefined},prefs,filter),filter);
 }
 assert.equal(matchDetails([a]).hero,"Syndra");
 assert.equal(matchDetails([a,b]).heroEn,"Syndra");
 assert.equal(matchDetails([a,b]).heroLabel,"暗黑元首 辛德拉");
 assert.equal(a.hero,"Syndra");
});

test("panel blur stays optional, bounded and coexists with opacity in existing format",()=>{
 const c=defaultConfig(); c.panelBlur=18; c.profiles.val.panelOpacity=22;
 const raw=serializeAppearance(c);
 assert.equal(parseAppearance(raw).panelBlur,18);
 assert.deepEqual(parseAppearance(raw).profiles,c.profiles);
 const previous=JSON.parse(raw);
 delete previous.panelBlur; assert.equal(parseAppearance(JSON.stringify(previous)).panelBlur,0);
 previous.panelBlur=100;
 const p=parseAppearance(JSON.stringify(previous));
 assert.equal(p.panelBlur,24);
 assert.equal(p.profiles.val.panelOpacity,22);
 assert.equal(p.migratedLayout,false);
});

test("saved v1 poster percentages stay as entered while the new renderer uses a fixed CSS pixel frame",()=>{
 const input={zoom:130,panX:18,panY:-10,fadeWidth:51,fadeStrength:86};
 assert.deepEqual(decode(encode(input)),input);
 assert.equal(variables(input)["--mmp-frame-w"],"240px");
 assert.equal(variables(input)["--mmp-frame-h"],"102px");
 assert.equal(variables(input)["--mmp-x"],"43.2px");
 assert.equal(variables(input)["--mmp-y"],"-10.2px");
 assert.equal(variables(input)["--mmp-fade-start"],"49%");
 assert.equal(variables(initial)["--mmp-fade-start"],"35%");
});


test("shared match item borders are optional, boolean, and round-trip in the existing revision",()=>{
  const c=defaultConfig();
  const legacy=serializeAppearance(c);
  assert.equal(parseAppearance(legacy).layout.itemBorders,true);
  c.layout.itemBorders=true;
  const on=serializeAppearance(c);
  assert.equal(parseAppearance(on).layout.itemBorders,true);
  assert.deepEqual(parseAppearance(on).profiles,c.profiles);
  c.layout.itemBorders=false;
  assert.equal(parseAppearance(serializeAppearance(c)).layout.itemBorders,false);
  const invalid=JSON.parse(on);
  invalid.layout.itemBorders="true";
  assert.equal(parseAppearance(JSON.stringify(invalid)).layout.itemBorders,undefined);
});


test("fixture skin and score marker cannot leak to ordinary recordings",async()=>{
  const sample={game:"lol",match:"preview-match-1",hash:"synthetic-17",previewSkinNum:6};
  const other={...sample,match:"4118792241",hash:"0123456789abcdef"};
  globalThis.window={__mymomentPreview:true};
  try {
    assert.ok(isFixtureMatch([sample]));
    assert.equal(centeredHero([sample],"Syndra")?.file,"134006");
    assert.equal(centeredHero([other],"Syndra")?.file,"134000");
    assert.equal(centeredHero([sample,other],"Syndra")?.file,"134000");
    assert.equal(isFixtureMatch([other]),false);
    assert.equal(isFixtureMatch([{...sample,hash:"abcdef"}]),false);
  } finally { delete globalThis.window; }
});


test("old poster JSON preserves the original hero backdrop behavior, and shared edits round-trip",()=>{
  const legacy=decodePair(encode(initial,initialMap));
  assert.equal(legacy.heroBackdrop,undefined);
  assert.deepEqual(backdropVariables(),{"--mmp-hero-bg-blur":"9px","--mmp-hero-bg-alpha":"0.4","--mmp-hero-bg-zoom":"1","--mmp-hero-bg-mask":"none","--mmp-hero-bg-mask-layer":"linear-gradient(#000,#000)","--mmp-ambient-copy-gap":"22"});
  for(const custom of [{blur:0,opacity:84,zoom:25},{blur:18,opacity:0,zoom:300},initialBackdrop]){
    assert.deepEqual(decodePair(encode(initial,initialMap,custom)),{layout:initial,mapLayout:initialMap,heroBackdrop:custom});
  }
  const fade={blur:12,opacity:50,zoom:100,fadeWidth:75,fadeStrength:80};
  assert.deepEqual(decodePair(encode(initial,initialMap,fade)).heroBackdrop,fade);
  assert.match(backdropVariables({...fade,fadeStrength:100})["--mmp-hero-bg-mask"],/25%.*\/ 0\)/);
  assert.equal(backdropVariables({...fade,fadeStrength:0})["--mmp-hero-bg-mask"],"none");
  assert.equal(backdropVariables({...fade,fadeWidth:0})["--mmp-hero-bg-mask"],"none");
  assert.throws(()=>decodePair(encode(initial,initialMap,{...fade,fadeWidth:101})),/fadeWidth/);
  assert.throws(()=>decodePair(encode(initial,initialMap,{blur:99,opacity:84})),/blur/);
  assert.throws(()=>decodePair(encode(initial,initialMap,{blur:9,opacity:"0"})),/opacity/);
});


test("real equipped LoL skin uses a same-origin verified artwork path and original framing",()=>{
  const real={game:"lol",match:"actual-match",hash:"actual-hash",skinId:134006,
    skinName:"星之守护者 辛德拉",skinBanner:"/__real/lol-skin/134006.jpg",skinPortrait:"/__real/lol-skin/134006-portrait.jpg"};
  const old={...real,skinId:undefined,skinBanner:undefined,skinPortrait:undefined};
  const art=centeredHero([old,real],"Syndra");
  assert.equal(centerPath(art),real.skinBanner);
  assert.equal(art.skinId,134006);
  assert.equal(art.skin,undefined);
  assert.equal(art.faceX,51.25);
  assert.equal(matchLoLSkin([old,real],"Syndra").portrait,real.skinPortrait);
  assert.equal(centerPath(centeredHero([real],"Syndra",true)),"/game-art/lol/centered/134000.jpg");
  for(const path of [
    "https://example.com/134006.jpg","//host/__real/lol-skin/134006.jpg",
    "/__real/lol-skin/134006.jpg?wrong=1","/__real/lol-skin/134006.jpg\n",
    "/__real/lol-skin/134007.jpg","/__real/lol-skin/777006.jpg",
  ]){
    assert.equal(centerPath(centeredHero([{...real,skinBanner:path}],"Syndra")),"/game-art/lol/centered/134000.jpg",path);
  }
  const conflict={...real,skinId:134007,skinBanner:"/__real/lol-skin/134007.jpg"};
  assert.equal(centeredHero([real,conflict],"Syndra").skinId,undefined);
  assert.equal(centeredHero([{...real,skinId:777006}],"Syndra").skinId,undefined);
  assert.equal(matchLoLSkin([{...real,game:"val"}],"Syndra"),undefined);
  assert.equal(matchLoLSkin([{...real,skinId:134000}],"Syndra"),undefined);
});

test("desktop skin artwork uses the native artwork route and accepts square corners globally",()=>{
  const desktop={game:"lol",match:"actual-match",hash:"actual-hash",skinId:134006,
    skinBanner:"http://moment.localhost/art/lol-skin-134006?v=0"};
  const art=centeredHero([desktop],"Syndra");
  assert.equal(centerPath(art),desktop.skinBanner);
  assert.equal(art.skinId,134006);
  for(const path of [
    "http://moment.localhost/art/lol-skin-134006?v=0&wrong=1",
    "http://moment.localhost/art/lol-skin-134007?v=0",
    "http://moment.localhost/art/lol-skin-134006?local=1",
  ]){
    assert.equal(centerPath(centeredHero([{...desktop,skinBanner:path}],"Syndra")),
      "/game-art/lol/centered/134000.jpg",path);
  }
  const css=readFileSync(new URL("../ui/square-corners.css",import.meta.url),"utf8");
  assert.match(css,/\*,\s*\*::before,\s*\*::after\s*\{\s*border-radius:\s*0\s*!important;/s);
  const main=readFileSync(new URL("../ui/main.tsx",import.meta.url),"utf8");
  const imports=[...main.matchAll(/^import\s+"(\.\/[^"]+\.css)";$/gm)].map(m=>m[1]);
  assert.equal(imports.at(-1),"./square-corners.css");
});

test("chroma uses only the verified same champion's parent skin artwork and keeps played ID",()=>{
  const chroma={game:"lol",skinId:777044,skinArtBase:true,skinName:"墨之影武者 永恩 灵墨刻影",
    skinBanner:"/__real/lol-skin/777035.jpg",skinPortrait:"/__real/lol-skin/777035-portrait.jpg"};
  const art=centeredHero([chroma],"Yone");
  assert.equal(art.skinId,777044);
  assert.equal(art.file,"777035");
  assert.equal(centerPath(art),chroma.skinBanner);
  assert.equal(matchLoLSkin([chroma],"Yone").artBase,true);
  for(const changes of [
    {skinArtBase:false},{skinBanner:"/__real/lol-skin/777000.jpg"},
    {skinBanner:"/__real/lol-skin/134006.jpg"}
  ])assert.equal(centerPath(centeredHero([{...chroma,...changes}],"Yone")),"/game-art/lol/centered/777000.jpg");
  assert.equal(centerPath(centeredHero([chroma,{...chroma,skinBanner:"/__real/lol-skin/777036.jpg"}],"Yone")),
    "/game-art/lol/centered/777000.jpg");
});

test("LoL score is the trusted team kill pair even if winning team has fewer kills; Valorant stays unchanged",()=>{
  const lol={game:"lol",won:true,forScore:49,againstScore:52,kills:12,deaths:3,assists:9};
  const val={game:"val",won:true,forScore:13,againstScore:7};
  assert.equal(matchDetails([lol,{...lol,forScore:undefined}]).score,"49 : 52");
  assert.equal(matchDetails([lol,{...lol,againstScore:53}]).score,undefined);
  assert.equal(matchDetails([lol,{...lol}]).score,"49 : 52");
  assert.equal(matchDetails([lol]).kda,"12 / 3 / 9");
  assert.equal(matchScore({...lol,forScore:0,againstScore:0}),"0 : 0");
  for(const bad of [undefined,"49",NaN,-1,2.5,Infinity])assert.equal(matchScore({...lol,forScore:bad}),undefined);
  assert.equal(matchDetails([val]).score,"13 : 7");
});

test("optional match positions are bounded, persist with older settings and stay additive",()=>{
 const baseline={layout:initial,mapLayout:initialMap,heroBackdrop:{blur:12,opacity:33}};
 const v1=encode(baseline.layout,baseline.mapLayout,baseline.heroBackdrop);
 assert.deepEqual(decodePair(v1),baseline);
 const p={backdrop:{x:100,y:-65},text:{hero:{x:-100,y:-60},map:{x:100,y:80},result:{x:8,y:0},time:{x:0,y:10}}};
 assert.deepEqual(decodePair(encode(baseline.layout,baseline.mapLayout,baseline.heroBackdrop,p)),{...baseline,matchPlacement:p});
 assert.throws(()=>decodePair(encode(initial,initialMap,undefined,{backdrop:{x:-301,y:0}})),/范围/);
 assert.throws(()=>decodePair(encode(initial,initialMap,undefined,{text:{hero:{x:0,y:101}}})),/范围/);
 assert.throws(()=>decodePair(encode(initial,initialMap,undefined,{text:{map:{x:0,y:"10"}}})),/范围/);
 assert.equal(isMoved({x:0,y:0}),false);
 assert.deepEqual(backdropPlacementVariables({x:100,y:-65}),
   {"--mmp-ambient-x":"1","--mmp-ambient-y-up":"0.65","--mmp-ambient-y-down":"0"});
});

test("text travels to each available stripe edge without out-of-bounds clipping",()=>{
 assert.equal(placementOffset(400,225,6,1600,-100),6-400);
 assert.equal(placementOffset(400,225,6,1600,100),1600-225-400);
 assert.equal(placementOffset(400,225,6,1600,0),0);
 assert.equal(placementOffset(24,65,6,148,100),148-65-24);
 assert.equal(placementOffset(33,31,4,98,100),98-31-33);
 assert.equal(placementOffset(33,31,4,98,-100),4-33);
 assert.equal(placementOffset(0,82,6,66,-100),6);
});

test("independent layer visibility round-trips without changing placement or older defaults",()=>{
 const positions={backdrop:{x:77,y:11},text:{hero:{x:-54,y:8},result:{x:64,y:30}}};
 const base={layout:initial,mapLayout:initialMap,heroBackdrop:{blur:18,opacity:63},matchPlacement:positions};
 const changes={poster:false,backdrop:false,mapArt:true,hero:false,result:true,time:false,map:false};
 const closed=decodePair(encode(initial,initialMap,base.heroBackdrop,positions,changes));
 assert.deepEqual(closed,{...base,visibility:changes});
 assert.equal(backdropMode(closed),"off");
 assert.equal(backdropMode({...closed,visibility:{...changes,backdrop:true}}),"custom");
 assert.equal(backdropMode(decodePair(encode(initial,initialMap))),"original");
 assert.equal(backdropMode({...base,heroBackdrop:{blur:18,opacity:0},visibility:{backdrop:true}}),"off");
 assert.throws(()=>decodePair(encode(initial,initialMap,undefined,undefined,{poster:"false"})),/开/);
 assert.deepEqual(decodePair(encode(initial,initialMap,undefined,undefined,{unknown:false})).visibility,{});
});

test("direct text drag takes the same bounded positions as keyboard sliders",()=>{
 for(const x of [-100,-62,-9,0,17,64,100]){
  const from=236,w=86,min=6,end=858;
  const drawn=from+placementOffset(from,w,min,end,x);
  assert.equal(placementPercent(drawn,from,w,min,end),x);
 }
 assert.equal(placementPercent(-900,236,86,6,858),-100);
 assert.equal(placementPercent(9900,236,86,6,858),100);
});
