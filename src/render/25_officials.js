// ============================================================
//  OFFICIALS AND THE CHAIN CREW. A seven-man crew (referee, umpire, down judge, line judge, side judge, field judge, back judge)
//  and, on the down judge's sideline, the chain crew with the two rods and the down box. Render-side actors: they read the play
//  (line of scrimmage, ball, carrier, whistle, result) and move with it through the players' own locomotion, gait and pose code
//  (PHYS._), but the engine does not know they exist (no collision): they steer round the players themselves.
//  Positions follow real mechanics: R deep in the offensive backfield on the quarterback's arm side, U in the backfield opposite him
//  (on the defensive side inside the 5), DJ and LJ straddling the line on the sidelines, SJ and FJ 20 yards deep on the sidelines,
//  BJ 25 yards deep in the middle. Deep men backpedal with the receivers, wings run the sideline with a runner, R and U trail.
//  Flags: R3D.flag asks M.crewFlag who saw it and he throws it from his hand. Signals: touchdown, incomplete, first down, safety,
//  stop the clock, change of possession, field goal good / no good come from the play itself; the penalty signal when the match
//  calls R3D.signal('pen', { code, off, status }) as the call is announced.
//  Conventions: o.act = { k, t0, dur, ... } is what an official's arms are doing now; o.eyes = { x, z } is where his head looks.
//  Hooks in 20_scene.js: prepare (M.crewPrepare), clearPlayers (M.crewClear), draw (M.crewStep), flag (M.crewFlag).
// ============================================================
(() => {
const M = R3D._, PX = PHYS._, FIELD = PHYS.FIELD;
const { v2, len2, V3, add3, sub3, mul3, norm3, ik2, BODY } = PX;
const cl = (v, a, b) => (v < a ? a : v > b ? b : v), sm = t => { t = cl(t, 0, 1); return t * t * (3 - 2 * t); };
const ROLES = ['R', 'U', 'DJ', 'LJ', 'SJ', 'FJ', 'BJ'];
const SIDE = { R: -1, U: 1, DJ: 1, LJ: -1, SJ: -1, FJ: 1, BJ: 1 };        // world x side (+x = the offense's left; the chain crew works the +x sideline with the down judge)
// the referee wears the white cap, the rest of the crew black ones (the real convention)
const CAP = { R: '#f3f2ec', crew: '#151518' };
// penalty code (RULES.PEN) -> the referee's signal
const SIG = { FS: 'fs', ILF: 'fs', DOG: 'dog', ENC: 'ofs', NZI: 'ofs', OFS: 'ofs', OH: 'hold', DH: 'hold', RH: 'hold', IUH: 'hold', OPI: 'pi', DPI: 'pi', IG: 'grd', IC: 'ic', RTP: 'pf', UR: 'pf', FM: 'fm', IBB: 'ibb', KOB: 'stop' };
const ENV = { mu: 1.2, wet: false };
let crew = [], chain = null, chainMen = [], lastPlay = null, mode = '', T = 0, ready = false, D = null, K = null, pend = [];
const frus = new THREE.Frustum(), pm = new THREE.Matrix4(), sph = new THREE.Sphere(new THREE.Vector3(), 1.4);
const G0 = () => (typeof MATCH !== 'undefined' ? MATCH._G : null);

// ---------------- the people ----------------
function person(role, i, rp) {
  const ht = rp.ht, p = new PX.Player({ id: 'crew' + i, pid: null, rp: null, unit: 'X', slot: role, posName: 'REF', role: 'ref', x: 0, z: 0, heading: 0, mass: rp.wt * 0.4536, size: ht / 73,
    vmax: role === 'chain' ? 5 : 7.7, a0: 6.6, cut: 0.95, strength: 1.2, balCarry: 1, grip: 3000, hands: 0.5, arm: 15, accu: 0.5, A: { agi: 70, spd: 60, acc: 60, str: 60 }, tr: [] });
  p.crouch = p.crouchT = 0.06; p.stance = false; p.stK = 0;
  return { role, i, p, rig: M.crewRig(rp), act: null, queue: [], eyes: { x: 0, z: 30 }, tgt: null, home: null, flagOut: false, vis: true, J: null };
}
function place(o, x, z, h) {
  const p = o.p; p.p.x = x; p.p.z = z; p.vel.x = p.vel.z = 0; p.acc.x = p.acc.z = 0; p.heading = h; p.lean.x = p.lean.z = 0; p.th.x = p.th.z = 0; p.om.x = p.om.z = 0;
  p.flex.x = p.flex.z = p.flexV.x = p.flexV.z = 0; p.nk.x = p.nk.z = p.nkV.x = p.nkV.z = 0; p.twist = p.twistV = 0; p.yawVel = 0; p.bal = 'up';
  const r = p.right(); for (const f of p.feet) { f.x = x + r.x * f.side * 0.15; f.z = z + r.z * f.side * 0.15; f.h = 0; f.planted = true; f.pitch = 0; }
}
function crewPrepare(home) {
  crewClear(); if (!M.crewRig || !M.scene()) return;
  const r = VENUE.rngOf ? VENUE.rngOf((home && home.id || 1) * 7919 + 17) : Math.random, at = M.venue() && M.venue().at, cold = at && at.temp != null && at.temp < 52;
  const look = i => ({ skin: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11][(r() * 10) | 0], hair: ['#16110e', '#2d1d13', '#4e3220', '#5a5a5a'][(r() * 4) | 0], grey: r() < 0.55 ? 0.3 + r() * 0.65 : 0, beard: r() < 0.22 ? 1 + ((r() * 3) | 0) : 0, ht: 70 + r() * 5, wt: 185 + r() * 45, seed: i * 31 + 7, long: cold });
  crew = ROLES.map((role, i) => person(role, i, Object.assign(look(i), { num: 1 + ((r() * 130) | 0), shirt: 'stripes', cap: role === 'R' ? CAP.R : CAP.crew, piping: role === 'R' ? '#151518' : '#f3f2ec', flag: !(R3D.phone || M.coarse()) })));     // the flag tucked in the belt: PC only (a few pixels on a phone, and one more draw per man)
  // the chain crew: two rod men and the box man in orange bibs (people on a PC; the rods and the box alone on a phone)
  chain = buildChain();
  if (!(R3D.phone || M.coarse())) chainMen = [0, 1, 2].map(i => person('chain', 10 + i, Object.assign(look(10 + i), { shirt: '#e8642a', collar: '#e8642a', pants: '#2a2c31', cap: '#151518', flag: false, num: null, long: cold })));
  // on a phone they cast no shadow-map shadow (their contact shadows ground them): seven fewer bodies in the shadow pass
  if (R3D.phone || M.coarse()) for (const o of crew) { o.rig.body.castShadow = false; o.rig.gear.traverse(n => { n.castShadow = false; }); }
  for (const o of crew.concat(chainMen)) { place(o, 0, -30, 0); vis(o, false); }
  lastPlay = null; mode = ''; ready = true; T = 0; pend = [];
}
function crewClear() {
  for (const o of crew.concat(chainMen)) { M.disposeRig(o.rig); if (o.rig.capG) o.rig.capG.dispose(); }
  crew = []; chainMen = [];
  if (chain) { const seen = new Set(), done = x => { if (!x || seen.has(x)) return; seen.add(x); if (typeof x.dispose === 'function') x.dispose(); };
    M.scene().remove(chain.g); chain.g.traverse(n => { done(n.geometry); for (const m of [].concat(n.material || [])) { done(m.map); done(m.emissiveMap); done(m); } }); done(chain.tex); chain = null; }
  ready = false; lastPlay = null;
}
function vis(o, v) { if (o.vis === v) return; o.vis = v; M.hideRig(o.rig, v); o.rig.root.visible = v; }

// ---------------- the chain crew's rods and the down box ----------------
function buildChain() {
  const g = new THREE.Group(); g.name = 'chains';
  const pole = new THREE.MeshStandardMaterial({ color: M.col('#26272b'), roughness: 0.5, metalness: 0.4 }), orange = new THREE.MeshStandardMaterial({ color: M.col('#ff6a1a'), emissive: M.col('#3a1200'), roughness: 0.55 });
  const rod = () => { const r = new THREE.Group(), p = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 2.35, 8), pole); p.position.y = 1.175; r.add(p);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.36, 12), orange); m.position.y = 2.2; r.add(m); for (const c of r.children) c.castShadow = true; g.add(r); return r; };
  const rear = rod(), front = rod();
  const link = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 1), new THREE.MeshStandardMaterial({ color: M.col('#9a9ea6'), roughness: 0.4, metalness: 0.7 })); link.position.y = 0.03; g.add(link);
  // the down box: a pole with a flip card on top, the down in black on orange on both faces
  const box = new THREE.Group(), bp = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 2.1, 8), pole); bp.position.y = 1.05; box.add(bp);
  const cv = M.mkCv(128, 96), tex = M.canvasTex(cv, false), face = new THREE.MeshStandardMaterial({ map: tex, emissive: M.col('#2a0f00'), emissiveMap: tex, roughness: 0.6 });
  const card = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.34, 0.44), [orange, orange, orange, orange, face, face]); card.rotation.y = Math.PI / 2; card.position.y = 2.25; card.castShadow = true; box.add(card); g.add(box);
  M.scene().add(g); g.visible = false;
  return { g, rear, front, link, box, cv, tex, down: 0 };
}
function paintDown(n) {
  if (!chain || chain.down === n) return; chain.down = n; const x = chain.cv.getContext('2d');
  x.fillStyle = '#ff6a1a'; x.fillRect(0, 0, 128, 96); x.fillStyle = '#121214'; x.font = '900 84px "Arial Black", Impact, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(n || 1), 64, 52); chain.tex.needsUpdate = true;
}
function stepChain(play, dt) {
  if (!chain) return; const F = M.fieldNow, live = play && play.players && play.players.length && !play.ret && !play.kick && F;
  chain.g.visible = !!live && !R3D.noDirt; if (!chain.g.visible) { for (const o of chainMen) vis(o, false); return; }
  const x = FIELD.halfW + 2.5, rz = F.fdZ - 10 * YD, g = G0();
  chain.rear.visible = chain.front.visible = chain.link.visible = !F.goal;
  chain.rear.position.set(x, 0, rz); chain.front.position.set(x, 0, F.fdZ); chain.link.position.set(x - 0.06, 0.03, (rz + F.fdZ) / 2); chain.link.scale.z = Math.max(0.1, F.fdZ - rz);
  chain.box.position.set(x + 0.1, 0, F.losZ); paintDown(g && g.down ? Math.min(4, g.down) : 1);
  // the men: beside their rods, facing the field, both hands on the pole
  const spots = [[x + 0.32, rz, chain.rear], [x + 0.32, F.fdZ, chain.front], [x + 0.42, F.losZ, chain.box]];
  chainMen.forEach((o, i) => { const [sx, sz, rod] = spots[i]; if (!rod.visible && i < 2) { vis(o, false); return; }
    const p = o.p; if (Math.hypot(p.p.x - sx, p.p.z - sz) > 9 || !o.vis) place(o, sx, sz, -Math.PI / 2);
    o.hold = rod.position; o.tgt = { x: sx, z: sz, v: 2.2, face: -Math.PI / 2 }; o.eyes.x = 0; o.eyes.z = F.losZ + 4; move(o, play, dt); });
}

