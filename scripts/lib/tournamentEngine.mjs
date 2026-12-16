// Wraps the `tournament-organizer` npm package (swiss + single-elimination engine).
// Every call into the library goes through this file so a future swap to a
// different pairing engine only touches this one module.
//
// Behaviour of tournament-organizer 4.1.1 that this module relies on (verified
// by reading its source and by dev/spike-tournament-organizer.mjs):
//   - `Manager` is the package's default export.
//   - `nextRound()` only works in stage one. When the last swiss round is
//     closed it moves the top `advance.value` players (by standings) into a
//     single-elimination bracket, creating ALL bracket matches up front. Their
//     `round` numbers continue after the swiss ones (swissRounds + 1 ...).
//   - In stage two there is no `nextRound()`: `enterResult()` fills the next
//     bracket match by itself. `tournament.round` stays at the first bracket
//     round, and the status never becomes 'complete' unless `endTournament()`
//     is called. Round-by-round control in stage two is therefore ours (see
//     tournamentFlow.mjs).
//   - `scoring.bestOf` is a single, mutable, tournament-wide setting that
//     `enterResult()` validates against (max wins = round(bestOf / 2)). To play
//     Bo3 early and Bo5 in the semis/final we set it per match before entering
//     each result.

import Manager from 'tournament-organizer';
import { DEFAULT_SERIES, bestOfFor, bracketRoundLabel, winsNeeded, walkoverScore } from './series.mjs';

// "Resistance", as in Play! Pokémon: break points ties with the average match
// win percentage of ALL your opponents (their final record counts, so losing to
// the 6-0 player hurts less than losing to the 1-5 one), then with the average
// resistance of your opponents. Unlike Pokémon, the library applies no 25 %
// floor and counts byes in an opponent's win percentage.
export const DEFAULT_TIEBREAKS = ['opponent match win percentage', 'opponent opponent match win percentage'];

const MIN_PLAYOFF_SIZE = 4; // we always want semifinals and a final
const MAX_PLAYOFF_SIZE = 32;

/** Swiss rounds needed to (mostly) separate `playerCount` players: ceil(log2(n)). */
export function autoSwissRounds(playerCount) {
  return Math.max(1, Math.ceil(Math.log2(playerCount)));
}

/** Largest power of two <= n/2, clamped to [4, 32] and never above the player count. */
export function autoPlayoffCutoff(playerCount) {
  let size = MIN_PLAYOFF_SIZE;
  while (size * 2 <= playerCount / 2 && size * 2 <= MAX_PLAYOFF_SIZE) size *= 2;
  return Math.min(size, playerCount);
}

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

/**
 * Resolves the "auto" values of data/tournament.json for a concrete number of
 * players. Explicit numbers in the config win over the automatic ones.
 */
export function resolveFormat(config, playerCount) {
  const swissRounds =
    typeof config.swissRounds === 'number' ? config.swissRounds : autoSwissRounds(playerCount);
  const cutoffValue = config.playoffCutoff?.value;
  const playoffCutoff = typeof cutoffValue === 'number' ? cutoffValue : autoPlayoffCutoff(playerCount);

  if (!isPowerOfTwo(playoffCutoff)) {
    throw new Error(`El corte de playoffs debe ser potencia de 2 (recibido: ${playoffCutoff}).`);
  }
  if (playoffCutoff > playerCount) {
    throw new Error(`El corte de playoffs (${playoffCutoff}) supera el número de jugadores (${playerCount}).`);
  }
  return { swissRounds, playoffCutoff };
}

/** Builds the settings object tournament-organizer expects from our data/tournament.json config. */
function buildSettings(config, format, series) {
  return {
    seating: false,
    sorting: 'none',
    scoring: {
      bestOf: series.swiss,
      win: 1,
      draw: 0.5,
      loss: 0,
      bye: 1,
      tiebreaks: config.tiebreaks ?? DEFAULT_TIEBREAKS
    },
    stageOne: {
      format: 'swiss',
      rounds: format.swissRounds,
      initialRound: 1,
      maxPlayers: 0
    },
    stageTwo: {
      format: 'single-elimination',
      consolation: false,
      advance: {
        value: format.playoffCutoff,
        method: 'rank'
      }
    },
    meta: { series }
  };
}

