// Minerva · officer dashboard (live Firebase data, read-only)
// Executive · Membership · Events · HOA Points. Open to every role with viewDashboards;
// general members are sent to their portal. Data comes from /api/dashboard-data, which
// includes members' contact details only for roles with viewContacts.
import { api, onUser, signIn, signOut, startSession, esc, fmtDate, toast, initials, P } from './firebase.js';
import * as C from './charts.js';
import * as AN from './analytics.js';
import * as EV from './event.js';
import * as PF from './profile.js';
import * as RP from './reports.js';

C.installTooltips();

const $ = s => document.querySelector(s);
const VIEWS = {
  executive:  { crumb: 'Dashboard', title: 'Executive <em>summary</em>' },
  membership: { crumb: 'Dashboard', title: 'Member<em>ship</em>' },
  events:     { crumb: 'Dashboard', title: '<em>Events</em>' },
  hoa:        { crumb: 'Dashboard', title: 'HOA <em>points</em>' },
  analytics:  { crumb: 'Dashboard', title: 'Chapter <em>analytics</em>' },
};
let me = null, D = null, search = '', yearFilter = '';

/* Whose attendance the charts count. Paid members = verified attendance by paid members.
   Unpaid & guests = attendance by directory members who haven't paid, plus sign-ins from people
   not on the roster (or dismissed by IR). Waiting = sign-ins still in the review queue, which
   may turn out to be paid members. All turnout = all three. */
const MODES = { all: 'All turnout', paid: 'Paid members', unpaid: 'Unpaid & guests' };
const MODE_TABS = ['executive', 'events', 'analytics'];
let mode = 'all';
try { mode = MODES[localStorage.getItem('minerva.turnout')] ? localStorage.getItem('minerva.turnout') : 'all'; } catch (e) { /* storage blocked */ }
const MIX = [{ key: 'paid', name: 'Paid members', color: 'var(--s1)' }, { key: 'waiting', name: 'Waiting for review', color: 'var(--s3)' }, { key: 'unpaid', name: 'Unpaid & guests', color: 'var(--s2)' }];
const modeColor = () => (mode === 'unpaid' ? 'var(--s2)' : 'var(--s1)');
const mix = id => (D.mix[id] || { paid: 0, waiting: 0, unpaid: 0, total: 0 });
const count = id => { const m = mix(id); return mode === 'all' ? m.total : mode === 'paid' ? m.paid : m.unpaid; };
const who = () => (mode === 'all' ? 'people' : mode === 'paid' ? 'paid members' : 'unpaid members and guests');
const mixLines = id => { const m = mix(id); return [`${m.total} signed in`, `${m.paid} paid members`, m.waiting ? `${m.waiting} waiting for review` : '', `${m.unpaid} unpaid & guests`]; };
const today = () => new Date().toISOString().slice(0, 10);
const current = () => { const h = location.hash.slice(1); return h.startsWith('event/') ? 'event' : h.startsWith('member/') ? 'member' : h === 'reports' || h.startsWith('reports/') ? 'reports' : VIEWS[h] ? h : 'executive'; };
const dockAccess = () => !!me && P.can(me, 'dockPoints');
// After a dock or edit, the chapter totals are refreshed when the officer moves to another page,
// not after every click, so docking a list of no-shows costs one reload instead of one each.
let stale = false;
let dockUi = { open: false, eventId: null, msg: null, busy: false };   // the "Record a no-show" form on the events list
const profileAccess = () => !!me && P.can(me, 'memberProfiles');
// a member's name, linked to their portfolio for Executive and Internal Relations
const who_ = m => (profileAccess() ? `<a class="link" href="dashboard.html#member/${esc(m.id)}">${esc(m.name)}</a>` : esc(m.name));
const eventAccess = () => !!me && (P.can(me, 'eventInsights') || P.can(me, 'dockPoints'));

function header(user) {
  $('#me-name').textContent = user ? user.displayName || user.email : 'Not signed in';
  $('#me-role').textContent = me ? P.describe(me) : '—';
  $('#me-initials').textContent = $('#top-initials').textContent = user ? initials(user.displayName || user.email) : '—';
  $('#sign-out').hidden = !user;
}

