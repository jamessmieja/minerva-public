import test from 'node:test';
import assert from 'node:assert/strict';
import { M, newStore, importSample, tableFrom, analyzeTable, importAnalysis, assertNoDuplicateCredit, memberByName, asMember } from './helpers.mjs';

const pending = (store, name) => store.listReviewQueue('pending').find(x => x.values.name === name);

test('confirming a possible match credits once and remembers the email for next time', async () => {
  const store = newStore();
  await importSample(store);
  const sofia = memberByName(store, 'Sofia Lopez');
  const item = pending(store, 'Sofia L.');
  const decision = store.resolveReview(item.id, sofia.id, { note: 'Same person, personal email' });
  assert.equal(decision.credited, true);
  assert.equal(decision.points, 10);
  assert.deepEqual(decision.aliasesAdded, ['email sofia.l@gmail.com']);
  assert.ok(store.state.attendance.some(a => a.memberId === sofia.id && a.eventId === 'evt_gm3'));
  assert.throws(() => store.resolveReview(item.id, sofia.id), /already decided/);

  // the next sheet with the same personal email is matched automatically
  const a = analyzeTable(store, tableFrom([['Name', 'Email'], ['Sofia L.', 'sofia.l@gmail.com']]), 'evt_gm4', 'gm4');
  assert.equal(a.rows[0].status, 'ready');
  assert.equal(a.rows[0].match.method, 'officer-verified email');
  assertNoDuplicateCredit(store);
});

test('confirming a submission for someone already credited adds no attendance or points', async () => {
  const store = newStore();
  await importSample(store);
  const maria = memberByName(store, 'Maria Garcia'); // already credited for GM #3 by the import
  const item = pending(store, 'Sofia L.');
  const before = store.state.points.length;
  const d = store.resolveReview(item.id, maria.id, { remember: false });
  assert.equal(d.credited, false);
  assert.equal(store.state.points.length, before);
  assertNoDuplicateCredit(store);
});

test('an identifier that belongs to another member is not copied as an alias', async () => {
  const store = newStore();
  await importSample(store);
  const item = pending(store, 'Isabel Torres'); // email is Isabel's, phone is Mateo's
  const d = store.resolveReview(item.id, memberByName(store, 'Isabel Torres').id);
  assert.deepEqual(d.aliasesAdded, []);
  assert.equal(d.aliasesSkipped.length, 1);
  assert.match(d.aliasesSkipped[0], /Mateo Cruz/);
});

test('leaving unresolved needs a note and keeps the item pending; dismissing credits nobody', async () => {
  const store = newStore();
  await importSample(store);
  const item = pending(store, 'Daniel Rios');
  assert.throws(() => store.leaveUnresolved(item.id, '  '), M.ValidationError);
  store.leaveUnresolved(item.id, 'Asked both Daniels on Slack');
  assert.equal(store.listReviewQueue().find(x => x.id === item.id).status, 'pending');
  assert.equal(store.listReviewQueue().find(x => x.id === item.id).notes.length, 1);

  const jordan = pending(store, 'Jordan Blake');
  const before = store.state.attendance.length;
  store.dismissReview(jordan.id, 'Not a paid member');
  assert.equal(store.state.attendance.length, before);
  assert.equal(store.listReviewQueue().find(x => x.id === jordan.id).status, 'dismissed');
  assert.ok(!store.state.members.some(m => m.name === 'Jordan Blake'), 'unknown people are never added automatically');
});

test('officers can add and edit members; duplicates are rejected', () => {
  const store = newStore();
  const m = store.saveMember({ name: 'jordan blake', emails: 'jblake@utexas.edu', phone: '512-555-0199', eid: 'jb48213', year: 'soph', paid: true });
  assert.equal(m.name, 'Jordan Blake');
  assert.equal(m.year, 'Sophomore');
  assert.equal(m.phone, '5125550199');
  assert.throws(() => store.saveMember({ name: 'Someone Else', emails: 'jblake@utexas.edu' }), err => err.fields.emails && /Jordan Blake/.test(err.fields.emails));
  assert.throws(() => store.saveMember({ name: '', emails: 'bad' }), err => Boolean(err.fields.name && err.fields.emails));
  const edited = store.saveMember(Object.assign({}, m, { major: 'Finance', emails: m.emails }));
  assert.equal(edited.major, 'Finance');
  assert.equal(edited.id, m.id);
  assert.equal(store.listMembers('jordan').length, 1);
  assert.equal(store.listAudit()[0].action, 'member_updated');
});

test('members cannot use officer review or directory tools', async () => {
  const store = newStore();
  await importSample(store);
  const item = pending(store, 'Sofia L.');
  asMember(store, 'usr_sofia');
  assert.throws(() => store.resolveReview(item.id, memberByName(store, 'Sofia Lopez').id), M.AccessError);
  assert.throws(() => store.saveMember({ name: 'X', emails: 'x@utexas.edu' }), M.AccessError);
  assert.throws(() => store.listMembers(), M.AccessError);
  assert.throws(() => store.listReviewQueue(), M.AccessError);
});
