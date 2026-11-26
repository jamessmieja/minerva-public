// Minerva · Firestore store (server only)
//
// Every write that matters happens here, with the Firebase Admin SDK, inside
// Firestore transactions. Duplicate prevention comes from document IDs:
//   attendance/{memberId}_{eventId}              one credit per member per event
//   points/{memberId}_{eventId}_attendance        one award per event
//   fingerprints/{fingerprint}                    one write per source record
//   memberKeys/eid:… | email:… | phone:…          one identifier → one member
// tx.create() fails if a document exists, and transactions re-run when a
// document they read changes, so retries and concurrent runs can't double-credit.
//
// Callers pass `actor` = the verified Firebase ID token ({ uid, roles, memberId }).
// What each role may do is defined once, in data-admin/js/permissions.js.
import { createRequire } from 'node:module';
import { FieldValue } from 'firebase-admin/firestore';
import { markDirty } from './snapshot.mjs';

const require = createRequire(import.meta.url);
require('../../data-admin/js/ingest.js');
require('../../data-admin/js/roster.js');
require('../../data-admin/js/permissions.js');
const I = globalThis.MinervaIngest;
const R = globalThis.MinervaRoster;
const P = globalThis.MinervaPermissions;

const BATCH = 20;
const LOCK_MS = 5 * 60 * 1000;

export class Forbidden extends Error { constructor(m) { super(m); this.code = 'forbidden'; } }
export class Invalid extends Error { constructor(m, fields) { super(m); this.code = 'invalid'; this.fields = fields || {}; } }

const NEEDS = {
  viewDashboards: 'Your role can’t see dashboards.',
  viewContacts: 'Your role can’t see members’ contact details.',
  dataOps: 'Only Internal Relations can run imports, roster syncs and the review queue.',
  manageEvents: 'Your role can’t create events.',
  decideCorrections: 'Your role can’t decide correction requests.',
  viewFinance: 'Only Executive and Finance can see financial data.',
  manageRoles: 'Only Executive can change roles.',
};
export function requirePermission(actor, permission) {
  if (!actor || !P.can(actor, permission)) throw new Forbidden(NEEDS[permission] || 'You don’t have access to that.');
  return actor;
}

