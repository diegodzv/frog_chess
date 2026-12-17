import { useEffect, useState } from 'react';
import { datasetKey } from '../dataset.js';

// Last successful run of the hourly chess.com sync, read from the public GitHub API (no token needed, CORS allowed).
// The sync only commits when a result changes, so the data files alone can't say when results were last checked.
const SYNC_RUNS_URL =
  'https://api.github.com/repos/diegodzv/frog_chess/actions/workflows/sync-results.yml/runs?status=success&per_page=1';
// The API allows 60 requests an hour per IP, shared by everyone behind the same office connection: keep the answer
// for a few minutes in each browser.
const CACHE_KEY = 'frogchess.lastSync';
const CACHE_MS = 5 * 60_000;

function cached() {
  try {
    const entry = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
    return entry && Date.now() - entry.fetchedAt < CACHE_MS ? entry.at : null;
  } catch {
    return null;
  }
}

function remember(at) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at, fetchedAt: Date.now() }));
  } catch {
    // Storage blocked: just ask again next time.
  }
}

/**
 * When the site was last brought up to date: the later of the last sync run and the data's own updatedAt (a manual
 * result or a new round can come after the last sync). Falls back to the data's date if GitHub doesn't answer, and
 * never asks GitHub for a simulated dataset.
 */
export function useUpdatedAt(dataUpdatedAt) {
  const [lastSync, setLastSync] = useState(() => (datasetKey() ? null : cached()));

  useEffect(() => {
    if (datasetKey() || lastSync) return;
    let cancelled = false;
    fetch(SYNC_RUNS_URL, { headers: { Accept: 'application/vnd.github+json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        const at = json?.workflow_runs?.[0]?.updated_at ?? null;
        if (at) remember(at);
        if (!cancelled) setLastSync(at);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lastSync]);

  const dates = [lastSync, dataUpdatedAt].filter(Boolean);
  return dates.length ? dates.reduce((a, b) => (new Date(a) > new Date(b) ? a : b)) : null;
}
