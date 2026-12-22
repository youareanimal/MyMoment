import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import "./sidebar-rail.css";

const storageKey = "mymoment.sidebar-collapsed.v1";
const navLogoKey = "mymoment.sidebar-nav-logo.v1";
const navLogoEvent = "mymoment-sidebar-nav-logo-changed";
let previewNavLogo: boolean | undefined;
export function sidebarNavLogoVisible() {
  try { return previewNavLogo ?? localStorage.getItem(navLogoKey) !== "0"; }
  catch { return previewNavLogo ?? true; }
}
export function toggleSidebarNavLogo() {
  const next = !sidebarNavLogoVisible();
  try { localStorage.setItem(navLogoKey, next ? "1" : "0"); previewNavLogo = undefined; }
  catch { previewNavLogo = next; }
  window.dispatchEvent(new Event(navLogoEvent));
}
type RailState = { target: string; collapsed: boolean; toggle: () => void };
const RailContext = createContext<RailState | null>(null);

function readPreference() {
  try { return localStorage.getItem(storageKey) === "1"; }
  catch { return false; }
}

export function SidebarRail({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(readPreference);
  const [showNavLogo, setShowNavLogo] = useState(sidebarNavLogoVisible);
  useEffect(() => {
    const refresh = () => setShowNavLogo(sidebarNavLogoVisible());
    const storage = (event: StorageEvent) => { if (event.key === navLogoKey || event.key === null) refresh(); };
    window.addEventListener(navLogoEvent, refresh);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(navLogoEvent, refresh);
      window.removeEventListener("storage", storage);
    };
  }, []);
  const target = useId();
  const [motion, setMotion] = useState<"opening" | "closing">();
  const motionEnd = useRef<number | undefined>(undefined);
  useEffect(() => {
    const desktop = matchMedia("(width > 840px)");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    function stopMotion() {
      window.clearTimeout(motionEnd.current);
      motionEnd.current = undefined;
      setMotion(undefined);
    }
    desktop.addEventListener("change", stopMotion);
    reduced.addEventListener("change", stopMotion);
    return () => {
      window.clearTimeout(motionEnd.current);
      desktop.removeEventListener("change", stopMotion);
      reduced.removeEventListener("change", stopMotion);
    };
  }, []);
  function toggle() {
    const next = !collapsed;
    window.clearTimeout(motionEnd.current);
    if (matchMedia("(width > 840px)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setMotion(next ? "closing" : "opening");
      motionEnd.current = window.setTimeout(() => {
        motionEnd.current = undefined;
        setMotion(undefined);
      }, 235);
    } else {
      motionEnd.current = undefined;
      setMotion(undefined);
    }
    setCollapsed(next);
    try { localStorage.setItem(storageKey, next ? "1" : "0"); }
    catch { /* The rail can still be used for this session. */ }
  }
  return <RailContext.Provider value={{ target, collapsed, toggle }}>
    <aside id={target} className="mm-sidebar-rail" aria-label="左侧栏"
      data-sidebar-nav-logo={showNavLogo ? "shown" : "hidden"}
      data-sidebar-collapsed={collapsed} data-sidebar-motion={motion} data-tauri-drag-region="deep">
      {children}
    </aside>
  </RailContext.Provider>;
}

export function SidebarCollapseToggle() {
  const rail = useContext(RailContext);
  if (!rail) return null;
  const label = rail.collapsed ? "展开左侧栏" : "折叠左侧栏";
  const Icon = rail.collapsed ? PanelLeftOpen : PanelLeftClose;
  return <button type="button" className="mm-sidebar-collapse" aria-label={label} title={label}
    aria-controls={rail.target} aria-expanded={!rail.collapsed} onClick={rail.toggle}>
    <Icon aria-hidden="true" size={17} />
  </button>;
}
