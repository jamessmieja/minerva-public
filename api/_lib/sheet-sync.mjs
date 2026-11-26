// Minerva · HOA spreadsheet sync (server only)
//
// Reads every event tab of the HOA spreadsheet and imports new sign-ins.
//   - A tab Minerva hasn't seen becomes a "new tab" with a suggested event
//     (name, date, points category). Nothing is credited until Internal
//     Relations confirms it once; after that, every sync imports its new rows.
//   - Unchanged tabs are skipped by content hash, so an hourly run that finds
//     nothing new costs a few dozen Firestore reads (the free plan allows 50k/day).
//   - Credit goes through store.commitImport, the same duplicate-safe path as
//     uploads: one attendance per member per event, one write per sign-in.
//   - Name-only lists never credit on their own: matches go to the review queue.
//   - The "HOA Fall 26" tab is the spreadsheet's own tally; after an import
//     Minerva compares its totals with it and records any differences.
import { createRequire } from 'node:module';
import { Invalid } from './firebase-store.mjs';
import { rebuild } from './snapshot.mjs';

const require = createRequire(import.meta.url);
require('../../data-admin/js/ingest.js');
require('../../data-admin/js/sheet-tabs.js');
const I = globalThis.MinervaIngest;
const T = globalThis.MinervaSheetTabs;

export const DEFAULT_SPREADSHEET_ID = '';   // set HOA_SPREADSHEET_ID / ROSTER_SPREADSHEET_ID
const BUDGET_MS = 45_000;   // stay inside Vercel's 60 s limit; anything left waits for the next run

export function sheetConfig(env = {}) {
  return {
    spreadsheetId: env.HOA_SPREADSHEET_ID || env.ROSTER_SPREADSHEET_ID || DEFAULT_SPREADSHEET_ID,
    rosterTab: env.ROSTER_WORKSHEET || 'DATA ALPFA Audit 26-27',
    hoaTab: env.HOA_WORKSHEET || 'HOA Fall 26',
  };
}

const listSummary = lists => (lists || []).map(l => ({ heading: l.heading, names: l.names.length, missing: l.missing }));

// Compares Minerva's points with the TOTAL column of the HOA tab, matching people by UT EID, then email.
export function compareWithHoa(grid, members, totals) {
  const head = I.detectHeaderRow(grid);
  const headers = (grid[head] || []).map(h => I.normKey(h));
  const col = test => headers.findIndex(test);
  const iName = col(h => h === 'name'), iEmail = col(h => h.includes('email')), iEid = col(h => h === 'uteid' || h === 'eid'), iTotal = col(h => h === 'total');
  if (iName < 0 || iTotal < 0) return { ok: false, reason: 'The HOA tab needs Name and TOTAL columns.' };
  const byEid = new Map(), byEmail = new Map();
  members.forEach(m => {
    const e = I.normalizeEid(m.eid).value; if (e) byEid.set(e, m);
    (m.emails || []).forEach(x => byEmail.set(I.normalizeEmail(x).value, m));
  });
  const out = { ok: true, compared: 0, matching: 0, mismatches: [], notFound: 0 };
  for (const row of grid.slice(head + 1)) {
    const name = I.toText(row[iName]);
    const sheet = Number(I.toText(row[iTotal]).replace(/,/g, ''));
    if (!name || !Number.isFinite(sheet)) continue;
    const m = (iEid >= 0 && byEid.get(I.normalizeEid(row[iEid]).value)) || (iEmail >= 0 && byEmail.get(I.normalizeEmail(row[iEmail]).value));
    if (!m) { out.notFound++; continue; }
    const minerva = totals.get(m.id) || 0;
    out.compared++;
    if (minerva === sheet) out.matching++;
    else out.mismatches.push({ name: m.name, sheet, minerva });
  }
  out.mismatches.sort((a, b) => Math.abs(b.sheet - b.minerva) - Math.abs(a.sheet - a.minerva));
  out.mismatches = out.mismatches.slice(0, 100);
  return out;
}