// ---------------- where they stand before the snap / the kick ----------------
function spotsFor(play) {
  const hw = FIELD.halfW, goal = FIELD.goalZ, endL = goal + 10 * YD, S = {}, set = (k, x, z, face, crouch) => { S[k] = { x, z, face, crouch: crouch || 0 }; };
  const W = hw + 0.6, PI = Math.PI;
  if (!play.players.length) {      // the kickoff shot (no players on the field): the ball flies toward +z
    const los = play.losZ;
    set('R', -hw * 0.38, goal - 2, PI); set('BJ', hw * 0.38, goal - 2, PI); set('U', hw * 0.55, los - 1.5, 0); set('LJ', -W, los, PI / 2); set('DJ', W, los + 10 * YD, -PI / 2);
    set('SJ', -W, los + 30, PI / 2); set('FJ', W, los + 30, -PI / 2); return S; }
  if (play.kick) {      // field goal / extra point / punt with no return: the kicking unit faces +z
    const los = play.losZ, x0 = play.ballX || 0;
    if (play.kick === 'punt') { set('R', x0 + 5, los - 15, 0); set('U', x0 - 2, los + 6.5, PI); set('DJ', W, los, -PI / 2); set('LJ', -W, los, PI / 2); set('SJ', -W, Math.min(los + 36, endL - 1), PI / 2); set('FJ', W, Math.min(los + 36, endL - 1), -PI / 2); set('BJ', 0, Math.min(los + 46, endL - 0.5), PI); return S; }
    set('R', x0 + 4.6, los - 9, -0.3); set('U', x0 - 2.5, los + 5.5, PI); set('DJ', W, los, -PI / 2); set('LJ', -W, los, PI / 2); set('SJ', -W, los + 8, PI / 2);
    set('FJ', -3.3, endL + 0.6, PI); set('BJ', 3.3, endL + 0.6, PI); return S; }
  if (play.ret) {       // returns: the receiving team attacks +z, the kick comes from kickZ toward landZ
    const R0 = play.ret, punt = R0.kind === 'punt', lz = R0.landZ, kz = R0.kickZ;
    if (punt) { const l = R0.losZ; set('R', R0.kickX + 5, kz + 3, PI); set('U', (R0.kickX || 0) - 4, l - 7, 0); set('DJ', W, l, -PI / 2); set('LJ', -W, l, PI / 2);
      set('SJ', -W, lz + 9, PI / 2); set('FJ', W, lz + 9, -PI / 2); set('BJ', cl(R0.landX * 0.5 + (R0.landX > 0 ? -7 : 7), -hw + 2, hw - 2), Math.max(-8, lz - 8), 0); return S; }
    set('R', -hw * 0.38, Math.max(-8, lz - 7), 0); set('BJ', hw * 0.38, Math.max(-8, lz - 7), 0); set('U', hw * 0.5, kz + 1.5, PI); set('LJ', -W, kz, PI / 2); set('DJ', W, kz - 10 * YD, -PI / 2);
    set('SJ', -W, (lz + kz) / 2, PI / 2); set('FJ', W, (lz + kz) / 2 - 5, -PI / 2); return S; }
  const los = play.losZ, bx = play.ballX || 0, gl = los > goal - 5 * YD, deep = los + 18 > goal;
  const face = (x, z) => Math.atan2(bx - x, los - z);
  { const x = cl(bx - 4.6, -hw + 1, hw - 1), z = los - 11.5; set('R', x, z, face(x, z)); }
  if (gl) set('U', cl(bx + 1.8, -hw + 1, hw - 1), los + 5.5, PI); else { const x = cl(bx + 4.4, -hw + 1, hw - 1), z = los - 10.8; set('U', x, z, face(x, z)); }
  set('DJ', W, los, -PI / 2, 0.32); set('LJ', -W, los, PI / 2, 0.32);
  set('SJ', deep ? -(hw + 0.3) : -(hw + 0.4), deep ? goal : los + 18, deep ? PI / 2 : PI); set('FJ', deep ? hw + 0.3 : hw + 0.4, deep ? goal : los + 18, deep ? -PI / 2 : PI);
  set('BJ', cl(bx * 0.4 + 1.5, -hw + 3, hw - 3), Math.min(los + 23, endL - 0.3), PI);
  return S;
}