async function load() {
  const raw = await api('dashboardData');
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const { members, events, attendance, contacts } = raw;
  const points = (raw.points || []).map(p => Object.assign({}, p, { points: num(p.points) }));
  const categories = (raw.categories || []).map(c => Object.assign({}, c, { points: num(c.points) }));
  events.forEach(e => { e.points = num(e.points); });
  const turnout = Object.fromEntries(Object.entries(raw.turnout || {}).map(([id, x]) => [id, { waiting: num(x.waiting), guests: num(x.guests) }]));
  const pendingCorrections = raw.pendingCorrections == null ? null : num(raw.pendingCorrections), pendingReview = raw.pendingReview == null ? null : num(raw.pendingReview);
  const evById = Object.fromEntries(events.map(e => [e.id, e]));
  const catById = Object.fromEntries(categories.map(c => [c.id, c]));
  const byMember = {};
  members.forEach(m => { byMember[m.id] = { events: [], points: 0, byCat: {} }; });
  attendance.forEach(a => { if (byMember[a.memberId]) byMember[a.memberId].events.push(a.eventId); });
  points.forEach(p => {
    const b = byMember[p.memberId]; if (!b) return;
    b.points += p.points || 0;
    const cat = p.categoryId || (evById[p.eventId] || {}).categoryId || 'other';
    b.byCat[cat] = (b.byCat[cat] || 0) + (p.points || 0);
  });
  // first event each member attended, for first-timer counts
  const first = {};
  Object.entries(byMember).forEach(([id, b]) => {
    const dated = b.events.map(e => evById[e]).filter(Boolean).sort((x, y) => x.date.localeCompare(y.date));
    if (dated.length) first[id] = dated[0].id;
  });
  const perEvent = {};
  attendance.forEach(a => { perEvent[a.eventId] = (perEvent[a.eventId] || 0) + 1; });
  // turnout per event: paid members / waiting for review / unpaid & guests
  const paidIds = new Set(members.filter(m => m.paid).map(m => m.id));
  const mixBy = {};
  const slot = id => (mixBy[id] || (mixBy[id] = { paid: 0, waiting: 0, unpaid: 0, total: 0 }));
  attendance.forEach(a => { const t = slot(a.eventId); if (paidIds.has(a.memberId)) t.paid++; else t.unpaid++; });
  Object.entries(turnout).forEach(([id, x]) => { const t = slot(id); t.waiting += x.waiting || 0; t.unpaid += x.guests || 0; });
  Object.values(mixBy).forEach(t => { t.total = t.paid + t.waiting + t.unpaid; });
  D = { members, events: events.sort((a, b) => b.date.localeCompare(a.date)), attendance, points, categories, catById, evById, byMember, first, perEvent,
    mix: mixBy, contacts, pendingCorrections, pendingReview, admin: ['dataOps', 'manageEvents', 'decideCorrections', 'manageRoles'].some(x => P.can(me, x)) };
}

const empty = (title, body) => `<section class="card empty"><div class="serif">${title}</div>${body || ''}</section>`;
const adminLink = text => (D && D.admin ? ` in <a class="link" href="console.html">${text || 'Data admin'}</a>` : '');
const noAttendance = () => empty('No attendance loaded yet', `Points and attendance appear here as sign-ins are imported, or as officers approve correction requests${adminLink()}.`);

const short = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');

