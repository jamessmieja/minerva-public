/* Minerva · officer workflows
   Google sources, import history (investigate + retry), review queue,
   correction requests and the member directory. Registers tabs with app.js. */
(function () {
  'use strict';

  const A = window.MinervaAdmin;
  const I = window.MinervaIngest;
  const { store, esc, plural, fmtDate, fmtDateTime, toast, STATUS, RUN_STATUS } = A;
  const $ = sel => document.querySelector(sel);
  const evName = id => (store.eventById(id) || {}).name || '';

  const O = {
    hist: { open: null, fix: null, msg: null },
    q: { filter: 'pending', sel: null, pick: null, search: '', remember: true, msg: null },
    c: { filter: 'pending', msg: {} },
    m: { search: '' },
    src: { check: null, checking: false, url: '', err: '', busy: {}, form: { kind: 'google_form', eventMode: 'fixed' } },
  };

  const SRC_STATUS = {
    never: ['Never synced', 'faint'], syncing: ['Syncing…', 'st-running'], ok: ['Up to date', 'st-succeeded'],
    attention: ['Synced · needs review', 'st-completed_with_issues'], error: ['Error', 'st-failed'],
  };
  const TRIGGER = { upload: 'Upload', sync: 'Google sync', retry: 'Row retry' };
  const fieldErr = (err, f) => (err && err.fields && err.fields[f] ? `<span class="field-err">${esc(err.fields[f])}</span>` : '');
  const changesText = ch => ch ? [ch.firstSync ? 'first sync' : null, `${ch.added} new`, ch.edited.length ? `${ch.edited.length} edited` : null,
    ch.removed ? `${ch.removed} removed in Google` : null, `${ch.unchanged} unchanged`].filter(Boolean).join(' · ') : '';

  /* =================== Google sources =================== */
  A.views.sources = {
    docTitle: 'Google sources',
    title: () => 'Google <em>sources</em>',
    render() {
      const sources = store.listGoogleSources();
      const F = O.src.form, chk = O.src.check;
      return `
        <section class="card">
          <div class="card-h"><span class="eyebrow">Connected · ${sources.length}</span>
            <span class="faint" style="font-size:13px">Minerva reads these read-only through a Google service account. In this sample, Google is simulated in your browser.</span></div>
          <div class="src-list">${sources.map(srcCard).join('') || '<div class="empty"><div class="serif">No sources yet</div>Connect a Google Sheet or Form below.</div>'}</div>
        </section>
        <section class="card">
          <div class="card-h"><span class="eyebrow">Connect a Google Sheet or Form</span></div>
          <div class="grid-2" style="gap:28px">
            <div>
              <div class="field"><label for="g-url">Spreadsheet link</label>
                <div style="display:flex;gap:10px"><input class="input" id="g-url" value="${esc(O.src.url)}" placeholder="https://docs.google.com/spreadsheets/d/…/edit" data-o="g-url">
                  <button class="btn small" data-o="g-check" ${O.src.checking ? 'disabled' : ''}>${O.src.checking ? 'Checking…' : 'Check access'}</button></div>
                ${O.src.err ? `<span class="field-err">${esc(O.src.err)}</span>` : ''}
                <span class="hint">Try the sample: <button class="link" data-o="g-sample">use the GM #4 form’s sheet</button></span>
              </div>
              ${chk ? `
                <div class="note" style="margin-top:18px">✓ Access confirmed: <b style="font-weight:400;color:var(--cream)">${esc(chk.title)}</b> · ${plural(chk.worksheets.length, 'worksheet')}</div>
                <div class="field" style="margin-top:18px"><label for="g-ws">Worksheet</label>
                  <select class="select" id="g-ws" data-o="g-field" data-k="worksheet">${chk.worksheets.map(w => `<option ${F.worksheet === w.name ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>${fieldErr(F.err, 'worksheet')}</div>
                <div class="field"><label>Type</label>
                  <div class="seg">${[['google_form', 'Form responses'], ['google_sheet', 'Plain sheet']].map(([k, l]) => `<button class="${F.kind === k ? 'on' : ''}" data-o="g-kind" data-k="${k}">${l}</button>`).join('')}</div></div>
                <div class="field"><label for="g-label">Name</label><input class="input" id="g-label" data-o="g-field" data-k="label" value="${esc(F.label || '')}" placeholder="e.g. GM #5 Check-in (Google Form)">${fieldErr(F.err, 'label')}</div>
                <div class="field"><label>Event</label>
                  <div class="seg">${[['fixed', 'One event'], ['column', 'From an “Event” column']].map(([k, l]) => `<button class="${F.eventMode === k ? 'on' : ''}" data-o="g-mode" data-k="${k}">${l}</button>`).join('')}</div>
                  ${F.eventMode === 'fixed' ? `<select class="select" data-o="g-field" data-k="eventId" style="margin-top:8px"><option value="">Choose the event…</option>${store.events().map(e => `<option value="${esc(e.id)}" ${F.eventId === e.id ? 'selected' : ''}>${esc(A.eventLabel(e))}</option>`).join('')}</select>${fieldErr(F.err, 'eventId')}` : '<span class="hint">Each row’s event is read from its own column (event name or code, e.g. “GM4”).</span>'}
                </div>
                ${F.err && F.err.fields && F.err.fields.url ? `<span class="field-err">${esc(F.err.fields.url)}</span>` : ''}
                <div class="actions"><span></span><div class="right"><button class="btn primary" data-o="g-connect">Connect source <i>→</i></button></div></div>` : ''}
            </div>
            <div class="help">
              <h4 class="eyebrow">How to connect</h4>
              <ol>
                <li><b>Google Form:</b> open the form → <i>Responses</i> → <i>Link to Sheets</i>. Paste that spreadsheet’s link here.</li>
                <li>Share the spreadsheet with Minerva’s sync account as <b>Viewer</b> (the address is in the server settings, e.g. <span class="mono">minerva-sync@…iam.gserviceaccount.com</span>).</li>
                <li>Pick the worksheet (Forms use “Form Responses 1”) and the event it’s for.</li>
                <li>Press <b>Sync now</b>. Each sync only imports rows that are new or changed since the last successful one.</li>
              </ol>
              <h4 class="eyebrow" style="margin-top:18px">Edits and deletions in Google</h4>
              <p>An edited response is re-checked like a new row; if that person is already credited, nothing changes. A deleted response never removes attendance or points. Both are listed on the run so an officer can follow up.</p>
            </div>
          </div>
        </section>`;
    },
  };

  function rosterSummary(r) {
    if (!r) return '';
    const x = r.summary;
    return [`${x.create} added`, `${x.update} updated`, `${x.unchanged} unchanged`, x.problem ? `${x.problem} problem${x.problem === 1 ? '' : 's'}` : null, x.missing ? `${x.missing} not on the tab` : null].filter(Boolean).join(' · ');
  }

  function srcCard(s) {
    const [label, cls] = SRC_STATUS[s.status] || SRC_STATUS.never;
    const busy = O.src.busy[s.id] || s.status === 'syncing';
    const lastRun = s.lastRunId ? store.getRun(s.lastRunId) : null;
    const isSample = !!store.state.remoteSheets[s.spreadsheetId];
    return `<div class="src-card">
      <div class="src-top">
        <span class="kind">${s.kind === 'roster' ? 'Member roster' : s.kind === 'google_form' ? 'Google Form' : 'Google Sheet'}</span>
        <b>${esc(s.label)}</b>
        <span class="status ${cls}"><span class="dot"></span>${busy ? 'Syncing…' : label}</span>
      </div>
      <dl class="kv" style="margin-top:14px">
        <dt>Sheet</dt><dd><span class="mono">${esc(s.spreadsheetId.slice(0, 14))}…</span> · ${esc(s.worksheet)}</dd>
        <dt>${s.kind === 'roster' ? 'Updates' : 'Event'}</dt><dd>${s.kind === 'roster' ? 'Paid-member directory' : s.eventMode === 'column' ? 'From the event column' : esc(evName(s.eventId))}</dd>
        <dt>Last success</dt><dd>${s.lastSuccessAt ? esc(fmtDateTime(s.lastSuccessAt)) : 'Never'}</dd>
        <dt>Last attempt</dt><dd>${s.lastAttemptAt ? esc(fmtDateTime(s.lastAttemptAt)) : '—'}${s.cursor ? ` · ${plural(s.cursor.rows, 'row')} seen` : ''}</dd>
        ${s.lastRoster ? `<dt>Last run</dt><dd>${esc(rosterSummary(s.lastRoster))}</dd>` : ''}
        ${lastRun && lastRun.sourceChanges ? `<dt>Last run</dt><dd>${esc(changesText(lastRun.sourceChanges))}${lastRun.counts.attendance ? ` · <span class="s-ready">${lastRun.counts.attendance} credited</span>` : ''}</dd>` : ''}
      </dl>
      ${s.lastError ? `<div class="note err" style="margin-top:12px">${esc(s.lastError)}</div>` : ''}
      <div class="src-actions">
        <button class="btn small primary" data-o="g-sync" data-id="${esc(s.id)}" ${busy ? 'disabled' : ''}>${busy ? 'Syncing…' : 'Sync now'}</button>
        <button class="btn small quiet" data-action="go-tab" data-tab="${s.kind === 'roster' ? 'members' : 'history'}">${s.kind === 'roster' ? 'Members' : 'Runs'}</button>
        ${isSample && s.kind !== 'roster' ? `<button class="link" data-o="g-simulate" data-id="${esc(s.id)}">Sample: new form responses arrive</button>` : ''}
      </div>
    </div>`;
  }

  /* =================== Import history =================== */
  A.views.history = {
    docTitle: 'Import history',
    title: () => 'Import <em>history</em>',
    render() {
      const runs = store.listRuns(), sources = store.listSources();
      return `
        <section class="card">
          <div class="card-h"><span class="eyebrow">Sources</span><span class="faint" style="font-size:13px">Failed or partial runs never move a source’s last successful sync.</span></div>
          <div class="sources">${sources.map(s => `
            <div class="source"><b>${esc(s.label)}</b>
              <span class="status st-${s.lastRun.status}"><span class="dot"></span>${RUN_STATUS[s.lastRun.status]}</span>
              <div class="faint" style="font-size:12.5px;margin-top:6px">Last successful sync: ${s.lastSync ? esc(fmtDateTime(s.lastSync)) : 'never'}</div>
            </div>`).join('') || '<div class="faint">No sources yet.</div>'}</div>
        </section>
        <section class="card">
          <div class="card-h"><span class="eyebrow">Runs · ${runs.length}</span><span class="faint" style="font-size:13px">Open a run to see its failed rows. Fix a value and retry just that row.</span></div>
          ${runs.length ? `<div class="table-wrap"><table class="data compact">
            <thead><tr><th>Started</th><th>Source</th><th>Status</th><th class="num">Rows</th><th class="num">New</th><th class="num">Dupes</th><th class="num">Review</th><th class="num">Unmatched</th><th class="num">Failed</th><th class="num">Attendance</th><th class="num">Points</th></tr></thead>
            <tbody>${runs.map(runRow).join('')}</tbody></table></div>`
            : '<div class="empty"><div class="serif">No imports yet</div>Runs appear here once you confirm an import or sync a source.</div>'}
        </section>
        <div class="actions"><span class="faint" style="font-size:13px">Sample data lives only in this browser.${store.memoryOnly ? ' Storage is blocked, so it resets when you reload.' : ''}</span>
          <div class="right"><button class="btn quiet" data-o="reset">Reset sample data</button></div></div>`;
    },
  };

  function runRow(r) {
    const open = O.hist.open === r.id;
    const openErrors = r.errors.filter(e => !e.resolvedBy).length;
    return `
      <tr class="row ${open ? 'open' : ''}" data-o="run-toggle" data-id="${esc(r.id)}">
        <td><span class="mono">${esc(fmtDateTime(r.startedAt))}</span></td>
        <td>${esc(r.sourceLabel)}<span class="cell-sub"><span class="trig">${TRIGGER[r.trigger || 'upload']}</span> ${esc(evName(r.eventId))} · by ${esc(r.user)}</span></td>
        <td><span class="status st-${r.status}"><span class="dot"></span>${RUN_STATUS[r.status]}</span>${openErrors ? `<span class="cell-sub s-error">${plural(openErrors, 'open error')}</span>` : ''}</td>
        ${['processed', 'created', 'duplicates', 'review', 'unmatched', 'failed', 'attendance', 'points'].map(k => `<td class="num">${r.counts[k]}</td>`).join('')}
      </tr>
      ${open ? `<tr class="detail"><td colspan="11"><div class="detail-grid" style="padding-left:14px">
        <div><h4 class="eyebrow">Run</h4><ul>
          <li><span class="faint">File:</span> ${esc(r.fileName)}${r.sheetName ? ' · ' + esc(r.sheetName) : ''}</li>
          <li><span class="faint">ID:</span> <span class="mono">${esc(r.id)}</span></li>
          ${r.parentRunId ? `<li><span class="faint">Retry of:</span> <span class="mono">${esc(r.parentRunId)}</span></li>` : ''}
          <li><span class="faint">Finished:</span> ${esc(fmtDateTime(r.finishedAt))}</li>
          ${r.sourceChanges ? `<li><span class="faint">Google changes:</span> ${esc(changesText(r.sourceChanges))}${r.sourceChanges.edited.length ? ` (rows ${r.sourceChanges.edited.join(', ')})` : ''}</li>` : ''}
          ${r.note ? `<li class="s-error">${esc(r.note)}</li>` : ''}
        </ul>
        ${r.errors.length ? `<button class="btn small quiet" style="margin-top:14px" data-o="err-report" data-id="${esc(r.id)}">Download error report (.csv)</button>` : ''}</div>
        <div style="grid-column:span 2"><h4 class="eyebrow">Failed rows</h4>
          <ul class="errs">${r.errors.length ? r.errors.map(e => errRow(r, e)).join('') : '<li class="faint">No validation failures</li>'}</ul></div>
      </div></td></tr>` : ''}`;
  }

  function errRow(run, e) {
    const key = run.id + ':' + e.row;
    const fixing = O.hist.fix === key;
    const msg = O.hist.msg && O.hist.msg.key === key ? O.hist.msg : null;
    const state = e.resolvedBy ? `<span class="status st-succeeded"><span class="dot"></span>Retried · ${esc(STATUS[e.outcome] ? STATUS[e.outcome].label : e.outcome)}</span>` : '';
    const fields = I.FIELDS.filter(f => e.original && f.key in e.original);
    return `<li class="err-item">
      <div class="err-head"><span class="lvl error">Row ${e.row}</span><span>${e.name ? esc(e.name) + ' · ' : ''}${esc(e.message)}</span>
        <span class="grow"></span>${state}
        ${!e.resolvedBy && e.original && !fixing ? `<button class="btn small" data-o="fix-open" data-key="${esc(key)}">Fix &amp; retry</button>` : ''}</div>
      ${fixing ? `<div class="fix-form">
        ${fields.map(f => `<label class="field"><span class="eyebrow">${esc(f.label)}</span><input class="input" data-fix="${f.key}" value="${esc(e.original[f.key] || '')}"></label>`).join('')}
        <div class="fix-actions"><button class="btn small quiet" data-o="fix-cancel">Cancel</button><button class="btn small primary" data-o="fix-run" data-run="${esc(run.id)}" data-row="${e.row}">Retry this row</button></div>
      </div>` : ''}
      ${msg ? `<div class="note ${msg.ok ? '' : 'err'}" style="margin-top:10px">${esc(msg.text)}</div>` : ''}
    </li>`;
  }

  /* =================== Review queue =================== */
  A.views.queue = {
    docTitle: 'Review queue',
    title: () => 'Review <em>queue</em>',
    render() {
      const all = store.listReviewQueue();
      const counts = { pending: 0, resolved: 0, dismissed: 0 };
      all.forEach(x => { counts[x.status]++; });
      const list = all.filter(x => x.status === O.q.filter);
      if (!list.some(x => x.id === O.q.sel)) { O.q.sel = list[0] ? list[0].id : null; O.q.pick = null; }
      const sel = list.find(x => x.id === O.q.sel);
      const pill = (k, l) => `<button class="pill ${O.q.filter === k ? 'on' : ''}" data-o="q-filter" data-k="${k}">${l} <b>${counts[k]}</b></button>`;
      return `
        <div class="filters" style="margin-bottom:18px">${pill('pending', 'Waiting')}${pill('resolved', 'Matched')}${pill('dismissed', 'Dismissed')}</div>
        ${list.length ? `<div class="q-grid">
          <div class="q-list">${list.map(x => `
            <button class="q-item ${x.id === O.q.sel ? 'on' : ''}" data-o="q-sel" data-id="${esc(x.id)}">
              <span class="dot ${STATUS[x.kind] ? STATUS[x.kind].cls : 's-review'}"></span>
              <span class="grow"><b>${esc(x.values.name) || '(no name)'}</b><small>${esc(x.reason)}</small><small>${esc(evName(x.eventId))} · row ${x.row}</small></span>
            </button>`).join('')}</div>
          ${sel ? reviewDetail(sel) : ''}
        </div>` : `<section class="card empty"><div class="serif">${O.q.filter === 'pending' ? 'All clear' : 'Nothing here yet'}</div>${O.q.filter === 'pending' ? 'Uncertain matches and non-members from imports land here.' : ''}</section>`}`;
    },
  };

  function evidence(item, m) {
    const v = item.values;
    const nameSim = Math.round(I.nameSimilarity(I.normalizeName(v.name), I.normalizeName(m.name)) * 100);
    const emails = (m.emails || []).concat((m.aliases || []).filter(a => a.type === 'email').map(a => a.value));
    const phones = [I.normalizePhone(m.phone).value].concat((m.aliases || []).filter(a => a.type === 'phone').map(a => I.normalizePhone(a.value).value)).filter(Boolean);
    const row = (label, state, text) => `<li class="ev ${state}"><span class="ev-mark">${state === 'yes' ? '✓' : state === 'no' ? '✕' : '–'}</span><span class="faint">${label}</span> ${esc(text)}</li>`;
    return `<ul class="evidence">
      ${row('Name', nameSim >= 90 ? 'yes' : nameSim >= 75 ? 'maybe' : 'no', `${nameSim}% similar to “${m.name}”`)}
      ${row('Email', !v.email ? 'none' : emails.includes(v.email) ? 'yes' : 'no', !v.email ? 'not given' : emails.includes(v.email) ? 'on file' : `directory has ${emails[0] || 'none'}`)}
      ${row('Phone', !v.phoneE164 ? 'none' : phones.includes(v.phoneE164) ? 'yes' : 'no', !v.phoneE164 ? 'not given' : phones.includes(v.phoneE164) ? 'on file' : phones.length ? 'different number on file' : 'none on file')}
      ${row('Year', !v.year ? 'none' : v.year === m.year ? 'yes' : 'no', !v.year ? 'not given' : `${v.year} vs ${m.year || '—'}`)}
      ${row('Paid', m.paid ? 'yes' : 'no', m.paid ? 'paid member' : 'not marked paid')}
    </ul>`;
  }

  function reviewDetail(x) {
    const decided = x.status !== 'pending';
    const dec = decided && x.decisionId ? store.state.decisions.find(d => d.id === x.decisionId) : null;
    const cands = x.candidates.map(c => store.getMember(c.id)).filter(Boolean);
    const q = O.q.search.trim();
    const results = q.length >= 2 ? store.listMembers(q).filter(m => !cands.some(c => c.id === m.id)).slice(0, 5) : [];
    const pickable = cands.concat(results);
    const picked = pickable.find(m => m.id === O.q.pick) || (O.q.pick && store.getMember(O.q.pick));
    const ids = [x.values.email && 'email ' + x.values.email, x.values.phoneE164 && 'phone ' + x.values.phone].filter(Boolean);
    const credited = picked && store.state.attendance.some(a => a.memberId === picked.id && a.eventId === x.eventId);
    return `<section class="card q-detail">
      <span class="status ${x.kind === 'unmatched' ? 's-unmatched' : 's-review'}"><span class="dot"></span>${esc(x.reason)}</span>
      <h2 class="serif q-name">${esc(x.values.name) || '(no name)'}</h2>
      <p class="faint" style="font-size:13px">${esc(evName(x.eventId))} · ${esc(x.sourceLabel)} row ${x.row} · imported ${esc(fmtDate(x.createdAt))}${x.detail ? ' · ' + esc(x.detail) : ''}</p>

      <div class="q-cols">
        <div><h4 class="eyebrow">As submitted</h4><ul class="plain">${Object.keys(x.original || {}).map(k => `<li><span class="faint">${esc((I.FIELDS.find(f => f.key === k) || {}).label || k)}:</span> ${x.original[k] ? esc(x.original[k]) : '<span class="blank">(blank)</span>'}</li>`).join('')}</ul></div>
        <div><h4 class="eyebrow">Standardized</h4><ul class="plain">
          ${[['Name', x.values.name], ['Email', x.values.email], ['Phone', x.values.phone], ['Class year', x.values.year], ['Signed in', x.checkedInAt && x.checkedInAt.replace('T', ' ')]].filter(r => r[1]).map(([k, v]) => `<li><span class="faint">${k}:</span> ${esc(v)}</li>`).join('')}
        </ul></div>
      </div>

      ${decided ? `<div class="decision">
          <h4 class="eyebrow">Decision</h4>
          <p>${x.status === 'resolved' ? `Matched to <b>${esc(dec ? dec.memberName : '')}</b> · ${dec && dec.credited ? `credited ${plural(dec.points, 'point')}` : 'already credited, nothing added'}` : 'Dismissed, no credit'} · by ${esc(x.resolvedBy)} on ${esc(fmtDateTime(x.resolvedAt))}</p>
          ${dec && dec.aliasesAdded && dec.aliasesAdded.length ? `<p class="faint">Remembered for future imports: ${esc(dec.aliasesAdded.join(', '))}</p>` : ''}
          ${dec && dec.aliasesSkipped && dec.aliasesSkipped.length ? `<p class="faint">Not remembered: ${esc(dec.aliasesSkipped.join('; '))}</p>` : ''}
          ${dec && dec.note ? `<p class="faint">“${esc(dec.note)}”</p>` : ''}
        </div>` : `
        <h4 class="eyebrow" style="margin-top:22px">Who is this?</h4>
        <div class="cands">${pickable.map(m => `
          <label class="cand-opt ${O.q.pick === m.id ? 'on' : ''}">
            <input type="radio" name="q-pick" value="${esc(m.id)}" ${O.q.pick === m.id ? 'checked' : ''} data-o="q-pick">
            <span class="grow"><b>${esc(m.name)}</b><small>${esc([(m.emails || [])[0], m.year, m.eid].filter(Boolean).join(' · '))}</small>
              ${(x.candidates.find(c => c.id === m.id) || {}).reason ? `<small class="s-review">${esc(x.candidates.find(c => c.id === m.id).reason)}</small>` : ''}</span>
          </label>`).join('') || '<p class="faint" style="font-size:13px">No likely members. Search the directory below.</p>'}</div>
        <input class="input" style="margin-top:10px" placeholder="Search the directory by name, email or EID…" value="${esc(O.q.search)}" data-o="q-search" id="q-search">
        ${picked ? `<h4 class="eyebrow" style="margin-top:20px">Evidence for ${esc(picked.name)}</h4>${evidence(x, picked)}
          ${credited ? '<div class="note warn" style="margin-top:10px">Already credited for this event. Confirming records the decision but adds no attendance or points.</div>' : ''}` : ''}
        <label class="check-line"><input type="checkbox" ${O.q.remember ? 'checked' : ''} data-o="q-remember"> Remember ${ids.length ? esc(ids.join(' and ')) : 'this decision'} for future imports</label>
        <textarea class="input area" id="q-note" placeholder="Note for the record (required to leave unresolved)"></textarea>
        ${O.q.msg ? `<div class="note err" style="margin-top:10px">${esc(O.q.msg)}</div>` : ''}
        <div class="actions" style="margin-top:16px">
          <button class="btn quiet" data-o="q-dismiss">Not a member · dismiss</button>
          <div class="right"><button class="btn" data-o="q-leave">Leave unresolved</button>
            <button class="btn primary" data-o="q-confirm" ${picked ? '' : 'disabled'}>Confirm ${picked ? esc(picked.name.split(' ')[0]) : 'match'}</button></div>
        </div>`}
      ${x.notes && x.notes.length ? `<h4 class="eyebrow" style="margin-top:20px">Notes</h4><ul class="plain">${x.notes.map(n => `<li>${esc(n.text)} <span class="faint">· ${esc(n.by)}, ${esc(fmtDateTime(n.at))}</span></li>`).join('')}</ul>` : ''}
    </section>`;
  }

  /* =================== Correction requests =================== */
  A.views.corrections = {
    docTitle: 'Corrections',
    title: () => 'Correction <em>requests</em>',
    render() {
      const all = store.listCorrections();
      const counts = { pending: 0, approved: 0, rejected: 0 };
      all.forEach(c => { counts[c.status]++; });
      const list = all.filter(c => c.status === O.c.filter);
      const pill = (k, l) => `<button class="pill ${O.c.filter === k ? 'on' : ''}" data-o="c-filter" data-k="${k}">${l} <b>${counts[k]}</b></button>`;
      return `
        <div class="filters" style="margin-bottom:18px">${pill('pending', 'Waiting')}${pill('approved', 'Approved')}${pill('rejected', 'Rejected')}</div>
        <p class="faint" style="font-size:13px;margin-bottom:16px">Members ask for credit here. A request alone never awards anything; approving runs it through the same duplicate-safe credit as imports.</p>
        ${list.length ? list.map(corrCard).join('') : `<section class="card empty"><div class="serif">Nothing ${O.c.filter === 'pending' ? 'waiting' : 'here'}</div></section>`}`;
    },
  };

  function corrCard(c) {
    const has = c.eventId && store.state.attendance.some(a => a.memberId === c.memberId && a.eventId === c.eventId);
    const msg = O.c.msg[c.id];
    return `<section class="card corr">
      <div class="corr-head"><b>${esc(c.memberName)}</b><span class="faint">asked ${esc(fmtDateTime(c.createdAt))}</span><span class="grow"></span>
        ${c.status !== 'pending' ? `<span class="status ${c.status === 'approved' ? 'st-succeeded' : 'st-failed'}"><span class="dot"></span>${c.status}</span>` : ''}</div>
      <dl class="kv" style="margin-top:12px">
        <dt>Event</dt><dd>${c.eventId ? esc(evName(c.eventId)) : `Not listed: “${esc(c.eventName)}”`}</dd>
        <dt>Around</dt><dd>${esc(fmtDate(c.approxDate))}</dd>
        <dt>Says</dt><dd>“${esc(c.explanation)}”</dd>
        ${c.status !== 'pending' ? `<dt>Decision</dt><dd>${esc(c.outcome || c.status)} · ${esc(c.decidedBy)}, ${esc(fmtDateTime(c.decidedAt))}${c.note ? ` · “${esc(c.note)}”` : ''}</dd>` : ''}
      </dl>
      ${c.status === 'pending' ? `
        ${has ? '<div class="note warn" style="margin-top:12px">Already credited for this event. Approving adds nothing.</div>' : ''}
        <div class="corr-form">
          <select class="select" id="c-ev-${esc(c.id)}">${c.eventId ? '' : '<option value="">Which event? (required to approve)</option>'}${store.events().map(e => `<option value="${esc(e.id)}" ${e.id === c.eventId ? 'selected' : ''}>${esc(A.eventLabel(e))}</option>`).join('')}</select>
          <input class="input" id="c-note-${esc(c.id)}" placeholder="Note to the member (required to reject)">
          <button class="btn" data-o="c-reject" data-id="${esc(c.id)}">Reject</button>
          <button class="btn primary" data-o="c-approve" data-id="${esc(c.id)}">Approve</button>
        </div>
        ${msg ? `<div class="note err" style="margin-top:10px">${esc(msg)}</div>` : ''}` : ''}
    </section>`;
  }

  /* =================== Member directory =================== */
  A.views.members = {
    docTitle: 'Members',
    title: () => 'Member <em>directory</em>',
    render() {
      return `
        <div class="toolbar">
          <input class="input" id="m-search" placeholder="Search by name, email or EID…" value="${esc(O.m.search)}" data-o="m-search" style="max-width:360px">
          <span class="grow"></span>
          <button class="btn primary" data-o="m-new">Add member</button>
        </div>
        ${rosterPanel()}
        <section class="card" id="m-table">${memberTable()}</section>`;
    },
  };

  function rosterPanel() {
    const src = store.listGoogleSources().find(s => s.kind === 'roster');
    if (!src) return '';
    const r = src.lastRoster;
    const busy = O.src.busy[src.id] || src.status === 'syncing';
    const missing = r ? r.missing.map(x => store.getMember(x.memberId)).filter(m => m && m.rosterStatus === 'missing') : [];
    return `<section class="card">
      <div class="card-h"><span class="eyebrow">Paid-member roster · ${esc(src.worksheet)}</span>
        <button class="btn small primary" data-o="g-sync" data-id="${esc(src.id)}" ${busy ? 'disabled' : ''}>${busy ? 'Syncing…' : 'Sync roster now'}</button></div>
      <p class="faint" style="font-size:13px">Members are matched by UT EID or email, never by name. Nobody is deleted: paid members who disappear from the tab are flagged here.
        Demographic columns (${esc((r && r.sensitive.length ? r.sensitive : ['Gender', 'Heritage/Ethnicity', 'First Gen?', 'In/State?']).join(', '))}) are not imported.</p>
      ${src.lastError ? `<div class="note err" style="margin-top:12px">${esc(src.lastError)}</div>` : ''}
      ${r ? `<p style="margin-top:12px;font-size:14px">Last synced ${esc(fmtDateTime(r.at))}: ${esc(rosterSummary(r))}</p>
        ${r.problems.length ? `<h4 class="eyebrow" style="margin-top:16px">Rows to fix on the tab</h4><ul class="plain">${r.problems.map(p => `<li><span class="lvl error">Row ${p.row}</span>${esc(p.name || '(no name)')} · ${esc(p.message)}</li>`).join('')}</ul>` : ''}
        ${missing.length ? `<h4 class="eyebrow" style="margin-top:16px">Paid, but not on the tab</h4><ul class="errs">${missing.map(m => `<li class="err-item"><div class="err-head"><span>${esc(m.name)}</span><span class="faint">${esc((m.emails || [])[0] || '')}</span><span class="grow"></span>
            <button class="btn small quiet" data-o="m-keep" data-id="${esc(m.id)}">Keep paid</button><button class="btn small" data-o="m-unpaid" data-id="${esc(m.id)}">Mark not paid</button></div></li>`).join('')}</ul>` : ''}`
        : '<p class="faint" style="margin-top:12px;font-size:13.5px">Not synced yet.</p>'}
    </section>`;
  }

  function memberTable() {
    const list = store.listMembers(O.m.search);
    return `<div class="card-h"><span class="eyebrow">${plural(list.length, 'member')}${O.m.search ? ' found' : ' in the paid-member directory'}</span></div>
      ${list.length ? `<div class="table-wrap"><table class="data compact">
        <thead><tr><th>Name</th><th>Email</th><th>Year</th><th>Phone</th><th>EID</th><th>Status</th><th class="num">Events</th><th class="num">Points</th></tr></thead>
        <tbody>${list.slice(0, 200).map(m => {
          const act = store.memberActivity(m.id);
          return `<tr class="row" data-o="m-edit" data-id="${esc(m.id)}">
            <td>${esc(m.name)}${(m.aliases || []).length ? `<span class="cell-sub">+${plural(m.aliases.length, 'verified alias', 'verified aliases')}</span>` : ''}</td>
            <td><span class="mono">${esc((m.emails || [])[0] || '')}</span>${m.emails.length > 1 ? `<span class="cell-sub">+${m.emails.length - 1} more</span>` : ''}</td>
            <td>${esc(m.year || '')}</td>
            <td><span class="mono">${esc(m.phone ? I.normalizePhone(m.phone).display : '—')}</span></td>
            <td><span class="mono">${esc(m.eid || '—')}</span></td>
            <td>${m.paid ? `<span class="s-ready">Paid</span><span class="cell-sub">${esc(m.package || '')}${m.rosterStatus === 'missing' ? ' · <span class="s-warn">not on roster</span>' : ''}</span>` : '<span class="s-error">Unpaid</span>'}</td>
            <td class="num">${act.attendance}</td><td class="num">${act.points}</td>
          </tr>`;
        }).join('')}</tbody></table></div>` : '<div class="empty"><div class="serif">No matches</div>Try part of a name or email.</div>'}`;
  }

  function memberForm(m, err) {
    m = m || { paid: true, package: 'Semester', emails: [] };
    const v = k => esc(m[k] == null ? '' : m[k]);
    return `
      <span class="eyebrow">${m.id ? 'Edit member' : 'Add to the paid-member directory'}</span>
      <h2>${m.id ? esc(m.name) : 'New member'}</h2>
      ${m.updatedBy ? `<p class="faint" style="font-size:12.5px">Last changed by ${esc(m.updatedBy)}${m.updatedAt ? ', ' + esc(fmtDateTime(m.updatedAt)) : ''}</p>` : ''}
      <form class="m-form" id="m-form" data-id="${v('id')}" novalidate>
        <label class="field"><span class="eyebrow">Full name</span><input class="input" name="name" value="${v('name')}">${fieldErr(err, 'name')}</label>
        <label class="field"><span class="eyebrow">Email(s), comma-separated</span><input class="input" name="emails" value="${esc((m.emails || []).join(', '))}">${fieldErr(err, 'emails')}</label>
        <div class="two">
          <label class="field"><span class="eyebrow">Phone</span><input class="input" name="phone" value="${esc(m.phone ? (I.normalizePhone(m.phone).display || m.phone) : '')}">${fieldErr(err, 'phone')}</label>
          <label class="field"><span class="eyebrow">UT EID</span><input class="input" name="eid" value="${v('eid')}">${fieldErr(err, 'eid')}</label>
        </div>
        <div class="two">
          <label class="field"><span class="eyebrow">Class year</span><select class="select" name="year">${['', 'Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate'].map(y => `<option ${m.year === y ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
          <label class="field"><span class="eyebrow">Major</span><input class="input" name="major" value="${v('major')}"></label>
        </div>
        <div class="two">
          <label class="field"><span class="eyebrow">Dues</span><select class="select" name="package">${['Semester', 'Full year'].map(p => `<option ${m.package === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
          <label class="check-line" style="align-self:end"><input type="checkbox" name="paid" ${m.paid ? 'checked' : ''}> Paid member</label>
        </div>
        <label class="field"><span class="eyebrow">Notes</span><input class="input" name="notes" value="${v('notes')}"></label>
        ${(m.aliases || []).length ? `<div class="field"><span class="eyebrow">Verified by officers during review</span><ul class="plain">${m.aliases.map(a => `<li><span class="mono">${esc(a.type === 'phone' ? I.normalizePhone(a.value).display : a.value)}</span> <span class="faint">· ${esc(a.addedBy)}, ${esc(fmtDate(a.at))}</span></li>`).join('')}</ul></div>` : ''}
        ${err && !err.fields ? `<div class="note err">${esc(err.message)}</div>` : ''}
        <div class="actions"><button type="button" class="btn quiet" data-action="close-modal">Cancel</button><div class="right"><button class="btn primary" type="submit">${m.id ? 'Save changes' : 'Add member'}</button></div></div>
      </form>`;
  }

  /* =================== events =================== */
  const guard = fn => { try { return fn(); } catch (e) { if (e.code === 'forbidden') toast(e.message); else throw e; } };

  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-o]');
    if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
    const o = el.dataset.o, id = el.dataset.id;
    switch (o) {
      /* sources */
      case 'g-sample': O.src.url = 'https://docs.google.com/spreadsheets/d/' + window.MinervaSample.GM4_SHEET_ID + '/edit#gid=0'; O.src.err = ''; A.render(); break;
      case 'g-check': {
        O.src.url = ($('#g-url') || {}).value || O.src.url;
        O.src.checking = true; O.src.err = ''; O.src.check = null; A.render();
        try {
          O.src.check = await store.checkGoogleSheet(O.src.url);
          O.src.form = { kind: 'google_form', eventMode: 'fixed', worksheet: O.src.check.worksheets[0].name, label: O.src.check.title, eventId: '' };
        } catch (err) { O.src.err = err.message; }
        O.src.checking = false; A.render(); break;
      }
      case 'g-kind': O.src.form.kind = el.dataset.k; A.render(); break;
      case 'g-mode': O.src.form.eventMode = el.dataset.k; A.render(); break;
      case 'g-connect':
        try {
          const src = store.connectGoogleSource(Object.assign({ url: O.src.url }, O.src.form));
          O.src.check = null; O.src.url = ''; O.src.form = { kind: 'google_form', eventMode: 'fixed' };
          toast(`Connected ${src.label}. Press Sync now to import.`);
        } catch (err) { O.src.form.err = err; }
        A.render(); break;
      case 'g-sync': {
        O.src.busy[id] = true; A.render();
        const run = await store.syncGoogleSource(id);
        delete O.src.busy[id]; A.render();
        if (run.skipped) toast(run.reason);
        else if (run.failed) toast('Roster sync failed: ' + run.note);
        else if (run.summary) toast('Roster synced: ' + rosterSummary(run));
        else if (run.status === 'failed') toast('Sync failed: ' + run.note);
        else toast(`Synced: ${run.sourceChanges ? changesText(run.sourceChanges) : ''} · ${run.counts.attendance} credited`);
        break;
      }
      case 'g-simulate': { const ch = store.simulateFormActivity(id); A.render(); toast(`In Google: ${ch.added} new responses, ${ch.edited} edited, ${ch.removed} deleted. Sync to pick them up.`); break; }

      /* history */
      case 'run-toggle': if (e.target.closest('button,input')) break; O.hist.open = O.hist.open === id ? null : id; O.hist.fix = null; O.hist.msg = null; A.render(); break;
      case 'fix-open': O.hist.fix = el.dataset.key; O.hist.msg = null; A.render(); break;
      case 'fix-cancel': O.hist.fix = null; A.render(); break;
      case 'fix-run': {
        const edits = {};
        document.querySelectorAll('[data-fix]').forEach(inp => { edits[inp.dataset.fix] = inp.value; });
        const key = el.dataset.run + ':' + el.dataset.row;
        el.disabled = true;
        const res = await store.retryFailedRow(el.dataset.run, Number(el.dataset.row), edits);
        if (res.outcome === 'error') O.hist.msg = { key, ok: false, text: 'Still failing: ' + res.message };
        else {
          O.hist.fix = null;
          O.hist.msg = { key, ok: true, text: res.outcome === 'ready' ? `Saved: credited in retry ${res.runId}.` : res.outcome === 'duplicate' ? 'Already credited; nothing added.' : `Saved and sent to the review queue (${STATUS[res.outcome].label.toLowerCase()}).` };
        }
        A.render(); break;
      }
      case 'err-report': { const run = store.getRun(id); A.download(`${run.sourceLabel} – errors – ${run.id}.csv`, [['Row', 'Name', 'Problem', 'Status'].concat(I.FIELDS.map(f => f.label + ' (submitted)'))].concat(store.errorReportRows(id))); break; }
      case 'reset':
        if (window.confirm('Reset the sample database? This clears everything you did here and restores the starting sample data.')) {
          store.reset(); A.resetImport(); O.hist.open = null; A.render(); toast('Sample data reset.');
        }
        break;

      /* review queue */
      case 'q-filter': O.q.filter = el.dataset.k; O.q.sel = null; O.q.pick = null; O.q.msg = null; A.render(); break;
      case 'q-sel': O.q.sel = id; O.q.pick = null; O.q.search = ''; O.q.msg = null; A.render(); break;
      case 'q-confirm':
        guard(() => {
          try {
            const d = store.resolveReview(O.q.sel, O.q.pick, { note: ($('#q-note') || {}).value, remember: O.q.remember });
            toast(`Matched to ${d.memberName}. ${d.credited ? `Credited ${plural(d.points, 'point')}.` : 'Already credited.'}${d.aliasesAdded.length ? ' Remembered for next time.' : ''}`);
            O.q.pick = null; O.q.msg = null; O.q.search = '';
          } catch (err) { O.q.msg = err.message; }
          A.render();
        }); break;
      case 'q-leave':
        try { store.leaveUnresolved(O.q.sel, ($('#q-note') || {}).value); O.q.msg = null; toast('Note saved. It stays in the queue.'); }
        catch (err) { O.q.msg = err.message; }
        A.render(); break;
      case 'q-dismiss':
        if (!window.confirm('Dismiss this submission? No one will be credited for it.')) break;
        try { store.dismissReview(O.q.sel, ($('#q-note') || {}).value); O.q.msg = null; toast('Dismissed.'); } catch (err) { O.q.msg = err.message; }
        A.render(); break;

      /* corrections */
      case 'c-filter': O.c.filter = el.dataset.k; A.render(); break;
      case 'c-approve': case 'c-reject':
        try {
          const r = store.decideCorrection(id, o === 'c-approve' ? 'approve' : 'reject', { eventId: ($('#c-ev-' + id) || {}).value, note: ($('#c-note-' + id) || {}).value });
          delete O.c.msg[id];
          toast(o === 'c-approve' ? `Approved: ${r.outcome}.` : 'Rejected. The member will see your note.');
        } catch (err) { O.c.msg[id] = err.message; }
        A.render(); break;

      /* members */
      case 'm-new': A.openModal(memberForm(null)); break;
      case 'm-keep': case 'm-unpaid': { const m = store.resolveMissingMember(id, o === 'm-keep' ? 'keep' : 'unpaid'); A.render(); toast(o === 'm-keep' ? `${m.name} stays paid.` : `${m.name} marked not paid.`); break; }
      case 'm-edit': A.openModal(memberForm(store.getMember(id))); break;
    }
  });

  document.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.o === 'g-field') { O.src.form[el.dataset.k] = el.value; if (el.tagName === 'SELECT') A.render(); }
    if (el.dataset.o === 'q-pick') { O.q.pick = el.value; A.render(); }
    if (el.dataset.o === 'q-remember') O.q.remember = el.checked;
  });

  document.addEventListener('input', e => {
    const el = e.target;
    if (el.dataset.o === 'g-url') O.src.url = el.value;
    if (el.dataset.o === 'g-field' && el.tagName === 'INPUT') O.src.form[el.dataset.k] = el.value;
    if (el.dataset.o === 'm-search') { O.m.search = el.value; $('#m-table').innerHTML = memberTable(); }
    if (el.dataset.o === 'q-search') {
      O.q.search = el.value;
      const pos = el.selectionStart;
      A.render();
      const again = $('#q-search'); if (again) { again.focus(); again.setSelectionRange(pos, pos); }
    }
  });

  document.addEventListener('submit', e => {
    if (e.target.id !== 'm-form') return;
    e.preventDefault();
    const f = e.target, data = Object.fromEntries(new FormData(f).entries());
    data.paid = f.elements.paid.checked;
    if (f.dataset.id) data.id = f.dataset.id;
    try {
      const m = store.saveMember(data);
      A.closeModal(); A.render();
      toast((f.dataset.id ? 'Saved ' : 'Added ') + m.name + '.');
    } catch (err) {
      const prev = f.dataset.id ? Object.assign({}, store.getMember(f.dataset.id), data, { emails: String(data.emails).split(/[\s,;]+/).filter(Boolean) })
        : Object.assign({}, data, { emails: String(data.emails).split(/[\s,;]+/).filter(Boolean) });
      $('.modal').innerHTML = memberForm(prev, err);
    }
  });

  A.render();
})();
