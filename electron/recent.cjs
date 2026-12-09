// Recent-projects list kept as JSON in the user data folder.
// The list logic is pure (no Electron) so it can be unit tested; the store
// only needs a file path and (optionally) an fs implementation.
const path = require('path');

const MAX_RECENT = 12;
const MAX_THUMB_CHARS = 300 * 1024; // ~225 KB of JPEG, far more than a 240px thumbnail needs

function projectNameFromPath(p) {
  const base = path.basename(String(p).replace(/\\/g, '/'));
  return base.replace(/\.(myvideo|json)$/i, '') || base;
}

function cleanThumb(t) {
  return typeof t === 'string' && t.startsWith('data:image/') && t.length <= MAX_THUMB_CHARS ? t : undefined;
}

/** Returns a valid entry or null. */
function normalizeEntry(e) {
  if (!e || typeof e !== 'object' || typeof e.path !== 'string' || !e.path) return null;
  const out = {
    path: e.path,
    name: typeof e.name === 'string' && e.name ? e.name : projectNameFromPath(e.path),
    lastOpened: Number.isFinite(e.lastOpened) ? e.lastOpened : 0,
  };
  const thumb = cleanThumb(e.thumb);
  if (thumb) out.thumb = thumb;
  return out;
}

/** Validates, de-duplicates (newest wins), sorts newest first and caps a raw list. */
function sanitizeList(raw, max = MAX_RECENT) {
  if (!Array.isArray(raw)) return [];
  const byPath = new Map();
  for (const r of raw) {
    const e = normalizeEntry(r);
    if (!e) continue;
    const prev = byPath.get(e.path);
    if (!prev || e.lastOpened > prev.lastOpened) byPath.set(e.path, { ...e, thumb: e.thumb || (prev && prev.thumb) });
    else if (!prev.thumb && e.thumb) prev.thumb = e.thumb;
  }
  return [...byPath.values()]
    .map((e) => { if (!e.thumb) delete e.thumb; return e; })
    .sort((a, b) => b.lastOpened - a.lastOpened)
    .slice(0, max);
}

/**
 * Puts `entry` at the top of the list. An existing entry for the same path is
 * replaced, keeping its thumbnail when the new entry carries none.
 */
function addRecent(list, entry, max = MAX_RECENT, now = Date.now()) {
  const e = normalizeEntry({ ...entry, lastOpened: Number.isFinite(entry && entry.lastOpened) ? entry.lastOpened : now });
  if (!e) return sanitizeList(list, max);
  const prev = (list || []).find((x) => x && x.path === e.path);
  if (!e.thumb && prev && cleanThumb(prev.thumb)) e.thumb = prev.thumb;
  return sanitizeList([e, ...(list || []).filter((x) => x && x.path !== e.path)], max);
}

function removeRecent(list, p) {
  return sanitizeList((list || []).filter((x) => x && x.path !== p));
}

/** Cheap sanity check so invalid files don't end up in the list. */
function looksLikeProject(json) {
  try {
    const raw = JSON.parse(json);
    return !!raw && Array.isArray(raw.tracks) && Array.isArray(raw.clips);
  } catch (_) {
    return false;
  }
}

function createRecentStore(file, fsImpl = require('fs')) {
  let cache = null;
  const load = () => {
    if (cache) return cache;
    try { cache = sanitizeList(JSON.parse(fsImpl.readFileSync(file, 'utf8'))); } catch (_) { cache = []; }
    return cache;
  };
  const persist = () => {
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fsImpl.writeFileSync(tmp, JSON.stringify(cache));
      fsImpl.renameSync(tmp, file);
    } catch (e) {
      console.warn('[MyVideo] could not write recent projects:', e && e.message);
    }
  };
  return {
    list: () => load().slice(),
    /** List with an `exists` flag for each file, for the UI. */
    listWithStatus: () => load().map((e) => ({ ...e, exists: fsImpl.existsSync(e.path) })),
    add(entry) { cache = addRecent(load(), entry); persist(); return cache.slice(); },
    remove(p) { cache = removeRecent(load(), p); persist(); return cache.slice(); },
    clear() { cache = []; persist(); },
  };
}

module.exports = { MAX_RECENT, projectNameFromPath, normalizeEntry, sanitizeList, addRecent, removeRecent, looksLikeProject, createRecentStore };
