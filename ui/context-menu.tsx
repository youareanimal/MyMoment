import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { menuFocusIndex, menuPosition } from "./context-menu-model";
import "./context-menu.css";

const candidates = "[data-mm-context],button,a[href],input,textarea,select,video,audio,[contenteditable],[role=button],[role=menuitem],[role=menuitemcheckbox]";
const textInputs = new Set(["text", "search", "url", "tel", "email", "password"]);

export type ContextAction = { id: string; label: string; run: () => void; checked?: boolean };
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
  useLayoutEffect(() => { resolver.current = resolve; });

  function close(restore: boolean) {
    const active = requestRef.current;
    if (!active) return;
    requestRef.current = undefined;
    setRequest(undefined);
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
        if (!menu.current?.contains(source ?? null)) close(false);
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
      setRequest(next);
    }
    const context = (event: MouseEvent) => open(event, false);
    const outside = (event: PointerEvent) => {
      if (menu.current?.contains(event.target as Node)) return;
      close(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        if (menu.current?.contains(event.target as Node)) {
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
        close(true);
      } else if (event.key === "Tab") {
        // Move on from the original trigger using the normal tab sequence.
        close(true);
      } else {
        const items = Array.from(menu.current.querySelectorAll<HTMLButtonElement>("[role=menuitem],[role=menuitemcheckbox]"));
        const next = menuFocusIndex(event.key, items.indexOf(document.activeElement as HTMLButtonElement), items.length);
        if (next !== undefined) {
          event.preventDefault();
          items[next].focus({ preventScroll: true });
        }
      }
    };
    const scrolled = (event: Event) => {
      if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) close(false);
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

  if (!request || !hasMenu) return null;
  return createPortal(
    <div ref={menu} className="mmContextMenu" role="menu" aria-label={request.editor ? "编辑文字" : "快捷操作"}
      popover="manual" onClick={(event: ReactMouseEvent) => event.stopPropagation()}>
      {actions.map(action => (
        <button key={action.id} role={action.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={action.checked} type="button" tabIndex={-1} onClick={() => {
          if (requestRef.current !== request || !request.owner.isConnected) return;
          close(true);
          action.run();
        }}>{action.label}</button>
      ))}
      {request.editor && <span className="mmContextPasteHint">粘贴：按 Esc 回到输入框，再按 Ctrl+V（Mac：⌘V）</span>}
    </div>,
    host,
  );
}