function executive() {
  const paid = D.members.filter(m => m.paid);
  const held = D.events.filter(e => e.date <= today()).slice().reverse();          // oldest first
  const active = paid.filter(m => D.byMember[m.id].events.length);
  const totalPts = D.points.reduce((n, p) => n + (p.points || 0), 0);
  const withAtt = held.filter(e => mix(e.id).total);
  const counted = withAtt.filter(e => count(e.id));
  const avg = counted.length ? Math.round(counted.reduce((n, e) => n + count(e.id), 0) / counted.length) : 0;
  const totals = withAtt.reduce((t, e) => { const m = mix(e.id); t.total += m.total; t.paid += m.paid; t.waiting += m.waiting; t.unpaid += m.unpaid; return t; }, { total: 0, paid: 0, waiting: 0, unpaid: 0 });
  const missing = D.members.filter(m => m.rosterStatus === 'missing').length;
  const firstTimers = id => Object.values(D.first).filter(e => e === id).length;
  const stat = (n, l, sub) => `<div class="stat"><b>${n}</b><span>${l}${sub ? `<em class="kpi-note">${sub}</em>` : ''}</span></div>`;
  const waiting = D.pendingCorrections != null || D.pendingReview != null ? (D.pendingCorrections || 0) + (D.pendingReview || 0) : null;

  // points awarded per category, largest first
  const byCat = {};
  D.points.forEach(p => { const c = p.categoryId || (D.evById[p.eventId] || {}).categoryId || 'other'; byCat[c] = (byCat[c] || 0) + (p.points || 0); });
  const catRows = Object.entries(byCat).map(([id, v]) => ({ label: (D.catById[id] || {}).name || id, value: v })).sort((a, b) => b.value - a.value);

  // how many events each paid member has come to
  const counts = paid.map(m => D.byMember[m.id].events.length);
  const engagement = C.bins(counts, [[0, 0, '0'], [1, 1, '1'], [2, 2, '2'], [3, 4, '3–4'], [5, 7, '5–7'], [8, Infinity, '8+']])
    .map(b => Object.assign(b, { title: `${b.label} event${b.label === '1' ? '' : 's'}`, lines: [`${b.value} paid member${b.value === 1 ? '' : 's'}`, pct(b.value, paid.length) + ' of the chapter'] }));

  return `
    <div class="stats" style="margin-top:0">
      ${stat(paid.length, 'Paid members')}${stat(active.length, 'Attended at least once', pct(active.length, paid.length) + ' engaged')}
      ${stat(held.length, 'Events held')}${stat(avg, mode === 'all' ? 'Avg turnout' : 'Avg attendance', `${MODES[mode].toLowerCase()} per event`)}
    </div>
    <section class="card">
      <div class="card-h"><span class="eyebrow">${mode === 'all' ? 'Turnout by event' : 'Attendance by event'}</span><span class="faint" style="font-size:13px">${mode === 'all'
        ? `${totals.total.toLocaleString()} sign-ins · ${totals.paid.toLocaleString()} paid · ${totals.waiting.toLocaleString()} waiting · ${totals.unpaid.toLocaleString()} unpaid & guests`
        : mode === 'paid' ? `${totals.paid.toLocaleString()} paid-member sign-ins · ${totalPts.toLocaleString()} HOA points` : `${totals.unpaid.toLocaleString()} sign-ins from unpaid members & guests`}</span></div>
      ${withAtt.length ? C.columns({ label: `${MODES[mode]} at each event, oldest to newest`, height: 200,
        series: mode === 'all' ? MIX : null, color: modeColor(),
        data: held.map(e => { const m = mix(e.id); return { label: e.name, short: short(e.date), title: e.name,
          value: count(e.id), parts: mode === 'all' ? [m.paid, m.waiting, m.unpaid] : null,
          lines: [fmtDate(e.date)].concat(mixLines(e.id), [`${firstTimers(e.id)} first-timers`, (D.catById[e.categoryId] || {}).name || '']) }; }) })
        : `<p class="faint" style="font-size:13.5px">No attendance yet.${D.admin ? ` Confirm the spreadsheet’s tabs in <a class="link" href="console.html">Data admin</a>.` : ''}</p>`}
    </section>
    <div class="grid-2c">
      <section class="card">
        <div class="card-h"><span class="eyebrow">How often members come</span></div>
        <p class="sub">Paid members by number of events attended</p>
        ${paid.length ? C.columns({ label: 'Paid members grouped by how many events they attended', height: 150, labelEvery: 1, data: engagement }) : '<p class="faint">No members yet.</p>'}
      </section>
      <section class="card">
        <div class="card-h"><span class="eyebrow">Points by category</span></div>
        <p class="sub">HOA points awarded so far</p>
        ${catRows.length ? C.bars({ label: 'HOA points awarded per category', unit: 'pts', data: catRows }) : '<p class="faint">No points yet.</p>'}
      </section>
    </div>
    ${missing || waiting ? `<section class="card"><div class="card-h"><span class="eyebrow">Needs attention</span></div><ul class="plain">
      ${missing ? `<li>${missing} paid member${missing === 1 ? '' : 's'} not on the latest roster</li>` : ''}
      ${D.pendingCorrections ? `<li>${D.pendingCorrections} correction request${D.pendingCorrections === 1 ? '' : 's'} waiting${D.admin ? ' · <a class="link" href="console.html">Data admin</a>' : ''}</li>` : ''}
      ${D.pendingReview ? `<li>${D.pendingReview} sign-in${D.pendingReview === 1 ? '' : 's'} waiting for review${D.admin ? ' · <a class="link" href="console.html">Data admin</a>' : ''}</li>` : ''}
    </ul></section>` : ''}`;
}

