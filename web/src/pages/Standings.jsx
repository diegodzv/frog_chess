import { useState } from 'react';
import { Nav } from '../components/Nav.jsx';
import { useJson } from '../hooks/useJson.js';
import { useUpdatedAt } from '../hooks/useUpdatedAt.js';
import { dataUrl } from '../dataset.js';
import { PHASE_LABELS, formatDateTime, playerLink } from '../components/format.js';

const vd = (r) => `${r.win}-${r.loss}`;
const pct = (x) => `${(x * 100).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;

function OutcomeCell({ row, provisional }) {
  if (row.outcome) {
    const cls =
      row.outcome === 'Campeón'
        ? 'outcome-champion'
        : row.outcome === 'Finalista' || row.outcome === 'En juego'
          ? 'outcome-final'
          : row.outcome === 'Clasificado'
            ? 'outcome-qualified'
            : 'outcome-out';
    return <span className={cls}>{row.outcome}</span>;
  }
  if (row.qualified) {
    return <span className="outcome-qualified">{provisional ? 'Avanza a fase final' : 'Clasificado'}</span>;
  }
  return null;
}

function PlayerCell({ row }) {
  return playerLink(row) ? (
    <a href={playerLink(row)} target="_blank" rel="noreferrer">
      {row.name}
    </a>
  ) : (
    row.name
  );
}

/** Overall ranking once the bracket exists: how far each player got, then points and resistance over the whole tournament. */
function FinalStandings({ final }) {
  return (
    <>
      <h2>Clasificación final{final.provisional ? ' (provisional)' : ''}</h2>
      <div className="table-wrap">
        <table className="standings">
          <thead>
            <tr>
              <th>#</th>
              <th>Jugador</th>
              <th title="Puntos: 1 por cada encuentro ganado, fase suiza y eliminatorias">Pts</th>
              <th title="Encuentros ganados-perdidos en todo el torneo">V-D</th>
              <th title="Resistencia: porcentaje de victorias medio de tus rivales">Resist.</th>
              <th title="Resistencia media de tus rivales">Resist. rivales</th>
              <th>Resultado</th>
            </tr>
          </thead>
          <tbody>
            {final.rows.map((row) => (
              <tr key={row.playerId}>
                <td className="num">{row.rank}</td>
                <td>
                  <PlayerCell row={row} />
                </td>
                <td className="num strong">{row.points}</td>
                <td className="num">{vd(row.record)}</td>
                <td className="num">{pct(row.resistance)}</td>
                <td className="num">{pct(row.opponentsResistance)}</td>
                <td>
                  <OutcomeCell row={row} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function Standings() {
  const { data: standings, error } = useJson(dataUrl('standings.json'));
  const { data: meta } = useJson(dataUrl('meta.json'));
  const updatedAt = useUpdatedAt(standings?.updatedAt);

  const rows = standings?.rows ?? [];
  const provisional = standings?.phase === 'stage-one';
  const started = rows.length > 0;
  const lastQualifiedRank = Math.max(0, ...rows.filter((r) => r.qualified).map((r) => r.rank));
  // Once the bracket exists there are two tables, one at a time: the final standings and the swiss standings as
  // they ended. ?vista=final|suiza picks one (a link can point straight at it); by default the swiss one until
  // there is a champion.
  const [view, setView] = useState(() => new URLSearchParams(window.location.search).get('vista'));
  const final = standings?.final ?? null;
  const shown = !final ? 'suiza' : view === 'final' || view === 'suiza' ? view : standings.phase === 'complete' ? 'final' : 'suiza';
  const choose = (v) => {
    setView(v);
    const url = new URL(window.location.href);
    url.searchParams.set('vista', v);
    window.history.replaceState(null, '', url);
  };

  return (
    <div className="page wide">
      <Nav current="standings" />
      <h1>Clasificación</h1>
      <p className="meta-line">
        {meta
          ? `${PHASE_LABELS[meta.phase] ?? meta.phase}${meta.currentRoundLabel ? ` · ${meta.currentRoundLabel}` : ''}`
          : 'Cargando...'}
        {updatedAt ? ` · Actualizado a ${formatDateTime(updatedAt)}` : ''}
      </p>

      {meta?.champion && (
        <div className="champion-banner">
          <span className="trophy" aria-hidden="true">
            🏆
          </span>
          <div>
            <div className="champion-title">Campeón</div>
            <div className="champion-name">{meta.champion.name}</div>
          </div>
        </div>
      )}

      {error && <p className="empty-state">No se pudieron cargar los datos.</p>}
      {standings && !started && <p className="empty-state">Todavía no hay clasificación disponible.</p>}

      {started && (
        <>
          {final && (
            <div className="round-tabs" role="tablist">
              {[
                ['final', 'Final'],
                ['suiza', 'Fase suiza']
              ].map(([v, label]) => (
                <button key={v} role="tab" aria-selected={shown === v} className={shown === v ? 'active' : ''} onClick={() => choose(v)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {shown === 'final' && <FinalStandings final={final} />}
          {shown === 'suiza' && (
            <>
              {final && <h2>Clasificación tras la fase suiza</h2>}
              <div className="table-wrap">
                <table className="standings">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Jugador</th>
                      <th title="Puntos: 1 por cada encuentro ganado (el bye cuenta como victoria)">Pts</th>
                      <th title="Encuentros (series): ganados-perdidos">V-D</th>
                      <th title="Resistencia: porcentaje de victorias medio de tus rivales">Resist.</th>
                      <th title="Resistencia media de tus rivales">Resist. rivales</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.playerId}
                        className={`${row.qualified ? 'qualified' : ''} ${row.rank === lastQualifiedRank ? 'cutoff-line' : ''}`}
                      >
                        <td className="num">{row.rank}</td>
                        <td>
                          <PlayerCell row={row} />
                        </td>
                        <td className="num strong">{row.points}</td>
                        <td className="num">{vd(row.record)}</td>
                        <td className="num">{pct(row.resistance)}</td>
                        <td className="num">{pct(row.opponentsResistance)}</td>
                        <td>
                          <OutcomeCell row={row} provisional={provisional} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
