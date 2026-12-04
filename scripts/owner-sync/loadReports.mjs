// Loads src/owner/ownerReports.ts (the app's own figures and export code) for the owner sync.
// A Vite server stays open in the background (no port, no file watching), because the exports load
// exceljs lazily, the way the app does in the browser; Vite's one-off runnerImport would already be
// closed by then. Same setup as scripts/check-excel-math.mjs.
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * A fingerprint of the app code the files are built with (every .ts / .tsx under src/). The sync adds
 * it to each file's fingerprint, so a change to an export (new columns, new sheets) rebuilds the files
 * online even when the studio's records did not change.
 */
export function codeVersion(root = join(repo, 'src')) {
  const hash = createHash('sha256');
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) hash.update(path.slice(root.length)).update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest('hex').slice(0, 16);
}

export async function loadReports() {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root: repo, configFile: false, appType: 'custom', logLevel: 'silent', cacheDir: join(tmpdir(), 'studioflow-owner-sync-vite'),
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false },
  });
  const reports = await vite.ssrLoadModule('/src/owner/ownerReports.ts');
  return { reports, code: codeVersion(), close: () => vite.close() };
}
