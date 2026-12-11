// ============================================================
//  RULES: the penalty book, how a foul is enforced (yardage, spot fouls, half the distance, automatic first downs,
//  loss of down, safeties), how often the officials throw a flag, a simple expected-points model (accept or decline?),
//  crowd noise and what the weather does to kicks. Pure functions: the match (src/match/10_match.js) owns the game state.
//  Yard lines are the offense's: 0 = its own goal line, 100 = the goal it attacks.
// ============================================================
const RULES = (() => {
// side: who commits it (O offense, D defense, R return team, K kicking team). dead: before the snap (no play).
// af: automatic first down. lod: loss of down. spot: spot foul. add: personal foul tacked on to the end of the play.
const PEN = {
  FS: { n: 'False start', yds: 5, side: 'O', dead: true },
  DOG: { n: 'Delay of game', yds: 5, side: 'O', dead: true },
  ENC: { n: 'Encroachment', yds: 5, side: 'D', dead: true },
  NZI: { n: 'Neutral zone infraction', yds: 5, side: 'D', dead: true },
  OFS: { n: 'Offside', yds: 5, side: 'D' },
  ILF: { n: 'Illegal formation', yds: 5, side: 'O' },
  OH: { n: 'Holding', yds: 10, side: 'O' },
  IUH: { n: 'Illegal use of hands', yds: 10, side: 'O' },
  OPI: { n: 'Offensive pass interference', yds: 10, side: 'O' },
  IG: { n: 'Intentional grounding', yds: 10, side: 'O', lod: true },
  DH: { n: 'Defensive holding', yds: 5, side: 'D', af: true },
  IC: { n: 'Illegal contact', yds: 5, side: 'D', af: true },
  DPI: { n: 'Pass interference', yds: 0, side: 'D', af: true, spot: true },
  RTP: { n: 'Roughing the passer', yds: 15, side: 'D', af: true, add: true },
  FM: { n: 'Face mask', yds: 15, side: 'D', af: true, add: true },
  UR: { n: 'Unnecessary roughness', yds: 15, side: 'D', af: true, add: true },
  IBB: { n: 'Illegal block in the back', yds: 10, side: 'R' },
  RH: { n: 'Holding', yds: 10, side: 'R' },
  KOB: { n: 'Kickoff out of bounds', yds: 0, side: 'K' },
  KLZ: { n: 'Kickoff short of the landing zone', yds: 0, side: 'K' },      // 6-2-4: it came down short of the receiving 20
};
// 4-7-1: after the two-minute warning a team may not save time by fouling. An offensive foul that stops a running clock before the
// snap (false start, delay of game) or intentional grounding costs 10 seconds as well as the yards (Item 1).
const CONSERVE = { FS: 1, DOG: 1, IG: 1 };
// how many flags: the per-snap odds run about twice the pro rate (only the common fouls are modelled, and a default game
// with 2-minute quarters has ~33 snaps a side), so a game ends with about 5 accepted penalties a team. Longer quarters: more.
const RATE = 2.4;
const clamp01 = v => Math.max(0, Math.min(1, v));
// discipline: awareness keeps a player from jumping the count, grabbing, or hitting late (50 -> 1.3x, 70 -> 1x, 90 -> 0.7x)
const disc = awr => Math.max(0.55, Math.min(1.45, 1 + (70 - (awr || 60)) * 0.015));

// ---------------- expected points (for accept / decline, from the offense's side) ----------------
function ep1(yl) { return -1.55 + 0.074 * yl + Math.max(0, yl - 90) * 0.05; }
function ep(yl, down, togo) {
  yl = Math.max(0.5, Math.min(99.5, yl)); const t = Math.max(0.5, togo);
  if (down >= 5) return -ep1(100 - yl);                                         // turnover on downs
  if (down === 4) { const go = ep1(yl) - 1.7 - 0.16 * (t - 1), pf = Math.max(0.05, Math.min(0.95, 1.1 - (117 - yl) / 60)), fg = yl >= 55 ? pf * 2.7 - (1 - pf) * ep1(100 - yl + 7) : -9, pnt = -ep1(100 - Math.min(80, yl + 40)); return Math.max(t <= 2 ? go + 0.6 : go, fg, pnt); }
  const dc = [0, 0.38, 0.95][down - 1] || 0, tf = down === 1 ? 0.05 * (t - 10) : (down === 2 ? 0.07 : 0.11) * (t - 3);
  return ep1(yl) - dc - tf;
}
const EP_TD = 6.65, EP_SAFETY = -3.4;

// ---------------- enforcement (Rule 14; docs/rules/audit.md has the sections) ----------------
// st: { yl, down, togo } before the snap. f: { code, spotYl (where it happened, offense yard line; for grounding: where he threw it),
//   endYl (where the ball was dead), run (the foul came during a running play: a run, or after the catch) }
// returns { yl, down, togo, first, yds (actual), half, atSpot, safety, downs (loss of down on 4th), text }
function enforce(st, f) {
  const P = PEN[f.code] || { yds: 5, side: 'O' }, yl0 = st.yl, ltg = st.yl + st.togo, out = { half: false, first: false };
  if (P.side === 'O') {
    // a hold (or grounding) behind its own goal line: the defense takes the safety (11-5-1-a, 14-2-2-b)
    if ((f.code === 'OH' || f.code === 'IG' || f.code === 'IUH') && f.spotYl != null && f.spotYl <= 0) return Object.assign(out, { safety: true, yl: 0, down: 1, togo: 10, yds: yl0, text: 'in the end zone: safety' });
    let from = yl0, yds = P.yds;
    // three-and-one (14-3-6): a foul during a run, beyond the line: from the spot of the foul, or from the end of the run if he was down
    // short of it. Behind the line, or a run that ended behind it: the previous spot. A passing play: always the previous spot (14-4-5).
    if (f.run && f.spotYl != null && f.endYl != null && f.spotYl >= yl0 && f.endYl >= yl0) from = Math.min(f.spotYl, f.endYl);
    // intentional grounding (8-2-1): loss of down and 10 from the previous spot, or loss of down at the spot of the pass when that is
    // more than 10 yards back or more than half the distance to the goal
    if (f.code === 'IG' && f.spotYl != null && f.spotYl < yl0 && (yl0 - f.spotYl > 10 || yl0 - f.spotYl > yl0 / 2)) { from = f.spotYl; yds = 0; out.atSpot = true; }
    if (yds > from / 2) { yds = from / 2; out.half = true; }      // half the distance (14-2-1)
    out.yl = from - yds; out.yds = yl0 - out.yl;
    out.down = st.down + (P.lod ? 1 : 0); out.togo = ltg - out.yl;
    if (out.yl >= ltg - 1e-6 && !P.lod) { out.first = true; out.down = 1; out.togo = Math.min(10, 100 - out.yl); out.text = 'first down'; }      // 14-1-2 Item 4
    else if (out.down > 4) { out.downs = true; out.text = 'loss of down: turnover on downs'; }
    else out.text = P.lod ? `loss of down, ${ordT(out.down)} down` : `repeat ${ordT(out.down)} down`;
  } else {
    let yl;
    // pass interference: a spot foul; in the end zone, 1st and goal at the 1, or half the way from the previous spot if that was inside
    // the 2 (8-5 Penalty)
    if (P.spot) { const s = f.spotYl == null ? yl0 + 10 : f.spotYl; yl = s >= 100 ? (yl0 > 98 ? (yl0 + 100) / 2 : 99) : Math.max(yl0 + 1, s); }
    // a personal foul (15, automatic first down) is enforced from the previous spot, or from the dead-ball spot when the offense kept the
    // ball and that is better (14-2-4): the play counts and the 15 go on top
    else { const base = P.add && f.endYl != null ? Math.max(yl0, f.endYl) : yl0, room = 100 - base; let yds = P.yds; if (yds > room / 2) { yds = room / 2; out.half = true; } yl = Math.min(99, base + yds); }
    out.yl = yl; out.yds = yl - yl0;
    out.first = !!P.af || yl >= ltg - 1e-6; out.down = out.first ? 1 : st.down; out.togo = out.first ? Math.min(10, 100 - yl) : ltg - yl;
    out.text = out.first ? (P.af ? 'automatic first down' : 'first down') : `repeat ${ordT(out.down)} down`;
  }
  return out;
}
const ordT = n => ['1st', '2nd', '3rd', '4th'][n - 1] || n + 'th';
const yardsTxt = (o, P) => (P.spot ? 'spot foul' : o.atSpot ? 'at the spot of the pass' : o.half ? 'half the distance to the goal' : `${Math.round(Math.abs(o.yds))} yard${Math.round(Math.abs(o.yds)) === 1 ? '' : 's'}`);
// 14-5-1 Exc. 1, "5 versus 15": a 15-yard foul against a plain 5-yard foul (no automatic first down, no loss of down, not a spot foul)
// is not offsetting: the 15 is enforced from the previous spot and the 5 is disregarded. Returns the foul to enforce, or null (offset).
function fiveVs15(a, b) {
  const A = PEN[a.code] || {}, B = PEN[b.code] || {}, minor = P => P.yds === 5 && !P.af && !P.lod && !P.spot;
  if (A.yds === 15 && minor(B)) return a; if (B.yds === 15 && minor(A)) return b; return null;
}

// ---------------- the clock, scaled (Rule 4) ----------------
// A real quarter is 15:00 (900 s); the game plays 1 to 5 minute quarters, so every time rule is scaled to the quarter:
//   RUN    the clock that runs between snaps when it is not stopped: a real offense uses ~30 of its 40 seconds (3.5% of a quarter).
//   WARN   the two-minute warning (4-4-h, 3-41). Real: 2:00 of 15:00 (13%). Here a quarter of the quarter, at most 2:00: a 1 or 2 minute
//          quarter still gets a few snaps of end-of-half football (13% would warn at 0:16 of a 2-minute quarter, about two snaps).
//   LATE5  'inside the last five minutes of the second half' (4-3-2): a third of the 4th quarter.
//   R10    the 10-second runoff (4-7-1): 10/900 of a quarter, at least a second.
//   OT     the regular-season overtime period (16-3): 10:00, two thirds of a quarter. Playoff periods are a full quarter (16-4).
function timing(qlen) { return { RUN: Math.max(3, Math.min(22, qlen * 0.035)), WARN: Math.min(120, qlen * 0.25), LATE5: qlen / 3, R10: Math.max(1, qlen * 10 / 900), OT: Math.round(Math.max(qlen * 10 / 15, Math.min(150, qlen * 2))) }; }
// which quarter's clock rules a period follows. Regular-season overtime is played like the 4th quarter (16-3-e); in the playoffs OT2
// ends like the 1st half and OT4 like the 4th quarter, and after OT4 the cycle starts again with a new toss (16-4-h, i).
function qLike(q, po) { return q <= 4 ? q : po ? ((q - 5) % 4) + 1 : 4; }
const warnQ = (q, po) => { const k = qLike(q, po); return k === 2 || k === 4; };
// 4-3-2-a, e: late in a half the clock waits for the snap after a runner goes out of bounds, or after a foul: from the two-minute
// warning of the 1st half, and inside the last five minutes of the 2nd half
function lateClock(q, clock, T, po) { const k = qLike(q, po); return k === 2 ? clock <= T.WARN : k === 4 ? clock <= T.LATE5 : false; }
// 4-8-2-c: after a touchdown on the last play of the game the try is skipped when it cannot change the result (lead: the scoring team's
// margin with the 6 points on the board)
const tryMatters = lead => lead <= 0 && lead >= -2;

// ---------------- overtime (Rule 16: both teams get the ball, regular season and playoffs) ----------------
// ot: { A: the team that receives the overtime kickoff, B: the kicking team, ph: 1 A's first possession, 2 B's first possession,
// 3 the next score wins }. Regular season: one period, two timeouts each, a tie if it is still tied at the end. Playoffs: 15-minute
// periods until somebody wins, three timeouts a half. No coach's challenges in overtime: the booth reviews (16-5-d).
function otNew(recv, kicker) { return { A: recv, B: kicker, ph: 1 }; }
// a team gains the ball (a kick fielded or recovered, a turnover, downs, a punt): 'over' when that ends the game (16-3-a..c, 16-5-c)
function otPoss(ot, tid, sc) {
  if (!ot) return null;
  if (ot.ph === 1 && tid === ot.B) ot.ph = 2;                                                      // A's first possession ended without a score
  else if (ot.ph === 2 && tid === ot.A) { if (sc[ot.A] !== sc[ot.B]) return 'over'; ot.ph = 3; }   // both have had the ball: the leader wins
  return null;
}
// tid scored (kind 'td' before the try, 'fg', 'safety'; sc already has the points): 'over', 'try' (play the try, then otTry), or null
function otScore(ot, tid, kind, sc) {
  if (!ot) return null;
  if (ot.ph === 3) return 'over';                                                    // the next score wins (no try after a touchdown)
  if (ot.ph === 1) { if (tid !== ot.A) return 'over'; ot.ph = 2; return kind === 'td' ? 'try' : null; }    // a safety or a return score by the kicking team on A's possession wins it
  if (tid === ot.A) return 'over';                                                   // A scored on B's possession (a pick six, a safety): B's chance is gone
  const d = sc[ot.B] - sc[ot.A];
  if (d > 0) return 'over';
  if (kind === 'td' && d >= -2) return 'try';                                        // tied, or a point or two down: the try decides it
  if (d === 0) { ot.ph = 3; return null; }
  return 'over';
}
// the try after B's touchdown on its first possession is over
function otTry(ot, tid, sc) { if (!ot || ot.ph !== 2 || tid !== ot.B) return null; if (sc[ot.A] !== sc[ot.B]) return 'over'; ot.ph = 3; return null; }
// 4th down in overtime: a kick that hands the ball back cannot be right when it ends the game (B behind on its first possession: a punt
// loses, and so does a field goal that leaves it behind). Returns 'go' to override the call, or null.
function otFourth(ot, tid, sc, call) {
  if (!ot || ot.ph !== 2 || tid !== ot.B) return null; const d = sc[ot.B] - sc[ot.A];
  if (d < 0 && (call === 'punt' || (call === 'fg' && d < -3))) return 'go'; return null;
}

// ---------------- the kickoff (Rule 6, 2026) ----------------
// From the kicking team's 35 (a safety kick from its 20; a penalty can move it). The landing zone is the receiving 20 to the goal line.
// Touchback (6-1-5): the 35 if the kick came down in the end zone (or went out the back) in the air, the 20 if it landed in the landing
// zone first; a kickoff from the 50 that ends in a touchback: the 20 (2026). Out of bounds, or down short of the landing zone (6-2-4):
// the receiving team's ball 25 yards from the spot of the kick (30 on a safety kick), or where it came down if that is better.
// An onside kick may be declared at any time (2026, 6-1-6): the receiving team is told and lines up for it (no surprise onside kick).
const KO = { from: 35, safety: 20, lz: 20 };
// landYd: where it came down, as the receiving team's yard line (<= 0: in the end zone; null: in the air)
function koTouchback(from, landYd) { return from >= 50 || (landYd != null && landYd > 0) ? 20 : 35; }
function koShort(from, free, landYd) { const s = 100 - from - (free ? 30 : 25); return Math.round(Math.min(99, landYd != null && landYd > s ? landYd : s)); }

// ---------------- how often a flag comes out ----------------
// The players commit the fouls in the engine (a hold that drags a rusher, a grab downfield, a shove, a late hit: see 'flag watch' in
// src/engine/20_play.js), each try at these odds (per chance to do it, times disc(awareness)). The officials then flag what they
// see plainly: an event's sev (0..1) is how clear it was. Tuned against qa/penalty_rates.mjs (full CPU games).
const TRY = {
  hold: 0.032, rhold: 0.022,     // a beaten blocker hangs on (per beaten block; pass pro x1.25). Away from the ball it is rarely called
  grab: 0.1,                     // a man DB being beaten downfield before the throw grabs him (one look a play)
  pi: 0.3, opi: 0.07,           // ball in the air: a clearly beaten DB grabs an arm; a receiver shoves off a man who has position
  push: 0.02,                   // a receiver pushes off at the top of his break
  fm: 0.004, helm: 0.05,        // a hand in the face mask (high tackles); a shot to the passer's head
  ibb: 0.3,                     // a return blocker who meets a man from behind goes ahead and blocks him in the back
};
// the officials' eye: nothing marginal (below 0.4), almost everything plain
const seen = sev => clamp01((sev - 0.4) / 0.5) * 0.95;
// ev: an engine event (play.flagEv); ctx: { k }. Returns the chance the officials throw a flag.
function chance(ev, ctx) {
  const k = RATE * (ctx && ctx.k != null ? ctx.k : 1);
  if (ev.sev != null) return seen(ev.sev);
  switch (ev.k) {
    case 'beat': return clamp01((ev.pp ? 0.02 : 0.014) * k * disc(ev.awr) * (ev.ol ? 1 : 0.8));     // a beaten blocker who grabs as his man gets by
    case 'rbeat': return clamp01(0.018 * k * disc(ev.awr));                                        // return blocks
    case 'grab': return clamp01(0.03 * k * disc(ev.awr) * (ev.trail ? 1.6 : 0.6));
    case 'push': return clamp01(0.0035 * k * disc(ev.awr));                                         // the receiver shoves off a man in front of him                 // a defender with his hands on a receiver downfield, before the throw
    case 'pi': return clamp01(0.5 * k * disc(ev.awr) * (ev.catchable ? 1 : 0.25) * (ev.early ? 1.5 : 0.8) * (ev.behind ? 1.25 : 0.8));
    case 'opi': return clamp01(0.06 * k * disc(ev.awr) * (ev.catchable ? 1 : 0.4));
    case 'late': return clamp01((ev.dt > 0.55 ? 0.4 : ev.dt > 0.35 ? 0.18 : 0.05) * k * 0.55 * disc(ev.awr));   // a hit on the passer after the ball is gone
    case 'rel': return clamp01(0.06 * k * disc(ev.awr) * (ev.cv > 5 ? 1.5 : 1) * (ev.dist < 1.2 ? 1.6 : ev.dist < 2 ? 1 : 0.4));    // drove the passer into the ground as he let it go
    case 'helm': return clamp01(0.02 * k * disc(ev.awr));                                          // a shot to the passer's head
    case 'tk': return clamp01(0.0024 * k * disc(ev.awr) * (ev.h > 1.45 ? 3.5 : ev.h > 1.25 ? 1.6 : 0.6));     // grabbed the face mask making the tackle
    case 'ur': return clamp01((ev.side ? 0.15 : 0.03) * k * disc(ev.awr) * Math.min(2, (ev.J || 600) / 700));   // a shot on a runner going down, or out of bounds
    case 'ibb': return clamp01(0.09 * k * disc(ev.awr));                                           // a return blocker hitting a man from behind
    case 'grd': return clamp01(0.32 * disc(ev.awr));
  }
  return 0;
}
// pre-snap: the line jumps (offense: false start, worse on the road in a loud building; defense: offside / encroachment)
function preSnap(ctx, r) {
  const k = RATE * (ctx.k != null ? ctx.k : 1), noise = ctx.noise || 0;
  const fs = 0.0062 * k * disc(ctx.oAwr) * (1 + 1.6 * noise) * (ctx.audible ? 1 + 2.2 * noise : 1);
  const dj = 0.0095 * k * disc(ctx.dAwr) * (1 + (ctx.qbAwr - 70) * 0.012);         // a veteran QB's hard count draws them offside
  const ilf = 0.0012 * k, dog = ctx.cpuO ? 0.0004 * k * (1 + 2 * noise) * (ctx.late ? 1.6 : 1) : 0;
  let u = r();
  if ((u -= fs) < 0) return 'FS';
  if ((u -= dj) < 0) { const v = r(); return v < 0.55 ? 'OFS' : v < 0.85 ? 'NZI' : 'ENC'; }
  if ((u -= ilf) < 0) return 'ILF';
  if ((u -= dog) < 0) return 'DOG';
  return null;
}
// the hard count (your QB, before the snap): does a defensive lineman jump? c: { dAwr, oAwr (the two lines' awareness), uses (times
// already this game: they learn it), diff ('rookie'..'legend', the CPU's level), noise }. 'ENC' / 'NZI' = a free 5 yards, 'FS' = your
// own man flinched, null = nobody bit
function hardCount(c, r) {
  const lvl = { rookie: 1.6, pro: 1, allpro: 0.7, legend: 0.5 }[c.diff] || 1;
  const jump = clamp01(0.17 * lvl * disc(c.dAwr) * Math.pow(0.6, c.uses || 0)), flinch = clamp01(0.035 * disc(c.oAwr) * (1 + 1.5 * (c.noise || 0)));
  const u = r(); if (u < jump) return r() < 0.55 ? 'ENC' : 'NZI'; if (u < jump + flinch) return 'FS'; return null;
}

// ---------------- crowd noise: the home crowd when the visitors have the ball ----------------
// ctx: { awayBall, down, sd (home lead), q, clock, qlen, yl (offense yard line), dome, playoffs, fan (0..100) }
function noise(c) {
  if (!c.awayBall) return 0;
  let n = (c.dome ? 0.5 : 0.4) + ((c.fan != null ? c.fan : 60) - 60) / 250;
  n += c.down === 3 ? 0.22 : c.down === 4 ? 0.32 : c.down === 2 ? 0.06 : 0;
  const ad = Math.abs(c.sd || 0); n += ad <= 8 ? 0.12 : ad >= 21 ? -0.25 : 0;
  if (c.q >= 4) n += 0.1 + (c.clock < c.qlen * 0.3 && ad <= 8 ? 0.12 : 0);
  if (c.yl >= 80) n += 0.08; if (c.playoffs) n += 0.12;
  if ((c.sd || 0) <= -17) n -= 0.15;                                    // the home side is getting blown out: the stands empty
  return clamp01(n);
}

// ---------------- weather and kicks ----------------
// k: { along (m/s, + = at the kicker's back), cross (m/s, + = toward his left), temp (F), weather, alt (ft) }. Yards a kick gains or loses.
// Thin air carries: about 2.5 yards at a mile high (src/league/15_geo.js has each city's altitude).
function kickYds(k) { if (!k) return 0; const cold = clamp01((50 - (k.temp != null ? k.temp : 60)) / 40); return (k.along || 0) * 0.55 - cold * 4 - (k.weather === 'snow' ? 3 : k.weather === 'rain' ? 1 : 0) + Math.max(0, k.alt || 0) / 5280 * 2.5; }
function windTxt(mph, ang) {      // ang: wind direction relative to the offense (0 = at its back)
  if (!mph || mph < 3) return 'calm';
  const a = ((ang % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI, c = Math.cos(a);
  return c > 0.7 ? 'at their back' : c < -0.7 ? 'in their face' : c > 0.25 ? 'quartering behind' : c < -0.25 ? 'quartering in' : 'across the field';
}
return { PEN, CONSERVE, RATE, TRY, seen, enforce, fiveVs15, yardsTxt, ordT, ep, ep1, EP_TD, EP_SAFETY, chance, preSnap, hardCount, noise, disc, kickYds, windTxt,
  timing, qLike, warnQ, lateClock, tryMatters, otNew, otPoss, otScore, otTry, otFourth, KO, koTouchback, koShort };
})();
