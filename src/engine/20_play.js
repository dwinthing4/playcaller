// ============================================================
//  PLAY SIMULATION: 22 physical players, blocking, coverage, pursuit, tackling, passing.
//  The offense always attacks +z. Line of scrimmage = losZ (meters from the offense's own goal line).
// ============================================================
(() => {
const { G, DT, FIELD, latM, v2, len2, cl, lp, smooth, sstep, V3, add3, sub3, mul3, dot3, norm3, wrapAng, physFrom, Player, slewHeading, locomote, startFall, balance, gait, hitBody, bodyDynamics, bodyOverlap, quickCaps, poseBody, poseArms } = PHYS._;
const OLS = { LT: 1, LG: 1, C: 1, RG: 1, RT: 1 };
const HOLD_K = 0.82;     // carry security scale (stripCheck): sets the fumble rate
// The levels: what the CPU side playing against you gets (CPU vs CPU and your own teammates always play at BASE, the old Pro).
//   ai / user: rating points for the CPU's / your players (speed and acceleration get half: they play smarter and surer, not superhuman)
//   react: seconds added to the CPU's reaction and recognition (negative = quicker)   tk: tackle security (wrap quality x (1 + tk))
//   iq: football smarts of the CPU side (angles and leverage, not biting on a jab, reading the QB's eyes, a CPU QB's reads and pocket feel)
//   learn: how fast they learn what you keep doing (the in-game film, the QB scouting, the coordinator's adjustments)
// Rookie is the old Pro; each level up is a clear step (Legend: a skilled player has to earn every yard). The assists you get are PHYS.assist.
const BASE = { ai: 0, user: 0, react: 0, tk: 0, iq: 0.85, learn: 1 };
const DIFF = {
  rookie: BASE,
  pro: { ai: 4, user: 0, react: -0.035, tk: 0.05, iq: 1.0, learn: 1.3 },
  allpro: { ai: 8, user: -1, react: -0.065, tk: 0.09, iq: 1.15, learn: 1.6 },
  legend: { ai: 12, user: -3, react: -0.09, tk: 0.13, iq: 1.3, learn: 2.0 },
};
// what the game does for you at each level: the green aim ring (a receiver can get there), OVR on the receiver tags, how much tighter your
// own throws land than the CPU's (throwK x the passer's scatter), how readily the man in front bites on your juke, how close your defender
// has to be before he takes the tackle on his own (m), and how much quicker you fight off a block by working the stick
const ASSIST = {
  rookie: { aimHint: true, tags: true, throwK: 0.75, jukeK: 1, autoTk: 1.7, shedK: 0.75 },
  pro: { aimHint: true, tags: true, throwK: 0.83, jukeK: 0.9, autoTk: 1.55, shedK: 0.82 },
  allpro: { aimHint: false, tags: true, throwK: 0.9, jukeK: 0.8, autoTk: 1.4, shedK: 0.9 },
  legend: { aimHint: false, tags: false, throwK: 1, jukeK: 0.7, autoTk: 1.25, shedK: 0.97 },
};
const assistFor = lvl => ASSIST[lvl] || ASSIST.pro;

const R_TB = k => k === 'punt' ? 'Into the end zone: touchback' : 'He takes a knee: touchback';
class Play {
  // o: { losZ, ballX, down, togo, op, dp, off:{tid,list:[{slot,pos,rp,dx,dy}],bonus,style}, def:{tid,list,bonus,style}, userSide:'O'|'D'|null, userSlot, diff, seed, weather, fatigue, lateTrail }
  constructor(o) {
    this.o = o; this.rand = seededRng(o.seed >>> 0 || 1); this.t = 0; this.phase = 'pre'; this.liveT = 0; this.deadT = 0; this.result = null;
    this.fx = []; this.events = []; this.poses = {}; this.near = {}; this.stats = {}; this.perf = {}; this.bigHit = 0; this.broken = 0;
    this.losZ = o.losZ; this.ballX = cl(o.ballX || 0, -FIELD.hashX, FIELD.hashX); this.op = o.op; this.dp = o.dp; this.offUnit = 'O';
    this.pass = o.op.type === 'pass'; this.kind = this.pass ? 'pass' : 'run'; this.air = false; this.thrown = false; this.handed = false;
    this.userSide = o.userSide || null; this.lvl = DIFF[o.diff] ? o.diff : 'pro'; this.diff = this.userSide ? DIFF[this.lvl] : BASE; this.as = this.userSide ? assistFor(this.lvl) : ASSIST.rookie;
    this.iq = this.userSide === 'O' ? this.diff.iq : BASE.iq; this.oiq = this.userSide === 'D' ? this.diff.iq : BASE.iq; this.cx = this.userSide === 'O' ? Math.max(0, this.iq - BASE.iq) : 0;      // iq: the defense's smarts, oiq: the offense's (the CPU side against you plays at your level)
    this.input = { x: 0, z: 0 }; this.userTouched = false; this.contactZ = null; this.fpZ = null;
    const wx = o.wx || null, wtr = o.weather || (wx && wx.weather) || 'clear';
    this.env = (wtr === 'rain' || wtr === 'snow') ? { mu: wtr === 'snow' ? 0.96 : 1.0, wet: true, snow: wtr === 'snow' } : { mu: 1.2, wet: false };     // slick footing (and slips on hard cuts, see locomote)
    if (this.env.wet && !this.env.snow && wx && wx.surf === 'grass') this.env.mu *= 0.97;      // wet grass is a touch slicker than wet turf
    this.env.wind = wx && wx.wind && Math.hypot(wx.wind.x, wx.wind.z) > 0.3 ? { x: wx.wind.x, z: wx.wind.z } : null; this.env.cold = wx && wx.temp != null ? cl((45 - wx.temp) / 40, 0, 1) : 0;
    this.flagEv = [];                                          // things the officials might flag (holds, grabs, contact downfield, late hits): the match decides
    this.setup(); if (o.ret) this.setupReturn(o.ret);
  }
  r() { return this.rand(); }
  gauss() { let u = 0, v = 0; while (!u) u = this.r(); while (!v) v = this.r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  emit(text, kind = 'info', at) { this.events.push({ t: this.t, text, kind }); }
  st(p) { if (!p || p.pid == null) return {}; return this.stats[p.pid] || (this.stats[p.pid] = {}); }
  add(p, k, v = 1) { if (!p || p.pid == null) return; const s = this.st(p); s[k] = (s[k] || 0) + v; }
  note(p, good, text) { if (!p || p.pid == null) return; const f = this.perf[p.pid] || (this.perf[p.pid] = { good: 0, bad: 0, notes: [] }); if (good) f.good++; else f.bad++; if (text && f.notes.length < 4) f.notes.push(text); }

  // ---------------- setup ----------------
  setup() {
    const o = this.o, op = this.op, dp = this.dp, los = this.losZ, bx = this.ballX, flip = op.flip ? -1 : 1;
    const fat = o.fatigue || {};
    const mk = (e, unit, bonus, dB) => {
      // the level's rating points: speed and acceleration get three quarters of them (the CPU plays smarter and surer at the top levels, not superhuman)
      const ra = e.rp.a || {}, rp = dB ? Object.assign({}, e.rp, { a: Object.assign({}, ra, { spd: (ra.spd ?? 50) - dB * 0.25, acc: (ra.acc ?? 50) - dB * 0.25 }) }) : e.rp, en = cl(fat[e.rp.id] ?? 1, 0, 1);
      const pr = physFrom(rp, bonus, en);
      pr.vmax *= 1 - 0.07 * (1 - en);                         // tired legs: a step slower at the top end too (and he reacts later, see the defense below)
      const dyM = (unit === 'O' ? flip : 1) * latM(e.dy);
      const x = cl(bx - dyM, -FIELD.halfW + 0.8, FIELD.halfW - 0.8), z = los + e.dx * YD * (unit === 'O' ? 1 : 1);
      const pl = new Player(Object.assign(pr, { id: unit + e.slot, pid: e.rp.id, rp: e.rp, unit, slot: e.slot, posName: e.rp.pos || e.pos, label: e.slot, num: e.rp.num, name: e.rp.ln, x, z: unit === 'O' ? Math.min(z, los - 0.7) : Math.max(z, los + 0.75), heading: unit === 'O' ? 0 : Math.PI }));
      pl.tired = 1 - en; return pl;
    };
    const oDB = this.userSide === 'O' ? this.diff.user : this.userSide === 'D' ? this.diff.ai : 0, dDB = this.userSide === 'D' ? this.diff.user : this.userSide === 'O' ? this.diff.ai : 0;
    const offB = (o.off.bonus || 0) + oDB, defB = (o.def.bonus || 0) + dDB;
    this.O = o.off.list.map(e => mk(e, 'O', offB, oDB)); this.D = o.def.list.map(e => mk(e, 'D', defB, dDB));
    this.players = this.O.concat(this.D);
    const bySlot = s => this.O.find(p => p.slot === s);
    this.qb = bySlot('QB') || this.O.find(p => p.posName === 'QB') || this.O[5];
    const R = op.routes || {};
    // ---- offense roles ----
    for (const p of this.O) {
      if (OLS[p.slot]) { p.role = 'block'; p.ol = true; p.stance = true; p.stance3 = true; p.crouch = p.crouchT = 0.55; continue; }
      if (p === this.qb) { p.role = 'qb'; continue; }
      if (op.type === 'run' && op.carrier === p.slot) { p.role = 'rb'; continue; }
      const rt = R[p.slot];
      if (op.type === 'pass' && rt && rt !== 'block' && ROUTES[rt]) { p.role = 'route'; p.routeName = rt; }
      else if (op.paths && op.paths[p.slot] && op.type === 'pass') { p.role = 'route'; p.routeName = 'custom'; }
      else p.role = (op.type === 'pass' && (p.slot === 'RB' || p.slot === 'FB' || p.posName === 'TE')) ? 'pp' : 'block';
      if (p.posName === 'TE' && Math.abs(p.p.x - bx) < 8) { p.stance = true; p.crouch = p.crouchT = 0.45; }
    }
    if (op.type === 'run' && op.carrier === 'QB') { this.qb.role = 'qb'; this.qbRun = true; }
    for (const p of this.O) if (!p.stance) { p.stance = true; if (p !== this.qb) p.crouch = p.crouchT = 0.25; }     // everyone else in a two-point stance
    this.receivers = this.O.filter(p => p.role === 'route');
    for (const r of this.receivers) this.buildRoute(r);
    this.carrier = this.qb; this.ball = { state: 'snap', p: V3(bx, 0.3, los), v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0), t: 0 };
    // ---- run design: playside and the hole ----
    let side = op.rside === 'L' ? -1 : op.rside === 'R' ? 1 : (op.sideFixed || (this.r() < 0.5 ? -1 : 1)); side *= flip;      // + = offense's right
    const cp = op.paths && op.carrier && op.paths[op.carrier];
    if (cp && cp.length) { const last = cp.find(q => q[0] >= -0.5) || cp[cp.length - 1]; side = (last[1] < 0 ? -1 : 1) * flip; }
    this.side = side; this.sideX = -side;                                  // playside as a world-x sign
    const gy = GAPS[op.gap || (op.dir === 'outside' ? 'D' : 'B')] || 3.3;
    this.gapX = cl(bx - side * gy * YD, -FIELD.halfW + 2, FIELD.halfW - 2); this.holeX = this.gapX;
    const blocks = resolveBlocks(op, side);
    for (const p of this.O) {
      if (p.ol) p.asg = blocks[p.slot] || { t: 'pass', d: 0 };
      else if (p.role === 'block') {
        if (op.type === 'run') { if (p.slot === 'FB' || p.slot === 'RB') p.asg = { t: 'lead', d: side }; else if (p.posName === 'WR') p.asg = { t: 'stalk', d: 0 }; else { const ps = (bx - p.p.x) * side > 0; p.asg = ps ? { t: op.scheme === 'power' || op.scheme === 'counter' ? 'down' : 'reach', d: op.scheme === 'power' || op.scheme === 'counter' ? -side : side } : { t: 'drive', d: 0 }; } }
        else p.asg = { t: p.posName === 'WR' ? 'stalk' : 'pass', d: 0 };
      } else if (p.role === 'pp') p.asg = { t: 'pass', d: 0 };
      if (p.asg) p.asgX = -(p.asg.d || 0);                                   // lateral drive direction in world x
    }
    if (op.motion) { const m = this.O.find(p => p.slot === op.motion.slot); if (m) { const inward = m.p.x > bx ? -1 : 1; this.motion = { p: m, type: op.motion.type, then: op.motion.then || 'route', tx: op.motion.type === 'across' ? cl(bx + (bx - m.p.x) * 0.85, -FIELD.halfW + 3, FIELD.halfW - 3) : op.motion.type === 'jet' ? bx + inward * -1.2 : m.p.x + inward * 4 }; } }
    // ---- defense: rush, coverage ----
    const blitz = new Set(dp.blitz || []);
    for (const d of this.D) {
      d.seenV = v2(); d.dl = d.posName === 'DE' || d.posName === 'DT' || /^D[ET]\d/.test(d.slot);
      d.edge = d.posName === 'DE' || (d.posName === 'LB' && Math.abs(d.p.x - bx) > 4);
      if (d.dl || blitz.has(d.slot)) { d.job = 'rush'; d.rushMove = this.pickRushMove(d); }
      if (d.dl) { d.stance = true; d.stance3 = d.posName !== 'LB'; d.crouch = d.crouchT = 0.6; }
      else { d.stance = true; d.crouch = d.crouchT = d.posName === 'LB' ? 0.42 : 0.3; }     // linebackers and DBs: athletic two-point stance
      const awr = d.A.awr; d.recog = d.dl ? 0.05 : d.posName === 'LB' ? cl(0.5 - awr / 300, 0.16, 0.45) : cl(0.75 - awr / 260, 0.3, 0.7);
      d.recog += this.diff.react * (this.userSide === 'O' ? 1 : this.userSide === 'D' ? -1 : 0);
      d.react = cl(0.3 - awr / 520 + (this.userSide === 'O' ? this.diff.react : 0), 0.08, 0.36);
      if (d.tired) { d.recog += 0.08 * d.tired; d.react += 0.07 * d.tired; }       // a tired man reads it and gets going a beat later
      if (dp.surprise) { d.recog += 0.4; d.react += 0.06; }                // a fake: they lined up for a kick
    }
    this.assignCoverage(); this.applyFilm(); this.applyScout(); this.planStunt();
    this.applyCalls();      // your calls at the line: spy, double, gap blitz, show blitz (see "calls at the line" below)
    // receivers and corners line up in a staggered stance: the inside foot back
    for (const p of this.players) { if (p.posName !== 'WR' && p.posName !== 'CB') continue; const back = p.unit === 'O' ? -1 : 1, inX = Math.sign(this.ballX - p.p.x) || 1, r = p.right();
      const f = p.feet.slice().sort((a, b) => ((b.x - p.p.x) * inX) - ((a.x - p.p.x) * inX))[0]; if (f) f.z += back * 0.32; }
    // ---- pass protection lanes ----
    if (op.type === 'pass') {
      const bl = this.O.filter(p => p.asg && p.asg.t === 'pass').sort((a, b) => a.p.x - b.p.x), rs = this.D.filter(d => d.job === 'rush').sort((a, b) => a.p.x - b.p.x), used = new Set();
      for (const b of bl.filter(x => x.ol)) { let best = null, bd = 99; for (const d of rs) { if (used.has(d)) continue; const dd = Math.abs(d.p.x - b.p.x) + (d.p.z - b.p.z) * 0.2; if (dd < bd) { bd = dd; best = d; } } if (best && bd < 5) { b.passT = best; used.add(best); } }
      for (const b of bl.filter(x => !x.ol)) { let best = null, bd = 99; for (const d of rs) { if (used.has(d)) continue; const dd = Math.abs(d.p.x - b.p.x); if (dd < bd) { bd = dd; best = d; } } if (best) { b.passT = best; used.add(best); } }
    }
    // ---- user control ----
    this.userD = null;
    if (this.userSide === 'D') this.userD = this.D.find(d => d.slot === o.userSlot) || this.D.find(d => d.posName === 'LB') || this.D[4];
    this.updatePoses();
  }
  // a twist up front (some snaps, more for a pressure team): on one side the end crashes inside first and the tackle sits a beat, then loops
  // around behind him. A line that passes them off (passPro re-picks the free man) is fine; one that chases its first man gives up the loop.
  planStunt() {
    if (this.ret || this.dp.form === 'Goal Line D' || this.dp.surprise) return;
    const st = this.o.def.style, p = st === 'Blitz Heavy' ? 0.26 : st === 'Cover 2' ? 0.2 : 0.15; if (this.r() >= p) return;
    const sd = this.r() < 0.5 ? -1 : 1, bx = this.ballX, dl = this.D.filter(d => d.dl && d.job === 'rush' && d.gapAim == null && !d.contain && (d.p.x - bx) * sd > 0.3).sort((a, b) => (b.p.x - a.p.x) * sd);
    if (dl.length < 2) return; const end = dl[0], tk = dl[1]; if (Math.abs(end.p.x - tk.p.x) > 6) return;
    end.stunt = { k: 'pen', x: tk.p.x, until: 0.75 }; tk.stunt = { k: 'loop', x: end.p.x + sd * 0.8, wait: 0.32, until: 1.25 }; end.rushMove = 'bull'; tk.rushMove = 'speed';
  }
  pickRushMove(d) {
    const A = d.A, sp = A.prs * 0.6 + A.spd * 0.4, pw = A.pow * 0.6 + A.str * 0.4, fi = A.prs * 0.5 + A.agi * 0.5;
    const opts = [['speed', sp * (d.posName === 'DE' || d.posName === 'LB' ? 1.1 : 0.7)], ['bull', pw * (d.posName === 'DT' ? 1.1 : 0.9)], ['swim', fi * 0.9], ['spin', fi * 0.8]];
    let tot = 0; for (const q of opts) { q[1] = Math.pow(Math.max(1, q[1] - 40), 2); tot += q[1]; }
    let r = this.r() * tot; for (const q of opts) { r -= q[1]; if (r <= 0) return q[0]; } return 'bull';
  }
  assignCoverage() {
    const dp = this.dp, los = this.losZ, bx = this.ballX, cov = dp.cov || 'c3', cand = this.D.filter(d => d.job !== 'rush');
    const press = (this.o.def.style === 'Man Press' || dp.press || / Press$/.test(dp.name || ''));     // a press team, or a press call (Cover 1 Press, Dime Press, 2-Man Press)
    const recs = this.receivers.slice().sort((a, b) => Math.abs(b.p.x - bx) - Math.abs(a.p.x - bx));
    const toZ = (depth, y) => ({ x: -latM(y - MID_YD), z: los + depth * YD, deep: depth >= 13 });
    if (MAN_COVERAGES[cov]) {
      let pool = cand.slice();
      if (cov === 'c1') { const s = pool.filter(d => d.posName === 'S').sort((a, b) => b.p.z - a.p.z)[0] || pool[pool.length - 1]; if (s) { s.job = 'deep'; pool = pool.filter(x => x !== s); } }
      if (cov === 'c2m') { const ss = pool.filter(d => d.posName === 'S').slice(0, 2); ss.forEach((s, i) => { s.job = 'zone'; s.zone = toZ(16, i ? 40 : 13); }); pool = pool.filter(x => !ss.includes(x)); }
      const order = ['CB', 'S', 'LB'];
      for (const r of recs) {
        let best = null, bv = 1e9;
        for (const d of pool) { const pr = order.indexOf(d.posName); const wide = Math.abs(r.p.x - bx) > 11 * FIELD.wk; const v = (wide ? Math.max(0, pr) * 20 : (d.posName === 'CB' ? 15 : 0)) + Math.abs(d.p.x - r.p.x) * 0.6; if (v < bv) { bv = v; best = d; } }
        // out of cover men (a 6-man pressure): the closest non-lineman blitzer peels off and takes him; failing that, the free safety comes down
        if (!best) { const peel = this.D.filter(x => x.job === 'rush' && !x.dl && !x.cover).sort((a, b) => Math.abs(a.p.x - r.p.x) - Math.abs(b.p.x - r.p.x))[0] || this.D.find(x => x.job === 'deep');
          if (!peel) break; best = peel; best.rushMove = null; }
        best.job = 'man'; best.cover = r; pool = pool.filter(x => x !== best);
        best.p.x = r.p.x + (r.p.x > bx ? -0.7 : 0.7);
        if (best.posName === 'CB' || Math.abs(r.p.x - bx) > 9 * FIELD.wk) best.p.z = los + (press ? 1.3 : 4.2);
        if (press && best.posName === 'CB') { r.pressBy = best; best.press = true; }     // he will jam him at the line (lineFight)
        this.resetFeet(best);
      }
      for (const d of pool) { d.job = cov === 'c0' ? 'rush' : 'spy'; if (d.job === 'rush') d.rushMove = 'speed'; }
    } else {
      const Z = COV_ZONES[cov] || COV_ZONES.c3; let pool = cand.slice();
      for (const z of Z) { if (!pool.length) break; const zz = toZ(z[0], z[1]); let c = pool.filter(d => d.posName === z[2]); if (!c.length) c = pool;
        c.sort((a, b) => Math.hypot(a.p.x - zz.x, a.p.z - zz.z) - Math.hypot(b.p.x - zz.x, b.p.z - zz.z)); const d = c[0]; d.job = 'zone'; d.zone = zz; pool = pool.filter(x => x !== d); }
      for (const d of pool) d.job = 'spy';
      // corners line up over the widest receivers even in zone
      for (const d of this.D.filter(x => x.posName === 'CB')) { const r = recs.filter(q => Math.sign(q.p.x - bx) === Math.sign(d.p.x - bx))[0]; if (r && Math.abs(r.p.x - bx) > 9 * FIELD.wk) { d.p.x = r.p.x + (r.p.x > bx ? -1 : 1); this.resetFeet(d); } }
    }
  }
  // the defense has seen this play before (it ran it on them earlier): it reads it faster and keys on what hurt it, the side the run went or the receiver the ball went to
  applyFilm() {
    const F = this.dp && this.dp.film, k = F ? cl((F.k || 0) * (this.diff.learn || 1), 0, 0.9) : 0; this.filmK = k; if (!k) return;     // (learn: the top levels pick it up quicker)
    for (const d of this.D) { d.recog = Math.max(0.03, d.recog - 0.22 * k); d.react = Math.max(0.06, d.react - 0.06 * k); }
    if (F.type === 'run') { for (const d of this.D) if (!d.dl && (d.posName === 'LB' || d.posName === 'S') && d.job !== 'man' && d.job !== 'deep') { d.p.x = cl(d.p.x + this.sideX * 1.4 * k, -FIELD.halfW + 1, FIELD.halfW - 1); this.resetFeet(d); } return; }
    const r = F.tgt && this.receivers.find(x => x.slot === F.tgt); if (!r) return;
    const man = this.D.find(d => d.cover === r); if (man) { man.jump = k; return; }
    const key = r.route && r.route[Math.min(1, r.route.length - 1)]; if (!key) return;
    const z = this.D.filter(d => d.zone && !d.zone.deep).sort((a, b) => Math.hypot(a.zone.x - key.x, a.zone.z - key.z) - Math.hypot(b.zone.x - key.x, b.zone.z - key.z))[0];
    if (z) { z.zone = { x: lp(z.zone.x, key.x, 0.45 * k), z: lp(z.zone.z, key.z, 0.45 * k), deep: false }; z.jump = k; }
  }
  // a QB who keeps running on them (dp.scout.k: the match's scouting of this game, see PHYS.qbScout), or one with real wheels: they spy him
  // (the hook linebacker mirrors the QB instead of dropping), the edge rushers keep contain, and the second level reads him quicker
  applyScout() {
    const sc = cl(((this.dp && this.dp.scout && this.dp.scout.k) || 0) * (this.diff.learn || 1), 0, 1), q = this.qb, legs = q && q.A ? cl(((q.A.spd || 60) - 70) / 45, 0, 0.35) : 0, iq = this.iq || 0.85, ex = Math.max(0, iq - BASE.iq);     // ex: the higher levels respect a QB who can run before he has even done it
    this.scoutK = sc; if (sc + legs + ex <= 0.02) return;
    const had = this.D.find(d => d.job === 'spy'); if (had && sc > 0.3) had.qbSpy = true;     // the spare man already spying: he stays on the QB (no peeling off to a back leaking out)
    if (this.r() < cl((sc * 1.25 + legs) * Math.min(1, iq + 0.15) + ex * 0.45 * (0.4 + legs * 2), 0, 0.95) && !had) {
      const mid = d => Math.abs(d.zone.x - this.ballX) * 0.15 - (d.A.spd || 60) * 0.1, under = this.D.filter(d => d.zone && !d.zone.deep), cand = under.filter(d => d.posName === 'LB' || d.posName === 'S').sort((a, b) => mid(a) - mid(b))[0] || under.sort((a, b) => mid(a) - mid(b))[0];     // (the quickest hook/curl player, a step toward the middle)
      // all-man with nobody spare: a blitzer stays home to spy instead (or, once they have really seen it, one of two deep safeties comes down to spy, and failing that the quickest end drops off the rush)
      const deep = this.D.filter(d => d.zone && d.zone.deep && d.posName === 'S'), spare = cand || this.D.filter(d => d.job === 'rush' && !d.dl).sort((a, b) => b.A.spd - a.A.spd)[0]
        || (sc > 0.5 && deep.length >= 2 ? deep.sort((a, b) => Math.abs(a.p.x - this.ballX) - Math.abs(b.p.x - this.ballX))[0] : null) || (sc > 0.5 ? this.D.filter(d => d.job === 'rush' && d.posName === 'DE').sort((a, b) => b.A.spd - a.A.spd)[0] : null);
      if (spare) { spare.job = 'spy'; spare.zone = null; spare.rushMove = null; spare.qbSpy = true; }
    }
    // contain: the ends line up a step wider and keep the QB inside them (they give up some pass rush for it)
    if (this.r() < sc * 1.3 * Math.min(1, iq + 0.1) + ex * 0.5) for (const d of this.D) if (d.edge && d.job === 'rush') { d.contain = true; const sd = Math.sign(d.p.x - this.ballX) || 1; d.p.x = cl(d.p.x + sd * 1.2 * Math.min(1, iq), -FIELD.halfW + 1, FIELD.halfW - 1); this.resetFeet(d); }
    for (const d of this.D) if (!d.dl) d.react = Math.max(0.06, d.react - 0.05 * sc * iq);
  }
  resetFeet(p) { const r = p.right(); p.feet.forEach(f => { f.x = p.p.x + r.x * f.side * 0.15; f.z = p.p.z + r.z * f.side * 0.15; }); }
  buildRoute(r) {
    const bx = this.ballX, inward = r.p.x > bx + 0.3 ? -1 : r.p.x < bx - 0.3 ? 1 : (r.slot === 'RB' ? 1 : -1), flip = this.op.flip ? -1 : 1;
    const cp = this.op.paths && this.op.paths[r.slot];
    const pts = cp && cp.length ? cp.map(([f, l]) => v2(cl(r.p.x - flip * l * YD * FIELD.wk, -FIELD.halfW + 0.8, FIELD.halfW - 0.8), r.p.z + f * YD))
      : (ROUTES[r.routeName] || []).map(([f, i]) => v2(cl(r.p.x + i * inward * YD * FIELD.wk, -FIELD.halfW + 0.8, FIELD.halfW - 0.8), r.p.z + f * YD));
    r.route = pts; r.ri = 0; r.settle = !!SETTLE_ROUTES[r.routeName]; r.deepR = !!DEEP_ROUTES[r.routeName]; r.start = v2(r.p.x, r.p.z); r.startX = r.p.x;
  }

  // ---------------- public control ----------------
  // hot route before the snap: a new route for one man ('block' keeps him in to block)
  hotRoute(slot, rt) {
    if (this.phase !== 'pre' || !this.pass || this.ret) return false; const p = this.O.find(q => q.slot === slot); if (!p || p.ol || p === this.qb || (rt !== 'block' && !ROUTES[rt])) return false;
    const paths = Object.assign({}, this.op.paths || {}); delete paths[slot]; this.op = Object.assign({}, this.op, { paths, routes: Object.assign({}, this.op.routes || {}, { [slot]: rt }) });
    if (rt === 'block') { p.role = ['RB', 'FB'].includes(p.slot) || p.posName === 'TE' ? 'pp' : 'block'; p.asg = { t: p.role === 'pp' ? 'pass' : 'stalk', d: 0 }; p.asgX = 0; p.routeName = null; p.route = null; }
    else { p.role = 'route'; p.routeName = rt; p.asg = null; this.buildRoute(p); }
    this.receivers = this.O.filter(q => q.role === 'route'); this.quickGame = undefined; return true;
  }
  snap() { if (this.phase !== 'pre') return; if (this.motion && !this.motion.done) { this.motion.go = true; return; } this.goLive(); }
  goLive() {
    this.phase = 'live'; this.liveT = 0; for (const p of this.players) { p.stance = false; }
    this.ball.state = 'snap'; this.ball.t = 0; this.ball.from = V3(this.ballX, 0.3, this.losZ); this.ball.to = this.qb;
    if (this.motion && this.motion.then === 'block') { const m = this.motion.p; m.role = 'block'; m.asg = { t: 'stalk', d: 0 }; }
    if (this.motion && this.motion.then === 'route' && this.motion.p.role === 'route') this.buildRoute(this.motion.p);
    if (this.umo) this.umoLive();
    this.fx.push({ kind: 'snap' });
    if (PHYS.onEvent) PHYS.onEvent('snap', this);
  }
  controlled() {
    if (this.userSide === 'O') { if (this.chaseOn()) return this.userO; const c = this.carrier; if (c && c.unit === 'O' && (c === this.qb ? (this.ball.state === 'held' && (this.op.type === 'pass' || this.qbRun)) : true)) return c; return null; }
    if (this.userSide === 'D') return this.userD; return null;
  }
  switchDefender() { // to the defender nearest the ball
    if (this.chaseOn()) return this.switchChaser(); if (this.userSide !== 'D') return; const B = this.ball.state === 'air' ? this.ball.land : (this.carrier ? this.carrier.p : this.ball.p);
    let best = null, bd = 1e9; for (const d of this.D) { if (!d.upright()) continue; const x = Math.hypot(d.p.x - B.x, d.p.z - B.z); if (x < bd) { bd = x; best = d; } } if (best) this.userD = best;
  }

  // ---------------- main step ----------------
  step(dt) {
    this.t += dt; const env = this.env, inp = this.input;
    if (this.phase === 'live') this.liveT += dt; else if (this.phase === 'dead') this.deadT += dt;
    if (!isFinite(inp.x) || !isFinite(inp.z)) { inp.x = 0; inp.z = 0; }
    if (Math.hypot(inp.x, inp.z) > 0.2) this.userTouched = true;
    for (const p of this.players) for (const k of ['jukeT', 'spinT', 'stiffT', 'truckT', 'lungeT', 'cooldown', 'disengageT', 'diveCd', 'moveCd', 'swatT', 'layT', 'shedCdU', 'sprintT']) if (p[k] > 0) p[k] = Math.max(0, p[k] - dt);
    for (const p of this.players) if (p.layDir && !(p.layT > 0)) { if (p.upright()) { p.th = v2(p.layDir.x * 0.95, p.layDir.z * 0.95); p.om = v2(p.layDir.x * 2, p.layDir.z * 2); startFall(p, this); } p.layDir = null; }     // the layout ends on the turf
    for (const p of this.players) { if (p.jumpT > 0) { p.jumpT = Math.max(0, p.jumpT - dt); const u = 1 - p.jumpT / 0.52; p.jumpY = p.jumpT > 0 && p.upright() ? p.jumpH * 4 * u * (1 - u) : 0; } else p.jumpY = 0; }
    const c = this.carrier;
    if (this.phase === 'pre') { this.preStep(dt); }
    else {
      for (const p of this.players) { p.isCarrier = p === c && this.ball.state === 'held'; if (p.secureT > 0) p.secureT -= dt; p.propK = p.secureT > 0 ? 0.5 : 1; p.balS = p.isCarrier ? p.balCarry * (this.wrapCount > 1 ? 1 / (1 + 0.25 * (this.wrapCount - 1)) : 1) : p.strength; }
      if (c && this.ball.state === 'held') { const nw = this.D.concat(this.O).filter(d => d.wrapped && d.unit !== c.unit).reduce((s, d) => s + d.wq * Math.min(1, 0.45 + d.gripT * 1.4), 0); c.propK = 1 - 0.72 * Math.min(1, nw * 1.1); }   // a wrap saps his leg drive, more the longer it holds
      if (this.phase === 'live') this.ai(dt, env); else this.deadAI(dt, env);
      this.ballStep(dt);
      this.interactions(dt);
      this.trips();
      if (c) { const n = this.nearestFoe(c, 5); c.look = n ? v2(n.d.p.x - c.p.x, n.d.p.z - c.p.z) : len2(c.vel) > 1 ? v2(c.vel.x, c.vel.z) : v2(0, c.unit === 'O' ? 1 : -1); for (const d of this.foes(c)) d.look = v2(c.p.x - d.p.x, c.p.z - d.p.z); }
    }
    for (const p of this.players) {
      p.crouch += (p.crouchT - p.crouch) * Math.min(1, dt * 6); bodyDynamics(p, dt);
      p.stK = p.stance ? 1 : Math.max(0, (p.stK || 0) - dt / 0.16);           // stance pose eases out over ~0.16 s after the snap
      let leanT = v2();
      if (p.upright()) { const f = p.fwd(), r = p.right(), af = p.acc.x * f.x + p.acc.z * f.z, ar = p.acc.x * r.x + p.acc.z * r.z; const lf = cl(af / G * 0.75, -0.3, 0.55), ls = cl(ar / G * 0.42, -0.3, 0.3); leanT = v2(f.x * lf + r.x * ls, f.z * lf + r.z * ls); }
      const k = Math.min(1, dt / 0.09); p.lean.x += (leanT.x - p.lean.x) * k; p.lean.z += (leanT.z - p.lean.z) * k;
      balance(p, dt, this); gait(p, dt); p.p.x += p.vel.x * dt; p.p.z += p.vel.z * dt;
    }
    if (this.phase === 'live') this.whistle();
  }
  preStep(dt) {
    const env = this.env, m = this.motion;
    for (const p of this.players) {
      if (this.umo && this.umoStep(p, dt, env)) continue;      // motion you called at the line (and the defense reacting to it)
      if (m && m.go && p === m.p) { const dx = m.tx - p.p.x, sp = m.type === 'jet' ? 7.5 : m.type === 'across' ? 6.8 : 5; locomote(p, v2(Math.sign(dx) * Math.min(sp, Math.abs(dx) * 3), 0), dt, env); p.crouchT = 0.1;
        if (Math.abs(dx) < (m.type === 'jet' ? 2.2 : 0.4)) { m.done = true; this.goLive(); return; } continue; }
      if (p.preJump) { this.preJumpStep(p, dt, env); continue; }      // he jumped the count (preFoul)
      locomote(p, v2(), dt, env);
      if (p.unit === 'D' && !p.dl) { const cv = p.cover; if (cv) slewHeading(p, Math.atan2(cv.p.x - p.p.x, cv.p.z - p.p.z), 4, dt); }
    }
    // man defenders shadow the motion man
    if (m && m.go) for (const d of this.D) if (d.cover === m.p) { const tx = m.p.p.x + (m.p.p.x > this.ballX ? -0.8 : 0.8); locomote(d, v2(cl((tx - d.p.x) * 3, -7, 7), 0), dt, env); }
  }

  // ---------------- calls at the line (the match's Calls and Motion buttons, src/match/10_match.js) ----------------
  // Your defensive calls ride on dp.calls = { spy, dbl, gap: 'A'|'B'|'C', gx: +1|-1 (side of the ball, world x), show } and re-shape the
  // called defense once its coverage is set (and before the protection is): who spies the QB, who doubles their best receiver, who shoots
  // which gap, who walks up to show pressure and then drops. A man pulled off his receiver hands him to the spare man if there is one;
  // if not, that receiver is open (the price of the call).
  applyCalls() {
    const C = this.dp && this.dp.calls; if (!C || this.o.ret) return; const bx = this.ballX, los = this.losZ;
    const spare = ex => this.D.find(x => x !== ex && x.job === 'spy' && !x.qbSpy && !x.cover && !x.dl);
    const release = d => { const r = d.cover, wasMan = d.job === 'man'; d.cover = null; d.zone = null; d.bracket = d.under = false; if (r && wasMan) { const s = spare(d); if (s) { s.job = 'man'; s.cover = r; s.cush = 2.2; } } };
    const walk = (d, x, z) => { d.p.x = cl(x, -FIELD.halfW + 1, FIELD.halfW - 1); d.p.z = Math.max(los + 0.8, z); this.resetFeet(d); };
    if (C.dbl) {
      const val = p => (p.rp.ovr || 60) + (p.posName === 'WR' ? 4 : 0), wr = this.O.filter(p => !p.ol && p !== this.qb && (p.posName === 'WR' || p.posName === 'TE')).sort((a, b) => val(b) - val(a))[0];
      if (wr) { const sd = Math.sign(wr.p.x - bx) || 1, far = d => (Math.sign(d.p.x - bx) === sd ? 0 : 4) + Math.abs(d.p.x - wr.p.x) * 0.1; this.dblR = wr;
        const top = this.D.filter(d => d.posName === 'S' && d.job !== 'rush').sort((a, b) => far(a) - far(b))[0];
        const under = this.D.find(d => d.job === 'man' && d.cover === wr) || this.D.filter(d => d.posName === 'CB' && d.job !== 'rush').sort((a, b) => Math.abs(a.p.x - wr.p.x) - Math.abs(b.p.x - wr.p.x))[0];
        if (top) { if (top.cover !== wr) release(top); top.job = 'man'; top.cover = wr; top.zone = null; top.bracket = true; top.qbSpy = false; walk(top, lp(top.p.x, wr.p.x, 0.5), Math.max(top.p.z, los + 11 * YD)); }
        if (under && under !== top) { if (under.cover !== wr) release(under); under.job = 'man'; under.cover = wr; under.zone = null; under.under = true; under.cush = 1.4; under.jump = Math.max(under.jump || 0, 0.3); }
        const s2 = this.D.find(d => d !== top && d.posName === 'S' && d.zone && d.zone.deep); if (s2) s2.zone = { x: lp(s2.zone.x, bx * 0.5, 0.75), z: Math.max(s2.zone.z, los + 15 * YD), deep: true };     // the other safety: the whole deep middle is his
      }
    }
    if (C.spy && !this.D.some(d => d.qbSpy)) {
      const rank = d => (d.job === 'spy' ? 0 : d.zone && !d.zone.deep ? 2 : d.job === 'rush' ? 4 : d.job === 'man' ? 6 : 9) + Math.abs(d.p.x - bx) * 0.08 - ((d.A.spd || 60) - 70) * 0.04;
      const s = this.D.filter(d => !d.dl && !d.bracket && !d.under && (d.posName === 'LB' || d.posName === 'S')).sort((a, b) => rank(a) - rank(b))[0];
      if (s) { release(s); s.job = 'spy'; s.rushMove = null; s.qbSpy = true; s.gapAim = null; walk(s, lp(s.p.x, bx, 0.6), cl(s.p.z, los + 4 * YD, los + 7 * YD)); }
    }
    if (C.gap) {
      const gx = C.gx < 0 ? -1 : 1, ol = this.O.filter(p => p.ol).map(p => ({ p, s: (p.p.x - bx) * gx })).sort((a, b) => a.s - b.s);
      const c = ol.length ? ol.reduce((m, q) => (Math.abs(q.s) < Math.abs(m.s) ? q : m), ol[0]) : null, out = c ? ol.filter(q => q.s > c.s + 0.4) : [], g = out[0], t = out[1];
      const te = this.O.find(p => !p.ol && p.posName === 'TE' && p.stance3 !== false && Math.abs(p.p.z - los) < 2.2 && t && (p.p.x - bx) * gx > t.s && (p.p.x - bx) * gx - t.s < 3.4);
      let s = 1.2;
      if (c) s = C.gap === 'A' ? (g ? (c.s + g.s) / 2 : c.s + 1.0) : C.gap === 'B' ? (g && t ? (g.s + t.s) / 2 : (g ? g.s + 1.0 : 3)) : (t ? (te ? (t.s + (te.p.x - bx) * gx) / 2 : t.s + 1.2) : 5.5);
      const gapX = bx + s * gx, rank = d => Math.abs(d.p.x - gapX) * 0.5 + (d.posName === 'LB' ? 0 : d.posName === 'S' ? 3 : 5) + (d.job === 'man' ? 1.5 : 0) + (d.zone && d.zone.deep ? 6 : 0) + (d.qbSpy || d.bracket || d.under ? 50 : 0);
      const b = this.D.filter(d => !d.dl && d.job !== 'rush').sort((a, b2) => rank(a) - rank(b2))[0];
      if (b) { release(b); b.job = 'rush'; b.qbSpy = false; b.rushMove = 'speed'; b.gapAim = gapX; walk(b, lp(b.p.x, gapX, 0.75), Math.min(b.p.z, los + 2.6 * YD)); this.gapB = b;
        for (const d of this.D) if (d.dl && Math.abs(d.p.x - gapX) < 0.9) { d.p.x = cl(d.p.x + (d.p.x >= gapX ? 1 : -1) * 0.7, -FIELD.halfW + 1, FIELD.halfW - 1); this.resetFeet(d); } }     // the lineman in that gap slants out of it
    }
    if (C.show) {      // walk up as if they are all coming, drop at the snap: the QB sees pressure and hurries it out, the droppers start a step late
      this.showB = true; let n = 0; const deepN = this.D.filter(x => (x.zone && x.zone.deep) || x.job === 'deep').length;
      for (const d of this.D.slice().sort((a, b) => Math.abs(a.p.x - bx) - Math.abs(b.p.x - bx))) {
        if (n >= 3 || d.dl || d.job === 'rush' || d.qbSpy || d.bracket || d.under) continue; if (!(d.posName === 'LB' || (d.posName === 'S' && deepN >= 2 && !(d.zone && d.zone.deep)))) continue;
        walk(d, lp(d.p.x, bx + (Math.sign(d.p.x - bx) || 1) * 1.4, 0.5), los + 1.6 * YD); d.react += 0.05; d.showDrop = true; n++; }
    }
  }
  // motion you call at the line: 'jet' (full speed across, the ball is snapped as he passes the QB), 'orbit' (in, around behind the QB and
  // back out to his side), 'across' (to the same spot on the other side, where he gets set). The defense gives itself away: in man the
  // man on him runs with him; in zone nobody does and the whole defense slides toward where he is going.
  setMotion(slot, type) {
    if (this.phase !== 'pre' || this.ret || (this.umo && !this.umo.set)) return false;
    const p = this.O.find(q => q.slot === slot); if (!p || p.ol || p === this.qb || p.role === 'rb' || !(p.posName === 'WR' || p.posName === 'TE' || p.role === 'route')) return false;
    const bx = this.ballX, los = this.losZ, side = Math.sign(p.p.x - bx) || 1, qz = this.qb.p.z, W = x => cl(x, -FIELD.halfW + 1.5, FIELD.halfW - 1.5), z0 = Math.min(p.p.z, los - 0.9);
    const path = type === 'jet' ? [v2(W(bx - side * 6), z0)] : type === 'orbit' ? [v2(bx + side * 2.2, qz - 1.4), v2(bx - side * 0.9, qz - 2.1), v2(W(bx + side * 4), qz - 1.4)] : [v2(W(bx - (p.p.x - bx) * 0.85), p.p.z)];
    const then = p.role === 'route' ? 'route' : this.op.type === 'run' && p.posName === 'WR' ? 'block' : 'keep';
    // in man coverage someone runs with him: his man, or (a run play, where nobody is assigned to the receivers) the defender across from him
    const manCov = !!(typeof MAN_COVERAGES !== 'undefined' && MAN_COVERAGES[this.dp.cov]);
    const near = d => Math.abs(d.p.x - p.p.x) + Math.abs(d.p.z - p.p.z) * 0.3 + (d.cover ? 8 : 0);
    const man = this.D.find(d => d.job === 'man' && d.cover === p) || (manCov ? this.D.filter(d => !d.dl && d.job !== 'rush' && d.job !== 'deep' && !(d.zone && d.zone.deep)).sort((a, b) => near(a) - near(b))[0] : null);
    const m = { p, type, then, user: true, go: false, done: true, path, i: 0, side, t0: this.t, set: false, man: man || null };
    this.motion = this.umo = m; p.route0 = p.route; p.route = null;      // his route is drawn again from where he ends up
    if (!m.man) { const end = path[path.length - 1], sh = cl((end.x - p.p.x) / 10, -1, 1) * 1.8;
      for (const d of this.D) if (!d.dl && d.job !== 'rush' && (d.zone || d.job === 'deep' || d.job === 'spy')) { const deep = (d.zone && d.zone.deep) || d.job === 'deep'; d.slideX = cl(d.p.x + sh * (deep ? 1.2 : 0.8), -FIELD.halfW + 1, FIELD.halfW - 1); if (d.zone) d.zone = Object.assign({}, d.zone, { x: d.zone.x + sh * 0.5 }); } }
    return true;
  }
  // a pre-snap step for the motion man and the defenders reacting to him (true = he moved this step)
  umoStep(p, dt, env) {
    const m = this.umo, mp = m.p;
    if (p === mp) {
      if (m.set) return false;
      const last = m.i >= m.path.length - 1, t = m.path[m.i], dx = t.x - p.p.x, dz = t.z - p.p.z, dd = Math.hypot(dx, dz) || 1e-6, top = m.type === 'jet' ? 7.8 : 6.2, sp = Math.min(top, 1.2 + dd * (last && m.type !== 'jet' ? 2.6 : 9));
      locomote(p, v2(dx / dd * sp, dz / dd * sp), dt, env); slewHeading(p, Math.atan2(dx, dz), 9, dt); p.stance = false; p.crouchT = 0.1;
      if (m.type === 'jet' && (p.p.x - this.ballX) * m.side < 1.2) m.snapNow = true;        // passing the QB: snap it (the match does, so a jump at the line still counts)
      if (dd < (last ? 0.35 : 0.9)) { if (!last) m.i++; else if (m.type === 'jet') m.snapNow = true; else { m.set = true; m.setNow = true; p.stance = true; p.crouchT = 0.25; if (p.role === 'route') this.buildRoute(p); else p.route = p.route0; } }
      return true;
    }
    if (p === m.man) { const tx = mp.p.x + (mp.p.x > this.ballX ? -0.8 : 0.8); locomote(p, v2(cl((tx - p.p.x) * 3, -7.5, 7.5), 0), dt, env); slewHeading(p, Math.atan2(mp.p.x - p.p.x, mp.p.z - p.p.z), 6, dt); return true; }
    if (p.slideX != null) { const dx = p.slideX - p.p.x; locomote(p, v2(cl(dx * 2.2, -3.2, 3.2), 0), dt, env); return true; }
    return false;
  }
  // at the snap: the jet man still flying keeps going, out to the flat on the side he is running to
  umoLive() {
    const m = this.umo, p = m.p; m.done = true; if (m.set) return;
    if (!p.route && p.role !== 'route') p.route = p.route0 || null;
    if (m.type === 'jet' && p.role === 'route') { const dir = -m.side, W = x => cl(x, -FIELD.halfW + 0.8, FIELD.halfW - 0.8); p.route = [v2(W(p.p.x + dir * 5 * YD), p.p.z + 1 * YD), v2(W(p.p.x + dir * 13 * YD * FIELD.wk), p.p.z + 3.5 * YD)]; p.ri = 0; p.settle = false; p.deepR = false; }
  }

  // ---------------- kick returns: kickoffs and punts, played out ----------------
  // (R_TB below: the touchback text)
  // The receiving team is the offense (attacking +z, as always); the kicking team is the defense. R = { kind: 'kickoff'|'punt', kickX, kickZ, landX, landZ, hang, retSlot, losZ }
  setupReturn(R) {
    this.ret = R; this.kind = 'return'; this.pass = false; this.handed = true; this.qbRun = true; this.op = Object.assign({}, this.op, { type: 'run', name: R.kind === 'punt' ? 'Punt return' : 'Kick return' });
    const ret = this.O.find(p => p.slot === R.retSlot) || this.O[0], punt = R.kind === 'punt', land = v2(cl(R.landX, -FIELD.halfW + 2, FIELD.halfW - 2), R.landZ);
    this.qb = ret; this.returner = ret; this.receivers = []; this.losZ = -40; this.motion = null; this.phase = 'live'; this.liveT = 0; this.air = true; this.carrier = null;
    const place = (p, x, z, h, vz) => { p.p = v2(cl(x, -FIELD.halfW + 1, FIELD.halfW - 1), z); p.heading = h; p.vel = v2(0, vz || 0); p.stance = false; p.stK = 0; p.crouch = p.crouchT = 0.12; p.role = 'block'; p.asg = { t: 'ret', d: 0 }; p.asgX = 0; p.ol = false; p.job = null; p.cover = null; p.zone = null; this.resetFeet(p); };
    // the returner: deep, a few steps from where it will come down
    place(ret, land.x + this.gauss() * 1.2, land.z - 3 - this.r() * 2, 0); ret.role = 'returner';
    // the return team: a front line at the restraining line (kickoff) or the line of scrimmage (punt), backed by a second wave; each has a wall spot to get to
    const blk = this.O.filter(p => p !== ret), fx = [-19, -10, -3.5, 3.5, 10, 19].map(x => x * FIELD.wk), frontZ = punt ? R.losZ - 0.8 : R.kickZ - 10 * YD;
    blk.forEach((p, i) => { const front = i < 6, x = front ? fx[i] : [-7, 7, -2, 2][i - 6] || 0, z = front ? frontZ : (punt ? R.losZ - 6 - (i - 6) * 3 : R.kickZ - 22 * YD - (i - 6) * 4);
      place(p, x, z, punt ? 0 : Math.PI); p.wallX = x; p.wallD = (front ? 13 : 8) + (i % 3) * 1.6; p.wall = v2(lp(x, land.x, 0.35) * 0.8, land.z + p.wallD); });
    // the kicking team: spread across the field in lanes, running at the ball (punt: the gunners split wide and get a head start)
    const lanes = [-22, -17, -12, -7, -2.5, 2.5, 7, 12, 17, 22].map(x => x * FIELD.wk), cov = this.D.slice().sort((a, b) => (a.posName === 'K' || a.posName === 'P') - (b.posName === 'K' || b.posName === 'P'));
    cov.forEach((d, i) => { const kicker = i === 10, lx = kicker ? 0 : lanes[i], gun = punt && (i === 0 || i === 9);
      const z = kicker ? R.kickZ + (punt ? 0 : 1.5) : punt ? (gun ? R.losZ + 0.8 : R.losZ + 1 + (i % 2) * 1.2) : R.kickZ + 0.9;
      place(d, kicker ? R.kickX : lx, z, Math.PI, kicker ? 0 : -(punt ? (gun ? 3.5 : 1.5) : 5.5)); d.role = 'cover'; d.lane = lx; d.gunner = gun; d.kicker = kicker; d.dl = false;
      d.safe = punt ? (i === 4 || i === 5) : i === 5; d.fit = kicker || d.safe ? 'alley' : gun ? 'attack' : Math.abs(lx) >= 17 * FIELD.wk ? 'contain' : 'attack'; d.cSide = d.fit === 'contain' && !punt ? Math.sign(lx) : 0; /* kickoff contain men keep their own side; on punts the gunners go get him */ d.react = cl(0.3 - d.A.awr / 520, 0.08, 0.3); d.seenV = v2(); });
    if (this.userSide === 'D') this.userD = cov[4] || this.D[0];
    { const bs = blk.slice().sort((a, b) => a.p.x - b.p.x), cs = cov.filter(d => !d.kicker).sort((a, b) => a.p.x - b.p.x); bs.forEach((b, i) => { b.assign = cs[i] || null; b.retMan = b.assign; }); }
    // your kick: everyone lines up and waits for the power meter (kickNow); otherwise the ball is in the air right away
    if (R.wait) { this.phase = 'pre'; this.air = false; this.ball = { state: 'dead', p: V3(R.kickX, 0.3, R.kickZ), v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; }
    else this.launchKick(R);
    this.updatePoses();
  }
  launchKick(R) {
    const land = v2(cl(R.landX, -FIELD.halfW + 2, FIELD.halfW - 2), cl(R.landZ, -9.5 * YD, FIELD.goalZ)), T = R.hang, x0 = R.kickX, z0 = R.kickZ, y0 = 0.3, yL = 1.3, ret = this.returner;
    this.phase = 'live'; this.liveT = 0; this.air = true; this.carrier = null;
    // deep in the end zone he takes a knee; a punt inside his 9 he lets bounce (it is downed where it stops)
    this.kneel = R.kind === 'kickoff' ? land.z < -3 * YD : land.z < 0; this.letGo = R.kind === 'punt' && !this.kneel && land.z < 9 * YD;
    if (R.onside || R.squib) this.kneel = this.letGo = false;
    for (const p of this.O) if (p.wallD != null) p.wall = v2(lp(p.wallX, land.x, 0.35) * 0.8, land.z + p.wallD);
    if (R.wait) { ret.p = v2(cl(land.x + this.gauss() * 1.2, -FIELD.halfW + 1, FIELD.halfW - 1), Math.min(land.z - 3 - this.r() * 2, ret.p.z)); this.resetFeet(ret); }
    this.ball = { state: 'air', p: V3(x0, y0, z0), v: V3((land.x - x0) / T, (yL - y0 + 0.5 * G * T * T) / T, (land.z - z0) / T), t: 0, T, land, target: ret, ret: true, rot: V3(0, 0, 0), spin: V3(0, 0, 0), from: v2(x0, z0), fromZ: z0 }; this.windUp(this.ball, 1);
    this.fx.push({ kind: 'snap' });
    if (PHYS.onEvent) PHYS.onEvent('kick', this, { kind: R.kind });
  }
  // onside (o.expect: the hands team is ready for it) or squib: kicked from the tee, then a live ball on the ground
  kickSpecial(kind, landX, landZ, hang, expect) { if (!this.ret || this.phase !== 'pre') return false; if (kind === 'onside') this.ret.onside = { expect: !!expect }; else this.ret.squib = true; return this.kickNow(landX, landZ, hang); }
  kickBounce() {        // it comes down and takes a hop: onside kicks pop up and die, squibs skip on toward the return team
    const B = this.ball, R = this.ret, on = !!R.onside; this.air = false;
    this.ball = { state: 'loose', p: V3(B.p.x, 0.4, B.p.z), v: V3(this.gauss() * (on ? 1.2 : 1.6), on ? 2.6 + this.r() * 2.2 : 1.5 + this.r() * 1.5, on ? -(0.6 + this.r() * 1.6) : -(1.6 + this.r() * 2)), rot: V3(0, 0, 0), spin: V3(8, 4, 8), looseT: on ? 0.1 : 0.2 };
    this.emit(on ? 'Onside! It is a live ball' : 'A squib: it bounces around', 'info');
  }
  squibField(p) {       // the return team picks up the bouncing squib and goes
    this.squibHeld = true; this.carrier = p; this.returner = p; this.qb = p; p.role = 'carrier'; p.secureT = 0.3; p.propK = 0.6; p.ballSide = p.p.x > 0 ? 1 : -1; this.catchT = this.t;
    this.ball = { state: 'held', p: V3(p.p.x, 1.0, p.p.z), v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; for (const q of this.D) q.runRead = this.t; this.emit(`${p.name} fields the squib`, 'info');
  }
  squibAI(dt, env) {    // the squib bounces around: two up-men go get it, the rest of the return team takes a man; the coverage stays in its lanes and squeezes
    const B = this.ball, uc = this.controlled(), bx = B.p.x, bz = B.p.z, dist = p => Math.hypot(p.p.x - bx, p.p.z - bz), near = this.O.slice().sort((a, b) => dist(a) - dist(b)).slice(0, 2);
    const go = (p, tx, tz, k) => { const dx = tx - p.p.x, dz = tz - p.p.z, m = Math.hypot(dx, dz) || 1, v = Math.min(p.vmax * k, m * 2.6); locomote(p, m > 0.15 ? v2(dx / m * v, dz / m * v) : v2(), dt, env); };
    for (const p of this.O) {
      if (p === uc && this.userDriven(p)) { this.userMove(p, dt, env); continue; }
      if (near.includes(p)) { go(p, bx, bz, 0.85); slewHeading(p, Math.atan2(bx - p.p.x, bz - p.p.z), 7, dt); p.crouchT = 0.3; continue; }
      if (p === this.returner) { go(p, bx, Math.min(bz - 5, p.p.z), 0.7); continue; }
      const d = p.retMan; if (d && d.upright() && !p.bond) { const gx = bx - d.p.x, gz = bz - d.p.z, gm = Math.hypot(gx, gz) || 1; go(p, d.p.x + gx / gm * 1.1, d.p.z + gz / gm * 1.1, 0.95); slewHeading(p, Math.atan2(d.p.x - p.p.x, d.p.z - p.p.z), 6, dt); continue; }
      this.blockerAI(p, dt, env);
    }
    for (const d of this.D) {
      if (d === uc && this.userDriven(d)) { this.userMove(d, dt, env); continue; }
      if (d.bondBy) { this.pursueAI(d, dt, env, d.fit || 'attack'); continue; }
      go(d, d.kicker ? lp(d.p.x, bx, 0.3) : lp(d.lane != null ? d.lane : d.p.x, bx, 0.55), d.kicker ? Math.max(bz + 18, d.p.z - 4) : bz + 2, d.kicker ? 0.6 : 0.95); slewHeading(d, Math.atan2(bx - d.p.x, bz - d.p.z), 6, dt); d.crouchT = 0.08;
    }
  }
  onsideAI(dt, env) {   // everybody goes for the ball; a surprised return team was turning to block and reacts late
    const B = this.ball, R = this.ret, uc = this.controlled(), c = this.carrier, L = B.state === 'air' && B.land ? B.land : v2(B.p.x, B.p.z);
    for (const p of this.players) {
      if (p === uc && this.userDriven(p)) { this.userMove(p, dt, env); continue; }
      if (c) { if (c === p) this.runnerAI(p, dt, env); else if (p.unit !== c.unit) this.pursueAI(p, dt, env, 'attack'); else locomote(p, v2(), dt, env); continue; }
      const kick = p.unit === 'D', late = !kick && !R.onside.expect && this.liveT < 0.8 + (75 - (p.A.awr || 60)) / 180;
      let tx = L.x, tz = L.z, sp = p.vmax * (kick ? 0.97 : 0.95);
      if (late) { tx = p.p.x; tz = p.p.z - 4; sp = p.vmax * 0.55; }
      else if (!kick && p === this.returner && B.state === 'air') tz = Math.min(L.z - 3, p.p.z);
      else if (kick && p.kicker) { tx = lp(p.p.x, L.x, 0.5); tz = Math.max(L.z + 6, p.p.z - 2); }
      const dx = tx - p.p.x, dz = tz - p.p.z, m = Math.hypot(dx, dz) || 1, v = Math.min(sp, m * 3); locomote(p, m > 0.15 ? v2(dx / m * v, dz / m * v) : v2(), dt, env); slewHeading(p, Math.atan2(B.p.x - p.p.x, B.p.z - p.p.z), 7, dt); p.crouchT = m < 3 ? 0.35 : 0.1;
    }
  }
  kickNow(landX, landZ, hang) { if (!this.ret || this.phase !== 'pre') return false; Object.assign(this.ret, { landX, landZ, hang, wait: false }); this.ret.wait = true; this.launchKick(this.ret); this.ret.wait = false; return true; }
  fairCatchCall() { if (this.ret && this.ret.kind === 'punt' && this.air && !this.fairCatch) { this.fairCatch = true; this.emit(`${this.returner.name} waves for a fair catch`, 'info'); return true; } return false; }
  retCatch() {
    if (this.ret.onside || this.ret.squib) return this.kickBounce();
    const B = this.ball, r = this.returner, d = Math.hypot(r.p.x - B.p.x, r.p.z - B.p.z); this.air = false;
    if (this.kneel) { this.carrier = r; this.ball = { state: 'held', p: B.p, v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; this.endPlay('touchback', R_TB(this.ret.kind), r, -1); return; }
    if (this.letGo) { const z = B.land.z - (1 + this.r() * 5) * YD; this.ball = { state: 'dead', p: V3(B.land.x, 0.15, Math.max(z, -1)), v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; this.endPlay('downed', 'Downed', null, z < 0 ? -1 : z); return; }
    if (this.fairCatch && r.upright()) { this.carrier = r; this.ball = { state: 'held', p: B.p, v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; this.endPlay('fair', 'Fair catch', r, r.p.z); return; }
    // fielding it: his hands against how far he has to reach (not under it), how fast he is moving through the catch, a cover man bearing
    // down on him (his eyes come off it), the hang and the spin of the ball, wet and wind. No roll: a ball he is under with his eyes on it
    // he catches; a stretch on the run with a gunner in his face is a muff (a small wobble for the bounce off the hands)
    const ball = this.ball, thr = this.D.filter(q => q.upright()).map(q => ({ q, dd: Math.hypot(q.p.x - r.p.x, q.p.z - r.p.z) })).sort((a, b) => a.dd - b.dd)[0];
    const close = thr ? cl((3 - thr.dd) / 2.2, 0, 1) * cl(((thr.q.vel.x * (r.p.x - thr.q.p.x) + thr.q.vel.z * (r.p.z - thr.q.p.z)) / (thr.dd || 1)) / 6, 0.3, 1) : 0;
    const reachK = Math.max(0, d - 0.7), runK = Math.max(0, len2(r.vel) - 2.5) / 6, see = this.seeBall(r, ball, true), w = this.env.wind ? Math.hypot(this.env.wind.x, this.env.wind.z) : 0;
    const q = r.hands - 0.63 - reachK * 0.35 - runK * 0.12 - close * 0.16 * (1.3 - r.A.awr / 100) - (1 - see) * 0.25 - (this.env.wet ? 0.06 : 0) - Math.min(0.06, w * 0.006) - (this.ret.kind === 'punt' ? 0.03 : 0) + this.gauss() * 0.05;
    if (!r.upright() || q < 0) { this.fumbler = r; this.act(r, 'catch', { bob: true }); this.emit(`${r.name} muffs the kick!`, 'bad'); const hv = Math.hypot(ball.v.x, ball.v.z) || 1;
      this.ball = { state: 'loose', p: V3(r.p.x, 0.9, r.p.z), v: V3(ball.v.x / hv * 1.2 + r.vel.x * 0.4, 1.6 + Math.min(1.5, -ball.v.y * 0.12), ball.v.z / hv * 1.2 + r.vel.z * 0.4), rot: V3(0, 0, 0), spin: V3(6, 2, 6), looseT: 0 }; return; }
    this.act(r, 'catch', { hi: ball.p.y > 1.9 }); this.carrier = r; this.catchT = this.t; r.role = 'carrier'; r.secureT = 0.2; r.propK = d > 1.2 ? 0.45 : 0.75; r.ballSide = r.p.x > 0 ? 1 : -1;
    this.ball = { state: 'held', p: B.p, v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) };
    for (const q of this.D) q.runRead = this.t; this.emit(`${r.name} fields it`, 'info');
  }
  retAI(dt, env) {
    if (this.ret.onside) return this.onsideAI(dt, env);
    if (this.ret.squib && this.ball.state === 'loose' && !this.squibHeld) return this.squibAI(dt, env);
    const c = this.carrier, B = this.ball, uc = this.controlled(), inF = this.air && B.state === 'air', R = this.ret, ret = this.returner, L = B.land || v2(ret.p.x, ret.p.z);
    for (const p of this.O) {
      if (p === uc && this.userDriven(p)) { this.userMove(p, dt, env); continue; }
      if (p === ret && inF && this.letGo) { const tx = L.x - p.p.x, tz = L.z + 8 - p.p.z, m = Math.hypot(tx, tz) || 1, sp = Math.min(p.vmax * 0.8, m * 2); locomote(p, m > 0.4 ? v2(tx / m * sp, tz / m * sp) : v2(), dt, env); slewHeading(p, Math.atan2(B.p.x - p.p.x, B.p.z - p.p.z), 6, dt); continue; }    // too close to the goal line: let it bounce
      if (p === ret && inF) {      // get under it, eyes up
        const tl = Math.max(0.05, B.T - B.t), tx = L.x - p.p.x, tz = L.z - 0.5 - p.p.z, m = Math.hypot(tx, tz), sp = Math.min(p.vmax, m / Math.max(0.25, tl - 0.25) + (m > 0.5 ? 0.8 : 0));
        locomote(p, m > 0.12 ? v2(tx / m * sp, tz / m * sp) : v2(), dt, env); slewHeading(p, Math.atan2(B.p.x - p.p.x, B.p.z - p.p.z), 6, dt); p.crouchT = 0.08;
        if (R.kind === 'punt' && !this.fairCatch && !this.fairDecided && this.userSide !== 'O' && tl < 0.8) { this.fairDecided = true; const g = Math.min(...this.D.map(d => Math.hypot(d.p.x - L.x, d.p.z - L.z))); if (this.r() < (g < 7 ? 0.95 : g < 17 ? (17 - g) / 10 : 0.04)) this.fairCatchCall(); }     // a gunner bearing down: wave it off
        continue; }
      if (c === p && B.state === 'held') { this.runnerAI(p, dt, env); continue; }
      if (B.state === 'loose') { const dx = B.p.x - p.p.x, dz = B.p.z - p.p.z, m = Math.hypot(dx, dz) || 1; locomote(p, v2(dx / m * p.vmax, dz / m * p.vmax), dt, env); continue; }
      if (inF && p.retMan && p.retMan.upright() && !p.bond) {      // go get your man: get between him and the ball, square up, and take him on
        const d = p.retMan, gx = L.x - d.p.x, gz = L.z - d.p.z, gm = Math.hypot(gx, gz) || 1, far = Math.hypot(d.p.x - p.p.x, d.p.z - p.p.z) > 22 && R.kind !== 'punt';
        const tx = far ? p.wall.x : d.p.x + gx / gm * 1.1, tz = far ? p.wall.z : d.p.z + gz / gm * 1.1, mx = tx - p.p.x, mz = tz - p.p.z, mm = Math.hypot(mx, mz) || 1, sp = Math.min(p.vmax * 0.95, mm * 2.6);
        locomote(p, v2(mx / mm * sp, mz / mm * sp), dt, env); slewHeading(p, Math.atan2(d.p.x - p.p.x, d.p.z - p.p.z), 6, dt); p.crouchT = mm < 3 ? 0.42 : 0.15; continue; }
      if (inF) {                   // drop to the wall, turn and find a man coming down
        const thr = this.D.filter(d => d.upright() && !d.bondBy).sort((a, b) => Math.hypot(a.p.x - p.p.x, a.p.z - p.p.z) - Math.hypot(b.p.x - p.p.x, b.p.z - p.p.z))[0], dd = thr ? Math.hypot(thr.p.x - p.p.x, thr.p.z - p.p.z) : 99;
        if (thr && dd < 5) { const ax = thr.p.x - p.p.x, az = thr.p.z - p.p.z, am = dd || 1; locomote(p, v2(ax / am * 3, az / am * 3), dt, env); slewHeading(p, Math.atan2(ax, az), 7, dt); p.crouchT = 0.4; }
        else { const w = p.wall, wx = w.x - p.p.x, wz = w.z - p.p.z, wm = Math.hypot(wx, wz), sp = Math.min(p.vmax * 0.92, wm * 2.2); locomote(p, wm > 0.3 ? v2(wx / wm * sp, wz / wm * sp) : v2(), dt, env); slewHeading(p, wm > 2.5 ? Math.atan2(wx, wz) : 0, 5, dt); p.crouchT = 0.15; }
        continue; }
      this.blockerAI(p, dt, env);
    }
    for (const d of this.D) {
      if (d === uc && this.userDriven(d)) { this.userMove(d, dt, env); continue; }
      if (c === d && B.state === 'held') { this.runnerAI(d, dt, env); continue; }
      if (B.state === 'loose') { const dx = B.p.x - d.p.x, dz = B.p.z - d.p.z, m = Math.hypot(dx, dz) || 1; locomote(d, v2(dx / m * d.vmax, dz / m * d.vmax), dt, env); continue; }
      if (inF && R.kind === 'punt' && !d.gunner && !d.kicker && this.liveT < 0.3) { locomote(d, v2(), dt, env); continue; }     // protect the punter first
      if (inF) {                   // down the lane, squeezing toward the ball as he gets close but keeping his spacing (no two in the same lane); the kicker hangs back as the last man
        const prog = cl(1 - (d.p.z - L.z) / Math.max(10, R.kickZ - L.z), 0, 1), keep = R.kind === 'punt' ? 0.15 : lp(0.15, 0.4, Math.min(1, this.iq)), spread = lp(1, keep, prog);
        const tx = d.kicker ? lp(d.p.x, L.x, 0.3) : lp(0, L.x, 0.2 + 0.8 * prog) + d.lane * spread, tz = d.kicker ? Math.max(L.z + 22, d.p.z - 4) : d.safe ? Math.max(L.z + 11, d.p.z - 6) : L.z + (d.gunner ? 1.5 : 3);
        const mx = tx - d.p.x, mz = tz - d.p.z, mm = Math.hypot(mx, mz) || 1, sp = d.kicker ? Math.min(d.vmax * 0.6, mm * 2) : d.vmax * (d.gunner ? 0.96 : R.kind === 'punt' ? 0.92 : 0.86);     // kickoff coverage runs hard but under control, so first contact comes past the wall
        if (d.bondBy) { this.pursueAI(d, dt, env, d.fit); continue; }
        locomote(d, v2(mx / mm * sp, mz / mm * sp), dt, env); slewHeading(d, Math.atan2(mx, mz), 6, dt); d.crouchT = 0.05; continue; }
      if (!c) { locomote(d, v2(), dt, env); continue; }
      if (R.kind !== 'punt' && (d.kicker || d.safe) && c.unit === 'O' && this.koDeep(d, dt, env)) continue;
      this.pursueAI(d, dt, env, d.fit || 'attack');
    }
  }
  // kickoff last line (the kicker, and the safety in front of him): stay between the returner and the goal line, giving ground as he comes,
  // so a man who beats the first wave still has to beat someone in the open field; once he's close, the normal tackle approach takes over
  koDeep(d, dt, env) {
    const c = this.carrier, dx = c.p.x - d.p.x, dz = c.p.z - d.p.z, dist = Math.hypot(dx, dz), ahead = -dz, iq = Math.min(1, this.iq || 0.85);
    if (dist < 4 || ahead < 1 || !d.upright()) return false;
    // where he is going: his run line, bent toward the goal line; take the first point on it I can reach before him (a deep angle on a faster man)
    const vm = Math.hypot(c.vel.x, c.vel.z), ux = vm > 2 ? c.vel.x / vm : 0, uz = vm > 2 ? Math.max(0.35, c.vel.z / vm) : 1, um = Math.hypot(ux, uz) || 1, sx = ux / um, sz = uz / um, cs = Math.max(c.vmax, vm);
    let tx = c.p.x + sx * 30, tz = c.p.z + sz * 30;
    for (let t = 0.3; t < 5; t += 0.15) { const px = c.p.x + sx * cs * t, pz = c.p.z + sz * cs * t; if (Math.hypot(px - d.p.x, pz - d.p.z) / (d.vmax * 0.97) <= t * (0.8 + 0.2 * iq)) { tx = px; tz = pz; break; } }
    tx = cl(tx, -FIELD.halfW + 0.5, FIELD.halfW - 0.5); tz = Math.min(FIELD.goalZ + 2, tz);
    const mx = tx - d.p.x, mz = tz - d.p.z, mm = Math.hypot(mx, mz) || 1, sp = Math.min(d.vmax, mm * 3);
    locomote(d, mm > 0.3 ? v2(mx / mm * sp, mz / mm * sp) : v2(), dt, env); slewHeading(d, Math.atan2(dx, dz), 6, dt); d.crouchT = 0.18; return true;
  }


  // ---------------- AI dispatch ----------------
  ai(dt, env) {
    if (this.ret) return this.retAI(dt, env);
    const c = this.carrier, uc = this.controlled(), inp = this.input;
    if (this.qb.windup) this.windupStep(this.qb, dt);
    // p.eyes {x,z}: where each man's head is turned (the AI below sets it every frame: the QB through his reads, zones on the QB, receivers back
    // for the ball, pursuers on the carrier...; the animation turns the head). Unset = looking where he is going.
    for (const p of this.players) if (p !== this.qb) p.eyes = null;
    if (this.pass && !this.thrown) { if (this.userSide === 'O' && uc === this.qb) this.qb.eyes = this.aimAt ? v2(this.aimAt.x, this.aimAt.z) : null; this.lookStep(dt); }
    const tkU = this.chaseOn() ? this.userO : this.userD;
    if (tkU && inp.tackle) this.userTackle(tkU);
    if (tkU && inp.shed) this.userShed(tkU);
    if (this.pass && !this.thrown && c === this.qb && !this.pressured && this.liveT > 0.3 && this.rushDist(this.qb) < 2.0) this.pressured = true;
    if (uc === this.qb && this.pass && !this.thrown && !this.scramble && this.qb.p.z > this.losZ + 0.4) { this.scramble = true; this.kind = 'scramble'; this.emit(`${this.qb.name} scrambles`, 'info'); }
    // the QB has left the pocket (outside the tackle box, or climbing toward the line with the ball): from here the defense plays him as a runner too
    if (!this.qbOutT && this.pass && !this.thrown && c === this.qb && this.ball.state === 'held' && this.liveT > 0.4) { const q = this.qb, lat = Math.abs(q.p.x - this.ballX);
      if (this.scramble || lat > 4.8 || (lat > 3 && Math.abs(q.vel.x) > 4.5) || (q.p.z > this.losZ - 1.6 && q.vel.z > 2.5)) this.qbOutT = this.t; }
    for (const p of this.O) {
      if (p === uc && this.userDriven(p)) { this.userMove(p, dt, env); continue; }
      if (p === this.userO && this.ball.state === 'loose' && this.chaseOn()) { this.looseAI(p, dt, env); continue; }     // your man after a fumble: after the ball
      if (c && c.unit === 'D') { this.pursueAI(p, dt, env, 'attack'); continue; }            // turnover: offense chases
      const qbHolding = p === this.qb && !this.qbRun && ((this.pass && !this.thrown && p.p.z < this.losZ + 0.5 && !this.scramble) || (!this.pass && !this.handed));
      if (p === c && this.ball.state === 'held' && !qbHolding) { this.runnerAI(p, dt, env); continue; }
      if (p === this.qb) { this.qbAI(p, dt, env); continue; }
      if (p.role === 'rb' && !this.handed) { this.rbPreAI(p, dt, env); continue; }
      if (p.role === 'route') { this.routeAI(p, dt, env); continue; }
      this.blockerAI(p, dt, env);
    }
    for (const d of this.D) {
      if (d === uc && this.userDriven(d)) { this.userMove(d, dt, env); continue; }
      if (c === d && this.ball.state === 'held') { this.runnerAI(d, dt, env); continue; }
      this.defenderAI(d, dt, env);
    }
  }
  userDriven(p) { if (!p.upright()) return false; if (p === this.userO && this.chaseOn()) return Math.hypot(this.input.x, this.input.z) > 0.18 || p.lungeT > 0; if (p.unit === 'D' && p === this.carrier && this.ball.state === 'held') return this.userTouched; if (p.unit === 'O') return this.userTouched || p === this.qb; return Math.hypot(this.input.x, this.input.z) > 0.18 || p.lungeT > 0; }
  // user stick: snappy cuts, auto-run forward for a carrier who lets go of the stick
  userMove(p, dt, env) {
    const inp = this.input, m = Math.hypot(inp.x, inp.z);
    if (p.lungeT > 0) { locomote(p, p.lungeVel, dt, env, { lunge: true }); slewHeading(p, Math.atan2(p.lungeDir.x, p.lungeDir.z), 8, dt); return; }
    let des;
    const qbPocket = p === this.qb && this.pass && !this.thrown && !this.scramble, dm = p !== this.carrier && (this.carrier ? this.carrier.unit !== p.unit : p.unit === 'D');
    const spd = this.userPace(p, inp, m, dt);
    if (m > 0.15) des = v2(inp.x / Math.max(1, m) * p.vmax * Math.min(1, m * 1.25) * spd, inp.z / Math.max(1, m) * p.vmax * Math.min(1, m * 1.25) * spd);
    else if (qbPocket) { if (this.qbStartZ === undefined) this.qbStartZ = p.p.z; if (!this.qbSetZ) this.qbSetZ = this.qbStartZ < this.losZ - 3.5 ? (this.losZ - this.qbStartZ) + 1.6 : 6.4; const dz = (this.losZ - this.qbSetZ) - p.p.z; des = Math.abs(dz) > 0.25 && this.liveT < 1.6 ? v2(0, Math.sign(dz) * Math.min(5.5, Math.abs(dz) * 4)) : v2(); }
    else if (p === this.carrier) { const sp = len2(p.vel), dz = p.unit === 'O' ? 1 : -1; des = sp > 2 ? v2(p.vel.x / sp * p.vmax * 0.35 * spd, dz * p.vmax * spd) : v2(0, dz * p.vmax * spd); }  // let go = keep running downfield
    else des = v2();
    if (p === this.carrier) this.applyMoves(p, inp, des);
    if (p.jukeT > 0) { des = v2(p.vel.x * 0.55 + p.jukeDir.x * 4.5, p.vel.z * 0.55 + p.jukeDir.z * 4.5); const k = Math.sin(Math.PI * (1 - p.jukeT / 0.24)); p.fakeLean = v2(p.jukeDir.x * 0.28 * k, p.jukeDir.z * 0.28 * k); } else p.fakeLean = v2();
    if (p.spinT > 0) des = v2(p.vel.x * 0.8, p.vel.z * 0.8);
    if (p.bal === 'stumble') des = v2(des.x * 0.55, des.z * 0.55);
    const n = this.foes(p).filter(d => d.wrapped).length; if (n && p === this.carrier) { const k = Math.pow(0.62, n); des = v2(des.x * k, des.z * k); }
    const near = this.nearestFoe(p, 3.2);
    p.crouchT = p.truckT > 0 ? 0.6 : (dm && near && near.dist < 3) ? 0.55 : near && near.dist < 2 ? 0.18 : 0.04;
    locomote(p, des, dt, env, { user: true });
    if (dm && near && near.dist < this.as.autoTk && this.carrier && near.d === this.carrier && p.cooldown <= 0 && !p.engaged && !p.bondBy && !(p.lungeT > 0) && this.facing(p, this.carrier) > -0.25) this.startLunge(p, this.carrier, false, 'wrap');
    if (inp.tackle && dm) this.userTackle(p);
    this.faceMove(p, dt, qbPocket);
  }
  // run speed under your thumb: the stick sets it (a light push is a jog, a full push a hard run); flat out is the Sprint (Shift, or the
  // stick pushed out past its ring), and a sprint burns his wind: about five seconds of it, then he is back to a hard run until he gets it back
  userPace(p, inp, m, dt) {
    if (p.stam == null) p.stam = 1;
    const want = !!inp.sprint && m > 0.5;
    if (want && len2(p.vel) > p.vmax * 0.8) p.stam = Math.max(0, p.stam - dt / 5.5); else if (!want) p.stam = Math.min(1, p.stam + dt * 0.12);
    p.sprinting = want && p.stam > 0.02;
    return want ? 0.92 + 0.08 * cl(p.stam / 0.3, 0, 1) : 0.92;
  }
  faceMove(p, dt, qbPocket) {
    if (!p.upright()) return;
    if (p.spinT > 0) { p.heading = wrapAng(p.heading + p.spinSign * (2 * Math.PI / 0.5) * dt); return; }
    const s = len2(p.vel); let tgt = s > 1 ? Math.atan2(p.vel.x, p.vel.z) : p.heading;
    if (qbPocket && (s < 3.2 || p.vel.z < 0)) tgt = p.windTarget && p.windTarget.p && p.windup ? Math.atan2(p.windTarget.p.x - p.p.x, p.windTarget.p.z - p.p.z) : this.aimAt ? Math.atan2(this.aimAt.x - p.p.x, Math.max(0.5, this.aimAt.z - p.p.z)) : 0;
    if (p !== this.carrier && this.carrier && this.carrier.unit !== p.unit && Math.hypot(this.carrier.p.x - p.p.x, this.carrier.p.z - p.p.z) < 4 && s < 6) tgt = Math.atan2(this.carrier.p.x - p.p.x, this.carrier.p.z - p.p.z);
    slewHeading(p, tgt, Math.abs(p.yawVel) > 0.6 ? 2.5 : 9, dt);
    if (p === this.carrier) { const n = this.nearestFoe(p, 6); if (!(p === this.qb && this.pass && !this.thrown) && n) { const r = p.right(); p.ballSide = ((n.d.p.x - p.p.x) * r.x + (n.d.p.z - p.p.z) * r.z) > 0 ? -1 : 1; } p.ballSideV += (p.ballSide - p.ballSideV) * Math.min(1, dt * 7); if (Math.abs(p.ballSideV) < 0.15) p.ballSideV = 0.15 * Math.sign(p.ballSide || 1); }
  }
  // juke / spin / stiff arm / truck, from the user (inp flags) or the runner AI (want flags)
  applyMoves(c, inp, des) {
    if (!c.upright()) { inp.juke = inp.spin = inp.stiff = inp.truck = false; return; }
    const sp = len2(c.vel);
    if (inp.juke && c.jukeT <= 0 && c.spinT <= 0) {
      const vd = sp > 1 ? v2(c.vel.x / sp, c.vel.z / sp) : v2(0, c.unit === 'O' ? 1 : -1), perp = v2(-vd.z, vd.x);
      let s = Math.sign(inp.x * perp.x + inp.z * perp.z); if (Math.abs(inp.x * perp.x + inp.z * perp.z) < 0.15) s = inp.jukeSide || (this.r() < 0.5 ? 1 : -1);
      c.jukeDir = v2(-perp.x * s, -perp.z * s); c.jukeT = 0.24; this.add(c, '_jukes'); this.act(c, 'juke', { side: s });
      // the man in front reads the jab (no guessing roll): see jukeRead
      const b = this.nearestFoe(c, 3.6, true);
      if (b && b.d.upright() && !b.d.engaged && !b.d.bondBy && b.d !== this.userD) this.jukeRead(c, b.d, b.dist, inp === this.input ? this.as.jukeK : 1);      // your juke: how readily he bites depends on the level
    }
    // a spin goes away from the man on him (his arms slide off the runner's back)
    if (inp.spin && c.spinT <= 0) { const n = this.nearestFoe(c, 2.6), r = c.right(); c.spinT = 0.5; c.spinSign = n ? (((n.d.p.x - c.p.x) * r.x + (n.d.p.z - c.p.z) * r.z) > 0 ? 1 : -1) : (inp.x * r.x + inp.z * r.z > 0 ? -1 : 1); this.act(c, 'spin', { dir: c.spinSign }); }
    if (inp.stiff && c.stiffT <= 0) { c.stiffT = 0.45; const n = this.nearestFoe(c, 2.2); c.stiffTarget = n ? n.d : null; this.act(c, 'stiff', { on: n ? n.d.id : null }); }
    if (inp.truck && c.truckT <= 0) { c.truckT = 0.7; this.act(c, 'truck'); }
    inp.juke = inp.spin = inp.stiff = inp.truck = false;
  }
  // The jab shows him one way (fakeDir) and the runner goes the other. How far the defender goes with it comes from his state, not a roll:
  // a man flying in (closing fast, up high, not squared, not broken down) is committed and his own momentum carries him; a patient man
  // squared up in front reads the hips and barely moves. The sell is the runner's (elusiveness, quickness, how close he lets him come);
  // the read is the defender's (tackling, awareness, and how smart this defense is). The bite moves his eyes (what he thinks the runner is
  // doing) and plants him toward the fake for a beat; a big bite up close is a lunge at the fake. Then accel / agility decide the rest.
  jukeRead(c, d, dist, k = 1) {
    const nx = (c.p.x - d.p.x) / (dist || 1), nz = (c.p.z - d.p.z) / (dist || 1), closing = (d.vel.x - c.vel.x) * nx + (d.vel.z - c.vel.z) * nz, dsp = len2(d.vel);
    const square = cl(this.facing(d, c), 0, 1), broke = d.crouch > 0.45 && dsp < 5.5;
    const commit = cl((closing - 2) / 5, 0, 1) * 0.45 + cl((dsp - 3) / 5, 0, 1) * 0.25 + (broke ? 0 : 0.2) + (1 - square) * 0.25;
    const sweet = dist < 1.1 ? 0.35 : dist < 1.6 ? 0.8 : dist < 2.8 ? 1 : cl(1 - (dist - 2.8) / 1, 0, 1);       // too close: he is already on him; too far: time to see it
    const sell = (0.5 + ((c.A.elu * 0.6 + c.A.agi * 0.4) - 65) / 60 + (c.tr.includes('juke') ? 0.15 : 0)) * sweet;
    const read = 0.5 + ((d.A.tak * 0.4 + d.A.awr * 0.6) - 65) / 60 + (d.tr.includes('surehands_t') ? 0.12 : 0) + ((this.iq || 0.85) - 0.85) * 0.6;
    const bite = cl((sell * (0.35 + commit) - read * 0.45) * k, 0, 1); d.jukeBite = bite;
    if (bite <= 0.02) return;
    const fx = -c.jukeDir.x, fz = -c.jukeDir.z, sp = len2(c.vel);
    d.seenV = v2(lp(d.seenV.x, c.vel.x * 0.6 + fx * Math.max(4, sp * 0.6), bite), lp(d.seenV.z, c.vel.z * 0.6 + fz * Math.max(4, sp * 0.6), bite));
    d.bite = { until: this.t + 0.1 + 0.35 * bite, dir: v2(fx, fz), k: bite };
    if (bite > 0.6 && dist < 2.4 && d.cooldown <= 0 && !(d.lungeT > 0)) { d.lungeSeen = null; this.startLunge(d, c, false, 'arm', v2(c.vel.x * 0.6 + fx * 4, c.vel.z * 0.6 + fz * 4)); }
    if (bite > 0.4) this.emit(`${c.name} jukes ${d.name}`, 'good');
  }
  foes(p) { return p.unit === 'O' ? this.D : this.O; }
  mates(p) { return p.unit === 'O' ? this.O : this.D; }
  nearestFoe(p, maxD, ahead) {
    let best = null, bd = maxD; const dirZ = p.unit === 'O' ? 1 : -1;
    for (const d of this.foes(p)) { if (!d.upright()) continue; if (ahead && (d.p.z - p.p.z) * dirZ < -0.6) continue; const dd = Math.hypot(d.p.x - p.p.x, d.p.z - p.p.z); if (dd < bd) { bd = dd; best = d; } }
    return best ? { d: best, dist: bd } : null;
  }

  // ---------------- offense AI ----------------
  qbAI(q, dt, env) {
    if (!q.upright()) { locomote(q, v2(), dt, env); return; }
    const op = this.op, los = this.losZ;
    if (this.ball.state === 'snap') { locomote(q, v2(), dt, env); return; }
    if (op.type === 'run' && !this.qbRun) {          // hand off, then carry out the fake
      const rb = this.O.find(p => p.role === 'rb');
      if (!this.handed && rb) { const mx = (rb.p.x + q.p.x) / 2, tx = cl(mx, q.p.x - 1.2, q.p.x + 1.2); locomote(q, v2((tx - q.p.x) * 2, (q.p.z > los - 1.6 ? -2 : 0)), dt, env); slewHeading(q, Math.atan2(rb.p.x - q.p.x, rb.p.z - q.p.z), 8, dt); }
      else { const away = -this.sideX; locomote(q, v2(away * 3, -1.2), dt, env); slewHeading(q, Math.atan2(away, 0.3), 5, dt); }
      return;
    }
    if (this.qbRun && this.ball.state === 'held' && this.carrier === q) { if (this.liveT < (op.scheme === 'draw' ? 0.7 : 0.3)) { locomote(q, v2(0, -1.5), dt, env); return; } this.runnerAI(q, dt, env); return; }
    if (this.thrown || this.carrier !== q) { locomote(q, v2(q.vel.x * 0.3, q.vel.z * 0.3), dt, env); const B = this.ball; q.eyes = this.air && B.land ? v2(B.p.x, B.p.z) : this.carrier ? v2(this.carrier.p.x, this.carrier.p.z) : null; return; }
    // pocket passer
    if (this.qbStartZ === undefined) this.qbStartZ = q.p.z;
    const setZ = this.qbSetZ = this.qbSetZ || (this.qbStartZ < los - 3.5 ? (los - this.qbStartZ) + (op.deep ? 2.0 : 1.4) : (op.deep ? 7.0 : 6.0));
    const dz = (los - setZ) - q.p.z;
    if (op.pa && this.liveT < 0.65) { locomote(q, v2(-this.sideX * 1.2, -1.5), dt, env); slewHeading(q, Math.atan2(-this.sideX, -0.4), 7, dt);
      const fk = this.O.find(p => p.role === 'pp' && (p.slot === 'RB' || p.slot === 'FB')); q.eyes = fk ? v2(fk.p.x, fk.p.z) : v2(q.p.x - this.sideX * 2, q.p.z); return; }     // eyes on the fake
    if (q.windup) { locomote(q, v2(q.vel.x * 0.4, q.vel.z * 0.4), dt, env); slewHeading(q, q.windTarget && q.windTarget.p ? Math.atan2(q.windTarget.p.x - q.p.x, q.windTarget.p.z - q.p.z) : 0, 9, dt); if (q.windTarget && q.windTarget.p) q.eyes = v2(q.windTarget.p.x, q.windTarget.p.z); return; }
    // the drop, then pocket feel (pocketMove): climb away from the edge, slide away from pressure in his face, otherwise stay set
    const pm = this.liveT > 0.45 ? this.pocketMove(q) : null;
    const des = Math.abs(dz) > 0.25 && this.liveT < 1.5 && !(pm && pm.hot) ? v2(0, Math.sign(dz) * Math.min(5.5, Math.abs(dz) * 4)) : pm ? pm.v : v2();
    // his shoulders follow his eyes through the progression (a partial turn: he can still slide and throw back the other way)
    const ey = q.eyes; locomote(q, des, dt, env); slewHeading(q, ey ? cl(Math.atan2(ey.x - q.p.x, Math.max(1, ey.z - q.p.z)), -1, 1) * 0.6 : 0, 6, dt); q.crouchT = 0.12;
    if (this.userSide === 'O') return;                           // user throws by tapping receivers
    this.qbRead(q);
  }
  // pocket feel: a rusher coming around the edge (beside or behind him) -> step up into the pocket; pressure in his face -> slide away from it.
  // He stays inside the tackle box and never drifts back into the rush. Feel (awareness, and a CPU QB's level against you) decides how soon he moves.
  pocketMove(q) {
    const feel = cl((q.A.awr - 45) / 60, 0.2, 1) * cl((this.oiq || 0.85) / 0.85, 0.8, 1.3), R = 3 + 1.4 * Math.min(1, feel);
    let up = 0, face = 0, side = 0;
    for (const d of this.D) { if (d.bondBy || !d.upright()) continue; const dx = d.p.x - q.p.x, dz = d.p.z - q.p.z, dd = Math.hypot(dx, dz); if (dd > R || dd < 1e-3) continue;
      const w = (R - dd) / R;
      if (dz < 0.7 && Math.abs(dx) > 0.9) up += w;                                         // the edge closing from outside / behind: climb
      else { face += w; side -= (Math.sign(dx) || (q.p.x > this.ballX ? -1 : 1)) * w; } }     // in his face: slide away from him
    let vx = cl(side * 3, -2, 2) * feel, vz = Math.min(1.8, up * 3) * feel - Math.min(0.6, face * 0.6);     // (a feel, not an escape: sacks stay near 6-7% of dropbacks)
    if ((q.p.x - this.ballX) * Math.sign(vx) > 3.6) vx *= 0.2;                                // the tackle box
    if (vz > 0 && q.p.z > this.losZ - 2) vz = 0; if (vz < 0 && q.p.z < this.losZ - (this.qbSetZ || 6) - 1.2) vz = 0;
    return { v: v2(vx, vz), hot: up + face > 0.3 };
  }
  // where the passer is looking: a CPU QB's eyes, or where you are aiming (your QB faces his aim). Zone defenders with their eyes on him read it.
  qbLook() { const q = this.qb; if (!this.pass || this.thrown || this.carrier !== q || this.scramble) return null; return this.userSide === 'O' ? this.aimAt || null : q.eyes || null; }
  lookStep(dt) {     // how long he has been staring at the same spot (smoothed): the longer, the more the underneath defenders sit on it
    const L = this.qbLook(); if (!L) { this.lookS = null; this.stare = 0; return; }
    if (!this.lookS) { this.lookS = v2(L.x, L.z); this.stare = 0; return; }
    const k = Math.min(1, dt / 0.2), far = Math.hypot(L.x - this.lookS.x, L.z - this.lookS.z) > 4; this.lookS.x += (L.x - this.lookS.x) * k; this.lookS.z += (L.z - this.lookS.z) * k;
    this.stare = far ? Math.max(0, this.stare - dt * 3) : this.stare + dt;
  }
  // progression: primary reads in order, then check-down; pressure speeds it up; sack-avoidance
  qbRead(q) {
    const awr = q.A.awr, op = this.op, sm = (this.oiq || 0.85) - BASE.iq;     // sm: a CPU QB's edge at the higher levels (when you are on defense)
    // the drop sets the clock: quick game is out in ~1 s, a normal read starts after a full drop, deep shots and play action take longer
    if (this.quickGame === undefined) this.quickGame = !op.pa && !op.deep && this.receivers.every(r => !r.deepR);
    const t0 = (op.pa ? 1.75 : op.deep ? 1.55 : this.quickGame ? 0.95 : 1.3) + (80 - awr) / 160 - (this.showB ? 0.3 : 0) - sm * 0.2, rt = (0.5 + (85 - awr) / 200) * (1 - sm * 0.45);     // (showB: they showed blitz, he hurries it out)
    // his eyes: the deep middle at the top of the drop (reading the safeties), then the read he is on (where that man will be), then the checkdown
    if (this.liveT < t0 - 0.3) { q.eyes = v2(lp(this.ballX, 0, 0.5), this.losZ + 15); return; }
    // the read order is set when the reads start (a back who stayed in and then released by then is his checkdown)
    const mkReads = () => { const rs = this.receivers.slice(), keys = Object.keys(op.routes || {}); rs.sort((a, b) => keys.indexOf(a.slot) - keys.indexOf(b.slot)); const check = rs.filter(r => ['RB', 'FB'].includes(r.slot) || /flat|drag|angle|screen/.test(r.routeName || '')); return { main: rs.filter(r => !check.includes(r)).slice(0, 3), check: check.length ? check : rs.slice(-1) }; };
    const RD = this.reads || (this.liveT >= t0 ? (this.reads = mkReads()) : mkReads());
    const idx0 = Math.floor((this.liveT - t0) / rt), main = RD.main, onR = main[Math.max(0, idx0)] || RD.check[0] || main[main.length - 1];
    if (onR && onR.upright()) { const f = this.predictRoute(onR, 0.35); q.eyes = v2(f.x, f.z); }
    if (this.liveT < t0) return;
    const pr = this.rushDist(q), pressured = pr < 1.8, idx = idx0, need = -0.45 - awr / 400, wt = cl(0.3 - awr / 650, 0.12, 0.28);
    if (q.windup || this.D.some(d => d.wrapped)) return;
    // receivers are thrown to in rhythm: at the top of the last break, not while they are still stemming; vertical routes need time to clear.
    // A QB who sees it early (awareness) lets it go just before the break, to where the man will be coming out of it
    const antic = cl((awr - 62) / 110 + sm * 0.25, 0, 0.3);
    const ready = r => { const n = r.route ? r.route.length : 0; if (r.routeName === 'screen' || r.routeName === 'flat') return true; if (r.deepR && this.liveT < 2.05) return false; if (n <= 1) return this.liveT > (r.deepR ? 2.1 : 1.3); if (r.ri >= n - 1) return true;
      if (r.ri === n - 2 && antic > 0 && !r.deepR) { const w = r.route[n - 2]; return Math.hypot(w.x - r.p.x, w.z - r.p.z) < Math.max(0.5, len2(r.vel)) * antic; } return false; };
    // a longer ball hangs in the air, so it needs a bigger window; a QB under duress sees less. He reads the window with an error on every look (mis: less
    // aware, and under pressure, he misjudges more; keep looking and he talks himself into a tight one: the forced ball, the pick). Sharper at the higher levels
    const tryR = (r, th, any) => { if (!r || !r.upright() || (!any && !ready(r))) return false; const o = this.openness(q, r); if (o.d > this.maxThrow(q)) return false; const deepK = Math.max(0, o.d - 15) * 0.2, mis = cl((96 - awr) / 100, 0.05, 0.3) * (pressured ? 1.4 : 1) * cl(1 - sm * 2, 0.3, 1); if (o.open + this.gauss() * mis >= th + deepK) { q.windup = wt; q.windTarget = r; q.throwAnim = 0.45; return true; } return false; };
    if (op.name && /Screen/.test(op.name)) { const s = this.receivers.find(r => r.routeName === 'screen'); if (s && this.liveT > t0 + 0.25 && tryR(s, 0.6)) return; }
    if (idx < this.reads.main.length && !pressured) { if (tryR(this.reads.main[idx], need)) return; }
    if (pressured || idx >= this.reads.main.length) {
      for (const r of this.reads.check) if (tryR(r, pressured ? -0.4 : -0.6, pressured)) return;
      for (const r of this.reads.main) if (tryR(r, pressured ? 0.2 : -0.3, false)) return;
      if (pressured && q.A.spd > 72 && this.r() < 0.025 * (q.A.spd - 60) / 20) { this.scramble = true; this.emit(`${q.name} takes off`, 'info'); return; }
      // nothing there: an aware QB feels the sack coming and throws it away, a raw one holds on and takes it; nobody forces it into coverage
      if (this.liveT > 3.45 || pr < 1.2 - cl((awr - 60) / 200, 0, 0.18)) { if (q.bailT === undefined) q.bailT = this.r() < cl(0.6 + (awr - 75) / 60 + sm * 0.8, 0.12, 0.93) ? 0 : 9;     // (a calm one keeps looking a beat longer)
        if (q.bailT === 0) { q.windup = wt; q.windTarget = 'away'; q.throwAnim = 0.45; } }
    }
  }
  windupStep(q, dt) {
    if (!q.upright() || this.thrown || this.carrier !== q) { q.windup = 0; return; }
    if (this.D.some(d => d.wrapped && d.gripT > 0.12)) { q.windup = 0; q.throwAnim = 0; return; }        // wrapped up: the throw never comes out
    // the defense reads the throwing motion: note where it is going so the nearest defenders can break before the release
    if (!this.windSpot && q.windTarget && q.windTarget.spot) { this.windSpot = v2(q.windTarget.p.x, q.windTarget.p.z); this.windT = this.t; }
    if (!this.windSpot && q.windTarget && q.windTarget !== 'away' && q.windTarget.p) { const r = q.windTarget, d0 = Math.hypot(r.p.x - q.p.x, r.p.z - q.p.z); this.windSpot = this.predictRoute(r, d0 / (q.arm * 0.9) + q.windup); this.windT = this.t; }
    if (!q.handsSeen && q.windTarget !== 'away') { q.handsSeen = true; this.handsUp(q); }
    q.windup -= dt; q.vel.x *= Math.exp(-dt * 6); q.vel.z *= Math.exp(-dt * 6);
    if (q.windup <= 0) { q.windup = 0; if (q.windTarget === 'away') this.throwAway(q); else if (q.windTarget && q.windTarget.spot) this.launchSpot({ x: q.windTarget.p.x, z: q.windTarget.p.z, touch: q.windTarget.touch }); else if (q.windTarget) this.launch(q.windTarget); }
  }
  // the closest free rusher (m): how much time the QB thinks he has (pressureOn below is the 0..1 pressure that shakes his throw)
  rushDist(q) { let m = 99; for (const d of this.D) { if (d.bondBy || !d.upright()) continue; m = Math.min(m, Math.hypot(d.p.x - q.p.x, d.p.z - q.p.z)); } return m; }
  // the window: how far short of the catch point the closest defender still is when the ball gets there, if he breaks on it now
  openness(q, r) { if (!r.upright()) return { open: -9, d: 99, f: v2(r.p.x, r.p.z) }; let d = Math.hypot(r.p.x - q.p.x, r.p.z - q.p.z), T = d / (q.arm * 0.9), f = this.predictRoute(r, T); d = Math.hypot(f.x - q.p.x, f.z - q.p.z); T = d / (q.arm * 0.9); f = this.predictRoute(r, T);
    let open = 99; for (const df of this.D) { if ((df.job === 'rush' && !df.zone) || df.bondBy || !df.upright()) continue; const gx = f.x - df.p.x, gz = f.z - df.p.z, gap = Math.hypot(gx, gz) || 1e-6, vTo = Math.max(0, (df.vel.x * gx + df.vel.z * gz) / gap), run = vTo * Math.min(T, 0.3) + df.vmax * Math.max(0, T - 0.3) * 0.92, o = gap - run; if (o < open) open = o; }
    const edge = Math.abs(f.x) - (FIELD.halfW - 2.5); if (edge > 0) open -= edge * 1.5;      // running out of room at the sideline
    return { open, d, f }; }
  maxThrow(q) { return q.range || cl(q.arm * 2.3, 30, 68); }
  // quick release from awareness (a 50 holds it ~0.07 s longer than a 95)
  windupFor(q) { return cl(0.25 - q.A.awr * 0.0015, 0.1, 0.22); }
  // how far a throw strays: distance, accuracy rating, a throw at the edge of his arm, pressure (awareness keeps him calm), throwing on the move
  throwSigma(q, d, pressure, user, mech) {
    const A = q.A, gen = q.tr.includes('general') ? 0.65 : 1, base = 0.22 + d * 0.03 + Math.max(0, d - 16) * 0.035, strain = 1 + Math.max(0, d / (q.range || 55) - 0.78) * 1.6;
    const press = 1 + pressure * cl(1.95 - A.awr / 100, 0.9, 1.6) * gen * 0.8, mk = mech ? mech.k : 1;
    return base * (q.accK || 0.9) * strain * press * mk * (user ? this.as.throwK : 1);
  }
  // the throw's mechanics at the release: a set platform; on the run, fine in stride toward the target but worse the more it goes across
  // his movement (worst back across his body, with nothing behind it); shoulders not turned to it; a rusher in his face (no step into
  // the throw); a hit as he lets it go (a duck). k scales the scatter, vk the ball speed.
  throwMech(q, L) {
    const dx = L.x - q.p.x, dz = L.z - q.p.z, dm = Math.hypot(dx, dz) || 1, ux = dx / dm, uz = dz / dm, A = q.A, sp = len2(q.vel);
    const mv = cl((sp - 1.2) / Math.max(1, q.vmax - 1.2), 0, 1), along = sp > 0.5 ? (q.vel.x * ux + q.vel.z * uz) / sp : 1, f = q.fwd(), face = f.x * ux + f.z * uz;
    let k = (1 + mv * (0.22 + 0.6 * cl((0.6 - along) / 1.6, 0, 1)) * cl(1.35 - A.tha / 200 - A.awr / 400, 0.5, 1.1)) * (1 + Math.max(0, 0.55 - face) * 0.15), vk = 1 - mv * Math.max(0, -along) * 0.12;
    let lane = 0, hit = null;
    for (const d of this.D) { if (!d.upright()) continue; const ex = d.p.x - q.p.x, ez = d.p.z - q.p.z, ed = Math.hypot(ex, ez) || 1e-6; if (ed > 3) continue;
      const closing = ((d.vel.x - q.vel.x) * -ex + (d.vel.z - q.vel.z) * -ez) / ed;
      if (d.wrapped || d.engaged || (ed < 1.05 && closing > 1.2 && !d.bondBy)) hit = d;
      if (!d.bondBy && (ex * ux + ez * uz) / ed > 0.3) lane = Math.max(lane, 1 - ed / 3); }
    if (lane) { k *= 1 + lane * 0.25; vk *= 1 - lane * 0.08; }
    if (hit) { k *= 2.2; vk *= 0.72; }
    return { k, vk, hit, lane, mv, along };
  }
  pressureOn(q) { let pressure = 0; for (const d of this.D) { if (d.bondBy || !d.upright()) continue; const dd = Math.hypot(d.p.x - q.p.x, d.p.z - q.p.z); if (dd < 3) pressure = Math.max(pressure, 1 - dd / 3); } return pressure; }
  rbPreAI(rb, dt, env) {
    const q = this.qb, op = this.op;
    if (op.delay && this.liveT < 0.9) { locomote(rb, v2(), dt, env); rb.crouchT = 0.3; return; }
    if (this.ball.state !== 'held' || this.carrier !== q) { locomote(rb, v2(), dt, env); return; }
    // from the gun the mesh is already downhill (in front of the QB, at speed); under center it is a softer exchange
    const gun = q.p.z < this.losZ - 3.5, tx = q.p.x + (this.gapX > q.p.x ? 0.55 : -0.55), tz = q.p.z + (gun ? 0.55 : 0.35), dx = tx - rb.p.x, dz = tz - rb.p.z, m = Math.hypot(dx, dz) || 1, cap = rb.vmax * (gun ? 0.95 : 0.88);
    locomote(rb, v2(dx / m * Math.min(cap, m * 4 + 2), dz / m * Math.min(cap, m * 4 + 2)), dt, env); slewHeading(rb, Math.atan2(this.gapX - rb.p.x, this.losZ - rb.p.z), 8, dt);
    if (Math.hypot(rb.p.x - q.p.x, rb.p.z - q.p.z) < 1.2 && this.liveT > 0.1) { this.handed = true; this.carrier = rb; rb.role = 'carrier'; this.ball.state = 'held'; this.kind = 'run'; rb.ballSide = this.gapX > rb.p.x ? -1 : 1;
      for (const d of this.D) d.runRead = this.t + (d.recog + 0.05) * (this.op.pa ? 1.6 : 1); }
  }
  // ball carrier AI: design gap behind the line, then field vision in the open
  runnerAI(c, dt, env) {
    const dirZ = c.unit === 'O' ? 1 : -1, los = this.losZ, inp = c._ai || (c._ai = { juke: false, spin: false, stiff: false, truck: false, x: 0, z: 0 });
    let des;
    const behind = c.unit === 'O' && this.kind === 'run' && c.p.z < los + 0.6 && !this.thrown;
    if (behind && c !== this.qb) { this.readGap(c); const tx = this.holeX, tz = los + 1.5, dx = tx - c.p.x, dz = Math.max(0.6, tz - c.p.z), m = Math.hypot(dx, dz) || 1; des = v2(dx / m * c.vmax, dz / m * c.vmax); }
    else {
      const want = this.o.lateTrail && c.unit === 'O' && (c.p.z - los) > 2;
      c.aiT = (c.aiT || 0) - dt;
      if (c.aiT <= 0 || !c.aiDir) { c.aiT = 0.15; c.aiDir = this.bestLane(c, dirZ, want); }
      des = v2(c.aiDir.x * c.vmax, c.aiDir.z * c.vmax);
    }
    // moves when contact is coming
    const n = this.nearestFoe(c, 2.6, true);
    const sp0 = len2(c.vel), inPath = n && sp0 > 2 && ((n.d.p.x - c.p.x) * c.vel.x + (n.d.p.z - c.p.z) * c.vel.z) / (sp0 * Math.max(0.5, n.dist)) > 0.5, closing = n ? ((n.d.vel.x - c.vel.x) * (c.p.x - n.d.p.x) + (n.d.vel.z - c.vel.z) * (c.p.z - n.d.p.z)) / Math.max(0.5, n.dist) : 0;
    if (n && c.upright() && !(c.moveCd > 0) && !n.d.bondBy && inPath && closing > 1.5 && n.dist > 1.1) {     // a move on the man in his way, coming at him (not on every man near him)
      c.moveCd = 0.3; const A = c.A, skill = (A.awr + A.elu) / 200;
      if (this.r() < 0.28 + 0.3 * skill) { c.moveCd = 0.9;
        const power = (A.btk + A.str) / 2, shift = (A.elu + A.agi) / 2, r = this.r();
        if (shift > power + 4 ? r < 0.7 : r < 0.3) { inp.juke = true; inp.jukeSide = Math.sign((c.p.x - n.d.p.x) * dirZ) || 1; }
        else if (c.posName !== 'QB' && r < 0.85) { if (power > 75 && n.dist < 1.8) inp.truck = true; else inp.stiff = true; }
        else if (A.agi > 78) inp.spin = true;
      }
    }
    this.applyMoves(c, inp, des);
    if (c.jukeT > 0) { des = v2(c.vel.x * 0.55 + c.jukeDir.x * 4.5, c.vel.z * 0.55 + c.jukeDir.z * 4.5); const k = Math.sin(Math.PI * (1 - c.jukeT / 0.24)); c.fakeLean = v2(c.jukeDir.x * 0.28 * k, c.jukeDir.z * 0.28 * k); } else c.fakeLean = v2();
    if (c.spinT > 0) des = v2(c.vel.x * 0.8, c.vel.z * 0.8);
    if (c.bal === 'stumble') des = v2(des.x * 0.55, des.z * 0.55);
    const nw = this.foes(c).filter(d => d.wrapped).length; if (nw) { const k = Math.pow(0.62, nw); des = v2(des.x * k, des.z * k); }
    c.crouchT = c.truckT > 0 ? 0.6 : n && n.dist < 2 ? 0.18 : 0.03;
    { const cap = c.vmax * 0.96, m = len2(des); if (m > cap) des = v2(des.x / m * cap, des.z / m * cap); }     // the ball in one arm costs a little top speed
    locomote(c, des, dt, env); this.faceMove(c, dt, false);
  }
  readGap(c) {
    this.nextGap = this.nextGap || 0; if (this.t < this.nextGap) return; this.nextGap = this.t + 0.12;
    const bx = this.ballX, cands = [this.gapX]; for (const g of Object.values(GAPS)) cands.push(bx + g * YD, bx - g * YD);
    const vis = c.A.awr; let best = this.holeX, bs = -1e9;
    for (const gx of cands) { if (Math.abs(gx) > FIELD.halfW - 1) continue; const px = this.losZ + 0.8; let open = 6;
      for (const d of this.D) { const dd = Math.hypot(d.p.x - gx, d.p.z - px); open = Math.min(open, dd / (d.bondBy ? 2.2 : 1)); }
      const sc = open - Math.abs(gx - c.p.x) * 0.25 + (Math.abs(gx - this.gapX) < 0.5 ? 1.0 : 0) + this.gauss() * (100 - vis) / 50 * BASE.iq / (this.oiq || BASE.iq);
      if (sc > bs) { bs = sc; best = gx; } }
    this.holeX += (best - this.holeX) * 0.35;
  }
  // open-field vision: try headings toward the goal and pick the one with the most room
  bestLane(c, dirZ, wantOOB) {
    // human vision: he sees what is in front of him (and anyone close), and his read is only as good as his awareness/elusiveness
    const fx0 = len2(c.vel) > 1 ? c.vel.x / len2(c.vel) : 0, fz0 = len2(c.vel) > 1 ? c.vel.z / len2(c.vel) : dirZ;
    const foes = this.foes(c).filter(d => { if (!d.upright() || d.bondBy) return false; const ex = d.p.x - c.p.x, ez = d.p.z - c.p.z, dd = Math.hypot(ex, ez); return dd < 3.2 || (ex * fx0 + ez * fz0) > -0.35 * dd; }), prev = c.aiDir; let best = null, bs = -1e9;
    const noise = Math.max(0.1, (96 - (c.A.awr + c.A.elu) / 2) / 60) * (c.unit === this.offUnit ? BASE.iq / (this.oiq || BASE.iq) : 1);     // (a CPU runner against your defense sees it better at the higher levels)
    for (let i = -6; i <= 6; i++) {
      const a = i * 0.24, ux = Math.sin(a), uz = Math.cos(a) * dirZ; let sc = uz * dirZ * 1.6 + (prev ? (ux * prev.x + uz * prev.z) * 0.5 : 0) + this.gauss() * noise;
      for (const tau of [0.35, 0.8]) { const px = c.p.x + ux * c.vmax * tau, pz = c.p.z + uz * c.vmax * tau;
        if (Math.abs(px) > FIELD.halfW - 1.2) sc -= wantOOB ? -2 : 3;
        for (const d of foes) { const m = Math.hypot(d.p.x - px, d.p.z - pz) - d.vmax * tau * 0.95; if (m < 1.8) sc -= (1.8 - m) * (tau < 0.5 ? 1.2 : 0.7); } }
      if (wantOOB) sc += Math.abs(ux) * Math.sign(ux) * Math.sign(c.p.x || 1) * 1.5;
      if (sc > bs) { bs = sc; best = v2(ux, uz); }
    }
    return best || v2(0, dirZ);
  }
  routeAI(r, dt, env) {
    if (!r.upright()) { locomote(r, v2(), dt, env); return; }
    r.crouchT = 0.05; const B = this.ball;
    if (this.playsBall(r)) { this.trackBall(r, dt, env); return; }
    if ((this.thrown && !this.air && this.carrier !== r && this.carrier && this.carrier.unit === 'O') || (this.handed && this.kind === 'run')) { this.blockerAI(r, dt, env); return; }
    if (this.scramble && this.carrier === this.qb) { this.scrambleDrill(r, dt, env); return; }
    if (this.jamRoute(r, dt, env)) return;      // hand fighting with a pressing corner
    let des;
    if (r.ri < r.route.length) {
      const w = r.route[r.ri], dx = w.x - r.p.x, dz = w.z - r.p.z, d = Math.hypot(dx, dz) || 1e-6, nxt = r.route[r.ri + 1], sp = len2(r.vel); let vT = r.vmax;
      if (nxt) { const ax = nxt.x - w.x, az = nxt.z - w.z, am = Math.hypot(ax, az) || 1, cosT = (dx * ax + dz * az) / (d * am), sharp = (r.A.rte - 60) / 40;
        const vBreak = (cosT < 0 ? 3.6 : cosT < 0.5 ? 5.2 : cosT < 0.8 ? 7.2 : r.vmax) * (1 + 0.12 * cl(sharp, -1, 1)); const brake = (sp * sp - vBreak * vBreak) / (2 * 8.5); if (d < brake + 0.6) vT = vBreak; }
      else if (r.settle) vT = Math.min(r.vmax, d * 2.2 + 1);
      des = v2(dx / d * vT, dz / d * vT); if (d < (nxt ? 0.7 : 0.5)) r.ri++;
    } else if (r.settle) { this.settleSpot(r, dt, env); return; }
    else if (r.deepR && r.p.z > FIELD.goalZ - 0.5) { this.findSpace(r, dt, env, FIELD.goalZ + 1, FIELD.goalZ + 8.5); return; }
    else { const n = r.route.length, a = n >= 1 ? r.route[n - 1] : r.p, b0 = n >= 2 ? r.route[n - 2] : (r.start || v2(a.x, a.z - 1)); let ex = a.x - b0.x, ez = a.z - b0.z; const em = Math.hypot(ex, ez) || 1; ex /= em; ez /= em;
      if (Math.abs(r.p.x) > FIELD.halfW - 2 && ex * r.p.x > 0) { ex = 0; ez = 1; }        // out of room: turn upfield along the sideline
      des = v2(ex * r.vmax, ez * r.vmax);                                                   // otherwise keep running the last leg (that is where the QB leads him)
      if (this.liveT > 3.2 && !r.deepR) { this.findSpace(r, dt, env, Math.max(this.losZ + 3, r.p.z - 4), r.p.z + 4); return; } }     // a go / post / fade / seam keeps running: the QB can still put it out in front of him
    locomote(r, this.aroundCarrier(r, des), dt, env); if (len2(r.vel) > 1.5) slewHeading(r, Math.atan2(r.vel.x, r.vel.z), 9, dt);
    if (r.ri >= r.route.length - 1 && this.carrier === this.qb) r.eyes = v2(this.qb.p.x, this.qb.p.z);     // out of his last break: head around for the ball
  }
  settleSpot(r, dt, env) {     // sit in the window, slide away from the closest defender
    r.eyes = v2(this.qb.p.x, this.qb.p.z);
    let px = 0; for (const d of this.D) { const dd = Math.hypot(d.p.x - r.p.x, d.p.z - r.p.z); if (dd < 3.5) px += (r.p.x - d.p.x) / (dd * dd + 0.2); }
    locomote(r, v2(cl(px * 3, -3, 3), 0), dt, env); slewHeading(r, Math.atan2(this.qb.p.x - r.p.x, this.qb.p.z - r.p.z), 6, dt);
  }
  findSpace(r, dt, env, z0, z1) {
    r.fsT = (r.fsT || 0) - dt;
    if (r.fsT <= 0 || !r.fsSpot) { r.fsT = 0.7; let best = null, bs = -1; for (let i = 0; i < 12; i++) { const s = v2(cl(r.p.x + (this.r() - 0.5) * 12, -FIELD.halfW + 1.5, FIELD.halfW - 1.5), lp(z0, z1, this.r())); let m = 99; for (const d of this.D) m = Math.min(m, Math.hypot(d.p.x - s.x, d.p.z - s.z)); if (m > bs) { bs = m; best = s; } } r.fsSpot = best; }
    const dx = r.fsSpot.x - r.p.x, dz = r.fsSpot.z - r.p.z, m = Math.hypot(dx, dz) || 1, sp = Math.min(r.vmax * 0.8, m * 3);
    locomote(r, v2(dx / m * sp, dz / m * sp), dt, env); slewHeading(r, Math.atan2(this.qb.p.x - r.p.x, this.qb.p.z - r.p.z), 6, dt); r.eyes = v2(this.qb.p.x, this.qb.p.z);
  }
  scrambleDrill(r, dt, env) { this.findSpace(r, dt, env, Math.max(this.losZ + 2, this.qb.p.z + 4), this.qb.p.z + 16); }
  // ---------------- blocking ----------------
  blockerAI(b, dt, env) {
    if (!b.upright()) { locomote(b, v2(), dt, env); return; }
    const c = this.carrier;
    if (this.ball.state === 'snap' && b.ol) { locomote(b, v2(0, 0.6), dt, env); b.crouchT = 0.5; return; }
    const passPro = this.pass && !this.thrown && c === this.qb && !this.scramble && !(this.op.name && /Screen/.test(this.op.name) && this.liveT > 1.3);
    if (passPro || (b.asg && b.asg.t === 'draw' && this.liveT < 0.9)) return this.passPro(b, dt, env);
    let t = b.bond;
    if (t) {      // engaged: drive him along the assignment, then away from the runner
      const ax = t.p.x - b.p.x, az = t.p.z - b.p.z, am = Math.hypot(ax, az) || 1;
      let ux = b.asgX || 0, uz = 0.9; if (b.asg && b.asg.t === 'drive') ux = this.kind === 'run' ? (Math.sign(t.p.x - this.holeX) || 1) * 0.7 : ux * 0.2;     // base block: turn him away from the hole
      if (b.asg && (b.asg.t === 'pull' || b.asg.t === 'lead')) ux = Math.sign(t.p.x - this.holeX) || ux;
      if (c && this.bondAge(t) > 0.9) { const awX = t.p.x - c.p.x, awZ = t.p.z - c.p.z, aw = Math.hypot(awX, awZ) || 1; ux = ux * 0.4 + awX / aw * 0.6; uz = uz * 0.4 + awZ / aw * 0.6; }
      const dx = ax / am * 0.55 + ux * 0.45, dz = az / am * 0.55 + uz * 0.45, dm = Math.hypot(dx, dz) || 1;
      locomote(b, v2(dx / dm * 2.3, dz / dm * 2.3), dt, env); b.crouchT = 0.45; slewHeading(b, Math.atan2(ax, az), 6, dt); return;
    }
    if (!b.assign || !b.assign.upright() || b.assign.bondBy || b.assign.wrapped || (b.assign.shedCd > 0 && b.assign.lastShedBy === b)) b.assign = this.pickBlockTarget(b);
    t = b.assign; let tx, tz;
    const a = b.asg || { t: 'drive' };
    if (a.t === 'pull' && this.liveT < 0.95) { tx = b.p.x + this.sideX * 5.5; tz = this.losZ - 1.1; }
    else if (t) { const rc = c || this.qb, dz = rc.p.z - t.p.z, dx = rc.p.x - t.p.x, dm = Math.hypot(dx, dz) || 1; tx = t.p.x + dx / dm * 0.5; tz = t.p.z + dz / dm * 0.5; if (t.p.z > b.p.z) tz = Math.max(tz, b.p.z + 0.25); }
    else { const rc = c || this.qb; tx = rc.p.x + this.sideX * 1.5; tz = rc.p.z + 3; }
    const mx = tx - b.p.x, mz = tz - b.p.z, mm = Math.hypot(mx, mz) || 1, sp = Math.min(b.vmax, mm * 4);
    locomote(b, this.aroundCarrier(b, v2(mx / mm * sp, mz / mm * sp)), dt, env); b.crouchT = t && mm < 3 ? 0.42 : 0.15;
    if (t) slewHeading(b, Math.atan2(t.p.x - b.p.x, t.p.z - b.p.z), 7, dt); else if (len2(b.vel) > 1) slewHeading(b, Math.atan2(b.vel.x, b.vel.z), 7, dt);
  }
  bondAge(d) { return d.bondT || 0; }
  // technique-aware target choice (zone/reach go playside, down blocks go inside, climb goes to the second level)
  pickBlockTarget(b) {
    const a = b.asg || { t: 'drive', d: 0 }, sX = b.asgX || 0, rc = this.carrier || this.qb; let best = null, bv = 1e9;
    for (const d of this.D) {
      if (!d.upright() || d.bondBy || d.wrapped || (d.shedCd > 0 && d.lastShedBy === b)) continue;
      const lat = d.p.x - b.p.x, fw = d.p.z - b.p.z; if (fw < (a.t === 'ret' ? -4 : -2.2) || fw > (a.t === 'stalk' || a.t === 'lead' || a.t === 'ret' ? 25 : 9)) continue;
      let ok = true, sc = Math.hypot(lat, fw);
      if (a.t === 'drive') ok = Math.abs(lat) < 2.2 || !d.dl;
      else if (a.t === 'zone' || a.t === 'reach') { ok = lat * sX > -0.8 && lat * sX < 3.2; sc += lat * sX < 0 ? 2 : 0; }
      else if (a.t === 'down') ok = lat * sX > 0.2 && lat * sX < 3.6;
      else if (a.t === 'climb') { ok = !d.dl; sc = Math.abs(lat) + fw * 0.3; }
      else if (a.t === 'ret') { ok = true; sc = Math.hypot(lat, fw) + Math.hypot(d.p.x - rc.p.x, d.p.z - rc.p.z) * 0.25; }
      else if (a.t === 'stalk') { ok = d.posName === 'CB' || d.posName === 'S' || d.job === 'man' || d.job === 'zone'; sc = Math.hypot(lat, fw) + Math.hypot(d.p.x - rc.p.x, d.p.z - rc.p.z) * 0.15; }
      else if (a.t === 'lead' || a.t === 'pull') { sc = Math.hypot(d.p.x - this.holeX, d.p.z - this.losZ) * 1.2 + Math.hypot(lat, fw) * 0.4; ok = !d.dl || Math.abs(d.p.x - this.holeX) < 3; }
      if (!ok) continue; if (d.p.z > this.losZ + 3.5 && a.t !== 'climb' && a.t !== 'stalk' && a.t !== 'lead') sc += 3;
      if (this.O.some(o => o !== b && o.assign === d)) sc += 4;
      if (sc < bv) { bv = sc; best = d; }
    }
    if (!best && a.t !== 'climb' && a.t !== 'stalk') return this.pickBlockTarget(Object.assign(Object.create(Object.getPrototypeOf(b)), b, { asg: { t: 'climb', d: 0 } }));
    return best;
  }
  passPro(b, dt, env) {
    const q = this.qb, los = this.losZ, go = (x, z, cap) => { const mx = x - b.p.x, mz = z - b.p.z, mm = Math.hypot(mx, mz); const sp = Math.min(cap, mm * 5); locomote(b, this.aroundCarrier(b, mm > 0.04 ? v2(mx / mm * sp, mz / mm * sp) : v2()), dt, env); };
    if (this.ball.state === 'snap') { const inLane = !b.ol && Math.abs(b.p.x - q.p.x) < 0.9 && b.p.z < q.p.z;      // a back lined up right behind the QB clears the drop lane first
      locomote(b, inLane ? v2((Math.sign(b.p.x - q.p.x) || this.sideX || 1) * 3.2, 0) : v2(0, -0.5), dt, env); b.crouchT = 0.5; return; }
    if (b.bond) { const t = b.bond, ux = q.p.x - t.p.x, uz = q.p.z - t.p.z, m = Math.hypot(ux, uz) || 1; go(t.p.x + ux / m * 0.72, t.p.z + uz / m * 0.72, 4); b.crouchT = 0.5; slewHeading(b, Math.atan2(-ux, -uz), 6, dt); return; }
    let t = b.passT;
    if (t && ((t.bondBy && t.bondBy !== b) || !t.upright() || t.p.z < q.p.z - 1 || (t.shedCd > 0 && t.lastShedBy === b))) t = null;
    if (!t) { let best = null, bd = 1e9; for (const d of this.D) { if (d.job !== 'rush' || d.bondBy || !d.upright()) continue; const lat = Math.abs(d.p.x - b.p.x); if (lat > (b.ol ? 3.2 : 5)) continue; if (this.O.some(o => o !== b && o.passT === d && !o.bond)) continue; const dd = Math.hypot(d.p.x - b.p.x, d.p.z - b.p.z) + lat * 1.8; if (dd < bd) { bd = dd; best = d; } } t = best; }
    // passing off a twist: a lineman whose man crosses out of his area while another rusher comes into it takes the new man (the one now
    // threatening his gap), a beat sooner the more aware he is. A line that just chases its first man gives up the looper.
    if (t && b.ol && this.liveT > 0.25 + (85 - b.A.awr) / 220) { const hx = b.homeX ?? (b.homeX = b.p.x);
      if (Math.abs(t.p.x - hx) > 2) { let alt = null, ad = 99; for (const d of this.D) { if (d === t || d.job !== 'rush' || d.bondBy || !d.upright() || Math.abs(d.p.x - hx) > 1.7 || d.p.z > this.losZ + 3) continue; const dd = Math.hypot(d.p.x - b.p.x, d.p.z - b.p.z); if (dd < ad) { ad = dd; alt = d; } } if (alt) t = alt; } }
    b.passT = t;
    if (!t && b.ol && this.liveT > 0.35) { let h = null, hd = 2.8; for (const d of this.D) { if (!d.bondBy || d.bondBy === b || d.helper) continue; const dd = Math.hypot(d.p.x - b.p.x, d.p.z - b.p.z); if (dd < hd) { hd = dd; h = d; } }
      if (h) { h.helper = b; b.help = h; const side = Math.sign(h.p.x - q.p.x) || 1; go(h.p.x - side * 0.55, h.p.z - 0.65, 4); b.crouchT = 0.5; return; } }
    if (!t && !b.ol && b.role === 'pp' && this.liveT > 1.3) { b.role = 'route'; b.routeName = 'flat'; this.buildRoute(b); this.receivers.push(b);   // nobody came: release to the flat
      // the defender with eyes on the backfield picks him up: a spy / hook player in man, the nearest underneath zone defender otherwise
      const pk = this.D.filter(x => x.upright() && !x.bondBy && !x.qbSpy && (x.job === 'spy' || (x.zone && !x.zone.deep) || (x.job === 'rush' && !x.dl && Math.hypot(x.p.x - b.p.x, x.p.z - b.p.z) < 5))).sort((a, c2) => Math.hypot(a.p.x - b.p.x, a.p.z - b.p.z) - Math.hypot(c2.p.x - b.p.x, c2.p.z - b.p.z))[0];
      if (pk && (pk.job === 'spy' || pk.job === 'rush')) { pk.job = 'man'; pk.cover = b; pk.cush = 1.5; }
      return; }
    if (t) { const ux = q.p.x - t.p.x, uz = q.p.z - t.p.z, m = Math.hypot(ux, uz) || 1; let sx = t.p.x + ux / m * 1.0, sz = t.p.z + uz / m * 1.0;
      if (t.edge && t.rushMove === 'speed') { sx = t.p.x + (q.p.x - t.p.x) * 0.12; sz = Math.min(sz, t.p.z - 0.6); }
      sz = cl(sz, q.p.z + 0.9, los + 0.2); go(sx, sz, b.vmax); b.crouchT = 0.45; slewHeading(b, Math.atan2(t.p.x - b.p.x, t.p.z - b.p.z), 7, dt); }
    else if (b.ol) { go((b.homeX ?? (b.homeX = b.p.x)) * 0.85 + this.ballX * 0.15, los - 1.4, 3); b.crouchT = 0.4; slewHeading(b, 0, 5, dt); }
    else {     // a back with nobody to block yet sets up beside the QB's launch point, never in his drop lane
      const hx = b.homeX ?? (b.homeX = b.p.x), sd = Math.abs(hx - q.p.x) > 0.4 ? Math.sign(hx - q.p.x) : (this.sideX || 1);
      go(q.p.x + sd * 1.45, Math.min(los - 1.6, q.p.z + 1.0), 3.5); b.crouchT = 0.4; slewHeading(b, 0, 5, dt); }
  }

  // ---------------- defense AI ----------------
  defenderAI(d, dt, env) {
    d.shedCd = Math.max(0, (d.shedCd || 0) - dt);
    const c = this.carrier;
    if (c && c.unit === 'D' && c !== d && this.ball.state === 'held') return this.escortAI(d, dt, env);
    if (!d.upright() || d.wrapped || d.lungeT > 0 || d.bondBy || d.engaged) return this.pursueAI(d, dt, env, d.fit);
    if (this.ball.state === 'snap') { locomote(d, v2(), dt, env); return; }
    if (this.air) { if (this.t - this.throwT > (d.react || 0.25)) return this.ballAI(d, dt, env); return this.coverAI(d, dt, env); }
    if (this.ball.state === 'loose') return this.looseAI(d, dt, env);
    const qbHolds = this.pass && !this.thrown && c === this.qb && !this.qbRun;
    if (qbHolds) {
      const crossed = c.p.z > this.losZ + 0.5 || this.scramble, dq = Math.hypot(c.p.x - d.p.x, c.p.z - d.p.z);
      if (crossed && (!d.dl || d.job === 'spy' || dq < 6)) { if (!d.scrT) d.scrT = this.t + d.react; if (this.t > d.scrT) return this.pursueAI(d, dt, env, this.scrFit(d)); }
      // out of the pocket and still behind the line he can still throw, so the coverage holds; but the spy comes as soon as he heads upfield,
      // and an underneath defender near his path comes up to meet him once he is about to cross
      if (this.qbOutT && !crossed && d.job !== 'rush' && (!d.dl || d.job === 'spy') && this.iq > 0) {
        if (d.job === 'spy' && this.t > this.qbOutT + d.react * 0.6 && c.vel.z > 1.2 && c.p.z > this.losZ - 4) return this.pursueAI(d, dt, env, 'attack');
        // (ex: the higher levels see the scramble coming sooner and come up from further off; 0 at the base level and CPU vs CPU)
        const ex = Math.max(0, this.iq - BASE.iq), vzK = 2 - 2.2 * ex, zK = 1.4 + 3 * ex;
        if (d.zone && !d.zone.deep && dq < 9 + 4 * this.iq + 10 * ex && c.vel.z > vzK && c.p.z > this.losZ - zK && this.t > this.qbOutT + d.react) return this.pursueAI(d, dt, env, 'attack');
        if (d.zone && d.zone.deep && ex > 0.2 && dq < 16 && c.vel.z > vzK + 0.5 && c.p.z > this.losZ - 1 && this.t > this.qbOutT + d.react + 0.25) return this.pursueAI(d, dt, env, 'alley');     // (Legend, All-Pro: the safety comes down for him too)
        if (d.job === 'man' && (this.scoutK > 0.3 || ex > 0.1) && dq < 8 + 12 * ex && c.vel.z > vzK && c.p.z > this.losZ - 1.2 - 2 * ex && this.t > this.qbOutT + d.react) return this.pursueAI(d, dt, env, 'attack');     // scouted: a man defender near his path peeks and comes up too
      }
      if (this.op.pa && this.liveT < 0.6 && !d.dl && d.job !== 'rush' && (d.posName === 'LB' || d.posName === 'S')) { locomote(d, v2(-this.sideX * 1.5 * (d.A.awr < 70 ? 1 : 0.3), -1.8 * (d.A.awr < 70 ? 1 : 0.3)), dt, env); return; }
      if (d.job === 'rush') return this.rushAI(d, dt, env);
      const W = this.windSpot;
      if (W && this.t - this.windT > d.react * 0.8 + (80 - d.A.awr) / 400) { const wx = W.x - d.p.x, wz = W.z + 0.7 - d.p.z, wm = Math.hypot(wx, wz) || 1;
        if (wm < 13) { const sp = wm > 1 ? d.vmax : wm * 3; locomote(d, v2(wx / wm * sp, wz / wm * sp), dt, env); slewHeading(d, Math.atan2(wx, wz), 8, dt); d.crouchT = 0.08; return; } }
      if (d.job === 'spy') return this.spyAI(d, dt, env);
      return this.coverAI(d, dt, env);
    }
    // run (or catch made): read, fit, pursue
    if (d.gapAim != null && !this.handed && this.kind === 'run' && !this.qbRun && d.p.z > this.losZ - 0.4) return this.rushAI(d, dt, env, false);     // a gap blitz on a run: he shoots it
    // a draw shows pass first: the rush goes upfield and the linebackers drop until they see the handoff
    if (!this.handed && this.kind === 'run' && !this.qbRun && (this.op.scheme === 'draw' || this.op.delay)) return d.job === 'rush' || d.dl ? this.rushAI(d, dt, env, false) : this.coverAI(d, dt, env);
    if (!this.handed && this.kind === 'run' && !this.qbRun) {     // mesh point: linebackers flow with the backfield, line attacks gaps
      if (d.dl) return this.rushAI(d, dt, env, true);
      if (this.t > (d.flowT || (d.flowT = this.t + d.recog * 0.8))) return this.flowAI(d, dt, env);
      return d.job === 'man' || d.job === 'zone' ? this.coverAI(d, dt, env) : this.flowAI(d, dt, env);
    }
    const readAt = d.runRead || (d.runRead = this.t + (this.catchT ? 0.12 : d.recog));
    if (this.t < readAt) { if (this.catchT) { locomote(d, v2(d.vel.x * 0.97, d.vel.z * 0.97), dt, env); return; }   // the beat after a catch: he carries his momentum, he doesn't go back to his zone
      return d.job === 'rush' ? this.rushAI(d, dt, env, true) : this.coverAI(d, dt, env); }
    // after a catch there are no run fits: everyone runs to the ball; a deep safety still keeps the top on (alley) until he is close
    if (!d.fit) d.fit = this.catchT ? (d.posName === 'S' && (d.p.z - c.p.z) > 6 ? 'alley' : 'attack') : this.assignFit(d);
    return this.pursueAI(d, dt, env, d.fit);
  }
  // run-fit roles once the run is read: edge keeps contain, safeties fill the alley, backside watches the cutback
  assignFit(d) {
    const c = this.carrier; if (!c) return 'attack'; const dirZ = c.unit === 'O' ? 1 : -1;
    if (c.unit !== 'O') return 'attack';
    // playside: where the ball is going (his run, or the design when he is still square), not just which side of the ball he happens to be on
    const ps = Math.abs(c.vel.x) > 1.5 ? Math.sign(c.vel.x) : Math.abs(c.p.x - this.ballX) > 1.5 ? Math.sign(c.p.x - this.ballX) : (this.sideX || 1);
    if (!this.fits) {
      this.fits = new Map();
      const front = this.D.filter(x => x.upright() && Math.abs(x.p.z - this.losZ) < 7 && x.posName !== 'S');
      const playEdge = front.filter(x => (x.p.x - this.ballX) * ps > 0).sort((a, b) => (b.p.x - a.p.x) * ps)[0];
      const backEdge = front.filter(x => (x.p.x - this.ballX) * ps < 0).sort((a, b) => (a.p.x - b.p.x) * ps)[0];
      if (playEdge) { this.fits.set(playEdge, 'contain'); playEdge.cSide = ps; } if (backEdge) { this.fits.set(backEdge, 'cutback'); backEdge.cSide = -ps; }
      const saf = this.D.filter(x => x.posName === 'S').sort((a, b) => b.p.z - a.p.z); if (saf[0]) this.fits.set(saf[0], 'alley'); if (saf[1]) this.fits.set(saf[1], 'alley');
      for (const x of this.D) if (x.posName === 'LB' && !this.fits.has(x)) this.fits.set(x, 'fill');
    }
    return this.fits.get(d) || 'attack';
  }
  escortAI(d, dt, env) {     // after a takeaway: get between the returner and the nearest chaser
    const c = this.carrier; if (!d.upright()) { locomote(d, v2(), dt, env); return; }
    let best = null, bd = 1e9; for (const o of this.O) { if (!o.upright()) continue; const dc = Math.hypot(o.p.x - c.p.x, o.p.z - c.p.z), de = Math.hypot(o.p.x - d.p.x, o.p.z - d.p.z); if (de > 12) continue; const v = de + dc * 0.6; if (v < bd) { bd = v; best = o; } }
    let tx, tz; if (best) { const ux = c.p.x - best.p.x, uz = c.p.z - best.p.z, m = Math.hypot(ux, uz) || 1; tx = best.p.x + ux / m * 0.8; tz = best.p.z + uz / m * 0.8; } else { tx = c.p.x + (d.p.x - c.p.x) * 0.5; tz = c.p.z - 3; }
    const dx = tx - d.p.x, dz = tz - d.p.z, m = Math.hypot(dx, dz) || 1; locomote(d, v2(dx / m * Math.min(d.vmax, m * 4), dz / m * Math.min(d.vmax, m * 4)), dt, env); d.crouchT = 0.35; if (len2(d.vel) > 1) slewHeading(d, Math.atan2(d.vel.x, d.vel.z), 7, dt);
  }
  flowAI(d, dt, env) {     // read-step with the backfield, stay square, don't overrun
    const rb = this.O.find(p => p.role === 'rb') || this.qb, tx = lp(d.p.x, this.gapX, 0.5), tz = Math.max(this.losZ + 2.5, d.p.z - 1);
    const dx = tx - d.p.x, dz = tz - d.p.z, m = Math.hypot(dx, dz) || 1, sp = Math.min(d.vmax * (0.55 + 0.35 * Math.max(0, this.iq - BASE.iq)), m * 2.5);     // (the higher levels flow to it faster)
    locomote(d, v2(dx / m * sp, dz / m * sp), dt, env); d.crouchT = 0.35; slewHeading(d, Math.atan2(rb.p.x - d.p.x, rb.p.z - d.p.z), 6, dt); d.eyes = v2(rb.p.x, rb.p.z);
  }
  rushAI(d, dt, env, runRead) {
    const q = this.carrier && this.carrier.unit === 'O' ? this.carrier : this.qb, dx = q.p.x - d.p.x, dz = q.p.z - d.p.z, dist = Math.hypot(dx, dz) || 1;
    if (dist < 2.4) return this.pursueAI(d, dt, env, 'attack');
    let tx = q.p.x, tz = q.p.z;
    const side = Math.sign(d.p.x - this.ballX) || 1, qs = Math.sign(q.p.x - this.ballX);
    if (runRead) { tx = lp(d.p.x, this.carrier.p.x, 0.35); tz = this.losZ - 0.6; }      // play the gap, don't fly upfield past the run
    else if (this.qbOutT && this.pass && this.iq > 0) {     // he is out of the pocket: take the angle that cuts him off (don't chase his back); the edge on his side stays outside him
      const iq = Math.min(1, this.iq), lead = cl(dist / d.vmax, 0, 0.9) * (0.4 + 0.5 * iq); tx = q.p.x + q.vel.x * lead; tz = q.p.z + q.vel.z * lead;
      // still between him and the line: he has to come to the line sometime, so beat him to where he will hit it (run along the line, don't chase his back)
      if (d.p.z > q.p.z + 0.5) { const tL = cl((this.losZ - q.p.z) / Math.max(2.5, q.vel.z + 1.5), 0, 1.2); tx = lp(tx, q.p.x + q.vel.x * tL, iq); tz = lp(tz, Math.max(q.p.z + 1, this.losZ - 0.3), iq); }
      if (d.edge && side === qs && (d.p.x - q.p.x) * side > -0.5) { tx = side > 0 ? Math.max(tx, q.p.x + 1.3) : Math.min(tx, q.p.x - 1.3); tz = Math.max(tz, q.p.z + 0.8); } }
    else if (d.edge && d.contain && d.p.z > q.p.z + 0.6) { tx = q.p.x + side * 1.8; tz = q.p.z + 0.7; }     // contain rush: squeeze the pocket from outside, never rush past his depth (a QB who runs gets out the back door)
    else if (d.edge && d.rushMove === 'speed' && d.p.z > q.p.z + 1.2) { const out = Math.sign(d.p.x - q.p.x) || 1; tx = q.p.x + out * 2.4; tz = q.p.z - 0.4; }
    if (d.gapAim != null && d.p.z > this.losZ - 0.4) { tx = d.gapAim; tz = this.losZ - 1.1; }      // a gap blitz: through his gap first, then to the ball
    const stn = d.stunt; if (stn && !runRead && this.pass && this.liveT < stn.until && !this.qbOutT && d.p.z > q.p.z + 1) {     // the twist (planStunt)
      if (stn.k === 'pen') { tx = stn.x; tz = this.losZ - 1.2; } else if (this.liveT < stn.wait) { tx = d.p.x; tz = this.losZ + 0.2; } else { tx = stn.x; tz = this.losZ - 1.5; } }
    const mx = tx - d.p.x, mz = tz - d.p.z, mm = Math.hypot(mx, mz) || 1, sp = runRead ? Math.min(d.vmax, mm * 3 + 1) : d.vmax;
    locomote(d, v2(mx / mm * sp, mz / mm * sp), dt, env); d.crouchT = this.liveT < 0.6 ? 0.45 : 0.25; slewHeading(d, Math.atan2(dx, dz), 8, dt); d.eyes = v2(q.p.x, q.p.z);
  }
  // after he crosses the line: deep men keep the top on (alley) until they are close, everyone else runs to him on the team pursuit plan
  scrFit(d) { const q = this.qb; return (d.zone && d.zone.deep) || d.job === 'deep' || (d.posName === 'S' && d.p.z - q.p.z > 9) ? 'alley' : 'attack'; }
  // where a QB out of the pocket will hit the line if he keeps going (he has to come up sometime): the point the spy, the rushers and the zones all work toward
  qbCross() { const q = this.qb, tL = cl((this.losZ - q.p.z) / Math.max(2.5, q.vel.z + 1.5), 0, 1.2); return cl(q.p.x + q.vel.x * tL, -FIELD.halfW + 1, FIELD.halfW - 1); }
  // the spy mirrors the QB a few yards off the line, a step inside him, and leads his drift; once the QB is out of the pocket he works to where the QB will hit the line
  spyAI(d, dt, env) { const q = this.qb, iq = Math.min(1, this.iq || 0.85), tx = this.qbOutT ? lp(q.p.x, this.qbCross(), iq) : q.p.x + (q.vel.x * 0.35 - Math.sign(q.p.x - this.ballX) * 0.6) * iq, tz = Math.max(this.losZ + 4 - 0.8 * iq, q.p.z + 6.5), dx = tx - d.p.x, dz = tz - d.p.z, m = Math.hypot(dx, dz) || 1, sp = Math.min(d.vmax, m * 2.5);
    locomote(d, v2(dx / m * sp, dz / m * sp), dt, env); d.crouchT = 0.3; slewHeading(d, Math.atan2(q.p.x - d.p.x, q.p.z - d.p.z), 6, dt); d.eyes = v2(q.p.x, q.p.z); }
  coverAI(d, dt, env) {
    if ((d.hfOn || d.hfRec > this.t) && this.jamCover(d, dt, env)) return;     // pressing his man at the line
    const los = this.losZ, k = Math.min(1, dt / (d.react + 0.05));
    const lagged = r => { d.seenV.x += (r.vel.x - d.seenV.x) * k; d.seenV.z += (r.vel.z - d.seenV.z) * k; return d.seenV; };
    let tx, tz, track = null;
    if (d.job === 'deep') { let deepest = null; for (const r of this.receivers) if (!deepest || r.p.z > deepest.p.z) deepest = r; tx = deepest ? lp(0, deepest.p.x, 0.6) : 0; tz = Math.max(los + 13, deepest ? deepest.p.z + 5 : 0); }
    else if (d.bracket && d.cover) { const r = d.cover, v = lagged(r); tx = r.p.x + v.x * 0.3 + (r.p.x > this.ballX ? -1.1 : 1.1); tz = Math.max(r.p.z + 3.4 + Math.max(0, v.z) * 0.3, los + 7); track = r; }     // the double: over the top of their best man, a step inside
    else if (d.job === 'man' && d.cover) {
      const r = d.cover, v = lagged(r), inside = r.p.x > this.ballX ? -0.55 : 0.55, depth = r.p.z - los;
      if (d.cush === undefined) d.cush = cl(d.p.z - r.p.z, 1, 5);
      const tight = (d.A.mcv - r.A.rte) / 40 + (d.jump || 0) * 0.4 + (d.tr.includes('shutdown') ? 0.3 : 0) - (r.tr.includes('deep') && r.vel.z > 6 ? 0.3 : 0);
      // the cushion is respect for the vertical: a receiver who is not threatening downfield (screen, flat, swing, under the line) gets closed on
      const vert = !this.pass || (this.op.pa && this.liveT < 0.9) || (v.z > 2.2 && depth > -0.5), cush = vert ? cl(d.cush - Math.max(0, depth) * 0.5 - tight * 0.45, 0.7, d.cush) : cl(1.4 - tight * 0.3, 0.8, 1.6);
      tx = r.p.x + v.x * 0.3 + (vert ? inside : 0); tz = vert ? Math.max(r.p.z + cush, r.p.z + v.z * 0.3 + 0.9) : Math.max(r.p.z + cush, Math.min(this.losZ + 0.6, r.p.z + 3)); track = r;
      // a smarter cover man (the higher levels) reads the stem: coming up on the break he is already leaning into the next leg (undercutting it)
      const ant = this.pass && r.route && r.ri < r.route.length - 1 ? cl((this.iq - BASE.iq) * 0.9, 0, 0.4) * cl(d.A.mcv / 80, 0.6, 1.15) : 0;
      if (ant > 0) { const w = r.route[r.ri], nx = r.route[r.ri + 1], wd = Math.hypot(w.x - r.p.x, w.z - r.p.z); if (wd < 3) { const ax = nx.x - w.x, az = nx.z - w.z, am = Math.hypot(ax, az) || 1, k = ant * 2.2 * (1 - wd / 3); tx += ax / am * k; tz += az / am * k; } }
      d.eyes = v2(r.p.x, r.p.z + 0.5);
    } else if (d.zone) {
      const lx = d.zone.x, lz = d.zone.z, deep = d.zone.deep, rad = deep ? 16 : 10.5 + (d.A.zcv - 60) / 10;
      // deep defenders own a slice of the field (half or third): the deepest route in it that has cleared 7 yards is theirs
      const nDeep = this.D.filter(x => x.zone && x.zone.deep).length, slice = nDeep <= 1 ? 99 : nDeep === 2 ? FIELD.halfW + 2 : FIELD.halfW * 0.72;
      let threat = null, best = -1e9;
      for (const r of this.receivers) { if (!r.upright()) continue; const dd = Math.hypot(r.p.x - lx, r.p.z - lz);
        if (deep) { if (Math.abs(r.p.x - lx) > slice || r.p.z - los < 6.4) continue; } else if (dd > rad) continue;
        const sc = deep ? r.p.z + (r.vel.z > 4 ? 3 : 0) - Math.abs(r.p.x - lx) * 0.15 : -dd; if (sc > best) { best = sc; threat = r; } }
      tx = lx + (this.qb.p.x - this.ballX) * 0.2; tz = lz;
      if (threat) { const v = lagged(threat), w = deep ? 0.7 : cl(0.82 + (d.A.zcv - 70) / 150, 0.7, 0.95); tx = lx + (threat.p.x + v.x * 0.3 - lx) * w; tz = lz + (threat.p.z + v.z * 0.3 - lz) * w;
        if (deep) { const cush = 2.6 + (d.A.zcv - 70) / 40 + Math.max(0, threat.vel.z) * 0.25; tz = Math.max(tz, threat.p.z + cush); } track = threat; }
      // the QB is out of the pocket: underneath defenders stop carrying routes deep (the safeties have them) and shade to his side, eyes on him
      if (!deep && this.qbOutT && this.pass && !this.thrown && this.iq > 0) { const iq = Math.min(1, this.iq); tz = Math.min(tz, lz + 2.5 - 1.5 * iq); tx = lp(tx, this.qbCross(), 0.35 * iq); }
      else if (deep && this.qbOutT && this.pass && !this.thrown && this.iq > 0) tx = lp(tx, this.qbCross(), 0.3 * Math.min(1, this.iq));     // and the deep man on his side stays over the top of him instead of chasing a route away
      // eyes on the QB: he reads where the passer is looking, and the longer the stare the more he sits on that throw. Underneath he steps
      // into the throwing lane at his own depth; deep he gets over the top of it. (A smarter defense, the higher levels, reads it sooner and harder.)
      d.eyes = v2(this.qb.p.x, this.qb.p.z);
      const L = this.lookS; if (L && this.stare > 0.1 && !this.qbOutT && this.pass && !this.thrown) {
        const rd = cl((this.iq - BASE.iq) * 1.6, 0, 0.8) * cl(d.A.awr / 82, 0.6, 1.15) * sstep(0.1, 0.6, this.stare), dl = Math.hypot(L.x - lx, L.z - lz), q = this.qb;
        if (rd > 0 && dl < (deep ? 15 : 10)) {
          if (deep) { tx = lp(tx, L.x, rd * 0.5); tz = Math.max(tz, lp(tz, L.z + 3, Math.min(1, rd * 1.5))); }
          else { const ux = L.x - q.p.x, uz = L.z - q.p.z, um = Math.hypot(ux, uz) || 1, s = cl(((d.p.x - q.p.x) * ux + (d.p.z - q.p.z) * uz) / um, 2, um), px = q.p.x + ux / um * s, pz = q.p.z + uz / um * s; tx = lp(tx, px, rd); tz = lp(tz, pz, rd * 0.8); } } }
    } else { tx = this.qb.p.x; tz = los + 5; d.eyes = v2(this.qb.p.x, this.qb.p.z); }
    if (d.job === 'deep') d.eyes = v2(this.qb.p.x, this.qb.p.z);
    const ex = tx - d.p.x, ez = tz - d.p.z, em = Math.hypot(ex, ez), sp = Math.min(d.vmax, em * 2.8 + (track ? len2(d.seenV) * 0.95 : 0));
    locomote(d, em > 0.05 ? v2(ex / em * sp, ez / em * sp) : v2(), dt, env); d.crouchT = 0.2;
    const vel = len2(d.vel), away = d.vel.z > 3.5;
    if (away && vel > 4.5) slewHeading(d, Math.atan2(d.vel.x, d.vel.z), 8, dt); else slewHeading(d, Math.atan2(this.qb.p.x - d.p.x, this.qb.p.z - d.p.z), 6, dt);
  }
  ballAI(d, dt, env) {
    const L = this.ball.land, dx = L.x - d.p.x, dz = L.z - d.p.z, m = Math.hypot(dx, dz) || 1, eta = this.ball.T - this.ball.t;
    if (m > 18 || (d.job === 'rush' && m > 8)) return d.job === 'rush' ? this.pursueAI(d, dt, env, 'attack') : this.coverAI(d, dt, env);
    // drive on the ball flat out, aiming just downfield of the catch point: contest it, or be there to stop the run after it
    const tx2 = L.x - d.p.x, tz2 = L.z + 0.9 - d.p.z, m2 = Math.hypot(tx2, tz2) || 1, sp = m2 > 1.2 ? d.vmax : Math.min(d.vmax, m2 * 3);
    locomote(d, v2(tx2 / m2 * sp, tz2 / m2 * sp), dt, env); slewHeading(d, Math.atan2(dx, dz), 8, dt); d.crouchT = 0.05; d.eyes = v2(this.ball.p.x, this.ball.p.z);
    // at the catch point: get a hand on it (and go up for it if the receiver does)
    // (no roll: he swings when he reads it getting there, a poorly aware man a beat early; the hands reach it or they don't, see airStep)
    if (eta < 0.2 + Math.max(0, 80 - (d.A.awr || 60)) / 300 && m < 1.7 && !d.swatTry && d.upright()) { d.swatTry = true; d.swatT = 0.38; this.act(d, 'swat'); if (this.ball.high && m < 1.3) this.jump(d); }
  }
  // a jump: airborne for half a second, height from his jumping rating
  jump(p) { if (p.jumpT > 0 || !p.upright()) return; p.jumpT = 0.52; p.jumpH = cl(0.28 + ((p.A.jmp || 60) - 50) / 220, 0.2, 0.55); if (!(p.act && this.t - p.act.t0 < 0.05)) this.act(p, 'jump'); }
  // the passer starts his throw: a rusher in front of him who sees it (facing him, the ball on his side) gets his hands up, and goes up
  // if he is free; whether it is batted is the ball's path against his hands (airStep)
  handsUp(q) {
    const T = q.windTarget, tx = T && T.p ? T.p.x : q.p.x, tz = T && T.p ? T.p.z : q.p.z + 10, ux = tx - q.p.x, uz = tz - q.p.z, um = Math.hypot(ux, uz) || 1;
    for (const d of this.D) { if (!d.upright() || !(d.job === 'rush' || d.dl)) continue; const ex = d.p.x - q.p.x, ez = d.p.z - q.p.z, ed = Math.hypot(ex, ez) || 1e-6;
      if (ed > 2.6 || (ex * ux + ez * uz) / (ed * um) < 0.55 || this.facing(d, q) < 0.4) continue;
      d.swatT = 0.45; this.act(d, 'swat', { bat: true }); if (!d.bondBy && ed < 2.2 && (d.A.awr || 60) + (d.A.jmp || 60) > 110) this.jump(d); }
  }
  // receivers play the ball: time the run to where it comes down, attack it on its line, eyes and hands to it, go up when it is contested
  playsBall(r) { const B = this.ball; if (!this.air || !B.land || !r.upright() || r.ol || r === this.qb) return false; if (B.target === r) return true; const eta = Math.max(0.05, B.T - B.t), dl = Math.hypot(B.land.x - r.p.x, B.land.z - r.p.z); if (eta < 1.4 && dl < 4.5) return true;
    if (r.deepR && !B.away && (B.land.z - r.p.z) > -2 && Math.abs(B.land.x - r.p.x) < 9 && dl / eta < r.vmax * 1.12 && (!B.target || !B.target.upright() || Math.hypot(B.target.p.x - B.land.x, B.target.p.z - B.land.z) > dl)) return true;
    return false; }
  trackBall(r, dt, env) {
    const B = this.ball, eta = Math.max(0.04, B.T - B.t), hv = Math.hypot(B.v.x, B.v.z) || 1, ux = B.v.x / hv, uz = B.v.z / hv; r.eyes = v2(B.p.x, B.p.z);
    const ax = B.land.x - ux * 0.45, az = B.land.z - uz * 0.45, dx = ax - r.p.x, dz = az - r.p.z, m = Math.hypot(dx, dz) || 1e-6;
    const sp = m > 4 ? r.vmax : Math.min(r.vmax, m / eta * 1.15 + 0.6);
    locomote(r, v2(dx / m * sp, dz / m * sp), dt, env); r.crouchT = 0.08;
    const vx = r.vel.x, vz = r.vel.z, vs = Math.hypot(vx, vz), away = vs > 4 && (vx * ux + vz * uz) / vs > 0.55;      // running away from the QB: over-the-shoulder catch in stride
    slewHeading(r, away ? Math.atan2(vx, vz) : eta < 0.7 ? Math.atan2(-ux, -uz) : Math.atan2(dx, dz), 9, dt);
    if (eta < 0.3 && m < 1.5 && (B.high || this.D.some(d => d.upright() && Math.hypot(d.p.x - B.land.x, d.p.z - B.land.z) < 1.9))) this.jump(r);
    this.layout(r, B, eta);
  }
  // a ball just beyond where he will be: he lays out for it (low, arms long; he hits the turf after). Only for a ball he can't run under.
  layout(r, B, eta) {
    if (r.layT > 0 || r.layDir || !r.upright() || r.jumpY > 0.05 || eta > 0.3 || eta < 0.06 || !(B.target === r || B.tip) || r === this.userO) return;
    const px = r.p.x + r.vel.x * eta, pz = r.p.z + r.vel.z * eta, S = r.size || 1, gap = Math.hypot(B.land.x - px, B.land.z - pz);
    if (gap < 0.8 * S || gap > 2.0 * S) return;
    const dx = B.land.x - r.p.x, dz = B.land.z - r.p.z, dm = Math.hypot(dx, dz) || 1; r.layT = 0.45; r.layDir = v2(dx / dm, dz / dm);
    r.vel.x += r.layDir.x * 2.4; r.vel.z += r.layDir.z * 2.4; this.act(r, 'catch', { dive: true });
  }
  looseAI(p, dt, env) { const b = this.ball.p, dx = b.x - p.p.x, dz = b.z - p.p.z, m = Math.hypot(dx, dz) || 1, ranked = this.players.filter(x => x.unit === p.unit && x.upright()).sort((a, bb) => Math.hypot(a.p.x - b.x, a.p.z - b.z) - Math.hypot(bb.p.x - b.x, bb.p.z - b.z));
    if (ranked.indexOf(p) < 3) { locomote(p, v2(dx / m * p.vmax, dz / m * p.vmax), dt, env); p.crouchT = m < 2 ? 0.6 : 0.1; slewHeading(p, Math.atan2(dx, dz), 8, dt); } else locomote(p, v2(dx / m * 3, dz / m * 3), dt, env); }
  // ---------------- pursuit: one continuous law, role-based leverage, late breakdown ----------------
  pursueAI(d, dt, env, mode = 'attack') {
    const c = this.carrier;
    if (!d.upright() || !c) { locomote(d, v2(), dt, env); return; }
    if (this.ball.state === 'loose') return this.looseAI(d, dt, env);
    const toC = v2(c.p.x - d.p.x, c.p.z - d.p.z), dist = len2(toC) || 1e-6;
    if (d.bondBy) { const m = dist, b = d.bondBy, pr = this.pass && !this.thrown;
      // pass rush: a bull rusher walks the blocker back only if his power beats the anchor; finesse rushers work the hands, the pocket holds
      const push = pr ? (d.rushMove === 'bull' ? cl(1.3 + ((d.A.pow + d.A.str) / 2 - (b.A.pbk + b.A.str) / 2) / 30, 0.6, 2.4) : cl(0.8 + (d.A.prs - b.A.pbk) / 50, 0.4, 1.4)) : 2.2; locomote(d, v2(toC.x / m * push, toC.z / m * push), dt, env); d.crouchT = 0.4; slewHeading(d, Math.atan2(d.bondBy.p.x - d.p.x, d.bondBy.p.z - d.p.z), 5, dt); return; }
    if (d.wrapped) { const n = v2(toC.x / dist, toC.z / dist), cs = len2(c.vel); locomote(d, v2(n.x * (cs + 2.5), n.z * (cs + 2.5)), dt, env); d.crouchT = 0.5; slewHeading(d, Math.atan2(n.x, n.z), 6, dt); d.headOffset *= 0.98; return; }
    if (d.lungeT > 0) { this.lungeStep(d, c, dt, env); return; }
    d.headOffset *= 0.9; d.eyes = v2(c.p.x, c.p.z);
    if (d.engaged && d.disengageT <= 0 && d.cooldown <= 0) d.engaged = false;
    // perceived carrier velocity: smoothed, so a cut takes a beat to register (better awareness = shorter beat).
    // A jab step only fools the men close enough to touch him: further off, a defender doesn't chase the fake, he keeps his angle
    // (his read of the runner holds through the juke) - so one juke beats the man in front, not the whole defense
    const iq = this.iq || 0.85, tau = (d.react || 0.2) + 0.04, jab = c.jukeT > 0 && dist > 4.5 - 1.5 * Math.min(1, iq), k = Math.min(1, dt / tau) * (jab ? 1 - Math.min(1, iq + 0.1) : 1);
    d.seenV.x += (c.vel.x - d.seenV.x) * k; d.seenV.z += (c.vel.z - d.seenV.z) * k;
    let V = d.seenV;
    const dirZ = c.unit === 'O' ? 1 : -1, s = d.vmax * 0.96;
    // intercept time: |rel + V t| = s t
    const A = V.x * V.x + V.z * V.z - s * s, Bq = 2 * (toC.x * V.x + toC.z * V.z), Cq = dist * dist;
    let tI; if (Math.abs(A) < 1e-6) tI = Bq < 0 ? -Cq / Bq : dist / s; else { const disc = Bq * Bq - 4 * A * Cq; if (disc < 0) tI = dist / s; else { const r1 = (-Bq - Math.sqrt(disc)) / (2 * A), r2 = (-Bq + Math.sqrt(disc)) / (2 * A); tI = [r1, r2].filter(x => x > 0).sort((a, b) => a - b)[0] ?? dist / s; } }
    tI = Math.min(tI, 4.2) * (mode === 'cutback' ? 1.15 : 1) * cl(0.6 + (d.A.pur || 60) / 220 + 0.06 * iq, 0.75, 1.04);     // pursuit rating: a poor one under-leads and ends up chasing      // far pursuers take the true angle (to where they can meet him), not a chase
    let ax = c.p.x + V.x * tI, az = c.p.z + V.z * tI;
    // use the sideline: a runner heading for it has to turn upfield along it, so take the angle to where he will be on the sideline, not past it
    { const lim = FIELD.halfW - 1.3, sx = Math.sign(V.x); if (iq > 0 && Math.abs(ax) > lim && sx && (sx * lim - c.p.x) * sx > 0) { const tS = cl((sx * lim - c.p.x) / V.x, 0, tI), sp = len2(V);
      ax = lp(ax, sx * lim, Math.min(1, iq)); az = lp(az, c.p.z + V.z * tS + dirZ * Math.max(sp * 0.9, Math.abs(V.z)) * (tI - tS), Math.min(1, iq)); } }
    // leverage is kept on his own side: the edge man keeps the ball inside him, the backside man stays home for the cutback (he never crosses the field to the ball's sideline)
    const out = (mode === 'contain' ? d.cSide : mode === 'cutback' ? -(d.cSide || 0) : 0) || Math.sign(c.p.x) || 1;
    // ...and a contain man the ball has gone away from stays home: he closes only part of the gap across the field, so a cutback all the way back runs into him
    if ((mode === 'contain' || mode === 'cutback') && d.cSide && !(this.ret && this.ret.kind === 'punt') && dist > 8) { const gap = (d.p.x - c.p.x) * d.cSide, keep = 0.5; if (gap > 7) ax = lp(ax, c.p.x + d.cSide * Math.max(1.4, gap * keep + 1), Math.min(1, iq)); }
    if (mode === 'contain' && dist > 3.5 && (d.p.z - c.p.z) * dirZ > 1) { ax = out > 0 ? Math.max(ax, c.p.x + 1.4) : Math.min(ax, c.p.x - 1.4); }
    else if (mode === 'cutback' && dist > 4) ax = c.p.x - out * 1.0 + V.x * tI * 0.8;
    else if (mode === 'alley' && dist > 6) az = c.p.z + dirZ * Math.max(2.5, (az - c.p.z) * dirZ);
    else if (mode === 'fill' && c.unit === 'O' && c.p.z < this.losZ + 0.5 && dist > 4) { ax = lp(this.holeX, c.p.x, 0.4); az = this.losZ + 0.9; }
    else if ((mode === 'attack' || mode === 'fill') && dist > 4) { if (this.ret && d.lane != null && dist > 8) ax = lp(ax, c.p.x + d.lane * cl((dist - 6) / 45, 0, 0.35) + (ax - c.p.x) * 0.6, 0.55 * Math.min(1, iq)); }     // kick coverage: stay in your lane until he commits, squeezing as you close
    ax = cl(ax, -FIELD.halfW + 0.3, FIELD.halfW + 0.3);
    let fx = ax - d.p.x, fz = az - d.p.z; const fm = Math.hypot(fx, fz) || 1; fx = fx / fm * d.vmax; fz = fz / fm * d.vmax;
    // close quarters: constant-bearing pursuit. Match his sideways motion so the angle holds, spend what speed is left closing in.
    // (from in front of him there is no leading to do: he is coming to you, so square up on him and mirror; leading him there only turns you to run away with him)
    const vm = len2(V), aheadOf = vm > 1.5 ? -(toC.x * V.x + toC.z * V.z) / vm : 0, lead = lp(0.3, 0.03, sstep(0.2, 1.2, aheadOf) * Math.min(1, iq / 0.85)), na = norm3(V3(toC.x + V.x * lead, 0, toC.z + V.z * lead)), close = cl(dist * 1.3, 2.2, 4.5);
    const Vpar = V.x * na.x + V.z * na.z, pX = V.x - Vpar * na.x, pZ = V.z - Vpar * na.z, pM = Math.hypot(pX, pZ), budget = Math.sqrt(Math.max(0, d.vmax * d.vmax - pM * pM));
    let sAl = Math.min(budget, Math.max(0, Vpar) + close), kP = 1;
    // up close he must actually close: running level with the carrier, matching his speed would leave nothing to close with (the shadowing bug), so give up some of the matching
    const minC = dist < 4.5 ? cl(2.6 - dist * 0.3, 1.2, 2.4) : 0, needA = Math.min(d.vmax, Math.max(0, Vpar) + minC);
    if (minC && sAl < needA && pM > 1e-3) { kP = Math.sqrt(Math.max(0, d.vmax * d.vmax - needA * needA)) / pM; kP = Math.min(1, kP); sAl = needA; }
    let cx = pX * kP + na.x * sAl, cz = pZ * kP + na.z * sAl;
    const w = sstep(2.2, 5.5, dist);
    let dx = lp(cx, fx, w), dz = lp(cz, fz, w);
    const bit = d.bite && this.t < d.bite.until ? d.bite : null;     // he bit on a juke: planted toward the fake for a beat (jukeRead)
    if (bit) { dx = lp(dx, d.vel.x + bit.dir.x * 3, bit.k * 0.8); dz = lp(dz, d.vel.z + bit.dir.z * 3, bit.k * 0.8); }
    // break down: closing on him head-on, he gathers himself (short steps, square, under control) so a cut doesn't send him flying past;
    // the faster they are coming together the earlier he starts. A runner going away or across is not slowed for; only a mate clearly closer, about to make
    // first contact, lets him fly in (a gang tackle) — everyone arriving at once must gather, at full tilt nobody can turn with a cut.
    if (dist < 7 && dist > 2 && iq > 0 && !this.mates(d).some(m => m !== d && m.upright() && !m.bondBy && !m.wrapped && Math.hypot(m.p.x - c.p.x, m.p.z - c.p.z) < dist - 1.2)) { const nx = toC.x / dist, nz = toC.z / dist, own = dx * nx + dz * nz, theirs = V.x * nx + V.z * nz, vOk = Math.sqrt(2 * 8 * Math.max(0, dist - 1.0)) + 3.5 + 2 * (1 - Math.min(1, iq));
      if (own > 3 && theirs < 1 && own - theirs > vOk) { const cut = Math.min(own - 3, own - theirs - vOk) * Math.min(1, iq); dx -= nx * cut; dz -= nz * cut; } }     // (he keeps coming forward, ~3 m/s at least: a tackler who stops dead gets run around)
    // don't stack on a teammate's line; slip around blockers in the way
    for (const m of this.mates(d)) { if (m === d || !m.upright()) continue; const rx = d.p.x - m.p.x, rz = d.p.z - m.p.z, rr = Math.hypot(rx, rz); if (rr < 1.4 && rr > 1e-3 && Math.hypot(m.p.x - c.p.x, m.p.z - c.p.z) < dist) { const push = (1.4 - rr) * 2.2; dx += rx / rr * push; dz += rz / rr * push; } }
    if (dist > 2.5) for (const b of this.foes(d)) { if (b === c || !b.upright() || b.bond) continue; const bx = b.p.x - d.p.x, bz = b.p.z - d.p.z, bd = Math.hypot(bx, bz); if (bd < 2.2 && (bx * toC.x + bz * toC.z) > 0) { const side = Math.sign(bx * toC.z - bz * toC.x) || 1; dx += -toC.z / dist * side * 2.2; dz += toC.x / dist * side * 2.2; } }
    // last resort: runner pulling away and nobody else between him and the goal -> dive at the legs
    { const away = (c.vel.x * toC.x + c.vel.z * toC.z) / dist, closing = len2(d.vel) - len2(c.vel);
      if (!d.engaged && d.cooldown <= 0 && !(d.diveCd > 0) && dist > 1.3 && dist < 2.2 && away > 1.5 && closing < 0.8 && closing > -1.5 && this.facing(d, c) > -0.1 && this.lastLine(d, c)) { d.diveCd = 1.2; if (this.r() < 0.6) { this.startLunge(d, c, true); return; } } }
    d.crouchT = dist < 3.2 ? 0.55 : dist < 6 ? 0.22 : 0.03;
    locomote(d, v2(dx, dz), dt, env);
    if (d.cooldown <= 0 && !d.engaged && d.disengageT <= 0 && this.facing(d, c) > -0.25 && !(bit && bit.k > 0.3)) { const n = v2(toC.x / dist, toC.z / dist), relLat = Math.abs((V.x - d.vel.x) * n.z - (V.z - d.vel.z) * n.x), side = Math.abs(n.x * V.z - n.z * V.x) / (len2(V) || 1);
      // square up and fire inside 1.7 m; from alongside (runner level with him) he can reach out a little further
      const closingNow0 = (d.vel.x * n.x + d.vel.z * n.z) - (V.x * n.x + V.z * n.z);
      if ((dist < 1.0 && relLat < 3.0) || (dist < 1.3 && relLat < 2.6 && closingNow0 > 0.6) || (dist < 1.55 && relLat < 2.4 && closingNow0 > 1.5) || (dist < 1.75 && side > 0.75 && relLat < 2.2 && len2(V) > 4 && closingNow0 > 0)) { this.startLunge(d, c, false); return; }
      // level with (or ahead of) a runner going by: leave your feet and take his legs
      const ahead = -(toC.x * V.x + toC.z * V.z) / (len2(V) || 1), closingNow = (d.vel.x * n.x + d.vel.z * n.z) - (V.x * n.x + V.z * n.z);
      if (dist < 2.0 && dist >= 1.45 && ahead > -0.6 && len2(V) > 5 && closingNow > 1.2 && !(d.diveCd > 0)) { d.diveCd = 1.0; this.startLunge(d, c, dist > 1.9 && ahead < 0.3 && this.lastLine(d, c)); return; } }
    if (dist < 3 && this.facing(d, c) < 0.2) slewHeading(d, Math.atan2(toC.x, toC.z), 11, dt);      // he got behind me: whip around
    else if (dist < 4 && len2(d.vel) < 6.5) slewHeading(d, Math.atan2(toC.x, toC.z), 7, dt); else if (len2(d.vel) > 1) slewHeading(d, Math.atan2(d.vel.x, d.vel.z), 7, dt);
  }
  // how squarely a defender faces the runner: 1 = straight at him, 0 = side-on, -1 = his back is turned
  facing(d, c) { const fx = Math.sin(d.heading), fz = Math.cos(d.heading), dx = c.p.x - d.p.x, dz = c.p.z - d.p.z, m = Math.hypot(dx, dz) || 1; return (fx * dx + fz * dz) / m; }
  lastLine(d, c) { const dirZ = c.unit === 'O' ? 1 : -1; const nearGoal = c.unit === 'O' ? FIELD.goalZ - c.p.z < 9 : c.p.z < 9; if (nearGoal) return true;
    for (const m of this.mates(d)) { if (m === d || !m.upright()) continue; if ((m.p.z - c.p.z) * dirZ > 0 && Math.hypot(m.p.x - c.p.x, m.p.z - c.p.z) < 9) return false; } return true; }
  // The tackle. style: 'wrap' (sure: square, arms around, drive through the thighs), 'shoulder' (the big hit: up high, all the speed he
  // has; more fumbles, more bounce-offs), 'drive' (shoulder into the waist and run the feet), 'arm' (side-on, a reach), 'dive' (leave the
  // feet), 'ankle' (a dive at the legs from behind). You pick it (Tackle / Hit / Dive); the CPU picks from where he is and who he is.
  // aimV: the velocity he thinks the runner has (a man biting on a juke lunges at the fake)
  startLunge(d, c, dive, style, aimV) {
    const toC = Math.hypot(c.p.x - d.p.x, c.p.z - d.p.z), n = v2((c.p.x - d.p.x) / (toC || 1), (c.p.z - d.p.z) / (toC || 1)), closing = -((c.vel.x - d.vel.x) * n.x + (c.vel.z - d.vel.z) * n.z);
    const from = (c.vel.x * n.x + c.vel.z * n.z) > 2 && len2(c.vel) > 3;      // the runner is going away from him: from behind
    if (!style) { const A = d.A, pw = ((A.pow || A.str) + A.str) / 2, face = this.facing(d, c);
      style = dive ? (from ? 'ankle' : 'dive') : face < 0.35 ? 'arm' : d.crouch > 0.45 && closing < 7.5 ? (A.tak >= pw - 4 ? 'wrap' : 'drive') : pw > 72 && closing > 4.5 && face > 0.7 && !this.lastLine(d, c) ? 'shoulder' : 'wrap'; }
    dive = dive || style === 'dive' || style === 'ankle';
    const lt = dive ? 0.42 : 0.24, V = aimV || (d.seenV.x || d.seenV.z ? d.seenV : c.vel), px = c.p.x + V.x * lt - d.p.x, pz = c.p.z + V.z * lt - d.p.z, pm = Math.hypot(px, pz) || 1;
    d.lungeDir = v2(px / pm, pz / pm); const ls = len2(d.vel) + (dive ? 2.4 : style === 'shoulder' ? 3.9 : style === 'wrap' ? 2.8 : 3.2); d.lungeVel = v2(d.lungeDir.x * ls, d.lungeDir.z * ls); d.lungeT = dive ? 0.42 : 0.36; d.lungeSeen = v2(V.x, V.z); d.lungeFake = !!aimV;
    d.brokeDown = !dive && d.crouch > 0.45 && closing < 7.5; d.diving = dive; d.tkStyle = style; this.act(d, 'tackle', { style, on: c.id });
    if (dive) { d.contactH = style === 'ankle' ? 0.3 : 0.38; d.om.x += d.lungeDir.x * 3.0; d.om.z += d.lungeDir.z * 3.0; d.reflexT = 0.4; }
    else { d.contactH = style === 'shoulder' ? 1.18 : style === 'drive' ? 0.92 : style === 'arm' ? 1.05 : d.brokeDown ? 0.7 : 0.95; const lat = c.vel.x * d.lungeDir.z - c.vel.z * d.lungeDir.x; d.headOffset = -Math.sign(lat || 1) * 0.35; }
  }
  // the lunge is a burst of closing speed on top of the runner's velocity, re-aimed as he goes; a sharp cut can still beat it
  lungeStep(d, c, dt, env) {
    const k = Math.min(1, dt * (4 + d.A.agi / 25) * (d.diving ? 0.45 : 1) * (d.lungeFake ? 0.3 : 1)), ax = c.p.x + c.vel.x * 0.08 - d.p.x, az = c.p.z + c.vel.z * 0.08 - d.p.z, am = Math.hypot(ax, az) || 1;
    let lx = d.lungeDir.x + (ax / am - d.lungeDir.x) * k, lz = d.lungeDir.z + (az / am - d.lungeDir.z) * k; const lm = Math.hypot(lx, lz) || 1; d.lungeDir = v2(lx / lm, lz / lm);
    const close = d.diving ? 4.0 : 3.4 + d.A.acc / 55, base = d.diving ? 0.85 : 0.97;
    d.lungeVel = v2(d.lungeSeen.x * base + d.lungeDir.x * close, d.lungeSeen.z * base + d.lungeDir.z * close);
    { const along = d.lungeVel.x * d.lungeDir.x + d.lungeVel.z * d.lungeDir.z, cur = d.vel.x * d.lungeDir.x + d.vel.z * d.lungeDir.z, need = cur + 0.9;   // a lunge never brakes him: at least his current closing speed plus a burst
      if (along < need) { d.lungeVel.x += d.lungeDir.x * (need - along); d.lungeVel.z += d.lungeDir.z * (need - along); } }
    { const ks = Math.min(1, dt / (d.lungeFake ? 0.4 : 0.15)); d.lungeSeen.x += (c.vel.x - d.lungeSeen.x) * ks; d.lungeSeen.z += (c.vel.z - d.lungeSeen.z) * ks; }
    locomote(d, d.lungeVel, dt, env, { lunge: true }); slewHeading(d, Math.atan2(d.lungeDir.x, d.lungeDir.z), 9, dt);
    if (d.lungeT <= dt + 1e-9 && !d.engaged) {     // whiff: a stumble, not a faceplant (agile players recover)
      const kk = cl(len2(d.vel) * 0.04, 0.12, 0.4) * (1.25 - d.A.agi / 200) * (d.diving ? 4 : 1); d.om.x += d.lungeDir.x * kk; d.om.z += d.lungeDir.z * kk; d.cooldown = 0.5; d.headOffset = 0;
      if (c === this.carrier && c.unit !== d.unit) { this.note(d, false, 'Missed tackle'); this.add(c, '_avoid'); }
    }
  }

  // ---------------- passing ----------------
  throwTo(r) { const q = this.qb; if (!(this.pass && !this.thrown && this.carrier === q && !this.scramble && q.upright() && !q.windup) || this.phase !== 'live' || this.ball.state !== 'held') return false; if (q.p.z > this.losZ + 0.3) return false; if (this.foes(q).some(d => d.wrapped)) return false; q.windup = this.windupFor(q); q.windTarget = r; q.throwAnim = 0.45; return true; }
  // user passing (drag back to aim): can he throw right now, the flight to an aim point, and the throw itself
  canThrow() { const q = this.qb; return this.phase === 'live' && this.pass && !this.thrown && this.carrier === q && !this.scramble && q.upright() && !q.windup && this.ball.state === 'held' && q.p.z <= this.losZ + 0.3 && !this.foes(q).some(d => d.wrapped); }
  spotFlight(x, z, touch = 0.25) {
    const q = this.qb, hand = this.handPos(q, 0), mx = this.maxThrow(q) * (1 - 0.06 * touch); let dx = x - hand.x, dz = z - hand.z; const d0 = Math.hypot(dx, dz) || 1e-6, d = Math.min(d0, mx); dx *= d / d0; dz *= d / d0;
    const L = v2(hand.x + dx, hand.z + dz), mech = this.throwMech(q, L), T = Math.max(0.35, d / (q.arm * 0.9 * (1 - 0.4 * touch) * mech.vk)), hA = 1.25 + 0.7 * touch, vy = (hA - hand.y + 0.5 * G * T * T) / T;
    const out = { hand, L, T, d, touch, hA, mech, v: V3(dx / T, vy, dz / T), max: mx, capped: d0 > mx + 0.5, sigma: this.throwSigma(q, d, this.pressureOn(q), true, mech) }, wa = this.windAcc();
    if (wa) { const c = this.windComp(q), k = 0.5 * T * T * (1 - c); out.wa = wa; out.v.x -= 0.5 * wa.x * T * c; out.v.z -= 0.5 * wa.z * T * c; out.L = v2(L.x + wa.x * k, L.z + wa.z * k); }     // the arc and the ring show where it really comes down
    return out;
  }
  spotTarget(L, T) { let r = null, best = 5.5; for (const p of this.receivers) { if (!p.upright()) continue; const at = this.predictRoute(p, T), m = Math.hypot(at.x - L.x, at.z - L.z) - Math.min(p.vmax * T * 0.3, 3);
      const reach = Math.hypot(L.x - p.p.x, L.z - p.p.z), late = (reach / (p.vmax * 0.97) + 0.2 - T) * p.vmax, ahead = (L.z - p.p.z) > 0 && p.deepR ? Math.max(0, late) : 99, sc = Math.min(m, ahead);
      if (sc < best) { best = sc; r = p; } } return r; }
  // touch: 0 = a bullet (flat and hard), 1 = a lob (air under it, comes down high over the top); it lands where you aimed it, which is
  // the placement: out in front of him (lead), behind him (back shoulder), short of him (he comes back to it)
  throwSpot(x, z, touch) { const q = this.qb; if (!this.canThrow()) return false; q.windup = this.windupFor(q); q.windTarget = { spot: true, p: v2(x, z), touch: touch == null ? 0.25 : cl(touch, 0, 1) }; q.throwAnim = 0.45; return true; }
  // the scatter: along the throw (long / short), across it, and in height (the arrival height is part of the placement)
  scatter(q, L, sigma, h) { const dx = L.x - q.p.x, dz = L.z - q.p.z, dm = Math.hypot(dx, dz) || 1, ux = dx / dm, uz = dz / dm, al = this.gauss() * sigma, lat = this.gauss() * sigma * 0.8;
    return { L: v2(L.x + ux * al - uz * lat, L.z + uz * al + ux * lat), h: h + cl(this.gauss() * sigma * 0.22, -0.7, 0.7) }; }
  fly(q, hand, L, T, h, r, o) {
    const vy = (h - hand.y + 0.5 * G * T * T) / T;
    this.ball = Object.assign({ state: 'air', p: { ...hand }, v: V3((L.x - hand.x) / T, vy, (L.z - hand.z) / T), t: 0, T, land: L, target: r, target0: r, rot: V3(0, 0, 0), spin: V3(0, 0, 0), from: v2(q.p.x, q.p.z), fromZ: q.p.z }, o || {});
    this.air = true; this.thrown = true; this.throwT = this.t; this.airT0 = null; this.passer = q; this.carrier = null; this.add(q, 'pa'); if (r) this.add(r, 'tgt');
    for (const p of this.players) { p.eyeT = 0; p.noTouchT = 0; }
    for (const d of this.D) d.react = cl(0.31 - d.A.awr / 500 - (d.posName === 'S' ? 0.06 : 0) + (this.userSide === 'O' ? this.diff.react : 0) + 0.07 * (d.tired || 0), 0.08, 0.45);
  }
  launchSpot(spot) {
    const q = this.qb, touch = spot.touch == null ? 0.25 : spot.touch, f = this.spotFlight(spot.x, spot.z, touch), hand = f.hand, T = f.T;
    const sc = this.scatter(q, f.L, f.sigma, f.hA), L = sc.L, r = this.spotTarget(L, T);
    this.act(q, 'throw', { style: f.mech.hit ? 'side' : f.mech.mv > 0.35 ? 'run' : touch > 0.6 ? 'lob' : 'set', touch });
    this.fly(q, hand, L, T, sc.h, r, { high: touch > 0.55, touch }); this.windUp(this.ball, 1);
    this.emit(r ? `${q.name} throws for ${r.name}` : `${q.name} lets it fly`, 'info'); this.fx.push({ kind: 'throw' }); this.relEv(q);
  }
  // will a defender be on top of the catch point when the ball gets there? then it is a jump ball, thrown up higher
  contestedAt(L, T) { for (const d of this.D) { if (!d.upright() || (d.job === 'rush' && !d.zone)) continue; const k = Math.min(T, 1.2) * 0.6; if (Math.hypot(d.p.x + d.vel.x * k - L.x, d.p.z + d.vel.z * k - L.z) < 1.6 + T * 0.5) return true; } return false; }
  throwAwayUser() { const q = this.qb; if (this.pass && !this.thrown && this.carrier === q && q.upright() && !q.windup) { q.windup = 0.12; q.windTarget = 'away'; q.throwAnim = 0.45; } }
  predictRoute(r, T) {
    let x = r.p.x, z = r.p.z, t = T; const sp = Math.max(4.5, Math.min(r.vmax, len2(r.vel) + 0.5));
    for (let i = r.ri || 0; r.route && i < r.route.length && t > 0; i++) { const w = r.route[i], d = Math.hypot(w.x - x, w.z - z), step = sp * t; if (step >= d) { const px = x, pz = z; x = w.x; z = w.z; t -= d / sp;
        const nx = r.route[i + 1]; if (nx && t > 0) { const ax = x - px, az = z - pz, bx = nx.x - x, bz = nx.z - z, cs = (ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1); t -= cs < 0 ? 0.32 : cs < 0.5 ? 0.22 : cs < 0.8 ? 0.1 : 0; } }   // he has to gear down through a sharp break
      else { x += (w.x - x) / d * step; z += (w.z - z) / d * step; t = 0; } }
    if (t > 0 && !r.settle && r.route) { const n = r.route.length; let ex = n >= 2 ? r.route[n - 1].x - r.route[n - 2].x : (n === 1 ? r.route[0].x - (r.startX ?? r.route[0].x) : r.vel.x), ez = n >= 2 ? r.route[n - 1].z - r.route[n - 2].z : (n === 1 ? 1 : r.vel.z || 1); const em = Math.hypot(ex, ez) || 1; ex /= em; ez /= em;
      if (Math.abs(x) > FIELD.halfW - 2 && ex * x > 0) { ex = 0; ez = 1; }     // mirrors routeAI: at the sideline he turns upfield
      x += ex * sp * t * 0.9; z += ez * sp * t * 0.9; }
    return v2(cl(x, -FIELD.halfW + 0.5, FIELD.halfW - 0.5), Math.min(z, FIELD.goalZ + 9));
  }
  // wind pushes a ball in the air (it curves); the passer aims off for it (comp 0..1: how much he allows for). B.land becomes where it really comes down.
  windAcc() { const w = this.env.wind; return w ? { x: w.x * 0.07, z: w.z * 0.07 } : null; }
  windComp(q) { return cl(0.5 + ((q.A.tha || 60) - 50) / 110 + ((q.A.awr || 60) - 50) / 300, 0.45, 0.93); }
  windUp(B, comp) { const a = this.windAcc(); if (!a || !(B.T > 0)) return; const T = B.T, k = 0.5 * T * T * (1 - comp); B.wa = a; B.v.x -= 0.5 * a.x * T * comp; B.v.z -= 0.5 * a.z * T * comp; if (B.land && k) B.land = v2(B.land.x + a.x * k, B.land.z + a.z * k); }
  handPos(p, i) { const J = this.poses[p.id]; return J && J.arms ? J.arms[i].hand : V3(p.p.x, 1.5, p.p.z); }
  launch(r) {
    const q = this.qb, hand = this.handPos(q, 0); let L = v2(r.p.x, r.p.z), T = 0.4, mech = this.throwMech(q, L);
    const vb = q.arm * 0.9 * mech.vk;
    for (let i = 0; i < 4; i++) { const d = Math.hypot(L.x - hand.x, L.z - hand.z); T = Math.max(0.35, d / vb); L = this.predictRoute(r, T + 0.05); }
    const dist = Math.hypot(L.x - hand.x, L.z - hand.z); mech = this.throwMech(q, L);
    const sigma = this.throwSigma(q, dist, this.pressureOn(q), false, mech);
    L.x = cl(L.x, -FIELD.halfW + 1.8, FIELD.halfW - 1.8);                 // QBs keep sideline throws inside, so the catch is made in bounds
    const high = this.contestedAt(L, T), sc = this.scatter(q, L, sigma, high ? 1.8 : 1.3);
    this.act(q, 'throw', { style: mech.hit ? 'side' : mech.mv > 0.35 ? 'run' : high ? 'lob' : 'set' });
    this.fly(q, hand, sc.L, T, sc.h, r, { high }); this.windUp(this.ball, this.windComp(q));
    this.emit(`${q.name} throws for ${r.name}`, 'info'); this.fx.push({ kind: 'throw' }); this.relEv(q);
  }
  throwAway(q) { if (this.flagEv && !this.ret && q.p.z < this.losZ && Math.abs(q.p.x - this.ballX) < 4.2 && this.pressureOn(q) > 0.25) this.flagEv.push({ k: 'grd', t: this.liveT, q: q.pid, x: q.p.x, z: q.p.z, awr: q.A.awr });
    const hand = this.handPos(q, 0), side = q.p.x >= 0 ? 1 : -1, L = v2(side * (FIELD.halfW + 4), this.losZ + 6), d = Math.hypot(L.x - hand.x, L.z - hand.z), T = Math.max(0.5, d / (q.arm * 0.9));
    this.ball = { state: 'air', p: { ...hand }, v: V3((L.x - hand.x) / T, (1.2 - hand.y + 0.5 * G * T * T) / T, (L.z - hand.z) / T), t: 0, T, land: L, target: null, away: true, rot: V3(0, 0, 0), spin: V3(0, 0, 0), from: v2(q.p.x, q.p.z) }; this.windUp(this.ball, 1);
    this.air = true; this.thrown = true; this.throwT = this.t; this.passer = q; this.carrier = null; this.add(q, 'pa'); this.emit(`${q.name} throws it away`, 'info'); }
  ballStep(dt) {
    const B = this.ball;
    if (B.state === 'snap') { B.t += dt; const q = this.qb, u = Math.min(1, B.t / 0.22), h = this.handPos(q, 0); B.p = V3(lp(B.from.x, h.x, u), lp(B.from.y, h.y, u) + Math.sin(Math.PI * u) * 0.2, lp(B.from.z, h.z, u)); if (u >= 1) { B.state = 'held'; this.carrier = q; } return; }
    if (B.state === 'air') {
      B.v.y -= G * dt; if (B.wa) { B.v.x += B.wa.x * dt; B.v.z += B.wa.z * dt; } B.p = add3(B.p, mul3(B.v, dt)); B.t += dt; B.axis = norm3(B.v); B.rot.z += 38 * dt;
      // your defender swings at it now (a swing too early is over before the ball gets there); a ball coming in high, he goes up for it
      const ud = this.userD; if (ud && this.input.swat) { this.input.swat = false; if (ud.upright() && !ud.bondBy && !(ud.swatT > 0)) { ud.swatT = 0.35; ud.swatU = true; this.act(ud, 'swat'); if (B.land && (B.high || B.p.y > 2.2) && Math.hypot(ud.p.x - B.land.x, ud.p.z - B.land.z) < 2.2) this.jump(ud); } }
      if (this.ret || B.away) { if (B.t >= B.T - 0.01 || B.p.y < 0.25) this.catchPoint(); return; }
      this.airStep(dt);     // a pass: hands on the ball (see 'the ball in the air')
      return;
    }
    if (B.state === 'loose') {
      B.v.y -= G * dt; B.p = add3(B.p, mul3(B.v, dt)); B.rot = add3(B.rot, mul3(B.spin, dt));
      if (B.p.y < 0.11 && B.v.y < 0) { B.p.y = 0.11; B.v.y = -B.v.y * 0.42; const a = (this.r() - 0.5) * 1.4, cs = Math.cos(a), sn = Math.sin(a), vx = B.v.x * cs - B.v.z * sn, vz = B.v.x * sn + B.v.z * cs; B.v.x = vx * 0.7; B.v.z = vz * 0.7; B.spin = V3((this.r() - 0.5) * 18, (this.r() - 0.5) * 8, (this.r() - 0.5) * 18); if (Math.abs(B.v.y) < 0.4) { B.v.y = 0; const k = Math.exp(-3 * dt * 10); B.v.x *= k; B.v.z *= k; } }
      B.looseT = (B.looseT || 0) + dt;
      if (Math.abs(B.p.x) > FIELD.halfW || B.p.z < -10 * YD || B.p.z > FIELD.goalZ + 10 * YD) { this.endPlay('oob', 'Fumble rolls out of bounds', this.fumbler ? this.fumbler : null, B.p.z, { fumbleOOB: true }); return; }
      if (B.looseT > 0.25 && B.p.y < 0.8) { for (const p of shuffle(this.players.slice())) { if (!(p.upright() || p.bal === 'fall') || Math.hypot(p.p.x - B.p.x, p.p.z - B.p.z) > 0.8) continue; if (this.ret && p.unit === 'D' && (this.ret.onside || this.ret.squib) && B.p.z > this.ret.kickZ - 10 * YD) continue; if (this.ret && this.ret.squib && p.unit === 'O' && this.liveT < this.ret.hang + 0.4) continue; /* a kick has to go 10 yards before the kicking team may touch it */ if (this.r() < dt * (3 + p.A.awr / 30 + p.A.agi / 60)) { this.recoverFumble(p); return; } } }
      if (B.looseT > 6) this.recoverFumble(this.players.slice().sort((a, b) => Math.hypot(a.p.x - B.p.x, a.p.z - B.p.z) - Math.hypot(b.p.x - B.p.x, b.p.z - B.p.z))[0]);
    }
  }
  catchPoint() {      // kicks (retCatch) and throwaways: they come down where they come down; passes are played in airStep
    if (this.ret) return this.retCatch();
    const B = this.ball;
    if (B.away) { this.air = false; this.ball = { state: 'dead', p: B.p, v: mul3(B.v, 0.3), rot: V3(0, 0, 0), spin: V3(4, 2, 4) }; this.endPlay('inc', 'Thrown away', null, this.losZ); }
  }

  // ---------------- the ball in the air: hands, tips and picks ----------------
  // Nobody rolls for a catch. Every step the ball is checked against every man near it: his hands can reach a ball that passes within
  // arm's length of his shoulders (higher when he jumps, further when he swings at it or lays out). The first man it reaches gets his
  // hands on it, and what happens comes from how well he can play it: his hands, how centred it is, whether his eyes have been on it,
  // how hard and from where it comes, a man fighting him for it, a hit as it gets there. A ball nobody holds keeps flying: a tip or a
  // bobble pops it up for anyone to catch (a pick off a tip is an interception), and it is incomplete when it hits the ground.
  act(p, k, o) { if (p) p.act = Object.assign({ k, t0: this.t }, o || {}); }
  // where his hands can get to: a sphere around his shoulders (A: arm's length to the fingertips)
  reachGeo(p) {
    const S = p.size || 1, up = p.upright(), lay = p.layT > 0 || (p.diving && p.lungeT > 0), f = p.fwd(), ld = lay && p.layDir ? p.layDir : f;
    if (lay) return { c: V3(p.p.x + ld.x * 0.45, 0.6 * S, p.p.z + ld.z * 0.45), A: 0.98 * S, f: ld };
    if (!up) return { c: V3(p.p.x, 0.32, p.p.z), A: 0.3, f, body: true };
    return { c: V3(p.p.x + f.x * 0.05, (1.4 - 0.25 * p.crouch) * S + (p.jumpY || 0), p.p.z + f.z * 0.05), A: 0.82 * S + (p.swatT > 0 ? 0.1 : 0), f };     // arm length + shoulder + lean: how far from his chest his hands get
  }
  // 0..1: can his eyes be on the ball (the head turns ~80 degrees off the shoulders; a ball up over his head he looks up and back for)
  // (at the hands, inc = true: judged by where the ball comes in from, not where it is against his body)
  seeBall(p, B, inc) {
    let bx, bz, up; if (inc) { bx = -(B.v.x - p.vel.x); bz = -(B.v.z - p.vel.z); up = -B.v.y; } else { bx = B.p.x - p.p.x; bz = B.p.z - p.p.z; up = B.p.y - 1.7 * (p.size || 1); }
    const bm = Math.hypot(bx, bz) || 1e-6, f = p.fwd(); let cs = (f.x * bx + f.z * bz) / bm;
    if (up > bm * 0.6) cs = Math.max(cs, 0.1);
    return cl((cs + 0.6) / 0.65, 0, 1);
  }
  airStep(dt) {
    const B = this.ball, tt = this.t - (this.airT0 != null ? this.airT0 : this.throwT);
    // eyes: the target from the release, the other receivers a beat later, defenders once they have read the throw (their react time)
    for (const p of this.players) {
      if (p.ol || !p.upright() || p === this.passer) continue; const dl = B.land ? Math.hypot(B.land.x - p.p.x, B.land.z - p.p.z) : 99;
      if (dl > 16 && Math.hypot(B.p.x - p.p.x, B.p.z - p.p.z) > 10) continue;
      const aware = p.unit === 'O' ? (p === B.target || tt > 0.22 || B.tip) : tt > (p.react || 0.25) && !p.bondBy && !(p.job === 'rush' && dl > 8);
      if (!aware) continue; p.eyeT = (p.eyeT || 0) + dt * this.seeBall(p, B); p.eyes = { x: B.p.x, z: B.p.z };
    }
    if (B.p.y <= 0.12) return this.ballDown();
    const T = [];
    for (const p of this.players) {
      if ((p === this.passer && B.t < 0.45) || p.noTouchT > this.t) continue;
      const qx = B.p.x - p.p.x, qz = B.p.z - p.p.z; if (qx * qx + qz * qz > 6.5) continue;
      const g = this.reachGeo(p); let A = p.ol && p.unit === 'O' ? Math.min(g.A, 0.32) : g.A;      // linemen are not eligible: they only get in its way
      if (p.unit === 'D' && !g.body && this.cx) A += this.cx * 0.1;      // the higher levels, you on offense: his hand gets in from further
      if (p.unit === 'D' && !g.body && !(p.swatT > 0) && !(p.layT > 0)) A = 0.3 + (A - 0.3) * cl(0.35 + 0.65 * cl((p.eyeT || 0) / 0.3, 0, 1) * this.seeBall(p, B), 0, 1);     // a man not looking for it only has his body in the way
      const rx = B.p.x - g.c.x, ry = B.p.y - g.c.y, rz = B.p.z - g.c.z, vx = B.v.x - p.vel.x, vy = B.v.y, vz = B.v.z - p.vel.z, vv = vx * vx + vy * vy + vz * vz || 1e-9, vm = Math.sqrt(vv);
      const tc = -(rx * vx + ry * vy + rz * vz) / vv, ex = rx + vx * tc, ey = ry + vy * tc, ez = rz + vz * tc, dmin = Math.hypot(ex, ey, ez); if (dmin >= A) continue;
      const half = Math.sqrt(A * A - dmin * dmin) / vm, te = tc - half; if (te > 0 || tc + half < -dt * 1.5) continue;      // not there yet / gone past him
      T.push({ p, g, A, dmin, te, ex, ey, ez, vm, body: g.body || A < 0.4 });
    }
    if (!T.length) return;
    T.sort((a, b) => a.te - b.te);
    const h = T[0], o = T.find(x => x.p.unit !== h.p.unit && !x.body && x.te - h.te < 0.045);
    if (o && !h.body) return this.fightForIt(h.p.unit === 'O' ? h : o, h.p.unit === 'O' ? o : h);
    this.handsOn(h);
  }
  // how well he can play the ball that reaches him (> 0 after a small wobble = he has it). Hands rating = the size of the window and
  // how sure; a ball at his fingertips, one he hasn't had his eyes on, a bullet, a ball at his shoe tops or coming over his shoulder,
  // a defender's hands in there with his: all harder.
  catchQ(h, contest) {
    const p = h.p, B = this.ball, A = p.A, S = p.size || 1, off = p.unit === 'O', see = this.seeBall(p, B, true), ready = cl((p.eyeT || 0) / 0.3, 0, 1), eyes = ready * (0.35 + 0.65 * see);
    const cen = cl(1 - h.dmin / h.A, 0, 1), tips = cl((h.dmin - 0.42 * S) / Math.max(0.1, h.A - 0.42 * S), 0, 1), low = Math.max(0, 0.75 * S - B.p.y), osh = see < 0.55 && !(p.layT > 0), wet = this.env.wet ? (this.env.snow ? 0.05 : 0.04) : 0;
    const skill = off ? p.hands : cl(0.35 + (A.hnd || 50) * 0.0058 + (p.tr.includes('ballhawk') ? 0.05 : 0), 0.3, 0.92);
    let D = tips * 0.3 + (1 - eyes) * 0.3 + Math.max(0, h.vm - 22) * 0.01 + low * 0.35 + (osh ? 0.05 : 0) + wet + this.env.cold * 0.02 + (p.layT > 0 || (p.diving && p.lungeT > 0) ? 0.08 : 0) + (B.tip && B.tip.by !== p ? 0.22 : 0) + (contest || 0);     // (a tipped ball tumbles, off its line: hard to pull in)
    if (p.tr.includes('hands') && off) D -= 0.03;
    const out = { q: skill - D - (off ? 0.5 : 0.575), eyes, osh, low: low > 0.2, cen };      // (a DB's hands: plenty of his chances go off them, the way real picks get dropped)
    if (PHYS.dbg) PHYS.dbg.push({ who: p === B.target0 ? 'tgt' : off ? 'O' : 'D', q: out.q, cen, eyes, vm: h.vm, osh, low: low > 0.2, contest: contest || 0 });
    return out;
  }
  // the first man to get his hands on it
  handsOn(h) {
    const p = h.p, B = this.ball, off = p.unit === 'O';
    if (h.body) return this.deflect(h, 'off', p.ol ? `Off ${p.name}` : p.unit === 'D' && this.passer && Math.hypot(p.p.x - this.passer.p.x, p.p.z - this.passer.p.z) < 4 ? 'Batted at the line' : 'Knocked away');
    if (off) {
      if (p === this.qb) return this.deflect(h, 'off', 'Off target');
      const Q = this.catchQ(h), x = Q.q + this.gauss() * 0.07;
      if (x > 0) return this.completeCatch(p, Q, h);
      const catchable = Q.q > -0.1 && B.target0 === p;
      if (catchable) this.note(p, false, 'Dropped a catchable ball');
      if (x > -0.14) { this.act(p, 'catch', { bob: true }); return this.deflect(h, 'bob', `${p.name} can't hang on`); }
      return this.deflect(h, 'off', Q.cen < 0.3 ? `Off ${p.name}'s fingertips` : `${p.name} drops it`);
    }
    // a defender: he goes for the pick if he is facing it with his eyes on it and the receiver isn't closer to it; otherwise he plays
    // through it and knocks it down. Your man swinging at it (Swat) knocks it down.
    const Q = this.catchQ(h), see = this.seeBall(p, B, true), r = B.target && B.target.upright() ? B.target : null;
    const rCloser = r && Math.hypot(r.p.x - B.p.x, r.p.z - B.p.z) < Math.hypot(p.p.x - B.p.x, p.p.z - B.p.z) - 0.15;
    const goPick = !(p.swatT > 0 && p.swatU) && see > 0.6 && Q.eyes > 0.45 && !rCloser && h.dmin < h.A * 0.85;
    this.add(p, 'pd'); if (PHYS.dbg && PHYS.dbg.length) Object.assign(PHYS.dbg[PHYS.dbg.length - 1], { see, rc: !!rCloser, gp: goPick, cr: h.dmin / h.A });
    if (goPick) { const x = Q.q + this.gauss() * 0.07;
      if (x > 0) return this.makeInt(p, h);
      if (x > -0.16) { this.act(p, 'catch', { bob: true }); return this.deflect(h, 'bob', `${p.name} gets a hand on it`); } }
    this.act(p, 'swat'); this.note(p, true, 'Pass breakup');
    // where his hand meets it: a ball coming in over his fingertips is tipped up, one he gets on top of is knocked down
    return this.deflect(h, h.ey > 0.45 * h.A && !(p.swatT > 0) ? 'up' : 'down', `${p.name} breaks it up`);
  }
  // two men get their hands on it together: strength in the air (hands, leap, body), position (who it reaches first, who is higher),
  // each man's own grip on it; a tie knocks it loose
  fightForIt(ho, hd) {
    const o = ho.p, d = hd.p, B = this.ball, Qo = this.catchQ(ho, 0.08 + this.cx * 0.12), Qd = this.catchQ(hd, 0.1), see = this.seeBall(d, B, true);
    const s = (o.jball - d.dball) / 45 + ((o.size || 1) - (d.size || 1)) * 1.5 + ((o.jumpY || 0) - (d.jumpY || 0)) * 0.8 + (hd.te - ho.te) * 6 + (Qo.q - Qd.q) * 0.8 + ((o.A.str || 60) - (d.A.str || 60)) / 120 - this.cx * 0.5 + this.gauss() * 0.28;
    this.add(d, 'pd');
    if (s > 0.25 && Qo.q + 0.1 + this.gauss() * 0.07 > 0) { this.act(o, 'catch', { hi: B.p.y > 1.9 * (o.size || 1) }); return this.completeCatch(o, Qo, ho, true); }
    if (s < -0.45 && see > 0.6 && Qd.q + this.gauss() * 0.07 > 0) return this.makeInt(d, hd);
    this.note(d, true, 'Pass breakup'); this.act(d, 'swat'); this.act(o, 'catch', { bob: true, hi: B.p.y > 1.9 * (o.size || 1) });
    return this.deflect(s >= 0 ? ho : hd, 'bob', `${d.name} fights it away from ${o.name}`, [o, d]);
  }
  // the ball comes off him: off the hands (keeps going, slower), popped up (a bobble, a tip from underneath), or knocked down
  deflect(h, mode, text, who) {
    const B = this.ball, p = h.p, dm = Math.hypot(h.ex, h.ey, h.ez) || 1e-6, n = dm > 0.05 ? V3(h.ex / dm, h.ey / dm, h.ez / dm) : norm3(V3(-B.v.x, 0, -B.v.z));
    let vx = B.v.x - p.vel.x, vy = B.v.y, vz = B.v.z - p.vel.z; const vn = vx * n.x + vy * n.y + vz * n.z;
    if (vn < 0) { vx -= n.x * vn * 1.3; vy -= n.y * vn * 1.3; vz -= n.z * vn * 1.3; }      // the hand / body takes the part of it coming straight in (restitution 0.3)
    const k = mode === 'off' ? 0.55 : mode === 'bob' ? 0.12 : 0.3; vx = vx * k + p.vel.x; vz = vz * k + p.vel.z; vy *= k;
    if (mode === 'bob') vy = Math.max(vy, 0) + 2.4 + Math.min(1.2, h.vm * 0.03);
    else if (mode === 'up') vy = Math.max(vy, 0) + 2.2 + Math.min(1.8, h.vm * 0.06);
    else if (mode === 'down') vy = Math.min(vy, -2.5);
    B.v = V3(vx, vy, vz); B.target = null; B.high = false; B.tip = { by: p, t: this.t, text, mode }; B.touched = (B.touched || 0) + 1;
    for (const q of (who || [p])) q.noTouchT = this.t + (mode === 'bob' ? 0.16 : 0.3);
    this.landOf(B);
    if (mode !== 'off' || p.unit === 'D') this.emit(mode === 'bob' || mode === 'up' ? `Tipped! ${text}` : text, p.unit === 'D' ? 'info' : 'bad');
    this.fx.push({ kind: p.unit === 'D' ? 'hit' : 'grab', j: 140, at: V3(B.p.x, B.p.y, B.p.z) });
  }
  // where a ball in the air comes down (to about chest height, or the ground): what everyone runs to after a tip
  landOf(B) {
    const y0 = B.p.y, vy = B.v.y, hc = y0 > 1.2 || vy > 0 ? 1.2 : 0.12, disc = vy * vy + 2 * G * Math.max(0, y0 - hc);
    let t = (vy + Math.sqrt(Math.max(0, disc))) / G; if (!(t > 0.02)) t = 0.02;
    B.land = v2(B.p.x + B.v.x * t, B.p.z + B.v.z * t); B.T = B.t + t;
  }
  // it hits the turf: incomplete
  ballDown() {
    const B = this.ball, at = v2(B.p.x, B.p.z), tgt = B.target0;
    this.air = false; this.ball = { state: 'dead', p: V3(B.p.x, 0.12, B.p.z), v: V3(B.v.x * 0.3, Math.abs(B.v.y) * 0.25, B.v.z * 0.3), rot: V3(0, 0, 0), spin: V3(8, 3, 6) };
    const why = B.tip ? B.tip.text : tgt && tgt.p ? ((at.z - tgt.p.z) + Math.abs(at.x - tgt.p.x) * 0.3 > 0.8 ? 'Overthrown' : (tgt.p.z - at.z) > 1.2 ? 'Underthrown' : 'Off target') : 'Nobody there';
    this.fx.push({ kind: 'grab', j: 120, at: V3(at.x, 0.2, at.z) });
    this.endPlay('inc', why, null, this.losZ);
  }
  completeCatch(who, Q, h, fought) {
    const B = this.ball; this.air = false;
    const S = who.size || 1, a = who.act && who.act.k === 'catch' && this.t - who.act.t0 < 0.05 ? who.act : {};
    this.act(who, 'catch', Object.assign({}, a, { hi: a.hi || B.p.y > 1.9 * S || (who.jumpY || 0) > 0.12, dive: who.layT > 0 || !!(who.diving && who.lungeT > 0), osh: !!(Q && Q.osh), bob: !!(B.tip && B.tip.by === who), toe: Math.abs(who.p.x) > FIELD.halfW - 0.7 && who.vel.x * who.p.x > 0 }));
    if (Math.abs(who.p.x) > FIELD.halfW + 0.15) { this.ball = { state: 'dead', p: B.p, v: mul3(B.v, 0.2), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; this.endPlay('inc', 'Caught out of bounds', null, this.losZ); return; }
    this.carrier = who; this.catcher = who; this.catchT = this.t; this.catchZ = who.p.z; who.role = 'carrier'; this.ball = { state: 'held', p: B.p, v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) };
    who.ballSide = who.p.x > 0 ? 1 : -1; who.vel.x *= 0.55; who.vel.z *= 0.55; who.propK = 0.5; who.secureT = 0.25; this.contactZ = null;
    // he has it, but the catch is not made until it is secured: a hit in the next beat can still jar it loose (jarCheck)
    this.secure = { p: who, until: this.t + 0.3 + (who.act.osh || who.act.dive || fought ? 0.1 : 0), q: Q ? Q.q : 0, fought: !!fought };
    this.add(this.passer, 'pc'); this.add(who, 'rec'); this.note(who, true, 'Catch');
    for (const d of this.D) d.runRead = this.t + 0.06 + d.react * 0.3;
    this.emit(`Caught by ${who.name}`, 'good'); this.fx.push({ kind: 'grab', j: 200 });
    if (PHYS.onEvent) PHYS.onEvent('catch', this, { who });
    if (who.p.z >= FIELD.goalZ) this.endPlay('td', 'Touchdown catch', who, who.p.z);
  }
  makeInt(who, h) {
    const B = this.ball, at = v2(B.p.x, B.p.z); this.air = false; this.act(who, 'catch', { hi: B.p.y > 1.9 * (who.size || 1), dive: who.layT > 0 || !!(who.diving && who.lungeT > 0), bob: !!(B.tip && B.tip.by === who) });
    if (B.tip) this.intTip = true;
    this.add(this.passer, 'pint'); this.add(who, 'int'); this.note(who, true, 'Interception'); this.note(this.passer, false, 'Threw an interception');
    this.carrier = who; who.role = 'carrier'; this.ball = { state: 'held', p: B.p, v: V3(0, 0, 0), rot: V3(0, 0, 0), spin: V3(0, 0, 0) }; this.turnover = 'int'; this.catchT = this.t; this.catchZ = who.p.z; this.contactZ = null;
    for (const o of this.O) { o.bond = null; o.role = o === this.qb ? 'qb' : o.role; } for (const d of this.D) { d.bondBy = null; d.wrapped = false; d.engaged = false; }
    if (PHYS.onEvent) PHYS.onEvent('catch', this, { who, int: true });
    this.turnoverCtl(who); this.emit(`INTERCEPTED by ${who.name}!${this.intTip ? ' Off a tip' : ''}`, 'bad'); this.fx.push({ kind: 'hit', j: 300, at: V3(at.x, 1.2, at.z) });
  }
  // a hit as the ball gets there: until he has secured it (~0.3 s after it reaches his hands) a big enough shot knocks it loose, and a
  // ball knocked loose is a live ball in the air (incomplete when it hits the ground; a defender who catches it has a pick)
  jarCheck(c, J, n, by, h) {
    const S = this.secure; if (!S || S.p !== c || this.t > S.until || this.carrier !== c || this.ball.state !== 'held' || this.turnover || this.phase !== 'live') return false;
    const f = c.fwd(), front = -(n.x * f.x + n.z * f.z), hk = h == null ? 1 : h > 0.75 ? 1 : 0.55 + h * 0.5;
    const load = J * hk * (0.75 + 0.35 * Math.max(0, front)) * (by && by.tr.includes('hitter') ? 1.15 : 1);
    const hold = (230 + 3.6 * (c.A.cth || 60) + 1.4 * (c.A.str || 60)) * (1 + cl(S.q, -0.2, 0.3)) * (S.fought ? 0.85 : 1) * (this.env.wet ? 0.9 : 1);
    if (load <= hold) return false;
    const hand = this.handPos(c, 0);
    this.add(this.passer, 'pc', -1); this.add(c, 'rec', -1); const pf = this.perf[c.pid]; if (pf && pf.good > 0) { pf.good--; const i = pf.notes.lastIndexOf('Catch'); if (i >= 0) pf.notes.splice(i, 1); }
    this.carrier = null; this.catcher = null; this.catchT = null; this.catchZ = null; c.role = 'route'; this.secure = null; this.air = true;
    for (const d of this.D) { d.wrapped = false; d.engaged = false; }
    this.ball = { state: 'air', p: V3(hand.x, Math.max(1, hand.y), hand.z), v: V3(c.vel.x + n.x * 2.2, 2.6 + Math.min(1.5, J / 400), c.vel.z + n.z * 2.2), rot: V3(0, 0, 0), spin: V3(9, 4, 7), t: 0, T: 0.5, target: null, target0: c, from: v2(c.p.x, c.p.z), fromZ: c.p.z };
    this.ball.tip = { by: c, t: this.t, text: by ? `${by.name} knocks it loose` : 'Jarred loose', mode: 'jar' }; c.noTouchT = this.t + 0.35; this.landOf(this.ball); this.airT0 = this.t - 1;
    if (by) { this.add(by, 'pd'); this.note(by, true, 'Broke up the catch'); }
    this.emit(by ? `${by.name} jars it loose from ${c.name}!` : `It comes loose from ${c.name}`, 'info'); this.fx.push({ kind: 'hit', j: J, at: V3(hand.x, hand.y, hand.z) });
    return true;
  }
  fumble(n, J) {
    const c = this.carrier, hand = this.handPos(c, c.ballSideV > 0 ? 0 : 1);
    this.ball = { state: 'loose', p: { ...hand }, v: V3(c.vel.x + n.x * 2 + (this.r() - 0.5) * 3, 2.2 + this.r() * 2, c.vel.z + n.z * 2 + (this.r() - 0.5) * 3), spin: V3((this.r() - 0.5) * 20, (this.r() - 0.5) * 10, (this.r() - 0.5) * 20), rot: V3(0, 0, 0), looseT: 0 };
    this.fumbler = c; this.fumZ = c.p.z; /* fumZ: the spot of the fumble (RULES hook: 8-7-3, 8-7-5, 8-7-6) */ this.stripSack = c === this.qb && this.pass && !this.thrown && !this.scramble; this.add(c, 'fum'); const by = c.lastHitBy; if (by) { this.add(by, 'ff'); this.note(by, true, 'Forced a fumble'); } this.note(c, false, 'Fumbled');
    this.carrier = null; for (const d of this.players) { d.wrapped = false; d.engaged = false; d.bond = null; d.bondBy = null; }
    this.turnoverCtl(null); this.emit(`FUMBLE! ${c.name} loses it`, 'bad'); this.fx.push({ kind: 'hit', j: J, at: V3(c.p.x, 1, c.p.z) });
    if (PHYS.onEvent) PHYS.onEvent('fumble', this, { j: J });
  }
  recoverFumble(p) {
    if (this.ret && this.ret.squib && p && p.unit === 'O' && !this.squibHeld) return this.squibField(p);
    if (!p) return; const unit = p.unit, offRec = unit === 'O';
    this.emit(`${offRec ? 'Recovered by the offense' : 'Defense recovers'}: ${p.name}`, offRec ? 'info' : 'bad');
    if (!offRec) this.note(p, true, 'Recovered a fumble');
    this.endPlay(offRec ? 'fumbleKept' : 'fumbleLost', offRec ? 'Fumble, offense recovers' : 'Fumble recovered by the defense', p, p.p.z, { recovered: p });
  }

  // ---------------- contact ----------------
  interactions(dt) {
    const c = this.carrier, live = this.phase === 'live';
    if (c && c.stiffT > 0 && c.stiffTarget && c.upright()) {
      const d = c.stiffTarget, dx = d.p.x - c.p.x, dz = d.p.z - c.p.z, dist = Math.hypot(dx, dz);
      if (dist < 1.35 && dist > 0.01 && d.upright()) { const n = v2(dx / dist, dz / dist), F = 450 + 6 * c.A.str; d.vel.x += n.x * F / d.mass * dt; d.vel.z += n.z * F / d.mass * dt; c.vel.x -= n.x * F * 0.25 / c.mass * dt; c.vel.z -= n.z * F * 0.25 / c.mass * dt; d.ext.x += n.x * (4 + c.A.str / 25); d.ext.z += n.z * (4 + c.A.str / 25); }
    }
    this.lineFight(dt);      // press / release at the line, grabs, holds, shoves (see 'at the line')
    const caps = this.caps = {}; for (const p of this.players) caps[p.id] = quickCaps(p);
    for (const b of this.O) if (b.bond) this.blockBond(b, b.bond, dt);
    this.wrapCount = c ? this.foes(c).filter(d => d.wrapped).length : 0;
    const P = this.players;
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const A = P[i], B = P[j]; if (Math.abs(A.p.x - B.p.x) > 2.4 || Math.abs(A.p.z - B.p.z) > 2.4) continue;
      if (c && this.ball.state === 'held' && ((A === c && B.unit !== c.unit) || (B === c && A.unit !== c.unit))) {
        const d = A === c ? B : A, dx = c.p.x - d.p.x, dz = c.p.z - d.p.z, dist = Math.hypot(dx, dz) || 1e-6, n = v2(dx / dist, dz / dist), ov = bodyOverlap(caps[c.id], caps[d.id]);
        if (d.wrapped) this.gripConstraint(d, n, dist, dt);
        // a blocked defender can only reach a runner who passes on his free side: if his blocker is between them, he is shielded
        const shielded = d.bondBy && (() => { const b = d.bondBy, ex = c.p.x - d.p.x, ez = c.p.z - d.p.z, el = Math.hypot(ex, ez) || 1, bx = b.p.x - d.p.x, bz = b.p.z - d.p.z, along = (bx * ex + bz * ez) / el, lat = Math.abs(bx * ez - bz * ex) / el; return along > 0.1 && along < el + 0.2 && lat < 0.55; })();
        // he has to see the runner to wrap him: a defender with his back turned just gets bumped (and turns around)
        const seen = d.lungeT > 0 || d.bondBy || this.facing(d, c) > -0.15;      // (a blocked man is judged by the shield test below: he can reach a runner going by on his free side)
        if (!d.wrapped && live && seen && !d.engaged && d.disengageT <= 0 && (d.upright() || (d.diving && d.lungeT > 0)) && c.bal !== 'down' && !(d.bondBy && (dist > 1.05 || shielded))) {
          if (ov) { const hm = Math.hypot(ov.n.x, ov.n.z), nn = hm > 0.3 ? v2(ov.n.x / hm, ov.n.z / hm) : n; this.contact(d, nn, dist, ov.kb !== 'arms' && !d.bondBy, ov.at.y); if (d.bondBy) this.shed(d.bondBy, d, null); continue; }
          if (d.lungeT > 0 && d.lungeT < 0.12 && dist < 1.15) { this.contact(d, n, dist, false, d.diving ? 0.38 : 0.95); continue; }
        }
        if (ov) this.resolve(c, d, ov);
        continue;
      }
      const ov = bodyOverlap(caps[A.id], caps[B.id]);
      const bl = A.unit === 'O' && B.unit === 'D' ? A : B.unit === 'O' && A.unit === 'D' ? B : null, df = bl === A ? B : bl === B ? A : null;
      const canBlock = bl && live && this.canBlock(bl) && (c ? c.unit === 'O' : !!this.ret);
      const armLen = canBlock ? Math.hypot(A.p.x - B.p.x, A.p.z - B.p.z) < 1.05 : false;
      if (!ov && !armLen) continue;
      // after a catch the other receivers need a beat to turn into blockers (they were running routes)
      const lateB = !!(bl && this.catchT && !bl.ol && this.t - this.catchT < 0.45);
      if (canBlock && !lateB && !bl.bond && !df.bondBy && !(df.shedCd > 0 && df.lastShedBy === bl) && !(df.noBondT > this.t) && bl.upright() && df.upright() && df !== this.userD) { bl.bond = df; df.bondBy = bl; df.bondT = 0; df.shedNeed = undefined; }
      if (canBlock && !bl.bond && df === this.userD && !df.bondBy && bl.upright() && df.upright() && !(df.shedCd > 0)) { bl.bond = df; df.bondBy = bl; df.bondT = 0; df.shedNeed = undefined; }
      if (this.ret && this.flagEv && bl && bl.bond === df && df.bondT === 0) this.ibbEv(bl, df);
      if (ov) { if (bl && bl.bond === df && ov.depth < 0.08) continue; this.resolve(A, B, ov); }
    }
    this.near = {}; for (const p of P) { const arr = []; for (const q of P) if (q !== p && Math.abs(q.p.x - p.p.x) < 1.6 && Math.abs(q.p.z - p.p.z) < 1.6) arr.push(caps[q.id][0], caps[q.id][1]); this.near[p.id] = arr; }
  }
  // ---------------- turnovers: you become the defense ----------------
  // Your pass is picked off (or your ball carrier fumbles): you take over a teammate right away, the one with the best angle on the
  // ball (the quickest to the returner, or to the loose ball), with the defense's controls (stick, Tackle, Switch). Your other
  // players chase on their own. On defense it works the other way: your man picks it off and you run with him.
  chaseOn() { return this.userSide === 'O' && !!this.userO && !this.ret && ((this.carrier && this.carrier.unit === 'D' && this.ball.state === 'held') || (this.ball.state === 'loose' && this.fumbler && this.fumbler.unit === 'O')); }
  // the man who gets there first: intercept time against the runner's line (a loose ball: just the nearest)
  chaseRank(c) {
    const out = [];
    for (const p of this.O) { if (!p.upright() || p.wrapped) continue;
      if (!c) { const b = this.ball.p; out.push({ p, t: Math.hypot(b.x - p.p.x, b.z - p.p.z) / p.vmax }); continue; }
      const V = len2(c.vel) > 2 ? c.vel : v2(0, -c.vmax * 0.8), rx = c.p.x - p.p.x, rz = c.p.z - p.p.z, s = p.vmax * 0.95, A = V.x * V.x + V.z * V.z - s * s, B = 2 * (rx * V.x + rz * V.z), C = rx * rx + rz * rz, ds = B * B - 4 * A * C;
      let t = 99; if (Math.abs(A) < 1e-6) t = B < 0 ? -C / B : 99; else if (ds >= 0) { const r1 = (-B - Math.sqrt(ds)) / (2 * A), r2 = (-B + Math.sqrt(ds)) / (2 * A); t = [r1, r2].filter(x => x > 0).sort((a, b) => a - b)[0] ?? 99; }
      out.push({ p, t: Math.min(t, 40) + Math.hypot(rx, rz) * 0.01 }); }
    return out.sort((a, b) => a.t - b.t).map(x => x.p);
  }
  turnoverCtl(who) {
    if (this.ret || this.phase !== 'live') return;
    if (this.userSide === 'O') { const r = this.chaseRank(who); this.userO = r[0] || null; if (this.userO) { this.userO.cooldown = 0; this.input.tackle = false; } }
    else if (this.userSide === 'D') { if (who && who.unit === 'D') this.userD = who;      // your man has it: run with him
      else if (!who && this.userD) { const b = this.ball.p, n = this.D.filter(d => d.upright()).sort((a, c) => Math.hypot(a.p.x - b.x, a.p.z - b.z) - Math.hypot(c.p.x - b.x, c.p.z - b.z))[0]; if (n && Math.hypot(this.userD.p.x - b.x, this.userD.p.z - b.z) > 6) this.userD = n; } }
  }
  switchChaser() { const r = this.chaseRank(this.carrier && this.carrier.unit === 'D' ? this.carrier : null).slice(0, 4), i = r.indexOf(this.userO); if (r.length) this.userO = r[(i + 1) % r.length]; }

  // ---------------- before the snap: a man jumps (the match decides who and when; this makes it happen on the field) ----------------
  // FS: an offensive lineman flinches up out of his stance (the man across reacts). ENC: a defender jumps into the neutral zone and
  // into the man in front of him. NZI: he jumps in and the lineman across flinches. OFS: he is across the line as the ball is snapped.
  preFoul(kind, pid) {
    const p = this.players.find(q => q.pid === pid); if (!p || this.phase !== 'pre') return null;
    const near = (list, x) => list.filter(q => q.ol || q.dl || q.stance3).sort((a, b) => Math.abs(a.p.x - x) - Math.abs(b.p.x - x))[0];
    p.preJump = { kind, t: 0 }; p.stance = false;
    if (kind === 'FS') { const d = near(this.D, p.p.x); if (d) d.preJump = { kind: 'react', t: 0, delay: 0.14 }; }
    else if (kind === 'ENC' || kind === 'NZI') { const o = near(this.O, p.p.x); p.preJump.tgt = o; if (o) o.preJump = { kind: kind === 'NZI' ? 'flinch' : 'hit', t: 0, delay: kind === 'NZI' ? 0.16 : 0.3 }; }
    return p;
  }
  preJumpStep(p, dt, env) {
    const j = p.preJump; j.t += dt; if (j.delay && j.t < j.delay) { locomote(p, v2(), dt, env); return; }
    const t = j.t - (j.delay || 0), dirZ = p.unit === 'O' ? 1 : -1, los = this.losZ;
    p.stance = false; p.crouchT = 0.35;
    if (j.kind === 'FS') locomote(p, v2(0, t < 0.22 ? dirZ * 2.4 : 0), dt, env);                       // up and a step forward, then he freezes
    else if (j.kind === 'react' || j.kind === 'flinch') locomote(p, v2(0, t < 0.18 ? -dirZ * 1.6 : 0), dt, env);    // the man across jerks back
    else if (j.kind === 'hit') locomote(p, v2(0, t < 0.15 ? -dirZ * 1.2 : 0), dt, env);                 // he takes the contact
    else if (j.kind === 'ENC') { const o = j.tgt, gx = o ? o.p.x - p.p.x : 0, gz = o ? o.p.z + 0.7 - p.p.z : los - 0.4 - p.p.z, m = Math.hypot(gx, gz) || 1;
      locomote(p, m > 0.12 && t < 0.6 ? v2(gx / m * Math.min(3.6, m * 6), gz / m * Math.min(3.6, m * 6)) : v2(), dt, env); }
    else { const tz = j.kind === 'NZI' ? los - 0.25 : los - 0.05, gz = tz - p.p.z; locomote(p, v2(0, Math.abs(gz) > 0.05 && t < 0.6 ? Math.sign(gz) * Math.min(3.2, Math.abs(gz) * 7) : 0), dt, env); }     // NZI / OFS: into the neutral zone
  }

  // ---------------- flag watch ----------------
  // The engine records the fouls players actually commit, each a thing you can see happen: a blocker hanging on to a man who beat him,
  // a DB with a fistful of jersey, a receiver shoving off, a hit on the passer well after the throw. Each carries how plain it was
  // (sev 0..1). The match decides what the officials flag (RULES.chance: plain ones nearly always, marginal ones hardly ever).
  // Every event: k, t (seconds after the snap), at (engine time, for replays), x, z, and the offender's pid.
  tryP(k, p) { const T = typeof RULES !== 'undefined' && RULES.TRY; return T && T[k] ? T[k] * RULES.disc(p && p.A ? p.A.awr : 65) * (this.o.penK != null ? this.o.penK : 1) : 0; }
  fev(o) { o.t = this.liveT; o.at = this.t; if (this.flagEv) this.flagEv.push(o); return o; }
  seen(key) { const S = this.flagSeen || (this.flagSeen = new Set()); if (S.has(key)) return true; S.add(key); return false; }
  hitEv(a, b, j) {     // contact after the throw: a late hit on the passer, or a collision with the receiver before the ball gets there
    const o = a.unit === 'O' ? a : b, d = o === a ? b : a; if (d.unit !== 'D' || o.unit !== 'O') return;
    if (o === this.passer && this.throwT != null) { if (j < 80) return; const dt = this.t - this.throwT; if (dt < 0.12 || this.seen('l' + d.pid)) return;
      // a hit a beat after the release is part of the play; one well after it is roughing
      this.fev({ k: 'late', d: d.pid, q: o.pid, dt, j, x: o.p.x, z: o.p.z, sev: cl((dt - 0.42) / 0.3, 0, 1) * (j > 220 ? 1 : 0.75), awr: d.A.awr }); return; }
    const B = this.ball, r = B.target; if (!this.air || B.state !== 'air' || !B.land || B.away || o !== r || !r || r.unit !== 'O') return;
    const tl = B.T - B.t; if (tl < 0.05 || tl > 1.1) return;
    const lx = B.land.x - r.p.x, lz = B.land.z - r.p.z, ld = Math.hypot(lx, lz) || 1, ahead = ((d.p.x - r.p.x) * lx + (d.p.z - r.p.z) * lz) / ld, catchable = ld < 2.6;
    // who ran into whom: the one moving into the other made the contact
    const nx = d.p.x - r.p.x, nz = d.p.z - r.p.z, nm = Math.hypot(nx, nz) || 1, dIn = -(d.vel.x * nx + d.vel.z * nz) / nm, rIn = (r.vel.x * nx + r.vel.z * nz) / nm;
    if (dIn >= rIn - 0.3) { if (this.seen('p' + d.pid)) return; this.fev({ k: 'pi', d: d.pid, r: r.pid, x: r.p.x, z: r.p.z, hit: true, catchable, sev: cl((j - 110) / 240, 0, 1) * (catchable ? 1 : 0.3) * (ahead > 0.3 ? 0.35 : 1) * (tl > 0.25 ? 1 : 0.5), awr: d.A.awr }); }
    else if (ahead > 0.3) { if (this.seen('o' + r.pid)) return; this.fev({ k: 'opi', r: r.pid, d: d.pid, x: r.p.x, z: r.p.z, catchable, sev: cl((j - 60) / 300, 0, 1) * (catchable ? 0.95 : 0.45), awr: r.A.awr }); }
  }
  relEv(q) {          // a rusher who drives through the passer as he lets it go (most pull up: only a full-speed shot is a flag)
    if (!this.flagEv || this.ret) return; let best = null, bd = 9; for (const d of this.D) { if (!d.upright() || d.bondBy) continue; const dd = Math.hypot(d.p.x - q.p.x, d.p.z - q.p.z); if (dd < bd) { bd = dd; best = d; } }
    if (!best || bd > 2) return; const cv = ((q.p.x - best.p.x) * best.vel.x + (q.p.z - best.p.z) * best.vel.z) / (bd || 1); if (cv > 4) this.fev({ k: 'rel', d: best.pid, dist: bd, cv, x: q.p.x, z: q.p.z, sev: cl((cv - 4.5) / 3, 0, 1) * (bd < 1.1 ? 1 : 0.5), awr: best.A.awr });
  }
  ibbEv(b, d) {        // a return blocker who takes a man on from behind
    const f = d.fwd(), dx = b.p.x - d.p.x, dz = b.p.z - d.p.z, m = Math.hypot(dx, dz) || 1, back = -(f.x * dx + f.z * dz) / m; if (back < 0.55) return;
    this.fev({ k: 'ibb', b: b.pid, d: d.pid, x: b.p.x, z: b.p.z, sev: cl((back - 0.6) / 0.3, 0, 1) * (this.r() < this.tryP('ibb', b) ? 1 : 0.3), awr: b.A.awr });
  }
  tackleEv(d, c, J) {   // at first contact on the ball carrier
    const h = d.contactH, pocket = c === this.qb && this.pass && !this.thrown && !this.scramble;
    // a hand in the face mask: rare, and plain to see (his head gets yanked round)
    if (h > 1.15 && this.r() < this.tryP('fm', d) * (h > 1.45 ? 2.2 : 1)) { const s = this.r() < 0.5 ? -1 : 1; c.nkV.z += s * 8; c.yawVel = cl(c.yawVel + s * 2.4, -4.5, 4.5);
      this.fev({ k: 'fm', d: d.pid, c: c.pid, h, J, x: c.p.x, z: c.p.z, sev: 0.95, awr: d.A.awr }); }
    if (pocket && h > 1.45 && J > 200 && this.r() < this.tryP('helm', d)) this.fev({ k: 'helm', d: d.pid, q: c.pid, h, J, x: c.p.x, z: c.p.z, sev: 0.9, awr: d.A.awr });
    // a runner on the sideline driven out with a big shot when he was giving himself up
    if (Math.abs(c.p.x) > FIELD.halfW - 0.9 && J > 500) this.fev({ k: 'ur', d: d.pid, c: c.pid, J, x: c.p.x, z: c.p.z, sev: cl((J - 500) / 450, 0, 1) * (len2(c.vel) < 3.5 ? 1 : 0.55), awr: d.A.awr });
  }

  // ---------------- at the line: press, jam and release; no knockdowns between receivers and DBs before the throw ----------------
  // Inside 5 yards a pressing corner and his receiver hand-fight: the corner punches (press technique, strength), the receiver answers
  // with a release (speed, swim or rip: quickness, route craft, strength). Nobody goes down from it. A jammed receiver is slowed and
  // pushed off his line; a clean release turns the corner and buys the receiver a step. Contact stops at 5 yards. Past it, before the
  // throw, bumps are soft and a DB who grabs or runs a man off his route has fouled him (grabTry, wrDB); once the ball is in the air,
  // a beaten DB who grabs an arm is pass interference and a receiver who shoves off is OPI (airTry).
  lineFight(dt) {
    if (this.ret || this.phase !== 'live') return;
    const j5 = this.losZ + 5 * YD;
    for (const r of this.receivers) {
      const h = r.hf;
      if (h && !h.done) { h.t += dt; const d = h.d;
        if (h.t >= h.dur || this.thrown || r.p.z > j5 || !r.upright() || !d.upright() || this.carrier !== this.qb) this.jamEnd(r);
        else { const dx = r.p.x - d.p.x, dz = r.p.z - d.p.z, m = Math.hypot(dx, dz) || 1e-6; if (m < 0.72) { const k = (0.72 - m) * 0.5; r.p.x += dx / m * k; r.p.z += dz / m * k; d.p.x -= dx / m * k; d.p.z -= dz / m * k; } }
      } else if (!h && r.pressBy && !this.thrown && this.ball.state !== 'snap' && r.p.z < j5 - 0.4 && this.liveT < 1.6) {
        const d = r.pressBy; if (d.cover === r && d.upright() && r.upright() && !d.bondBy && Math.hypot(r.p.x - d.p.x, r.p.z - d.p.z) < 1.25) this.jamStart(r, d);
      }
      if (!this.thrown && r.upright() && r.ri !== r.lastRi) { if (r.lastRi != null && r.p.z > j5) this.pushOffTry(r); r.lastRi = r.ri; }
    }
    if (!this.thrown) { for (const d of this.D) if (d.job === 'man' && d.cover && !d.grabChk && !d.grabOn) this.grabTry(d); }
    else if (this.air) this.airTry();
    for (const d of this.D) if (d.grabOn) this.grabStep(d, dt);
    for (const p of this.players) { if (p.holdOn) this.holdStep(p, dt); if (p.shoveT > 0) p.shoveT = Math.max(0, p.shoveT - dt); }
  }
  jamStart(r, d) {
    const A = r.A, D = d.A, bx = this.ballX;
    // his release: the one he is best at, with a little guessing
    const mv = [['speed', A.spd * 0.45 + A.acc * 0.3 + A.rte * 0.25], ['swim', A.agi * 0.4 + A.rte * 0.35 + A.str * 0.25 + 10], ['rip', A.str * 0.45 + A.rte * 0.3 + A.agi * 0.25 + 15]];     // (each scaled to the same average receiver)
    for (const m of mv) m[1] += this.gauss() * 3; mv.sort((a, b) => b[1] - a[1]);
    const rel = mv[0][1] + (r.tr.includes('deep') && mv[0][0] === 'speed' ? 4 : 0);
    const jam = D.mcv * 0.45 + D.agi * 0.2 + D.awr * 0.15 + D.str * 0.2 + (d.tr.includes('shutdown') ? 5 : 0) + cl((d.mass - r.mass) / 4, -4, 4);
    // (a receiver's release numbers run ~14 above a corner's press numbers on the rating scales: an even match-up is a clean release
    // about 45% of the time, a hand fight 38%, jammed 17%)
    const win = (rel - jam - 14) / 14 + 0.07 + this.gauss() * 0.6;
    // which way he wants to go: where his route goes first; straight up, away from the corner's leverage
    const w = r.route && r.route[0], lat = w ? w.x - r.p.x : 0, lev = Math.sign(d.p.x - r.p.x) || (r.p.x > bx ? -1 : 1);
    const sx = Math.abs(lat) > 0.6 ? Math.sign(lat) : -lev, res = win > 0.15 ? 'clean' : win < -0.5 ? 'jam' : 'fight';
    const dur = res === 'clean' ? cl(0.24 - (win - 0.15) * 0.08, 0.12, 0.24) : res === 'jam' ? cl(0.4 + (-0.5 - win) * 0.3, 0.4, 0.8) : 0.3;
    r.hf = { d, t: 0, dur, res, move: mv[0][0], sx, pushX: Math.sign(r.p.x - bx) || -lev, done: false }; r.hfOn = d; d.hfOn = r;
    this.fx.push({ kind: 'grab', at: V3((r.p.x + d.p.x) / 2, 1.25, (r.p.z + d.p.z) / 2), j: 80 });
    if (res === 'jam') { this.note(d, true, 'Jammed his man at the line'); this.note(r, false, 'Jammed at the line'); this.emit(`${d.name} jams ${r.name} at the line`, 'info'); }
    else if (res === 'clean') this.note(r, true, 'Beat the press');
  }
  jamEnd(r) {
    const h = r.hf; if (!h || h.done) return; h.done = true; const d = h.d; r.hfOn = null; if (d.hfOn === r) d.hfOn = null;
    // beaten at the line: he opened his hips the wrong way and needs a beat to turn and run (he does not fall)
    if (h.res === 'clean' && d.upright()) { d.vel.x *= 0.5; d.vel.z *= 0.5; d.yawVel = cl(d.yawVel + h.sx * 2.2, -4.5, 4.5); d.seenV = v2(); d.hfRec = this.t + 0.28; d.hfSx = h.sx; }
  }
  // the receiver while the hands are fighting (routeAI hook): a jammed man is pushed toward the sideline, a winner is through
  jamRoute(r, dt, env) {
    const h = r.hf; if (!h || h.done) return false;
    const up = h.res === 'jam' ? 1.5 : h.res === 'fight' ? 2.8 : 4.6, lat = h.res === 'jam' ? h.pushX * 1.2 : h.sx * (h.move === 'speed' ? 2.4 : 1.4);
    locomote(r, v2(lat, up), dt, env); slewHeading(r, Math.atan2(lat * 0.4, 1), 7, dt); r.crouchT = 0.32; return true;
  }
  // the pressing corner (coverAI hook): square in front of him with his hands on him; beaten, he turns and runs to catch up
  jamCover(d, dt, env) {
    if (d.hfRec > this.t && d.cover) { const r = d.cover, tx = r.p.x - (d.hfSx || 0) * 0.7, tz = r.p.z + 0.4, mx = tx - d.p.x, mz = tz - d.p.z, mm = Math.hypot(mx, mz) || 1, sp = Math.min(d.vmax * 0.7, mm * 4);
      locomote(d, v2(mx / mm * sp, mz / mm * sp), dt, env); if (len2(d.vel) > 1) slewHeading(d, Math.atan2(d.vel.x, d.vel.z), 5, dt); d.crouchT = 0.2; return true; }
    const r = d.hfOn; if (!r || !r.hf || r.hf.done || r.hf.d !== d) return false;
    const h = r.hf, lose = h.res === 'clean', tx = r.p.x + (lose ? -h.sx * 0.3 : h.res === 'jam' ? h.pushX * 0.12 : h.sx * 0.25), tz = r.p.z + 0.78, mx = tx - d.p.x, mz = tz - d.p.z, mm = Math.hypot(mx, mz) || 1;
    const sp = Math.min(lose ? 2.6 : d.vmax * 0.7, mm * 5 + Math.max(0, r.vel.z) * (lose ? 0.3 : 1));
    locomote(d, v2(mx / mm * sp, mz / mm * sp), dt, env); slewHeading(d, Math.atan2(r.p.x - d.p.x, r.p.z - d.p.z), 8, dt); d.crouchT = 0.4; return true;
  }
  // a receiver and a DB (or a linebacker) bump before the throw (resolve hook): hand fighting, never a knockdown. The receiver keeps
  // his line (the defender gives way). Past 5 yards, a defender who runs through him and knocks him off his route has fouled him.
  wrDB(a, b, ov) {
    if (this.thrown || this.ret || this.phase !== 'live') return false;
    if (a.unit === b.unit) return this.wrMate(a, b, ov);
    const r = a.unit === 'O' ? a : b, d = r === a ? b : a;
    if (r.role !== 'route' || !r.upright() || !d.upright()) return false;
    const n = ov.n, hm = Math.hypot(n.x, n.z); if (hm < 0.3) return true;
    const s = r === a ? 1 : -1, nx = n.x / hm * s, nz = n.z / hm * s;       // from the defender toward the receiver
    const fight = !!(r.hf && !r.hf.done && r.hf.d === d), wr = fight ? 0.45 : d.dl ? 0.5 : 0.22, push = Math.max(0, ov.depth * hm - 0.01) * 0.6;
    r.p.x += nx * push * wr; r.p.z += nz * push * wr; d.p.x -= nx * push * (1 - wr); d.p.z -= nz * push * (1 - wr);
    const vn = (r.vel.x - d.vel.x) * nx + (r.vel.z - d.vel.z) * nz; if (vn >= 0) return true;
    const dIn = d.vel.x * nx + d.vel.z * nz, rIn = -(r.vel.x * nx + r.vel.z * nz), past = r.p.z > this.losZ + 5 * YD;
    // the defender ran through him downfield: he is knocked off his line (stumbles, stays up) and that is illegal contact
    const knock = past && !fight && dIn > rIn + 2.5 && -vn > 4 && !r.grabbedBy, kr = fight ? 0.55 : knock ? 0.5 : 0.2;
    r.vel.x -= nx * vn * kr; r.vel.z -= nz * vn * kr; d.vel.x += nx * vn * (1 - kr); d.vel.z += nz * vn * (1 - kr);
    if (knock) { r.om.x += nx * 0.7; r.om.z += nz * 0.7; if (!this.seen('k' + d.pid)) this.fev({ k: 'ic', d: d.pid, r: r.pid, x: d.p.x, z: d.p.z, dz: (r.p.z - this.losZ) / YD, sev: cl((-vn - 5) / 3, 0.3, 1), awr: d.A.awr }); }
    return true;
  }
  // a receiver on his route and a teammate (a lineman, a crossing receiver), or two defenders in coverage, before the throw:
  // they slide off each other, nobody goes down
  wrMate(a, b, ov) {
    if (a.unit === 'O' && a.role !== 'route' && b.role !== 'route') return false; if (a.unit === 'D' && (!this.pass || a.dl || b.dl || a.bondBy || b.bondBy)) return false; if (a === this.carrier || b === this.carrier || !a.upright() || !b.upright()) return false;
    const n = ov.n, hm = Math.hypot(n.x, n.z); if (hm < 0.3) return true; const nx = n.x / hm, nz = n.z / hm, wa = a.unit === 'D' ? 0.5 : a.role === 'route' ? 0.35 : 0.65, push = Math.max(0, ov.depth * hm - 0.01) * 0.6;
    a.p.x += nx * push * wa; a.p.z += nz * push * wa; b.p.x -= nx * push * (1 - wa); b.p.z -= nz * push * (1 - wa);
    const vn = (a.vel.x - b.vel.x) * nx + (a.vel.z - b.vel.z) * nz; if (vn >= 0) return true;
    a.vel.x -= nx * vn * wa * 0.6; a.vel.z -= nz * vn * wa * 0.6; b.vel.x += nx * vn * (1 - wa) * 0.6; b.vel.z += nz * vn * (1 - wa) * 0.6; return true;
  }
  // a man defender getting beaten downfield before the throw: grab him, or play it straight (one look a play)
  grabTry(d) {
    const r = d.cover; if (!r || r.role !== 'route' || !r.upright() || !d.upright() || d.bondBy || (r.hf && !r.hf.done)) return;
    if (r.p.z < this.losZ + 5.5 * YD || this.carrier !== this.qb) return;
    const dx = r.p.x - d.p.x, dz = r.p.z - d.p.z, m = Math.hypot(dx, dz); if (m > 1.1 || m < 0.25) return;
    const sep = ((r.vel.x - d.vel.x) * dx + (r.vel.z - d.vel.z) * dz) / m; if (sep < 1.6) return;      // he is pulling away
    d.grabChk = true; if (this.r() >= this.tryP('grab', d)) return;
    d.grabOn = r; d.grabT = 0.28 + this.r() * 0.2; r.grabbedBy = d; this.note(d, false, 'Grabbed a receiver');
    this.fev({ k: 'grab', d: d.pid, r: r.pid, x: d.p.x, z: d.p.z, dz: (r.p.z - this.losZ) / YD, sev: 0.9, awr: d.A.awr });
  }
  grabStep(d, dt) {
    const r = d.grabOn; d.grabT -= dt;
    if (d.grabT <= 0 || !r.upright() || !d.upright() || (this.thrown && !this.air) || this.carrier === r) { d.grabOn = null; r.grabbedBy = null; return; }
    // he hangs on: the receiver is dragged back toward the defender's speed and turned a little
    const k = 1 - Math.exp(-6 * dt); r.vel.x += (d.vel.x - r.vel.x) * k * 0.65; r.vel.z += (d.vel.z - r.vel.z) * k * 0.65;
    const dx = r.p.x - d.p.x, dz = r.p.z - d.p.z, m = Math.hypot(dx, dz) || 1e-6; if (m > 0.85) { const pull = Math.min(m - 0.85, 3 * dt); d.p.x += dx / m * pull; d.p.z += dz / m * pull; }
  }
  // the ball is in the air: a beaten defender may grab an arm before it gets there (pass interference); a receiver with a man
  // in front of him may shove him off it (offensive pass interference). One look each a play.
  airTry() {
    const B = this.ball, r = B.target; if (B.state !== 'air' || !B.land || B.away || !r || r.unit !== 'O' || !r.upright()) return;
    const tl = B.T - B.t; if (tl < 0.1 || tl > 0.8) return;
    const lx = B.land.x - r.p.x, lz = B.land.z - r.p.z, ld = Math.hypot(lx, lz) || 1e-6; if (ld > 3.2) return;
    for (const d of this.D) { if (!d.upright() || d.dl) continue; const dx = d.p.x - r.p.x, dz = d.p.z - r.p.z, m = Math.hypot(dx, dz); if (m > 1.05) continue;
      const ahead = (dx * lx + dz * lz) / ld, dLand = Math.hypot(B.land.x - d.p.x, B.land.z - d.p.z);
      if (ahead < 0.2 && dLand > ld + 0.5 && !d.piChk) { d.piChk = true;      // beaten: the receiver is closer to the ball
        if (this.r() < this.tryP('pi', d)) { d.grabOn = r; d.grabT = 0.3; r.grabbedBy = d; this.note(d, false, 'Pass interference');
          this.fev({ k: 'pi', d: d.pid, r: r.pid, x: r.p.x, z: r.p.z, grab: true, catchable: ld < 2.6, sev: ld < 2.2 ? 0.9 : 0.45, awr: d.A.awr }); } }
      else if (ahead > 0.35 && !r.opiChk && m < 0.95) { r.opiChk = true;      // he has position on the ball: the receiver may push him off it
        if (this.r() < this.tryP('opi', r)) { this.shove(r, d, 2.4); this.fev({ k: 'opi', r: r.pid, d: d.pid, x: r.p.x, z: r.p.z, shove: true, catchable: ld < 2.6, sev: 0.88, awr: r.A.awr }); } }
    }
  }
  // at the top of his break, downfield, with a man on him: does he push off to get open? (the route's OPI)
  pushOffTry(r) {
    let d = null, dm = 1.2; for (const x of this.D) { if (!x.upright() || x.dl) continue; const m = Math.hypot(x.p.x - r.p.x, x.p.z - r.p.z); if (m < dm) { dm = m; d = x; } }
    if (!d || this.seen('s' + r.pid) || this.r() >= this.tryP('push', r)) return;
    this.shove(r, d, 2.2); this.fev({ k: 'push', r: r.pid, d: d.pid, x: r.p.x, z: r.p.z, dz: (r.p.z - this.losZ) / YD, shove: true, sev: 0.85, awr: r.A.awr });
  }
  shove(p, d, dv) { const dx = d.p.x - p.p.x, dz = d.p.z - p.p.z, m = Math.hypot(dx, dz) || 1; d.vel.x += dx / m * dv; d.vel.z += dz / m * dv; d.om.x += dx / m * 0.55; d.om.z += dz / m * 0.55; d.stun = Math.max(d.stun || 0, 0.35); p.shoveT = 0.3; p.shoveOn = d; }
  // a beaten blocker who will not let go (shed hook): he hangs on, drags and turns his man, sometimes pulls him down
  holdTry(b, d, pp) {
    if (this.phase !== 'live' || !b.upright() || !d.upright() || b.holdOn || d.heldBy) return false;
    if (this.r() >= this.tryP(this.ret ? 'rhold' : 'hold', b) * (pp ? 1.25 : 0.85) * (b.ol ? 1 : 0.8)) return false;
    const pull = (b.A.str - d.A.str) / 35 + (b.mass - d.mass) / 60 + this.gauss() * 0.35;
    b.holdOn = d; b.holdT = 0.4 + this.r() * 0.3; b.holdPull = pull; d.heldBy = b; this.note(b, false, 'Held his man');
    // how plain it is: the officials watch the point of attack. A man held as he was getting to the ball (or pulled to the ground) is a flag;
    // a tug on the back side, away from the ball, they let go
    const bc = this.carrier || this.qb, dc = bc ? Math.hypot(d.p.x - bc.p.x, d.p.z - bc.p.z) : 9, dn = pull > 0.45;
    const sev = dn ? (dc < 8 ? 1 : 0.78) : dc < 3.5 ? 0.9 : dc < 6 ? 0.68 : 0.48;
    this.fev({ k: this.ret ? 'rhold' : 'hold', b: b.pid, d: d.pid, pp: !!pp, x: b.p.x, z: b.p.z, down: dn, dc, sev, awr: b.A.awr });
    return true;
  }
  holdStep(b, dt) {
    const d = b.holdOn; b.holdT -= dt;
    const dx = d.p.x - b.p.x, dz = d.p.z - b.p.z, m = Math.hypot(dx, dz) || 1e-6;
    if (b.holdT <= 0 || m > 1.7 || !b.upright() || this.phase !== 'live' || this.carrier === d || d.bondBy) { b.holdOn = null; d.heldBy = null; return; }
    // he leans back on the jersey: the rusher is dragged back toward him and turned (a strong man drags him to the ground)
    const ux = -dx / m, uz = -dz / m, F = 700 + 8 * b.A.str + Math.max(0, m - 0.8) * 1500;
    d.vel.x += ux * F / d.mass * dt; d.vel.z += uz * F / d.mass * dt; b.vel.x -= ux * F * 0.35 / b.mass * dt; b.vel.z -= uz * F * 0.35 / b.mass * dt;
    d.yawVel = cl(d.yawVel + (dx * d.vel.z - dz * d.vel.x > 0 ? 1 : -1) * 5 * dt, -3, 3);
    if (b.holdPull > 0.45 && !b.pulled && b.holdT < 0.25) { b.pulled = true; d.om.x += ux * 2.6; d.om.z += uz * 2.6; d.reflexT = 0.3; }
    if (m < 0.68) { const k = (0.68 - m) * 0.5; d.p.x += dx / m * k; d.p.z += dz / m * k; b.p.x -= dx / m * k; b.p.z -= dz / m * k; }
  }
  canBlock(b) { return b.role === 'block' || b.role === 'pp' || b.ol || (this.thrown && !this.air && this.carrier !== b) || (this.handed && this.kind === 'run' && b !== this.carrier); }
  // A block is a breakable bond: the blocker holds and drives, the defender works to shed. Ratings decide who wins.
  blockBond(b, d, dt) {
    if (!b.upright() || !d.upright() || this.phase !== 'live') return this.shed(b, d, null);
    const dx = d.p.x - b.p.x, dz = d.p.z - b.p.z, dist = Math.hypot(dx, dz) || 1e-6, n = v2(dx / dist, dz / dist);
    if (dist > (d.bondT < 0.4 ? 2.4 : 2.0)) return this.shed(b, d, null);     // a block just forming has some slack while they come together
    const F = Math.max(0, 3000 * (dist - 0.72));
    b.vel.x += n.x * F / b.mass * dt; b.vel.z += n.z * F / b.mass * dt; d.vel.x -= n.x * F / d.mass * dt; d.vel.z -= n.z * F / d.mass * dt;
    const pp = this.pass && !this.thrown && this.carrier === this.qb && !this.scramble, Ab = b.A, Ad = d.A;
    if (pp) { const q = this.qb, ax = d.p.x - q.p.x, az = d.p.z - q.p.z, am = Math.hypot(ax, az) || 1, F2 = 300 + 6 * Ab.pbk; d.vel.x += ax / am * F2 / d.mass * dt; d.vel.z += az / am * F2 / d.mass * dt; }
    else { const c = this.carrier || this.qb, side = Math.sign(d.p.x - c.p.x) || Math.sign(d.p.x - b.p.x) || 1; let ux = (b.asgX && this.bondAge(d) < 0.9 ? b.asgX : side) * 0.75 + n.x * 0.35, uz = 0.55 + n.z * 0.35; const um = Math.hypot(ux, uz) || 1; ux /= um; uz /= um;
      const drive = 400 + 9 * Ab.rbk + (b.tr.includes('mauler') ? 150 : 0); d.vel.x += ux * drive / d.mass * dt; d.vel.z += uz * drive / d.mass * dt; }
    d.bondT += dt;
    // a block only matters while the ball is near it: the QB running out of the pocket, or a returner long gone, and the man works free much sooner
    const qbLoose = this.qbOutT && this.carrier === this.qb && !this.thrown && d.job !== 'man';
    if (pp && d.contain && this.qb.vel.x * (Math.sign(d.p.x - this.ballX) || 1) > 2.5) d.bondT += dt * 2 * Math.min(1, this.iq);     // a contain end feels the QB drifting his way and works to get off and stay outside him
    if (qbLoose && Math.hypot(d.p.x - this.qb.p.x, d.p.z - this.qb.p.z) > 2.5) { d.bondT += dt * 1.4 * Math.min(1, this.iq);
      // the pocket is gone: a lineman can't wall off a rusher from a QB running around 4+ m away, so the rusher gets off him and chases
      const sd = Math.sign(d.p.x - this.ballX) || 1, past = (this.qb.p.x - d.p.x) * sd > 0.6;     // (or he got outside of me: off the block and after him)
      if (this.iq > 0 && (past || Math.hypot(d.p.x - this.qb.p.x, d.p.z - this.qb.p.z) > 4) && this.t > this.qbOutT + 0.3 + (d.react || 0.2) * 1.5) { d.noBondT = this.t + 1.2; return this.shed(b, d, null); } }     // (and the next lineman can't just pick him up again)
    else if (this.ret && this.carrier && this.carrier.unit === 'O') { const c = this.carrier, ex = d.p.x - c.p.x, ez = d.p.z - c.p.z, ed = Math.hypot(ex, ez) || 1; if (ed > 9 && (c.vel.x * ex + c.vel.z * ez) / ed < 1) d.bondT += dt * 1.5 * Math.min(1, this.iq); }
    if (Math.abs(d.p.x) > FIELD.halfW + 0.6) return this.shed(b, d, null);      // driven out of bounds: the block is over
    if (d.helper && (d.helper.help !== d || Math.hypot(d.helper.p.x - d.p.x, d.helper.p.z - d.p.z) > 1.6)) { if (d.helper.help === d) d.helper.help = null; d.helper = null; }
    if (d.shedNeed === undefined) {
      const massK = Math.pow(b.mass / d.mass, 0.25);
      let adv;
      if (pp) {
        const mv = d.rushMove;
        if (mv === 'bull') adv = (Ab.pbk * 0.6 + Ab.str * 0.4 + (b.tr.includes('wall') ? 6 : 0)) / (Ad.pow * 0.6 + Ad.str * 0.4 + (d.tr.includes('bullrush') ? 6 : 0)) * massK;
        else if (mv === 'speed') adv = (Ab.pbk * 0.65 + Ab.agi * 0.2 + Ab.awr * 0.15 + (b.tr.includes('wall') ? 6 : 0)) / (Ad.prs * 0.6 + Ad.spd * 0.25 + Ad.acc * 0.15 + (d.tr.includes('speedrush') ? 6 : 0));
        else adv = (Ab.pbk * 0.6 + Ab.awr * 0.4) / (Ad.prs * 0.5 + Ad.agi * 0.3 + Ad.awr * 0.2);
        if (!b.ol) adv *= b.posName === 'TE' ? 0.9 : 0.8;
        if (d.helper) adv *= 1.6;
        // an even matchup holds past 2.5 s about nine times in ten (NFL pass-block win rate); a great rusher on a weak tackle wins a third of the time
        d.shedNeed = 1.8 + 3.5 * Math.pow(adv, 3);      // (no roll: the hand fight below sets when he gets off; see handFight)
      } else {
        adv = (Ab.rbk * 0.7 + Ab.str * 0.3 + (b.tr.includes('mauler') ? 6 : 0)) / (Ad.bsh * 0.7 + Ad.str * 0.3) * massK;
        if (!d.dl) adv *= 1.1; if (!b.ol) adv *= (b.posName === 'TE' || b.posName === 'FB') ? 0.95 : 0.85;
        // an even run block holds past ~2.5 s about two times in three; a dominant tackle wins early more often
        d.shedNeed = ((this.ret ? 1.45 : 1.75) + 2.8 * Math.pow(adv, 3)) * (this.ret ? (this.ret.kind === 'punt' ? 1.0 : 1.2) : 1);     // return blocks are open-field shields: harder to shed in time
        if (!b.ol && this.catchT) d.shedNeed *= 0.5;      // a skill player blocking in space is a stalk, not a drive block: it holds a second or so
      }
      if (d === this.userD) d.shedNeed *= this.as.shedK;      // user can fight off a block faster by working the stick (and his own Swim / Rip / Bull: userShed); how much faster depends on the level
      this.handFight0(b, d, pp);
    }
    this.handFight(b, d, dt);
    const cc = this.carrier, cd = cc ? Math.hypot(cc.p.x - d.p.x, cc.p.z - d.p.z) : 9;
    // he can only rip off the block for a runner going by on his free side (not through his blocker)
    let reach = cd < 1.1 && d.shedP > 0.7; if (reach) { const ex = cc.p.x - d.p.x, ez = cc.p.z - d.p.z, el = cd || 1, bx = b.p.x - d.p.x, bz = b.p.z - d.p.z, al = (bx * ex + bz * ez) / el, lat = Math.abs(bx * ez - bz * ex) / el; if (al > 0.1 && al < el + 0.2 && lat < 0.55) reach = false; }
    if (d.shedP >= 1 || reach) this.shed(b, d, reach ? 'reaches off the block' : 'sheds the block');
  }
  // The hand fight. The first punch decides who has inside hands: a rusher coming hard and low into a blocker still setting wins it, a
  // blocker sitting in his set with his hands ready wins it (ins: + the rusher's hands are inside, - the blocker's). From there he works
  // off the block at a rate set by leverage: inside hands, the lower pad level, and how far he has got to the blocker's shoulder (the edge).
  // The blocker re-sets his punch every ~0.7 s; just after it his hands are out and a swim or a rip under them works. Moves are forces
  // in this fight (shedScore), timed by the AI rusher's feel for the rhythm or by your thumb.
  handFight0(b, d, pp) {
    const Ab = b.A, Ad = d.A, ux = b.p.x - d.p.x, uz = b.p.z - d.p.z, um = Math.hypot(ux, uz) || 1, cv = (d.vel.x * ux + d.vel.z * uz) / um + (b.vel.x * ux + b.vel.z * uz) / um;     // who fires out harder: his speed into the blocker minus the blocker's into him
    const hb = pp ? Ab.pbk : Ab.rbk, hd = pp ? Ad.prs : Ad.bsh, sk = cl(((Ad.awr || 60) + hd) / 200, 0, 1);
    d.hf = { pp, ins: cl((hd - hb) / 40 + cv / 6 + ((d.crouch || 0) - (b.crouch || 0)) * 0.6, -1, 1), B: d.bondT || 0, punch: 0.12, next: 0.35 + (1 - sk) * 0.5, sk, win: false, lev: 0, ang: 0 };
    d.shedP = 0; if (PHYS.dbgS) PHYS.dbgS.push({ pp, need: d.shedNeed, r: null });
  }
  handFight(b, d, dt) {
    const hf = d.hf; if (!hf) return;
    if (PHYS.dbgOldShed) { d.shedP = d.bondT / (d.shedNeed * (hf.oldU || (hf.oldU = 0.55 + this.r() * 0.9))); return; }     // QA: the old rolled shed time, for A/B runs
    const bt = d.bondT, dB = Math.max(0, bt - hf.B); hf.B = bt;
    const hb = hf.pp ? b.A.pbk : b.A.rbk, hd = hf.pp ? d.A.prs : d.A.bsh;
    hf.lev = cl(((d.crouch || 0) - (b.crouch || 0)) * 2.2, -1, 1);       // pad level: the low man wins
    // the edge: how far off the line from the blocker to the ball he has worked (around his shoulder, not back behind him)
    const c = hf.pp ? this.qb : (this.carrier || this.qb), gx = c.p.x - b.p.x, gz = c.p.z - b.p.z, gm = Math.hypot(gx, gz) || 1, rx = d.p.x - b.p.x, rz = d.p.z - b.p.z;
    hf.ang = cl((Math.abs(rx * gz - rz * gx) / gm - 0.3) / 0.5, 0, 1) * ((rx * gx + rz * gz) / gm > -0.2 ? 1 : 0.4) * (hf.pp ? 1 : gm < 5 ? 0.6 : 0.25);     // (a run block: the edge only counts with the runner coming at him)
    const Tp = 0.95 - hb * 0.004, ph = bt - hf.punch;
    if (ph > Tp) { hf.punch = bt; hf.ins = cl(hf.ins - 0.18 * hb / Math.max(40, hd), -1, 1); }      // he re-fits his hands inside
    hf.win = ph > 0.08 && ph < 0.36;
    d.shedP += dB / d.shedNeed * (hf.pp ? cl(0.7 + 0.3 * hf.ins + 0.25 * hf.lev + 0.45 * hf.ang, 0.3, 1.8) : cl(0.62 + 0.25 * hf.ins + 0.2 * hf.lev + 0.3 * hf.ang, 0.3, 1.5));
    // the AI's move: a savvy rusher waits for the hands to come out, a raw one just goes
    if ((d !== this.userD || !(this.t - (d.userShedT || -9) < 1.5)) && bt > hf.next && (hf.win || bt > hf.next + 0.35 * hf.sk)) {     // (your man fights on his own when you leave the buttons alone)
      const rm = d.rushMove, mv = !hf.pp ? (hf.lev > 0.2 || hf.ins > 0.3 ? 'bull' : hf.ang > 0.3 ? 'rip' : 'swim') : rm === 'bull' ? 'bull' : rm === 'speed' ? 'rip' : 'swim';
      this.shedMove(b, d, mv, false); hf.next = bt + 0.7 + (1 - hf.sk) * 0.5;
    }
  }
  shedScore(b, d, mv) {
    const hf = d.hf, Ab = b.A, Ad = d.A, hb = hf.pp ? Ab.pbk : Ab.rbk, hd = hf.pp ? Ad.prs : Ad.bsh, massK = Math.pow(d.mass / b.mass, 0.25);
    if (mv === 'bull') return (Ad.pow * 0.5 + Ad.str * 0.5) / (hb * 0.5 + Ab.str * 0.5) * massK - 1 + 0.35 * hf.ins + 0.4 * hf.lev;
    if (mv === 'rip') return (hd * 0.5 + Ad.str * 0.5) / (hb * 0.6 + Ab.str * 0.4) - 1 + 0.45 * hf.ang + 0.25 * hf.lev + (hf.win ? 0.25 : -0.2);
    return (hd * 0.5 + Ad.agi * 0.5) / (hb * 0.6 + Ab.agi * 0.4) - 1 + 0.25 * hf.ang + 0.15 * hf.ins + (hf.win ? 0.35 : -0.3);      // swim
  }
  shedMove(b, d, mv, user) {
    const hf = d.hf, s = this.shedScore(b, d, mv);
    this.act(d, 'shed', { move: mv, ok: s > 0 });
    if (s > 0) { d.shedP += user ? 0.15 + Math.min(0.3, s * 0.6) : hf.pp ? 0.07 + Math.min(0.3, s * 0.4) : 0.04 + Math.min(0.15, s * 0.3); hf.ins = cl(hf.ins + 0.4, -1, 1); if (mv === 'bull') { b.vel.x -= (d.p.x - b.p.x) * 1.2; b.vel.z -= (d.p.z - b.p.z) * 1.2; } }
    else { d.shedP = Math.max(0, d.shedP - 0.04); hf.ins = cl(hf.ins - 0.22, -1, 1); }
    return s > 0;
  }
  // the hand-fight cue for your man (the match HUD lights the move that would work now)
  shedCue(p) {
    const b = p && p.bondBy; if (!b || !p.hf) return null;
    let best = 'swim', bs = -9; for (const mv of ['swim', 'rip', 'bull']) { const s = this.shedScore(b, p, mv); if (s > bs) { bs = s; best = mv; } }
    return { win: p.hf.win, best, ok: bs > 0, prog: cl(p.shedP || 0, 0, 1) };
  }
  // your Swim / Rip / Bull: right on the blocker's punch it works; mistimed, he resets his hands and you're stuck a beat
  userShed(p) {
    const inp = this.input, mv = inp.shed; inp.shed = false;
    const b = p.bondBy; p.userShedT = this.t; if (!b || !p.hf || p.shedCdU > 0 || !p.upright()) return;
    const ok = this.shedMove(b, p, mv === 'rip' || mv === 'bull' ? mv : 'swim', true);
    p.shedCdU = ok ? 0.25 : 0.6;
    if (p.shedP >= 1) this.shed(b, p, 'sheds the block');
  }
  // your tackle: Tackle (wrap up: sure), Hit (the big shot: more fumbles, more misses), Dive (leave your feet: the longest reach)
  userTackle(p) {
    const inp = this.input, want = inp.tackle; if (!want) return;
    if (inp.tackleAt == null) inp.tackleAt = this.t;
    const cc = this.carrier;
    if (cc && cc.unit !== p.unit && p !== cc && p.upright() && p.cooldown <= 0 && !p.engaged && !p.bondBy && !(p.lungeT > 0) && this.facing(p, cc) > -0.6) {
      const dd = Math.hypot(cc.p.x - p.p.x, cc.p.z - p.p.z), dive = want === 'dive' || (want !== 'hit' && dd > 2.1), style = dive ? null : want === 'hit' ? 'shoulder' : 'wrap';     // Tackle from too far: he leaves his feet
      if (dd < (want === 'hit' ? 2.4 : 3.4)) { inp.tackle = false; inp.tackleAt = null; this.startLunge(p, cc, dive, style); return; }
    }
    if (this.t - inp.tackleAt > 0.3) { inp.tackle = false; inp.tackleAt = null; }      // a press held 0.3 s for him to come into range
  }
  shed(b, d, why) {
    const pp = this.pass && !this.thrown && this.carrier === this.qb && why;
    if (why && this.phase === 'live') this.holdTry(b, d, !!pp);     // beaten while still engaged: does he let go, or hold?
    if (PHYS.dbgS && why && d.shedNeed) PHYS.dbgS.push({ pp: !!pp, need: d.shedNeed, r: d.bondT / d.shedNeed, shed: 1 });
    b.bond = null; d.bondBy = null; d.bondT = 0; d.shedNeed = undefined; d.shedCd = 0.9; b.assign = null; d.lastShedBy = b;
    if (d.helper) { d.helper.help = null; d.helper = null; }
    if (pp) { const q = this.qb, ux = q.p.x - d.p.x, uz = q.p.z - d.p.z, um = Math.hypot(ux, uz) || 1, side = Math.sign((d.p.x - b.p.x) * uz - (d.p.z - b.p.z) * ux) || (this.r() < 0.5 ? 1 : -1);
      const px = -uz / um * side, pz = ux / um * side, burst = d.rushMove === 'bull' ? 1.2 : 2.6; d.vel.x += ux / um * burst + px * burst * 0.8; d.vel.z += uz / um * burst + pz * burst * 0.8; b.vel.x *= 0.4; b.vel.z *= 0.4; b.reflexT = 0.25;
      this.note(b, false, 'Gave up pressure'); this.note(d, true, 'Beat his blocker'); this.emit(`${d.name} beats ${b.name}`, 'bad'); return; }
    if (why && this.phase === 'live') { this.note(d, true, 'Shed a block'); }
  }
  // Two bodies overlap: soft positional correction + inelastic momentum exchange + balance kick at the contact height.
  resolve(a, b, ov) {
    const n = ov.n, hm = Math.hypot(n.x, n.z);
    if (Math.abs(n.y) > 0.7 || hm < 0.3) { const top = n.y > 0 ? a : b; top.yOff = Math.min(0.18, (top.yOff || 0) + ov.depth * 0.3); return; }
    if (this.wrDB(a, b, ov)) return;      // a receiver and a DB before the throw: soft (see 'at the line')
    const nh = v2(n.x / hm, n.z / hm), mates = a.unit === b.unit;
    // the ball carrier (or the QB with the ball) is never moved by a teammate: the teammate gives way
    const cA = mates && a === this.carrier, cB = mates && b === this.carrier, cw = this.carrier === this.qb ? 50 : 4;    // a runner can still be slowed by his own blocker's back
    const ma = a.mass * (a.upright() ? 1 : 4) * (cA ? cw : 1), mb = b.mass * (b.upright() ? 1 : 4) * (cB ? cw : 1), wa = mb / (ma + mb), wb = 1 - wa;
    const push = Math.max(0, ov.depth * hm - 0.01) * 0.55;
    a.p.x += nh.x * push * wa; a.p.z += nh.z * push * wa; b.p.x -= nh.x * push * wb; b.p.z -= nh.z * push * wb;
    const vn = (a.vel.x - b.vel.x) * nh.x + (a.vel.z - b.vel.z) * nh.z; if (vn >= 0) return;
    if (mates) {     // teammates slide off each other: no bounce, no knockdown, and the carrier keeps his speed
      const j = -vn / (1 / ma + 1 / mb); a.vel.x += nh.x * j / ma; a.vel.z += nh.z * j / ma; b.vel.x -= nh.x * j / mb; b.vel.z -= nh.z * j / mb;
      if (j > 260 && !cA && !cB && a !== this.qb && b !== this.qb) { hitBody(a, nh.x * j / a.mass * 0.3, nh.z * j / a.mass * 0.3, ov.at.y, j * 0.3); hitBody(b, -nh.x * j / b.mass * 0.3, -nh.z * j / b.mass * 0.3, ov.at.y, j * 0.3); }
      return;
    }
    const j = -1.08 * vn / (1 / a.mass + 1 / b.mass);
    a.vel.x += nh.x * j / a.mass; a.vel.z += nh.z * j / a.mass; b.vel.x -= nh.x * j / b.mass; b.vel.z -= nh.z * j / b.mass;
    const blockHit = a.bond === b || b.bond === a || a.role === 'block' || b.role === 'block', kh = blockHit ? 0.35 : 1;
    if (j > 45 && !mates) {
      hitBody(a, nh.x * j / a.mass * kh, nh.z * j / a.mass * kh, ov.at.y, j * kh); hitBody(b, -nh.x * j / b.mass * kh, -nh.z * j / b.mass * kh, ov.at.y, j * kh);
      const c = this.carrier; if (c && ((a === c) || (b === c))) { c.lastHitBy = a === c ? b : a; c.lastHitT = this.t; if (this.secure && c.lastHitBy.unit !== c.unit) this.jarCheck(c, j * kh, a === c ? nh : v2(-nh.x, -nh.z), c.lastHitBy, ov.at.y); }
      if (this.flagEv && !this.ret && this.thrown && this.phase === 'live') this.hitEv(a, b, j);
      if (this.phase === 'live' && j > 200) { if (c && (a === c || b === c) && this.contactZ === null) { this.contactZ = c.p.z; this.contactT = this.t; } this.bigHit = Math.max(this.bigHit, j); this.fx.push({ kind: 'hit', at: ov.at, j }); }
      if (PHYS.onEvent && this.phase === 'live') PHYS.onEvent('hit', this, { j, at: ov.at, block: blockHit });
    }
  }
  // steer a teammate around the ball carrier instead of through him (the back setting up in protection, a lineman pulling past the QB)
  aroundCarrier(p, des) {
    const c = this.carrier; if (!c || c === p || c.unit !== p.unit || this.ball.state !== 'held') return des;
    const rx = c.p.x - p.p.x, rz = c.p.z - p.p.z, dist = Math.hypot(rx, rz); if (dist > 3.2) return des;
    const sp = len2(des); if (sp < 0.3 && dist > 0.75) return des;
    const ux = sp > 0.3 ? des.x / sp : -rx / (dist || 1), uz = sp > 0.3 ? des.z / sp : -rz / (dist || 1);
    const along = rx * ux + rz * uz, lat = rx * uz - rz * ux, clear = 0.95;      // lat > 0: he is to my right of travel
    if (dist < 0.75) { const k = (0.75 - dist) / 0.75 * 4; return v2(des.x - rx / (dist || 1) * k, des.z - rz / (dist || 1) * k); }   // too close: back off
    if (along <= 0 || Math.abs(lat) > clear) return des;
    const side = lat > 0 ? -1 : 1, px = uz * side, pz = -ux * side, k = (clear - Math.abs(lat)) / clear * Math.max(sp, 2.5) * 1.3;   // slide to the open side
    return v2(des.x + px * k, des.z + pz * k);
  }
  trips() {
    for (const a of this.players) {
      if (!a.upright() || (a.tripCd = Math.max(0, (a.tripCd || 0) - DT)) > 0) continue; const sp = len2(a.vel); if (sp < 2.5) continue;
      for (const b of this.players) {
        if (b === a || (b.bal !== 'down' && b.bal !== 'fall')) continue;
        const t = len2(b.th) || 1, ex = b.p.x + b.th.x / t * 1.5, ez = b.p.z + b.th.z / t * 1.5, vx = ex - b.p.x, vz = ez - b.p.z, u = cl(((a.p.x - b.p.x) * vx + (a.p.z - b.p.z) * vz) / (vx * vx + vz * vz), 0, 1);
        if (Math.hypot(a.p.x - (b.p.x + vx * u), a.p.z - (b.p.z + vz * u)) < 0.36) {
          // does he get his feet over the body? He has to have seen it (it went down in front of him a beat ago, longer the less aware he
          // is) and have the feet for it at that speed; a man who goes down right under him, or a fast man with no agility, gets tangled
          const seenT = (b.bal === 'down' ? 0.25 + (b.downT || 0) : b.fallT || 0) - (0.3 - (a.A.awr || 60) / 500), feet = 0.6 + (a.A.agi || 60) / 100 - Math.max(0, sp - 5) * 0.07;
          if (seenT > 0 && feet > 0.85) { a.tripCd = 0.8; a.om.x += a.vel.x / sp * 0.5; a.om.z += a.vel.z / sp * 0.5; this.act(a, 'jump', { hurdle: true }); break; }
          a.om.x += a.vel.x / sp * sp * 0.3; a.om.z += a.vel.z / sp * sp * 0.3; a.reflexT = 0.1; a.stun = 0.5; a.tripCd = 1.2; a.vel.x *= 0.7; a.vel.z *= 0.7; break;
        }
      }
    }
  }
  // First contact: momentum exchange + balance kicks where the hit lands + the wrap.
  contact(d, n, dist, shoulder, h) {
    const c = this.carrier; d.contactH = h;
    const face = d.lungeT > 0 || d.bondBy ? 1 : this.facing(d, c), sideOn = face < 0.35 ? 0.5 + 0.5 * cl((face + 0.15) / 0.5, 0, 1) : 1;   // side-on with no lunge: an arm tackle at best
    const vn = (c.vel.x - d.vel.x) * n.x + (c.vel.z - d.vel.z) * n.z, mC = c.mass * (c.truckT > 0 ? 1.2 : 1), mD = d.mass * (d.lungeT > 0 ? 1.1 : 1);
    let J = vn < 0 ? -1.05 * vn / (1 / mC + 1 / mD) * (shoulder ? 1 : 0.3) : 0;
    c.vel.x += n.x * J / c.mass; c.vel.z += n.z * J / c.mass; d.vel.x -= n.x * J / d.mass; d.vel.z -= n.z * J / d.mass;
    const hC = 1.0 - 0.2 * c.crouch, lowness = cl((hC - d.contactH) / hC, -0.6, 0.6); d.lowness = lowness;
    // truck stick: a lowered shoulder takes less and gives more, if the runner has the power
    const tk = c.truckT > 0, pwr = tk ? cl(((c.A.btk + c.A.str) / 2 - (d.A.tak + d.A.str) / 2) / 40, -0.5, 0.7) : 0, kc = tk ? 0.55 - pwr * 0.2 : 1, kd = tk ? 1.2 + pwr : 0.75;
    hitBody(c, n.x * J / c.mass * kc, n.z * J / c.mass * kc, d.contactH, J * kc); hitBody(d, -n.x * J / d.mass * kd, -n.z * J / d.mass * kd, tk ? 1.25 : 1.2, J * (tk ? 1.2 : 0.8));
    c.lastHitBy = d; c.lastHitT = this.t;
    // wrap quality: tackling skill, square-ness, breakdown; carrier moves make it harder but rarely impossible
    const tq = (d.A.tak * 0.65 + d.A.str * 0.2 + d.A.awr * 0.15) / 99, fd = d.fwd(), square = cl(fd.x * n.x + fd.z * n.z, 0, 1);
    let wq = (shoulder ? 0.6 + 0.4 * tq : 0.34 + 0.32 * tq) * (0.72 + 0.28 * square) * (d.brokeDown ? 1 : 0.9)
      * (c.spinT > 0 ? 0.72 : 1) * (c.stiffT > 0 && c.stiffTarget === d ? 0.8 : 1) * (tk ? 0.85 - pwr * 0.15 : 1) * (c.jukeT > 0 ? 0.8 : 1) * (d.diving ? 0.85 : 1) * sideOn;
    if (vn >= 0) wq *= 0.9;                                     // chasing from behind
    if (d.bondBy) wq *= 0.6;                                    // reaching out of a block: arm tackle
    wq *= { wrap: 1.1, shoulder: 0.8, arm: 0.8, ankle: 0.92 }[d.tkStyle] || 1;      // the tackle he chose: a wrap holds, a big hit bounces off more
    wq *= 1 + (this.userSide === 'O' && d !== this.userD ? this.diff.tk : this.userSide === 'D' && d === this.userD ? -this.diff.tk * 0.5 : 0);
    wq = cl(wq, 0.05, 1);
    d.engaged = true; d.wq = wq; d.gripT = 0; d.lungeT = 0; d.restLen = Math.max(0.6, dist); d.restMin = Math.max(0.58, dist - 0.1);
    if (this.contactZ === null) { this.contactZ = c.p.z; this.contactT = this.t; }
    if (this.fpZ === null) this.fpZ = c.p.z;
    if (this.flagEv && !this.ret && this.phase === 'live') this.tackleEv(d, c, J);
    this.bigHit = Math.max(this.bigHit, J); this.fx.push({ kind: shoulder ? 'hit' : 'grab', at: V3((c.p.x + d.p.x) / 2, h, (c.p.z + d.p.z) / 2), j: J });
    if (PHYS.onEvent) PHYS.onEvent('tackle', this, { j: J, shoulder, at: d.p });
    this.contacts = (this.contacts || 0) + 1; this.sumJ = (this.sumJ || 0) + J;
    { const t = v2(-n.z, n.x), vt = (c.vel.x - d.vel.x) * t.x + (c.vel.z - d.vel.z) * t.z, Ft = -Math.sign(vt) * 0.45 * J * Math.min(1, Math.abs(vt) / 2.5);
      const yc = ((-n.z * 0.3) * (t.x * Ft) - (-n.x * 0.3) * (t.z * Ft)) / 3.2, yd = ((n.z * 0.3) * (-t.x * Ft) - (n.x * 0.3) * (-t.z * Ft)) / 3.4;
      c.yawVel = cl(c.yawVel + yc, -4.5, 4.5); d.yawVel = cl(d.yawVel + yd, -4.5, 4.5); c.twistV += yc * 0.8; d.twistV += yd * 0.8; }
    if (wq > 0.2) d.wrapped = true;
    else { d.disengageT = 0.5; d.cooldown = 0.6; this.bounces = (this.bounces || 0) + 1; this.note(d, false, 'Bounced off the runner'); this.add(c, '_broken'); }
    if (tk && J > 300 && pwr > 0.15) { d.stun = Math.max(d.stun, 0.6); this.emit(`${c.name} trucks ${d.name}!`, 'good'); }
    if (this.ball.state === 'held' && !this.jarCheck(c, J * (shoulder ? 1 : 0.5), n, d, h)) this.stripCheck(c, d, n, J, shoulder);
  }
  // Ball security: the hit has to get to the ball. Where it lands against the ball arm (the ball side at the ball's height, a helmet across
  // it, from behind where he can't cover up, a second man arriving while he fights the first), how hard, against how he carries it (carry
  // and strength, both hands on it in traffic, a catch not yet tucked, a passer with it cocked or hit from his blind side). No roll: a
  // hard enough shot on the ball comes out (a small wobble for how he happened to be holding it).
  stripCheck(c, d, n, J, shoulder) {
    const r = c.right(), f = c.fwd(), bs = Math.sign(c.ballSideV || 1), sx = -(n.x * r.x + n.z * r.z), fr = -(n.x * f.x + n.z * f.z);     // where the hit comes from: +sx his right, +fr in front of him
    const S = c.size || 1, h = d.contactH, atBall = cl(1 - Math.abs(h - S) / (0.5 * S), 0, 1), side = cl(0.3 + 0.7 * sx * bs, 0, 1), blind = cl(-fr, 0, 1), helmet = h > 0.85 && sx * bs > 0.2 && fr > -0.3 && !d.diving ? 1 : 0;
    const pocketQB = c === this.qb && this.pass && !this.thrown && !this.scramble, second = this.foes(c).some(x => x !== d && x.wrapped), st = d.tkStyle;
    let load = J * (shoulder ? 1 : 0.5) * (0.2 + 0.8 * atBall) * (0.35 + 0.65 * side + 0.5 * blind) * (1 + 0.4 * helmet) * (st === 'shoulder' ? 1.35 : st === 'wrap' ? 0.7 : st === 'arm' ? 0.8 : 1);
    if (second) load += (120 + 2.5 * d.A.tak + 1.5 * d.A.str) * (0.4 + 0.6 * atBall) * (st === 'arm' || st === 'wrap' ? 1.2 : 0.8);       // the second man in goes for the ball
    const covered = !pocketQB && !(c.stiffT > 0) && blind < 0.5 && (this.wrapCount > 0 || !!this.nearestFoe(c, 1.8));                     // two hands on it when he sees it coming
    let hold = HOLD_K * (330 + 4.2 * c.A.car + 1.6 * c.A.str) * (covered ? 1.35 : 1) * (c.secureT > 0 ? 0.95 : 1) * (this.env.wet ? 0.82 : 1) * (1 - this.env.cold * 0.06);
    if (pocketQB) { hold *= c.windup > 0 ? 0.4 : blind > 0.3 ? 0.5 : 0.75;      // the ball out in one hand, away from his body
      load += (110 + 2.0 * (d.A.pow || d.A.str)) * (0.3 + 0.7 * blind) * (0.5 + 0.5 * side) * (c.windup > 0 ? 1.3 : 1) * (d.diving ? 0.5 : 1); }     // the rusher chops at the ball
    const x = load * (1 + this.gauss() * 0.1) / hold; if (PHYS.dbgF) PHYS.dbgF.push({ x, k: pocketQB ? 'qb' : this.catcher === c ? 'rec' : 'run', J, second });
    if (x > 1) { this.fumble(n, J); return true; }
    return false;
  }
  // Wrap = breakable spring constraint. Load above grip capacity = broken tackle.
  gripConstraint(d, n, dist, dt) {
    const c = this.carrier;
    d.restLen = Math.max(d.restMin || 0.6, d.restLen - 1.2 * dt);
    const stretch = dist - d.restLen, relv = (c.vel.x - d.vel.x) * n.x + (c.vel.z - d.vel.z) * n.z;
    const F = Math.max(0, 5000 * stretch + 420 * relv); let load = F;
    if (c.spinT > 0) load += cl(500 + 12 * (c.A.elu - 60), 300, 1100) * (1 - 0.5 * d.wq);
    if (c.stiffT > 0 && c.stiffTarget === d) load += cl(350 + 10 * (c.A.str - 60), 200, 800);
    if (c.truckT > 0) load += cl((c.A.btk - 60) * 9, 0, 450);
    const others = this.foes(c).filter(x => x.wrapped && x !== d).length;
    const cap = d.grip * d.wq * 1.2 * (d.upright() ? 1 : 0.85) * (1 + 0.35 * others) * (1 + Math.min(0.3, d.gripT * 0.5));   // a grip that has held gets stronger (he gets his hands locked)
    d.loadS = d.gripT === 0 ? Math.min(load, cap * 0.7) : d.loadS + (load - d.loadS) * Math.min(1, dt / 0.16);   // arms ride out a jolt; a sustained pull breaks the grip
    d.gripLoad = d.loadS; d.gripCap = cap; d.gripT += dt;
    if (d.loadS > cap && d.gripT > 0.22 && c.upright()) {
      d.wrapped = false; d.disengageT = 0.6; d.cooldown = 0.9; d.om.x += n.x * 1.6; d.om.z += n.z * 1.6;
      this.broken++; this.add(c, '_broken'); this.note(c, true, 'Broke a tackle'); this.note(d, false, 'Missed tackle');
      c.vel.x *= 0.82; c.vel.z *= 0.82;                       // breaking free costs speed
      this.emit(`${c.name} breaks the tackle!`, 'good'); return;
    }
    c.vel.x -= n.x * F / c.mass * dt; c.vel.z -= n.z * F / c.mass * dt; d.vel.x += n.x * F / d.mass * dt; d.vel.z += n.z * F / d.mass * dt;
    if (!c.upright()) return;
    // drag-down: the tackler's hanging weight and leg drive tip the carrier
    const sp = len2(c.vel), vd = sp > 0.5 ? v2(c.vel.x / sp, c.vel.z / sp) : v2(), lowF = cl(d.lowness * 2, 0, 1), behind = cl(-((-n.x) * vd.x + (-n.z) * vd.z) * 1.5, 0, 1);
    const fw = Math.max(0.9 * lowF, 2.2 * behind); let tx = -n.x + vd.x * fw, tz = -n.z + vd.z * fw; const tm = Math.hypot(tx, tz) || 1; tx /= tm; tz /= tm;
    const drag = d.wq * Math.pow(d.mass / c.mass, 0.7) * G * 0.85 * (1 + 3.4 * d.gripT) * (1 + 0.6 * Math.max(0, d.lowness)) * (d.upright() ? 1 : 2.2) * (0.85 + d.A.tak / 330);
    c.ext.x += tx * drag; c.ext.z += tz * drag; d.ext.x += n.x * drag * 0.3; d.ext.z += n.z * drag * 0.3;
  }

  // ---------------- whistle ----------------
  onStumble(p) {}
  onFall(p) {}
  whistle() {
    if (this.air || this.ball.state === 'loose' || this.ball.state === 'snap') return;
    const c = this.carrier; if (!c) return; const dirZ = c.unit === 'O' ? 1 : -1;
    if (c.unit === 'O' && c.p.z >= FIELD.goalZ) return this.endPlay('td', 'Touchdown', c, FIELD.goalZ);
    if (c.unit === 'D' && c.p.z <= 0) return this.endPlay('deftd', 'Returned for a touchdown', c, 0);
    if (Math.abs(c.p.x) > FIELD.halfW) return this.endPlay('oob', 'Out of bounds', c, this.spotOf(c));
    // forward progress: wrapped and going nowhere
    if (this.wrapCount > 0) { c.stoodT = (c.stoodT || 0) + DT; this.fpZ = this.fpZ === null ? c.p.z : dirZ > 0 ? Math.max(this.fpZ, c.p.z) : Math.min(this.fpZ, c.p.z); const prog = ((c.p.z - (c.stoodZ ?? (c.stoodZ = c.p.z))) * dirZ); if (prog > 0.35) { c.stoodZ = c.p.z; c.stoodT = 0; }
      if (c.stoodT > 1.15) { const tk = this.foes(c).filter(d => d.wrapped || d.engaged); return this.endPlay(c === this.qb && this.pass && !this.thrown && !this.qbRun && this.spotOf(c) < this.losZ ? 'sack' : 'tackle', 'Forward progress stopped', c, this.spotOf(c), { tacklers: tk }); } }
    else { c.stoodT = 0; c.stoodZ = c.p.z; this.fpZ = null; }
    if ((c.bal === 'fall' && len2(c.th) > 0.95) || c.bal === 'down') {
      let tk = this.foes(c).filter(d => d.wrapped || d.engaged || (c.lastHitBy === d && this.t - c.lastHitT < 1.2));
      // nobody touched him (he slipped, or tripped over a teammate): he is not down until a defender touches him; otherwise he gets up
      if (!tk.length) { const n = this.foes(c).filter(d => d.upright() && Math.hypot(d.p.x - c.p.x, d.p.z - c.p.z) < 1.1); if (n.length) tk = n; else { c.canRise = true; c.riseDelay = 0.45; return; } }
      if (tk.length && c === this.qb && this.pass && !this.thrown && !this.qbRun && this.spotOf(c) < this.losZ) return this.endPlay('sack', `${tk.map(d => d.name).join(' and ')} sack the QB`, c, this.spotOf(c), { tacklers: tk });
      if (tk.length) return this.endPlay('tackle', `${tk.map(d => d.name).join(' and ')} bring him down`, c, this.spotOf(c), { tacklers: tk });
      return this.endPlay('down', 'Down by contact', c, this.spotOf(c));
    }
    if (this.liveT > 25) return this.endPlay('tackle', 'Whistle', c, this.spotOf(c));
  }
  spotOf(c) { if (c.unit === 'O' && this.fpZ !== null) return Math.max(c.p.z, this.fpZ); return c.p.z; }
  // end of play: compute the result and the stat lines
  endPlay(type, text, who, spotZ, extra = {}) {
    if (this.phase === 'dead') return;
    this.phase = 'dead'; this.deadT = 0;
    const c = who || this.carrier, los = this.losZ, off = this.turnover !== 'int';
    let res = { type, text, spotZ, t: this.liveT, kind: this.kind, carrier: c ? c.pid : null, unit: c ? c.unit : 'O', passer: this.passer ? this.passer.pid : null, catcher: this.catcher ? this.catcher.pid : null,
      turnover: this.turnover || null, bigHit: this.bigHit, broken: this.broken, bounces: this.bounces || 0, contactZ: this.contactZ, tacklers: (extra.tacklers || []).map(d => d.pid),
      contacts: this.contacts || 0, sumJ: this.sumJ || 0, airYds: this.catchZ != null ? (this.catchZ - los) / YD : null, pressured: !!this.pressured, throwT: this.throwT != null ? this.throwT - (this.t - this.liveT) : null };
    const yd = z => (z - los) / YD;
    res.fumbler = this.fumbler ? this.fumbler.pid : null; res.fumbleZ = this.fumZ != null ? this.fumZ : null; res.fumbleOOB = !!extra.fumbleOOB;
    if (type === 'inc') { res.yards = 0; res.clockStop = true; }
    else if (this.turnover === 'int') {
      res.turnover = 'int'; res.clockStop = true; res.returnSpot = spotZ; res.defTD = type === 'deftd'; res.yards = 0;
      if (c) { const ry = (this.catchZ - spotZ) / YD; this.add(c, 'intRY', Math.round(ry)); }
    } else if (type === 'fumbleLost') { res.turnover = 'fumble'; res.clockStop = true; res.yards = yd(spotZ); res.recPid = extra.recovered && extra.recovered.pid; if (!this.stripSack) this.creditYards(this.fumbler, res.yards, false); }
    else if (type === 'fumbleKept' || (type === 'oob' && extra.fumbleOOB)) { res.yards = yd(spotZ); res.clockStop = type === 'oob'; if (!this.stripSack) this.creditYards(this.fumbler, res.yards, false); }
    else {
      res.yards = yd(spotZ); res.td = type === 'td'; res.clockStop = type === 'oob' || type === 'td';
      if (type === 'sack') { res.sack = true; const tk = extra.tacklers || []; tk.forEach((d, i) => { this.add(d, 'sk', i === 0 ? 1 : 0.5); this.add(d, 'tk'); this.note(d, true, 'Sack'); }); this.noteSackAllowed(tk[0]); this.add(this.qb, 'sacked'); }
      else this.creditYards(c, res.yards, res.td);
      if (type === 'tackle' || type === 'down') (extra.tacklers || []).forEach((d, i) => { this.add(d, 'tk'); if (i === 0) this.note(d, true, 'Tackle'); });
      if (spotZ <= 0 && c && c.unit === 'O' && type !== 'td') { res.safety = true; res.clockStop = true; }
    }
    // everyone wrapped goes down with him; the scorer celebrates
    for (const d of this.players) if (d.wrapped && c && (type === 'tackle' || type === 'sack' || type === 'down')) { if (d.upright()) { d.th = v2(c.th.x * 0.7, c.th.z * 0.7); d.om = v2(c.om.x * 0.8, c.om.z * 0.8); startFall(d); } }
    if ((type === 'td' || type === 'deftd') && c) c.celebrate = true;
    for (const p of this.players) p.canRise = true;
    res.stats = this.stats; res.perf = this.perf; res.events = this.events;
    this.result = res; this.fx.push({ kind: type === 'td' || type === 'deftd' ? 'td' : 'whistle' });
    if (PHYS.onEvent) PHYS.onEvent('end', this, res);
  }
  creditYards(c, yards, td) {
    if (!c) return; if (this.ret) { if (td) this.note(c, true, "Return touchdown"); else if (yards >= 25) this.note(c, true, "Long return"); return; } const y = Math.round(yards);
    if (this.catcher && c === this.catcher) { this.add(this.passer, 'py', y); this.add(c, 'recy', y); if (td) { this.add(this.passer, 'ptd'); this.add(c, 'rectd'); this.note(c, true, 'Touchdown catch'); this.note(this.passer, true, 'Touchdown pass'); } }
    else { this.add(c, 'ra'); this.add(c, 'ry', y); if (td) { this.add(c, 'rtd'); this.note(c, true, 'Rushing touchdown'); } if (y >= 10) this.note(c, true, `${y}-yard run`); }
  }
  noteSackAllowed(sacker) { if (!sacker) return; const b = sacker.lastShedBy || this.O.filter(o => o.ol || o.role === 'pp').sort((a, b2) => Math.hypot(a.p.x - sacker.p.x, a.p.z - sacker.p.z) - Math.hypot(b2.p.x - sacker.p.x, b2.p.z - sacker.p.z))[0]; if (b) this.note(b, false, 'Allowed a sack'); }
  deadAI(dt, env) {
    const star = this.result && (this.result.type === 'td' || this.result.type === 'deftd') ? this.players.find(p => p.celebrate && p.pid === this.result.carrier) : null;
    this.deadLife();
    for (const p of this.players) {
      p.riseK = 1.6;                                          // between plays a man gets up quicker than he would to get back into a live play
      if (p.celebrate && p.upright()) { locomote(p, v2(0, 0), dt, env); continue; }
      if (p.helping && p.upright() && !p.wrapped) {           // walk over to the man on the turf and give him a hand
        const q = p.helping, dx = q.p.x - p.p.x, dz = q.p.z - p.p.z, m = Math.hypot(dx, dz) || 1;
        if (q.bal === 'up') { p.helping = null; q.helpedBy = null; }
        else { const sp = m > 0.95 ? Math.min(2.4, (m - 0.85) * 3) : 0; locomote(p, v2(dx / m * sp, dz / m * sp), dt, env); slewHeading(p, Math.atan2(dx, dz), 5, dt); if (m < 1.15 && q.bal === 'down') q.riseDelay = Math.max(0.01, Math.min(q.riseDelay || 1.1, q.downT || 0)); continue; }
      }
      // teammates near the scorer run in to celebrate with him
      if (star && p.unit === star.unit && p.upright() && !p.wrapped && this.deadT > 0.4) { const dx = star.p.x - p.p.x, dz = star.p.z - p.p.z, m = Math.hypot(dx, dz) || 1;
        if (m < 20) { if (m < 1.7) { p.celebrate = true; locomote(p, v2(), dt, env); } else { const sp = Math.min(6, m * 1.5); locomote(p, v2(dx / m * sp, dz / m * sp), dt, env); slewHeading(p, Math.atan2(dx, dz), 6, dt); } continue; } }
      if (p.wrapped || p.bal !== 'up') { locomote(p, v2(), dt, env); continue; }
      const sp = len2(p.vel);
      // once he has pulled up, a few walking steps back toward his side of the ball (the tired ones stay put, hands on knees)
      if (p.deadKind === 'walk' && this.deadT > 0.7 && sp < 1.8) { const w = p.walkTo, dx = w.x - p.p.x, dz = w.z - p.p.z, m = Math.hypot(dx, dz) || 1, v = m > 0.6 ? 1.35 : 0;
        locomote(p, v2(dx / m * v, dz / m * v), dt, env); if (v) slewHeading(p, Math.atan2(dx, dz), 3.5, dt); continue; }
      locomote(p, v2(p.vel.x * Math.max(0, 1 - dt * 2.5), p.vel.z * Math.max(0, 1 - dt * 2.5)), dt, env); if (sp < 0.5 && this.carrier) slewHeading(p, Math.atan2(this.carrier.p.x - p.p.x, this.carrier.p.z - p.p.z), 3, dt);
    }
    if (this.deadT > 0.8) for (const p of this.players) { p.wrapped = false; p.engaged = false; p.bond = null; p.bondBy = null; }
  }
  // after the whistle (cosmetic, it never changes the result): who helps whom up, who walks back, who is gassed (hands on knees,
  // see 15_anim.js), and who celebrates a big play (a first-down point, a sack flex, the pick). Deterministic per player, no RNG.
  deadLife() {
    const AN = PHYS._.ANIM, seed = p => (AN ? AN.stateOf(p).seed : 0.5), res = this.result;
    if (!this._life) {
      this._life = true; const spot = res && res.spotZ != null ? res.spotZ : this.losZ, bx = this.carrier ? this.carrier.p.x : this.ballX;
      for (const p of this.players) {
        const s = seed(p); p.helping = null; p.helpedBy = null;
        p.deadKind = (p.fat ?? 1) < 0.8 + (p.ol || p.dl ? 0.06 : 0) && s < 0.8 ? 'tired' : s < 0.55 ? 'walk' : 'stand';
        const back = p.unit === 'O' ? -1 : 1, d = 2 + s * 4; p.walkTo = v2(p.p.x + (bx - p.p.x) * 0.25, p.p.z + ((spot + back * 6) - p.p.z) * 0.3 + back * d * 0.2);
      }
      if (res && !res.td) { const c = this.carrier;
        if (res.sack && res.tacklers && res.tacklers.length) { const s = this.players.find(p => p.pid === res.tacklers[0]); if (s) s.celKind = 'flex'; }
        else if (res.turnover === 'int' && c) c.celKind = 'point';
        else if (c && c.unit === 'O' && (res.yards || 0) >= 12 && res.type !== 'oob') c.celKind = 'first';
        else if (res.type === 'tackle' && res.tacklers && res.tacklers.length && (res.yards || 0) <= 0 && !res.sack) { const s = this.players.find(p => p.pid === res.tacklers[0]); if (s && seed(s) < 0.5) s.celKind = 'flex'; } }
      for (const p of this.players) if (p.celKind) p.riseDelay = 0.3;      // the man with something to celebrate bounces up
    }
    // a teammate close by lends a hand to a man on the turf (one helper each, not every time)
    if (this.deadT > 0.15 && this.deadT < 1.2) for (const q of this.players) {
      if (q.bal !== 'down' || q.helpedBy || seed(q) > 0.6 || (q.isCarrier && this.wrapCount)) continue;
      let best = null, bd = 4.5;
      for (const p of this.players) { if (p === q || p.unit !== q.unit || !p.upright() || p.helping || p.celebrate || p.celKind || p.wrapped) continue; const d = Math.hypot(p.p.x - q.p.x, p.p.z - q.p.z); if (d < bd) { bd = d; best = p; } }
      if (best) { best.helping = q; q.helpedBy = best; best.deadKind = 'help'; }
    }
  }
  updatePoses() {
    const B = this.ball, ballLook = B && B.state === 'air' && B.land ? B.p : null;     // eyes on the ball for anyone playing it
    // the animation layer first (clips, crossfades, the gaze: src/engine/15_anim.js); it only reads the play
    const AN = PHYS._.ANIM; if (AN && !AN.off) { const dt = this._anT == null ? 0 : this.t - this._anT; this._anT = this.t; for (const p of this.players) AN.update(p, this, dt); }
    for (const p of this.players) this.poses[p.id] = poseBody(p, ballLook && Math.hypot(p.p.x - B.land.x, p.p.z - B.land.z) < 14 && p !== this.qb && !p.ol ? ballLook : p.unit === 'D' && this.carrier ? this.carrier.p : null);
    for (const p of this.players) poseArms(p, this.poses[p.id], this);
    const c = this.carrier, J = c && this.poses[c.id];
    if (this.ball.state === 'held' && J && J.arms && !(c === this.qb && this.pass && !this.thrown)) { const A = J.arms[c.ballSideV > 0 ? 0 : 1], fa = norm3(sub3(A.hand, A.elbow)); this.ball.axis = norm3(add3(fa, mul3(J.tu, 0.35))); this.ball.p = add3(add3(add3(A.hand, mul3(this.ball.axis, -0.11)), mul3(J.rT, -0.045 * Math.sign(c.ballSideV))), mul3(J.tu, 0.035)); }
    else if (this.ball.state === 'held' && J && J.arms) { const h0 = J.arms[0].hand, h1 = J.arms[1].hand; this.ball.p = V3((h0.x + h1.x) / 2, (h0.y + h1.y) / 2, (h0.z + h1.z) / 2); this.ball.axis = J.rT; }
  }
}
PHYS.Play = Play; PHYS.DIFF = DIFF; PHYS.assist = assistFor;      // assist(level): what the level shows and gives you (the match's aim ring and tags use it)
PHYS.onEvent = null;        // (kind, play, info): the browser's sound engine (SND, src/render/30_audio.js) listens; node never sets it, so headless runs stay silent
// scouting a running QB over a game. The match keeps the state (note after every offensive snap) and passes read() in as dp.scout:
// each scramble goes on film, older ones fade (8% a snap). Two or three in a short spell and they spy him and rush to contain.
PHYS.qbScout = {
  note(S, res, n) { n = n || 0; S = S ? Object.assign({}, S) : { runs: 0, yds: 0, last: n }; const dec = Math.pow(0.92, Math.max(0, n - S.last)); S.runs *= dec; S.yds *= dec; S.last = n;
    if (res && res.kind === 'scramble') { S.runs += 1; S.yds += Math.max(0, res.yards || 0); } return S; },
  read(S, n) { if (!S || !S.runs) return null; const r = S.runs * (n == null ? 1 : Math.pow(0.92, Math.max(0, n - S.last))), y = S.yds / S.runs;
    const k = cl((r - 0.6) * 0.3 + Math.max(0, y - 4) * 0.01 * Math.min(r, 3), 0, 0.9); return k > 0.04 ? { k, n: r } : null; },
};
// onside and squib kicks: where they come down (the return team's yard line) and the hang time. side: which sideline he aims for; q: the kick's quality 0..1
PHYS.KICKS = {
  onside: (side, q, kickYd, rand = Math.random) => ({ x: side * (5 + rand() * 9), landYd: kickYd - (11.2 + (1 - q) * 2.5 + rand() * 1.8), hang: 0.85 + q * 0.3 + rand() * 0.2 }),
  squib: (side, q, kickYd, rand = Math.random) => ({ x: side * rand() * 10, landYd: kickYd - (38 + q * 5 + rand() * 4), hang: 1.7 + rand() * 0.3 }),
};
})();
