import { DatabaseSync } from "node:sqlite";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withLocalRiotIds } from "./recorded-riot-id.mjs";
import { verifiedRiotIds, withLogSkins } from "./recorded-skin-logs.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const userLocalAppData = path.join(os.homedir(), "AppData", "Local");
const dataRoot = [
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "MyMoment"),
  path.join(userLocalAppData, "MyMoment"),
].find((candidate) => candidate && existsSync(candidate)) || path.join(userLocalAppData, "MyMoment");
const defaultDb = path.join(dataRoot, "library.db");
const defaultCache = path.join(dataRoot, "artwork-cache");
const defaultVault = path.join(dataRoot, "vault-lol-skins");
const CDRAGON = "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default";
const DDRAGON = "https://ddragon.leagueoflegends.com";
const networkCache = new Map();

async function fetchImage(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (response.status !== 200) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 1024 || bytes.length > 8_000_000) return undefined;
    return bytes;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

async function championSkins(championId) {
  if (networkCache.has(championId)) return networkCache.get(championId);
  const pending = (async () => {
    const response = await fetch(`${CDRAGON}/v1/champions/${championId}.json`);
    if (response.status !== 200) return undefined;
    const data = await response.json();
    return Array.isArray(data?.skins) ? data.skins : undefined;
  })().catch(() => undefined);
  networkCache.set(championId, pending);
  return pending;
}

async function onlineLolSkin(key, champion, skinId) {
  const skins = await championSkins(champion);
  const skin = skins?.find((entry) => entry?.id === skinId);
  const source = skin?.splashPath || skin?.uncenteredSplashPath;
  const number = skinId - champion * 1000;
  const candidates = [];
  if (source?.startsWith("/lol-game-data/assets/")) {
    candidates.push(`${CDRAGON}/assets/${source.slice("/lol-game-data/assets/".length)}`);
  }
  candidates.push(`${DDRAGON}/cdn/img/champion/splash/${champion}_${number}.jpg`);
  for (const url of candidates) {
    const bytes = await fetchImage(url);
    if (!bytes) continue;
    const cache = process.env.MYMOMENT_ARTWORK_CACHE
      ? path.resolve(process.env.MYMOMENT_ARTWORK_CACHE)
      : defaultCache;
    const folder = path.join(cache, "lol");
    mkdirSync(folder, { recursive: true });
    const target = path.join(folder, `${key}.img`);
    writeFileSync(target, bytes);
    return target;
  }
  return undefined;
}
const explicitDb = process.env.MYMOMENT_LIBRARY_DB
  ? path.resolve(process.env.MYMOMENT_LIBRARY_DB)
  : undefined;

function openLibrary() {
  const file = explicitDb || defaultDb;
  if (!existsSync(file)) throw new Error(`MyMoment library.db not found: ${file}`);
  try {
    return new DatabaseSync(file, { readOnly: true });
  } catch (error) {
    // Sandboxed preview processes can read the file but cannot open SQLite's
    // shared-memory lock file. Immutable URI mode is still strictly read-only.
    try {
      return new DatabaseSync(pathToFileURL(file).href + "?mode=ro&immutable=1", {
        readOnly: true,
      });
    } catch {
      throw error;
    }
  }
}

