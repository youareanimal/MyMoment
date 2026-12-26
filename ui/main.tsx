import { VirtualMatchList } from "./virtual-match-list";
import { DuplicatePlanView, CleanupResults, type DuplicatePlan, type CleanupResult } from "./duplicate-panel";
import { ArtworkSources } from "./artwork-sources";
import {localizedLibrary} from "./valorant-evidence-names";
import {SyncControl} from "./sync-status";
import {finishSync,failureLabel,type SyncAttempt} from "./sync-status-model";
import { createRoot } from "react-dom/client";
import { AppContextMenu, type ContextAction } from "./context-menu";
import { repairableRecordingIds, canRepairRecording, canPlayRecording, recordingActions, type RecordingAction } from "./context-menu-model";
import { RecordingUsage } from "./recording-usage";
import { SidebarRail, SidebarCollapseToggle, sidebarNavLogoMode, setSidebarNavLogoMode } from "./sidebar-rail";
import { FloatingPlayerWindow } from "./floating-player";
import { TabIconSettings, TopTabIcon } from "./tab-icons";
import {cards, papers, preferenceKey, readOptions, type GameSwitchOptions} from "./game-switch-options";
import {stopWallpaper,stopCards,animateCards} from "./game-switch-motion";
import {BannerTimingEditor} from "./banner-timing-editor";
import {flushSync} from "react-dom";
import { aimTopGameBottomReveal, aimTopGameSpotlight, beginTopGameFade, releaseTopGameSpotlight, showTopGamePressCircle } from "./top-game-fade";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDownToLine,
  Check,
  ChevronDown,
  ChevronRight,
  CircleUserRound,
  Clapperboard,
  Copy,
  Database,
  EyeOff,
  Folder,
  FolderPlus,
  GripHorizontal,
  Minus,
  Square,
  HardDrive,
  Heart,
  LayoutGrid,
  Image,
  Palette,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  SquareCheckBig,
  Tags,
  TriangleAlert,
  X,
  Trash2,
  Undo2,
  FolderOpen,
  CheckCheck,
  type LucideIcon,
} from "lucide-react";
import {
  type Game,
  type Recording,
  type Video,
  type Library,
  type Filters,
  type Report,
  call,
  stamp,
  account,
  size,
  games,
  prefs,
  status,
  summary,
  unique,
  testFilter,
  accountGroup,
  groupVideos,
  matchDetails,
  clock,
  matchScoreTitle,
  matchGroup,
  matchIdentity,
  takeWholeGroups,
  newestMatchGroups,
  type FacetKey,
  facetKeys,
  facetValue,
} from "./model";
import {
  Art,
  Button,
  Card,
  Face,
  Glyph,
  Logo,
  Modal,
  Player,
} from "./components";
import { artworkFailed, localOnlyArtwork, matchArtwork, matchBannerArtwork, setLocalOnlyArtwork, useArtworkEpoch } from "./game-art";
import { valModeIcon } from "./val-mode-icon";
import { valTrainingDisplay, isValDraftMatch, isValRangeMatch, rangeTargetPortrait, valAgentFields } from "./val-training-display";
import { ArtworkInspection, useArtReload } from "./artwork-inspection";
import { artworkCandidates } from "./artwork-status";
import { RecordingSettings } from "./recording-settings";
import { UpdatePanel, useUpdates } from "./update-panel";
import { canUseRepairResult, repairResultSelection } from "./repair-result-model";
import { RepairEnginePanel, RepairProgressPanel, RepairResults, repairProgressLabel, type RepairReport, type RepairProgress } from "./repair-panel";
import "./style.css";
import "./crimson.css";
import "./appearance.css";
import "./poster.css";
import "./lol-client-banner.css";
import "./match-result-badge.css";
import "./clean-surfaces.css";
import "./disclosure-motion.css";
import "./square-corners.css";
import "./menu-surfaces.css";
import "./repair-dialogs.css";
import { useDisclosurePresence, useTriggerDisclosureMotion } from "./disclosure-motion";
import {PosterDock,usePosterLayout,bannerVisibility,setBannerVisibility} from "./poster-desktop";
import { applyPosterRightEdge } from "./poster-right-edge";
import {centeredHero,centerPath,isFixtureMatch,matchLoLSkin} from "./centered-hero";
import { matchMapView } from "./match-map";
import { LolMapPictureSettings, SelectedLolMapPicture } from "./lol-map-picture-controls";
import { identifiedLolMap, changeLolMapPicture, lolMapPictureStorageKey, parseLolMapPictures, selectedLolMapPictureKeys, type LolMapPictures, type LolMap } from "./lol-map-pictures";
import { artworkUrl } from "./online-art";
import {canonicalChampionCode,nationalChampionTitle} from "./champion-names";
import type {CSSProperties} from "react";
import { AppearancePanel, useAppearance } from "./appearance-panel";
import { getCurrentWindow } from "@tauri-apps/api/window";
const DISPLAY_BUILD_VERSION = import.meta.env.VITE_MYMOMENT_BUILD_VERSION || "0.2.7";
function desktopWindow() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
    ? getCurrentWindow()
    : undefined;
}
async function controlWindow(action: "minimize" | "toggleMaximize" | "close") {
  const window = desktopWindow();
  if (!window) return;
  try {
    if (action === "minimize") await window.minimize();
    else if (action === "toggleMaximize") await window.toggleMaximize();
    else await window.close();
  } catch (error) {
    console.error("MyMoment window action failed:", action, error);
  }
}
function WindowControls() {
  return (
    <div className="windowControls" role="group" aria-label="窗口控制" data-tauri-drag-region="false">
      <button type="button" aria-label="最小化" title="最小化" onClick={() => void controlWindow("minimize")}><Minus aria-hidden="true" /></button>
      <button type="button" aria-label="最大化或还原" title="最大化或还原" onClick={() => void controlWindow("toggleMaximize")}><Square aria-hidden="true" /></button>
      <button type="button" aria-label="关闭" title="关闭" onClick={() => void controlWindow("close")}><X aria-hidden="true" /></button>
    </div>
  );
}
const sections: Record<string, [string, LucideIcon]> = {
  all: ["全部录像", LayoutGrid],
  star: ["我的收藏", Heart],
  dup: ["重复录像", Copy],
  bad: ["异常文件", TriangleAlert],
  offline: ["离线录像", HardDrive],
  hidden: ["已隐藏", EyeOff],
  storage: ["存储管理", Database],
  settings: ["设置", Settings],
};
const initials = {
  collections: [],
  items: [],
  sources: [],
  prefs: {},
  moves: [],
} as Library;
const webPreview = typeof window !== "undefined" &&
  !("__TAURI_INTERNALS__" in window) &&
  (new URLSearchParams(window.location.search).has("preview") ||
    (import.meta.env.DEV &&
      (location.hostname === "127.0.0.1" || location.hostname === "localhost")));
if (webPreview && typeof window !== "undefined") {
  (window as Window & { __mymomentPreview?: boolean }).__mymomentPreview = true;
  document.documentElement.dataset.webPreview = "1";
}
const previewVideo = (video: Partial<Video> & Pick<Video, "id" | "game" | "account" | "match" | "hero">): Video => ({
  kind: "精彩集锦", path: "", size: 1280 * 1024 * 1024, mtime: Date.now(),
  duration: 92_000, w: 1920, h: 1080, issue: "", online: true, hidden: false,
  star: false, collection: "", hash: "preview-" + video.id, linked: true, award: "",
  tags: [], alias: "", mode: "排位模式", map: "召唤师峡谷", won: true,
  kills: 12, deaths: 4, assists: 8, ...video,
});
const previewLibrary: Library = {
  collections: [], sources: [], prefs: {}, moves: [],
  items: [
    previewVideo({
      id: 1, game: "lol", account: "preview-lol", match: "preview-match-1",
      hero: "瑟提", heroEn: "Sett", skinId: 875038,
      skinBanner: "/game-art/lol/preview-sett-spirit-blossom.jpg",
      skinName: "灵魂莲华 瑟提",
    }),
    previewVideo({
      id: 5, game: "lol", account: "preview-lol", match: "preview-match-5",
      hero: "时光守护者", heroEn: "Zilean", map: "", mode: "海克斯大乱斗",
      previewSplash: "/game-art/lol/preview-zilean.jpg",
    }),
    previewVideo({
      id: 2, game: "val", account: "preview-val", match: "preview-match-2",
      hero: "Miks", map: "Ascent", mode: "竞技模式", won: false,
    }),
    previewVideo({
      id: 3, game: "val", account: "preview-val", match: "preview-match-3",
      hero: "Waylay", map: "Bind", mode: "竞技模式",
    }),
    previewVideo({
      id: 4, game: "val", account: "preview-val", match: "preview-match-4",
      hero: "Veto", map: "Haven", mode: "竞技模式",
    }),
  ],
};
const locale = (n: number) => n.toLocaleString("en-US");
const themeFollowKey = "mymoment.theme-follow-game";
const manualThemeKey = "mymoment.manual-theme";
const startupGameKey = "mymoment.startup-game";
const startupExpandKey = "mymoment.startup-expand-first";
const libraryAccountKey = (g: Game) => "mymoment.last-library-account." + g;
function readLibraryGame(): Game {
  try {
    const saved = localStorage.getItem(startupGameKey);
    if (saved === "lol" || saved === "val") return saved;
  } catch { /* Fall back to the default. */ }
  const fixtureGame = (window as Window & { __mymomentFixtureGame?: Game }).__mymomentFixtureGame;
  return fixtureGame === "val" ? "val" : "lol";
}
function readThemeFollowsGame(): boolean {
  try { return localStorage.getItem(themeFollowKey) !== "false"; }
  catch { return true; }
}
function readApplicationTheme(): Game {
  if (!readThemeFollowsGame()) {
    try {
      const fixed = localStorage.getItem(manualThemeKey);
      if (fixed === "lol" || fixed === "val") return fixed;
    } catch { /* Use the chosen startup game if storage is not available. */ }
  }
  return readLibraryGame();
}
function readStartupExpand(): boolean {
  try { return localStorage.getItem(startupExpandKey) === "true"; }
  catch { return false; }
}
function readLibraryAccounts(): Record<Game, string> {
  try {
    return {
      lol: localStorage.getItem(libraryAccountKey("lol")) ?? "",
      val: localStorage.getItem(libraryAccountKey("val")) ?? "",
    };
  } catch { return { lol: "", val: "" }; }
}
function chooseLibraryAccount(videos: Video[], wanted: string): string {
  if (wanted && videos.some(v => v.game + v.account === wanted)) return wanted;
  return videos.length ? videos[0].game + videos[0].account : "";
}
function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* WebView storage may be unavailable. */
  }
}

