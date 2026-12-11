// Clip gallery: one player alone on the field (everyone else moved off), each animation clip posed at a few points of its
// timeline (p.anForce, see 15_anim.js), a fixed close camera; contact sheets in qa/shots/anim/gallery_<group>.png.
// run: node tools/build.mjs && node qa/anim_gallery.mjs [group|all]
import { chromium } from 'playwright-core';
import fs from 'fs'; import path from 'path'; import os from 'os';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const out = path.join(root, 'qa', 'shots', 'anim'); fs.mkdirSync(out, { recursive: true });
const ONLY = process.argv[2] || 'all';
const browser = await chromium.launch({ executablePath: path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe'), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 420, height: 420 } })).newPage(); const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto('file:///' + path.join(root, 'dist', 'playcaller.html').replace(/\\/g, '/')); await page.waitForTimeout(300);
await page.evaluate(() => { NG.slot = 4; NG.qlen = 120; createLeague(); pickTeam(L.teams[2].id); try { localStorage.setItem('pc_replay', 'off'); } catch (e) { } startUserGame('watch'); });
for (let i = 0; i < 300; i++) { if (await page.evaluate(() => MATCH._G && MATCH._G.stage === 'pre' && MATCH._G.play && MATCH._G.play.phase === 'pre')) break; await page.waitForTimeout(150); }
await page.evaluate(() => {
  const G = MATCH._G, pl = G.play; G.paused = true;
  const cv = document.getElementById('gl'); for (const el of document.body.querySelectorAll('*')) if (el !== cv && !el.contains(cv)) el.style.visibility = 'hidden';
  const s = pl.qb; window._s = s; const x0 = 0, z0 = pl.losZ - 6;
  for (const p of pl.players) if (p !== s) { p.p.x = 60; p.p.z = 0; for (const f of p.feet) { f.x = 60; f.z = 0; } }
  s.p.x = x0; s.p.z = z0; s.heading = 0; s.vel.x = s.vel.z = 0; s.stance = false; s.stK = 0; s.crouch = s.crouchT = 0.1; for (const f of s.feet) { f.x = x0 + f.side * -0.15; f.z = z0; f.planted = true; f.h = 0; f.yaw = 0; }
  pl.carrier = null; pl.ball.state = 'dead'; pl.ball.p = { x: 60, y: 0.2, z: 0 }; pl.phase = 'live';
  // pose him: clip k at u (0..1), optional body state; then settle the crossfades
  window.gal = (k, u, o = {}) => {
    s.bal = o.bal || 'up'; s.th = { x: 0, z: (o.th || 0) }; s.om = { x: 0, z: 0 }; s.lean = { x: 0, z: 0 };
    s.anForce = k ? { k, u, mir: !!o.mir, key: k } : null; const AN = PHYS.ANIM;
    for (let i = 0; i < 6; i++) AN.update(s, pl, 0.3);
    if (s.an) s.an.o.lw = 0;
  };
  window.cam = (a, d, h, ly) => { const J = pl.poses[s.id] || { pelvis: { x: s.p.x, z: s.p.z } }; R3D.camOverride = { pos: [s.p.x + Math.sin(a) * d, h, s.p.z + Math.cos(a) * d], look: [s.p.x, ly, s.p.z], fov: 40 }; };
});
const G = {
  throw: [['throw_set', [0, 0.15, 0.3, 0.37, 0.45, 0.6, 0.8]], ['throw_lob', [0.3, 0.37, 0.5]], ['throw_side', [0.3, 0.38, 0.55]], ['throw_run', [0.3, 0.38, 0.55]]],
  qb: [['qbfake', [0.1, 0.6]], ['pocket', [0.5]], ['qb_point', [0.4]], ['secure', [0.5]]],
  cel: [['cel_spike', [0.3, 0.45]], ['cel_point', [0.5]], ['cel_flex', [0.5]], ['cel_jump', [0.2, 0.5]], ['cel_dance', [0, 0.5]], ['cel_first', [0.5]], ['cel_mob', [0.5]], ['helpup', [0.8]], ['tired', [1]]],
  def: [['tk_wrap', [0.6]], ['tk_shoulder', [0.5]], ['tk_dive', [0.8]], ['swat', [0.1, 0.5]], ['pset', [0.5]], ['anchor', [0.5]], ['drive', [0.5]], ['pancake', [0.6]], ['club', [0.4]], ['swipe', [0.5]], ['toetap', [0.2]]],
  ground: [['fall_fwd', [1], { bal: 'fall', th: 0.7 }], ['fall_back', [1], { bal: 'fall', th: -0.7 }], ['fall_ball', [1], { bal: 'fall', th: 0.7 }], ['up_push', [0, 0.3, 0.5, 0.75], { bal: 'rise', thU: 1 }], ['up_roll', [0, 0.3, 0.5, 0.75], { bal: 'rise', thU: -1 }]],
};
for (const [grp, list] of Object.entries(G)) {
  if (ONLY !== 'all' && ONLY !== grp) continue;
  const frames = [];
  for (const [k, us, o0] of list) for (const u of us) {
    const o = Object.assign({}, o0 || {}); if (o.thU) o.th = o.thU * 1.36 * (1 - u);
    for (const view of [0.9, 2.3]) {
      await page.evaluate(([k, u, o, a]) => { gal(k, u, o); cam(a, 2.9, 1.3, 0.9); }, [k, u, o, view]);
      await page.waitForTimeout(90);
      frames.push({ img: (await page.screenshot({ type: 'jpeg', quality: 82 })).toString('base64'), info: `${k} u${u}` });
    }
  }
  const p2 = await browser.newPage({ viewport: { width: 1680, height: 900 } }), w = 280;
  await p2.setContent(`<html><body style="margin:0;background:#111;font:10px monospace;color:#ff0">${frames.map(f => `<div style="display:inline-block;position:relative;width:${w}px"><img src="data:image/jpeg;base64,${f.img}" style="width:${w}px;display:block"><span style="position:absolute;left:2px;top:1px;background:#000a">${f.info}</span></div>`).join('')}</body></html>`);
  await p2.waitForTimeout(150); await p2.screenshot({ path: path.join(out, `gallery_${grp}.png`), fullPage: true }); await p2.close();
  console.log('gallery', grp, frames.length);
}
await browser.close(); console.log(errs.length ? errs.join('\n') : 'ok');
