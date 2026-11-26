// Minerva · live officer console (Firebase)
// Each section appears only for roles allowed to use it (data-admin/js/permissions.js).
// Reads go to Firestore directly (rules allow them per role); every change goes through /api,
// which checks the same permissions again.
import { db, F, api, onUser, signIn, signOut, startSession, esc, fmtDate, toast, initials, P } from './firebase.js';

const $ = s => document.querySelector(s);
let me = null, S = null, busy = {}, roster = null, msg = {}, editing = null;
let award = { id: '', memberId: '', categoryId: '', quantity: 1, reason: '' };   // the manual-award form survives re-renders
const can = perm => !!me && P.can(me, perm);
const CONSOLE_PERMS = ['dataOps', 'manageEvents', 'decideCorrections', 'manageRoles'];
let up = null; // roster upload in progress: { fileName, sheets, sheetIndex, table, kept, dropped, preview }
const I = window.MinervaIngest, RO = window.MinervaRoster;
const MAX_BYTES = 10 * 1024 * 1024;

function header(user) {
  $('#me-name').textContent = user ? user.displayName || user.email : 'Not signed in';
  $('#me-role').textContent = me ? P.describe(me) : '—';
  $('#me-initials').textContent = $('#top-initials').textContent = user ? initials(user.displayName || user.email) : '—';
  $('#sign-out').hidden = !user;
}

// Only asks for what this person's roles may read, so no request is ever refused.
async function load() {
  const count = async (q) => (await F.getCountFromServer(q)).data().count;
  const when = (perm, fn) => (can(perm) ? fn() : Promise.resolve(null));
  const [cats, evs, src, pendingC, members, pendingR, attendance, people, tabs, sheetSrc, hoa, queue, directory, manual, audit] = await Promise.all([
    F.getDocs(F.collection(db, 'categories')),
    F.getDocs(F.collection(db, 'events')),
    when('dataOps', () => F.getDoc(F.doc(db, 'sources', 'roster'))),
    when('decideCorrections', () => F.getDocs(F.query(F.collection(db, 'corrections'), F.where('status', '==', 'pending')))),
    when('viewContacts', () => count(F.collection(db, 'members'))),
    when('dataOps', () => count(F.query(F.collection(db, 'reviewItems'), F.where('status', '==', 'pending')))),
    when('viewContacts', () => count(F.collection(db, 'attendance'))),
    when('manageRoles', () => api('listRoles')),
    when('dataOps', () => F.getDocs(F.collection(db, 'sheetTabs'))),
    when('dataOps', () => F.getDoc(F.doc(db, 'sources', 'sheets'))),
    when('dataOps', () => F.getDoc(F.doc(db, 'sources', 'hoaCheck'))),
    when('dataOps', () => F.getDocs(F.query(F.collection(db, 'reviewItems'), F.where('status', '==', 'pending'), F.limit(300)))),
    when('dataOps', () => F.getDocs(F.collection(db, 'members'))),
    when('dataOps', () => F.getDocs(F.query(F.collection(db, 'points'), F.where('source', '==', 'manual')))),
    when('manageRoles', () => F.getDocs(F.query(F.collection(db, 'audit'), F.orderBy('at', 'desc'), F.limit(60)))),
  ]);
  const names = {};
  if (pendingC) await Promise.all([...new Set(pendingC.docs.map(d => d.get('memberId')))].map(async id => {
    const m = await F.getDoc(F.doc(db, 'members', id)); names[id] = m.exists() ? m.get('name') : id;
  }));
  S = {
    categories: cats.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => a.name.localeCompare(b.name)),
    events: evs.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => b.date.localeCompare(a.date)),
    roster: src && src.exists() ? src.data() : null,
    corrections: pendingC ? pendingC.docs.map(d => Object.assign({ id: d.id, memberName: names[d.get('memberId')] }, d.data())) : null,
    counts: { members, pendingR, attendance },
    people: people ? people.people : null,
    tabs: tabs ? tabs.docs.map(d => Object.assign({ gid: d.id }, d.data())).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })) : null,
    sheets: sheetSrc && sheetSrc.exists() ? sheetSrc.data() : null,
    hoa: hoa && hoa.exists() ? hoa.data() : null,
    queue: queue ? queue.docs.map(d => Object.assign({ id: d.id }, d.data())) : null,
    directory: directory ? directory.docs.map(d => ({ id: d.id, name: d.get('name'), year: d.get('year') || '' })).sort((a, b) => a.name.localeCompare(b.name)) : null,
    audit: audit ? audit.docs.map(d => Object.assign({ id: d.id }, d.data())) : null,
    awards: manual ? manual.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)) : null,
  };
  if (!award.id) award.id = crypto.randomUUID();
}

