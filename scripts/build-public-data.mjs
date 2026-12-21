#!/usr/bin/env node
// Pure derivation: data/tournament.json + data/players.json + data/engine-state.json
// -> data/public/*.json. Safe to run standalone (e.g. for local frontend dev)
// since it never talks to chess.com or mutates tournament state.
//
// Everything the frontend shows is computed here from the engine's own
// numbers (standings + tiebreaks come from tournament-organizer, not from
// re-deriving them), so the site can't disagree with how the bracket was seeded.

import { pathToFileURL } from 'node:url';
import { readJson, writePublicJson } from './lib/repoData.mjs';
import {
  loadEngineTournament,
  getSwissStandings,
  getLastSwissRound,
  getFinalRound,
  getRoundInfo,
  resolveFormat
} from './lib/tournamentEngine.mjs';
import { buildStats, winsFromMatches } from './lib/gameStats.mjs';

const round4 = (x) => Math.round((x ?? 0) * 10000) / 10000;

const isResolved = (m) =>
  !m.active && [m.player1, m.player2].some((p) => p.win + p.loss + p.draw > 0);

/** chess.com username to show, or null while it is unconfirmed (it could be someone else's account). */
const publicUsername = (player) => (player.getMeta().chesscomPending ? null : (player.getMeta().chesscomUsername ?? null));

function playerRef(engine, id, seeds) {
  if (!id) return null;
  const p = engine.getPlayer(id);
  return { id, name: p.getName(), chesscomUsername: publicUsername(p), seed: seeds.get(id) ?? null };
}

/** Series score of a pairing, from the point of view of its player1. */
function pairingScore(m) {
  return { p1: m.player1.win, p2: m.player2.win, draws: m.player1.draw };
}

function pairingWinner(m) {
  if (!isResolved(m)) return null;
  if (m.player1.win > m.player2.win) return 'p1';
  if (m.player2.win > m.player1.win) return 'p2';
  return null;
}

// The library activates a bracket match as soon as both feeders finish, but the
// round only opens when the organizer advances: until then it's 'waiting', not 'pending'.
//
// Each player carries their current record (wins-losses, every game played so far) and, for ordering the
// tables, the record they had when the round was paired (it doesn't move while the week's games are played).
function buildPairing(engine, m, seeds, currentRound) {
  const resolved = isResolved(m);
  const forfeit = m.meta?.forfeit ?? (m.meta?.source === 'override' ? m.meta.outcome : null);
  const before = seriesRecords(engine, m.round - 1);
  const now = seriesRecords(engine, Infinity);
  const withRecord = (id) => {
    const ref = playerRef(engine, id, seeds);
    if (!ref) return null;
    const r = now.get(id) ?? { win: 0, loss: 0 };
    const b = before.get(id) ?? { win: 0, loss: 0 };
    return { ...ref, record: { win: r.win, loss: r.loss }, recordAtPairing: { win: b.win, loss: b.loss } };
  };
  return {
    matchId: m.id,
    table: m.match,
    player1: withRecord(m.player1.id),
    player2: m.bye || m.meta?.assigned ? null : withRecord(m.player2.id),
    bye: Boolean(m.bye),
    // Late joiner's result decided by the organizers, without an opponent (addLatePlayer): 'win' | 'loss'.
    assigned: m.meta?.assigned ?? null,
    status: m.bye ? 'bye' : resolved ? 'complete' : m.active && m.round <= currentRound ? 'pending' : 'waiting',
    score: resolved && !m.bye && !m.meta?.assigned ? pairingScore(m) : null,
    winner: m.bye ? 'p1' : pairingWinner(m),
    games: m.meta?.games ?? null,
    // 'double' = nobody showed up; an override outcome means the organizer entered the result by hand.
    manual: forfeit ?? null,
    coinToss: Boolean(m.meta?.coinToss),
    // Re-paired by the organizers while the round was under way (reorganizePairings).
    reorganized: Boolean(m.meta?.reorganized)
  };
}

