// Minerva · server routes (Vercel functions call these)
//
// Every route: POST only, requires a Firebase ID token (Authorization: Bearer …),
// verifies it with the Admin SDK (including revocation), then checks the caller's
// permission (data-admin/js/permissions.js says which roles have which).
// Dependencies are injected so tests can use the emulators and a mock Google.
import { createRequire } from 'node:module';
import { FieldValue } from 'firebase-admin/firestore';
import { timingSafeEqual } from 'node:crypto';
import { FirestoreStore, Forbidden, Invalid, requirePermission } from './firebase-store.mjs';
import { createSheetSync } from './sheet-sync.mjs';
import * as Snapshot from './snapshot.mjs';
import { MEMBER_FIELDS, CONTACT_FIELDS } from './snapshot.mjs';
import * as Rep from './reports.mjs';
import { clientIp } from './rate-limit.mjs';
import * as Backup from './backup.mjs';
import { roleEmail } from './role-mail.mjs';

const require = createRequire(import.meta.url);
require('../../data-admin/js/ingest.js');
require('../../data-admin/js/roster.js');
require('../../data-admin/js/permissions.js');
const I = globalThis.MinervaIngest;
const R = globalThis.MinervaRoster;
const P = globalThis.MinervaPermissions;

// HOA point categories, as on the "HOA Fall 26" tab. Officers can edit the values in Firestore.
export const DEFAULT_CATEGORIES = [
  ['gm', 'GMs', 10], ['capstone', 'Capstone', 25], ['service', 'Service', 17], ['social', 'Social/IR events', 13],
  ['workshop', 'Workshops', 15], ['im_player', 'IM Games Player', 10], ['im_support', 'IM Games Support', 5],
  ['running', 'Running', 5], ['pmp', 'PMP Sign Up', 15], ['woa', 'WOA Sign Up', 15], ['lunchmigos', 'Lunchmigos', 13],
  ['fundraising', 'Fundraising (per shift)', 4], ['company_trip', 'Company Trips', 15], ['study_hours', 'Study Hours', 5],
].map(([id, name, points]) => ({ id, name, points }));

const LOCK_MS = 5 * 60 * 1000;
const MAX_ROWS = 5000;

class Unauthorized extends Error { constructor(m) { super(m); this.code = 'unauthorized'; } }

// Member fields every dashboard viewer may see. Contact details (emails, EID,
// phone) are added only for roles with viewContacts.

