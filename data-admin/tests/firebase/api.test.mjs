// Server routes (what Vercel runs), tested against the Firestore + Auth emulators
// with a mock Google Sheets client. Synthetic data only; never a real project.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createApi, DEFAULT_CATEGORIES } from '../../../api/_lib/api-handlers.mjs';
import { createRateLimiter } from '../../../api/_lib/rate-limit.mjs';
import { decode } from '../../../api/_lib/backup.mjs';

const require = createRequire(import.meta.url);
require('../../js/ingest.js'); require('../../js/sample-data.js');
const I = globalThis.MinervaIngest, S = globalThis.MinervaSample;

const { FIRESTORE_EMULATOR_HOST: FS, FIREBASE_AUTH_EMULATOR_HOST: AU } = process.env;
assert.ok(FS && AU, 'refusing to run without the Firestore and Auth emulators');
const PROJECT = 'demo-minerva';
const app = initializeApp({ projectId: PROJECT }, 'api-tests');
const db = getFirestore(app), auth = getAuth(app);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const seed = S.seedState(); // invented members; the roster grid below uses the real tab's column names
const google = {
  grid: null, delay: 30, tabs: {}, ids: {},
  async getValues() { await sleep(this.delay); return JSON.parse(JSON.stringify(this.grid)); },
  // the HOA spreadsheet: tab name → grid; ids stay fixed per name, like real tab gids
  async getSpreadsheet() { return { title: 'HOA Audit (test)', worksheets: Object.keys(this.tabs).map(name => ({ id: (this.ids[name] ??= 100 + Object.keys(this.ids).length), name, rows: 1000 })) }; },
  async batchGetValues(id, names) { return names.map(n => JSON.parse(JSON.stringify(this.tabs[n] || []))); },
};
const api = createApi({ db, auth, google, env: { BOOTSTRAP_OFFICER_EMAILS: 'officer.boss@utexas.edu' } });