/** Creates a brand-new tournament and registers all active players. `players` is the data/players.json array. */
export function createEngineTournament(config, players) {
  const active = players.filter((p) => p.status === 'active');
  const format = resolveFormat(config, active.length);
  const series = { ...DEFAULT_SERIES, ...config.series };

  const manager = new Manager();
  const tournament = manager.createTournament(config.name, buildSettings(config, format, series), config.name);
  for (const player of active) {
    const created = tournament.createPlayer(player.name, player.id);
    // chesscomPending: the username is not confirmed yet (shown nowhere, never synced) until it is corrected.
    created.meta = { ...created.meta, chesscomUsername: player.chesscomUsername, chesscomPending: player.chesscomVerified === false };
  }
  return tournament;
}

/** Rehydrates a Tournament instance from a previously-saved data/engine-state.json. */
export function loadEngineTournament(json) {
  const manager = new Manager();
  return manager.loadTournament(json);
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeysDeep(value[key])])
    );
  }
  return value;
}

/** Serializes a Tournament to a stable, git-diff-friendly JSON string (keys sorted at every depth). */
export function saveEngineTournament(tournament) {
  return `${JSON.stringify(sortKeysDeep(tournament.getValues()), null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Round / series structure
// ---------------------------------------------------------------------------

export function getSeries(tournament) {
  return tournament.getValues().meta.series ?? DEFAULT_SERIES;
}

/** Last swiss round number (bracket rounds are numbered after it). */
export function getLastSwissRound(tournament) {
  const { rounds, initialRound } = tournament.getStageOne();
  return rounds + initialRound - 1;
}

/** Round number of the final. Only meaningful once the bracket exists (all its matches are created up front). */
export function getFinalRound(tournament) {
  return Math.max(...tournament.getMatches().map((m) => m.round));
}

/** Phase ('stage-one' | 'stage-two'), label and series length of a given round number. */
export function getRoundInfo(tournament, round) {
  const series = getSeries(tournament);
  if (round <= getLastSwissRound(tournament)) {
    return { phase: 'stage-one', label: `Ronda ${round}`, bestOf: series.swiss, roundsFromFinal: null };
  }
  const roundsFromFinal = getFinalRound(tournament) - round;
  return {
    phase: 'stage-two',
    label: bracketRoundLabel(roundsFromFinal),
    bestOf: bestOfFor({ phase: 'stage-two', roundsFromFinal }, series),
    roundsFromFinal
  };
}

/** Matches still needing a result. Pass `round` to restrict to one round (stage two can have several active at once). */
export function getUnresolvedMatches(tournament, round) {
  const active = tournament.getActiveMatches();
  return round == null ? active : active.filter((m) => m.round === round);
}

// ---------------------------------------------------------------------------
// Recording results
// ---------------------------------------------------------------------------

/**
 * Records the outcome of a pairing as a series score (`p1Wins`/`p2Wins`/`draws`
 * are GAME counts, from the point of view of the pairing's player1). Sets the
 * tournament-wide bestOf to this match's series length first, because the
 * library validates the score against it. `games` (optional) is stored in the
 * match meta so the UI can show the game-by-game sequence.
 */
export function applySeriesResult(tournament, matchId, { p1Wins, p2Wins, draws = 0 }, { games, meta } = {}) {
  const match = tournament.getMatch(matchId);
  const { bestOf } = getRoundInfo(tournament, match.round);
  const need = winsNeeded(bestOf);
  // Drawn games never count and are replayed, so every pairing has exactly one winner with `need` wins.
  if (Math.max(p1Wins, p2Wins) !== need || p1Wins === p2Wins) {
    throw new Error(`Una serie al mejor de ${bestOf} se gana con ${need} victorias y no admite empate (recibido ${p1Wins}-${p2Wins}).`);
  }
  tournament.set({ scoring: { bestOf } });
  tournament.enterResult(matchId, p1Wins, p2Wins, draws);
  const extra = { ...meta, ...(games ? { games } : {}) };
  if (Object.keys(extra).length > 0) match.set({ meta: extra });
}

const OUTCOME_TO_WINNER = {
  a_win: 'p1',
  b_win: 'p2',
  player1_win: 'p1',
  player2_win: 'p2'
};

/**
 * Applies a resolved result without game detail. `outcome` is either a
 * resultMatcher outcome ('a_win'|'b_win', where 'a' is the match's player1) or
 * an overrides.json outcome ('player1_win'|'player2_win'), recorded as a
 * straight series win (e.g. 2-0 in a Bo3). There is no draw outcome: a drawn
 * game is replayed.
 */
export function applyResult(tournament, matchId, outcome, opts) {
  if (outcome === 'draw') {
    throw new Error('Un encuentro no puede acabar en tablas: las tablas se repiten hasta que alguien gane la serie.');
  }
  const winner = OUTCOME_TO_WINNER[outcome];
  if (!winner) throw new Error(`Unknown match outcome: ${outcome}`);
  const match = tournament.getMatch(matchId);
  const { bestOf } = getRoundInfo(tournament, match.round);
  applySeriesResult(tournament, matchId, walkoverScore(winner, bestOf), opts);
}

/**
 * Applies a double forfeit to a swiss pairing: both players are recorded with a
 * lost series (0 points each). tournament-organizer's own `assignLoss()` can't
 * do this for both players of the same match (it throws "No player found with
 * ID null" on the second call), so the loss is written directly.
 */
export function applyDoubleForfeit(tournament, match, opts = {}) {
  const { bestOf, phase } = getRoundInfo(tournament, match.round);
  if (phase !== 'stage-one') {
    throw new Error('El doble forfeit solo existe en la fase suiza; en eliminatorias alguien tiene que avanzar.');
  }
  const lost = { win: 0, loss: winsNeeded(bestOf), draw: 0 };
  match.set({ active: false, player1: lost, player2: lost, meta: { forfeit: 'double', ...opts.meta } });
  tournament.getPlayer(match.player1.id).updateMatch(match.id, lost);
  tournament.getPlayer(match.player2.id).updateMatch(match.id, lost);
}

/**
 * Replaces the result of a swiss pairing of a round already closed (e.g. a game played before the deadline that
 * chess.com had not published yet when the round was closed). Written directly, as applyDoubleForfeit does, since
 * the library only records results of active matches; the manual-result marks of the old result are dropped.
 * Later rounds keep their pairings; points and resistance follow from the new record.
 */
export function correctSwissResult(tournament, matchId, { p1Wins, p2Wins }, { games, meta } = {}) {
  const match = tournament.getMatch(matchId);
  const { bestOf, phase } = getRoundInfo(tournament, match.round);
  if (phase !== 'stage-one' || match.bye) throw new Error('Solo se pueden corregir partidas de la fase suiza.');
  const need = winsNeeded(bestOf);
  if (Math.max(p1Wins, p2Wins) !== need || p1Wins === p2Wins) {
    throw new Error(`Una serie al mejor de ${bestOf} se gana con ${need} victorias y no admite empate (recibido ${p1Wins}-${p2Wins}).`);
  }
  const p1 = { win: p1Wins, loss: p2Wins, draw: 0 };
  const p2 = { win: p2Wins, loss: p1Wins, draw: 0 };
  for (const key of ['forfeit', 'source', 'outcome', 'reason', 'coinToss', 'games', 'chesscomGames']) delete match.meta[key];
  match.set({ active: false, player1: p1, player2: p2, meta: { ...meta, ...(games ? { games } : {}), corrected: true } });
  tournament.getPlayer(match.player1.id).updateMatch(match.id, p1);
  tournament.getPlayer(match.player2.id).updateMatch(match.id, p2);
}

/**
 * Two players who join once the swiss stage has started catch up by playing each other once for every round
 * already opened (`rounds`, e.g. [1, 2]): the matches are added to those rounds, so their records and points
 * count as if they had played them, and from the next round they are paired normally (never against each other
 * again). `meta.lateEntry.windowStart` makes sync-results look for those games from that moment on, even if the
 * rounds are already closed; the library won't open the next round until they are resolved.
 * No longer exposed as an action (no more players will join); kept so the tests can build the catch-up matches
 * that the real data already holds (Lara Visuña and Miguel Mateo, rounds 1 and 2).
 *
 * @param players [{ id, name, chesscomUsername }, { ... }]
 */
export function addLatePair(tournament, players, rounds, windowStart) {
  if (tournament.getStatus() !== 'stage-one') throw new Error('Solo se pueden incorporar jugadores durante la fase suiza.');
  if (players.length !== 2) throw new Error('Se incorporan de dos en dos: juegan entre ellos las rondas ya empezadas.');
  for (const p of players) {
    const created = tournament.createPlayer(p.name, p.id);
    created.set({ meta: { chesscomUsername: p.chesscomUsername, chesscomPending: false } });
  }
  // The library doesn't export Match: take the class from an existing match.
  const MatchClass = tournament.getMatches()[0].constructor;
  const [a, b] = players.map((p) => p.id);
  for (const round of rounds) {
    const table = Math.max(0, ...tournament.getMatches().filter((m) => m.round === round).map((m) => m.match)) + 1;
    const match = new MatchClass(crypto.randomUUID(), round, table);
    match.set({ active: true, player1: { id: a }, player2: { id: b }, meta: { lateEntry: { windowStart } } });
    tournament.set({ matches: [match] });
    tournament.getPlayer(a).addMatch({ id: match.id, opponent: b });
    tournament.getPlayer(b).addMatch({ id: match.id, opponent: a });
  }
}

/**
 * A single player who joins once the swiss stage has started, with a record decided by the organizers instead of
 * catch-up games: `results` gives a win or a loss for each round already opened (e.g. { 1: 'win', 2: 'loss' }).
 * Each one is a finished match without an opponent (`meta.assigned`), like the library's own assignLoss: it counts
 * in points and record but in nobody's tiebreaks, and it is not a bye, so the player can still get one later.
 * From the next round on they are paired normally.
 * No longer exposed as an action (no more players will join); kept so the tests can build the assigned matches
 * that the real data already holds (Jorge Carlos Manzanares, rounds 1 and 2).
 *
 * @param player { id, name, chesscomUsername, chesscomPending }
 */
export function addLatePlayer(tournament, player, results) {
  if (tournament.getStatus() !== 'stage-one') throw new Error('Solo se pueden incorporar jugadores durante la fase suiza.');
  const entries = Object.entries(results).map(([round, result]) => [Number(round), result]);
  if (entries.some(([round, result]) => !(round >= 1 && round <= tournament.getRoundNumber()) || !['win', 'loss'].includes(result))) {
    throw new Error(`Resultados asignados no válidos: ${JSON.stringify(results)} (rondas 1-${tournament.getRoundNumber()}, "win" o "loss").`);
  }
  const created = tournament.createPlayer(player.name, player.id);
  created.set({ meta: { chesscomUsername: player.chesscomUsername, chesscomPending: Boolean(player.chesscomPending) } });
  const MatchClass = tournament.getMatches()[0].constructor;
  for (const [round, result] of entries) {
    const need = winsNeeded(getRoundInfo(tournament, round).bestOf);
    const score = result === 'win' ? { win: need, loss: 0 } : { win: 0, loss: need };
    const match = new MatchClass(crypto.randomUUID(), round, 0);
    match.set({ active: false, player1: { id: player.id, ...score }, meta: { assigned: result } });
    tournament.set({ matches: [match] });
    created.addMatch({ id: match.id, opponent: null, ...score });
  }
}

/**
 * Unresolved matches that belong to the current round's business: those of `round` plus the catch-up matches of
 * late joiners (addLatePair), which live in earlier rounds. Sorted by round, so the earliest is resolved first.
 */
export function getPendingMatches(tournament, round) {
  return tournament
    .getActiveMatches()
    .filter((m) => m.round === round || (m.round < round && m.meta?.lateEntry))
    .sort((x, y) => x.round - y.round || x.match - y.match);
}

/** Sets a player's (corrected, confirmed) chess.com username: shown on the site and synced from now on. */
export function setPlayerUsername(tournament, id, username) {
  const player = tournament.getPlayer(id);
  player.set({ meta: { ...player.getMeta(), chesscomUsername: username, chesscomPending: false } });
}

/**
 * Changes how many players go through to the bracket. Only during the swiss stage (the bracket is built when
 * the last swiss round closes); it must be a power of two and fit the players still in the tournament.
 */
export function setPlayoffCutoff(tournament, value) {
  if (tournament.getStatus() !== 'stage-one') {
    throw new Error('El corte solo se puede cambiar durante la fase suiza: el cuadro ya está hecho.');
  }
  const active = tournament.getPlayers().filter((p) => p.isActive()).length;
  if (!isPowerOfTwo(value)) throw new Error(`El corte de playoffs debe ser potencia de 2 (recibido: ${value}).`);
  if (value > active) throw new Error(`El corte (${value}) supera el número de jugadores en el torneo (${active}).`);
  tournament.set({ stageTwo: { advance: { ...tournament.getStageTwo().advance, value } } });
}

/**
 * Changes the series length (best of N) of the elimination rounds: `changes` is a subset of
 * { elimination, semifinal, final }. Only during the swiss stage, before any bracket match exists; the swiss
 * length can't change, it would rewrite rounds already played. Returns the resulting series.
 */
export function setEliminationSeries(tournament, changes) {
  if (tournament.getStatus() !== 'stage-one') {
    throw new Error('El formato de las eliminatorias solo se puede cambiar durante la fase suiza: el cuadro ya está hecho.');
  }
  for (const [key, value] of Object.entries(changes)) {
    if (!['elimination', 'semifinal', 'final'].includes(key)) {
      throw new Error(`Solo se puede cambiar elimination, semifinal o final (recibido: ${key}).`);
    }
    if (!Number.isInteger(value) || value < 1 || value % 2 === 0) {
      throw new Error(`${key}: el número de partidas debe ser impar (1, 3, 5...); recibido: ${value}.`);
    }
  }
  const series = { ...getSeries(tournament), ...changes };
  tournament.set({ meta: { series } });
  return series;
}

/**
 * Replaces the library's pairings of a round that has not been played yet (used for round 1, which the
 * library draws at random, to pair by level instead). `pairs` are [idA, idB]; `bye` is the id of the player
 * resting, if the number of players is odd. Both the matches and the players' match records are rewritten,
 * since the library avoids rematches by reading the latter.
 */
export function setRoundPairings(tournament, round, { pairs, bye = null }) {
  const matches = tournament.getMatches().filter((m) => m.round === round);
  const games = matches.filter((m) => !m.bye);
  const byes = matches.filter((m) => m.bye);
  if (games.some((m) => !m.active)) throw new Error(`La ronda ${round} ya tiene resultados: no se puede reemparejar.`);
  if (games.length !== pairs.length || byes.length !== (bye ? 1 : 0)) {
    throw new Error(`La ronda ${round} tiene ${games.length} partidas y ${byes.length} bye(s); se recibieron ${pairs.length} y ${bye ? 1 : 0}.`);
  }
  const ids = [...pairs.flat(), ...(bye ? [bye] : [])];
  const roundPlayers = matches.flatMap((m) => [m.player1.id, m.player2.id]).filter(Boolean);
  if (new Set(ids).size !== ids.length || ids.length !== roundPlayers.length || ids.some((id) => !roundPlayers.includes(id))) {
    throw new Error('Los emparejamientos deben incluir una sola vez a cada jugador de la ronda.');
  }

  for (const m of matches) for (const id of [m.player1.id, m.player2.id].filter(Boolean)) tournament.getPlayer(id).removeMatch(m.id);
  games.forEach((match, i) => {
    const [a, b] = pairs[i];
    match.set({ player1: { id: a }, player2: { id: b } });
    tournament.getPlayer(a).addMatch({ id: match.id, opponent: b });
    tournament.getPlayer(b).addMatch({ id: match.id, opponent: a });
  });
  if (bye) {
    const match = byes[0];
    match.set({ player1: { id: bye } });
    tournament.getPlayer(bye).addMatch({ id: match.id, opponent: null, bye: true, win: match.player1.win });
  }
}

/**
 * Re-pairs some games of a round already under way (e.g. two players whose opponents are away agree to play each
 * other): `pairs` are [idA, idB] made of exactly the players of some unresolved games of `round`. Each new pair
 * takes the table of its first player; the rest of the round is untouched. Refuses rematches unless `allowRematch`
 * (for a pair that will not play and just takes a double loss), and marks the games `meta.reorganized` so the site
 * can say so.
 */
export function reorganizePairings(tournament, round, pairs, { allowRematch = false } = {}) {
  const ids = pairs.flat();
  if (new Set(ids).size !== ids.length) throw new Error('Cada jugador solo puede aparecer en una de las nuevas partidas.');
  const pending = tournament.getMatches().filter((m) => m.round === round && m.active && !m.bye && m.player2.id);
  const matchOf = (id) => {
    const match = pending.find((m) => m.player1.id === id || m.player2.id === id);
    if (!match) throw new Error(`${tournament.getPlayer(id)?.getName() ?? id} no tiene ninguna partida pendiente en la ronda ${round}.`);
    return match;
  };
  const matches = [...new Set(ids.map(matchOf))];
  const inMatches = matches.flatMap((m) => [m.player1.id, m.player2.id]);
  if (matches.length !== pairs.length || inMatches.some((id) => !ids.includes(id))) {
    throw new Error('Las nuevas partidas deben incluir a todos los jugadores de las partidas que se reorganizan, y solo a ellos.');
  }
  const targets = pairs.map(([a]) => matchOf(a));
  if (new Set(targets).size !== targets.length) throw new Error('Dos nuevas partidas no pueden empezar por jugadores de la misma mesa.');
  for (const [a, b] of allowRematch ? [] : pairs) {
    if (tournament.getPlayer(a).getMatches().some((m) => m.opponent === b)) {
      throw new Error(`${tournament.getPlayer(a).getName()} y ${tournament.getPlayer(b).getName()} ya se han enfrentado.`);
    }
  }

  for (const m of matches) for (const id of [m.player1.id, m.player2.id]) tournament.getPlayer(id).removeMatch(m.id);
  pairs.forEach(([a, b], i) => {
    const match = targets[i];
    match.set({ player1: { id: a }, player2: { id: b }, meta: { reorganized: true } });
    tournament.getPlayer(a).addMatch({ id: match.id, opponent: b });
    tournament.getPlayer(b).addMatch({ id: match.id, opponent: a });
  });
}

/**
 * A player leaves the tournament. Any match of theirs still unresolved counts as a loss (the opponent wins it
 * as a walkover, also in the bracket); afterwards the library stops pairing them (`removePlayer`), so an odd
 * number of players left means a bye every swiss round, which the library gives as usual (worst record without
 * a previous bye). Their past results stay. `meta.dropped` records the round, for the standings.
 */
export function dropPlayer(tournament, id, { meta } = {}) {
  const player = tournament.getPlayer(id);
  if (player.getMeta().dropped) throw new Error(`${player.getName()} ya se había retirado.`);
  const round = tournament.getRoundNumber();
  if (!player.isActive() && tournament.getStatus() !== 'stage-one') {
    throw new Error(`${player.getName()} ya está fuera del torneo (eliminado o no clasificado).`);
  }
  for (const match of tournament.getActiveMatches()) {
    if (match.bye || (match.player1.id !== id && match.player2.id !== id)) continue;
    const outcome = match.player1.id === id ? 'player2_win' : 'player1_win';
    applyResult(tournament, match.id, outcome, { meta: { source: 'override', outcome, forfeit: 'drop', ...meta } });
  }
  if (tournament.getPlayer(id).isActive()) tournament.removePlayer(id);
  player.set({ meta: { ...player.getMeta(), dropped: { round } } });
}

/** Wins so far, as the library's swiss pairing counts them: a finished match won, or a bye. */
function swissWins(player) {
  return player.getMatches().filter((m) => m.bye || m.win > m.loss).length;
}

/**
 * The player who should get the bye of the swiss round about to be paired, or null to leave it to the library.
 * Same rule as the library (fewest wins among those without a previous bye, at random within that group), but only
 * among players who can still qualify: with the cut at about half the field the cut line falls at half the swiss
 * rounds won, so whoever can no longer reach that many wins is left out. If nobody qualifies for it, null.
 */
export function pickBye(tournament, random = Math.random) {
  const active = tournament.getActivePlayers();
  if (active.length % 2 === 0) return null;
  const lastSwiss = getLastSwissRound(tournament);
  const toPlay = lastSwiss - tournament.getRoundNumber();
  const needed = Math.ceil(lastSwiss / 2);
  const candidates = active.filter((p) => !p.getMatches().some((m) => m.bye) && swissWins(p) + toPlay >= needed);
  if (candidates.length === 0) return null;
  const fewest = Math.min(...candidates.map(swissWins));
  const group = candidates.filter((p) => swissWins(p) === fewest);
  return group[Math.floor(random() * group.length)];
}

/**
 * Pairs the next swiss round. With an odd number of players the bye is chosen by pickBye: that player sits out the
 * library's pairing (marked inactive for the call) and gets a bye match built as the library builds its own.
 */
function nextSwissRound(tournament) {
  const byePlayer = pickBye(tournament);
  if (!byePlayer) {
    tournament.nextRound();
    return;
  }
  byePlayer.set({ active: false });
  try {
    tournament.nextRound();
  } finally {
    byePlayer.set({ active: true });
  }
  const round = tournament.getRoundNumber();
  const MatchClass = tournament.getMatches()[0].constructor;
  const table = Math.max(0, ...tournament.getMatches().filter((m) => m.round === round).map((m) => m.match)) + 1;
  const win = winsNeeded(getRoundInfo(tournament, round).bestOf);
  const match = new MatchClass(crypto.randomUUID(), round, table);
  match.set({ active: false, bye: true, player1: { id: byePlayer.getId(), win } });
  tournament.set({ matches: [match] });
  byePlayer.addMatch({ id: match.id, opponent: null, bye: true, win });
}

/**
 * The library cuts the top `advance.value` places of the standings, dropped players included, so a dropped
 * player would take a bracket place and leave it one short. Widen the cut just enough to take `cutoff` active
 * players (as in Play! Pokémon: whoever drops never makes the top cut), then restore it.
 */
function nextRoundSkippingDropped(tournament) {
  const { advance } = tournament.getStageTwo();
  if (tournament.getRoundNumber() < getLastSwissRound(tournament)) {
    nextSwissRound(tournament);
    return;
  }
  if (advance.method !== 'rank') {
    tournament.nextRound();
    return;
  }
  let places = 0;
  let active = 0;
  for (const s of tournament.getStandings()) {
    if (active === advance.value) break;
    places++;
    if (s.player.isActive()) active++;
  }
  if (active < advance.value) {
    throw new Error(`Solo quedan ${active} jugadores en el torneo: no se puede formar un cuadro de ${advance.value}.`);
  }
  tournament.set({ stageTwo: { advance: { ...advance, value: places } } });
  try {
    tournament.nextRound();
  } finally {
    tournament.set({ stageTwo: { advance } });
  }
}

// ---------------------------------------------------------------------------
// Advancing
// ---------------------------------------------------------------------------

/**
 * Closes the current swiss round: pairs the next one or, after the last swiss
 * round, builds the elimination bracket. Throws if matches are still active.
 * Not applicable to stage two (bracket matches advance by themselves).
 */
export function advanceRound(tournament) {
  if (tournament.getStatus() !== 'stage-one') {
    throw new Error('advanceRound solo aplica a la fase suiza; en eliminatorias los cruces avanzan al registrar resultados.');
  }
  nextRoundSkippingDropped(tournament);
}

/** Marks the tournament as finished (the library never does it by itself). */
export function finishTournament(tournament) {
  tournament.endTournament();
}

/** Full standings. In stage two / complete this is the elimination ranking (champion, finalist, ...) then the rest. */
export function getStandings(tournament) {
  return tournament.getStatus() === 'stage-one' ? tournament.getStageOneStandings() : tournament.getStandings();
}

/** Swiss-only standings (frozen at the end of stage one, live while it is running). */
export function getSwissStandings(tournament) {
  return tournament.getStageOneStandings();
}
