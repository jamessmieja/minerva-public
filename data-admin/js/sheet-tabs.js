/* Minerva · reading the HOA spreadsheet's event tabs
   Pure functions only (no network, no database), shared by the server sync and the tests.

   Each tab of the HOA spreadsheet is one of:
     form    a Google Form's responses: a header row (Timestamp, Name, Email / EID / Phone …)
     names   hand-typed name lists, usually many names in one cell (WOA, PMP #1, IM Games).
             Every column holding a list is its own sign-in list (IM Games: one per game).
     empty   nothing yet
     unknown anything else; IR decides whether to ignore it
   The roster tab and the HOA points tab are not events and are never read as such. */
(function (root) {
  'use strict';
  const I = root.MinervaIngest || (typeof require === 'function' ? require('./ingest.js') : null);

  // Tab title → HOA points category (ids match DEFAULT_CATEGORIES on the server).
  // First match wins, so the specific patterns come before the general ones.
  const CATEGORY_RULES = [
    [/\bcapstone\b/i, 'capstone'],
    [/fund ?rais/i, 'fundraising'],
    [/study hours?/i, 'study_hours'],
    [/\bpmp\b/i, 'pmp'],
    [/\bwoa\b/i, 'woa'],
    [/lunchmigos/i, 'lunchmigos'],
    [/\bim games?\b|intramural/i, 'im_player'],
    [/company (visit|trip)|site visit|office visit/i, 'company_trip'],
    [/\bgm\b|general meeting/i, 'gm'],
    [/service|donation|volunteer|dash for/i, 'service'],
    [/\brun(ning)?\b|\b5k\b|ready,? set,? go/i, 'running'],
    [/workshop|bootcamp|\bpd\b|professional dev|panel|résumé|resume|interview/i, 'workshop'],
    [/social|\bmavs\b|tailgate|carne asada|mixer|game night|\bir event/i, 'social'],
  ];
  function guessCategory(title) {
    const t = String(title || '');
    for (const [re, id] of CATEGORY_RULES) if (re.test(t)) return id;
    return null;
  }

  const isBlank = v => !I.toText(v);
  const MARKER = /^(players?|guests?|attendees?|participants?|members?|done\b.*|audit complete.*|✅.*|-+)$/i;
  const HEADING = /^(game|round|session|day|week|group|team|shift)\s*#?\s*\d+\b.*$/i;
  const MISSING = /^missing\s*[-–—:]\s*/i;

  // One hand-typed list → { heading, names, missing }
  function parseNameList(lines) {
    const out = { heading: '', names: [], missing: [] };
    for (let raw of lines) {
      const line = I.toText(raw).replace(/\s+/g, ' ').trim();
      if (!line || MARKER.test(line)) continue;
      if (HEADING.test(line) && !out.names.length && !out.heading) { out.heading = line; continue; }
      if (MISSING.test(line)) { const n = line.replace(MISSING, '').trim(); if (n) out.missing.push(n); continue; }
      if (line.length > 60 || line.split(' ').filter(w => /[a-z]/i.test(w)).length < 2) continue;   // a name has a first and a last part
      out.names.push(line);
    }
    return out;
  }

  // Every column that holds a list of names (cells joined top to bottom, split on line breaks).
  function parseNameLists(grid) {
    const width = Math.max(0, ...grid.map(r => (r || []).length));
    const lists = [];
    for (let c = 0; c < width; c++) {
      const lines = [];
      grid.forEach(r => { const v = r && r[c] != null ? String(r[c]) : ''; if (v.trim()) lines.push(...v.split(/\r?\n/)); });
      const list = parseNameList(lines);
      if (list.names.length + list.missing.length >= 2) lists.push(Object.assign({ column: c }, list));
    }
    lists.forEach((l, i) => { if (!l.heading) l.heading = lists.length > 1 ? `List ${i + 1}` : ''; });
    return lists;
  }

  function classifyTab(grid) {
    grid = Array.isArray(grid) ? grid : [];
    if (!grid.some(r => (r || []).some(v => !isBlank(v)))) return { kind: 'empty' };
    const headerRow = I.detectHeaderRow(grid);
    const table = I.toTable(grid, headerRow);
    const map = I.autoMap(table.headers);
    const named = map.name != null || map.firstName != null;
    const identified = map.email != null || map.eid != null || map.phone != null;
    if (named && (identified || map.timestamp != null)) {
      const rows = table.rows.filter(r => r.some(v => !isBlank(v))).length;
      return { kind: 'form', headerRow, map, rows };
    }
    const lists = parseNameLists(grid);
    if (lists.length) return { kind: 'names', lists, rows: lists.reduce((n, l) => n + l.names.length, 0) };
    return { kind: 'unknown' };
  }

  // Earliest sign-in date on a form tab (YYYY-MM-DD), or '' if there are no timestamps.
  function firstDate(grid, info) {
    if (!info || info.kind !== 'form' || info.map.timestamp == null) return '';
    const table = I.toTable(grid, info.headerRow);
    const dates = table.rows.map(r => I.parseDateTime(r[info.map.timestamp])).filter(Boolean).map(d => d.date).sort();
    return dates[0] || '';
  }

  // What IR sees before confirming a new tab.
  function suggestEvent(title, grid, info) {
    info = info || classifyTab(grid);
    return {
      name: String(title || '').replace(/\s+/g, ' ').trim(),
      date: firstDate(grid, info),
      categoryId: guessCategory(title),
    };
  }

  // A cheap fingerprint of a tab's contents, so unchanged tabs are skipped on the hourly sync.
  function contentHash(grid) {
    return I.hash(JSON.stringify((grid || []).map(r => (r || []).map(v => I.toText(v)))));
  }

  /* Rows from a name list, in the shape the importer commits. A name alone is never
     enough to credit points: an exact name match becomes a suggestion for IR to confirm. */
  function nameListAnalysis(list, { eventId, members, sourceKey }) {
    const dir = I.buildDirectory(members);
    const seen = new Set();
    const rows = [];
    list.names.forEach((name, i) => {
      const nameKey = I.normalizeName(name);
      if (!nameKey || seen.has(nameKey)) return;
      seen.add(nameKey);
      const values = { name: I.cleanDisplayName(name), nameKey, email: '', phone: '', phoneDisplay: '', eid: '', year: '', yearKey: '', checkedIn: null, eventId, sourceId: '' };
      const rec = { rowNumber: i + 1, original: { name }, issues: [], values };
      rec.fingerprint = I.fingerprint(rec, sourceKey || '');
      let m = I.matchRecord(values, dir);
      if (m.status === 'ready') {
        m = { status: 'review', reason: 'Name only: confirm the member', detail: `Name matches ${m.memberName}`,
          candidates: [{ id: m.memberId, name: m.memberName, score: 1, reason: 'Exact name' }] };
      }
      rec.match = m;
      rec.status = m.status;
      rec.reason = m.reason;
      rec.detail = m.detail || '';
      rows.push(rec);
    });
    const summary = { total: rows.length, ready: 0, review: 0, unmatched: 0, duplicate: 0, error: 0, warnings: 0, blank: 0 };
    rows.forEach(r => { summary[r.status]++; });
    return { rows, summary };
  }

  const api = { CATEGORY_RULES, guessCategory, parseNameList, parseNameLists, classifyTab, firstDate, suggestEvent, contentHash, nameListAnalysis };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MinervaSheetTabs = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