function dayKey(ms: number) {
  const d = new Date(ms);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

// Move one decorative layer at most once per frame, outside React rendering.
type MatchSpotlight = { stripe: HTMLDivElement; light: HTMLSpanElement; x: number; y: number };
let matchSpotlight: MatchSpotlight | undefined;
let matchSpotlightFrame = 0;
function hideMatchSpotlight(stripe?: HTMLDivElement) {
  if (!matchSpotlight || (stripe && matchSpotlight.stripe !== stripe)) return;
  matchSpotlight.light.removeAttribute("data-active");
  matchSpotlight = undefined;
}
function updateMatchSpotlight() {
  if (!matchSpotlight || matchSpotlightFrame) return;
  matchSpotlightFrame = requestAnimationFrame(() => {
    matchSpotlightFrame = 0;
    if (!matchSpotlight) return;
    const { stripe, light, x, y } = matchSpotlight;
    if (!stripe.isConnected || !stripe.matches(":hover")) return hideMatchSpotlight(stripe);
    const box = stripe.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return hideMatchSpotlight(stripe);
    light.style.transform = "translate3d(" + (x - box.left) + "px," + (y - box.top) + "px,0) translate(-50%,-50%)";
    if (!light.hasAttribute("data-active")) light.setAttribute("data-active", "");
  });
}
function trackMatchSpotlight(event: React.PointerEvent<HTMLDivElement>) {
  const root = document.documentElement;
  if (event.pointerType !== "mouse") {
    root.setAttribute("data-match-spotlight-inert", "");
    return hideMatchSpotlight();
  }
  root.removeAttribute("data-match-spotlight-inert");
  if (root.dataset.appearanceMatchSpotlight === "off") return hideMatchSpotlight();
  const stripe = event.currentTarget;
  if (matchSpotlight?.stripe !== stripe) {
    hideMatchSpotlight();
    const light = stripe.querySelector<HTMLSpanElement>(".matchPointerGlow");
    if (!light) return;
    matchSpotlight = { stripe, light, x: event.clientX, y: event.clientY };
  } else {
    matchSpotlight.x = event.clientX;
    matchSpotlight.y = event.clientY;
  }
  updateMatchSpotlight();
}
function leaveMatchSpotlight(event: React.PointerEvent<HTMLDivElement>) {
  hideMatchSpotlight(event.currentTarget);
}

function MatchSection({
  items,
  card,
  compact,
  expanded,
  toggle,
  lolMapPictures,
}: {
  items: Video[];
  card: (v: Video, grouped?: boolean) => React.ReactNode;
  compact: boolean;
  expanded: boolean;
  toggle: () => void;
  lolMapPictures: LolMapPictures;
}) {
  const clipListId = useId();
  const postLoader = useArtReload();
  const mapLoader = useArtReload();
  const badgeLoader = useArtReload();
  const [failedArtwork,setFailedArtwork]=useState<Set<string>>(()=>new Set());
  const artworkEpoch = useArtworkEpoch();
  useEffect(() => {
    // The native cache may recover after its cooldown or an online event;
    // retry all previously failed candidates on the next artwork epoch.
    setFailedArtwork(new Set());
  }, [artworkEpoch]);
  const showClips = !compact || expanded;
  const clipRegion = useRef<HTMLDivElement>(null);
  const clipMotion = useRef<Animation | null>(null);
  const clipStart = useRef<{ height: number; opacity: number } | null>(null);
  const [keepClips, setKeepClips] = useState(false);
  useLayoutEffect(() => {
    const region = clipRegion.current;
    if (!region) return;
    const start = clipStart.current;
    clipStart.current = null;
    if (!start) {
      if (!showClips && !keepClips) {
        clipMotion.current?.cancel();
        clipMotion.current = null;
        region.removeAttribute("data-moving");
      }
      return;
    }
    clipMotion.current?.cancel();
    region.setAttribute("data-moving", "");
    const endHeight = showClips ? region.getBoundingClientRect().height : 0;
    const animation = region.animate([
      { height: start.height + "px", opacity: start.opacity },
      { height: endHeight + "px", opacity: showClips ? 1 : .28 },
    ], { duration: showClips ? 230 : 200, easing: showClips ? "cubic-bezier(.22,.72,.27,1)" : "cubic-bezier(.4,0,.55,1)", fill: "both" });
    clipMotion.current = animation;
    animation.onfinish = () => {
      if (clipMotion.current !== animation) return;
      if (showClips) {
        animation.cancel();
        clipMotion.current = null;
        region.removeAttribute("data-moving");
      } else setKeepClips(false);
    };
  }, [showClips, keepClips]);

  useLayoutEffect(() => () => { clipMotion.current?.cancel(); }, []);

  function toggleWithFeedback(event: React.MouseEvent<HTMLButtonElement>) {
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reducedMotion) {
      const region = clipRegion.current;
      if (region) {
        clipStart.current = {
          height: region.getBoundingClientRect().height,
          opacity: region.hidden ? .28 : Number(getComputedStyle(region).opacity),
        };
        setKeepClips(showClips);
      }
      const feedback = event.currentTarget.querySelector(".matchClickFeedback");
      feedback?.getAnimations().forEach((previous) => previous.cancel());
      feedback?.animate([{ opacity: .85 }, { opacity: 0 }], { duration: 180, easing: "ease-out" });
    } else {
      clipStart.current = null;
      setKeepClips(false);
    }
    toggle();
  }
  const kinds = new Map<string, number>();
  if (compact) {
    for (const item of items) {
      const key = item.kind || "其他";
      kinds.set(key, (kinds.get(key) ?? 0) + 1);
    }
  }
  const kindSummary = [...kinds]
    .map(([kind, count]) => kind + " " + count)
    .join(" · ");
  const identity = matchIdentity(items[0]);
  const draft = isValDraftMatch(items);
  const range = isValRangeMatch(items);
  const details = identity || draft || range ? matchDetails(items) : undefined;
  const time = details?.time === undefined ? undefined : new Date(details.time);
  const game = items[0].game;
  const training = game === "val" ? valTrainingDisplay(items) : undefined;
  const { backdrop, splash:fullArt, splashFallback, portrait:agentPortrait } = matchBannerArtwork(
    game,
    training ? undefined : details?.hero,
    details?.map,
    training ? undefined : details?.heroEn,
  );
  const portrait = training ? (range ? rangeTargetPortrait : artworkUrl(training.key, artworkEpoch, localOnlyArtwork())) : agentPortrait;
  const code=game==='lol' ? canonicalChampionCode(details?.hero,details?.heroEn) : undefined;
  const previewSplash = typeof window !== "undefined" && "__mymomentPreview" in window
    ? items[0].previewSplash
    : undefined;
  const centered=centeredHero(items,code);
  const centerSrc = (value: Parameters<typeof centerPath>[0]) => centerPath(value, artworkEpoch, localOnlyArtwork());
  // LoL poster priority is skin Center IMG -> base champion Center IMG ->
  // Portrait. The skin splash patch is metadata only and never outranks the
  // verified centered art.
  const skinArt = centered?.skinId !== undefined ? centerSrc(centered) : undefined;
  const baseCentered = centered?.skinId !== undefined ? centeredHero(items,code,true) : centered;
  const candidates = artworkCandidates(game, {skin: skinArt, base: baseCentered ? centerSrc(baseCentered) : undefined,
    full: fullArt, preview: training ? undefined : previewSplash, alternate: splashFallback, portrait: training ? undefined : portrait});
  const preferredPoster = candidates[0]?.src;
  const replacement = postLoader.result && candidates.some(({src}) => src === postLoader.result?.input)
    ? postLoader.result : undefined;
  const chosenPoster = replacement?.input ?? candidates.find(({src}) => !failedArtwork.has(src))?.src;
  const splash = replacement?.url ?? chosenPoster;
  const activeCentered=baseCentered&&chosenPoster===centerSrc(baseCentered)?baseCentered:undefined;
  const localPose = !!splash && splash.startsWith("/game-art/") &&
    !splash.startsWith("/game-art/lol/preview-");
  const artStyle=splash ? {
    "--mmp-hero-bg-source":"url("+JSON.stringify(splash)+")",
    ...(activeCentered?{"--mmp-face-x":activeCentered.faceX+"%","--mmp-face-y":activeCentered.faceY+"%",
      "--mmp-centered-height":activeCentered.height+"px","--mmp-anchor-y":activeCentered.anchorY+"px"}:{}),
  } as CSSProperties : undefined;
  const { mapUnknown, aramIconOnly, inlineMapBadge, inlineMapLabel, mapLabel } =
    matchMapView(game, details?.map, details?.mode, !!identity);
  const selectedMapSources = selectedLolMapPictureKeys(lolMapPictures, identifiedLolMap(game, details?.map, !!identity))
    .flatMap(key => {
      const url = artworkUrl(key, artworkEpoch, localOnlyArtwork());
      return url ? [url] : [];
    });
  // VAL uses the same reserved badge rail as LoL, not the mode text or landscape slot.
  const modeIcon = game === "val" ? valModeIcon(details?.mode) : undefined;
  const resultBadgeSrc = artworkUrl(inlineMapBadge ?? modeIcon?.key, artworkEpoch, localOnlyArtwork());
  const modeLabel = modeIcon?.label ?? details?.mode;
  const championTitle = game === "lol" ? nationalChampionTitle(details?.hero ?? details?.heroLabel, details?.heroEn) : undefined;
  const heading = training?.label || championTitle || details?.heroLabel || details?.hero || (identity ? (game === "lol" ? "已关联 · 缺少英雄资料" : "已关联对局") : "未关联对局");
  const headingHint =
    identity && !identity.synthetic
      ? "对局 #" + identity.id.toUpperCase()
      : heading;
  const mapSrc=mapLoader.result && mapLoader.result.input===backdrop?mapLoader.result.url:backdrop;
  const badgeSrc=badgeLoader.result && badgeLoader.result.input===resultBadgeSrc?badgeLoader.result.url:resultBadgeSrc;

  const outcome = range ? (details?.trainingMs == null ? "时长未记录" : clock(details.trainingMs)) :
    details?.won === undefined ? "胜负未确认" : details.won ? "胜利" : "失败";
  const resultLines = (<>
    <strong
      className={
        details?.won == null
          ? "unknown"
          : details.won
            ? "positive"
            : "negative"
      }
    >
      {identity || draft || range ? outcome : "独立录像"}
      {!range && details?.score && (
        <small className="score" title={(isFixtureMatch(items)?"示例比分 · ":"")+matchScoreTitle(game)}>
          {details.score}
        </small>
      )}
    </strong>
    <span title={modeLabel}>{modeLabel || (identity ? "模式未记录" : "")}</span>
  </>);
  return (
    <section
      className={
        "accountMatch" +
        (identity ? "" : " unmatched") +
        (compact ? " compactMatch" : "")
      }
      data-game={game}
      data-inline-map={inlineMapBadge ? "" : undefined}
      data-expanded={showClips}
    >
      <div className="stripe" data-mm-context="match" data-context-id={items[0].id} style={artStyle}
        onPointerEnter={trackMatchSpotlight} onPointerMove={trackMatchSpotlight}
        onPointerDown={trackMatchSpotlight} onPointerLeave={leaveMatchSpotlight} onPointerCancel={leaveMatchSpotlight}>
        <span className="matchPointerGlow" aria-hidden="true" />
        {artStyle && <Fragment key={splash}>
          <div className="matchAmbientExtension" aria-hidden="true" />
          <div className="matchAmbientPosition" data-ambient-copies aria-hidden="true" style={artStyle}>
            <span className="matchAmbientCopy matchAmbientCopy--left" />
            <span className="matchAmbientCopy matchAmbientCopy--center" />
            <span className="matchAmbientCopy matchAmbientCopy--right" />
          </div>
          <button type="button" className="posterAmbientDrag" aria-label="拖动本条目海报背景"
            title="拖动海报背景；不移动前景或地图"><GripHorizontal size={15} aria-hidden="true" /></button>
        </Fragment>}
        <div className="matchHeroBackdrop" data-no-poster={!splash||undefined}>
          <div className="matchHeroArt" data-centered={activeCentered?.file} data-skin-id={activeCentered?.skinId} style={artStyle}>
            {splash && (
              <img
                key={splash}
                data-wide={activeCentered ? "true" : undefined}
                data-full-pose={localPose ? "true" : undefined}
                src={splash}
                alt=""
                loading="lazy"
                decoding="async"
                onError={() => {
                  setFailedArtwork(old => new Set([...old, chosenPoster ?? splash]));
                  artworkFailed(splash);
                }}
                onLoad={(e) => {
                  const image = e.currentTarget;
                  image.dataset.loaded = "true";
                  applyPosterRightEdge(image);
                  if (image.naturalHeight) image.closest<HTMLElement>(".stripe")?.style.setProperty("--mmp-rear-aspect",String(image.naturalWidth/image.naturalHeight));
                  // Official full-body poses and bundled fallbacks are not wide crops.
                  if (
                    splash.startsWith("http://moment.localhost/art/val-splash-") ||
                    splash.includes("/game-art/val/posters/") ||
                    (game === "lol" && splash.startsWith("/game-art/lol/portraits/")) ||
                    (game === "val" && image.naturalHeight > image.naturalWidth && image.naturalWidth / image.naturalHeight < 0.95)
                  )
                    image.dataset.fullPose = "true";
                  else if (
                    image.naturalHeight &&
                    image.naturalWidth / image.naturalHeight >= 1.4
                  )
                    image.dataset.wide = "true";
                }}
              />
            )}
          </div>
          <ArtworkInspection label="英雄海报" source={preferredPoster} shown={splash} loader={postLoader}
            failed={!!preferredPoster&&!splash&&failedArtwork.has(preferredPoster)}
            fallback={preferredPoster&&failedArtwork.has(preferredPoster)&&chosenPoster!==preferredPoster&&chosenPoster
              ? {label:candidates.find(c=>c.src===chosenPoster)!.label,missed:preferredPoster}:undefined}
            className="mmPosterInspect" selector=".matchHeroArt > img" banner />
          <div className="matchHeroAvatar">
            {/* At narrow widths show the official square champion avatar, not a crop of skin art. */}
            <Face key={portrait ?? game} game={game} src={portrait} inspect={!range} banner
              alternate={preferredPoster&&!splash&&failedArtwork.has(preferredPoster)
                ? {source:preferredPoster,fallback:candidates[1]&&candidates[1].src!==portrait&&failedArtwork.has(candidates[1].src)?candidates[1].src:undefined,loader:postLoader}:undefined} />
          </div>
        </div>
        <div className="statline">
          <div className="heroInfo" data-poster-copy="hero">
            <strong title={training?.description ?? heading}>{heading}</strong>
            <span className={details?.kda ? "matchKda" : undefined}>
              {range ? null : details?.kda || (identity ? "战绩未记录" : "未确认所属对局")}
            </span>
          </div>
          <div className="resultText" data-poster-copy="result">
            <div className="matchResultWithMap">
              {resultBadgeSrc ? (
                <div className="mmMapBadgeSlot" data-val-mode-badge={modeIcon ? "" : undefined}>
                  <img key={badgeSrc} className="matchResultMapBadge" src={badgeSrc}
                    alt={modeIcon ? "" : inlineMapLabel} title={modeIcon ? undefined : inlineMapLabel}
                    width={28} height={28} loading="lazy"
                    onError={modeIcon ? e => { e.currentTarget.hidden = true; } : undefined} />
                  <ArtworkInspection label={modeIcon ? "模式图标" : "地图徽标"} source={resultBadgeSrc} shown={badgeSrc} loader={badgeLoader} banner />
                </div>
              ) : (
                <i className="matchResultMapSpacer" aria-hidden="true" />
              )}
              {resultLines}
            </div>
          </div>
          <div className="matchStamp" data-poster-copy="time">
            <strong title={time?.toLocaleString()}>
              {time && <span className="matchStampDate">{new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(time)}</span>}
              {time?.toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              }) || "时间未知"}
            </strong>
            <span title={kindSummary}>{locale(items.length)} 条录像</span>
          </div>
        </div>
        <div className="mapStripe" data-map-unknown={mapUnknown||undefined}>
          {selectedMapSources.length > 0 ? (
            <SelectedLolMapPicture key={selectedMapSources.join("|")} sources={selectedMapSources} />
          ) : !aramIconOnly && backdrop && <>
            <div className="matchStripeMapArt"><Art src={mapSrc} /></div>
            <ArtworkInspection label="地图素材" source={backdrop} shown={mapSrc} loader={mapLoader}
              className="mmMapInspect" selector=".matchStripeMapArt > img" banner />
          </>}
          {!aramIconOnly && (mapLabel || mapUnknown) && <b data-poster-copy="map" title={mapUnknown ? "当前录像资料没有记录具体地图" : details?.map}>
            {mapLabel && <span className="matchMapName">{mapLabel}</span>}
          </b>}
        </div>
        {compact && (
          <button
            type="button"
            className="matchExpand"
            data-mm-context="match" data-context-id={items[0].id}
            aria-label={
              (showClips ? "收起录像" : "展开录像") +
              " · " +
              headingHint +
              " · " +
              locale(items.length) +
              " 条"
            }
            aria-expanded={showClips}
            aria-controls={clipListId}
            onClick={toggleWithFeedback}
          >
            <span className="matchClickFeedback" aria-hidden="true" />
            <ChevronRight aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={clipListId} ref={clipRegion} className="matchClipRegion"
        hidden={!showClips && !keepClips} inert={!showClips}>
        {(showClips || keepClips) && (
          <div className="matchClipReveal">
            <div className="cards">{items.map((v) => card(v, !!identity))}</div>
          </div>
        )}
      </div>
    </section>
  );
}

