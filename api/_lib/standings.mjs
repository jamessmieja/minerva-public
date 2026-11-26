// Minerva · chapter standings (server only)
//
// stats/standings is the one document the member portal reads for the leaderboard:
//   totals      every paid member's point total, sorted (no names): "#12 of 118", chapter median
//   prevTotals  the same totals as they stood 7 days ago, for "▲3 this week"
//   top         the top 10 paid members by name, with points and rank movement
// Readable by members and officers only (firestore.rules); names are shown because the
// chapter chose a public top 10 with everyone listed.
//
// "7 days ago" uses when each point was earned, not when it was imported: an attendance
// point counts from its event's date, a manual award from the day it was given. So a
// backlog imported today doesn't look like a sudden jump in the rankings.

const WEEK = 7 * 86400000;

export function pointDate(p, eventDate) {
  if (p.eventId) return eventDate[p.eventId] ? Date.parse(eventDate[p.eventId] + 'T12:00:00') : null;
  const c = p.createdAt;
  return c && typeof c.toMillis === 'function' ? c.toMillis() : c ? Date.parse(c) : null;
}

// Competition ranking: ties share a rank, the next rank skips (1, 2, 2, 4).
export function ranksOf(totals) {
  const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const rank = new Map();
  sorted.forEach(([id, v], i) => rank.set(id, i > 0 && v === sorted[i - 1][1] ? rank.get(sorted[i - 1][0]) : i + 1));
  return rank;
}

export function computeStandings({ members, points, events, now = Date.now() }) {
  const eventDate = Object.fromEntries(events.map(e => [e.id, e.date]));
  const paid = members.filter(m => m.paid);
  const cut = now - WEEK;
  const nowT = new Map(paid.map(m => [m.id, 0])), prevT = new Map(paid.map(m => [m.id, 0]));
  points.forEach(p => {
    if (!nowT.has(p.memberId)) return;
    const v = p.points || 0;
    nowT.set(p.memberId, nowT.get(p.memberId) + v);
    const t = pointDate(p, eventDate);
    if (t != null && t <= cut) prevT.set(p.memberId, prevT.get(p.memberId) + v);
  });
  const rankNow = ranksOf(nowT), rankPrev = ranksOf(prevT);
  const anyBefore = [...prevT.values()].some(v => v > 0);
  const name = new Map(paid.map(m => [m.id, m.name]));
  const top = [...nowT.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || String(name.get(a[0])).localeCompare(name.get(b[0])))
    .filter(([id]) => rankNow.get(id) <= 10)
    .map(([id, v]) => ({ name: name.get(id), points: v, rank: rankNow.get(id), move: anyBefore ? rankPrev.get(id) - rankNow.get(id) : 0 }));
  return {
    totals: [...nowT.values()].sort((a, b) => b - a),
    prevTotals: anyBefore ? [...prevT.values()].sort((a, b) => b - a) : null,
    members: paid.length,
    top,
  };
}

// Written by snapshot.mjs (rebuild), together with the dashboard's copy of the chapter data.