const safeId = s => String(s).replace(/\//g, '_').slice(0, 1400);
const attId = (memberId, eventId) => `${memberId}_${eventId}`;

export class FirestoreStore {
  constructor(db, { auth = null, now = () => new Date() } = {}) {
    this.db = db;
    this.auth = auth;
    this.now = now;
  }

  /* ---------- credit (shared by every path) ---------- */
  async _readCredit(tx, memberId, eventId) {
    const att = this.db.doc(`attendance/${attId(memberId, eventId)}`);
    const pts = this.db.doc(`points/${attId(memberId, eventId)}_attendance`);
    const ev = this.db.doc(`events/${eventId}`);
    const [a, p, e] = await tx.getAll(att, pts, ev);
    return { att, pts, a, p, e };
  }
  _writeCredit(tx, r, c) {
    if (r.a.exists) return { created: false, points: 0 };
    if (!r.e.exists) throw new Invalid(`Unknown event ${c.eventId}`);
    const points = r.e.get('points') ?? 1;
    tx.create(r.att, { memberId: c.memberId, eventId: c.eventId, eventDate: r.e.get('date') || null, checkedInAt: c.checkedInAt || null,
      method: c.method, source: c.source, importRunId: c.runId || null, fingerprint: c.fingerprint || null, createdAt: FieldValue.serverTimestamp() });
    if (!r.p.exists) tx.create(r.pts, { memberId: c.memberId, eventId: c.eventId, points, reason: 'Event attendance', attendanceId: r.att.id, source: c.source, createdAt: FieldValue.serverTimestamp() });
    return { created: true, points: r.p.exists ? 0 : points };
  }

  async _audit(actor, action, target, detail) {
    await this.db.collection('audit').add({ at: FieldValue.serverTimestamp(), by: actor.uid, action, target, detail: detail || '' });
    await markDirty(this.db, action);   // every logged change can move dashboard numbers; the next load rebuilds them
  }

  /* ---------- imports ---------- */
  async commitImport(actor, opts) {
    requirePermission(actor, 'dataOps');
    const { analysis } = opts;
    const runRef = this.db.collection('importRuns').doc();
    const counts = { processed: analysis.summary.total, created: 0, duplicates: analysis.summary.duplicate, unmatched: 0, review: 0, failed: analysis.summary.error, attendance: 0, points: 0 };
    const errors = analysis.rows.filter(r => r.status === 'error').map(r => ({ row: r.rowNumber, name: r.values.name || '', message: [r.reason, r.detail].filter(Boolean).join(' · '), original: r.original, eventId: r.values.eventId || opts.eventId || null, resolvedBy: null }));
    await runRef.set({ trigger: opts.trigger || 'upload', sourceKey: opts.sourceKey, sourceLabel: opts.sourceLabel || '', sourceId: opts.sourceId || null,
      fileName: opts.fileName || '', eventId: opts.eventId || null, startedBy: actor.uid, startedAt: FieldValue.serverTimestamp(), status: 'running', counts, errors,
      sourceChanges: opts.sourceChanges || null });

    const writable = analysis.rows.filter(r => r.status === 'ready' || r.status === 'review' || r.status === 'unmatched');
    let status = 'succeeded', note = '';
    try {
      for (let i = 0, b = 0; i < writable.length; i += BATCH, b++) {
        if (opts.failAtBatch === b) throw new Error(`Simulated failure at batch ${b + 1}`);
        const t = await this._commitBatch(writable.slice(i, i + BATCH), runRef.id, opts.trigger || 'upload');
        Object.keys(t).forEach(k => { counts[k] += t[k]; });
      }
      if (counts.review || counts.unmatched || counts.failed) status = 'completed_with_issues';
    } catch (e) {
      status = counts.created > 0 ? 'partial' : 'failed';
      note = e.message;
    }
    const finishedAt = this.now();
    await runRef.update({ status, note, counts, finishedAt });
    await markDirty(this.db, 'import');
    if (status === 'succeeded' || status === 'completed_with_issues') {
      if (opts.trigger !== 'retry') await this.db.doc(`sources/${safeId(opts.sourceKey)}`).set({ lastSuccessAt: finishedAt, label: opts.sourceLabel || '' }, { merge: true });
    }
    return { id: runRef.id, status, note, counts, errors };
  }

  _commitBatch(rows, runId, trigger) {
    return this.db.runTransaction(async tx => {
      const t = { created: 0, duplicates: 0, review: 0, unmatched: 0, attendance: 0, points: 0 };
      const fpRefs = rows.map(r => this.db.doc(`fingerprints/${safeId(r.fingerprint)}`));
      const ready = rows.filter(r => r.status === 'ready');
      const attRefs = ready.map(r => this.db.doc(`attendance/${attId(r.match.memberId, r.values.eventId)}`));
      const evIds = [...new Set(ready.map(r => r.values.eventId))];
      const evRefs = evIds.map(id => this.db.doc(`events/${id}`));
      const snaps = (fpRefs.length + attRefs.length + evRefs.length) ? await tx.getAll(...fpRefs, ...attRefs, ...evRefs) : [];
      const fpSnap = snaps.slice(0, fpRefs.length);
      const attSnap = new Map(attRefs.map((ref, i) => [ref.path, snaps[fpRefs.length + i]]));
      const evSnap = new Map(evIds.map((id, i) => [id, snaps[fpRefs.length + attRefs.length + i]]));
      const takenFp = new Set(), takenAtt = new Set();

      rows.forEach((r, i) => {
        if (fpSnap[i].exists || takenFp.has(fpRefs[i].path)) { t.duplicates++; return; }
        takenFp.add(fpRefs[i].path);
        tx.create(fpRefs[i], { runId, at: FieldValue.serverTimestamp() });
        if (r.status === 'ready') {
          const ref = this.db.doc(`attendance/${attId(r.match.memberId, r.values.eventId)}`);
          if (attSnap.get(ref.path).exists || takenAtt.has(ref.path)) { t.duplicates++; return; }
          takenAtt.add(ref.path);
          const ev = evSnap.get(r.values.eventId);
          if (!ev.exists) throw new Invalid(`Unknown event ${r.values.eventId}`);
          const points = ev.get('points') ?? 1;
          tx.create(ref, { memberId: r.match.memberId, eventId: r.values.eventId, eventDate: ev.get('date') || null, checkedInAt: r.values.checkedIn ? r.values.checkedIn.iso : null,
            method: r.match.method, source: trigger, importRunId: runId, fingerprint: r.fingerprint, createdAt: FieldValue.serverTimestamp() });
          tx.create(this.db.doc(`points/${ref.id}_attendance`), { memberId: r.match.memberId, eventId: r.values.eventId, points, reason: 'Event attendance', attendanceId: ref.id, source: trigger, createdAt: FieldValue.serverTimestamp() });
          t.attendance++; t.created++; t.points += points;
        } else {
          tx.create(this.db.doc(`reviewItems/${safeId(r.fingerprint)}`), {
            runId, kind: r.status, status: 'pending', reason: r.reason, detail: r.detail || '', row: r.rowNumber, eventId: r.values.eventId,
            original: r.original, checkedInAt: r.values.checkedIn ? r.values.checkedIn.iso : null,
            values: { name: r.values.name, email: r.values.email, phone: r.values.phoneDisplay, phoneE164: r.values.phone, year: r.values.year },
            candidates: (r.match && r.match.candidates) || [], notes: [], createdAt: FieldValue.serverTimestamp() });
          t[r.status === 'review' ? 'review' : 'unmatched']++; t.created++;
        }
      });
      return t;
    });
  }

  /* ---------- officer review ---------- */
  async resolveReview(actor, itemId, memberId, { remember = true, note = '' } = {}) {
    requirePermission(actor, 'dataOps');
    const res = await this.db.runTransaction(async tx => {
      const itemRef = this.db.doc(`reviewItems/${itemId}`), memberRef = this.db.doc(`members/${memberId}`);
      const [item, member] = await tx.getAll(itemRef, memberRef);
      if (!item.exists) throw new Invalid('Review item not found');
      if (item.get('status') !== 'pending') throw new Invalid('This submission was already decided.');
      if (!member.exists) throw new Invalid('Choose a member from the directory.');
      const v = item.get('values') || {};
      const keys = remember ? [['email', v.email], ['phone', v.phoneE164]].filter(([, val]) => val && !(I.isSharedEmail(val))) : [];
      const keyRefs = keys.map(([kind, val]) => this.db.doc(`memberKeys/${kind}:${safeId(val)}`));
      const keySnaps = keyRefs.length ? await tx.getAll(...keyRefs) : [];
      const credit = await this._readCredit(tx, memberId, item.get('eventId'));
      // all reads done; writes below
      const out = this._writeCredit(tx, credit, { memberId, eventId: item.get('eventId'), checkedInAt: item.get('checkedInAt'), method: 'officer review', source: 'review', fingerprint: itemId });
      const added = [], skipped = [];
      keys.forEach(([kind, val], i) => {
        const owner = keySnaps[i].exists ? keySnaps[i].get('memberId') : null;
        if (!owner) {
          tx.create(keyRefs[i], { memberId, kind, value: val, source: 'review', reviewId: itemId, addedBy: actor.uid });
          tx.update(memberRef, { aliases: FieldValue.arrayUnion({ type: kind, value: val, addedBy: actor.uid, reviewId: itemId }) });
          added.push(`${kind} ${val}`);
        } else if (owner !== memberId) skipped.push(`${kind} ${val} belongs to another member`);
      });
      const decRef = this.db.collection('decisions').doc();
      tx.create(decRef, { kind: 'review', itemId, memberId, by: actor.uid, at: FieldValue.serverTimestamp(), note, credited: out.created, points: out.points, aliasesAdded: added, aliasesSkipped: skipped });
      tx.update(itemRef, { status: 'resolved', decisionId: decRef.id, resolvedMemberId: memberId, resolvedBy: actor.uid, resolvedAt: FieldValue.serverTimestamp() });
      return { decisionId: decRef.id, credited: out.created, points: out.points, aliasesAdded: added, aliasesSkipped: skipped };
    });
    await this._audit(actor, 'review_confirmed', itemId, res.credited ? `credited ${res.points}` : 'already credited');
    return res;
  }

  // IR decides a held sign-in shouldn't be credited (a guest, a test entry). Nothing is credited.
  async dismissReview(actor, itemId, { note = '' } = {}) {
    requirePermission(actor, 'dataOps');
    await this.db.runTransaction(async tx => {
      const ref = this.db.doc(`reviewItems/${itemId}`);
      const item = await tx.get(ref);
      if (!item.exists) throw new Invalid('Review item not found');
      if (item.get('status') !== 'pending') throw new Invalid('This submission was already decided.');
      const decRef = this.db.collection('decisions').doc();
      tx.create(decRef, { kind: 'dismiss', itemId, by: actor.uid, at: FieldValue.serverTimestamp(), note });
      tx.update(ref, { status: 'dismissed', decisionId: decRef.id, resolvedBy: actor.uid, resolvedAt: FieldValue.serverTimestamp() });
    });
    await this._audit(actor, 'review_dismissed', itemId, note);
    return { status: 'dismissed' };
  }

  /* ---------- manual point awards ----------
     Points that don't come from a sign-in (fundraising shifts, PMP/WOA sign-ups, IM support).
     Each award is its own document in points/, so every total everywhere includes it, and
     carries who gave it, when, and why. awardId comes from the browser, so a double-click or
     a retried request can never award twice (create() fails if it exists). */
  async awardPoints(actor, { awardId, memberId, categoryId, quantity = 1, reason = '' }) {
    requirePermission(actor, 'dataOps');
    const fields = {};
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(awardId || ''))) throw new Invalid('Bad award id');
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) fields.quantity = 'Between 1 and 20.';
    if (I.toText(reason).length < 4) fields.reason = 'Say what it’s for.';
    if (!memberId) fields.memberId = 'Choose the member.';
    if (!categoryId) fields.categoryId = 'Choose the category.';
    if (Object.keys(fields).length) throw new Invalid('Fix the highlighted fields.', fields);
    const ref = this.db.doc(`points/manual_${awardId}`);
    const res = await this.db.runTransaction(async tx => {
      const [member, cat, existing] = await tx.getAll(this.db.doc(`members/${memberId}`), this.db.doc(`categories/${categoryId}`), ref);
      if (!member.exists) throw new Invalid('Choose a member from the directory.', { memberId: 'Not found' });
      if (!cat.exists) throw new Invalid('Choose a points category.', { categoryId: 'Not found' });
      if (existing.exists) return { id: ref.id, points: existing.get('points'), duplicate: true };
      const points = (cat.get('points') || 0) * qty;
      tx.create(ref, { memberId, eventId: null, categoryId, quantity: qty, points, reason: I.toText(reason).slice(0, 300), source: 'manual',
        awardedBy: actor.uid, awardedByEmail: actor.email || '', createdAt: FieldValue.serverTimestamp() });
      return { id: ref.id, points, memberName: member.get('name'), categoryName: cat.get('name'), duplicate: false };
    });
    if (!res.duplicate) {
      await this._audit(actor, 'points_awarded', ref.id, `${res.points} pts · ${categoryId} ×${qty} → ${memberId} · ${I.toText(reason)}`);
      await markDirty(this.db, 'award');
    }
    return res;
  }

  /* Docks points from a member who signed up for an event and didn't come. Only possible when
     they're on the event's sign-up list and have no attendance for it, once per member per event
     (the document id), with a reason the member sees in their portal. */
  async dockPoints(actor, { memberId, eventId, amount, reason = '' }) {
    requirePermission(actor, 'dockPoints');
    const fields = {}, amt = Number(amount), why = I.toText(reason);
    if (!Number.isInteger(amt) || amt < 1 || amt > 100) fields.amount = 'Between 1 and 100 points.';
    if (why.length < 10) fields.reason = 'Tell the member why (at least 10 characters).';
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(String(memberId || '')) || !/^[A-Za-z0-9_-]{1,120}$/.test(String(eventId || ''))) throw new Invalid('Bad member or event');
    if (Object.keys(fields).length) throw new Invalid('Fix the highlighted fields.', fields);
    const ref = this.db.doc(`points/deduct_${memberId}_${eventId}`);
    const res = await this.db.runTransaction(async tx => {
      const [member, event, rsvp, att, existing] = await tx.getAll(this.db.doc(`members/${memberId}`), this.db.doc(`events/${eventId}`),
        this.db.doc(`rsvps/${eventId}__${memberId}`), this.db.doc(`attendance/${attId(memberId, eventId)}`), ref);
      if (!member.exists || !event.exists) throw new Invalid('Member or event not found.');
      if (att.exists) throw new Invalid(`${member.get('name')} attended ${event.get('name')}, so they can’t be docked for missing it.`);
      if (existing.exists) throw new Invalid(`${member.get('name')} was already docked ${-existing.get('points')} pts for ${event.get('name')}. Edit that deduction instead; a member can only be docked once per event.`);
      // signedUp records whether a sign-up list had them down for it (a no-show) or an officer docked them without one
      tx.create(ref, { memberId, eventId, categoryId: event.get('categoryId') || null, points: -amt, reason: why.slice(0, 300), source: 'deduction', signedUp: rsvp.exists,
        awardedBy: actor.uid, awardedByEmail: actor.email || '', createdAt: FieldValue.serverTimestamp() });
      return { id: ref.id, points: -amt, memberName: member.get('name'), eventName: event.get('name') };
    });
    await this._audit(actor, 'points_docked', ref.id, `−${amt} pts · ${res.memberName} · ${res.eventName} · ${why}`);
    await markDirty(this.db, 'dock');
    return res;
  }

  // Changes the amount or the reason of a deduction. The member sees the new reason; the change is logged.
  async editDeduction(actor, id, { amount, reason = '' }) {
    requirePermission(actor, 'dockPoints');
    const fields = {}, amt = Number(amount), why = I.toText(reason);
    if (!Number.isInteger(amt) || amt < 1 || amt > 100) fields.amount = 'Between 1 and 100 points.';
    if (why.length < 10) fields.reason = 'Tell the member why (at least 10 characters).';
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(String(id || ''))) throw new Invalid('Not found');
    if (Object.keys(fields).length) throw new Invalid('Fix the highlighted fields.', fields);
    const ref = this.db.doc(`points/${id}`);
    const before = await this.db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get('source') !== 'deduction') throw new Invalid('Only deductions can be edited here.');
      tx.update(ref, { points: -amt, reason: why.slice(0, 300), editedBy: actor.uid, editedByEmail: actor.email || '', editedAt: FieldValue.serverTimestamp() });
      return { points: snap.get('points'), reason: snap.get('reason') };
    });
    await this._audit(actor, 'points_dock_edited', id, `${-before.points} → ${amt} pts · “${before.reason}” → “${why}”`);
    await markDirty(this.db, 'dock-edit');
    return { id, points: -amt, reason: why };
  }

  // Removes a manual award or a deduction (attendance points are never removed this way). Logged in the audit trail.
  async revokeAward(actor, id, { note = '' } = {}) {
    if (!P.can(actor, 'dataOps') && !P.can(actor, 'dockPoints')) requirePermission(actor, 'dataOps');   // refuse before reading anything
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(String(id || ''))) throw new Invalid('Not found');
    const ref = this.db.doc(`points/${id}`);
    const snap = await ref.get();
    const kind = snap.exists ? snap.get('source') : null;
    if (kind !== 'manual' && kind !== 'deduction') throw new Invalid('Only manual awards and deductions can be removed here.');
    requirePermission(actor, kind === 'manual' ? 'dataOps' : 'dockPoints');
    await ref.delete();
    await this._audit(actor, kind === 'manual' ? 'points_award_removed' : 'points_dock_removed', id, `${snap.get('points')} pts from ${snap.get('memberId')} · ${snap.get('reason')}${note ? ' · ' + I.toText(note) : ''}`);
    await markDirty(this.db, 'revoke');
    return { removed: true };
  }

  /* ---------- correction requests ---------- */
  async decideCorrection(actor, id, decision, { note = '', eventId = null } = {}) {
    requirePermission(actor, 'decideCorrections');
    const res = await this.db.runTransaction(async tx => {
      const ref = this.db.doc(`corrections/${id}`);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Invalid('Request not found');
      if (snap.get('status') !== 'pending') throw new Invalid('This request was already decided.');
      const memberId = snap.get('memberId');
      if (decision === 'reject') {
        if (!I.toText(note)) throw new Invalid('Tell the member why.', { note: 'Required when rejecting' });
        tx.update(ref, { status: 'rejected', note, outcome: 'rejected', decidedBy: actor.uid, decidedAt: FieldValue.serverTimestamp() });
        return { status: 'rejected', outcome: 'rejected' };
      }
      if (decision !== 'approve') throw new Invalid('Unknown decision');
      const ev = eventId || snap.get('eventId');
      if (!ev) throw new Invalid('Pick which event to credit.', { eventId: 'Required' });
      const credit = await this._readCredit(tx, memberId, ev);
      const out = this._writeCredit(tx, credit, { memberId, eventId: ev, checkedInAt: snap.get('approxDate') + 'T00:00:00', method: 'correction request', source: 'correction', fingerprint: 'cor:' + id });
      const outcome = out.created ? `credited ${out.points} pt` : 'already credited (no new points)';
      tx.update(ref, { status: 'approved', eventId: ev, note, outcome, decidedBy: actor.uid, decidedAt: FieldValue.serverTimestamp() });
      return { status: 'approved', outcome };
    });
    await this._audit(actor, 'correction_' + decision, id, res.outcome);
    return res;
  }

  /* ---------- paid-member roster ---------- */
  async loadMembers() {
    const snap = await this.db.collection('members').get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  }

  // Applies a roster tab. Each row is its own transaction so one bad row can't block the rest.
  async syncRoster(actor, table, { rosterId }) {
    requirePermission(actor, 'dataOps');
    const plan = R.reconcileRoster(table, await this.loadMembers(), { rosterId });
    if (plan.problems.length) throw new Invalid('Column check failed: ' + plan.problems.join(' '));
    const result = { created: [], updated: [], problems: plan.rows.filter(r => r.action === 'problem').map(r => ({ row: r.rowNumber, name: r.name, message: r.message })), missing: plan.missing, sensitive: plan.sensitive };
    for (const r of plan.rows) {
      if (r.action !== 'create' && r.action !== 'update') continue;
      try {
        await this.db.runTransaction(async tx => {
          const memberRef = r.action === 'create' ? this.db.collection('members').doc() : this.db.doc(`members/${r.memberId}`);
          const emails = r.action === 'create' ? r.data.emails : (r.changes.find(c => c.field === 'emails') || { to: [] }).to;
          const eid = r.action === 'create' ? r.data.eid : (r.changes.find(c => c.field === 'eid') || {}).to;
          const keys = emails.map(e => `email:${e}`).concat(eid ? [`eid:${eid}`] : []);
          const keyRefs = keys.map(k => this.db.doc(`memberKeys/${safeId(k)}`));
          const snaps = keyRefs.length ? await tx.getAll(...keyRefs) : [];
          const clash = snaps.find(s => s.exists && s.get('memberId') !== memberRef.id);
          if (clash) throw new Invalid(`${clash.id.replace(':', ' ')} already belongs to another member`);
          snaps.forEach((s, i) => { if (!s.exists) tx.create(keyRefs[i], { memberId: memberRef.id, source: 'roster' }); });
          if (r.action === 'create') tx.create(memberRef, Object.assign({}, r.data, { aliases: [], rosterStatus: 'present', createdAt: FieldValue.serverTimestamp(), updatedBy: 'roster' }));
          else tx.update(memberRef, Object.assign(Object.fromEntries(r.changes.map(c => [c.field, c.to])), { updatedAt: FieldValue.serverTimestamp(), updatedBy: 'roster' }));
          (r.action === 'create' ? result.created : result.updated).push({ row: r.rowNumber, name: r.name, memberId: memberRef.id });
        });
      } catch (e) {
        if (e.code !== 'invalid') throw e;
        result.problems.push({ row: r.rowNumber, name: r.name, message: e.message });
      }
    }
    for (const m of plan.missing) await this.db.doc(`members/${m.memberId}`).update({ rosterStatus: 'missing' });
    await this._audit(actor, 'roster_synced', rosterId, `${result.created.length} added · ${result.updated.length} updated · ${result.problems.length} problems · ${result.missing.length} missing`);
    return result;
  }

  /* ---------- sign-in linking and roles (needs firebase-admin/auth) ---------- */
  // Called after a Google sign-in. Links the login to a member only on an exact,
  // non-shared email match; otherwise the account stays unlinked until an officer links it.
  async linkLogin(uid, email) {
    if (!this.auth) throw new Error('Auth not configured');
    const user = await this.auth.getUser(uid);
    const claims = user.customClaims || {};
    const e = I.normalizeEmail(email).value;
    let memberId = null;
    if (e && !I.isSharedEmail(e)) {
      const key = await this.db.doc(`memberKeys/${safeId('email:' + e)}`).get();
      memberId = key.exists ? key.get('memberId') : null;
    }
    const next = Object.assign({}, claims, { roles: P.rolesFromClaims(claims), memberId: memberId || claims.memberId || null });
    delete next.role;
    await this.auth.setCustomUserClaims(uid, next);
    return { linked: !!memberId, memberId };
  }

  // Replaces a person's roles. Removing any role also revokes their sessions,
  // so the server stops honouring the old access right away instead of at the
  // next hourly token refresh.
  async setRoles(actor, uid, roles) {
    requirePermission(actor, 'manageRoles');
    if (!this.auth) throw new Error('Auth not configured');
    const user = await this.auth.getUser(uid);
    const claims = user.customClaims || {};
    const before = P.rolesFromClaims(claims), after = P.normalizeRoles(roles);
    const next = Object.assign({}, claims, { roles: after });
    delete next.role;
    await this.auth.setCustomUserClaims(uid, next);
    const removed = before.filter(r => !after.includes(r));
    if (removed.length) await this.auth.revokeRefreshTokens(uid);
    await this._audit(actor, 'roles_set', uid, `${before.join(',') || 'member'} → ${after.join(',') || 'member'}`);
    return { before, after, revoked: removed.length > 0 };
  }
}
