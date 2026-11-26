// Minerva · live member portal (Firebase)
// A member sees only their own records: the Firestore rules refuse anything else.
import { db, F, onUser, signIn, signOut, startSession, esc, fmtDate, toast, initials, P } from './firebase.js';
import * as C from './charts.js';

C.installTooltips();

const $ = s => document.querySelector(s);
const HOW = { upload: 'Sign-in sheet', sync: 'Google Form', retry: 'Sign-in sheet', review: 'Verified by an officer', correction: 'Approved request' };
let me = null, data = null, form = { eventId: '', eventName: '', approxDate: '', explanation: '' }, errors = {};

function header(user, s) {
  $('#me-name').textContent = user ? user.displayName || user.email : 'Not signed in';
  $('#me-role').textContent = s ? P.describe(s) : '—';
  $('#me-initials').textContent = $('#top-initials').textContent = user ? initials(user.displayName || user.email) : '—';
  $('#sign-out').hidden = !user;
  $('#officer-link').hidden = !(s && P.can(s, 'viewDashboards'));
}

function signedOutView() {
  $('#title').innerHTML = 'Your <em>attendance</em>';
  $('#view').innerHTML = `<section class="card empty"><div class="serif">Sign in to see your attendance and HOA points</div>
    Use the Google account with the email you gave when you paid ALPFA dues.
    <div style="margin-top:20px"><button class="btn primary" id="sign-in">Sign in with Google <i>→</i></button></div></section>`;
}

function unlinkedView() {
  if (P.isStaff(me)) {
    const admin = ['dataOps', 'manageEvents', 'decideCorrections', 'manageRoles'].some(x => P.can(me, x));
    $('#view').innerHTML = `<section class="card empty"><div class="serif">This is an officer account</div>
      <span class="mono">${esc(me.email)}</span> isn’t a paid member, so it has no attendance of its own. That’s fine: it has ${esc(P.describe(me))} access.
      <div style="margin-top:20px"><a class="btn primary" href="${admin ? 'console.html' : 'dashboard.html#executive'}">Open the ${admin ? 'officer console' : 'dashboard'} <i>→</i></a></div></section>`;
    return;
  }
  $('#view').innerHTML = `<section class="card empty"><div class="serif">We couldn’t find you on the paid-member roster</div>
    You signed in as <span class="mono">${esc(me.email)}</span>. Sign in with the email you used for dues, or ask an officer to link your account.
    <div style="margin-top:20px"><button class="btn" id="switch">Use a different Google account</button></div></section>`;
}

async function load() {
  const q = (col) => F.getDocs(F.query(F.collection(db, col), F.where('memberId', '==', me.memberId)));
  const [member, att, pts, reqs, evs, cats, standing] = await Promise.all([
    F.getDoc(F.doc(db, 'members', me.memberId)), q('attendance'), q('points'), q('corrections'), F.getDocs(F.collection(db, 'events')),
    F.getDocs(F.collection(db, 'categories')), F.getDoc(F.doc(db, 'stats', 'standings')).catch(() => null),
  ]);
  const events = evs.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => a.date.localeCompare(b.date));
  const evById = Object.fromEntries(events.map(e => [e.id, e]));
  const pointsBy = Object.fromEntries(pts.docs.map(d => [d.get('eventId'), d.get('points')]));
  data = {
    member: member.data() || {},
    events,
    attendance: att.docs.map(d => d.data()).map(a => ({ ...a, event: evById[a.eventId] || { name: a.eventId, date: a.eventDate }, points: pointsBy[a.eventId] || 0 }))
      .sort((a, b) => String(b.event.date).localeCompare(String(a.event.date))),
    total: pts.docs.reduce((n, d) => n + (Number(d.get('points')) || 0), 0),
    points: pts.docs.map(d => Object.assign(d.data(), { points: Number(d.get('points')) || 0 })),
    evById,
    requests: reqs.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
    categories: Object.fromEntries(cats.docs.map(d => [d.id, d.data()])),
    standings: standing && standing.exists() ? standing.data() : null,
  };
}

