// Monthly reports: the numbers, the change from last month, and what a frozen report contains.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, shiftMonth, monthLabel, monthsWithEvents, austinMonth, parsePeriod, periodLabel, periodKey } from '../../api/_lib/reports.mjs';

const members = [
  { id: 'a', name: 'Ana', paid: true }, { id: 'b', name: 'Ben', paid: true }, { id: 'c', name: 'Cara', paid: true },
  { id: 'd', name: 'Dan', paid: true }, { id: 'g', name: 'Guest', paid: false },
];
const events = [
  { id: 's1', name: 'GM #1', date: '2026-09-10', categoryId: 'gm', points: 10 },
  { id: 'o1', name: 'GM #2', date: '2026-10-08', categoryId: 'gm', points: 10 },
  { id: 'o2', name: 'WOA #1', date: '2026-10-20', categoryId: 'woa', points: 15 },
  { id: 'n1', name: 'Later', date: '2026-11-30', categoryId: 'gm', points: 10 },
];
const attendance = [
  { memberId: 'a', eventId: 's1' }, { memberId: 'b', eventId: 's1' }, { memberId: 'c', eventId: 's1' },
  { memberId: 'a', eventId: 'o1' }, { memberId: 'd', eventId: 'o1' }, { memberId: 'g', eventId: 'o1' },
  { memberId: 'a', eventId: 'o2' },
];
const points = [
  ...attendance.filter(x => x.memberId !== 'g').map(x => ({ memberId: x.memberId, eventId: x.eventId, points: 10, source: 'upload' })),
  { memberId: 'b', eventId: 'o2', points: -15, source: 'deduction', createdAt: '2026-10-21T15:00:00Z' },
  { memberId: 'c', eventId: null, points: 8, source: 'manual', createdAt: '2026-10-02T15:00:00Z' },
];
const data = { members, events, attendance, points, turnout: { o1: { waiting: 1, guests: 2 } } };
const rsvps = [{ eventId: 'o2', memberId: 'a' }, { eventId: 'o2', memberId: 'b' }];
const feedback = [{ eventId: 'o1', data: JSON.stringify({ headers: ['Rate it (1-5)', 'Comments'], rows: [['5', 'great'], ['4', 'ok'], ['3', 'long']] }) }];
const R = buildReport({ data, month: '2026-10', rsvps, feedback, today: '2026-11-14' });

test('month helpers', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(monthLabel('2026-10'), 'October 2026');
  assert.deepEqual(monthsWithEvents(events, '2026-11-14'), ['2026-10', '2026-09'], 'only months with events that happened');
  assert.equal(austinMonth(new Date('2026-11-01T03:00:00Z')), '2026-10', 'still October in Austin at 10pm on Oct 31');
});

test('headline numbers and the change from last month', () => {
  const k = R.kpis;
  assert.equal(k.events, 2);
  assert.equal(k.turnout, 3 + 3 + 1, 'GM #2: 3 sign-ins + 1 waiting + 2 guests; WOA: 1');
  assert.equal(k.avg, 4);
  assert.equal(k.showUp, 50, 'Ana came, Ben signed up and did not');
  assert.equal(k.noShows, 1);
  assert.equal(k.firstTimers, 1, 'Dan’s first event');
  assert.equal(k.active, 2, 'Ana and Dan (paid only)');
  assert.equal(k.pointsEarned, 30 + 8, 'attendance in October plus a manual award made in October');
  assert.deepEqual([k.pointsDocked, k.docks], [-15, 1]);
  assert.equal(R.prev.turnout, 3);
  assert.equal(R.trend.length, 4);
  assert.equal(R.trend[3].turnout, 7);
});

test('events, members and takeaways', () => {
  assert.deepEqual(R.events.map(e => [e.name, e.turnout, e.showUp, e.docked]), [['GM #2', 6, null, 0], ['WOA #1', 1, 50, 1]]);
  assert.deepEqual(R.events[0].rating, { avg: 4, of: 5, answers: 3 });
  assert.deepEqual(R.members.mostActive.map(m => [m.name, m.events]), [['Ana', 2], ['Dan', 1]]);
  assert.deepEqual(R.members.quiet.map(m => m.name), ['Ben', 'Cara'], 'active in September, not October');
  assert.deepEqual(R.members.topHoa.map(m => [m.name, m.points]), [['Ana', 30], ['Cara', 18], ['Dan', 10], ['Ben', -5]]);
  assert.match(R.takeaways[0], /Turnout up 133%/);
  assert.ok(R.takeaways.some(t => /2 members active in September/.test(t)));
  assert.equal(R.partial, false);
  assert.ok(!('activeIds' in R.kpis), 'no internal sets in the stored report');
  const nov = buildReport({ data, month: '2026-11', today: '2026-11-14' });
  assert.equal(nov.partial, true, 'the current month is marked month-to-date');
  assert.match(buildReport({ data: Object.assign({}, data, { events: events.concat({ id: 'n0', name: 'Early', date: '2026-11-05' }) }), month: '2026-11', today: '2026-11-14' }).takeaways[0], /so far/, 'no misleading % change for a part month');
});

test('spans of months: keys, labels and validation', () => {
  assert.deepEqual(parsePeriod('2026-10'), { start: '2026-10', end: '2026-10' });
  assert.deepEqual(parsePeriod('2026-09_2026-11'), { start: '2026-09', end: '2026-11' });
  assert.equal(parsePeriod('2026-11_2026-09'), null, 'end before start');
  assert.equal(parsePeriod('2026-10_2026-10'), null, 'one month is written YYYY-MM');
  assert.equal(parsePeriod('2025-01_2026-01'), null, '13 months is too long');
  assert.ok(parsePeriod('2025-02_2026-01'), '12 months is fine');
  assert.equal(parsePeriod('../x'), null);
  assert.equal(periodKey('2026-09', '2026-09'), '2026-09');
  assert.equal(periodLabel('2026-09', '2026-11'), 'Sep – Nov 2026');
  assert.equal(periodLabel('2026-11', '2027-01'), 'Nov 2026 – Jan 2027');
});

test('a span adds up its months and compares with the same-length span before it', () => {
  const sp = buildReport({ data, start: '2026-09', end: '2026-10', rsvps, feedback, today: '2026-11-14' });
  assert.equal(sp.key, '2026-09_2026-10');
  assert.equal(sp.label, 'Sep – Oct 2026');
  assert.equal(sp.kpis.events, 3);
  assert.equal(sp.kpis.turnout, 3 + 7);
  assert.equal(sp.kpis.firstTimers, 4, 'Ana, Ben, Cara in September and Dan in October');
  assert.equal(sp.prev.events, 0, 'compared with Jul – Aug');
  assert.equal(sp.prevLabel, 'Jul – Aug');
  assert.deepEqual(sp.events.map(e => e.name), ['GM #1', 'GM #2', 'WOA #1']);
  assert.equal(sp.trend.length, 4);
  assert.ok(sp.takeaways.every(t => !/this month/.test(t)), 'talks about the period, not a month');
});
