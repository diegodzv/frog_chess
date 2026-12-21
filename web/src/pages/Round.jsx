import { useState } from 'react';
import { Nav } from '../components/Nav.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useJson } from '../hooks/useJson.js';
import { useUpdatedAt } from '../hooks/useUpdatedAt.js';
import { dataUrl } from '../dataset.js';
import { formatDate, formatDateTime, roundEndDate } from '../components/format.js';

const SHORT_LABEL = {
  'Dieciseisavos de final': '1/16',
  'Octavos de final': 'Octavos',
  'Cuartos de final': 'Cuartos',
  Semifinales: 'Semis',
  Final: 'Final'
};

const shortLabel = (round) => SHORT_LABEL[round.label] ?? `R${round.number}`;

function PlayerName({ player, won, lost, left }) {
  return (
    <span className={`pname ${left ? 'left' : ''} ${won ? 'won' : ''} ${lost ? 'lost' : ''}`}>
      <span className="pname-text">
        <span>
          {!left && player?.record && <span className="record">({player.record.win}-{player.record.loss}) </span>}
          {player?.name ?? '—'}
          {left && player?.record && <span className="record"> ({player.record.win}-{player.record.loss})</span>}
        </span>
        {player?.chesscomUsername && (
          <a
            className="cc-user"
            href={`https://www.chess.com/member/${player.chesscomUsername}`}
            target="_blank"
            rel="noreferrer"
            title="Abrir el perfil en chess.com para retarle"
          >
            @{player.chesscomUsername}
          </a>
        )}
      </span>
    </span>
  );
}

function Pairing({ pairing }) {
  if (pairing.bye) {
    return (
      <div className="pairing-row bye-row">
        <span className="table-no">·</span>
        <PlayerName player={pairing.player1} won />
        <span className="bye-note">descansa esta ronda</span>
      </div>
    );
  }

  // A late joiner's result for a round played before they joined, decided by the organizers.
  if (pairing.assigned) {
    const won = pairing.assigned === 'win';
    return (
      <div className="pairing-row bye-row">
        <span className="table-no">·</span>
        <PlayerName player={pairing.player1} won={won} lost={!won} />
        <span className="bye-note">se incorporó más tarde: {won ? 'victoria' : 'derrota'} asignada</span>
      </div>
    );
  }

  // A result entered by the organizers (coin toss, walkover) shows as any other finished game.
  const badge = pairing.manual === 'double' || pairing.manual === 'double_forfeit' ? 'double' : pairing.status;
  const finished = pairing.status === 'complete';
  // Double forfeit: nobody won, both lost.
  const lost = (side) => finished && pairing.winner !== side;

  return (
    <div className={`pairing-row ${pairing.status}`}>
      <span className="table-no">{pairing.table}</span>
      <PlayerName player={pairing.player1} won={pairing.winner === 'p1'} lost={lost('p1')} left />
      <span className="score">{pairing.score ? `${pairing.score.p1} – ${pairing.score.p2}` : 'vs'}</span>
      <PlayerName player={pairing.player2} won={pairing.winner === 'p2'} lost={lost('p2')} />
      <span className="status-cell">
        <StatusBadge status={badge} />
        {pairing.coinToss && <span className="row-note">Decidido por sorteo</span>}
        {pairing.reorganized && <span className="row-note">Reorganizada</span>}
      </span>
    </div>
  );
}

export function Round() {
  const { data, error } = useJson(dataUrl('rounds.json'));
  const updatedAt = useUpdatedAt(data?.updatedAt);
  const [selected, setSelected] = useState(() => Number(new URLSearchParams(window.location.search).get('round')) || null);

  // Swiss rounds only: the bracket rounds are in the Fase final tab.
  const rounds = (data?.rounds ?? []).filter((r) => r.phase !== 'stage-two');
  const current = rounds.find((r) => r.current) ?? rounds[rounds.length - 1];
  const active = rounds.find((r) => r.number === selected) ?? current;

  // Games only: a bye or an assigned result is not a game to play.
  const games = active ? active.pairings.filter((p) => !p.bye && !p.assigned) : [];
  const played = games.filter((p) => p.status === 'complete').length;
  const total = games.length;

  return (
    <div className="page wide">
      <Nav current="round" />
      <h1>Fase suiza</h1>
      {updatedAt && <p className="meta-line">Actualizado a {formatDateTime(updatedAt)}</p>}

      {error && <p className="empty-state">No se pudieron cargar los datos.</p>}
      {data && rounds.length === 0 && <p className="empty-state">No hay una ronda activa todavía.</p>}

      {rounds.length > 0 && (
        <div className="round-tabs" role="tablist">
          {rounds.map((round) => (
            <button
              key={round.number}
              role="tab"
              aria-selected={round.number === active?.number}
              className={`${round.number === active?.number ? 'active' : ''} ${round.phase === 'stage-two' ? 'elim' : ''}`}
              onClick={() => {
                setSelected(round.number);
                const url = new URL(window.location.href);
                url.searchParams.set('round', round.number);
                window.history.replaceState(null, '', url);
              }}
            >
              {shortLabel(round)}
              {round.current && <span className="dot" title="Ronda en curso" />}
            </button>
          ))}
        </div>
      )}

      {active && (
        <>
          <h2>{active.label}</h2>
          <p className="meta-line">
            {active.startedAt && `${formatDate(active.startedAt)} – ${formatDate(roundEndDate(active.startedAt))} · `}
            {active.current && 'en curso · '}
            {played}/{total} partidas jugadas
          </p>
          <div className="pairing-list">
            {active.pairings.map((pairing) => (
              <Pairing key={pairing.matchId} pairing={pairing} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
