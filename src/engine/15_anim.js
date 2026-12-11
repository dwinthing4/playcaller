// ============================================================
//  ANIMATION LAYER: keyframed clips authored in code for the procedural skeleton, blended on top of the physics pose.
//  Play.updatePoses runs ANIM.update(p) for every player, then poseBody / poseArms (10_body.js) read p.an.o:
//    - a locomotion layer: walk / jog / run / sprint cycles, backpedal, shuffle, sampled at the gait phase (p.cycle), so the
//      arms, hips and shoulders stay in step with the feet that gait() plants; blended by speed and by the direction of travel
//      against the facing (crossover = hips turned to the run, shoulders kept), plus decel / burst on hard accelerations;
//    - an action layer over it: one clip at a time with crossfades (throws, handoff, play fake, catches, tackles, falls,
//      get-ups, blocks, celebrations, hands on knees, the QB's pre-snap point...). It overrides the arms (local targets or
//      world IK targets), adds to the trunk (bend, roll, twist, pelvis height) and can set the feet (get-ups, jumps);
//    - the head: a smoothed gaze at p.eyes / p.eyesOn (the AI's), else the thrown ball, the carrier, the ball.
//  The engine (or the mechanics) can say what a player is doing with p.act = { k, t0, ...flags } (see docs/PLAN.md);
//  without it the layer reads the engine state (windup, lungeT, wrapped, bal, bond...). Cosmetic only: no RNG, no forces.
// ============================================================
(() => {
const { cl, frac, sstep, len2, wrapAng } = PHYS._;
// channel layout: [start index, dims, group] (group -1 = additive body channel, 0 = right arm, 1 = left arm, 2 = feet)
//  ph pelvis height, pf pelvis forward, bend trunk bend, roll trunk side lean (+ toward his right), sh shoulder turn / hip hip turn
//  (+ = right side forward), hp head pitch (+ down), hy head yaw (+ left), tf / tr body tilt forward / right
//  R / L hand target from the shoulder (out, up, fwd) in the torso frame, eR / eL elbow hint (out, up, fwd),
//  fR / fL foot offset (out, fwd, height) from where gait() has planted it (so a clip never slides a planted foot), pR / pL foot pitch
const CH = { ph: [0, 1, -1], pf: [1, 1, -1], bend: [2, 1, -1], roll: [3, 1, -1], sh: [4, 1, -1], hip: [5, 1, -1], hp: [6, 1, -1], hy: [7, 1, -1], tf: [8, 1, -1], tr: [9, 1, -1],
  R: [10, 3, 0], L: [13, 3, 1], eR: [16, 3, 0], eL: [19, 3, 1], fR: [22, 3, 2], fL: [25, 3, 2], pR: [28, 1, 2], pL: [29, 1, 2] };
const NCH = 30, NB = 10;
// a mirrored clip (left-handed version: a tackle from the other side) swaps the limbs and flips the sideways channels
const MIR = new Int8Array(NCH), NEG = new Uint8Array(NCH);
for (let i = 0; i < NCH; i++) MIR[i] = i;
for (const [a, b] of [['R', 'L'], ['eR', 'eL'], ['fR', 'fL'], ['pR', 'pL']]) { const ia = CH[a][0], ib = CH[b][0], n = CH[a][1]; for (let d = 0; d < n; d++) { MIR[ia + d] = ib + d; MIR[ib + d] = ia + d; } }
for (const k of ['roll', 'sh', 'hip', 'hy', 'tr']) NEG[CH[k][0]] = 1;
const E_DEF = [0.3, -0.5, -0.6];

// ---------- clips ----------
// keys: { channel: [[t, ...values], ...] }, t normalized 0..1 over len seconds. opt.loop: cyclic (t wraps); opt.sym: the left
// limbs are the right ones half a cycle later (gait cycles); opt.fade: crossfade-in time.
function clip(len, keys, opt = {}) {
  const loop = !!opt.loop;
  if (opt.sym) for (const [a, b] of [['R', 'L'], ['eR', 'eL']]) if (keys[a] && !keys[b]) keys[b] = keys[a].map(k => [frac(k[0] + 0.5), ...k.slice(1)]);
  if (keys.R && !keys.eR) keys.eR = [[0, ...E_DEF]];
  if (keys.L && !keys.eL) keys.eL = [[0, ...E_DEF]];
  if (keys.fR || keys.fL) { keys.fR = keys.fR || [[0, 0, 0, 0]]; keys.fL = keys.fL || [[0, 0, 0, 0]]; keys.pR = keys.pR || [[0, 0]]; keys.pL = keys.pL || [[0, 0]]; }
  const chs = [], g = [0, 0, 0];
  for (const name in keys) {
    const [idx, n, grp] = CH[name], ks = keys[name].slice().sort((a, b) => a[0] - b[0]), k = ks.length + (loop && ks.length > 1 ? 1 : 0);
    const T = new Float32Array(k), V = new Float32Array(k * n);
    ks.forEach((key, i) => { T[i] = key[0]; for (let d = 0; d < n; d++) V[i * n + d] = key[1 + d]; });
    if (k > ks.length) { T[k - 1] = ks[0][0] + 1; for (let d = 0; d < n; d++) V[(k - 1) * n + d] = ks[0][1 + d]; }
    chs.push({ idx, n, k, T, V }); if (grp >= 0) g[grp] = 1;
  }
  // baked: NS + 1 rows of the channels it drives (sampled through the Hermite once, here), so a frame is a lerp of two rows
  let ni = 0; for (const ch of chs) ni += ch.n;
  const ix = new Int8Array(ni), mx = new Int8Array(ni), sg = new Float32Array(ni), tab = new Float32Array((NS + 1) * ni);
  { let j = 0; for (const ch of chs) for (let d = 0; d < ch.n; d++, j++) { const i = ch.idx + d; ix[j] = i; mx[j] = MIR[i]; sg[j] = NEG[i] ? -1 : 1; } }
  for (let s = 0; s <= NS; s++) { let j = s * ni; for (const ch of chs) { const v = sampCh(ch, s / NS, loop); for (let d = 0; d < ch.n; d++) tab[j++] = v[d]; } }
  return { len, loop, chs, g, ni, ix, mx, sg, tab, fade: opt.fade ?? 0.12, out: opt.out ?? 0.15, hold: !!opt.hold };
}
const NS = 64;
// Hermite through the keys (tangents from the neighbours; a one-shot clip eases in and out at its ends)
const S3 = new Float32Array(3);
function sampCh(c, u, loop) {
  const T = c.T, V = c.V, n = c.n, k = c.k;
  if (k === 1) { for (let d = 0; d < n; d++) S3[d] = V[d]; return S3; }
  if (loop) { u = frac(u); if (u < T[0]) u += 1; }
  else if (u <= T[0] || u >= T[k - 1]) { const o = (u <= T[0] ? 0 : k - 1) * n; for (let d = 0; d < n; d++) S3[d] = V[o + d]; return S3; }
  let i = 0; while (i < k - 2 && u > T[i + 1]) i++;
  const t1 = T[i], t2 = T[i + 1], h = t2 - t1, s = h > 1e-6 ? cl((u - t1) / h, 0, 1) : 0, s2 = s * s, s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
  let i0 = i - 1, t0, i3 = i + 2, t3;
  if (i0 < 0) { if (loop) { i0 = k - 2; t0 = T[i0] - 1; } else { i0 = i; t0 = t1; } } else t0 = T[i0];
  if (i3 > k - 1) { if (loop) { i3 = 1; t3 = T[1] + 1; } else { i3 = i + 1; t3 = t2; } } else t3 = T[i3];
  const e0 = !loop && i === 0, e1 = !loop && i + 1 === k - 1;
  for (let d = 0; d < n; d++) {
    const p0 = V[i0 * n + d], p1 = V[i * n + d], p2 = V[(i + 1) * n + d], p3 = V[i3 * n + d];
    const m1 = e0 || t2 - t0 < 1e-6 ? 0 : (p2 - p0) / (t2 - t0) * h, m2 = e1 || t3 - t1 < 1e-6 ? 0 : (p3 - p1) / (t3 - t1) * h;
    S3[d] = h00 * p1 + h10 * m1 + h01 * p2 + h11 * m2;
  }
  return S3;
}
// add w x clip(u) into the player's buffer at bag (+ gw: summed weight per override group, to normalise the arms / feet)
function addClip(F, bag, gw, c, u, w, mir) {
  if (w <= 1e-4) return;
  const n = c.ni, tab = c.tab, x = (c.loop ? u - Math.floor(u) : u < 0 ? 0 : u > 1 ? 1 : u) * NS;
  let i0 = x | 0; if (i0 > NS - 1) i0 = NS - 1;
  const fr = x - i0, a = (1 - fr) * w, b = fr * w, o0 = i0 * n, o1 = o0 + n;
  if (mir) { const ix = c.mx, sg = c.sg; for (let j = 0; j < n; j++) F[bag + ix[j]] += sg[j] * (a * tab[o0 + j] + b * tab[o1 + j]); }
  else { const ix = c.ix; for (let j = 0; j < n; j++) F[bag + ix[j]] += a * tab[o0 + j] + b * tab[o1 + j]; }
  if (c.g[0]) F[gw + (mir ? 1 : 0)] += w; if (c.g[1]) F[gw + (mir ? 0 : 1)] += w; if (c.g[2]) F[gw + 2] += w;
}

// ---------- the clip library ----------
// arm targets are from the shoulder: out (away from the body), up (along the spine), fwd (chest direction); a hand hanging is ~(0.05,-0.57,0)
const CL = {
  // locomotion cycles, u = gait phase (0 = the right foot lands: right arm back, left arm forward)
  stand: clip(1, { R: [[0, 0.07, -0.56, 0.03]], eR: [[0, 0.25, -0.2, -1]], L: [[0, 0.07, -0.56, 0.03]], eL: [[0, 0.25, -0.2, -1]] }),
  walk: clip(1, { ph: [[0, -0.004], [0.13, -0.014], [0.37, 0.008], [0.5, -0.004], [0.63, -0.014], [0.87, 0.008]], sh: [[0, -0.07], [0.5, 0.07]], hip: [[0, 0.06], [0.5, -0.06]],
    R: [[0, 0.07, -0.55, -0.13], [0.5, 0.05, -0.54, 0.13]], eR: [[0, 0.25, -0.3, -1]] }, { loop: true, sym: true }),
  jog: clip(1, { ph: [[0, -0.006], [0.12, -0.022], [0.36, 0.014], [0.5, -0.006], [0.62, -0.022], [0.86, 0.014]], sh: [[0, -0.13], [0.5, 0.13]], hip: [[0, 0.09], [0.5, -0.09]],
    R: [[0, 0.1, -0.42, -0.22], [0.25, 0.12, -0.38, -0.02], [0.5, 0.04, -0.25, 0.19], [0.75, 0.1, -0.36, 0.0]], eR: [[0, 0.22, -0.45, -0.85]] }, { loop: true, sym: true }),
  run: clip(1, { ph: [[0, -0.008], [0.11, -0.03], [0.34, 0.02], [0.5, -0.008], [0.61, -0.03], [0.84, 0.02]], sh: [[0, -0.18], [0.5, 0.18]], hip: [[0, 0.12], [0.5, -0.12]],
    R: [[0, 0.12, -0.42, -0.32], [0.25, 0.12, -0.32, -0.04], [0.5, 0.02, -0.13, 0.26], [0.75, 0.1, -0.3, 0.02]], eR: [[0, 0.18, -0.5, -0.85]] }, { loop: true, sym: true }),
  sprint: clip(1, { ph: [[0, -0.006], [0.1, -0.026], [0.32, 0.022], [0.5, -0.006], [0.6, -0.026], [0.82, 0.022]], sh: [[0, -0.21], [0.5, 0.21]], hip: [[0, 0.14], [0.5, -0.14]],
    R: [[0, 0.12, -0.44, -0.4], [0.25, 0.11, -0.3, -0.06], [0.5, 0.0, -0.02, 0.28], [0.75, 0.09, -0.28, 0.0]], eR: [[0, 0.15, -0.5, -0.85]] }, { loop: true, sym: true }),
  // backpedal: chest over the knees, hips low, short quick pumps with bent arms
  back: clip(1, { ph: [[0, -0.1], [0.25, -0.115], [0.5, -0.1], [0.75, -0.115]], bend: [[0, 0.4]], sh: [[0, -0.05], [0.5, 0.05]],
    R: [[0, 0.13, -0.4, 0.06], [0.5, 0.12, -0.3, 0.2]], eR: [[0, 0.5, -0.5, -0.6]] }, { loop: true, sym: true }),
  // shuffle / side step: low and square, hands out in front, the feet never cross (gait widens the base)
  shuffle: clip(1, { ph: [[0, -0.11], [0.25, -0.125], [0.5, -0.11], [0.75, -0.125]], bend: [[0, 0.32]],
    R: [[0, 0.2, -0.33, 0.27], [0.5, 0.22, -0.29, 0.29]], eR: [[0, 0.7, -0.6, -0.2]] }, { loop: true, sym: true }),
  // a defender squared up and ready (the old "crouch" arms), a QB with the ball high and tight is the chain in poseArms
  ready: clip(1, { R: [[0, 0.16, -0.36, 0.3]], eR: [[0, 0.35, -0.85, -0.15]], L: [[0, 0.16, -0.36, 0.3]], eL: [[0, 0.35, -0.85, -0.15]] }),
  // hard braking: hips sink, chest comes up, arms out in front for balance; burst: low drive
  decel: clip(1, { ph: [[0, -0.07]], bend: [[0, -0.1]], R: [[0, 0.22, -0.3, 0.2]], eR: [[0, 0.5, -0.6, -0.4]], L: [[0, 0.22, -0.3, 0.2]], eL: [[0, 0.5, -0.6, -0.4]] }),
  burst: clip(1, { ph: [[0, -0.05]], bend: [[0, 0.22]] }),

  // ---- the passer ----
  // u 0..0.3 = the load (windup, time-warped to his windup), 0.3 = release, then the follow-through and back
  throw_set: clip(0.9, { R: [[0, -0.05, -0.25, 0.28], [0.15, 0.1, 0.02, 0.02], [0.3, 0.1, 0.2, -0.18], [0.37, 0.07, 0.25, 0.22], [0.5, -0.14, -0.2, 0.42], [0.68, -0.2, -0.45, 0.25], [1, 0.06, -0.52, 0.04]],
    eR: [[0, 0.3, -0.8, -0.3], [0.3, 0.95, 0.15, -0.3], [0.37, 0.85, 0.35, 0.2], [0.55, 0.3, -0.6, 0.4], [1, 0.3, -0.6, -0.5]],
    L: [[0, -0.05, -0.22, 0.3], [0.15, -0.02, -0.06, 0.45], [0.3, 0.05, 0.0, 0.5], [0.42, 0.22, -0.32, 0.0], [1, 0.06, -0.52, 0.02]], eL: [[0, 0.6, -0.5, -0.2], [0.3, 0.3, -0.6, -0.4], [0.45, 0.5, -0.5, -0.6]],
    sh: [[0, 0], [0.3, -0.55], [0.42, 0.45], [0.65, 0.35], [1, 0]], hip: [[0, 0], [0.3, -0.22], [0.42, 0.25], [1, 0]],
    bend: [[0, 0], [0.3, -0.06], [0.48, 0.28], [0.7, 0.2], [1, 0]], roll: [[0, 0], [0.3, 0.1], [0.45, -0.08], [1, 0]], ph: [[0, 0], [0.3, -0.02], [0.45, -0.05], [1, 0]] }, { fade: 0.06 }),
  throw_run: clip(0.8, { R: [[0, -0.05, -0.25, 0.28], [0.3, 0.14, 0.18, -0.12], [0.38, 0.08, 0.22, 0.26], [0.55, -0.1, -0.25, 0.38], [1, 0.08, -0.45, 0.0]],
    eR: [[0, 0.3, -0.8, -0.3], [0.3, 0.95, 0.1, -0.3], [0.38, 0.8, 0.3, 0.2], [0.6, 0.3, -0.6, 0.3], [1, 0.25, -0.5, -0.8]],
    L: [[0, -0.05, -0.22, 0.3], [0.3, 0.08, -0.05, 0.42], [0.45, 0.15, -0.35, -0.05], [1, 0.1, -0.42, 0.0]],
    sh: [[0, 0], [0.3, -0.32], [0.42, 0.28], [1, 0]], bend: [[0, 0], [0.45, 0.12], [1, 0]] }, { fade: 0.06 }),
  throw_side: clip(0.8, { R: [[0, -0.05, -0.25, 0.28], [0.3, 0.32, -0.02, -0.12], [0.38, 0.22, -0.06, 0.34], [0.55, -0.12, -0.25, 0.38], [1, 0.06, -0.5, 0.0]],
    eR: [[0, 0.3, -0.8, -0.3], [0.3, 0.9, -0.2, -0.3], [0.4, 0.7, -0.4, 0.2], [1, 0.3, -0.6, -0.5]],
    L: [[0, -0.05, -0.22, 0.3], [0.3, 0.1, -0.15, 0.38], [0.45, 0.22, -0.35, -0.05], [1, 0.06, -0.5, 0.02]],
    sh: [[0, 0], [0.3, -0.5], [0.42, 0.4], [1, 0]], roll: [[0, 0], [0.3, 0.18], [0.42, -0.05], [1, 0]], bend: [[0, 0], [0.42, 0.2], [1, 0]] }, { fade: 0.05 }),
  throw_lob: clip(1.0, { R: [[0, -0.05, -0.25, 0.28], [0.15, 0.08, 0.08, 0.0], [0.3, 0.08, 0.3, -0.16], [0.37, 0.05, 0.36, 0.22], [0.5, -0.1, -0.1, 0.45], [0.7, -0.18, -0.42, 0.25], [1, 0.06, -0.52, 0.04]],
    eR: [[0, 0.3, -0.8, -0.3], [0.3, 0.8, 0.35, -0.3], [0.37, 0.6, 0.6, 0.2], [0.55, 0.3, -0.5, 0.4], [1, 0.3, -0.6, -0.5]],
    L: [[0, -0.05, -0.22, 0.3], [0.3, 0.05, 0.1, 0.5], [0.45, 0.2, -0.3, 0.0], [1, 0.06, -0.52, 0.02]],
    sh: [[0, 0], [0.3, -0.6], [0.42, 0.45], [0.7, 0.3], [1, 0]], hip: [[0, 0], [0.3, -0.25], [0.42, 0.25], [1, 0]],
    bend: [[0, 0], [0.3, -0.2], [0.5, 0.3], [0.7, 0.18], [1, 0]], hp: [[0, 0], [0.3, -0.12], [0.5, 0], [1, 0]], ph: [[0, 0], [0.45, -0.05], [1, 0]] }, { fade: 0.06 }),
  // after the exchange the QB carries out his fake: hands to the belly, a look back
  qbfake: clip(0.7, { R: [[0, -0.08, -0.3, 0.3], [0.7, -0.1, -0.33, 0.26], [1, 0.06, -0.5, 0.05]], eR: [[0, 0.5, -0.7, -0.2]], L: [[0, -0.08, -0.32, 0.3], [0.7, -0.1, -0.35, 0.26], [1, 0.06, -0.5, 0.05]], eL: [[0, 0.5, -0.7, -0.2]],
    bend: [[0, 0.15], [1, 0]] }),
  // the runner's pocket for the handoff: inside elbow up, forearm across the chest; the other arm across the belly
  pocket: clip(1, { R: [[0, -0.06, -0.1, 0.24]], eR: [[0, 0.7, 0.5, 0.1]], L: [[0, -0.12, -0.44, 0.22]], eL: [[0, 0.5, -0.7, 0.0]], bend: [[0, 0.18]] }, { fade: 0.1 }),

  // ---- receivers ----
  // the release off the line against press: a swipe (the hands knock his down), a club (the arm over the top)
  swipe: clip(0.3, { R: [[0, 0.05, -0.3, 0.4], [0.4, -0.1, -0.15, 0.5], [0.8, -0.25, -0.5, 0.2], [1, 0.1, -0.45, 0.0]], eR: [[0, 0.5, -0.4, -0.2]], sh: [[0, 0], [0.5, -0.25], [1, 0]], bend: [[0, 0.2], [1, 0.05]] }, { fade: 0.05 }),
  club: clip(0.32, { R: [[0, 0.1, 0.0, 0.2], [0.4, 0.0, 0.25, 0.35], [0.8, -0.2, -0.35, 0.35], [1, 0.1, -0.45, 0.0]], eR: [[0, 0.8, 0.4, -0.2]], sh: [[0, -0.2], [0.6, 0.3], [1, 0]], bend: [[0, 0.15], [1, 0.05]] }, { fade: 0.05 }),
  // after the catch: the ball comes into the chest, then the carry takes over
  secure: clip(0.35, { R: [[0, -0.05, -0.15, 0.4], [1, -0.08, -0.28, 0.26]], eR: [[0, 0.4, -0.8, 0.0]], L: [[0, -0.05, -0.15, 0.4], [1, -0.1, -0.3, 0.26]], eL: [[0, 0.4, -0.8, 0.0]], bend: [[0, 0.22], [1, 0.08]] }, { fade: 0.04 }),
  // the toes dragged at the sideline: one foot pointed down, the other lifted behind
  toetap: clip(0.5, { fR: [[0, 0, 0, 0.02], [0.5, 0, 0, 0], [1, 0, 0, 0]], pR: [[0, -0.75], [1, -0.4]], fL: [[0, 0, -0.1, 0.13], [0.5, 0, -0.05, 0.03], [1, 0, 0, 0]], pL: [[0, -0.95], [1, -0.3]],
    tr: [[0, 0.12], [1, 0.05]], bend: [[0, 0.15]] }, { fade: 0.08 }),

  // ---- falls and get-ups (the physics tilts and drops the body; these are the limbs) ----
  // brace: arms out toward the ground he is falling at (forward fall), protect the ball (a carrier), arms flung back (backward)
  fall_fwd: clip(0.6, { R: [[0, 0.2, -0.3, 0.3], [0.5, 0.18, -0.15, 0.48], [1, 0.2, -0.1, 0.5]], eR: [[0, 0.6, -0.4, -0.2]], L: [[0, 0.2, -0.3, 0.3], [0.5, 0.18, -0.15, 0.48], [1, 0.2, -0.1, 0.5]], eL: [[0, 0.6, -0.4, -0.2]], hp: [[0, 0], [1, -0.35]] }, { fade: 0.08, hold: true }),
  fall_back: clip(0.6, { R: [[0, 0.3, -0.3, -0.1], [1, 0.42, -0.3, -0.22]], eR: [[0, 0.5, -0.2, 0.5]], L: [[0, 0.3, -0.3, -0.1], [1, 0.42, -0.3, -0.22]], eL: [[0, 0.5, -0.2, 0.5]], hp: [[0, 0], [1, 0.45]] }, { fade: 0.08, hold: true }),
  fall_ball: clip(0.6, { R: [[0, -0.08, -0.28, 0.25], [1, -0.1, -0.25, 0.22]], eR: [[0, 0.2, -0.9, 0.1]], L: [[0, -0.05, -0.2, 0.28], [1, -0.1, -0.22, 0.24]], eL: [[0, 0.4, -0.8, 0.1]], hp: [[0, 0], [1, 0.3]] }, { fade: 0.06, hold: true }),
  // get-ups, u = how far up he is: face down = push-up, knee under, stand; face up = sit up, roll to a knee, stand
  up_push: clip(1, { R: [[0, 0.1, -0.2, 0.45], [0.35, 0.08, -0.45, 0.25], [0.6, 0.02, -0.5, 0.25], [1, 0.07, -0.56, 0.03]], eR: [[0, 0.8, -0.2, -0.3], [0.5, 0.4, -0.5, -0.5]],
    L: [[0, 0.1, -0.2, 0.45], [0.35, 0.08, -0.45, 0.25], [0.6, 0.1, -0.52, 0.15], [1, 0.07, -0.56, 0.03]], eL: [[0, 0.8, -0.2, -0.3], [0.5, 0.4, -0.5, -0.5]],
    bend: [[0, 0.3], [0.5, 0.7], [0.8, 0.35], [1, 0]], hp: [[0, -0.4], [0.6, -0.1], [1, 0]],
    fR: [[0, 0, 0, 0], [0.45, 0, 0.34, 0], [0.8, 0, 0.12, 0], [1, 0, 0, 0]], fL: [[0, 0, 0, 0], [0.45, 0, -0.24, 0], [0.8, 0, -0.06, 0], [1, 0, 0, 0]],
    pL: [[0, -0.3], [0.45, -0.95], [0.8, -0.3], [1, 0]] }, { fade: 0.15 }),
  up_roll: clip(1, { R: [[0, 0.35, -0.45, -0.1], [0.3, 0.3, -0.5, -0.15], [0.6, 0.05, -0.5, 0.2], [1, 0.07, -0.56, 0.03]], eR: [[0, 0.5, -0.1, 0.5], [0.6, 0.4, -0.5, -0.5]],
    L: [[0, 0.1, -0.3, 0.3], [0.3, 0.05, -0.3, 0.35], [0.6, 0.1, -0.5, 0.15], [1, 0.07, -0.56, 0.03]],
    bend: [[0, 0.9], [0.35, 0.8], [0.7, 0.3], [1, 0]], roll: [[0, 0.2], [0.4, 0.3], [1, 0]], hp: [[0, -0.2], [1, 0]],
    fR: [[0, 0, 0.1, 0], [0.4, 0, 0.3, 0], [0.8, 0, 0.1, 0], [1, 0, 0, 0]], fL: [[0, 0, 0.05, 0], [0.4, 0, -0.22, 0], [0.8, 0, -0.05, 0], [1, 0, 0, 0]],
    pL: [[0, 0], [0.4, -0.9], [0.8, -0.3], [1, 0]] }, { fade: 0.15 }),

  // ---- defenders ----
  // tackles (body channels; the hands go to the carrier through poseArms' world targets): wrap = head across, hips sink and drive;
  // shoulder = shoulder leading, arms back; dive = launched at the legs; gang = the second man on top
  tk_wrap: clip(0.6, { bend: [[0, 0.3], [0.4, 0.55], [1, 0.5]], ph: [[0, -0.02], [0.4, -0.1], [1, -0.08]], hp: [[0, 0], [1, -0.25]] }, { fade: 0.06, hold: true }),
  tk_shoulder: clip(0.5, { bend: [[0, 0.4], [0.5, 0.75], [1, 0.6]], roll: [[0, 0.1], [0.5, 0.28], [1, 0.15]], sh: [[0, 0.2], [0.5, 0.35], [1, 0.1]], ph: [[0, -0.04], [1, -0.08]],
    R: [[0, 0.15, -0.3, 0.2], [0.5, 0.1, -0.35, -0.05], [1, 0.0, -0.2, 0.4]], eR: [[0, 0.6, -0.6, -0.3]] }, { fade: 0.05, hold: true }),
  tk_arm: clip(0.5, { bend: [[0, 0.25], [1, 0.35]], sh: [[0, 0], [1, 0.3]], roll: [[0, 0], [1, 0.15]] }, { fade: 0.06, hold: true }),
  tk_dive: clip(0.5, { bend: [[0, 0.5], [1, 0.9]], hp: [[0, -0.2], [1, -0.5]], R: [[0, 0.1, -0.1, 0.5], [1, 0.08, 0.05, 0.55]], L: [[0, 0.1, -0.1, 0.5], [1, 0.08, 0.05, 0.55]], eR: [[0, 0.5, -0.5, 0]], eL: [[0, 0.5, -0.5, 0]] }, { fade: 0.05, hold: true }),
  tk_drive: clip(1, { bend: [[0, 0.6]], ph: [[0, -0.1]], hp: [[0, -0.3]] }, { fade: 0.1, hold: true }),
  // the swat: the near arm chops down through the ball, the other comes up for balance
  swat: clip(0.38, { R: [[0, 0.1, 0.5, 0.15], [0.45, 0.05, 0.35, 0.45], [1, 0.05, -0.2, 0.45]], eR: [[0, 0.7, 0.4, -0.2]], L: [[0, 0.35, -0.1, 0.1], [1, 0.3, -0.3, 0.1]], eL: [[0, 0.8, -0.3, 0]],
    sh: [[0, -0.3], [0.5, 0.3], [1, 0.2]], roll: [[0, -0.1], [1, 0.05]] }, { fade: 0.05 }),

  // ---- blockers ----
  // pass set: hands cocked at the chest, elbows in, butt down; anchor: sit into it; drive: pad level low, chopping;
  // punch: hands shoot from the chest (the world target in poseArms takes over at the end); pancake: on top of him
  pset: clip(1, { R: [[0, -0.02, -0.28, 0.24]], eR: [[0, 0.35, -0.9, -0.1]], L: [[0, -0.02, -0.28, 0.24]], eL: [[0, 0.35, -0.9, -0.1]], bend: [[0, 0.3]], ph: [[0, -0.1]] }, { fade: 0.15 }),
  anchor: clip(1, { bend: [[0, 0.18]], ph: [[0, -0.1]], hp: [[0, -0.1]] }, { fade: 0.15, hold: true }),
  drive: clip(1, { bend: [[0, 0.42]], ph: [[0, -0.07]], hp: [[0, -0.25]] }, { fade: 0.15, hold: true }),
  pancake: clip(0.9, { bend: [[0, 0.5], [0.4, 0.95], [1, 0.85]], ph: [[0, -0.05], [0.4, -0.25], [1, -0.2]], R: [[0, 0.1, -0.3, 0.45], [0.4, 0.05, -0.1, 0.55], [1, 0.08, -0.25, 0.4]], L: [[0, 0.1, -0.3, 0.45], [0.4, 0.05, -0.1, 0.55], [1, 0.08, -0.25, 0.4]],
    eR: [[0, 0.5, -0.6, -0.1]], eL: [[0, 0.5, -0.6, -0.1]] }, { fade: 0.08, hold: true }),

  // ---- between plays ----
  tired: clip(1, { bend: [[0, 1.05]], ph: [[0, -0.1]], hp: [[0, -0.55]] }, { fade: 0.35, hold: true }),
  helpup: clip(1, { bend: [[0, 0.1], [0.5, 0.55], [1, 0.45]], ph: [[0, 0], [0.5, -0.08], [1, -0.05]], R: [[0, 0.05, -0.4, 0.3], [0.5, 0.05, -0.35, 0.5]], eR: [[0, 0.4, -0.7, -0.1]] }, { fade: 0.2, hold: true }),
  cel_spike: clip(0.9, { R: [[0, 0.1, -0.3, 0.2], [0.3, 0.1, 0.55, 0.1], [0.45, 0.1, -0.35, 0.5], [0.7, 0.2, -0.45, 0.2], [1, 0.1, 0.4, 0.1]], eR: [[0, 0.7, 0.3, -0.3]],
    L: [[0, 0.3, -0.3, 0.1], [0.45, 0.4, -0.2, 0.0], [1, 0.1, 0.4, 0.1]], bend: [[0, 0], [0.3, -0.15], [0.47, 0.5], [0.7, 0.2], [1, -0.1]], ph: [[0, 0], [0.45, -0.1], [1, 0]] }, { fade: 0.1 }),
  cel_point: clip(1.2, { R: [[0, 0.1, 0.0, 0.2], [0.25, 0.12, 0.58, 0.08], [1, 0.12, 0.58, 0.08]], eR: [[0, 0.8, 0.2, 0]], L: [[0, 0.1, 0.0, 0.2], [0.25, 0.12, 0.58, 0.08], [1, 0.12, 0.58, 0.08]], eL: [[0, 0.8, 0.2, 0]],
    hp: [[0, 0], [0.3, -0.6], [1, -0.55]], bend: [[0, 0], [0.3, -0.18], [1, -0.15]] }, { fade: 0.15, hold: true }),
  cel_flex: clip(1.0, { R: [[0, 0.2, -0.2, 0.1], [0.3, 0.3, 0.22, 0.02], [0.5, 0.28, 0.26, 0.04], [0.7, 0.3, 0.22, 0.02]], eR: [[0, 1, -0.45, 0]], L: [[0, 0.2, -0.2, 0.1], [0.3, 0.3, 0.22, 0.02], [0.5, 0.28, 0.26, 0.04], [0.7, 0.3, 0.22, 0.02]], eL: [[0, 1, -0.45, 0]],
    bend: [[0, 0], [0.3, 0.25], [1, 0.2]], ph: [[0, 0], [0.3, -0.08], [1, -0.07]], hp: [[0, 0], [0.3, -0.3], [1, -0.25]] }, { fade: 0.12, hold: true }),
  cel_jump: clip(0.55, { ph: [[0, 0], [0.2, -0.12], [0.5, 0.28], [0.8, -0.08], [1, 0]], R: [[0, 0.1, -0.2, 0.2], [0.2, 0.1, -0.35, 0.1], [0.5, 0.15, 0.58, 0.05], [1, 0.12, 0.3, 0.12]], eR: [[0, 0.8, 0.0, 0]],
    L: [[0, 0.1, -0.2, 0.2], [0.2, 0.1, -0.35, 0.1], [0.5, 0.15, 0.58, 0.05], [1, 0.12, 0.3, 0.12]], eL: [[0, 0.8, 0.0, 0]],
    fR: [[0, 0, 0, 0], [0.2, 0, 0, 0], [0.5, 0, -0.04, 0.26], [0.8, 0, 0, 0], [1, 0, 0, 0]], fL: [[0, 0, 0, 0], [0.2, 0, 0, 0], [0.5, 0, -0.07, 0.3], [0.8, 0, 0, 0], [1, 0, 0, 0]],
    pR: [[0, 0], [0.5, -0.6], [1, 0]], pL: [[0, 0], [0.5, -0.7], [1, 0]], bend: [[0, 0], [0.2, 0.3], [0.5, -0.1], [0.8, 0.25], [1, 0]] }, { fade: 0.08, loop: false }),
  cel_dance: clip(0.8, { roll: [[0, 0.14], [0.5, -0.14]], hip: [[0, -0.25], [0.5, 0.25]], ph: [[0, -0.06], [0.25, -0.02], [0.5, -0.06], [0.75, -0.02]],
    R: [[0, 0.3, -0.1, 0.2], [0.5, 0.05, -0.35, 0.35]], L: [[0, 0.05, -0.35, 0.35], [0.5, 0.3, -0.1, 0.2]], eR: [[0, 0.8, -0.3, 0]], eL: [[0, 0.8, -0.3, 0]] }, { loop: true, fade: 0.15 }),
  // first down: the arm points the way he went
  cel_first: clip(1.0, { R: [[0, 0.1, -0.3, 0.2], [0.25, 0.08, 0.08, 0.56], [1, 0.08, 0.08, 0.56]], eR: [[0, 0.6, 0.0, 0]], bend: [[0, 0], [0.3, -0.05]] }, { fade: 0.12, hold: true }),
  // teammates arriving: a hand up for the high five
  cel_mob: clip(0.6, { R: [[0, 0.1, -0.2, 0.25], [0.4, 0.15, 0.5, 0.25], [0.6, 0.12, 0.42, 0.3], [1, 0.15, 0.5, 0.2]], eR: [[0, 0.8, 0.1, -0.2]], L: [[0, 0.2, -0.3, 0.2], [1, 0.25, -0.1, 0.2]] }, { fade: 0.12, hold: true }),
  // pre-snap: the QB points out the middle linebacker and calls it, then gets back over the ball
  qb_point: clip(1.1, { R: [[0, -0.02, -0.22, 0.3], [0.2, 0.05, 0.02, 0.56], [0.65, 0.05, 0.02, 0.56], [1, -0.02, -0.22, 0.3]], eR: [[0, 0.6, -0.4, -0.2], [0.3, 0.5, 0.1, 0]],
    hp: [[0, 0], [0.3, -0.05], [0.7, 0.05], [1, 0]], bend: [[0, 0], [0.3, -0.05], [1, 0]] }, { fade: 0.15 }),
  // defenders before the snap: a weight shift from foot to foot (DBs on their toes)
  bounce: clip(0.7, { ph: [[0, -0.01], [0.25, 0.012], [0.5, -0.01], [0.75, 0.012]], roll: [[0, 0.03], [0.5, -0.03]] }, { loop: true, fade: 0.3 }),
};
// act kind -> clip name (p.act from the engine): flags pick the variant
const ACT = {
  throw: a => 'throw_' + (CL['throw_' + a.style] ? a.style : 'set'), handoff: () => 'pocket', pafake: () => 'qbfake', catch: a => a.toe ? 'toetap' : null,
  tackle: a => 'tk_' + ({ wrap: 'wrap', arm: 'arm', shoulder: 'shoulder', ankle: 'dive', dive: 'dive', drive: 'drive', gang: 'wrap' }[a.style] || 'wrap'),
  swat: () => 'swat', shed: () => null, getup: () => null, celebrate: a => 'cel_' + (a.style && CL['cel_' + a.style] ? a.style : 'flex'), helpup: () => 'helpup',
};
// clips that own the arms outright (over the carry, the stance hands, a hand fight...); the rest only drive free arms
for (const k in CL) CL[k].force = /^(throw|qbfake|pocket|cel_|helpup|tired|qb_point|fall|up_|secure|swat|club|swipe|tk_dive|pancake)/.test(k);
for (const k in CL) CL[k].ts = k.startsWith('tk_') ? k.slice(3) : null;      // tackle style for poseArms
for (const k in CL) CL[k].lod = /^(anchor|pset|drive|bounce|tired)$/.test(k);      // slow, steady clips: their man may be refreshed at a lower rate (update)
const LHAT = [0, 1.4, 3.5, 6, 8.5], LCK = ['stand', 'walk', 'jog', 'run', 'sprint'];     // loco speed hats (m/s) and their cycles

// ---------- per-player state ----------
const hash = (s, k) => { let h = 2166136261 ^ k; const t = String(s); for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 10000) / 10000; };
function stateOf(p) {
  if (p.an) return p.an;
  // one buffer for all the per-player channels (a few cache lines, not eight scattered arrays); every field declared here so
  // all 22 states share one hidden class
  const F = new Float32Array(2 * NCH + 6 + NB + 12 + 12 + 8); let q = 0; const v = n => F.subarray(q, (q += n));
  q = 2 * NCH + 6; const b = v(NB), la = v(12), aa = v(12), ff = v(8);      // 0..65: the loco and action bags and their weights (update only)
  return (p.an = { t: null, cur: null, prev: null, cw: 0, pw: 0, F,
    o: { b, la, aa, aw: [0, 0], ff, fw: 0, wt: [null, null], ww: [0, 0], force: 0, lyaw: 0, lpit: 0, lw: 0, cross: 0, cf: null, ts: null, punch: 1, st: 1, ready: 0, tired: 0 },
    seed: hash(p.pid != null ? p.pid : p.id, 7), skip: 0, dta: 0, look: null, bondP: null, bondT0: 0, thr: null, rise: null, ksp: 0, pool: {},
    cfo: { hi: false, osh: false, low: false, body: false, bob: false, dive: false },
    fallT0: null, pkT0: null, hoT: null, tkT0: null, swT0: null, hfT0: null, pcT0: null, bdT0: null, psT0: null, hpT0: null, celT0: null, tdT0: null });
}
const W3 = (x, y, z) => ({ x, y, z });
// act descriptors are pooled per player and clip (22 players x every frame: no garbage); key = the clip, so a new act of the
// same clip keeps playing (its t0 moves) instead of crossfading into itself
const act = (S, k, t0, mir, u) => { const o = S.pool[k] || (S.pool[k] = { k, key: k, t0: 0, mir: false, u: null }); o.t0 = t0; o.mir = !!mir; o.u = u; return o; };
// which side of him a point is: > 0 = on his right
const sideOf = (p, x, z) => (z - p.p.z) * Math.sin(p.heading) - (x - p.p.x) * Math.cos(p.heading);

// ---------- which action now ----------
// returns { k: clip name, t0, mir, u (explicit 0..1 progress, optional), warp (throw) } or null
function pickAct(p, g, S) {
  if (p.anForce) return p.anForce;            // QA (qa/anim_gallery.mjs): { k: clip, u: 0..1, mir, key }
  const t = g.t, A = p.act;
  if (A && A.k && t - (A.t0 ?? t) < 2.5) { const f = ACT[A.k], k = f ? f(A) : null; if (k && CL[k]) return act(S, k, A.t0 ?? t, !!A.mir, null); }
  const up = p.upright(), c = g.carrier, B = g.ball;
  // get up: progress from his tilt; face down -> push-up, face up -> roll
  if (p.bal === 'rise') { const tl = len2(p.th), f = p.fwd(), fd = tl > 1e-3 ? (p.th.x * f.x + p.th.z * f.z) / tl : 1;
    if (!S.rise) S.rise = { face: fd > -0.2 ? 'up_push' : 'up_roll', t0: t }; return act(S, S.rise.face, S.rise.t0, false, cl(1 - tl / 1.36, 0, 1)); }
  S.rise = null;
  if (p.bal === 'down') return null;          // on the turf: the arms lie where they landed (poseArms), the brace fades out
  if (p.bal === 'fall') {
    const hasBall = c === p && B && B.state === 'held', tl = len2(p.th), f = p.fwd(), fd = tl > 1e-3 ? (p.th.x * f.x + p.th.z * f.z) / tl : 1;
    const k = hasBall ? 'fall_ball' : fd > -0.3 ? 'fall_fwd' : 'fall_back'; return act(S, k, S.fallT0 ?? (S.fallT0 = t), false, null);
  }
  S.fallT0 = null;
  // the passer: windup -> release -> follow-through (style from how he throws it)
  if (p === g.qb && (p.windup > 0 || (S.thr && t - S.thr.rel < 0.75))) {
    if (p.windup > 0 && (!S.thr || S.thr.done)) {
      const tg = p.windTarget, tp = tg && tg !== 'away' && tg.p ? tg.p : null, d = tp ? Math.hypot(tp.x - p.p.x, tp.z - p.p.z) : 20, sp = len2(p.vel), pr = g.pressureOn ? g.pressureOn(p) : 0;
      const style = tg === 'away' ? 'side' : sp > 3 ? 'run' : d > 34 ? 'lob' : pr > 0.55 ? 'side' : 'set';
      S.thr = { t0: t, W: Math.max(0.06, p.windup), rel: 1e9, done: false, style };
    }
    const T = S.thr; if (p.windup <= 0 && T.rel > t) { if (g.thrown || (g.ball && g.ball.state === 'air')) T.rel = t; else { T.done = true; return null; } } if (p.windup > 0) T.W = Math.max(T.W, t - T.t0 + p.windup);
    const k = 'throw_' + T.style, C = CL[k], u = T.rel > t ? 0.3 * cl((t - T.t0) / T.W, 0, 1) : 0.3 + (t - T.rel) / (C.len * 0.7) * 0.7;
    if (u >= 1) { T.done = true; } else return act(S, k, T.t0, false, u);
  }
  if (S.thr && p.windup <= 0 && t - S.thr.rel > 0.75) S.thr.done = true;
  if (!up) return null;
  // play action: the QB shows the ball to the back, then pulls it; the back carries out the fake
  if (g.op && g.op.pa && g.pass && g.phase === 'live' && g.liveT < 0.75 && !g.thrown) {
    if (p === g.qb) return act(S, 'qbfake', t - g.liveT, false, g.liveT < 0.5 ? 0 : (g.liveT - 0.5) / 0.7);
    if ((p.slot === 'RB' || p.slot === 'FB') && g.liveT > 0.1 && g.liveT < 0.7) return act(S, 'pocket', t - g.liveT, sideOf(p, g.qb.p.x, g.qb.p.z) < 0, null);
  }
  // the handoff: the back opens his pocket on the QB's side; the QB carries out his fake after it
  if (g.phase === 'live' && !g.pass && !g.ret && g.qb && p.role === 'rb' && !g.handed && g.liveT > 0.05 && c === g.qb) return act(S, 'pocket', S.pkT0 ?? (S.pkT0 = t), sideOf(p, g.qb.p.x, g.qb.p.z) < 0, null);
  if (p === g.qb && !g.pass && g.handed && !g.ret && c !== p && g.liveT < 1.6) return act(S, 'qbfake', S.hoT ?? (S.hoT = t), false, null);
  // the catch: the ball into the chest, a toe tap at the sideline
  if (c === p && g.catchT != null && t - g.catchT < 0.35 && g.catcher === p) {
    if (Math.abs(p.p.x) > PHYS.FIELD.halfW - 1.3 && Math.abs(p.p.x) < PHYS.FIELD.halfW + 0.15 && p.vel.x * p.p.x > 0) return act(S, 'toetap', g.catchT, false, null);
    return act(S, 'secure', g.catchT, false, null);
  }
  // tackles
  if ((p.lungeT > 0 || p.wrapped) && c && c.unit !== p.unit) {
    const style = p.act && p.act.k === 'tackle' && p.act.style ? ({ ankle: 'dive', gang: 'wrap' }[p.act.style] || p.act.style) : p.diving ? 'dive' : p.contactH > 1.1 && !p.wrapped ? 'shoulder' : p.wrapped && g.facing && g.facing(p, c) < 0.1 ? 'arm' : p.wrapped && len2(c.vel) < 1.5 ? 'drive' : 'wrap';
    if (S.tkT0 == null) S.tkT0 = t; const k = 'tk_' + style; return act(S, CL[k] ? k : 'tk_wrap', S.tkT0, sideOf(p, c.p.x, c.p.z) < 0, null);
  }
  S.tkT0 = null;
  if (p.swatT > 0) return act(S, 'swat', S.swT0 ?? (S.swT0 = t), B && B.p ? sideOf(p, B.p.x, B.p.z) < 0 : false, null);
  S.swT0 = null;
  // the release vs press: a swipe or a club while the hands fight
  if (p.hf && !p.hf.done && p.role === 'route') { const k = p.hf.move === 'swim' || p.hf.move === 'rip' ? 'club' : 'swipe'; const q = p.hfOn || null; return act(S, k, S.hfT0 ?? (S.hfT0 = t), q && q.p ? sideOf(p, q.p.x, q.p.z) < 0 : false, null); }
  S.hfT0 = null;
  // blockers
  const bd = p.bond || null;
  if (bd && !bd.upright() && p.upright() && bd.unit !== p.unit) { if (S.pcT0 == null) S.pcT0 = t; }
  if (S.pcT0 != null) { if (t - S.pcT0 < 0.9 && bd) return act(S, 'pancake', S.pcT0, false, null); if (!bd || bd.upright()) S.pcT0 = null; }
  if (bd && g.phase === 'live') {
    const f = p.fwd(), fw = p.vel.x * f.x + p.vel.z * f.z, k = g.pass || (p.asg && p.asg.t === 'pass') ? (fw < -0.3 ? 'anchor' : 'anchor') : fw > 0.4 ? 'drive' : 'anchor';
    return act(S, k, S.bdT0 ?? (S.bdT0 = t), false, null);
  }
  S.bdT0 = null;
  if (g.phase === 'live' && g.pass && !g.thrown && (p.ol || (p.role === 'pp' && g.liveT > 0.4)) && !p.bondBy) return act(S, 'pset', S.psT0 ?? (S.psT0 = t), false, null);
  S.psT0 = null;
  // between plays
  if (g.phase === 'dead') {
    if (p.helping && p.helping.p && Math.hypot(p.helping.p.x - p.p.x, p.helping.p.z - p.p.z) < 1.5 && (S.hpT0 != null || Math.hypot(p.vel.x, p.vel.z) < 2.6)) return act(S, 'helpup', S.hpT0 ?? (S.hpT0 = t), false, null);
    if (p.celebrate || p.celKind) {
      const kind = p.celKind || (g.result && g.result.carrier === p.pid ? ['spike', 'point', 'jump', 'dance', 'flex'][Math.floor(S.seed * 5)] : 'mob');
      return act(S, 'cel_' + kind, S.celT0 ?? (S.celT0 = t), false, null);
    }
    if (p.deadKind === 'tired' && g.deadT > 0.6 && len2(p.vel) < 0.8) return act(S, 'tired', S.tdT0 ?? (S.tdT0 = t), false, null);
  }
  S.hpT0 = S.celT0 = S.tdT0 = null;
  // pre-snap: the QB points out the Mike; defenders shift their weight
  if (g.phase === 'pre') {
    if (p === g.qb && g.t > 0.5 && g.t < 1.65 && !g.ret) return act(S, 'qb_point', 0.5, false, null);
    if (p.unit === 'D' && !p.dl && (p.posName === 'CB' || p.posName === 'S')) return act(S, 'bounce', S.seed, false, null);
  }
  return null;
}

// ---------- the gaze ----------
const WS = [0, 0, 0, 0, 0];
const GZP = { x: 0, y: 0, z: 0 }, GZ = (x, y, z) => { GZP.x = x; GZP.y = y; GZP.z = z; return GZP; };     // read right away by update()
// world point he looks at: p.eyes / p.eyesOn (the AI), the ball in the air for anyone near it, a defender on the carrier,
// the passer on his target, the carrier ahead of him, pre-snap QB scanning the defense, else the ball
function gazeOf(p, g) {
  const B = g.ball, c = g.carrier;
  if (p.eyesOn && p.eyesOn.p) return GZ(p.eyesOn.p.x, 1.5, p.eyesOn.p.z);
  if (p.eyes && isFinite(p.eyes.x)) return GZ(p.eyes.x, p.eyes.y ?? 1.2, p.eyes.z);
  if (!p.upright()) return null;
  if (B && B.state === 'air' && B.p) { const L = B.land; if (!L || Math.hypot(p.p.x - L.x, p.p.z - L.z) < 16 || p === g.qb) return GZ(B.p.x, B.p.y, B.p.z); }
  if (p === g.qb && p.windup > 0 && p.windTarget && p.windTarget.p) return GZ(p.windTarget.p.x, 1.4, p.windTarget.p.z);
  if (g.phase === 'pre') {
    if (p === g.qb && !g.ret) { const s = Math.sin(g.t * 1.25), m = g.D && g.D.find(d => d.posName === 'LB'); if (g.t > 0.55 && g.t < 1.5 && m) return GZ(m.p.x, 1.4, m.p.z); return GZ(g.ballX + s * 14, 1.3, g.losZ + 9); }
    if (p.unit === 'D') return B && B.p ? GZ(B.p.x, 0.4, B.p.z) : null;
    return null;
  }
  { const m = p.bond || p.bondBy || p.hfOn; if (m && m.p && g.phase === 'live') return GZ(m.p.x, 1.3, m.p.z); }
  if (c && c === p) { if (p.look && (p.look.x || p.look.z)) return GZ(p.p.x + p.look.x, 1.3, p.p.z + p.look.z); return null; }
  if (c && c.unit !== p.unit) return GZ(c.p.x, 1.1, c.p.z);
  if (g.phase === 'live' && p.role === 'route' && !g.thrown) return null;       // running his route: eyes up the field (the AI turns him for the ball)
  if (c && c.unit === p.unit && p !== c) { const sp = len2(p.vel); if (sp < 5 || g.phase === 'dead') return GZ(c.p.x, 1.2, c.p.z); return null; }
  if (B && B.p) return GZ(B.p.x, B.p.y, B.p.z);
  return null;
}

// ---------- update: once per updatePoses ----------
function update(p, g, dt) {
  const S = stateOf(p), o = S.o, t = g.t;
  // level of detail: a man with nothing on (no clip, or a steady one: a block, the pass set; not the ball, not falling or rising) is refreshed every 2nd call
  // when 6+ m from the ball (|dx| + |dz|) or slower than 3 m/s, every 3rd past 30 m, every 4th standing still (poseBody /
  // poseArms keep his last values; a man running hard near the ball, the passer, the carrier, tacklers and anyone in a clip: every call)
  S.dta += dt;
  if (S.skip > 0) {
    const A = p.act, c = g.carrier;
    if ((!S.cur || (CL[S.cur.k].lod && S.cw >= 1)) && !S.prev && (p.bal === 'up' || p.bal === 'down') && p !== c && p !== g.qb && !(p.lungeT > 0) && !p.wrapped && !(p.windup > 0) && !(p.swatT > 0) && !(A && A.k && t - (A.t0 ?? t) < 0.2)) { S.skip--; return; }
  }
  dt = cl(S.dta, 0, 0.1); S.dta = 0;
  const sp = len2(p.vel), up = p.upright(), fx = Math.sin(p.heading), fz = Math.cos(p.heading);      // facing (fx, fz), his right (-fz, fx)
  { const B = g.ball && g.ball.p, dB = B ? Math.abs(B.x - p.p.x) + Math.abs(B.z - p.p.z) : 0;
    S.skip = sp < 0.3 ? (g.phase === 'pre' && t < 0.6 ? 1 : 3) : dB > 30 ? 2 : dB > 6 || sp < 3 ? 1 : 0; }
  // --- locomotion layer ---
  const F = S.F; for (let i = 0; i < NCH; i++) F[i] = 0; F[60] = F[61] = F[62] = 0;      // the loco bag (0..29) and its weights (60..62)
  const vf = sp > 0.05 ? (p.vel.x * fx + p.vel.z * fz) / sp : 1, vr = sp > 0.05 ? (fx * p.vel.z - fz * p.vel.x) / sp : 0;
  const af = p.acc.x * fx + p.acc.z * fz;
  const burst = up ? sstep(2.5, 7, af) * cl(1 - sp / (p.vmax || 9), 0, 1) * (sp > 0.6 ? 1 : 0) : 0, decel = up ? sstep(2.5, 7, -af) * Math.min(1, sp / 2.5) : 0;
  // effort speed: a man bursting off the line pumps his arms like a sprinter before he is going fast
  S.ksp += (sp + burst * 4 - S.ksp) * Math.min(1, dt / 0.08); const es = up ? Math.max(0, S.ksp) : 0;
  const wBack = sp > 0.4 ? sstep(-0.35, -0.75, vf) * Math.min(1, sp / 1.2) : 0, wSide = sp > 0.4 && sp < 5.5 ? sstep(0.6, 0.9, Math.abs(vr)) * (1 - wBack) * Math.min(1, sp / 1.2) * sstep(5.5, 4, sp) : 0;
  const wFwd = 1 - wBack - wSide, ph = p.cycle || 0;
  // speed hats: stand 0, walk 1.4, jog 3.5, run 6, sprint 8.5 m/s
  const AN = LHAT, CK = LCK;
  let ix = 0; while (ix < 3 && es > AN[ix + 1]) ix++; const fr = cl((es - AN[ix]) / (AN[ix + 1] - AN[ix]), 0, 1);
  const ready = up && p.unit !== g.offUnit && p.crouch > 0.28 && sp < 4.5 ? 1 : 0;
  if (wFwd > 0) {
    const ws = WS; ws.fill(0); ws[ix] = 1 - fr; ws[ix + 1] = fr;
    for (let i = 0; i < 5; i++) if (ws[i] > 1e-3) addClip(F, 0, 60, CL[ready && i < 2 ? 'ready' : CK[i]], ph, wFwd * ws[i], false);
  }
  if (wBack > 0) addClip(F, 0, 60, CL.back, ph, wBack, false);
  if (wSide > 0) addClip(F, 0, 60, CL.shuffle, ph, wSide, vr < 0);
  const plant = up && p.plantT > 0 ? 0.7 : 0;      // a plant on a sharp cut (locomote): the hips dip, arms out for balance
  if (decel > 0.02 || plant) { const k = Math.max(decel * 0.8, plant); for (let i = 0; i < NB; i++) F[i] *= 1 - k * 0.5; addClip(F, 0, 60, CL.decel, 0, k, false); }
  if (burst > 0.02) addClip(F, 0, 60, CL.burst, 0, burst, false);
  // normalise the loco arms
  { const n0 = F[60] || 1, n1 = F[61] || 1; for (let d = 0; d < 3; d++) { F[76 + d] = F[10 + d] / n0; F[79 + d] = F[13 + d] / n1; F[82 + d] = F[16 + d] / n0; F[85 + d] = F[19 + d] / n1; } }      // o.la
  // crossover / turn and run: the hips turn toward where he runs when it is across his facing at speed (a QB's drop opens to his arm side)
  let hy = 0;
  if (up && sp > 1.2) { const va = Math.atan2(p.vel.x, p.vel.z), da = wrapAng(va - p.heading);
    if (Math.abs(da) < 1.95) hy = cl(da, -1.25, 1.25) * sstep(1.2, 3.5, sp) * sstep(0.35, 0.8, Math.abs(da));
    else if (p === g.qb && c0(g, p) && g.pass && !g.thrown) hy = -1.0 * sstep(1, 2.5, sp); }
  o.cross += (hy - o.cross) * Math.min(1, dt / 0.12);
  // --- action layer ---
  const want = pickAct(p, g, S); for (let i = 30; i < 60; i++) F[i] = 0; F[63] = F[64] = F[65] = 0;      // the action bag (30..59), weights (63..65)
  if (want && (!S.cur || S.cur.key !== want.key)) { if (S.cur && S.cw > 0.05) { S.prev = S.cur; S.pw = S.cw; } S.cur = want; S.cw = 0; }
  else if (!want && S.cur) { S.prev = S.cur; S.pw = S.cw; S.cur = null; S.cw = 0; }
  else if (want) { S.cur.u = want.u; S.cur.mir = want.mir; }
  if (S.cur) { const C = CL[S.cur.k]; S.cw = Math.min(1, S.cw + dt / Math.max(0.02, C.fade)); }
  if (S.prev) { const C = CL[S.prev.k]; S.pw = Math.max(0, S.pw - dt / Math.max(0.02, C.out)); if (S.pw <= 0) S.prev = null; }
  const uOf = a => (a.u != null ? a.u : (t - a.t0) / CL[a.k].len);
  let curW = S.cw;
  if (S.cur) { const C = CL[S.cur.k], u = uOf(S.cur); if (!C.loop && !C.hold && u >= 1 && S.cur.u == null) { S.prev = S.cur; S.pw = S.cw; S.cur = null; } }
  if (S.prev) { const u = Math.min(1, uOf(S.prev)); addClip(F, 30, 63, CL[S.prev.k], u, S.pw * (S.cur ? 1 - S.cw : 1), S.prev.mir); }
  if (S.cur) addClip(F, 30, 63, CL[S.cur.k], Math.min(CL[S.cur.k].loop ? 1e9 : 1, uOf(S.cur)), curW, S.cur.mir);
  // body channels: loco + action
  for (let i = 0; i < NB; i++) F[66 + i] = F[i] + F[30 + i];      // o.b
  { const n0 = F[63] || 1, n1 = F[64] || 1; for (let d = 0; d < 3; d++) { F[88 + d] = F[40 + d] / n0; F[91 + d] = F[43 + d] / n1; F[94 + d] = F[46 + d] / n0; F[97 + d] = F[49 + d] / n1; } }      // o.aa
  o.aw[0] = Math.min(1, F[63]); o.aw[1] = Math.min(1, F[64]); o.fw = Math.min(1, F[65]);
  if (F[65] > 0) for (let d = 0; d < 8; d++) F[100 + d] = F[52 + d] / F[65];      // o.ff
  const ck = S.cur ? S.cur.k : '';
  o.force = S.cur && CL[ck].force ? 1 : 0;
  o.ts = S.cur ? CL[ck].ts : null;
  // world targets: the handoff (both hands to his belly), helping a man up (the hand to his), hands on the knees (poseArms)
  o.wt[0] = o.wt[1] = null; o.ww[0] = o.ww[1] = 0;
  if (p === g.qb && g.phase === 'live' && !g.handed && !g.pass && !g.ret && c0(g, p) && g.O) {
    const rb = g.O.find(q => q.role === 'rb'); if (rb) { const d = Math.hypot(rb.p.x - p.p.x, rb.p.z - p.p.z), w = sstep(2.6, 1.1, d) * (g.liveT > 0.05 ? 1 : 0);
      if (w > 0) { const x = (rb.p.x * 0.7 + p.p.x * 0.3), z = (rb.p.z * 0.7 + p.p.z * 0.3), y = 1.0 * (rb.size || 1); o.wt[0] = W3(x - 0.06, y, z); o.wt[1] = W3(x + 0.06, y - 0.05, z); o.ww[0] = o.ww[1] = w; o.force = 1; } } }
  if (p === g.qb && g.op && g.op.pa && g.pass && g.phase === 'live' && g.liveT < 0.55 && g.O) {
    const rb = g.O.find(q => q.slot === 'RB' || q.slot === 'FB'); if (rb) { const w = sstep(0.05, 0.25, g.liveT) * sstep(0.55, 0.4, g.liveT), x = rb.p.x * 0.6 + p.p.x * 0.4, z = rb.p.z * 0.6 + p.p.z * 0.4;
      if (w > 0) { o.wt[0] = W3(x, 1.0, z); o.wt[1] = W3(x, 0.95, z); o.ww[0] = o.ww[1] = w; o.force = 1; } } }
  if (p.helping && p.helping.p && ck === 'helpup') { const q = p.helping; o.wt[0] = W3(q.p.x * 0.55 + p.p.x * 0.45, 0.55 + 0.4 * sstep(0, 1.2, t - (S.hpT0 ?? t)), q.p.z * 0.55 + p.p.z * 0.45); o.ww[0] = S.cw; }
  // a man being helped up reaches for the hand
  if (p.bal === 'rise' && p.helpedBy && p.helpedBy.p) { const q = p.helpedBy; o.wt[1] = W3(q.p.x * 0.5 + p.p.x * 0.5, 0.6 + 0.6 * cl(1 - len2(p.th) / 1.36, 0, 1), q.p.z * 0.5 + p.p.z * 0.5); o.ww[1] = 1; }
  o.tired = ck === 'tired' ? S.cw : 0;
  // the punch: a blocker's hands shoot out over 0.15 s when he first gets his hands on a man
  const bb = p.bond || p.bondBy || null; if (bb !== S.bondP) { S.bondP = bb; S.bondT0 = t; } o.punch = bb ? sstep(0, 0.16, t - S.bondT0) : 1;
  // the catch: what kind (poseArms aims the hands at the ball with these)
  o.cf = null;
  const B = g.ball;
  if (B && B.state === 'air' && B.land && up && p !== g.qb && !p.ol) {
    const eta = B.T - B.t;
    if (eta < 0.6 && (B.target === p || Math.hypot(p.p.x - B.land.x, p.p.z - B.land.z) < 2.2)) {
      const by = B.p.y + (B.v ? B.v.y * eta - 4.9 * eta * eta : 0), bvx = B.v ? B.v.x : 0, bvz = B.v ? B.v.z : 0, bvm = Math.hypot(bvx, bvz) || 1;
      const A = p.act && p.act.k === 'catch' ? p.act : null, osh = A ? !!A.osh : (bvx * fx + bvz * fz) / bvm > 0.45, hi = A ? !!A.hi : by > 2.05, low = by < 0.85;
      const cf = S.cfo; cf.hi = hi; cf.osh = osh; cf.low = low; cf.body = A ? !!A.body : (!hi && !low && !osh && (p.A ? p.A.cth < 62 : false)); cf.bob = A ? !!A.bob : false; cf.dive = A ? !!A.dive : false; o.cf = cf;
      if (hi) { F[72] -= 0.45; F[68] -= 0.12; } else if (low) { F[68] += 0.45; F[66] -= 0.12; F[72] += 0.25; } else if (o.cf.body) F[68] += 0.18;      // o.b: hp, bend, ph
    }
  }
  // pre-snap settle: a lineman gets down into his stance over the first half second
  o.st = g.phase === 'pre' ? sstep(0.05, 0.55, t) : 1;
  // --- the head ---
  const gz = gazeOf(p, g);
  if (gz) { const hx = p.p.x, hz = p.p.z, yaw = Math.atan2(gz.x - hx, gz.z - hz), dist = Math.hypot(gz.x - hx, gz.z - hz), pit = cl(-Math.atan2(gz.y - 1.65 * (p.size || 1), Math.max(0.5, dist)), -0.8, 0.6);
    if (o.lw < 0.01) { o.lyaw = yaw; o.lpit = pit; }
    const k = Math.min(1, dt * 9); o.lyaw = wrapAng(o.lyaw + wrapAng(yaw - o.lyaw) * k); o.lpit += (pit - o.lpit) * k; o.lw = Math.min(1, o.lw + dt * 4); }
  else { o.lw = Math.max(0, o.lw - dt * 3); o.lpit *= 1 - Math.min(1, dt * 4); }
  S.t = t;
}
const c0 = (g, p) => g.carrier === p && g.ball && (g.ball.state === 'held' || g.ball.state === 'snap');
// visual-only knob for tests and the dev console: ANIM.off = true shows the bare procedural pose
const ANIM = { CL, ACT, clip, update, off: false, stateOf };
PHYS._.ANIM = ANIM; PHYS.ANIM = ANIM;
})();
