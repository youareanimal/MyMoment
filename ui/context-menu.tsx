import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { menuFocusIndex, menuPosition, childMenuPosition, aimsAtSubmenu } from "./context-menu-model";
import { Play,FolderOpen,Star,StarOff,Tags,ListVideo,FolderPlus,Scissors,Copy,TextSelect,Map,Image as ImageIcon,ChevronRight,Check,Wrench,Layers3,PanelsTopLeft } from "lucide-react";
import "./context-menu.css";
const icons:Record<string,typeof Play>={"wallpaper-motion":ImageIcon,"banner-motion":Layers3,"game-motion":PanelsTopLeft,play:Play,repair:Wrench,show:FolderOpen,star:Star,unstar:StarOff,organize:Tags,toggle:ListVideo,create:FolderPlus,category:FolderOpen,cut:Scissors,copy:Copy,"select-all":TextSelect,"map-display":Map,"poster-display":ImageIcon};

const candidates = "[data-mm-context],button,a[href],input,textarea,select,video,audio,[contenteditable],[role=button],[role=menuitem],[role=menuitemcheckbox]";
const textInputs = new Set(["text", "search", "url", "tel", "email", "password"]);

export type ContextAction = {id:string; label:string; run?:()=>void; children?:ContextAction[]; checked?:boolean};
type Request = { owner: HTMLElement; x: number; y: number; editor: boolean };

function textEditor(node: HTMLElement) {
  if (node instanceof HTMLTextAreaElement) return !node.disabled && !node.readOnly;
  if (node instanceof HTMLInputElement) return !node.disabled && !node.readOnly && textInputs.has(node.type);
  return node.isContentEditable;
}

function originFor(owner: HTMLElement) {
  if (owner.dataset.mmContext === "sidebar-navigation" && owner.tagName !== "BUTTON")
    return owner.querySelector<HTMLElement>("button.nav") ?? owner;
  if (owner.dataset.mmContext === "category-list")
    return owner.querySelector<HTMLElement>("button") ?? owner;
  return owner.dataset.mmContext === "match" && owner.tagName !== "BUTTON"
    ? owner.querySelector<HTMLElement>(".matchExpand") ?? owner
    : owner;
}

function editingActions(editor: HTMLElement): ContextAction[] {
  const field = editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement ? editor : undefined;
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
  const textRange = range && editor.contains(range.commonAncestorContainer) ? range : undefined;
  const start = field?.selectionStart;
  const end = field?.selectionEnd;
  const selected = field ? start != null && end != null && start !== end : textRange && !textRange.collapsed;
  const focus = () => {
    editor.focus({ preventScroll: true });
    if (field && start != null && end != null) field.setSelectionRange(start, end);
    else if (textRange?.commonAncestorContainer.isConnected) {
      selection?.removeAllRanges();
      selection?.addRange(textRange);
    }
  };
  const actions: ContextAction[] = [];
  if (selected && !(editor instanceof HTMLInputElement && editor.type === "password")) {
    for (const [id, label] of [["cut", "剪切"], ["copy", "复制"]]) {
      actions.push({ id, label, run: () => { focus(); document.execCommand(id); } });
    }
  }
  actions.push({
    id: "select-all", label: "全选", run: () => {
      focus();
      if (field) field.select();
      else {
        const all = document.createRange();
        all.selectNodeContents(editor);
        selection?.removeAllRanges();
        selection?.addRange(all);
      }
    },
  });
  return actions;
}