const ago = ts => {
  if (!ts) return 'never';
  const ms = Date.now() - (ts.seconds ? ts.seconds * 1000 : Date.parse(ts));
  const m = Math.round(ms / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const catName = id => (S.categories.find(c => c.id === id) || {}).name || id || '—';
const evName = id => (S.events.find(e => e.id === id) || {}).name || id;

function sheetsPanel() {
  const src = S.sheets || {}, last = src.lastResult || {};
  const readable = t => (t.kind === 'form' || t.kind === 'names' ? 0 : 1);   // tabs you can confirm first, empty ones last
  const fresh = S.tabs.filter(t => t.status === 'new').sort((a, b) => readable(a) - readable(b)), live = S.tabs.filter(t => t.status === 'confirmed'), ignored = S.tabs.filter(t => t.status === 'ignored');
  const catOptions = sel => `<option value="">Points category…</option>${S.categories.map(c => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)} · ${c.points} pts</option>`).join('')}`;
  const kind = t => t.kind === 'form' ? `${t.rows} sign-in${t.rows === 1 ? '' : 's'}` : t.kind === 'names' ? `name list${(t.lists || []).length > 1 ? 's' : ''} · ${(t.lists || []).map(l => (l.heading ? l.heading + ': ' : '') + l.names).join(', ')} names` : t.kind === 'empty' ? 'empty so far' : 'layout not recognised';
  const hoa = S.hoa;
  return `<section class="card">
    <div class="card-h"><span class="eyebrow">HOA spreadsheet · ${live.length} tab${live.length === 1 ? '' : 's'} syncing${fresh.length ? ` · ${fresh.length} new` : ''}</span>
      <button class="btn small primary" data-a="sheets-sync" ${busy.sheets ? 'disabled' : ''}>${busy.sheets ? 'Syncing…' : 'Sync now'}</button></div>
    <p class="faint" style="font-size:13px">Minerva reads every tab of the HOA Audit spreadsheet each hour. A new tab waits here until you confirm its event once; after that its new sign-ins are credited automatically. Name-only lists go to the review queue below.</p>
    <p style="font-size:13.5px;margin-top:10px">Last checked <b style="font-weight:400">${esc(ago(src.lastSuccessAt))}</b>${src.lastTrigger ? ` <span class="faint">(${esc(src.lastTrigger)})</span>` : ''}${last.counts ? ` · last run added ${last.counts.attendance} attendance, ${last.counts.review} to review` : ''}${last.deferred ? ` · ${last.deferred} tab${last.deferred === 1 ? '' : 's'} continue next run` : ''}</p>
    ${src.lastError ? `<div class="note err" style="margin-top:10px">${esc(src.lastError)}</div>` : ''}
    ${hoa && hoa.ok ? `<p style="font-size:13.5px;margin-top:6px">HOA tab cross-check: Minerva matches <b style="font-weight:400">${hoa.matching} of ${hoa.compared}</b> members’ totals${hoa.mismatches && hoa.mismatches.length ? ` <button class="btn small quiet" data-a="toggle-hoa">${S.showHoa ? 'Hide' : 'Show'} differences</button>` : ''}</p>
      ${S.showHoa && hoa.mismatches ? `<div class="table-wrap" style="margin-top:8px"><table class="data compact" style="min-width:0"><thead><tr><th>Member</th><th class="num">HOA tab</th><th class="num">Minerva</th></tr></thead><tbody>${hoa.mismatches.slice(0, 25).map(x => `<tr><td>${esc(x.name)}</td><td class="num">${x.sheet}</td><td class="num">${x.minerva}</td></tr>`).join('')}</tbody></table></div>
        <p class="faint" style="font-size:12.5px;margin-top:6px">Differences shrink as you confirm tabs and clear the review queue. The rest usually means a manual adjustment on the sheet.</p>` : ''}` : ''}
    ${note('sheets')}

    ${fresh.length ? `<h4 class="eyebrow" style="margin-top:20px">New tabs to confirm</h4>${fresh.map(t => `<form class="tab-confirm" data-gid="${esc(t.gid)}" novalidate>
        <div class="tab-title"><b>${esc(t.title)}</b><span class="faint">${esc(kind(t))}</span></div>
        <div class="corr-form" style="margin-top:8px;grid-template-columns:minmax(0,1.4fr) minmax(0,.8fr) minmax(0,1fr) auto auto">
          <div><input class="input" name="name" value="${esc((t.suggestion || {}).name || t.title)}" aria-label="Event name">${fe('tab:' + t.gid, 'name')}</div>
          <div><input class="input" name="date" type="date" value="${esc((t.suggestion || {}).date || '')}" aria-label="Event date">${fe('tab:' + t.gid, 'date')}</div>
          <div><select class="select" name="categoryId" aria-label="Points category">${catOptions((t.suggestion || {}).categoryId)}</select>${fe('tab:' + t.gid, 'categoryId')}</div>
          <button class="btn" type="button" data-a="tab-ignore" data-gid="${esc(t.gid)}">Ignore</button>
          <button class="btn primary" type="submit" ${busy['tab:' + t.gid] || t.kind === 'empty' || t.kind === 'unknown' ? 'disabled' : ''}>${busy['tab:' + t.gid] ? 'Importing…' : 'Confirm'}</button>
        </div>
        ${t.kind === 'form' ? `<div class="corr-form" style="margin-top:8px;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr)">
          <select class="select" name="role" aria-label="What this tab is"><option value="attendance">Attendance (credits points)</option><option value="rsvp" ${/sign ?up|rsvp|register|company visit/i.test(t.title) ? 'selected' : ''}>Sign-up list (records who registered, no points)</option></select>
          <select class="select" name="eventId" aria-label="Link a sign-up list to an event"><option value="">Sign-up list for a new event (name/date above)</option>${S.events.map(e => `<option value="${esc(e.id)}">Sign-up list for: ${esc(e.name)} · ${esc(fmtDate(e.date))}</option>`).join('')}</select>
        </div>` : ''}${(t.lists || []).some(l => l.missing && l.missing.length) ? `<p class="faint" style="font-size:12.5px;margin-top:6px">Marked missing on the sheet (not credited): ${esc((t.lists || []).flatMap(l => l.missing || []).join(', '))}</p>` : ''}${note('tab:' + t.gid)}
      </form>`).join('')}` : ''}

    ${live.length ? `<h4 class="eyebrow" style="margin-top:20px">Syncing</h4><div class="table-wrap"><table class="data compact" style="min-width:0"><thead><tr><th>Tab</th><th>Event</th><th class="num">Rows</th><th>Last import</th></tr></thead>
      <tbody>${live.map(t => `<tr><td>${esc(t.title)}${t.role === 'rsvp' ? '<span class="cell-sub">sign-up list</span>' : ''}</td><td>${esc((t.eventIds || []).map(evName).join(' · '))}<span class="cell-sub">${esc(catName((t.event || {}).categoryId))}</span></td><td class="num">${Number(t.rows) || 0}</td>
        <td>${t.lastError ? `<span class="s-error">${esc(t.lastError)}</span>` : t.lastImport ? `<span class="faint">${esc(ago(t.lastImportAt))} · ${t.role === 'rsvp' ? `${Number(t.lastImport.rsvps) || 0} sign-ups matched, ${Number(t.lastImport.unmatched) || 0} not on the roster` : `+${Number(t.lastImport.attendance) || 0} attended, ${Number(t.lastImport.review) || 0} to review`}</span>` : '<span class="faint">waiting</span>'}</td></tr>`).join('')}</tbody></table></div>` : ''}

    ${ignored.length ? `<details style="margin-top:16px"><summary class="faint" style="font-size:13px;cursor:pointer">Ignored tabs · ${ignored.length}</summary><ul class="plain" style="margin-top:8px">${ignored.map(t => `<li>${esc(t.title)} <button class="btn small quiet" data-a="tab-restore" data-gid="${esc(t.gid)}">Restore</button></li>`).join('')}</ul></details>` : ''}
    ${!S.tabs.length ? '<p class="faint" style="font-size:13.5px;margin-top:14px">No tabs read yet. Press Sync now.</p>' : ''}
  </section>`;
}

// Manual awards: points that don't come from a sign-in. Every award is logged with who gave it and why.
function pointsPanel() {
  const cat = S.categories.find(c => c.id === award.categoryId);
  const pts = cat ? cat.points * (Number(award.quantity) || 0) : 0;
  const name = id => (S.directory.find(m => m.id === id) || {}).name || 'A member';
  const when = t => (t && t.seconds ? new Date(t.seconds * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
  return `<section class="card">
    <div class="card-h"><span class="eyebrow">Points · manual awards</span></div>
    <p class="faint" style="font-size:13px">For points that don’t come from a sign-in: fundraising shifts, PMP and WOA sign-ups, IM support. Each award is logged with who gave it and why, and shows up in every total and on the leaderboard.</p>
    <form id="award-form" style="margin-top:14px" novalidate>
      <div class="corr-form" style="margin-top:0;grid-template-columns:minmax(0,1.3fr) minmax(0,1.1fr) 90px">
        <div><select class="select" name="memberId" aria-label="Member"><option value="">Member…</option>${S.directory.map(m => `<option value="${esc(m.id)}" ${m.id === award.memberId ? 'selected' : ''}>${esc(m.name)}${m.year ? ' · ' + esc(m.year) : ''}</option>`).join('')}</select>${fe('award', 'memberId')}</div>
        <div><select class="select" name="categoryId" aria-label="Category"><option value="">Category…</option>${S.categories.map(c => `<option value="${esc(c.id)}" ${c.id === award.categoryId ? 'selected' : ''}>${esc(c.name)} · ${c.points} pts</option>`).join('')}</select>${fe('award', 'categoryId')}</div>
        <div><input class="input" name="quantity" type="number" min="1" max="20" value="${esc(award.quantity)}" aria-label="How many">${fe('award', 'quantity')}</div>
      </div>
      <div class="corr-form" style="grid-template-columns:minmax(0,1fr) auto">
        <div><input class="input" name="reason" placeholder="What it’s for, e.g. Bake sale, 2 shifts" value="${esc(award.reason)}" maxlength="300">${fe('award', 'reason')}</div>
        <button class="btn primary" type="submit" ${busy.award ? 'disabled' : ''}>${busy.award ? 'Saving…' : `Award${pts ? ` ${pts} pts` : ''}`}</button>
      </div>
    </form>${note('award')}
    ${S.awards.length ? `<h4 class="eyebrow" style="margin-top:20px">Recent awards · ${S.awards.length}</h4>
      <div class="table-wrap"><table class="data compact" style="min-width:0"><thead><tr><th>Date</th><th>Member</th><th>For</th><th class="num">Points</th><th></th></tr></thead>
      <tbody>${S.awards.slice(0, 25).map(a => `<tr><td><span class="mono">${esc(when(a.createdAt))}</span></td><td>${esc(name(a.memberId))}</td>
        <td>${esc((S.categories.find(c => c.id === a.categoryId) || {}).name || a.categoryId)}${a.quantity > 1 ? ` ×${a.quantity}` : ''}<span class="cell-sub">${esc(a.reason || '')}${a.awardedByEmail ? ' · by ' + esc(a.awardedByEmail) : ''}</span></td>
        <td class="num">${a.points}</td><td class="num"><button class="btn small quiet" data-a="award-remove" data-id="${esc(a.id)}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : ''}
  </section>`;
}

// Executive only: who changed what. Every role change, award, removal, roster sync and review decision is logged by the server.
const ACTIONS = { roles_set: 'Roles changed', points_awarded: 'Points awarded', points_award_removed: 'Award removed', roster_synced: 'Roster synced',
  review_confirmed: 'Sign-in credited', review_dismissed: 'Sign-in dismissed', correction_approve: 'Correction approved', correction_reject: 'Correction rejected',
  officer_granted: 'Officer granted', officer_revoked: 'Officer removed', points_docked: 'Points docked', points_dock_edited: 'Deduction edited',
  points_dock_removed: 'Deduction removed', report_generated: 'Report generated', report_auto: 'Report generated (automatic)', report_notes: 'Report notes edited', backup_exported: 'Backup taken', roles_invited: 'Roles saved for first sign-in', roles_invite_removed: 'Invitation removed', roles_invite_used: 'Invited roles applied',
  feedback_uploaded: 'Feedback uploaded', feedback_deleted: 'Feedback deleted' };
function auditPanel() {
  const who = uid => (uid === 'system:hourly-sync' ? 'Hourly sync' : uid === 'system:weekly-backup' ? 'Weekly backup' : uid === 'system:first-sign-in' ? 'First sign-in' : ((S.people || []).find(p => p.uid === uid) || {}).email || 'Former officer');
  const when = t => (t && t.seconds ? new Date(t.seconds * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  return `<section class="card">
    <div class="card-h"><span class="eyebrow">Audit log · last ${S.audit.length}</span></div>
    <p class="faint" style="font-size:13px">Recorded by the server and visible only to Executive. Entries can’t be edited or deleted from the app.</p>
    ${S.audit.length ? `<div class="table-wrap" style="margin-top:12px"><table class="data compact" style="min-width:0"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
      <tbody>${S.audit.map(a => `<tr><td><span class="mono">${esc(when(a.at))}</span></td><td>${esc(who(a.by))}</td><td>${esc(ACTIONS[a.action] || a.action)}</td><td class="faint" style="font-size:13px">${esc(String(a.detail || '').slice(0, 160))}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="faint" style="font-size:13.5px;margin-top:10px">Nothing logged yet.</p>'}
  </section>`;
}

function reviewItem(x) {
  const cands = x.candidates || [];
  return `<div class="req-item">
    <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b style="font-weight:400">${esc((x.values || {}).name || '(no name)')}</b><span class="faint">${esc(evName(x.eventId))}</span>
      <span class="status ${x.kind === 'unmatched' ? 's-unmatched' : 's-review'}"><span class="dot"></span>${esc(x.reason)}</span></div>
    ${x.detail ? `<span class="faint">${esc(x.detail)}</span>` : ''}
    <span class="faint" style="font-size:12.5px">${esc([(x.values || {}).email, (x.values || {}).phone, (x.values || {}).year].filter(Boolean).join(' · '))}</span>
    <div class="corr-form" style="margin-top:8px;grid-template-columns:${cands.length ? 'auto ' : ''}minmax(0,1fr) auto auto">
      ${cands.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${cands.map(c => `<button class="btn small primary" data-a="rv-credit" data-id="${esc(x.id)}" data-member="${esc(c.id)}">Credit ${esc(c.name)}</button>`).join('')}</div>` : ''}
      <select class="select" id="rv-pick-${esc(x.id)}" aria-label="Pick a member"><option value="">Someone else on the roster…</option>${S.directory.map(m => `<option value="${esc(m.id)}">${esc(m.name)}${m.year ? ' · ' + esc(m.year) : ''}</option>`).join('')}</select>
      <button class="btn small" data-a="rv-pick" data-id="${esc(x.id)}">Credit</button>
      <button class="btn small quiet" data-a="rv-dismiss" data-id="${esc(x.id)}">Dismiss</button>
    </div>${note('rv:' + x.id)}
  </div>`;
}

function reviewPanel() {
  const decide = S.queue.filter(x => x.kind !== 'unmatched'), stranger = S.queue.filter(x => x.kind === 'unmatched');
  return `<section class="card">
    <div class="card-h"><span class="eyebrow">Review queue · ${decide.length} to decide${stranger.length ? ` · ${stranger.length} not on the roster` : ''}</span></div>
    <p class="faint" style="font-size:13px">Sign-ins Minerva couldn’t match on its own. Crediting someone also remembers the email or phone they used, so their next sign-in matches automatically. Dismiss guests and test entries.</p>
    ${decide.length ? decide.slice(0, 40).map(reviewItem).join('') : '<p class="faint" style="font-size:13.5px;margin-top:10px">Nothing to decide.</p>'}
    ${decide.length > 40 ? `<p class="faint" style="font-size:13px;margin-top:10px">${decide.length - 40} more after these.</p>` : ''}
    ${stranger.length ? `<details style="margin-top:16px" ${S.openStrangers ? 'open' : ''} data-a="toggle-strangers"><summary class="faint" style="font-size:13px;cursor:pointer">Not on the paid-member roster · ${stranger.length}</summary>
      <p class="faint" style="font-size:12.5px;margin:8px 0">Usually guests or people who haven’t paid dues. If someone paid, add them to the roster tab and sync the roster, or credit them here.</p>
      ${stranger.slice(0, 60).map(reviewItem).join('')}</details>` : ''}
  </section>`;
}

function rolesPanel() {
  const chosen = editing ? editing.roles : [];
  return `<section class="card">
      <div class="card-h"><span class="eyebrow">Roles · ${S.people.length} ${S.people.length === 1 ? 'person' : 'people'}</span></div>
      <p class="faint" style="font-size:13px">A person can hold several roles and gets everything each one allows. No roles means a general member. Enter their Google sign-in email: if they haven’t signed in yet, the roles are saved and take effect the first time they do. Removing a role signs them out everywhere so it takes effect immediately.</p>
      ${S.people.length ? `<div class="table-wrap" style="margin-top:12px"><table class="data compact" style="min-width:0"><thead><tr><th>Person</th><th>Roles</th><th></th></tr></thead>
        <tbody>${S.people.map(x => `<tr><td>${esc(x.name || x.email)}${x.name ? `<span class="cell-sub">${esc(x.email)}</span>` : ''}</td><td>${esc(P.describe(x.roles))}${x.pending ? '<span class="cell-sub">Waiting for their first sign-in</span>' : ''}</td>
          <td class="num"><button class="btn small" data-a="edit-roles" data-email="${esc(x.email)}">Edit</button></td></tr>`).join('')}</tbody></table></div>` : ''}
      <form id="roles-form" style="margin-top:16px" novalidate>
        <div class="corr-form" style="grid-template-columns:minmax(0,1fr);margin-top:0"><input class="input" name="email" type="email" placeholder="officer@utexas.edu" value="${esc(editing ? editing.email : '')}">${fe('roles', 'email')}</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px 18px;margin:12px 0">${P.ROLES.map(r => `<label style="display:inline-flex;gap:7px;align-items:center;font-size:14px"><input type="checkbox" name="roles" value="${r.id}" ${chosen.includes(r.id) ? 'checked' : ''}> ${esc(r.label)}</label>`).join('')}</div>
        <div class="actions"><span class="faint" style="font-size:12.5px">Leave every box empty to make them a general member.</span>
          <div class="right">${editing ? '<button class="btn quiet" type="button" data-a="cancel-roles">Cancel</button>' : ''}<button class="btn primary" type="submit" ${busy.roles ? 'disabled' : ''}>${busy.roles ? 'Saving…' : 'Save roles'}</button></div></div>
      </form>${note('roles')}
    </section>`;
}

const fe = (k, f) => (msg[k] && msg[k].fields && msg[k].fields[f] ? `<span class="field-err">${esc(msg[k].fields[f])}</span>` : '');
const note = k => (msg[k] && !msg[k].fields ? `<div class="note ${msg[k].ok ? '' : 'err'}" style="margin-top:12px">${esc(msg[k].text)}</div>` : '');

function rosterResult(r) {
  if (!r) return '';
  return `<p style="margin-top:12px;font-size:14px">${r.created.length} added · ${r.updated.length} updated · ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'} · ${r.missing.length} paid member${r.missing.length === 1 ? '' : 's'} not on the tab</p>
    ${r.problems.length ? `<h4 class="eyebrow" style="margin-top:14px">Rows to fix on the tab</h4><ul class="plain">${r.problems.map(p => `<li><span class="lvl error">Row ${p.row}</span>${esc(p.name || '(no name)')} · ${esc(p.message)}</li>`).join('')}</ul>` : ''}
    ${r.missing.length ? `<h4 class="eyebrow" style="margin-top:14px">Paid, but not on the tab</h4><ul class="plain">${r.missing.map(m => `<li>${esc(m.name)}</li>`).join('')}</ul>` : ''}`;
}

function uploadPanel() {
  const p = up.preview;
  const list = (items, fmt, max = 25) => `<ul class="plain">${items.slice(0, max).map(fmt).join('')}${items.length > max ? `<li class="faint">…and ${items.length - max} more</li>` : ''}</ul>`;
  return `<div class="decision" style="border-left-color:var(--ice);margin-top:14px">
    <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b>${esc(up.fileName)}</b><span class="faint">${up.table.rows.length} rows · using ${up.kept.length} columns</span>
      ${up.sheets.length > 1 ? `<select class="select" id="roster-sheet" style="max-width:280px;height:34px">${up.sheets.map((sh, i) => `<option value="${i}" ${i === up.sheetIndex ? 'selected' : ''}>${esc(sh.name)}</option>`).join('')}</select>` : ''}</div>
    ${up.dropped.length ? `<p class="faint" style="font-size:12.5px">Not sent to Minerva: ${esc(up.dropped.join(', '))}</p>` : ''}
    ${!p ? '<p class="faint">Checking the file against the directory…</p>' : `
      <p style="font-size:14.5px;margin-top:6px"><b>Preview:</b> ${p.create.length} new · ${p.update.length} updated · ${p.summary.unchanged} unchanged · ${p.problems.length} problem${p.problems.length === 1 ? '' : 's'} · ${p.missing.length} paid member${p.missing.length === 1 ? '' : 's'} not in this file</p>
      ${p.create.length ? `<h4 class="eyebrow" style="margin-top:12px">Will be added</h4>${list(p.create, x => `<li>${esc(x.name)}</li>`)}` : ''}
      ${p.update.length ? `<h4 class="eyebrow" style="margin-top:12px">Will be updated</h4>${list(p.update, x => `<li>${esc(x.name)} <span class="faint">· ${esc(x.fields.join(', '))}</span></li>`)}` : ''}
      ${p.problems.length ? `<h4 class="eyebrow" style="margin-top:12px">Skipped, fix on the tab</h4>${list(p.problems, x => `<li><span class="lvl error">Row ${x.row}</span>${esc(x.name || '(no name)')} · ${esc(x.message)}</li>`, 100)}` : ''}
      ${p.missing.length ? `<h4 class="eyebrow" style="margin-top:12px">Paid but not in this file (flagged, not deleted)</h4>${list(p.missing, x => `<li>${esc(x.name)}</li>`)}` : ''}
      <div class="actions" style="margin-top:14px"><button class="btn quiet" data-a="up-cancel">Cancel</button>
        <div class="right"><button class="btn primary" data-a="up-apply" ${busy.roster || !(p.create.length || p.update.length || p.missing.length) ? 'disabled' : ''}>${busy.roster ? 'Saving…' : `Apply roster (${p.create.length} new, ${p.update.length} updated)`}</button></div></div>`}
  </div>`;
}

async function readRosterFile(file) {
  msg.roster = null;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!['csv', 'tsv', 'xlsx', 'xls'].includes(ext)) { msg.roster = { ok: false, text: 'Upload a .csv or Excel file.' }; return view(); }
  if (file.size > MAX_BYTES) { msg.roster = { ok: false, text: 'That file is over 10 MB.' }; return view(); }
  let sheets;
  try {
    if (ext === 'csv' || ext === 'tsv') sheets = [{ name: file.name, grid: I.parseCSV(await file.text()) }];
    else {
      if (!window.XLSX) throw new Error('The Excel reader didn’t load. Download the tab as CSV instead.');
      const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
      sheets = wb.SheetNames.map(name => ({ name, grid: window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' }) }));
    }
  } catch (e) { msg.roster = { ok: false, text: 'Couldn’t read that file: ' + e.message }; return view(); }
  sheets = sheets.filter(sh => sh.grid.some(r => r.some(c => String(c).trim())));
  if (!sheets.length) { msg.roster = { ok: false, text: 'That file is empty.' }; return view(); }
  // the roster tab by name, otherwise the sheet with the most rows
  let idx = sheets.findIndex(sh => /audit|roster|data alpfa/i.test(sh.name));
  if (idx < 0) idx = sheets.reduce((b, sh, i) => (sh.grid.length > sheets[b].grid.length ? i : b), 0);
  up = { fileName: file.name, sheets, sheetIndex: idx };
  await prepare();
}

// Keep only the columns the roster needs; demographic and other columns never leave this browser.
async function prepare() {
  const grid = up.sheets[up.sheetIndex].grid;
  const full = I.toTable(grid, I.detectHeaderRow(grid));
  const { map, problems } = RO.mapRoster(full.headers);
  if (problems.length) { up.table = { headers: [], rows: [] }; up.kept = []; up.dropped = full.headers; up.preview = null; msg.roster = { ok: false, text: `“${up.sheets[up.sheetIndex].name}” doesn’t look like the roster: ${problems.join(' ')}` }; return view(); }
  const keep = [...new Set(Object.values(map).filter(v => v != null))].sort((a, b) => a - b);
  up.kept = keep.map(i => full.headers[i]);
  up.dropped = full.headers.filter((h, i) => !keep.includes(i));
  up.table = { headers: up.kept, rows: full.rows.map(r => keep.map(i => (r[i] == null ? '' : String(r[i])))), firstDataRow: full.firstDataRow };
  up.preview = null;
  view();
  try { up.preview = await api('rosterUpload', { table: up.table, dryRun: true, fileName: up.fileName }); }
  catch (e) { msg.roster = { ok: false, text: e.message }; up = null; }
  view();
}

function view() {
  const c = S.counts, r = roster || (S.roster && S.roster.lastRoster);
  const waiting = (S.corrections ? S.corrections.length : 0) + (c.pendingR || 0);
  $('#title').innerHTML = 'Officer <em>console</em>';
  $('#view').innerHTML = `
    <div class="stats" style="margin-top:0">
      ${c.members != null ? `<div class="stat"><b>${c.members}</b><span>Members</span></div>` : ''}
      <div class="stat"><b>${S.events.length}</b><span>Events</span></div>
      ${c.attendance != null ? `<div class="stat"><b>${c.attendance}</b><span>Attendance records</span></div>` : ''}
      ${S.corrections || c.pendingR != null ? `<div class="stat"><b>${waiting}</b><span>Waiting for review</span></div>` : ''}
    </div>

    ${S.categories.length || !can('manageEvents') ? '' : `<section class="card"><div class="card-h"><span class="eyebrow">Step 1 · Point categories</span></div>
      <p class="faint" style="font-size:13.5px">Creates the HOA categories from the “HOA Fall 26” tab (GMs 10, Workshops 15, Study Hours 5 …). Safe to run again.</p>
      <div class="actions"><span></span><div class="right"><button class="btn primary" data-a="setup" ${busy.setup ? 'disabled' : ''}>Create categories</button></div></div>${note('setup')}</section>`}

    ${can('dataOps') ? `<section class="card">
      <div class="card-h"><span class="eyebrow">Paid-member roster · DATA ALPFA Audit 26-27</span>
        <button class="btn small primary" data-a="roster" ${busy.roster ? 'disabled' : ''}>${busy.roster ? 'Syncing…' : 'Sync roster now'}</button></div>
      <p class="faint" style="font-size:13px">Reads the roster tab with the server’s Google service account (share the sheet with it as Viewer). Matches by UT EID or email, never by name. Never deletes anyone. Demographic columns are not imported.</p>
      ${S.roster && S.roster.lastSuccessAt ? `<p class="faint" style="font-size:13px;margin-top:8px">Last successful sync: ${esc(new Date(S.roster.lastSuccessAt.seconds * 1000).toLocaleString())}</p>` : ''}
      ${S.roster && S.roster.lastError ? `<div class="note err" style="margin-top:12px">${esc(S.roster.lastError)}</div>` : ''}
      ${up ? uploadPanel() : `<div class="samples" style="margin-top:14px"><span class="eyebrow">Or upload it</span>
        <label class="btn small" for="roster-file">Upload roster file (.csv / .xlsx)</label>
        <input type="file" id="roster-file" accept=".csv,.tsv,.xlsx,.xls" hidden>
        <span class="faint" style="font-size:12.5px">In Google Sheets: File → Download → Microsoft Excel or CSV.</span></div>`}
      ${up ? '' : rosterResult(r)}${note('roster')}
    </section>` : ''}

    ${S.tabs ? sheetsPanel() : ''}
    ${S.queue ? reviewPanel() : ''}
    ${S.awards ? pointsPanel() : ''}

    <section class="card">
      <div class="card-h"><span class="eyebrow">Events · ${S.events.length}</span></div>
      ${can('manageEvents') ? `<form id="ev-form" class="corr-form" style="margin-top:0" novalidate>
        <div><input class="input" name="name" placeholder="Event name, e.g. GM #4 with Deloitte">${fe('event', 'name')}</div>
        <div><input class="input" name="date" type="date">${fe('event', 'date')}</div>
        <div><select class="select" name="categoryId"><option value="">Points category…</option>${S.categories.map(x => `<option value="${esc(x.id)}">${esc(x.name)} · ${x.points} pts</option>`).join('')}</select>${fe('event', 'categoryId')}</div>
        <button class="btn primary" type="submit" ${busy.event ? 'disabled' : ''}>Add event</button>
      </form>${note('event')}` : ''}
      ${S.events.length ? `<div class="table-wrap" style="margin-top:16px"><table class="data compact" style="min-width:0"><thead><tr><th>Event</th><th>Date</th><th>Category</th><th class="num">Points</th></tr></thead>
        <tbody>${S.events.map(e => `<tr><td>${esc(e.name)}</td><td><span class="mono">${esc(fmtDate(e.date))}</span></td><td>${esc((S.categories.find(x => x.id === e.categoryId) || {}).name || e.categoryId)}</td><td class="num">${e.points}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </section>

    ${S.corrections ? `<section class="card">
      <div class="card-h"><span class="eyebrow">Correction requests waiting · ${S.corrections.length}</span></div>
      ${S.corrections.length ? S.corrections.map(x => `<div class="req-item">
        <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap"><b style="font-weight:400">${esc(x.memberName)}</b><span class="faint">${esc(x.eventName)} · around ${esc(fmtDate(x.approxDate))}</span></div>
        <span class="faint">“${esc(x.explanation)}”</span>
        <div class="corr-form" style="margin-top:8px">
          <select class="select" id="c-ev-${esc(x.id)}">${x.eventId ? '' : '<option value="">Which event? (required to approve)</option>'}${S.events.map(e => `<option value="${esc(e.id)}" ${e.id === x.eventId ? 'selected' : ''}>${esc(e.name)} · ${e.points} pts</option>`).join('')}</select>
          <input class="input" id="c-note-${esc(x.id)}" placeholder="Note to the member (required to reject)">
          <button class="btn" data-a="reject" data-id="${esc(x.id)}">Reject</button>
          <button class="btn primary" data-a="approve" data-id="${esc(x.id)}">Approve</button>
        </div>${note('c:' + x.id)}
      </div>`).join('') : '<p class="faint" style="font-size:13.5px">Nothing waiting.</p>'}
    </section>` : ''}

    ${S.people ? rolesPanel() : ''}
    ${S.audit ? auditPanel() : ''}

    <p class="faint" style="font-size:13px;margin-top:18px">You’re signed in as ${esc(P.describe(me))}.</p>`;
}

// reload: false skips re-reading everything afterwards (review decisions update the page in place,
// which keeps a long review session well inside Firestore's free daily reads).
async function run(key, fn, { reload = true } = {}) {
  busy[key] = true; msg[key] = null; view();
  let ok = false;
  try { await fn(); ok = true; } catch (e) { msg[key] = e.fields ? { fields: e.fields } : { ok: false, text: e.message }; }
  busy[key] = false;
  if (reload || !ok) await load();
  view();
}
const decided = itemId => { S.queue = S.queue.filter(x => x.id !== itemId); if (S.counts.pendingR) S.counts.pendingR--; };

document.addEventListener('click', async e => {
  if (e.target.closest('#sign-in')) { try { await signIn(); } catch (err) { if (err.code !== 'auth/popup-closed-by-user') toast('Sign-in failed: ' + err.message); } return; }
  if (e.target.closest('#sign-out')) { await signOut(); return; }
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const id = b.dataset.id;
  if (b.dataset.a === 'setup') run('setup', async () => { const r = await api('setup'); msg.setup = { ok: true, text: `Created ${r.created} categories.` }; });
  if (b.dataset.a === 'roster') run('roster', async () => { roster = await api('rosterSync'); if (roster.skipped) { msg.roster = { ok: true, text: roster.reason }; roster = null; } });
  if (b.dataset.a === 'up-cancel') { up = null; view(); }
  if (b.dataset.a === 'sheets-sync') run('sheets', async () => {
    const r = await api('sheetsSync');
    msg.sheets = r.skipped ? { ok: true, text: r.reason } : { ok: true, text: `Checked the spreadsheet: ${r.counts.attendance} attendance added, ${r.counts.review} to review${r.newTabs.length ? `, ${r.newTabs.length} new tab${r.newTabs.length === 1 ? '' : 's'} to confirm` : ''}${r.errors.length ? `, ${r.errors.length} tab${r.errors.length === 1 ? '' : 's'} with errors` : ''}.` };
  });
  if (b.dataset.a === 'toggle-hoa') { S.showHoa = !S.showHoa; view(); }
  if (b.dataset.a === 'tab-ignore' || b.dataset.a === 'tab-restore') {
    const gid = b.dataset.gid;
    run('tab:' + gid, async () => { await api('sheetTabDecide', { gid, action: b.dataset.a === 'tab-ignore' ? 'ignore' : 'restore' }); });
  }
  if (b.dataset.a === 'rv-credit' || b.dataset.a === 'rv-pick') {
    const memberId = b.dataset.a === 'rv-credit' ? b.dataset.member : $('#rv-pick-' + CSS.escape(id)).value;
    if (!memberId) { msg['rv:' + id] = { ok: false, text: 'Pick the member first.' }; view(); return; }
    run('rv:' + id, async () => { const res = await api('reviewResolve', { itemId: id, memberId }); decided(id); toast(res.credited ? `Credited ${res.points} pts.` : 'They already had credit for this event.'); }, { reload: false });
  }
  if (b.dataset.a === 'award-remove') {
    const a = S.awards.find(x => x.id === id);
    if (!a || !confirm(`Remove ${a.points} points (${a.reason || 'manual award'})? This is logged.`)) return;
    run('award', async () => { await api('pointsRevoke', { id }); toast('Award removed.'); });
  }
  if (b.dataset.a === 'rv-dismiss') run('rv:' + id, async () => { await api('reviewDismiss', { itemId: id }); decided(id); toast('Dismissed. Nothing was credited.'); }, { reload: false });
  if (b.dataset.a === 'edit-roles') { editing = S.people.find(x => x.email === b.dataset.email) || null; msg.roles = null; view(); $('#roles-form').scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  if (b.dataset.a === 'cancel-roles') { editing = null; msg.roles = null; view(); }
  if (b.dataset.a === 'up-apply') {
    const payload = { table: up.table, fileName: up.fileName };
    run('roster', async () => {
      const r = await api('rosterUpload', payload);
      if (r.skipped) { msg.roster = { ok: true, text: r.reason }; return; }
      roster = r; up = null;
      toast(`Roster saved: ${r.created.length} added, ${r.updated.length} updated.`);
    });
  }
  if (b.dataset.a === 'approve' || b.dataset.a === 'reject') run('c:' + id, async () => {
    const r = await api('correctionDecide', { id, decision: b.dataset.a, eventId: $('#c-ev-' + CSS.escape(id)).value || null, note: $('#c-note-' + CSS.escape(id)).value });
    toast(b.dataset.a === 'approve' ? 'Approved: ' + r.outcome : 'Rejected. The member will see your note.');
  });
});

document.addEventListener('toggle', e => { if (e.target.dataset && e.target.dataset.a === 'toggle-strangers' && S) S.openStrangers = e.target.open; }, true);

document.addEventListener('input', e => {
  const f = e.target.closest && e.target.closest('#award-form');
  if (!f || !e.target.name) return;
  award[e.target.name] = e.target.value;
  if (e.target.name === 'quantity' || e.target.tagName === 'SELECT') {
    const cat = S.categories.find(c => c.id === award.categoryId), pts = cat ? cat.points * (Number(award.quantity) || 0) : 0;
    const btn = f.querySelector('button[type=submit]'); if (btn && !busy.award) btn.textContent = `Award${pts ? ` ${pts} pts` : ''}`;
  }
});

document.addEventListener('change', e => {
  if (e.target.id === 'roster-file' && e.target.files[0]) readRosterFile(e.target.files[0]);
  if (e.target.id === 'roster-sheet') { up.sheetIndex = Number(e.target.value); msg.roster = null; prepare(); }
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, data = Object.fromEntries(new FormData(f).entries());
  if (f.id === 'ev-form') run('event', async () => { await api('saveEvent', data); toast('Event added.'); });
  if (f.id === 'award-form') {
    const body = Object.assign({}, award, { awardId: award.id, quantity: Number(award.quantity) });
    run('award', async () => {
      const res = await api('pointsAward', body);
      award = { id: crypto.randomUUID(), memberId: '', categoryId: '', quantity: 1, reason: '' };
      toast(`Awarded ${res.points} pts${res.memberName ? ' to ' + res.memberName : ''}.`);
    });
  }
  if (f.classList.contains('tab-confirm')) {
    const gid = f.dataset.gid;
    run('tab:' + gid, async () => {
      const res = await api('sheetTabDecide', Object.assign({ gid, action: 'confirm' }, data, data.role === 'rsvp' ? {} : { eventId: '' }));
      const c = res.synced && res.synced.imported && res.synced.imported[0];
      toast(res.role === 'rsvp' ? `Sign-up list linked: ${c ? c.rsvps : 0} sign-ups matched. Nobody was credited.` : c ? `Confirmed: ${c.attendance} attendance added, ${c.review + c.unmatched} to review.` : 'Confirmed.');
    });
  }
  if (f.id === 'roles-form') {
    const roles = new FormData(f).getAll('roles');
    run('roles', async () => {
      const res = await api('setRoles', { email: data.email, roles });
      editing = null;
      const mailed = res.emailed ? ' An email was sent to let them know.' : res.emailNote ? ' ' + res.emailNote : '';
      msg.roles = { ok: true, text: (res.pending
        ? (res.roles.length ? `Saved. ${res.email} will be ${P.describe(res.roles)} as soon as they sign in to Minerva with that Google account.` : `Invitation for ${res.email} removed.`)
        : `${res.email} is now ${P.describe(res.roles)}. ${res.revoked ? 'They were signed out so the removal takes effect now.' : 'They’ll see the change after they sign out and back in.'}`) + mailed };
    });
  }
});

onUser(async user => {
  me = null; S = null; roster = null;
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
    if (!CONSOLE_PERMS.some(can)) {
      if (can('viewDashboards')) { location.replace('dashboard.html'); return; }   // Finance, Committee Chairs
      if (me.memberId) { location.replace('member.html'); return; }
      $('#view').innerHTML = `<section class="card empty"><div class="serif">This area is for officers</div>
        Your attendance and points are in the member portal.<div style="margin-top:20px"><a class="btn primary" href="member.html">Open member portal <i>→</i></a></div></section>`;
      return;
    }
    await load(); view();
  } catch (e) {
    $('#view').innerHTML = `<section class="card empty"><div class="serif">Something went wrong</div>${esc(e.message)}${e.status === 404 || /didn’t respond/.test(e.message) ? '<br>The server routes only run on Vercel (or <span class="mono">vercel dev</span>), not the plain local preview.' : ''}</section>`;
  }
});