function parseObject(value) {
  try {
    const parsed = value ? JSON.parse(value) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function parseTags(value) {
  try {
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed)
      ? parsed.filter((tag) => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

let championsByBase;
function championCodes() {
  if (!championsByBase) {
    const source = JSON.parse(
      readFileSync(path.join(projectRoot, "ui", "lol-client-centered.json"), "utf8"),
    );
    championsByBase = new Map();
    for (const [code, value] of Object.entries(source)) {
      const base = Math.floor(Number(value) / 1000);
      if (Number.isFinite(base) && !championsByBase.has(base)) {
        championsByBase.set(base, code);
      }
    }
  }
  return championsByBase;
}

function validLolSkinId(id) {
  if (!Number.isSafeInteger(id) || id < 1000 || id >= 1_000_000_000) return false;
  return championCodes().has(Math.floor(id / 1000));
}

function championCode(skinId) {
  return championCodes().get(Math.floor(skinId / 1000));
}

function isDirectory(file) {
  try {
    return existsSync(file) && statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function validRecordTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function nativeContinuousRecord(game, file) {
  if (path.extname(file).toLowerCase() !== ".mp4") return false;
  const folder = path.dirname(file);
  if (path.basename(folder).toLowerCase() !== "record") return false;
  const account = path.basename(path.dirname(folder)).toLowerCase();
  const stem = path.basename(file, path.extname(file)).toLowerCase();
  if (game === "val") {
    return /^wonderfulvideos\d+$/.test(account) && validRecordTime(stem);
  }
  if (game === "lol") {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(account) &&
      stem.startsWith("record") && validRecordTime(stem.slice(6));
  }
  return false;
}

function readLibrary() {
  const db = openLibrary();
  try {
    const rows = db.prepare(`
      SELECT v.id, v.game, v.account, v.mid, v.kind, v.path, v.size,
             CAST(v.stamp / 1000000 AS INTEGER) AS mtime,
             v.duration, v.width, v.height, v.issue, v.online, v.hidden,
             v.favorite, v.collection, v.digest,
             o.mid AS official_mid, o.extra AS official_extra,
             m.meta AS match_meta, s.award AS award,
             (SELECT json_group_array(tag) FROM video_tags WHERE video = v.id) AS tags,
             a.alias AS alias, h.meta AS history_meta, i.display_name AS display_name
      FROM videos v
      LEFT JOIN official o ON v.key = o.key AND v.size = o.size
      LEFT JOIN matches m ON m.account = o.account AND m.mid = o.mid
      LEFT JOIN snapshots s ON s.account = o.account AND s.mid = o.mid
      LEFT JOIN accounts a ON a.game = v.game AND a.account = v.account
      LEFT JOIN account_identities i ON i.game = v.game AND i.account = v.account
      LEFT JOIN lol_history h ON v.game = 'lol' AND h.account = v.account AND h.mid = v.mid
      ORDER BY v.stamp DESC
    `).all();

    const items = [];
    for (const row of rows) {
      const linked = Boolean(row.official_mid);
      const tags = parseTags(row.tags);
      if (
        !row.online &&
        !row.hidden &&
        !row.favorite &&
        !(row.collection || "") &&
        tags.length === 0 &&
        !linked &&
        !existsSync(row.path || "") &&
        nativeContinuousRecord(row.game, row.path || "")
      ) {
        continue;
      }
      const item = {
        id: row.id,
        game: row.game || "",
        account: row.account || "",
        match: linked ? row.official_mid : row.mid || "",
        kind: row.kind || "",
        path: row.path || "",
        size: Number(row.size || 0),
        mtime: Number(row.mtime || 0),
        duration: Number(row.duration || 0),
        w: Number(row.width || 0),
        h: Number(row.height || 0),
        issue: row.issue || "",
        online: Boolean(row.online),
        hidden: Boolean(row.hidden),
        star: Boolean(row.favorite),
        collection: row.collection || "",
        hash: row.digest || "",
        linked,
        award: row.award || "",
        tags,
        alias: row.alias || "",
        displayName: row.display_name || undefined,
      };
      if (linked) {
        Object.assign(item, parseObject(row.official_extra), parseObject(row.match_meta));
      } else if (row.history_meta) {
        Object.assign(item, parseObject(row.history_meta));
      }
      if (
        item.game === "lol" &&
        /大乱斗/.test(item.mode || "") &&
        (item.map === "嚎哭深渊" || item.map === "Howling Abyss")
      ) {
        item.map = "";
      }
      if (item.game === "lol" && Number.isSafeInteger(item.skinId) && validLolSkinId(item.skinId)) {
        item.skinBanner = `/__preview/art/lol-skin-${item.skinId}?v=0`;
      }
      items.push(item);
    }

    const collections = db.prepare("SELECT name FROM collections ORDER BY name").all().map(row => row.name);
    const sources = db.prepare("SELECT path, game, manual FROM sources ORDER BY manual DESC, path").all().map(row => ({
      path: row.path,
      game: row.game,
      manual: Boolean(row.manual),
      online: isDirectory(row.path),
    }));
    const prefs = {};
    for (const row of db.prepare("SELECT key, value FROM preferences").all()) prefs[row.key] = row.value;
    const moves = db.prepare("SELECT id, src, dst, game, phase FROM relocations").all().map(row => ({
      id: row.id,
      src: row.src,
      dst: row.dst,
      game: row.game,
      phase: row.phase,
      online: isDirectory(row.dst),
    }));
    const logSkins = withLogSkins(items);
    const identified = withLocalRiotIds(logSkins, verifiedRiotIds());
    return { collections, items: identified, sources, prefs, moves, settings: [] };
  } finally {
    db.close();
  }
}

function videoRow(id) {
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const db = openLibrary();
  try {
    return db.prepare(`
      SELECT v.path, v.cover, o.poster
      FROM videos v LEFT JOIN official o ON v.key = o.key AND v.size = o.size
      WHERE v.id = ?
    `).get(id);
  } finally {
    db.close();
  }
}

function mimeFor(file, data) {
  if (data && data.length >= 8 &&
      data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return "image/png";
  }
  if (data && data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (data && data.length >= 12 &&
      data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (data && data.length >= 6 && /^GIF8[79]a$/.test(data.toString("ascii", 0, 6))) {
    return "image/gif";
  }
  const ext = path.extname(file).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".webm") return "video/webm";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "application/octet-stream";
}

function findCachedArtwork(key) {
  const cache = process.env.MYMOMENT_ARTWORK_CACHE
    ? path.resolve(process.env.MYMOMENT_ARTWORK_CACHE)
    : defaultCache;
  const candidates = [
    path.join(cache, "lol", `${key}.img`),
    path.join(cache, `${key}.img`),
  ];
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== "lol") {
        candidates.push(path.join(cache, entry.name, `${key}.img`));
      }
    }
  }
  return candidates.find(candidate => existsSync(candidate));
}

async function artworkFile(key) {
  const cached = findCachedArtwork(key);
  if (cached) return cached;
  const skin = /^lol-skin-([1-9]\d{0,7})(-portrait)?$/.exec(key);
  if (skin) {
    const id = Number(skin[1]);
    const champion = championCode(id);
    if (!champion) return undefined;
    const vault = process.env.MYMOMENT_LOL_SKIN_CACHE
      ? path.resolve(process.env.MYMOMENT_LOL_SKIN_CACHE)
      : defaultVault;
    const vaultImage = (candidate) =>
      path.join(vault, skin[2] ? `${candidate}-portrait.jpg` : `${candidate}.jpg`);
    if (existsSync(vaultImage(id))) return vaultImage(id);
    if (id % 1000 === 0 && !skin[2]) {
      const manifest = parseObject(
        readFileSync(path.join(vault, "manifest.json"), "utf8"),
      );
      const fallback = Object.entries(manifest)
        .filter(([candidate, value]) =>
          Number.isSafeInteger(Number(candidate)) &&
          Math.floor(Number(candidate) / 1000) === Math.floor(id / 1000) &&
          value?.banner === true &&
          value?.base === true &&
          existsSync(vaultImage(candidate)))
        .sort(([left], [right]) => Number(right) - Number(left))[0]?.[0];
      if (fallback) return vaultImage(Number(fallback));
      if (champion) {
        const match = findCachedArtwork(`lol-centered-${champion}`);
        if (match) return match;
      }
    }
    const splash = findCachedArtwork(`lol-splash-${champion}`);
    if (splash) return splash;
    const online = await onlineLolSkin(key, champion, id);
    if (online) return online;
    const local = path.join(projectRoot, "public", "game-art", "lol", "portraits", `${champion}.webp`);
    if (existsSync(local)) return local;
  }
  const portrait = /^lol-portrait-([A-Za-z0-9]+)$/.exec(key);
  if (portrait) {
    const local = path.join(projectRoot, "public", "game-art", "lol", "portraits", `${portrait[1]}.webp`);
    if (existsSync(local)) return local;
  }
  const splash = /^lol-splash-([A-Za-z0-9]+)$/.exec(key);
  if (splash) {
    const local = path.join(projectRoot, "public", "game-art", "lol", "portraits", `${splash[1]}.webp`);
    if (existsSync(local)) return local;
  }
  return undefined;
}

function sendImage(req, res, file) {
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  const data = readFileSync(file);
  res.statusCode = 200;
  res.setHeader("Content-Type", mimeFor(file, data));
  res.setHeader("Content-Length", data.length);
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(data);
}

function sendVideo(req, res, file) {
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  const stat = statSync(file);
  const type = mimeFor(file);
  const range = req.headers.range ? String(req.headers.range) : "";
  let start = 0;
  let end = stat.size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) {
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      res.end();
      return;
    }
    if (!match[1]) {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) {
        res.statusCode = 416;
        res.setHeader("Content-Range", `bytes */${stat.size}`);
        res.end();
        return;
      }
      start = Math.max(0, stat.size - suffix);
    } else {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), stat.size - 1);
    }
    if (start > end || start >= stat.size) {
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      res.end();
      return;
    }
    res.writeHead(206, {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": stat.size });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
}

export function previewLibrary() {
  return {
    name: "mymoment-preview-library",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (!url.pathname.startsWith("/__preview/")) return next();
        try {
          if (req.method !== "GET" && req.method !== "HEAD") {
            res.statusCode = 405;
            res.setHeader("Allow", "GET, HEAD");
            res.end("method not allowed");
            return;
          }
          if (url.pathname === "/__preview/library") {
            const body = JSON.stringify(readLibrary());
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(body);
            return;
          }
          if (url.pathname.startsWith("/__preview/cover/")) {
            const raw = url.pathname.slice("/__preview/cover/".length);
            const id = /^\d+$/.test(raw) ? Number(raw) : NaN;
            const row = videoRow(id);
            const cover =
              [row?.cover, row?.poster].find(file => file && existsSync(file)) ??
              (row?.cover || row?.poster);
            sendImage(req, res, cover);
            return;
          }
          if (url.pathname.startsWith("/__preview/video/")) {
            const raw = url.pathname.slice("/__preview/video/".length);
            const id = /^\d+$/.test(raw) ? Number(raw) : NaN;
            sendVideo(req, res, videoRow(id)?.path);
            return;
          }
          if (url.pathname.startsWith("/__preview/art/")) {
            const key = decodeURIComponent(url.pathname.slice("/__preview/art/".length));
            if (!/^[A-Za-z0-9-]{1,80}$/.test(key)) {
              res.statusCode = 400;
              res.end("bad artwork key");
              return;
            }
            const file = await artworkFile(key);
            sendImage(req, res, file);
            return;
          }
          res.statusCode = 404;
          res.end("not found");
        } catch (error) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(error instanceof Error ? error.message : String(error));
        }
      });
    },
  };
}
