// Weekly backup: the GitHub Action (.github/workflows/weekly-backup.yml) pages through every
// collection with /api/backup-export, encrypts the result and keeps it as a private artifact.
// Values are encoded so a restore (data-admin/scripts/restore-backup.mjs) writes back the same
// types: Firestore timestamps become { __ts: ISO string }.
import { Timestamp, FieldPath } from 'firebase-admin/firestore';

// Rebuilt by the server on demand; nothing worth keeping.
export const SKIP = new Set(['cache', 'locks', 'stats']);
const PAGE = 300;
const MAX_BYTES = 3_000_000;   // stays under Vercel's 4.5 MB response limit

export function encode(v) {
  if (v instanceof Timestamp) return { __ts: v.toDate().toISOString() };
  if (v && typeof v.toDate === 'function' && typeof v.seconds === 'number') return { __ts: v.toDate().toISOString() };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
  return v;
}

export function decode(v) {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '__ts') return Timestamp.fromDate(new Date(v.__ts));
    return Object.fromEntries(keys.map(k => [k, decode(v[k])]));
  }
  return v;
}

export async function listCollections(db) {
  return (await db.listCollections()).map(c => c.id).filter(id => !SKIP.has(id)).sort();
}

// One page of a collection in document-id order. `next` is the id to continue after, or null.
export async function exportPage(db, collection, after = null) {
  let q = db.collection(collection).orderBy(FieldPath.documentId()).limit(PAGE);
  if (after) q = q.startAfter(after);
  const snap = await q.get();
  const docs = [];
  let bytes = 0;
  for (const d of snap.docs) {
    const doc = { id: d.id, data: encode(d.data()) };
    const size = Buffer.byteLength(JSON.stringify(doc));
    if (docs.length && bytes + size > MAX_BYTES) return { docs, next: docs[docs.length - 1].id };
    docs.push(doc); bytes += size;
  }
  return { docs, next: snap.size === PAGE ? docs[docs.length - 1].id : null };
}
