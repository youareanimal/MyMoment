import * as Dialog from "@radix-ui/react-dialog";
import { markNames } from "./model";
import { matchArtwork } from "./game-art";
import { cva, type VariantProps } from "class-variance-authority";
import { twMerge } from "tailwind-merge";
import { Slot } from "@radix-ui/react-slot";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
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
}: {
  name: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className={"modal " + (wide ? "wide" : "")}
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
export function Logo() {
  return (
    <div className="brand flex items-center">
      <svg viewBox="0 0 32 30" width="31" height="30" fill="currentColor">
        <path d="M1 26V4h5l7.8 10.6-3.6 5L6 13.8V26zm7.5 0L25 4h5v22h-5V13L15 26z" />
      </svg>
      MyMoment
    </div>
  );
}
export function Glyph({ game }: { game: Game }) {
  return (
    <span className={"glyph " + game} role="img" aria-label={games[game]}>
      <span className="gameIconFallback" aria-hidden="true">
        {game === "lol" ? "英" : "瓦"}
      </span>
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
  open: () => void;
  toggle: () => void;
  star: () => void;
}) {
  const [bad, setBad] = useState(false);
  const portrait = v.game === "lol"
    ? matchArtwork(v.game, v.hero, undefined, v.heroEn).portrait
    : undefined;
  return (
    <article
      className={"card " + (selected ? "selected " : "") + (grouped ? "matchClip" : "")}
      data-game={v.game}
      data-linked={v.linked}
      onClick={batch ? toggle : open}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget)
          (batch ? toggle : open)();
      }}
    >
      <div className="frame">
        {v.online && !v.issue && !bad ? (
          <img
            src={source(v, "cover")}
            onError={() => setBad(true)}
            alt=""
            loading="lazy"
            decoding="async"
          />
        ) : (
          <span className="fallback">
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
              onError={(event) => { event.currentTarget.hidden = true; }}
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
        {!grouped && v.won != null && (
          <span className={"result " + (v.won ? "win" : "loss")}>
            {v.won ? "胜利" : "失败"}
          </span>
        )}
        <span className="duration">
          {v.duration ? clock(v.duration) : status(v)}
        </span>
      </div>
      <div className="caption">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate">{grouped ? v.kind || "对局片段" : title(v)}</h3>
          {grouped && <span className="clipResolution">{v.h ? v.h + "p" : size(v.size)}</span>}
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
  v,
  run,
  close,
  manage,
  recycle,
}: {
  v: Video;
  run: (op: string, ids: number[], value?: string) => void;
  close: () => void;
  manage: () => void;
  recycle?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null),
    box = useRef<HTMLDivElement>(null);
  const [marks, setMarks] = useState<Marker[]>([]),
    [ms, setMs] = useState(0),
    [paused, setPaused] = useState(true),
    [rate, setRate] = useState(1),
    [full, setFull] = useState(false),
    [muted, setMuted] = useState(false),
    [volume, setVolume] = useState(readPlaybackVolume),
    [error, setError] = useState("");
  const playable = v.online && !v.issue && !error;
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
    if (v.linked)
      call<Marker[]>("events", [v.id])
        .then(setMarks)
        .catch(() => setMarks([]));
    const change = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, [v.id]);
  const toggle = () => {
    const x = ref.current;
    if (x)
      x.paused ? x.play().catch(() => setError("无法播放此文件")) : x.pause();
  };
  const seek = (t: number) => {
    if (ref.current) {
      ref.current.currentTime = Math.max(0, Math.min(t, v.duration)) / 1000;
      setMs(ref.current.currentTime * 1000);
    }
  };
  const fullscreen = () => {
    if (!document.fullscreenElement)
      box.current
        ?.requestFullscreen()
        .catch(() => setError("全屏请求未获允许"));
    else document.exitFullscreen();
  };
  return (
    <Modal wide close={close} name={title(v)}>
      <div
        className="viewer"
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
            autoPlay
            controlsList="nodownload"
            onClick={toggle}
            onDoubleClick={fullscreen}
            onTimeUpdate={(e) => setMs(e.currentTarget.currentTime * 1000)}
            onPlay={() => setPaused(false)}
            onPause={() => setPaused(true)}
            onError={() =>
              setError("WebView2 无法播放该视频，请检查文件或编码。")
            }
          />
        ) : (
          <div className="videoIssue">
            <TriangleAlert />
            {error || v.issue || "磁盘未连接或原文件已移动"}
          </div>
        )}
        {playable && (
          <div className="controls">
            <div className="track">
              <input
                type="range"
                aria-label="播放进度"
                min={0}
                max={v.duration}
                step={5}
                value={Math.min(ms, v.duration)}
                style={{
                  background:
                    "linear-gradient(90deg,var(--accent) " +
                    (ms / v.duration) * 100 +
                    "%,#42474e 0)",
                }}
                onChange={(e) => seek(+e.target.value)}
              />
              {marks.map((m) => (
                <button
                  key={m.type + m.ms}
                  className={"marker " + m.type}
                  style={{ left: (m.ms / v.duration) * 100 + "%" }}
                  title={markNames[m.type] + " " + clock(m.ms)}
                  onClick={() => seek(m.ms - 1500)}
                />
              ))}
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
                {clock(ms)} / {clock(v.duration)}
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
              <Button variant="icon" title="全屏" onClick={fullscreen}>
                {full ? <Minimize /> : <Maximize />}
              </Button>
            </div>
          </div>
        )}
      </div>
      <div className="detail">
        <div className="flex items-center gap-2 flex-wrap">
          <Glyph game={v.game} />
          <b>{games[v.game]}</b>
          <span>{account(v)}</span>
          <span>{date(v)}</span>
          <span>
            {v.w ? v.w + " × " + v.h : ""} {v.fps ? v.fps + " FPS" : ""}
          </span>
          <span>{size(v.size)}</span>
          <span>{status(v)}</span>
        </div>
        <div className="flex gap-2 items-center flex-wrap">
          <span>
            {[
              v.hero,
              v.map,
              v.mode,
              v.won == null
                ? v.game === "lol" && v.hero
                  ? "胜负未确认"
                  : ""
                : v.won
                  ? "胜利"
                  : "失败",
              v.kills != null
                ? "KDA " + [v.kills, v.deaths, v.assists].join("/")
                : "",
              v.collection,
              ...v.tags,
            ]
              .filter(Boolean)
              .join("  ·  ")}
          </span>
          {marks.length > 0 && (
            <span className="accent">
              {marks.length} 个候选事件 · 跳转提前 1.5 秒
            </span>
          )}
        </div>
        <p title={v.path}>{v.path}</p>
        <div className="flex gap-2">
          <Button onClick={() => run(v.star ? "unstar" : "star", [v.id])}>
            <Heart fill={v.star ? "currentColor" : "none"} />
            {v.star ? "已收藏" : "收藏"}
          </Button>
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
          <div className="flex-1" />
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
    </Modal>
  );
}
