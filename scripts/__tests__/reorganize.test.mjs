// Re-pairing some games of a round already under way (reorganizePairings): the rest of the round is untouched,
// rematches are refused, and the games are marked for the site.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTournament, advance } from '../lib/tournamentFlow.mjs';
import { getUnresolvedMatches, applyResult, applyDoubleForfeit, reorganizePairings, saveEngineTournament, correctSwissResult, getSwissStandings } from '../lib/tournamentEngine.mjs';
import { derivePublicData } from '../build-public-data.mjs';

const config = {
  name: 'Reorg Cup',
  timeClass: 'rapid',
  timeControl: '600',
  rules: 'chess',
  requireRated: false,
  playerCap: { min: 4, max: 200 },
  swissRounds: 4,
  playoffCutoff: { method: 'rank', value: 4 },
  series: { swiss: 1, elimination: 3, semifinal: 3, final: 3 },
  phase: 'registration',
  currentRound: 0,
  rounds: []
};
const roster = { players: Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, chesscomUsername: `u${i}`, status: 'active' })) };

function roundTwo() {
  let { engine, tournament } = startTournament({ tournament: config, roster, now: '2026-11-09T08:00:00.000Z' });
  for (const m of getUnresolvedMatches(engine, 1)) applyResult(engine, m.id, 'player1_win');
  ({ tournament } = advance({ engine, tournament, overrides: { overrides: [] }, now: '2026-11-16T08:00:00.000Z' }));
  return { engine, tournament };
}

const opponents = (engine, id) => engine.getPlayer(id).getMatches().map((m) => m.opponent);

test('reorganizePairings swaps opponents between two pending games and leaves the rest alone', () => {
  const { engine, tournament } = roundTwo();
  const games = getUnresolvedMatches(engine, 2);
  // Two games whose players can swap (b-d and c-a never met in round 1); with 8 players one always exists.
  const met = (x, y) => opponents(engine, x).includes(y);
  let g1, g2, a, b, c, d;
  search: for (const x of games) {
    for (const y of games) {
      if (x === y) continue;
      for (const [p, q] of [[y.player1.id, y.player2.id], [y.player2.id, y.player1.id]]) {
        if (!met(x.player2.id, q) && !met(p, x.player1.id)) {
          [g1, g2, a, b, c, d] = [x, y, x.player1.id, x.player2.id, p, q];
          break search;
        }
      }
    }
  }
  const before = games.filter((m) => m !== g1 && m !== g2).map((m) => [m.id, m.player1.id, m.player2.id]);

  reorganizePairings(engine, 2, [[b, d], [c, a]]);

  const byId = (id) => engine.getMatches().find((m) => m.id === id);
  // Each new pair takes the table of its first player.
  assert.deepEqual([byId(g1.id).player1.id, byId(g1.id).player2.id], [b, d]);
  assert.deepEqual([byId(g2.id).player1.id, byId(g2.id).player2.id], [c, a]);
  assert.equal(byId(g1.id).meta.reorganized, true);
  for (const [id, p1, p2] of before) {
    assert.deepEqual([byId(id).player1.id, byId(id).player2.id], [p1, p2]);
    assert.ok(!byId(id).meta.reorganized);
  }
  // The players' own records follow, so later rounds avoid the new opponents, not the old ones.
  assert.ok(opponents(engine, b).includes(d) && !opponents(engine, b).includes(a));
  assert.ok(opponents(engine, a).includes(c) && !opponents(engine, a).includes(b));
  for (const id of [a, b, c, d]) assert.equal(engine.getPlayer(id).getMatches().length, 2);

  // A double loss on the reorganized absent pair, the rest played: the round closes and the site marks both games.
  applyDoubleForfeit(engine, byId(g2.id));
  for (const m of getUnresolvedMatches(engine, 2)) applyResult(engine, m.id, 'player1_win');
  const next = advance({ engine, tournament, overrides: { overrides: [] }, now: '2026-11-23T08:00:00.000Z' });
  const round3 = engine.getMatches().filter((m) => m.round === 3);
  for (const [x, y] of [[b, d], [c, a]]) {
    assert.ok(!round3.some((m) => [m.player1.id, m.player2.id].includes(x) && [m.player1.id, m.player2.id].includes(y)), 'sin repetir rival');
  }
  const pub = derivePublicData({ tournament: next.tournament, roster, engineState: JSON.parse(saveEngineTournament(engine)), now: '2026-11-23T08:00:00.000Z' });
  const r2 = pub['rounds.json'].rounds.find((r) => r.number === 2).pairings;
  assert.equal(r2.filter((p) => p.reorganized).length, 2);
});

