import { extractRecords, type FontAdapter, type FoundFile } from './scanner.js';
import { CACHE_VERSION, type FaceRecord, type FileStamp, type FontCache } from './types.js';

function compatible(cache: FontCache | null, folder: string): cache is FontCache {
  return cache?.folder === folder && (cache.version as number) === CACHE_VERSION;
}

/** A failed stat or subfolder listing is not evidence that a font was deleted.
 * Return null if keeping those records would mix different cache versions.
 * In that case the upgrade has to wait for a complete scan. */
export function unavailableFaces(
  cache: FontCache | null,
  folder: string,
  skipped: readonly string[],
): FaceRecord[] | null {
  if (skipped.length === 0 || cache?.folder !== folder) {
    return [];
  }
  const retained = cache.faces.filter((face) =>
    skipped.some((path) => face.path === path || face.path.startsWith(`${path}/`)),
  );
  return retained.length === 0 || compatible(cache, folder) ? retained : null;
}

/**
 * Decide whether the cached scan still describes the folder.
 *
 * Compares path, size and mtime for every file. Cheap enough to run on every start,
 * which is what keeps a rescan off the startup path in the common case.
 */
export function isCacheStale(
  cache: FontCache | null,
  folder: string,
  files: readonly FileStamp[],
): boolean {
  if (!compatible(cache, folder)) {
    return true;
  }
  if (cache.faces.length !== files.length) {
    return true;
  }
  const cached = new Map(cache.faces.map((face) => [face.path, face]));
  return files.some((file) => {
    const match = cached.get(file.path);
    return match?.size !== file.size || match.mtime !== file.mtime;
  });
}

/** Compare the shared catalog after parsing, ignoring device-local file times and
 * adapter traversal order. Never use this to decide whether bytes need re-reading:
 * that still requires the exact path/size/mtime comparison in `isCacheStale`. */
export function sameCacheMetadata(previous: FontCache | null, next: FontCache): boolean {
  if (
    previous?.version !== (next.version as number) ||
    previous.folder !== next.folder ||
    previous.faces.length !== next.faces.length
  ) {
    return false;
  }
  const byPath = new Map(previous.faces.map((face) => [face.path, metadataKey(face)]));
  return next.faces.every((face) => byPath.get(face.path) === metadataKey(face));
}

function metadataKey(face: FaceRecord): string {
  return JSON.stringify([
    face.path,
    face.format,
    face.size,
    face.family,
    face.weight,
    face.italic,
    face.colorFormats,
    face.scripts,
    face.axes.map((axis) => [axis.tag, axis.min, axis.max, axis.default]),
    face.license,
    face.source,
  ]);
}

/**
 * Only reuse records from the current parser and the same folder. A new cache
 * version can change the meaning of metadata without changing any file stamps.
 */
function indexPrevious(previous: FontCache | null, folder: string): Map<string, FaceRecord> {
  if (!compatible(previous, folder)) {
    return new Map();
  }
  return new Map(previous.faces.map((face) => [face.path, face]));
}

/**
 * Build a cache for `folder`, reusing records from `previous` whose path, size and
 * mtime are unchanged and parsing only what is new or modified.
 *
 * A full rescan re-decodes and re-parses every font file, which is the expensive part
 * (measured live: ~500ms and tens of MB of heap across 44 files) — most of that cost
 * is unnecessary when only one file actually changed. Use the same listing that
 * triggered the rebuild so a stale check never needs a second folder walk.
 *
 * Platform-neutral, like the cache itself: reuse is decided purely from path/size/
 * mtime, never from anything engine- or OS-dependent, so a record built on one device
 * and synced to another stays valid to reuse there too.
 */
export async function buildCache(
  adapter: FontAdapter,
  folder: string,
  files: readonly FoundFile[],
  {
    previous,
    shouldRead,
    retained = [],
    onSkip,
  }: {
    previous: FontCache | null;
    shouldRead?: (path: string) => boolean;
    retained?: readonly FaceRecord[];
    onSkip?: (path: string) => void;
  },
): Promise<FontCache> {
  const previousByPath = indexPrevious(previous, folder);

  const toParse: FoundFile[] = [];
  const byPath = new Map<string, FaceRecord>();
  for (const file of files) {
    const cached = shouldRead?.(file.path) === true ? undefined : previousByPath.get(file.path);
    if (cached?.size === file.size && cached.mtime === file.mtime) {
      byPath.set(file.path, cached);
    } else {
      toParse.push(file);
    }
  }

  // Even a forced read may fail after a successful stat. Keep the last
  // verified record, including its original size and modification time.
  const failed = (path: string): void => {
    const cached = previousByPath.get(path);
    if (cached !== undefined) byPath.set(path, cached);
    onSkip?.(path);
  };
  for (const record of await extractRecords(adapter, toParse, failed)) {
    byPath.set(record.path, record);
  }

  // Filesystem traversal order differs across devices. Use code-unit path order,
  // independent of locale, so a real catalog change is serialized consistently.
  const faces = [...byPath.values(), ...retained];
  faces.sort((a, b) => {
    if (a.path === b.path) {
      return 0;
    }
    return a.path < b.path ? -1 : 1;
  });

  return { version: CACHE_VERSION, folder, faces };
}

/** Group faces by real family name, each family's faces sorted by weight then style. */
export function groupIntoFamilies(faces: readonly FaceRecord[]): Map<string, FaceRecord[]> {
  const families = new Map<string, FaceRecord[]>();
  for (const face of faces) {
    const bucket = families.get(face.family);
    if (bucket !== undefined) {
      bucket.push(face);
    } else {
      families.set(face.family, [face]);
    }
  }
  for (const bucket of families.values()) {
    bucket.sort((a, b) => {
      const byWeight = a.weight - b.weight;
      return byWeight !== 0 ? byWeight : Number(a.italic) - Number(b.italic);
    });
  }
  return families;
}
