// Server-side Firestore store, tested against the local emulator with synthetic data.
// Run with: npm run test:firebase   (sets FIRESTORE_EMULATOR_HOST; never touches a real project)
import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { FirestoreStore, Forbidden } from '../../../api/_lib/firebase-store.mjs';

const require = createRequire(import.meta.url);
require('../../js/ingest.js'); require('../../js/sample-data.js'); require('../../js/roster.js');
const I = globalThis.MinervaIngest, S = globalThis.MinervaSample;

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'refusing to run without the Firestore emulator');
const PROJECT = 'demo-minerva';
const db = getFirestore(initializeApp({ projectId: PROJECT }, 'store-tests'));
const store = new FirestoreStore(db);
const OFFICER = { uid: 'officer-1', role: 'officer' };
const MEMBER = { uid: 'member-1', role: 'member', memberId: 'mem_001' };
let seed;

async function wipe() {
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, 'emulator wipe failed');
}
async function seedDb() {
  seed = S.seedState();
  const batch = db.batch();
  seed.members.forEach(m => { const { id, ...rest } = m; batch.set(db.doc(`members/${id}`), rest); });
  seed.events.forEach(e => { const { id, ...rest } = e; batch.set(db.doc(`events/${id}`), rest); });
  await batch.commit();
}
const count = async (col, field, value) => (await (field ? db.collection(col).where(field, '==', value) : db.collection(col)).count().get()).data().count;
const sampleAnalysis = (members = seed.members) => {
  const grid = I.parseCSV(S.toCSV(S.signInRows(seed.members)));
  const table = I.toTable(grid, I.detectHeaderRow(grid));
  return I.analyze(table, I.autoMap(table.headers), { members, events: seed.events, defaultEventId: 'evt_gm3', sourceKey: 'gm3', existing: { fingerprints: new Set(), credits: new Set() } });
};
const importOpts = (analysis, extra = {}) => Object.assign({ analysis, sourceKey: 'gm3', sourceLabel: 'GM #3', fileName: 'gm3.csv', eventId: 'evt_gm3' }, extra);
const pointsTotal = async () => (await db.collection('points').get()).docs.reduce((n, d) => n + d.get('points'), 0);

before(async () => { await wipe(); });
beforeEach(async () => { await wipe(); await seedDb(); });

test('an import credits each ready row once (10 pts per GM); re-importing adds nothing', async () => {
  const a = sampleAnalysis();
  const run = await store.commitImport(OFFICER, importOpts(a));
  assert.equal(run.status, 'completed_with_issues');
  assert.equal(run.counts.attendance, 77);
  assert.equal(await count('attendance', 'eventId', 'evt_gm3'), 77);
  assert.equal(await pointsTotal(), 770);
  assert.equal(await count('reviewItems'), 4);
  const again = await store.commitImport(OFFICER, importOpts(a));
  assert.equal(again.counts.attendance, 0);
  assert.equal(again.counts.created, 0);
  assert.equal(await count('attendance'), 77);
  assert.equal(await count('reviewItems'), 4, 'held rows are not queued twice');
});

test('two imports of the same file at the same moment cannot double-credit', async () => {
  const a = sampleAnalysis();
  const [r1, r2] = await Promise.all([store.commitImport(OFFICER, importOpts(a)), store.commitImport(OFFICER, importOpts(a))]);
  assert.equal(r1.counts.attendance + r2.counts.attendance, 77);
  assert.equal(await count('attendance'), 77);
  assert.equal(await pointsTotal(), 770);
});

test('a failure partway keeps saved batches, leaves last sync unset, and a retry finishes', async () => {
  const a = sampleAnalysis();
  const failed = await store.commitImport(OFFICER, importOpts(a, { failAtBatch: 2 }));
  assert.equal(failed.status, 'partial');
  assert.equal((await db.doc('sources/gm3').get()).exists, false, 'no last successful sync');
  const saved = await count('attendance');
  assert.ok(saved > 0 && saved < 77);
  const retry = await store.commitImport(OFFICER, importOpts(a));
  assert.equal(retry.counts.attendance, 77 - saved);
  assert.equal(await count('attendance'), 77);
  assert.ok((await db.doc('sources/gm3').get()).get('lastSuccessAt'));
});