async function wipe() {
  await fetch(`http://${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${AU}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}
async function tokenFor(email, claims) {
  let user = await auth.getUserByEmail(email).catch(() => null);
  if (!user) user = await auth.createUser({ email, emailVerified: true });
  if (claims) await auth.setCustomUserClaims(user.uid, claims);
  const custom = await auth.createCustomToken(user.uid);
  const r = await fetch(`http://${AU}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-key`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) });
  const j = await r.json();
  assert.ok(j.idToken, JSON.stringify(j));
  return j.idToken;
}
async function call(name, token, body = {}, method = 'POST') {
  const req = { method, headers: token ? { authorization: 'Bearer ' + token } : {}, body };
  const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await api.handle(name, req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
const officerToken = () => tokenFor('officer.boss@utexas.edu', { role: 'officer' });
async function setUpDirectory(officer) {
  google.grid = S.rosterRows(seed.members);
  await call('setup', officer);
  for (const e of seed.events) await call('saveEvent', officer, { id: e.id, name: e.name, date: e.date, categoryId: e.categoryId });
  return call('rosterSync', officer);
}

beforeEach(async () => { await wipe(); google.delay = 30; google.tabs = {}; google.ids = {}; });

test('every route needs a valid sign-in and POST', async () => {
  assert.equal((await call('setup', null)).status, 401);
  assert.equal((await call('setup', 'not-a-token')).status, 401);
  assert.equal((await call('setup', await officerToken(), {}, 'GET')).status, 405);
});

test('members are refused every officer route', async () => {
  const member = await tokenFor('someone@utexas.edu', { roles: [], memberId: 'mem_001' });
  for (const r of ['setup', 'saveEvent', 'rosterSync', 'rosterUpload', 'importCommit', 'reviewResolve', 'correctionDecide', 'setRoles', 'listRoles', 'dashboardData']) {
    assert.equal((await call(r, member, { id: 'x', itemId: 'x', memberId: 'x', email: 'a@b.co', decision: 'approve', table: { headers: [], rows: [] } })).status, 403, r);
  }
});

test('session: bootstrap officer, exact-email member linking, shared inboxes never link', async () => {
  const first = await tokenFor('officer.boss@utexas.edu');
  const s = await call('session', first);
  assert.deepEqual([s.status, s.body.roles], [200, ['executive', 'internal_relations']]);
  const bossClaims = (await auth.getUserByEmail('officer.boss@utexas.edu')).customClaims;
  assert.deepEqual(bossClaims.roles, ['executive', 'internal_relations']);
  assert.equal('role' in bossClaims, false, 'the old field is gone');

  await setUpDirectory(await officerToken());
  const maria = seed.members.find(m => m.name === 'Maria Garcia');
  const linked = await call('session', await tokenFor(maria.emails[0]));
  assert.equal(linked.body.linked, true);
  const claims = (await auth.getUserByEmail(maria.emails[0])).customClaims;
  assert.deepEqual(claims.roles, []);
  assert.ok(claims.memberId, 'linked to a member document');
  assert.equal((await db.doc(`members/${claims.memberId}`).get()).get('name'), 'Maria Garcia');

  const stranger = await call('session', await tokenFor('not.on.roster@gmail.com'));
  assert.deepEqual([stranger.body.roles, stranger.body.linked], [[], false]);
  const shared = await call('session', await tokenFor('alpfa.finance@example.org'));
  assert.equal(shared.body.linked, false, 'a club inbox is never linked to a person');
});

test('setup and events: categories are created once; event points come from the category', async () => {
  const officer = await officerToken();
  assert.equal((await call('setup', officer)).body.created, DEFAULT_CATEGORIES.length);
  assert.equal((await call('setup', officer)).body.created, 0);
  const bad = await call('saveEvent', officer, { name: 'x', date: 'soon', categoryId: 'nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.fields).sort(), ['categoryId', 'date', 'name']);
  const ok = await call('saveEvent', officer, { name: 'GM #4 with Deloitte', date: '2026-10-21', categoryId: 'gm' });
  assert.equal((await db.doc(`events/${ok.body.id}`).get()).get('points'), 10);
});

test('roster sync through the route: fills the directory, one run at a time, re-run is a no-op', async () => {
  const officer = await officerToken();
  const first = await setUpDirectory(officer);
  assert.equal(first.status, 200);
  assert.equal(first.body.created.length, seed.members.length - 2 + 2, 'every distinct roster row becomes a member');
  assert.ok(first.body.problems.some(p => /Same person as row/.test(p.message)));
  const count = (await db.collection('members').count().get()).data().count;
  google.delay = 400; // slow Google so the two runs genuinely overlap
  const [a, b] = await Promise.all([call('rosterSync', officer), call('rosterSync', officer)]);
  google.delay = 30;
  assert.ok(a.body.skipped || b.body.skipped, 'overlapping runs are refused: ' + JSON.stringify([a.status, a.body.skipped, a.body.error, b.status, b.body.skipped, b.body.error]));
  assert.equal((await db.collection('members').count().get()).data().count, count, 'and nothing is duplicated');
  const again = await call('rosterSync', officer);
  assert.equal(again.body.created.length, 0);
  assert.equal(again.body.updated.length, 0);
  const src = await db.doc('sources/roster').get();
  assert.ok(src.get('lastSuccessAt'));
  assert.equal((await db.doc('locks/roster').get()).exists, false, 'lock released');
});

test('upload import: the server re-analyzes and credits once; re-sending adds nothing', async () => {
  const officer = await officerToken();
  await setUpDirectory(officer);
  const grid = S.signInRows(seed.members);
  const table = { headers: grid[0], rows: grid.slice(1), firstDataRow: 2 };
  const first = await call('importCommit', officer, { table, eventId: 'evt_gm3', sourceLabel: 'GM #3 Sign-in', fileName: 'gm3.csv' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.counts.attendance > 70);
  const again = await call('importCommit', officer, { table, eventId: 'evt_gm3', sourceLabel: 'GM #3 Sign-in', fileName: 'gm3.csv' });
  assert.equal(again.body.counts.attendance, 0);
  assert.equal((await db.collection('attendance').count().get()).data().count, first.body.counts.attendance);
  assert.equal((await call('importCommit', officer, { table: { headers: ['Major'], rows: [] }, eventId: 'evt_gm3' })).status, 400);
});

test('roster upload: preview writes nothing, apply fills the directory, demographics are never stored', async () => {
  const officer = await officerToken();
  await call('setup', officer);
  const grid = S.rosterRows(seed.members); // real tab's column names, invented people, demographic columns included
  const table = { headers: grid[0], rows: grid.slice(1), firstDataRow: 2 };

  const preview = await call('rosterUpload', officer, { table, dryRun: true, fileName: 'roster.csv' });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.create.length, seed.members.length - 2 + 2);
  assert.ok(preview.body.problems.some(p => /Same person as row/.test(p.message)));
  assert.deepEqual(preview.body.sensitive, ['Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?']);
  assert.equal((await db.collection('members').count().get()).data().count, 0, 'a preview writes nothing');

  const applied = await call('rosterUpload', officer, { table, fileName: 'roster.csv' });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.created.length, preview.body.create.length, 'apply does what the preview said');
  for (const d of (await db.collection('members').get()).docs) {
    const keys = Object.keys(d.data()).map(k => k.toLowerCase());
    assert.ok(!keys.some(k => /gender|ethnic|heritage|first ?gen|instate|in\/state/.test(k)), 'no demographic fields: ' + keys.join(','));
  }
  const src = await db.doc('sources/roster').get();
  assert.equal(src.get('lastVia'), 'upload');
  assert.equal(src.get('fileName'), 'roster.csv');

  const again = await call('rosterUpload', officer, { table, fileName: 'roster.csv' });
  assert.deepEqual([again.body.created.length, again.body.updated.length], [0, 0], 're-uploading the same file changes nothing');
  assert.equal((await call('rosterUpload', officer, { table: { headers: ['Major'], rows: [['x']] } })).status, 400, 'no name/EID/email columns');
  assert.equal((await call('rosterUpload', officer, { table: { headers: 'nope', rows: 5 } })).status, 400, 'malformed');
});

test('a lock left by a crashed sync expires; a live one blocks', async () => {
  const officer = await officerToken();
  await setUpDirectory(officer);
  await db.doc('locks/roster').set({ until: new Date(Date.now() + 60_000), by: 'someone' });
  assert.equal((await call('rosterSync', officer)).body.skipped, true);
  await db.doc('locks/roster').set({ until: new Date(Date.now() - 1000), by: 'crashed-run' });
  const r = await call('rosterSync', officer);
  assert.equal(r.status, 200);
  assert.ok(!r.body.skipped, 'an expired lock is taken over');
  assert.equal((await db.doc('locks/roster').get()).exists, false);
});

test('correction decisions and officer management through the routes', async () => {
  const officer = await officerToken();
  await setUpDirectory(officer);
  const andres = (await db.collection('members').where('name', '==', 'Andrés Peña').get()).docs[0];
  await db.doc(`corrections/${andres.id}__evt_rw1`).set({ memberId: andres.id, eventId: 'evt_rw1', eventName: 'Résumé Workshop', approxDate: '2026-09-10', explanation: 'Phone died before the QR sign-in.', status: 'pending' });
  const ok = await call('correctionDecide', officer, { id: `${andres.id}__evt_rw1`, decision: 'approve' });
  assert.equal(ok.body.outcome, 'credited 15 pt');
  assert.equal((await call('correctionDecide', officer, { id: `${andres.id}__evt_rw1`, decision: 'approve' })).status, 400);

  await tokenFor('new.officer@utexas.edu');
  assert.equal((await call('setRoles', officer, { email: 'new.officer@utexas.edu', roles: ['finance'] })).status, 200);
  assert.deepEqual((await auth.getUserByEmail('new.officer@utexas.edu')).customClaims.roles, ['finance']);
  assert.equal((await call('setRoles', officer, { email: 'officer.boss@utexas.edu', roles: ['finance'] })).status, 400, 'no removing your own Executive role');

  // someone who has never signed in: the roles wait for their first (verified) sign-in
  const inv = await call('setRoles', officer, { email: 'Never.Signed.In@utexas.edu', roles: ['analytics', 'finance'] });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.deepEqual([inv.body.pending, inv.body.roles], [true, ['analytics', 'finance']]);
  const listed = (await call('listRoles', officer)).body.people.find(x => x.email === 'never.signed.in@utexas.edu');
  assert.deepEqual([listed.pending, listed.roles], [true, ['analytics', 'finance']]);
  const first = await call('session', await tokenFor('never.signed.in@utexas.edu'));
  assert.deepEqual([first.body.roles, first.body.refreshToken], [['analytics', 'finance'], true]);
  assert.deepEqual((await auth.getUserByEmail('never.signed.in@utexas.edu')).customClaims.roles, ['analytics', 'finance']);
  assert.equal((await db.doc('roleInvites/never.signed.in@utexas.edu').get()).exists, false, 'used once');
  assert.equal((await call('listRoles', officer)).body.people.find(x => x.email === 'never.signed.in@utexas.edu').pending, undefined);

  // an unverified account with the same email can't claim it
  await call('setRoles', officer, { email: 'unverified@utexas.edu', roles: ['executive'] });
  const u = await auth.createUser({ email: 'unverified@utexas.edu', emailVerified: false });
  const r = await fetch(`http://${AU}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-key`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: await auth.createCustomToken(u.uid), returnSecureToken: true }) });
  const unverified = await call('session', (await r.json()).idToken);
  assert.deepEqual(unverified.body.roles, []);
  assert.equal((await db.doc('roleInvites/unverified@utexas.edu').get()).exists, true);

  // once their account exists, roles are set directly and the old invitation is cleared
  await call('setRoles', officer, { email: 'unverified@utexas.edu', roles: [] });
  assert.equal((await db.doc('roleInvites/unverified@utexas.edu').get()).exists, false);
  // clearing every box withdraws an invitation for someone who never signed in
  await call('setRoles', officer, { email: 'changed.mind@utexas.edu', roles: ['finance'] });
  await call('setRoles', officer, { email: 'changed.mind@utexas.edu', roles: [] });
  assert.equal((await db.doc('roleInvites/changed.mind@utexas.edu').get()).exists, false);
  const acts = (await db.collection('audit').get()).docs.map(d => d.get('action'));
  for (const a of ['roles_invited', 'roles_invite_used', 'roles_invite_removed']) assert.ok(acts.includes(a), a);
});

/* ---------- six roles ---------- */
const ROLE_EMAIL = { executive: 'exec.only@utexas.edu', analytics: 'analytics@utexas.edu', internal_relations: 'ir@utexas.edu', finance: 'finance@utexas.edu', committee_chair: 'chair@utexas.edu' };
const tokenAs = role => tokenFor(ROLE_EMAIL[role], { roles: [role] });

test('old officer accounts are moved to Executive + Internal Relations at their next sign-in', async () => {
  const old = await tokenFor('old.officer@utexas.edu', { role: 'officer' });
  assert.equal((await call('setup', old)).status, 200, 'still works before the move');
  const s = await call('session', old);
  assert.deepEqual([s.body.roles, s.body.refreshToken], [['executive', 'internal_relations'], true]);
  const claims = (await auth.getUserByEmail('old.officer@utexas.edu')).customClaims;
  assert.deepEqual([claims.roles, 'role' in claims], [['executive', 'internal_relations'], false]);
  assert.equal((await call('session', await tokenFor('old.officer@utexas.edu'))).body.refreshToken, false, 'nothing changes the second time');
});

test('each route admits exactly the roles that have its permission', async () => {
  const body = { email: 'x@utexas.edu', roles: [], id: 'x', itemId: 'x', memberId: 'x', decision: 'approve', name: 'x', date: 'x', table: { headers: [], rows: [] } };
  const expect = {   // route → roles that get past the permission check (they may still fail validation with 400)
    setup: ['executive', 'analytics', 'internal_relations'],
    saveEvent: ['executive', 'analytics', 'internal_relations'],
    rosterUpload: ['internal_relations'],
    importCommit: ['internal_relations'],
    reviewResolve: ['internal_relations'],
    correctionDecide: ['executive', 'analytics', 'internal_relations'],
    setRoles: ['executive'],
    listRoles: ['executive'],
    dashboardData: ['executive', 'analytics', 'internal_relations', 'finance', 'committee_chair'],
    sheetTabDecide: ['internal_relations'],
    reviewDismiss: ['internal_relations'],
    pointsAward: ['internal_relations'],
    pointsRevoke: ['executive', 'internal_relations'],   // which kind each may remove is checked per item (awards: IR; deductions: both)
    pointsDock: ['executive', 'internal_relations'],
    eventDetail: ['executive', 'internal_relations'],
    feedbackUpload: ['executive'],
    feedbackDelete: ['executive'],
    pointsDockEdit: ['executive', 'internal_relations'],
    memberDetail: ['executive', 'internal_relations'],
    reportsList: ['executive', 'analytics', 'internal_relations'],
    reportGet: ['executive', 'analytics', 'internal_relations'],
    reportGenerate: ['executive', 'analytics', 'internal_relations'],
    reportNotes: ['executive', 'analytics', 'internal_relations'],
  };
  const tokens = {};
  for (const r of Object.keys(ROLE_EMAIL)) tokens[r] = await tokenAs(r);
  for (const [route, allowed] of Object.entries(expect)) {
    for (const r of Object.keys(ROLE_EMAIL)) {
      const res = await call(route, tokens[r], body);
      if (allowed.includes(r)) assert.notEqual(res.status, 403, `${r} should reach ${route}: ${JSON.stringify(res.body)}`);
      else assert.equal(res.status, 403, `${r} must be refused ${route}`);
    }
  }
});

test('dashboard data leaves out contact details for Finance and Committee Chairs', async () => {
  await setUpDirectory(await officerToken());
  const full = await call('dashboardData', await tokenAs('analytics'));
  assert.equal(full.status, 200);
  assert.equal(full.body.contacts, true);
  assert.ok(full.body.members.some(m => m.emails && m.emails.length), 'Analytics sees emails');
  for (const role of ['finance', 'committee_chair']) {
    const res = await call('dashboardData', await tokenAs(role));
    assert.equal(res.status, 200);
    assert.equal(res.body.contacts, false);
    assert.equal(res.body.members.length, full.body.members.length, 'same people, for totals and leaderboards');
    for (const m of res.body.members) {
      assert.deepEqual(Object.keys(m).filter(k => ['emails', 'eid', 'phone', 'aliases', 'notes'].includes(k)), [], `${role} got contact fields`);
      assert.ok(m.name);
    }
    assert.equal(res.body.pendingReview, null, 'no review-queue counts either');
    assert.equal(res.body.pendingCorrections, null);
  }
});

test('Executive manages roles: several at once, removal signs the person out, unknown roles refused', async () => {
  const exec = await tokenAs('executive');
  const chair = await tokenFor('new.chair@utexas.edu');
  assert.equal((await call('setRoles', exec, { email: 'new.chair@utexas.edu', roles: ['committee_chair', 'finance'] })).status, 200);
  assert.deepEqual((await auth.getUserByEmail('new.chair@utexas.edu')).customClaims.roles, ['finance', 'committee_chair']);
  const listed = await call('listRoles', exec);
  assert.ok(listed.body.people.some(p => p.email === 'new.chair@utexas.edu' && p.roles.length === 2));

  assert.equal((await call('setRoles', exec, { email: 'new.chair@utexas.edu', roles: ['committee_chair', 'admin'] })).status, 400, 'unknown role');
  await sleep(1100); // revocation is recorded to the second; make sure the chair's sign-in is older
  const removed = await call('setRoles', exec, { email: 'new.chair@utexas.edu', roles: ['committee_chair'] });
  assert.equal(removed.body.revoked, true);
  assert.equal((await call('dashboardData', chair)).status, 401, 'their old sign-in no longer works on the server');

  const added = await call('setRoles', exec, { email: 'new.chair@utexas.edu', roles: ['committee_chair', 'analytics'] });
  assert.equal(added.body.revoked, false, 'adding a role doesn’t sign anyone out');
  const audit = await db.collection('audit').where('action', '==', 'roles_set').get();
  assert.equal(audit.size, 3);

  assert.equal((await call('setRoles', await tokenAs('internal_relations'), { email: 'new.chair@utexas.edu', roles: ['executive'] })).status, 403, 'IR can’t grant roles');
});


/* ---------- HOA spreadsheet sync ---------- */
const countOf = async col => (await db.collection(col).count().get()).data().count;
const tabId = async title => (await db.collection('sheetTabs').where('title', '==', title).get()).docs[0].id;

async function spreadsheet() {
  const officer = await officerToken();
  await setUpDirectory(officer);
  const signIns = S.signInRows(seed.members);
  const named = seed.members.filter(m => seed.members.filter(x => x.name === m.name).length === 1).slice(0, 3).map(m => m.name);
  google.tabs = {
    'DATA ALPFA Audit 26-27': S.rosterRows(seed.members),
    'HOA Fall 26': [['Name', 'Email (for the Slack)', 'UT EID', 'GMs - 10 pts', 'TOTAL'],
      ...seed.members.slice(0, 5).map(m => [m.name, m.emails[0], m.eid, '1', '10'])],
    'GM 9 w/ Test Co': signIns,
    'WOA #9': [[named.join('\n') + '\nMissing - Somebody Else'], ['', '', 'Done ✅']],
    'Carne Asada': [],
  };
  return { officer, signIns, named };
}

test('sheet sync: new tabs wait for IR, confirming imports once, unchanged tabs cost nothing', async () => {
  const { officer, signIns } = await spreadsheet();
  const first = await call('sheetsSync', officer);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.newTabs.sort(), ['Carne Asada', 'GM 9 w/ Test Co', 'WOA #9'], 'roster and HOA tabs are not events');
  assert.equal(await countOf('attendance'), 0, 'nothing is credited before IR confirms');
  const gm = (await db.doc(`sheetTabs/${await tabId('GM 9 w/ Test Co')}`).get()).data();
  assert.deepEqual([gm.kind, gm.status, gm.suggestion.categoryId, gm.suggestion.date], ['form', 'new', 'gm', '2026-09-03']);

  const gid = await tabId('GM 9 w/ Test Co');
  const ok = await call('sheetTabDecide', officer, { gid, action: 'confirm', name: 'GM 9 w/ Test Co', date: '2026-09-03', categoryId: 'gm' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const credited = await countOf('attendance');
  assert.ok(credited > 60, 'members on the sign-in sheet are credited: ' + credited);
  const ev = (await db.doc(`events/${ok.body.eventIds[0]}`).get()).data();
  assert.deepEqual([ev.points, ev.sheetGid], [10, gid]);
  assert.equal((await db.doc('sources/hoaCheck').get()).get('compared'), 5, 'totals are compared with the HOA tab');
  const standings = (await db.doc('stats/standings').get()).data();
  assert.equal(standings.totals.length, standings.members);
  assert.ok(standings.totals.every((v, i, a) => i === 0 || a[i - 1] >= v), 'sorted, largest first');
  assert.deepEqual(Object.keys(standings).sort(), ['computedAt', 'members', 'prevTotals', 'top', 'totals']);
  assert.ok(standings.top.length && standings.top.every(t => Object.keys(t).sort().join() === 'move,name,points,rank'), 'the top 10 has names and points, never ids or contact details');

  const runs = await countOf('importRuns');
  const again = await call('sheetsSync', officer);
  assert.equal(again.body.unchanged, 1);
  assert.equal(await countOf('attendance'), credited);
  assert.equal(await countOf('importRuns'), runs, 'an unchanged tab writes nothing at all');

  const newcomer = seed.members.find(m => !signIns.some(row => row[1] === m.name) && m.emails && m.emails[0]);
  google.tabs['GM 9 w/ Test Co'] = signIns.concat([['9/3/2026 19:59:00', newcomer.name, newcomer.emails[0], '', newcomer.year, newcomer.major]]);
  const more = await call('sheetsSync', officer);
  assert.equal(more.body.imported[0].attendance, 1, 'only the new row is credited');
  assert.equal(await countOf('attendance'), credited + 1);
});

test('sheet sync: name lists go to the review queue, never straight to points', async () => {
  const { officer, named } = await spreadsheet();
  await call('sheetsSync', officer);
  const gid = await tabId('WOA #9');
  const ok = await call('sheetTabDecide', officer, { gid, action: 'confirm', name: 'WOA #9', date: '2026-10-01', categoryId: 'woa' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(await countOf('attendance'), 0);
  const items = (await db.collection('reviewItems').get()).docs.map(d => d.data());
  assert.equal(items.length, named.length, '"Missing –" entries are not sign-ins');
  assert.ok(items.every(i => i.kind === 'review' && i.candidates.length === 1));

  const dash = await call('dashboardData', await tokenAs('finance'));
  const woa = ok.body.eventIds[0];
  assert.deepEqual(dash.body.turnout[woa], { waiting: named.length, guests: 0 }, 'turnout counts sign-ins still waiting, with no names');
  const item = (await db.collection('reviewItems').limit(1).get()).docs[0];
  const done = await call('reviewResolve', officer, { itemId: item.id, memberId: item.get('candidates')[0].id });
  assert.equal(done.body.credited, true);
  const other = (await db.collection('reviewItems').where('status', '==', 'pending').limit(1).get()).docs[0];
  assert.equal((await call('reviewDismiss', officer, { itemId: other.id, note: 'Not at this one' })).status, 200);
  assert.equal((await db.doc(`reviewItems/${other.id}`).get()).get('status'), 'dismissed');
  assert.equal((await call('reviewDismiss', officer, { itemId: other.id })).status, 400, 'already decided');
  await call('sheetsSync', officer);
  assert.equal(await countOf('reviewItems'), named.length, 're-syncing never re-adds decided names');
  const after = (await call('dashboardData', officer)).body.turnout[woa];
  assert.deepEqual(after, { waiting: named.length - 2, guests: 1 }, 'credited items become attendance; dismissed ones count as guests');
});

test('sheet sync: ignoring a tab, unreadable tabs, and checks on the confirm form', async () => {
  const { officer } = await spreadsheet();
  await call('sheetsSync', officer);
  const empty = await tabId('Carne Asada');
  assert.equal((await call('sheetTabDecide', officer, { gid: empty, action: 'confirm', name: 'Carne Asada', date: '2026-10-02', categoryId: 'social' })).status, 400, 'nothing to read yet');
  assert.equal((await call('sheetTabDecide', officer, { gid: empty, action: 'ignore' })).body.status, 'ignored');
  const gm = await tabId('GM 9 w/ Test Co');
  const bad = await call('sheetTabDecide', officer, { gid: gm, action: 'confirm', name: 'GM', date: 'soon', categoryId: 'nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.fields).sort(), ['categoryId', 'date', 'name']);
  assert.equal((await call('sheetTabDecide', officer, { action: 'ignore' })).status, 400, 'no tab given');
  assert.equal((await db.doc(`sheetTabs/${gm}`).get()).get('status'), 'new', 'a failed confirm changes nothing');
  assert.equal((await call('sheetTabDecide', officer, { gid: 'nope', action: 'ignore' })).status, 400);
});

test('hourly sync: only with the right key, and it runs as Internal Relations', async () => {
  const keyed = createApi({ db, auth, google, env: { CRON_SECRET: 'test-secret-0123456789abcdef' } });
  const unkeyed = createApi({ db, auth, google, env: {} });
  const run = async (a, header, method = 'POST') => {
    const res = { statusCode: 0, setHeader() {}, end(b) { this.body = b; } };
    await a.handle('cronSync', { method, headers: header ? { authorization: header } : {}, body: {} }, res);
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };
  await spreadsheet();
  assert.equal((await run(unkeyed, 'Bearer anything')).status, 503, 'not configured');
  assert.equal((await run(keyed, null)).status, 401);
  assert.equal((await run(keyed, 'Bearer wrong-secret-0123456789abc')).status, 401);
  const ok = await run(keyed, 'Bearer test-secret-0123456789abcdef', 'GET');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.newTabs.length, 3);
  assert.equal((await db.doc('sources/sheets').get()).get('lastTrigger'), 'hourly');
  assert.equal((await call('nopeRoute', await officerToken())).status, 404, 'unknown routes');
});

test('request limits: a flood gets 429 with Retry-After, per person and per address', async () => {
  const limited = createApi({ db, auth, google, env: {}, limiter: createRateLimiter({ limits: { ip: { max: 4, windowMs: 60_000 }, user: { max: 2, windowMs: 60_000 }, heavy: { max: 1, windowMs: 60_000 } } }) });
  const hit = async (name, token, ip = '1.1.1.1') => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    await limited.handle(name, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'x-forwarded-for': ip }, body: {} }, res);
    return res;
  };
  const officer = await officerToken();
  assert.equal((await hit('session', officer)).statusCode, 200);
  assert.equal((await hit('session', officer)).statusCode, 200);
  const third = await hit('session', officer);
  assert.equal(third.statusCode, 429, 'per-person limit');
  assert.match(JSON.parse(third.body).error, /Too many requests/);
  assert.ok(Number(third.headers['Retry-After']) > 0);
  const other = await tokenFor('someone.else@utexas.edu');
  assert.equal((await hit('session', other, '2.2.2.2')).statusCode, 200, 'other people are unaffected');
  assert.equal((await hit('session', 'bad-token')).statusCode, 401);
  assert.equal((await hit('session', 'bad-token')).statusCode, 429, 'per-address limit applies before sign-in is checked');
});

test('App Check: required and verified when configured, with an off switch', async () => {
  const verifier = { verifyToken: async t => { if (t !== 'good-app-token') throw new Error('bad'); return { appId: 'web' }; } };
  const open = createApi({ db, auth, google, env: { APPCHECK_ENFORCE: 'false' }, appCheck: verifier });
  const enforced = createApi({ db, auth, google, env: {}, appCheck: verifier });
  const hit = async (a, token, app) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    await a.handle('session', { method: 'POST', headers: Object.assign({ authorization: 'Bearer ' + token }, app ? { 'x-firebase-appcheck': app } : {}), body: {} }, res);
    return res;
  };
  const officer = await officerToken();
  assert.equal((await hit(open, officer)).statusCode, 200, 'switched off: no token needed');
  const missing = await hit(enforced, officer);
  assert.equal(missing.statusCode, 401);
  assert.match(JSON.parse(missing.body).error, /Minerva site/);
  assert.equal((await hit(enforced, officer, 'forged')).statusCode, 401);
  assert.equal((await hit(enforced, officer, 'good-app-token')).statusCode, 200);
});

test('weekly backup: key only, every collection paged in full, timestamps round-trip', async () => {
  const keyed = createApi({ db, auth, google, env: { CRON_SECRET: 'test-secret-0123456789abcdef' } });
  const hit = async (body, key = 'test-secret-0123456789abcdef') => {
    const res = { statusCode: 0, setHeader() {}, end(b) { this.body = b; } };
    await keyed.handle('backupExport', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body }, res);
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };
  const officer = await officerToken();
  await setUpDirectory(officer);
  await call('dashboardData', officer);   // fills cache/ and stats/, which are not backed up
  const when = new Date('2026-10-01T15:00:00Z');
  for (let i = 0; i < 650; i++) await db.doc(`categories/zz${String(i).padStart(3, '0')}`).set({ name: 'c' + i, at: when });

  assert.equal((await hit({}, 'wrong-secret-0123456789abcdef')).status, 401);
  assert.ok([401, 503].includes((await call('backupExport', officer)).status), 'a signed-in officer can’t use it either');
  const list = await hit({});
  assert.equal(list.status, 200);
  for (const skip of ['cache', 'locks', 'stats']) assert.ok(!list.body.collections.includes(skip), skip);
  for (const keep of ['members', 'events', 'categories', 'audit']) assert.ok(list.body.collections.includes(keep), keep);
  assert.equal((await hit({ collection: 'cache' })).status, 400);

  const all = [];
  let after = null, pages = 0;
  do { const p = await hit({ collection: 'categories', after }); assert.equal(p.status, 200); all.push(...p.body.docs); after = p.body.next; pages++; } while (after);
  assert.equal(all.length, (await db.collection('categories').get()).size, 'every document, once');
  assert.ok(pages >= 3, 'paged');
  const one = all.find(d => d.id === 'zz001');
  assert.deepEqual(one.data.at, { __ts: when.toISOString() });
  assert.equal(decode(one.data).at.toDate().getTime(), when.getTime());
  const audit = await db.collection('audit').where('action', '==', 'backup_exported').get();
  assert.equal(audit.size, 1);
});