export function createSheetSync({ getDb, getGoogle, store, env = {}, now = () => new Date(), acquireLock }) {
  const cfg = sheetConfig(env);
  const tabRef = gid => getDb().doc(`sheetTabs/${gid}`);

  /* A sign-up (RSVP) tab: match each row to a paid member and record that they signed up.
     Never credits attendance or points. Rows that don't match a member are only counted. */
  async function importRsvps(tab, grid, info, ctx) {
    if (info.kind !== 'form') throw new Invalid('Sign-up lists must be form responses (a header row with names and emails, EIDs or phones).');
    const eventId = tab.eventIds[0];
    const analysis = I.analyze(I.toTable(grid, info.headerRow), info.map, { members: ctx.members, events: ctx.events, defaultEventId: eventId,
      sourceKey: 'rsvp:' + tab.gid, existing: { fingerprints: new Set(), credits: new Set() } });
    const ids = [...new Set(analysis.rows.filter(x => x.status === 'ready' && x.match && x.match.memberId).map(x => x.match.memberId))];
    for (let i = 0; i < ids.length; i += 400) {
      const batch = getDb().batch();
      ids.slice(i, i + 400).forEach(memberId => batch.set(getDb().doc(`rsvps/${eventId}__${memberId}`), { eventId, memberId, source: 'sheet:' + tab.gid, updatedAt: now() }, { merge: true }));
      await batch.commit();
    }
    const unmatched = analysis.rows.filter(x => x.status === 'unmatched' || x.status === 'review').length;
    await getDb().doc(`events/${eventId}`).set({ rsvp: { matched: ids.length, unmatched, total: analysis.summary.total - analysis.summary.duplicate, at: now() } }, { merge: true });
    return { processed: analysis.summary.total, rsvps: ids.length, attendance: 0, points: 0, review: 0, unmatched, duplicates: analysis.summary.duplicate, failed: analysis.summary.error };
  }

  async function importTab(actor, tab, grid, info, ctx) {
    if (tab.role === 'rsvp') return importRsvps(tab, grid, info, ctx);
    const sourceKey = 'sheet:' + tab.gid;
    const counts = { processed: 0, attendance: 0, points: 0, review: 0, unmatched: 0, duplicates: 0, failed: 0 };
    const add = c => Object.keys(counts).forEach(k => { counts[k] += c[k] || 0; });
    if (info.kind === 'form') {
      const table = I.toTable(grid, info.headerRow);
      const analysis = I.analyze(table, info.map, { members: ctx.members, events: ctx.events, defaultEventId: tab.eventIds[0], sourceKey,
        existing: { fingerprints: new Set(), credits: new Set() } });
      add((await store.commitImport(actor, { analysis, sourceKey, sourceLabel: tab.title, eventId: tab.eventIds[0], trigger: 'sync' })).counts);
    } else if (info.kind === 'names') {
      if (info.lists.length > tab.eventIds.length) throw new Invalid(`This tab now has ${info.lists.length} lists but was confirmed with ${tab.eventIds.length}. Ignore it and confirm it again.`);
      for (let i = 0; i < info.lists.length; i++) {
        const analysis = T.nameListAnalysis(info.lists[i], { eventId: tab.eventIds[i], members: ctx.members, sourceKey: sourceKey + ':' + i });
        if (!analysis.rows.length) continue;
        add((await store.commitImport(actor, { analysis, sourceKey: sourceKey + ':' + i, sourceLabel: `${tab.title}${info.lists[i].heading ? ' · ' + info.lists[i].heading : ''}`, eventId: tab.eventIds[i], trigger: 'sync' })).counts);
      }
    }
    return counts;
  }

  /* After an import or other change: one read of everything (snapshot.mjs) rebuilds
     - stats/standings: every paid member's total, sorted, with no names or ids, so a member's
       portal can show "#12 of 118" and the chapter median without reading anyone's records;
     - the dashboard's copy of the chapter data;
     then sources/hoaCheck: the comparison with the HOA tab, when the tab exists. */
  async function afterImport(grid, ctx) {
    const { points } = await rebuild(getDb(), { now });
    const totals = new Map();
    points.forEach(p => totals.set(p.memberId, (totals.get(p.memberId) || 0) + (p.points || 0)));
    if (!grid) return null;
    const res = compareWithHoa(grid, ctx.members, totals);
    await getDb().doc('sources/hoaCheck').set(Object.assign({ checkedAt: now(), tab: cfg.hoaTab }, res));
    return res;
  }

  /* opts.gid: sync one tab only (after IR confirms it). opts.checkHoa: compare even if nothing changed. */
  async function sync(actor, opts = {}) {
    const started = Date.now();
    const lock = await acquireLock('sheets', actor);
    if (!lock) return { skipped: true, reason: 'A spreadsheet sync is already running. Try again in a minute.' };
    const src = getDb().doc('sources/sheets');
    await src.set({ kind: 'sheets', spreadsheetId: cfg.spreadsheetId, lastAttemptAt: now(), lastTrigger: opts.trigger || 'manual' }, { merge: true });
    const result = { newTabs: [], imported: [], unchanged: 0, waiting: 0, deferred: 0, errors: [], counts: { attendance: 0, points: 0, review: 0, unmatched: 0 } };
    try {
      const google = getGoogle();
      const ss = await google.getSpreadsheet(cfg.spreadsheetId);
      const known = new Map((await getDb().collection('sheetTabs').get()).docs.map(d => [d.id, Object.assign({ gid: d.id }, d.data())]));
      const eventTabs = ss.worksheets.filter(w => w.name !== cfg.rosterTab && w.name !== cfg.hoaTab)
        .filter(w => opts.gid == null || String(w.id) === String(opts.gid))
        .filter(w => (known.get(String(w.id)) || {}).status !== 'ignored');
      const hasHoa = ss.worksheets.some(w => w.name === cfg.hoaTab);
      const grids = await google.batchGetValues(cfg.spreadsheetId, eventTabs.map(w => w.name).concat(hasHoa ? [cfg.hoaTab] : []));
      const hoaGrid = hasHoa ? grids[eventTabs.length] : null;
      const ctx = {};
      const loadCtx = async () => {
        if (!ctx.members) ctx.members = await store.loadMembers();
        if (!ctx.events) ctx.events = (await getDb().collection('events').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
      };

      // confirmed tabs that changed longest ago go first, so a backlog clears fairly across runs
      const order = eventTabs.map((w, i) => ({ w, grid: grids[i], tab: known.get(String(w.id)) }))
        .sort((a, b) => ((a.tab && a.tab.lastImportAt && a.tab.lastImportAt.toMillis()) || 0) - ((b.tab && b.tab.lastImportAt && b.tab.lastImportAt.toMillis()) || 0));
      for (const { w, grid, tab } of order) {
        const gid = String(w.id);
        const info = T.classifyTab(grid);
        const hash = T.contentHash(grid);
        const seen = { gid, title: w.name, kind: info.kind, rows: info.rows || 0, lists: listSummary(info.lists), lastSeenAt: now() };
        if (!tab) {
          await tabRef(gid).set(Object.assign(seen, { status: 'new', suggestion: T.suggestEvent(w.name, grid, info), firstSeenAt: now() }));
          result.newTabs.push(w.name);
          continue;
        }
        if (tab.status !== 'confirmed') {
          const update = Object.assign({}, seen);
          if (tab.kind !== info.kind || !(tab.suggestion && tab.suggestion.date)) update.suggestion = T.suggestEvent(w.name, grid, info);
          if (tab.title !== w.name || tab.kind !== info.kind || tab.rows !== seen.rows) await tabRef(gid).set(update, { merge: true });
          result.waiting++;
          continue;
        }
        if (tab.hash === hash) { result.unchanged++; continue; }
        if (Date.now() - started > BUDGET_MS) { result.deferred++; continue; }
        try {
          await loadCtx();
          const counts = await importTab(actor, Object.assign({}, tab, { title: w.name }), grid, info, ctx);
          await tabRef(gid).set(Object.assign(seen, { hash, lastImportAt: now(), lastImport: counts, lastError: null }), { merge: true });
          result.imported.push({ title: w.name, role: tab.role || 'attendance', ...counts });
          ['attendance', 'points', 'review', 'unmatched'].forEach(k => { result.counts[k] += counts[k]; });
        } catch (e) {
          await tabRef(gid).set(Object.assign(seen, { lastError: e.message }), { merge: true });
          result.errors.push({ title: w.name, message: e.message });
        }
      }

      // points also change outside imports (review decisions, corrections, manual awards); those leave a marker
      const dirty = (await getDb().doc('sources/standingsDirty').get()).exists;
      if (result.imported.length || opts.checkHoa || dirty) {
        await loadCtx();
        result.hoa = await afterImport(hoaGrid, ctx);
      }
      await src.set({ lastSuccessAt: now(), lastError: null, lastResult: JSON.parse(JSON.stringify(result)) }, { merge: true });
      return result;
    } catch (e) {
      await src.set({ lastError: e.message }, { merge: true });
      throw e.code === 'invalid' ? e : new Invalid(e.message);
    } finally {
      await lock.delete().catch(() => {});
    }
  }

  /* IR's decision on a tab: confirm (creates the event or events, then imports), ignore, or restore. */
  async function decide(actor, body, writeEvent) {
    const gid = I.toText(body.gid);
    if (!/^\d{1,12}$/.test(gid)) throw new Invalid('Tab not found. Run a sync first.');
    const snap = await tabRef(gid).get();
    if (!snap.exists) throw new Invalid('Tab not found. Run a sync first.');
    const tab = Object.assign({ gid }, snap.data());
    if (body.action === 'ignore') {
      await tabRef(gid).set({ status: 'ignored', decidedBy: actor.uid, decidedAt: now() }, { merge: true });
      return { status: 'ignored' };
    }
    if (body.action === 'restore') {
      await tabRef(gid).set({ status: 'new', hash: null, decidedBy: actor.uid, decidedAt: now() }, { merge: true });
      return { status: 'new' };
    }
    if (body.action !== 'confirm') throw new Invalid('Unknown action');
    if (tab.status === 'confirmed') throw new Invalid('This tab is already confirmed.');
    if (tab.kind !== 'form' && tab.kind !== 'names') throw new Invalid('Minerva can’t read sign-ins from this tab yet. Ignore it, or fix its layout and sync again.');
    // a sign-up list: link it to an existing event, or create the event; nobody is credited from it
    if (body.role === 'rsvp') {
      if (tab.kind !== 'form') throw new Invalid('Sign-up lists must be form responses with emails, EIDs or phones.');
      let eventId = I.toText(body.eventId);
      if (eventId) { if (!(await getDb().doc(`events/${eventId}`).get()).exists) throw new Invalid('Choose an event.', { eventId: 'Not found' }); }
      else eventId = (await writeEvent(actor, { name: body.name, date: body.date, categoryId: body.categoryId, sheetGid: gid })).id;
      await tabRef(gid).set({ status: 'confirmed', role: 'rsvp', eventIds: [eventId], hash: null, confirmedBy: actor.uid, confirmedAt: now() }, { merge: true });
      const synced = await sync(actor, { gid, trigger: 'confirm' });
      return { status: 'confirmed', role: 'rsvp', eventIds: [eventId], synced };
    }
    const lists = tab.kind === 'names' ? tab.lists || [] : [{ heading: '' }];
    const eventIds = [];
    for (const l of lists) {
      const name = I.toText(body.name) + (lists.length > 1 && l.heading ? ' · ' + l.heading : '');
      eventIds.push((await writeEvent(actor, { name, date: body.date, categoryId: body.categoryId, sheetGid: gid })).id);
    }
    await tabRef(gid).set({ status: 'confirmed', eventIds, hash: null, confirmedBy: actor.uid, confirmedAt: now(),
      event: { name: I.toText(body.name), date: I.toText(body.date), categoryId: I.toText(body.categoryId) } }, { merge: true });
    const synced = await sync(actor, { gid, trigger: 'confirm' });
    return { status: 'confirmed', eventIds, synced };
  }

  return { sync, decide, config: cfg };
}

