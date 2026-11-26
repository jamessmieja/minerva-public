// Reading the HOA spreadsheet's tabs. The grids copy the real tabs' layouts
// (headers, a name list in one cell, IM Games' one-list-per-column) with invented people.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../js/ingest.js');
const T = require('../js/sheet-tabs.js');

const formTab = [
  ['Timestamp', 'Name', 'Email', 'Phone Number', 'Year', 'Major', 'Have you paid ALPFA dues?', ''],
  ['9/9/2026 17:20:51', 'Ana Ruiz', 'ar111@my.utexas.edu', '5125550101', 'Sophomore', 'Finance', 'Yes', 'audit complete✅'],
  ['9/9/2026 17:25:02', 'Ben Ortiz', 'ben.o@gmail.com', '512-555-0102', 'Junior', 'MIS', 'Yes', ''],
  ['', '', '', '', '', '', '', ''],
];
const eidOnlyTab = [
  ['Timestamp', 'Name', 'EID', 'Phone Number', 'Year', 'Major'],
  ['10/19/2026 17:46:43', 'Cara Diaz', 'cd22222', '956-555-0103', 'Freshman', 'Psychology'],
];
const woaTab = [
  ['Ana Ruiz\nBen Ortiz\nCara Diaz\nMissing - Dan Vega\n'],
  ['', '', '', 'Done ✅'],
];
const imGames = [
  ['GAME 1\nPlayers\nAna Ruiz\nBen Ortiz\nGuests\nEve Long', '', 'GAME 2\nPlayers\nCara Diaz\nAna Ruiz', '', 'GAME 3\nPlayers\nGuests\nBen Ortiz\nFay Moss'],
];

test('category guesses from real tab titles', () => {
  const expect = {
    'GM #1 w/ KPMG': 'gm', 'GM 4': 'gm', 'GM #3 with Equitable Advisors': 'gm',
    'PD Workshop #1': 'workshop', 'Finance Bootcamp #2': 'workshop', 'Tech Workshop #3': 'workshop',
    'Scholarship Workshop: Securing the Bag': 'workshop', 'IR Workshop': 'workshop', 'PD w/ Equitable Advisors': 'workshop',
    'ALPFA x CareerSpring PD Event': 'workshop', 'Marketing Workshop': 'workshop',
    'ALPFA Study Hours #1': 'study_hours', 'WOA #2': 'woa', 'PMP #3': 'pmp', 'IM Games': 'im_player',
    'Company Visit': 'company_trip', 'S.O Dash for Donations': 'service', 'Ready, Set, Go!': 'running',
    'Finance Fundraiser': 'fundraising', 'Carne Asada': 'social', 'ALPFA & Fuego Take on Mavs': 'social',
  };
  for (const [title, cat] of Object.entries(expect)) assert.equal(T.guessCategory(title), cat, title);
  assert.equal(T.guessCategory('Something new'), null, 'no guess rather than a wrong one');
});

test('Google Form tabs are recognised whatever identifier columns they have', () => {
  const a = T.classifyTab(formTab);
  assert.equal(a.kind, 'form');
  assert.equal(a.rows, 2, 'blank rows are not counted');
  assert.ok(a.map.email != null && a.map.phone != null && a.map.timestamp != null);
  const b = T.classifyTab(eidOnlyTab);
  assert.equal(b.kind, 'form');
  assert.ok(b.map.eid != null);
  assert.equal(T.firstDate(formTab, a), '2026-09-09');
  assert.deepEqual(T.suggestEvent('GM #1 w/ KPMG', formTab), { name: 'GM #1 w/ KPMG', date: '2026-09-09', categoryId: 'gm' });
});

test('name lists: one cell of names, markers and "Missing –" entries handled', () => {
  const info = T.classifyTab(woaTab);
  assert.equal(info.kind, 'names');
  assert.equal(info.lists.length, 1);
  assert.deepEqual(info.lists[0].names, ['Ana Ruiz', 'Ben Ortiz', 'Cara Diaz']);
  assert.deepEqual(info.lists[0].missing, ['Dan Vega'], 'missing people are not counted as attending');
  assert.equal(T.suggestEvent('WOA #1', woaTab, info).date, '', 'no timestamps, so IR enters the date');
});

test('IM Games: each column is its own game', () => {
  const info = T.classifyTab(imGames);
  assert.equal(info.kind, 'names');
  assert.deepEqual(info.lists.map(l => l.heading), ['GAME 1', 'GAME 2', 'GAME 3']);
  assert.deepEqual(info.lists[0].names, ['Ana Ruiz', 'Ben Ortiz', 'Eve Long']);
  assert.deepEqual(info.lists[2].names, ['Ben Ortiz', 'Fay Moss']);
});

test('empty and unreadable tabs', () => {
  assert.equal(T.classifyTab([]).kind, 'empty');
  assert.equal(T.classifyTab([['', ''], ['']]).kind, 'empty');
  assert.equal(T.classifyTab([['Total', '42'], ['Notes', 'n/a']]).kind, 'unknown');
});

test('a name alone never credits: exact matches become suggestions for IR', () => {
  const members = [
    { id: 'm1', name: 'Ana Ruiz', emails: ['ar111@my.utexas.edu'], eid: 'ar111' },
    { id: 'm2', name: 'Ben Ortiz', emails: ['ben.o@gmail.com'] },
  ];
  const info = T.classifyTab(woaTab);
  const a = T.nameListAnalysis(info.lists[0], { eventId: 'evt_woa1', members, sourceKey: 'sheet:123' });
  assert.equal(a.summary.ready, 0, 'nothing is credited automatically');
  const ana = a.rows.find(r => r.values.name === 'Ana Ruiz');
  assert.equal(ana.status, 'review');
  assert.deepEqual(ana.match.candidates.map(c => c.id), ['m1']);
  assert.equal(a.rows.find(r => r.values.name === 'Cara Diaz').status, 'unmatched');
  const again = T.nameListAnalysis(info.lists[0], { eventId: 'evt_woa1', members, sourceKey: 'sheet:123' });
  assert.deepEqual(again.rows.map(r => r.fingerprint), a.rows.map(r => r.fingerprint), 'stable fingerprints, so re-syncing adds nothing');
});

test('content hash changes only when the tab changes', () => {
  const h = T.contentHash(formTab);
  assert.equal(T.contentHash(JSON.parse(JSON.stringify(formTab))), h);
  assert.notEqual(T.contentHash(formTab.concat([['9/9/2026 18:00:00', 'New Person', 'np@utexas.edu']])), h);
});
