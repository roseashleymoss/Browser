import fs from 'fs';
import path from 'path';

const STORE_PATH = path.join('output', 'processed-ids.json');

/**
 * Reads the on-disk set of already-processed receipt IDs.
 * Returns an empty Set if the file does not yet exist.
 */
export function loadProcessedIds(): Set<string> {
  if (!fs.existsSync(STORE_PATH)) {
    return new Set<string>();
  }

  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const ids: string[] = JSON.parse(raw);
    return new Set(ids);
  } catch {
    console.warn('[deduplication] Could not parse processed-ids.json — starting fresh');
    return new Set<string>();
  }
}

/**
 * Appends the given receipt IDs to the persistent store.
 * Existing IDs are preserved (union, no duplicates).
 */
export function markAsProcessed(ids: string[]): void {
  if (ids.length === 0) return;

  const existing = loadProcessedIds();
  ids.forEach(id => existing.add(id));

  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
  fs.writeFileSync(STORE_PATH, JSON.stringify([...existing], null, 2));
  console.log(`[deduplication] Marked ${ids.length} receipt(s) as processed`);
}

/**
 * Returns true if the given receipt ID has already been processed
 * (i.e., an email was already sent/logged for it).
 */
export function alreadyProcessed(id: string): boolean {
  return loadProcessedIds().has(id);
}
