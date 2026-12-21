type PlaybackPhase = "queued" | "cache" | "metadata" | "download" | "retry" | "ready" | "failed";

const reasonText = {
  dns: "无法解析素材服务器地址",
  timeout: "连接或下载超时",
  network: "无法连接素材服务器",
  not_found: "素材服务器没有这张图",
  forbidden: "素材服务器拒绝请求（HTTP 403）",
  upstream: "素材服务器暂时无法提供图片",
  metadata: "未能读取素材资料",
  skin_metadata: "未能读取皮肤或父皮肤资料",
  version_metadata: "未能读取游戏资源版本",
  offline_cache_miss: "本地缓存中没有这张图，当前设置不联网",
  queue_busy: "素材加载队列已满",
  invalid_image: "服务器返回的内容不是可用图片",
  unavailable: "未获得可用图片",
} as const;

type Reason = keyof typeof reasonText;
export type ArtworkRequest = { key: string; version: number; localOnly: boolean };
export type ArtworkStatus = ArtworkRequest & { phase: PlaybackPhase; reason?: Reason; revision: number };
export type ArtworkCandidate = { src: string; label: string };
type LayerState = "pending" | "ready" | "failed";

export function artworkCandidates(game: "lol" | "val", {
  skin, base, full, preview, alternate, portrait,
}: {skin?: string; base?: string; full?: string; preview?: string; alternate?: string; portrait?: string}): ArtworkCandidate[] {
  const sources: readonly [string | undefined, string][] = game === "lol"
    ? [[skin, "皮肤海报"], [base, "默认英雄海报"], [portrait, "英雄头像"]]
    : [[full, "英雄海报"], [preview, "预览海报"], [alternate, "备用英雄海报"], [portrait, "英雄头像"]];
  return sources.flatMap(([src, label], i) => src && sources.findIndex(([first]) => first === src) === i
    ? [{src, label}] : []);
}

export function artworkPresentation(candidates: readonly ArtworkCandidate[], active: string | undefined,
  portrait: string | undefined, avatarVisible: boolean, avatarOnly: boolean) {
  return {
    chain: avatarOnly ? (portrait ? [{src: portrait, label: "英雄头像"}] : []) : candidates,
    currentSrc: avatarVisible ? portrait : active,
  };
}

const phaseText = {
  queued: "等待素材下载队列",
  cache: "正在检查本地缓存",
  metadata: "正在读取素材资料",
  download: "正在下载素材",
  retry: "请求暂缓",
  ready: "正在显示图片",
  failed: "未获得可用图片",
} satisfies Record<PlaybackPhase, string>;

export function artworkRequest(src: string): ArtworkRequest | undefined {
  const result = /^http:\/\/moment\.localhost\/art\/([A-Za-z0-9-]{1,79})\?v=(\d+)(?:&(local=1))?$/.exec(src);
  if (!result) return;
  const version = Number(result[2]);
  if (Number.isSafeInteger(version) && version >= 0) return { key: result[1], version, localOnly: !!result[3] };
}

export const artworkRequestId = ({key, version, localOnly}: ArtworkRequest) => `${key}:${version}:${Number(localOnly)}`;

export function parseArtworkStatus(value: unknown): ArtworkStatus | undefined {
  if (!value || typeof value !== "object") return;
  const event = value as Record<string, unknown>;
  if (typeof event.key !== "string" || !/^[A-Za-z0-9-]{1,79}$/.test(event.key)
      || typeof event.version !== "number" || !Number.isSafeInteger(event.version) || event.version < 0
      || typeof event.localOnly !== "boolean"
      || typeof event.revision !== "number" || !Number.isSafeInteger(event.revision) || event.revision < 0
      || typeof event.phase !== "string" || !Object.hasOwn(phaseText, event.phase)) return;
  // Never expose an unknown reason or any provider-controlled message.
  const reason = typeof event.reason === "string" && Object.hasOwn(reasonText, event.reason)
    ? event.reason as Reason : undefined;
  return {key: event.key, version: event.version, localOnly: event.localOnly, revision: event.revision,
    phase: event.phase as PlaybackPhase, reason};
}

export function artworkHint({chain, active, layer, status}: {
  chain: readonly ArtworkCandidate[];
  active?: string;
  layer: LayerState;
  status: (src: string) => ArtworkStatus | undefined;
}): { title: string; details: string[]; pending: boolean } | undefined {
  if (!chain.length) return {title: "没有可用的英雄素材来源", details: [], pending: false};
  const index = chain.findIndex(entry => entry.src === active);
  const readReason = (src: string) => {
    const native = status(src);
    if (native?.phase === "retry") return native.reason ? `请求暂缓（${reasonText[native.reason]}）` : "请求暂缓";
    return native?.reason ? reasonText[native.reason] : native?.phase === "ready" ? "图片未能显示" : "未能加载图片";
  };
  const failed = (index < 0 || layer === "failed" ? chain : chain.slice(0, index))
    .slice(0, 3).map(({src, label}) => `${label}：${readReason(src)}`);
  if (index < 0 || layer === "failed") return {title: "英雄素材未能加载", details: failed, pending: false};
  const target = chain[index];
  if (layer === "ready") return index ? {title: `已改用${target.label}`, details: failed, pending: false} : undefined;
  const native = status(target.src);
  return {
    title: `${index ? `正在改用${target.label} · ` : `${target.label} · `}${native ? phaseText[native.phase] : "等待图片加载"}`,
    details: native?.reason ? [...failed, `${target.label}：${reasonText[native.reason]}`] : failed,
    pending: native?.phase !== "failed" && native?.phase !== "retry",
  };
}
