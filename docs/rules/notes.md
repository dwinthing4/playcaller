# Rules notes: sources and citations

Working notes for the rules audit (`docs/rules/audit.md`). The game shows no league names or marks; these notes only cite where the rules come from.

## Sources

- **2026 Official Playing Rules** (the current rulebook), linked from operations.nfl.com, "The Rules" → rulebook:
  `https://operations.nfl.com/the-rules/nfl-rulebook/` → PDF `https://static.www.nfl.com/image/upload/fl_attachment/league/tqivdkzt9mu6wdgsh1ku.pdf`
  (not committed; about 1 MB). The front page lists the 2026 changes: 6-1-3 (setup zone alignment), 6-1-5 (touchback spot on a kickoff from the 50), 6-1-6 (onside kick may be declared at any time), 19-2 (disqualification consults).
- **Rule changes pages**: `https://operations.nfl.com/the-rules/rules-changes/`
- **2025 kickoff numbers** (for calibrating returns and touchbacks, not rules):
  - NFL.com, "kickoff rule change leads to highest return rate since 2010"
  - PFF, "NFL kickoffs are evolving as returns surged in 2025" and "the data behind the kick return revolution"
  - NBC Sports PFT, "NFL had 74.5 percent of kickoffs returned in 2025 after only 32.8 percent in 2024"
  - Summary: about 3 in 4 kickoffs returned, touchbacks about 17-20%, average drive start after a return about the 29.

## Citation index (Rule-Section-Article, 2026 numbering)

| Topic | Rule | What it says (short) |
|---|---|---|
| Kickoff spot | 6-1-2 | Kickoff from the 35; safety kick from the 20. Landing zone: receiving 20 to the goal line. |
| Touchback on a free kick | 6-1-5 | 20 if it touched the ground or a player in the landing zone first; 35 if it reached the end zone in the air; 20 whenever the kick is from the 50 (2026). |
| Onside kick | 6-1-6 | May be declared at any time (2026); the referee tells the receiving team. |
| Free kick out of bounds / short | 6-2-4 | Receivers' ball 25 yards from the kick spot (30 on a safety kick), or where it came down if that is better. |
| Try | 11-3-1, 11-3-2 | Kick from the 15, run or pass from the 2. A touchdown by either team: 2. A safety on a try: 1 for the opponent. |
| No try at the end | 4-8-2-c (via 11-3-1) | No try after a touchdown on the last play when it cannot change the result. |
| Missed field goal | 11-4-2 | Receivers' ball at the spot of the kick, or the 20 if the kick was from inside their 20. |
| Safety, momentum | 11-5-1 (Exc. 2) | A ball dead behind his own goal line with the impetus his: safety; momentum from a catch near the goal line takes it back to the catch. |
| Safety kick | 11-5-2 | The team scored upon free-kicks from its 20. |
| Touchback | 3-37, 11-6-2 | Impetus by the opponent; ball dead behind his own goal line. Scrimmage kicks: the 20. |
| Starting the clock | 4-3-2-a, e | Out of bounds: clock on the referee's signal, except on the snap after the 2MW of the 1st half and inside the last 5:00 of the 2nd. After a foul: as if no foul, except on the snap in those windows and after a pre-snap offensive foul in the 4th quarter / regular-season OT. |
| Conserving time | 4-7-1 | After the 2MW: offensive acts that stop the clock (dead-ball fouls with time in, grounding, illegal pass, spike after a down ends...) cost 10 seconds; timeout in lieu; the defense may decline. Defensive acts: clock on the ready signal unless the offense wants the snap. |
| Last 40 seconds | 4-7-3 | A defensive foul that conserves time in the last 40 s ends the half unless the defense has a timeout. (Not modelled.) |
| Replay runoff | 4-7-4 | A reversal after the 2MW where the right call keeps the clock running: 10 seconds off; either team may use a timeout to stop it. |
| Untimed down | 4-8-2-a, h | Accepted defensive live-ball foul on the last down: the offense may take an untimed down. Double foul on the last down of a half: untimed down (not after dead-ball fouls, not 5-vs-15 with the major on the offense). |
| Intentional grounding | 8-2-1; 14-4-5 Exc. a | Loss of down and 10 from the previous spot, or loss of down at the spot of the pass if that is more than 10 back or more than half the distance; safety from the end zone. |
| Illegal contact | 8-4 | Beyond 5 yards, only while the QB is in the pocket with the ball. |
| Pass interference | 8-5; 14-4-5 Exc. b | Defense: spot foul, first down; in the end zone at the 1, or half the distance if the previous spot was inside the 2. Offense: 10 from the previous spot. Contact on a clearly uncatchable pass is not interference. |
| Fumbles | 8-7-3, 8-7-5, 8-7-6 | Forward fumble out of bounds: back to the spot of the fumble; out of the opponents' end zone: touchback; out of his own: safety. On 4th down, after the 2MW, or on a try: only the fumbler may advance; a teammate's recovery comes back to the fumble spot. |
| Running play / passing play | 3-24-2, 3-24-3 | A passing play ends at the catch; a running play begins there. |
| Three-and-one | 14-3-6; 14-4-2 | Fouls during a run: from the basic spot (end of the run), unless the offense fouled behind it (then the spot of the foul). |
| Passing-play fouls | 14-4-5 | From the previous spot. |
| Return-team fouls | 14-4-4-b | In his own end zone while advancing: safety. Ball downed in the end zone, foul in the field: from the spot of the foul or the touchback spot (20/35), whichever is worse for them. |
| Personal foul on a scoring play | 14-2-3 / 14-4-5 Exc. | A defensive personal foul on a touchdown: on the try or on the kickoff. |
| Half the distance | 14-2-1 | No penalty more than half the distance to the offender's goal. |
| 5 vs 15 | 14-5-1 Exc. 1 | A 15-yard foul against a plain 5-yard foul is not a double foul: the 15 is enforced from the previous spot. |
| Challenges | 15-1-1 | Two per game; each needs a timeout; a lost one costs a timeout; a third if at least one succeeds (f). |
| Booth reviews | 15-1-2 | After the 2MW, all of OT, scores, tries, turnovers, 4th-down spots ruled short, kicking-team possession. |
| Overtime | 16-1..16-5 | Toss; both teams get the ball; a safety by the kicking team on the first possession wins. Regular season: one 10:00 period (scaled to the quarter length, but never under 2:30 of game clock, or two quarters when quarters are shorter, so both teams usually get their possession), 2 timeouts, a tie if still tied, 4th-quarter timing. Playoffs: 15:00 periods, 3 timeouts a half, OT2 timed like the 1st half and OT4 like the 4th quarter, new toss after OT4. No coach's challenges. |
