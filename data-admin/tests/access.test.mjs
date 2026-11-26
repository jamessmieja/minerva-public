import test from 'node:test';
import assert from 'node:assert/strict';
import { M, newStore, importSample, memberByName, asMember, asOfficer, analyzeTable, sampleTable } from './helpers.mjs';

test('members are blocked from every officer function', async () => {
  const store = newStore();
  const analysis = analyzeTable(store, sampleTable(store));
  asMember(store, 'usr_maria');
  const officerOnly = [
    () => store.getContext(), () => store.listRuns(), () => store.listSources(), () => store.listMembers(),
    () => store.listReviewQueue(), () => store.listCorrections(), () => store.listGoogleSources(), () => store.listAudit(),
    () => store.saveMember({ name: 'Maria Garcia', emails: 'mgarcia@utexas.edu', paid: false }),
    () => store.connectGoogleSource({ url: 'x', worksheet: 'y', label: 'z', eventId: 'evt_gm1' }),
    () => store.reset(), () => store.errorReportRows('x'),
  ];
  officerOnly.forEach(fn => assert.throws(fn, M.AccessError));
  await assert.rejects(() => store.commitImport({ analysis, sourceKey: 'k', eventId: 'evt_gm3' }), M.AccessError);
  await assert.rejects(() => store.syncGoogleSource('src_gm4'), M.AccessError);
  await assert.rejects(() => store.retryFailedRow('x', 1, {}), M.AccessError);
});

test('a member sees only their own attendance, points and requests', async () => {
  const store = newStore();
  await importSample(store);
  asMember(store, 'usr_maria');
  const maria = memberByName(store, 'Maria Garcia');
  const mine = store.myAttendance();
  assert.deepEqual(mine.map(a => a.eventId).sort(), store.state.attendance.filter(a => a.memberId === maria.id).map(a => a.eventId).sort());
  assert.deepEqual(mine.map(a => a.eventId).sort(), ['evt_gm1', 'evt_gm2', 'evt_gm3']);
  assert.equal(store.myPoints(), 30);
  assert.equal(store.me().member.name, 'Maria Garcia');
  assert.ok(!('eid' in store.me().member), 'self view omits internal identifiers');

  asMember(store, 'usr_sofia');
  assert.deepEqual(store.myAttendance(), []);
  assert.equal(store.myPoints(), 0);
});

test('values handed to members are copies, not live records', () => {
  const store = asMember(newStore(), 'usr_sofia');
  const mine = store.myCorrections();
  mine[0].status = 'approved';
  assert.equal(store.myCorrections()[0].status, 'pending');
});

test('an officer account without a member record has no member self-service', () => {
  const store = asOfficer(newStore());
  assert.throws(() => store.myAttendance(), M.AccessError);
  assert.throws(() => store.submitCorrection({}), M.AccessError);
});