export function AppContextMenu({
  resolve, nativeEditing, scope,
}: {
  resolve: (owner: HTMLElement) => ContextAction[];
  nativeEditing: boolean;
  scope: string;
}) {
  const [request, setRequest] = useState<Request>();
  const requestRef = useRef<Request | undefined>(undefined);
  const resolver = useRef(resolve);
  const editing = useRef<ContextAction[]>([]);
  const menu = useRef<HTMLDivElement>(null);
  const child=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement|null>(null);
  const [branch,setBranch]=useState<string>(), branchRef=useRef<string|undefined>(undefined);
  const side=useRef<"left"|"right">("right"), focusChild=useRef(false), timer=useRef<number|undefined>(undefined);
  const origin=useRef<{x:number;y:number}|undefined>(undefined);
  const pendingRow=useRef<string|undefined>(undefined);
  function cancelPending(){window.clearTimeout(timer.current);timer.current=undefined;pendingRow.current=undefined}
  function hideChild(restore=false){cancelPending();if(restore)trigger.current?.focus({preventScroll:true});trigger.current=null;branchRef.current=undefined;setBranch(undefined);origin.current=undefined}
  function openChild(id:string,button:HTMLButtonElement,focus:boolean){
    cancelPending();if(!requestRef.current || !button.isConnected)return;
    const same=branchRef.current===id;trigger.current=button;branchRef.current=id;focusChild.current=focus;setBranch(id);
    if(same&&focus)child.current?.querySelector<HTMLElement>("[role=menuitemradio]")?.focus({preventScroll:true});
  }
  function aim(action:ContextAction,button:HTMLButtonElement,x:number,y:number){
    const id=action.id;if(branchRef.current===id){cancelPending();origin.current={x,y};return}
    const active=requestRef.current;
    const towards=child.current && aimsAtSubmenu(origin.current,{x,y},child.current.getBoundingClientRect(),side.current);
    if(!towards && pendingRow.current===id)return;
    cancelPending();pendingRow.current=id;timer.current=window.setTimeout(()=>{
      if(requestRef.current!==active || !button.isConnected || !button.matches(":hover"))return;
      if(action.children){origin.current={x,y};openChild(id,button,false)}else hideChild();
    },towards?420:180);
  }
  function leftPanel(e:React.PointerEvent<HTMLElement>){
    if(e.relatedTarget instanceof Node && (menu.current?.contains(e.relatedTarget)||child.current?.contains(e.relatedTarget)))return;
    cancelPending();if(branchRef.current)timer.current=window.setTimeout(()=>hideChild(),390);
  }
  const inside=(n:Node|null)=>menu.current?.contains(n)||child.current?.contains(n);
  useLayoutEffect(() => { resolver.current = resolve; });

  function close(restore: boolean) {
    const active = requestRef.current;
    if (!active) return;
    requestRef.current = undefined;
    hideChild(); setRequest(undefined);
    if (restore && active.owner.isConnected) originFor(active.owner).focus({ preventScroll: true });
  }

  useLayoutEffect(() => { close(false); }, [scope]);

  useLayoutEffect(() => {
    function open(event: MouseEvent | KeyboardEvent, keyboard: boolean) {
      const source = event.target instanceof Element ? event.target : undefined;
      const owner = source?.closest<HTMLElement>(candidates);
      const editor = !!owner && textEditor(owner);
      if (editor && nativeEditing) {
        // Desktop input editing stays native; the host strips non-edit commands.
        close(false);
        return;
      }
      event.preventDefault();
      // An embedded control never falls through to the containing clip/match.
      if (!owner || !owner.isConnected || owner.closest("[inert]") ||
        owner.matches(":disabled") || (!editor && !owner.dataset.mmContext)) {
        if (!inside(source ?? null)) close(false);
        return;
      }
      if (editor) editing.current = editingActions(owner);
      else if (resolver.current(owner).length === 0) return close(false);
      const syntheticKeyboard = !keyboard && "button" in event && event.button !== 2 &&
        event.clientX === 0 && event.clientY === 0;
      const bounds = keyboard || syntheticKeyboard ? owner.getBoundingClientRect() : undefined;
      const next = {
        owner, editor,
        x: bounds ? bounds.left + 10 : (event as MouseEvent).clientX,
        y: bounds ? bounds.bottom : (event as MouseEvent).clientY,
      };
      requestRef.current = next;
      hideChild(); setRequest(next);
    }
    const context = (event: MouseEvent) => open(event, false);
    const outside = (event: PointerEvent) => {
      if (inside(event.target as Node)) return;
      close(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        if (inside(event.target as Node)) {
          event.preventDefault();
          return;
        }
        if (!event.repeat && !event.isComposing) open(event, true);
        return;
      }
      if (!requestRef.current || !menu.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if(branchRef.current)hideChild(true);else close(true);
      } else if(event.key==="ArrowLeft" && branchRef.current){event.preventDefault();hideChild(true);
      } else if(event.key==="ArrowRight" && document.activeElement instanceof HTMLButtonElement && document.activeElement.dataset.branch){
        event.preventDefault();openChild(document.activeElement.dataset.branch,document.activeElement,true);
      } else if (event.key === "Tab") {
        // Move on from the original trigger using the normal tab sequence.
        close(true);
      } else {
        const inChild=child.current?.contains(document.activeElement);
        const activePanel=inChild?child.current!:menu.current;
        const items = Array.from(activePanel.querySelectorAll<HTMLButtonElement>("[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio]"));
        const next = menuFocusIndex(event.key, items.indexOf(document.activeElement as HTMLButtonElement), items.length);
        if (next !== undefined) {
          event.preventDefault();
          if(!inChild)hideChild();
          items[next].focus({ preventScroll: true });
        }
      }
    };
    const scrolled = (event: Event) => {
      if (!(event.target instanceof Node) || !inside(event.target)) close(false);
    };
    const disengage = () => close(false);
    // Escape must close this menu before the parent filter/dialog/player acts on it.
    window.addEventListener("keydown", key, true);
    document.addEventListener("contextmenu", context, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("blur", disengage);
    window.addEventListener("resize", disengage);
    return () => {
      cancelPending();
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("contextmenu", context, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("blur", disengage);
      window.removeEventListener("resize", disengage);
    };
  }, [nativeEditing]);

  const actions = request?.owner.isConnected
    ? request.editor ? editing.current : resolve(request.owner)
    : [];
  const host = request?.owner.closest("[role=dialog],#video-filters") ?? document.body;
  const hasMenu = actions.length > 0;
  useLayoutEffect(() => {
    const panel = menu.current;
    if (!request || !hasMenu || !panel) return;
    // Top layer prevents a preview editor menu from clipping in a transformed
    // Radix dialog while leaving its DOM and focus inside that dialog.
    if (typeof panel.showPopover === "function" && !panel.matches(":popover-open")) panel.showPopover();
    const box = panel.getBoundingClientRect();
    const viewport = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight };
    const position = menuPosition(request.x, request.y, box.width, box.height, viewport);
    panel.style.left = position.left + "px";
    panel.style.top = position.top + "px";
    panel.querySelector<HTMLElement>("[role=menuitem],[role=menuitemcheckbox]")?.focus({ preventScroll: true });
  }, [request, hasMenu, host]);

  const parent=actions.find(a=>a.id===branch&&a.children?.length);
  useLayoutEffect(()=>{
    const b=trigger.current,panel=child.current;if(!b||!panel||!request||!parent)return;
    if(panel.showPopover&&!panel.matches(":popover-open"))panel.showPopover();
    const rect=panel.getBoundingClientRect(), place=childMenuPosition(b.getBoundingClientRect(),rect.width,rect.height,
      {left:0,top:0,right:document.documentElement.clientWidth,bottom:document.documentElement.clientHeight});
    side.current=place.side;panel.dataset.side=place.side;panel.style.left=place.left+"px";panel.style.top=place.top+"px";
    if(focusChild.current){panel.querySelector<HTMLElement>("[role=menuitemradio]")?.focus({preventScroll:true});focusChild.current=false}
  },[branch,request]);
  if (!request || !hasMenu) return null;
  function run(a:ContextAction){
    if(requestRef.current!==request||!request?.owner.isConnected)return;
    close(true);a.run?.();
  }
  const heading=request.editor?"文字操作":request.owner.dataset.mmContext==="match"?"对局操作":request.owner.dataset.mmContext==="game-switch"?"游戏切换":"快捷操作";
  return createPortal(<><div ref={menu} className="mmContextMenu" role="menu" aria-label={heading} popover="manual"
    onPointerLeave={leftPanel} onClick={(e:ReactMouseEvent)=>e.stopPropagation()}>
    <div className="mmMenuHeading" aria-hidden="true">{heading}</div>
    {actions.map(a=>{const Icon=a.checked!==undefined?Check:icons[a.id]??FolderOpen;return <button key={a.id} role={a.checked===undefined?"menuitem":"menuitemcheckbox"} aria-checked={a.checked} type="button" tabIndex={-1}
      data-branch={a.children?a.id:undefined} aria-haspopup={a.children?"menu":undefined} aria-expanded={a.children?branch===a.id:undefined}
      onPointerMove={e=>{if(e.pointerType==="mouse"||e.pointerType==="pen")aim(a,e.currentTarget,e.clientX,e.clientY)}}
      onPointerEnter={e=>{if(e.pointerType==="mouse"||e.pointerType==="pen")aim(a,e.currentTarget,e.clientX,e.clientY)}}
      onClick={e=>a.children?openChild(a.id,e.currentTarget,true):run(a)}>
      <Icon aria-hidden="true" size={15} style={a.checked===false?{visibility:"hidden"}:undefined}/><span>{a.label}</span>{a.children&&<ChevronRight className="mmBranchArrow" size={14} aria-hidden="true"/>}</button>})}
    {request.editor&&<span className="mmContextPasteHint">粘贴：按 Esc 回到输入框，再按 Ctrl+V（Mac：⌘V）</span>}
  </div>{parent&&<div className="mmContextMenu mmContextSubmenu" ref={child} role="menu" aria-label={parent.label} popover="manual"
    onPointerEnter={cancelPending} onPointerLeave={leftPanel} onClick={(e:ReactMouseEvent)=>e.stopPropagation()}>
    <div className="mmMenuHeading" aria-hidden="true">{parent.label}</div>
    {parent.children!.map(a=><button key={a.id} type="button" role="menuitemradio" aria-checked={!!a.checked} tabIndex={-1} onClick={()=>run(a)}>
      <Check size={15} aria-hidden="true" style={{visibility:a.checked?"visible":"hidden"}}/><span>{a.label}</span></button>)}
  </div>}</>,host);
}