// ---------------- moving: steer to a target, round the players, with the players' own gait ----------------
function move(o, play, dt) {
  const p = o.p, t = o.tgt; if (!t) return;
  let dx = t.x - p.p.x, dz = t.z - p.p.z; const d = Math.hypot(dx, dz), vmax = t.v || 3;
  let sp = d < 0.3 ? 0 : Math.min(vmax, (d - 0.15) * 1.9), vx = d > 1e-4 ? dx / d * sp : 0, vz = d > 1e-4 ? dz / d * sp : 0;
  // keep clear of the players (well clear of the man with the ball, and of where he is going) and of each other
  if (play && play.players) { const c = play.carrier;
    for (const q of play.players) { if (!q.p) continue; const isC = q === c, ox = p.p.x - q.p.x - (isC ? q.vel.x * 0.45 : 0), oz = p.p.z - q.p.z - (isC ? q.vel.z * 0.45 : 0), R = isC ? 3.4 : 1.75, d2 = ox * ox + oz * oz;
      if (d2 > R * R || d2 < 1e-6) continue; const dd = Math.sqrt(d2), k = (R - dd) / R * (isC ? 7 : 4); vx += ox / dd * k; vz += oz / dd * k; } }
  for (const q of crew) if (q !== o && q.p) { const ox = p.p.x - q.p.p.x, oz = p.p.z - q.p.p.z, d2 = ox * ox + oz * oz; if (d2 < 1.6 && d2 > 1e-6) { const dd = Math.sqrt(d2), k = (1.26 - dd) * 2.5; vx += ox / dd * k; vz += oz / dd * k; } }
  const vm = Math.hypot(vx, vz), cap = Math.max(vmax, 2) * 1.15; if (vm > cap) { vx *= cap / vm; vz *= cap / vm; }
  // facing: where he is running when he really runs, else his post (deep men backpedal facing the play)
  const fast = Math.hypot(vx, vz) > (t.back ? 5.6 : 2.4), fang = fast ? Math.atan2(vx, vz) : t.face != null ? t.face : Math.atan2(o.eyes.x - p.p.x, o.eyes.z - p.p.z);
  const n = Math.max(1, Math.min(4, Math.ceil(dt / (1 / 60)))), h = dt / n;
  for (let k = 0; k < n; k++) {
    PX.slewHeading(p, fang, fast ? 9 : 5, h); PX.locomote(p, v2(vx, vz), h, ENV);
    p.crouch += (p.crouchT - p.crouch) * Math.min(1, h * 6); PX.bodyDynamics(p, h); p.stK = 0;
    let lx = 0, lz = 0; if (p.upright()) { const f = p.fwd(), r = p.right(), af = p.acc.x * f.x + p.acc.z * f.z, ar = p.acc.x * r.x + p.acc.z * r.z, lf = cl(af / 9.81 * 0.75, -0.3, 0.55), ls = cl(ar / 9.81 * 0.42, -0.3, 0.3); lx = f.x * lf + r.x * ls; lz = f.z * lf + r.z * ls; }
    const kk = Math.min(1, h / 0.09); p.lean.x += (lx - p.lean.x) * kk; p.lean.z += (lz - p.lean.z) * kk;
    PX.balance(p, h, null); PX.gait(p, h); p.p.x += p.vel.x * h; p.p.z += p.vel.z * h;
  }
  p.look = v2(o.eyes.x - p.p.x, o.eyes.z - p.p.z);
}

