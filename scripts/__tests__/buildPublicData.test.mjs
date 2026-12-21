import { test } from 'node:test';
import assert from 'node:assert/strict';
import { derivePublicData } from '../build-public-data.mjs';
import { simulateTournament } from '../lib/simulation.mjs';
import { saveEngineTournament } from '../lib/tournamentEngine.mjs';

const config = {
  name: 'Public Cup',
  timeClass: 'rapid',
  rules: 'chess',
  requireRated: false,
  playerCap: { min: 8, max: 64 },
  swissRounds: 'auto',
  playoffCutoff: { method: 'rank', value: 'auto' },
  phase: 'registration',
  currentRound: 0,
  rounds: []
};

const NOW = '2026-11-01T10:00:00.000Z';

function derive(sim) {
  return derivePublicData({
    tournament: sim.tournament,
    roster: sim.roster,
    engineState: JSON.parse(saveEngineTournament(sim.engine)),
    now: NOW
  });
}

test('before the tournament starts everything is empty but well-formed', () => {
  const roster = { players: [{ id: 'p1', name: 'Ada', chesscomUsername: 'ada', status: 'active' }] };
  const files = derivePublicData({ tournament: { ...config, playerCap: config.playerCap }, roster, engineState: null, now: NOW });
  assert.deepEqual(Object.keys(files).sort(), ['bracket.json', 'meta.json', 'players.json', 'rounds.json', 'standings.json', 'stats.json']);
  assert.deepEqual(files['standings.json'].rows, []);
  assert.deepEqual(files['rounds.json'].rounds, []);
  assert.deepEqual(files['bracket.json'].rounds, []);
  assert.equal(files['meta.json'].playerCount, 1);
});

test('finished 20-player tournament: standings, rounds, bracket and champion are consistent', () => {
  const sim = simulateTournament({ config, playerCount: 20, seed: 6 });
  const files = derive(sim);
  const { rows, cutoff } = files['standings.json'];

  assert.equal(rows.length, 20);
  assert.equal(cutoff, 8);
  assert.deepEqual(rows.map((r) => r.rank), Array.from({ length: 20 }, (_, i) => i + 1));
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].points >= rows[i].points, 'ordenado por puntos');
  assert.equal(rows.filter((r) => r.qualified).length, 8);

  // Points come from match results (bye = 1), not from the engine's `value` seed field (always 0).
  assert.ok(rows[0].points > 0);
  for (const r of rows) {
    assert.ok(r.record.win + r.record.loss <= 5, 'como mucho una serie por ronda suiza');
    assert.equal(r.points, r.record.win, 'un punto por serie ganada (bye incluido), sin medios puntos');
    assert.equal(r.record.draw, undefined, 'no existen encuentros empatados');
  }

  const { champion } = files['bracket.json'];
  assert.ok(champion);
  assert.equal(files['meta.json'].champion.id, champion.id);
  // The swiss table stays as the swiss stage ended; how far each player got is in the final standings.
  assert.equal(rows.filter((r) => r.outcome === 'Clasificado').length, 8);
  assert.equal(rows.filter((r) => r.outcome === 'Eliminado en fase suiza').length, 12);
  const final = files['standings.json'].final.rows;
  assert.equal(final.find((r) => r.playerId === champion.id).outcome, 'Campeón');
  assert.equal(final.filter((r) => r.outcome === 'Finalista').length, 1);

  const labels = files['bracket.json'].rounds.map((r) => [r.label, r.bestOf, r.matches.length]);
  assert.deepEqual(labels, [['Cuartos de final', 3, 4], ['Semifinales', 5, 2], ['Final', 5, 1]]);
  assert.equal(files['bracket.json'].size, 8);
  assert.equal(files['rounds.json'].rounds.length, 8);
  assert.equal(files['rounds.json'].rounds.filter((r) => r.current).length, 0, 'ninguna ronda en curso al terminar');
});

test('every resolved pairing carries a series score consistent with its winner', () => {
  const sim = simulateTournament({ config, playerCount: 20, seed: 7 });
  const { rounds } = derive(sim)['rounds.json'];
  for (const round of rounds) {
    for (const p of round.pairings.filter((x) => !x.bye)) {
      assert.equal(p.status, 'complete');
      const { p1, p2 } = p.score;
      assert.equal(p.winner, p1 > p2 ? 'p1' : p2 > p1 ? 'p2' : null);
      assert.ok(Math.max(p1, p2) <= (round.bestOf === 3 ? 2 : 3));
    }
  }
});

