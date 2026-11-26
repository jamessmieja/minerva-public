/* Minerva · paid-member roster sync
   Compares the roster tab ("DATA ALPFA Audit 26-27") with the member directory
   and returns a plan. Pure: no storage, no network, so the same code runs in
   the browser prototype and on the server.

   Rules
   - A row matches a member by UT EID first, then by a personal email. Never by name.
   - Members are never deleted. Paid members missing from the tab are flagged
     for an officer, because removing them would also hide their attendance.
   - Demographic columns are not imported. Shared club inboxes are not stored. */
(function (root) {
  'use strict';
  const I = root.MinervaIngest;

  const ROSTER_FIELDS = [
    { key: 'name',    label: 'Name',              synonyms: ['name', 'full name', 'first and last name'] },
    { key: 'email',   label: 'Email',             synonyms: ['email', 'ut email', 'school email'] },
    { key: 'email2',  label: 'Second email',      synonyms: ['email address', 'email for slack', 'email for the slack', 'personal email'] },
    { key: 'eid',     label: 'UT EID',            synonyms: ['ut eid', 'eid'] },
    { key: 'year',    label: 'Class year',        synonyms: ['grade', 'year', 'class year', 'classification'] },
    { key: 'major',   label: 'Major',             synonyms: ['major'] },
    { key: 'term',    label: 'Semester / full year', synonyms: ['semester/fullyr', 'semester or full year', 'semester fullyr'] },
    { key: 'package', label: 'Dues package',      synonyms: ['which package are you paying for', 'package'] },
    { key: 'status',  label: 'New or returning',  synonyms: ['new or returning member', 'new or returning'] },
    { key: 'slack',   label: 'Added to Slack',    synonyms: ['added to slack'] },
  ];

  // Present on the real tab; deliberately never copied into Minerva.
  const SENSITIVE = ['gender', 'heritageethnicity', 'ethnicity', 'heritage', 'firstgen', 'instate', 'race'];

  function mapRoster(headers) {
    const map = I.autoMap(headers, ROSTER_FIELDS);
    const used = new Set(Object.values(map).filter(v => v != null));
    const sensitive = headers.filter((h, i) => !used.has(i) && SENSITIVE.some(k => I.normKey(h).startsWith(k)));
    const ignored = headers.filter((h, i) => !used.has(i) && !sensitive.includes(h));
    const problems = [];
    if (map.name == null) problems.push('No Name column found.');
    if (map.email == null && map.email2 == null && map.eid == null) problems.push('Need an email or UT EID column to identify members.');
    return { map, sensitive, ignored, problems };
  }

  const pkg = v => (/full/i.test(v) ? 'Full year' : /sem/i.test(v) ? 'Semester' : I.toText(v));
  const truthy = v => /^(true|yes|y|1|x|✓)$/i.test(I.toText(v));
  const status = v => (/return/i.test(v) ? 'Returning' : /new/i.test(v) ? 'New' : I.toText(v));

  function readRow(cells, map, rowNumber) {
    const get = k => (map[k] == null ? '' : cells[map[k]]);
    const name = I.cleanDisplayName(get('name'));
    const emails = [], skipped = [];
    [get('email'), get('email2')].forEach(raw => {
      const e = I.normalizeEmail(raw);
      if (!e.value) return;
      if (!e.valid) skipped.push(`invalid email “${I.toText(raw)}”`);
      else if (I.isSharedEmail(e.value)) skipped.push(`shared club inbox ${e.value}`);
      else if (!emails.includes(e.value)) emails.push(e.value);
    });
    const eidRaw = I.toText(get('eid'));
    const eidN = I.normalizeEid(eidRaw);
    let eid = eidN.valid ? eidN.value : '';
    if (eidRaw && !eidN.valid) skipped.push(`unrecognized EID “${eidRaw}”`);
    if (!eid) eid = emails.map(I.eidFromEmail).find(Boolean) || '';
    return {
      rowNumber, name, emails, eid, skipped,
      fields: {
        year: I.normalizeYear(get('year')).value, major: I.toText(get('major')),
        package: pkg(I.toText(get('package')) || I.toText(get('term'))), membership: status(get('status')),
        slack: map.slack == null ? null : truthy(get('slack')),
      },
    };
  }

  /* Returns { rows, missing, summary, sensitive, ignored, problems }.
     rows[i].action is create | update | unchanged | problem. */
  function reconcileRoster(table, members, opts) {
    opts = opts || {};
    const rosterId = opts.rosterId || 'roster';
    const { map, sensitive, ignored, problems } = mapRoster(table.headers);
    const out = { rows: [], missing: [], summary: { create: 0, update: 0, unchanged: 0, problem: 0, missing: 0, blank: 0 }, sensitive, ignored, problems, map };
    if (problems.length) return out;

    const byEid = new Map(), byEmail = new Map();
    members.forEach(m => {
      const e = I.normalizeEid(m.eid).value; if (e) byEid.set(e, m);
      (m.emails || []).concat((m.aliases || []).filter(a => a.type === 'email').map(a => a.value))
        .forEach(x => { const v = I.normalizeEmail(x).value; if (v && !I.isSharedEmail(v)) byEmail.set(v, m); });
    });
    const seenEid = new Map(), seenEmail = new Map(), matched = new Set();

    table.rows.forEach((cells, i) => {
      const rowNumber = table.firstDataRow + i;
      if (!cells.some(c => I.toText(c))) { out.summary.blank++; return; }
      const r = readRow(cells, map, rowNumber);
      const push = (action, extra) => { out.rows.push(Object.assign({ rowNumber, action, name: r.name, eid: r.eid, emails: r.emails, notes: r.skipped }, extra)); out.summary[action]++; };

      if (!r.name) return push('problem', { message: 'Missing name' });
      if (!r.eid && !r.emails.length) return push('problem', { message: 'No UT EID or personal email, so this member can’t be identified' });
      const dupRow = (r.eid && seenEid.get(r.eid)) || r.emails.map(e => seenEmail.get(e)).find(Boolean);
      if (dupRow) return push('problem', { message: `Same person as row ${dupRow} (repeated EID or email)` });
      if (r.eid) seenEid.set(r.eid, rowNumber);
      r.emails.forEach(e => seenEmail.set(e, rowNumber));

      const viaEid = r.eid ? byEid.get(r.eid) : null;
      const viaEmail = r.emails.map(e => byEmail.get(e)).find(Boolean) || null;
      if (viaEid && viaEmail && viaEid.id !== viaEmail.id) {
        return push('problem', { message: `EID belongs to ${viaEid.name} but email belongs to ${viaEmail.name}` });
      }
      const m = viaEid || viaEmail;
      if (!m) return push('create', { data: Object.assign({ name: r.name, emails: r.emails, eid: r.eid, paid: true, roster: rosterId }, r.fields) });

      matched.add(m.id);
      const mEid = I.normalizeEid(m.eid).value;
      if (r.eid && mEid && r.eid !== mEid) return push('problem', { memberId: m.id, message: `Sheet EID ${r.eid} differs from Minerva’s ${mEid} for ${m.name}` });
      const changes = [];
      const set = (field, from, to) => { if (to !== '' && to != null && JSON.stringify(from) !== JSON.stringify(to)) changes.push({ field, from, to }); };
      set('name', m.name, r.name);
      set('eid', mEid || '', r.eid);
      const allEmails = [...new Set((m.emails || []).concat(r.emails))];
      set('emails', m.emails || [], allEmails);           // add, never remove
      Object.keys(r.fields).forEach(k => set(k, m[k], r.fields[k]));
      set('paid', !!m.paid, true);
      set('roster', m.roster || null, rosterId);
      if (m.rosterStatus === 'missing') changes.push({ field: 'rosterStatus', from: 'missing', to: 'present' });
      push(changes.length ? 'update' : 'unchanged', { memberId: m.id, changes });
    });

    members.filter(m => m.paid && !matched.has(m.id) && (!opts.onlyRoster || m.roster === rosterId)).forEach(m => {
      out.missing.push({ memberId: m.id, name: m.name, alreadyFlagged: m.rosterStatus === 'missing' });
      out.summary.missing++;
    });
    return out;
  }

  root.MinervaRoster = { ROSTER_FIELDS, SENSITIVE, mapRoster, readRow, reconcileRoster };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MinervaRoster;
})(typeof globalThis !== 'undefined' ? globalThis : this);