// ---------------- live play: where each man goes ----------------
function liveTargets(play) {
  const hw = FIELD.halfW, goal = FIELD.goalZ, endL = goal + 10 * YD, B = play.ball || {}, c = play.carrier, qb = play.qb, los = play.losZ;
  const held = B.state === 'held' && c, pocket = held && c === qb && !play.ret && ((play.pass && !play.thrown) || (!play.handed && !play.qbRun && c.p.z < los + 0.3));
  const air = B.state === 'air' && B.land, runner = held && !pocket, bp = B.p || { x: play.ballX || 0, z: los };
  const fx = runner ? c.p.x : air ? B.land.x : bp.x, fz = runner ? c.p.z : air ? B.land.z : bp.z, dirZ = runner ? (c.unit === 'O' ? 1 : -1) : 1, csp = runner ? Math.hypot(c.vel.x, c.vel.z) : 0;
  let dL = -99, dR = -99; for (const q of play.O || []) if (!q.ol && q !== qb && q.p) { if (q.p.x < 0) dL = Math.max(dL, q.p.z); else dR = Math.max(dR, q.p.z); }
  const zc = z => cl(z, -9, endL - 0.4), xc = x => cl(x, -hw + 1, hw - 1), W = hw + 0.65;
  const lead = (o, base) => { const ahead = dirZ * (o.p.p.z - fz) > -1; let z = ahead ? fz + dirZ * base : fz - dirZ * 7;
    if (dirZ > 0 && z > goal && fz > goal - 12) z = Math.max(goal, Math.min(z, endL - 0.5)); if (dirZ < 0 && z < 0 && fz < 12) z = Math.min(0, Math.max(z, -8.5)); return zc(z); };
  for (const o of crew) {
    const r = o.role, s = SIDE[r], h = o.home || { x: o.p.p.x, z: o.p.p.z }; let t;
    o.eyes.x = fx; o.eyes.z = fz;
    if (r === 'R' || r === 'U') {
      if (pocket && qb) t = { x: xc(qb.p.x + s * 4.6), z: Math.min(h.z, qb.p.z - 5.5), v: 3.6, face: Math.atan2(qb.p.x - o.p.p.x, qb.p.z - o.p.p.z) };
      else if (runner) t = { x: xc(fx + s * 4), z: lead(o, 9), v: Math.min(7.2, csp + 1.2) };
      else t = { x: o.p.p.x, z: o.p.p.z, v: 1 };
    } else if (r === 'DJ' || r === 'LJ') {
      let z = h.z, v = 4;
      if (runner) { const mine = Math.sign(fx || 1) === s || Math.abs(fx) < 4; z = mine ? fz + dirZ * 0.6 : fz - dirZ * 3.5; v = mine ? 7.8 : 6; if (dirZ > 0 && fz > goal - 9) z = Math.min(z, goal); }
      else if (air && Math.sign(B.land.x || 1) === s && Math.abs(B.land.z - los) < 22) { z = B.land.z; v = 6; }
      else if (play.pass && (play.liveT || 0) > 0.9) z = los + Math.min(4.5, ((play.liveT || 0) - 0.9) * 2.5);
      t = { x: s * W, z: zc(z), v };
    } else if (r === 'SJ' || r === 'FJ') {
      const dp = s < 0 ? dL : dR; let z = h.z, v = 7.2, back = true;
      if (runner) { z = lead(o, 9.5); back = dirZ > 0 && o.p.p.z > fz; }
      else if (air) { z = Math.sign(B.land.x || 1) === s ? Math.max(o.p.p.z, B.land.z + 4) : o.p.p.z; }
      else if (dp > -90) z = Math.max(h.z, dp + 5);
      t = { x: s * (hw + 0.35), z: zc(Math.min(z, endL - 0.4)), v, back };
    } else {      // BJ: deeper than everybody, toward the ball
      let x = xc(fx * 0.5), z = Math.max(h.z, Math.max(dL, dR) + 7), back = true;
      if (runner) { z = lead(o, 11); x = xc(fx * 0.6); back = dirZ > 0 && o.p.p.z > fz; }
      else if (air) { x = xc(B.land.x * 0.75); z = Math.max(o.p.p.z, B.land.z + 6); }
      t = { x, z: zc(Math.min(z, endL - 0.3)), v: 7.4, back };
    }
    if (B.state === 'loose') { const dx = o.p.p.x - bp.x, dz = o.p.p.z - bp.z, d = Math.hypot(dx, dz) || 1; if (d > 6 && (r !== 'DJ' && r !== 'LJ')) t = { x: xc(bp.x + dx / d * 6), z: zc(bp.z + dz / d * 6), v: 6.5 }; }
    o.tgt = t;
  }
}