test('odd roster: the bye shows up as a bye pairing and counts as a win', () => {
  const sim = simulateTournament({ config, playerCount: 21, seed: 3, noShowRate: 0 });
  const files = derive(sim);
  const byes = files['rounds.json'].rounds.flatMap((r) => r.pairings.filter((p) => p.bye));
  assert.equal(byes.length, 5, 'un bye por ronda suiza');
  const byeRow = files['standings.json'].rows.find((r) => r.byes > 0);
  assert.ok(byeRow.record.win >= byeRow.byes);
});

test('mid-swiss snapshot: current round is marked, unplayed pairings are pending', () => {
  const sim = simulateTournament({ config, playerCount: 40, seed: 2, noShowRate: 0, stopAt: { round: 4, resolvedShare: 0.6 } });
  const files = derive(sim);
  const rounds = files['rounds.json'].rounds;

  assert.equal(rounds.length, 4);
  assert.deepEqual(rounds.map((r) => r.current), [false, false, false, true]);
  const current = rounds[3];
  assert.equal(current.pairings.filter((p) => p.status === 'pending').length, 8);
  assert.equal(current.pairings.filter((p) => p.status === 'complete').length, 12);
  assert.equal(files['standings.json'].phase, 'stage-one');
  assert.equal(files['bracket.json'].rounds.length, 0);
  assert.equal(files['meta.json'].currentRoundLabel, 'Ronda 4');
});

test('mid-bracket snapshot: a semifinal the library already activated is "waiting", not "pending", until the round opens', () => {
  const sim = simulateTournament({ config, playerCount: 40, seed: 2, noShowRate: 0, stopAt: { round: 8, resolvedShare: 0.5 } });
  const bracket = derive(sim)['bracket.json'];

  const byLabel = Object.fromEntries(bracket.rounds.map((r) => [r.label, r]));
  assert.equal(byLabel['Cuartos de final'].current, true);
  assert.equal(byLabel['Cuartos de final'].matches.filter((m) => m.status === 'complete').length, 2);
  assert.equal(byLabel['Cuartos de final'].matches.filter((m) => m.status === 'pending').length, 2);
  assert.ok(byLabel['Semifinales'].matches.every((m) => m.status === 'waiting'));
  assert.ok(byLabel['Final'].matches.every((m) => m.status === 'waiting' && m.player1 === null));
  assert.equal(bracket.champion, null);
});

test('updatedAt is the timestamp passed in, so builds are deterministic', () => {
  const sim = simulateTournament({ config, playerCount: 20, seed: 6 });
  const files = derive(sim);
  for (const [name, content] of Object.entries(files)) assert.equal(content.updatedAt, NOW, name);
});

test('while registration is open, meta shows the format the current roster would get', () => {
  const players = (n) => ({ players: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, chesscomUsername: `u${i}`, status: 'active' })) });
  const meta = (n) => derivePublicData({ tournament: config, roster: players(n), engineState: null, now: NOW })['meta.json'];

  assert.deepEqual(meta(20).expectedFormat, { swissRounds: 5, playoffCutoff: 8 });
  assert.deepEqual(meta(60).expectedFormat, { swissRounds: 6, playoffCutoff: 16 });
  assert.equal(meta(1).expectedFormat, null, 'con 1 jugador no hay formato posible');
  assert.equal(meta(20).swissRounds, null, 'el "auto" del fichero de config no se filtra a la web');
});

test('every pairing has a winner, except a double forfeit which counts as a loss for both', () => {
  const sim = simulateTournament({ config, playerCount: 20, seed: 9, noShowRate: 0.3, doubleForfeitShare: 1 });
  const files = derive(sim);
  const pairings = files['rounds.json'].rounds.flatMap((r) => r.pairings.filter((p) => !p.bye));
  const doubles = pairings.filter((p) => p.manual === 'double');
  assert.ok(doubles.length > 0, 'la semilla debería generar dobles forfeits');
  for (const p of pairings) {
    if (p.manual === 'double') assert.equal(p.winner, null);
    else assert.ok(p.winner === 'p1' || p.winner === 'p2', 'todo encuentro tiene un ganador');
  }
  const lostByForfeit = new Map();
  for (const d of doubles) for (const id of [d.player1.id, d.player2.id]) lostByForfeit.set(id, (lostByForfeit.get(id) ?? 0) + 1);
  for (const [id, count] of lostByForfeit) {
    const row = files['standings.json'].rows.find((r) => r.playerId === id);
    assert.ok(row.record.loss >= count, 'el doble forfeit cuenta como derrota en el récord');
  }
});

