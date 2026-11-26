import test from 'node:test';
import assert from 'node:assert/strict';
import { I, newStore, tableFrom, analyzeTable, memberByName } from './helpers.mjs';

test('auto-mapping copes with inconsistent headers', () => {
  const map = I.autoMap(['  E-mail ', 'Name (First & Last)', 'Cell', 'UT EID', 'Submitted At', 'Major']);
  assert.equal(map.email, 0);
  assert.equal(map.name, 1);
  assert.equal(map.phone, 2);
  assert.equal(map.eid, 3);
  assert.equal(map.timestamp, 4);
  assert.deepEqual(I.mappingProblems(map), []);
});

test('mapping without any contact column is rejected', () => {
  const map = I.autoMap(['Name', 'Major']);
  assert.ok(I.mappingProblems(map).some(p => /email, phone or UT EID/.test(p)));
});

test('dates: accepted formats standardize, malformed ones are null', () => {
  assert.equal(I.parseDateTime('9/3/2026 18:42:11').iso, '2026-09-03T18:42:11');
  assert.equal(I.parseDateTime('9-3-26').date, '2026-09-03');
  assert.equal(I.parseDateTime('9-3-26').standardized, true);
  assert.equal(I.parseDateTime('Sep 3, 2026 6:42 PM').iso, '2026-09-03T18:42:00');
  assert.equal(I.parseDateTime(46268.5).date, '2026-09-03');
  assert.equal(I.parseDateTime('13/45/2026'), null);
  assert.equal(I.parseDateTime('2/30/2026'), null);
  assert.equal(I.parseDateTime('yesterday'), null);
});

test('rows: missing identity fields and malformed dates are errors; blank rows are skipped', () => {
  const store = newStore();
  const t = tableFrom([['Timestamp', 'Name', 'Email', 'Phone'],
    ['9/3/2026 19:00', 'Chris T.', '', ''],
    ['13/45/2026', 'Lucas Romero', 'lromero@utexas.edu', ''],
    ['', '', '', ''],
    ['9/3/2026 19:01', 'Maria Garcia', 'MGarcia@UTexas.edu ', '']]);
  const a = analyzeTable(store, t);
  assert.equal(a.summary.blank, 1);
  assert.equal(a.rows[0].status, 'error');
  assert.equal(a.rows[0].reason, 'Missing email');
  assert.equal(a.rows[1].status, 'error');
  assert.match(a.rows[1].reason, /Malformed date/);
  assert.equal(a.rows[2].status, 'ready');
  assert.equal(a.rows[2].values.email, 'mgarcia@utexas.edu');
  assert.equal(a.rows[2].original.email, 'MGarcia@UTexas.edu');
});

test('matching: ambiguous namesakes and similar names are never auto-credited', () => {
  const store = newStore();
  const t = tableFrom([['Name', 'Email'],
    ['Daniel Rios', 'danny.rios@gmail.com'],
    ['Sofia L.', 'sofia.l@gmail.com'],
    ['Sofya Lopez', 'sl@gmail.com'],
    ['Jordan Blake', 'jblake@utexas.edu']]);
  const a = analyzeTable(store, t);
  assert.deepEqual(a.rows.map(r => r.status), ['review', 'review', 'review', 'unmatched']);
  assert.match(a.rows[0].reason, /Ambiguous: 2 members/);
  assert.equal(a.rows[1].match.candidates[0].name, 'Sofia Lopez');
  assert.ok(a.rows.every(r => !r.match.memberId));
});

test('matching: email and phone pointing at different members is a conflict', () => {
  const store = newStore();
  const t = tableFrom([['Name', 'Email', 'Phone'], ['Isabel Torres', 'itorres@utexas.edu', '(512) 555-0109']]);
  const r = analyzeTable(store, t).rows[0];
  assert.equal(r.status, 'review');
  assert.equal(r.reason, 'Conflicting identifiers');
  assert.equal(r.match.candidates.length, 2);
});

test('matching: an officer-verified alias email matches on the next import', () => {
  const store = newStore();
  memberByName(store, 'Sofia Lopez').aliases.push({ type: 'email', value: 'sofia.l@gmail.com' });
  const t = tableFrom([['Name', 'Email'], ['Sofia L.', 'sofia.l@gmail.com']]);
  const r = analyzeTable(store, t).rows[0];
  assert.equal(r.status, 'ready');
  assert.equal(r.match.memberName, 'Sofia Lopez');
  assert.equal(r.match.method, 'officer-verified email');
});