// ---------------- the whistle: run to the spot, mark it, signal ----------------
function onDead(play) {
  const res = play.result || {}, hw = FIELD.halfW, goal = FIELD.goalZ, F = M.fieldNow, c = play.carrier, B = play.ball || {};
  const x = cl(c && c.p ? c.p.x : B.p ? B.p.x : play.ballX || 0, -hw + 0.3, hw - 0.3), z = res.spotZ != null ? res.spotZ : c && c.p ? c.p.z : play.losZ;
  const bx = B.p ? B.p.x : x, bz = B.p ? B.p.z : z, td = res.td || res.type === 'td' || res.type === 'deftd', inc = res.type === 'inc', to = res.turnover || res.type === 'fumbleLost';
  D = { t0: T, x, z, res, spotter: null, wing: null, done: false };
  if (td) roar(1, 5.5); else if (to) roar(0.85, 4); else if ((res.yards || 0) >= 20) roar(0.7, 3.5); else if (res.sack) roar(0.45, 2.5);
  const by = (list, px, pz) => list.slice().sort((a, b) => Math.hypot(a.p.p.x - px, a.p.p.z - pz) - Math.hypot(b.p.p.x - px, b.p.p.z - pz));
  const R = crew.find(o => o.role === 'R'), wing = crew.find(o => o.role === (x >= 0 ? 'DJ' : 'LJ')); D.wing = wing;
  D.spotter = by(crew.filter(o => o.role === 'U' || o.role === 'BJ' || o.role === 'SJ' || o.role === 'FJ'), x, z)[0];
  if (play.ret || play.kick || !play.players.length) D.spotter = null;
  const sig = (o, k, at, dur, x2) => { if (o) o.queue.push(Object.assign({ k, t0: T + at, dur }, x2 || {})); };
  if (td) { const ez = res.type === 'deftd' || (c && c.unit === 'D') ? 0 : goal, cand = by(crew.filter(o => o.role !== 'R' && o.role !== 'U'), x, ez);
    sig(cand[0], 'td', 0.2, 2.8); sig(cand[1], 'td', 0.45, 2.4); sig(R, 'td', 1.2, 2.2); }
  else if (res.safety) sig(R, 'safety', 0.7, 2.2);
  else if (inc) { sig(by(crew, bx, bz)[0], 'inc', 0.2, 1.9); }
  else if (to) { sig(by(crew, x, z)[0], 'point', 0.6, 1.7, { dir: res.turnover === 'int' || (c && c.unit === 'D') ? -1 : -1 }); }
  else {
    if (res.type === 'oob') sig(wing, 'stop', 0.25, 1.5);
    if (F && !F.goal && !play.ret && !play.kick && z >= F.fdZ - 0.02 && !res.sack) sig(wing, 'point', res.type === 'oob' ? 1.9 : 1.0, 1.8, { dir: 1 });
  }
}
function deadTargets(play) {
  const hw = FIELD.halfW, endL = FIELD.goalZ + 10 * YD, zc = z => cl(z, -9, endL - 0.4), xc = x => cl(x, -hw + 0.8, hw - 0.8), x = D.x, z = D.z, k = T - D.t0;
  for (const o of crew) {
    const r = o.role, s = SIDE[r], busy = o.act && (o.act.k === 'td' || o.act.k === 'inc' || o.act.k === 'safety'); let t;
    o.eyes.x = x; o.eyes.z = z;
    if (o.pen) continue;      // the referee is out front announcing a flag
    if (busy) t = { x: o.p.p.x, z: o.p.p.z, v: 0.5 };
    else if (o === D.wing) t = { x: s * (hw + 0.65), z: zc(z), v: k < 1.5 ? 5.5 : 2, face: -s * Math.PI / 2 };
    else if (o === D.spotter) { t = { x: xc(x), z: zc(z - 0.9), v: k < 2 ? 5 : 2, face: 0 }; if (!o.spotted && k > 1.4 && Math.hypot(o.p.p.x - t.x, o.p.p.z - t.z) < 0.8) { o.spotted = true; o.queue.push({ k: 'spot', t0: T, dur: 1.1 }); } }
    else if (r === 'DJ' || r === 'LJ') t = { x: s * (hw + 0.65), z: zc(z), v: 2.4, face: -s * Math.PI / 2 };
    else if (r === 'R') t = { x: xc(x - 4.5), z: zc(z - 7.5), v: 2.6 };
    else if (r === 'U') t = { x: xc(x + 3.5), z: zc(z - 4.5), v: 2.4 };
    else t = { x: xc(r === 'BJ' ? x * 0.5 : s * (hw - 2)), z: zc(z + (r === 'BJ' ? 11 : 8)), v: 2 };
    o.tgt = t;
  }
}

