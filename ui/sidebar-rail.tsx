import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import "./sidebar-rail.css";
import { sidebarLogoModeFromStorage, showSidebarLogos, type SidebarLogoMode, type SidebarRowMeasure } from "./sidebar-nav-logo";

const storageKey = "mymoment.sidebar-collapsed.v1";
const navLogoKey = "mymoment.sidebar-nav-logo.v1";
const navLogoEvent = "mymoment-sidebar-nav-logo-changed";
let previewNavLogo: SidebarLogoMode | undefined;
export function sidebarNavLogoMode(): SidebarLogoMode {
  try { return previewNavLogo ?? sidebarLogoModeFromStorage(localStorage.getItem(navLogoKey)); }
  catch { return previewNavLogo ?? "auto"; }
}
export function setSidebarNavLogoMode(next: SidebarLogoMode) {
  try { localStorage.setItem(navLogoKey, next); previewNavLogo = undefined; }
  catch { previewNavLogo = next; }
  window.dispatchEvent(new Event(navLogoEvent));
}

function numeric(value: string) { return Number.parseFloat(value) || 0; }
function navRowMeasure(button: HTMLButtonElement): SidebarRowMeasure | undefined {
  const label=button.querySelector<HTMLElement>(":scope > span");
  const icon=button.querySelector<SVGElement>(":scope > svg");
  const count=button.querySelector<HTMLElement>(":scope > small");
  if (!label || !icon || !button.clientWidth || getComputedStyle(label).display==="none") return;
  const style=getComputedStyle(button), iconStyle=getComputedStyle(icon);
  const range=document.createRange();
  range.selectNodeContents(label);
  const text=range.getBoundingClientRect().width;
  // The icon may already be display:none. Resolve its prescribed width using
  // computed CSS, or the existing font-scaled glyph width as a safe fallback.
  const glyph=Math.max(16,Math.min(21,numeric(iconStyle.fontSize)*1.25));
  const iconWidth=icon.getBoundingClientRect().width || (/^\d+(?:\.\d+)?px$/.test(iconStyle.width)? numeric(iconStyle.width):glyph);
  const hasCount=!!count&&getComputedStyle(count).display!=="none";
  return {
    width:button.clientWidth-numeric(style.paddingLeft)-numeric(style.paddingRight),
    text, icon:iconWidth, count:hasCount?count!.getBoundingClientRect().width:0,
    gap:numeric(style.columnGap), hasCount,
  };
}
type RailState = { target: string; collapsed: boolean; toggle: () => void };
const RailContext = createContext<RailState | null>(null);

function readPreference() {
  try { return localStorage.getItem(storageKey) === "1"; }
  catch { return false; }
}

export function SidebarRail({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(readPreference);
  const [logoMode, setLogoMode] = useState(sidebarNavLogoMode);
  const [autoShow, setAutoShow] = useState(true);
  const rail = useRef<HTMLElement>(null);
  const showNavLogo = collapsed || logoMode === "always" || (logoMode === "auto" && autoShow);
  useEffect(() => {
    const refresh = () => setLogoMode(sidebarNavLogoMode());
    const storage = (event: StorageEvent) => { if (event.key === navLogoKey || event.key === null) refresh(); };
    window.addEventListener(navLogoEvent, refresh);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(navLogoEvent, refresh);
      window.removeEventListener("storage", storage);
    };
  }, []);
  useLayoutEffect(() => {
    if (logoMode !== "auto" || collapsed || !rail.current) return;
    const el=rail.current;
    const nav=el.querySelector<HTMLElement>(".navScroll");
    if (!nav) return;
    let frame=0, alive=true;
    const measure=()=>{
      if (!alive) return;
      if (!matchMedia("(width > 840px)").matches) { setAutoShow(true); return; }
      const rows=Array.from(nav.querySelectorAll<HTMLButtonElement>("button.nav"))
        .map(navRowMeasure).filter((value): value is SidebarRowMeasure => value!==undefined);
      setAutoShow(showSidebarLogos("auto",false,rows));
    };
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(measure);};
    const resize=new ResizeObserver(schedule);
    resize.observe(nav);resize.observe(el);
    // Observe text and category changes, active-row font weight, and font/theme
    // settings; measuring the hypothetical icon layout avoids show/hide oscillation.
    const mutation=new MutationObserver(schedule);
    mutation.observe(nav,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["class","style"]});
    const typography=new MutationObserver(schedule);
    typography.observe(document.documentElement,{attributes:true,attributeFilter:["style","class","data-mm-script-fonts","data-appearance-typography","data-appearance-chinese-typography"]});
    window.addEventListener("resize",schedule);
    document.fonts?.addEventListener("loadingdone",schedule);
    void document.fonts?.ready.then(()=>{if(alive)schedule();});
    measure();
    return ()=>{alive=false;cancelAnimationFrame(frame);resize.disconnect();mutation.disconnect();typography.disconnect();
      window.removeEventListener("resize",schedule);document.fonts?.removeEventListener("loadingdone",schedule);};
  },[logoMode,collapsed]);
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
    <aside ref={rail} id={target} className="mm-sidebar-rail" aria-label="左侧栏"
      data-sidebar-nav-logo={showNavLogo ? "shown" : "hidden"} data-sidebar-nav-mode={logoMode}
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
