// Real Chromium regression: run `node scripts/test-hero-rail.mjs`. Windows uses
// installed Edge; set BROWSER_BIN to a Chromium executable on other systems.
import assert from 'node:assert/strict';
import {checkGameSwitch} from './test-game-switch.mjs';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';
const items=Array.from({length:1200},(_,i)=>['lol','val'].map((game,g)=>({id:i+1+10000*g,game,
  account:'synthetic',alias:'模拟账号',match:String(401234000000+i),hero:g?'捷风':'九尾妖狐 阿狸',
  heroEn:g?'Jett':'Ahri',kind:'模拟',path:`D:/Demo/${game}/${i}.mp4`,size:1,mtime:1796958000000-i*60000,
  online:true,linked:true,star:false,hidden:false,issue:'',collection:'',tags:[],mode:'竞技',
  map:g?'亚海悬城':'召唤师峡谷',won:true,kills:18,deaths:12,assists:4}))).flat();
const fixture={name:'synthetic-hero-rail-library',enforce:'pre',configureServer(s){s.middlewares.use((q,r,n)=>{
  if(q.url?.startsWith('/__preview/library')){r.setHeader('Content-Type','application/json');r.end(JSON.stringify({items,sources:[],moves:[],collections:[],prefs:{}}));}
  else if(q.url?.startsWith('/__preview/')||q.url?.startsWith('/game-art/')){r.statusCode=404;r.end();}else n();});}};