// ---------------- kicks: field goals and extra points are signalled under the posts ----------------
function kickWatch(play) {
  const B = play.ball; if (!B || !B.p || !play.kick || play.kick === 'punt' || (K && K.done)) return;
  if (!K) K = { t0: null, done: false };
  if (B.state === 'air' && K.t0 == null) K.t0 = T;
  if (K.t0 == null) return;
  const endL = FIELD.goalZ + 10 * YD;
  if (B.p.z >= endL - 0.3 || (T - K.t0 > 0.5 && B.p.y < 0.5)) { K.done = true; const good = !!play.kickGood; if (good) roar(0.8, 4);
    for (const o of crew) if (o.role === 'BJ' || o.role === 'FJ') o.queue.push({ k: good ? 'td' : 'inc', t0: T + 0.15, dur: 2.4 }); }
}

// ---------------- arms: signals, the flag throw, the stance, or the run ----------------
function armsFor(o, J) {
  const p = o.p, S = p.size || 1, { tu, rT, fT, chest, sh, pelvis, head } = J, sp = len2(p.vel), A = Math.min(1, sp / 8), a = o.act && T >= o.act.t0 ? o.act : null, t = a ? T - a.t0 : 0, out = [];
  const L = (b, f, u, r) => add3(add3(add3(b, mul3(fT, f)), mul3(tu, u)), mul3(rT, r)), dn = side => norm3(add3(add3(mul3(fT, -0.6), mul3(tu, -0.6)), mul3(rT, side * 0.4)));
  const ptArm = a && (a.k === 'point') ? (rT.z * (a.dir || 1) >= 0 ? 0 : 1) : -1;
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1; let tgt = null, hint = dn(side);
    if (a) { const k = a.k, osc = (w, ph = 0) => Math.sin(t * w + ph);
      if (k === 'td') { tgt = L(sh[i], 0.05, 0.6, side * 0.05); hint = mul3(rT, side); }
      else if (k === 'inc' || k === 'dec') { const e = 0.5 + 0.5 * osc(7.5); tgt = L(chest, 0.42 - 0.16 * e, 0.12, side * (-0.12 + 0.7 * e)); }
      else if (k === 'stop') { tgt = L(head, 0.06, 0.3 + 0.03 * osc(9), side * 0.25 * Math.cos(t * 7)); hint = mul3(rT, side); }
      else if (k === 'safety') { tgt = L(head, 0.03, 0.36, side * 0.03); hint = mul3(rT, side); }
      else if (k === 'point') { if (i === ptArm) { const d = norm3(V3(0, 0, a.dir || 1)); tgt = add3(add3(sh[i], mul3(d, 0.62)), mul3(tu, 0.05)); hint = norm3(add3(mul3(tu, -0.5), mul3(rT, side * 0.3))); } }
      else if (k === 'hold') tgt = i === 0 ? L(chest, 0.33, -0.12 + 0.035 * osc(6), 0.0) : L(chest, 0.31, -0.1 + 0.035 * osc(6), 0.075);
      else if (k === 'pi') tgt = L(sh[i], 0.24 + 0.24 * (0.5 + 0.5 * osc(5)), 0.03, side * 0.02);
      else if (k === 'fs') { const ph = t * 10 + (i ? Math.PI : 0); tgt = L(chest, 0.33 + 0.07 * Math.cos(ph), -0.05 + 0.07 * Math.sin(ph), side * 0.06); }
      else if (k === 'ofs') { tgt = L(pelvis, -0.02, 0.1, side * 0.2); hint = norm3(add3(mul3(rT, side), mul3(fT, -0.3))); }
      else if (k === 'pf') tgt = i === 0 ? L(head, 0.1, 0.24 + 0.08 * Math.max(0, osc(9)), 0.005) : L(head, 0.1, 0.17, -0.01);
      else if (k === 'fm') { if (i === 0) tgt = L(head, 0.22, -0.03 - 0.16 * (0.5 + 0.5 * osc(5)), 0.0); }
      else if (k === 'dog') tgt = i === 0 ? L(chest, 0.2, -0.06, -0.12) : L(chest, 0.23, -0.1, 0.12);
      else if (k === 'ic') { if (i === 0) tgt = L(sh[0], 0.56, 0.0, 0.0); }
      else if (k === 'ibb') tgt = L(sh[i], 0.3 + 0.16 * (0.5 + 0.5 * osc(5)), -0.36, side * 0.04);
      else if (k === 'grd') { const e = osc(6); tgt = L(chest, 0.36, 0.06 + 0.24 * e, side * 0.1 - 0.28 * e); }
      else if (k === 'spot') { if (i === 0) tgt = V3(pelvis.x + J.f3.x * 0.5, 0.1, pelvis.z + J.f3.z * 0.5); else tgt = add3(J.legs[1].knee, mul3(tu, 0.1)); }
      else if (k === 'throw') { if (i === 0) { const u = sm((t - 0.1) / 0.24), cock = L(sh[0], -0.16, 0.36, 0.06), thru = L(chest, 0.6, 0.18, -0.04); tgt = t < 0.42 ? add3(mul3(cock, 1 - u), mul3(thru, u)) : null; hint = norm3(add3(mul3(rT, 0.7), mul3(tu, -0.3))); } }
    }
    if (!tgt && o.hold && o.role === 'chain') { const hp = o.hold; tgt = V3(hp.x, i === 0 ? 1.22 : 0.98, hp.z); hint = norm3(add3(mul3(tu, -0.7), mul3(rT, side * 0.6))); }
    if (!tgt && o.knees && p.crouch > 0.2) { const Lg = J.legs[i]; tgt = add3(add3(Lg.knee, mul3(tu, 0.1)), mul3(J.fH, 0.07)); hint = norm3(add3(mul3(rT, side), mul3(fT, -0.2))); }
    if (!tgt) { const s = -side * Math.cos(2 * Math.PI * p.cycle) * (p.moving ? 1 : 0), fw = s > 0 ? 0.26 * s : 0.24 * s, up = s > 0 ? 0.2 * s : 0;
      tgt = L(sh[i], (0.08 + fw) * (0.35 + 0.65 * A), -0.4 + up * (0.4 + 0.6 * A), side * (0.03 - 0.05 * Math.max(0, s))); }
    const k = ik2(sh[i], tgt, BODY.uarm * S, BODY.farm * S, hint); k.mid.y = Math.max(k.mid.y, 0.06); k.end.y = Math.max(k.end.y, 0.05);
    out.push({ sh: sh[i], elbow: k.mid, hand: k.end });
  }
  J.arms = out;
}

