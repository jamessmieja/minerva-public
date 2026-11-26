// Firestore security rules, tested against the local emulator only.
// Run with: npm run test:firebase
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, getDocs, collection, query, where, serverTimestamp } from 'firebase/firestore';

let env;
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-minerva', firestore: { rules: RULES, host: '127.0.0.1', port: 8085 } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members/m1'), { name: 'Member One', emails: ['one@utexas.edu'], eid: 'ab12345', paid: true });
    await setDoc(doc(db, 'members/m2'), { name: 'Member Two', emails: ['two@utexas.edu'], eid: 'cd67890', paid: true });
    await setDoc(doc(db, 'events/gm1'), { name: 'GM #1', date: '2026-09-09', points: 10 });
    await setDoc(doc(db, 'events/gm2'), { name: 'GM #2', date: '2026-09-23', points: 10 });
    await setDoc(doc(db, 'attendance/m1_gm1'), { memberId: 'm1', eventId: 'gm1' });
    await setDoc(doc(db, 'attendance/m2_gm1'), { memberId: 'm2', eventId: 'gm1' });
    await setDoc(doc(db, 'points/m1_gm1_attendance'), { memberId: 'm1', eventId: 'gm1', points: 10 });
    await setDoc(doc(db, 'points/m2_gm1_attendance'), { memberId: 'm2', eventId: 'gm1', points: 10 });
    await setDoc(doc(db, 'reviewItems/r1'), { status: 'pending' });
    await setDoc(doc(db, 'corrections/m2__gm2'), { memberId: 'm2', eventId: 'gm2', status: 'pending' });
    await setDoc(doc(db, 'sources/roster'), { kind: 'roster' });
    await setDoc(doc(db, 'sheetTabs/123'), { title: 'GM 4', status: 'new' });
    await setDoc(doc(db, 'audit/a1'), { action: 'roles_set' });
    await setDoc(doc(db, 'finances/f1'), { amount: 100 });
    await setDoc(doc(db, 'fingerprints/f1'), { runId: 'x' });
  });
});

