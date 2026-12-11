// The rules inside the match (src/match/10_match.js): the untimed down (4-8-2), the 10-second runoff and the clock after a flag
// (4-7-1, 4-3-2-e), a personal foul on a touchdown carried to the try (14-2-3), overtime (Rule 16) and the safety in it. Each
// case sets the game state by hand inside one evaluate (no frames run in between), calls the match function and checks the state.
// Headless enforcement edge cases are in qa/rules_test.cjs.
// run: node tools/build.mjs && node qa/rules_match_test.mjs
import { chromium } from 'playwright-core';
import path from 'path'; import os from 'os';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const exe = path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-angle=d3d11', '--enable-gpu'] });
const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage(); page.setDefaultTimeout(120000); const errs = [];
page.on('pageerror', e => errs.push(e.message + ' ' + (e.stack || '').split('\n')[1]));
await page.goto('file:///' + path.join(root, 'dist', 'playcaller.html').replace(/\\/g, '/')); await page.waitForTimeout(300);
await page.evaluate(() => { NG.slot = 5; NG.qlen = 120; createLeague(); pickTeam(L.teams[2].id); startUserGame('watch'); });
for (let i = 0; i < 200; i++) { const s = await page.evaluate(() => MATCH._G && MATCH._G.stage); if (s === 'pre' || s === 'live' || s === 'dead') break; await page.waitForTimeout(150); }
const out = await page.evaluate(() => {
  const G = MATCH._G, M = MATCH._, res = [], T = G.tim, off = G.poss, def = off === G.hid ? G.aid : G.hid;
  const ok = (c, msg, extra) => res.push({ ok: !!c, msg, extra: c ? undefined : extra });
  const base = () => { G.timers = []; G.over = false; G.ot = null; G.pat = null; G.kickNext = null; G.untimed = false; G.tryAdj = null; G.poss = off; G.yl = 40; G.down = 2; G.togo = 6; G.score[off] = 0; G.score[def] = 0; G.to[off] = 3; G.to[def] = 3; G.warned = { 2: true, 4: true }; G.runoff = 0; G.cur = Object.assign({}, G.cur || {}, { off, def, clock0: 3 }); };
  const F = (code, by) => ({ code, by, pid: null, spotYl: 45 });
  // ---- the untimed down (4-8-2)
  base(); G.q = 2; G.clock = 0; M.noPlay(F('DH', def), { t: 4, clockStop: false }, null, { yl: 45, down: 1, togo: 10, yds: 5, first: true, text: 'automatic first down' }, 'accepted');
  ok(G.untimed && G.runoff === 0, 'defensive foul as the half runs out: an untimed down', { untimed: G.untimed, runoff: G.runoff });
  base(); G.q = 2; G.clock = 0; M.noPlay(F('OH', off), { t: 4, clockStop: false }, null, { yl: 30, down: 2, togo: 16, yds: 10, text: 'repeat 2nd down' }, 'accepted');
  ok(!G.untimed, 'offensive foul as the half runs out: no untimed down', { untimed: G.untimed });
  base(); G.q = 4; G.clock = 0; G.score[off] = 10; M.noPlay(F('DH', def), { t: 4, clockStop: false }, null, { yl: 45, down: 1, togo: 10, yds: 5, first: true, text: '' }, 'accepted');
  ok(!G.untimed, 'the offense leads at the end of the game: it does not take the untimed down', { untimed: G.untimed });
  base(); G.q = 4; G.clock = 0; M.noPlay(F('OH', off), { t: 4, clockStop: false }, null, { yl: 40, down: 2, togo: 6, yds: 0, text: 'replay 2nd down' }, 'offsetting');
  ok(G.untimed, 'offsetting fouls at the end of the half: an untimed down', { untimed: G.untimed });
  base(); G.q = 2; G.clock = 0; G.untimed = true; M.noPlay(F('FS', off), null, null, { yl: 35, down: 2, togo: 11, yds: 5, text: 'repeat 2nd down' }, 'accepted');
  ok(G.untimed, 'a false start before the untimed down: the down is still to be played', { untimed: G.untimed });
  // ---- the 10-second runoff (4-7-1) and the clock after a flag (4-3-2-e)
  base(); G.q = 4; G.clock = 20; G.wasRunning = true; M.noPlay(F('FS', off), null, null, { yl: 35, down: 2, togo: 11, yds: 5, text: '' }, 'accepted');
  ok(Math.abs(G.clock - (20 - T.R10)) < 1e-6 && G.runoff > 0, 'false start with the clock running after the 2MW, tied: 10 seconds off, then the clock starts on the ready signal', { clock: G.clock, runoff: G.runoff, R10: T.R10 });
  base(); G.q = 4; G.clock = 20; G.wasRunning = true; G.score[def] = 7; const to0 = G.to[off]; M.noPlay(F('FS', off), null, null, { yl: 35, down: 2, togo: 11, yds: 5, text: '' }, 'accepted');
  ok(G.clock === 20 && G.to[off] === to0 - 1 && G.runoff === 0, 'the offense is behind: it takes a timeout instead of the runoff', { clock: G.clock, to: G.to[off] });
  base(); G.q = 4; G.clock = 20; G.wasRunning = true; G.score[off] = 7; M.noPlay(F('FS', off), null, null, { yl: 35, down: 2, togo: 11, yds: 5, text: '' }, 'accepted');
  ok(G.clock === 20 && G.runoff === 0, 'the defense is behind: it turns the runoff down and the clock waits for the snap', { clock: G.clock, runoff: G.runoff });
  base(); G.q = 3; G.clock = 60; G.wasRunning = true; M.noPlay(F('FS', off), null, null, { yl: 35, down: 2, togo: 11, yds: 5, text: '' }, 'accepted');
  ok(G.clock === 60 && G.runoff > 0, '3rd quarter: no runoff, the clock starts on the ready signal', { clock: G.clock, runoff: G.runoff });
  base(); G.q = 4; G.clock = 100; G.wasRunning = true; M.noPlay(F('FS', off), null, null, { yl: 35, down: 2, togo: 11, yds: 5, text: '' }, 'accepted');
  ok(G.clock === 100 && G.runoff === 0, '4th quarter, a pre-snap foul by the offense: the clock starts on the snap (4-3-2-e-3)', { runoff: G.runoff });
  base(); G.q = 4; G.clock = 20; G.wasRunning = true; G.score[off] = 3; M.noPlay(F('ENC', def), null, null, { yl: 45, down: 2, togo: 1, yds: 5, text: '' }, 'accepted');
  ok(G.runoff > 0, 'encroachment after the 2MW with the offense ahead: the defense cannot stop the clock by fouling', { runoff: G.runoff });
  base(); G.q = 4; G.clock = 20; G.wasRunning = true; G.score[def] = 3; M.noPlay(F('ENC', def), null, null, { yl: 45, down: 2, togo: 1, yds: 5, text: '' }, 'accepted');
  ok(G.runoff === 0, 'encroachment after the 2MW with the offense behind: it takes the clock on the snap', { runoff: G.runoff });
  base(); G.q = 2; G.clock = 20; G.wasRunning = true; M.noPlay(F('IG', off), { t: 3, clockStop: true }, null, { yl: 30, down: 3, togo: 16, yds: 10, text: '' }, 'accepted');
  ok(Math.abs(G.clock - (20 - T.R10)) < 1e-6, 'intentional grounding after the 2MW: the 10-second runoff', { clock: G.clock });
  // ---- a personal foul on a touchdown is enforced on the try (14-2-3)
  base(); const st = { kind: 'td', ep: 6.65, txt: 'Touchdown', sub: '' }, ac = M.acceptOf({ code: 'RTP', by: def }, { type: 'td', td: true, spotZ: 100 * 0.9144 }, st);
  ok(ac.mode === 'stands' && ac.carry, 'roughing the passer on a touchdown: the score stands, the penalty carries', ac);
  base(); G.q = 3; G.clock = 60; G.tryAdj = { tid: off }; M.score(off, 6, 'TD', true); G.timers = []; ok(G.pat && G.pat.adj && G.tryAdj === null, 'the try is moved half the distance (from the 7½ or the 1)', G.pat);
  base(); G.q = 3; G.clock = 60; G.tryAdj = { tid: def }; M.score(off, 6, 'TD', true); G.timers = []; ok(G.pat && !G.pat.adj, 'a stale carry for the other team does nothing', G.pat);
  // ---- overtime (Rule 16)
  base(); G.q = 4; G.clock = 0; G.score[off] = G.score[def] = 14; M.startOT(); G.timers = [];
  ok(G.q === 5 && G.clock === T.OT && G.to[off] === 2 && G.ot && G.ot.ph === 1, 'regular-season overtime: one 10:00 period (scaled), two timeouts each', { q: G.q, clock: G.clock, to: G.to[off], ot: G.ot });
  const A = G.ot.A, B = G.ot.B; M.score(A, 3, 'FG', false); G.timers = [];
  ok(!G.over && G.ot.ph === 2, 'A kicks a field goal on the first possession: B gets the ball', { over: G.over, ot: G.ot });
  M.setPossession(B, 25, 'kick'); G.timers = []; ok(!G.over && G.poss === B, 'B has the ball');
  M.score(B, 3, 'FG', false); G.timers = []; ok(!G.over && G.ot.ph === 3, 'B matches it: sudden death', { over: G.over, ot: G.ot });
  M.setPossession(A, 25, 'kick'); G.timers = []; ok(!G.over, 'A has it back, still tied');
  const over = M.safetyPts(B, A); G.timers = []; ok(over && G.over, 'a safety in sudden death ends it', { over, gover: G.over });
  base(); G.q = 4; G.clock = 0; G.score[off] = G.score[def] = 7; M.startOT(); G.timers = []; const A2 = G.ot.A, B2 = G.ot.B;
  M.setPossession(B2, 30, 'Punt'); G.timers = []; ok(G.ot.ph === 2 && !G.over, 'A punts: B gets the ball');
  M.score(B2, 3, 'FG', false); G.timers = []; ok(G.over, 'B kicks a field goal after A punted: B wins', { over: G.over });
  base(); G.q = 4; G.clock = 0; G.score[off] = G.score[def] = 7; G.playoffs = true; M.startOT(); G.timers = [];
  ok(G.clock === G.qlen && G.to[off] === 3, 'playoff overtime: full periods, three timeouts', { clock: G.clock, to: G.to[off] });
  G.clock = 0; G.ot.ph = 3; M.endQuarter(); G.timers = []; ok(G.q === 6 && !G.over && G.clock === G.qlen, 'playoffs: OT2 follows OT1', { q: G.q, over: G.over });
  G.clock = 0; M.endQuarter(); G.timers = []; ok(G.q === 7 && G.to[off] === 3 && !G.over, 'OT3: a new "half", timeouts back to three', { q: G.q, to: G.to[off] });
  G.playoffs = false;
  base(); G.q = 5; G.ot = { A: off, B: def, ph: 3 }; G.clock = 0; G.score[off] = G.score[def] = 10; M.endQuarter(); G.timers = [];
  ok(G.over, 'regular season: still tied after overtime, a tie', { over: G.over });
  G.over = true; G.timers = [];
  return res;
});
let fails = 0; for (const r of out) { if (!r.ok) fails++; console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.msg}${r.ok ? '' : ' ' + JSON.stringify(r.extra)}`); }
await browser.close();
console.log(errs.length ? 'page errors:\n' + errs.slice(0, 8).join('\n') : 'no page errors'); console.log(`${out.length} checks, ${fails} failed`); process.exit(fails ? 1 : 0);