function view() {
  const { member, attendance, total, requests, events } = data;
  const have = new Set(attendance.map(a => a.eventId));
  const asked = new Set(requests.map(r => r.eventId).filter(Boolean));
  const today = new Date().toISOString().slice(0, 10);
  const choices = events.filter(e => !have.has(e.id) && !asked.has(e.id) && e.date <= today);
  const fe = f => (errors[f] ? `<span class="field-err">${esc(errors[f])}</span>` : '');
  $('#title').innerHTML = `${esc(String(member.name || me.name).split(' ')[0])}’s <em>attendance</em>`;

  // where you stand: from anonymous sorted totals, so nobody else's records are read
  const st = data.standings, totals = st && Array.isArray(st.totals) ? st.totals : null;
  const rank = totals && totals.length ? 1 + totals.filter(t => t > total).length : null;
  const median = totals && totals.length ? totals.slice().sort((a, b) => a - b)[Math.floor(totals.length / 2)] : null;
  const topTen = totals && totals.length >= 10 ? totals[Math.max(0, Math.ceil(totals.length * 0.1) - 1)] : null;
  const held = events.filter(e => e.date <= today);
  const byCat = {};   // every point, including manual awards (fundraising shifts, sign-ups…)
  data.points.forEach(p => { const c = p.categoryId || (data.evById[p.eventId] || {}).categoryId || 'other'; byCat[c] = (byCat[c] || 0) + (p.points || 0); });

  // your rank a week ago: your points earned by then, placed among everyone's totals from a week ago
  const cut = Date.now() - 7 * 86400000;
  const earned = p => (p.eventId ? (data.evById[p.eventId] ? Date.parse(data.evById[p.eventId].date + 'T12:00:00') : null) : p.createdAt && p.createdAt.seconds ? p.createdAt.seconds * 1000 : null);
  const mineBefore = data.points.reduce((n, p) => { const t = earned(p); return t != null && t <= cut ? n + (p.points || 0) : n; }, 0);
  const prevRank = st && Array.isArray(st.prevTotals) ? 1 + st.prevTotals.filter(t => t > mineBefore).length : null;
  const myMove = rank && prevRank ? prevRank - rank : 0;
  const mv = m => (m > 0 ? `<span class="mv up">▲ ${m}</span>` : m < 0 ? `<span class="mv down">▼ ${-m}</span>` : '<span class="faint">–</span>');
  const adjust = data.points.filter(p => p.source === 'manual' || p.source === 'deduction').sort((a, b) => ((b.createdAt && b.createdAt.seconds) || 0) - ((a.createdAt && a.createdAt.seconds) || 0));
  const top = st && Array.isArray(st.top) ? st.top.map(t => ({ name: String(t.name || ''), points: Number(t.points) || 0, rank: Number(t.rank) || 0, move: Number(t.move) || 0 })) : [];
  const meName = String(member.name || '');
  const inTop = rank && rank <= 10;
  const catRows = Object.entries(byCat).map(([id, v]) => ({ label: (data.categories[id] || {}).name || id, value: v })).sort((a, b) => b.value - a.value);
  const compare = [{ label: 'You', value: total }].concat(median != null ? [{ label: 'Chapter median', value: median }] : [], topTen != null ? [{ label: 'Top 10% starts at', value: topTen }] : []);

  $('#view').innerHTML = `
    <div class="portal-stats four">
      <div class="stat"><b>${total}</b><span>HOA points</span></div>
      <div class="stat"><b>${attendance.length}</b><span>Events attended<em class="kpi-note">of ${held.length} held so far</em></span></div>
      <div class="stat"><b>${rank ? '#' + rank : '—'}</b><span>Chapter rank${totals ? `<em class="kpi-note">of ${totals.length} paid members${myMove ? ` · ${myMove > 0 ? '▲' : '▼'}${Math.abs(myMove)} this week` : ''}</em>` : ''}</span></div>
      <div class="stat"><b>${requests.filter(r => r.status === 'pending').length}</b><span>Requests waiting</span></div>
    </div>
    ${held.length ? `<section class="card"><div class="card-h"><span class="eyebrow">Your semester</span><span class="faint" style="font-size:13px">${attendance.length} of ${held.length} events</span></div>
      ${C.dots({ label: 'Each event held this semester; filled dots are events you attended', data: held.map(e => ({ on: have.has(e.id), title: e.name,
        lines: [fmtDate(e.date), have.has(e.id) ? `Attended · ${(attendance.find(a => a.eventId === e.id) || {}).points || 0} pts` : 'Not attended'] })) })}
      <p class="faint" style="font-size:12.5px;margin-top:12px">Filled: you attended. Hover a dot for the event.</p></section>` : ''}
    ${top.length ? `<section class="card lb"><div class="card-h"><span class="eyebrow">Leaderboard</span><span class="faint" style="font-size:13px">Top 10 paid members · arrows compare with a week ago</span></div>
      <div class="table-wrap"><table class="data compact" style="min-width:0"><thead><tr><th>Rank</th><th class="num">Week</th><th>Member</th><th class="num">Points</th></tr></thead>
        <tbody>${top.map(t => { const you = inTop && t.name === meName && t.points === total; return `<tr class="${you ? 'you' : ''}"><td class="rank ${t.rank <= 3 ? 'top' : ''}">${t.rank}</td><td class="num">${mv(t.move)}</td><td>${esc(t.name)}${you ? ' <span class="tag">You</span>' : ''}</td><td class="num">${t.points}</td></tr>`; }).join('')}
        ${!inTop && rank ? `<tr class="gap"><td colspan="4"></td></tr><tr class="you"><td class="rank">${rank}</td><td class="num">${mv(myMove)}</td><td>${esc(meName || 'You')} <span class="tag">You</span></td><td class="num">${total}</td></tr>` : ''}</tbody></table></div>
      ${!inTop && rank && top.length ? `<p class="faint" style="font-size:12.5px;margin-top:10px">${top[top.length - 1].points - total + 1} more points would put you in the top 10.</p>` : ''}</section>` : ''}
    <div class="grid-2c">
      <section class="card"><div class="card-h"><span class="eyebrow">Your points by category</span></div>
        ${catRows.length ? C.bars({ label: 'Your HOA points per category', unit: 'pts', data: catRows }) : '<p class="faint" style="font-size:13.5px">Points appear once your first sign-in is verified.</p>'}</section>
      <section class="card"><div class="card-h"><span class="eyebrow">Compared with the chapter</span></div>
        ${totals ? C.bars({ label: 'Your points next to the chapter median and the top 10 percent', unit: 'pts', data: compare })
          + `<p class="faint" style="font-size:12.5px;margin-top:12px">Updated after each sync. Only totals are compared; nobody sees anyone else’s record.</p>`
          : '<p class="faint" style="font-size:13.5px">Chapter comparison appears after the next sync.</p>'}</section>
    </div>
    ${adjust.length ? `<section class="card"><div class="card-h"><span class="eyebrow">Point adjustments</span></div>
      <p class="faint" style="font-size:13px">Points added or taken off by an officer, with their reason. Questions? Reply to your IR director.</p>
      <div class="table-wrap" style="margin-top:10px"><table class="data compact" style="min-width:0"><thead><tr><th>Date</th><th>For</th><th class="num">Points</th></tr></thead>
        <tbody>${adjust.map(p => `<tr><td><span class="mono">${esc(p.createdAt && p.createdAt.seconds ? new Date(p.createdAt.seconds * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '')}</span></td>
          <td>${esc(p.reason || (p.source === 'deduction' ? 'Points docked' : 'Points awarded'))}${p.eventId && data.evById[p.eventId] ? `<span class="cell-sub">${esc(data.evById[p.eventId].name)}</span>` : ''}</td>
          <td class="num"><span class="mv ${p.points < 0 ? 'down' : 'up'}">${p.points > 0 ? '+' : '−'}${Math.abs(p.points)}</span></td></tr>`).join('')}</tbody></table></div></section>` : ''}
    <div class="grid-2" style="margin-top:18px">
      <section class="card">
        <div class="card-h"><span class="eyebrow">Verified attendance</span><span class="faint" style="font-size:13px">${esc(member.year || '')}${member.paid ? ' · paid member' : ''}</span></div>
        ${attendance.length ? `<div class="table-wrap"><table class="data compact" style="min-width:0">
          <thead><tr><th>Event</th><th>Date</th><th>Recorded from</th><th class="num">Points</th></tr></thead>
          <tbody>${attendance.map(a => `<tr><td>${esc(a.event.name)}</td><td><span class="mono">${esc(fmtDate(a.event.date))}</span></td><td class="muted">${esc(HOW[a.source] || 'Sign-in sheet')}</td><td class="num">${a.points}</td></tr>`).join('')}</tbody>
        </table></div>` : '<div class="empty"><div class="serif">No attendance yet</div>Events appear here once your sign-in is verified.</div>'}
      </section>
      <section class="card">
        <div class="card-h"><span class="eyebrow">Missing an event?</span></div>
        <p class="faint" style="font-size:13px;margin-bottom:16px">A request doesn’t add points by itself. An officer checks it first.</p>
        <form id="corr-form" novalidate>
          <div class="field"><label for="c-event">Event</label>
            <select class="select ${form.eventId ? '' : 'unset'}" id="c-event" name="eventId">
              <option value="">Choose the event…</option>
              ${choices.map(e => `<option value="${esc(e.id)}" ${form.eventId === e.id ? 'selected' : ''}>${esc(e.name)} · ${esc(fmtDate(e.date))}</option>`).join('')}
              <option value="other" ${form.eventId === 'other' ? 'selected' : ''}>It’s not listed</option>
            </select>${fe('eventId')}</div>
          ${form.eventId === 'other' ? `<div class="field"><label for="c-name">Event name</label><input class="input" id="c-name" name="eventName" value="${esc(form.eventName)}">${fe('eventName')}</div>` : ''}
          <div class="field"><label for="c-date">Approximate date</label><input class="input" id="c-date" name="approxDate" type="date" max="${today}" value="${esc(form.approxDate)}">${fe('approxDate')}</div>
          <div class="field"><label for="c-why">What happened?</label><textarea class="input area" id="c-why" name="explanation" style="margin-top:0" maxlength="1000">${esc(form.explanation)}</textarea>${fe('explanation')}</div>
          ${errors._ ? `<div class="note err" style="margin-top:12px">${esc(errors._)}</div>` : ''}
          <div class="actions"><span></span><div class="right"><button class="btn primary" type="submit">Send request <i>→</i></button></div></div>
        </form>
      </section>
    </div>
    <section class="card" style="margin-top:18px">
      <div class="card-h"><span class="eyebrow">Your requests · ${requests.length}</span></div>
      ${requests.length ? requests.map(r => `<div class="req-item">
        <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b style="font-weight:400">${esc(r.eventName)}</b><span class="faint">around ${esc(fmtDate(r.approxDate))}</span><span class="grow"></span>
          <span class="status ${r.status === 'approved' ? 'st-succeeded' : r.status === 'rejected' ? 'st-failed' : 'st-running'}"><span class="dot"></span>${r.status === 'pending' ? 'Waiting for an officer' : esc(r.status)}</span></div>
        <span class="faint">“${esc(r.explanation)}”</span>
        ${r.status !== 'pending' ? `<span class="muted">${r.status === 'approved' ? (/already/.test(r.outcome || '') ? 'Approved. You already had credit for this event.' : 'Approved and added to your attendance.') : 'Not approved.'}${r.note ? ` Officer note: “${esc(r.note)}”` : ''}</span>` : ''}
      </div>`).join('') : '<p class="faint" style="font-size:13.5px">No requests yet.</p>'}
    </section>`;
}

