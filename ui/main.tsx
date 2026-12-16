import { createRoot } from "react-dom/client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDownToLine,
  Check,
  ChevronRight,
  CircleUserRound,
  Clapperboard,
  Copy,
  Database,
  EyeOff,
  Film,
  Folder,
  FolderPlus,
  HardDrive,
  Heart,
  LayoutGrid,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  SquareCheckBig,
  Tags,
  TriangleAlert,
  X,
  Layers3,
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
  matchGroup,
  matchIdentity,
  takeWholeGroups,
  newestMatchGroups,
  type FacetKey,
  facetKeys,
  facetValue,
} from "./model";
import { Button, Modal, Card, Player, Glyph, Logo } from "./components";
import { matchArtwork } from "./game-art";
import { RecordingSettings } from "./recording-settings";
import "./style.css";
const sections: Record<string, [string, LucideIcon]> = {
  all: ["全部录像", LayoutGrid],
  star: ["我的收藏", Heart],
  dup: ["重复录像", Copy],
  bad: ["异常文件", TriangleAlert],
  offline: ["离线录像", HardDrive],
  hidden: ["已隐藏", EyeOff],
  storage: ["存储管理", Database],
  settings: ["设置中心", Settings2],
};
const initials = {
  collections: [],
  items: [],
  sources: [],
  prefs: {},
  moves: [],
} as Library;
const locale = (n: number) => n.toLocaleString("en-US");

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
  const showClips = !compact || expanded;
  const kinds = new Map<string, number>();
  if (compact) {
    const labels: Record<string, string> = {
      击杀集锦: "击杀", 精彩团战: "团战", 高光时刻: "高光", 对局录像: "整局",
    };
    for (const item of items) {
      const key = labels[item.kind] ?? (item.kind || "其他");
      kinds.set(key, (kinds.get(key) ?? 0) + 1);
    }
  }
  const kindSummary = [...kinds].map(([kind, count]) => kind + " " + count).join(" · ");
  const identity = matchIdentity(items[0]);
  const details = identity ? matchDetails(items) : undefined;
  const time = details?.time === undefined ? undefined : new Date(details.time);
  const game = items[0].game;
  const { portrait, backdrop } = matchArtwork(
    game,
    details?.hero,
    details?.map,
    details?.heroEn,
  );
  const heading = details?.hero || (identity ? "已关联对局" : "未关联对局");
  const headingHint =
    identity && !identity.synthetic
      ? "对局 #" + identity.id.toUpperCase()
      : heading;
  const fields: [string, React.ReactNode][] = [
    ["K/D/A", details?.kda],
    [
      "时间",
      time ? (
        <time dateTime={time.toISOString()}>
          {time.toLocaleString("sv-SE").slice(0, 16)}
        </time>
      ) : undefined,
    ],
    ["模式", details?.mode],
  ];
  const visibleFacts = fields.filter(([, value]) => value !== undefined);
  const outcome =
    details?.won === undefined ? "胜负未确认" : details.won ? "胜利" : "失败";
  return (
    <section
      className={
        "accountMatch" +
        (identity ? "" : " unmatched") +
        (compact ? " compactMatch" : "")
      }
      data-game={game}
      data-expanded={showClips}
    >
      <div className="matchBanner">
        {backdrop && (
          <img
            className="matchMapArt"
            key={backdrop}
            src={backdrop}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={(e) => {
              e.currentTarget.hidden = true;
            }}
          />
        )}
        <div className="matchBannerBody">
          <span className="matchEmblem" aria-hidden="true">
            {identity ? <Glyph game={game} /> : <Clapperboard />}
            {portrait && (
              <img
                className="matchPortrait"
                key={portrait}
                src={portrait}
                alt=""
                width={96}
                height={96}
                loading="lazy"
                decoding="async"
                draggable={false}
                onError={(e) => {
                  e.currentTarget.hidden = true;
                }}
              />
            )}
          </span>
          <div className="matchHeaderContent">
            <div className="matchHead">
              <div className="matchHeading">
                <h3 title={headingHint}>{heading}</h3>
              </div>
            </div>
            {identity ? (
              visibleFacts.length > 0 && (
                <dl className="matchFacts">
                  {visibleFacts.map(([key, value]) => (
                    <div key={key} title={key}>
                      <dt className="sr-only">{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              )
            ) : (
              <p className="matchMissing">
                未能确认所属对局，作为独立录像显示。
              </p>
            )}
          </div>
          <div className="matchBannerMeta">
            <div className="matchBadges">
              {identity && (
                <span className="matchVerdict">
                  <span
                    className={
                      "matchOutcome " +
                      (details?.won === undefined
                        ? "unconfirmed"
                        : details.won
                          ? "win"
                          : "loss")
                    }
                    title={outcome}
                  >
                    {outcome}
                  </span>
                  {details?.score && (
                    <span className="matchScore" title="我方 : 对方">
                      <span className="sr-only">我方 : 对方比分 </span>
                      {details.score}
                    </span>
                  )}
                </span>
              )}
              <span className="matchCount" title={kindSummary || undefined}>
                {compact && identity && kindSummary
                  ? kindSummary
                  : locale(items.length) + " 条录像"}
              </span>
            </div>
            {details?.map ? (
              <span className="matchMapTitle" title={details.map}>
                {details.map}
              </span>
            ) : identity && (
              <span className="matchMapTitle mapUnconfirmed">地图未确认</span>
            )}
          </div>
        </div>
        {compact && (
          <button
            type="button"
            className="matchExpand"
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
            title={showClips ? "收起录像" : "展开录像"}
            onClick={toggle}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={clipListId} hidden={!showClips}>
        {showClips && <div className="cards">{items.map((v) => card(v, !!identity))}</div>}
      </div>
    </section>
  );
}

function AccountSection({
  videos,
  hideHeading,
  compact,
  expandedMatches,
  toggleMatch,
  card,
}: {
  videos: Video[];
  hideHeading: boolean;
  compact: boolean;
  expandedMatches: ReadonlySet<string>;
  toggleMatch: (key: string, items: Video[]) => void;
  card: (v: Video, grouped?: boolean) => React.ReactNode;
}) {
  const [first] = videos;
  const matches = useMemo(() => newestMatchGroups(videos), [videos]);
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
      {matches.map(({ key, items }) => (
        <MatchSection
          key={key}
          items={items}
          compact={compact}
          expanded={expandedMatches.has(key)}
          toggle={() => toggleMatch(key, items)}
          card={card}
        />
      ))}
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

function App() {
  const [lib, setLib] = useState<Library>(initials),
    [busy, setBusy] = useState(""),
    [toast, setToast] = useState(""),
    [report, setReport] = useState<Report>();
  const [records, setRecords] = useState<Recording[] | null>(null);
  const [page, setPage] = useState("all"),
    [game, setGame] = useState<Game | "">(""),
    [search, setSearch] = useState(""),
    [compact, setCompact] = useState(false),
    [expandedMatches, setExpandedMatches] = useState<Set<string>>(
      () => new Set(),
    );
  const [filters, setFilters] = useState(prefs),
    [filtersOpen, setFiltersOpen] = useState(false),
    [dialog, setDialog] = useState(""),
    [val, setVal] = useState(""),
    [view, setView] = useState(0),
    [selection, setSelection] = useState<number[]>([]),
    [batch, setBatch] = useState(false),
    [limit, setLimit] = useState(48);
  const working = useRef(false),
    searchBox = useRef<HTMLInputElement>(null),
    filterToggle = useRef<HTMLButtonElement>(null),
    filterPane = useRef<HTMLElement>(null),
    scroll = useRef<HTMLElement>(null),
    sentinel = useRef<HTMLDivElement>(null);
  const selected = new Set(selection),
    all = lib.items,
    visible = all.filter((v) => !v.hidden && v.online),
    normal = visible.filter((v) => !v.issue),
    current = all.find((v) => v.id === view);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const v of visible)
      if (v.hash) c.set(v.hash, (c.get(v.hash) || 0) + 1);
    return c;
  }, [lib]);
  const collections = lib.collections;
  const pages: Record<string, Video[]> = {
    all: normal,
    star: normal.filter((v) => v.star),
    dup: visible.filter((v) => (counts.get(v.hash) || 0) > 1),
    bad: visible.filter((v) => v.issue),
    offline: all.filter((v) => !v.hidden && !v.online),
    hidden: all.filter((v) => v.hidden),
  };
  const list =
    pages[page] || normal.filter((v) => v.collection === page.slice(2));
  const heading =
    page === "all" && game ? games[game] : sections[page]?.[0] || page.slice(2);
  const gameScope = game ? list.filter((v) => v.game === game) : list;
  const scope = filters.account
    ? gameScope.filter((v) => v.game + v.account === filters.account)
    : gameScope;
  const filtered = scope.filter((v) => testFilter(v, filters, search));
  const duplicated = page === "dup";
  if (duplicated) {
    filtered.sort(
      (a, b) => a.hash.localeCompare(b.hash) || stamp(b) - stamp(a),
    );
  }
  const grouped = groupVideos(
    filtered,
    duplicated ? (v) => v.hash : accountGroup,
  );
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
    }
  };
  const clearBatch = () => {
    setBatch(false);
    setSelection([]);
  };
  const resetFilters = () =>
    setFilters((f) => ({ ...prefs, account: f.account }));
  const clear = () => {
    setSearch("");
    resetFilters();
    clearBatch();
  };
  const go = (p: string, nextGame: Game | "" = "") => {
    setPage(p);
    setSearch("");
    setFilters(prefs);
    clearBatch();
    setGame(nextGame);
    setDialog("");
  };
  const reload = async () => setLib(await call<Library>("library"));
  useEffect(() => {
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
    if (working.current) {
      if (!silent) setToast("请等待当前任务完成");
      return;
    }
    working.current = true;
    const titles: Record<string, string> = {
      scan: "正在更新录像库",
      duplicates: "正在核对文件内容",
      export: "正在复制录像",
      archive: "正在归档",
      source: "正在导入目录",
      archiveDir: "选择归档目录",
      relocate: "正在核对和迁移整目录",
      undoMove: "正在恢复原目录",
    };
    setBusy(titles[op] || "正在更新");
    try {
      const result = await call<any>(op, ids, value);
      if (result === null) return;
      if (op === "scan" || op === "source" || op === "removeSource") {
        const r = result as Report;
        setReport(r);
        if (!silent)
          setToast(
            "索引已更新 · " +
              locale(r.total) +
              " 个文件，复用 " +
              locale(r.reused) +
              " 条",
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
            " 组 · " +
            result.files +
            " 个文件 · 重复占用 " +
            size(result.bytes),
        );
      } else if (op === "archive" || op === "export") {
        setToast("已复制 " + result + " 个文件，原件保留");
        return;
      } else if (op === "trash" || op === "hide" || op === "restore") {
        setView(0);
        clearBatch();
        setToast(
          op === "hide"
            ? "已移出录像库，可从“已隐藏”恢复"
            : op === "restore"
              ? "已恢复索引"
              : "已移到回收站",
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
      setToast(String(error));
      if (op === "relocate" || op === "undoMove")
        await reload().catch(() => {});
      console.error("MyMoment", String(error));
    } finally {
      setBusy("");
      working.current = false;
    }
  }
  useEffect(() => {
    reload()
      .catch(() => setToast("本地索引暂时不可用"))
      .finally(() => run("scan", [], "", true));
    let ticks = 0,
      pending = 0;
    const timer = window.setInterval(async () => {
      ticks++;
      if (working.current) return;
      if (await call<boolean>("dirty")) pending = Date.now() + 3800;
      if ((pending && Date.now() > pending) || ticks >= 75) {
        ticks = 0;
        pending = 0;
        void run("scan", [], "", true);
      }
    }, 2400);
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchBox.current?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      clearInterval(timer);
      document.removeEventListener("keydown", key);
    };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4800);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    setLimit(48);
    scroll.current?.scrollTo(0, 0);
    setSelection([]);
    setExpandedMatches(new Set());
  }, [search, page, game, filters, compact]);
  useEffect(() => {
    if (!sentinel.current) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es[0].isIntersecting)
          setLimit((k) => Math.max(k, duplicateClips) + 48);
      },
      { root: scroll.current, rootMargin: "350px" },
    );
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [page, limit, filtered.length, duplicateClips]);
  const open = (name: string) => {
    setDialog(name);
    setVal("");
  };
  useEffect(() => {
    if (filtersOpen) filterPane.current?.focus({ preventScroll: true });
  }, [filtersOpen]);

  const closeFilters = () => {
    setFiltersOpen(false);
    filterToggle.current?.focus({ preventScroll: true });
  };
  const activeFilters = (Object.entries(filters) as [keyof Filters, string][]).filter(
    ([key, value]) => key !== "account" && value,
  );
  const fcount = activeFilters.length;
  const ids = current ? [current.id] : selection;
  const field = (k: keyof Filters, value: string) =>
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
  const nav = (p: string) => {
    const [label, I] = sections[p] || [p.slice(2), Folder];
    const active = page === p && (p !== "all" || !game);
    return (
      <button
        className={"nav " + (active ? "active" : "")}
        aria-current={active ? "page" : undefined}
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
  const accs = Array.from(
    new Map(
      gameScope.map((v) => [
        v.game + v.account,
        [
          v.game + v.account,
          game ? account(v) : games[v.game] + " · " + account(v),
        ] as [string, string],
      ]),
    ).values(),
  );
  const accountLabel = filters.account
    ? (accs.find(([key]) => key === filters.account)?.[1] ?? "所选账号")
    : "全部账号";
  const scopeLabel =
    game || !filters.account
      ? [game ? games[game] : "全部游戏", accountLabel].join(" · ")
      : accountLabel;
  const total = summary(visible);
  const canRecycle = (v: Video) => v.online && !v.hidden && !v.issue;
  const recycle = (v: Video) => {
    if (canRecycle(v)) void run("trash", [v.id]);
  };
  const selectedForRecycle =
    batch && selection.length === 1
      ? batchClips.find((v) => v.id === selection[0] && canRecycle(v))
      : undefined;
  const card = (v: Video, grouped = false) => (
    <Card
      key={v.id + "-" + v.mtime}
      v={v}
      grouped={grouped}
      selected={selected.has(v.id)}
      batch={batch}
      toggle={() =>
        setSelection(
          selected.has(v.id)
            ? selection.filter((i) => i !== v.id)
            : [...selection, v.id],
        )
      }
      open={() => (page === "hidden" ? run("restore", [v.id]) : setView(v.id))}
      star={() => run(v.star ? "unstar" : "star", [v.id])}
    />
  );

  const filterLabel = (key: keyof Filters, value: string) => {
    switch (key) {
      case "win": return value === "true" ? "胜利" : "失败";
      case "favorite": return value === "true" ? "已收藏" : "未收藏";
      case "duration": return ({ "1": "1 分钟以内", "2": "1 至 5 分钟", "3": "5 分钟以上" } as Record<string, string>)[value] ?? value;
      case "from": return "开始 " + value;
      case "to": return "结束 " + value;
      default: return value;
    }
  };
  const accountPicker = (
    <label className="sort accountPicker">
      <CircleUserRound aria-hidden="true" />
      <select
        aria-label="选择账号"
        value={filters.account}
        onChange={(e) => field("account", e.target.value)}
      >
        <option value="">全部账号</option>
        {accs.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  const gameSegments = (
    <div className="seg">
      {(["", "lol", "val"] as const).map((g) => (
        <button
          className={game === g ? "chosen" : ""}
          key={g}
          onClick={() => {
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
          {g && <Glyph game={g} />}
          {g ? games[g] : "全部游戏"}
        </button>
      ))}
    </div>
  );
  const filterButton = (
    <Button
      ref={filterToggle}
      variant={fcount ? "solid" : "default"}
      className={
        filtersOpen ? "filterToggle expanded" : "filterToggle"
      }
      aria-expanded={filtersOpen}
      aria-controls={filtersOpen ? "video-filters" : undefined}
      onClick={() =>
        filtersOpen ? closeFilters() : setFiltersOpen(true)
      }
    >
      <SlidersHorizontal />
      筛选{fcount ? " · " + fcount : ""}
    </Button>
  );
  return (
    <div className="shell">
      <aside>
        <Logo />
        <div className="navScroll">
          <h4>录像库</h4>
          <div className="libraryNav">
            {nav("all")}
            <div
              className="gameNav"
              role="group"
              aria-label="全部录像的游戏子条目"
            >
              {(["lol", "val"] as const).map((g) => {
                const active = page === "all" && game === g;
                return (
                  <button
                    className={"nav gameNavItem" + (active ? " active" : "")}
                    data-game={g}
                    aria-current={active ? "page" : undefined}
                    key={g}
                    onClick={() => go("all", g)}
                  >
                    <Glyph game={g} />
                    <span className="flex-1 truncate text-left">
                      {games[g]}
                    </span>
                    <small>
                      {locale(normal.filter((v) => v.game === g).length)}
                    </small>
                  </button>
                );
              })}
            </div>
          </div>
          {["star", "dup", "bad", "offline", "hidden"].map(nav)}
          <h4>
            我的分类
            <button title="创建分类" onClick={() => open("new")}>
              <Plus />
            </button>
          </h4>
          {collections.length ? (
            collections.map((c) => nav("c:" + c))
          ) : (
            <button className="nav" onClick={() => open("new")}>
              <FolderPlus />
              创建分类
            </button>
          )}
        </div>
        <div className="asideFoot">
          {nav("storage")}
          {nav("settings")}
          <button className="usage" onClick={() => go("storage")}>
            <div className="flex items-center justify-between">
              <span>本地录像</span>
              <b>{size(total)}</b>
            </div>
            <div className="meter">
              <i
                style={{
                  width:
                    (total
                      ? (summary(visible.filter((v) => v.game === "lol")) /
                          total) *
                        100
                      : 0) + "%",
                }}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="dot">英雄联盟</span>
              <span className="dot valDot">无畏契约</span>
            </div>
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header>
          <div className="search">
            <Search />
            <input
              ref={searchBox}
              value={search}
              onChange={(e) => {
                if (["settings", "storage"].includes(page)) setPage("all");
                setSearch(e.target.value);
              }}
              placeholder="搜索英雄、地图、模式或标签…"
            />
            {search ? (
              <button title="清空" onClick={() => setSearch("")}>
                <X />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </div>
          <div className="flex-1" />
          <span className="sync">
            {busy ? (
              <>
                <LoaderCircle className="spin" />
                {busy}
              </>
            ) : report ? (
              <>
                <CheckCheck />
                已同步
              </>
            ) : null}
          </span>
          <Button
            variant="icon"
            title="刷新录像库"
            disabled={!!busy}
            onClick={() => run("scan")}
          >
            <RefreshCw className={busy ? "spin" : ""} />
          </Button>
          <Button variant="solid" onClick={() => open("add")}>
            <Plus />
            添加目录
          </Button>
        </header>
        <main ref={scroll}>
          <div
            className={"pageTitle" + (page === "all" ? " unifiedLibraryToolbar" : "")}
            data-game={page === "all" && game ? game : undefined}
          >
            <h1>
              {page === "all" && game && <Glyph game={game} />}
              {heading}
            </h1>
            {!["storage", "settings"].includes(page) && (
              <>
                {page === "all" && accountPicker}
                {page === "all" ? (
                  <span className="libraryCounts">
                    {locale(new Set(filtered.filter((v) => matchIdentity(v)).map(matchGroup)).size)} 局 · {locale(filtered.length)} 条
                  </span>
                ) : <span className="counter">{locale(filtered.length)}</span>}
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
                {page === "dup" && (
                  <Button disabled={!!busy} onClick={() => run("duplicates")}>
                    <Copy />
                    检查重复
                  </Button>
                )}
                {page !== "dup" && (
                  <Button
                    variant="quiet"
                    className={compact ? "on" : ""}
                    aria-pressed={compact}
                    title={compact ? "返回完整录像视图" : "将各对局的录像折叠"}
                    onClick={() => setCompact((active) => !active)}
                  >
                    <Layers3 />
                    紧凑模式
                  </Button>
                )}
                <Button
                  variant={batch ? "solid" : "default"}
                  onClick={() => (batch ? clearBatch() : setBatch(true))}
                >
                  <SquareCheckBig />
                  {batch ? "完成选择" : "批量管理"}
                </Button>
                {page === "all" && filterButton}
              </>
            )}
          </div>
          {page === "settings" ? (
            <div className="panelList">
              <section>
                <h2>录像来源</h2>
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
                <Button onClick={() => open("add")}>
                  <FolderPlus />
                  添加目录
                </Button>
              </section>
              <RecordingSettings records={records} />
              <section>
                <h2>副本归档</h2>
                <p>
                  按照游戏和年月复制到归档目录，遇到同名文件停止。保留原录像和官方关联。
                </p>
                <div className="settingRow">
                  <span className="flex-1 truncate">
                    {lib.prefs.archive || "尚未设置归档目录"}
                  </span>
                  <Button onClick={() => run("archiveDir")}>选择目录</Button>
                </div>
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
              <footer>
                MyMoment 0.2.6　·　Your games. Your moments. One place.
              </footer>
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
                        onClick={() => {
                          go("all");
                          setGame(g);
                        }}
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
                  一一核对。不会删除任何副本。
                </p>
                <div className="settingRow">
                  <div className="flex-1">
                    {Array.from(counts.values()).filter((n) => n > 1).length} 组
                    · {pages.dup.length} 个重复文件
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
                  打开一条录像，选择「管理 → 迁移整个录像目录」。仅支持本地 NTFS
                  上只含 MP4 和 JPEG 的独立对局或 record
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
                <div className="activeVideoFilters" role="group" aria-label="当前筛选">
                  <span>当前筛选</span>
                  {activeFilters.map(([key, value]) => {
                    const label = filterLabel(key, value);
                    return (
                      <button key={key} type="button" title={label} aria-label={"移除筛选：" + label}
                        onClick={() => field(key, "")}>
                        <span>{label}</span><X aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="recordingLayout">
                {filtersOpen && (
                  <section
                    id="video-filters"
                    className="videoFilters"
                    ref={filterPane}
                    tabIndex={-1}
                    aria-labelledby="video-filter-title"
                    onKeyDown={(e) => {
                      if (!e.defaultPrevented && e.key === "Escape") {
                        e.preventDefault();
                        closeFilters();
                      }
                    }}
                  >
                    <div className="videoFilterHead">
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
                    <div className="videoFilterScroll">
                      <p className="facetCaption">数字为当前范围内的录像数。</p>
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
                            options("account", "游戏账号", accs)}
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
                    <div className="videoFilterFoot">
                      <span role="status">
                        显示 {locale(filtered.length)} / {locale(scope.length)}{" "}
                        条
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
                    <p className="hint">
                      这些文件可能尚未录制完成或缺少媒体索引。MyMoment
                      不会尝试修复或删除原件。
                    </p>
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
                              onClick={() => recycle(selectedForRecycle)}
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
                          <Button onClick={() => open("add")}>
                            添加录像目录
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
                        <div className="cards">{items.map((v) => card(v))}</div>
                      </div>
                    ))
                  ) : (
                    grouped.map(({ key, items }) => (
                      <AccountSection
                        key={
                          page + ":" + key + (compact ? ":compact" : ":regular")
                        }
                        videos={items}
                        hideHeading={page === "all" && !!filters.account}
                        compact={compact}
                        expandedMatches={expandedMatches}
                        toggleMatch={toggleMatch}
                        card={card}
                      />
                    ))
                  )}
                  {duplicatePage && filtered.length > duplicateClips && (
                    <div ref={sentinel} className="sentinel" />
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
      {current && !dialog && (
        <Player
          v={current}
          close={() => setView(0)}
          manage={() => open("manage")}
          recycle={
            !busy && canRecycle(current) ? () => recycle(current) : undefined
          }
          run={run}
        />
      )}
      {dialog === "add" && (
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
      {dialog === "manage" && (
        <Modal name={"管理 " + ids.length + " 条录像"} close={() => open("")}>
          <div className="manage">
            {current && (
              <p>
                当前分类　{current.collection || "未分类"}　·　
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
              placeholder="输入标签、分类名称或账号别名"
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
                添加标签
              </Button>
              <Button
                onClick={() => {
                  run("collection", ids, val);
                  open("");
                }}
              >
                <Folder />
                {val.trim() ? "设为分类" : "移出分类"}
              </Button>
              {current?.account && (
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
          </div>
        </Modal>
      )}
      {["hide", "archive"].includes(dialog) && (
        <Modal
          name={dialog === "archive" ? "复制归档" : "仅移除录像索引？"}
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
