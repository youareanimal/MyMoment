import { valRangeResult } from "./val-training-display";
import { usePlayerSkinLabel } from "./player-skin-label";
import { ArtworkInspection, useArtReload } from "./artwork-inspection";
import * as Dialog from "@radix-ui/react-dialog";
import { markNames, valorantSourceText } from "./model";
import { artworkFailed, hasLocalArtwork, localOnlyArtwork, matchArtwork, useArtworkEpoch } from "./game-art";
import { artworkUrl } from "./online-art";
import { cva, type VariantProps } from "class-variance-authority";
import { twMerge } from "tailwind-merge";
import { Slot } from "@radix-ui/react-slot";
import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  X,
  Play,
  Heart,
  Trash2,
  Check,
  Film,
  TriangleAlert,
  FolderOpen,
  ArrowDownToLine,
  Tags,
  Maximize,
  Minimize,
  Pause,
  Volume2,
  VolumeX,
  SkipBack,
  SkipForward,
} from "lucide-react";
import {
  type Video,
  type Game,
  type Marker,
  call,
  title,
  heroLabel,
  matchScore,
  matchScoreTitle,
  account,
  status,
  date,
  clock,
  size,
  games,
  source,
} from "./model";

const variants = cva(
  "button inline-flex items-center justify-center transition-colors disabled:opacity-40",
  {
    variants: {
      variant: {
        default: "standard",
        solid: "solid",
        quiet: "quiet",
        danger: "danger",
        icon: "icon",
      },
    },
    defaultVariants: { variant: "default" },
  },
);
export function Button({
  className,
  variant,
  asChild,
  ...props
}: ComponentProps<"button"> &
  VariantProps<typeof variants> & { asChild?: boolean }) {
  const C = asChild ? Slot : "button";
  return <C className={twMerge(variants({ variant }), className)} {...props} />;
}
export function Modal({
  name,
  children,
  close,
  wide = false,
  taskDialog,
}: {
  name: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
  taskDialog?: "cleanup-plan" | "cleanup-results" | "repair-results";
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={"overlay"+(taskDialog?" mm-task-overlay":"")} />
        <Dialog.Content
          className={"modal " + (wide ? "wide" : "")+(taskDialog?` mm-task-dialog mm-task-dialog--${taskDialog}`:"")}
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between modalHead">
            <Dialog.Title>{name}</Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="关闭">
                <X />
              </Button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Art({ src, onError, onLoad, pending }: {
  src?: string; onError?: () => void; onLoad?: () => void; pending?: boolean;
}) {
  return src ? (
    <img
      key={src}
      className="art illustration"
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      draggable={false}
      src={src}
      style={pending ? { visibility: "hidden" } : undefined}
      onLoad={onLoad}
      onError={(e) => {
        artworkFailed(src);
        e.currentTarget.hidden = true;
        onError?.();
      }}
    />
  ) : null;
}
export function Face({ game, src, fallback, inspect, banner, alternate }: { game: Game; src?: string; fallback?: string; inspect?: boolean; banner?: boolean; alternate?: {source:string;fallback?:string;loader:ReturnType<typeof useArtReload>} }) {
  const loader=useArtReload();
  const [broken, setBroken] = useState<ReadonlySet<string>>();
  const [loaded, setLoaded] = useState<string>();
  const refreshed=src&&loader.result?.input===src?loader.result.url:undefined;
  const active = refreshed ?? (src && !broken?.has(src) ? src
    : fallback && !broken?.has(fallback) ? fallback : undefined);
  return (
    <span className="face" aria-hidden={!inspect||undefined}
      data-artwork-state={active ? (active === loaded ? "ready" : "pending") : src ? "failed" : undefined}>
      {(!active || active !== loaded) && <Glyph game={game} />}
      {active && (
        <Art src={active} pending={loaded !== active} onLoad={() => setLoaded(active)}
          onError={() => setBroken(old => new Set([...(old ?? []), active]))} />
      )}
      {inspect&&(src||alternate)&&<ArtworkInspection label="英雄头像" source={src} shown={active} loader={loader} failed={!active&&(!!src&&!!broken?.has(src)||!!alternate)} fallback={src&&!!broken?.has(src)&&active===fallback&&fallback?{label:"备用头像",missed:src}:undefined} selector="img.art" banner={banner} alternate={alternate}/>}
    </span>
  );
}
export function Logo() {
  return (
    <div className="brand brandVault flex items-center" role="img" aria-label="MyMoment Vault" title="MyMoment Vault">
      <img className="brandVaultMark" src={import.meta.env.BASE_URL + "brand/mymoment-vault-c-192.png"}
        width={192} height={192} alt="" draggable={false} />
      <div className="brandVaultWordmark">
        <span>MyMoment Vault</span>
      </div>
    </div>
  );
}

export function Glyph({ game }: { game: Game }) {
  const [brokenFor, setBrokenFor] = useState<Game>();
  const artworkEpoch = useArtworkEpoch();
  const online = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window &&
    import.meta.env.MODE === "public-release"
    ? artworkUrl("game-icon-" + game, artworkEpoch, localOnlyArtwork())
    : undefined;
  useEffect(() => setBrokenFor(undefined), [artworkEpoch]);
  // Public releases do not bundle game logos. Use an explicit text mark there
  // instead of emitting a broken /game-art URL; the local preview keeps the
  // existing verified artwork for visual review.
  const source = online ?? (import.meta.env.BASE_URL + "game-art/icons/" + game + ".webp");
  const textMark = import.meta.env.MODE === "public-release"
    ? !online || brokenFor === game
    : !source || !hasLocalArtwork || brokenFor === game;
  return (
    <span className={"glyph " + game} role="img" aria-label={games[game]}>
      {textMark ? (
        <span className="gameStamp" aria-hidden="true">
          {game === "lol" ? "L" : "V"}
        </span>
      ) : (
        <img
          className="gameClientIcon"
          src={source}
          alt=""
          width={20}
          height={20}
          decoding="async"
          draggable={false}
          onError={() => {
            setBrokenFor(game);
            if (online) artworkFailed(online);
          }}
        />
      )}
    </span>
  );
}
export function Card({
  v,
  grouped,
  selected,
  batch,
  open,
  toggle,
  star,
}: {
  v: Video;
  grouped: boolean;
  selected: boolean;
  batch: boolean;
  open: (trigger: HTMLElement) => void;
  toggle: () => void;
  star: () => void;
}) {
  const rangeResult = valRangeResult(v);
  const [bad, setBad] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const [coverVisible, setCoverVisible] = useState(false);
  const portrait =
    v.game === "lol"
      ? matchArtwork(v.game, v.hero, undefined, v.heroEn).portrait
      : undefined;
  useLayoutEffect(() => {
    if (coverVisible || typeof IntersectionObserver === "undefined") {
      setCoverVisible(true);
      return;
    }
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setCoverVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, [coverVisible]);
  return (
    <article
      className={
        "card " + (selected ? "selected " : "") + (grouped ? "matchClip" : "")
      }
      data-game={v.game}
      data-linked={v.linked}
      data-mm-context="clip" data-context-id={v.id}
      onClick={(e) => batch ? toggle() : open(e.currentTarget)}
      tabIndex={0}
      aria-label={
        (batch ? (selected ? "取消选择 " : "选择 ") : "查看 ") + title(v)
      }
      onKeyDown={(e) => {
        if (
          (e.key === "Enter" || e.key === " ") &&
          e.target === e.currentTarget
        ) {
          e.preventDefault();
          if (batch) toggle();
          else open(e.currentTarget);
        }
      }}
    >
      <div className="frame" ref={frameRef}>
        {v.online && !v.issue && !bad && coverVisible ? (
          <img
            src={source(v, "cover")}
            onError={() => setBad(true)}
            alt=""
            loading="lazy"
            decoding="async"
          />
        ) : v.online && !v.issue && !bad ? (
          <span className="coverPending" aria-hidden="true" />
        ) : (
          <span className="fallback" title={bad && v.online && !v.issue ? "未能生成封面。请检查录像能否播放，以及 Windows 是否支持此视频编码（N 版可能需要媒体功能包）。" : undefined}>
            {v.issue ? <TriangleAlert /> : <Film />}
            {v.issue || (!v.online ? "磁盘离线" : "无封面")}
          </span>
        )}
        <span className="corner">
          <Glyph game={v.game} />
          {portrait && (
            <img
              className="clipPortrait"
              key={portrait}
              src={portrait}
              alt=""
              width={24}
              height={24}
              loading="lazy"
              decoding="async"
              onError={(event) => {
                event.currentTarget.hidden = true;
                artworkFailed(portrait);
              }}
            />
          )}
        </span>
        {batch ? (
          <span className={"checkbox " + (selected ? "checked" : "")}>
            {selected && <Check />}
          </span>
        ) : (
          <button
            className={"like " + (v.star ? "liked" : "")}
            title={v.star ? "取消收藏" : "收藏"}
            onClick={(e) => {
              e.stopPropagation();
              star();
            }}
          >
            <Heart fill={v.star ? "currentColor" : "none"} />
          </button>
        )}
        {!batch && v.online && !v.issue && (
          <span className="play">
            <Play fill="currentColor" />
          </span>
        )}
        {!grouped && (rangeResult ? (
          <span className="result">{rangeResult.ms == null ? "时长未记录" : clock(rangeResult.ms)}</span>
        ) : v.won != null && (
          <span className={"result " + (v.won ? "win" : "loss")}>
            {v.won ? "胜利" : "失败"}
          </span>
        ))}
        <span className="duration">
          {v.duration ? clock(v.duration) : status(v)}
        </span>
      </div>
      <div className="caption">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate">
            {grouped ? v.kind || "对局片段" : title(v)}
          </h3>
          {grouped && (
            <span className="clipResolution">
              {v.h ? v.h + "p" : size(v.size)}
            </span>
          )}
          {v.award ? (
            <em>{v.award.toUpperCase()}</em>
          ) : (
            !v.linked && <small>{status(v)}</small>
          )}
        </div>
        {!grouped && (
          <p>
            {v.map || games[v.game]}
            <i />
            {v.mode || date(v).slice(0, 10)}
            <i />
            {v.h ? v.h + "p" : size(v.size)}
          </p>
        )}
      </div>
    </article>
  );
}
const playbackVolumeKey = "mymoment.playback-volume";

function readPlaybackVolume(): number {
  try {
    const stored = localStorage.getItem(playbackVolumeKey);
    const value = stored === null ? 1 : Number(stored);
    if (Number.isFinite(value) && value >= 0 && value <= 1) return value;
  } catch {
    // The player still works if WebView storage is unavailable.
  }
  return 1;
}

export function Player({
  v, dossier, poster, training, draftResult, rangeResult, valAgent, skinId, skinName,
  run,
  close,
  manage,
  recycle,
  repair,
  repairBusy,
  repairLabel,
  cancelRepair,
  blocked,
}: {
  v: Video;
  dossier: boolean;
  poster: ReactNode;
  training?: {label:string; description:string; portrait?:string};
  draftResult?: {won?: boolean; kda?: string};
  rangeResult?: {ms?: number};
  valAgent?: {hero?: string; heroEn?: string};
  skinId?: number;
  skinName?: string;
  blocked: boolean;
  run: (op: string, ids: number[], value?: string) => void;
  close: () => void;
  manage: () => void;
  recycle?: () => void;
  repair?: () => void;
  repairBusy?: boolean;
  repairLabel?: string;
  cancelRepair?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null),
    box = useRef<HTMLDivElement>(null);
  const [marks, setMarks] = useState<Marker[]>([]),
    [ms, setMs] = useState(0),
    [mediaDuration, setMediaDuration] = useState(0),
    [playerMessage, setPlayerMessage] = useState(""),
    [paused, setPaused] = useState(true),
    [rate, setRate] = useState(1),
    [full, setFull] = useState(false),
    [muted, setMuted] = useState(false),
    [volume, setVolume] = useState(readPlaybackVolume),
    [error, setError] = useState("");
  const playable = v.online && !v.issue && !error;
  const duration =
    mediaDuration ||
    (Number.isFinite(v.duration) ? Math.max(0, v.duration) : 0);
  const pos = duration > 0 ? Math.min(ms, duration) : 0;
  const validMarks = marks.filter(
    (m) => duration > 0 && m.ms >= 0 && m.ms <= duration && m.type in markNames,
  );
  const skin = usePlayerSkinLabel(skinId, skinName, localOnlyArtwork());
  const playerHero = training?.label || skin || heroLabel(valAgent ? {...v,...valAgent} : v) || (v.game === "val" ? "未记录特工" : "未记录英雄");
  const score = draftResult || rangeResult ? undefined : matchScore(v);
  const won = rangeResult ? undefined : draftResult ? draftResult.won : v.won;
  const rangeTime = rangeResult?.ms == null ? "时长未记录" : clock(rangeResult.ms);
  const kda = rangeResult ? undefined : draftResult ? draftResult.kda : v.kills == null ? undefined
    : [v.kills, v.deaths, v.assists].map(n => n ?? "—").join(" / ");
  const silent = muted || volume === 0;
  const volumePercent = silent ? 0 : Math.round(volume * 100);
  const muteLabel = silent ? "取消静音" : "静音";

  const attachVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      ref.current = element;
      if (element) {
        element.volume = volume;
        element.muted = silent;
      }
    },
    [volume, silent],
  );

  const changeVolume = (next: number) => {
    setVolume(next);
    setMuted(false);
    try {
      localStorage.setItem(playbackVolumeKey, String(next));
    } catch {
      // Storage failure should not interrupt playback.
    }
  };

  const toggleMute = () => {
    if (volume === 0) changeVolume(1);
    else setMuted(!muted);
  };
  useEffect(() => {
    let live = true;
    setMarks([]);
    if (v.linked && v.online && !v.issue) {
      call<Marker[]>("events", [v.id])
        .then((items) => {
          if (live) setMarks(items.slice().sort((a, b) => a.ms - b.ms));
        })
        .catch(() => {
          /* Markers are optional; the video still plays. */
        });
    }
    return () => {
      live = false;
    };
  }, [v.id, v.linked, v.online, v.issue]);
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  useEffect(() => {
    if (blocked) ref.current?.pause();
  }, [blocked]);
  const toggle = useCallback(() => {
    const x = ref.current;
    if (!x || blocked) return;
    if (x.paused) {
      void x.play().catch((e: DOMException) => {
        if (e.name !== "AbortError")
          setPlayerMessage("未能开始播放，请重试或检查视频编码。");
      });
    } else x.pause();
  }, [blocked]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // This is a non-modal preview: never steal Space from the library, text
      // fields, sliders, menus, or buttons (which already handle it natively).
      if (e.key === " " && !blocked && !e.defaultPrevented && !e.isComposing &&
          !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ref.current &&
          e.target instanceof Element && box.current?.closest(".mm-playerWindow")?.contains(e.target) &&
          !(e.target instanceof HTMLElement && e.target.isContentEditable) &&
          !e.target.closest("button,a[href],input,textarea,select,summary,[role=button],[role=slider],[role^=menu],[role=textbox]")) {
        e.preventDefault();
        if (!e.repeat) toggle();
        return;
      }
      if (
        e.key === "Escape" &&
        !blocked &&
        !e.defaultPrevented &&
        !document.fullscreenElement
      )
        close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [blocked, close, toggle]);
  const seek = (t: number) => {
    const el = ref.current;
    if (el && duration && Number.isFinite(t)) {
      el.currentTime = Math.max(0, Math.min(t, duration)) / 1000;
      setMs(el.currentTime * 1000);
    }
  };
  const fullscreen = () => {
    const attempt = document.fullscreenElement
      ? document.exitFullscreen()
      : box.current?.requestFullscreen();
    if (attempt)
      void attempt.catch(() =>
        setPlayerMessage("未能进入全屏，仍可在窗口内播放。"),
      );
  };
  const portrait = training ? training.portrait : matchArtwork(v.game, valAgent ? valAgent.hero : v.hero, undefined, valAgent ? valAgent.heroEn : v.heroEn).portrait;
  return (
    <div className="mm-playerColumns">
      <div className="mm-playerMedia">
      <div
        className="viewer"
        tabIndex={-1}
        ref={box}
        onKeyDown={(e) => {
          if (e.key === "Escape" && document.fullscreenElement) {
            e.stopPropagation();
            document.exitFullscreen();
          }
        }}
      >
        {playable ? (
          <video
            ref={attachVideo}
            src={source(v, "video")}
            autoPlay={!blocked}
            playsInline
            preload="metadata"
            controlsList="nodownload"
            onClick={toggle}
            onDoubleClick={fullscreen}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              setMediaDuration(
                Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : 0,
              );
            }}
            onTimeUpdate={(e) => setMs(e.currentTarget.currentTime * 1000)}
            onPlay={() => {
              setPaused(false);
              setPlayerMessage("");
            }}
            onPause={() => setPaused(true)}
            onError={() =>
              setError("WebView2 无法播放该视频，请检查文件或编码。")
            }
          />
        ) : (
          <div className="videoIssue">
            <TriangleAlert />
            {error || v.issue || "磁盘未连接或原文件已移动"}
            {repair && <><small>可使用正常录像作为参考，尝试重建 MP4 索引；仅另存副本。</small>
              <Button variant="solid" disabled={repairBusy} onClick={repair}>{repairBusy?(repairLabel||"请等待当前任务"):"尝试修复录像"}</Button>{cancelRepair&&<Button onClick={cancelRepair}>取消修复</Button>}</>}

          </div>
        )}
        {playable && (
          <div className="controls">
            <div className="track">
              <input
                type="range"
                aria-label="播放进度"
                min={0}
                max={duration || 1}
                step={1}
                value={pos}
                disabled={!duration}
                style={{
                  backgroundImage:
                    "linear-gradient(90deg,var(--accent) " +
                    (duration ? (pos / duration) * 100 : 0) +
                    "%,#42474e 0)",
                }}
                onChange={(e) => seek(+e.target.value)}
              />
              <div className="mm-playerCueTrack">
              {validMarks.map((m) => (
                <button
                  key={m.type + m.ms}
                  className={"marker " + m.type}
                  style={{ left: (m.ms / duration) * 100 + "%" }}
                  title={markNames[m.type] + " " + clock(m.ms)}
                  onClick={() => seek(m.ms - 1500)}
                />
              ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="icon" onClick={toggle} title="播放或暂停">
                {paused ? <Play /> : <Pause />}
              </Button>
              <Button
                variant="icon"
                title="后退 5 秒"
                onClick={() => seek(ms - 5000)}
              >
                <SkipBack />
              </Button>
              <Button
                variant="icon"
                title="前进 5 秒"
                onClick={() => seek(ms + 5000)}
              >
                <SkipForward />
              </Button>
              <span>
                {clock(pos)} / {duration ? clock(duration) : "—"}
              </span>
              <div className="flex-1" />
              <div className="playerVolume">
                <Button
                  variant="icon"
                  onClick={toggleMute}
                  aria-label={muteLabel}
                  title={muteLabel}
                >
                  {silent ? <VolumeX /> : <Volume2 />}
                </Button>
                <input
                  type="range"
                  aria-label="播放音量"
                  aria-valuetext={volumePercent + "%"}
                  min={0}
                  max={100}
                  step={1}
                  value={volumePercent}
                  onChange={(e) =>
                    changeVolume(e.currentTarget.valueAsNumber / 100)
                  }
                />
                <span aria-hidden="true">{volumePercent}%</span>
              </div>
              <select
                aria-label="播放倍速"
                value={rate}
                onChange={(e) => {
                  if (ref.current) ref.current.playbackRate = +e.target.value;
                  setRate(+e.target.value);
                }}
              >
                {[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((x) => (
                  <option value={x} key={x}>
                    {x}×
                  </option>
                ))}
              </select>
              <Button
                variant="icon"
                title={full ? "退出全屏" : "全屏"}
                onClick={fullscreen}
              >
                {full ? <Minimize /> : <Maximize />}
              </Button>
            </div>
          </div>
        )}
      </div>
      {playerMessage && (
        <p className="playerMessage" role="status">
          {playerMessage}
        </p>
      )}
        {dossier ? (
        <footer className="pv-file">
          <div className="pv-hero"><div className="insPortrait"><Face game={v.game} src={portrait}/></div>
            <div><span className="pv-heroKicker">{training ? "模式代表" : v.game === "lol" ? (skin ? "本场皮肤" : "本场英雄") : "本场特工"}</span><b title={training?.description}>{playerHero}</b></div>
          </div>
          <div className="pv-fileIdentity"><span className="pv-label">录像文件</span><strong>{v.path.split(/[\\/]/).at(-1) || title(v)}</strong>

          <div className="pv-fileMeta"><span>{date(v)}</span><span>{v.w && v.h ? v.w + " × " + v.h : "分辨率未知"}</span>{v.fps && <span>{v.fps} FPS</span>}<span>{size(v.size)}</span><span>{status(v)}</span></div>
          {(v.collection || v.tags.length > 0) && <div className="pv-path">{[v.collection, ...v.tags].filter(Boolean).join(" · ")}</div>}
          <p className="pv-path" title={v.path}>{v.path}</p>
          </div>
            <div className="selectedActions pv-fileButtons">
              <Button variant="icon" onClick={() => run(v.star ? "unstar" : "star", [v.id])} title={v.star ? "取消收藏" : "收藏"}><Heart fill={v.star ? "currentColor" : "none"} /></Button>
              <Button onClick={manage}><Tags/>管理</Button>
              <Button disabled={!v.online} onClick={() => run("show", [v.id])}><FolderOpen/>文件位置</Button>
              <Button disabled={!v.online} onClick={() => run("export", [v.id])}><ArrowDownToLine/>导出</Button>
              {recycle && <Button variant="icon" onClick={recycle} title="移到 Windows 回收站"><Trash2/></Button>}
            </div>
        </footer>
        ) : (
        <div className="mm-playerClipSummary">
          <div className="mm-playerClipActions">
        <div className="titleLine">
          <strong>{title(v)}</strong>
          <Button
            variant="icon"
            className={v.star ? "hearted" : ""}
            aria-label={v.star ? "取消收藏" : "收藏"}
            title={v.star ? "取消收藏" : "收藏"}
            onClick={() => run(v.star ? "unstar" : "star", [v.id])}
          >
            <Heart fill={v.star ? "currentColor" : "none"} />
          </Button>
        </div>
        <div className="subline">
          {date(v)}
          <i />
          {v.h ? v.h + "p" : ""} {v.fps ? v.fps + " FPS" : ""}
          <i />
          {size(v.size)}
        </div>
        <div className="selectedActions">
          {recycle && (
            <Button onClick={recycle} title="移到 Windows 回收站">
              <Trash2 />
              删除录像
            </Button>
          )}
          <Button onClick={manage}>
            <Tags />
            管理
          </Button>

          <Button disabled={!v.online} onClick={() => run("show", [v.id])}>
            <FolderOpen />
            文件位置
          </Button>
          <Button disabled={!v.online} onClick={() => run("export", [v.id])}>
            <ArrowDownToLine />
            导出
          </Button>
        </div>
          </div>
        <div className="eventList clipDetails">
          <div className="titleLine">
            <h3>文件信息</h3>
            <span>{status(v)}</span>
          </div>
          <span>
            {v.w ? v.w + " × " + v.h + "　" : ""}
            {[v.collection, ...v.tags].filter(Boolean).join(" · ")}
          </span>
          <p title={v.path}>{v.path}</p>
        </div>
        </div>
        )}
      </div>
      <div className={dossier ? "pv-detailsColumn" : "pv-detailsColumn pv-classicBackdrop"}>
      <div className={dossier ? "inspectBody pv-dossier" : "inspectBody"}
        role={dossier ? "complementary" : undefined} aria-label={dossier ? "对局资料" : undefined}
        data-recording-game={dossier ? v.game : undefined}>
        {dossier ? <>
        <div className="pv-cover">
          <div className="pv-coverArt" aria-hidden="true">{poster}</div>
          {!poster && <span className="pv-coverEmpty">暂无英雄海报</span>}
          <div className="pv-gameLabel"><i/>{games[v.game]}</div>

        </div>
        <div className="pv-scoreline">
          <div><label>{rangeResult ? "训练总时长" : "对局结果"}</label><b className={won == null ? "" : won ? "pv-won" : "pv-lost"}>{rangeResult ? rangeTime : won==null?"未知":won?"胜利":"失败"}{score && <small title={matchScoreTitle(v.game)}>{score}</small>}</b></div>
          {!rangeResult && <div><label>K / D / A</label><b>{kda ?? "—"}</b></div>}
        </div>
        <dl className="pv-facts">
          <dt>账号</dt><dd>{account(v)}</dd>
          <dt>地图</dt><dd>{v.map || "未识别"}</dd>
          <dt>模式</dt><dd>{v.mode || "未记录"}</dd>
          {v.metadataIssue && <><dt>资料提示</dt><dd>{v.metadataIssue}（不影响播放）</dd></>}
        </dl>
        </> : (
        <div className="eventList">
          <div className="titleLine">
            <h3>对局信息</h3>
            <span>{games[v.game]}</span>
          </div>
          <div className="infoHero">
            <div className="insPortrait">
              <Face game={v.game} src={portrait} />
            </div>
            <div className="metaTitle">
              <b title={training?.description}>{playerHero}</b>
              <span>
                {rangeResult ? null : kda ?? "未记录战绩"}
              </span>
            </div>
            <span
              className={
                won == null ? "unknown" : won ? "positive" : "negative"
              }
            >
              {rangeResult ? rangeTime : won == null ? "胜负未确认" : won ? "胜利" : "失败"}
              {score && <>{" "}<small className="score" title={matchScoreTitle(v.game)}>{score}</small></>}
            </span>
          </div>
          <dl className="infoGrid">
            {valorantSourceText(v) && <><dt>资料来源</dt><dd>{valorantSourceText(v)}</dd></>}
            <dt>账号</dt>
            <dd>{account(v)}</dd>
            <dt>地图</dt>
            <dd>{v.map || "未识别"}</dd>
            <dt>模式</dt>
            <dd>{v.mode || "未记录"}</dd>
            {v.metadataIssue && <><dt>资料提示</dt><dd>{v.metadataIssue}（不影响播放）</dd></>}
          </dl>
        </div>
        )}
        {validMarks.length > 0 && playable && (
          <div className="eventList mm-playerHighlights">
            <div className="titleLine">
              <h3>候选事件{dossier && <em>{validMarks.length}</em>}</h3>
              {!dossier && <span>提前 1.5 秒定位</span>}
            </div>
            <div className="events" style={{ "--mm-event-clock": clock(duration).length + "ch" } as CSSProperties}>
              {validMarks.map((m, i) => (
                <button
                  key={m.type + m.ms}
                  onClick={() => seek(m.ms - 1500)}
                  className={
                    pos >= Math.max(0, m.ms - 1500) &&
                    (i === validMarks.length - 1 ||
                      pos < validMarks[i + 1].ms - 1500)
                      ? "at"
                      : ""
                  }
                  title={"跳转到 " + clock(Math.max(0, m.ms - 1500))}
                >
                  <span>{clock(m.ms)}</span>
                  <span className="pv-eventAxis" aria-hidden="true"><i /></span>
                  <b>{markNames[m.type]}</b>
                  <Play />
                </button>
              ))}
            </div>
            {dossier && <div className="pv-eventHint"><Play size={11} aria-hidden="true"/>点击事件，提前 1.5 秒播放</div>}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