function membership() {
  const q = search.trim().toLowerCase();
  const paid = D.members.filter(m => m.paid);
  const years = [...new Set(D.members.map(m => m.year).filter(Boolean))].sort();
  const list = D.members.filter(m => (!yearFilter || m.year === yearFilter) && (!q || [m.name, m.major, (m.emails || []).join(' '), m.eid || ''].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const count = y => paid.filter(m => m.year === y).length;
  const ORDER = ['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate'];
  const rank = y => (ORDER.includes(y) ? ORDER.indexOf(y) : 99);
  years.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));      // class order, everywhere on this page
  const yearRows = years
    .map(y => { const ms = paid.filter(m => m.year === y), act = ms.filter(m => D.byMember[m.id].events.length).length;
      return { label: y, value: ms.length, lines: [`${ms.length} paid members`, `${act} have attended (${pct(act, ms.length)})`] }; });
  const majors = {};
  paid.forEach(m => { const k = (m.major || 'Not given').trim(); majors[k] = (majors[k] || 0) + 1; });
  let majorRows = Object.entries(majors).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  if (majorRows.length > 8) { const rest = majorRows.slice(7).reduce((n, r) => n + r.value, 0); majorRows = majorRows.slice(0, 7).concat([{ label: 'Other majors', value: rest }]); }
  return `
    <div class="grid-2c" style="margin-top:0">
      <section class="card"><div class="card-h"><span class="eyebrow">Paid members by class year</span></div>
        ${yearRows.length ? C.bars({ label: 'Paid members per class year', unit: 'members', data: yearRows }) : '<p class="faint">No members yet.</p>'}</section>
      <section class="card"><div class="card-h"><span class="eyebrow">Top majors</span></div>
        ${majorRows.length ? C.bars({ label: 'Paid members per major', unit: 'members', data: majorRows }) : '<p class="faint">No members yet.</p>'}</section>
    </div>
    <div class="filters" style="margin:22px 0 16px">
      <button class="pill ${yearFilter ? '' : 'on'}" data-year="">All <b>${paid.length}</b></button>
      ${years.map(y => `<button class="pill ${yearFilter === y ? 'on' : ''}" data-year="${esc(y)}">${esc(y)} <b>${count(y)}</b></button>`).join('')}
    </div>
    <div class="toolbar"><input class="input" id="dash-search" placeholder="${D.contacts ? 'Search by name, major, email or EID…' : 'Search by name or major…'}" value="${esc(search)}" style="max-width:380px">
      ${D.contacts ? '' : '<span class="faint" style="font-size:13px">Contact details are hidden for your role.</span>'}</div>
    <section class="card">
      <div class="card-h"><span class="eyebrow">${list.length} member${list.length === 1 ? '' : 's'}</span>${P.can(me, 'dataOps') ? '<a class="link" href="console.html">Update the roster in Data admin</a>' : ''}</div>
      ${list.length ? `<div class="table-wrap"><table class="data compact"><thead><tr><th>Name</th><th>Year</th><th>Major</th><th>Dues</th><th>Status</th><th class="num">Events</th><th class="num">Points</th></tr></thead>
        <tbody>${list.map(m => { const b = D.byMember[m.id]; return `<tr><td>${who_(m)}<span class="cell-sub">${esc((m.emails || [])[0] || '')}</span></td><td>${esc(m.year || '')}</td><td>${esc(m.major || '')}</td><td>${esc(m.package || '')}</td>
          <td>${!m.paid ? '<span class="s-error">Unpaid</span>' : m.rosterStatus === 'missing' ? '<span class="s-warn">Not on roster</span>' : '<span class="s-ready">Paid</span>'}</td>
          <td class="num">${b.events.length}</td><td class="num">${b.points}</td></tr>`; }).join('')}</tbody></table></div>`
        : (D.members.length ? '<div class="empty"><div class="serif">No matches</div></div>' : empty('No members yet', `The paid-member roster hasn’t been loaded yet${adminLink()}.`))}
    </section>`;
}

const dockedAt = id => D.points.filter(p => p.source === 'deduction' && p.eventId === id);

// Dock a member for any event that has happened. The server refuses anyone who attended or was already docked for it.
function dockPanel() {
  const held = D.events.filter(e => e.date <= today());
  if (!held.length) return '<p class="faint" style="font-size:13.5px;margin-bottom:14px">No events have happened yet.</p>';
  const ev = D.evById[dockUi.eventId] || held[0];
  const came = D.attendance.filter(a => a.eventId === ev.id).map(a => a.memberId), docked = dockedAt(ev.id).map(p => p.memberId);
  const m = dockUi.msg;
  return `<div class="req-item" style="margin-bottom:16px">
    <p class="faint" style="font-size:13px;margin-bottom:10px">Take points off a member who committed to an event and didn’t come. They see your reason in their member portal. Members who attended, or were already docked for that event, aren’t listed; to change an existing deduction, open the event.</p>
    ${EV.dockForm(D, { ev, events: held, exclude: new Set([...came, ...docked]), key: 'list', busy: dockUi.busy, fields: m && m.fields, id: 'dock-global' })}
    ${m && m.text ? `<div class="note ${m.ok ? '' : 'err'}" style="margin-top:10px">${m.ok ? m.text : esc(m.text)}</div>` : ''}</div>`;
}

