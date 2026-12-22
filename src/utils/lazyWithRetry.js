import { lazy } from 'react';

const RELOAD_KEY = 'hcmc_gis_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 10_000;

export function isChunkLoadError(err) {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('Loading chunk')
  );
}

export function reloadOnceForStaleChunk() {
  if (typeof window === 'undefined') return false;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || '0');
    const now = Date.now();
    if (now - last > RELOAD_COOLDOWN_MS) {
      sessionStorage.setItem(RELOAD_KEY, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    // sessionStorage may be unavailable; do not loop reloads
  }
  return false;
}

export function lazyWithRetry(importer) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (err) {
      if (isChunkLoadError(err)) {
        const reloading = reloadOnceForStaleChunk();
        if (reloading) {
          // Keep Suspense pending while browser reloads the fresh index.html
          return new Promise(() => {});
        }
      }
      throw err;
    }
  });
}
