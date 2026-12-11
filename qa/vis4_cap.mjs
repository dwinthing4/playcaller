// Visual round 4 captures: officials, chain crew, contact shadows, crowd, a flag thrown from an official's hand and the referee's
// signal, in a watch game. Frames are grabbed from the WebGL canvas right after R3D.draw (a page screenshot can lag by seconds).
// run: node tools/build.mjs && node qa/vis4_cap.mjs [desk|phone] [tag] [tod] [weather]      -> qa/shots/vis4/<tag>_<which>[_tod][_wx]_*.jpg
// DIST=<path to another playcaller.html> captures that build instead (the "before" shots; steps that need the crew are skipped there).
import { chromium } from 'playwright-core';
import path from 'path'; import os from 'os'; import fs from 'fs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..').replace(/\\/g, '/');
const which = process.argv[2] || 'desk', tag = process.argv[3] || 'after', tod = process.argv[4] || '', wx = process.argv[5] || '';
const dist = (process.env.DIST || root + '/dist/playcaller.html').replace(/\\/g, '/'), out = root + '/qa/shots/vis4'; fs.mkdirSync(out, { recursive: true });
const exe = path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const [vw, vh, dpr] = which === 'phone' ? [390, 844, 2] : [1280, 800, 1];
const page = await (await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, hasTouch: dpr > 1, isMobile: dpr > 1 })).newPage(); const errs = [];
page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/fonts|net::|ERR_/.test(m.text())) errs.push(m.text()); });
await page.goto('file:///' + dist); await page.waitForTimeout(400);
await page.evaluate(([tod, wx]) => { if (tod || wx) R3D.venueOverride = Object.assign({}, tod ? { tod } : {}, wx ? { weather: wx } : {}); NG.slot = 2; NG.qlen = 120; createLeague(); pickTeam(L.teams[3].id); startUserGame('watch'); }, [tod, wx]);
for (let i = 0; i < 400; i++) { if (await page.evaluate(() => MATCH._G && MATCH._G.ready)) break; await page.waitForTimeout(250); }
await page.click('#mKick').catch(() => { });
await page.evaluate(() => { const d = R3D.draw; window.__want = []; window.__got = []; R3D.draw = function (...a) { const r = d.apply(this, a); const now = performance.now();
  while (window.__want.length && now >= window.__want[0].t) { const w = window.__want.shift(); window.__got.push({ name: w.name, url: (R3D._ && R3D._.renderer ? R3D._.renderer().domElement : document.querySelector('canvas')).toDataURL('image/jpeg', 0.88) }); } return r; }; });
const save = async () => { const g = await page.evaluate(() => window.__got.splice(0)); for (const x of g) { const f = `${out}/${tag}_${which}${tod ? '_' + tod : ''}${wx ? '_' + wx : ''}_${x.name}.jpg`; fs.writeFileSync(f, Buffer.from(x.url.split(',')[1], 'base64')); console.log('saved', path.basename(f)); } };
const grab = async (name, ms = 120) => { await page.evaluate(([n, ms]) => window.__want.push({ t: performance.now() + ms, name: n }), [name, ms]); await page.waitForTimeout(ms + 250); await save(); };
const cam = c => page.evaluate(c => { R3D.camOverride = c; }, c);
const scrimPre = async () => { for (let k = 0; k < 900; k++) { const ok = await page.evaluate(() => { const g = MATCH._G, p = g.play; return g.stage === 'pre' && p && p.players.length && !p.ret && !p.kick; }); if (ok) return; await page.waitForTimeout(60); } };
const waitLive = async (t) => { for (let k = 0; k < 900; k++) { const ok = await page.evaluate(t => { const g = MATCH._G, p = g.play; return g.stage === 'live' && p && p.players.length && !p.ret && !p.kick && p.liveT > t; }, t); if (ok) return; await page.waitForTimeout(40); } };
await scrimPre(); await page.waitForTimeout(600); await grab('pre');
// close-ups before the snap, framed from the play (the same views on a build without officials)
const P = await page.evaluate(() => { const p = MATCH._G.play; return { z: p.losZ, x: p.ballX || 0, hw: PHYS.FIELD.halfW }; });
await cam({ pos: [P.x + 9, 3.2, P.z - 6], look: [P.x + 2, 0.8, P.z + 1], fov: 42 }); await page.waitForTimeout(300); await grab('line');
await cam({ pos: [P.x - 4.6 + 2.6, 1.65, P.z - 11.5 + 3.4], look: [P.x - 4.6, 1.3, P.z - 11.5], fov: 38 }); await page.waitForTimeout(300); await grab('ref');
await cam({ pos: [P.hw + 0.6 - 6, 2.4, P.z - 4], look: [P.hw + 2.1, 1.2, P.z + 1], fov: 46 }); await page.waitForTimeout(300); await grab('chain');
await page.evaluate(() => { if (R3D.cheer) R3D.cheer(1, 6); }); await cam({ pos: [-8, 6, P.z - 8], look: [-34, 6, P.z + 10], fov: 50 }); await page.waitForTimeout(500); await grab('crowd');
await cam(null); await page.waitForTimeout(200);
await waitLive(1.2); await grab('live', 0);
// a flag on the next down: thrown from the official's hand, then the referee's signal
await scrimPre(); await waitLive(0.5);
await page.evaluate(() => { MATCH._.foul('OH', 'O'); const t = performance.now(); window.__want.push(...[0.35, 0.6, 1.0].map(s => ({ t: t + s * 1000, name: 'flag' + s }))); });
await page.waitForTimeout(1400); await save();
const crew = await page.evaluate(() => !!R3D.crew);
for (let i = 0, n = 0; i < 200 && n < 2; i++) {
  const sig = await page.evaluate(() => { if (!R3D.crew) return document.querySelector('.refc').classList.contains('show'); const R = R3D.crew().find(o => o.role === 'R'); return !!(R.act && R.act !== 'throw' && R.vis); });
  if (sig) { await grab('signal' + n, crew ? 400 : 600); n++; await page.waitForTimeout(900); }
  await page.waitForTimeout(120);
}
await browser.close(); console.log(errs.length ? 'errors: ' + errs.slice(0, 5).join(' | ') : 'no errors');
