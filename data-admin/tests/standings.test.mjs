// Chapter standings: ties, rank movement measured from when points were earned, and the public top 10.
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStandings, ranksOf, pointDate } from '../../api/_lib/standings.mjs';

const DAY = 86400000, NOW = Date.parse('2026-11-13T12:00:00Z');
const day = n => new Date(NOW - n * DAY).toISOString().slice(0, 10);
const members = ['Ana', 'Ben', 'Cara', 'Dan', 'Eve'].map((name, i) => ({ id: 'm' + i, name, paid: i < 4 }));
const events = [{ id: 'old', date: day(20) }, { id: 'new', date: day(2) }];

test('ties share a rank and the next rank skips', () => {
  const r = ranksOf(new Map([['a', 30], ['b', 20], ['c', 20], ['d', 5]]));
  assert.deepEqual([...r.values()], [1, 2, 2, 4]);
});

test('a point counts from when it was earned, not when it was imported', () => {
  assert.equal(pointDate({ eventId: 'old' }, { old: '2026-10-24' }), Date.parse('2026-10-24T12:00:00'));
  assert.equal(pointDate({ eventId: null, createdAt: '2026-11-10T00:00:00Z' }, {}), Date.parse('2026-11-10T00:00:00Z'));
  assert.equal(pointDate({ eventId: 'gone' }, {}), null, 'unknown event: not counted as last week');
});

test('totals, last week, the top 10 and movement', () => {
  const points = [
    { memberId: 'm0', eventId: 'old', points: 10 }, { memberId: 'm1', eventId: 'old', points: 15 },
    { memberId: 'm0', eventId: 'new', points: 25 },                                       // Ana overtakes Ben this week
    { memberId: 'm2', eventId: null, points: 4, createdAt: new Date(NOW - 1 * DAY).toISOString() },
    { memberId: 'm4', eventId: 'new', points: 99 },                                      // unpaid: never ranked
  ];
  const s = computeStandings({ members, points, events, now: NOW });
  assert.deepEqual(s.totals, [35, 15, 4, 0], 'paid members only, largest first');
  assert.deepEqual(s.prevTotals, [15, 10, 0, 0]);
  assert.equal(s.members, 4);
  assert.deepEqual(s.top.map(t => [t.name, t.points, t.rank, t.move]), [['Ana', 35, 1, 1], ['Ben', 15, 2, -1], ['Cara', 4, 3, 0]], 'Cara was tied 3rd on zero last week, 3rd now');
  assert.ok(s.top.every(t => !('id' in t) && !('memberId' in t)), 'no ids in the public top 10');
});

test('the first week has no movement rather than fake jumps', () => {
  const s = computeStandings({ members, points: [{ memberId: 'm0', eventId: 'new', points: 10 }], events, now: NOW });
  assert.equal(s.prevTotals, null);
  assert.equal(s.top[0].move, 0);
});

test('only ranks 1–10 make the top 10, ties included', () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ id: 'p' + i, name: 'P' + String(i).padStart(2, '0'), paid: true }));
  const pts = many.map((m, i) => ({ memberId: m.id, eventId: 'old', points: i < 12 ? 50 - Math.min(i, 9) : 1 }));  // ranks 1..9, then a 3-way tie at 10
  const s = computeStandings({ members: many, points: pts, events, now: NOW });
  assert.equal(s.top.length, 12, 'everyone tied at rank 10 is shown');
  assert.ok(s.top.every(t => t.rank <= 10));
});