// ---------------- every frame ----------------
// ---------------- the crowd: how loud it is, from the play (CROWDU: the stands bob, the team areas jump) ----------------
const HY = { ex: 0, hold: 0, until: 0 };
function hype(play, dt) {
  const U = M.CROWDU.value; U.x += dt; let tgt = 0;
  if (play && !R3D.noDirt && play.players) {
    const B = play.ball || {}, c = play.carrier, los = play.losZ;
    if (play.phase === 'live' && c && c.p && B.state === 'held' && c !== play.qb) { const gain = (c.unit === 'O' ? 1 : -1) * (c.p.z - los); if (gain > 10) tgt = Math.min(0.85, 0.3 + (gain - 10) / 30); }
    else if (play.phase === 'live' && B.state === 'air' && B.land && B.land.z - los > 20) tgt = 0.3;
  }
  if (T < HY.until) tgt = Math.max(tgt, HY.hold);
  HY.ex += (tgt - HY.ex) * Math.min(1, dt * (tgt > HY.ex ? 3 : 0.5)); U.y = HY.ex < 0.012 ? 0 : HY.ex;
}
const roar = (lvl, s) => { if (lvl > HY.hold || T > HY.until) { HY.hold = lvl; HY.until = T + s; } };
function crewStep(play, dt, opts) {
  if (!ready || !crew.length) return;
  const g = G0(); if (g && g.paused) dt = 0;
  T += dt; hype(play, dt);
  const off = !play || R3D.noDirt || !play.players || (play.players.length === 0 && !play.ball);      // replays, the menu flyover: no crew
  // (a replay freezes the crew where they are; they carry on from there when it ends)
  if (off) { for (const o of crew.concat(chainMen)) vis(o, false); if (chain) chain.g.visible = false; return; }
  if (play !== lastPlay) newPlay(play);
  const cam = M.camera(); pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); frus.setFromProjectionMatrix(pm);
  // what everyone is doing this frame
  if (play.kick) kickWatch(play);
  if (play.phase === 'dead' && play.players.length) { if (!D) onDead(play); deadTargets(play); }
  else if (play.phase === 'live' && play.players.length) liveTargets(play);
  else for (const o of crew) { const h = o.home; o.tgt = { x: h.x, z: h.z, v: 2.6, face: h.face }; const B = play.ball; if (B && B.p) { o.eyes.x = B.p.x; o.eyes.z = B.p.z; } }
  penStep();
  for (const o of crew) {
    // the arms' queue: the next signal starts when its time comes
    if (o.act && T > o.act.t0 + o.act.dur) o.act = null;
    if (!o.act && o.queue.length && T >= o.queue[0].t0) o.act = o.queue.shift();
    const a = o.act && T >= o.act.t0 ? o.act : null;
    o.knees = play.phase === 'pre' && !!(o.home && o.home.crouch) && !play.ret && !play.kick;
    o.p.crouchT = a && a.k === 'spot' ? 0.72 : o.knees ? 0.34 : 0.06;
    if (a && a.cam) { o.tgt = Object.assign({}, o.tgt, { face: Math.atan2(cam.position.x - o.p.p.x, cam.position.z - o.p.p.z) }); }
    if (a && a.k === 'throw' && a.at) o.tgt = Object.assign({}, o.tgt, { face: Math.atan2(a.at.x - o.p.p.x, a.at.z - o.p.p.z), v: Math.min(o.tgt ? o.tgt.v : 2, 2.5) });
    if (a && (a.k === 'td' || a.k === 'inc' || a.k === 'point' || a.k === 'stop' || a.k === 'safety' || a.cam)) { o.tgt = Object.assign({}, o.tgt, { v: a.cam && o.pen && !o.pen.there ? o.tgt.v : 0.3 }); }
    move(o, play, dt);
  }
  stepChain(play, dt);
  for (const o of crew.concat(chainMen)) {
    if (o.role === 'chain' && !o.vis && !(chain && chain.g.visible)) continue;
    sph.center.set(o.p.p.x, 1, o.p.p.z); const on = frus.intersectsSphere(sph) && (o.role !== 'chain' || (chain && chain.g.visible && (o.i < 12 ? chain.rear.visible : true)));
    vis(o, on); if (!on) continue;
    const J = PX.poseBody(o.p, o.eyes); armsFor(o, J); o.J = J; M.updateSkin(o.rig, J); M.blobBody(o.p, J);
    if (o.rig.tuck) o.rig.tuck.visible = !o.flagOut && cam.position.distanceToSquared(sph.center) < 1200;
  }
}
function newPlay(play) {
  lastPlay = play; D = null; K = null; const S = spotsFor(play), m = !play.players.length ? 'ko' : play.kick ? 'kick' : play.ret ? 'ret' : 'scrim';
  for (const o of crew) { const s = S[o.role]; o.home = s; o.spotted = false; o.tgt = { x: s.x, z: s.z, v: 2.6, face: s.face };
    if (!Number.isFinite(o.p.p.x) || !Number.isFinite(o.p.p.z) || !Number.isFinite(o.p.vel.x)) { o.pen = null; place(o, s.x, s.z, s.face); }      // never let a bad frame lose a man for the rest of the game
    if (o.pen) continue;      // the referee finishes announcing the last play's penalty, then walks back
    o.act = null; o.queue.length = 0;
    const far = Math.hypot(o.p.p.x - s.x, o.p.p.z - s.z) > 7 || m !== mode || !o.vis; if (far) place(o, s.x, s.z, s.face); }
  mode = m;
  // a penalty announced for the play before (pre-snap dead-ball fouls come back here)
  for (const q of pend.splice(0)) signal(q.kind, q.o);
}

