import {isMoved, placementOffset, textParts, type TextPlacement, type TextPart} from "./poster-prefs";

import {firstPaintHeroX} from "./hero-rail";

type Offset={x:number,y:number};
const stripeSelector=".accountMatch > .stripe";
let pending:TextPlacement|undefined;
let sharedTextRails=false;
let refresh:(()=>void)|undefined;

export function applyTextPositions(positions?:TextPlacement, shared=false){
  pending=positions;
  sharedTextRails=shared;
  refresh?.();
}

/** Match the four-character LoL default name rail, independent of the label's text length. */
export function sharedHeroTextWidth(copy:HTMLElement){
  const title=copy.querySelector("strong");
  if(!title)return copy.getBoundingClientRect().width;
  const glyph=getComputedStyle(title),outer=getComputedStyle(copy);
  const px=(v:string)=>Number.parseFloat(v)||0;
  return 4*(px(glyph.fontSize)+px(glyph.letterSpacing))+
    px(outer.paddingLeft)+px(outer.paddingRight)+px(outer.borderLeftWidth)+px(outer.borderRightWidth);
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
  let accounts:HTMLElement[]=[];
  const references=new Set<HTMLElement>();
  // Exactly one real header per account remains measurable, even when no
  // banner from that account is onscreen. Translates do not resize these boxes.
  const referenceResize=new ResizeObserver(()=>flush());
  const intersection=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const stripe=entry.target as HTMLElement;
      if(entry.isIntersecting&&rows.has(stripe))onscreen.add(stripe);
      else onscreen.delete(stripe);
    }
    queue();
  },{rootMargin:"160px 0px"});
  function carriesRow(node:Node){
    return node instanceof Element &&
      (node.matches(".accountMatch,.stripe")||!!node.querySelector(stripeSelector));
  }
  const watch=new MutationObserver(records=>{
    const addedOrRemoved=records.some(r=>r.type==="childList"&&
      (Array.from(r.addedNodes).some(carriesRow)||Array.from(r.removedNodes).some(carriesRow)));
    const layoutAnchorChanged=records.some(r=>r.type==="attributes");
    if(addedOrRemoved)needsRows=true;
    // React has committed the new rows and scroll state when this observer runs.
    // Do not let a paint show a default anchor while waiting for the first
    // asynchronous IntersectionObserver delivery on the replacement rows.
    if(addedOrRemoved||layoutAnchorChanged)flush();
    else if(records.some(r=>(r.target instanceof Element?r.target:r.target.parentElement)?.closest(stripeSelector)))queue();
  });
  const rootWatch=new MutationObserver(queue);
  let lastWidth:number|undefined, releaseFrame=0;
  const resize=new ResizeObserver(()=>{
    const stage=root.querySelector<HTMLElement>(".stage > main");
    const width=stage?.clientWidth;
    if(width&&lastWidth!==undefined&&width!==lastWidth){
      // Edge may reuse the *old* container query and rendered width of a row
      // skipped by content-visibility:auto, even on its first visible frame.
      // Invalidate its cached geometry only on a resize, never on scroll.
      root.dataset.mmRefreshRails="";
      dropSeed(); // never expose the previous width's account offset during the responsive flush
      for(const el of offsets.keys())if(el.dataset.posterCopy==="hero")clear(el);
      void root.offsetWidth;
      flush(); // publish the newly computed rail while even skipped headers have current geometry
      cancelAnimationFrame(releaseFrame);
      releaseFrame=requestAnimationFrame(()=>{
        releaseFrame=0;delete root.dataset.mmRefreshRails;
      });
    }
    if(width)lastWidth=width;
    queue();
  });
  // Only layout geometry is shared. Saved profiles and any per-label collision
  // handling stay in their original coordinate system. Do not query offscreen text.
  const seeded=new Set<HTMLElement>();
  function dropSeed(){
    for(const group of seeded){
      group.style.removeProperty("--mmp-hero-first-x");
      group.style.removeProperty("--mmp-hero-first-y");
      delete group.dataset.heroRailReady;
    }
    seeded.clear();
  }
  function clear(el:HTMLElement){
    el.removeAttribute("data-poster-copy-moved");
    el.style.removeProperty("--mmp-copy-x");
    el.style.removeProperty("--mmp-copy-y");
    offsets.delete(el);
  }
  function queue(){
    if(monitoring&&!frame)frame=requestAnimationFrame(draw);
  }
  function flush(){
    if(!monitoring)return;
    if(frame)cancelAnimationFrame(frame);
    draw();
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
      accounts=Array.from(root.querySelectorAll<HTMLElement>(".accountSection"));
      referenceResize.disconnect();
      for(const ref of references)ref.parentElement?.removeAttribute("data-mm-rail-reference");
      references.clear();
      for(const group of accounts){
        const row=group.querySelector<HTMLElement>(":scope > .accountMatch > .stripe");
        if(!row)continue;
        references.add(row);row.parentElement!.setAttribute("data-mm-rail-reference","");
        referenceResize.observe(row);
        const label=row.querySelector(".heroInfo > strong");if(label)referenceResize.observe(label);
      }
      const current=new Set(root.querySelectorAll<HTMLElement>(stripeSelector));
      for(const r of rows)if(!current.has(r)){
        intersection.unobserve(r);rows.delete(r);onscreen.delete(r);
      }
      for(const r of current)if(!rows.has(r)){
        rows.add(r);intersection.observe(r);
        // Read the contained outer box, not an offscreen banner subtree. Only seed rows about to be painted.
        const outer=r.parentElement?.getBoundingClientRect();
        if(outer?.width&&outer.bottom>=-160&&outer.top<=innerHeight+160)onscreen.add(r);
      }
    }
    for(const el of offsets.keys())if(!el.isConnected||!isMoved(positions?.[nameOf(el)]))clear(el);
    if(!positions)return;
    const picked:{box:DOMRect;el:HTMLElement;arrow?:DOMRect;reference:boolean}[]=[];
    for(const row of new Set([...references,...onscreen])){
      const reference=references.has(row);
      const box=row.getBoundingClientRect();
      // Do not force the inner layout of offscreen banners.
      if(!box.width||(!reference&&(box.bottom< -160||box.top>innerHeight+160)))continue;
      const arrow=row.querySelector(".matchExpand svg")?.getBoundingClientRect();
      for(const name of textParts){
        if(!isMoved(positions[name]))continue;
        const el=row.querySelector<HTMLElement>('[data-poster-copy="'+name+'"]');
        if(el?.textContent?.trim())picked.push({box,el,arrow,reference});
      }
    }
    for(const {el} of picked)if(!offsets.has(el)){
      el.setAttribute("data-poster-copy-moved","");
      offsets.set(el,{x:0,y:0});
    }
    if(!isMoved(positions.hero))dropSeed();
    for(const group of seeded)if(!group.isConnected)seeded.delete(group);
    const plans=new Map<HTMLElement,{x:string;y:number}>();
    const next=picked.map(({box,el,arrow,reference})=>{
      const base=offsets.get(el)!,p=positions[nameOf(el)]!;
      const now=el.getBoundingClientRect();
      const right=Math.min(box.width-6,arrow?.width?arrow.left-box.left-7:Infinity);
      if(now.width<=0||now.height<=0)return {el,base,x:0,y:0};
      // Use the CSS container breakpoint, and keep the stored position intact.
      const style=getComputedStyle(el);
      const auto=style.getPropertyValue("--mmp-row-auto-placement").trim()==="1";
      // The compact CSS may have masked an inline X; measure the actual
      // applied translation, not a pixel offset remembered from the old width.
      const actualX=nameOf(el)==="hero"?(auto?0:parseFloat(style.translate)||0):base.x;
      const anchor=now.left-box.left-actualX;
      const heroRail=sharedTextRails&&nameOf(el)==="hero"&&!auto;
      const measure=heroRail?sharedHeroTextWidth(el):now.width;
      let x=auto?0:placementOffset(anchor,measure,6,right,p.x);
      if(heroRail)x=Math.min(x,placementOffset(anchor,now.width,6,right,100));
      const result=!auto&&nameOf(el)==="hero"&&!isMoved(positions.result)?
        el.parentElement?.querySelector<HTMLElement>('[data-poster-copy="result"]'):undefined;
      let ink:number|undefined;
      const resultInk=()=>ink??=(result?firstPaintedTextX(result):Infinity);
      // Never seed account geometry from an arbitrary newly visible row:
      // Edge can render it with a transient font or anchor after resizing.
      if(reference&&nameOf(el)==="hero"){
        const group=el.closest<HTMLElement>(".accountSection");
        if(group&&!plans.has(group))plans.set(group,{
          // Explicitly publish zero on compact rows. Leaving a prior wide seed
          // on the account can leak stale translate into a first painted Edge frame.
          x:auto?"0px":firstPaintHeroX(anchor,right,p.x,heroRail?measure:undefined,
            p.x>0&&Number.isFinite(resultInk())?resultInk()-box.left:undefined),
          y:placementOffset(now.top-box.top-base.y,now.height,4,box.height-4,p.y),
        });
      }
      if(result&&x>0){
        const edge=now.right-actualX;
        // On a wide row, retain the authored hero position wherever it still
        // leaves room for the result. Centered columns often have empty margins.
        if(edge+x+8>result.getBoundingClientRect().left)
          x=Math.max(0,Math.min(x,resultInk()-edge-8));
      }
      return {el,base,x,y:placementOffset(now.top-box.top-base.y,now.height,4,box.height-4,p.y)};
    });
    for(const [group,{x,y}] of plans){
      const style=group.style, yValue=`${y}px`;
      if(style.getPropertyValue("--mmp-hero-first-x")!==x)style.setProperty("--mmp-hero-first-x",x);
      if(style.getPropertyValue("--mmp-hero-first-y")!==yValue)style.setProperty("--mmp-hero-first-y",yValue);
      if(!seeded.has(group)){group.dataset.heroRailReady="";seeded.add(group);}
    }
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
    cancelAnimationFrame(releaseFrame);releaseFrame=0;lastWidth=undefined;delete root.dataset.mmRefreshRails;
    referenceResize.disconnect();
    for(const ref of references)ref.parentElement?.removeAttribute("data-mm-rail-reference");
    references.clear();intersection.disconnect();rows.clear();onscreen.clear();accounts=[];
    window.removeEventListener("resize",queue);
    for(const el of offsets.keys())clear(el);
    dropSeed();
  }
  // Remember values, not the mutable editor object: drafts may be applied repeatedly.
  // Do not throw away warm offsets on a scroll, or on an unrelated art setting.
  let previous:Record<TextPart,string>|undefined,previousShared:boolean|undefined;
  function reconcile(){
    const points=Object.fromEntries(textParts.map(k=>[k,`${pending?.[k]?.x??0}/${pending?.[k]?.y??0}`])) as Record<TextPart,string>;
    const changed=new Set(textParts.filter(k=>previous&&previous[k]!==points[k]));
    if(previousShared!==undefined&&previousShared!==sharedTextRails)changed.add("hero");
    // A change to the result's location also changes the hero collision boundary.
    if(changed.has("result"))changed.add("hero");
    previous=points;previousShared=sharedTextRails;
    if(!textParts.some(k=>isMoved(pending?.[k]))){stop();return;}
    if(!monitoring){
      monitoring=true;needsRows=true;
      watch.observe(root,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:["data-centered"]});
      rootWatch.observe(document.documentElement,{attributes:true,attributeFilter:["style","data-appearance-typography"]});
      resize.observe(root);
      const stage=root.querySelector(".stage");if(stage)resize.observe(stage);
      window.addEventListener("resize",queue,{passive:true});
      void document.fonts?.ready.then(queue);
      flush();
      return;
    }
    if(changed.size){
      for(const el of offsets.keys())if(changed.has(nameOf(el)))clear(el);
      flush(); // publish the new first-paint rail before a previously visited row can appear
    }else queue();
  }
  refresh=reconcile;reconcile();
  return ()=>{if(refresh===reconcile)refresh=undefined;stop();};
}