test('overall standings: only once the bracket exists; champion first, then by elimination round, then the rest frozen as the swiss stage ended', () => {
  const swissOnly = derive(simulateTournament({ config, playerCount: 20, seed: 2, stopAt: { round: 3, resolvedShare: 0.5 } }));
  assert.equal(swissOnly['standings.json'].final, null);

  const files = derive(simulateTournament({ config, playerCount: 20, seed: 5, noShowRate: 0 }));
  const { final, cutoff } = files['standings.json'];
  assert.equal(final.provisional, false);
  assert.equal(final.rows.length, 20);
  assert.equal(final.rows[0].playerId, files['meta.json'].champion.id);
  assert.deepEqual(final.rows.slice(0, 2).map((r) => r.outcome), ['Campeón', 'Finalista']);
  assert.deepEqual(final.rows.slice(2, 4).map((r) => r.outcome), ['Eliminado en semifinales', 'Eliminado en semifinales']);
  assert.ok(final.rows.slice(cutoff).every((r) => r.outcome === 'Eliminado en fase suiza'));

  // Those who did not qualify stay exactly as the swiss stage ended: same order, points and resistance (bracket
  // games played by their former opponents don't move them).
  const rest = final.rows.slice(cutoff);
  const swissRest = files['standings.json'].rows.filter((r) => !r.qualified);
  assert.deepEqual(
    rest.map((r) => [r.playerId, r.points, r.resistance, r.opponentsResistance]),
    swissRest.map((r) => [r.playerId, r.points, r.resistance, r.opponentsResistance])
  );
  assert.deepEqual(rest.map((r) => r.rank), swissRest.map((_, i) => cutoff + i + 1));
  // Records include the bracket: the champion won every bracket round on top of the swiss ones.
  const swissRow = files['standings.json'].rows.find((r) => r.playerId === final.rows[0].playerId);
  assert.equal(final.rows[0].record.win, swissRow.record.win + Math.log2(cutoff));
  assert.ok(final.rows.every((r) => r.resistance >= 0 && r.resistance <= 1));
});

test('manual results (coin toss after a draw, no-show) never count for the stats: no game was played', async () => {
  const { startTournament, applyPendingOverrides } = await import('../lib/tournamentFlow.mjs');
  const { getUnresolvedMatches } = await import('../lib/tournamentEngine.mjs');
  const roster = {
    players: Array.from({ length: 8 }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, chesscomUsername: `j${i + 1}`, status: 'active' }))
  };
  const { engine, tournament } = startTournament({ tournament: { ...config, series: { swiss: 1 } }, roster, now: NOW });
  const [drawn, ...rest] = getUnresolvedMatches(engine, 1);
  // A drawn game seen by sync (only the sequence is stored), then decided by a coin toss.
  drawn.set({ meta: { games: ['draw'] } });
  const user = (id) => engine.getPlayer(id).getMeta().chesscomUsername;
  const overrides = {
    overrides: [drawn, ...rest].map((m) => ({ winner: user(m.player1.id), loser: user(m.player2.id), reason: 'sorteo / no jugó' }))
  };
  assert.equal(applyPendingOverrides({ engine, tournament, overrides }).applied, 4);

  const stats = derivePublicData({ tournament, roster, engineState: JSON.parse(saveEngineTournament(engine)), now: NOW })['stats.json'];
  assert.equal(stats.gamesAnalyzed, 0);
  assert.deepEqual(stats.fastestByMoves, []);
  assert.deepEqual(stats.mostCheckmates, []);
});

test('before any game: standings alphabetical, everybody first, nobody in the playoff zone; unconfirmed usernames hidden', async () => {
  const { startTournament } = await import('../lib/tournamentFlow.mjs');
  const roster = {
    players: ['Zoe', 'Ana', 'Marta', 'Bea'].map((name, i) => ({ id: `p${i}`, name, chesscomUsername: `u${i}`, status: 'active' }))
  };
  roster.players[1].chesscomVerified = false;
  const started = startTournament({ tournament: { ...config, playerCap: { min: 2, max: 64 } }, roster, now: NOW, allowUnverified: true });
  const files = derivePublicData({ tournament: started.tournament, roster, engineState: JSON.parse(saveEngineTournament(started.engine)), now: NOW });
  const { rows } = files['standings.json'];
  assert.deepEqual(rows.map((r) => r.name), ['Ana', 'Bea', 'Marta', 'Zoe']);
  assert.ok(rows.every((r) => r.rank === 1 && !r.qualified));
  assert.equal(rows.find((r) => r.name === 'Ana').chesscomUsername, null);
  assert.equal(files['players.json'].players.find((p) => p.name === 'Ana').chesscomUsername, null);
  const pairing = files['rounds.json'].rounds[0].pairings.find((p) => [p.player1.name, p.player2.name].includes('Ana'));
  assert.equal([pairing.player1, pairing.player2].find((p) => p.name === 'Ana').chesscomUsername, null);
});