// ---------------- flags: who saw it throws it ----------------
function crewFlag(f) {
  if (!f) { for (const o of crew) o.flagOut = false; return null; }
  if (!ready || !crew.length || !lastPlay) return null;
  const los = lastPlay.losZ, nearLine = Math.abs(f.z - los) < 3.5;
  let best = null, bs = 1e9;
  // a hidden man (off this shot, crew off) never throws one
  for (const o of crew) { if (o.flagOut || !o.vis) continue; const d = Math.hypot(o.p.p.x - f.x, o.p.p.z - f.z), bias = nearLine ? (o.role === 'DJ' || o.role === 'LJ' || o.role === 'U' ? -4 : o.role === 'R' ? -1 : 2) : (o.role === 'SJ' || o.role === 'FJ' || o.role === 'BJ' ? -3 : 0);
    const s = d + bias; if (s < bs) { bs = s; best = o; } }
  if (!best) return null;
  best.flagOut = true; best.act = { k: 'throw', t0: T, dur: 0.62, at: { x: f.x, z: f.z } };
  const p = best.p, J = best.J, hx = J ? J.sh[0].x : p.p.x, hz = J ? J.sh[0].z : p.p.z, dx = f.x - hx, dz = f.z - hz, dl = Math.hypot(dx, dz) || 1;
  return { x: hx + dx / dl * 0.35, y: 2.05 * (p.size || 1), z: hz + dz / dl * 0.35, delay: 0.24 };
}

// ---------------- the referee announces the penalty ----------------
// He comes out toward the camera from the spot, faces it, gives the foul signal, then points at the side that fouled
// (or waves it off when it is declined).
function signal(kind, o) {
  o = o || {}; if (!ready || !crew.length) return;
  if (kind !== 'pen') { const R = crew.find(q => q.role === 'R'); if (R) R.queue.push({ k: kind, t0: T, dur: o.dur || 2 }); return; }
  const R = crew.find(q => q.role === 'R'); if (!R) return;
  const sig = SIG[o.code] || 'pf', st = o.status || 'accepted';
  R.pen = { t0: T, there: false, seq: st === 'declined' ? [[sig, 1.8], ['dec', 1.4]] : st === 'offsetting' ? [[sig, 1.6], ['dec', 1.6]] : [[sig, 2.3], ['point', 1.3, o.off ? -1 : 1]] };
  R.act = null; R.queue.length = 0;
}
function penStep() {
  const R = crew.find(q => q.role === 'R'); if (!R || !R.pen) return;
  const P = R.pen, cam = M.camera(), hw = FIELD.halfW, endL = FIELD.goalZ + 10 * YD, sx = D ? D.x : lastPlay ? lastPlay.ballX || 0 : 0, sz = D ? D.z : lastPlay ? lastPlay.losZ : 0;
  // where the camera sees him: the grass under a point low and right of the middle of the frame, not too far from the spot
  if (!P.at || !P.there) { const v = new THREE.Vector3(cam.aspect < 1 ? 0.1 : 0.28, -0.32, 0.5).unproject(cam).sub(cam.position); let tx, tz;
    if (v.y < -1e-3) { const k = -cam.position.y / v.y; tx = cam.position.x + v.x * k; tz = cam.position.z + v.z * k; }
    if (tx == null || Math.hypot(tx - sx, tz - sz) > 16) { let dx = cam.position.x - sx, dz = cam.position.z - sz; const dl = Math.hypot(dx, dz) || 1; tx = sx + dx / dl * 5; tz = sz + dz / dl * 5; }
    P.at = { x: cl(tx, -hw + 1, hw - 1), z: cl(tz, -8, endL - 1) }; }
  const tx = P.at.x, tz = P.at.z;
  if (!R.vis && !P.there && Math.hypot(R.p.p.x - tx, R.p.p.z - tz) > 3) { const fx = tx + (tx - cam.position.x > 0 ? 1.5 : -1.5); place(R, fx, tz - 1.5, Math.atan2(cam.position.x - fx, cam.position.z - tz)); }     // off screen: he is simply there
  R.tgt ={ x: tx, z: tz, v: 4.2, face: Math.atan2(cam.position.x - R.p.p.x, cam.position.z - R.p.p.z) }; R.eyes.x = cam.position.x; R.eyes.z = cam.position.z;
  if (!P.there && (Math.hypot(R.p.p.x - tx, R.p.p.z - tz) < 1.2 || T - P.t0 > 1.4)) { P.there = true; let t0 = T + 0.15;
    for (const [k, dur, dir] of P.seq) { R.queue.push({ k, t0, dur, dir, cam: true }); t0 += dur; } P.end = t0; }
  if (P.there && T > P.end) R.pen = null;
}

// a penalty called while no play is on the field yet is held for the next one
function signalApi(kind, o) { if (!lastPlay) { pend.push({ kind, o }); return; } signal(kind, o); }
Object.assign(M, { crewPrepare, crewClear, crewStep, crewFlag });
Object.assign(R3D, { signal: signalApi, cheer: (lvl, s) => roar(lvl, s || 4),crew: () => crew.map(o => ({ role: o.role, x: +o.p.p.x.toFixed(2), z: +o.p.p.z.toFixed(2), vis: o.vis, act: o.act ? o.act.k : null, pen: !!o.pen, q: o.queue.length, flag: o.flagOut })) });
})();