const member = (memberId = 'm1') => env.authenticatedContext('uid-' + memberId, { role: 'member', memberId }).firestore();
const officer = () => env.authenticatedContext('uid-officer', { role: 'officer' }).firestore();   // pre-roles token
const as = (...roles) => env.authenticatedContext('uid-' + roles.join('-'), { roles }).firestore();
const stranger = () => env.authenticatedContext('uid-unlinked', { role: 'member' }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const request = (over = {}) => Object.assign({ memberId: 'm1', eventId: 'gm2', eventName: 'GM #2', approxDate: '2026-09-23', explanation: 'I was there but the form closed early.', status: 'pending', createdAt: serverTimestamp() }, over);

test('members read only their own directory record', async () => {
  await assertSucceeds(getDoc(doc(member(), 'members/m1')));
  await assertFails(getDoc(doc(member(), 'members/m2')));
  await assertFails(getDocs(collection(member(), 'members')));
  await assertFails(getDoc(doc(stranger(), 'members/m1')), 'an unlinked login sees no member record');
  await assertFails(getDoc(doc(anon(), 'members/m1')));
});

test('members read only their own attendance and points, and can never write them', async () => {
  const db = member();
  await assertSucceeds(getDoc(doc(db, 'attendance/m1_gm1')));
  await assertFails(getDoc(doc(db, 'attendance/m2_gm1')));
  await assertSucceeds(getDocs(query(collection(db, 'attendance'), where('memberId', '==', 'm1'))));
  await assertFails(getDocs(collection(db, 'attendance')), 'listing everyone’s attendance is denied');
  await assertSucceeds(getDoc(doc(db, 'points/m1_gm1_attendance')));
  await assertFails(getDoc(doc(db, 'points/m2_gm1_attendance')));
  await assertFails(setDoc(doc(db, 'attendance/m1_gm2'), { memberId: 'm1', eventId: 'gm2' }));
  await assertFails(updateDoc(doc(db, 'points/m1_gm1_attendance'), { points: 999 }));
  await assertFails(updateDoc(doc(db, 'members/m1'), { paid: true, name: 'Hacked' }));
});

test('a member can file one pending correction for themselves, and nothing more', async () => {
  const db = member();
  await assertSucceeds(setDoc(doc(db, 'corrections/m1__gm2'), request()));
  await assertFails(setDoc(doc(db, 'corrections/m1__gm2'), request()), 'a second request for the same event is an update, which is denied');
  await assertFails(updateDoc(doc(db, 'corrections/m1__gm2'), { status: 'approved' }));
  await assertSucceeds(getDoc(doc(db, 'corrections/m1__gm2')));
  await assertFails(getDoc(doc(member('m2'), 'corrections/m1__gm2')), 'other members can’t read it');
});

test('correction requests can’t approve themselves, target others, or smuggle fields', async () => {
  const db = member();
  await assertFails(setDoc(doc(db, 'corrections/m1__gm2'), request({ status: 'approved' })));
  await assertFails(setDoc(doc(db, 'corrections/m2__gm2'), request({ memberId: 'm2' })), 'filing for someone else');
  await assertFails(setDoc(doc(db, 'corrections/m1__gm2'), request({ points: 50 })), 'extra fields');
  await assertFails(setDoc(doc(db, 'corrections/m1__gm2'), request({ explanation: 'pls' })), 'too short');
  await assertFails(setDoc(doc(db, 'corrections/m1__gm2'), request({ approxDate: 'last week' })));
  await assertFails(setDoc(doc(db, 'corrections/whatever'), request()), 'listed events must use the memberId__eventId id');
  await assertFails(setDoc(doc(db, 'corrections/m1__gm1'), request({ eventId: 'gm1', eventName: 'GM #1' })), 'already credited for gm1');
  await assertFails(setDoc(doc(db, 'corrections/m1__nope'), request({ eventId: 'nope' })), 'unknown event');
  await assertSucceeds(setDoc(doc(db, 'corrections/m1__other__a1b2c3d4'), request({ eventId: null, eventName: 'Coffee chat with Deloitte' })));
  await assertFails(setDoc(doc(stranger(), 'corrections/x__other__a1b2c3d4'), request({ memberId: 'x', eventId: null })), 'unlinked logins can’t file');
});

test('officers read pipeline records; nobody reads fingerprints or writes from a browser', async () => {
  await assertSucceeds(getDoc(doc(officer(), 'reviewItems/r1')));
  await assertSucceeds(getDocs(collection(officer(), 'attendance')));
  await assertSucceeds(getDocs(collection(officer(), 'members')));
  await assertFails(getDoc(doc(member(), 'reviewItems/r1')));
  await assertFails(getDoc(doc(officer(), 'fingerprints/f1')));
  await assertFails(setDoc(doc(officer(), 'attendance/m2_gm2'), { memberId: 'm2', eventId: 'gm2' }), 'even officers credit only through the server');
  await assertFails(updateDoc(doc(officer(), 'members/m2'), { paid: false }));
  await assertSucceeds(getDoc(doc(member(), 'events/gm1')));
  await assertFails(getDoc(doc(anon(), 'events/gm1')));
});

// ---------- six roles (must match data-admin/js/permissions.js) ----------
const ALL = ['executive', 'analytics', 'internal_relations', 'finance', 'committee_chair'];

test('contact details (directory, identifiers, everyone’s attendance) only for Executive, Analytics and IR', async () => {
  for (const r of ALL) {
    const ok = ['executive', 'analytics', 'internal_relations'].includes(r);
    const check = ok ? assertSucceeds : assertFails;
    await check(getDoc(doc(as(r), 'members/m2')));
    await check(getDocs(collection(as(r), 'members')));
    await check(getDocs(collection(as(r), 'attendance')));
    await check(getDocs(collection(as(r), 'points')));
  }
});

test('pipeline records (review queue, imports, roster source) only for Internal Relations', async () => {
  for (const r of ALL) {
    const check = r === 'internal_relations' ? assertSucceeds : assertFails;
    await check(getDoc(doc(as(r), 'reviewItems/r1')));
    await check(getDoc(doc(as(r), 'sources/roster')));
    await check(getDoc(doc(as(r), 'sheetTabs/123')));
  }
});

test('correction requests: Executive, Analytics and IR read everyone’s; Finance and Chairs don’t', async () => {
  for (const r of ALL) {
    const ok = ['executive', 'analytics', 'internal_relations'].includes(r);
    await (ok ? assertSucceeds : assertFails)(getDoc(doc(as(r), 'corrections/m2__gm2')));
  }
});

test('finances: Executive and Finance only; audit log: Executive only', async () => {
  for (const r of ALL) {
    await (['executive', 'finance'].includes(r) ? assertSucceeds : assertFails)(getDoc(doc(as(r), 'finances/f1')));
    await (r === 'executive' ? assertSucceeds : assertFails)(getDoc(doc(as(r), 'audit/a1')));
  }
  await assertFails(getDoc(doc(member(), 'finances/f1')));
});

test('roles combine, unknown roles grant nothing, and no role can write from a browser', async () => {
  await assertSucceeds(getDoc(doc(as('finance', 'internal_relations'), 'reviewItems/r1')));
  await assertFails(getDoc(doc(as('admin', 'superuser'), 'members/m2')));
  await assertFails(getDoc(doc(env.authenticatedContext('uid-str', { roles: 'executive' }).firestore(), 'members/m2')), 'roles must be a list');
  for (const r of ALL) {
    await assertFails(setDoc(doc(as(r), 'attendance/m2_gm2'), { memberId: 'm2', eventId: 'gm2' }));
    await assertFails(updateDoc(doc(as(r), 'members/m2'), { paid: false }));
    await assertFails(setDoc(doc(as(r), 'finances/f2'), { amount: 1 }));
    await assertSucceeds(getDoc(doc(as(r), 'events/gm1')));
  }
});

test('a pre-roles officer token keeps Executive + Internal Relations access until it is refreshed', async () => {
  await assertSucceeds(getDoc(doc(officer(), 'sources/roster')));
  await assertSucceeds(getDoc(doc(officer(), 'audit/a1')));
  await assertSucceeds(getDoc(doc(officer(), 'finances/f1')));
});

test('chapter standings (with the public top 10) are readable by members and officers only', async () => {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'stats/standings'), { totals: [40, 25, 0] }); });
  await assertSucceeds(getDoc(doc(member(), 'stats/standings')));
  await assertSucceeds(getDoc(doc(as('committee_chair'), 'stats/standings')));
  await assertFails(getDoc(doc(stranger(), 'stats/standings')), 'a Google account that is not a member sees no names');
  await assertFails(getDoc(doc(anon(), 'stats/standings')));
  await assertFails(setDoc(doc(member(), 'stats/standings'), { totals: [999] }));
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'cache/dashboard'), { gen: 'x', parts: 1 }); });
  for (const who of [member(), as('executive'), as('internal_relations')]) await assertFails(getDoc(doc(who, 'cache/dashboard')), 'the dashboard copy is server-only');
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'reports/2026-10'), { month: '2026-10', data: '{}' }); });
  for (const who of [member(), as('executive'), as('analytics')]) await assertFails(getDoc(doc(who, 'reports/2026-10')), 'reports are read through the server');
});

test('sign-ups: IR, Executive and the member themselves; feedback: Executive only', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'rsvps/gm2__m1'), { eventId: 'gm2', memberId: 'm1' });
    await setDoc(doc(db, 'rsvps/gm2__m2'), { eventId: 'gm2', memberId: 'm2' });
    await setDoc(doc(db, 'feedback/f1'), { eventId: 'gm2', data: '{}' });
  });
  await assertSucceeds(getDoc(doc(member(), 'rsvps/gm2__m1')));
  await assertFails(getDoc(doc(member(), 'rsvps/gm2__m2')));
  for (const r of ALL) {
    await (['executive', 'internal_relations'].includes(r) ? assertSucceeds : assertFails)(getDoc(doc(as(r), 'rsvps/gm2__m2')));
    await (r === 'executive' ? assertSucceeds : assertFails)(getDoc(doc(as(r), 'feedback/f1')));
    await assertFails(setDoc(doc(as(r), 'rsvps/gm2__m3'), { eventId: 'gm2', memberId: 'm3' }));
  }
  await assertFails(getDoc(doc(member(), 'feedback/f1')));
});
