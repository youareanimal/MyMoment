// Only the local player's own displayed name; never a nickname lookup.
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MARK = "**LOCAL**";
const RECORD = /'([^'#\p{Cc}\p{Cf}]{1,48})#([0-9]{5})'(?:[ \t]+\*\*LOCAL\*\*)?(?=\s|$)/u;
const FULL = /^[^#\p{Cc}\p{Cf}]{1,48}#[0-9]{5}$/u;
function uuid(value) {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : undefined;
}

export function parseLocalRiotId(text, session) {
  // An already verified, ordinary game-log session gives the same local PUUID
  // and a stable start timestamp; copying/touching a log does not make it newer.
  const owner = uuid(session?.account), at = session?.start;
  if (!owner || !Number.isSafeInteger(at) || at <= 0) return;
  const ids = new Set();
  for (const line of text.split("\n")) {
    if (line.length > 16384) continue;
    const parts = line.split("|", 4);
    if (parts[2]?.trim() !== "ROST" || parts[3]?.trim() !== "CONNECTION READY") continue;
    const marker = line.indexOf(MARK);
    if (marker < 0) continue;
    if (marker !== line.lastIndexOf(MARK)) return;
    const tail = line.slice(marker + MARK.length);
    const accounts = [...tail.matchAll(/\bPUUID\(([a-z0-9_-]{8,128})\)/gi)];
    if (accounts.length !== 1 || uuid(accounts[0][1]) !== owner) return;
    // The quoted Riot ID can appear immediately before or after the local marker.
    const before = line.slice(0, marker);
    const candidates = [...before.matchAll(/'([^'#\p{Cc}\p{Cf}]{1,48})#([0-9]{5})'/gu)];
    const found = candidates.at(-1) ?? RECORD.exec(line);
    if (found && found[1] === found[1].trim()) ids.add(found[1] + "#" + found[2]);
  }
  if (!ids.size) return;
  return { account: owner, at, fullId: ids.size === 1 ? [...ids][0] : null };
}

export function latestLocalRiotIds(observations) {
  const chosen = new Map();
  for (const row of observations) {
    const key = uuid(row?.account);
    if (!key || !Number.isSafeInteger(row.at) || row.at <= 0 ||
        (row.fullId !== null && (typeof row.fullId !== "string" || !FULL.test(row.fullId)))) continue;
    const existing = chosen.get(key);
    if (!existing || row.at > existing.at) {
      chosen.set(key, { at: row.at, fullId: row.fullId });
    } else if (row.at === existing.at && row.fullId !== existing.fullId) {
      // A copied log with the same exact value is harmless. Don't choose
      // arbitrary text when the newest equally dated evidence conflicts.
      existing.fullId = null;
    }
  }
  return new Map([...chosen].filter(([, row]) => row.fullId !== null));
}

export function withLocalRiotIds(items, identities) {
  return items.map(row => {
    if (row.game !== "lol") return row;
    const owner = uuid(row.account);
    const full = owner ? identities.get(owner)?.fullId : undefined;
    if (typeof full !== "string" || !FULL.test(full)) return row;
    // Do not overwrite persisted aliases, display names, or grouping keys.
    return { ...row, verifiedRiotId: full };
  });
}
