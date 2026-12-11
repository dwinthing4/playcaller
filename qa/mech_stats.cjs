// Mechanics stats: what decides the plays (catches, drops, breakups, tips, picks, fumbles, jukes, muffs), CPU vs CPU, seeded.
// Same plays as field_test.cjs (generated league, depth-chart starters, CPU calls both sides) plus CPU kick / punt returns.
// run: node tools/build.mjs && node qa/mech_stats.cjs [plays=800] [returns=120]      SIM=path/to/sim.cjs runs another build
const path = require('path');
let seed = +(process.env.SEED || 20261124) >>> 0; Math.random = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const { PHYS, LG } = require(process.env.SIM || path.join(__dirname, '..', 'dist', 'sim.cjs'));
const N = +(process.argv[2] || 800), NR = +(process.argv[3] || 120), YD = 0.9144, DT = PHYS.DT;
LG.newLeague({ diff: 'pro', qlen: 120 }); LG.chooseTeam(0, 'Test');
const L = LG.state(), byId = id => L.plays.find(p => p.id === id);
const list = (T, form, side) => LG.starters(T, form, side).map(s => ({ slot: s.slot, pos: s.pos, rp: LG.player(s.pid), dx: s.dx, dy: s.dy })).filter(e => e.rp);
const C = {}, inc = (k, v = 1) => { C[k] = (C[k] || 0) + v; };
const why = {}, fumK = {}, intK = {};
let pass = 0, att = 0, comp = 0, yds = 0, sacks = 0, ints = 0, runs = 0, ry = 0, carries = 0, catches = 0, fums = 0, fumLost = 0, broken = 0, jukes = 0, jukeWins = 0, touches = 0;
for (let i = 0; i < N; i++) {
  const o = L.teams[(i * 7) % 32], d = L.teams[(i * 7 + 3) % 32], down = 1 + (i % 3), togo = [10, 6, 3][i % 3], yl = 20 + (i * 13) % 55;
  const ctx = { side: 'O', tid: o.id, oppTid: d.id, down, togo, yl, q: 1 + (i % 4), clock: 100, qlen: 120, sd: 0 };
  const op = byId(LG.cpuCall(o.id, 'O', ctx)), dp = byId(LG.cpuCall(d.id, 'D', Object.assign({}, ctx, { side: 'D', tid: d.id, oppTid: o.id, offForm: op.form })));
  const opts = { losZ: yl * YD, ballX: [0, -5.6, 5.6][i % 3] * 0.9, down, togo, op: Object.assign({}, op, { flip: i % 2 === 1 }), dp,
    off: { tid: o.id, list: list(o, op.form, 'O'), bonus: 0, style: o.offStyle }, def: { tid: d.id, list: list(d, dp.form, 'D'), bonus: 0, style: d.defStyle }, userSide: null, diff: 'pro', seed: i * 7919 + 13 };
  const pl = new PHYS.Play(opts); let n = 0; while (pl.phase === 'pre' && n < 1500) { if (n === 30) pl.snap(); pl.step(DT); n++; if (n % 4 === 0) pl.updatePoses(); }
  if (pl.phase === 'pre') pl.goLive();
  for (let m = 0; pl.phase === 'live' && m < 120 * 40; m++) { pl.step(DT); if (m % 4 === 0) pl.updatePoses(); }
  if (pl.phase === 'live') pl.endPlay('tackle', 'Whistle', pl.carrier, pl.carrier ? pl.carrier.p.z : pl.losZ);
  const res = pl.result, ev = res.events || [];
  for (const e of ev) { if (/ jukes /.test(e.text)) jukeWins++; if (/tipped|deflect|batted|pops? (it )?up/i.test(e.text)) inc('tipEv'); if (/jarred|knocks it loose|pops it loose/i.test(e.text)) inc('jarEv'); }
  for (const pid in res.stats) { const s = res.stats[pid]; jukes += s._jukes || 0; }
  broken += res.broken || 0;
  if (res.fumbler != null) { fums++; if (res.turnover === 'fumble') fumLost++; const k = pl.stripSack ? 'sack' : pl.catcher && pl.fumbler === pl.catcher ? 'catch' : pl.fumbler === pl.qb ? 'qb' : 'rush'; fumK[k] = (fumK[k] || 0) + 1; }
  if (op.type === 'pass') { pass++; if (res.sack) sacks++; else { att++; if (res.type !== 'inc' && res.turnover !== 'int' && pl.catcher) { comp++; catches++; } if (res.turnover === 'int') { ints++; const t = /tip|deflect/i.test(ev.map(e => e.text).join('|')) ? 'tip' : 'direct'; intK[t] = (intK[t] || 0) + 1; } yds += res.turnover === 'int' ? 0 : (res.yards || 0);
      if (res.type === 'inc') { const w = res.text.replace(/[A-Z][a-z]+'s|[A-Z][a-z]+ /g, m => /^(Off|Caught|Sails|Overthrown|Off|Nobody|Thrown|Batted|Tipped|Dropped|Jarred|Incomplete|Knocked|Broken|Out|Swatted)/.test(m) ? m : '').trim(); why[w] = (why[w] || 0) + 1; } }
    if (res.kind === 'scramble') touches++; }
  else { runs++; ry += res.yards || 0; carries++; }
  if (res.sack) touches++;
}
// returns (CPU both sides): the kicks from human_bot.cjs (retOpts)
let rets = 0, fielded = 0, muffs = 0, retY = 0, retFum = 0;
{ const HB = (() => { const a2 = process.argv[2]; process.argv[2] = 'lib'; const m = require('./human_bot.cjs'); process.argv[2] = a2; return m; })(); HB.setSeed(777);
  for (let i = 0; i < NR; i++) {
    const kind = i % 2 ? 'punt' : 'kickoff', recvT = HB.L.teams[(i * 5) % 32], kickT = HB.L.teams[(i * 5 + 9) % 32];
    const { landYd, opts } = HB.retOpts(kind, recvT, kickT, 500 + i, null);
    const pl = new HB.PHYS.Play(opts);
    for (let m = 0; pl.phase === 'live' && m < 120 * 40; m++) { pl.step(DT); if (m % 4 === 0) pl.updatePoses(); }
    if (pl.phase === 'live') pl.endPlay('tackle', 'Whistle', pl.carrier, pl.carrier ? pl.carrier.p.z : 0);
    const res = pl.result; rets++;
    const fieldedIt = !['touchback', 'downed', 'fair'].includes(res.type); if (fieldedIt) fielded++;
    if ((res.events || []).some(e => /muff/i.test(e.text))) muffs++; else if (res.fumbler != null) retFum++;
    if (fieldedIt && res.spotZ != null) retY += res.spotZ / YD - landYd;
  } }
const f = x => x.toFixed(2), pc = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '-';
console.log(`${N} plays: pass ${pass} (att ${att}, comp ${pc(comp, att)}, ypa ${f(yds / Math.max(1, att))}, sack ${pc(sacks, pass)}, int ${pc(ints, att)} ${JSON.stringify(intK)})  run ${runs} ypc ${f(ry / Math.max(1, runs))}`);
console.log(`incompletions: ${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k || '?'} ${v}`).join(', ')}`);
console.log(`events: tips/deflections ${C.tipEv || 0}, jarred loose ${C.jarEv || 0}`);
console.log(`fumbles ${fums} (${pc(fums, N)} of plays; lost ${fumLost}) by kind ${JSON.stringify(fumK)}; per carry ${pc(fumK.rush || 0, carries)}, per catch ${pc(fumK.catch || 0, catches)}, per sack ${pc(fumK.sack || 0, sacks)}`);
console.log(`broken tackles per play ${f(broken / N)}; jukes ${jukes}, juke wins (event) ${jukeWins}`);
console.log(`returns ${rets}: fielded ${fielded}, muffs ${muffs} (${pc(muffs, fielded)}), other return fumbles ${retFum}, avg return ${f(retY / Math.max(1, fielded))} yds`);
