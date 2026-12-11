# Rules audit (2026 rulebook)

Each area: what the rulebook says (Rule-Section-Article, 2026 numbering; sources and short quotes in `notes.md`), what the game did before this audit, and what changed or why it stays. "Match" is `src/match/10_match.js`, "replay" is `src/match/20_replay.js`, "fast sim" is `src/league/22_fastsim.js` (CPU-vs-CPU games), "RULES" is `src/core/40_rules.js`.

Tests: `qa/rules_test.cjs` (headless, 140 checks of RULES: enforcement edge cases, 5 vs 15, the scaled clock, overtime, kickoff spots) and `qa/rules_match_test.mjs` (browser, the match functions: untimed down, runoffs, the clock after flags, the try after a personal foul, overtime).

## The clock, scaled (Rule 4)

Quarters are 1 to 5 minutes, not 15. Every time rule is scaled from the quarter length in `RULES.timing(qlen)`:

| Value | Real rule | In the game | Why |
|---|---|---|---|
| RUN (time between snaps when the clock runs) | 40 s play clock, ~30 s used | 3.5% of a quarter, 3-22 s | unchanged from before |
| WARN (two-minute warning, 4-4-h) | 2:00 of 15:00 | a quarter of the quarter, at most 2:00 | 13% would warn at 0:16 of a 2-minute quarter (about two snaps); a quarter of it keeps an end-of-half drive |
| LATE5 ("last five minutes of the 2nd half", 4-3-2) | 5:00 of 15:00 | a third of the quarter | proportional |
| R10 (10-second runoff, 4-7-1) | 10 s | 10/900 of a quarter, at least 1 s | proportional |
| OT (regular-season overtime period, 16-3) | 10:00 | two thirds of a quarter | proportional; playoff periods are a full quarter (16-4) |

## Downs and the line to gain (Rule 5)

Four downs to gain 10; the line to gain is never past the goal line. **Correct before; unchanged.** One gap fixed in enforcement: a foul that moved the ball to or past the line to gain without an automatic first down did not give a first down (see Penalties).

## Scoring and the try (Rule 11)