test('reorganizePairings refuses rematches, players outside the games and incomplete swaps', () => {
  const { engine } = roundTwo();
  const [g1, g2] = getUnresolvedMatches(engine, 2);
  const [a, b, c, d] = [g1.player1.id, g1.player2.id, g2.player1.id, g2.player2.id];
  assert.throws(() => reorganizePairings(engine, 2, [[a, b], [c, d]]), /ya se han enfrentado/);
  reorganizePairings(engine, 2, [[a, b], [c, d]], { allowRematch: true });
  assert.throws(() => reorganizePairings(engine, 2, [[a, c]]), /todos los jugadores/);
  assert.throws(() => reorganizePairings(engine, 2, [[a, c], [b, b]]), /solo puede aparecer/);
  // Nothing changed.
  assert.deepEqual([g1.player1.id, g1.player2.id, g2.player1.id, g2.player2.id], [a, b, c, d]);
});

test('correctSwissResult turns a closed double forfeit into a win and keeps later pairings', () => {
  const { engine, tournament } = roundTwo();
  const [g1] = getUnresolvedMatches(engine, 2);
  applyDoubleForfeit(engine, g1);
  for (const m of getUnresolvedMatches(engine, 2)) applyResult(engine, m.id, 'player1_win');
  advance({ engine, tournament, overrides: { overrides: [] }, now: '2026-11-23T08:00:00.000Z' });
  const round3 = engine.getMatches().filter((m) => m.round === 3).map((m) => [m.player1.id, m.player2.id]);

  correctSwissResult(engine, g1.id, { p1Wins: 0, p2Wins: 1 }, { games: ['p2'], meta: { source: 'chesscom' } });
  const match = engine.getMatches().find((m) => m.id === g1.id);
  assert.equal(match.meta.forfeit, undefined);
  assert.deepEqual([match.player1.win, match.player2.win], [0, 1]);
  const won = engine.getPlayer(g1.player2.id).getMatches().find((m) => m.id === g1.id);
  assert.deepEqual([won.win, won.loss], [1, 0]);
  assert.deepEqual(engine.getMatches().filter((m) => m.round === 3).map((m) => [m.player1.id, m.player2.id]), round3);
  assert.throws(() => correctSwissResult(engine, g1.id, { p1Wins: 1, p2Wins: 1 }), /no admite empate/);
});

test('resistance on the site counts an opponent met twice only once, exactly as the library (which seeds the bracket)', () => {
  const { engine, tournament } = roundTwo();
  // Round 2: two games swap opponents so that one pair meets again (a rematch, allowed for a reorganized game).
  const games = getUnresolvedMatches(engine, 2);
  const metIn1 = (x, y) => engine.getMatches().some((m) => m.round === 1 && [m.player1.id, m.player2.id].includes(x) && [m.player1.id, m.player2.id].includes(y));
  let swap = null;
  for (const x of games) {
    for (const y of games) {
      if (x === y) continue;
      const again = [y.player1.id, y.player2.id].find((id) => metIn1(x.player1.id, id));
      if (!again) continue;
      const other = again === y.player1.id ? y.player2.id : y.player1.id;
      swap = [[x.player1.id, again], [other, x.player2.id]];
    }
  }
  assert.ok(swap, 'hay una pareja de la ronda 1 en dos mesas distintas de la ronda 2');
  reorganizePairings(engine, 2, swap, { allowRematch: true });
  for (const m of getUnresolvedMatches(engine, 2)) applyResult(engine, m.id, 'player1_win');
  // A third round, so the repeated opponent is not everyone's only opponent; compared once it is over, with no game
  // pending (as when the bracket is built): mid-round the library also counts opponents still to play.
  const next = advance({ engine, tournament, overrides: { overrides: [] }, now: '2026-11-23T08:00:00.000Z' });
  for (const m of getUnresolvedMatches(engine, 3)) applyResult(engine, m.id, 'player2_win');
  const rows = derivePublicData({ tournament: next.tournament, roster, engineState: JSON.parse(saveEngineTournament(engine)), now: '2026-11-23T08:00:00.000Z' })['standings.json'].rows;
  const lib = new Map(getSwissStandings(engine).map((s) => [s.player.getId(), s.tiebreaks]));
  for (const r of rows) {
    assert.ok(Math.abs(r.resistance - lib.get(r.playerId).oppMatchWinPct) < 1e-4, `${r.name}: resistencia`);
    assert.ok(Math.abs(r.opponentsResistance - lib.get(r.playerId).oppOppMatchWinPct) < 1e-4, `${r.name}: resistencia de los rivales`);
  }
});