test('mid-round: resistance only counts finished games, and at equal points fewer losses ranks first', async () => {
  const { startTournament, advance } = await import('../lib/tournamentFlow.mjs');
  const { getUnresolvedMatches, applyResult } = await import('../lib/tournamentEngine.mjs');
  const roster = { players: Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, chesscomUsername: `u${i}`, status: 'active' })) };
  const cfg = { ...config, swissRounds: 3, playoffCutoff: { method: 'rank', value: 4 }, series: { swiss: 1 } };
  let { engine, tournament } = startTournament({ tournament: cfg, roster, now: NOW });
  for (const m of getUnresolvedMatches(engine, 1)) applyResult(engine, m.id, 'player1_win');
  ({ tournament } = advance({ engine, tournament, overrides: { overrides: [] }, now: NOW }));
  // One round-2 game played (a winner beats a winner... or whatever the draw gave); the rest still pending.
  const [played] = getUnresolvedMatches(engine, 2);
  applyResult(engine, played.id, 'player1_win');

  const { rows } = derivePublicData({ tournament, roster, engineState: JSON.parse(saveEngineTournament(engine)), now: NOW })['standings.json'];
  const byId = new Map(rows.map((r) => [r.playerId, r]));
  const r2Pending = new Set(getUnresolvedMatches(engine, 2).flatMap((m) => [m.player1.id, m.player2.id]));
  for (const r of rows) {
    if (!r2Pending.has(r.playerId)) continue;
    // Still on one game: their only finished opponent ended round 1 with the opposite record.
    const expected = r.record.win === 1 ? 0 : 1;
    const opp = engine.getMatches().find((m) => m.round === 1 && [m.player1.id, m.player2.id].includes(r.playerId));
    const oppId = opp.player1.id === r.playerId ? opp.player2.id : opp.player1.id;
    if (!r2Pending.has(oppId)) continue; // that opponent already played round 2: their win % moved, as it should
    assert.equal(r.resistance, expected, `${r.name}: ${r.record.win}-${r.record.loss}`);
  }
  // Equal points: the 1-0 players (round 2 pending) rank above a 1-1 player who already played round 2.
  const oneOne = rows.find((r) => r.record.win === 1 && r.record.loss === 1);
  const oneZero = rows.filter((r) => r.record.win === 1 && r.record.loss === 0);
  if (oneOne) assert.ok(oneZero.every((r) => r.rank < oneOne.rank));
  assert.ok(byId.size === 8);
});

test('each paired player carries their current record, and tables are ordered by the record at pairing time', () => {
  const files = derive(simulateTournament({ config, playerCount: 20, seed: 5, noShowRate: 0 }));
  const [r1, r2] = files['rounds.json'].rounds;
  assert.ok(r1.pairings.every((p) => p.player1.recordAtPairing.win === 0 && p.player1.recordAtPairing.loss === 0));
  // The record shown is the current one, over the whole tournament: the same as in the overall standings.
  const current = new Map(files['standings.json'].final.rows.map((r) => [r.playerId, `${r.record.win}-${r.record.loss}`]));
  for (const p of r1.pairings) assert.equal(`${p.player1.record.win}-${p.player1.record.loss}`, current.get(p.player1.id));
  // Round 2 shows exactly the round-1 outcome of each player.
  const afterR1 = new Map();
  for (const p of r1.pairings) {
    afterR1.set(p.player1.id, p.winner === 'p1' ? '1-0' : '0-1');
    if (p.player2) afterR1.set(p.player2.id, p.winner === 'p2' ? '1-0' : '0-1');
  }
  for (const p of r2.pairings) {
    for (const side of [p.player1, p.player2].filter(Boolean)) assert.equal(`${side.recordAtPairing.win}-${side.recordAtPairing.loss}`, afterR1.get(side.id));
  }
  // Tables ordered by wins (best player of the pair), numbered 1..n, bye last.
  const best = (p) => (p.bye ? -1 : Math.max(p.player1.recordAtPairing.win, p.player2.recordAtPairing.win));
  r2.pairings.forEach((p, i) => assert.equal(p.table, i + 1));
  for (let i = 1; i < r2.pairings.length; i++) assert.ok(best(r2.pairings[i - 1]) >= best(r2.pairings[i]));
});