test('role emails: sent for new, changed and removed access; a failure never undoes the change', async () => {
  const sent = [];
  let fail = false;
  const mailer = { send: async m => { if (fail) throw new Error('SMTP down'); sent.push(m); } };
  const mailing = createApi({ db, auth, google, env: {}, mailer });
  const hit = async (body) => {
    const res = { statusCode: 0, setHeader() {}, end(b) { this.body = b; } };
    await mailing.handle('setRoles', { method: 'POST', headers: { authorization: 'Bearer ' + officer }, body }, res);
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };
  const officer = await officerToken();
  await call('session', officer);

  const invited = await hit({ email: 'fresh@utexas.edu', roles: ['analytics'] });
  assert.equal(invited.body.emailed, true);
  assert.equal(sent.at(-1).to, 'fresh@utexas.edu');
  assert.match(sent.at(-1).subject, /added to Minerva as Analytics & Reporting/);

  await tokenFor('existing@utexas.edu');
  await hit({ email: 'existing@utexas.edu', roles: ['finance'] });
  assert.match(sent.at(-1).subject, /added to Minerva as Finance/);
  await hit({ email: 'existing@utexas.edu', roles: ['executive'] });
  assert.match(sent.at(-1).subject, /role is now Executive/);
  const n = sent.length;
  await hit({ email: 'existing@utexas.edu', roles: ['executive'] });
  assert.equal(sent.length, n, 'no email when nothing changed');

  fail = true;
  const removed = await hit({ email: 'existing@utexas.edu', roles: [] });
  assert.equal(removed.status, 200, 'the role change still happens');
  assert.equal(removed.body.emailed, false);
  assert.match(removed.body.emailNote, /couldn’t be sent/);
  assert.deepEqual((await auth.getUserByEmail('existing@utexas.edu')).customClaims.roles, []);

  const plain = await call('setRoles', officer, { email: 'nomail@utexas.edu', roles: ['finance'] });
  assert.match(plain.body.emailNote, /isn’t set up yet/);
});

