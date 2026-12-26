// Runs inside the same real React application + browser fixture as the hero rail regression.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
export async function checkGameSwitch({ evaluate, send }) {
  // A Windows/headless user's OS animation setting can differ from Linux.
  // Test the full-motion path explicitly, and reduced-motion separately below.
  await send("Page.bringToFront");
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await evaluate(`(async()=>{
    const end=performance.now()+6000;
    while((document.hidden||!document.querySelector('[data-window-total="1200"]')||document.querySelectorAll(".accountMatch").length<5)&&performance.now()<end)await new Promise(r=>setTimeout(r,20));
    if(document.hidden||!document.querySelector('[data-window-total="1200"]')||document.querySelectorAll(".accountMatch").length<5)
      throw Error("Motion regression page did not finish loading: "+JSON.stringify({
        url:location.href, ready:document.readyState, hidden:document.hidden,
        theme:document.querySelector(".shell")?.dataset.theme,
        total:document.querySelector("[data-window-total]")?.dataset.windowTotal,
        mounted:document.querySelectorAll(".accountMatch").length
      }));
    localStorage.removeItem("mymoment.game-switch-motion.v1");
  })()`);
  const tabs = () =>
    evaluate(
      "Array.from(document.querySelectorAll('[data-game-tab]')).map(x=>x.dataset.gameTab)",
    );
  assert.deepEqual(await tabs(), ["lol", "val"]);
  async function menu(label, option) {
    return evaluate(`(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const waitFor=async(get,ms)=>{
        const end=performance.now()+ms;
        let v;while(!(v=get())&&performance.now()<end)await sleep(20);
        return v;
      };
      const tab=document.querySelector('[data-game-tab=val]');
      let item;
      // The native menu closes on a legitimate scroll/resize. In a fresh
      // test document, the fixture's async layout can still emit one.
      // Only retry *opening* before any action is taken.
      for(let attempt=0;attempt<2&&!item;attempt++){
        tab.focus({preventScroll:true});
        tab.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true}));
        item=await waitFor(()=>[...document.querySelectorAll('.mmContextMenu:popover-open button')].find(x=>x.textContent.trim()===${JSON.stringify(label)}),1200);
      }
      if(!item)throw Error('Missing menu: '+${JSON.stringify(label)});
      item.click();
      if(${!!option}){
        const hit=await waitFor(()=>[...document.querySelectorAll('.mmContextSubmenu:popover-open [role=menuitemradio]')].find(x=>x.textContent.trim()===${JSON.stringify(option ?? "")}),1200);
        if(!hit)throw Error("Missing submenu item");
        hit.click();
      }
      if(!await waitFor(()=>!document.querySelector(".mmContextMenu:popover-open"),1200))throw Error("Motion menu did not close on selection");
      return JSON.parse(localStorage.getItem('mymoment.game-switch-motion.v1'));
    })()`);
  }
  const click = (game) =>
    evaluate(`document.querySelector('[data-game-tab=${game}]').click(); true`);
  const active = () =>
    evaluate("document.querySelector('.shell').dataset.theme");
  const next = async () => ((await active()) === "lol" ? "val" : "lol");
  for (const [mode, label] of [
    ["parallax", "视差淡入淡出"],
    ["reveal", "软边滑动揭幕"],
  ]) {
    const prefs = await menu("壁纸切换动效", label);
    assert.equal(prefs.paper, mode);
    const dest = await next();
    // Exercise real decoding plus a deterministic slow completion signal.
    // Observe the actual DOM/WAAPI effects, with the click and sampling in
    // the same browser task. Frames/refresh rates are not a wall-clock budget.
    const detail = await evaluate(`(async()=>{
      const mode=${JSON.stringify(mode)},game=${JSON.stringify(dest)};
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const decode=HTMLImageElement.prototype.decode;
      let release,requests=0;
      if(mode==="parallax"){
        const gate=new Promise(r=>release=r);
        HTMLImageElement.prototype.decode=function(){
          requests++;return decode.call(this).then(()=>gate,()=>gate);
        };
      }
      const incoming=()=>document.querySelector(".mm-motion-wallpapers > [data-mm-motion-role=incoming]");
      const rows=()=>document.querySelector(".stage > main")?.getAnimations({subtree:true}).filter(a=>a.effect?.target?.matches(".accountMatch"))??[];
      let waitingVerified=false;
      try {
        document.querySelector("[data-game-tab="+game+"]").click();
        if(mode==="parallax"){
          // Deliberately longer than the old 45-frame (~750ms) observation
          // window. A slow decode must leave the old paint in place and hold
          // the real incoming rows at their zero-time positions.
          await sleep(1100);
          if(incoming()?.style.opacity!=="0"||!requests||incoming().getAnimations().length||
             getComputedStyle(document.querySelector(".mm-wallpaper")).visibility!=="hidden"||
             !rows().length||rows().some(a=>a.playState!=="paused"||a.currentTime!==0))
            throw Error("Slow wallpaper decoding revealed content early");
          waitingVerified=true;
          release();
        }
        const deadline=performance.now()+6000;
        let effect;
        while(performance.now()<deadline){
          effect=incoming()?.getAnimations().find(a=>a.effect.getKeyframes().some(f=>f.transform))?.effect;
          if(effect)break;
          await sleep(12);
        }
        if(!effect)throw Error("Wallpaper effect not mounted: "+JSON.stringify({
          game,mode,theme:document.querySelector(".shell").dataset.theme,hidden:document.hidden,
          reduced:matchMedia("(prefers-reduced-motion:reduce)").matches,
          frames:document.querySelector(".mm-motion-wallpapers")?.childElementCount,
          incoming:incoming()?.style.cssText,decodes:requests,
          paper:document.querySelector(".mm-wallpaper")?.style.backgroundImage?.slice(0,100),
        }));
        const frames=effect.getKeyframes(),photo=effect.target.querySelector(".mm-motion-photo"),
              settling=photo?.getAnimations().find(a=>a.effect.getKeyframes().some(f=>f.filter)),
              settle=settling?.effect;
        // The underlying inline photo must already be blurred even if the
        // compositor has not activated the delayed effect. Verify both modes
        // at explicit timeline positions, including the slide/settle boundary.
        const inlineBlur=photo?.style.filter, inlineScale=photo?.style.transform;
        const clockOrigins=[...document.querySelector(".mm-motion-wallpapers").getAnimations({subtree:true})].map(a=>a.startTime);
        const synchronized=clockOrigins.every(t=>t===clockOrigins[0]&&t!==null);
        const blurSamples=[];
        if(settling){
          const previous=settling.currentTime;
          settling.pause();
          for(const t of [0,100,399,400,450,600,850,1100,1249]){
            settling.currentTime=t;
            const filter=getComputedStyle(photo).filter;
            blurSamples.push(Number(filter.match(/blur\\(([\\d.]+)px\\)/)?.[1]??0));
          }
          settling.currentTime=previous;
          settling.play();
        }
        return {from:frames[0].transform,mask:effect.target.style.maskImage,duration:effect.getTiming().duration,
          blur:settle?.getKeyframes()[0].filter,origin:photo?.style.transformOrigin,inlineBlur,inlineScale,synchronized,blurSamples,
          settleDuration:settle?.getTiming().duration,settleDelay:settle?.getTiming().delay,
          rows:rows().length,waitingVerified, resumed:rows().every(a=>a.playState!=="paused")};
      } finally {
        release?.();HTMLImageElement.prototype.decode=decode;
      }
    })()`);
    assert.equal(await active(), dest);
    assert.equal(detail.duration, 400);
    assert.equal(detail.settleDuration, 850);
    assert.equal(detail.settleDelay, 400);
    assert.equal(detail.waitingVerified, mode === "parallax");
    assert.ok(
      detail.resumed,
      "rows remained paused after the wallpaper started",
    );
    assert.match(
      detail.from,
      new RegExp(
        dest === "lol" ? "translateX\\((?:7|100)%" : "translateX\\(-(?:7|100)%",
      ),
    );
    assert.equal(!!detail.mask, mode === "reveal");
    assert.match(detail.blur, /blur\(24px\)/);
    assert.match(detail.inlineBlur, /blur\(24px\)/, "incoming image must be blurred before WAAPI activation");
    assert.equal(detail.inlineScale, "scale(1.12)");
    assert.equal(detail.synchronized, true, "wallpaper layers have a shared timeline");
    assert.deepEqual(detail.blurSamples.slice(0,4),[24,24,24,24]);
    assert.ok(detail.blurSamples.slice(4).every((v,i)=>v<=detail.blurSamples[i+3]&&v>=0));
    assert.ok(detail.blurSamples.at(-1)<0.1);
    console.log(mode,"wallpaper blur trajectory",JSON.stringify(detail.blurSamples));
    assert.equal(detail.origin, dest === "lol" ? "25% 50%" : "75% 50%");
    assert.ok(detail.rows > 0);
    // Reverse before completion; never expose the resting sharp wallpaper.
    await click(await next());
    assert.equal(
      await evaluate(
        "getComputedStyle(document.querySelector('.mm-wallpaper')).visibility",
      ),
      "hidden",
    );
    assert.equal(
      await evaluate(`(async()=>{
      const end=performance.now()+6000;
      while(document.querySelector(".mm-motion-wallpapers")&&performance.now()<end)
        await new Promise(r=>setTimeout(r,25));
      return document.querySelectorAll(".mm-motion-wallpapers").length
    })()`),
      0,
    );
  }
  // Pixel regression on the real reveal layer, in both directions. A
  // high-contrast black/white fixture exposes even a one-pixel hard seam.
  // Freeze the actual WAAPI timeline at selected timestamps and sample the
  // browser's composited pixels, not a separately reimplemented gradient.
  for (const game of ["lol", "val"]) {
    if (await active() === game) {
      await click(await next());
      await evaluate(`(async()=>{
        const deadline=performance.now()+7000;
        while(document.querySelector(".mm-motion-wallpapers")&&performance.now()<deadline)
          await new Promise(r=>setTimeout(r,20));
        if(document.querySelector(".mm-motion-wallpapers"))throw Error("Reveal did not settle");
      })()`);
    }
    await click(game);
    const setup=await evaluate(`(async()=>{
      const deadline=performance.now()+7000;
      let layer,frame,photo,animations;
      while(performance.now()<deadline){
        layer=document.querySelector(".mm-motion-wallpapers");
        frame=layer?.querySelector(":scope > [data-mm-motion-role=incoming]");
        photo=frame?.querySelector(".mm-motion-photo");
        animations=layer?.getAnimations({subtree:true});
        if(frame&&photo&&animations?.some(a=>a.effect.target===frame))break;
        await new Promise(r=>setTimeout(r,10));
      }
      if(!photo||!frame||!animations?.length)throw Error("No live reveal to sample");
      const shell=document.querySelector(".shell");
      const cleanup=[];
      function change(el,prop,value){const before=el.style[prop];el.style[prop]=value;cleanup.push(()=>el.style[prop]=before);}
      for(const child of shell.children)if(child!==layer)change(child,"visibility","hidden");
      for(const old of layer.querySelectorAll(".mm-motion-frame"))change(old,"backgroundColor",old===frame?"white":"black");
      for(const pic of layer.querySelectorAll(".mm-motion-photo"))change(pic,"visibility","hidden");
      for(const a of animations){a.pause();a.currentTime=0;}
      window.__mmRevealProbe={layer,frame,photo,animations,cleanup};
      const shellRect=shell.getBoundingClientRect(),edge=photo.querySelector(".mm-motion-edge");
      return {width:shellRect.width,x:shellRect.x,y:shellRect.y+Math.floor(shellRect.height/2),
        frameWidth:frame.offsetWidth,photoWidth:photo.offsetWidth,edge:!!edge,
        sameImage:edge?.style.backgroundImage===photo.style.backgroundImage,
        mask:frame.style.maskImage};
    })()`);
    assert.ok(Math.abs(setup.frameWidth/setup.width-1.13)<.003,JSON.stringify(setup));
    assert.ok(Math.abs(setup.photoWidth-setup.width)<2,"the wallpaper crop must stay viewport-sized");
    assert.ok(setup.edge&&setup.sameImage,"overlap must use the real incoming image");
    assert.match(setup.mask,/transparent 0%/);
    assert.ok(!setup.mask.includes("--mm-feather-edge"),"mask must not harden near the end");
    try {
      for(const time of [40,200,300,360,396]){
        const geometry=await evaluate(`(async()=>{
          const p=window.__mmRevealProbe;
          for(const a of p.animations)a.currentTime=${time};
          await new Promise(requestAnimationFrame);
          const frame=p.frame.getBoundingClientRect(),shell=document.querySelector(".shell").getBoundingClientRect();
          return {front:${JSON.stringify(game)}==="lol"?frame.left-shell.left:frame.right-shell.left,
            mask:getComputedStyle(p.frame).maskImage};
        })()`);
        assert.equal(geometry.mask.includes("0%"),true);
        const shot=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:false,clip:{
          x:setup.x,y:setup.y,width:Math.floor(setup.width),height:1,scale:1
        }});
        const pixels=await evaluate(`(async()=>{
          const img=new Image();img.src="data:image/png;base64,${shot.data}";await img.decode();
          const canvas=document.createElement("canvas");canvas.width=img.width;canvas.height=1;
          const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0);
          const data=ctx.getImageData(0,0,canvas.width,1).data;
          return Array.from({length:canvas.width},(_,i)=>data[i*4]);
        })()`);
        assert.equal(pixels.length,Math.floor(setup.width));
        let maxError=0;
        for(let x=2;x<pixels.length-2;x+=3){
          const distance=game==="lol"?x+.5-geometry.front:geometry.front-(x+.5);
          const expected=255*Math.max(0,Math.min(1,distance/(setup.width*.13)));
          maxError=Math.max(maxError,Math.abs(pixels[x]-expected));
        }
        // Allow pixel rounding/edge anti-aliasing only; a hard boundary
        // in the final 40% produces errors well above this tolerance.
        assert.ok(maxError<12,game+" at "+time+"ms: composited seam deviation "+maxError);
        console.log(game,"fixed overlap",time+"ms","pixel max error",maxError.toFixed(2));
      }
    }finally{
      await evaluate(`(async()=>{
        const p=window.__mmRevealProbe;delete window.__mmRevealProbe;
        p.cleanup.reverse().forEach(fn=>fn());
        for(const a of p.animations)a.play();
        const deadline=performance.now()+7000;
        while(document.querySelector(".mm-motion-wallpapers")&&performance.now()<deadline)
          await new Promise(r=>setTimeout(r,20));
        if(document.querySelector(".mm-motion-wallpapers"))throw Error("Reveal probe leaked its overlay");
      })()`);
    }
  }
  for (const [card, label] of Object.entries({
    blinds: "百叶窗",
    rise: "逐条上浮",
    slide: "横向滑入",
    scale: "缩放淡入",
    fly: "左侧飞入",
  })) {
    assert.equal((await menu("横幅加载动效", label)).card, card);
    await click(await next());
    const transform = await evaluate(
      "document.querySelector('.accountMatch')?.getAnimations().find(a=>a.effect.getKeyframes().some(f=>f.transform))?.effect.getKeyframes()[0].transform",
    );
    assert.match(
      transform,
      {
        blinds: /rotateX/,
        rise: /translateY/,
        slide: /translateX/,
        scale: /scale/,
        fly: /-100%/,
      }[card],
    );
  }
  assert.equal((await menu("启用切换动画")).enabled, false);
  await click(await next());
  const count = (s) => evaluate(`document.querySelectorAll('${s}').length`);
  assert.equal(await count(".mm-motion-wallpapers"), 0);
  assert.equal(await count(".mm-live-fade-backdrop"), 1);
  await sleep(530);
  await menu("启用切换动画");
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await click(await next());
  assert.equal(await count(".mm-motion-wallpapers,.mm-live-fade-backdrop"), 0);
  await send("Emulation.setEmulatedMedia", { features: [] });
  // Long, tall view: every visible row completes even if its individual
  // delay exceeds the former 2200ms global cleanup. Use the real list and
  // its natural dimensions, not a synthetic clone or a fake animation.
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await menu("横幅加载动效", "百叶窗");
  const rowHeight = await evaluate(
    'document.querySelector(".accountMatch").getBoundingClientRect().height',
  );
  const tallHeight = Math.min(
    6000,
    Math.max(3400, Math.ceil(rowHeight * 25 + 360)),
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1530,
    height: tallHeight,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(200);
  const tall = await evaluate(`(async()=>{
    document.querySelector(".stage > main").scrollTop=0;
    const next=document.querySelector(".shell").dataset.theme==="lol"?"val":"lol";
    document.querySelector("[data-game-tab="+next+"]").click();
    const rows=Array.from(document.querySelectorAll(".accountMatch[data-game="+next+"]")).flatMap(row=>row.getAnimations()).filter(a=>a.effect.getKeyframes().some(f=>f.transform?.includes("rotateX")));
    if(rows.length<20)throw Error("Tall viewport exercised only "+rows.length+" rows");
    const longest=Math.max(...rows.map(a=>a.effect.getComputedTiming().endTime));
    if(longest<=2200)throw Error("Tall fixture did not exceed the former global cutoff");
    const completions=await Promise.allSettled(rows.map(a=>a.finished));
    return {count:rows.length,longest,fulfilled:completions.filter(x=>x.status==="fulfilled").length,
      rejected:completions.filter(x=>x.status==="rejected").length};
  })()`);
  assert.equal(
    tall.fulfilled,
    tall.count,
    "visible row animations must not be cancelled before finishing",
  );
  assert.equal(tall.rejected, 0);
  console.log("Tall viewport:", JSON.stringify(tall));
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1530,
    height: 850,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(150);

  // Contrast with the normal 1100ms decode test above: a pending decoder
  // may outlive the UI wait budget. Releasing cards cannot release the old
  // wallpaper. Reverse before decode and allow the stale result to finish;
  // only the current generation can then reveal.
  await menu("壁纸切换动效", "视差淡入淡出");
  const slow = await evaluate(`(async()=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const decode=HTMLImageElement.prototype.decode,gates=[];
    HTMLImageElement.prototype.decode=function(){
      const real=decode.call(this).catch(()=>{});
      const gate={release:null};
      gates.push(gate);
      const pause=new Promise(r=>gate.release=r);
      return Promise.all([real,pause]).then(()=>{});
    };
    const incoming=()=>document.querySelector(".mm-motion-wallpapers > [data-mm-motion-role=incoming]");
    const overlay=()=>document.querySelector(".mm-motion-wallpapers");
    const rows=()=>document.querySelector(".stage > main").getAnimations({subtree:true}).filter(a=>a.effect?.target?.matches(".accountMatch"));
    const clickOther=()=>document.querySelector("[data-game-tab="+(document.querySelector(".shell").dataset.theme==="lol"?"val":"lol")+"]").click();
    const waitFor=async predicate=>{
      const deadline=performance.now()+6500;
      while(performance.now()<deadline&&!predicate()) await sleep(20);
      if(!predicate())throw Error("Timed out waiting for current wallpaper");
    };
    try{
      clickOther();
      const first=overlay(),old=first?.firstElementChild;
      await sleep(3950);
      if(overlay()!==first||!old?.isConnected||incoming()?.style.opacity!=="0"||
         incoming()?.getAnimations().length||getComputedStyle(document.querySelector(".mm-wallpaper")).visibility!=="hidden")
        throw Error("The timeout discarded the old wallpaper before decode");
      if(!rows().length||rows().some(a=>a.playState==="paused"))
        throw Error("The old wallpaper blocked the recordings list");
      const stale=[...gates];
      if(!stale.length) throw Error("No delayed image observed");
      clickOther();
      const second=overlay();
      if(!second||second===first) throw Error("Reverse did not replace the pending generation");
      stale.forEach(g=>g.release());
      await sleep(170);
      if(overlay()!==second||incoming()?.style.opacity!=="0"||incoming()?.getAnimations().length)
        throw Error("Stale decode started or removed the reversed transition");
      gates.forEach(g=>g.release());
      await waitFor(()=>incoming()?.getAnimations().some(a=>a.effect.getKeyframes().some(f=>f.transform)));
      await waitFor(()=>!overlay());
      // A different late image can also complete in the same generation.
      // Do not depend on a user reverse to recover a timed-out decode.
      clickOther();
      const late=overlay();
      await sleep(3950);
      if(overlay()!==late||incoming()?.style.opacity!=="0"||incoming()?.getAnimations().length)
        throw Error("A late decode was discarded instead of preserving old pixels");
      gates.forEach(g=>g.release());
      await waitFor(()=>incoming()?.getAnimations().some(a=>a.effect.getKeyframes().some(f=>f.transform)));
      await waitFor(()=>!overlay());
      return {pendingAfterTimeout:true,listResumed:true,staleIgnored:true,settled:true,lateSuccess:true};
    }finally{
      gates.forEach(g=>g.release());
      HTMLImageElement.prototype.decode=decode;
    }
  })()`);
  assert.deepEqual(slow, {
    pendingAfterTimeout: true,
    listResumed: true,
    staleIgnored: true,
    settled: true,
    lateSuccess: true,
  });
  console.log("Slow decoder and stale reverse:", JSON.stringify(slow));
  // A genuinely unavailable picture (broken data URL) must fail gracefully
  // rather than keeping the list paused forever. Route the actual Image
  // request and paint to an undecodable asset inside this test only.
  const failed = await evaluate(`(async()=>{
    const decode=HTMLImageElement.prototype.decode,invalid="data:image/png;base64,AA==";
    let rejected=0;
    HTMLImageElement.prototype.decode=function(){
      const frame=document.querySelector(".mm-motion-wallpapers > [data-mm-motion-role=incoming]");
      const photo=frame?.querySelector(".mm-motion-photo");
      if(!photo)return decode.call(this);
      const url='url("'+invalid+'")';
      document.querySelector(".mm-wallpaper").style.backgroundImage=url;
      photo.style.backgroundImage=url;
      this.src=invalid;
      return decode.call(this).catch(error=>{rejected++;throw error});
    };
    try{
      const next=document.querySelector(".shell").dataset.theme==="lol"?"val":"lol";
      document.querySelector("[data-game-tab="+next+"]").click();
      const end=performance.now()+6500;
      while(document.querySelector(".mm-motion-wallpapers")&&performance.now()<end)
        await new Promise(r=>setTimeout(r,20));
      return {rejected,overlay:!!document.querySelector(".mm-motion-wallpapers"),
        underlying:getComputedStyle(document.querySelector(".mm-wallpaper")).visibility,
        paused:document.querySelector(".stage > main").getAnimations({subtree:true}).some(a=>a.effect?.target?.matches(".accountMatch")&&a.playState==="paused")};
    }finally{HTMLImageElement.prototype.decode=decode}
  })()`);
  assert.ok(failed.rejected > 0, "a real decoder rejection is required");
  assert.equal(failed.overlay, false);
  assert.equal(failed.paused, false);
  assert.equal(
    failed.underlying,
    "hidden",
    "an undecoded asset must never appear after fallback",
  );
  // The fallback is scoped to this failed URL. Switching to a valid game
  // must neither retain the marker nor hide the next successfully decoded picture.
  await click(await next());
  assert.equal(
    await evaluate(`(async()=>{
    const end=performance.now()+6500;
    while(document.querySelector(".mm-motion-wallpapers")&&performance.now()<end)
      await new Promise(r=>setTimeout(r,20));
    return getComputedStyle(document.querySelector(".mm-wallpaper")).visibility;
  })()`),
    "visible",
  );
  console.log(
    "Unreadable wallpaper: graceful cleanup and recordings access passed.",
  );
  // The real settings page shares the same persisted timing as the library,
  // and replays actual mounted match groups rather than mock cards.
  await menu("调节动画曲线");
  const editor=await evaluate(`(async()=>{
    const deadline=performance.now()+6000;
    while(!document.querySelector(".mmBannerTiming")&&performance.now()<deadline)
      await new Promise(r=>setTimeout(r,20));
    const panel=document.querySelector(".mmBannerTiming");
    if(!panel)throw Error("Missing timing editor");
    const sliders=[...panel.querySelectorAll("input[type=range]")];
    // Drive React's real controlled input, not localStorage directly.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(sliders[0],"30");
    sliders[0].dispatchEvent(new Event("input",{bubbles:true}));
    await new Promise(requestAnimationFrame);
    const probe=document.createElement("span");probe.style.color="var(--accent)";panel.append(probe);
    const themed=getComputedStyle(sliders[0]).accentColor===getComputedStyle(probe).color;probe.remove();
    const textarea=panel.querySelector("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(textarea,'{"v":28,"params":null}');
    textarea.dispatchEvent(new Event("input",{bubbles:true}));
    await new Promise(requestAnimationFrame);
    [...panel.querySelectorAll("button")].find(b=>b.textContent.trim()==="应用参数").click();
    await new Promise(requestAnimationFrame);
    const chart=panel.querySelector(".mmTimingPlot svg").getBoundingClientRect();
    return {sliders:sliders.length,plot:!!panel.querySelector("svg path"),chartSized:chart.width>200&&chart.height>80,themed,
      rejected:panel.querySelector('[role="status"]').textContent.includes("请输入"),
      value:JSON.parse(localStorage.getItem("mymoment.game-switch-motion.v1")).timing.stretch};
  })()`);
  assert.deepEqual(editor,{sliders:6,plot:true,chartSized:true,themed:true,rejected:true,value:.3});
  const replay=await evaluate(`(async()=>{
    const panel=document.querySelector(".mmBannerTiming");
    [...panel.querySelectorAll("button")].find(b=>b.textContent.trim()==="恢复默认").click();
    await new Promise(requestAnimationFrame);
    [...document.querySelectorAll(".mmBannerTiming button")].find(b=>b.textContent.trim()==="在录像库重播").click();
    const stage=document.querySelector(".stage > main");
    const animations=stage.getAnimations({subtree:true}).filter(a=>a.effect?.target?.matches(".accountMatch")&&a.effect.getKeyframes().some(f=>f.transform));
    return {rows:animations.length,sameEpoch:animations.every(a=>a.startTime===animations[0]?.startTime),durations:animations.map(a=>a.effect.getTiming().duration),frames:animations[0]?.effect.getKeyframes().length};
  })()`);
  assert.ok(replay.rows>=5 && replay.sameEpoch && replay.frames>=33,JSON.stringify(replay));
  assert.ok(new Set(replay.durations).size>1,"single-card durations must be different");
  console.log("Timing editor saved, reset and real-row replay:",JSON.stringify(replay));
  console.log(
    "Game-switch: two wallpaper modes, five real card effects, keyboard menu, reverse, disabled and reduced-motion passed.",
  );
}
