/* Minerva · synthetic sample data
   Every name, email, phone number and EID here is invented. Phone numbers use the
   fictional 555-01xx range. Real member data never belongs in this folder. */
(function (root) {
  'use strict';

  function rng(seed) { // mulberry32: deterministic so the sample looks the same every time
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const FIRST = ['Alejandro', 'Camila', 'Diego', 'Elena', 'Gabriel', 'Lucia', 'Javier', 'Natalia', 'Miguel', 'Ana', 'Carlos', 'Paula',
    'Ricardo', 'Daniela', 'Emilio', 'Victoria', 'Fernando', 'Mariana', 'Sebastian', 'Renata', 'Adrian', 'Ximena', 'Tomas', 'Gabriela',
    'Nicolas', 'Julia', 'Manuel', 'Adriana', 'Eduardo', 'Bianca', 'Rafael', 'Carolina', 'Hector', 'Alexis', 'Ivan', 'Jasmine', 'Omar', 'Nadia'];
  const LAST = ['Alvarez', 'Benitez', 'Castillo', 'Delgado', 'Escobar', 'Fuentes', 'Guerrero', 'Herrera', 'Ibarra', 'Jimenez', 'Leon',
    'Morales', 'Navarro', 'Ortega', 'Pacheco', 'Quintero', 'Ramos', 'Salazar', 'Trevino', 'Valdez', 'Zamora', 'Aguilar', 'Barrera',
    'Cardenas', 'Duarte', 'Espinoza', 'Figueroa', 'Gallegos', 'Hinojosa', 'Luna', 'Medina', 'Rosales', 'Serrano', 'Villarreal'];
  const YEARS = ['Freshman', 'Sophomore', 'Junior', 'Senior'];
  const MAJORS = ['Finance', 'Accounting', 'MIS', 'Economics', 'Management', 'Marketing', 'Business Honors', 'Computer Science', 'Statistics'];

  const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

  // Hand-written members that the sample sign-in sheet exercises on purpose.
  const SPECIAL = [
    { name: 'Maria Garcia',   email: 'mgarcia@utexas.edu',  year: 'Junior',    phone: '5125550101' },
    { name: 'Daniel Rios',    email: 'drios@utexas.edu',    year: 'Junior',    phone: '5125550102' },
    { name: 'Daniel Rios',    email: 'drios4@utexas.edu',   year: 'Freshman',  phone: '' },            // namesake
    { name: 'Sofia Lopez',    email: 'slopez@utexas.edu',   year: 'Sophomore', phone: '5125550104' },
    { name: 'Andrés Peña',    email: 'apena@utexas.edu',    year: 'Senior',    phone: '5125550105' },
    { name: 'Chris Tran',     email: 'ctran@utexas.edu',    year: 'Junior',    phone: '' },
    { name: 'Valeria Méndez', email: 'vmendez@utexas.edu',  year: 'Sophomore', phone: '5125550107' },
    { name: 'Isabel Torres',  email: 'itorres@utexas.edu',  year: 'Senior',    phone: '5125550108' },
    { name: 'Mateo Cruz',     email: 'mcruz@utexas.edu',    year: 'Freshman',  phone: '5125550109' },
    { name: 'Lucas Romero',   email: 'lromero@utexas.edu',  year: 'Junior',    phone: '5125550110' },
  ];

  function buildMembers() {
    const r = rng(1919);
    const members = [];
    const usedEmail = new Set();
    const eid = name => {
      const letters = slug(name).replace(/[aeiou]/g, '').slice(0, 2) || 'xx';
      return letters + String(10000 + Math.floor(r() * 89999)).slice(0, 5);
    };
    SPECIAL.forEach((s, i) => {
      usedEmail.add(s.email);
      members.push({ id: 'mem_' + String(i + 1).padStart(3, '0'), name: s.name, emails: [s.email], phone: s.phone, eid: eid(s.name),
        year: s.year, major: MAJORS[i % MAJORS.length], paid: true, package: i % 3 ? 'Semester' : 'Full year' });
    });
    let n = 0, phoneN = 11;
    while (members.length < 96) {
      const f = FIRST[Math.floor(r() * FIRST.length)], l = LAST[Math.floor(r() * LAST.length)];
      const name = `${f} ${l}`;
      if (members.some(m => m.name === name)) continue;
      let email = slug(f)[0] + slug(l) + '@utexas.edu';
      if (usedEmail.has(email)) email = slug(f).slice(0, 2) + slug(l) + '@utexas.edu';
      if (usedEmail.has(email)) continue;
      usedEmail.add(email);
      const hasPhone = r() < 0.6 && phoneN < 100;
      members.push({
        id: 'mem_' + String(members.length + 1).padStart(3, '0'), name, emails: [email],
        phone: hasPhone ? '51255501' + String(phoneN++).padStart(2, '0') : '', eid: eid(name),
        year: YEARS[Math.floor(r() * 4)], major: MAJORS[Math.floor(r() * MAJORS.length)], paid: true,
        package: r() < 0.35 ? 'Full year' : 'Semester',
      });
      n++;
    }
    return members;
  }

  /* HOA point categories, as on the "HOA Fall 26" tab. Officers can change these;
     an event's points come from its category. Fundraising is per shift, so each
     shift is its own event. */
  const CATEGORIES = [
    { id: 'gm', name: 'GMs', points: 10 },
    { id: 'capstone', name: 'Capstone', points: 25 },
    { id: 'service', name: 'Service', points: 17 },
    { id: 'social', name: 'Social/IR events', points: 13 },
    { id: 'workshop', name: 'Workshops', points: 15 },
    { id: 'im_player', name: 'IM Games Player', points: 10 },
    { id: 'im_support', name: 'IM Games Support', points: 5 },
    { id: 'running', name: 'Running', points: 5 },
    { id: 'pmp', name: 'PMP Sign Up', points: 15 },
    { id: 'woa', name: 'WOA Sign Up', points: 15 },
    { id: 'lunchmigos', name: 'Lunchmigos', points: 13 },
    { id: 'fundraising', name: 'Fundraising (per shift)', points: 4 },
    { id: 'company_trip', name: 'Company Trips', points: 15 },
    { id: 'study_hours', name: 'Study Hours', points: 5 },
  ];
  const pts = id => CATEGORIES.find(c => c.id === id).points;

  const EVENTS = [
    { id: 'evt_gm1',  code: 'GM1',  name: 'General Meeting #1', type: 'General meeting', categoryId: 'gm',       date: '2026-08-27', points: pts('gm') },
    { id: 'evt_gm2',  code: 'GM2',  name: 'General Meeting #2', type: 'General meeting', categoryId: 'gm',       date: '2026-09-01', points: pts('gm') },
    { id: 'evt_gm3',  code: 'GM3',  name: 'General Meeting #3', type: 'General meeting', categoryId: 'gm',       date: '2026-09-03', points: pts('gm') },
    { id: 'evt_rw1',  code: 'RW1',  name: 'Résumé Workshop',    type: 'Workshop',        categoryId: 'workshop', date: '2026-09-10', points: pts('workshop') },
    { id: 'evt_soc1', code: 'SOC1', name: 'Fall Social',        type: 'Social/IR',       categoryId: 'social',   date: '2026-09-12', points: pts('social') },
    { id: 'evt_gm4',  code: 'GM4',  name: 'General Meeting #4', type: 'General meeting', categoryId: 'gm',       date: '2026-09-17', points: pts('gm') },
  ];

  /* A starting database: GM #1 and GM #2 already imported, so history has content. */
  function seedState() {
    const H = root.MinervaIngest;
    const members = buildMembers();
    const r = rng(303);
    members.forEach(m => { m.aliases = []; m.createdAt = '2026-08-20T12:00:00'; m.updatedAt = null; m.updatedBy = null; });
    const byName = n => members.find(m => m.name === n);
    const state = {
      version: 2,
      // Sample sign-in accounts. Real accounts will come from Supabase Auth (Google sign-in).
      users: [
        { id: 'usr_officer', name: 'James Smieja', initials: 'JS', role: 'officer', title: 'Internal Relations', memberId: null },
        { id: 'usr_maria', name: 'Maria Garcia', initials: 'MG', role: 'member', title: 'Member', memberId: byName('Maria Garcia').id },
        { id: 'usr_sofia', name: 'Sofia Lopez', initials: 'SL', role: 'member', title: 'Member', memberId: byName('Sofia Lopez').id },
        { id: 'usr_andres', name: 'Andrés Peña', initials: 'AP', role: 'member', title: 'Member', memberId: byName('Andrés Peña').id },
      ],
      members, events: EVENTS.map(e => Object.assign({}, e)), categories: CATEGORIES.map(c => Object.assign({}, c)),
      attendance: [], points: [], fingerprints: {}, reviewQueue: [], runs: [], lastSync: {},
      sources: [], remoteSheets: {}, corrections: [], decisions: [], audit: [],
    };
    [['evt_gm1', 'GM #1 Sign-in (responses)', '2026-08-27T21:04:00', 58, 'imp_seed1', 'succeeded'],
     ['evt_gm2', 'GM #2 Sign-in (responses)', '2026-09-01T20:41:00', 61, 'imp_seed2', 'completed_with_issues']].forEach(([evId, label, at, count, impId, status], k) => {
      const pool = [byName('Maria Garcia')].concat(members.slice(10).sort(() => r() - 0.5).slice(0, count - 1));
      pool.forEach((m, i) => {
        const key = m.id + '|' + evId;
        const fp = 'row:' + H.hash(key + '|seed');
        state.attendance.push({ id: `att_${k}_${i}`, key, memberId: m.id, eventId: evId, checkedInAt: at, importId: impId, fingerprint: fp, method: 'email' });
        state.points.push({ id: `pts_${k}_${i}`, key: key + '|attendance', memberId: m.id, eventId: evId, points: pts('gm'), reason: 'Event attendance', importId: impId });
        state.fingerprints[fp] = impId;
      });
      const sourceKey = H.normKey(label);
      state.runs.unshift({
        id: impId, sourceKey, sourceLabel: label, fileName: label + '.csv', fileType: 'CSV', sheetName: '', eventId: evId,
        user: 'James Smieja', startedAt: at.replace(/:00$/, ':00'), finishedAt: at.replace(/00$/, '06'), status,
        counts: { processed: count + (status === 'succeeded' ? 1 : 4), created: count + (status === 'succeeded' ? 0 : 2), duplicates: 1, unmatched: status === 'succeeded' ? 0 : 1, review: status === 'succeeded' ? 0 : 1, failed: status === 'succeeded' ? 0 : 1, attendance: count, points: count * pts('gm') },
        errors: status === 'succeeded' ? [] : [{ row: 47, name: 'Leo Vargas', message: 'Missing email', original: { name: 'Leo Vargas', email: '', timestamp: '9/1/2026 19:05:12' }, eventId: evId, resolvedBy: null, resolvedAt: null, outcome: null }], note: '',
      });
      state.lastSync[sourceKey] = at.replace(/00$/, '06');
    });

    // A Google Form whose linked response spreadsheet is already connected but never synced.
    state.remoteSheets[GM4_SHEET_ID] = { title: 'GM #4 Check-in (Responses)', worksheets: { 'Form Responses 1': gm4Rows(members), 'Summary': [['Responses', '29'], ['Form', 'GM #4 Check-in']] }, version: 1 };
    state.sources.push({
      id: 'src_gm4', kind: 'google_form', key: 'gs:' + GM4_SHEET_ID + ':form responses 1', label: 'GM #4 Check-in (Google Form)',
      url: 'https://docs.google.com/spreadsheets/d/' + GM4_SHEET_ID + '/edit', spreadsheetId: GM4_SHEET_ID, worksheet: 'Form Responses 1',
      eventMode: 'fixed', eventId: 'evt_gm4', mapping: null, status: 'never', lastAttemptAt: null, lastSuccessAt: null, lastError: null,
      cursor: null, createdBy: 'James Smieja', createdAt: '2026-09-15T10:00:00',
    });

    // The paid-member roster tab, with the real sheet's column names and invented people.
    state.remoteSheets[ROSTER_SHEET_ID] = { title: 'HOA Audit 26-27 (sample)', worksheets: { 'DATA ALPFA Audit 26-27': rosterRows(members), 'HOA Fall 26': [['Name', 'TOTAL']] }, version: 1 };
    state.sources.push({
      id: 'src_roster', kind: 'roster', key: 'gs:' + ROSTER_SHEET_ID + ':data alpfa audit 26-27', label: 'Paid-member roster 26–27',
      url: 'https://docs.google.com/spreadsheets/d/' + ROSTER_SHEET_ID + '/edit', spreadsheetId: ROSTER_SHEET_ID, worksheet: 'DATA ALPFA Audit 26-27',
      rosterId: '2026-27', eventMode: 'none', eventId: '', mapping: null, status: 'never', lastAttemptAt: null, lastSuccessAt: null, lastError: null,
      cursor: null, createdBy: 'James Smieja', createdAt: '2026-09-15T10:00:00',
    });

    // One member request waiting for an officer.
    state.corrections.push({
      id: 'cor_seed1', memberId: byName('Sofia Lopez').id, userId: 'usr_sofia', eventId: 'evt_gm2', eventName: 'General Meeting #2',
      approxDate: '2026-09-01', explanation: 'I came late (around 7:15) after my lab and the sign-in form had already closed.',
      status: 'pending', createdAt: '2026-09-02T09:12:00', decidedBy: null, decidedAt: null, note: '', outcome: null,
    });
    return state;
  }

  /* ---------- simulated roster tab ----------
     Same columns as the real "DATA ALPFA Audit 26-27" tab. Every value is invented. */
  const ROSTER_SHEET_ID = '1SampleRosterTabMinervaDemo000000000001';
  function rosterRows(members) {
    const header = ['Name', 'Email', 'Grade', 'Major', 'Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?', 'UT EID', 'Email Address',
      'Added to Slack?', 'Semester/FullYr', 'New or Returning Member?', 'Which Package Are You Paying For?'];
    const rows = members.slice(0, members.length - 2).map((m, i) => [
      m.name, m.emails[0], i % 7 === 0 ? m.year.replace('Freshman', 'Freshmen') : m.year, m.major, 'Prefer not to say', 'Sample', 'No', 'Yes',
      i % 5 === 0 ? m.eid.toUpperCase() : m.eid, i === 3 ? 'alpfa.finance@example.org' : '', 'TRUE',
      m.package === 'Full year' ? 'Full' : 'Semester', i % 3 ? 'Returning' : 'New!', m.package === 'Full year' ? 'Full Year' : 'Semester']);
    rows.push(['Nora Quintanilla', 'nq4821@eid.utexas.edu', 'Freshmen', 'Accounting', 'Prefer not to say', 'Sample', 'Yes', 'Yes', '', 'nora.q.sample@gmail.com', 'FALSE', 'Full', 'New', 'Full Year']);
    rows.push(['Tomas Echeverria', 'techeverria.sample@gmail.com', 'Junior', 'Finance', 'Prefer not to say', 'Sample', 'No', 'No', 'te7731', '', 'TRUE', 'Semester', 'New', 'Semester']);
    rows.push(['Tomas Echeverria', 'techeverria.sample@gmail.com', 'Junior', 'Finance', '', '', '', '', 'TE7731', '', 'TRUE', 'Semester', 'New', 'Semester']); // pasted twice
    rows.push(['', '', '', '', '', '', '', '', '', '', '', '', '', '']);
    return [header].concat(rows);
  }

  /* ---------- simulated Google Form (GM #4) ---------- */
  const GM4_SHEET_ID = '1SampleGm4FormResponsesMinervaDemo0001';
  const fmtPhone = p => (p ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : '');

  function gm4Rows(members) {
    const r = rng(417);
    const byName = n => members.find(m => m.name === n);
    const header = ['Timestamp', 'Email Address', 'Full Name', 'Phone Number', 'Classification'];
    const picks = [byName('Maria Garcia'), byName('Andrés Peña')].concat(members.slice(10).sort(() => r() - 0.5).slice(0, 27));
    const rows = picks.map((m, i) => [`9/17/2026 18:${String(31 + i).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}`, m.emails[0], m.name, r() < 0.5 ? fmtPhone(m.phone) : '', m.year]);
    rows[6][1] = rows[6][1].replace('@utexas.edu', '@utexsa.edu');   // typo, fixed later in the sheet
    return [header].concat(rows);
  }

  /* What happens on Google's side between syncs: new responses arrive, someone fixes a typo, a test row is deleted. */
  function simulateFormActivity(sheet, members, round) {
    const grid = sheet.worksheets['Form Responses 1'];
    const r = rng(500 + round);
    const taken = new Set(grid.slice(1).map(row => String(row[1]).toLowerCase()));
    const fresh = members.slice(10).filter(m => !taken.has(m.emails[0])).sort(() => r() - 0.5).slice(0, 4);
    const changes = { added: fresh.length, edited: 0, removed: 0 };
    fresh.forEach((m, i) => grid.push([`9/17/2026 19:${String(10 + round * 5 + i).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}`, m.emails[0], m.name, fmtPhone(m.phone), m.year]));
    const typo = grid.findIndex(row => /@utexsa\.edu$/.test(String(row[1])));
    if (typo > 0) { grid[typo][1] = grid[typo][1].replace('@utexsa.edu', '@utexas.edu'); changes.edited++; }
    if (round === 1 && grid.length > 12) { grid.splice(12, 1); changes.removed++; }
    sheet.version++;
    return changes;
  }

  /* The GM #3 sign-in sheet, shaped like a Google Forms response export.
     Deliberate problems are mixed in among normal rows. */
  function signInRows(members) {
    const r = rng(84);
    const header = ['Timestamp', 'Full Name (First and Last)', 'UT Email', 'Phone #', 'Year', 'Major'];
    const fmtPhone = p => (p ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : '');
    let minute = 0;
    const ts = () => { minute += 1 + Math.floor(r() * 2); const h = 18 + Math.floor((30 + minute) / 60), m = (30 + minute) % 60; return `9/3/2026 ${h}:${String(m).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}`; };
    const rowFor = (m, over) => Object.assign([ts(), m.name, m.emails[0], r() < 0.7 ? fmtPhone(m.phone) : '', m.year, m.major], over || {});
    const byName = n => members.find(m => m.name === n);
    const rows = [];

    const regulars = members.slice(10).sort(() => r() - 0.5).slice(0, 74);
    regulars.forEach((m, i) => {
      const row = rowFor(m);
      if (i % 9 === 3) row[1] = '  ' + m.name.toLowerCase() + ' ';           // messy casing / spacing
      if (i % 11 === 5) row[2] = m.emails[0].toUpperCase();                    // shouting email
      if (i % 13 === 7) row[4] = m.year.slice(0, 2).toLowerCase() + '.';       // "jr."
      rows.push(row);
      if (i === 20) {
        rows.push(rowFor(byName('Maria Garcia')));
        rows.push(['9/3/2026 18:58:04', 'Daniel Rios', 'danny.rios@gmail.com', '', '', 'Finance']);            // ambiguous namesakes
        rows.push(['9/3/2026 18:59:30', 'Sofia L.', 'sofia.l@gmail.com', '', 'Sophomore', 'MIS']);              // possible match only
      }
      if (i === 35) {
        const first = rowFor(byName('Andrés Peña'));
        rows.push(first);
        rows.push(['', '', '', '', '', '']);                                                                     // blank row
        rows.push(Object.assign(first.slice(), { 0: ts(), 3: '' }));                                             // signed in twice
      }
      if (i === 48) {
        rows.push(['9/3/2026 19:20:10', 'Chris T.', '', '', 'Junior', 'Accounting']);                           // missing email
        rows.push(Object.assign(rowFor(byName('Valeria Méndez')), { 0: '9-3-26' }));                            // non-standard date
      }
      if (i === 60) {
        rows.push(['9/3/2026 19:31:45', 'Jordan Blake', 'jblake@utexas.edu', '(512) 555-0199', 'Sophomore', 'Economics']); // not a paid member
        rows.push(['9/3/2026 19:32:20', 'Isabel Torres', 'itorres@utexas.edu', fmtPhone(byName('Mateo Cruz').phone), 'Senior', 'Finance']); // email ≠ phone owner
        rows.push(Object.assign(rowFor(byName('Lucas Romero')), { 0: '13/45/2026 7:02 PM' }));                  // malformed date
      }
    });
    return [header].concat(rows);
  }

  function toCSV(grid) {
    return grid.map(r => r.map(c => {
      const s = String(c == null ? '' : c);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\r\n');
  }

  root.MinervaSample = { seedState, signInRows, toCSV, EVENTS, CATEGORIES, simulateFormActivity, GM4_SHEET_ID, ROSTER_SHEET_ID, rosterRows };
})(typeof globalThis !== 'undefined' ? globalThis : this);