- **11-3-1**: kick tries from the 15 (a 33-yard kick), two-point tries from the 2. Correct before.
- **11-3-2-b**: a touchdown by either team on a try scores 2. Before: a defensive return on a two-point try scored nothing. Now: an interception returned, or a fumble recovered in the end zone by the defense, scores 2 for the defense.
- **11-3-2-c**: what would be a safety on a try is 1 point for the opponent. Before: nothing. Now: 1 point.
- **4-8-2-c**: no try after a touchdown on the last play of the game when it cannot change the result. Before: the try was always played. Now: skipped when the scoring team is already ahead with the six points, or still more than 2 behind (`RULES.tryMatters`). Match and fast sim.
- **Two-point decisions**: the CPU's chart (`cpuGoFor2`) was used in played games, but simulated games in the match (`G.sim`) always kicked. Now both use the chart, like the fast sim.
- **11-4-2** missed field goal: receivers' ball at the spot of the kick, or the 20. Correct before (`max(20, 100 - (yl - 7))`).
- **11-5-1** safety; **Exc. 2** momentum (no distance in the rule: it is the official's judgment; here a catch inside the 5 for an interception, inside the 2 for a kick). Before: an interception downed in the end zone was always a touchback. Now: caught 5+ yards out and run back in, a safety; caught inside the 5 and carried in by momentum, the ball comes out to the catch; caught in the end zone, a touchback. Kick returns downed in the end zone: a safety if the returner fielded it 2+ yards out, momentum inside that, otherwise a touchback.
- **11-5-2** the safety kick from the 20. Correct before.

## Kickoffs (Rule 6, 2026 dynamic kickoff)

- **6-1-2**: kickoff from the 35, safety kick from the 20; landing zone is the receiving 20 to the goal line. Before: the game kicked from the 35 but had no landing zone.
- **6-1-5** touchbacks: the 35 if the kick reaches the end zone in the air, the 20 if it touched the landing zone first, the 20 on any kickoff from the 50 (2026 change). Before: every kickoff touchback came out to the 25 (an old rule) in the fast sim and in instant games. Now `RULES.koTouchback`.
- **6-2-4**: out of bounds, or down short of the landing zone: the receivers' ball 25 yards from the kick (30 on a safety kick), or where it came down if that is better. Before: out of bounds always gave the 40, even on a safety kick (should be the 50); short kicks did not exist. Now `RULES.koShort`, a "Kickoff short of the landing zone" flag (KLZ), squibs land inside the landing zone, and safety kicks (which must carry 60 yards) come down short now and then.
- **6-1-6** onside kick: may be declared at any time (2026), and the receiving team is told. Before: the CPU sometimes tried a surprise onside kick, and early in a game even a planned one was a surprise (52% recovery in the engine). Now every onside kick is declared, the hands team is always ready, and the odds are the measured 'expected' ones (about 10%: `qa/onside_test.cjs`).
- **Return rates**: with the touchback at the 35, about 3 in 4 kickoffs were returned in 2025, the average start about the 29. Instant and simulated kickoffs now use a 17% touchback base (more for a big leg, at most 40%) and returns that average near the 29 (before: 15-88% touchbacks, about half for an average leg, to the 25, and returns near the 23).
- **14-4-4-b** return-team fouls: a foul in his own end zone while trying to bring it out is a safety; a ball downed in the end zone with the foul in the field is enforced from the spot of the foul or the touchback spot (20 or 35), whichever is worse for them. Before: the touchback spot was always the 25 and the end-zone safety did not exist.
- **Not modelled**: kicking-team offside / setup-zone alignment fouls, illegal touching of an onside kick before the restraining line, fair catches on kickoffs (not allowed on a dynamic kickoff anyway, the receivers must return or down it).

## Punts (Rule 9, 11-6)

Fair catch, downed, out of the end zone (touchback at the 20), returns and return fouls: **correct before; unchanged**. Not modelled: muffs, first touching, blocked kicks, fair-catch kicks.

## The clock (Rule 4)

- **Two-minute warning (4-4-h)**: in the 2nd and 4th quarters. Before: regular-season overtime had none, and every OT period skipped it. Now `RULES.warnQ`: Q2, Q4, regular-season OT (16-3-e: 4th-quarter timing), and playoff OT2 and OT4 (16-4-h).
- **Out of bounds (4-3-2-a)**: the clock starts on the referee's signal, except on the snap after the 2MW of the 1st half and inside the last 5:00 of the 2nd half. Correct before (the last third of the 4th quarter). Now the same rule lives in `RULES.lateClock`, which also covers the overtime periods (and the end of a run after a flag, below).
- **After a foul (4-3-2-e)**: the clock starts as if there had been no foul, except on the snap in those late windows, and after a pre-snap foul by the offense in the 4th quarter or regular-season OT. Before: the clock started on the ready signal except inside the 2MW. Now as the rule (match `noPlay`, fast sim `flagClock`).
- **10-second runoff (4-7-1 Item 1)**: after the 2MW, an offensive foul that stops a running clock before the snap (false start, delay of game) or intentional grounding costs 10 seconds, then the clock starts on the ready signal. The offense may take a timeout instead; the defense may decline it. Before: any accepted offensive foul in the last minute (not after the 2MW) ran off 0.26 x RUN, with no options. Now: the right fouls, the right window, `R10`; the offense spends a timeout when it is behind (or when the runoff would end the half), the defense declines when it is behind.
- **Defensive time-saving fouls (4-7-1 Item 2)**: a defensive dead-ball foul with the clock running after the 2MW: the clock starts on the ready signal unless the offense wants the snap. Before: the clock stopped. Now: the offense takes the snap when it is behind or tied (or any time in the 1st half).
- **Replay runoff (4-7-4)**: a reversal after the 2MW where the right call keeps the clock running costs 10 seconds; a team may spend a timeout instead. Before: none. Now in `runoff10` (replay): the team that is behind spends a timeout if it has one.
- **Untimed down (4-8-2)**: time runs out on a down with an accepted defensive live-ball foul: the offense may take an untimed down (here: unless it leads in the 4th quarter); a double foul on the last down of a half: an untimed down; a pre-snap foul before the untimed down: it is still played; an offensive foul: no extension. Before: the period always ended. Now `G.untimed` in the match and `S.untimed` in the fast sim.
- **4-7-3** (a defensive time-saving foul in the last 40 seconds ends the half unless the defense has a timeout): not modelled; the scaled window would be under a second in a 1-minute quarter.
- **Timeouts (4-5)**: three a half. Correct before. Spike (8-2-1 Exc.): legal, loses a down, stops the clock. Kneel: the clock runs. Correct before; the kneel now uses the same two-minute warning rule as everything else. Play clock and delay of game: correct before.

## Penalties (Rule 14 and each foul's rule)

- **Previous spot for passing plays (14-4-5)**; **three-and-one for running plays (14-3-6, 14-4-2)**: a running play includes the run after a catch (3-24-2). Before: every offensive foul was enforced from the previous spot. Now holding during a run (or after the catch) beyond the line is enforced from the spot of the foul or the end of the run, whichever is farther back; behind the line, or during the pass, the previous spot.
- **First down on enforcement (14-1-2 Item 4)**: an offensive foul enforced from beyond the line to gain (three-and-one) can leave the ball past it: first down. Before: never.
- **Half the distance (14-2-1)**: correct before.
- **Intentional grounding (8-2-1; 14-4-5 Exc. a)**: loss of down and 10 from the previous spot, or loss of down at the spot of the pass when that is more than 10 back or more than half the distance; a safety from the end zone. Before: from way back it was enforced at the spot **and** another 10 (a double penalty), and "more than half the distance" was missing.
- **Defensive pass interference (8-5; 14-4-5 Exc. b)**: spot foul, first down; in the end zone 1st and goal at the 1, or half the distance if the previous spot was inside the 2. Before: always the 1, even from the 1.
- **Uncatchable pass (8-5)**: contact on a clearly uncatchable pass is not interference. Before: still flagged (less often). Now no DPI/OPI; a grab of a receiver is defensive holding.
- **Illegal contact (8-4)**: only while the QB is in the pocket with the ball. Before: flagged after he left the pocket too. Now not.
- **Personal fouls (14-2-4, 14-4-5)**: enforced from the end of the play when the offense keeps the ball. Before: from the end of the play even on a sack (behind the previous spot). Now from the previous spot or the dead-ball spot, whichever is better.
- **A personal foul on a touchdown (14-2-3)**: enforced on the try. Before: declined (the touchdown stood, the foul vanished). Now the try moves half the distance (a kick from the 7½, a two-point try from the 1) and the coach's sheet says so.
- **5 vs 15 (14-5-1 Exc. 1)**: a 15-yard foul against a plain 5-yard foul is not offsetting; the 15 is enforced from the previous spot. Before: offsetting. Now `RULES.fiveVs15` in `judge`.
- **Offsetting fouls (14-5-1)**: replay the down. Correct before.
- **Accept or decline**: the offended team takes the better of the two by expected points; you choose when it matters. Unchanged.
- **A personal foul with a turnover on downs**: now also from the dead-ball spot when the run ended past the previous spot (14-2-4).
- **Fouls on tries**: not flagged in the game (no change). Fouls by the receiving team on a 4th-down change of possession are treated as live-ball fouls.

## Fumbles (8-7)

- **8-7-3**: a forward fumble out of bounds comes back to the spot of the fumble; out of the opponents' end zone: their touchback; out of his own end zone: a safety. Before: the ball was spotted where it went out (a fumble forward out of bounds gained yards). Now as the rule, using a small engine hook (the spot of the fumble).
- **8-7-5, 8-7-6**: on 4th down, after the two-minute warning, or on a try, only the fumbler may advance his own fumble; a teammate's recovery comes back to the spot of the fumble. Before: not modelled. Now in `processResult`.
- **Recovered by the offense in the opponents' end zone**: a touchdown; in his own: a safety. Before: spotted at the 99 / the 1.
- **Lost fumbles, recoveries for touchdowns**: correct before.

## Catch and out of bounds (8-1, 3-20)

Two feet in, the sideline catch rulings and their review: correct before (the replay module rules on them). Unchanged.

## Touchbacks and safeties (11-5, 11-6)

Impetus decides it. Scrimmage kicks: the 20. Interceptions in the end zone: the 20. Free kicks: 20/35 (above). Holding or grounding in his own end zone: a safety (correct before). Return-team fouls in the end zone: above.

## Overtime (Rule 16)

- **Before**: sudden death (the first score won), a full quarter long, two timeouts even in the playoffs, no two-minute warning, a single period in the regular season; the fast sim the same.
- **Now** (`RULES.otNew / otPoss / otScore / otTry / otFourth`, used by the match and the fast sim):
  - a coin toss; the winner receives;
  - both teams get the ball (16-3-a, 16-4-a); a safety by the kicking team on the first possession wins it; after both possessions the leader wins; tied after both, or no score on the first, the next score wins (16-3-b, c);
  - a touchdown on the second possession that wins it ends the game (no try); one that ties it or leaves it a point or two behind: the try decides (16-5 with 4-8-2-c);
  - an onside kick recovered by the kicking team counts as the receivers' chance (16-5-c);
  - **regular season**: one period of 10:00 (two thirds of a quarter), two timeouts each, 4th-quarter timing, a tie if still tied (16-3-d, e);
  - **playoffs**: 15:00 periods until somebody wins, three timeouts a "half", OT2 timed like the 1st half and OT4 like the 4th quarter, a kickoff to start OT3 with the other team receiving, a new toss after OT4 (16-4);
  - no coach's challenges; the booth reviews everything (16-5-d; it already did);
  - on 4th down in OT the CPU does not punt or kick a field goal that hands the game away when it is behind on its first possession (`otFourth`).

## Coin toss and halftime (4-2)

A toss at the start (the receiving team is chosen at random, as if the winner chose); the other team receives the 2nd-half kickoff; three timeouts each half. Correct before. Not modelled: deferring, choosing a goal.

## Replay (Rule 15)

- **15-1-1**: two challenges, each needs a timeout, a lost one costs a timeout. Correct before. **(f)**: a third challenge if **at least one** succeeds. Before: only after winning both. Now after one.
- **15-1-2**: the booth reviews after the 2MW, in overtime, scores, tries, turnovers, **a 4th-down spot ruled short of the line to gain**, and kicking-team possession. Before: the 4th-down spot was not a booth review (it needed a challenge). Now it is. Tries and kick possession are still not reviewed (the replay module does not judge those plays).
- **4-7-4** runoff after a reversal: above.

## What is not modelled

Blocked kicks; fair-catch kicks; muffed punts and first touching; kickoff setup-zone fouls and onside illegal touching; a safety by the defense on a try (very rare: modelled as 1 point only when the engine reports a safety); illegal forward passes and the backward-pass rules; 4-7-3 (last 40 seconds); fouls on tries; disqualifications; deferring the opening toss. Grounding "outside the pocket" (8-2-1 Exc.) is approximated by the engine (it only flags a throwaway from inside the tackle box under pressure).

## Smallest hooks outside the rules files

- `src/engine/20_play.js`: `fumble()` records `this.fumZ` (the spot of the fumble), and `endPlay` passes `res.fumbleZ` and `res.fumbleOOB`. No physics change.
- `tools/build.mjs`: `dist/sim.cjs` exports `RULES` for the headless test.
