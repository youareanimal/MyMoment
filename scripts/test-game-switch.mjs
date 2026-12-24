// Runs inside the same real React application + browser fixture as the hero rail regression.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
export async function checkGameSwitch({ evaluate, send }) {
  await evaluate("localStorage.removeItem('mymoment.game-switch-motion.v1')");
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
    await click(dest);
    const detail = await evaluate(`(async()=>{
      let effect;
      for(let i=0;i<45;i++){
        const list=document.querySelectorAll('.mm-motion-wallpapers > .mm-motion-frame');
        effect=list[1]?.getAnimations()[0]?.effect;if(effect)break;
        await new Promise(requestAnimationFrame);
      }
      if(!effect)throw Error("Wallpaper effect not mounted");
      const frames=effect.getKeyframes(),photo=effect.target.querySelector('.mm-motion-photo');
      return {from:frames[0].transform,mask:effect.target.style.maskImage, duration:effect.getTiming().duration,
        blur:photo?.getAnimations()[0]?.effect.getKeyframes()[0].filter,origin:photo?.style.transformOrigin,
        rows:document.querySelector('.stage > main')?.getAnimations({subtree:true}).filter(a=>a.effect?.target?.matches('.accountMatch')).length};
    })()`);
    assert.equal(await active(), dest);
    assert.equal(detail.duration, 400);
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
    await sleep(1750);
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.mm-motion-wallpapers').length",
      ),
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