/** Per-player aggregate up to `maxRound` (default: the swiss rounds): series record (wins/losses), game record and byes. */
function seriesRecords(engine, maxRound = getLastSwissRound(engine)) {
  const records = new Map();
  const rec = (id) => {
    if (!records.has(id)) records.set(id, { win: 0, loss: 0, gameWin: 0, gameLoss: 0, gameDraw: 0, byes: 0 });
    return records.get(id);
  };
  for (const m of engine.getMatches()) {
    if (m.round > maxRound || m.active || !isResolved(m)) continue;
    if (m.bye) {
      rec(m.player1.id).win++;
      rec(m.player1.id).byes++;
      continue;
    }
    if (m.meta?.assigned) {
      rec(m.player1.id)[m.meta.assigned === 'win' ? 'win' : 'loss']++;
      continue;
    }
    for (const [me, other] of [[m.player1, m.player2], [m.player2, m.player1]]) {
      const r = rec(me.id);
      // A pairing always has one winner; a double forfeit has none, and counts as a loss for both.
      if (me.win > me.loss) r.win++;
      else r.loss++;
      r.gameWin += me.win;
      r.gameLoss += me.loss;
      r.gameDraw += me.draw;
    }
  }
  return records;
}

/** How far each qualified player got in the bracket: 'Campeón', 'Finalista', 'Semifinales', ... */
function bracketOutcomes(engine, finalRound, lastSwiss) {
  const outcomes = new Map();
  for (const m of engine.getMatches()) {
    if (m.round <= lastSwiss || !isResolved(m)) continue;
    const { label } = getRoundInfo(engine, m.round);
    const winnerId = pairingWinner(m) === 'p1' ? m.player1.id : m.player2.id;
    const loserId = winnerId === m.player1.id ? m.player2.id : m.player1.id;
    outcomes.set(loserId, m.round === finalRound ? 'Finalista' : `Eliminado en ${label.toLowerCase()}`);
    if (m.round === finalRound) outcomes.set(winnerId, 'Campeón');
  }
  return outcomes;
}

/**
 * Resistance counted over FINISHED games only. The library lists as opponents everyone met up to the current
 * round, including the opponent of a game still to be played, so mid-round two players with the same record
 * got different values (and the ranking moved with unplayed games). Same formula otherwise: the average match
 * win % of the opponents, then the average resistance of the opponents, each opponent counted ONCE even if met
 * twice (catch-up games of late joiners, a reorganized pairing), as the library does and as NORMAS.md defines
 * it. With no game pending it gives exactly the library's values (which is what the bracket is seeded from).
 */
function resistanceOf(engine, scores, maxRound) {
  const winPct = new Map(scores.map((s) => [s.player.getId(), s.tiebreaks.matchWinPct]));
  const opponents = new Map(scores.map((s) => [s.player.getId(), []]));
  for (const m of engine.getMatches()) {
    if (m.round > maxRound || m.bye || m.active || !isResolved(m) || !m.player1.id || !m.player2.id) continue;
    opponents.get(m.player1.id)?.push(m.player2.id);
    opponents.get(m.player2.id)?.push(m.player1.id);
  }
  for (const [id, opp] of opponents) opponents.set(id, [...new Set(opp)]);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const resistance = new Map([...opponents].map(([id, opp]) => [id, mean(opp.map((o) => winPct.get(o) ?? 0))]));
  const opponentsResistance = new Map([...opponents].map(([id, opp]) => [id, mean(opp.map((o) => resistance.get(o) ?? 0))]));
  return (id) => ({ resistance: resistance.get(id) ?? 0, opponentsResistance: opponentsResistance.get(id) ?? 0 });
}

