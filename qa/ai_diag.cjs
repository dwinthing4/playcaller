// CPU QB / coverage diagnosis: CPU vs CPU pass plays (generated league, depth-chart starters, CPU calls both sides, like field_test),
// with how each one ended: completions, the incompletion reasons (thrown away, broken up, overthrown...), sacks, when the ball came out,
// and how far the passer was from the read order (the read he threw to: 1, 2, 3, the checkdown).
// run: node tools/build.mjs && node qa/ai_diag.cjs [plays=200]    SIM=path/to/sim.cjs compares another build; DIFF=..., SIDE=D (you on defense)
const path = require('path');
let seed = +(process.env.SEED || 20261124) >>> 0; Math.random = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const { PHYS, LG } = require(process.env.SIM || path.join(__dirname, '..', 'dist', 'sim.cjs'));
const N = +(process.argv[2] || 200), YD = 0.9144, DT = PHYS.DT;
LG.newLeague({ diff: 'pro', qlen: 120 }); LG.chooseTeam(0, 'Test');
const L = LG.state(), byId = id => L.plays.find(p => p.id === id);
const list = (T, form, side) => LG.starters(T, form, side).map(s => ({ slot: s.slot, pos: s.pos, rp: LG.player(s.pid), dx: s.dx, dy: s.dy })).filter(e => e.rp);
const why = {}, readN = {}; let n = 0, comp = 0, att = 0, sacks = 0, ints = 0, yds = 0, tThrow = 0, nThrow = 0, away = 0;
for (let i = 0; n < N && i < N * 4; i++) {
  const o = L.teams[(i * 7) % 32], d = L.teams[(i * 7 + 3) % 32], down = 1 + (i % 3), togo = [10, 6, 3][i % 3], yl = 20 + (i * 13) % 55;
  const ctx = { side: 'O', tid: o.id, oppTid: d.id, down, togo, yl, q: 1 + (i % 4), clock: 100, qlen: 120, sd: 0 };
  const op = byId(LG.cpuCall(o.id, 'O', ctx)); if (op.type !== 'pass') continue; n++;
  const dp = byId(LG.cpuCall(d.id, 'D', Object.assign({}, ctx, { side: 'D', tid: d.id, oppTid: o.id, offForm: op.form })));
  const opts = { losZ: yl * YD, ballX: [0, -5.6, 5.6][i % 3] * 0.9, down, togo, op: Object.assign({}, op, { flip: i % 2 === 1 }), dp,
    off: { tid: o.id, list: list(o, op.form, 'O'), bonus: 0, style: o.offStyle }, def: { tid: d.id, list: list(d, dp.form, 'D'), bonus: 0, style: d.defStyle }, userSide: process.env.SIDE || null, userSlot: 'LB1', diff: process.env.DIFF || 'pro', seed: i * 7919 + 13 };
  const pl = new PHYS.Play(opts); let k = 0; while (pl.phase === 'pre' && k < 1500) { if (k === 30) pl.snap(); pl.step(DT); k++; if (k % 4 === 0) pl.updatePoses(); }
  if (pl.phase === 'pre') pl.goLive();
  let tgt = null; for (let m = 0; pl.phase === 'live' && m < 120 * 40; m++) { pl.step(DT); if (m % 4 === 0) pl.updatePoses(); if (!tgt && pl.thrown && pl.ball && pl.ball.target) tgt = pl.ball.target; }
  if (pl.phase === 'live') pl.endPlay('tackle', 'Whistle', pl.carrier, pl.carrier ? pl.carrier.p.z : pl.losZ);
  const res = pl.result;
  if (res.sack) { sacks++; continue; }
  att++; if (res.throwT != null) { tThrow += res.throwT; nThrow++; }
  if (pl.reads && tgt) { const ri = pl.reads.main.indexOf(tgt); const key = ri >= 0 ? 'read' + (ri + 1) : pl.reads.check.includes(tgt) ? 'check' : 'other'; readN[key] = (readN[key] || 0) + 1; }
  if (res.turnover === 'int') { ints++; why.INT = (why.INT || 0) + 1; continue; }
  if (res.type === 'inc') { const w = /away/.test(res.text) ? 'thrown away' : res.text; if (w === 'thrown away') away++; why[w] = (why[w] || 0) + 1; continue; }
  if (pl.catcher) { comp++; yds += res.yards || 0; why.complete = (why.complete || 0) + 1; } else { why[res.type + (res.kind ? ':' + res.kind : '')] = (why[res.type + (res.kind ? ':' + res.kind : '')] || 0) + 1; yds += res.yards || 0; }
}
const pc = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '-';
console.log(`${n} pass plays: att ${att} comp ${pc(comp, att)} ypa ${(yds / Math.max(1, att)).toFixed(2)} sack ${pc(sacks, n)} int ${pc(ints, att)} thrown away ${pc(away, att)}  ball out at ${(tThrow / Math.max(1, nThrow)).toFixed(2)} s`);
console.log('ends: ' + Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
console.log('targets: ' + Object.entries(readN).sort().map(([k, v]) => `${k} ${v}`).join(' · '));
