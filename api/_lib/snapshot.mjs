// Minerva · dashboard summary (server only)
//
// Opening the dashboard used to read every member, event, attendance and points record: thousands
// of reads per load, against the free plan's 50,000 a day. Instead the server keeps one copy of that
// data in cache/ (never readable from a browser; firestore.rules) and rebuilds it only after
// something changed. Every change leaves the sources/standingsDirty marker; the next dashboard load
// or hourly sync rebuilds this copy and the members' leaderboard (stats/standings) together, from
// one read of everything. The dashboard API still decides what each role may see.
import { computeStandings } from './standings.mjs';

export const MEMBER_FIELDS = ['name', 'year', 'major', 'package', 'paid', 'rosterStatus'];
export const CONTACT_FIELDS = ['emails', 'eid', 'phone'];
const PART = 700_000;            // characters per document, well under Firestore's 1 MiB limit
const MAX_AGE = 12 * 3600e3;     // rebuilt at least twice a day, even if a change was somehow not marked
const DIRTY = 'sources/standingsDirty';

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
const millis = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : t ? new Date(t).getTime() : 0);
function plain(v) {
  if (v && typeof v.toDate === 'function') return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v instanceof Date ? v.toISOString() : v;
}

// Cheap marker (one write) that chapter data changed; the next dashboard load or sync rebuilds.
export const markDirty = (db, why) => db.doc(DIRTY).set({ at: new Date(), why }).catch(() => {});

/* Reads everything once; writes the leaderboard and the dashboard copy. Returns the raw points too
   (the hourly sync compares them with the HOA tab). */
export async function rebuild(db, { now = () => new Date() } = {}) {
  const started = now();
  const all = async col => (await db.collection(col).get()).docs.map(x => Object.assign({ id: x.id }, x.data()));
  const [members, events, attendance, points, categories, items] = await Promise.all([
    all('members'), all('events'), all('attendance'), all('points'), all('categories'),
    db.collection('reviewItems').select('eventId', 'kind', 'status').get(),
  ]);
  // Sign-ins that are not (yet) attendance, counted per event with no names, so the dashboard can
  // show total turnout: waiting = could be a paid member, not decided yet; guests = not on the paid
  // roster, or dismissed by IR. Resolved items are already attendance.
  const turnout = {};
  items.docs.forEach(x => {
    const ev = x.get('eventId'); if (!ev || x.get('status') === 'resolved') return;
    const t = turnout[ev] || (turnout[ev] = { waiting: 0, guests: 0 });
    if (x.get('status') === 'pending' && x.get('kind') === 'review') t.waiting++; else t.guests++;
  });
  const data = plain({
    members: members.map(m => Object.assign({ id: m.id }, pick(m, MEMBER_FIELDS.concat(CONTACT_FIELDS)))),
    events: events.map(e => pick(e, ['id', 'name', 'date', 'categoryId', 'points'])),
    attendance: attendance.map(x => pick(x, ['memberId', 'eventId', 'eventDate'])),
    points: points.map(x => pick(x, ['memberId', 'eventId', 'points', 'categoryId', 'source', 'createdAt'])),
    categories: categories.map(c => pick(c, ['id', 'name', 'points'])),
    turnout,
  });

  const standings = computeStandings({ members, points, events, now: started.getTime() });
  await db.doc('stats/standings').set(Object.assign({ computedAt: started }, standings));

  // New parts first, then point the summary at them, then drop the old ones, so a reader never
  // sees half of one version and half of another.
  const text = JSON.stringify(data), gen = started.getTime().toString(36), n = Math.max(1, Math.ceil(text.length / PART));
  const meta = db.doc('cache/dashboard'), old = await meta.get();
  for (let i = 0; i < n; i++) await db.doc(`cache/dashboard_${gen}_${i}`).set({ data: text.slice(i * PART, (i + 1) * PART) });
  await meta.set({ gen, parts: n, builtAt: started, chars: text.length });
  if (old.exists && old.get('gen') !== gen) {
    for (let i = 0; i < (old.get('parts') || 0); i++) await db.doc(`cache/dashboard_${old.get('gen')}_${i}`).delete().catch(() => {});
  }
  // Clear the marker, unless something changed after this rebuild started reading.
  const dirty = await db.doc(DIRTY).get();
  if (dirty.exists && millis(dirty.get('at')) <= started.getTime()) await db.doc(DIRTY).delete({ lastUpdateTime: dirty.updateTime }).catch(() => {});
  return { data, standings, points };
}

/* The dashboard's data: a few reads when nothing changed, a rebuild when something did. */
export async function load(db) {
  const [meta, dirty] = await db.getAll(db.doc('cache/dashboard'), db.doc(DIRTY));
  if (meta.exists && !dirty.exists && Date.now() - millis(meta.get('builtAt')) < MAX_AGE) {
    const gen = meta.get('gen'), n = meta.get('parts') || 0;
    const parts = n ? await db.getAll(...Array.from({ length: n }, (_, i) => db.doc(`cache/dashboard_${gen}_${i}`))) : [];
    if (parts.length && parts.every(p => p.exists)) return JSON.parse(parts.map(p => p.get('data')).join(''));
  }
  return (await rebuild(db)).data;
}