test('fingerprints are stable across re-sorted copies of the same rows', () => {
  const store = newStore();
  const rows = [['Timestamp', 'Name', 'Email'], ['9/3/2026 19:00', 'Maria Garcia', 'mgarcia@utexas.edu'], ['9/3/2026 19:02', 'Chris Tran', 'ctran@utexas.edu']];
  const a = analyzeTable(store, tableFrom(rows)).rows.map(r => r.fingerprint).sort();
  const b = analyzeTable(store, tableFrom([rows[0], rows[2], rows[1]])).rows.map(r => r.fingerprint).sort();
  assert.deepEqual(a, b);
});

// Column names below are copied from the real HOA Audit 26-'27 tabs; every value is invented.
test('real-sheet layouts map automatically, including tabs with no email column', () => {
  const gm = I.autoMap(['Timestamp', 'Name', 'Email', 'Phone Number', 'Year', 'Major', 'Have you paid ALPFA dues?', 'EID']);
  assert.deepEqual([gm.timestamp, gm.name, gm.email, gm.phone, gm.year, gm.eid], [0, 1, 2, 3, 4, 7]);
  const gm3 = I.autoMap(['Timestamp', 'Name', 'EID', 'Phone Number', 'Year', 'Major']);
  assert.equal(gm3.email, null);
  assert.deepEqual(I.mappingProblems(gm3), [], 'EID alone is enough to identify people');
  const visit = I.autoMap(['Timestamp', 'First and Last Name', 'Are you a paid ALPFA member?', 'Email', 'Phone Number', 'Year', 'Major']);
  assert.equal(visit.name, 1);
  assert.equal(visit.email, 3);
});

test('"Freshmen" and other plural class years are understood', () => {
  assert.equal(I.normalizeYear('Freshmen').value, 'Freshman');
  assert.equal(I.normalizeYear('Seniors').value, 'Senior');
});

test('EIDs: mixed case is normalized, placeholders like "0" are ignored, EID emails count as EID evidence', () => {
  assert.equal(I.normalizeEid('Jp72297').value, 'jp72297');
  assert.equal(I.normalizeEid('Jp72297').valid, true);
  assert.equal(I.normalizeEid('0').valid, false);
  assert.equal(I.eidFromEmail('Zq12345@eid.utexas.edu'), 'zq12345');
  assert.equal(I.eidFromEmail('zq12345@my.utexas.edu'), 'zq12345');
  assert.equal(I.eidFromEmail('first.last@utexas.edu'), '', 'plain utexas.edu addresses are not EIDs');

  const store = newStore();
  const maria = memberByName(store, 'Maria Garcia');
  const t = tableFrom([['Timestamp', 'Name', 'Email', 'EID'],
    ['10/7/2026 17:30', 'Maria Garcia', `${maria.eid}@eid.utexas.edu`, '0']]);
  const r = analyzeTable(store, t, 'evt_gm4', 'gm4').rows[0];
  assert.equal(r.status, 'ready');
  assert.equal(r.match.memberName, 'Maria Garcia');
  assert.match(r.match.method, /UT EID in email/);
  assert.ok(r.issues.some(x => /Unrecognized EID "0"/.test(x.message)));
});

test('shared club inboxes never identify a person', () => {
  const store = newStore();
  const maria = memberByName(store, 'Maria Garcia');
  maria.emails.push('alpfa.finance@example.org'); // a roster row listing the finance inbox
  const t = tableFrom([['Name', 'Email'], ['Someone Else', 'alpfa.finance@example.org'], ['Maria Garcia', 'alpfa.finance@example.org']]);
  const [other, same] = analyzeTable(store, t, 'evt_gm4', 'gm4').rows;
  assert.equal(other.status, 'error', 'a shared inbox alone is not enough to identify anyone');
  assert.equal(same.status, 'error');
  const t2 = tableFrom([['Name', 'Email', 'Phone'], ['Maria Garcia', 'alpfa.finance@example.org', '(512) 555-0101']]);
  const r = analyzeTable(store, t2, 'evt_gm4', 'gm4').rows[0];
  assert.equal(r.status, 'ready');
  assert.equal(r.match.method, 'phone', 'matched on the phone, not the shared inbox');
});