function buildStandings({ tournament, engine, seeds, now }) {
  const cutoff = tournament.playoffCutoff?.value ?? null;
  const emptyResult = { updatedAt: now, phase: tournament.phase, round: tournament.currentRound, cutoff, rows: [] };
  if (!engine) return emptyResult;

  const records = seriesRecords(engine);
  const lastSwiss = getLastSwissRound(engine);
  const finalRound = engine.getStatus() === 'stage-one' ? null : getFinalRound(engine);
  const outcomes = finalRound ? bracketOutcomes(engine, finalRound, lastSwiss) : new Map();
  const bracketStarted = engine.getStatus() !== 'stage-one';

  // Who is (or provisionally would be) in the bracket: a dropped player never takes a place.
  const inBracket = new Set(
    engine.getMatches().filter((m) => m.round > lastSwiss).flatMap((m) => [m.player1.id, m.player2.id]).filter(Boolean)
  );
  const scores = getSwissStandings(engine);
  const resistance = resistanceOf(engine, scores, lastSwiss);
  // Points, then fewer losses (mid-round, a 1-1 who already played this week shouldn't rank above the 1-0s
  // still to play; once a round closes everybody has played the same games, so this changes nothing), then
  // resistance, then the opponents' resistance; the library's order breaks any remaining tie.
  const losses = (id) => records.get(id)?.loss ?? 0;
  const ordered = scores
    .map((s, order) => ({ s, order, ...resistance(s.player.getId()) }))
    .sort(
      (a, b) =>
        b.s.matchPoints - a.s.matchPoints ||
        losses(a.s.player.getId()) - losses(b.s.player.getId()) ||
        b.resistance - a.resistance ||
        b.opponentsResistance - a.opponentsResistance ||
        a.order - b.order
    );
  let placesTaken = 0;
  const rows = ordered.map(({ s, resistance: res, opponentsResistance: oppRes }, i) => {
    const id = s.player.getId();
    const r = records.get(id) ?? { win: 0, loss: 0, gameWin: 0, gameLoss: 0, gameDraw: 0, byes: 0 };
    const dropped = Boolean(s.player.getMeta().dropped);
    // Once the bracket exists this table is the swiss standings as they ended: a later drop doesn't change it.
    const droppedInSwiss = dropped && !(bracketStarted && s.player.getMeta().dropped.round > lastSwiss);
    const qualified = bracketStarted ? inBracket.has(id) : cutoff != null && !dropped && placesTaken++ < cutoff;
    return {
      rank: i + 1,
      playerId: id,
      name: s.player.getName(),
      chesscomUsername: publicUsername(s.player),
      points: s.matchPoints,
      record: { win: r.win, loss: r.loss },
      games: { win: r.gameWin, loss: r.gameLoss, draw: r.gameDraw },
      byes: r.byes,
      // Resistance: average match win % of the opponents, then of the opponents' opponents (0..1).
      resistance: round4(res),
      opponentsResistance: round4(oppRes),
      qualified,
      dropped: droppedInSwiss,
      // Once the bracket exists: frozen at the end of the swiss stage (how far each one got in the bracket is in
      // `final`). Before that, `qualified` is only provisional.
      outcome: droppedInSwiss ? 'Retirado' : bracketStarted ? (qualified ? 'Clasificado' : 'Eliminado en fase suiza') : null
    };
  });

  // Before any game is played everybody is level: alphabetical, all first, nobody "in the playoff zone" yet.
  const anyPlayed = engine.getMatches().some((m) => m.round <= lastSwiss && !m.bye && isResolved(m));
  if (!anyPlayed) {
    rows.sort((x, y) => x.name.localeCompare(y.name, 'es'));
    for (const row of rows) Object.assign(row, { rank: 1, qualified: false });
  }

  return {
    ...emptyResult,
    rows,
    final: bracketStarted ? buildFinalStandings(engine, seeds, outcomes, tournament.phase, { inBracket, swissRows: rows }) : null
  };
}

/**
 * Overall standings once the bracket exists: first the bracket players, by how far they got (the furthest round
 * reached, and in it still alive or the winner above the one who lost there), then points, resistance and the
 * opponents' resistance over the whole tournament (finished games only, as shown); then everybody else exactly as
 * the swiss stage ended (as in Play! Pokémon): their order and resistance are frozen, so bracket games they did not
 * play never move them.
 */
