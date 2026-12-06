// The swiss bye from round 2 on: fewest wins among those without a previous bye, but only among players who can
// still reach half the swiss rounds won (the cut line); never a player who can no longer qualify.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTournament, advance } from '../lib/tournamentFlow.mjs';
import { getUnresolvedMatches, applyResult, pickBye } from '../lib/tournamentEngine.mjs';

const config = {
  name: 'Bye Cup',
  timeClass: 'rapid',
  timeControl: '600',
  rules: 'chess',
  requireRated: false,
  playerCap: { min: 4, max: 200 },
  swissRounds: 6,
  playoffCutoff: { method: 'rank', value: 4 },
  series: { swiss: 1, elimination: 3, semifinal: 3, final: 3 },
  phase: 'registration',
  currentRound: 0,
  rounds: []
};
// p0 always beats a higher number: p8 loses every game it plays.
const roster = { players: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, chesscomUsername: `u${i}`, status: 'active' })) };
const rank = (id) => Number(id.slice(1));

const wins = (engine, id) => engine.getPlayer(id).getMatches().filter((m) => m.bye || m.win > m.loss).length;
const hadBye = (engine, id, beforeRound) =>
  engine.getMatches().some((m) => m.bye && m.player1.id === id && m.round < beforeRound);

function playRound(engine, round) {
  for (const m of getUnresolvedMatches(engine, round)) {
    applyResult(engine, m.id, rank(m.player1.id) < rank(m.player2.id) ? 'player1_win' : 'player2_win');
  }
}

test('every swiss bye goes to a player who can still reach half the rounds won, with the fewest wins among them', () => {
  for (let run = 0; run < 30; run++) {
    let { engine, tournament } = startTournament({ tournament: config, roster, now: '2026-11-09T08:00:00.000Z' });
    for (let round = 1; round <= 6; round++) {
      if (round > 1) {
        const bye = engine.getMatches().find((m) => m.round === round && m.bye);
        assert.ok(bye, `ronda ${round}: hay bye`);
        const id = bye.player1.id;
        // Records before this round.
        const before = (pid) =>
          engine.getMatches().filter((m) => m.round < round && (m.player1.id === pid || m.player2.id === pid)).filter((m) =>
            m.bye ? m.player1.id === pid : (m.player1.id === pid ? m.player1.win : m.player2.win) > 0
          ).length;
        assert.equal(hadBye(engine, id, round), false, `ronda ${round}: ${id} no repite bye`);
        assert.ok(before(id) + (6 - round + 1) >= 3, `ronda ${round}: ${id} aún puede llegar a 3 victorias`);
        const eligible = roster.players
          .map((p) => p.id)
          .filter((pid) => !hadBye(engine, pid, round) && before(pid) + (6 - round + 1) >= 3);
        assert.equal(before(id), Math.min(...eligible.map(before)), `ronda ${round}: el de menos victorias entre los elegibles`);
        // Everyone else plays exactly once.
        const inRound = engine.getMatches().filter((m) => m.round === round);
        const seen = inRound.flatMap((m) => [m.player1.id, m.player2.id]).filter(Boolean);
        assert.equal(new Set(seen).size, 9);
        assert.equal(seen.length, 9);
      }
      playRound(engine, round);
      if (round < 6) ({ tournament } = advance({ engine, tournament, overrides: { overrides: [] }, now: `2026-11-${9 + 7 * round}T08:00:00.000Z` }));
    }
    // p8 lost every game it played, so from round 5 (0-4 at best, 2 left) it can never be given the bye.
    assert.ok(!engine.getMatches().some((m) => m.bye && m.player1.id === 'p8' && m.round >= 5));
  }
});

test('pickBye: null with an even number of players, or when nobody who can still qualify is left without a bye', () => {
  const even = startTournament({ tournament: config, roster: { players: roster.players.slice(0, 8) }, now: '2026-11-09T08:00:00.000Z' });
  assert.equal(pickBye(even.engine), null);

  const { engine } = startTournament({ tournament: config, roster, now: '2026-11-09T08:00:00.000Z' });
  playRound(engine, 1);
  // Before round 2 everyone can still reach 3 wins: the pick is someone without a bye and with 0 wins.
  const pick = pickBye(engine, () => 0);
  assert.equal(wins(engine, pick.getId()), 0);
  assert.equal(hadBye(engine, pick.getId(), 2), false);
});