/* ---------- manual point awards and the leaderboard ---------- */
test('manual awards: logged, counted once, removable, and they move the public top 10', async () => {
  const officer = await officerToken();
  await setUpDirectory(officer);
  const maria = (await db.collection('members').where('name', '==', 'Maria Garcia').get()).docs[0];
  const award = { awardId: 'test-award-0001', memberId: maria.id, categoryId: 'fundraising', quantity: 3, reason: 'Bake sale shifts' };
  const first = await call('pointsAward', officer, award);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.points, 12, '3 shifts × 4 pts');
  const again = await call('pointsAward', officer, award);
  assert.equal(again.body.duplicate, true, 'a double-click or retry never awards twice');
  const docs = (await db.collection('points').where('source', '==', 'manual').get()).docs;
  assert.equal(docs.length, 1);
  assert.deepEqual([docs[0].get('reason'), docs[0].get('awardedByEmail')], ['Bake sale shifts', 'officer.boss@utexas.edu']);
  assert.equal((await db.doc('sources/standingsDirty').get()).exists, true, 'the change is marked, not recomputed on the spot');
  assert.equal((await call('dashboardData', officer)).status, 200);
  const top = (await db.doc('stats/standings').get()).get('top');
  assert.deepEqual(top.map(t => [t.name, t.points]), [['Maria Garcia', 12]], 'the next dashboard load refreshes the standings');
  assert.equal((await db.doc('sources/standingsDirty').get()).exists, false);
  assert.equal((await db.collection('audit').where('action', '==', 'points_awarded').get()).size, 1);

  const bad = await call('pointsAward', officer, { awardId: 'test-award-0002', memberId: maria.id, categoryId: 'fundraising', quantity: 50, reason: 'x' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.fields).sort(), ['quantity', 'reason']);

  assert.equal((await call('pointsRevoke', await tokenAs('executive'), { id: docs[0].id })).status, 403, 'Executive alone can remove deductions, not awards');
  assert.equal((await call('pointsRevoke', officer, { id: docs[0].id, note: 'wrong person' })).status, 200);
  assert.equal((await db.collection('points').where('source', '==', 'manual').get()).size, 0);
  await call('dashboardData', officer);
  assert.deepEqual((await db.doc('stats/standings').get()).get('top'), []);
  await db.doc('points/m_e_attendance').set({ memberId: maria.id, eventId: 'evt_gm3', points: 10, source: 'upload' });
  assert.equal((await call('pointsRevoke', officer, { id: 'm_e_attendance' })).status, 400, 'attendance points are not removed this way');
});