function buildFinalStandings(engine, seeds, outcomes, phase, { inBracket, swissRows }) {
  const records = seriesRecords(engine, Infinity);
  const all = engine.getStandings();
  const resistance = resistanceOf(engine, all, Infinity);
  const lastSwiss = getLastSwissRound(engine);
  // 2 × furthest bracket round reached, +1 unless they lost there (still to play, or won it).
  const reached = new Map();
  for (const m of engine.getMatches().filter((x) => x.round > lastSwiss)) {
    for (const [id, side] of [[m.player1.id, 'p1'], [m.player2.id, 'p2']]) {
      if (!id) continue;
      const lost = isResolved(m) && pairingWinner(m) !== side;
      reached.set(id, Math.max(reached.get(id) ?? 0, 2 * m.round + (lost ? 0 : 1)));
    }
  }
  const scores = all
    .filter((s) => inBracket.has(s.player.getId()))
    .map((s, order) => ({ s, order, id: s.player.getId() }))
    .sort(
      (a, b) =>
        (reached.get(b.id) ?? 0) - (reached.get(a.id) ?? 0) ||
        b.s.matchPoints - a.s.matchPoints ||
        resistance(b.id).resistance - resistance(a.id).resistance ||
        resistance(b.id).opponentsResistance - resistance(a.id).opponentsResistance ||
        a.order - b.order
    )
    .map((x) => x.s);
  const bracketRows = scores.map((s, i) => {
    const id = s.player.getId();
    const r = records.get(id) ?? { win: 0, loss: 0 };
    return {
      rank: i + 1,
      playerId: id,
      name: s.player.getName(),
      chesscomUsername: publicUsername(s.player),
      seed: seeds.get(id) ?? null,
      points: s.matchPoints,
      record: { win: r.win, loss: r.loss },
      resistance: round4(resistance(id).resistance),
      opponentsResistance: round4(resistance(id).opponentsResistance),
      outcome: s.player.getMeta().dropped ? 'Retirado' : (outcomes.get(id) ?? 'En juego')
    };
  });
  const swissOnly = swissRows
    .filter((r) => !inBracket.has(r.playerId))
    .map((r, i) => ({
      rank: bracketRows.length + i + 1,
      playerId: r.playerId,
      name: r.name,
      chesscomUsername: r.chesscomUsername,
      seed: seeds.get(r.playerId) ?? null,
      points: r.points,
      record: r.record,
      resistance: r.resistance,
      opponentsResistance: r.opponentsResistance,
      outcome: r.dropped ? 'Retirado' : 'Eliminado en fase suiza'
    }));
  const rows = [...bracketRows, ...swissOnly];
  return { provisional: phase !== 'complete', rows };
}

/**
 * Swiss rounds: tables ordered as in rk9, the pairs with most wins first (by the better player of the pair,
 * then the pair's total), the bye and the assigned results last, and renumbered 1..n in that order. Bracket rounds keep the bracket order.
 */
function orderTables(pairings, swiss) {
  if (!swiss) return pairings;
  const wins = (p) => p?.recordAtPairing?.win ?? 0;
  const key = (x) => (x.bye || x.assigned ? [-1, -1] : [Math.max(wins(x.player1), wins(x.player2)), wins(x.player1) + wins(x.player2)]);
  return [...pairings]
    .sort((a, b) => key(b)[0] - key(a)[0] || key(b)[1] - key(a)[1] || a.table - b.table)
    .map((p, i) => ({ ...p, table: i + 1 }));
}

function buildRounds({ tournament, engine, seeds, now }) {
  if (!engine) return { updatedAt: now, phase: tournament.phase, currentRound: tournament.currentRound, rounds: [] };
  const lastSwiss = getLastSwissRound(engine);

  const rounds = tournament.rounds.map((info) => {
    const matches = engine
      .getMatches()
      .filter((m) => m.round === info.number)
      .filter((m) => info.number <= lastSwiss || (m.player1.id && m.player2.id))
      .sort((a, b) => a.match - b.match);
    return {
      number: info.number,
      phase: info.phase,
      label: info.label ?? getRoundInfo(engine, info.number).label,
      bestOf: info.bestOf ?? getRoundInfo(engine, info.number).bestOf,
      startedAt: info.startedAt,
      endedAt: info.endedAt,
      current: info.number === tournament.currentRound && tournament.phase !== 'complete',
      pairings: orderTables(matches.map((m) => buildPairing(engine, m, seeds, tournament.currentRound)), info.number <= lastSwiss)
    };
  });

  return { updatedAt: now, phase: tournament.phase, currentRound: tournament.currentRound, rounds };
}

function buildBracket({ tournament, engine, seeds, now }) {
  const base = { updatedAt: now, phase: tournament.phase, size: null, champion: null, rounds: [] };
  if (!engine || (tournament.phase !== 'stage-two' && tournament.phase !== 'complete')) return base;

  const lastSwiss = getLastSwissRound(engine);
  const finalRound = getFinalRound(engine);
  const byRound = new Map();
  for (const m of engine.getMatches().filter((x) => x.round > lastSwiss)) {
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }

  const rounds = [...byRound.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([number, matches]) => {
      const info = getRoundInfo(engine, number);
      return {
        round: number - lastSwiss,
        number,
        label: info.label,
        bestOf: info.bestOf,
        // Calendar from tournament.json (bracketSchedule, by round label, as in NORMAS.md): { from, to } dates
        // ('YYYY-MM-DD') or { note } for rounds without a fixed date.
        schedule: tournament.bracketSchedule?.[info.label] ?? null,
        current: number === tournament.currentRound && tournament.phase !== 'complete',
        matches: matches
          .sort((a, b) => a.match - b.match)
          .map((m) => {
            const pairing = buildPairing(engine, m, seeds, tournament.currentRound);
            return { ...pairing, status: m.player1.id && m.player2.id ? pairing.status : 'waiting' };
          })
      };
    });

  const finalMatch = engine.getMatches().find((m) => m.round === finalRound);
  const winner = finalMatch && pairingWinner(finalMatch);
  const championId = winner === 'p1' ? finalMatch.player1.id : winner === 'p2' ? finalMatch.player2.id : null;

  return {
    ...base,
    size: (byRound.get(lastSwiss + 1) ?? []).length * 2,
    champion: championId ? playerRef(engine, championId, seeds) : null,
    rounds
  };
}

