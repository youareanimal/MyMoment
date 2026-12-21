import valMapArt from "./valorant-map-art.json" with { type: "json" };

const mapAliasKey = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const verifiedValMapAliases = new Map(
  Object.entries(valMapArt.maps).flatMap(([key, { aliases }]) =>
    [key.slice("val-map-".length), ...aliases].map((alias) => [mapAliasKey(alias), key] as const)),
);

export function verifiedValMapKey(value?: string) {
  return value ? verifiedValMapAliases.get(mapAliasKey(value)) : undefined;
}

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
  if (!key || !/^(?:lol-(?:(?:portrait|splash|centered)-[A-Za-z0-9]{1,40}|centered-skin-[1-9]\d{0,8}|map-(?:11|12)|badge-(?:rift|aram)|skin-[1-9]\d{0,7})|val-(?:portrait|splash|map)-[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}|val-(?:agent|map-page)-[a-z0-9-]{1,40}|game-icon-(?:lol|val))$/.test(key)) return;
  return "http://moment.localhost/art/" + key + "?v=" + epoch + (localOnly ? "&local=1" : "");
}