test('officer review credits once, remembers the email, and refuses a second decision', async () => {
  await store.commitImport(OFFICER, importOpts(sampleAnalysis()));
  const items = (await db.collection('reviewItems').get()).docs;
  const sofiaItem = items.find(d => d.get('values').name === 'Sofia L.');
  const sofia = seed.members.find(m => m.name === 'Sofia Lopez');
  const d = await store.resolveReview(OFFICER, sofiaItem.id, sofia.id);
  assert.equal(d.credited, true);
  assert.equal(d.points, 10);
  assert.deepEqual(d.aliasesAdded, ['email sofia.l@gmail.com']);
  assert.equal((await db.doc('memberKeys/email:sofia.l@gmail.com').get()).get('memberId'), sofia.id);
  await assert.rejects(() => store.resolveReview(OFFICER, sofiaItem.id, sofia.id), /already decided/);
  // a second item confirmed for someone already credited adds nothing
  const maria = seed.members.find(m => m.name === 'Maria Garcia');
  const other = items.find(x => x.get('values').name === 'Daniel Rios');
  const d2 = await store.resolveReview(OFFICER, other.id, maria.id, { remember: false });
  assert.equal(d2.credited, false);
  assert.equal(await count('attendance', 'memberId', maria.id), 1);
});

test('approving corrections is duplicate-safe, even two approvals racing for the same event', async () => {
  const andres = seed.members.find(m => m.name === 'Andrés Peña');
  const req = (id, eventId) => db.doc(`corrections/${id}`).set({ memberId: andres.id, eventId, eventName: 'x', approxDate: '2026-09-10', explanation: 'I was at the workshop all evening.', status: 'pending' });
  await req(`${andres.id}__evt_rw1`, 'evt_rw1');
  await req(`${andres.id}__other__abc123`, null);
  const [a, b] = await Promise.all([
    store.decideCorrection(OFFICER, `${andres.id}__evt_rw1`, 'approve'),
    store.decideCorrection(OFFICER, `${andres.id}__other__abc123`, 'approve', { eventId: 'evt_rw1' }),
  ]);
  assert.deepEqual([a.outcome, b.outcome].sort(), ['already credited (no new points)', 'credited 15 pt']);
  assert.equal(await count('attendance', 'memberId', andres.id), 1);
  assert.equal(await pointsTotal(), 15);
  await assert.rejects(() => store.decideCorrection(OFFICER, `${andres.id}__evt_rw1`, 'approve'), /already decided/);
});

test('rejecting needs a note; members cannot call any officer operation', async () => {
  await db.doc('corrections/mem_001__evt_gm4').set({ memberId: 'mem_001', eventId: 'evt_gm4', eventName: 'GM #4', approxDate: '2026-09-17', explanation: 'Sat in the back row, left early.', status: 'pending' });
  await assert.rejects(() => store.decideCorrection(OFFICER, 'mem_001__evt_gm4', 'reject'), /Tell the member why/);
  for (const fn of [
    () => store.commitImport(MEMBER, importOpts(sampleAnalysis())),
    () => store.resolveReview(MEMBER, 'x', 'mem_001'),
    () => store.decideCorrection(MEMBER, 'mem_001__evt_gm4', 'approve'),
    () => store.syncRoster(MEMBER, { headers: [], rows: [], firstDataRow: 2 }, { rosterId: 'r' }),
  ]) await assert.rejects(fn, Forbidden);
  assert.equal(await count('attendance'), 0);
});

test('roster sync: adds, updates, flags problems and missing members; re-sync is a no-op; never deletes', async () => {
  const table = I.toTable(S.rosterRows(seed.members), 0);
  const before = await count('members');
  const res = await store.syncRoster(OFFICER, table, { rosterId: '2026-27' });
  assert.equal(res.created.length, 2);
  assert.ok(res.problems.some(p => /Same person as row/.test(p.message)));
  assert.equal(res.missing.length, 2);
  assert.deepEqual(res.sensitive, ['Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?']);
  assert.equal(await count('members'), before + 2);
  const nora = (await db.collection('members').where('name', '==', 'Nora Quintanilla').get()).docs[0];
  assert.equal(nora.get('eid'), 'nq4821');
  assert.equal((await db.doc('memberKeys/eid:nq4821').get()).get('memberId'), nora.id);
  for (const d of (await db.collection('members').get()).docs) assert.ok(!('Gender' in d.data()) && !('gender' in d.data()));
  const again = await store.syncRoster(OFFICER, table, { rosterId: '2026-27' });
  assert.equal(again.created.length, 0);
  assert.equal(again.updated.length, 0);
  assert.equal(await count('members'), before + 2);
  const missing = await db.doc(`members/${res.missing[0].memberId}`).get();
  assert.equal(missing.get('rosterStatus'), 'missing');
  assert.equal(missing.get('paid'), true, 'missing members stay paid until an officer decides');
});