function buildStatsFile({ tournament, engine, seeds, now }) {
  const empty = buildStats([], { player: () => null, roundLabel: () => null });
  if (!engine) return { updatedAt: now, phase: tournament.phase, ...empty };
  const stats = buildStats(winsFromMatches(engine.getMatches()), {
    player: (id) => playerRef(engine, id, seeds),
    roundLabel: (n) => tournament.rounds.find((r) => r.number === n)?.label ?? getRoundInfo(engine, n).label
  });
  return { updatedAt: now, phase: tournament.phase, ...stats };
}

function buildPlayers(roster, now) {
  return {
    updatedAt: now,
    players: roster.players.map((p) => ({
      id: p.id,
      name: p.name,
      chesscomUsername: p.chesscomVerified === false ? null : p.chesscomUsername,
      status: p.status
    }))
  };
}

/** Format the tournament would get with the players registered right now (swiss rounds and playoff size depend on it). */
function expectedFormat(tournament, playerCount) {
  try {
    return resolveFormat(tournament, playerCount);
  } catch {
    return null; // too few players to form a bracket yet
  }
}

function buildMeta({ tournament, roster, bracket, now }) {
  const playerCount = roster.players.filter((p) => p.status === 'active').length;
  const label = tournament.rounds.find((r) => r.number === tournament.currentRound)?.label ?? null;
  return {
    name: tournament.name,
    phase: tournament.phase,
    currentRound: tournament.currentRound,
    currentRoundLabel: label,
    swissRounds: typeof tournament.swissRounds === 'number' ? tournament.swissRounds : null,
    playoffCutoff: typeof tournament.playoffCutoff?.value === 'number' ? tournament.playoffCutoff.value : null,
    series: tournament.series ?? null,
    playerCount,
    expectedFormat: tournament.phase === 'registration' ? expectedFormat(tournament, playerCount) : null,
    playerCap: tournament.playerCap,
    champion: bracket.champion,
    updatedAt: now
  };
}

/**
 * Derives every public JSON file from the tournament state.
 * @returns {Record<string, object>} file name -> content
 */
export function derivePublicData({ tournament, roster, engineState, now = new Date().toISOString() }) {
  const engine = engineState ? loadEngineTournament(engineState) : null;

  // Seed = position in the swiss standings (what the bracket was drawn from).
  const seeds = new Map();
  if (engine && engine.getStatus() !== 'setup') {
    getSwissStandings(engine).forEach((s, i) => seeds.set(s.player.getId(), i + 1));
  }

  const ctx = { tournament, engine, seeds, now };
  const bracket = buildBracket(ctx);
  return {
    'meta.json': buildMeta({ tournament, roster, bracket, now }),
    'standings.json': buildStandings(ctx),
    'rounds.json': buildRounds(ctx),
    'bracket.json': bracket,
    'stats.json': buildStatsFile(ctx),
    'players.json': buildPlayers(roster, now)
  };
}

// `updatedAt` should only move when the content does; otherwise the hourly
// sync would commit (and redeploy the site) every hour even with nothing new.
function withStableTimestamp(next, previous) {
  if (!previous) return next;
  const strip = ({ updatedAt, ...rest }) => JSON.stringify(rest);
  return strip(previous) === strip(next) ? { ...next, updatedAt: previous.updatedAt } : next;
}

export async function buildPublicData() {
  const tournament = await readJson('tournament.json');
  const roster = await readJson('players.json');
  const engineState = await readJson('engine-state.json');

  const files = derivePublicData({ tournament, roster, engineState });
  for (const [name, content] of Object.entries(files)) {
    let previous = null;
    try {
      previous = await readJson(`public/${name}`);
    } catch {
      // first build: nothing to compare against
    }
    await writePublicJson(name, withStableTimestamp(content, previous));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await buildPublicData();
}
