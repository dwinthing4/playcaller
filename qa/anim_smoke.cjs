// Animation layer smoke + cost check: runs N league plays headless (poses every 4 steps like the match sim, then a dead-ball
// second with poses every 2 steps), checks every pose is finite, lists which clips played, and times updatePoses with the layer
// off and on back to back on the same play state (interleaved, so a busy machine affects both the same way).
// run: node tools/build.mjs && node qa/anim_smoke.cjs [plays=40]
const path = require('path');
const { PHYS, LG } = require(process.env.SIM || path.join(__dirname, '..', 'dist', 'sim.cjs'));
const N = +(process.argv[2] || 40), YD = 0.9144, AN = PHYS.ANIM;
let seed = 20261211; Math.random = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
LG.newLeague({ diff: 'pro', qlen: 120 }); LG.chooseTeam(0, 'Test');
const L = LG.state(), byId = id => L.plays.find(p => p.id === id);
const list = (T, form, side) => LG.starters(T, form, side).map(s => ({ slot: s.slot, pos: s.pos, rp: LG.player(s.pid), dx: s.dx, dy: s.dy })).filter(e => e.rp);
const fin = v => v && isFinite(v.x) && isFinite(v.y) && isFinite(v.z);
const ns = () => Number(process.hrtime.bigint()) / 1e6;
let tUpd = 0; if (AN && process.env.ANIM_SPLIT) {      // ANIM_SPLIT=1: time ANIM.update on its own (the timer itself adds to "on")
  const u0 = AN.update; AN.update = function (p, g, dt) { const t = ns(); u0(p, g, dt); tUpd += ns() - t; }; }
let bad = 0, tOff = 0, tOn = 0, tStep = 0, nPose = 0, nStep = 0; const acts = {};
for (let i = 0; i < N; i++) {
  const o = L.teams[(i * 7) % 32], d = L.teams[(i * 7 + 3) % 32], ctx = { side: 'O', tid: o.id, oppTid: d.id, down: 1 + i % 3, togo: 10, yl: 20 + (i * 13) % 55, q: 1, clock: 100, qlen: 120, sd: 0 };
  const op = byId(LG.cpuCall(o.id, 'O', ctx)), dp = byId(LG.cpuCall(d.id, 'D', Object.assign({}, ctx, { side: 'D', tid: d.id, oppTid: o.id, offForm: op.form })));
  const pl = new PHYS.Play({ losZ: ctx.yl * YD, ballX: 0, down: ctx.down, togo: 10, op: Object.assign({}, op, { flip: i % 2 === 1 }), dp, off: { tid: o.id, list: list(o, op.form, 'O'), bonus: 0 }, def: { tid: d.id, list: list(d, dp.form, 'D'), bonus: 0 }, userSide: null, diff: 'pro', seed: i * 7919 + 13 });
  const pose = () => {
    let t0 = ns(); if (AN) AN.off = true; pl.updatePoses(); let t1 = ns(); if (AN) AN.off = false; pl.updatePoses(); const t2 = ns();
    tOff += t1 - t0; tOn += t2 - t1; nPose++;
    for (const p of pl.players) { const J = pl.poses[p.id]; if (![J.pelvis, J.head, J.chest, J.arms[0].hand, J.arms[1].hand, J.legs[0].ankle, J.legs[1].ankle].every(fin)) bad++; const k = p.an && p.an.cur ? p.an.cur.k : '-'; acts[k] = (acts[k] || 0) + 1; } };
  const stp = () => { const t0 = ns(); pl.step(PHYS.DT); tStep += ns() - t0; nStep++; };
  let n = 0; while (pl.phase === 'pre' && n < 1500) { if (n === 70) pl.snap(); stp(); n++; if (n % 4 === 0) pose(); }
  let m = 0; while (pl.phase === 'live' && m < 4800) { stp(); m++; if (m % 4 === 0) pose(); }
  for (let k = 0; k < 240; k++) { stp(); if (k % 2 === 0) pose(); }
}
console.log(`${N} plays, ${nPose} pose calls: updatePoses off ${(tOff / nPose).toFixed(3)} ms, on ${(tOn / nPose).toFixed(3)} ms (22 players; ${tUpd ? `ANIM.update ${(tUpd / nPose).toFixed(3)} of it, ` : ""}+${(100 * (tOn - tOff) / tOff).toFixed(0)}%); a physics step ${(tStep / nStep).toFixed(3)} ms`);
console.log(`headless sim cost (poses every 4 steps): ${((tStep / nStep * 4 + tOff / nPose) ).toFixed(3)} -> ${((tStep / nStep * 4 + tOn / nPose)).toFixed(3)} ms per 4 steps`);
console.log('non-finite joints:', bad);
console.log('clip frames:', Object.entries(acts).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', '));