// Cached by the immutable account rows. A return to an already visited
// game reuses match ordering and metadata rather than sorting it again.
const matchGroupCache = new WeakMap<Video[], ReturnType<typeof newestMatchGroups>>();
function cachedMatchGroups(videos: Video[]) {
  let groups=matchGroupCache.get(videos);
  if(!groups){groups=newestMatchGroups(videos);matchGroupCache.set(videos,groups);}
  return groups;
}
type LibraryQuery = {filtered: Video[]; grouped: ReturnType<typeof groupVideos>};
const libraryQueryCache = new WeakMap<Video[], Map<string, LibraryQuery>>();
function cachedLibraryQuery(videos: Video[], filters: Filters, search: string, duplicated: boolean): LibraryQuery {
  let cache=libraryQueryCache.get(videos);
  if(!cache){cache=new Map();libraryQueryCache.set(videos,cache);}
  const key=JSON.stringify([filters,search,duplicated]);
  const found=cache.get(key);
  if(found)return found;
  const filtered=videos.filter(v=>testFilter(v,filters,search));
  if(duplicated)filtered.sort((a,b)=>a.hash.localeCompare(b.hash)||stamp(b)-stamp(a));
  const result={filtered,grouped:groupVideos(filtered,duplicated?v=>v.hash:accountGroup)};
  cache.set(key,result);
  if(cache.size>4)cache.delete(cache.keys().next().value!);
  return result;
}

function AccountSection({
  videos,
  hideHeading,
  restoreTop,
  compact,
  expandedMatches,
  toggleMatch,
  card,
  lolMapPictures,
}: {
  videos: Video[];
  hideHeading: boolean;
  restoreTop?: number;
  compact: boolean;
  expandedMatches: ReadonlySet<string>;
  toggleMatch: (key: string, items: Video[]) => void;
  card: (v: Video, grouped?: boolean) => React.ReactNode;
  lolMapPictures: LolMapPictures;
}) {
  const [first] = videos;
  const matches = useMemo(() => cachedMatchGroups(videos), [videos]);
  const dayCounts = useMemo(() => {
    const dayCounts = new Map<number, { matches: number; loose: number }>();
    for (const { orderTime, items } of matches) {
      const key = dayKey(orderTime);
      const n = dayCounts.get(key) ?? { matches: 0, loose: 0 };
      if (matchIdentity(items[0])) n.matches++;
      else n.loose += items.length;
      dayCounts.set(key, n);
    }
    return dayCounts;
  }, [matches]);
  const windowRows = useMemo(() => matches.map(({key,items,orderTime},i)=>({key,clips:!compact || expandedMatches.has(key)?items.length:0,day:!i || dayKey(matches[i-1].orderTime)!==dayKey(orderTime)})),[matches,compact,expandedMatches]);
  const today = new Date(),
    yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const renderRow = (index: number) => {
        const {key,items,orderTime}=matches[index];
        const d = dayKey(orderTime),
          date = new Date(orderTime);
        const relative =
          d === dayKey(+today)
            ? "今天"
            : d === dayKey(+yesterday)
              ? "昨天"
              : "";
        const count = dayCounts.get(d)!;
        const groupCount = [
          count.matches ? count.matches + " 场" : "",
          count.loose ? count.loose + " 条未关联" : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <Fragment key={key}>
            {(!index || dayKey(matches[index - 1].orderTime) !== d) && (
              <div className="day">
                {relative && <strong>{relative}</strong>}
                <span>
                  {orderTime > 0
                    ? (date.getFullYear() !== today.getFullYear()
                        ? date.getFullYear() + "年"
                        : "") +
                      (date.getMonth() + 1) +
                      "月" +
                      date.getDate() +
                      "日"
                    : "日期未知"}
                </span>
                <small>（{groupCount}）</small>
              </div>
            )}
            <MatchSection
              lolMapPictures={lolMapPictures}
              items={items}
              compact={compact}
              expanded={expandedMatches.has(key)}
              toggle={() => toggleMatch(key, items)}
              card={card}
            />
          </Fragment>
        );
  };
  return (
    <section
      className="accountSection"
      data-game={first.game}
      aria-label={games[first.game] + " · " + account(first)}
    >
      <h2 className={hideHeading ? "sr-only" : undefined}>
        <Glyph game={first.game} />
        <span>
          {games[first.game]} · {account(first)}
        </span>
        <small>{locale(videos.length)} 条</small>
      </h2>
      {matches.length > 40 ? <VirtualMatchList rows={windowRows} render={renderRow} restoreTop={restoreTop}/> : matches.map((_,i)=>renderRow(i))}
    </section>
  );
}

