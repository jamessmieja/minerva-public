/* Minerva · ingestion core
   Pure functions only: no DOM, no storage, no network. Parsing, standardizing,
   matching and duplicate detection live here so the same code can later run
   server-side (a Next.js route handler or Supabase edge function) unchanged. */
(function (root) {
  'use strict';

  /* ---------- target fields ----------
     `target` names the column we expect the future schema to hold. */
  const FIELDS = [
    { key: 'name',      target: 'member.name',              label: 'Full name',    synonyms: ['full name', 'name', 'student name', 'member name', 'first and last name', 'full name first and last', 'your name'] },
    { key: 'firstName', target: 'member.first_name',        label: 'First name',   synonyms: ['first name', 'first', 'given name', 'preferred first name'] },
    { key: 'lastName',  target: 'member.last_name',         label: 'Last name',    synonyms: ['last name', 'last', 'surname', 'family name'] },
    { key: 'email',     target: 'member.email',             label: 'Email',        synonyms: ['email', 'ut email', 'email address', 'utexas email', 'school email', 'e mail', 'email for slack'] },
    { key: 'phone',     target: 'member.phone',             label: 'Phone',        synonyms: ['phone', 'phone number', 'phone #', 'cell', 'cell phone', 'mobile', 'mobile number'] },
    { key: 'eid',       target: 'member.ut_eid',            label: 'UT EID',       synonyms: ['ut eid', 'eid', 'student eid', 'university eid'] },
    { key: 'year',      target: 'member.class_year',        label: 'Class year',   synonyms: ['year', 'class year', 'class', 'grade', 'classification', 'graduation year', 'expected graduation', 'school year'] },
    { key: 'timestamp', target: 'attendance.checked_in_at', label: 'Sign-in time', synonyms: ['timestamp', 'sign in time', 'check in time', 'submitted at', 'submitted', 'date time', 'time', 'date'] },
    { key: 'event',     target: 'attendance.event',         label: 'Event',        synonyms: ['event', 'event name', 'event id', 'meeting', 'event code'] },
    { key: 'sourceId',  target: 'attendance.source_row_id', label: 'Response ID',  synonyms: ['response id', 'submission id', 'record id', 'row id'] },
  ];

  const MAX_ROWS = 5000;

  /* ---------- small helpers ---------- */
  const stripAccents = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const normKey = s => stripAccents(String(s == null ? '' : s)).toLowerCase().replace(/[^a-z0-9]/g, '');
  const pad = n => String(n).padStart(2, '0');

  function toText(v) {
    if (v == null) return '';
    if (v instanceof Date) return isNaN(v) ? '' : v.toISOString();
    return String(v).replace(/\s+/g, ' ').trim();
  }
  const isEmpty = v => toText(v) === '';

  // FNV-1a over two seeds → 16 hex chars; stable across runs and machines
  function hash(str) {
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
  }

  /* ---------- CSV ---------- */
  function parseCSV(text) {
    text = String(text).replace(/^﻿/, '');
    const first = text.slice(0, text.indexOf('\n') > -1 ? text.indexOf('\n') : text.length);
    const delim = [',', ';', '\t'].sort((x, y) => first.split(y).length - first.split(x).length)[0];
    const rows = []; let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"' && field === '') q = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  /* ---------- grid → table ---------- */
  function detectHeaderRow(grid) {
    for (let i = 0; i < Math.min(grid.length, 20); i++) {
      if ((grid[i] || []).filter(c => !isEmpty(c)).length >= 2) return i;
    }
    return 0;
  }

  function colLetter(i) { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

  function toTable(grid, headerRow) {
    const width = grid.reduce((w, r) => Math.max(w, (r || []).length), 0);
    const head = grid[headerRow] || [];
    const body = grid.slice(headerRow + 1);
    // keep columns that have a header or at least one value (sheets often carry dozens of empty columns)
    const keep = [];
    for (let c = 0; c < width; c++) {
      if (!isEmpty(head[c]) || body.some(r => r && !isEmpty(r[c]))) keep.push(c);
    }
    return {
      headers: keep.map(c => toText(head[c]) || `Column ${colLetter(c)}`),
      rows: body.map(r => keep.map(c => (r && r[c] !== undefined ? r[c] : ''))),
      firstDataRow: headerRow + 2, // 1-based sheet row number of the first data row
    };
  }

  /* ---------- column mapping ---------- */
  function autoMap(headers, fields) {
    fields = fields || FIELDS;
    const keys = headers.map(normKey);
    const used = new Set(), map = {};
    fields.forEach(f => { map[f.key] = null; });
    // pass 1: exact header matches, in synonym priority order
    fields.forEach(f => {
      for (const syn of f.synonyms) {
        const i = keys.findIndex((k, idx) => k && k === normKey(syn) && !used.has(idx));
        if (i >= 0) { map[f.key] = i; used.add(i); break; }
      }
    });
    // pass 2: header contains a synonym, e.g. "UT Email Address (required)"
    fields.forEach(f => {
      if (map[f.key] !== null) return;
      for (const syn of f.synonyms) {
        const s = normKey(syn);
        if (s.length < 4) continue;
        const i = keys.findIndex((k, idx) => k.includes(s) && !used.has(idx));
        if (i >= 0) { map[f.key] = i; used.add(i); break; }
      }
    });
    return map;
  }

  function mappingProblems(map) {
    const problems = [];
    if (map.name == null && (map.firstName == null || map.lastName == null)) problems.push('Map a full-name column, or both first and last name.');
    if (map.email == null && map.phone == null && map.eid == null) problems.push('Map at least one of email, phone or UT EID so sign-ins can be matched to members.');
    return problems;
  }

  /* ---------- standardization ---------- */
  function normalizeName(s) {
    return stripAccents(String(s == null ? '' : s)).toLowerCase()
      .replace(/['’]/g, '').replace(/[^a-z]+/g, ' ').trim();
  }

  function cleanDisplayName(s) {
    s = toText(s);
    if (s && (s === s.toLowerCase() || s === s.toUpperCase())) {
      s = s.toLowerCase().replace(/(^|[\s\-'’])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());
    }
    return s;
  }

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function normalizeEmail(s) {
    const value = toText(s).toLowerCase().replace(/^mailto:/, '');
    return { value, valid: EMAIL_RE.test(value) };
  }

  function normalizePhone(s) {
    let d = toText(s).replace(/\D/g, '');
    if (d.length === 11 && d[0] === '1') d = d.slice(1);
    if (d.length !== 10) return { value: '', display: '', valid: false };
    return { value: '+1' + d, display: `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`, valid: true };
  }

  const EID_RE = /^[a-z]{2,4}\d{2,6}$/;
  function normalizeEid(s) {
    const value = toText(s).toLowerCase().replace(/\s+/g, '');
    return { value, valid: EID_RE.test(value) };
  }

  // UT issues EID-based addresses: ab12345@eid.utexas.edu and ab12345@my.utexas.edu
  function eidFromEmail(email) {
    const m = String(email || '').toLowerCase().match(/^([a-z]{2,4}\d{2,6})@(eid|my)\.utexas\.edu$/);
    return m ? m[1] : '';
  }

  /* Club inboxes (alpfa.finance@…, alpfa.mentorship1@…) are shared by officers
     and change hands every year, so they never identify a person. */
  let sharedEmailPatterns = [/^alpfa[._-]/i];
  function setSharedEmailPatterns(list) { sharedEmailPatterns = list.map(p => (p instanceof RegExp ? p : new RegExp(p, 'i'))); }
  const isSharedEmail = email => !!email && sharedEmailPatterns.some(re => re.test(email));

  const YEAR_WORDS = [
    [/^(fr|fresh|freshman|freshmen|first ?year|1st|1)$/, 'Freshman'],
    [/^(so|soph|sophomore|sophomores|second ?year|2nd|2)$/, 'Sophomore'],
    [/^(jr|junior|juniors|third ?year|3rd|3)$/, 'Junior'],
    [/^(sr|senior|seniors|fourth ?year|4th|4|5th|super ?senior)$/, 'Senior'],
    [/^(grad|graduate|masters?|ms|mpa|phd)$/, 'Graduate'],
  ];
  function normalizeYear(s) {
    const t = toText(s).toLowerCase().replace(/[.\-_]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return { value: '', key: '' };
    if (/^(19|20)\d{2}(\.0)?$/.test(t)) { const y = t.slice(0, 4); return { value: 'Class of ' + y, key: y }; }
    for (const [re, label] of YEAR_WORDS) if (re.test(t)) return { value: label, key: label.toLowerCase() };
    return { value: toText(s), key: t };
  }

  /* ---------- dates ---------- */
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function build(y, m, d, h, mi, s, standardized) {
    h = h || 0; mi = mi || 0; s = s || 0;
    if (y < 100) y += 2000;
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    if (h > 23 || mi > 59 || s > 59 || y < 2000 || y > 2100) return null;
    const date = `${y}-${pad(m)}-${pad(d)}`;
    const h12 = ((h + 11) % 12) + 1;
    return {
      iso: `${date}T${pad(h)}:${pad(mi)}:${pad(s)}`, // wall-clock time, America/Chicago assumed
      date,
      display: `${pad(m)}/${pad(d)}/${y}`,
      time: h || mi || s ? `${h12}:${pad(mi)} ${h < 12 ? 'AM' : 'PM'}` : '',
      standardized: !!standardized,
    };
  }

  // Returns null for malformed input; { empty: true } for blank input.
  function parseDateTime(raw) {
    if (raw == null || isEmpty(raw)) return { empty: true };
    if (raw instanceof Date) {
      if (isNaN(raw)) return null;
      return build(raw.getFullYear(), raw.getMonth() + 1, raw.getDate(), raw.getHours(), raw.getMinutes(), raw.getSeconds(), false);
    }
    const s = toText(raw);
    if (typeof raw === 'number' || /^\d{5}(\.\d+)?$/.test(s)) {
      const n = Number(s);
      if (n < 20000 || n > 80000) return null;
      const dt = new Date(Math.round((n - 25569) * 86400000)); // Excel serial date
      return build(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), dt.getUTCHours(), dt.getUTCMinutes(), dt.getUTCSeconds(), true);
    }
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/))) {
      if (m[7]) { const dt = new Date(s); if (isNaN(dt)) return null; return parseDateTime(dt); }
      return build(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), false);
    }
    if ((m = s.match(/^(\d{1,2})([\/.\-])(\d{1,2})\2(\d{2}|\d{4}),?(?: (\d{1,2}):(\d{2})(?::(\d{2}))? ?([ap])?\.?m?\.?)?$/i))) {
      let h = +(m[5] || 0);
      if (m[8]) { if (h > 12) return null; h = (h % 12) + (m[8].toLowerCase() === 'p' ? 12 : 0); }
      return build(+m[4], +m[1], +m[3], h, +(m[6] || 0), +(m[7] || 0), m[2] !== '/' || m[4].length === 2);
    }
    if ((m = s.match(/^(?:[a-z]+,? )?([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?:,? (\d{1,2}):(\d{2}) ?([ap])?\.?m?\.?)?$/i))) {
      const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
      if (!mo) return null;
      let h = +(m[4] || 0);
      if (m[6]) { if (h > 12) return null; h = (h % 12) + (m[6].toLowerCase() === 'p' ? 12 : 0); }
      return build(+m[3], mo, +m[2], h, +(m[5] || 0), 0, true);
    }
    return null;
  }

  const daysApart = (a, b) => Math.round(Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);

  /* ---------- name similarity ---------- */
  function jaro(a, b) {
    if (a === b) return 1;
    const la = a.length, lb = b.length;
    if (!la || !lb) return 0;
    const md = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
    const am = new Array(la).fill(false), bm = new Array(lb).fill(false);
    let m = 0;
    for (let i = 0; i < la; i++) {
      for (let j = Math.max(0, i - md); j < Math.min(i + md + 1, lb); j++) {
        if (bm[j] || a[i] !== b[j]) continue;
        am[i] = bm[j] = true; m++; break;
      }
    }
    if (!m) return 0;
    let t = 0, k = 0;
    for (let i = 0; i < la; i++) {
      if (!am[i]) continue;
      while (!bm[k]) k++;
      if (a[i] !== b[k]) t++;
      k++;
    }
    return (m / la + m / lb + (m - t / 2) / m) / 3;
  }
  function jaroWinkler(a, b) {
    const j = jaro(a, b);
    let p = 0;
    while (p < 4 && p < a.length && p < b.length && a[p] === b[p]) p++;
    return j + p * 0.1 * (1 - j);
  }
  // both arguments already normalized; token-sorted so "Garcia Maria" ≈ "Maria Garcia"
  function nameSimilarity(a, b) {
    const sa = a.split(' ').sort().join(' '), sb = b.split(' ').sort().join(' ');
    return Math.max(jaroWinkler(a, b), jaroWinkler(sa, sb));
  }
  // "sofia l" ↔ "sofia lopez"
  function initialCompatible(a, b) {
    const A = a.split(' '), B = b.split(' ');
    if (A.length < 2 || B.length < 2 || A[0] !== B[0]) return false;
    const x = A[A.length - 1], y = B[B.length - 1];
    return (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y));
  }

  /* ---------- member directory ---------- */
  function buildDirectory(members) {
    const byEmail = new Map(), byPhone = new Map(), byEid = new Map(), byName = new Map(), normName = new Map();
    const aliasEmail = new Map(), aliasPhone = new Map(); // identifiers an officer confirmed during review
    const add = (map, k, m) => { if (!k) return; if (!map.has(k)) map.set(k, []); map.get(k).push(m); };
    for (const m of members) {
      (m.emails || []).forEach(e => {
        const v = normalizeEmail(e).value;
        if (!isSharedEmail(v)) add(byEmail, v, m);
        const implied = eidFromEmail(v);
        if (implied && implied !== normalizeEid(m.eid).value) add(byEid, implied, m);
      });
      add(byPhone, normalizePhone(m.phone).value, m);
      add(byEid, normalizeEid(m.eid).value, m);
      (m.aliases || []).forEach(a => {
        if (a.type === 'email') add(aliasEmail, normalizeEmail(a.value).value, m);
        if (a.type === 'phone') add(aliasPhone, normalizePhone(a.value).value, m);
      });
      const n = normalizeName(m.name);
      add(byName, n, m);
      normName.set(m.id, n);
    }
    return { members, byEmail, byPhone, byEid, byName, normName, aliasEmail, aliasPhone };
  }

  /* ---------- matching ----------
     Conservative: a sign-in is linked to a member automatically only on a unique
     identifier hit (UT EID, email, phone) whose name agrees, or on an exact name
     that is unique in the directory. Similar names never link on their own. */
  function matchRecord(v, dir) {
    const evidence = [];
    const look = (map, key, by) => { if (key) for (const m of map.get(key) || []) evidence.push({ by, member: m }); };
    look(dir.byEid, v.eid, 'UT EID');
    if (v.email && eidFromEmail(v.email) !== v.eid) look(dir.byEid, eidFromEmail(v.email), 'UT EID in email');
    if (!isSharedEmail(v.email)) look(dir.byEmail, v.email, 'email');
    look(dir.byPhone, v.phone, 'phone');
    look(dir.aliasEmail, v.email, 'officer-verified email');
    look(dir.aliasPhone, v.phone, 'officer-verified phone');
    const ids = [...new Set(evidence.map(e => e.member.id))];

    if (ids.length > 1) {
      const candidates = ids.map(id => {
        const ev = evidence.filter(e => e.member.id === id);
        return { id, name: ev[0].member.name, reason: 'Matches ' + [...new Set(ev.map(e => e.by))].join(' + ') };
      });
      return {
        status: 'review', reason: 'Conflicting identifiers',
        detail: candidates.map(c => `${c.reason.replace('Matches ', '')} → ${c.name}`).join(' · '),
        candidates,
      };
    }

    if (ids.length === 1) {
      const m = evidence[0].member;
      const by = [...new Set(evidence.map(e => e.by))].join(' + ');
      if (v.nameKey) {
        const mk = dir.normName.get(m.id);
        const sim = nameSimilarity(v.nameKey, mk);
        const sameFirst = v.nameKey.split(' ')[0] === mk.split(' ')[0];
        if (sim < 0.75 && !sameFirst && !initialCompatible(v.nameKey, mk)) {
          return {
            status: 'review', reason: 'Name does not match the directory',
            detail: `${by[0].toUpperCase() + by.slice(1)} belongs to ${m.name}`,
            candidates: [{ id: m.id, name: m.name, score: round2(sim), reason: 'Same ' + by }],
          };
        }
      }
      return { status: 'ready', memberId: m.id, memberName: m.name, method: by, reason: 'Matched by ' + by };
    }

    if (v.nameKey) {
      let exact = dir.byName.get(v.nameKey) || [];
      let usedYear = false;
      if (exact.length > 1 && v.yearKey) {
        const same = exact.filter(m => normalizeYear(m.year).key === v.yearKey);
        if (same.length) { exact = same; usedYear = true; }
      }
      if (exact.length === 1) {
        const m = exact[0];
        return { status: 'ready', memberId: m.id, memberName: m.name, method: usedYear ? 'exact name + year' : 'exact name', reason: 'Matched by exact name' + (usedYear ? ' and class year' : '') };
      }
      if (exact.length > 1) {
        return {
          status: 'review', reason: `Ambiguous: ${exact.length} members named ${exact[0].name}`,
          detail: 'Add a UT email or class year to tell them apart',
          candidates: exact.map(m => ({ id: m.id, name: m.name, score: 1, reason: [m.year, (m.emails || [])[0]].filter(Boolean).join(' · ') })),
        };
      }
      const candidates = [];
      for (const m of dir.members) {
        const mk = dir.normName.get(m.id);
        const ini = initialCompatible(v.nameKey, mk);
        const s = nameSimilarity(v.nameKey, mk);
        if (s >= 0.9 || ini) candidates.push({ id: m.id, name: m.name, score: round2(ini ? Math.max(s, 0.9) : s), reason: ini ? 'First name + last initial' : 'Similar name' });
      }
      candidates.sort((a, b) => b.score - a.score);
      if (candidates.length) {
        return { status: 'review', reason: 'Possible match', detail: `Looks like ${candidates[0].name}; confirm before crediting`, candidates: candidates.slice(0, 3) };
      }
    }
    return { status: 'unmatched', reason: 'Not in paid-member directory', detail: 'Kept on file; never added to the directory automatically', candidates: [] };
  }
  const round2 = n => Math.round(n * 100) / 100;

  /* ---------- events ---------- */
  function resolveEvent(raw, events) {
    const k = normKey(raw);
    if (!k) return null;
    return events.find(e => normKey(e.id) === k || normKey(e.code) === k || normKey(e.name) === k) || null;
  }

  /* ---------- one row: validate + standardize ---------- */
  function prepareRow(cells, rowNumber, map, ctx) {
    const get = k => (map[k] == null ? '' : cells[map[k]]);
    const mapped = FIELDS.filter(f => map[f.key] != null);
    if (mapped.every(f => isEmpty(get(f.key)))) return null; // blank row

    const original = {};
    mapped.forEach(f => { original[f.key] = toText(get(f.key)); });
    const issues = [];
    const add = (level, field, message) => issues.push({ level, field, message });

    let rawName = toText(get('name'));
    if (!rawName) rawName = [toText(get('firstName')), toText(get('lastName'))].filter(Boolean).join(' ');
    const name = cleanDisplayName(rawName);
    const nameKey = normalizeName(rawName);
    if (!nameKey) add('warning', 'name', 'Missing name');

    let email = '', phone = '', phoneDisplay = '', eid = '';
    const er = toText(get('email'));
    if (er) { const e = normalizeEmail(er); if (e.valid) email = e.value; else add('warning', 'email', `Invalid email "${er}" ignored`); }
    const pr = toText(get('phone'));
    if (pr) { const p = normalizePhone(pr); if (p.valid) { phone = p.value; phoneDisplay = p.display; } else add('warning', 'phone', `Unrecognized phone "${pr}" ignored`); }
    const ir = toText(get('eid'));
    if (ir) { const x = normalizeEid(ir); if (x.valid) eid = x.value; else add('warning', 'eid', `Unrecognized EID "${ir}" ignored`); }
    if (email && isSharedEmail(email)) add('info', 'email', 'Shared club email; not used to identify the person');

    if ((!email || isSharedEmail(email)) && !phone && !eid && !eidFromEmail(email)) {
      add('error', 'email', map.email != null && !er ? 'Missing email' : 'No usable email, phone or UT EID');
    } else if (map.email != null && !er) {
      add('warning', 'email', 'Missing email');
    }

    const yr = normalizeYear(get('year'));

    let checkedIn = null;
    const tr = get('timestamp');
    if (!isEmpty(tr)) {
      const d = parseDateTime(tr);
      if (!d) add('error', 'timestamp', `Malformed date "${toText(tr)}"`);
      else { checkedIn = d; if (d.standardized) add('info', 'timestamp', `Date standardized from "${toText(tr)}"`); }
    } else if (map.timestamp != null) add('warning', 'timestamp', 'Missing sign-in time');

    let eventId = ctx.defaultEventId || '';
    if (map.event != null) {
      const evRaw = toText(get('event'));
      if (evRaw) { const ev = resolveEvent(evRaw, ctx.events); if (ev) eventId = ev.id; else add('error', 'event', `Unknown event "${evRaw}"`); }
    }
    if (!eventId) add('error', 'event', 'No event selected');
    const ev = ctx.events.find(e => e.id === eventId);
    if (checkedIn && ev && daysApart(checkedIn.date, ev.date) > 1) add('warning', 'timestamp', `Signed in ${checkedIn.display}; event was ${ev.date}`);

    return {
      rowNumber, original, issues,
      values: { name, nameKey, email, phone, phoneDisplay, eid, year: yr.value, yearKey: yr.key, checkedIn, eventId, sourceId: toText(get('sourceId')) },
    };
  }

  /* Stable identity of a source record. A response ID from the source wins;
     otherwise the standardized content is hashed, so re-uploading the same
     file (or a re-sorted copy) yields the same fingerprints. */
  function fingerprint(rec, sourceKey) {
    const v = rec.values;
    if (v.sourceId) return 'src:' + hash(normKey(sourceKey) + '|' + v.sourceId);
    return 'row:' + hash([v.eventId, v.eid, v.email, v.phone, v.nameKey, v.checkedIn ? v.checkedIn.iso : ''].join('|'));
  }

  /* ---------- whole file ----------
     ctx: { members, events, defaultEventId, sourceKey,
            existing: { fingerprints: Set, credits: Set('memberId|eventId') } } */
  function analyze(table, map, ctx) {
    const dir = buildDirectory(ctx.members);
    const existing = ctx.existing || { fingerprints: new Set(), credits: new Set() };
    const seenFp = new Map(), seenCredit = new Map();
    const rows = [];
    let blank = 0;

    table.rows.forEach((cells, i) => {
      const rec = prepareRow(cells, table.firstDataRow + i, map, ctx);
      if (!rec) { blank++; return; }
      rec.fingerprint = fingerprint(rec, ctx.sourceKey || '');
      const errors = rec.issues.filter(x => x.level === 'error');
      rec.match = errors.length ? null : matchRecord(rec.values, dir);
      const creditKey = rec.match && rec.match.memberId ? rec.match.memberId + '|' + rec.values.eventId : null;

      const set = (status, reason, detail) => { rec.status = status; rec.reason = reason; rec.detail = detail || ''; };
      if (errors.length) set('error', errors[0].message, errors.slice(1).map(e => e.message).join(' · '));
      else if (existing.fingerprints.has(rec.fingerprint)) set('duplicate', 'Already imported', 'This exact sign-in was saved by an earlier import');
      else if (seenFp.has(rec.fingerprint)) set('duplicate', 'Repeated row', `Same as row ${seenFp.get(rec.fingerprint)}`);
      else if (creditKey && existing.credits.has(creditKey)) set('duplicate', 'Already credited', `${rec.match.memberName} already has attendance for this event`);
      else if (creditKey && seenCredit.has(creditKey)) set('duplicate', 'Signed in twice', `Duplicate of row ${seenCredit.get(creditKey)}`);
      else set(rec.match.status, rec.match.reason, rec.match.detail);

      if (!seenFp.has(rec.fingerprint)) seenFp.set(rec.fingerprint, rec.rowNumber);
      if (creditKey && !seenCredit.has(creditKey)) seenCredit.set(creditKey, rec.rowNumber);
      rows.push(rec);
    });

    const summary = { total: rows.length, ready: 0, review: 0, unmatched: 0, duplicate: 0, error: 0, warnings: 0, blank };
    rows.forEach(r => {
      summary[r.status]++;
      if (r.status !== 'error' && r.issues.some(x => x.level !== 'error')) summary.warnings++;
    });
    return { rows, summary };
  }

  const api = {
    FIELDS, MAX_ROWS, parseCSV, detectHeaderRow, toTable, autoMap, mappingProblems,
    normalizeName, cleanDisplayName, normalizeEmail, normalizePhone, normalizeEid, normalizeYear,
    parseDateTime, nameSimilarity, initialCompatible, buildDirectory, matchRecord, resolveEvent,
    prepareRow, fingerprint, analyze, hash, normKey, toText, eidFromEmail, isSharedEmail, setSharedEmailPatterns,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MinervaIngest = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