// Firestore Timestamps become ISO strings so the result is plain JSON.
function plain(v) {
  if (v && typeof v.toDate === 'function') return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

export function createApi({ db, auth, google, env = process.env, now = () => new Date(), limiter = null, appCheck = null, mailer = null }) {
  const getDb = typeof db === 'function' ? db : () => db;
  const getAuth = typeof auth === 'function' ? auth : () => auth;
  const getGoogle = typeof google === 'function' ? google : () => google;
  const store = () => new FirestoreStore(getDb(), { auth: getAuth(), now });

  /* A lock is a document that only one caller can create. create() is atomic on
     the server, so two overlapping runs can never both hold it. A lock left by a
     crashed run is cleared once it expires (guarded by its update time). */
  async function acquireLock(name, actor) {
    const ref = getDb().doc(`locks/${name}`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await ref.create({ until: new Date(now().getTime() + LOCK_MS), by: actor.uid, at: now() });
        return ref;
      } catch (e) {
        if (e.code !== 6) throw e; // 6 = ALREADY_EXISTS
        const held = await ref.get();
        if (!held.exists) continue;
        if (held.get('until').toMillis() > now().getTime()) return null;
        try { await ref.delete({ lastUpdateTime: held.updateTime }); } catch (err) { return null; }
      }
    }
    return null;
  }

  function checkTable(t) {
    t = t || {};
    if (!Array.isArray(t.headers) || !Array.isArray(t.rows) || t.headers.length > 100 || !t.rows.every(Array.isArray)) throw new Invalid('Malformed table');
    if (t.rows.length > MAX_ROWS) throw new Invalid(`Too many rows (limit ${MAX_ROWS}).`);
    return { headers: t.headers.map(h => I.toText(h)), rows: t.rows.map(r => r.map(c => (c == null ? '' : String(c)))), firstDataRow: Number(t.firstDataRow) || 2 };
  }

  // One roster run at a time, whether it came from Google or an upload.
  async function applyRoster(actor, meta, getTable) {
    const srcRef = getDb().doc('sources/roster');
    const rosterId = env.ROSTER_ID || '2026-27';
    const lock = await acquireLock('roster', actor);
    if (!lock) return { skipped: true, reason: 'A roster update is already running.' };
    await srcRef.set(Object.assign({ kind: 'roster', lastAttemptAt: now() }, meta), { merge: true });
    try {
      const result = await store().syncRoster(actor, await getTable(), { rosterId });
      await srcRef.set({ lastSuccessAt: now(), lastError: null, lastVia: meta.via, lastRoster: JSON.parse(JSON.stringify(result)) }, { merge: true });
      return result;
    } catch (e) {
      await srcRef.set({ lastError: e.message }, { merge: true });
      throw e.code === 'invalid' ? e : new Invalid(e.message);
    } finally {
      await lock.delete().catch(() => {});
    }
  }

  // Events are created here for both the console form and confirmed spreadsheet tabs.
  async function writeEvent(actor, body) {
    const d = getDb();
    const name = I.toText(body.name), date = I.toText(body.date), categoryId = I.toText(body.categoryId);
    const fields = {};
    if (name.length < 3) fields.name = 'Name the event.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fields.date = 'Use YYYY-MM-DD.';
    const cat = categoryId ? await d.doc(`categories/${categoryId}`).get() : null;
    if (!cat || !cat.exists) fields.categoryId = 'Choose a points category.';
    if (Object.keys(fields).length) throw new Invalid('Fix the highlighted fields.', fields);
    const id = I.toText(body.id) || `evt_${date.replace(/-/g, '')}_${I.normKey(name).slice(0, 24)}`;
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(id)) throw new Invalid('Bad event id');
    await d.doc(`events/${id}`).set({ name, date, categoryId, points: cat.get('points'), code: I.toText(body.code) || null,
      sheetGid: body.sheetGid || null, updatedBy: actor.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await Snapshot.markDirty(d, 'event');
    return { id };
  }

  /* Builds a report for one month or a span (key: 'YYYY-MM' or 'YYYY-MM_YYYY-MM') from the dashboard
     copy plus the sign-ups and feedback it needs, and stores it frozen in reports/{key}. Notes
     officers wrote are kept when a report is regenerated. */
  async function generateReport(actor, key, { auto = false, skipEmpty = false } = {}) {
    const d = getDb(), today = Rep.austinDay(now()), { start, end } = Rep.parsePeriod(key);
    const data = await Snapshot.load(d);
    const n = Rep.monthsBetween(start, end).length;
    const need = new Set(Rep.monthsBetween(Rep.shiftMonth(start, -n), end).concat(Rep.monthsBetween(Rep.shiftMonth(end, -3), end)));
    const held = data.events.filter(e => e.date && e.date <= today);
    if (skipEmpty && !held.some(e => String(e.date).slice(0, 7) >= start && String(e.date).slice(0, 7) <= end)) return false;
    const ids = held.filter(e => need.has(String(e.date).slice(0, 7))).map(e => e.id);
    const chunks = []; for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
    const [rs, fb] = await Promise.all([
      Promise.all(chunks.map(c => d.collection('rsvps').where('eventId', 'in', c).select('eventId', 'memberId').get())),
      Promise.all(chunks.map(c => d.collection('feedback').where('eventId', 'in', c).select('eventId', 'data').get())),
    ]);
    const report = Rep.buildReport({ data, start, end, today,
      rsvps: rs.flatMap(q => q.docs.map(x => ({ eventId: x.get('eventId'), memberId: x.get('memberId') }))),
      feedback: fb.flatMap(q => q.docs.map(x => ({ eventId: x.get('eventId'), data: x.get('data') }))) });
    await d.doc(`reports/${key}`).set({ start, end, label: report.label, partial: report.partial, data: JSON.stringify(report), auto,
      generatedAt: FieldValue.serverTimestamp(), generatedBy: actor.uid, generatedByEmail: actor.email || '' }, { merge: true });
    await store()._audit(actor, auto ? 'report_auto' : 'report_generated', key, report.label);
    return true;
  }

  const sheets = createSheetSync({
    getDb, getGoogle, env, now, acquireLock,
    store: { loadMembers: () => store().loadMembers(), commitImport: (a, o) => store().commitImport(a, o) },
  });

  // The hourly job (GitHub Actions) authenticates with CRON_SECRET instead of a person's sign-in.
  const SYSTEM = { uid: 'system:hourly-sync', email: '', roles: ['internal_relations'], memberId: null };
  const BACKUP = { uid: 'system:weekly-backup', email: '', roles: [], memberId: null };
  const SYSTEM_INVITE = { uid: 'system:first-sign-in', email: '', roles: [], memberId: null };
  function cronAuthorized(req) {
    const secret = String(env.CRON_SECRET || '');
    const got = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '').replace(/^Bearer\s+/, '');
    if (secret.length < 16) throw Object.assign(new Error('The hourly sync isn’t configured (CRON_SECRET).'), { code: 'unconfigured' });
    const a = Buffer.from(got), b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Unauthorized('Bad sync key.');
  }

  /* App Check: when a verifier is configured (production), every signed-in route needs a valid
     token from this site (X-Firebase-AppCheck). Emergency off switch: APPCHECK_ENFORCE=false in Vercel. */
  async function checkApp(req) {
    if (!appCheck || String(env.APPCHECK_ENFORCE || '') === 'false') return;
    const token = String((req.headers && (req.headers['x-firebase-appcheck'] || req.headers['X-Firebase-AppCheck'])) || '');
    const msg = 'This request didn’t come from the Minerva site. Reload the page and try again.';
    if (!token || !appCheck) throw new Unauthorized(msg);
    try { await (typeof appCheck === 'function' ? appCheck() : appCheck).verifyToken(token); }
    catch (e) { throw new Unauthorized(msg); }
  }

  /* Tells the person about their new, changed or removed roles (role-mail.mjs). A failed or
     unconfigured email never undoes the role change; the console shows what happened. */
  async function notify(actor, change) {
    const msg = roleEmail(Object.assign({ byName: await getAuth().getUser(actor.uid).then(u => u.displayName || '', () => '') }, change));
    if (!msg) return { emailed: false };
    if (!mailer) return { emailed: false, emailNote: 'Email isn’t set up yet (GMAIL_USER and GMAIL_APP_PASSWORD in Vercel).' };
    try { await mailer.send(msg); return { emailed: true }; }
    catch (e) { console.error('role email failed', e.message); return { emailed: false, emailNote: 'The email couldn’t be sent: ' + e.message }; }
  }

  async function actorFrom(req) {
    const m = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '').match(/^Bearer\s+(.+)$/);
    if (!m) throw new Unauthorized('Sign in first.');
    let t;
    try { t = await getAuth().verifyIdToken(m[1], true); }
    catch (e) { throw new Unauthorized('Your sign-in expired. Sign in again.'); }
    return { uid: t.uid, email: t.email || '', emailVerified: !!t.email_verified, roles: P.rolesFromClaims(t), memberId: t.memberId || null };
  }

  const routes = {
    /* After Google sign-in: link the login to a member (exact, verified, non-shared email only).
       Addresses in BOOTSTRAP_OFFICER_EMAILS always get Executive + Internal Relations, so the
       chapter can never lock itself out. Accounts from before roles existed (role: 'officer')
       are moved to the same two roles here. */
    async session({ actor }) {
      const a = getAuth();
      const user = await a.getUser(actor.uid);
      const claims = user.customClaims || {};
      const email = I.normalizeEmail(actor.email).value;
      const bootstrap = String(env.BOOTSTRAP_OFFICER_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      let roles = P.rolesFromClaims(claims);
      if (actor.emailVerified && email && bootstrap.includes(email)) roles = P.normalizeRoles(roles.concat(P.LEGACY_OFFICER));
      // Roles an Executive gave this email before the person had ever signed in (setRoles below).
      // Only a verified Google email can claim them, and only once.
      let invite = null;
      if (actor.emailVerified && email) {
        const ref = getDb().doc(`roleInvites/${email}`), snap = await ref.get();
        if (snap.exists) { invite = snap.data(); roles = P.normalizeRoles(roles.concat(invite.roles || [])); await ref.delete(); }
      }
      let memberId = claims.memberId || null;
      if (!memberId && actor.emailVerified && email && !I.isSharedEmail(email)) {
        const key = await getDb().doc(`memberKeys/email:${email}`).get();
        if (key.exists) memberId = key.get('memberId');
      }
      const changed = 'role' in claims || !Array.isArray(claims.roles) || claims.roles.join() !== roles.join()
        || (memberId || null) !== (claims.memberId || null);
      if (changed) {
        const next = Object.assign({}, claims, { roles, memberId });
        delete next.role;
        await a.setCustomUserClaims(actor.uid, next);
      }
      if (invite) await store()._audit(SYSTEM_INVITE, 'roles_invite_used', actor.uid, `${email} · ${(invite.roles || []).join(',')}`);
      return { roles, memberId, linked: !!memberId, refreshToken: changed };
    },

    /* Dashboard data for any role with viewDashboards. Members' contact details
       are left out unless the caller has viewContacts, so Finance and Committee
       Chairs see chapter totals and names but never emails or phone numbers. */
    /* Chapter data for the dashboards, from the server's saved copy (snapshot.mjs): a few reads
       per load instead of every record. Contact details only for roles that may see them. */
    async dashboardData({ actor }) {
      requirePermission(actor, 'viewDashboards');
      const d = getDb();
      const count = async q => (await q.count().get()).data().count;
      const contacts = P.can(actor, 'viewContacts');
      const [snap, pendingCorrections, pendingReview] = await Promise.all([
        Snapshot.load(d),
        P.can(actor, 'decideCorrections') ? count(d.collection('corrections').where('status', '==', 'pending')) : null,
        P.can(actor, 'dataOps') ? count(d.collection('reviewItems').where('status', '==', 'pending')) : null,
      ]);
      const fields = contacts ? MEMBER_FIELDS.concat(CONTACT_FIELDS) : MEMBER_FIELDS;
      return {
        contacts,
        members: snap.members.map(m => Object.assign({ id: m.id }, pick(m, fields))),
        events: snap.events, attendance: snap.attendance, points: snap.points, categories: snap.categories,
        turnout: snap.turnout, pendingCorrections, pendingReview,
      };
    },

    // One-time setup: point categories. Never overwrites values officers changed.
    async setup({ actor }) {
      requirePermission(actor, 'manageEvents');
      const d = getDb();
      let created = 0;
      for (const c of DEFAULT_CATEGORIES) {
        try { await d.doc(`categories/${c.id}`).create({ name: c.name, points: c.points }); created++; }
        catch (e) { if (e.code !== 6) throw e; } // 6 = ALREADY_EXISTS
      }
      if (created) await Snapshot.markDirty(d, 'categories');
      return { created, total: DEFAULT_CATEGORIES.length };
    },

    async saveEvent({ actor, body }) {
      requirePermission(actor, 'manageEvents');
      return writeEvent(actor, { id: body.id, name: body.name, date: body.date, categoryId: body.categoryId, code: body.code });
    },

    // HOA spreadsheet: read every event tab now (the hourly job calls the same thing).
    async sheetsSync({ actor, body }) {
      requirePermission(actor, 'dataOps');
      return sheets.sync(actor, { trigger: 'manual', checkHoa: true, gid: body.gid != null ? I.toText(body.gid) : undefined });
    },

    // IR confirms a new tab (creating its event), ignores it, or restores an ignored one.
    async sheetTabDecide({ actor, body }) {
      requirePermission(actor, 'dataOps');
      return sheets.decide(actor, body, writeEvent);
    },

    async cronSync({ actor }) {
      const result = await sheets.sync(actor, { trigger: 'hourly' });
      // Once a month has ended (Austin time), its report is created automatically, once.
      try {
        const last = Rep.shiftMonth(Rep.austinMonth(now()), -1);
        if (!(await getDb().doc(`reports/${last}`).get()).exists) {
          const made = await generateReport(actor, last, { auto: true, skipEmpty: true });
          if (made) result.report = last;
        }
      } catch (e) { result.reportError = e.message; }
      return result;
    },

    /* ---------- reports (Executive, Internal Relations, Analytics) ---------- */
    async reportsList({ actor }) {
      requirePermission(actor, 'viewReports');
      const d = getDb();
      const [list, snap] = await Promise.all([
        d.collection('reports').select('label', 'start', 'end', 'generatedAt', 'generatedByEmail', 'auto', 'partial').get(),
        Snapshot.load(d),
      ]);
      const today = Rep.austinDay(now());
      return plain({
        reports: list.docs.map(x => { const p = Rep.parsePeriod(x.id) || {}; return Object.assign({ key: x.id, start: p.start, end: p.end }, pick(x.data(), ['label', 'generatedAt', 'generatedByEmail', 'auto', 'partial'])); })
          .sort((a, b) => b.end.localeCompare(a.end) || b.start.localeCompare(a.start)),
        months: Rep.monthsWithEvents(snap.events, today),     // months that had events, for the calendar
        current: Rep.austinMonth(now()),
      });
    },

    async reportGet({ actor, body }) {
      requirePermission(actor, 'viewReports');
      const key = I.toText(body.key || body.month);
      if (!Rep.parsePeriod(key)) throw new Invalid('Choose one month, or a span of up to 12 months.');
      const doc = await getDb().doc(`reports/${key}`).get();
      if (!doc.exists) throw new Invalid('No report for that period yet.');
      const x = doc.data();
      return plain({ key, month: key, report: JSON.parse(x.data), generatedAt: x.generatedAt, generatedByEmail: x.generatedByEmail || '', auto: !!x.auto,
        notes: x.notes || '', notesByEmail: x.notesByEmail || '', notesAt: x.notesAt || null });
    },

    async reportGenerate({ actor, body }) {
      requirePermission(actor, 'viewReports');
      const key = I.toText(body.key || body.month), p = Rep.parsePeriod(key);
      if (!p) throw new Invalid('Choose one month, or a span of up to 12 months.');
      if (p.end > Rep.austinMonth(now())) throw new Invalid('That period hasn’t happened yet.');
      await generateReport(actor, key, { auto: false });
      return routes.reportGet({ actor, body: { key } });
    },

    async reportNotes({ actor, body }) {
      requirePermission(actor, 'viewReports');
      const key = I.toText(body.key || body.month), notes = String(body.notes == null ? '' : body.notes).replace(/\r/g, '').slice(0, 4000);
      if (!Rep.parsePeriod(key)) throw new Invalid('Bad period');
      const ref = getDb().doc(`reports/${key}`);
      if (!(await ref.get()).exists) throw new Invalid('No report for that period yet.');
      await ref.update({ notes, notesBy: actor.uid, notesByEmail: actor.email || '', notesAt: FieldValue.serverTimestamp() });
      await store()._audit(actor, 'report_notes', key, `${notes.length} characters`);
      return { saved: true };
    },

    // Read the roster tab from Google and apply it.
    async rosterSync({ actor }) {
      requirePermission(actor, 'dataOps');
      const spreadsheetId = env.ROSTER_SPREADSHEET_ID || '';
      const worksheet = env.ROSTER_WORKSHEET || 'DATA ALPFA Audit 26-27';
      return applyRoster(actor, { via: 'google', spreadsheetId, worksheet }, async () => {
        const grid = await getGoogle().getValues(spreadsheetId, worksheet);
        return I.toTable(grid, I.detectHeaderRow(grid));
      });
    },

    // Same as rosterSync, but from a file an officer uploaded (CSV/Excel export of the tab).
    // dryRun: true returns the plan without writing anything.
    async rosterUpload({ actor, body }) {
      requirePermission(actor, 'dataOps');
      const table = checkTable(body.table);
      const rosterId = env.ROSTER_ID || '2026-27';
      if (body.dryRun) {
        const plan = R.reconcileRoster(table, await store().loadMembers(), { rosterId });
        if (plan.problems.length) throw new Invalid('Column check failed: ' + plan.problems.join(' '));
        const pick = a => plan.rows.filter(r => r.action === a);
        return {
          dryRun: true, summary: plan.summary, sensitive: plan.sensitive, ignored: plan.ignored,
          create: pick('create').map(r => ({ row: r.rowNumber, name: r.name })),
          update: pick('update').map(r => ({ row: r.rowNumber, name: r.name, fields: r.changes.map(c => c.field) })),
          problems: pick('problem').map(r => ({ row: r.rowNumber, name: r.name, message: r.message })),
          missing: plan.missing.map(m => ({ name: m.name })),
        };
      }
      return applyRoster(actor, { via: 'upload', fileName: I.toText(body.fileName).slice(0, 200) }, async () => table);
    },

    // Upload import: the browser sends the parsed table and mapping; the server
    // re-runs the analysis against the live directory, so it never trusts client results.
    async importCommit({ actor, body }) {
      requirePermission(actor, 'dataOps');
      const t = body.table || {};
      if (!Array.isArray(t.headers) || !Array.isArray(t.rows) || t.headers.length > 100) throw new Invalid('Malformed table');
      if (t.rows.length > MAX_ROWS) throw new Invalid(`Too many rows (limit ${MAX_ROWS}).`);
      const s = store();
      const d = getDb();
      const [members, eventsSnap] = await Promise.all([s.loadMembers(), d.collection('events').get()]);
      const events = eventsSnap.docs.map(x => Object.assign({ id: x.id }, x.data()));
      if (body.eventId && !events.some(e => e.id === body.eventId)) throw new Invalid('Unknown event');
      const map = Object.assign(I.autoMap(t.headers), body.mapping || {});
      const problems = I.mappingProblems(map);
      if (problems.length) throw new Invalid(problems.join(' '));
      const sourceKey = I.normKey(body.sourceLabel || body.fileName || 'upload') || 'upload';
      const analysis = I.analyze({ headers: t.headers, rows: t.rows, firstDataRow: Number(t.firstDataRow) || 2 }, map,
        { members, events, defaultEventId: body.eventId || '', sourceKey, existing: { fingerprints: new Set(), credits: new Set() } });
      return s.commitImport(actor, { analysis, sourceKey, sourceLabel: I.toText(body.sourceLabel), fileName: I.toText(body.fileName), eventId: body.eventId || null, trigger: 'upload' });
    },

    async reviewResolve({ actor, body }) {
      return store().resolveReview(actor, I.toText(body.itemId), I.toText(body.memberId), { remember: body.remember !== false, note: I.toText(body.note) });
    },

    async pointsAward({ actor, body }) {
      return store().awardPoints(actor, { awardId: I.toText(body.awardId), memberId: I.toText(body.memberId), categoryId: I.toText(body.categoryId), quantity: body.quantity, reason: body.reason });
    },

    async pointsDock({ actor, body }) {
      return store().dockPoints(actor, { memberId: I.toText(body.memberId), eventId: I.toText(body.eventId), amount: body.amount, reason: body.reason });
    },

    /* Event page data beyond the dashboard: who signed up, deductions with their reasons, and
       (Executive only) uploaded feedback. Internal Relations gets the sign-ups and deductions to dock points. */
    async eventDetail({ actor, body }) {
      if (!P.can(actor, 'eventInsights') && !P.can(actor, 'dockPoints')) requirePermission(actor, 'eventInsights');
      const d = getDb(), eventId = I.toText(body.eventId);
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(eventId)) throw new Invalid('Bad event');
      const ev = await d.doc(`events/${eventId}`).get();
      if (!ev.exists) throw new Invalid('Event not found');
      const [rs, ded, fb] = await Promise.all([
        d.collection('rsvps').where('eventId', '==', eventId).get(),
        d.collection('points').where('eventId', '==', eventId).where('source', '==', 'deduction').get(),
        P.can(actor, 'eventInsights') ? d.collection('feedback').where('eventId', '==', eventId).get() : null,
      ]);
      return plain({
        rsvp: ev.get('rsvp') || null,
        signedUp: rs.docs.map(x => x.get('memberId')),
        deductions: ded.docs.map(x => Object.assign({ id: x.id }, pick(x.data(), ['memberId', 'points', 'reason', 'signedUp', 'awardedByEmail', 'editedByEmail', 'createdAt']))),
        feedback: fb ? fb.docs.map(x => Object.assign({ id: x.id }, pick(x.data(), ['fileName', 'kind', 'data', 'uploadedByEmail', 'uploadedAt', 'responses']))) : null,
      });
    },

    /* Feedback for an event, read in the browser from CSV, Excel, PDF or text. Only the
       responses or text are stored (not the file), size-limited to fit one Firestore document. */
    async feedbackUpload({ actor, body }) {
      requirePermission(actor, 'eventInsights');
      const d = getDb(), eventId = I.toText(body.eventId), kind = I.toText(body.kind);
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(eventId) || !(await d.doc(`events/${eventId}`).get()).exists) throw new Invalid('Event not found');
      if (!['csv', 'xlsx', 'pdf', 'txt'].includes(kind)) throw new Invalid('Upload a CSV, Excel, PDF or text file.');
      const clip = (v, n) => I.toText(v).slice(0, n);
      let data;
      if (kind === 'pdf' || kind === 'txt') {
        const text = String(body.text || '').slice(0, 400_000);
        if (!text.trim()) throw new Invalid('No text found in that file. Scanned PDFs (pictures of pages) can’t be read; export the responses as CSV instead.');
        data = { text };
      } else {
        const headers = Array.isArray(body.headers) ? body.headers.slice(0, 60).map(h => clip(h, 200)) : [];
        const rows = Array.isArray(body.rows) ? body.rows.slice(0, 1500).filter(Array.isArray).map(r => r.slice(0, 60).map(c => clip(c, 1000))) : [];
        if (!headers.length || !rows.length) throw new Invalid('That file has no responses.');
        data = { headers, rows };
      }
      const json = JSON.stringify(data);
      if (Buffer.byteLength(json) > 900_000) throw new Invalid('That file is too large to store (about 900 KB of text). Remove columns you don’t need, or split it.');
      const ref = await d.collection('feedback').add({ eventId, fileName: clip(body.fileName, 200), kind, data: json, responses: data.rows ? data.rows.length : null,
        uploadedBy: actor.uid, uploadedByEmail: actor.email || '', uploadedAt: FieldValue.serverTimestamp() });
      await store()._audit(actor, 'feedback_uploaded', ref.id, `${clip(body.fileName, 200)} · ${eventId}`);
      return { id: ref.id, responses: data.rows ? data.rows.length : null };
    },

    async feedbackDelete({ actor, body }) {
      requirePermission(actor, 'eventInsights');
      const ref = getDb().doc(`feedback/${I.toText(body.id)}`);
      const snap = await ref.get();
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(I.toText(body.id)) || !snap.exists) throw new Invalid('Not found');
      await ref.delete();
      await store()._audit(actor, 'feedback_deleted', ref.id, `${snap.get('fileName')} · ${snap.get('eventId')}`);
      return { deleted: true };
    },

    async pointsDockEdit({ actor, body }) {
      return store().editDeduction(actor, I.toText(body.id), { amount: body.amount, reason: body.reason });
    },

    /* A member's portfolio for Executive and Internal Relations: every point record with its
       reason (attendance, manual awards, deductions) and the events they signed up for. */
    async memberDetail({ actor, body }) {
      requirePermission(actor, 'memberProfiles');
      const d = getDb(), memberId = I.toText(body.memberId);
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(memberId)) throw new Invalid('Bad member');
      const m = await d.doc(`members/${memberId}`).get();
      if (!m.exists) throw new Invalid('Member not found');
      const [pts, rs] = await Promise.all([d.collection('points').where('memberId', '==', memberId).get(), d.collection('rsvps').where('memberId', '==', memberId).get()]);
      return plain({
        member: Object.assign({ id: memberId }, pick(m.data(), MEMBER_FIELDS.concat(P.can(actor, 'viewContacts') ? CONTACT_FIELDS : []))),
        points: pts.docs.map(x => Object.assign({ id: x.id }, pick(x.data(), ['eventId', 'categoryId', 'points', 'source', 'reason', 'quantity', 'awardedByEmail', 'editedByEmail', 'createdAt', 'editedAt']))),
        signedUp: rs.docs.map(x => x.get('eventId')),
      });
    },

    async pointsRevoke({ actor, body }) {
      return store().revokeAward(actor, I.toText(body.id), { note: I.toText(body.note) });
    },

    async reviewDismiss({ actor, body }) {
      return store().dismissReview(actor, I.toText(body.itemId), { note: I.toText(body.note) });
    },

    async correctionDecide({ actor, body }) {
      return store().decideCorrection(actor, I.toText(body.id), body.decision, { note: I.toText(body.note), eventId: body.eventId || null });
    },

    /* Weekly backup (GitHub Action, CRON_SECRET only). No collection: the list of collections to
       copy (and an audit entry). With a collection: one page of it, continuing after `after`. */
    async backupExport({ actor, body }) {
      const d = getDb(), names = await Backup.listCollections(d);
      const collection = I.toText(body.collection);
      if (!collection) {
        await d.collection('audit').add({ at: FieldValue.serverTimestamp(), by: actor.uid, action: 'backup_exported', target: 'all', detail: `${names.length} collections` });
        return { collections: names, at: now().toISOString() };
      }
      if (!names.includes(collection)) throw new Invalid('Unknown collection');
      const after = body.after == null ? null : I.toText(body.after);
      return Backup.exportPage(d, collection, after);
    },

    // Executive sets the complete list of a person's roles (an empty list = general member).
    async setRoles({ actor, body }) {
      requirePermission(actor, 'manageRoles');
      const roles = Array.isArray(body.roles) ? body.roles.map(String) : null;
      if (!roles) throw new Invalid('Choose the roles to give (or none).');
      const unknown = roles.filter(r => !P.ROLE_IDS.includes(r));
      if (unknown.length) throw new Invalid('Unknown role: ' + unknown.join(', '));
      const email = I.normalizeEmail(body.email).value;
      if (!email) throw new Invalid('Enter their email.', { email: 'Required' });
      const user = await getAuth().getUserByEmail(email).catch(() => null);
      if (!user) {
        // Not signed in yet: keep the roles for their first sign-in (session above applies them).
        const ref = getDb().doc(`roleInvites/${email}`), after = P.normalizeRoles(roles);
        const old = await ref.get(), prior = old.exists ? P.normalizeRoles(old.get('roles') || []) : [];
        if (after.length) await ref.set({ roles: after, by: actor.uid, byEmail: actor.email || '', at: FieldValue.serverTimestamp() });
        else await ref.delete();
        await store()._audit(actor, after.length ? 'roles_invited' : 'roles_invite_removed', email, `${old.exists ? 'invited' : 'none'} → ${after.join(',') || 'member'}`);
        // nobody to tell when an invitation they never received is withdrawn
        const mail = prior.length && !after.length ? { emailed: false } : await notify(actor, { to: email, before: prior, after, pending: true });
        return Object.assign({ uid: null, email, roles: after, pending: true, revoked: false }, mail);
      }
      if (user.uid === actor.uid && !roles.includes('executive')) throw new Invalid('You can’t remove your own Executive role. Ask another Executive.');
      await getDb().doc(`roleInvites/${email}`).delete();   // roles set directly replace any earlier invitation
      const res = await store().setRoles(actor, user.uid, roles);
      const mail = await notify(actor, { to: user.email || email, before: res.before, after: res.after, pending: false });
      return Object.assign({ uid: user.uid, email, roles: res.after, revoked: res.revoked }, mail);
    },

    // Everyone who holds at least one role, for the Roles panel.
    async listRoles({ actor }) {
      requirePermission(actor, 'manageRoles');
      const people = [];
      let pageToken;
      do {
        const page = await getAuth().listUsers(1000, pageToken);
        page.users.forEach(u => {
          const roles = P.rolesFromClaims(u.customClaims);
          if (roles.length) people.push({ uid: u.uid, email: u.email || '', name: u.displayName || '', roles });
        });
        pageToken = page.pageToken;
      } while (pageToken);
      const invites = await getDb().collection('roleInvites').get();
      invites.docs.forEach(d => { if (!people.some(x => x.email.toLowerCase() === d.id)) people.push({ uid: null, email: d.id, name: '', roles: P.normalizeRoles(d.get('roles') || []), pending: true }); });
      return { people: people.sort((x, y) => x.email.localeCompare(y.email)) };
    },
  };

  async function handle(name, req, res) {
    try {
      if (!Object.prototype.hasOwnProperty.call(routes, name)) return send(res, 404, { error: 'No such route.' });
      if (name === 'cronSync') {
        if (req.method !== 'POST' && req.method !== 'GET') return send(res, 405, { error: 'Use POST.' });
        cronAuthorized(req);
        return send(res, 200, await routes.cronSync({ actor: SYSTEM, body: {} }));
      }
      if (name === 'backupExport') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
        cronAuthorized(req);
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        return send(res, 200, await routes.backupExport({ actor: BACKUP, body }));
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
      if (limiter) limiter.checkIp(clientIp(req));
      await checkApp(req);
      const actor = await actorFrom(req);
      if (limiter) limiter.checkUser(actor.uid, name);
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      return send(res, 200, await routes[name]({ actor, body }));
    } catch (e) {
      if (e.code === 'rate_limited') { res.setHeader('Retry-After', String(e.retryAfter)); return send(res, 429, { error: e.message }); }
      const status = e.code === 'unauthorized' ? 401 : e.code === 'forbidden' || e instanceof Forbidden ? 403 : e.code === 'invalid' || e instanceof Invalid || e instanceof SyntaxError ? 400 : e.code === 'unconfigured' ? 503 : 500;
      if (status === 500) console.error(e);
      return send(res, status, { error: status === 500 ? 'Something went wrong on the server.' : e.message, fields: e.fields || undefined });
    }
  }

  return { routes, handle, actorFrom };
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
