import { Nav } from '../components/Nav.jsx';
import { useJson } from '../hooks/useJson.js';
import { dataUrl } from '../dataset.js';
import { formatDate } from '../components/format.js';

// '2027-01-18' read as noon UTC, so the day is the same in any time zone.
const day = (d) => formatDate(`${d}T12:00:00Z`);
const scheduleText = (s) => (s?.from ? `${day(s.from)} – ${day(s.to)}` : (s?.note ?? null));

function Slot({ player, score, won, lost }) {
  return (
    <div className={`bslot ${won ? 'won' : ''} ${lost ? 'lost' : ''}`}>
      <span className="bname">
        <span>{player?.name ?? 'Por determinar'}</span>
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
      <span className="bscore">{score ?? ''}</span>
    </div>
  );
}

function BracketMatch({ match }) {
  const done = match.status === 'complete';
  return (
    <div className={`bmatch ${match.status}`}>
      <Slot
        player={match.player1}
        score={done ? match.score.p1 : null}
        won={done && match.winner === 'p1'}
        lost={done && match.winner === 'p2'}
      />
      <Slot
        player={match.player2}
        score={done ? match.score.p2 : null}
        won={done && match.winner === 'p2'}
        lost={done && match.winner === 'p1'}
      />
    </div>
  );
}

export function Bracket() {
  const { data: bracket, error } = useJson(dataUrl('bracket.json'));

  const notStarted = bracket && bracket.phase !== 'stage-two' && bracket.phase !== 'complete';

  return (
    <div className="page wide">
      <Nav current="bracket" />
      <h1>Fase final</h1>

      {error && <p className="empty-state">No se pudieron cargar los datos.</p>}

      {notStarted && <p className="empty-state">La fase final comenzará cuando termine la fase suiza.</p>}

      {bracket?.champion && (
        <div className="champion-banner">
          <span className="trophy" aria-hidden="true">
            🏆
          </span>
          <div>
            <div className="champion-title">Campeón</div>
            <div className="champion-name">{bracket.champion.name}</div>
          </div>
        </div>
      )}

      {bracket && bracket.rounds.length > 0 && (
        <>
          <div className="bracket">
            {bracket.rounds.map((round) => (
              <div className={`bracket-round ${round.current ? 'current' : ''}`} key={round.number}>
                <h3>
                  {round.label}
                  {scheduleText(round.schedule) && <span className="bo">{scheduleText(round.schedule)}</span>}
                  <span className="bo">al mejor de {round.bestOf}</span>
                </h3>
                <div className="bracket-matches">
                  {round.matches.map((match) => (
                    // Each match gets an equal share of the column, so it sits level with the middle of its two
                    // feeders; the lines and arrows between rounds are drawn in CSS from these cells.
                    <div className="bcell" key={match.matchId}>
                      <span className="barrow" aria-hidden="true" />
                      <BracketMatch match={match} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
