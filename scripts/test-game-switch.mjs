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
    const end=performance.now()+3000;
    while(document.hidden&&performance.now()<end)await new Promise(r=>setTimeout(r,20));
    if(document.hidden)throw Error("Motion regression page is backgrounded");
    localStorage.removeItem("mymoment.game-switch-motion.v1");
  })()`);
  const tabs = () =>
    evaluate(
      "Array.from(document.querySelectorAll('[data-game-tab]')).map(x=>x.dataset.gameTab)",
    );
  assert.deepEqual(await tabs(), ["lol", "val"]);
  async function menu(label, option) {
    return evaluate(`(async()=>{
      const wait=()=>new Promise(requestAnimationFrame);
      const tab=document.querySelector('[data-game-tab=val]');
      tab.focus();
      tab.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true}));
      await wait();
      const item=[...document.querySelectorAll('.mmContextMenu button')].find(x=>x.textContent.trim()===${JSON.stringify(label)});
      if(!item)throw Error('Missing menu: '+${JSON.stringify(label)});
      item.click();await wait();
      if(${!!option}){
        const choices=[...document.querySelectorAll('.mmContextSubmenu [role=menuitemradio]')];
        const hit=choices.find(x=>x.textContent.trim()===${JSON.stringify(option ?? "")});
        if(!hit)throw Error("Missing submenu item");
        hit.click();await wait();
      }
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
              settle=photo?.getAnimations().find(a=>a.effect.getKeyframes().some(f=>f.filter))?.effect;
        return {from:frames[0].transform,mask:effect.target.style.maskImage,duration:effect.getTiming().duration,
          blur:settle?.getKeyframes()[0].filter,origin:photo?.style.transformOrigin,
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
  console.log(
    "Game-switch: two wallpaper modes, five real card effects, keyboard menu, reverse, disabled and reduced-motion passed.",
  );
}
