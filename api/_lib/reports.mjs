// Minerva · reports (server only)
//
// A report is a frozen write-up of one month, or a span of months, for the executive board:
// headline numbers with the change from the same-length period just before, the period's events
// with show-up and feedback ratings, member highlights, HOA points, and automatic takeaways. It's
// built from the dashboard's saved copy of the chapter data (snapshot.mjs) plus the period's
// sign-ups and feedback, then stored in reports/{key} so it reads the same later even after the
// data changes. The key is 'YYYY-MM' for one month or 'YYYY-MM_YYYY-MM' for a span. Officers can
// regenerate a report and add notes; the hourly job creates last month's report on its own.

const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const monthOf = d => String(d || '').slice(0, 7);
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function monthLabel(m) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
export function shiftMonth(m, by) {
  const [y, mo] = m.split('-').map(Number), d = new Date(Date.UTC(y, mo - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}
export const MAX_MONTHS = 12;
export const monthsBetween = (a, b) => { const out = []; for (let m = a; m <= b && out.length <= MAX_MONTHS; m = shiftMonth(m, 1)) out.push(m); return out; };
export const periodKey = (start, end = start) => (start === end ? start : `${start}_${end}`);
// 'YYYY-MM' or 'YYYY-MM_YYYY-MM' → { start, end }, or null if it isn't a valid span of 1–12 months.
export function parsePeriod(key) {
  const [start, end = start, extra] = String(key || '').split('_');
  if (extra != null || !MONTH_RE.test(start) || !MONTH_RE.test(end) || end < start) return null;
  if (end === start && String(key).includes('_')) return null;   // one month is always written 'YYYY-MM'
  return monthsBetween(start, end).length > MAX_MONTHS ? null : { start, end };
}
const short3 = m => monthLabel(m).slice(0, 3);
// "October 2026", "Sep – Nov 2026", "Nov 2026 – Jan 2027"; name: the same without the year when it's one year
export function periodLabel(start, end = start) {
  if (start === end) return monthLabel(start);
  return start.slice(0, 4) === end.slice(0, 4) ? `${short3(start)} – ${short3(end)} ${end.slice(0, 4)}` : `${short3(start)} ${start.slice(0, 4)} – ${short3(end)} ${end.slice(0, 4)}`;
}
const periodName = (start, end) => (start === end ? monthLabel(start).split(' ')[0] : `${short3(start)} – ${short3(end)}`);
// The month as it is in Austin, so "last month" turns over at local midnight.
export const austinDay = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const austinMonth = (now = new Date()) => austinDay(now).slice(0, 7);

// Average of the first rating-like column (numbers from 0 to 10) across a feedback upload.
function rating(feedback) {
  let sum = 0, n = 0, top = 5;
  feedback.forEach(f => {
    let t; try { t = JSON.parse(f.data); } catch (e) { return; }
    if (!t || !t.headers) return;
    for (let i = 0; i < t.headers.length; i++) {
      const vals = t.rows.map(r => String(r[i] || '').trim()).filter(Boolean);
      const nums = vals.map(v => Number(v.replace(/\/.*$/, ''))).filter(Number.isFinite);
      if (vals.length >= 3 && nums.length >= vals.length * 0.8 && Math.min(...nums) >= 0 && Math.max(...nums) <= 10) {
        if (Math.max(...nums) > 5) top = 10;
        nums.forEach(v => { sum += v; n++; });
        return;
      }
    }
  });
  return n ? { avg: Math.round((sum / n) * 10) / 10, of: top, answers: n } : null;
}

/* data: the dashboard copy (members, events, attendance, points, turnout). rsvps: [{eventId, memberId}].
   feedback: [{eventId, data}]. today: 'YYYY-MM-DD' in Austin. start/end: the months covered (or
   month for one). Pure: same inputs, same report. */
export function buildReport({ data, month, start = month, end = start, rsvps = [], feedback = [], today }) {
  const span = monthsBetween(start, end), n = span.length, inSpan = new Set(span);
  const pStart = shiftMonth(start, -n), pEnd = shiftMonth(start, -1), prevSpan = new Set(monthsBetween(pStart, pEnd));
  const word = n === 1 ? 'month' : 'period';
  const { members, events, attendance, points, turnout = {} } = data;
  const paid = members.filter(m => m.paid), paidIds = new Set(paid.map(m => m.id));
  const name = Object.fromEntries(members.map(m => [m.id, m.name]));
  const held = events.filter(e => e.date && e.date <= today);
  const evById = Object.fromEntries(events.map(e => [e.id, e]));
  // ms: a Set of months
  const inMonth = ms => held.filter(e => ms.has(monthOf(e.date))).sort((a, b) => a.date.localeCompare(b.date));
  const attBy = {}; attendance.forEach(a => { (attBy[a.eventId] = attBy[a.eventId] || []).push(a.memberId); });
  const rsvpBy = {}; rsvps.forEach(r => { (rsvpBy[r.eventId] = rsvpBy[r.eventId] || []).push(r.memberId); });
  // first event each paid member attended, for first-timers
  const first = {};
  attendance.forEach(a => { const e = evById[a.eventId]; if (!e || !paidIds.has(a.memberId)) return; if (!first[a.memberId] || e.date < first[a.memberId]) first[a.memberId] = e.date; });
  const pointDay = p => (p.eventId && evById[p.eventId] && p.source !== 'deduction' && p.source !== 'manual' ? evById[p.eventId].date : String(p.createdAt || '').slice(0, 10));

  const mixOf = e => {
    const ids = attBy[e.id] || [], t = turnout[e.id] || {};
    const p = ids.filter(id => paidIds.has(id)).length;
    return { paid: p, total: ids.length + (t.waiting || 0) + (t.guests || 0) };
  };
  function metrics(m) {
    const evs = inMonth(m);
    const total = evs.reduce((n, e) => n + mixOf(e).total, 0);
    let signed = 0, came = 0;
    evs.forEach(e => { const s = rsvpBy[e.id]; if (!s) return; const at = new Set(attBy[e.id] || []); signed += s.length; came += s.filter(id => at.has(id)).length; });
    const active = new Set(); evs.forEach(e => (attBy[e.id] || []).forEach(id => { if (paidIds.has(id)) active.add(id); }));
    const docks = points.filter(p => p.source === 'deduction' && evById[p.eventId] && m.has(monthOf(evById[p.eventId].date)));
    return {
      events: evs.length, turnout: total, avg: evs.length ? Math.round(total / evs.length) : 0,
      showUp: pct(came, signed), signups: signed, noShows: signed - came,
      firstTimers: Object.values(first).filter(d => m.has(monthOf(d))).length,
      paidMembers: paid.length, active: active.size, activePct: pct(active.size, paid.length),
      pointsEarned: points.filter(p => (p.points || 0) > 0 && m.has(monthOf(pointDay(p)))).reduce((k, p) => k + p.points, 0),
      pointsDocked: docks.reduce((n, p) => n + (p.points || 0), 0), docks: docks.length, activeIds: active,
    };
  }

  const cur = metrics(inSpan), prev = metrics(prevSpan);
  // month by month, at least the last 4 months, for the small trend lines
  const trend = monthsBetween(shiftMonth(end, -(Math.max(n, 4) - 1)), end).map(mm => { const x = metrics(new Set([mm])); return { month: mm, turnout: x.turnout, avg: x.avg, showUp: x.showUp, firstTimers: x.firstTimers, activePct: x.activePct }; });

  const evRows = inMonth(inSpan).map(e => {
    const mx = mixOf(e), s = rsvpBy[e.id], at = new Set(attBy[e.id] || []);
    const fb = feedback.filter(f => f.eventId === e.id);
    return { id: e.id, date: e.date, name: e.name, categoryId: e.categoryId, turnout: mx.total, paid: mx.paid,
      signups: s ? s.length : null, showUp: s ? pct(s.filter(id => at.has(id)).length, s.length) : null,
      docked: points.filter(p => p.source === 'deduction' && p.eventId === e.id).length, rating: rating(fb), responses: fb.length ? fb.reduce((n, f) => { try { const t = JSON.parse(f.data); return n + (t.rows ? t.rows.length : 0); } catch (err) { return n; } }, 0) : 0 };
  });

  const counts = {}; inMonth(inSpan).forEach(e => (attBy[e.id] || []).forEach(id => { if (paidIds.has(id)) counts[id] = (counts[id] || 0) + 1; }));
  const mostActive = Object.entries(counts).sort((a, b) => b[1] - a[1] || String(name[a[0]]).localeCompare(name[b[0]])).slice(0, 5).map(([id, n]) => ({ id, name: name[id], events: n }));
  const quiet = [...prev.activeIds].filter(id => !cur.activeIds.has(id)).map(id => ({ id, name: name[id] })).sort((a, b) => String(a.name).localeCompare(b.name));
  const until = shiftMonth(end, 1) + '-01';
  const totals = {}; points.forEach(p => { if (paidIds.has(p.memberId) && pointDay(p) && pointDay(p) < until) totals[p.memberId] = (totals[p.memberId] || 0) + (p.points || 0); });
  const topHoa = Object.entries(totals).sort((a, b) => b[1] - a[1] || String(name[a[0]]).localeCompare(name[b[0]])).slice(0, 5).map(([id, v]) => ({ id, name: name[id], points: v }));

  // plain-English takeaways, most important first
  const take = [];
  const ch = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
  const prevName = periodName(pStart, pEnd), partial = end >= today.slice(0, 7);
  if (!cur.events) take.push(`No events were held this ${word}.`);
  else {
    const t = ch(cur.turnout, prev.turnout);
    if (partial) take.push(`<b>${cur.turnout} sign-ins so far</b> across ${cur.events} event${cur.events === 1 ? '' : 's'}${prev.events ? ` (all of ${prevName}: ${prev.turnout})` : ''}.`);
    else take.push(t == null || !prev.events ? `<b>${cur.turnout} sign-ins</b> across ${cur.events} event${cur.events === 1 ? '' : 's'}.`
      : `<b>Turnout ${t >= 0 ? 'up' : 'down'} ${Math.abs(t)}%</b> on ${prevName} (${cur.turnout} vs ${prev.turnout}).`);
    const best = evRows.slice().sort((a, b) => b.turnout - a.turnout)[0];
    if (best && evRows.length > 1) take.push(`${best.name} drew the most (${best.turnout}); ${evRows.slice().sort((a, b) => a.turnout - b.turnout)[0].name} the fewest.`);
    if (cur.showUp != null) take.push(`<b>Show-up was ${cur.showUp}%</b>${prev.showUp != null ? ` (${cur.showUp - prev.showUp >= 0 ? 'up' : 'down'} ${Math.abs(cur.showUp - prev.showUp)} pts)` : ''}: ${cur.noShows} member${cur.noShows === 1 ? '' : 's'} signed up and didn’t come, ${cur.docks} docked.`);
    const ft = cur.firstTimers - prev.firstTimers;
    take.push(`${cur.firstTimers} paid member${cur.firstTimers === 1 ? '' : 's'} came for the first time${prev.events ? ` (${ft === 0 ? 'same as' : `${Math.abs(ft)} ${ft > 0 ? 'more than' : 'fewer than'}`} ${prevName})` : ''}.`);
    if (quiet.length) take.push(`<b>${quiet.length} member${quiet.length === 1 ? '' : 's'} active in ${prevName} didn’t come this ${word}</b>; worth a personal follow-up.`);
    const rated = evRows.filter(e => e.rating);
    if (rated.length) { const r = rated.slice().sort((a, b) => b.rating.avg - a.rating.avg)[0]; take.push(`Best-rated: ${r.name} (${r.rating.avg} / ${r.rating.of}, ${r.rating.answers} answers).`); }
  }
  const strip = x => { const o = Object.assign({}, x); delete o.activeIds; return o; };
  return { key: periodKey(start, end), month: start, start, end, months: n, label: periodLabel(start, end), prevLabel: prevName, partial,
    kpis: strip(cur), prev: strip(prev), trend, events: evRows,
    members: { mostActive, quiet, topHoa }, takeaways: take };
}

// Months that have at least one event that has happened.
export const monthsWithEvents = (events, today) => [...new Set(events.filter(e => e.date && e.date <= today).map(e => monthOf(e.date)))].sort().reverse();
