import test from 'node:test';
import assert from 'node:assert/strict';
import { M, newStore, importSample, assertNoDuplicateCredit, memberByName, asMember, asOfficer } from './helpers.mjs';

const valid = { eventId: 'evt_rw1', approxDate: '2026-09-10', explanation: 'I was at the résumé workshop but my phone died before the QR sign-in.' };

test('submitting a request never credits attendance or points', () => {
  const store = asMember(newStore(), 'usr_andres');
  const before = { att: store.state.attendance.length, pts: store.state.points.length };
  const req = store.submitCorrection(valid);
  assert.equal(req.status, 'pending');
  assert.equal(store.state.attendance.length, before.att);
  assert.equal(store.state.points.length, before.pts);
  assert.equal(store.myCorrections().length, 1);
});

test('requests are validated', () => {
  const store = asMember(newStore(), 'usr_andres');
  assert.throws(() => store.submitCorrection(Object.assign({}, valid, { explanation: 'was there' })), e => Boolean(e.fields.explanation));
  assert.throws(() => store.submitCorrection(Object.assign({}, valid, { approxDate: 'last week' })), e => Boolean(e.fields.approxDate));
  assert.throws(() => store.submitCorrection(Object.assign({}, valid, { approxDate: '2099-01-01' })), e => Boolean(e.fields.approxDate));
  assert.throws(() => store.submitCorrection(Object.assign({}, valid, { eventId: '' })), e => Boolean(e.fields.eventId));
  store.submitCorrection(valid);
  assert.throws(() => store.submitCorrection(valid), e => /pending request/.test(e.fields.eventId));
  asMember(store, 'usr_maria'); // Maria already has GM #1 credit
  assert.throws(() => store.submitCorrection(Object.assign({}, valid, { eventId: 'evt_gm1' })), e => /already have credit/.test(e.fields.eventId));
});

test('approving credits the member once through the same duplicate-safe write', () => {
  const store = asMember(newStore(), 'usr_andres');
  const req = store.submitCorrection(valid);
  asOfficer(store);
  const done = store.decideCorrection(req.id, 'approve', { note: 'Confirmed with the workshop host' });
  assert.equal(done.status, 'approved');
  assert.equal(done.outcome, 'credited 15 pt', 'workshops are worth 15');
  const andres = memberByName(store, 'Andrés Peña');
  assert.equal(store.state.attendance.filter(a => a.memberId === andres.id && a.eventId === 'evt_rw1').length, 1);
  assert.throws(() => store.decideCorrection(req.id, 'approve'), /already decided/);
  assertNoDuplicateCredit(store);
});

test('approving a request for attendance that already exists adds nothing', async () => {
  const store = asMember(newStore(), 'usr_andres');
  const req = store.submitCorrection(Object.assign({}, valid, { eventId: 'evt_gm3', approxDate: '2026-09-03' }));
  asOfficer(store);
  await importSample(store); // the sign-in sheet arrives later and credits Andrés for GM #3
  const pts = store.state.points.length;
  const done = store.decideCorrection(req.id, 'approve');
  assert.equal(done.outcome, 'already credited (no new points)');
  assert.equal(store.state.points.length, pts);
  assertNoDuplicateCredit(store);
});

test('rejecting needs a reason the member can read; "other" events need an officer to pick the event', () => {
  const store = asMember(newStore(), 'usr_andres');
  const other = store.submitCorrection({ eventId: 'other', eventName: 'Coffee chat with Deloitte', approxDate: '2026-09-15', explanation: 'Officer-led coffee chat, I signed a paper sheet.' });
  const req2 = store.submitCorrection(valid);
  asOfficer(store);
  assert.throws(() => store.decideCorrection(other.id, 'approve'), e => Boolean(e.fields.eventId));
  assert.throws(() => store.decideCorrection(req2.id, 'reject', { note: '' }), e => Boolean(e.fields.note));
  store.decideCorrection(req2.id, 'reject', { note: 'No record from the host; bring it up at the next GM.' });
  asMember(store, 'usr_andres');
  const mine = store.myCorrections().find(c => c.id === req2.id);
  assert.equal(mine.status, 'rejected');
  assert.match(mine.note, /No record/);
});

test('members cannot decide requests or see anyone else’s', () => {
  const store = asMember(newStore(), 'usr_andres');
  const req = store.submitCorrection(valid);
  assert.throws(() => store.decideCorrection(req.id, 'approve'), M.AccessError);
  assert.throws(() => store.listCorrections(), M.AccessError);
  asMember(store, 'usr_maria');
  assert.equal(store.myCorrections().length, 0);
  asMember(store, 'usr_sofia');
  assert.ok(store.myCorrections().every(c => c.memberId === memberByName(store, 'Sofia Lopez').id));
});
