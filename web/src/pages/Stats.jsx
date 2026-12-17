import { Nav } from '../components/Nav.jsx';
import { useJson } from '../hooks/useJson.js';
import { useUpdatedAt } from '../hooks/useUpdatedAt.js';
import { dataUrl } from '../dataset.js';
import { formatDateTime, formatDuration } from '../components/format.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const CARDS = [
  {
    key: 'fastestByMoves',
    title: 'Victoria más rápida',
    unit: 'en jugadas',
    value: (r) => plural(r.moves, 'jugada', 'jugadas')
  },
  {
    key: 'fastestByTime',
    title: 'Victoria más rápida',
    unit: 'tiempo gastado en su reloj',
    value: (r) => formatDuration(r.timeSec)
  },
  {
    key: 'mostCheckmates',
    title: 'Más jaques mate',
    unit: 'en todo el torneo',
    value: (r) => plural(r.checkmates, 'mate', 'mates')
  },
  {
    key: 'mostMaterial',
    title: 'Victoria con más material',
    unit: 'piezas que le quedaban en el tablero',
    value: (r) => plural(r.material, 'punto', 'puntos')
  }
];

function StatCard({ card, rows = [] }) {
  // Rows with the same value shown are tied: they share the position, and all those tied first lead the card.
  const rank = (row) => rows.findIndex((r) => card.value(r) === card.value(row)) + 1;
  const leaders = rows.filter((row) => rank(row) === 1);
  const leaderNames = [...new Set(leaders.map((row) => row.player?.name))];
  const rest = rows.slice(leaders.length);
  const leader = leaders[0];
  return (
    <section className="card stat-card">
      <h2>{card.title}</h2>
      <p className="stat-unit">{card.unit}</p>
      {!leader ? (
        <p className="empty-state">Todavía sin datos.</p>
      ) : (
        <>
          <div className="stat-leader">
            <span className="stat-value">{card.value(leader)}</span>
            {leaderNames.map((name) => (
              <span key={name} className="stat-name">
                {name}
              </span>
            ))}
          </div>
          {rest.length > 0 && (
            <ol className="stat-rest">
              {rest.map((row, i) => (
                <li key={i} value={rank(row)}>
                  <span className="stat-rest-row">
                    <span>{row.player?.name}</span>
                    <span className="stat-rest-value">{card.value(row)}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

export function Stats() {
  const { data, error } = useJson(dataUrl('stats.json'));
  const updatedAt = useUpdatedAt(data?.updatedAt);

  return (
    <div className="page wide">
      <Nav current="stats" />
      <h1>Estadísticas</h1>
      <p className="meta-line">
        {data ? (updatedAt ? `Actualizado a ${formatDateTime(updatedAt)}` : '') : 'Cargando...'}
      </p>
      {error && <p className="empty-state">No se pudieron cargar los datos.</p>}
      {data && (
        <>
          <div className="stat-grid">
            {CARDS.map((card) => (
              <StatCard key={card.key} card={card} rows={data[card.key]} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