test('review credits mark standings for the next sync, which refreshes them', async () => {
  const { officer } = await spreadsheet();
  await call('sheetsSync', officer);
  await call('sheetTabDecide', officer, { gid: await tabId('WOA #9'), action: 'confirm', name: 'WOA #9', date: '2026-10-01', categoryId: 'woa' });
  const item = (await db.collection('reviewItems').limit(1).get()).docs[0];
  await call('reviewResolve', officer, { itemId: item.id, memberId: item.get('candidates')[0].id });
  assert.equal((await db.doc('sources/standingsDirty').get()).exists, true);
  await call('sheetsSync', officer);
  assert.equal((await db.doc('sources/standingsDirty').get()).exists, false);
  assert.equal((await db.doc('stats/standings').get()).get('top')[0].points, 15);
});

/* ---------- sign-up lists, no-shows and docking ---------- */
test('sign-up tabs record who registered, credit nobody, and let officers dock no-shows once', async () => {
  const { officer } = await spreadsheet();
  const signups = S.signInRows(seed.members).slice(0, 12);                     // header + 11 people
  google.tabs['Company Visit'] = signups;
  await call('sheetsSync', officer);
  const gid = await tabId('Company Visit');
  const ok = await call('sheetTabDecide', officer, { gid, action: 'confirm', role: 'rsvp', name: 'Wells Fargo Visit', date: '2026-09-11', categoryId: 'company_trip' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const eventId = ok.body.eventIds[0];
  const rsvps = (await db.collection('rsvps').where('eventId', '==', eventId).get()).docs;
  assert.ok(rsvps.length >= 8, 'matched sign-ups are recorded: ' + rsvps.length);
  assert.equal(await countOf('attendance'), 0, 'a sign-up list never credits attendance');
  assert.equal((await db.doc(`sheetTabs/${gid}`).get()).get('role'), 'rsvp');

  const [a, b] = rsvps.map(x => x.get('memberId'));
  const ir = await tokenAs('internal_relations');
  const why = 'Signed up for the visit but did not come.';
  const dock = await call('pointsDock', ir, { memberId: a, eventId, amount: 15, reason: why });
  assert.equal(dock.status, 200, JSON.stringify(dock.body));
  assert.equal((await db.doc(dock.body.id ? `points/${dock.body.id}` : 'x/x').get()).get('points'), -15);
  assert.equal((await call('pointsDock', ir, { memberId: a, eventId, amount: 15, reason: why })).status, 400, 'once per member per event');

  await db.doc(`attendance/${b}_${eventId}`).set({ memberId: b, eventId });
  assert.match((await call('pointsDock', ir, { memberId: b, eventId, amount: 5, reason: why })).body.error, /attended/);
  const stranger = seed.members.find(m => !rsvps.some(x => x.get('memberId') === m.id));
  const notSigned = (await db.collection('members').where('name', '==', stranger.name).get()).docs[0];
  const walkOff = await call('pointsDock', ir, { memberId: notSigned.id, eventId, amount: 5, reason: 'Committed at the GM but did not come.' });
  assert.equal(walkOff.status, 200, 'docking works without a sign-up list too');
  assert.equal((await db.doc(`points/${walkOff.body.id}`).get()).get('signedUp'), false);
  assert.match((await call('pointsDock', ir, { memberId: a, eventId, amount: 15, reason: why })).body.error, /already docked 15 pts.*once per event/);
  assert.equal((await call('pointsRevoke', ir, { id: walkOff.body.id })).status, 200);
  assert.equal((await call('pointsDock', ir, { memberId: a, eventId: 'x', amount: 500, reason: 'no' })).status, 400);

  const detail = await call('eventDetail', ir, { eventId });
  assert.equal(detail.body.signedUp.length, rsvps.length);
  assert.deepEqual(detail.body.deductions.map(x => [x.memberId, x.points, x.reason]), [[a, -15, why]]);
  assert.equal(detail.body.feedback, null, 'Internal Relations does not see feedback');
  await call('dashboardData', await tokenAs('executive'));
  const top = (await db.doc('stats/standings').get()).get('totals');
  assert.ok(top.includes(-15), 'deductions count in the standings');

  const fixed = await call('pointsDockEdit', ir, { id: dock.body.id, amount: 5, reason: 'Late cancellation, reduced after talking to them.' });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal((await db.doc(`points/${dock.body.id}`).get()).get('points'), -5);
  assert.equal((await call('pointsDockEdit', ir, { id: dock.body.id, amount: 0, reason: 'x' })).status, 400);
  const profile = await call('memberDetail', await tokenAs('executive'), { memberId: a });
  assert.equal(profile.status, 200, JSON.stringify(profile.body));
  assert.deepEqual(profile.body.points.filter(p => p.source === 'deduction').map(p => [p.points, p.reason]), [[-5, 'Late cancellation, reduced after talking to them.']]);
  assert.ok(profile.body.signedUp.includes(eventId));
  assert.equal((await call('memberDetail', await tokenAs('finance'), { memberId: a })).status, 403);
  assert.equal((await db.collection('audit').where('action', '==', 'points_dock_edited').get()).size, 1);
  assert.equal((await call('pointsRevoke', ir, { id: dock.body.id, note: 'excused' })).status, 200);
  assert.equal((await db.collection('points').where('source', '==', 'deduction').get()).size, 0);
  assert.equal((await db.collection('audit').where('action', '==', 'points_docked').get()).size, 2, 'both docks are logged');
});

test('feedback: Executive uploads responses or text, sizes are capped, Executive alone reads them', async () => {
  const exec = await tokenAs('executive');
  await setUpDirectory(await officerToken());
  const up = await call('feedbackUpload', exec, { eventId: 'evt_gm3', fileName: 'gm3-feedback.csv', kind: 'csv', headers: ['Rating', 'Comments'], rows: [['5', 'Great speakers'], ['4', 'More food']] });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.responses, 2);
  const pdf = await call('feedbackUpload', exec, { eventId: 'evt_gm3', fileName: 'notes.pdf', kind: 'pdf', text: 'Attendees liked the panel.' });
  assert.equal(pdf.status, 200);
  assert.equal((await call('feedbackUpload', exec, { eventId: 'evt_gm3', fileName: 'x.exe', kind: 'exe', text: 'x' })).status, 400);
  assert.equal((await call('feedbackUpload', exec, { eventId: 'evt_gm3', fileName: 'scan.pdf', kind: 'pdf', text: '   ' })).status, 400, 'scanned PDFs with no text are refused clearly');
  assert.equal((await call('feedbackUpload', exec, { eventId: 'evt_gm3', kind: 'txt', fileName: 'big.txt', text: 'x'.repeat(950_000) })).status, 200, 'long text is clipped, not rejected');
  const detail = await call('eventDetail', exec, { eventId: 'evt_gm3' });
  const csv = detail.body.feedback.find(f => f.kind === 'csv');
  assert.deepEqual(JSON.parse(csv.data), { headers: ['Rating', 'Comments'], rows: [['5', 'Great speakers'], ['4', 'More food']] });
  assert.equal((await call('feedbackDelete', exec, { id: up.body.id })).status, 200);
  assert.equal((await call('eventDetail', await tokenAs('finance'), { eventId: 'evt_gm3' })).status, 403);
});

/* ---------- the dashboard's saved copy (api/_lib/snapshot.mjs) ---------- */
test('the dashboard reads a saved copy, rebuilt only after something changes', async () => {
  const officer = await officerToken();
  await setUpDirectory(officer);
  const first = await call('dashboardData', officer);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const meta = await db.doc('cache/dashboard').get();
  assert.ok(meta.exists, 'a copy is saved');
  const again = await call('dashboardData', officer);
  assert.deepEqual(again.body, first.body, 'served from the copy, identical');
  assert.equal((await db.doc('cache/dashboard').get()).get('gen'), meta.get('gen'), 'no rebuild when nothing changed');

  const maria = (await db.collection('members').where('name', '==', 'Maria Garcia').get()).docs[0];
  await call('pointsAward', officer, { awardId: 'test-award-snap1', memberId: maria.id, categoryId: 'fundraising', quantity: 1, reason: 'Bake sale shift' });
  const after = await call('dashboardData', officer);
  assert.equal(after.body.points.filter(p => p.source === 'manual').length, 1, 'the change shows on the next load');
  assert.notEqual((await db.doc('cache/dashboard').get()).get('gen'), meta.get('gen'));
  const old = await db.collection('cache').get();
  assert.equal(old.size, 1 + (await db.doc('cache/dashboard').get()).get('parts'), 'old copies are removed');

  // the same answer the old code gave by reading every record on each load
  const plainOf = v => (v && typeof v.toDate === 'function' ? v.toDate().toISOString() : v);
  const pickOf = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, plainOf(o[k])]));
  const every = async col => (await db.collection(col).get()).docs.map(x => Object.assign({ id: x.id }, x.data()));
  const [ms, es, as_, ps, cs] = await Promise.all(['members', 'events', 'attendance', 'points', 'categories'].map(every));
  assert.deepEqual(after.body.members, ms.map(m => Object.assign({ id: m.id }, pickOf(m, ['name', 'year', 'major', 'package', 'paid', 'rosterStatus', 'emails', 'eid', 'phone']))));
  assert.deepEqual(after.body.events, es.map(e => pickOf(e, ['id', 'name', 'date', 'categoryId', 'points'])));
  assert.deepEqual(after.body.attendance, as_.map(x => pickOf(x, ['memberId', 'eventId', 'eventDate'])));
  assert.deepEqual(after.body.points, ps.map(x => pickOf(x, ['memberId', 'eventId', 'points', 'categoryId', 'source', 'createdAt'])));
  assert.deepEqual(after.body.categories, cs.map(c => pickOf(c, ['id', 'name', 'points'])));

  const chair = await call('dashboardData', await tokenAs('committee_chair'));
  assert.equal(chair.status, 200);
  assert.ok(chair.body.members.every(m => !('emails' in m) && !('eid' in m) && !('phone' in m)), 'no contact details for roles without them');
  assert.ok(after.body.members.some(m => 'emails' in m), 'officers with contacts still get them');
});

