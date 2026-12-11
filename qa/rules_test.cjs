// The rule book, headless: penalty enforcement edge cases (Rule 14 and the fouls' own rules), 5 vs 15, the scaled clock, overtime
// (Rule 16) and the kickoff spots (Rule 6). docs/rules/audit.md has the sections. The match and the fast sim both use these.
// run: node tools/build.mjs && node qa/rules_test.cjs
const { RULES } = require(require('path').join(__dirname, '..', 'dist', 'sim.cjs'));
let fails = 0, n = 0;
const eq = (a, b, msg) => { n++; const ok = typeof b === 'number' ? Math.abs(a - b) < 1e-6 : a === b; if (!ok) { fails++; console.log(`FAIL: ${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
const E = (yl, down, togo, f) => RULES.enforce({ yl, down, togo }, f);
const chk = (o, want, msg) => { for (const k in want) eq(o[k], want[k], `${msg} .${k}`); };

// ---- offense fouls
chk(E(30, 1, 10, { code: 'OH', spotYl: 25 }), { yl: 20, down: 1, togo: 20, first: false }, 'holding on a pass: 10 from the previous spot, repeat the down (14-4-5)');
chk(E(6, 2, 8, { code: 'OH', spotYl: 3 }), { yl: 3, down: 2, togo: 11, half: true }, 'holding at the 6: half the distance (14-2-1)');
chk(E(4, 1, 10, { code: 'OH', spotYl: -1 }), { safety: true }, 'holding in his own end zone: safety (11-5-1)');
chk(E(40, 1, 10, { code: 'OH', spotYl: 50, endYl: 60, run: true }), { yl: 40, down: 1, togo: 10 }, 'three-and-one: hold at the 50 on a run to the 60, 10 from the spot of the foul (14-3-6)');
chk(E(40, 1, 10, { code: 'OH', spotYl: 55, endYl: 52, run: true }), { yl: 42, down: 1, togo: 8 }, 'three-and-one: hold beyond the end of the run, from the end of the run');
chk(E(40, 2, 6, { code: 'OH', spotYl: 38, endYl: 45, run: true }), { yl: 30, down: 2, togo: 16 }, 'hold behind the line on a run: the previous spot');
chk(E(40, 1, 10, { code: 'OH', spotYl: 65, endYl: 75, run: true }), { yl: 55, down: 1, togo: 10, first: true }, 'three-and-one past the line to gain: still a first down (14-1-2)');
chk(E(40, 1, 10, { code: 'OH', spotYl: 65, endYl: 75, run: false }), { yl: 30, down: 1, togo: 20 }, 'the same hold during a pass (before the catch): the previous spot');
chk(E(40, 1, 10, { code: 'IG', spotYl: 32 }), { yl: 30, down: 2, togo: 20 }, 'intentional grounding 8 yards back: 10 and loss of down (8-2-1)');
chk(E(40, 1, 10, { code: 'IG', spotYl: 25 }), { yl: 25, down: 2, togo: 25, atSpot: true }, 'grounding 15 yards back: at the spot of the pass, loss of down');
chk(E(10, 3, 5, { code: 'IG', spotYl: 8 }), { yl: 5, down: 4, togo: 10, half: true }, 'grounding at the 8 from the 10: half the distance, loss of down');
chk(E(10, 2, 10, { code: 'IG', spotYl: 4 }), { yl: 4, down: 3, atSpot: true }, 'grounding from the 4 (more than half the distance back): at the spot');
chk(E(5, 1, 10, { code: 'IG', spotYl: -2 }), { safety: true }, 'grounding in the end zone: safety (8-2-1)');
chk(E(40, 4, 3, { code: 'IG', spotYl: 33 }), { downs: true }, 'grounding on 4th down: loss of down, turnover on downs');
chk(E(30, 3, 4, { code: 'FS' }), { yl: 25, down: 3, togo: 9 }, 'false start: 5, replay the down');
chk(E(1, 1, 10, { code: 'FS' }), { yl: 0.5, half: true }, 'false start at the 1: half the distance');
chk(E(40, 2, 10, { code: 'OPI', spotYl: 60 }), { yl: 30, down: 2, togo: 20 }, 'offensive pass interference: 10 from the previous spot (8-5)');
// ---- defense fouls
chk(E(40, 1, 10, { code: 'DPI', spotYl: 70 }), { yl: 70, down: 1, togo: 10, first: true }, 'pass interference: spot foul, first down (8-5)');
chk(E(40, 3, 10, { code: 'DPI', spotYl: 41 }), { yl: 41, first: true }, 'pass interference a yard past the line: first down at the spot');
chk(E(80, 2, 10, { code: 'DPI', spotYl: 104 }), { yl: 99, down: 1, togo: 1, first: true }, 'pass interference in the end zone: 1st and goal at the 1');
chk(E(99, 3, 1, { code: 'DPI', spotYl: 103 }), { yl: 99.5, first: true }, 'pass interference in the end zone from inside the 2: half the distance');
chk(E(40, 1, 10, { code: 'DH' }), { yl: 45, down: 1, togo: 10, first: true }, 'defensive holding: 5 and an automatic first down');
chk(E(96, 3, 4, { code: 'DH' }), { yl: 98, first: true, half: true }, 'defensive holding at the 4: half the distance');
chk(E(30, 2, 7, { code: 'OFS' }), { yl: 35, down: 2, togo: 2, first: false }, 'offside: 5, no first down unless it reaches the line');
chk(E(30, 3, 4, { code: 'OFS' }), { yl: 35, down: 1, first: true }, 'offside past the line to gain: first down');
chk(E(40, 2, 8, { code: 'RTP', endYl: 60 }), { yl: 75, down: 1, first: true }, 'roughing the passer on a completion: 15 from the end of the play (14-2-4)');
chk(E(40, 2, 8, { code: 'RTP' }), { yl: 55, first: true }, 'roughing the passer on an incompletion: 15 from the previous spot');
chk(E(90, 1, 10, { code: 'FM', endYl: 95 }), { yl: 97.5, half: true }, 'face mask at the 5: half the distance from the end of the run');
// ---- 5 vs 15 (14-5-1 Exc. 1)
eq(RULES.fiveVs15({ code: 'ILF' }, { code: 'FM' }).code, 'FM', '5 vs 15: illegal formation against a face mask, the 15 is enforced');
eq(RULES.fiveVs15({ code: 'FM' }, { code: 'OFS' }).code, 'FM', '5 vs 15 either order');
eq(RULES.fiveVs15({ code: 'ILF' }, { code: 'DH' }), null, 'a 5 against a 5 with a first down: offsetting');
eq(RULES.fiveVs15({ code: 'OH' }, { code: 'FM' }), null, '10 against 15: offsetting');
eq(RULES.yardsTxt(E(40, 1, 10, { code: 'IG', spotYl: 25 }), RULES.PEN.IG), 'at the spot of the pass', 'the call reads "at the spot of the pass"');

// ---- the clock, scaled (Rule 4)
const T2 = RULES.timing(120), T15 = RULES.timing(900);
chk(T2, { RUN: 4.2, WARN: 30, LATE5: 40, R10: 120 * 10 / 900, OT: 150 }, '2-minute quarters (OT never under 2:30, so both teams get their possession)');
chk(T15, { RUN: 22, WARN: 120, LATE5: 300, R10: 10, OT: 600 }, '15-minute quarters: the real numbers');
eq(RULES.timing(60).R10, 1, 'the runoff is at least a second');
eq(RULES.qLike(5, false), 4, 'regular-season overtime is clocked like the 4th quarter');
eq(RULES.qLike(6, true), 2, 'playoff OT2 ends like the first half (16-4)');
eq(RULES.qLike(8, true), 4, 'playoff OT4 ends like the 4th quarter');
eq(RULES.qLike(9, true), 1, 'after OT4 the cycle starts again');
eq(RULES.warnQ(2, false) && RULES.warnQ(4, false) && !RULES.warnQ(3, false) && RULES.warnQ(5, false) && !RULES.warnQ(5, true), true, 'two-minute warnings: Q2, Q4, regular OT, playoff OT2/OT4');
eq(RULES.lateClock(2, 25, T2, false), true, 'after the 2MW of the 1st half the clock waits for the snap (4-3-2)');
eq(RULES.lateClock(2, 31, T2, false), false, 'before the 2MW it does not');
eq(RULES.lateClock(4, 39, T2, false), true, 'inside the last five minutes (scaled) of the 2nd half');
eq(RULES.lateClock(3, 10, T2, false), false, 'never in the 1st or 3rd quarter');
eq(RULES.tryMatters(0) && RULES.tryMatters(-1) && RULES.tryMatters(-2), true, 'a try that can tie or win is played');
eq(RULES.tryMatters(1) || RULES.tryMatters(-3) || RULES.tryMatters(5), false, 'a try that cannot change the result is skipped (4-8-2-c)');

// ---- overtime (Rule 16): A receives, B kicks
const ot = (sa, sb) => ({ o: RULES.otNew('A', 'B'), sc: { A: sa || 0, B: sb || 0 } });
{ const { o, sc } = ot(); sc.A = 6; eq(RULES.otScore(o, 'A', 'td', sc), 'try', 'A opens OT with a touchdown: the try, and B still gets the ball');
  sc.A = 7; eq(RULES.otTry(o, 'A', sc), null, 'A kicks the point, the game goes on'); eq(RULES.otPoss(o, 'B', sc), null, 'B gets the ball');
  sc.B = 6; eq(RULES.otScore(o, 'B', 'td', sc), 'try', 'B answers with a touchdown, one behind: the try decides');
  sc.B = 7; eq(RULES.otTry(o, 'B', sc), null, 'B ties it on the try: the next score wins'); sc.A = 10; eq(RULES.otScore(o, 'A', 'fg', sc), 'over', 'sudden death after both possessions'); }
{ const { o, sc } = ot(); sc.A = 6; RULES.otScore(o, 'A', 'td', sc); sc.A = 8; RULES.otTry(o, 'A', sc); RULES.otPoss(o, 'B', sc); sc.B = 6;
  eq(RULES.otScore(o, 'B', 'td', sc), 'try', 'B two behind after its touchdown: it can go for two'); sc.B = 7; eq(RULES.otTry(o, 'B', sc), 'over', 'B kicks the point and loses by one'); }
{ const { o, sc } = ot(); sc.A = 3; eq(RULES.otScore(o, 'A', 'fg', sc), null, 'A kicks a field goal: B still gets the ball'); RULES.otPoss(o, 'B', sc); sc.B = 6;
  eq(RULES.otScore(o, 'B', 'td', sc), 'over', 'B wins with a touchdown (no try when it cannot change the result)'); }
{ const { o, sc } = ot(); sc.A = 3; RULES.otScore(o, 'A', 'fg', sc); RULES.otPoss(o, 'B', sc); sc.B = 3; eq(RULES.otScore(o, 'B', 'fg', sc), null, 'B matches the field goal: sudden death');
  eq(RULES.otPoss(o, 'A', sc), null, 'A gets the ball back, still tied'); sc.A = 5; eq(RULES.otScore(o, 'A', 'safety', sc), 'over', 'any score wins it now'); }
{ const { o, sc } = ot(); eq(RULES.otPoss(o, 'B', sc), null, 'A punts: B gets the ball'); eq(RULES.otPoss(o, 'A', sc), null, 'B punts back, still tied: sudden death'); eq(o.ph, 3, 'phase 3'); }
{ const { o, sc } = ot(); RULES.otPoss(o, 'B', sc); sc.B = 3; eq(RULES.otScore(o, 'B', 'fg', sc), 'over', 'A punted, B kicks a field goal: B wins'); }
{ const { o, sc } = ot(); sc.B = 2; eq(RULES.otScore(o, 'B', 'safety', sc), 'over', 'a safety by the kicking team on the first possession wins it'); }
{ const { o, sc } = ot(); sc.A = 3; RULES.otScore(o, 'A', 'fg', sc); RULES.otPoss(o, 'B', sc); eq(RULES.otPoss(o, 'A', sc), 'over', 'A ahead and B loses the ball: A wins'); }
{ const { o, sc } = ot(); sc.A = 7; RULES.otScore(o, 'A', 'td', sc); RULES.otPoss(o, 'B', sc);
  eq(RULES.otFourth(o, 'B', sc, 'punt'), 'go', 'B behind on 4th down: a punt loses, so it goes for it'); eq(RULES.otFourth(o, 'B', sc, 'fg'), 'go', 'a field goal down 7 does not help');
  sc.A = 3; eq(RULES.otFourth(o, 'B', sc, 'fg'), null, 'down 3, a field goal ties: kick it'); eq(RULES.otFourth(RULES.otNew('A', 'B'), 'A', sc, 'punt'), null, 'A on its first possession may punt'); }

// ---- kickoffs (Rule 6, 2026)
eq(RULES.koTouchback(35, null), 35, 'a kick out of the end zone in the air: touchback at the 35 (6-1-5)');
eq(RULES.koTouchback(35, 6), 20, 'a kick that landed in the landing zone first, then went into the end zone: the 20');
eq(RULES.koTouchback(50, null), 20, 'a kickoff from the 50: touchback at the 20 (2026)');
eq(RULES.koShort(35, false, null), 40, 'out of bounds: 25 yards from the kick spot, the 40 (6-2-4)');
eq(RULES.koShort(20, true, null), 50, 'a safety kick out of bounds: 30 yards, the 50');
eq(RULES.koShort(35, false, 46), 46, 'short of the landing zone: where it came down if that is better');
eq(RULES.koShort(35, false, 31), 40, 'short of the landing zone: or the 40');
eq(RULES.KO.from + RULES.KO.safety + RULES.KO.lz, 75, 'kick from the 35, safety kick from the 20, landing zone to the 20 (6-1-2)');

console.log(`${n} checks, ${fails} failed`); process.exit(fails ? 1 : 0);
