// Per-game facts taken from chess.com's PGN/FEN (moves, playing time, material
// left) and the public leaderboards built from them. Pure functions, no I/O.
//
// The leaderboards only ever name the WINNER of a game: they are meant to be
// fun, not to point at whoever lost.

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** Wins shorter than this (arranged results, misclicks) or by abandonment don't enter the speed/material records. */
export const MIN_MOVES_FOR_RECORDS = 5;
const TOP = 5;

export function parsePgnTags(pgn) {
  const tags = {};
  for (const m of String(pgn ?? '').matchAll(/^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm)) tags[m[1]] = m[2];
  return tags;
}

/** Half-moves played, from the PGN movetext (comments, clocks, move numbers and the result stripped). */
export function countPlies(pgn) {
  const movetext = String(pgn ?? '')
    .replace(/^\[.*\]\s*$/gm, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\$\d+/g, ' ');
  return movetext
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.+/, ''))
    .filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t)).length;
}

/** Remaining clock (seconds) after each half-move, from chess.com's `{[%clk h:mm:ss.s]}` comments. */
export function clockTimes(pgn) {
  return [...String(pgn ?? '').matchAll(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g)].map(
    ([, h, m, s]) => Number(h) * 3600 + Number(m) * 60 + Number(s)
  );
}

function parseTimeControl(timeControl) {
  const m = /^(\d+)(?:\+(\d+))?$/.exec(String(timeControl ?? ''));
  return m ? { base: Number(m[1]), increment: Number(m[2] ?? 0) } : null; // daily games ("1/86400") have no clock
}

/**
 * Seconds each player spent on their own clock, from chess.com's clocks: time used = base + increments - what
 * was left (each `%clk` already includes that move's increment). Null without clocks (e.g. daily games).
 */
export function timeUsedBySide(pgn, timeControl) {
  const tc = parseTimeControl(timeControl);
  const clocks = clockTimes(pgn);
  if (!tc || clocks.length === 0) return null;
  const used = (side) => {
    const own = clocks.filter((_, i) => i % 2 === side);
    return own.length === 0 ? 0 : Math.max(0, Math.round(tc.base + tc.increment * own.length - own[own.length - 1]));
  };
  return { white: used(0), black: used(1) };
}

/** Material on the board per side (pawn 1, knight/bishop 3, rook 5, queen 9), from a FEN. */
export function materialFromFen(fen) {
  const placement = String(fen ?? '').split(' ')[0];
  if (!placement) return null;
  const material = { white: 0, black: 0 };
  for (const ch of placement) {
    const value = PIECE_VALUES[ch.toLowerCase()];
    if (value === undefined) continue;
    material[ch === ch.toUpperCase() ? 'white' : 'black'] += value;
  }
  return material;
}

/**
 * What we keep of a chess.com game (stored in the match meta, so stats survive without re-querying chess.com).
 * `result` is 'p1' | 'p2' | 'draw' from the pairing's player1 point of view.
 */
export function describeGame(game, { result, p1IsWhite }) {
  const plies = game.pgn ? countPlies(game.pgn) : null;
  const loser = result === 'draw' ? game.white : (result === 'p1') === p1IsWhite ? game.black : game.white;
  return {
    url: game.url,
    endTime: game.endTime,
    result,
    p1Color: p1IsWhite ? 'white' : 'black',
    moves: plies == null ? null : Math.ceil(plies / 2),
    timeUsed: game.pgn ? timeUsedBySide(game.pgn, game.timeControl) : null,
    material: materialFromFen(game.fen),
    termination: loser.result
  };
}

/** Decisive games of the given matches (engine matches or plain objects with round, player1/2 and meta). */
export function winsFromMatches(matches) {
  const wins = [];
  for (const match of matches) {
    for (const g of match.meta?.chesscomGames ?? []) {
      if (g.result !== 'p1' && g.result !== 'p2') continue;
      const p1Won = g.result === 'p1';
      const winnerColor = p1Won === (g.p1Color === 'white') ? 'white' : 'black';
      wins.push({
        winnerId: p1Won ? match.player1.id : match.player2.id,
        round: match.round,
        endTime: g.endTime,
        moves: g.moves,
        // The winner's own clock, not the whole game: winning with time to spare is what counts.
        timeSec: g.timeUsed?.[winnerColor] ?? null,
        material: g.material?.[winnerColor] ?? null,
        termination: g.termination
      });
    }
  }
  return wins;
}

const byEndTime = (a, b) => String(a.endTime).localeCompare(String(b.endTime));

/** The first TOP of a sorted list, plus anyone tied with the last of them on `value` (a tie is never cut in two). */
function topWithTies(sorted, value) {
  let n = Math.min(TOP, sorted.length);
  while (n < sorted.length && value(sorted[n]) === value(sorted[n - 1])) n++;
  return sorted.slice(0, n);
}

/**
 * Public leaderboards. `player(id)` returns the public player reference, `roundLabel(n)` the round's name.
 * Records list games (winner only); rankings list players.
 */
export function buildStats(wins, { player, roundLabel }) {
  const eligible = wins.filter((w) => w.termination !== 'abandoned' && w.moves != null && w.moves >= MIN_MOVES_FOR_RECORDS);
  const record = (w) => ({
    player: player(w.winnerId),
    round: w.round,
    roundLabel: roundLabel(w.round),
    moves: w.moves,
    timeSec: w.timeSec,
    material: w.material
  });

  // Ties on the value shown are listed in a stable order (the other values, then the oldest game first), and the
  // site shows them as tied.
  const fastestByMoves = topWithTies(
    [...eligible].sort((a, b) => a.moves - b.moves || (a.timeSec ?? Infinity) - (b.timeSec ?? Infinity) || byEndTime(a, b)),
    (w) => w.moves
  ).map(record);
  const fastestByTime = topWithTies(
    eligible.filter((w) => w.timeSec != null).sort((a, b) => a.timeSec - b.timeSec || a.moves - b.moves || byEndTime(a, b)),
    (w) => w.timeSec
  ).map(record);
  const mostMaterial = topWithTies(
    eligible.filter((w) => w.material != null).sort((a, b) => b.material - a.material || a.moves - b.moves || byEndTime(a, b)),
    (w) => w.material
  ).map(record);

  const mates = new Map();
  for (const w of wins) if (w.termination === 'checkmated') mates.set(w.winnerId, (mates.get(w.winnerId) ?? 0) + 1);
  const mostCheckmates = topWithTies(
    [...mates.entries()].sort((a, b) => b[1] - a[1]),
    ([, checkmates]) => checkmates
  ).map(([id, checkmates]) => ({ player: player(id), checkmates }));

  return {
    gamesAnalyzed: wins.length,
    minMovesForRecords: MIN_MOVES_FOR_RECORDS,
    fastestByMoves,
    fastestByTime,
    mostMaterial,
    mostCheckmates
  };
}