function events() {
  if (!D.events.length) return empty('No events yet', D.admin ? 'Add events in <a class="link" href="console.html">Data admin</a>.' : '');
  const firstTimers = id => Object.values(D.first).filter(e => e === id).length;
  const held = D.events.filter(e => e.date <= today() && mix(e.id).total).slice().reverse();
  const series = [{ name: 'Returning members', color: C.SERIES[0] }, { name: 'First event this semester', color: C.SERIES[1] }];
  const chart = mode === 'paid'
    ? `<div class="card-h"><span class="eyebrow">Returning vs first-time paid members</span></div>
      ${C.columns({ label: 'Paid members at each event split into returning members and first-timers', height: 200, series,
        data: held.map(e => { const f = firstTimers(e.id), n = mix(e.id).paid; return { label: e.name, short: short(e.date), parts: [Math.max(0, n - f), Math.min(f, n)], title: e.name,
          lines: [fmtDate(e.date), `${Math.max(0, n - f)} returning`, `${Math.min(f, n)} first-time`, `${n} paid members`] }; }) })}`
    : `<div class="card-h"><span class="eyebrow">${mode === 'all' ? 'Who turned out' : 'Unpaid members & guests'}</span></div>
      ${C.columns({ label: `${MODES[mode]} at each event`, height: 200, series: mode === 'all' ? MIX : null, color: modeColor(),
        data: held.map(e => { const m = mix(e.id); return { label: e.name, short: short(e.date), title: e.name, value: count(e.id),
          parts: mode === 'all' ? [m.paid, m.waiting, m.unpaid] : null, lines: [fmtDate(e.date)].concat(mixLines(e.id)) }; }) })}`;
  return `
    ${held.length ? `<section class="card" style="margin-top:0">${chart}</section>` : ''}
    <section class="card">
    <div class="card-h"><span class="eyebrow">${D.events.length} events</span>${dockAccess() ? `<button class="btn small ${dockUi.open ? 'quiet' : 'primary'}" id="dock-toggle" aria-expanded="${dockUi.open}">${dockUi.open ? 'Close' : 'Record a no-show'}</button>` : ''}</div>
    ${dockAccess() && dockUi.open ? dockPanel() : ''}
    <div class="table-wrap"><table class="data compact"><thead><tr><th>Date</th><th>Event</th><th>Category</th><th class="num">Points</th><th class="num">Turnout</th><th class="num">Paid</th><th class="num">Waiting</th><th class="num">Unpaid &amp; guests</th><th class="num">First-timers</th><th class="num">No-shows docked</th></tr></thead>
      <tbody>${D.events.map(e => { const m = mix(e.id); return `<tr><td><span class="mono">${esc(fmtDate(e.date))}</span>${e.date > today() ? '<span class="cell-sub">upcoming</span>' : ''}</td><td>${eventAccess() ? `<a class="link" href="dashboard.html#event/${esc(e.id)}">${esc(e.name)}</a>` : esc(e.name)}</td>
        <td>${esc((D.catById[e.categoryId] || {}).name || e.categoryId || '')}</td><td class="num">${e.points ?? ''}</td><td class="num"><b style="font-weight:400;color:var(--cream)">${m.total}</b></td><td class="num">${m.paid}</td><td class="num">${m.waiting || '—'}</td><td class="num">${m.unpaid}</td><td class="num">${firstTimers(e.id)}</td><td class="num">${dockedAt(e.id).length ? (eventAccess() ? `<a class="link" href="dashboard.html#event/${esc(e.id)}">${dockedAt(e.id).length}</a>` : dockedAt(e.id).length) : '<span class="faint">—</span>'}</td></tr>`; }).join('')}</tbody></table></div>
  </section>`;
}

