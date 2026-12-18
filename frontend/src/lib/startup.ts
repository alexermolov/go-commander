// Startup helpers: choosing a fallback drive and resolving persisted session
// paths that may no longer be reachable (deleted folder, removed drive).

import { api, isWails } from '../api';
import type { Drive, SessionTab } from '../types';
import { driveRootOf } from '../utils';

// pickDefaultDrive chooses a sensible fallback location when a saved path can
// no longer be reached: a fixed drive first, then any listed drive.
export function pickDefaultDrive(drives: Drive[]): string | null {
  const fixed = drives.find((d) => d.kind === 'fixed');
  if (fixed) {
    return fixed.path;
  }
  return drives.length > 0 ? drives[0].path : null;
}

// resolveStartPath returns a usable start directory for a saved session path:
// the path itself while it still exists, otherwise the root of its drive when
// that drive is available, otherwise the default drive.
export async function resolveStartPath(
  path: string,
  drives: Drive[],
  fallback: string,
): Promise<string> {
  if (!isWails() || !path) {
    return path || fallback;
  }
  try {
    if (await api.exists(path)) {
      return path;
    }
  } catch {
    // ignore and fall back to drive resolution
  }
  const root = driveRootOf(path);
  if (root && drives.some((d) => d.path.toLowerCase() === root.toLowerCase())) {
    return root;
  }
  return fallback;
}

// sanitizeSessionTabs resolves every saved tab path so startup never lands on
// a missing location.
export async function sanitizeSessionTabs(
  tabs: SessionTab[],
  drives: Drive[],
  fallback: string,
): Promise<SessionTab[]> {
  return Promise.all(
    tabs.map(async (t) => {
      if (!t.path) {
        return t;
      }
      const resolved = await resolveStartPath(t.path, drives, fallback);
      return resolved === t.path ? t : { ...t, path: resolved };
    }),
  );
}
