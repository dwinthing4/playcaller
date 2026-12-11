// Visual round 4 captures: the officials, flags, signals and the chain crew in a watch game, desk or phone.
// run: node tools/build.mjs && node qa/vis4_cap.mjs [desk|phone] [tag] [tod] [weather]     shots go to qa/shots/vis4/<tag>_<which>_*.png
// DIST=<path to a playcaller.html> captures another build (the "before" shots).
import { chromium } from 'playwright-core';
import path from 'path'; import os from 'os'; import fs from 'fs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..').replace(/\\/g, '/');
const which = process.argv[2] || 'desk', tag = process.argv[3] || 'after', tod = process.argv[4] || '', wx = process.argv[5] || '';
const dist = (process.env.DIST || root + '/dist/playcaller.html').replace(/\\/g, '/'), out = root + '/qa/shots/vis4'; fs.mkdirSync(out, { recursive: true });
const exe = path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const [vw, vh, dpr] = which === 'phone' ? [390, 844, 2] : [1280, 800, 1];
const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, hasTouch: dpr > 1, isMobile: dpr > 1 });
const page = await ctx.newPage(); const errs = [];
page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/fonts|net::|ERR_/.test(m.text())) errs.push(m.text()); });
await page.goto('file:///' + dist); await page.waitForTimeout(400);
await page.evaluate(([tod, wx]) => { if (tod || wx) R3D.venueOverride = Object.assign({}, tod ? { tod } : {}, wx ? { weather: wx } : {}); NG.slot = 2; NG.qlen = 120; createLeague(); pickTeam(L.teams[3].id); startUserGame('watch'); }, [tod, wx]);
for (let i = 0; i < 400; i++) { if (await page.evaluate(() => MATCH._G && MATCH._G.ready)) break; await page.waitForTimeout(250); }
await page.click('#mKick').catch(() => { });
const name = s => `${out}/${tag}_${which}${tod ? '_' + tod : ''}${wx ? '_' + wx : ''}_${s}.png`;
const shot = async s => { await page.screenshot({ path: name(s) }); console.log('shot', path.basename(name(s))); };
const stage = () => page.evaluate(() => MATCH._G && MATCH._G.stage);
const waitStage = async (want, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = await stage(); if (want.includes(s)) return s; await page.waitForTimeout(60); } return null; };
const crew = () => page.evaluate(() => R3D.crew ? R3D.crew() : null);
// a scrimmage down (not the kickoff): wait for the pre-snap stage with players on the field
for (let k = 0; k < 40; k++) { const s = await waitStage(['pre', 'live']); const n = await page.evaluate(() => MATCH._G.play && MATCH._G.play.players && MATCH._G.play.players.length && !MATCH._G.play.ret && !MATCH._G.play.kick); if (n && s === 'pre') break; await page.waitForTimeout(200); }
await page.waitForTimeout(500); await shot('pre'); console.log('crew pre', JSON.stringify(await crew()));
// close on the referee and the line judge's side before the snap (skipped on the before build: no crew)
const hasCrew = await page.evaluate(() => !!R3D.crew);
if (hasCrew && !process.env.NOCLOSE) {
  await page.evaluate(() => { const c = R3D.crew(), r = c.find(o => o.role === 'R'); R3D.camOverride = { pos: [r.x - 3.2, 1.7, r.z - 3.6], look: [r.x, 1.35, r.z], fov: 40 }; });
  await page.waitForTimeout(250); await shot('ref_close');
  await page.evaluate(() => { const c = R3D.crew(), r = c.find(o => o.role === 'DJ'); R3D.camOverride = { pos: [r.x - 4.5, 1.9, r.z + 3], look: [r.x, 1.1, r.z], fov: 42 }; });
  await page.waitForTimeout(250); await shot('dj_chain');
  await page.evaluate(() => { R3D.camOverride = null; });
}
await waitStage(['live']); await page.waitForTimeout(900); await shot('live'); console.log('crew live', JSON.stringify(await crew()));
// a flag on the play: it leaves an official's hand
await page.evaluate(() => MATCH._.foul('OH', 'O'));
await page.waitForTimeout(330); await shot('flag_air'); await page.waitForTimeout(700); await shot('flag_down');
await waitStage(['dead', 'call', 'flag'], 15000);
// the referee's announcement: wait until the call card shows, then a frame and another 1.6 s on
for (let i = 0; i < 120; i++) { if (await page.evaluate(() => { const r = document.querySelector('.refc'); return r && r.classList.contains('show'); })) break; await page.waitForTimeout(100); }
await page.waitForTimeout(1300); await shot('signal1'); console.log('crew sig', JSON.stringify(await crew())); await page.waitForTimeout(1500); await shot('signal2');
// the next down, mid-play once more
for (let k = 0; k < 3; k++) { await waitStage(['live'], 30000); await page.waitForTimeout(1400 + k * 600); await shot('live' + (k + 2)); await waitStage(['dead', 'call'], 15000); await page.waitForTimeout(900); await shot('dead' + (k + 2)); }
await browser.close();
console.log(errs.length ? 'errors: ' + errs.slice(0, 6).join(' | ') : 'no errors');
