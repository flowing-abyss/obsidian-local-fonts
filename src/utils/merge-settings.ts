import { fontFolder, type PluginSettings } from '../settings.js';

/**
 * Merges saved plugin data onto the defaults. `roles` is merged one level deeper than
 * the rest of the settings: a saved `roles` object only carries whichever roles existed
 * in the release that wrote it, so shallow-replacing it would silently drop any role
 * added since (the settings UI would then render a dropdown backed by a missing key).
 * `cache`, by contrast, is replaced wholesale on purpose — it's written atomically by a
 * scan, and merging a stale cache into a fresh one would corrupt it.
 */
export function mergeSettings(
  defaults: PluginSettings,
  saved: Partial<PluginSettings> | null | undefined,
): PluginSettings {
  const merged = {
    ...defaults,
    ...saved,
    folder: fontFolder(saved?.folder) ?? defaults.folder,
    roles: { ...defaults.roles, ...saved?.roles },
  };
  // Older versions could collect fonts across the whole vault for a blank
  // source. Do not apply those faces while waiting for the first safe scan.
  if (merged.cache !== null && fontFolder(merged.cache.folder) === null) merged.cache = null;
  return merged;
}
