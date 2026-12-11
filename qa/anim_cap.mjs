// Animation frame sequences for eyeballing the clip layer: a watch-mode game, each play stepped by hand (the match paused) so
// frames are a fixed time apart, a camera that follows the man doing the thing (the QB through his drop and throw, the target
// through the catch, the carrier to the tackle, the pile after the whistle), packed into labelled contact sheets.
// run: node tools/build.mjs && node qa/anim_cap.mjs [plays=4] [phone]     -> qa/shots/anim/sheet_<n>_<part>.png
//      ANIM_OFF=1 shows the bare procedural pose (before / after comparisons)
import { chromium } from 'playwright-core';
import fs from 'fs'; import path from 'path'; import os from 'os';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const out = path.join(root, 'qa', 'shots', 'anim'); fs.mkdirSync(out, { recursive: true });
const NPL = +(process.argv[2] || 4), PHONE = process.argv[3] === 'phone', TAG = process.env.TAG || (process.env.ANIM_OFF ? 'off' : 'on');
const browser = await chromium.launch({ executablePath: path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe'), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: PHONE ? { width: 390, height: 600 } : { width: 520, height: 390 } })).newPage(); const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.setDefaultTimeout(180000);
const stage = () => page.evaluate(() => MATCH._G && MATCH._G.stage);
// a fresh game for every play: once a play has been stepped by hand the match loop does not always hand over the next one
let boots = 0;
const boot = async () => {
  await page.goto('file:///' + path.join(root, 'dist', 'playcaller.html').replace(/\\/g, '/'), { timeout: 180000 }); await page.waitForTimeout(300);
  await page.evaluate(([off, phone, b]) => { NG.slot = 4; NG.qlen = 900; createLeague(); pickTeam(L.teams[(2 + b * 5) % L.teams.length].id); try { localStorage.setItem('pc_replay', 'off'); if (phone) localStorage.setItem('pc_phone', '1'); } catch (e) { } startUserGame('watch'); if (off && PHYS.ANIM) PHYS.ANIM.off = true; }, [!!process.env.ANIM_OFF, PHONE, boots++]);
  for (let i = 0; i < 300; i++) { if ((await stage()) === 'pre') break; await page.waitForTimeout(150); }
  await page.evaluate(() => { window._capLast = null; });
};
const hideUI = () => page.evaluate(() => { const cv = document.getElementById('gl'); for (const el of document.body.querySelectorAll('*')) if (el !== cv && !el.contains(cv)) el.style.visibility = 'hidden'; });
// follow a player: camera from the side he is not facing away from, at hip height
const shoot = async (who, opts = {}) => {
  const info = await page.evaluate(([who, o]) => {
    const pl = MATCH._G.play; let p = null;
    if (who === 'qb') p = pl.qb; else if (who === 'carrier') p = pl.carrier || (pl.ball && pl.ball.target) || pl.qb; else if (who === 'target') p = (pl.ball && pl.ball.target) || pl.carrier || pl.qb; else if (who === 'mesh') p = pl.qb; else if (who === 'dead') { let bd = 1e9; const B = pl.ball.p; for (const q of pl.players) { const d = Math.hypot(q.p.x - B.x, q.p.z - B.z); if (d < bd) { bd = d; p = q; } } }
    if (!p) return null; const J = pl.poses[p.id]; if (!J) return null;
    let cx = J.pelvis.x, cz = J.pelvis.z; if (who === 'mesh') { const rb = pl.O.find(q => q.role === 'rb') || pl.carrier; if (rb && rb !== p) { cx = (cx + rb.p.x) / 2; cz = (cz + rb.p.z) / 2; } }
    // from his sideline side (fewer bodies in the way), a little downfield of him (o.a: angle off the perpendicular, + = downfield)
    const d = o.d || 5.2, side = window._capSide || (window._capSide = Math.sign(cx - (pl.ballX || 0)) || 1), a = o.a != null ? o.a : 0.35;
    const px = cx + Math.cos(a) * d * side, pz = cz + Math.sin(a) * d;
    R3D.camOverride = { pos: [px, o.h || 1.9, pz], look: [cx, 0.95, cz], fov: o.fov || 42 };
    const ak = p.an && p.an.cur ? p.an.cur.k : '-', sp = Math.hypot(p.vel.x, p.vel.z);
    return `${p.label} ${p.bal} ${ak} v${sp.toFixed(1)} t${(pl.liveT + (pl.deadT || 0)).toFixed(2)}`;
  }, [who, opts]);
  await page.waitForTimeout(60);
  const buf = await page.screenshot({ type: 'jpeg', quality: 80 });
  return { img: buf.toString('base64'), info: info || '' };
};
const sheet = async (frames, name, cols = 5) => {
  const p2 = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const w = Math.floor(1600 / cols), html = `<html><body style="margin:0;background:#111;font:11px monospace;color:#ff0">${frames.map(f => `<div style="display:inline-block;position:relative;width:${w}px"><img src="data:image/jpeg;base64,${f.img}" style="width:${w}px;display:block"><span style="position:absolute;left:3px;top:2px;background:#000a">${f.info}</span></div>`).join('')}</body></html>`;
  await p2.setContent(html); await p2.waitForTimeout(150);
  await p2.screenshot({ path: path.join(out, name), fullPage: true }); await p2.close();
};
const step = (n) => page.evaluate(n => { const pl = MATCH._G.play; for (let i = 0; i < n; i++) pl.step(PHYS.DT); }, n);
let needBoot = true, tries = 0;
for (let k = 0; k < NPL && tries++ < NPL * 4; k++) {
  if (needBoot) { await boot(); needBoot = false; }
  for (let i = 0; i < 400; i++) { if (await page.evaluate(() => MATCH._G && MATCH._G.stage === 'pre' && MATCH._G.play && MATCH._G.play !== window._capLast && MATCH._G.play.phase === 'pre')) break; await page.waitForTimeout(100); }
  await page.evaluate(() => { MATCH._G.paused = true; window._capLast = MATCH._G.play; }); await hideUI(); await page.waitForTimeout(100);
  const kind = await page.evaluate(() => { const pl = MATCH._G.play; return pl.ret ? 'ret' : pl.pass ? 'pass' : 'run'; });
  if (kind === 'ret') { await page.evaluate(() => { R3D.camOverride = null; MATCH._G.paused = false; }); await page.waitForTimeout(3000); k--; continue; }   // the match goes on to the scrimmage play
  const pre = [], live = [], dead = [];
  // pre-snap: the line getting set, the QB's look and point
  await page.evaluate(() => { window._capSide = 0; });
  for (let i = 0; i < 8; i++) { pre.push(await shoot('qb', { d: 5, a: 0.75, fov: 46 })); await step(24); }
  await page.evaluate(() => MATCH._G.play.snap()); await step(2);
  // live: one shot every 0.075 s
  let lastWho = '';
  for (let i = 0; i < 70; i++) {
    const st = await page.evaluate(() => { const pl = MATCH._G.play; return { ph: pl.phase, air: pl.ball && pl.ball.state === 'air', thrown: pl.thrown, c: pl.carrier && pl.carrier === pl.qb }; });
    if (st.ph === 'dead') break;
    const who = kind === 'pass' ? (st.air ? 'target' : st.c ? 'qb' : 'carrier') : (st.c ? 'mesh' : 'carrier');
    if (who !== lastWho) { await page.evaluate(() => { window._capSide = 0; }); lastWho = who; }
    live.push(await shoot(who, { d: who === 'mesh' ? 6 : 5, a: who === 'qb' ? 0.6 : 0.25 }));
    await step(9);
  }
  await page.evaluate(() => { window._capSide = 0; });
  if (live.length < 4) { const why = await page.evaluate(() => { const G = MATCH._G, pl = G.play; return JSON.stringify({ stage: G.stage, ph: pl.phase, res: pl.result && pl.result.type, liveT: +pl.liveT.toFixed(2), q: G.q, clock: G.clock && +(+G.clock).toFixed(0), down: G.down }); });
    console.log(`play ${k}: ${kind} ended at the snap (spike / kneel / pre-snap flag), skipped ${why}`); needBoot = true; k--; continue; }
  for (let i = 0; i < 20; i++) { dead.push(await shoot('dead', { d: 6.5, fov: 46, h: 2.4 })); await step(12); }
  await sheet(pre, `sheet_${TAG}_${k}_pre.png`, 4);
  for (let s = 0; s * 20 < live.length; s++) await sheet(live.slice(s * 20, s * 20 + 20), `sheet_${TAG}_${k}_live${s}.png`);
  await sheet(dead, `sheet_${TAG}_${k}_dead.png`);
  console.log(`play ${k}: ${kind}  ${live.length} live frames`);
  needBoot = true;
}
await browser.close(); console.log(errs.length ? errs.join('\n') : 'ok');
