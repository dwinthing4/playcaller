// Visual round 4 perf: frame rate with vsync off (headroom, not the 60 cap) and the renderer's CPU cost per frame, in a watch game.
// run: node tools/build.mjs && node qa/vis4_perf.mjs [desk|phone] [tod] [weather]     e.g. node qa/vis4_perf.mjs phone night rain
import { chromium } from 'playwright-core';
import path from 'path'; import os from 'os';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..').replace(/\\/g, '/');
const which = process.argv[2] || 'desk', tod = process.argv[3] || '', wx = process.argv[4] || '';
const exe = path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const [vw, vh, dpr] = which === 'phone' ? [390, 844, 2] : [1280, 800, 1];
const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, hasTouch: dpr > 1, isMobile: dpr > 1 });
const page = await ctx.newPage(); const errs = [];
page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/fonts|net::|ERR_/.test(m.text())) errs.push(m.text()); });
await page.goto('file:///' + (process.env.DIST || root + '/dist/playcaller.html').replace(/\\/g, '/')); await page.waitForTimeout(400);     // DIST=<other build> for an A/B
await page.evaluate(([tod, wx]) => { if (tod || wx) R3D.venueOverride = Object.assign({}, tod ? { tod } : {}, wx ? { weather: wx } : {}); NG.slot = 2; NG.qlen = 120; createLeague(); pickTeam(L.teams[3].id); startUserGame('watch'); }, [tod, wx]);
for (let i = 0; i < 400; i++) { if (await page.evaluate(() => MATCH._G && MATCH._G.ready)) break; await page.waitForTimeout(250); }
await page.click('#mKick').catch(() => { });
// wrap R3D.draw to time the renderer's CPU side
// and the officials' share of it (25_officials: locomotion, pose, skin, contact shadows, crowd), where the build has them
// NOCREW=1: the same build with the officials kept off the field (stepped as if there were no play), to see what they cost
await page.evaluate(nc => { window.__cr = { n: 0, t: 0 }; const M = R3D._; if (M && M.crewStep) { const c0 = M.crewStep, c = nc ? (p, dt, o) => c0(null, dt, o) : c0; M.crewStep = function (...a) { const t0 = performance.now(); const r = c.apply(this, a); window.__cr.t += performance.now() - t0; window.__cr.n++; return r; }; } }, !!process.env.NOCREW);
await page.evaluate(() => { const d = R3D.draw; window.__dr = { n: 0, t: 0 }; R3D.draw = function (...a) { const t0 = performance.now(); const r = d.apply(this, a); window.__dr.t += performance.now() - t0; window.__dr.n++; return r; }; });
const samples = [];
for (let k = 0; k < 6; k++) {
  for (let i = 0; i < 120; i++) { const s = await page.evaluate(() => MATCH._G && MATCH._G.stage); if (s === 'live') break; await page.waitForTimeout(100); }
  const r = await page.evaluate(() => new Promise(res => { window.__dr.n = 0; window.__dr.t = 0; window.__cr.n = 0; window.__cr.t = 0; let n = 0, worst = 0, prev = performance.now(); const t0 = prev; const f = () => { const now = performance.now(); worst = Math.max(worst, now - prev); prev = now; n++; if (now - t0 < 1500) requestAnimationFrame(f); else res({ fps: n / ((now - t0) / 1000), worst, cpu: window.__dr.t / Math.max(1, window.__dr.n), crew: window.__cr.t / Math.max(1, window.__dr.n), st: R3D.stats() }); }; requestAnimationFrame(f); }));
  samples.push(r); console.log(`fps ${r.fps.toFixed(1)}  worst ${r.worst.toFixed(0)} ms  draw() cpu ${r.cpu.toFixed(2)} ms  calls ${r.st.calls}  tris ${r.st.tris}  rigs ${r.st.rigs}`);
}
const avg = k => samples.reduce((s, r) => s + r[k], 0) / samples.length;
console.log(`${which} ${tod || 'auto'} ${wx || ''}: mean fps ${avg('fps').toFixed(1)}  mean draw() cpu ${avg("cpu").toFixed(2)} ms (officials ${avg("crew").toFixed(2)} ms)  calls ${Math.round(samples.reduce((s, r) => s + r.st.calls, 0) / samples.length)}`);
await browser.close();
console.log(errs.length ? 'errors: ' + errs.join(' | ') : 'no errors');