async function submit() {
  errors = {};
  const ev = data.events.find(e => e.id === form.eventId);
  const why = form.explanation.trim();
  if (!ev && form.eventId !== 'other') errors.eventId = 'Choose the event.';
  if (form.eventId === 'other' && form.eventName.trim().length < 3) errors.eventName = 'Name the event.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.approxDate)) errors.approxDate = 'Enter the approximate date.';
  if (why.length < 15) errors.explanation = 'Tell officers a bit more (at least 15 characters).';
  if (Object.keys(errors).length) return view();
  const id = ev ? `${me.memberId}__${ev.id}` : `${me.memberId}__other__${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  try {
    await F.setDoc(F.doc(db, 'corrections', id), {
      memberId: me.memberId, eventId: ev ? ev.id : null, eventName: ev ? ev.name : form.eventName.trim(),
      approxDate: form.approxDate, explanation: why, status: 'pending', createdAt: F.serverTimestamp(),
    });
    form = { eventId: '', eventName: '', approxDate: '', explanation: '' };
    toast('Request sent. An officer will review it.');
    await load(); view();
  } catch (e) {
    errors._ = e.code === 'permission-denied' ? 'That request couldn’t be saved. You may already have one for this event, or already have credit.' : 'Couldn’t send the request. Check your connection and try again.';
    view();
  }
}

document.addEventListener('click', async e => {
  if (e.target.closest('#sign-in')) { try { await signIn(); } catch (err) { if (err.code !== 'auth/popup-closed-by-user') toast('Sign-in failed: ' + err.message); } }
  if (e.target.closest('#sign-out') || e.target.closest('#switch')) { await signOut(); if (e.target.closest('#switch')) signIn().catch(() => {}); }
});
document.addEventListener('change', e => { if (e.target.id === 'c-event') { form.eventId = e.target.value; view(); } });
document.addEventListener('input', e => { if (e.target.name && e.target.closest('#corr-form')) form[e.target.name] = e.target.value; });
document.addEventListener('submit', e => { if (e.target.id === 'corr-form') { e.preventDefault(); submit(); } });

onUser(async user => {
  me = null; data = null;
  header(user, null);
  if (!user) return signedOutView();
  $('#view').innerHTML = '<section class="card empty"><div class="serif">Loading your records…</div></section>';
  try {
    me = await startSession();
    header(user, me);
    if (!me.memberId) return unlinkedView();
    await load(); view();
  } catch (e) {
    $('#view').innerHTML = `<section class="card empty"><div class="serif">Something went wrong</div>${esc(e.message)}</section>`;
  }
});
