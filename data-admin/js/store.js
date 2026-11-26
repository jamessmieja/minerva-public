/* Minerva · data store adapter
   The UI talks only to this interface. SampleStore keeps synthetic data in
   this browser's storage and enforces the same role checks the server will:
   every officer method calls _officer(), every member method is scoped to the
   signed-in member. A future SupabaseStore implements the same methods by
   calling server routes (which hold the service-role key and Google
   credentials) with Supabase RLS as a second line of defense. */
(function (root) {
  'use strict';

  const KEY = 'minerva.sample.v2';
  const SESSION_KEY = 'minerva.session.v2';
  const BATCH = 20;
  const clone = o => JSON.parse(JSON.stringify(o));
  const uid = p => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const nowIso = () => new Date().toISOString();

  class AccessError extends Error { constructor(msg) { super(msg); this.name = 'AccessError'; this.code = 'forbidden'; } }
  class ValidationError extends Error {
    constructor(msg, fields) { super(msg); this.name = 'ValidationError'; this.code = 'invalid'; this.fields = fields || {}; }
  }

  function browserStorage() {
    try { const t = '__m'; root.localStorage.setItem(t, t); root.localStorage.removeItem(t); return root.localStorage; }
    catch (e) { const mem = {}; return { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; }, memoryOnly: true }; }
  }

  function summarize(rows) {
    const s = { total: rows.length, ready: 0, review: 0, unmatched: 0, duplicate: 0, error: 0, warnings: 0, blank: 0 };
    rows.forEach(r => { s[r.status]++; if (r.status !== 'error' && r.issues.some(x => x.level !== 'error')) s.warnings++; });
    return s;
  }

  /* Stand-in for Google: reads the simulated spreadsheets kept in sample state.
     server/google-sheets.mjs has the same two methods against the real API. */
  class SampleGoogleClient {
    constructor(store) { this.store = store; this.failNext = null; this.latency = 0; }
    _sheet(id) {
      if (this.failNext) { const f = this.failNext; this.failNext = null; throw Object.assign(new Error(f), { status: 503 }); }
      const sh = this.store.state.remoteSheets[id];
      if (!sh) throw Object.assign(new Error('Minerva can’t open that spreadsheet. Share it with the sync account (Viewer) and check the link.'), { status: 403 });
      return sh;
    }
    async getSpreadsheet(id) {
      if (this.latency) await new Promise(r => setTimeout(r, this.latency));
      const sh = this._sheet(id);
      return { title: sh.title, worksheets: Object.keys(sh.worksheets).map(name => ({ name, rows: sh.worksheets[name].length })) };
    }
    async getValues(id, worksheet) {
      if (this.latency) await new Promise(r => setTimeout(r, this.latency));
      const sh = this._sheet(id);
      if (!sh.worksheets[worksheet]) throw Object.assign(new Error(`Worksheet “${worksheet}” no longer exists in this spreadsheet.`), { status: 400 });
      return clone(sh.worksheets[worksheet]);
    }
  }

  function parseSpreadsheetId(url) {
    const m = String(url || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{20,})/) || String(url || '').match(/^([a-zA-Z0-9-_]{30,})$/);
    return m ? m[1] : null;
  }

  class SampleStore {
    constructor(opts) {
      opts = opts || {};
      this.storage = opts.storage || browserStorage();
      this.memoryOnly = !!this.storage.memoryOnly;
      this.delay = opts.delay == null ? 140 : opts.delay;
      this.locks = new Set();
      this.state = this._load();
      if (!this.state) { this.state = root.MinervaSample.seedState(); this._save(); }
      this.google = opts.google || new SampleGoogleClient(this);
      this.sessionUserId = this.storage.getItem(SESSION_KEY) || 'usr_officer';
      if (!this.state.users.some(u => u.id === this.sessionUserId)) this.sessionUserId = 'usr_officer';
    }

    _load() { try { const s = this.storage.getItem(KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
    _save() { try { this.storage.setItem(KEY, JSON.stringify(this.state)); } catch (e) { this.memoryOnly = true; } }
    _wait() { return this.delay ? new Promise(r => setTimeout(r, this.delay)) : Promise.resolve(); }
    _audit(s, action, target, detail) { s.audit.unshift({ id: uid('aud'), at: nowIso(), by: this.currentUser().name, action, target, detail: detail || '' }); }

    /* ---------- session (sample sign-in; replaced by Supabase Auth) ---------- */
    currentUser() { return this.state.users.find(u => u.id === this.sessionUserId); }
    listSampleUsers() { return this.state.users.map(u => ({ id: u.id, name: u.name, role: u.role })); }
    signInAs(userId) {
      if (!this.state.users.some(u => u.id === userId)) throw new ValidationError('Unknown sample user');
      this.sessionUserId = userId;
      try { this.storage.setItem(SESSION_KEY, userId); } catch (e) { /* session just won't persist */ }
    }
    isOfficer() { return this.currentUser().role === 'officer'; }
    _officer() { if (!this.isOfficer()) throw new AccessError('Only officers can do that.'); return this.currentUser(); }
    _member() {
      const u = this.currentUser();
      if (!u.memberId) throw new AccessError('This account isn’t linked to a member record.');
      return u;
    }

    reset() { this._officer(); this.state = root.MinervaSample.seedState(); this._save(); }

    /* ---------- reference data ---------- */
    events() { return this.state.events.slice().sort((a, b) => a.date.localeCompare(b.date)); }
    eventById(id) { return this.state.events.find(e => e.id === id) || null; }

    getContext() {
      this._officer();
      return {
        members: this.state.members,
        events: this.state.events,
        existing: {
          fingerprints: new Set(Object.keys(this.state.fingerprints)),
          credits: new Set(this.state.attendance.map(a => a.key)),
        },
      };
    }

    lastSuccessfulSync(sourceKey) { this._officer(); return this.state.lastSync[sourceKey] || null; }
    listRuns() { this._officer(); return this.state.runs; }
    getRun(id) { this._officer(); return this.state.runs.find(r => r.id === id) || null; }
    listReviewQueue(status) { this._officer(); return this.state.reviewQueue.filter(x => !status || x.status === status); }
    listAudit() { this._officer(); return this.state.audit; }

    listSources() {
      this._officer();
      const by = {};
      this.state.runs.slice().reverse().forEach(r => {
        by[r.sourceKey] = { key: r.sourceKey, label: r.sourceLabel, lastRun: r, lastSync: this.state.lastSync[r.sourceKey] || null };
      });
      return Object.values(by).sort((a, b) => (b.lastRun.startedAt || '').localeCompare(a.lastRun.startedAt || ''));
    }

    /* ---------- credit: the single place attendance and points are written ----------
       unique(member, event) for attendance and unique(member, event, reason) for points,
       checked inside the same write. Every path (upload, sync, review, correction) uses it. */
    _credit(s, c) {
      const key = c.memberId + '|' + c.eventId;
      if (s.attendance.some(a => a.key === key)) return { created: false, points: 0 };
      const att = { id: uid('att'), key, memberId: c.memberId, eventId: c.eventId, checkedInAt: c.checkedInAt || null,
        importId: c.importId || null, fingerprint: c.fingerprint || null, method: c.method, source: c.source || 'import', createdAt: nowIso() };
      s.attendance.push(att);
      const ev = s.events.find(e => e.id === c.eventId);
      const pkey = key + '|attendance';
      let pts = 0;
      if (!s.points.some(p => p.key === pkey)) {
        pts = ev ? ev.points : 1;
        s.points.push({ id: uid('pts'), key: pkey, memberId: c.memberId, eventId: c.eventId, points: pts, reason: 'Event attendance',
          attendanceId: att.id, importId: c.importId || null, source: c.source || 'import', createdAt: nowIso() });
      }
      return { created: true, points: pts, attendanceId: att.id };
    }

    /* ---------- imports ----------
       Saves analyzed rows in batches. Each batch is all-or-nothing (one
       transaction), so a failure keeps every batch already saved. The source's
       last successful sync only moves when the whole run finishes. */
    async commitImport(opts, onProgress) {
      const user = this._officer();
      const { analysis } = opts;
      const trigger = opts.trigger || 'upload';
      const run = {
        id: uid('imp'), trigger, parentRunId: opts.parentRunId || null, sourceId: opts.sourceId || null,
        sourceKey: opts.sourceKey, sourceLabel: opts.sourceLabel, fileName: opts.fileName,
        fileType: opts.fileType, sheetName: opts.sheetName || '', eventId: opts.eventId,
        user: user.name, startedAt: nowIso(), finishedAt: null, status: 'running',
        counts: {
          processed: analysis.summary.total, created: 0, duplicates: analysis.summary.duplicate,
          unmatched: 0, review: 0, failed: analysis.summary.error, attendance: 0, points: 0,
        },
        errors: analysis.rows.filter(r => r.status === 'error').map(r => ({
          row: r.rowNumber, name: r.values.name, message: [r.reason, r.detail].filter(Boolean).join(' · '),
          original: r.original, eventId: r.values.eventId || opts.eventId, resolvedBy: null, resolvedAt: null, outcome: null,
        })),
        sourceChanges: opts.sourceChanges || null,
        note: '',
      };
      const writable = analysis.rows.filter(r => r.status === 'ready' || r.status === 'review' || r.status === 'unmatched');
      const batches = [];
      for (let i = 0; i < writable.length; i += BATCH) batches.push(writable.slice(i, i + BATCH));
      const failAt = opts.simulateFailure ? Math.floor(batches.length / 2) : -1; // halfway; immediately for a one-batch file

      try {
        for (let b = 0; b < batches.length; b++) {
          if (onProgress) onProgress(b, batches.length);
          await this._wait();
          if (b === failAt) throw new Error(`Connection lost while saving batch ${b + 1} of ${batches.length} (simulated)`);
          const next = clone(this.state);
          const tally = { created: 0, duplicates: 0, unmatched: 0, review: 0, attendance: 0, points: 0 };
          batches[b].forEach(r => this._apply(next, r, run, tally));
          this.state = next; this._save(); // commit
          Object.keys(tally).forEach(k => { run.counts[k] += tally[k]; });
        }
        if (onProgress) onProgress(batches.length, batches.length);
        const c = run.counts;
        run.status = c.review || c.unmatched || c.failed ? 'completed_with_issues' : 'succeeded';
        run.finishedAt = nowIso();
        if (trigger !== 'retry') this.state.lastSync[run.sourceKey] = run.finishedAt;
      } catch (e) {
        run.status = run.counts.created > 0 ? 'partial' : 'failed';
        run.note = e.message;
        run.finishedAt = nowIso();
      }
      this.state.runs.unshift(run);
      this._save();
      return clone(run);
    }

    _apply(s, r, run, t) {
      if (s.fingerprints[r.fingerprint]) { t.duplicates++; return; } // unique(source fingerprint)
      if (r.status === 'ready') {
        const res = this._credit(s, { memberId: r.match.memberId, eventId: r.values.eventId, checkedInAt: r.values.checkedIn ? r.values.checkedIn.iso : null,
          importId: run.id, fingerprint: r.fingerprint, method: r.match.method, source: run.trigger });
        if (!res.created) t.duplicates++;
        else { t.attendance++; t.created++; t.points += res.points; }
      } else {
        // held for an officer; unknown people are never added to the member directory
        s.reviewQueue.push({ id: uid('rev'), fingerprint: r.fingerprint, importId: run.id, eventId: r.values.eventId, status: 'pending', kind: r.status,
          reason: r.reason, detail: r.detail, row: r.rowNumber, sourceLabel: run.sourceLabel, original: r.original,
          checkedInAt: r.values.checkedIn ? r.values.checkedIn.iso : null,
          values: { name: r.values.name, email: r.values.email, phone: r.values.phoneDisplay, phoneE164: r.values.phone, year: r.values.year },
          candidates: (r.match && r.match.candidates) || [], notes: [], createdAt: nowIso() });
        t[r.status === 'review' ? 'review' : 'unmatched']++; t.created++;
      }
      s.fingerprints[r.fingerprint] = run.id;
    }

    /* Re-run one failed row, optionally with officer-corrected values.
       Goes through the same analysis and duplicate checks as a full import. */
    async retryFailedRow(runId, rowNumber, edits) {
      this._officer();
      const I = root.MinervaIngest;
      const run = this.state.runs.find(r => r.id === runId);
      if (!run) throw new ValidationError('Import not found');
      const err = run.errors.find(e => e.row === rowNumber);
      if (!err || !err.original) throw new ValidationError('This row can’t be retried from here.');
      if (err.resolvedBy) throw new ValidationError('This row was already retried successfully.');
      const original = Object.assign({}, err.original, edits || {});
      const keys = I.FIELDS.map(f => f.key).filter(k => k in original);
      const map = {}; I.FIELDS.forEach(f => { map[f.key] = keys.indexOf(f.key) >= 0 ? keys.indexOf(f.key) : null; });
      const table = { headers: keys, rows: [keys.map(k => original[k] == null ? '' : original[k])], firstDataRow: rowNumber };
      const ctx = Object.assign(this.getContext(), { defaultEventId: err.eventId || run.eventId, sourceKey: run.sourceKey });
      const analysis = I.analyze(table, map, ctx);
      const r = analysis.rows[0];
      if (!r) return { outcome: 'error', message: 'The row is empty.' };
      if (r.status === 'error') return { outcome: 'error', message: [r.reason, r.detail].filter(Boolean).join(' · ') };
      const sub = await this.commitImport({ analysis, sourceKey: run.sourceKey, sourceLabel: run.sourceLabel, fileName: run.fileName,
        fileType: run.fileType, sheetName: run.sheetName, eventId: run.eventId, trigger: 'retry', parentRunId: run.id });
      const fresh = this.state.runs.find(x => x.id === runId).errors.find(e => e.row === rowNumber);
      Object.assign(fresh, { resolvedBy: sub.id, resolvedAt: nowIso(), outcome: r.status, original });
      this._audit(this.state, 'retry_row', run.id + ' row ' + rowNumber, r.status);
      this._save();
      return { outcome: r.status, message: r.reason, runId: sub.id, run: sub };
    }

    errorReportRows(runId) {
      this._officer();
      const run = this.state.runs.find(r => r.id === runId);
      if (!run) return [];
      return run.errors.map(e => [e.row, e.name || '', e.message, e.resolvedBy ? 'Retried: ' + e.outcome : 'Open',
        ...root.MinervaIngest.FIELDS.map(f => (e.original && e.original[f.key]) || '')]);
    }

    /* ---------- member directory (officers) ---------- */
    listMembers(query) {
      this._officer();
      const q = root.MinervaIngest.normalizeName(query || '');
      const ql = String(query || '').trim().toLowerCase();
      const list = this.state.members.filter(m => !q && !ql ? true
        : root.MinervaIngest.normalizeName(m.name).includes(q) || (m.emails || []).some(e => e.includes(ql)) || (m.eid || '').includes(ql));
      return list.slice().sort((a, b) => a.name.localeCompare(b.name));
    }
    getMember(id) { this._officer(); return this.state.members.find(m => m.id === id) || null; }
    memberActivity(id) {
      this._officer();
      const att = this.state.attendance.filter(a => a.memberId === id);
      return { attendance: att.length, points: this.state.points.filter(p => p.memberId === id).reduce((n, p) => n + p.points, 0) };
    }

    saveMember(data) {
      const user = this._officer();
      const I = root.MinervaIngest;
      const fields = {};
      const name = I.toText(data.name);
      if (!name) fields.name = 'Name is required.';
      const emails = (Array.isArray(data.emails) ? data.emails : String(data.emails || '').split(/[\s,;]+/))
        .map(e => I.normalizeEmail(e)).filter(e => e.value);
      if (!emails.length) fields.emails = 'At least one email is required.';
      else if (emails.some(e => !e.valid)) fields.emails = 'Check the email format.';
      const phone = data.phone ? I.normalizePhone(data.phone) : { value: '', valid: true };
      if (data.phone && !phone.valid) fields.phone = 'Use a 10-digit US phone number.';
      const eid = data.eid ? I.normalizeEid(data.eid) : { value: '', valid: true };
      if (data.eid && !eid.valid) fields.eid = 'UT EIDs look like ab12345.';
      const others = this.state.members.filter(m => m.id !== data.id);
      const owner = (type, v) => others.find(m => type === 'email'
        ? (m.emails || []).includes(v) || (m.aliases || []).some(a => a.type === 'email' && a.value === v)
        : type === 'phone' ? I.normalizePhone(m.phone).value === v || (m.aliases || []).some(a => a.type === 'phone' && I.normalizePhone(a.value).value === v)
        : I.normalizeEid(m.eid).value === v);
      const clash = emails.map(e => owner('email', e.value)).find(Boolean);
      if (!fields.emails && clash) fields.emails = `That email already belongs to ${clash.name}.`;
      if (!fields.phone && phone.value && owner('phone', phone.value)) fields.phone = `That phone already belongs to ${owner('phone', phone.value).name}.`;
      if (!fields.eid && eid.value && owner('eid', eid.value)) fields.eid = `That EID already belongs to ${owner('eid', eid.value).name}.`;
      if (Object.keys(fields).length) throw new ValidationError('Fix the highlighted fields.', fields);

      const s = clone(this.state);
      const clean = {
        name: I.cleanDisplayName(name), emails: [...new Set(emails.map(e => e.value))], phone: phone.value ? phone.value.slice(2) : '',
        eid: eid.value, year: I.normalizeYear(data.year).value, major: I.toText(data.major), paid: !!data.paid,
        package: I.toText(data.package) || 'Semester', notes: I.toText(data.notes),
      };
      let member;
      if (data.id) {
        member = s.members.find(m => m.id === data.id);
        if (!member) throw new ValidationError('Member not found');
        const changed = Object.keys(clean).filter(k => JSON.stringify(member[k]) !== JSON.stringify(clean[k]));
        Object.assign(member, clean, { updatedAt: nowIso(), updatedBy: user.name });
        this._audit(s, 'member_updated', member.name, changed.join(', ') || 'no changes');
      } else {
        const n = s.members.reduce((mx, m) => Math.max(mx, parseInt(m.id.slice(4), 10) || 0), 0) + 1;
        member = Object.assign({ id: 'mem_' + String(n).padStart(3, '0'), aliases: [], createdAt: nowIso(), updatedAt: null, updatedBy: user.name }, clean);
        s.members.push(member);
        this._audit(s, 'member_added', member.name, clean.paid ? 'paid' : 'unpaid');
      }
      this.state = s; this._save();
      return clone(member);
    }

    /* ---------- review queue decisions (officers) ---------- */
    resolveReview(itemId, memberId, opts) {
      const user = this._officer();
      opts = opts || {};
      const I = root.MinervaIngest;
      const s = clone(this.state);
      const item = s.reviewQueue.find(x => x.id === itemId);
      if (!item) throw new ValidationError('Review item not found');
      if (item.status !== 'pending') throw new ValidationError('This submission was already decided.');
      const member = s.members.find(m => m.id === memberId);
      if (!member) throw new ValidationError('Choose a member from the directory.');
      const res = this._credit(s, { memberId, eventId: item.eventId, checkedInAt: item.checkedInAt, importId: item.importId,
        fingerprint: item.fingerprint, method: 'officer review', source: 'review' });

      // Remember the identifiers so the next import matches this person automatically.
      const added = [], skipped = [];
      if (opts.remember !== false) {
        const own = (type, v) => s.members.find(m => type === 'email'
          ? (m.emails || []).includes(v) || (m.aliases || []).some(a => a.type === 'email' && a.value === v)
          : I.normalizePhone(m.phone).value === v || (m.aliases || []).some(a => a.type === 'phone' && I.normalizePhone(a.value).value === v));
        [['email', item.values.email], ['phone', item.values.phoneE164]].forEach(([type, v]) => {
          if (!v) return;
          const o = own(type, v);
          if (!o) { member.aliases.push({ type, value: v, addedBy: user.name, at: nowIso(), reviewId: item.id }); added.push(type + ' ' + v); }
          else if (o.id !== member.id) skipped.push(`${type} ${v} belongs to ${o.name}`);
        });
      }
      const decision = { id: uid('dec'), kind: 'review', itemId, memberId, memberName: member.name, by: user.name, at: nowIso(),
        note: I.toText(opts.note), credited: res.created, points: res.points, aliasesAdded: added, aliasesSkipped: skipped,
        evidence: { reason: item.reason, submitted: item.values } };
      s.decisions.unshift(decision);
      Object.assign(item, { status: 'resolved', decisionId: decision.id, resolvedMemberId: memberId, resolvedAt: decision.at, resolvedBy: user.name });
      this._audit(s, 'review_confirmed', `${item.values.name || 'row ' + item.row} → ${member.name}`, res.created ? `credited ${res.points} pt` : 'already credited');
      this.state = s; this._save();
      return clone(decision);
    }

    leaveUnresolved(itemId, note) {
      const user = this._officer();
      const s = clone(this.state);
      const item = s.reviewQueue.find(x => x.id === itemId);
      if (!item || item.status !== 'pending') throw new ValidationError('Only pending submissions can take a note.');
      const text = root.MinervaIngest.toText(note);
      if (!text) throw new ValidationError('Add a short note for the next officer.', { note: 'Required' });
      item.notes.push({ by: user.name, at: nowIso(), text });
      this._audit(s, 'review_noted', item.values.name || 'row ' + item.row, text);
      this.state = s; this._save();
      return clone(item);
    }

    dismissReview(itemId, note) {
      const user = this._officer();
      const s = clone(this.state);
      const item = s.reviewQueue.find(x => x.id === itemId);
      if (!item || item.status !== 'pending') throw new ValidationError('This submission was already decided.');
      const decision = { id: uid('dec'), kind: 'review_dismissed', itemId, memberId: null, by: user.name, at: nowIso(), note: root.MinervaIngest.toText(note), credited: false, points: 0 };
      s.decisions.unshift(decision);
      Object.assign(item, { status: 'dismissed', decisionId: decision.id, resolvedAt: decision.at, resolvedBy: user.name });
      this._audit(s, 'review_dismissed', item.values.name || 'row ' + item.row, decision.note);
      this.state = s; this._save();
      return clone(decision);
    }

    /* ---------- Google Sheets / Forms sources (officers) ---------- */
    listGoogleSources() { this._officer(); return this.state.sources.slice(); }

    async checkGoogleSheet(url) {
      this._officer();
      const id = parseSpreadsheetId(url);
      if (!id) throw new ValidationError('Paste the full Google Sheets link (it contains /spreadsheets/d/…).', { url: 'Not a Google Sheets link' });
      try { return Object.assign({ spreadsheetId: id }, await this.google.getSpreadsheet(id)); }
      catch (e) { throw new ValidationError(e.message, { url: e.message }); }
    }

    connectGoogleSource(cfg) {
      const user = this._officer();
      const fields = {};
      const id = parseSpreadsheetId(cfg.url);
      if (!id) fields.url = 'Not a Google Sheets link';
      if (!cfg.worksheet) fields.worksheet = 'Pick a worksheet';
      if (!root.MinervaIngest.toText(cfg.label)) fields.label = 'Name this source';
      if (cfg.eventMode !== 'column' && !this.eventById(cfg.eventId)) fields.eventId = 'Choose the event';
      const key = 'gs:' + id + ':' + String(cfg.worksheet || '').toLowerCase();
      if (!fields.url && this.state.sources.some(x => x.key === key)) fields.url = 'That worksheet is already connected.';
      if (Object.keys(fields).length) throw new ValidationError('Fix the highlighted fields.', fields);
      const s = clone(this.state);
      const src = { id: uid('src'), kind: cfg.kind === 'google_form' ? 'google_form' : 'google_sheet', key, label: root.MinervaIngest.toText(cfg.label),
        url: cfg.url, spreadsheetId: id, worksheet: cfg.worksheet, eventMode: cfg.eventMode === 'column' ? 'column' : 'fixed',
        eventId: cfg.eventMode === 'column' ? '' : cfg.eventId, mapping: null, status: 'never', lastAttemptAt: null, lastSuccessAt: null,
        lastError: null, cursor: null, createdBy: user.name, createdAt: nowIso() };
      s.sources.push(src);
      this._audit(s, 'source_connected', src.label, src.spreadsheetId + ' · ' + src.worksheet);
      this.state = s; this._save();
      return clone(src);
    }

    _patchSource(id, patch) {
      const src = this.state.sources.find(x => x.id === id);
      if (src) Object.assign(src, patch);
      this._save();
    }

    /* Pull the worksheet and import only rows that are new or changed since
       the last successful sync. Re-running is always safe: unchanged rows are
       skipped up front, and anything that slips through is stopped by the
       fingerprint and member+event checks inside the write. */
    async syncGoogleSource(id, onProgress) {
      this._officer();
      const I = root.MinervaIngest;
      const src0 = this.state.sources.find(x => x.id === id);
      if (!src0) throw new ValidationError('Source not found');
      if (src0.kind === 'roster') return this.syncRoster(id);
      if (this.locks.has(id)) return { skipped: true, reason: 'A sync for this source is already running.' };
      this.locks.add(id);
      const startedAt = nowIso();
      this._patchSource(id, { status: 'syncing', lastAttemptAt: startedAt });
      try {
        const grid = await this.google.getValues(src0.spreadsheetId, src0.worksheet);
        const table = I.toTable(grid, I.detectHeaderRow(grid));
        const sig = I.hash(table.headers.map(I.normKey).join('|'));
        const map = src0.mapping && src0.mapping.sig === sig ? src0.mapping.map : I.autoMap(table.headers);
        const problems = I.mappingProblems(map);
        if (src0.eventMode === 'column' && map.event == null) problems.push('This source takes the event from a column, but no event column was found.');
        if (problems.length) throw new Error('Column check failed: ' + problems.join(' '));

        const ctx = Object.assign(this.getContext(), { defaultEventId: src0.eventMode === 'fixed' ? src0.eventId : '', sourceKey: src0.key });
        const analysis = I.analyze(table, map, ctx);
        const prev = src0.cursor || { fps: [], idents: {} };
        const prevFps = new Set(prev.fps);
        const ident = r => r.values.sourceId || (r.original.timestamp ? 'ts:' + r.original.timestamp : null); // Form timestamps identify a response
        const fresh = analysis.rows.filter(r => !prevFps.has(r.fingerprint));
        const nowFps = new Set(analysis.rows.map(r => r.fingerprint));
        const edited = fresh.filter(r => ident(r) && prev.idents[ident(r)] && prev.idents[ident(r)] !== r.fingerprint);
        const removedFps = prev.fps.filter(f => !nowFps.has(f));
        const nowIdents = {};
        analysis.rows.forEach(r => { if (ident(r)) nowIdents[ident(r)] = r.fingerprint; });
        const changes = {
          added: fresh.length - edited.length, unchanged: analysis.rows.length - fresh.length,
          edited: edited.map(r => r.rowNumber), removed: Math.max(0, removedFps.length - edited.length), firstSync: !src0.cursor,
        };

        const run = await this.commitImport({ analysis: { rows: fresh, summary: summarize(fresh) }, sourceKey: src0.key, sourceLabel: src0.label,
          fileName: (src0.kind === 'google_form' ? 'Google Form · ' : 'Google Sheet · ') + src0.worksheet, fileType: src0.kind === 'google_form' ? 'Google Form' : 'Google Sheet',
          sheetName: src0.worksheet, eventId: src0.eventId, trigger: 'sync', sourceId: id, sourceChanges: changes }, onProgress);

        if (run.status === 'succeeded' || run.status === 'completed_with_issues') {
          this._patchSource(id, { status: run.status === 'succeeded' ? 'ok' : 'attention', lastSuccessAt: run.finishedAt, lastError: null,
            mapping: { sig, map }, cursor: { fps: [...nowFps], idents: nowIdents, rows: analysis.rows.length, at: run.finishedAt }, lastRunId: run.id });
        } else {
          // cursor stays put: the next sync re-checks these rows and skips the ones already saved
          this._patchSource(id, { status: 'error', lastError: run.note, lastRunId: run.id });
        }
        return run;
      } catch (e) {
        const run = { id: uid('imp'), trigger: 'sync', parentRunId: null, sourceId: id, sourceKey: src0.key, sourceLabel: src0.label,
          fileName: 'Google · ' + src0.worksheet, fileType: src0.kind === 'google_form' ? 'Google Form' : 'Google Sheet', sheetName: src0.worksheet,
          eventId: src0.eventId, user: this.currentUser().name, startedAt, finishedAt: nowIso(), status: 'failed',
          counts: { processed: 0, created: 0, duplicates: 0, unmatched: 0, review: 0, failed: 0, attendance: 0, points: 0 },
          errors: [], sourceChanges: null, note: e.message };
        this.state.runs.unshift(run);
        this._patchSource(id, { status: 'error', lastError: e.message, lastRunId: run.id });
        return clone(run);
      } finally {
        this.locks.delete(id);
      }
    }

    /* ---------- paid-member roster ----------
       Reads the roster tab, builds a plan with MinervaRoster, and applies it in
       one all-or-nothing write. Never deletes; flags members missing from the tab. */
    async syncRoster(id) {
      const user = this._officer();
      const I = root.MinervaIngest;
      const src = this.state.sources.find(x => x.id === id && x.kind === 'roster');
      if (!src) throw new ValidationError('Roster source not found');
      if (this.locks.has(id)) return { skipped: true, reason: 'A roster sync is already running.' };
      this.locks.add(id);
      const startedAt = nowIso();
      this._patchSource(id, { status: 'syncing', lastAttemptAt: startedAt });
      try {
        const grid = await this.google.getValues(src.spreadsheetId, src.worksheet);
        const table = I.toTable(grid, I.detectHeaderRow(grid));
        const plan = root.MinervaRoster.reconcileRoster(table, this.state.members, { rosterId: src.rosterId });
        if (plan.problems.length) throw new Error('Column check failed: ' + plan.problems.join(' '));
        const s = clone(this.state);
        let n = s.members.reduce((mx, m) => Math.max(mx, parseInt(m.id.slice(4), 10) || 0), 0);
        plan.rows.forEach(r => {
          if (r.action === 'create') {
            const m = Object.assign({ id: 'mem_' + String(++n).padStart(3, '0'), aliases: [], phone: '', notes: '', createdAt: nowIso(), updatedAt: null, updatedBy: 'Roster sync', rosterStatus: 'present' }, clone(r.data));
            s.members.push(m); r.memberId = m.id;
          } else if (r.action === 'update') {
            const m = s.members.find(x => x.id === r.memberId);
            r.changes.forEach(c => { m[c.field] = c.to; });
            Object.assign(m, { updatedAt: nowIso(), updatedBy: 'Roster sync' });
          }
        });
        plan.missing.forEach(x => { const m = s.members.find(y => y.id === x.memberId); if (m) m.rosterStatus = 'missing'; });
        const result = {
          at: nowIso(), summary: plan.summary, sensitive: plan.sensitive,
          problems: plan.rows.filter(r => r.action === 'problem').map(r => ({ row: r.rowNumber, name: r.name, message: r.message })),
          created: plan.rows.filter(r => r.action === 'create').map(r => ({ row: r.rowNumber, name: r.name, memberId: r.memberId })),
          updated: plan.rows.filter(r => r.action === 'update').map(r => ({ row: r.rowNumber, name: r.name, memberId: r.memberId, fields: r.changes.map(c => c.field) })),
          missing: plan.missing,
        };
        this._audit(s, 'roster_synced', src.label, `${plan.summary.create} added · ${plan.summary.update} updated · ${plan.summary.problem} problems · ${plan.summary.missing} missing`);
        const sx = s.sources.find(x => x.id === id);
        Object.assign(sx, { status: result.problems.length || result.missing.length ? 'attention' : 'ok', lastSuccessAt: result.at, lastError: null, lastRoster: result });
        this.state = s; this._save();
        return clone(result);
      } catch (e) {
        this._patchSource(id, { status: 'error', lastError: e.message });
        return { failed: true, note: e.message };
      } finally {
        this.locks.delete(id);
      }
    }

    // An officer decides what to do with a paid member who is no longer on the roster tab.
    resolveMissingMember(memberId, action) {
      this._officer();
      const s = clone(this.state);
      const m = s.members.find(x => x.id === memberId);
      if (!m) throw new ValidationError('Member not found');
      if (action === 'unpaid') Object.assign(m, { paid: false, rosterStatus: 'removed', updatedAt: nowIso(), updatedBy: this.currentUser().name });
      else if (action === 'keep') Object.assign(m, { rosterStatus: 'kept', updatedAt: nowIso(), updatedBy: this.currentUser().name });
      else throw new ValidationError('Unknown action');
      this._audit(s, action === 'unpaid' ? 'member_marked_unpaid' : 'member_kept_paid', m.name, 'not on roster tab');
      this.state = s; this._save();
      return clone(m);
    }

    // Sample only: pretend people kept submitting the Google Form.
    simulateFormActivity(sourceId) {
      this._officer();
      const src = this.state.sources.find(x => x.id === sourceId);
      const sheet = src && this.state.remoteSheets[src.spreadsheetId];
      if (!sheet) throw new ValidationError('Only the sample Google Form can be simulated.');
      sheet.round = (sheet.round || 0) + 1;
      const changes = root.MinervaSample.simulateFormActivity(sheet, this.state.members, sheet.round);
      this._save();
      return changes;
    }

    /* ---------- attendance correction requests ---------- */
    submitCorrection(data) {
      const user = this._member();
      const I = root.MinervaIngest;
      const fields = {};
      const ev = data.eventId && data.eventId !== 'other' ? this.eventById(data.eventId) : null;
      if (!ev && data.eventId !== 'other') fields.eventId = 'Choose the event.';
      if (data.eventId === 'other' && I.toText(data.eventName).length < 3) fields.eventName = 'Name the event.';
      const d = I.parseDateTime(data.approxDate);
      if (!d || d.empty) fields.approxDate = 'Enter the approximate date.';
      else if (Date.parse(d.date) > Date.now() + 86400000) fields.approxDate = 'That date is in the future.';
      const why = I.toText(data.explanation);
      if (why.length < 15) fields.explanation = 'Tell officers a bit more (at least 15 characters).';
      if (why.length > 1000) fields.explanation = 'Keep it under 1,000 characters.';
      if (ev && this.state.attendance.some(a => a.memberId === user.memberId && a.eventId === ev.id)) fields.eventId = 'You already have credit for this event.';
      if (ev && this.state.corrections.some(c => c.memberId === user.memberId && c.eventId === ev.id && c.status === 'pending')) fields.eventId = 'You already have a pending request for this event.';
      if (Object.keys(fields).length) throw new ValidationError('Fix the highlighted fields.', fields);
      const s = clone(this.state);
      const req = { id: uid('cor'), memberId: user.memberId, userId: user.id, eventId: ev ? ev.id : null, eventName: ev ? ev.name : I.toText(data.eventName),
        approxDate: d.date, explanation: why, status: 'pending', createdAt: nowIso(), decidedBy: null, decidedAt: null, note: '', outcome: null };
      s.corrections.unshift(req);
      this.state = s; this._save();
      return clone(req); // a request is never credit: nothing is written to attendance or points here
    }

    listCorrections(status) {
      this._officer();
      return this.state.corrections.filter(c => !status || c.status === status).map(c => Object.assign({}, c, {
        memberName: (this.state.members.find(m => m.id === c.memberId) || {}).name || 'Unknown member',
      }));
    }

    decideCorrection(id, decision, opts) {
      const user = this._officer();
      opts = opts || {};
      const s = clone(this.state);
      const req = s.corrections.find(c => c.id === id);
      if (!req) throw new ValidationError('Request not found');
      if (req.status !== 'pending') throw new ValidationError('This request was already decided.');
      const note = root.MinervaIngest.toText(opts.note);
      if (decision === 'reject') {
        if (!note) throw new ValidationError('Tell the member why.', { note: 'Required when rejecting' });
        Object.assign(req, { status: 'rejected', decidedBy: user.name, decidedAt: nowIso(), note, outcome: 'rejected' });
      } else if (decision === 'approve') {
        const eventId = opts.eventId || req.eventId;
        if (!s.events.some(e => e.id === eventId)) throw new ValidationError('Pick which event to credit.', { eventId: 'Required' });
        const res = this._credit(s, { memberId: req.memberId, eventId, checkedInAt: req.approxDate + 'T00:00:00', fingerprint: 'cor:' + req.id,
          method: 'correction request', source: 'correction' });
        Object.assign(req, { status: 'approved', eventId, decidedBy: user.name, decidedAt: nowIso(), note,
          outcome: res.created ? `credited ${res.points} pt` : 'already credited (no new points)' });
      } else throw new ValidationError('Unknown decision');
      s.decisions.unshift({ id: uid('dec'), kind: 'correction_' + decision, itemId: req.id, memberId: req.memberId, by: user.name, at: req.decidedAt, note, outcome: req.outcome });
      this._audit(s, 'correction_' + decision + 'd', (s.members.find(m => m.id === req.memberId) || {}).name || req.memberId, req.outcome + (note ? ' · ' + note : ''));
      this.state = s; this._save();
      return clone(req);
    }

    /* ---------- member self-service (own records only) ---------- */
    me() {
      const user = this._member();
      const m = this.state.members.find(x => x.id === user.memberId);
      return { user: clone(user), member: m ? { name: m.name, email: (m.emails || [])[0], year: m.year, major: m.major, paid: m.paid, package: m.package } : null };
    }
    myAttendance() {
      const user = this._member();
      return this.state.attendance.filter(a => a.memberId === user.memberId).map(a => {
        const ev = this.eventById(a.eventId) || {};
        const p = this.state.points.find(x => x.attendanceId === a.id || x.key === a.key + '|attendance');
        return { eventId: a.eventId, eventName: ev.name, date: ev.date, type: ev.type, points: p ? p.points : 0, how: a.method, source: a.source };
      }).sort((x, y) => (y.date || '').localeCompare(x.date || ''));
    }
    myPoints() {
      const user = this._member();
      return this.state.points.filter(p => p.memberId === user.memberId).reduce((n, p) => n + p.points, 0);
    }
    myCorrections() {
      const user = this._member();
      return this.state.corrections.filter(c => c.memberId === user.memberId).map(c => clone(c));
    }
  }

  root.MinervaStore = { SampleStore, SampleGoogleClient, AccessError, ValidationError, parseSpreadsheetId, summarize };
})(typeof globalThis !== 'undefined' ? globalThis : this);
