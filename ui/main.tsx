import { createRoot } from "react-dom/client";
import { RecordingUsage } from "./recording-usage";
import { SidebarRail, SidebarCollapseToggle } from "./sidebar-rail";
import { FloatingPlayerWindow } from "./floating-player";
import { TabIconSettings, TopTabIcon } from "./tab-icons";
import { aimTopGameBottomReveal, aimTopGameSpotlight, beginTopGameFade, releaseTopGameSpotlight, showTopGamePressCircle } from "./top-game-fade";
import { Fragment, startTransition, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { RecordingSettings } from "./recording-settings";
import { UpdatePanel } from "./update-panel";
import "./style.css";
import "./crimson.css";
import "./appearance.css";
import "./poster.css";
import "./lol-client-banner.css";
import "./match-result-badge.css";
import "./clean-surfaces.css";
import "./disclosure-motion.css";
import "./square-corners.css";
import { useDisclosurePresence, useTriggerDisclosureMotion } from "./disclosure-motion";
import {PosterDock,usePosterLayout} from "./poster-desktop";
import { applyPosterRightEdge } from "./poster-right-edge";
import {centeredHero,centerPath,isFixtureMatch,matchLoLSkin} from "./centered-hero";
import { matchMapView } from "./match-map";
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
    <div className="windowControls" role="group" aria-label="���ڿ���" data-tauri-drag-region="false">
      <button type="button" aria-label="��С��" title="��С��" onClick={() => void controlWindow("minimize")}><Minus aria-hidden="true" /></button>
      <button type="button" aria-label="��󻯻�ԭ" title="��󻯻�ԭ" onClick={() => void controlWindow("toggleMaximize")}><Square aria-hidden="true" /></button>
      <button type="button" aria-label="�ر�" title="�ر�" onClick={() => void controlWindow("close")}><X aria-hidden="true" /></button>
    </div>
  );
}
const sections: Record<string, [string, LucideIcon]> = {
  all: ["ȫ��¼��", LayoutGrid],
  star: ["�ҵ��ղ�", Heart],
  dup: ["�ظ�¼��", Copy],
  bad: ["�쳣�ļ�", TriangleAlert],
  offline: ["����¼��", HardDrive],
  hidden: ["������", EyeOff],
  storage: ["�洢����", Database],
  settings: ["����", Settings],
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
  kind: "���ʼ���", path: "", size: 1280 * 1024 * 1024, mtime: Date.now(),
  duration: 92_000, w: 1920, h: 1080, issue: "", online: true, hidden: false,
  star: false, collection: "", hash: "preview-" + video.id, linked: true, award: "",
  tags: [], alias: "", mode: "��λģʽ", map: "�ٻ�ʦϿ��", won: true,
  kills: 12, deaths: 4, assists: 8, ...video,
});
const previewLibrary: Library = {
  collections: [], sources: [], prefs: {}, moves: [],
  items: [
    previewVideo({
      id: 1, game: "lol", account: "preview-lol", match: "preview-match-1",
      hero: "ɪ��", heroEn: "Sett", skinId: 875038,
      skinBanner: "/game-art/lol/preview-sett-spirit-blossom.jpg",
      skinName: "������� ɪ��",
    }),
    previewVideo({
      id: 5, game: "lol", account: "preview-lol", match: "preview-match-5",
      hero: "ʱ���ػ���", heroEn: "Zilean", map: "", mode: "����˹���Ҷ�",
      previewSplash: "/game-art/lol/preview-zilean.jpg",
    }),
    previewVideo({
      id: 2, game: "val", account: "preview-val", match: "preview-match-2",
      hero: "Miks", map: "Ascent", mode: "����ģʽ", won: false,
    }),
    previewVideo({
      id: 3, game: "val", account: "preview-val", match: "preview-match-3",
      hero: "Waylay", map: "Bind", mode: "����ģʽ",
    }),
    previewVideo({
      id: 4, game: "val", account: "preview-val", match: "preview-match-4",
      hero: "Veto", map: "Haven", mode: "����ģʽ",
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
}: {
  items: Video[];
  card: (v: Video, grouped?: boolean) => React.ReactNode;
  compact: boolean;
  expanded: boolean;
  toggle: () => void;
}) {
  const clipListId = useId();
  const [failedCentered,setFailedCentered]=useState<Set<string>>(()=>new Set());
  const [failedArtwork,setFailedArtwork]=useState<Set<string>>(()=>new Set());
  const artworkEpoch = useArtworkEpoch();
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
      const key = item.kind || "����";
      kinds.set(key, (kinds.get(key) ?? 0) + 1);
    }
  }
  const kindSummary = [...kinds]
    .map(([kind, count]) => kind + " " + count)
    .join(" �� ");
  const identity = matchIdentity(items[0]);
  const details = identity ? matchDetails(items) : undefined;
  const time = details?.time === undefined ? undefined : new Date(details.time);
  const game = items[0].game;
  const { backdrop, splash:fullArt, splashFallback, portrait } = matchBannerArtwork(
    game,
    details?.hero,
    details?.map,
    details?.heroEn,
  );
  const code=game==='lol' ? canonicalChampionCode(details?.hero,details?.heroEn) : undefined;
  const previewSplash = typeof window !== "undefined" && "__mymomentPreview" in window
    ? items[0].previewSplash
    : undefined;
  let centered=centeredHero(items,code);
  const centerSrc = (value: Parameters<typeof centerPath>[0]) => centerPath(value, artworkEpoch, localOnlyArtwork());
  if(centered&&failedCentered.has(centerSrc(centered)))centered=centeredHero(items,code,true);
  if(centered&&failedCentered.has(centerSrc(centered)))centered=undefined;
  // LoL poster priority is skin Center IMG -> base champion Center IMG ->
  // Portrait. The skin splash patch is metadata only and never outranks the
  // verified centered art.
  const skinArt = centered?.skinId !== undefined ? centerSrc(centered) : undefined;
  const baseCentered = centered?.skinId !== undefined ? centeredHero(items,code,true) : centered;
  const candidates = (game === "lol"
    ? [skinArt, baseCentered ? centerSrc(baseCentered) : undefined, portrait]
    : [fullArt, previewSplash, splashFallback, portrait])
    .filter((value): value is string => !!value && !failedArtwork.has(value));
  const splash = candidates[0];
  const activeCentered=baseCentered&&splash===centerSrc(baseCentered)?baseCentered:undefined;
  const localPose = !!splash && splash.startsWith("/game-art/") &&
    !splash.startsWith("/game-art/lol/preview-");
  const artStyle=splash ? {
    "--mmp-hero-bg-source":"url("+JSON.stringify(splash)+")",
    ...(activeCentered?{"--mmp-face-x":activeCentered.faceX+"%","--mmp-face-y":activeCentered.faceY+"%",
      "--mmp-centered-height":activeCentered.height+"px","--mmp-anchor-y":activeCentered.anchorY+"px"}:{}),
  } as CSSProperties : undefined;
  const { mapUnknown, aramIconOnly, inlineMapBadge, inlineMapLabel, mapLabel } =
    matchMapView(game, details?.map, details?.mode, !!identity);
  const championTitle = game === "lol" ? nationalChampionTitle(details?.hero ?? details?.heroLabel, details?.heroEn) : undefined;
  const heading = championTitle || details?.heroLabel || details?.hero || (identity ? "�ѹ����Ծ�" : "δ�����Ծ�");
  const headingHint =
    identity && !identity.synthetic
      ? "�Ծ� #" + identity.id.toUpperCase()
      : heading;

  const outcome =
    details?.won === undefined ? "ʤ��δȷ��" : details.won ? "ʤ��" : "ʧ��";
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
      {identity ? outcome : "����¼��"}
      {details?.score && (
        <small className="score" title={(isFixtureMatch(items)?"ʾ���ȷ� �� ":"")+matchScoreTitle(game)}>
          {details.score}
        </small>
      )}
    </strong>
    <span title={details?.mode}>
      {details?.mode || (identity ? "ģʽδ��¼" : "")}
    </span>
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
      <div className="stripe" style={artStyle}
        onPointerEnter={trackMatchSpotlight} onPointerMove={trackMatchSpotlight}
        onPointerDown={trackMatchSpotlight} onPointerLeave={leaveMatchSpotlight}
        onPointerCancel={leaveMatchSpotlight}>
        <span className="matchPointerGlow" aria-hidden="true" />
        {artStyle && <Fragment key={splash}>
          <div className="matchAmbientExtension" aria-hidden="true" />
          <div className="matchAmbientPosition" data-ambient-copies aria-hidden="true" style={artStyle}>
            <span className="matchAmbientCopy matchAmbientCopy--left" />
            <span className="matchAmbientCopy matchAmbientCopy--center" />
            <span className="matchAmbientCopy matchAmbientCopy--right" />
          </div>
          <button type="button" className="posterAmbientDrag" aria-label="�϶�����Ŀ��������"
            title="�϶��������������ƶ�ǰ�����ͼ"><GripHorizontal size={15} aria-hidden="true" /></button>
        </Fragment>}
        <div className="matchHeroBackdrop" data-no-poster={!splash||undefined} aria-hidden="true">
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
                  if (activeCentered) setFailedCentered(old => new Set([...old, splash]));
                  setFailedArtwork(old => new Set([...old, splash]));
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
          <div className="matchHeroAvatar">
            {/* At narrow widths show the official square champion avatar, not a crop of skin art. */}
            <Face key={portrait ?? game} game={game} src={portrait} />
          </div>
        </div>
        <div className="statline">
          <div className="heroInfo" data-poster-copy="hero">
            <strong title={heading}>{heading}</strong>
            <span className={details?.kda ? "matchKda" : undefined}>
              {details?.kda || (identity ? "ս��δ��¼" : "δȷ�������Ծ�")}
            </span>
          </div>
          <div className="resultText" data-poster-copy="result">
            <div className="matchResultWithMap">
              {inlineMapBadge ? (
                <img className="matchResultMapBadge" src={inlineMapBadge}
                  alt={inlineMapLabel} title={inlineMapLabel} width={28} height={28} loading="lazy" />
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
              }) || "ʱ��δ֪"}
            </strong>
            <span title={kindSummary}>{locale(items.length)} ��¼��</span>
          </div>
        </div>
        <div className="mapStripe" data-map-unknown={mapUnknown||undefined}>
          {!aramIconOnly && backdrop && <div className="matchStripeMapArt"><Art src={backdrop} /></div>}
          {!aramIconOnly && (mapLabel || mapUnknown) && <b data-poster-copy="map" title={mapUnknown ? "��ǰ¼������û�м�¼�����ͼ" : details?.map}>
            {mapLabel && <span className="matchMapName">{mapLabel}</span>}
          </b>}
        </div>
        {compact && (
          <button
            type="button"
            className="matchExpand"
            aria-label={
              (showClips ? "����¼��" : "չ��¼��") +
              " �� " +
              headingHint +
              " �� " +
              locale(items.length) +
              " ��"
            }
            aria-expanded={showClips}
            aria-controls={clipListId}
            title={showClips ? "����¼��" : "չ��¼��"}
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

function AccountSection({
  videos,
  hideHeading,
  firstPaintLimit,
  compact,
  expandedMatches,
  toggleMatch,
  card,
}: {
  videos: Video[];
  hideHeading: boolean;
  firstPaintLimit?: number;
  compact: boolean;
  expandedMatches: ReadonlySet<string>;
  toggleMatch: (key: string, items: Video[]) => void;
  card: (v: Video, grouped?: boolean) => React.ReactNode;
}) {
  const [first] = videos;
  const matches = useMemo(() => newestMatchGroups(videos), [videos]);
  const dayCounts = new Map<number, { matches: number; loose: number }>();
  for (const { orderTime, items } of matches) {
    const key = dayKey(orderTime);
    const n = dayCounts.get(key) ?? { matches: 0, loose: 0 };
    if (matchIdentity(items[0])) n.matches++;
    else n.loose += items.length;
    dayCounts.set(key, n);
  }
  const today = new Date(),
    yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  return (
    <section
      className="accountSection"
      data-game={first.game}
      aria-label={games[first.game] + " �� " + account(first)}
    >
      <h2 className={hideHeading ? "sr-only" : undefined}>
        <Glyph game={first.game} />
        <span>
          {games[first.game]} �� {account(first)}
        </span>
        <small>{locale(videos.length)} ��</small>
      </h2>
      {(firstPaintLimit ? matches.slice(0, firstPaintLimit) : matches).map(({ key, items, orderTime }, index) => {
        const d = dayKey(orderTime),
          date = new Date(orderTime);
        const relative =
          d === dayKey(+today)
            ? "����"
            : d === dayKey(+yesterday)
              ? "����"
              : "";
        const count = dayCounts.get(d)!;
        const groupCount = [
          count.matches ? count.matches + " ��" : "",
          count.loose ? count.loose + " ��δ����" : "",
        ]
          .filter(Boolean)
          .join(" �� ");
        return (
          <Fragment key={key}>
            {(!index || dayKey(matches[index - 1].orderTime) !== d) && (
              <div className="day">
                {relative && <strong>{relative}</strong>}
                <span>
                  {orderTime > 0
                    ? (date.getFullYear() !== today.getFullYear()
                        ? date.getFullYear() + "��"
                        : "") +
                      (date.getMonth() + 1) +
                      "��" +
                      date.getDate() +
                      "��"
                    : "����δ֪"}
                </span>
                <small>��{groupCount}��</small>
              </div>
            )}
            <MatchSection
              items={items}
              compact={compact}
              expanded={expandedMatches.has(key)}
              toggle={() => toggleMatch(key, items)}
              card={card}
            />
          </Fragment>
        );
      })}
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
              title={value + " �� " + locale(count) + " ��¼��"}
              onClick={() => change(selected === value ? "" : value)}
            >
              <span>{value}</span>
              <small>{locale(count)}</small>
            </button>
          ))}
        </div>
      ) : (
        <p className="facetEmpty">��ǰ��Χû�м�¼{label}</p>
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
  if (!entries.length) return <h1>�����˺�</h1>;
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
          aria-label={"�л��˺ţ���ǰ��" + (active?.label ?? "ѡ���˺�")}
          onClick={() => open ? close() : setOpen(true)}
        >
          <span title={active?.label}>{active?.label ?? "ѡ���˺�"}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </h1>
      {accountMenu.present && (
        <div className="libraryAccountMenu" id={id} ref={menu} role="menu" aria-label="�л��˺�"
          data-disclosure-motion={open ? "open" : "leaving"} aria-hidden={!open || undefined}
          onTransitionEnd={accountMenu.finish} onPointerDownCapture={accountMenu.shield} onClickCapture={accountMenu.shield}>
          {entries.map(({ key, label, n }) => (
            <button key={key} type="button" role="menuitemradio" aria-checked={key === selected} inert={!open}
              onClick={() => { onSelect(key); close(); }}>
              <span className="libraryAccountMeta">
                <b title={label}>{label}</b><small>{locale(n)} ��¼��</small>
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
  { id: "appearance", label: "���", detail: "���⡢���ֺ���Ϸͼ��", icon: Palette },
  { id: "startup", label: "����", detail: "Ĭ����Ϸ���Ծ�չ��", icon: LayoutGrid },
  { id: "sources", label: "¼��Ŀ¼", detail: "����Ŀ¼��ɨ��״̬", icon: FolderOpen },
  { id: "recording", label: "¼������", detail: "�鿴��Ϸ�˺ŵ�¼������", icon: Clapperboard },
  { id: "artwork", label: "��Ϸ�ز�", detail: "�����뱾�ػ���", icon: Image },
  { id: "updates", label: "���������", detail: "�汾�͸���˵��", icon: ArrowDownToLine },
] as const;
type SettingsSection = (typeof settingsSections)[number]["id"];

function App() {
  usePosterLayout();
  const artworkEpoch = useArtworkEpoch();
  const [posterDock,setPosterDock]=useState(() => location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("edit") === "poster");
  const [lib, setLib] = useState<Library>(initials),
    [busy, setBusy] = useState(""),
    [toast, setToast] = useState(""),
    [report, setReport] = useState<Report>();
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
  const [filterDraft, setFilters] = useState(prefs),
    [filtersOpen, setFiltersOpen] = useState(false),
    [dialog, setDialog] = useState(""),
    [val, setVal] = useState(""),
    [view, setView] = useState(0),
    [selection, setSelection] = useState<number[]>([]),
    [batch, setBatch] = useState(false),
    [limit, setLimit] = useState(48);
  const [firstPaint, setFirstPaint] = useState<{ rows: number }>();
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
  const gameScope = useMemo(
    () => (game ? list.filter((v) => v.game === game) : list),
    [game, list],
  );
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
  const filtered = useMemo(() => {
    const rows = gameScope.filter((v) => testFilter(v, filters, search));
    if (duplicated)
      rows.sort((a, b) => a.hash.localeCompare(b.hash) || stamp(b) - stamp(a));
    return rows;
  }, [gameScope, filters, search, duplicated]);
  const current =
    !batch && !["settings", "storage", "hidden"].includes(page)
      ? filtered.find((v) => v.id === view)
      : undefined;
  useEffect(() => {
    if (view && !current && !batch) setView(0);
  }, [view, current, batch]);
  const grouped = useMemo(
    () => groupVideos(filtered, duplicated ? (v) => v.hash : accountGroup),
    [filtered, duplicated],
  );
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
    const defaultHero = theme === "lol" ? "����Ԫ��" : "�ݷ�";
    const sample = matchArtwork(
      theme,
      defaultHero,
      theme === "lol" ? "�ٻ�ʦϿ��" : "�Ǻ�����",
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
  const batchClips =
    compact && !duplicated
      ? filtered.filter((v) => expandedMatches.has(matchGroup(v)))
      : filtered;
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
    // On a game change paint the visible part (including any saved scroll
    // offset) first. Mount the rest after that paint; all data still participates
    // in search, counts and selection, and there is no page or fake spacer.
    if (p === "all" && (page !== p || game !== targetGame) && scroll.current) {
      const pane = scroll.current;
      const currentRow = pane.querySelector<HTMLElement>('.accountMatch[data-expanded="false"]');
      const safeHeight = Math.max(36, Math.min(84, (currentRow?.getBoundingClientRect().height || 78) - 14));
      setFirstPaint({ rows: Math.ceil(((saved?.top ?? 0) + pane.clientHeight * 1.6) / safeHeight) + 12 });
    } else setFirstPaint(undefined);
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
      if (!response.ok) throw new Error("��ʵ¼��ⲻ����");
      const data = await response.json() as Library;
      if (!Array.isArray(data.items)) throw new Error("��ʵ¼����ʽ�쳣");
      setLib(data);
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
          reason: "Web Ԥ��ֻ��ȡ¼��������δ��ȡ¼��������־��",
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
    setLib(await call<Library>("library"));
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
        if (!silent) setToast("��ȴ���ǰ�������");
        return;
      }
      if (op === "scan") {
        working.current = true;
        if (!silent) setBusy("���ڶ�ȡ������ʵ¼���");
        try {
          await reload();
          if (!silent) setToast("�����¶�ȡ������ʵ¼���");
        } catch {
          setToast("������ʵ¼�����ʱ������");
        } finally {
          setBusy("");
          working.current = false;
        }
        return;
      }
      if (!silent) setToast("Web Ԥ��Ϊֻ��ģʽ�������������ִ�д˲���");
      return;
    }
    if (working.current) {
      if (!silent) setToast("��ȴ���ǰ�������");
      return;
    }
    working.current = true;
    const titles: Record<string, string> = {
      scan: "���ڸ���¼���",
      duplicates: "���ں˶��ļ�����",
      export: "���ڸ���¼��",
      archive: "���ڹ鵵",
      source: "���ڵ���Ŀ¼",
      archiveDir: "ѡ��鵵Ŀ¼",
      relocate: "���ں˶Ժ�Ǩ����Ŀ¼",
      undoMove: "���ڻָ�ԭĿ¼",
    };
    setBusy(titles[op] || "���ڸ���");
    try {
      const result = await call<any>(op, ids, value);
      if (result === null) return;
      if (op === "scan" || op === "source" || op === "removeSource") {
        const r = result as Report;
        setReport(r);
        if (!silent)
          setToast(
            "�����Ѹ��� �� " +
              locale(r.total) +
              " ���ļ������� " +
              locale(r.reused) +
              " ��",
          );
      } else if (op === "relocate" || op === "undoMove") {
        setReport(result.report);
        setView(0);
        clearBatch();
        setToast(result.message);
        go("storage");
      } else if (op === "duplicates") {
        go("dup");
        setToast(
          result.groups +
            " �� �� " +
            result.files +
            " ���ļ� �� �ظ�ռ�� " +
            size(result.bytes),
        );
      } else if (op === "archive" || op === "export") {
        setToast("�Ѹ��� " + result + " ���ļ���ԭ������");
        return;
      } else if (op === "trash" || op === "hide" || op === "restore") {
        setView(0);
        clearBatch();
        setToast(
          op === "hide"
            ? "���Ƴ�¼��⣬�ɴӡ������ء��ָ�"
            : op === "restore"
              ? "�ѻָ�����"
              : "���Ƶ�����վ",
        );
      } else if (
        op === "collection" ||
        op === "tag" ||
        op === "untag" ||
        op === "alias"
      ) {
        setToast("�Ѹ��� " + ids.length + " ����¼");
        clearBatch();
      }
      await reload();
    } catch (error) {
      setToast(error instanceof Error ? error.message : String(error));
      if (op === "relocate" || op === "undoMove")
        await reload().catch(() => {});
      // The backend error is shown through the status banner; avoid logging paths.
    } finally {
      setBusy("");
      working.current = false;
    }
  }
  useEffect(() => {
    if (webPreview) {
      setBusy("���ڶ�ȡ������ʵ¼���");
      reload()
        .catch(() => {
          setLib(previewLibrary);
          setToast("������ʵ¼�����ʱ�����ã���ǰ��ʾԤ������");
        })
        .finally(() => setBusy(""));
      return;
    }
    reload()
      .catch(() => setToast("����������ʱ������"))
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
    if (!firstPaint) return;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => startTransition(() =>
        setFirstPaint(value => value === firstPaint ? undefined : value)
      ), 0);
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [firstPaint]);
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
        <option value="">ȫ��</option>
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
      label: game ? account(v) : games[v.game] + " �� " + account(v),
    }));
  }, [game, gameScope]);
  const accountLabel = filters.account
    ? (accountEntries.find((entry) => entry.key === filters.account)?.label ??
      "��ѡ�˺�")
    : "ȫ���˺�";
  const scopeLabel =
    game || !filters.account
      ? [game ? games[game] : "ȫ����Ϸ", accountLabel].join(" �� ")
      : accountLabel;
  const total = summary(visible);
  const lolBytes = summary(visible.filter(v => v.game === "lol"));
  const canRecycle = (v: Video) => v.online && !v.hidden && !v.issue;
  const recycle = (v: Video) => {
    if (canRecycle(v)) void run("trash", [v.id]);
  };
  const selectedForRecycle =
    batch && selection.length === 1
      ? batchClips.find((v) => v.id === selection[0] && canRecycle(v))
      : undefined;
  const closePlayer = () => {
    const trigger = playerTrigger.current;
    setView(0);
    requestAnimationFrame(() => {
      if (trigger?.isConnected && !document.querySelector("[data-mm-player-window]"))
        trigger.focus({preventScroll: true});
    });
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
        playerTrigger.current = trigger;
        setView(v.id);
      }}
      star={() => run(v.star ? "unstar" : "star", [v.id])}
    />
  );

  const filterLabel = (key: keyof Filters, value: string) => {
    switch (key) {
      case "win":
        return value === "true" ? "ʤ��" : "ʧ��";
      case "favorite":
        return value === "true" ? "���ղ�" : "δ�ղ�";
      case "duration":
        return (
          (
            {
              "1": "1 ��������",
              "2": "1 �� 5 ����",
              "3": "5 ��������",
            } as Record<string, string>
          )[value] ?? value
        );
      case "from":
        return "��ʼ " + value;
      case "to":
        return "���� " + value;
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
          {g ? <Glyph game={g} /> : <span className="gameFilterLabel">ȫ��</span>}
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
    const artwork = matchArtwork(current.game, current.hero, current.map, current.heroEn);
    const base = centeredHero(items, code, true);
    const basePath = base ? centerPath(base, artworkEpoch, localOnlyArtwork()) : undefined;
    const fallback = current.game === "lol"
      ? basePath || artwork.portrait
      : artwork.splash || artwork.portrait;
    return {
      poster: skin?.banner || fallback,
      fallback,
      finalFallback: fallback,
      skin: skin?.name,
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
      ɸѡ{fcount ? " �� " + fcount : ""}
    </Button>
  );
  return (
    <div className="shell" data-theme={theme}>
      {appearance.image && <div className="mm-wallpaper" aria-hidden="true"
        style={{ backgroundImage: 'url("' + appearance.image + '")' }} />}
      {posterDock&&page==="all"&&<PosterDock game={game || lastLibraryGame.current} close={()=>setPosterDock(false)} />}
      <SidebarRail>
        <div className="flag" aria-hidden="true">
          <Art src={themeArt.backdrop} />
        </div>
        <Logo />
        <div className="navScroll">
          <h4 className="mm-sidebar-library-heading">
            <span>¼���</span>
            <SidebarCollapseToggle />
          </h4>
          <div className="libraryNav">{nav("all")}</div>
          {["star", "dup", "bad", "offline", "hidden"].map(nav)}
          <h4 className="mm-sidebar-categories">
            <span>�ҵķ���</span>
            <button type="button" title="��������" aria-label="��������" onClick={() => open("new")}>
              <Plus />
            </button>
          </h4>
          {collections.length ? (
            collections.map((c) => nav("c:" + c))
          ) : (
            <button className="nav" type="button" title="��������" aria-label="��������" onClick={() => open("new")}>
              <FolderPlus />
              <span className="flex-1 truncate text-left">��������</span>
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
          <div className="gameTabs" role="group" aria-label="�л���Ϸ">
            {(["lol", "val"] as const).map((g) => (
              <button
                key={g}
                aria-pressed={page === "all" && g === game}
                aria-label={games[g]}
                data-game-tab={g}
                onPointerEnter={(event) => aimTopGameSpotlight(event.currentTarget, event.clientX, event.clientY, event.pointerType)}
                onPointerDown={(event) => showTopGamePressCircle(event.currentTarget, event.nativeEvent)}
                onPointerMove={(event) => aimTopGameSpotlight(event.currentTarget, event.clientX, event.clientY, event.pointerType)}
                onPointerLeave={(event) => releaseTopGameSpotlight(event.currentTarget)}
                onPointerCancel={(event) => releaseTopGameSpotlight(event.currentTarget)}
                onClick={(event) => {
                  aimTopGameBottomReveal(event.currentTarget, event.detail > 0 ? event.clientX : undefined);
                  beginTopGameFade(event.currentTarget, themeFollowsGame ? g : undefined, () => go("all", g));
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
          <span className="sync" role="status">
            {busy ? (
              <>
                <LoaderCircle className="spin" />
                {busy}
              </>
            ) : report ? (
              <>
                <CheckCheck />
                ��ͬ��
              </>
            ) : null}
          </span>
          <Button
            variant="icon"
            title="ˢ��¼���"
            disabled={!!busy}
            onClick={() => run("scan")}
          >
            <RefreshCw className={busy ? "spin" : ""} />
          </Button>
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
                      {locale(
                        new Set(
                          filtered
                            .filter((v) => matchIdentity(v))
                            .map(matchGroup),
                        ).size,
                      )}{" "}
                      �� �� {locale(filtered.length)} ��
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
                      �Ƴ�����
                    </Button>
                  )}
                  {page === "dup" && (
                    <Button disabled={!!busy} onClick={() => run("duplicates")}>
                      <Copy />
                      ����ظ�
                    </Button>
                  )}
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
                    {batch ? "���ѡ��" : "��������"}
                  </Button>
                  {page === "all" && filterButton}
                </>
              )}
            </div>
            {page === "settings" ? (
              <div className="settingsLayout">
                <nav className="settingsNavigation" aria-label="���÷���">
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
                      ¼��Ŀ¼
                    </h2>
                    <Button
                      variant="solid"
                      disabled={!!busy}
                      onClick={() => open("add")}
                    >
                      <FolderPlus />
                      ����Ŀ¼
                    </Button>
                  </div>
                  <p>
                    �ӹٷ�¼������֪¼��Ŀ¼�Զ����֣�Ҳ����������ʷĿ¼������¼·����������ԭƬ��
                  </p>
                  {lib.sources.map((s) => (
                    <div className="settingRow" key={s.path}>
                      <Glyph game={s.game} />
                      <span className="truncate flex-1" title={s.path}>
                        {s.path}
                      </span>
                      <small>
                        {s.online ? (s.manual ? "�ֶ�" : "�Զ�") : "����"}
                      </small>
                      {s.manual && (
                        <Button
                          variant="quiet"
                          onClick={() => run("removeSource", [], s.path)}
                        >
                          ֹͣɨ��
                        </Button>
                      )}
                    </div>
                  ))}
                </section>
                <section>
                  <h2>ɨ��״̬</h2>
                  <p>
                    {report
                      ? "�ѷ��� " +
                        report.total +
                        " ���ļ� �� �ٷ����� " +
                        report.linked +
                        " �� ���ȶ� " +
                        report.pending +
                        " �� �޷����� " +
                        report.unreadable +
                        " �� ����Ŀ¼ " +
                        report.offline_sources
                      : "���ڼ���"}
                  </p>
                  {report?.warnings.map((s, i) => (
                    <p key={i}>{s}</p>
                  ))}
                </section>
                    <section className="settingsStorageLink">
                      <div><h2>�����鵵</h2><p>�鵵Ŀ¼���ظ�����ԭƬǨ��ͳһ�ڡ��洢�ռ䡹������</p></div>
                      <Button onClick={() => go("storage")}>ǰ���洢�ռ� <ChevronRight aria-hidden="true" /></Button>
                    </section>
                  </>}
                  {settingsSection === "startup" && (
                    <section>
                      <h2>��������</h2>
                      <p>�´δ�����ʱ��Ч��</p>
                      <div className="settingRow">
                        <span id="startup-game-label" className="flex-1">Ĭ����Ϸ</span>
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
                        <span className="flex-1">����ʱ�Զ�չ���׳��Ծ�</span>
                        <input type="checkbox" checked={startupExpand} onChange={event => {
                          const checked = event.currentTarget.checked;
                          setStartupExpand(checked);
                          savePreference(startupExpandKey, String(checked));
                        }} />
                      </label>
                    </section>
                  )}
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
                  <h2>��Ϸ�ز�</h2>
                  <p>����ʹ�ñ��ػ��棬ȱ�ٵ�ͷ��ԭ���͵�ͼ���ں�̨�� Riot ���ء�</p>
                  <label className="settingRow">
                    <span className="flex-1">��ʹ�ñ����زĺͻ���</span>
                    <input type="checkbox" checked={localOnlyArtwork()}
                      onChange={(event) => setLocalOnlyArtwork(event.currentTarget.checked)} />
                  </label>
                </section>
                  </>}
                  {settingsSection === "updates" && <>
                    <UpdatePanel />
                <footer>
                  MyMoment {DISPLAY_BUILD_VERSION}������Your games. Your moments. One place.
                </footer>
                  </>}
                </div>
              </div>
            ) : page === "storage" ? (
              <div className="panelList">
                <section>
                  <p>¼����ռ�� �� {locale(visible.length)} �������ļ�</p>
                  <div className="big">{size(total)}</div>
                  {(["lol", "val"] as const).map((g) => {
                    const a = visible.filter((v) => v.game === g);
                    return (
                      <div key={g} className="settingRow">
                        <Glyph game={g} />
                        <b>{games[g]}</b>
                        <span className="flex-1">{a.length} ���ļ�</span>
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
                    �����쳣�ļ��������غ�����¼����⡣������ 1024 ���Ƽ��㡣
                  </p>
                </section>
                <section>
                  <h2>�ظ�¼��</h2>
                  <p>
                    �Ȱ��ļ���С�ͷֶ�ժҪɸѡ���������� SHA-256
                    һһ�˶ԡ�����ɾ���κθ�����
                  </p>
                  <div className="settingRow">
                    <div className="flex-1">
                      {Array.from(counts.values()).filter((n) => n > 1).length}{" "}
                      �� �� {pages.dup.length} ���ظ��ļ�
                    </div>
                    <Button onClick={() => go("dup")}>�鿴</Button>
                    <Button
                      variant="solid"
                      disabled={!!busy}
                      onClick={() => run("duplicates")}
                    >
                      ��ʼ���
                    </Button>
                  </div>
                </section>
                <section>
                  <h2>�����鵵</h2>
                  <p>
                    {lib.prefs.archive ||
                      "ѡ��鵵Ŀ¼�󣬿������������н�¼���Ƶ��������̡�"}
                  </p>
                  <Button onClick={() => run("archiveDir")}>
                    <Archive />
                    ���ù鵵Ŀ¼
                  </Button>
                </section>
                <section>
                  <h2>ԭƬǨ��</h2>
                  <p>
                    ��һ��¼��ѡ�񡸹��� �� Ǩ������¼��Ŀ¼������֧�ֱ���
                    NTFS ��ֻ�� MP4 �� JPEG �Ķ����Ծֻ� record
                    Ŀ¼�����˳���Ϸ��¼������� WeGame��
                  </p>
                  <p>
                    Ǩ�ƻ���ԭλ�ñ���Ŀ¼���ӡ����ʡ�ɾ����д��ԭ·��ʱ��������������Ŀ���̡���Ǩǰ�뱣��Ŀ�������ߡ�
                  </p>
                  {!lib.moves.length && (
                    <small className="muted">����Ǩ�Ƽ�¼</small>
                  )}
                  {lib.moves.map((move) => (
                    <div className="settingRow" key={move.id}>
                      <Glyph game={move.game} />
                      <div className="flex-1 min-w-0">
                        <b>
                          {move.phase !== "active"
                            ? "�ȴ��ָ�"
                            : move.online
                              ? "��������"
                              : "Ŀ�겻����"}
                        </b>
                        <p className="break-all">
                          ԭ·����{move.src}
                          <br />
                          Ŀ�ꡡ��{move.dst}
                        </p>
                      </div>
                      <Button
                        disabled={!!busy}
                        onClick={() => run("undoMove", [move.id])}
                      >
                        <Undo2 />
                        {move.phase === "active" ? "����Ǩ��" : "�ָ�·��"}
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
                    aria-label="��ǰɸѡ"
                  >
                    <span>��ǰɸѡ</span>
                    {activeFilters.map(([key, value]) => {
                      const label = filterLabel(key, value);
                      return (
                        <button
                          key={key}
                          type="button"
                          title={label}
                          aria-label={"�Ƴ�ɸѡ��" + label}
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
                          <h2 id="video-filter-title">ɸѡ¼��</h2>
                        </div>
                        <Button
                          variant="icon"
                          type="button"
                          aria-label="�ر�ɸѡ"
                          title="�ر�ɸѡ"
                          onClick={closeFilters}
                        >
                          <X aria-hidden="true" />
                        </Button>
                        <p className="videoFilterScope" title={scopeLabel}>
                          <span>��Χ</span> {scopeLabel}
                        </p>
                      </div>
                      <div className="videoFilterScroll" inert={!filtersOpen}>
                        <div className="search libraryFilterSearch">
                          <Search />
                          <input
                            ref={searchBox}
                            value={search}
                            aria-label="����¼��"
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="����Ӣ�ۡ���ͼ��ģʽ���ǩ��"
                          />
                          {search ? (
                            <button type="button" aria-label="��չؼ���" title="���" onClick={() => { setSearch(""); searchBox.current?.focus(); }}>
                              <X />
                            </button>
                          ) : (
                            <kbd>Ctrl K</kbd>
                          )}
                        </div>
                        <p className="facetCaption">
                          ����Ϊ��ǰ��Χ�ڵ�¼������
                        </p>
                        {facetKeys.map((key) => (
                          <FacetChips
                            key={key}
                            kind={key}
                            label={
                              key === "hero"
                                ? game === "lol"
                                  ? "Ӣ��"
                                  : game === "val"
                                    ? "�ع�"
                                    : "Ӣ�� / �ع�"
                                : key === "map"
                                  ? "��ͼ"
                                  : "ģʽ"
                            }
                            scope={scope}
                            selected={filters[key]}
                            change={(value) => field(key, value)}
                          />
                        ))}
                        <fieldset className="videoFacet moreFilters">
                          <legend>��������</legend>
                          <div className="filters videoFilterFields">
                            {page !== "all" &&
                              options(
                                "account",
                                "��Ϸ�˺�",
                                accountEntries.map(
                                  (a) => [a.key, a.label] as [string, string],
                                ),
                              )}
                            {options(
                              "status",
                              "����״̬",
                              unique(scope.map(status)),
                            )}
                            {options("win", "�Ծֽ��", [
                              ["true", "ʤ��"],
                              ["false", "ʧ��"],
                            ])}
                            <label>
                              ��ʼ����
                              <input
                                type="date"
                                value={filters.from}
                                onChange={(e) => field("from", e.target.value)}
                              />
                            </label>
                            <label>
                              ��������
                              <input
                                type="date"
                                value={filters.to}
                                onChange={(e) => field("to", e.target.value)}
                              />
                            </label>
                            {options("duration", "��Ƶʱ��", [
                              ["1", "1 ��������"],
                              ["2", "1 �� 5 ����"],
                              ["3", "5 ��������"],
                            ])}
                            {options("favorite", "�ղ�״̬", [
                              ["true", "���ղ�"],
                              ["false", "δ�ղ�"],
                            ])}
                            {options(
                              "tag",
                              "�Զ����ǩ",
                              unique(scope.flatMap((v) => v.tags)),
                            )}
                          </div>
                        </fieldset>
                      </div>
                      <div className="videoFilterFoot" inert={!filtersOpen}>
                        <span role="status">
                          ��ʾ {locale(filtered.length)} /{" "}
                          {locale(scope.length)} ��
                        </span>
                        <Button
                          variant="quiet"
                          type="button"
                          disabled={!fcount}
                          onClick={resetFilters}
                        >
                          �������
                        </Button>
                      </div>
                    </section>
                  )}
                  <div className="recordingResults">
                    {page === "hidden" && (
                      <p className="hint">
                        ��������������ԭ�ļ����ڴ����ϡ������Ƭ�ָ���
                      </p>
                    )}
                    {page === "bad" && (
                      <p className="hint">
                        ��Щ�ļ�������δ¼����ɻ�ȱ��ý��������MyMoment
                        ���᳢���޸���ɾ��ԭ����
                      </p>
                    )}
                    {page === "offline" && (
                      <p className="hint">
                        ¼��Ŀ¼δ���ػ��ļ����ƶ����������Ӵ��̺�ˢ�¼��ɸ��顣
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
                          ��ѡ {selection.length} /{" "}
                          {batchClips.length ? "ȫѡ" : "չ���Ծֺ�ѡ��"}
                        </Button>
                        <div className="flex-1" />
                        {page === "hidden" ? (
                          <Button onClick={() => run("restore", ids)}>
                            <Undo2 />
                            �ָ�
                          </Button>
                        ) : (
                          <>
                            <Button
                              disabled={!ids.length}
                              onClick={() => run("star", ids)}
                            >
                              <Heart />
                              �ղ�
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => open("manage")}
                            >
                              <Tags />
                              ����
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => run("export", ids)}
                            >
                              <ArrowDownToLine />
                              ����
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => open("archive")}
                            >
                              <Archive />
                              �鵵
                            </Button>
                            <Button
                              disabled={!ids.length}
                              onClick={() => open("hide")}
                            >
                              <EyeOff />
                              ����
                            </Button>
                            {selectedForRecycle && (
                              <Button
                                disabled={!!busy}
                                title="�Ƶ� Windows ����վ"
                                onClick={() => recycle(selectedForRecycle)}
                              >
                                <Trash2 />
                                ɾ��¼��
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
                              ? "�����ظ������"
                              : "û�з���������¼��")}
                        </h2>
                        {!busy &&
                          (fcount || search ? (
                            <Button onClick={clear}>���ɸѡ</Button>
                          ) : page === "dup" ? (
                            <Button
                              variant="solid"
                              onClick={() => run("duplicates")}
                            >
                              ����ظ��ļ�
                            </Button>
                          ) : page === "all" ? (
                            <Button onClick={openSources}>
                              ǰ��¼��Ŀ¼����
                            </Button>
                          ) : null)}
                      </div>
                    ) : duplicatePage ? (
                      duplicatePage.groups.map(({ key, items }, i) => (
                        <div className="grouped" key={key}>
                          <h2>
                            {"�ظ��� " + (i + 1) + " �� " + size(items[0].size)}
                            <small>{items.length} ��</small>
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
                          firstPaintLimit={page === "all" ? firstPaint?.rows : undefined}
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
        <FloatingPlayerWindow clip={current.id} artwork={playerArtwork} caption={current.kind || "�Ծ�Ƭ��"}
          close={closePlayer} blocked={!!dialog || filtersOpen} concealed={filtersOpen}>
          <Player key={current.id + "-" + current.mtime} v={current}
            blocked={!!dialog || filtersOpen} close={closePlayer} manage={() => open("manage")}
            recycle={!busy && canRecycle(current) ? () => recycle(current) : undefined}
            run={run} />
        </FloatingPlayerWindow>
      )}
      {page === "settings" && dialog === "add" && (
        <Modal name="����¼��Ŀ¼" close={() => open("")}>
          <p>
            ѡ����Ϸ��ָ������Ŀ¼������¼���е� MP4��WebM
            �ļ��������طź�¼����ʱ�ļ���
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
        <Modal name="�½�����" close={() => open("")}>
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
                placeholder="���ƣ����� ��λ����"
                maxLength={60}
                value={val}
                onChange={(e) => setVal(e.target.value)}
              />
            </div>
            <p>��������¼��ġ��������˵���Ϊ���������¼��ָ�����ࡣ</p>
            <div className="actions">
              <Button type="submit" variant="solid" disabled={!val.trim()}>
                ��������
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "removeCollection" && (
        <Modal name="�Ƴ�����" close={() => open("")}>
          <p>�Ƴ���{heading}�����ࡣ¼�������ȫ��������</p>
          <div className="actions">
            <Button onClick={() => open("")}>ȡ��</Button>
            <Button
              variant="solid"
              onClick={() => {
                run("removeCollection", [], heading);
                go("all");
              }}
            >
              �Ƴ�����
            </Button>
          </div>
        </Modal>
      )}
      {dialog === "manage" && (
        <Modal name={"���� " + ids.length + " ��¼��"} close={() => open("")}>
          <div className="manage">
            {current && (
              <p>
                ��ǰ���ࡡ{current.collection || "δ����"}������
                {account(current)}
              </p>
            )}
            {current && current.tags.length > 0 && (
              <div className="flex gap-1 flex-wrap">
                {current.tags.map((t) => (
                  <Button key={t} onClick={() => run("untag", ids, t)}>
                    {t}
                    <X />
                  </Button>
                ))}
              </div>
            )}
            <input
              autoFocus
              maxLength={60}
              placeholder="�����ǩ���������ƻ��˺ű���"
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
                  run("tag", ids, val);
                  open("");
                }}
              >
                <Tags />
                ���ӱ�ǩ
              </Button>
              <Button
                onClick={() => {
                  run("collection", ids, val);
                  open("");
                }}
              >
                <Folder />
                {val.trim() ? "��Ϊ����" : "�Ƴ�����"}
              </Button>
              {current?.account && (
                <Button
                  onClick={() => {
                    run("alias", ids, val);
                    open("");
                  }}
                >
                  {val.trim() ? "��Ϊ�˺ű���" : "�������"}
                </Button>
              )}
            </div>
            <hr />
            <Button
              onClick={() => {
                run("unstar", ids);
                open("");
              }}
            >
              <Heart />
              ȡ���ղ�
            </Button>
            <Button onClick={() => open("archive")}>
              <Archive />
              ���ƹ鵵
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
                  �ڴ洢�����г���Ǩ��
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
                  Ǩ������¼��Ŀ¼��
                </Button>
              ))}
            <Button onClick={() => open("hide")}>
              <EyeOff />
              ���Ƴ�����
            </Button>
            {current && canRecycle(current) && (
              <Button
                disabled={!!busy}
                onClick={() => recycle(current)}
                title="�Ƶ� Windows ����վ"
              >
                <Trash2 />
                ɾ��¼��
              </Button>
            )}
          </div>
        </Modal>
      )}
      {["hide", "archive"].includes(dialog) && (
        <Modal
          name={dialog === "archive" ? "���ƹ鵵" : "���Ƴ�¼��������"}
          close={() => open("")}
        >
          <p>
            {dialog === "hide"
              ? "������ " +
                ids.length +
                " ��������ԭʼ��Ƶ��������������ɨ�費���Զ���¼���ɴӡ������ء��ָ���"
              : lib.prefs.archive
                ? "���� " +
                  ids.length +
                  " ���ļ��� " +
                  lib.prefs.archive +
                  "��ԭ��������"
                : "����ѡ�񸱱��鵵Ŀ¼��֮�����·���鵵��"}
          </p>
          <div className="actions">
            <Button onClick={() => open("")}>ȡ��</Button>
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
                ? "���Ƴ�����"
                : lib.prefs.archive
                  ? "��ʼ�鵵"
                  : "ѡ��Ŀ¼"}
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