function FacetChips({
  label,
  kind,
  selected,
  scope,
  change,
}: {
  label: string;
  kind: FacetKey;
  selected: string;
  scope: Video[];
  change: (value: string) => void;
}) {
  const counts = new Map<string, number>();
  for (const v of scope) {
    const value = facetValue(v, kind);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  if (selected && !counts.has(selected)) counts.set(selected, 0);
  const options = Array.from(counts).sort(
    ([a, first], [b, second]) => second - first || a.localeCompare(b, "zh-CN"),
  );
  return (
    <fieldset className="videoFacet" data-facet={kind}>
      <legend>{label}</legend>
      {options.length ? (
        <div className="facetChips">
          {options.map(([value, count]) => (
            <button
              type="button"
              className="facetChip"
              key={value}
              aria-pressed={selected === value}
              title={value + " · " + locale(count) + " 条录像"}
              onClick={() => change(selected === value ? "" : value)}
            >
              <span>{value}</span>
              <small>{locale(count)}</small>
            </button>
          ))}
        </div>
      ) : (
        <p className="facetEmpty">当前范围没有记录{label}</p>
      )}
    </fieldset>
  );
}

function LibraryAccountHeading({ entries, selected, onSelect }: {
  entries: { key: string; label: string; n: number }[];
  selected: string;
  onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const accountMenu = useDisclosurePresence(open);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const active = entries.find((entry) => entry.key === selected);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    (menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
      menu.current?.querySelector("button"))?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) {
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && menu.current?.contains(focused)) focused.blur();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  if (!entries.length) return <h1>暂无账号</h1>;
  return (
    <div className="libraryAccountHeading" ref={root}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); close(); }
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (!open) { setOpen(true); return; }
          const buttons = Array.from(menu.current?.querySelectorAll("button") ?? []);
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const direction = e.key === "ArrowDown" ? 1 : -1;
          if (buttons.length) buttons[(index + direction + buttons.length) % buttons.length]?.focus();
        }
      }}
    >
      <h1>
        <button type="button" ref={trigger} className="libraryAccountTrigger"
          aria-expanded={open} aria-haspopup="menu" aria-controls={open ? id : undefined}
          aria-label={"切换账号，当前：" + (active?.label ?? "选择账号")}
          onClick={() => open ? close() : setOpen(true)}
        >
          <span title={active?.label}>{active?.label ?? "选择账号"}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </h1>
      {accountMenu.present && (
        <div className="libraryAccountMenu" id={id} ref={menu} role="menu" aria-label="切换账号"
          data-disclosure-motion={open ? "open" : "leaving"} aria-hidden={!open || undefined}
          onTransitionEnd={accountMenu.finish} onPointerDownCapture={accountMenu.shield} onClickCapture={accountMenu.shield}>
          {entries.map(({ key, label, n }) => (
            <button key={key} type="button" role="menuitemradio" aria-checked={key === selected} inert={!open}
              onClick={() => { onSelect(key); close(); }}>
              <span className="libraryAccountMeta">
                <b title={label}>{label}</b><small>{locale(n)} 条录像</small>
              </span>
              {key === selected && <Check aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const settingsSections = [
  { id: "appearance", label: "外观", detail: "主题、布局和游戏图标", icon: Palette },
  { id: "motion", label: "动画曲线", detail: "横幅节奏与预览", icon: GripHorizontal },
  { id: "startup", label: "启动", detail: "默认游戏、对局展开", icon: LayoutGrid },
  { id: "sources", label: "录像目录", detail: "添加目录、扫描状态", icon: FolderOpen },
  { id: "recording", label: "录制设置", detail: "查看游戏账号的录制配置", icon: Clapperboard },
  { id: "artwork", label: "游戏素材", detail: "下载与本地缓存", icon: Image },
  { id: "map-pictures", label: "地图图片", detail: "仅英雄联盟录像", icon: Image },
  { id: "components", label: "额外组件", detail: "录像修复引擎与下载组件", icon: ArrowDownToLine },
  { id: "updates", label: "更新与关于", detail: "版本和更新说明", icon: ArrowDownToLine },
] as const;
type SettingsSection = (typeof settingsSections)[number]["id"];

function App() {
  usePosterLayout();
  const [gameMotion,setGameMotion]=useState(readOptions);
  function changeGameMotion(patch:Partial<GameSwitchOptions>,owner?:HTMLElement) {
    setGameMotion(previous=>{const next={...previous,...patch};
      try {localStorage.setItem(preferenceKey,JSON.stringify(next))} catch { /* still applies for this session */ }
      return next;});
    const shell=owner?.closest<HTMLElement>(".shell")??document.querySelector<HTMLElement>(".shell");
    if(patch.enabled===false && shell){stopCards(shell);stopWallpaper(shell)}
  }
  const [attempt,setAttempt]=useState<SyncAttempt>(),[lastGood,setLastGood]=useState<SyncAttempt>();
  const syncResult=(r:Report)=>{const v=finishSync(r,Date.now());setAttempt(v);if(v.state==="success")setLastGood(v)};
  const artworkEpoch = useArtworkEpoch();
  const [posterDock,setPosterDock]=useState(() => location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("edit") === "poster");
  const [lib, setLib] = useState<Library>(initials),
    [busy, setBusy] = useState(""),
    [toast, setToast] = useState(""),
    [report, setReport] = useState<Report>();
  const updates = useUpdates(setToast);
  const [repairProgress,setRepairProgress] = useState<RepairProgress>();
  const [duplicatePlan,setDuplicatePlan]=useState<DuplicatePlan>();
  const [cleanupResult,setCleanupResult]=useState<CleanupResult[]>();
  const [repairReport,setRepairReport] = useState<RepairReport>();
  const [repairSelection,setRepairSelection]=useState<Set<number>>(new Set());
  const [repairRevision,setRepairRevision] = useState(0);
  const [records, setRecords] = useState<Recording[] | null>(null);
  const [page, setPage] = useState("all"),
    [game, setGame] = useState<Game | "">(readLibraryGame),
    [theme, setTheme] = useState<Game>(readApplicationTheme),
    [search, setSearch] = useState(""),
    [expandedMatches, setExpandedMatches] = useState<Set<string>>(
      () => new Set(),
    );
  const compact = true;
  const [themeFollowsGame, setThemeFollowsGame] = useState(readThemeFollowsGame);
  const [selectedPalette, choosePalette] = useState<Game>();
  const palette = selectedPalette ?? theme;
  const [startupGame, setStartupGame] = useState<Game>(readLibraryGame);
  const [startupExpand, setStartupExpand] = useState(readStartupExpand);
  const openFirstOnStartup = useRef(startupExpand);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("appearance");
  const [lolMapPictures, setLolMapPictures] = useState<LolMapPictures>(() => {
    try { return parseLolMapPictures(localStorage.getItem(lolMapPictureStorageKey)); }
    catch { return {}; }
  });
  function selectLolMapPicture(map: LolMap, key: string) {
    const next = changeLolMapPicture(lolMapPictures, map, key);
    if (next === lolMapPictures) return;
    setLolMapPictures(next);
    savePreference(lolMapPictureStorageKey, JSON.stringify(next));
  }
  const [filterDraft, setFilters] = useState(prefs),
    [filtersOpen, setFiltersOpen] = useState(false),
    [dialog, setDialog] = useState(""),
    [val, setVal] = useState(""),
    [view, setView] = useState(0),
    [selection, setSelection] = useState<number[]>([]),
    [batch, setBatch] = useState(false),
    [limit, setLimit] = useState(48);
  const [contextManagedId, setContextManagedId] = useState<number>();
  const [visibleLimit, setVisibleLimit] = useState(32);
  const working = useRef(false),
    searchBox = useRef<HTMLInputElement>(null),
    focusSearchPending = useRef(false),
    playerTrigger = useRef<HTMLElement>(null),
    filterToggle = useRef<HTMLButtonElement>(null),
    filterPane = useRef<HTMLElement>(null),
    scroll = useRef<HTMLElement>(null),
    sentinel = useRef<HTMLDivElement>(null),
    sourcesHeading = useRef<HTMLHeadingElement>(null),
    requestedSources = useRef(false);
  const lastLibraryGame = useRef<Game>(readLibraryGame());
  const [initialLibraryAccounts] = useState(readLibraryAccounts);
  const gameAccounts = useRef<Record<Game, string>>(initialLibraryAccounts);
  type LibraryTabState = { filters: Filters; search: string; expanded: Set<string>; top: number; limit: number };
  const libraryTabs = useRef<Partial<Record<Game, LibraryTabState>>>({});
  const pendingLibraryRestore = useRef<{ page: string; game: Game | ""; top: number } | undefined>(undefined);
  const selected = useMemo(() => new Set(selection), [selection]);
  const all = useMemo(() => lib.items, [lib.items]);
  const visible = useMemo(
    () => all.filter((v) => !v.hidden && v.online),
    [all],
  );
  const { pages, counts } = useMemo(() => {
    const hashes = new Map<string, number>();
    for (const v of visible)
      if (v.hash) hashes.set(v.hash, (hashes.get(v.hash) ?? 0) + 1);
    const normal = visible.filter((v) => !v.issue);
    return {
      pages: {
        all: normal,
        star: normal.filter((v) => v.star),
        dup: visible.filter((v) => (hashes.get(v.hash) ?? 0) > 1),
        bad: visible.filter((v) => v.issue),
        offline: all.filter((v) => !v.hidden && !v.online),
        hidden: all.filter((v) => v.hidden),
      } as Record<string, Video[]>,
      counts: hashes,
    };
  }, [all, visible]);
  const collections = lib.collections;
  const list = useMemo(
    () =>
      pages[page] ?? pages.all.filter((v) => v.collection === page.slice(2)),
    [pages, page],
  );
  const heading = sections[page]?.[0] || page.slice(2);
  const gameLists = useMemo(() => ({lol:list.filter(v=>v.game==="lol"),val:list.filter(v=>v.game==="val")}),[list]);
  const gameScope = game ? gameLists[game] : list;
  const activeLibraryAccount = page === "all" && game
    ? chooseLibraryAccount(gameScope, filterDraft.account || gameAccounts.current[game])
    : filterDraft.account;
  const filters = useMemo(
    () => activeLibraryAccount === filterDraft.account ? filterDraft : { ...filterDraft, account: activeLibraryAccount },
    [activeLibraryAccount, filterDraft],
  );
  const scope = useMemo(
    () =>
      filters.account
        ? gameScope.filter((v) => v.game + v.account === filters.account)
        : gameScope,
    [filters.account, gameScope],
  );
  const duplicated = page === "dup";
  const {filtered,grouped} = useMemo(() => cachedLibraryQuery(gameScope,filters,search,duplicated),
    [gameScope,filters,search,duplicated]);
  const filteredMatchCount=useMemo(()=>new Set(filtered.filter(v=>matchIdentity(v)).map(matchGroup)).size,[filtered]);
  const current =
    !batch && !["settings", "storage", "hidden"].includes(page)
      ? filtered.find((v) => v.id === view)
      : undefined;
  useEffect(() => {
    if (view && !current && !batch) setView(0);
  }, [view, current, batch]);
  const setThemeBinding = (follow: boolean, trigger: HTMLElement) => {
    if (!follow) {
      savePreference(manualThemeKey, theme);
      savePreference(themeFollowKey, "false");
      setThemeFollowsGame(false);
      return;
    }
    const activeGame = game || lastLibraryGame.current;
    beginTopGameFade(trigger, activeGame, () => {
      setThemeFollowsGame(true);
      setTheme(activeGame);
      savePreference(themeFollowKey, "true");
    });
  };
  const chooseManualTheme = (next: Game, trigger: HTMLElement) => {
    if (themeFollowsGame) return;
    beginTopGameFade(trigger, next, () => {
      setTheme(next);
      savePreference(manualThemeKey, next);
    });
  };
  const themeArt = useMemo(() => {
    const defaultHero = theme === "lol" ? "暗黑元首" : "捷风";
    const sample = matchArtwork(
      theme,
      defaultHero,
      theme === "lol" ? "召唤师峡谷" : "亚海悬城",
      theme === "lol" ? "Syndra" : undefined,
    );
    if (sample.portrait && sample.backdrop) return sample;
    for (const v of pages.all) {
      if (v.game !== theme) continue;
      const resource = matchArtwork(v.game, v.hero, v.map, v.heroEn);
      sample.portrait ||= resource.portrait;
      sample.backdrop ||= resource.backdrop;
      if (sample.portrait && sample.backdrop) break;
    }
    return sample;
  }, [theme, pages, artworkEpoch]);
  const duplicatePage = duplicated
    ? takeWholeGroups(grouped, limit)
    : undefined;
  const duplicateClips = duplicatePage?.clips ?? 0;
  const batchClips = useMemo(()=>compact && !duplicated
      ? filtered.filter((v) => expandedMatches.has(matchGroup(v)))
      : filtered,[compact,duplicated,filtered,expandedMatches]);
  const toggleMatch = (key: string, clips: Video[]) => {
    const wasOpen = expandedMatches.has(key);
    setExpandedMatches((prev) => {
      const next = new Set(prev);
      if (wasOpen) next.delete(key);
      else next.add(key);
      return next;
    });
    if (wasOpen) {
      const hidden = new Set(clips.map((v) => v.id));
      setSelection((ids) => ids.filter((id) => !hidden.has(id)));
      if (hidden.has(view)) setView(0);
    }
  };
  const clearBatch = () => {
    setBatch(false);
    setSelection([]);
  };
  const resetFilters = () => {
    setSearch("");
    setFilters((f) => ({ ...prefs, account: f.account }));
  };
  const clear = () => {
    resetFilters();
    clearBatch();
  };
  const go = (p: string, nextGame?: Game) => {
    const targetGame = p === "all" ? (nextGame ?? lastLibraryGame.current) : (nextGame ?? "");
    if (p === "all" && page === "all" && targetGame === game) return;
    openFirstOnStartup.current = false;
    if (page === "all" && game) {
      libraryTabs.current[game] = {
        filters: { ...filters }, search, expanded: new Set(expandedMatches),
        top: scroll.current?.scrollTop ?? 0, limit,
      };
    }
    const saved = p === "all" && targetGame ? libraryTabs.current[targetGame] : undefined;
    pendingLibraryRestore.current = { page: p, game: targetGame, top: saved?.top ?? 0 };
    // Apply account, filters, expansion and render limit in a single navigation update.
    setLimit(saved?.limit ?? 48);
    setExpandedMatches(old => saved?.expanded ?? (old.size ? new Set() : old));
    if (p === "all" && targetGame) {
      lastLibraryGame.current = targetGame;
    }
    setView(0);
    setFiltersOpen(false);
    setPage(p);
    setSearch(saved?.search ?? "");
    setFilters(saved?.filters ?? {
      ...prefs,
      account: p === "all" && targetGame ? gameAccounts.current[targetGame] : "",
    });
    clearBatch();
    setGame(targetGame);
    if (p === "all" && targetGame && themeFollowsGame) setTheme(targetGame);
    setDialog("");
  };
  // Use quiet time after a hover/focus to warm the same bounded query cache.
  // Never wait for this during a switch or change the selected account.
  const warmGameTimer=useRef<number | undefined>(undefined);
  const warmGameIdle=useRef<number | undefined>(undefined);
  const cancelGameWarm=()=>{
    if(warmGameTimer.current!==undefined)clearTimeout(warmGameTimer.current);
    if(warmGameIdle.current!==undefined)window.cancelIdleCallback?.(warmGameIdle.current);
    warmGameTimer.current=warmGameIdle.current=undefined;
  };
  useEffect(()=>cancelGameWarm,[list,page,game,lib.items]);
  const warmGame=(target:Game)=>{
    cancelGameWarm();
    if(page!=="all"||game===target)return;
    const videos=gameLists[target],saved=libraryTabs.current[target];
    const draft=saved?.filters??{...prefs,account:gameAccounts.current[target]};
    const chosen=chooseLibraryAccount(videos,draft.account||gameAccounts.current[target]);
    const queryFilters={...draft,account:chosen};
    const prepare=()=>{
      const query=cachedLibraryQuery(videos,queryFilters,saved?.search??"",false);
      // Only prepare the selected account's data; actual artwork requests keep
      // the original fallback chain and are made from the mounted viewport.
      if(query.grouped[0])cachedMatchGroups(query.grouped[0].items);
    };
    // A hover lasting 120ms indicates intent. Idle work is cancelled on leave.
    warmGameTimer.current=window.setTimeout(()=>{
      warmGameTimer.current=undefined;
      if(window.requestIdleCallback)warmGameIdle.current=window.requestIdleCallback(deadline=>{
        warmGameIdle.current=undefined;
        if(videos.length<=2000 && deadline.timeRemaining()>8)prepare();
      });
    },120);
  };
  const openSources = () => {
    requestedSources.current = true;
    setSettingsSection("sources");
    go("settings");
  };
  useEffect(() => {
    if (page !== "settings" || settingsSection !== "sources" || !requestedSources.current) return;
    requestedSources.current = false;
    sourcesHeading.current?.focus({ preventScroll: true });
    sourcesHeading.current?.scrollIntoView({ block: "start" });
  }, [page, settingsSection]);
  const reload = async () => {
    if (webPreview) {
      const response = await fetch("/__preview/library", { cache: "no-store" });
      if (!response.ok) throw new Error("真实录像库不可用");
      const data = await response.json() as Library;
      if (!Array.isArray(data.items)) throw new Error("真实录像库格式异常");
      setLib(localizedLibrary(data));
      const previewRecords: Recording[] = [];
      const seen = new Set<string>();
      for (const item of data.items) {
        if (!item.account) continue;
        const key = item.game + "\0" + item.account;
        if (seen.has(key)) continue;
        seen.add(key);
        previewRecords.push({
          game: item.game,
          account: item.account,
          accountLabel: item.alias || item.displayName || item.account,
          scope: "account",
          write: false,
          reason: "Web 预览只读取录像索引，未读取录制设置日志。",
          snapshot: null,
        });
      }
      setRecords(previewRecords);
      setReport({
        total: data.items.length,
        linked: data.items.filter((item) => item.linked).length,
        reused: 0,
        pending: 0,
        warnings: [],
        offline_sources: data.sources.filter((source) => !source.online).length,
        unreadable: data.items.filter((item) => item.issue).length,
      });
      return;
    }
    setLib(localizedLibrary(await call<Library>("library")));
  };
  useEffect(() => {
    if (webPreview) return;
    if (page !== "settings") return;
    let ignore = false;
    call<Recording[]>("recordSettings")
      .then((items) => {
        if (!ignore) setRecords(items);
      })
      .catch((e) => setToast(String(e)));
    return () => {
      ignore = true;
    };
  }, [page, lib]);
  async function run(
    op: string,
    ids: number[] = [],
    value = "",
    silent = false,
  ) {
    if (webPreview) {
      if (working.current) {
        if (!silent) setToast("请等待当前任务完成");
        return;
      }
      if (op === "scan") {
        working.current = true; setAttempt({state:"running",at:Date.now()});
        if (!silent) setBusy("正在读取本机真实录像库");
        try {
          await reload();
          setAttempt({state:"preview",at:Date.now()});
        } catch {
          setAttempt({state:"failed",at:Date.now(),reason:"本机预览索引暂时不可用"});
        } finally {
          setBusy("");
          working.current = false;
        }
        return;
      }
      if (!silent) setToast("Web 预览为只读模式，请在桌面版中执行此操作");
      return;
    }
    if (working.current) {
      if (!silent) setToast("请等待当前任务完成");
      return;
    }
    working.current = true;
    const titles: Record<string, string> = {
      scan: "正在更新录像库",
      duplicates: "正在核对文件内容",
      duplicatePlan: "正在重新计算完整 SHA-256",
      duplicateExecute: "正在复核并回收重复录像",
      trash: "正在核对并回收所选录像",
      export: "正在复制录像",
      archive: "正在归档",
      source: "正在导入目录",
      archiveDir: "选择归档目录",
      relocate: "正在核对和迁移整目录",
      undoMove: "正在恢复原目录",
      repairMoov: "正在准备录像修复",
      repairMoovBatch: "正在准备批量录像修复",
      repairEngineRemove: "正在卸载修复引擎",
      repairEngineConfigure: "正在核对已安装修复引擎",
      repairReplace:"正在验证、备份并替换原录像",
      repairImport:"正在登记所选修复副本",
    };
    const syncOp=["scan","source","removeSource"].includes(op);
    if(syncOp)setAttempt({state:"running",at:Date.now()});
    setBusy(titles[op] || "正在更新");
    const repairOp=op==="repairMoov"||op==="repairMoovBatch";
    let repairPoll=0,repairActive=repairOp;
    const pollRepair=async()=>{
      try {
        const value=await call<RepairProgress>("repairProgress");
        if(repairActive&&value.stage!=="idle") {
          setRepairProgress(value);setBusy(repairProgressLabel(value));
        }
      }catch{/* native operation will report its own failure */}
      finally{if(repairActive)repairPoll=window.setTimeout(()=>void pollRepair(),250)}
    };
    if(repairOp)void pollRepair();
    try {
      const result = await call<any>(op, ids, value);
      if (result === null){if(syncOp)setAttempt(lastGood);if(op==="duplicateExecute")setDuplicatePlan(undefined);return;}
      if (op === "scan" || op === "source" || op === "removeSource") {
        const r = result as Report;
        setReport(r);
        syncResult(r);
      } else if (op === "relocate" || op === "undoMove") {
        setReport(result.report);syncResult(result.report);
        setView(0);
        clearBatch();
        setToast(result.message);
        go("storage");
      } else if (op === "duplicatePlan") {
        setDuplicatePlan(result);
        return;
      } else if (op === "duplicateExecute" || op === "trash") {
        setDuplicatePlan(undefined);
        setCleanupResult(result.items);
        setView(0);
        clearBatch();
      } else if (op === "duplicates") {
        go("dup");
        setToast(
          result.groups +
            " 组 · " +
            result.files +
            " 个文件 · 重复占用 " +
            size(result.bytes),
        );
      } else if (repairOp) {
        setRepairReport(result as RepairReport);
        setRepairSelection(new Set());
        setToast(result.scanWarning||result.message);
        if(result.report){setReport(result.report);syncResult(result.report);}
        await reload();
        return;
      } else if(op==="repairReplace"||op==="repairImport"){
        const outcomes=result.items as RepairReport["items"];
        setRepairReport(previous=>previous&&({...previous,message:result.message,items:previous.items.map(item=>{
          const outcome=outcomes.find(o=>o.id===item.id);if(!outcome)return item;
          return {...item,detail:item.detail+"；"+(outcome.status==="failed"?(op==="repairReplace"?"替换未确认：":"收录失败："):"")+outcome.detail,replaced:outcome.replaced||item.replaced,imported:outcome.imported||item.imported};
        })}));
        setRepairSelection(new Set());
        setToast(result.scanWarning||result.message);
        if(result.report){setReport(result.report);syncResult(result.report);}
        await reload();
        return;
      } else if (op === "repairEngineRemove"||op==="repairEngineConfigure") {
        setToast(result.message);
        return;
      } else if (op === "archive" || op === "export") {
        setToast("已复制 " + result + " 个文件，原件保留");
        return;
      } else if (op === "hide" || op === "restore") {
        setView(0);
        clearBatch();
        setToast(
          op === "hide"
            ? "已移出录像库，可从“已隐藏”恢复"
            : op === "restore"
              ? "已恢复索引"
              : "已恢复索引",
        );
      } else if (
        op === "collection" ||
        op === "tag" ||
        op === "untag" ||
        op === "alias"
      ) {
        setToast("已更新 " + ids.length + " 条记录");
        clearBatch();
      }
      await reload();
    } catch (error) {
      if(syncOp)setAttempt({state:"failed",at:Date.now(),reason:failureLabel(error)});else setToast(error instanceof Error ? error.message : String(error));
      if (op === "relocate" || op === "undoMove")
        await reload().catch(() => {});
      // The backend error is shown through the status banner; avoid logging paths.
    } finally {
      repairActive=false;window.clearTimeout(repairPoll);
      if(repairOp)setRepairProgress(undefined);
      if(repairOp||op==="repairEngineRemove"||op==="repairEngineConfigure")setRepairRevision(value=>value+1);
      setBusy("");
      working.current = false;
    }
  }
  useEffect(() => {
    if (webPreview) {
      setBusy("正在读取本机真实录像库");
      reload().then(()=>setAttempt({state:"preview",at:Date.now()}))
        .catch(() => {
          setAttempt({state:"failed",at:Date.now(),reason:"预览索引不可用，当前仅有演示数据"});
          setLib(previewLibrary);
          setToast("本机真实录像库暂时不可用，当前显示预览数据");
        })
        .finally(() => setBusy(""));
      return;
    }
    reload()
      .catch(() => setToast("本地索引暂时不可用"))
      .finally(() => run("scan", [], "", true));
    let ticks = 0,
      pending = 0;
    const timer = window.setInterval(async () => {
      ticks++;
      if (working.current) return;
      const dirty = await call<boolean>("dirty").catch(() => false);
      if (dirty) pending = Date.now() + 3800;
      if ((pending && Date.now() > pending) || ticks >= 75) {
        ticks = 0;
        pending = 0;
        void run("scan", [], "", true);
      }
    }, 2400);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k" || dialog) return;
      e.preventDefault();
      if (filtersOpen && searchBox.current) { searchBox.current.focus(); return; }
      focusSearchPending.current = true;
      if (page === "storage" || page === "settings") go("all");
      setFiltersOpen(true);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4800);
    return () => clearTimeout(t);
  }, [toast]);
  useLayoutEffect(() => {
    const saved = pendingLibraryRestore.current;
    if (saved) {
      // An old view can still receive an artwork/library update while React
      // prepares a concurrent game change. Do not consume the target's scroll yet.
      if (saved.page === page && saved.game === game) {
        pendingLibraryRestore.current = undefined;
        scroll.current?.scrollTo(0, saved.top);
      }
      return;
    }
    scroll.current?.scrollTo(0, 0);
    setSelection(old => old.length ? [] : old);
    setLimit(48);
    setExpandedMatches(old => old.size ? new Set() : old);
  }, [search, page, game, filters, compact]);
  useEffect(() => {
    if (!openFirstOnStartup.current || page !== "all" || !grouped.length) return;
    openFirstOnStartup.current = false;
    if (search || Object.entries(filters).some(([k,v]) => k !== "account" && v)) return;
    const first = newestMatchGroups(grouped[0].items)[0];
    if (first) setExpandedMatches(new Set([first.key]));
  }, [page, filters, grouped, search]);
  useEffect(() => {
    if (!sentinel.current) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es[0].isIntersecting) {
          setLimit((k) => Math.max(k, duplicateClips) + 48);
          setVisibleLimit((k) => k + 32);
        }
      },
      { root: scroll.current, rootMargin: "350px" },
    );
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [page, limit, filtered.length, duplicateClips, grouped.length]);
  const visibleGrouped = useMemo(
    () => visibleLimit >= grouped.length
      ? grouped
      : grouped.slice(0, visibleLimit),
    [grouped, visibleLimit],
  );
  const moreGroups = grouped.length - visibleGrouped.length;
  useEffect(() => {
    setVisibleLimit(32);
  }, [page, game, search, filters]);
  const open = (name: string) => {
    setContextManagedId(undefined);
    setDialog(name);
    setVal("");
  };
  const filterDisclosure = useDisclosurePresence(filtersOpen);
  useTriggerDisclosureMotion({
    open: filtersOpen, present: filterDisclosure.present, anchor: filterToggle, panel: filterPane,
    scroll, keyboardRequested: focusSearchPending, scope: page, completeExit: filterDisclosure.completeExit,
  });
  useEffect(() => {
    if (!filtersOpen) return;
    if (focusSearchPending.current) {
      focusSearchPending.current = false;
      searchBox.current?.focus({ preventScroll: true });
    } else filterPane.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || filterPane.current?.contains(target) || filterToggle.current?.contains(target)) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && filterPane.current?.contains(focused)) focused.blur();
      setFiltersOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [filtersOpen, page]);

  const closeFilters = () => {
    setFiltersOpen(false);
    filterToggle.current?.focus({ preventScroll: true });
  };
  const activeFilters = (
    Object.entries(filters) as [keyof Filters, string][]
  ).filter(([key, value]) => key !== "account" && value);
  const fcount = activeFilters.length + Number(Boolean(search.trim()));
  const ids = current ? [current.id] : selection;
  const contextualManage = contextManagedId !== undefined;
  const managedClip = contextualManage
    ? all.find(v => v.id === contextManagedId && !v.hidden)
    : current;
  const manageIds = contextualManage ? (managedClip ? [managedClip.id] : []) : ids;
  useEffect(() => {
    if (dialog === "manage" && contextualManage && !managedClip) open("");
  }, [dialog, contextualManage, managedClip]);
  const field = (k: keyof Filters, value: string) => {
    if (k === "account" && page === "all" && game && value) {
      gameAccounts.current[game] = value;
      savePreference(libraryAccountKey(game), value);
      setView(0);
      clearBatch();
    }
    setFilters((prev) => {
      const next = { ...prev, [k]: value };
      if (k !== "account" || value === prev.account) return next;
      const videos = value
        ? gameScope.filter((v) => v.game + v.account === value)
        : gameScope;
      for (const facet of facetKeys) {
        if (
          next[facet] &&
          !videos.some((v) => facetValue(v, facet) === next[facet])
        )
          next[facet] = "";
      }
      if (next.status && !videos.some((v) => status(v) === next.status))
        next.status = "";
      if (next.tag && !videos.some((v) => v.tags.includes(next.tag)))
        next.tag = "";
      return next;
    });
  };
  const nav = (p: string) => {
    const [label, I] = sections[p] || [p.slice(2), Folder];
    const active = page === p;
    return (
      <button
        className={"nav " + (active ? "active" : "")}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        data-mm-context={p.startsWith("c:") ? "category" : p !== "settings" ? "sidebar-navigation" : undefined}
        data-context-id={p.startsWith("c:") ? p : undefined}
        title={label}
        onClick={() => go(p)}
        key={p}
      >
        <I />
        <span className="flex-1 truncate text-left">{label}</span>
        {pages[p] && <small>{locale(pages[p].length)}</small>}
      </button>
    );
  };
  const options = (
    k: keyof Filters,
    label: string,
    values: (string | [string, string])[],
  ) => (
    <label>
      {label}
      <select value={filters[k]} onChange={(e) => field(k, e.target.value)}>
        <option value="">全部</option>
        {values.map((t) =>
          Array.isArray(t) ? (
            <option value={t[0]} key={t[0]}>
              {t[1]}
            </option>
          ) : (
            <option key={t}>{t}</option>
          ),
        )}
      </select>
    </label>
  );
  const accountEntries = useMemo(() => {
    const result = new Map<string, { v: Video; n: number }>();
    for (const v of gameScope) {
      const k = v.game + v.account;
      const existing = result.get(k);
      if (existing) existing.n++;
      else result.set(k, { v, n: 1 });
    }
    return Array.from(result, ([key, { v, n }]) => ({
      key,
      v,
      n,
      label: game ? account(v) : games[v.game] + " · " + account(v),
    }));
  }, [game, gameScope]);
  const accountLabel = filters.account
    ? (accountEntries.find((entry) => entry.key === filters.account)?.label ??
      "所选账号")
    : "全部账号";
  const scopeLabel =
    game || !filters.account
      ? [game ? games[game] : "全部游戏", accountLabel].join(" · ")
      : accountLabel;
  const total = useMemo(() => summary(visible), [visible]);
  const lolBytes = useMemo(() => summary(visible.filter(v => v.game === "lol")), [visible]);
  const canRecycle = (v: Video) => v.online && !v.hidden;
  const recycle = (v: Video) => {
    if (canRecycle(v)) void run("trash", [v.id]);
  };
  const selectedForRecycle = batch && selection.length>0 &&
    selection.every(id=>batchClips.some(v=>v.id===id&&canRecycle(v)));
  const closePlayer = () => {
    const trigger = playerTrigger.current;
    setView(0);
    requestAnimationFrame(() => {
      if (trigger?.isConnected && !document.querySelector("[data-mm-player-window]"))
        trigger.focus({preventScroll: true});
    });
  };
  const openRecording = (v: Video, trigger: HTMLElement) => {
    playerTrigger.current = trigger;
    setView(v.id);
  };
  const desktopMenu = !webPreview && "__TAURI_INTERNALS__" in window;
  const contextActions = (owner: HTMLElement): ContextAction[] => {
    const kind = owner.dataset.mmContext;
    if(kind==="game-switch") {
      const choices=<K extends "paper"|"card">(key:K,labels:Record<GameSwitchOptions[K],string>)=>
        (Object.keys(labels) as GameSwitchOptions[K][]).map(value=>({id:key+"-"+value,label:labels[value],
          checked:gameMotion[key]===value,run:()=>changeGameMotion({[key]:value},owner)}));
      return [
        {id:"game-motion",label:"启用切换动画",checked:gameMotion.enabled,run:()=>changeGameMotion({enabled:!gameMotion.enabled},owner)},
        {id:"wallpaper-motion",label:"壁纸切换动效",children:choices("paper",papers)},
        {id:"banner-motion",label:"横幅加载动效",children:choices("card",cards)},
        {id:"banner-timing",label:"调节动画曲线",run:()=>{go("settings");setSettingsSection("motion");}},
        {id:"banner-replay",label:"重播横幅",run:()=>{const shell=owner.closest<HTMLElement>(".shell");if(shell&&gameMotion.enabled&&game)animateCards(shell,game,gameMotion.card,false,gameMotion.timing,true);}},
      ];
    }
    const id = owner.dataset.contextId ?? "";
    const navLogoAction: ContextAction = {id:"sidebar-nav-logo",label:"侧栏图标",children:([
      {mode:"always",label:"始终显示"},
      {mode:"collapsed",label:"仅折叠时显示"},
      {mode:"auto",label:"自适应显示"},
    ] as const).map(({mode,label})=>({id:"sidebar-nav-"+mode,label,checked:sidebarNavLogoMode()===mode,run:()=>setSidebarNavLogoMode(mode)}))};
    if (kind === "sidebar-navigation") return [navLogoAction];
    if (kind === "category-list") return desktopMenu
      ? [{ id: "create", label: "新建分类", run: () => open("new") }, navLogoAction] : [navLogoAction];
    if (kind === "category") return page !== id && collections.includes(id.slice(2))
      ? [{ id: "category", label: "打开分类", run: () => go(id) }, navLogoAction] : [navLogoAction];
    if (kind === "clip") {
      const clip = all.find(v => v.id === Number(id));
      if (!clip) return [];
      const action: Record<RecordingAction, Omit<ContextAction, "id">> = {
        play: {label: "播放录像", run: () => openRecording(clip, owner)},
        repair: {label:"尝试修复录像", run:()=>void run("repairMoov",[clip.id])},
        show: {label: "打开文件位置", run: () => void run("show", [clip.id])},
        star: {label: "收藏录像", run: () => void run("star", [clip.id])},
        unstar: {label: "取消收藏", run: () => void run("unstar", [clip.id])},
        organize: {label: "管理标签与分类", run: () => {
          open("manage");
          setContextManagedId(clip.id);
        }},
      };
      return recordingActions(clip, desktopMenu, batch).map(id => ({id, ...action[id]}));
    }
    if (kind === "match") {
      const first = filtered.find(v => v.id === Number(id));
      if (!first) return [];
      const group = matchGroup(first);
      const clips = filtered.filter(v => matchGroup(v) === group);
      const actions: ContextAction[] = [];
      if (compact) actions.push({
        id: "toggle", label: expandedMatches.has(group) ? "收起录像" : "展开录像",
        run: () => toggleMatch(group, clips),
      });
      const playable = batch ? undefined : clips.find(canPlayRecording);
      if (playable) actions.push({
        id: "play", label: clips.length > 1 ? "播放首条可用录像" : "播放录像",
        run: () => openRecording(playable, owner.matches("button") ? owner : owner.querySelector<HTMLElement>(".matchExpand") ?? owner),
      });
      const v=bannerVisibility(first.game);
      actions.push({id:"map-display",label:"地图显示",children:[
        {id:"map-only",label:"仅地图",map:true,name:false},{id:"map-name",label:"仅地图名称",map:false,name:true},
        {id:"map-both",label:"地图和名称",map:true,name:true},{id:"map-off",label:"关闭",map:false,name:false}].map(({id,label,map,name})=>
          ({id,label,checked:v.map===map&&v.name===name,run:()=>{if(!setBannerVisibility(first.game,{map,name}))setToast("无法保存地图显示设置");}}))},
        {id:"poster-display",label:"海报显示",children:[{id:"poster-both",label:"海报和头像",poster:true},{id:"portrait-only",label:"仅头像",poster:false}]
          .map(({id,label,poster})=>({id,label,checked:v.poster===poster,run:()=>{if(!setBannerVisibility(first.game,{poster}))setToast("无法保存海报显示设置");}}))});
      return actions;
    }
    return [];
  };
  const card = (v: Video, grouped = false) => (
    <Card
      key={v.id + "-" + v.mtime}
      v={v}
      grouped={grouped}
      selected={selected.has(v.id) || current?.id === v.id}
      batch={batch}
      toggle={() =>
        setSelection(
          selected.has(v.id)
            ? selection.filter((i) => i !== v.id)
            : [...selection, v.id],
        )
      }
      open={(trigger) => {
        if (page === "hidden") { void run("restore", [v.id]); return; }
        openRecording(v, trigger);
      }}
      star={() => run(v.star ? "unstar" : "star", [v.id])}
    />
  );

  const filterLabel = (key: keyof Filters, value: string) => {
    switch (key) {
      case "win":
        return value === "true" ? "胜利" : "失败";
      case "favorite":
        return value === "true" ? "已收藏" : "未收藏";
      case "duration":
        return (
          (
            {
              "1": "1 分钟以内",
              "2": "1 至 5 分钟",
              "3": "5 分钟以上",
            } as Record<string, string>
          )[value] ?? value
        );
      case "from":
        return "开始 " + value;
      case "to":
        return "结束 " + value;
      default:
        return value;
    }
  };
  const gameSegments = (
    <div className="seg gameFilterSegments">
      {(["", "lol", "val"] as const).map((g) => (
        <button
          className={game === g ? "chosen" : ""}
          aria-pressed={game === g}
          aria-label={g ? games[g] : undefined}
          title={g ? games[g] : undefined}
          key={g}
          onClick={() => {
            setView(0);
            setGame(g);
            setFilters((f) => ({
              ...f,
              hero: "",
              account: "",
              map: "",
              mode: "",
              tag: "",
              status: "",
            }));
          }}
        >
          {g ? <Glyph game={g} /> : <span className="gameFilterLabel">全部</span>}
        </button>
      ))}
    </div>
  );
  const appearance = useAppearance(theme, palette);
  const playerArtwork = useMemo(() => {
    if (!current) return undefined;
    const items = matchIdentity(current)
      ? scope.filter(v => v.game === current.game && v.account === current.account && matchGroup(v) === matchGroup(current))
      : [current];
    const code = current.game === "lol" ? canonicalChampionCode(current.hero, current.heroEn) : undefined;
    const skin = matchLoLSkin(items, code);
    const equipped = matchLoLSkin([current], code);
    const training = current.game === "val" ? valTrainingDisplay(items) : undefined;
    const details = matchDetails(items);
    const localAgent = current.game === "val" ? valAgentFields(current) : undefined;
    const valAgent = localAgent && (localAgent.hero || localAgent.heroEn
      ? localAgent : {hero: details.hero, heroEn: details.heroEn});
    const artwork = matchArtwork(current.game, training ? undefined : valAgent ? valAgent.hero : current.hero, current.map, training ? undefined : valAgent ? valAgent.heroEn : current.heroEn);
    const centered = current.game === "lol" ? centeredHero(items, code) : undefined;
    const skinPath = centered?.skinId !== undefined
      ? centerPath(centered, artworkEpoch, localOnlyArtwork())
      : undefined;
    const base = centered?.skinId !== undefined ? centeredHero(items, code, true) : centered;
    const basePath = base ? centerPath(base, artworkEpoch, localOnlyArtwork()) : undefined;
    const fallback = current.game === "lol"
      ? basePath || artwork.portrait
      : artwork.splash || artwork.portrait;
    return {
      poster: current.game === "lol" ? skinPath || fallback : fallback,
      fallback,
      finalFallback: artwork.portrait,
      skin: skin?.name,
      draftResult: isValDraftMatch(items) ? matchDetails(items) : undefined,
      rangeResult: isValRangeMatch(items) ? {ms: details.trainingMs} : undefined,
      valAgent,
      equippedId: equipped?.id,
      equippedName: equipped?.name ?? (equipped && skin?.id === equipped.id ? skin.name : undefined),
      training: training ? {...training, portrait:isValRangeMatch(items) ? rangeTargetPortrait : artworkUrl(training.key, artworkEpoch, localOnlyArtwork())} : undefined,
      hero: current.hero,
    };
  }, [current, scope, artworkEpoch]);

  const filterButton = (
    <Button
      ref={filterToggle}
      variant={fcount ? "solid" : "default"}
      className={filtersOpen ? "filterToggle expanded" : "filterToggle"}
      aria-expanded={filtersOpen}
      aria-controls={filtersOpen ? "video-filters" : undefined}
      onClick={() => (filtersOpen ? closeFilters() : setFiltersOpen(true))}
    >
      <SlidersHorizontal />
      筛选{fcount ? " · " + fcount : ""}
    </Button>
  );
  return (
    <div className="shell" data-theme={theme} data-game-motion={gameMotion.enabled?"on":"off"}>
      <AppContextMenu nativeEditing={desktopMenu} resolve={contextActions}
        scope={JSON.stringify([page, game, dialog, search, filters, filtersOpen, batch])} />
      {appearance.image && <div className="mm-wallpaper" aria-hidden="true"
        style={{ backgroundImage: 'url("' + appearance.image + '")' }} />}
      {posterDock&&page==="all"&&<PosterDock game={game || lastLibraryGame.current} close={()=>setPosterDock(false)} />}
      <SidebarRail>
        <div className="flag" aria-hidden="true">
          <Art src={themeArt.backdrop} />
        </div>
        <Logo />
        <div className="navScroll" data-mm-context="sidebar-navigation">
          <h4 className="mm-sidebar-library-heading">
            <span>录像库</span>
            <SidebarCollapseToggle />
          </h4>
          <div className="libraryNav">{nav("all")}</div>
          {["star", "dup", "bad", "offline", "hidden"].map(nav)}
          <h4 className="mm-sidebar-categories" data-mm-context="category-list">
            <span>我的分类</span>
            <button type="button" title="创建分类" aria-label="创建分类" onClick={() => open("new")}>
              <Plus />
            </button>
          </h4>
          {collections.length ? (
            collections.map((c) => nav("c:" + c))
          ) : (
            <button className="nav" type="button" data-mm-context="sidebar-navigation" title="创建分类" aria-label="创建分类" onClick={() => open("new")}>
              <FolderPlus />
              <span className="flex-1 truncate text-left">创建分类</span>
            </button>
          )}
        </div>
        <div className="asideFoot">
          {nav("settings")}
          <RecordingUsage lol={lolBytes}
            val={total - lolBytes} active={page === "storage"} onOpen={() => go("storage")} />
        </div>
      </SidebarRail>
      <div className="workspace">
        <header data-tauri-drag-region="deep">
          <div className="gameTabs" role="group" aria-label="切换游戏">
            {(["lol", "val"] as const).map((g) => (
              <button
                key={g}
                aria-pressed={page === "all" && g === game}
                aria-label={games[g]}
                aria-keyshortcuts="Alt+ArrowDown"
                data-game-tab={g}
                data-mm-context="game-switch"
                onPointerEnter={(event) => {aimTopGameSpotlight(event.currentTarget, event.clientX, event.clientY, event.pointerType);if(event.pointerType==="mouse")warmGame(g);}}
                onPointerDown={(event) => showTopGamePressCircle(event.currentTarget, event.nativeEvent)}
                onPointerMove={(event) => aimTopGameSpotlight(event.currentTarget, event.clientX, event.clientY, event.pointerType)}
                onPointerLeave={(event) => {releaseTopGameSpotlight(event.currentTarget);cancelGameWarm();}}
                onPointerCancel={(event) => releaseTopGameSpotlight(event.currentTarget)}
                onClick={(event) => {
                  cancelGameWarm();
                  aimTopGameBottomReveal(event.currentTarget, event.detail > 0 ? event.clientX : undefined);
                  beginTopGameFade(event.currentTarget, themeFollowsGame ? g : undefined, () => go("all", g),gameMotion);
                }}
              >
                <span className="mm-top-game-spotlight-crop" aria-hidden="true"><span className="mm-top-game-spotlight" /></span>
                <TopTabIcon game={g} />
                <span className="mm-top-game-label">{games[g]}</span>
              </button>
            ))}
          </div>
          <div className="band" aria-hidden="true">
            <Art src={themeArt.portrait} />
          </div>
          <SyncControl attempt={attempt} lastGood={lastGood} busy={busy} desktop={!webPreview} run={()=>void run("scan")} />
          <WindowControls />
        </header>
        <div className="stage">
          <main ref={scroll} onScroll={updateMatchSpotlight}>
            <div
              className={
                "pageTitle" + (page === "all" ? " unifiedLibraryToolbar" : "")
              }
              data-game={page === "all" && game ? game : undefined}
            >
              {page === "all" && game ? (
                <LibraryAccountHeading key={game} entries={accountEntries}
                  selected={filters.account} onSelect={(key) => field("account", key)} />
              ) : <h1>{heading}</h1>}
              {!["storage", "settings"].includes(page) && (
                <>
                  {page === "all" ? (
                    <span className="libraryCounts">
                      {locale(filteredMatchCount)}{" "}
                      局 · {locale(filtered.length)} 条
                    </span>
                  ) : (
                    <span className="counter">{locale(filtered.length)}</span>
                  )}
                  <div className="flex-1" />
                  {page.startsWith("c:") && (
                    <Button
                      variant="quiet"
                      onClick={() => open("removeCollection")}
                    >
                      <Trash2 />
                      移除分类
                    </Button>
                  )}
                  {page === "dup" && <>
                    <Button disabled={!!busy} onClick={() => run("duplicates")}><Copy />检查重复</Button>
                    {!webPreview && <Button disabled={!!busy} onClick={()=>run("duplicatePlan")}><Trash2 />自动删除重复录像</Button>}
                  </>}
                  <Button
                    className="batchToggle"
                    aria-pressed={batch}
                    variant={batch ? "solid" : "default"}
                    onClick={() => {
                      setView(0);
                      batch ? clearBatch() : setBatch(true);
                    }}
                  >
                    <SquareCheckBig />
                    {batch ? "完成选择" : "批量管理"}
                  </Button>
                  {page === "all" && filterButton}
                </>
              )}
            </div>
            {page === "settings" ? (
              <div className="settingsLayout">
                <nav className="settingsNavigation" aria-label="设置分类">
                  {settingsSections.map(({ id, label, detail, icon: Icon }) => (
                    <button key={id} type="button"
                      aria-current={settingsSection === id ? "page" : undefined}
                      aria-controls="settings-section"
                      onClick={() => {
                        if (settingsSection === id) return;
                        setSettingsSection(id);
                        scroll.current?.scrollTo({ top: 0 });
                      }}
                    >
                      <Icon aria-hidden="true" />
                      <span><b>{label}</b><small>{detail}</small></span>
                    </button>
                  ))}
                </nav>
                <div id="settings-section" className="panelList settingsContent" role="region"
                  aria-label={settingsSections.find((section) => section.id === settingsSection)?.label}>
                  {settingsSection === "sources" && <>
                <section aria-labelledby="recording-sources">
                  <div className="sourceHead">
                    <h2
                      id="recording-sources"
                      ref={sourcesHeading}
                      tabIndex={-1}
                    >
                      录像目录
                    </h2>
                    <Button
                      variant="solid"
                      disabled={!!busy}
                      onClick={() => open("add")}
                    >
                      <FolderPlus />
                      添加目录
                    </Button>
                  </div>
                  <p>
                    从官方录像库和已知录像目录自动发现，也可以添加历史目录。仅记录路径，不复制原片。
                  </p>
                  {lib.sources.map((s) => (
                    <div className="settingRow" key={s.path}>
                      <Glyph game={s.game} />
                      <span className="truncate flex-1" title={s.path}>
                        {s.path}
                      </span>
                      <small>
                        {s.online ? (s.manual ? "手动" : "自动") : "离线"}
                      </small>
                      {s.manual && (
                        <Button
                          variant="quiet"
                          onClick={() => run("removeSource", [], s.path)}
                        >
                          停止扫描
                        </Button>
                      )}
                    </div>
                  ))}
                </section>
                <section>
                  <h2>扫描状态</h2>
                  <p>
                    {report
                      ? "已发现 " +
                        report.total +
                        " 个文件 · 官方关联 " +
                        report.linked +
                        " · 待稳定 " +
                        report.pending +
                        " · 无法访问 " +
                        report.unreadable +
                        " · 离线目录 " +
                        report.offline_sources
                      : "正在加载"}
                  </p>
                  {report?.warnings.map((s, i) => (
                    <p key={i}>{s}</p>
                  ))}
                </section>
                    <ArtworkSources />
                    <section className="settingsStorageLink">
                      <div><h2>副本归档</h2><p>归档目录、重复检查和原片迁移统一在「存储空间」管理。</p></div>
                      <Button onClick={() => go("storage")}>前往存储空间 <ChevronRight aria-hidden="true" /></Button>
                    </section>
                  </>}
                  {settingsSection === "startup" && (
                    <section>
                      <h2>启动设置</h2>
                      <p>下次打开软件时生效。</p>
                      <div className="settingRow">
                        <span id="startup-game-label" className="flex-1">默认游戏</span>
                        <div className="flex gap-2" aria-labelledby="startup-game-label" role="group">
                          {(["lol", "val"] as const).map(g => (
                            <Button key={g} aria-pressed={startupGame === g} onClick={() => {
                              setStartupGame(g);
                              savePreference(startupGameKey, g);
                            }}>{games[g]}</Button>
                          ))}
                        </div>
                      </div>
                      <label className="settingRow">
                        <span className="flex-1">启动时自动展开首场对局</span>
                        <input type="checkbox" checked={startupExpand} onChange={event => {
                          const checked = event.currentTarget.checked;
                          setStartupExpand(checked);
                          savePreference(startupExpandKey, String(checked));
                        }} />
                      </label>
                    </section>
                  )}
                  {settingsSection === "motion" && <BannerTimingEditor timing={gameMotion.timing} enabled={gameMotion.enabled}
                    onChange={timing=>changeGameMotion({timing})}
                    onReplay={()=>{const target=game||lastLibraryGame.current;flushSync(()=>go("all",target));const shell=document.querySelector<HTMLElement>(".shell");if(shell)animateCards(shell,target,gameMotion.card,false,gameMotion.timing,true);}} />}
                  {settingsSection === "recording" && <RecordingSettings records={records} />}
                  {settingsSection === "appearance" && <>
                <AppearancePanel game={palette} appearance={appearance}
                  chooseGame={choosePalette}
                  themeBinding={{ followsGame: themeFollowsGame, activeTheme: theme, setFollow: setThemeBinding, chooseTheme: chooseManualTheme }}
                  goToLibrary={() => go("all")}
                  openPosterWorkspace={() => {go("all",palette);setPosterDock(true)}} />
                    <TabIconSettings />
                  </>}
                  {settingsSection === "artwork" && <>
                <section>
                  <h2>游戏素材</h2>
                  <p>优先使用本地缓存，缺少的头像、原画和地图按照「录像目录 → 素材来源」中的顺序联网获取。</p>
                  <label className="settingRow">
                    <span className="flex-1">仅使用本地素材和缓存</span>
                    <input type="checkbox" checked={localOnlyArtwork()}
                      onChange={(event) => setLocalOnlyArtwork(event.currentTarget.checked)} />
                  </label>
                </section>
                  </>}
                  {settingsSection === "map-pictures" &&
                    <LolMapPictureSettings pictures={lolMapPictures} onChange={selectLolMapPicture} />}
                  {settingsSection === "components" && <RepairEnginePanel desktop={!webPreview} busy={!!busy} revision={repairRevision} run={()=>void run("repairEngineRemove")} configure={()=>void run("repairEngineConfigure")} />}
                  {settingsSection === "updates" && <>
                    <UpdatePanel updates={updates} />
                <footer>
                  MyMoment {DISPLAY_BUILD_VERSION}　·　Your games. Your moments. One place.
                </footer>
                  </>}
                </div>
              </div>
            ) : page === "storage" ? (
              <div className="panelList">
                <section>
                  <p>录像总占用 · {locale(visible.length)} 个本地文件</p>
                  <div className="big">{size(total)}</div>
                  {(["lol", "val"] as const).map((g) => {
                    const a = visible.filter((v) => v.game === g);
                    return (
                      <div key={g} className="settingRow">
                        <Glyph game={g} />
                        <b>{games[g]}</b>
                        <span className="flex-1">{a.length} 个文件</span>
                        <b>{size(summary(a))}</b>
                        <Button
                          variant="icon"
                          onClick={() => go("all", g)}
                        >
                          <ChevronRight />
                        </Button>
                      </div>
                    );
                  })}
                  <p>
                    包含异常文件，已隐藏和离线录像除外。容量按 1024 进制计算。
                  </p>
                </section>
                <section>
                  <h2>重复录像</h2>
                  <p>
                    先按文件大小和分段摘要筛选，再用完整 SHA-256
                    一一核对。检查不会删除任何副本；可在重复录像页审核自动清理计划。
                  </p>
                  <div className="settingRow">
                    <div className="flex-1">
                      {Array.from(counts.values()).filter((n) => n > 1).length}{" "}
                      组 · {pages.dup.length} 个重复文件
                    </div>
                    <Button onClick={() => go("dup")}>查看</Button>
                    <Button
                      variant="solid"
                      disabled={!!busy}
                      onClick={() => run("duplicates")}
                    >
                      开始检查
                    </Button>
                  </div>
                </section>
                <section>
                  <h2>副本归档</h2>
                  <p>
                    {lib.prefs.archive ||
                      "选择归档目录后，可在批量管理中将录像复制到其他磁盘。"}
                  </p>
                  <Button onClick={() => run("archiveDir")}>
                    <Archive />
                    设置归档目录
                  </Button>
                </section>
                <section>
                  <h2>原片迁移</h2>
                  <p>
                    打开一条录像，选择「管理 → 迁移整个录像目录」。仅支持本地
                    NTFS 上只含 MP4 和 JPEG 的独立对局或 record
                    目录。须退出游戏、录制组件和 WeGame。
                  </p>
                  <p>
                    迁移会在原位置保留目录联接。访问、删除或写入原路径时，操作会作用于目标盘。回迁前请保持目标盘在线。
                  </p>
                  {!lib.moves.length && (
                    <small className="muted">暂无迁移记录</small>
                  )}
                  {lib.moves.map((move) => (
                    <div className="settingRow" key={move.id}>
                      <Glyph game={move.game} />
                      <div className="flex-1 min-w-0">
                        <b>
                          {move.phase !== "active"
                            ? "等待恢复"
                            : move.online
                              ? "联接正常"
                              : "目标不可用"}
                        </b>
                        <p className="break-all">
                          原路径　{move.src}
                          <br />
                          目标　　{move.dst}
                        </p>
                      </div>
                      <Button
                        disabled={!!busy}
                        onClick={() => run("undoMove", [move.id])}
                      >
                        <Undo2 />
                        {move.phase === "active" ? "撤销迁移" : "恢复路径"}
                      </Button>
                    </div>
                  ))}
                </section>
              </div>
            ) : (
              <>
                {page !== "all" && (
                  <div className="toolbar">
                    {gameSegments}
                    <div className="flex-1" />
                    {filterButton}
                  </div>
                )}
                {activeFilters.length > 0 && (
                  <div
                    className="activeVideoFilters"
                    role="group"
                    aria-label="当前筛选"
                  >
                    <span>当前筛选</span>
                    {activeFilters.map(([key, value]) => {
                      const label = filterLabel(key, value);
                      return (
                        <button
                          key={key}
                          type="button"
                          title={label}
                          aria-label={"移除筛选：" + label}
                          onClick={() => field(key, "")}
                        >
                          <span>{label}</span>
                          <X aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="recordingLayout">
                  {filterDisclosure.present && (
                    <section
                      id="video-filters"
                      className="videoFilters"
                      ref={filterPane}
                      tabIndex={filtersOpen ? -1 : undefined}
                      data-disclosure-motion={filtersOpen ? "open" : "leaving"}
                      aria-hidden={!filtersOpen || undefined}
                      aria-labelledby="video-filter-title"
                      onPointerDownCapture={filterDisclosure.shield}
                      onClickCapture={filterDisclosure.shield}
                      onKeyDown={(e) => {
                        if (filtersOpen && !e.defaultPrevented && e.key === "Escape") {
                          e.preventDefault();
                          closeFilters();
                        }
                      }}
                    >
                      <div className="videoFilterHead" inert={!filtersOpen}>
                        <div className="videoFilterHeading">
                          <SlidersHorizontal aria-hidden="true" />
                          <h2 id="video-filter-title">筛选录像</h2>
                        </div>
                        <Button
                          variant="icon"
                          type="button"
                          aria-label="关闭筛选"
                          title="关闭筛选"
                          onClick={closeFilters}
                        >
                          <X aria-hidden="true" />
                        </Button>
                        <p className="videoFilterScope" title={scopeLabel}>
                          <span>范围</span> {scopeLabel}
                        </p>
                      </div>
                      <div className="videoFilterScroll" inert={!filtersOpen}>
                        <div className="search libraryFilterSearch">
                          <Search />
                          <input
                            ref={searchBox}
                            value={search}
                            aria-label="搜索录像"
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="搜索英雄、地图、模式或标签…"
                          />
                          {search ? (
                            <button type="button" aria-label="清空关键词" title="清空" onClick={() => { setSearch(""); searchBox.current?.focus(); }}>
                              <X />
                            </button>
                          ) : (
                            <kbd>Ctrl K</kbd>
                          )}
                        </div>
                        <p className="facetCaption">
                          数字为当前范围内的录像数。
                        </p>
                        {facetKeys.map((key) => (
                          <FacetChips
                            key={key}
                            kind={key}
                            label={
                              key === "hero"
                                ? game === "lol"
                                  ? "英雄"
                                  : game === "val"
                                    ? "特工"
                                    : "英雄 / 特工"
                                : key === "map"
                                  ? "地图"
                                  : "模式"
                            }
                            scope={scope}
                            selected={filters[key]}
                            change={(value) => field(key, value)}
                          />
                        ))}
                        <fieldset className="videoFacet moreFilters">
                          <legend>其他条件</legend>
                          <div className="filters videoFilterFields">
                            {page !== "all" &&
                              options(
                                "account",
                                "游戏账号",
                                accountEntries.map(
                                  (a) => [a.key, a.label] as [string, string],
                                ),
                              )}
                            {options(
                              "status",
                              "关联状态",
                              unique(scope.map(status)),
                            )}
                            {options("win", "对局结果", [
                              ["true", "胜利"],
                              ["false", "失败"],
                            ])}
                            <label>
                              开始日期
                              <input
                                type="date"
                                value={filters.from}
                                onChange={(e) => field("from", e.target.value)}
                              />
                            </label>
                            <label>
                              结束日期
                              <input
                                type="date"
                                value={filters.to}
                                onChange={(e) => field("to", e.target.value)}
                              />
                            </label>
                            {options("duration", "视频时长", [
                              ["1", "1 分钟以内"],
                              ["2", "1 至 5 分钟"],
                              ["3", "5 分钟以上"],
                            ])}
                            {options("favorite", "收藏状态", [
                              ["true", "已收藏"],
                              ["false", "未收藏"],
                            ])}
                            {options(
                              "tag",
                              "自定义标签",
                              unique(scope.flatMap((v) => v.tags)),
                            )}
                          </div>
                        </fieldset>
                      </div>
                      <div className="videoFilterFoot" inert={!filtersOpen}>
                        <span role="status">
                          显示 {locale(filtered.length)} /{" "}
                          {locale(scope.length)} 条
                        </span>
                        <Button
                          variant="quiet"
                          type="button"
                          disabled={!fcount}
                          onClick={resetFilters}
                        >
                          清除条件
                        </Button>
                      </div>
                    </section>
                  )}
                  <div className="recordingResults">
                    {page === "hidden" && (
                      <p className="hint">
                        仅隐藏了索引，原文件仍在磁盘上。点击卡片恢复。
                      </p>
                    )}
                    {page === "bad" && (
                      <div className="hint">
                        <p>这些文件可能尚未录制完成或缺少媒体索引。缺少 moov 的 MP4 可尝试修复；原文件不会被覆盖或删除。</p>
                        {!webPreview && <Button variant="solid" disabled={!!busy || !scope.some(canRepairRecording)}
                          onClick={()=>void run("repairMoovBatch",repairableRecordingIds(scope))}>批量修复</Button>}
                        {repairProgress&&<RepairProgressPanel progress={repairProgress} cancel={()=>void call("repairCancel").catch(e=>setToast(String(e)))}/>}
                      </div>
                    )}
                    {page === "offline" && (
                      <p className="hint">
                        录像目录未挂载或文件已移动。重新连接磁盘后刷新即可复查。
                      </p>
                    )}
                    {batch && (
                      <div className="bulk">
                        <Button
                          variant="quiet"
                          disabled={!batchClips.length}
                          onClick={() =>
                            setSelection(
                              selection.length === batchClips.length
                                ? []
                                : batchClips.map((v) => v.id),
                            )
                          }
                        >
                          <Check />
                          已选 {selection.length} /{" "}
                          {batchClips.length ? "全选" : "展开对局后选择"}
                        </Button>
                        <div className="flex-1" />
                        {page === "hidden" ? (
                          <Button onClick={() => run("restore", ids)}>
                            <Undo2 />
                            恢复
                          </Button>
                        ) : page === "offline" ? (
                          <>
                            <Button disabled={!ids.length||!!busy} onClick={()=>run("star",ids)}><Heart />收藏</Button>
                            <Button disabled={!ids.length||!!busy} onClick={()=>open("manage")}><Tags />管理</Button>
                            <Button disabled={!ids.length||!!busy} title="仅隐藏索引，可从已隐藏恢复，不删除原始文件" onClick={()=>open("hide")}><EyeOff />移除离线记录</Button>
                          </>
                        ) : (
                          <>
                            <Button
                              disabled={!ids.length}
                              onClick={() => run("star", ids)}
                            >
                              <Heart />
                              收藏
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => open("manage")}
                            >
                              <Tags />
                              管理
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => run("export", ids)}
                            >
                              <ArrowDownToLine />
                              导出
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => open("archive")}
                            >
                              <Archive />
                              归档
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => open("hide")}
                            >
                              <EyeOff />
                              隐藏
                            </Button>
                            {selectedForRecycle && (
                              <Button
                                disabled={!!busy}
                                title="移到 Windows 回收站"
                                onClick={() => run("trash", selection)}
                              >
                                <Trash2 />
                                删除录像
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                    {filtered.length === 0 ? (
                      <div className="zero">
                        {busy ? (
                          <LoaderCircle className="spin" />
                        ) : (
                          <Clapperboard />
                        )}
                        <h2>
                          {busy ||
                            (page === "dup"
                              ? "尚无重复检查结果"
                              : "没有符合条件的录像")}
                        </h2>
                        {!busy &&
                          (fcount || search ? (
                            <Button onClick={clear}>清除筛选</Button>
                          ) : page === "dup" ? (
                            <Button
                              variant="solid"
                              onClick={() => run("duplicates")}
                            >
                              检查重复文件
                            </Button>
                          ) : page === "all" ? (
                            <Button onClick={openSources}>
                              前往录像目录设置
                            </Button>
                          ) : null)}
                      </div>
                    ) : duplicatePage ? (
                      duplicatePage.groups.map(({ key, items }, i) => (
                        <div className="grouped" key={key}>
                          <h2>
                            {"重复组 " + (i + 1) + " · " + size(items[0].size)}
                            <small>{items.length} 条</small>
                          </h2>
                          <div className="cards">
                            {items.map((v) => card(v))}
                          </div>
                        </div>
                      ))
                    ) : (
                      visibleGrouped.map(({ key, items }) => (
                        <AccountSection
                          key={
                            page +
                            ":" +
                            key +
                            (compact ? ":compact" : ":regular")
                          }
                          videos={items}
                          hideHeading={page === "all" && !!filters.account}
                          restoreTop={pendingLibraryRestore.current?.top}
                          lolMapPictures={lolMapPictures}
                          compact={compact}
                          expandedMatches={expandedMatches}
                          toggleMatch={toggleMatch}
                          card={card}
                        />
                      ))
                    )}
                    {(duplicatePage
                      ? filtered.length > duplicateClips
                      : moreGroups > 0) && (
                      <div ref={sentinel} className="sentinel" />
                    )}
                  </div>
                </div>
              </>
            )}
          </main>
        </div>
      </div>
      {current && (
        <FloatingPlayerWindow dossier={appearance.layout.playerLayout === "dossier"} clip={current.id} maskStyle={appearance.maskStyleFor(current.game)} artwork={playerArtwork} caption={current.kind || "对局片段"}
          close={closePlayer} blocked={!!dialog || filtersOpen} concealed={filtersOpen}>
          {(poster) => <Player dossier={appearance.layout.playerLayout === "dossier"} poster={poster} training={playerArtwork?.training} draftResult={playerArtwork?.draftResult} rangeResult={playerArtwork?.rangeResult} valAgent={playerArtwork?.valAgent} skinId={playerArtwork?.equippedId} skinName={playerArtwork?.equippedName} key={current.id + "-" + current.mtime} v={current}
            blocked={!!dialog || filtersOpen} close={closePlayer} manage={() => open("manage")}
            recycle={!busy && canRecycle(current) ? () => recycle(current) : undefined}
            repair={!webPreview&&canRepairRecording(current)?()=>void run("repairMoov",[current.id]):undefined}
            repairBusy={!!busy} repairLabel={repairProgress?repairProgressLabel(repairProgress):undefined}
            cancelRepair={repairProgress?()=>void call("repairCancel").catch(e=>setToast(String(e))):undefined}
            run={run} />}
        </FloatingPlayerWindow>
      )}
      {duplicatePlan && <Modal name="审核重复录像清理计划" taskDialog="cleanup-plan" close={()=>{if(!busy){setDuplicatePlan(undefined);void call("duplicateCancel").catch(()=>{});}}}>
        <DuplicatePlanView plan={duplicatePlan}/>
        <div className="actions">
          <Button disabled={!!busy} onClick={()=>{setDuplicatePlan(undefined);void call("duplicateCancel").catch(()=>{});}}>取消</Button>
          <Button variant="danger" disabled={!!busy||duplicatePlan.files===0} onClick={()=>void run("duplicateExecute")}>确认移到回收站 ({duplicatePlan.files})</Button>
        </div>
      </Modal>}
      {cleanupResult && <Modal name="录像清理结果" taskDialog="cleanup-results" close={()=>setCleanupResult(undefined)}>
        <CleanupResults items={cleanupResult}/>
        <div className="actions"><Button onClick={()=>setCleanupResult(undefined)}>完成</Button></div>
      </Modal>}
      {repairReport && <Modal name="录像修复结果" close={()=>{if(!busy)setRepairReport(undefined)}} taskDialog="repair-results">
        <RepairResults report={repairReport} selected={repairSelection} busy={!!busy}
          toggle={id=>setRepairSelection(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;})}
          preview={id=>{
            const selected=repairResultSelection(repairReport.items,new Set([id]));
            if(selected.length)void call("repairPreview",[id],JSON.stringify(selected)).catch(e=>setToast(String(e)));
          }}/>
        <p className="mm-task-note-section">默认另存新文件并保留原件。结构与多处视频帧抽样检查不代表整段已完整恢复；请先预览，再考虑收录或经备份确认后替换。</p>
        <div className="actions">
          <Button disabled={!!busy||!repairReport.items.some(canUseRepairResult)} onClick={()=>{
            const first=repairReport.items.find(canUseRepairResult);
            if(first)void call("repairOutputDir",[first.id],JSON.stringify(repairResultSelection(repairReport.items,new Set([first.id])))).catch(e=>setToast(String(e)));
          }}>打开输出目录</Button>
          <Button disabled={!!busy||!repairResultSelection(repairReport.items,repairSelection).length} onClick={()=>{
            const selected=repairResultSelection(repairReport.items,repairSelection);
            if(selected.length)void run("repairImport",selected.map(item=>item.id),JSON.stringify(selected));
          }}>加入录像库</Button>
          <Button variant="danger" disabled={!!busy||!repairResultSelection(repairReport.items,repairSelection).length} onClick={()=>{
            const selected=repairResultSelection(repairReport.items,repairSelection);
            if(selected.length)void run("repairReplace",selected.map(item=>item.id),JSON.stringify(selected));
          }}>替换原文件 ({repairResultSelection(repairReport.items,repairSelection).length})</Button>
          <Button disabled={!!busy} onClick={()=>setRepairReport(undefined)}>完成</Button>
        </div>
      </Modal>}
      {page === "settings" && dialog === "add" && (
        <Modal name="添加录像目录" close={() => open("")}>
          <p>
            选择游戏后指定本地目录。将收录其中的 MP4、WebM
            文件，跳过回放和录制临时文件。
          </p>
          {(["lol", "val"] as const).map((g) => (
            <button
              className="pick"
              key={g}
              onClick={() => {
                open("");
                run("source", [], g);
              }}
            >
              <Glyph game={g} />
              {games[g]}
              <div className="flex-1" />
              <FolderOpen />
            </button>
          ))}
        </Modal>
      )}
      {dialog === "new" && (
        <Modal name="新建分类" close={() => open("")}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (val.trim()) {
                run("createCollection", [], val);
                open("");
              }
            }}
          >
            <div className="manage">
              <input
                autoFocus
                placeholder="名称，例如 排位集锦"
                maxLength={60}
                value={val}
                onChange={(e) => setVal(e.target.value)}
              />
            </div>
            <p>创建后，在录像的“管理”菜单中为单条或多条录像指定分类。</p>
            <div className="actions">
              <Button type="submit" variant="solid" disabled={!val.trim()}>
                创建分类
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "removeCollection" && (
        <Modal name="移除分类" close={() => open("")}>
          <p>移除“{heading}”分类。录像和索引全部保留。</p>
          <div className="actions">
            <Button onClick={() => open("")}>取消</Button>
            <Button
              variant="solid"
              onClick={() => {
                run("removeCollection", [], heading);
                go("all");
              }}
            >
              移除分类
            </Button>
          </div>
        </Modal>
      )}
      {dialog === "manage" && (!contextualManage || managedClip) && (
        <Modal name={contextualManage ? "管理标签与分类" : "管理 " + manageIds.length + " 条录像"} close={() => open("")}>
          <div className="manage">
            {managedClip && (
              <p>
                当前分类　{managedClip.collection || "未分类"}　·　
                {account(managedClip)}
              </p>
            )}
            {managedClip && managedClip.tags.length > 0 && (
              <div className="flex gap-1 flex-wrap">
                {managedClip.tags.map((t) => (
                  <Button key={t} onClick={() => run("untag", manageIds, t)}>
                    {t}
                    <X />
                  </Button>
                ))}
              </div>
            )}
            <input
              autoFocus
              maxLength={60}
              placeholder={contextualManage ? "输入标签或分类名称" : "输入标签、分类名称或账号别名"}
              list="saved"
              value={val}
              onChange={(e) => setVal(e.target.value)}
            />
            <datalist id="saved">
              {unique([...collections, ...all.flatMap((v) => v.tags)]).map(
                (t) => (
                  <option key={t}>{t}</option>
                ),
              )}
            </datalist>
            <div className="flex gap-2 flex-wrap">
              <Button
                disabled={!val.trim()}
                onClick={() => {
                  run("tag", manageIds, val);
                  open("");
                }}
              >
                <Tags />
                添加标签
              </Button>
              <Button
                onClick={() => {
                  run("collection", manageIds, val);
                  open("");
                }}
              >
                <Folder />
                {val.trim() ? "设为分类" : "移出分类"}
              </Button>
              {!contextualManage && current?.account && (
                <Button
                  onClick={() => {
                    run("alias", ids, val);
                    open("");
                  }}
                >
                  {val.trim() ? "设为账号别名" : "清除别名"}
                </Button>
              )}
            </div>
            {!contextualManage && <>
            <hr />
            <Button
              onClick={() => {
                run("unstar", ids);
                open("");
              }}
            >
              <Heart />
              取消收藏
            </Button>
            <Button onClick={() => open("archive")}>
              <Archive />
              复制归档
            </Button>
            {current?.online &&
              !current.issue &&
              (lib.moves.some((m) =>
                current.path
                  .toLowerCase()
                  .startsWith(m.dst.toLowerCase() + "\\"),
              ) ? (
                <Button
                  onClick={() => {
                    setView(0);
                    go("storage");
                  }}
                >
                  <Undo2 />
                  在存储管理中撤销迁移
                </Button>
              ) : (
                <Button
                  disabled={!!busy}
                  onClick={() => {
                    open("");
                    setView(0);
                    run("relocate", ids);
                  }}
                >
                  <HardDrive />
                  迁移整个录像目录…
                </Button>
              ))}
            <Button onClick={() => open("hide")}>
              <EyeOff />
              仅移除索引
            </Button>
            {current && canRecycle(current) && (
              <Button
                disabled={!!busy}
                onClick={() => recycle(current)}
                title="移到 Windows 回收站"
              >
                <Trash2 />
                删除录像
              </Button>
            )}
            </>}
          </div>
        </Modal>
      )}
      {["hide", "archive"].includes(dialog) && (
        <Modal
          name={dialog === "archive" ? "复制归档" : page === "offline" ? "隐藏离线录像？" : "仅移除录像索引？"}
          close={() => open("")}
        >
          <p>
            {dialog === "hide"
              ? "将隐藏 " +
                ids.length +
                " 条索引，原始视频完整保留。重新扫描不会自动收录，可从“已隐藏”恢复。"
              : lib.prefs.archive
                ? "复制 " +
                  ids.length +
                  " 个文件到 " +
                  lib.prefs.archive +
                  "，原件保留。"
                : "请先选择副本归档目录，之后重新发起归档。"}
          </p>
          <div className="actions">
            <Button onClick={() => open("")}>取消</Button>
            <Button
              variant="solid"
              onClick={() => {
                run(
                  dialog === "archive" && !lib.prefs.archive
                    ? "archiveDir"
                    : dialog,
                  ids,
                );
                open("");
              }}
            >
              {dialog === "hide"
                ? "仅移除索引"
                : lib.prefs.archive
                  ? "开始归档"
                  : "选择目录"}
            </Button>
          </div>
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status" onClick={() => setToast("")}>
          {toast}
          <X />
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
