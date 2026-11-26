import test from 'node:test';
import assert from 'node:assert/strict';
import { M, R, S, I, newStore, asMember, memberByName } from './helpers.mjs';

// Headers copied from the real "DATA ALPFA Audit 26-27" tab; all values invented.
const HEADERS = ['Name', 'Email', 'Grade', 'Major', 'Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?', 'UT EID', 'Email Address',
  'Added to Slack?', 'Semester/FullYr', 'New or Returning Member?', 'Which Package Are You Paying For?'];
const rosterSheet = store => store.state.remoteSheets[S.ROSTER_SHEET_ID].worksheets['DATA ALPFA Audit 26-27'];

test('the real roster columns map, and demographic columns are never imported', () => {
  const { map, sensitive, problems } = R.mapRoster(HEADERS);
  assert.deepEqual(problems, []);
  assert.deepEqual([map.name, map.email, map.year, map.major, map.eid, map.email2, map.slack, map.term, map.status, map.package], [0, 1, 2, 3, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(sensitive, ['Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?']);
});

test('first roster sync: adds new members, updates existing ones, flags problems, imports no demographics', async () => {
  const store = newStore();
  const before = store.state.members.length;
  const res = await store.syncRoster('src_roster');
  assert.ok(!res.failed, res.note);
  assert.equal(res.summary.create, 2, 'two people new to the directory');
  assert.equal(res.summary.problem, 1, 'the row pasted twice');
  assert.match(res.problems[0].message, /Same person as row/);
  assert.equal(res.summary.missing, 2, 'two paid members are not on the tab');
  assert.equal(store.state.members.length, before + 2);
  const nora = memberByName(store, 'Nora Quintanilla');
  assert.equal(nora.eid, 'nq4821', 'EID taken from the @eid.utexas.edu address');
  assert.equal(nora.year, 'Freshman', '"Freshmen" normalized');
  assert.deepEqual(nora.emails, ['nq4821@eid.utexas.edu', 'nora.q.sample@gmail.com']);
  assert.equal(nora.paid, true);
  for (const m of store.state.members) {
    for (const k of ['gender', 'Gender', 'ethnicity', 'firstGen', 'inState']) assert.ok(!(k in m), `${k} must not be stored`);
    assert.ok(!(m.emails || []).some(e => e.startsWith('alpfa.')), 'shared club inboxes are not stored as member emails');
  }
  assert.deepEqual(res.sensitive, ['Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?']);
});

test('re-syncing an unchanged roster changes nothing; edits on the tab flow in; nobody is deleted', async () => {
  const store = newStore();
  await store.syncRoster('src_roster');
  const count = store.state.members.length;
  const again = await store.syncRoster('src_roster');
  assert.equal(again.summary.create, 0);
  assert.equal(again.summary.update, 0);

  const sheet = rosterSheet(store);
  const row = sheet.findIndex(r => r[0] === 'Maria Garcia');
  sheet[row][3] = 'Finance & Accounting';
  const switched = memberByName(store, 'Maria Garcia').package === 'Full year' ? 'Semester' : 'Full Year';
  sheet[row][11] = switched === 'Semester' ? 'Semester' : 'Full';
  sheet[row][13] = switched;
  sheet.splice(sheet.findIndex(r => r[0] === 'Chris Tran'), 1);
  const third = await store.syncRoster('src_roster');
  assert.equal(third.summary.update, 1);
  assert.deepEqual(third.updated[0].fields.sort(), ['major', 'package'].sort());
  assert.equal(memberByName(store, 'Maria Garcia').major, 'Finance & Accounting');
  assert.equal(store.state.members.length, count, 'removed rows never delete members');
  const chris = memberByName(store, 'Chris Tran');
  assert.equal(chris.rosterStatus, 'missing');
  assert.equal(chris.paid, true, 'still paid until an officer decides');
  store.resolveMissingMember(chris.id, 'unpaid');
  assert.equal(memberByName(store, 'Chris Tran').paid, false);
});

test('members are matched by EID or email, never by name; conflicts are reported, not guessed', async () => {
  const store = newStore();
  const sheet = rosterSheet(store);
  // the last two sample members are not on the tab, so their IDs aren't repeated elsewhere
  const [a, b] = store.state.members.slice(-2);
  // a different person who happens to share a name with an existing member
  sheet.push(['Maria Garcia', 'mgarcia.second@gmail.com', 'Freshmen', 'Biology', '', '', '', '', 'mg99999', '', 'TRUE', 'Semester', 'New', 'Semester']);
  // one member's EID with another member's email
  sheet.push(['Mixed Up', b.emails[0], 'Junior', 'x', '', '', '', '', a.eid, '', 'TRUE', 'Semester', 'New', 'Semester']);
  const res = await store.syncRoster('src_roster');
  assert.ok(res.created.some(c => c.name === 'Maria Garcia'), 'a namesake with a different EID is a new member');
  assert.equal(store.state.members.filter(m => m.name === 'Maria Garcia').length, 2);
  assert.ok(res.problems.some(p => p.message === `EID belongs to ${a.name} but email belongs to ${b.name}`));
});

test('roster sync is officer-only, refuses a second run at the same time, and keeps state on Google errors', async () => {
  const store = newStore();
  asMember(store, 'usr_maria');
  await assert.rejects(() => store.syncRoster('src_roster'), M.AccessError);
  store.signInAs('usr_officer');
  store.google.latency = 15;
  const [a, b] = await Promise.all([store.syncRoster('src_roster'), store.syncRoster('src_roster')]);
  assert.ok(a.skipped || b.skipped);
  const count = store.state.members.length;
  store.google.failNext = 'Google Sheets API quota exceeded';
  const failed = await store.syncRoster('src_roster');
  assert.equal(failed.failed, true);
  assert.equal(store.state.members.length, count);
  assert.equal(store.listGoogleSources().find(s => s.id === 'src_roster').status, 'error');
});