function hoa() {
  if (!D.points.length) return noAttendance();
  const rows = D.members.map(m => Object.assign({ m }, D.byMember[m.id])).filter(r => r.points > 0).sort((a, b) => b.points - a.points || a.m.name.localeCompare(b.m.name));
  const cats = D.categories.filter(c => rows.some(r => r.byCat[c.id])).sort((a, b) => a.name.localeCompare(b.name));
  let rank = 0, prev = null;
  rows.forEach((r, i) => { if (r.points !== prev) rank = i + 1; r.rank = rank; prev = r.points; });
  // rank a week ago, counting each point from when it was earned (event date, or the day a manual award was given)
  const cut = Date.now() - 7 * 86400000;
  const earned = p => (p.eventId ? (D.evById[p.eventId] ? Date.parse(D.evById[p.eventId].date + 'T12:00:00') : null) : p.createdAt ? Date.parse(p.createdAt) : null);
  const before = {};
  D.points.forEach(p => { const t = earned(p); if (t != null && t <= cut) before[p.memberId] = (before[p.memberId] || 0) + (p.points || 0); });
  const hasBefore = Object.values(before).some(v => v > 0);
  const prevSorted = rows.map(r => before[r.m.id] || 0).sort((a, b) => b - a);
  rows.forEach(r => { r.prevRank = 1 + prevSorted.filter(v => v > (before[r.m.id] || 0)).length; r.move = hasBefore ? r.prevRank - r.rank : 0; });
  const climbers = rows.filter(r => r.move > 0).sort((a, b) => b.move - a.move || a.rank - b.rank).slice(0, 3);
  const moveCell = r => (!hasBefore ? '<span class="faint">—</span>' : r.move > 0 ? `<span class="mv up">▲ ${r.move}</span>` : r.move < 0 ? `<span class="mv down">▼ ${-r.move}</span>` : '<span class="faint">–</span>');
  D.board = { rows, cats, hasBefore };
  const q = search.trim().toLowerCase();
  const shown = rows.filter(r => !q || r.m.name.toLowerCase().includes(q));
  const paid = D.members.filter(m => m.paid);
  const totals = paid.map(m => D.byMember[m.id].points);
  const dist = C.bins(totals, [[0, 0, '0'], [1, 24, '1–24'], [25, 49, '25–49'], [50, 74, '50–74'], [75, 99, '75–99'], [100, 149, '100–149'], [150, Infinity, '150+']])
    .map(b => Object.assign(b, { title: `${b.label} points`, lines: [`${b.value} paid member${b.value === 1 ? '' : 's'}`] }));
  const sorted = totals.slice().sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  return `
    <div class="grid-2c" style="margin-top:0">
      <section class="card"><div class="card-h"><span class="eyebrow">Points spread</span><span class="faint" style="font-size:13px">median ${median} pts</span></div>
        ${C.columns({ label: 'Paid members grouped by HOA point total', height: 160, labelEvery: 1, data: dist })}</section>
      <section class="card"><div class="card-h"><span class="eyebrow">Top 10</span></div>
        ${C.bars({ label: 'Ten members with the most HOA points', unit: 'pts', data: rows.slice(0, 10).map(r => ({ label: `${r.rank}. ${r.m.name}`, value: r.points, title: r.m.name, lines: [`${r.points} pts`, `${r.events.length} events`, r.m.year || ''] })) })}</section>
    </div>
    ${climbers.length ? `<p class="climbers"><span class="tag">This week</span>Biggest climbers: ${climbers.map(r => `<b>${esc(r.m.name)}</b> ▲${r.move} to #${r.rank}`).join(' · ')}</p>` : ''}
    <div class="toolbar" style="margin-top:22px"><input class="input" id="dash-search" placeholder="Find a member…" value="${esc(search)}" style="max-width:320px">
      <span class="faint" style="font-size:13px">Points come from verified attendance and logged manual awards. Ties share a rank; arrows compare with a week ago.</span>
      <span class="grow"></span><button class="btn small" id="export-board">Export CSV</button></div>
    <section class="card">
      <div class="card-h"><span class="eyebrow">Leaderboard · ${rows.length} members with points</span></div>
      <div class="table-wrap"><table class="data compact"><thead><tr><th>Rank</th><th class="num">Week</th><th>Member</th><th class="num">Total</th>${cats.map(c => `<th class="num">${esc(c.name)}</th>`).join('')}</tr></thead>
        <tbody>${shown.map(r => `<tr><td class="rank ${r.rank <= 3 ? 'top' : ''}">${r.rank}</td><td class="num">${moveCell(r)}</td><td>${who_(r.m)}<span class="cell-sub">${esc(r.m.year || '')}</span></td>
          <td class="num"><b style="font-weight:400;color:var(--cream)">${r.points}</b></td>${cats.map(c => `<td class="num">${r.byCat[c.id] || '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    </section>`;
}

// Verified leaderboard as CSV (opens in Excel and Google Sheets). Contact columns only for roles that may see them.
function exportBoard() {
  const { rows, cats, hasBefore } = D.board;
  const cell = v => {
    let t = String(v == null ? '' : v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = "'" + t;   // a name like =HYPERLINK(…) must not run as a formula
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const head = ['Rank', 'Name', 'Year'].concat(D.contacts ? ['Email', 'UT EID'] : [], ['Total points', 'Events attended'], cats.map(c => c.name), hasBefore ? ['Rank a week ago', 'Change'] : []);
  const lines = rows.map(r => [r.rank, r.m.name, r.m.year || ''].concat(D.contacts ? [(r.m.emails || [])[0] || '', r.m.eid || ''] : [],
    [r.points, r.events.length], cats.map(c => r.byCat[c.id] || 0), hasBefore ? [r.prevRank, r.move] : []));
  const csv = '\ufeff' + [head].concat(lines).map(l => l.map(cell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `minerva-hoa-leaderboard-${today()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Exported ${rows.length} members.`);
}

// One event's page: Executive (notes, feedback, attendees) and Executive + IR (no-shows, docking).
async function renderEvent() {
  const id = decodeURIComponent(location.hash.slice('#event/'.length));
  document.querySelectorAll('.nav a[data-nav]').forEach(a => { const on = a.dataset.nav === 'events'; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  const ev = D.events.find(e => e.id === id);
  $('#crumb').textContent = 'Event';
  $('#title').innerHTML = ev ? esc(ev.name) : 'Event';
  document.title = 'Minerva · ' + (ev ? ev.name : 'Event');
  if (!eventAccess()) { $('#view').innerHTML = empty('Event pages are for Executive and Internal Relations', '<a class="link" href="dashboard.html#events">← All events</a>'); return; }
  $('#view').innerHTML = '<section class="card empty"><div class="serif">Loading the event…</div></section>';
  const ctx = { D, api, P, me, toast, reload: async () => { stale = true; } };
  try {
    $('#view').innerHTML = await EV.open(ctx, id);
    EV.bind(ctx, () => { $('#view').innerHTML = EV.view(ctx); });
  } catch (e) { $('#view').innerHTML = empty('Couldn’t load this event', esc(e.message)); }
}

// Monthly reports (Executive, Internal Relations, Analytics).
async function renderReports() {
  const month = location.hash.slice('#reports/'.length) || null;
  document.querySelectorAll('.nav a[data-nav]').forEach(a => { const on = a.dataset.nav === 'reports'; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $('#crumb').textContent = 'Report';
  if (!P.can(me, 'viewReports')) { $('#title').innerHTML = '<em>Reports</em>'; $('#view').innerHTML = empty('Reports are for Executive, Internal Relations and Analytics'); return; }
  if (!$('#view .rp-tools')) $('#view').innerHTML = '<section class="card empty"><div class="serif">Loading the report…</div></section>';
  const ctx = { D, api, P, me, toast };
  const paint = () => { $('#title').innerHTML = RP.title(); document.title = 'Minerva · ' + $('#title').textContent; };
  try {
    $('#view').innerHTML = await RP.open(ctx, /^\d{4}-\d{2}(_\d{4}-\d{2})?$/.test(month || '') ? month : null);
    paint();
    RP.bind(ctx, () => { $('#view').innerHTML = RP.view(ctx); paint(); }, m => { if (location.hash === '#reports/' + m) renderReports(); else location.hash = '#reports/' + m; });
  } catch (e) { $('#view').innerHTML = empty('Couldn’t load reports', esc(e.message)); }
}

// A member's portfolio (Executive and Internal Relations).
async function renderMember() {
  const id = decodeURIComponent(location.hash.slice('#member/'.length));
  document.querySelectorAll('.nav a[data-nav]').forEach(a => { const on = a.dataset.nav === 'membership'; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  const m = D.members.find(x => x.id === id);
  $('#crumb').textContent = 'Member';
  $('#title').innerHTML = m ? esc(m.name) : 'Member';
  document.title = 'Minerva · ' + (m ? m.name : 'Member');
  if (!profileAccess()) { $('#view').innerHTML = empty('Member portfolios are for Executive and Internal Relations', '<a class="link" href="dashboard.html#membership">← Membership</a>'); return; }
  if (!m) { $('#view').innerHTML = empty('Member not found', '<a class="link" href="dashboard.html#membership">← Membership</a>'); return; }
  $('#view').innerHTML = '<section class="card empty"><div class="serif">Loading the portfolio…</div></section>';
  const ctx = { D, api, P, me, toast };
  try {
    $('#view').innerHTML = await PF.open(ctx, id);
    // after an edit, reload the chapter data too so totals, ranks and the chart update everywhere
    PF.bind(ctx, () => { ctx.D = D; $('#view').innerHTML = PF.view(ctx); }, async () => { stale = true; });
  } catch (e) { $('#view').innerHTML = empty('Couldn’t load this member', esc(e.message)); }
}

function render() {
  const v = current();
  if (v === 'event') { $('#mode-switch').hidden = true; return renderEvent(); }
  if (v === 'member') { $('#mode-switch').hidden = true; return renderMember(); }
  if (v === 'reports') { $('#mode-switch').hidden = true; return renderReports(); }
  document.querySelectorAll('.nav a[data-nav]').forEach(a => {
    const on = a.dataset.nav === v;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  $('#crumb').textContent = VIEWS[v].crumb;
  $('#title').innerHTML = VIEWS[v].title;
  document.title = 'Minerva · ' + $('#title').textContent;
  const sw = $('#mode-switch');
  sw.hidden = !MODE_TABS.includes(v);
  sw.querySelectorAll('button').forEach(b => { const on = b.dataset.mode === mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  if (v === 'analytics') { $('#view').innerHTML = AN.shell(mode, MODES[mode]); AN.render(Object.assign({ count, mode, modeName: MODES[mode], who: who() }, D)); return; }
  $('#view').innerHTML = { executive, membership, events, hoa }[v]();
}

window.addEventListener('hashchange', async () => {
  search = ''; EV.reset(); PF.reset();
  if (current() !== 'reports') RP.reset();
  if (D && stale) { stale = false; try { await load(); } catch (e) { stale = true; } }
  if (D) render(); window.scrollTo(0, 0);
});
document.addEventListener('input', e => {
  if (e.target.id !== 'dash-search') return;
  search = e.target.value;
  const pos = e.target.selectionStart;
  render();
  const again = $('#dash-search'); if (again) { again.focus(); again.setSelectionRange(pos, pos); }
});
document.addEventListener('change', e => {
  const f = e.target.closest('#dock-global');
  if (f && e.target.name === 'eventId') { dockUi.eventId = e.target.value; dockUi.msg = null; render(); }
});
document.addEventListener('submit', async e => {
  const f = e.target.closest('#dock-global'); if (!f) return;
  e.preventDefault();
  const data = Object.fromEntries(new FormData(f).entries());
  dockUi.eventId = data.eventId;
  if (!data.memberId) { dockUi.msg = { fields: { memberId: 'Choose who to dock.' } }; render(); return; }
  dockUi.busy = true; dockUi.msg = null; render();
  try {
    const res = await api('pointsDock', { memberId: data.memberId, eventId: data.eventId, amount: Number(data.amount), reason: data.reason });
    D.points.push({ memberId: data.memberId, eventId: data.eventId, points: res.points, source: 'deduction' }); stale = true;
    dockUi.msg = { ok: true, text: `Docked ${-res.points} pts from ${esc(res.memberName)} for ${esc(res.eventName)}. <a class="link" href="dashboard.html#event/${esc(data.eventId)}">View or edit on the event page</a>.` };
    toast(`Docked ${-res.points} pts from ${res.memberName}.`);
  } catch (err) { dockUi.msg = err.fields ? { fields: err.fields } : { ok: false, text: err.message }; }
  dockUi.busy = false;
  const y0 = window.scrollY; render(); window.scrollTo(0, y0);
});
document.addEventListener('click', async e => {
  if (e.target.closest('#export-board') && D && D.board) { exportBoard(); return; }
  if (e.target.closest('#dock-toggle')) { dockUi = { open: !dockUi.open, eventId: dockUi.eventId, msg: null, busy: false }; const y0 = window.scrollY; render(); window.scrollTo(0, y0); return; }
  const mb = e.target.closest('#mode-switch [data-mode]');
  if (mb && D) {
    mode = mb.dataset.mode;
    try { localStorage.setItem('minerva.turnout', mode); } catch (err) { /* storage blocked */ }
    const y0 = window.scrollY; render(); window.scrollTo(0, y0); return;
  }
  const y = e.target.closest('[data-year]');
  if (y) { yearFilter = y.dataset.year; render(); return; }
  if (e.target.closest('#sign-in')) { try { await signIn(); } catch (err) { if (err.code !== 'auth/popup-closed-by-user') toast('Sign-in failed: ' + err.message); } return; }
  if (e.target.closest('#sign-out')) await signOut();
});

onUser(async user => {
  me = null; D = null;
  header(user);
  if (!user) {
    $('#view').innerHTML = `<section class="card empty"><div class="serif">Officers sign in with Google</div>
      <div style="margin-top:20px"><button class="btn primary" id="sign-in">Sign in with Google <i>→</i></button></div></section>`;
    return;
  }
  $('#view').innerHTML = '<section class="card empty"><div class="serif">Loading…</div></section>';
  try {
    me = await startSession();
    header(user);
    if (!P.can(me, 'viewDashboards')) { location.replace('member.html'); return; }
    const adminNav = document.querySelector('.nav a[href="console.html"]');
    if (adminNav) adminNav.hidden = !['dataOps', 'manageEvents', 'decideCorrections', 'manageRoles'].some(x => P.can(me, x));
    const reportsNav = document.querySelector('.nav a[data-nav="reports"]');
    if (reportsNav) reportsNav.hidden = !P.can(me, 'viewReports');
    await load();
    render();
  } catch (e) {
    $('#view').innerHTML = empty('Something went wrong', esc(e.message));
  }
});