const server=await createServer({plugins:[fixture],logLevel:'error',server:{host:'127.0.0.1',port:0}});
const dir=await mkdtemp(join(tmpdir(),'mymoment-rail-'));let browser,ws;
try {
  await server.listen();const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
  const exe=process.env.BROWSER_BIN||(process.platform==='win32'?join(process.env['ProgramFiles(x86)']||process.env.ProgramFiles,'Microsoft','Edge','Application','msedge.exe'):'chromium');
  browser=spawn(exe,['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--disable-extensions','--remote-debugging-port=0',`--user-data-dir=${dir}`,...(process.env.CI_CHROME_NO_SANDBOX==='1'?['--no-sandbox']:[]),'about:blank'],{stdio:'ignore'});
  let error;browser.once('error',e=>error=e);let port;
  for(let i=0;i<150&&!port;i++){if(error)throw error;try{port=(await readFile(join(dir,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();}catch{await delay(100);}}
  assert.ok(port,'Chromium did not start; check BROWSER_BIN');
  const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws=new WebSocket(pages.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise((ok,fail)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',fail,{once:true});});
  const pending=new Map();let next=0;
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);p(m);}});
  const send=(method,params={})=>new Promise((ok,fail)=>{const id=++next;const t=setTimeout(()=>{pending.delete(id);fail(Error('Timed out: '+method));},30000);pending.set(id,m=>{clearTimeout(t);m.error?fail(Error(m.error.message)):ok(m.result);});ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  await send('Page.enable');await send('Network.enable');await send('Network.setBlockedURLs',{urls:['https://*','http://moment.localhost/*']});
  // Page.navigate returns before the new document has necessarily committed.
  // In particular, navigating twice to the same URL can leave a Runtime.evaluate
  // polling the old execution context, which Edge may destroy during reload.
  // Give each fixture a distinct URL and wait outside the page via CDP.
  async function navigateFixture(url){
    const navigation=await send('Page.navigate',{url});
    assert.ok(!navigation.errorText && navigation.loaderId,'Expected a new fixture document: '+JSON.stringify(navigation));
    await send('Page.bringToFront');
    const deadline=Date.now()+15000;
    let state,contextError;
    while(Date.now()<deadline){
      try{
        state=await evaluate(`({url:location.href,ready:document.readyState,hidden:document.hidden,
          theme:document.querySelector('.shell')?.dataset.theme,
          total:document.querySelector('[data-window-total]')?.dataset.windowTotal,
          mounted:document.querySelectorAll('.accountMatch').length})`);
        if(state.url===url && state.ready==='complete' && !state.hidden &&
            state.total==='1200' && state.mounted>=5 && state.mounted<40){
          console.log('Fixture ready:',JSON.stringify(state));return;
        }
      }catch(error){
        // Only retry destruction/absence of the execution context while the
        // browser is navigating. Other exceptions still fail the regression.
        if(!/execution context|context (?:was )?destroyed|cannot find context|inspected target navigated/i.test(String(error)))throw error;
        contextError=String(error);
      }
      await delay(100);
    }
    throw Error('Fixture navigation did not settle: '+JSON.stringify({url,state,contextError}));
  }
  const viewport=width=>send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
  // Let the real library render, not an approximation of the banner's CSS.
  for(const game of ['lol','val']){
    await viewport(1530);
    const {identifier}=await send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.removeItem('mymoment.hero-poster.by-game.v3');localStorage.setItem('mymoment.startup-game', '${game}')`});
    await send('Page.navigate',{url:origin+'/?preview'});
    let ready=false;for(let i=0;i<120&&!ready;i++){await delay(100);ready=await evaluate(`!!document.querySelector('.accountSection[data-game="${game}"] [data-window-total="1200"]') && document.querySelectorAll('.accountMatch[data-game="${game}"]').length>5 && document.querySelectorAll('.accountMatch[data-game="${game}"]').length<40`);}
    assert.ok(ready,'synthetic library did not open');await send('Page.removeScriptToEvaluateOnNewDocument',{identifier});
    // Scroll the full 1200-match library, not merely the first mounted rows.
    const bounded=await evaluate(`(async()=>{const main=document.querySelector('.stage > main'); const tick=()=>new Promise(requestAnimationFrame);
      const total=Number(document.querySelector('[data-window-total]').dataset.windowTotal);
      const first=document.querySelector('.accountMatch .stripe').dataset.contextId;
      main.scrollTop=main.scrollHeight; for(let i=0;i<6;i++)await tick();
      const rows=[...document.querySelectorAll('.accountMatch .stripe')];
      const last=rows.at(-1)?.dataset.contextId;
      const maxMounted=rows.length; const bottom=main.scrollHeight-main.clientHeight-main.scrollTop;
      main.scrollTop=0;for(let i=0;i<6;i++)await tick();
      return {total,first,last,maxMounted,bottom,restored:document.querySelector('.accountMatch .stripe')?.dataset.contextId};})()`);
    assert.equal(bounded.total,1200);assert.ok(bounded.maxMounted<40 && bounded.maxMounted>0);
    assert.notEqual(bounded.first,bounded.last);assert.ok(bounded.bottom<150);
    assert.equal(bounded.restored,bounded.first);console.log(game,'virtualized library',JSON.stringify(bounded));
    for(const width of [1530,1040,1530]){
      await viewport(width);await delay(140);
      const {samples,maxDrift,worst}=await evaluate(`(${survey})()`);assert.ok(samples>=5,game+' did not cross enough populated banners');
      if(maxDrift>=1)console.error('Worst jump:',JSON.stringify(worst));
      assert.ok(maxDrift<1, game+' '+width+'px viewport: first-paint text moved '+maxDrift+'px');
      console.log(game,width+'px',samples+' recorded jumps, max drift '+maxDrift.toFixed(2)+'px');
    }
    // Warm the rows above, then go through the actual saved-profile event and revisit.
    for(const [shared,x] of [[true,-62],[false,47]]){
      await evaluate(`(async()=>{const m=await import('/ui/poster-prefs.ts'),p=m.defaultPosterProfiles();p.shared.sharedTextRails=${shared};p.shared.text={hero:{x:${x},y:22}};localStorage.setItem(m.posterProfileKey,m.encodePosterProfiles(p));window.dispatchEvent(new Event('mymoment-poster-layout-changed'));})()`);
      const {samples,maxDrift,worst}=await evaluate(`(${survey})()`);assert.ok(samples>=5);
      if(maxDrift>=1)console.error('Worst profile revisit:',JSON.stringify(worst));
      assert.ok(maxDrift<1,game+' profile change: first-paint text moved '+maxDrift+'px');
      console.log(game,'profile',shared,x,samples+' recorded jumps, max drift '+maxDrift.toFixed(2)+'px');
    }
    // Match wrappers in the mounted window must remain adjacent on EVERY
    // animation frame, not just after the ResizeObserver settles.
    const expansion=await evaluate(`(${verifyExpansionFlow})()`);
    assert.ok(expansion.maxGap<1,game+' expansion gaps/overlap: '+JSON.stringify(expansion));
    assert.ok(expansion.openHeight>expansion.closedHeight+50,game+' failed to expand: '+JSON.stringify(expansion));
    assert.ok(Math.abs(expansion.finalHeight-expansion.closedHeight)<1,game+' failed to collapse: '+JSON.stringify(expansion));
    assert.ok(expansion.samples>=8 && expansion.maxMounted<40,JSON.stringify(expansion));
    console.log(game,'expansion frame continuity:',JSON.stringify(expansion));
    const computed=await evaluate(`(${verifyContainment})()`);
    assert.equal(computed.skipped,computed.groups,'all groups must still skip offscreen layout');
    assert.equal(computed.clips,'auto',game+' expanded clip grids must keep offscreen skipping');
  }
  // Reset the previous deep scroll/profile test: async scroll events dismiss
  // an open native menu by design, so start the menu test in a fresh document.
  await navigateFixture(origin+'/?preview&test=deep-restore');
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  const restore=await evaluate(`(async()=>{
    const main=document.querySelector('.stage > main'), tick=()=>new Promise(requestAnimationFrame);
    const settle=async()=>{for(let i=0;i<8;i++)await tick()};
    const tab=g=>document.querySelector('[data-game-tab='+g+']').click();
    const sample=()=>{const box=main.getBoundingClientRect();return [...main.querySelectorAll('.accountMatch')].find(row=>{const r=row.getBoundingClientRect();return r.top>box.top+2&&r.bottom<box.bottom-2;})};
    tab('lol');await settle();main.scrollTop=46500;await settle();
    const row=sample();if(!row)throw Error('Missing deep scroll row');
    const id=row.querySelector('.stripe').dataset.contextId;
    row.querySelector('.matchExpand').click();await settle();
    const savedTop=main.scrollTop;
    tab('val');await settle();main.scrollTop=24000;await settle();
    tab('lol');await settle();
    const restored=[...main.querySelectorAll('.accountMatch')].find(r=>r.querySelector('.stripe').dataset.contextId===id);
    const result={id,savedTop,restoredTop:main.scrollTop,expanded:restored?.dataset.expanded,mounted:main.querySelectorAll('.accountMatch').length};
    if(!restored||restored.dataset.expanded!=='true')throw Error('Deep game restore lost expanded match: '+JSON.stringify(result));
    return result;
  })()`);
  assert.ok(Math.abs(restore.restoredTop-restore.savedTop)<150, JSON.stringify(restore));
  assert.ok(restore.mounted<40); console.log('Deep game/expansion restoration:', JSON.stringify(restore));
  await navigateFixture(origin+'/?preview&test=game-switch');
  await checkGameSwitch({evaluate,send});
}finally{
  ws?.close();if(browser&&browser.exitCode===null&&!browser.killed){browser.kill();await Promise.race([new Promise(r=>browser.once('exit',r)),delay(1500)]);}
  await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
async function survey(){
  const main=document.querySelector('.stage > main'),r=main.getBoundingClientRect(),tick=()=>new Promise(requestAnimationFrame);
  let maxDrift=0,samples=0,worst;
  function capture(hit){
    const hero=hit.querySelector('.heroInfo'),d=getComputedStyle(hero),grid=hero.parentElement;
    const gridX=grid.getBoundingClientRect().left+parseFloat(getComputedStyle(grid).paddingLeft);
    const shared=document.documentElement.hasAttribute('data-mm-hero-shared');
    const thumb=hit.querySelector('.matchExpand svg')?.getBoundingClientRect();
    const title=getComputedStyle(hero.querySelector('strong')),w=hit.getBoundingClientRect();
    const natural=gridX-(shared?parseFloat(d.getPropertyValue('--mmp-frame-w')):0);
    const measure=4*(parseFloat(title.fontSize)+parseFloat(title.letterSpacing))+parseFloat(d.paddingRight)+parseFloat(d.borderRightWidth);
    const hpos=parseFloat(d.getPropertyValue('--mm-hpos'));
    const defaultGoal=shared&&hpos===.28?natural+.28*((thumb?.left??w.right+1)-7-natural-measure):null;
    const box=el=>{const b=el.getBoundingClientRect();return [b.left,b.top,b.width,b.height].map(x=>+x.toFixed(2));};
    return {id:hit.dataset.contextId,row:box(hit),hero:box(hero),view:[innerWidth,innerHeight],scroll:main.scrollTop,main:box(main),
      painted:hero.checkVisibility({contentVisibilityAuto:true}),auto:d.getPropertyValue('--mmp-row-auto-placement'),
      local:hero.hasAttribute('data-poster-copy-moved'),shift:d.translate,cssX:hero.style.getPropertyValue('--mmp-copy-x'),
      gridX,defaultGoal,backdrop:box(hit.querySelector('.matchHeroBackdrop'))};
  }
  for(const y of [0,2800,6900,450,4400,1300,6300,2250,7600]){
    await tick();main.scrollTop=y;
    // A scrollbar jump mounts only the destination window. Sample its first painted row.
    await tick();await tick();
    const hit=[.4,.52,.65].map(f=>document.elementFromPoint(r.left+r.width*.45,r.top+r.height*f)?.closest('.accountMatch')?.querySelector('.stripe')).find(Boolean);
    if(!hit)continue;const vals=()=>Array.from(hit.querySelectorAll('.heroInfo > strong,.heroInfo > span'),e=>e.getBoundingClientRect().left);
    // Edge can report the previous viewport's cached geometry while a
    // content-visibility:auto subtree is skipped. That box is not painted.
    // Start at the first renderable sample, not after a fixed settling delay.
    const hero=hit.querySelector('.heroInfo');
    const paintable=()=>hero.checkVisibility({contentVisibilityAuto:true});
    let wait=0;while(!paintable()&&wait++<8)await tick();
    if(!paintable())throw Error('banner did not become renderable after scrolling to '+y);
    const first=vals();if(first.length!==2)continue;
    const start=capture(hit);
    function expectCompactRail(snapshot){
      // Test the painted coordinate. Computed translate may legitimately serialize
      // as calc(0 * min(...)) rather than "0px"; it is not the displayed X.
      if(snapshot.auto.trim()==="1"){
        if(!(Math.abs(snapshot.hero[0]-snapshot.gridX)<1))throw Error('Compact hero escaped its grid column: '+JSON.stringify(snapshot));
      }else if(snapshot.defaultGoal!==null&&!(Math.abs(snapshot.hero[0]-snapshot.defaultGoal)<1)){
        throw Error('Default wide hero does not occupy its saved 28% rail: '+JSON.stringify(snapshot));
      }
    }
    expectCompactRail(start);
    for(let frame=0;frame<4;frame++){
      await tick();if(!paintable())throw Error('sampled banner stopped rendering: '+y);
      const c=vals(),delta=Math.max(...c.map((x,i)=>Math.abs(x-first[i])));
      const end=capture(hit);expectCompactRail(end);
      if(delta>maxDrift){maxDrift=delta;worst={frame,y,first,current:c,start,end};}
    }
    samples++;
  }return {samples,maxDrift,worst};
}

async function verifyContainment(){
  const main=document.querySelector('.stage > main'), rect=main.getBoundingClientRect();
  const row=[...document.querySelectorAll('.accountMatch')].find(r=>{const b=r.getBoundingClientRect();return b.top>=rect.top&&b.bottom<=rect.bottom;});
  const area=row.querySelector('.matchClipRegion'),toggle=row.querySelector('.matchExpand');
  const closed=area.hidden;
  if(closed)toggle.click();
  for(let i=0;i<90&&(area.hidden||area.hasAttribute('data-moving'));i++)await new Promise(requestAnimationFrame);
  if(area.hidden||area.hasAttribute('data-moving'))throw Error('clip region failed to open for geometry check');
  const groups=[...document.querySelectorAll('.accountMatch')];
  const styles={groups:groups.length,skipped:groups.filter(r=>getComputedStyle(r).contentVisibility==='auto').length,clips:getComputedStyle(area).contentVisibility};
  if(closed)toggle.click();return styles;
}

async function verifyExpansionFlow(){
  const main=document.querySelector('.stage > main'),tick=()=>new Promise(requestAnimationFrame);
  main.scrollTop=0;for(let i=0;i<8;i++)await tick();
  const row=main.querySelectorAll('.virtualMatchRow')[1];
  const index=Number(row.dataset.windowIndex),button=row.querySelector('.matchExpand');
  let maxGap=0,samples=0,maxMounted=0;
  function sample(){
    if(!row.isConnected)throw Error('expanded row remounted');
    const next=main.querySelector('[data-window-index="'+(index+1)+'"]');
    if(!next)throw Error('adjacent row disappeared while visible');
    const a=row.getBoundingClientRect(),b=next.getBoundingClientRect();
    maxGap=Math.max(maxGap,Math.abs(b.top-a.bottom));
    maxMounted=Math.max(maxMounted,main.querySelectorAll('.virtualMatchRow').length);
    samples++;
  }
  async function observe(ms){
    const end=performance.now()+ms;
    do{await tick();sample();}while(performance.now()<end);
  }
  const closedHeight=row.getBoundingClientRect().height;
  button.click();await observe(400);
  const openHeight=row.getBoundingClientRect().height;
  button.click();await observe(400);
  const finalHeight=row.getBoundingClientRect().height;
  // Rapid reversal must also preserve the DOM and continuous flow.
  button.click();await observe(70);button.click();await observe(400);
  if(Math.abs(row.getBoundingClientRect().height-closedHeight)>=1)throw Error('rapid reversal did not collapse');
  return {closedHeight,openHeight,finalHeight,maxGap,samples,maxMounted};
}