/* ---------- monthly reports ---------- */
test('reports: generated, frozen until regenerated, notes kept, and logged', async () => {
  const officer = await officerToken();
  await setUpDirectory(officer);
  const ana = await tokenAs('analytics');
  const list = await call('reportsList', ana);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.reports, []);
  assert.deepEqual(list.body.months, ['2026-09', '2026-08'], 'months that had events, for the calendar');

  const made = await call('reportGenerate', ana, { month: '2026-09' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.report.label, 'September 2026');
  assert.equal(made.body.report.kpis.events, 5);
  assert.equal(made.body.auto, false);
  const before = made.body.report.kpis.turnout;

  const [m] = (await db.collection('members').limit(1).get()).docs;
  await db.doc(`attendance/${m.id}_evt_gm4`).set({ memberId: m.id, eventId: 'evt_gm4', eventDate: '2026-09-17' });
  await db.doc('sources/standingsDirty').set({ at: new Date(), why: 'test' });
  assert.equal((await call('reportGet', ana, { month: '2026-09' })).body.report.kpis.turnout, before, 'a report stays as it was');

  assert.equal((await call('reportNotes', ana, { month: '2026-09', notes: 'Follow up with quiet members.' })).status, 200);
  const again = await call('reportGenerate', await tokenAs('executive'), { month: '2026-09' });
  assert.equal(again.body.report.kpis.turnout, before + 1, 'regenerating uses today’s data');
  assert.equal(again.body.notes, 'Follow up with quiet members.', 'notes survive a regenerate');
  assert.equal(again.body.notesByEmail.length > 0, true);

  assert.equal((await call('reportGenerate', ana, { month: '2099-01' })).status, 400, 'not a future month');
  assert.equal((await call('reportGet', ana, { month: '2026-07' })).status, 400);
  assert.equal((await call('reportGet', ana, { month: '../x' })).status, 400);
  assert.equal((await call('reportsList', await tokenAs('finance'))).status, 403);
  assert.deepEqual((await call('reportsList', ana)).body.reports.map(r => r.key), ['2026-09']);

  const span = await call('reportGenerate', ana, { key: '2026-08_2026-09' });
  assert.equal(span.status, 200, JSON.stringify(span.body));
  assert.equal(span.body.report.label, 'Aug – Sep 2026');
  assert.equal(span.body.report.kpis.events, 6, 'both months’ events');
  assert.equal((await call('reportGenerate', ana, { key: '2026-09_2026-08' })).status, 400, 'backwards span');
  assert.equal((await call('reportGenerate', ana, { key: '2025-01_2026-09' })).status, 400, 'over 12 months');
  assert.deepEqual((await call('reportsList', ana)).body.reports.map(r => [r.key, r.start, r.end]), [['2026-09', '2026-09', '2026-09'], ['2026-08_2026-09', '2026-08', '2026-09']]);
  const logged = (await db.collection('audit').get()).docs.map(x => x.get('action'));
  assert.equal(logged.filter(x => x === 'report_generated').length, 3, 'two for September, one for the span');
  assert.equal(logged.filter(x => x === 'report_notes').length, 1);
});

