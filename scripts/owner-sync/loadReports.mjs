// Loads src/owner/ownerReports.ts (the app's own figures and export code) for the owner sync.
// A Vite server stays open in the background (no port, no file watching), because the exports load
// exceljs lazily, the way the app does in the browser; Vite's one-off runnerImport would already be
// closed by then. Same setup as scripts/check-excel-math.mjs.
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function loadReports() {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root: repo, configFile: false, appType: 'custom', logLevel: 'silent', cacheDir: join(tmpdir(), 'studioflow-owner-sync-vite'),
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false },
  });
  const reports = await vite.ssrLoadModule('/src/owner/ownerReports.ts');
  return { reports, close: () => vite.close() };
}
