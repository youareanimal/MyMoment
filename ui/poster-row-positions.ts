import {isMoved, placementOffset, textParts, type TextPlacement, type TextPart} from "./poster-prefs";

type Offset={x:number,y:number};
let pending:TextPlacement|undefined;
let refresh:(()=>void)|undefined;

export function applyTextPositions(positions?:TextPlacement){
  pending=positions;
  refresh?.();
}

/**
 * Keep the real text elements in their grid slots and only translate their
 * painted boxes. Their natural layout and the map/poster/video controls
 * therefore don't depend on overrides or change on viewport resize.
 */
export function mountTextPositions(root:HTMLElement){
  let frame=0;
  let monitoring=false, needsRows=false;
  const offsets=new Map<HTMLElement,Offset>();
  const rows=new Set<HTMLElement>();
  const onscreen=new Set<HTMLElement>();
  const intersection=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const stripe=entry.target as HTMLElement;
      if(entry.isIntersecting&&rows.has(stripe))onscreen.add(stripe);else onscreen.delete(stripe);
    }
    queue();
  },{rootMargin:"160px 0px"});
  const watch=new MutationObserver(records=>{
    if(records.some(v=>v.type==="childList"))needsRows=true;
    queue();
  });
  const rootWatch=new MutationObserver(queue);
  const resize=new ResizeObserver(queue);
  function clear(el:HTMLElement){
    el.removeAttribute("data-poster-copy-moved");
    el.style.removeProperty("--mmp-copy-x");
    el.style.removeProperty("--mmp-copy-y");
    offsets.delete(el);
  }
  function queue(){
    if(monitoring&&!frame)frame=requestAnimationFrame(draw);
  }
  const nameOf=(el:HTMLElement)=>el.dataset.posterCopy as TextPart;
  function firstPaintedTextX(el:HTMLElement):number {
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    let left=Infinity;
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(!node.textContent?.trim())continue;
      range.selectNode(node);
      const parent=node.parentElement?.getBoundingClientRect();
      for(const r of range.getClientRects())if(r.width>0)
        left=Math.min(left,Math.max(r.left,parent?.left??r.left));
    }
    return left;
  }
  function draw(){
    frame=0;
    const positions=pending;
    if(needsRows){
      needsRows=false;
      const current=new Set(root.querySelectorAll<HTMLElement>(".accountMatch > .stripe"));
      for(const r of rows)if(!current.has(r)){
        intersection.unobserve(r);rows.delete(r);onscreen.delete(r);
      }
      for(const r of current)if(!rows.has(r)){rows.add(r);intersection.observe(r);}
    }
    for(const el of offsets.keys())if(!el.isConnected||!isMoved(positions?.[nameOf(el)]))clear(el);
    if(!positions)return;
    const picked:{box:DOMRect;el:HTMLElement;arrow?:DOMRect}[]=[];
    for(const row of onscreen){
      const box=row.getBoundingClientRect();
      // Do not force the inner layout of off-screen content-visibility rows.
      if(!box.width||box.bottom< -160||box.top>innerHeight+160)continue;
      const arrow=row.querySelector(".matchExpand svg")?.getBoundingClientRect();
      for(const name of textParts){
        if(!isMoved(positions[name]))continue;
        const el=row.querySelector<HTMLElement>('[data-poster-copy="'+name+'"]');
        if(el?.textContent?.trim())picked.push({box,el,arrow});
      }
    }
    for(const {el} of picked)if(!offsets.has(el)){
      el.setAttribute("data-poster-copy-moved","");
      offsets.set(el,{x:0,y:0});
    }
    const next=picked.map(({box,el,arrow})=>{
      const base=offsets.get(el)!,p=positions[nameOf(el)]!;
      const now=el.getBoundingClientRect();
      const right=Math.min(box.width-6,arrow?.width?arrow.left-box.left-7:Infinity);
      if(now.width<=0||now.height<=0)return {el,base,x:0,y:0};
      // Use the CSS container breakpoint, and keep the stored position intact.
      const auto=getComputedStyle(el).getPropertyValue("--mmp-row-auto-placement").trim()==="1";
      let x=auto?0:placementOffset(now.left-box.left-base.x,now.width,6,right,p.x);
      if(!auto&&nameOf(el)==="hero"&&x>0&&!isMoved(positions.result)){
        const result=el.parentElement?.querySelector<HTMLElement>('[data-poster-copy="result"]');
        const edge=now.right-base.x;
        // On a wide row, retain the authored hero position wherever it still
        // leaves room for the result. Centered columns often have empty margins.
        if(result&&edge+x+8>result.getBoundingClientRect().left)
          x=Math.max(0,Math.min(x,firstPaintedTextX(result)-edge-8));
      }
      return {el,base,x,y:placementOffset(now.top-box.top-base.y,now.height,4,box.height-4,p.y)};
    });
    for(const {el,base,x,y} of next){
      const tx=Math.round(x*64)/64,ty=Math.round(y*64)/64;
      if(tx===base.x&&ty===base.y)continue;
      el.style.setProperty("--mmp-copy-x",tx+"px");el.style.setProperty("--mmp-copy-y",ty+"px");
      offsets.set(el,{x:tx,y:ty});
    }
  }
  function stop(){
    if(!monitoring)return;
    monitoring=false;cancelAnimationFrame(frame);frame=0;
    watch.disconnect();rootWatch.disconnect();resize.disconnect();
    intersection.disconnect();rows.clear();onscreen.clear();
    window.removeEventListener("resize",queue);
    for(const el of offsets.keys())clear(el);
  }
  function reconcile(){
    if(!textParts.some(k=>isMoved(pending?.[k]))){stop();return;}
    if(!monitoring){
      monitoring=true;needsRows=true;
      watch.observe(root,{childList:true,subtree:true,characterData:true});
      rootWatch.observe(document.documentElement,{attributes:true,attributeFilter:["style","data-appearance-typography"]});
      resize.observe(root);
      const stage=root.querySelector(".stage");if(stage)resize.observe(stage);
      window.addEventListener("resize",queue,{passive:true});
      void document.fonts?.ready.then(queue);
    }
    queue();
  }
  refresh=reconcile;reconcile();
  return ()=>{if(refresh===reconcile)refresh=undefined;stop();};
}