test('the hourly job writes last month’s report once, after the month ends in Austin', async () => {
  let clock = new Date('2026-09-30T23:00:00-05:00');
  const keyed = createApi({ db, auth, google, env: { CRON_SECRET: 'test-secret-0123456789abcdef' }, now: () => clock });
  const run = async () => {
    const res = { statusCode: 0, setHeader() {}, end(b) { this.body = b; } };
    await keyed.handle('cronSync', { method: 'POST', headers: { authorization: 'Bearer test-secret-0123456789abcdef' }, body: {} }, res);
    return JSON.parse(res.body);
  };
  await spreadsheet();
  await run();
  assert.equal((await db.doc('reports/2026-09').get()).exists, false, 'still September in Austin');
  clock = new Date('2026-10-01T00:30:00-05:00');
  const first = await run();
  assert.equal(first.report, '2026-09', JSON.stringify(first));
  const doc = await db.doc('reports/2026-09').get();
  assert.equal(doc.get('auto'), true);
  const at = doc.updateTime.toMillis();
  await run();
  assert.equal((await db.doc('reports/2026-09').get()).updateTime.toMillis(), at, 'not rewritten every hour');
  clock = new Date('2026-08-01T12:00:00-05:00');
  assert.equal((await run()).report, undefined, 'no report for a month without events (July)');
});
