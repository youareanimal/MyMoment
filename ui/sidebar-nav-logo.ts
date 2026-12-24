/** Persist explicit settings, including the previous v1 boolean choices. */
export type SidebarLogoMode = "always" | "collapsed" | "auto";
export function sidebarLogoModeFromStorage(value: string | null): SidebarLogoMode {
  if (value === "1" || value === "always") return "always";
  if (value === "0" || value === "collapsed") return "collapsed";
  return "auto";
}
export type SidebarRowMeasure = { width: number; text: number; icon: number; count: number; gap: number; hasCount: boolean };
/** Evaluate the layout with the icon present, even when it is currently hidden. */
export function sidebarLogoFits(row: SidebarRowMeasure) {
  return row.width + 0.5 >= row.text + row.icon + row.count + row.gap * (row.hasCount ? 2 : 1);
}
export function showSidebarLogos(mode: SidebarLogoMode, collapsed: boolean, rows: readonly SidebarRowMeasure[]) {
  return collapsed || mode === "always" || (mode === "auto" && rows.every(sidebarLogoFits));
}
