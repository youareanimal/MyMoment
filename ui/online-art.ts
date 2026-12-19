export const artKey = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");

export function uniqueArtAliases(
  entries: Record<string, string>,
  convert: (value: string) => string | undefined,
) {
  const aliases = new Map<string, string>();
  const conflicted = new Set<string>();
  for (const [label, source] of Object.entries(entries)) {
    const value = convert(source);
    const key = artKey(label);
    if (!value || !key || conflicted.has(key)) continue;
    if (aliases.has(key) && aliases.get(key) !== value) {
      aliases.delete(key);
      conflicted.add(key);
    } else aliases.set(key, value);
  }
  return aliases;
}

export function lolPortraitCode(path: string) {
  return /^\/game-art\/lol\/portraits\/([a-z0-9]+)\.webp$/i.exec(path)?.[1];
}

export function lolMapId(path: string) {
  if (/^\/game-art\/lol\/maps\/(?:scene-)?summoners-rift\.webp$/.test(path)) return "11";
  if (/^\/game-art\/lol\/maps\/(?:scene-)?howling-abyss\.webp$/.test(path)) return "12";
}

export function artworkUrl(key: string | undefined, epoch: number, localOnly: boolean) {
  if (!key || !/^(?:lol-(?:(?:portrait|splash)-[A-Za-z0-9]{1,40}|map-(?:11|12)|badge-(?:rift|aram))|val-(?:portrait|splash|map)-[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12})$/.test(key)) return;
  return "http://moment.localhost/art/" + key + "?v=" + epoch + (localOnly ? "&local=1" : "");
}


export function lolBadgeUrl(badge: "aram.png" | "summoners-rift.png", epoch: number, localOnly: boolean, desktop: boolean) {
  const aram = badge === "aram.png";
  if (desktop) return artworkUrl(aram ? "lol-badge-aram" : "lol-badge-rift", epoch, localOnly);
  if (localOnly) return;
  return "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/content/src/leagueclient/gamemodeassets/" +
    (aram ? "aram" : "classic_sru") + "/img/game-select-icon-active.png";
}
