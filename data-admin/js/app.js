/* Minerva · Data Admin UI
   Rendering and interaction only. Parsing/matching come from MinervaIngest,
   persistence from the store adapter. */
(function () {
  'use strict';

  const I = window.MinervaIngest;
  const store = new window.MinervaStore.SampleStore();
  const MAX_BYTES = 10 * 1024 * 1024;
  const PAGE = 25;
  const MAP_KEY = 'minerva.mappings.v1';

  const STATUS = {
    ready:     { label: 'Ready',            cls: 's-ready' },
    review:    { label: 'Needs review',     cls: 's-review' },
    unmatched: { label: 'Not a member',     cls: 's-unmatched' },
    duplicate: { label: 'Duplicate',        cls: 's-duplicate' },
    error:     { label: 'Error',            cls: 's-error' },
  };
  const RUN_STATUS = {
    succeeded: 'Succeeded', completed_with_issues: 'Needs review', partial: 'Partial', failed: 'Failed', running: 'Running',
  };

  const blankState = () => ({
    step: 'source',
    file: null, sheets: null, sheetIndex: 0, headerRow: 0, table: null, fileError: '',
    eventId: '', sourceLabel: '',
    mapping: null, autoKeys: new Set(), savedMapping: false,
    analysis: null, filter: 'all', page: 0, open: null,
    simulateFailure: false, run: null, retryOf: null,
  });
  let S = blankState();
  const TABS = ['import', 'sources', 'history', 'queue', 'corrections', 'members'];
  let tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'import';
  const views = {}; // other tabs register here (officer.js)

  /* ---------- helpers ---------- */
  const $ = sel => document.querySelector(sel);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const kb = b => (b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB');
  const fmtDate = iso => {
    if (!iso) return '—';
    const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };
  const fmtDateTime = iso => {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  };
  const eventLabel = e => `${e.name} · ${new Date(e.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · ${plural(e.points, 'pt')}`;
  const sourceKey = () => I.normKey(S.sourceLabel || (S.file && S.file.name) || 'upload');
  const owl = '<svg class="owl"><use href="#owl"/></svg>';
  const sheetIcon = '<svg aria-hidden="true"><use href="#sheet"/></svg>';

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  function loadMappings() { try { return JSON.parse(localStorage.getItem(MAP_KEY) || '{}'); } catch (e) { return {}; } }
  function saveMapping() {
    try {
      const all = loadMappings();
      all[I.hash(S.table.headers.map(I.normKey).join('|'))] = S.mapping;
      localStorage.setItem(MAP_KEY, JSON.stringify(all));
    } catch (e) { /* storage blocked: mapping just isn't remembered */ }
  }

  /* ---------- file intake ---------- */
  async function readFile(file) {
    S = Object.assign(blankState(), { eventId: S.eventId });
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const fail = msg => { S.fileError = msg; render(); };
    if (!['csv', 'tsv', 'txt', 'xlsx', 'xls'].includes(ext)) return fail(`“${file.name}” isn’t a CSV or Excel file. Upload .csv, .xlsx or .xls.`);
    if (file.size === 0) return fail(`“${file.name}” is empty.`);
    if (file.size > MAX_BYTES) return fail(`“${file.name}” is ${kb(file.size)}; the limit is 10 MB.`);

    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 8));
    let sheets;
    try {
      if (ext === 'xlsx' || ext === 'xls') {
        const zip = head[0] === 0x50 && head[1] === 0x4B, ole = head[0] === 0xD0 && head[1] === 0xCF;
        if (!zip && !ole) return fail(`“${file.name}” doesn’t look like a real Excel workbook. Try exporting it again.`);
        if (!window.XLSX) return fail('The Excel reader didn’t load (are you offline?). Save the sheet as CSV and upload that instead.');
        const wb = window.XLSX.read(buf, { type: 'array', cellDates: true });
        sheets = wb.SheetNames.map(name => ({ name, grid: window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }) }));
      } else {
        const text = new TextDecoder('utf-8').decode(buf);
        if (text.slice(0, 2000).includes('\u0000')) return fail(`“${file.name}” looks like a binary file, not CSV text.`);
        sheets = [{ name: file.name, grid: I.parseCSV(text) }];
      }
    } catch (e) {
      return fail(`Couldn’t read “${file.name}”. The file may be damaged or password-protected.`);
    }
    sheets = sheets.map(s => Object.assign(s, { rows: s.grid.filter(r => r.some(c => I.toText(c) !== '')).length }));
    if (!sheets.some(s => s.rows > 1)) return fail(`“${file.name}” has no data rows.`);

    S.file = { name: file.name, size: file.size, type: ext === 'xls' || ext === 'xlsx' ? 'Excel' : 'CSV' };
    S.sheets = sheets;
    S.sheetIndex = sheets.reduce((best, s, i) => (s.rows > sheets[best].rows ? i : best), 0); // most data wins
    S.sourceLabel = file.name.replace(/\.[^.]+$/, '');
    selectSheet(S.sheetIndex);
  }

  function selectSheet(i) {
    S.sheetIndex = i;
    const grid = S.sheets[i].grid;
    S.headerRow = I.detectHeaderRow(grid);
    buildTable();
  }

  function buildTable() {
    const grid = S.sheets[S.sheetIndex].grid;
    S.table = I.toTable(grid, S.headerRow);
    S.fileError = S.table.rows.length > I.MAX_ROWS ? `This sheet has ${S.table.rows.length.toLocaleString()} rows; the limit per import is ${I.MAX_ROWS.toLocaleString()}. Split it into smaller files.` : '';
    const saved = loadMappings()[I.hash(S.table.headers.map(I.normKey).join('|'))];
    if (saved) { S.mapping = Object.assign({}, saved); S.autoKeys = new Set(); S.savedMapping = true; }
    else {
      S.mapping = I.autoMap(S.table.headers);
      S.autoKeys = new Set(Object.keys(S.mapping).filter(k => S.mapping[k] != null));
      S.savedMapping = false;
    }
    render();
  }

  function sampleFile(kind) {
    const grid = window.MinervaSample.signInRows(store.state.members);
    if (kind === 'xlsx' && window.XLSX) {
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet([['Form notes'], ['Exported from Google Forms'], ['Owner: Internal Relations']]), 'Read me');
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(grid), 'Form Responses 1');
      const out = window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      return new File([out], 'GM #3 Sign-in (responses).xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    }
    if (kind === 'xlsx') toast('Excel reader unavailable offline; using the CSV sample instead.');
    return new File([window.MinervaSample.toCSV(grid)], 'GM #3 Sign-in (responses).csv', { type: 'text/csv' });
  }

  /* ---------- analysis ---------- */
  function runAnalysis() {
    const ctx = Object.assign(store.getContext(), { defaultEventId: S.eventId, sourceKey: sourceKey() });
    S.analysis = I.analyze(S.table, S.mapping, ctx);
    S.filter = 'all'; S.page = 0; S.open = null;
  }

  /* ---------- render ---------- */
  function renderUser() {
    const user = store.currentUser();
    $('#me-name').textContent = user.name;
    $('#me-role').textContent = user.title || user.role;
    $('#me-initials').textContent = $('#top-initials').textContent = user.initials;
    const sw = $('#me-switch');
    if (sw) sw.innerHTML = store.listSampleUsers().map(u => `<option value="${esc(u.id)}" ${u.id === user.id ? 'selected' : ''}>${esc(u.name)} · ${u.role}</option>`).join('');
  }

  function render() {
    renderUser();
    const view = $('#view');
    if (!store.isOfficer()) {
      // the server and RLS enforce this too; the UI just explains it
      $('#tabs').innerHTML = '';
      $('#title').innerHTML = 'Officers <em>only</em>';
      document.title = 'Minerva · Data admin';
      view.innerHTML = `<section class="card empty"><div class="serif">This area is for officers</div>
        You’re signed in as a member. Your attendance, points and correction requests are in the member portal.
        <div style="margin-top:20px"><a class="btn primary" href="portal.html">Open member portal <i>→</i></a></div></section>`;
      return;
    }
    const pendingQ = store.listReviewQueue('pending').length;
    const pendingC = store.listCorrections('pending').length;
    const count = n => (n ? `<span class="count">${n}</span>` : '');
    $('#tabs').innerHTML = [['import', 'New import'], ['sources', 'Google sources'], ['history', 'Import history'],
      ['queue', 'Review queue' + count(pendingQ)], ['corrections', 'Corrections' + count(pendingC)], ['members', 'Members']]
      .map(([k, l]) => `<button role="tab" aria-selected="${tab === k}" class="${tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('');

    if (views[tab]) {
      const v = views[tab];
      $('#title').innerHTML = v.title();
      document.title = 'Minerva · ' + v.docTitle;
      view.innerHTML = v.render();
      return;
    }
    const ev = store.eventById(S.eventId);
    $('#title').innerHTML = ev ? `Import: <em>${esc(ev.name)}</em>` : 'Import <em>attendance</em>';
    document.title = 'Minerva · Import';
    view.innerHTML = stepper() + ({ source: viewSource, map: viewMap, review: viewReview, done: viewDone }[S.step])();
  }

  function setTab(t) {
    tab = TABS.includes(t) ? t : 'import';
    if (location.hash.slice(1) !== tab) history.replaceState(null, '', '#' + tab);
    render();
    window.scrollTo(0, 0);
  }

  function stepper() {
    const steps = [['source', 'Source'], ['map', 'Columns'], ['review', 'Review'], ['done', 'Done']];
    const at = steps.findIndex(s => s[0] === S.step);
    return `<div class="steps" aria-label="Import progress">${steps.map(([k, l], i) => `
      ${i ? '<span class="step-line"></span>' : ''}
      <span class="step ${i === at ? 'on' : i < at ? 'done' : ''}" ${i === at ? 'aria-current="step"' : ''}><i>${i < at ? '✓' : '0' + (i + 1)}</i><span>${l}</span></span>`).join('')}</div>`;
  }

  /* step 1 */
  function viewSource() {
    const events = store.events();
    const last = S.file ? store.lastSuccessfulSync(sourceKey()) : null;
    let left;
    if (!S.file) {
      left = `
        <label class="drop" id="drop" for="file-input">
          ${owl}
          <span class="serif">Drop a sign-in sheet here</span>
          <span class="eyebrow">CSV · XLSX · XLS — up to 10 MB</span>
          <span class="btn small">Choose file</span>
        </label>
        <input type="file" id="file-input" accept=".csv,.tsv,.txt,.xlsx,.xls" hidden>
        <div class="samples"><span class="eyebrow">No file handy?</span>
          <button class="link" data-action="sample" data-kind="csv">Sample sign-in sheet (.csv)</button>
          <button class="link" data-action="sample" data-kind="xlsx">Sample workbook (.xlsx, 2 sheets)</button>
        </div>
        ${S.fileError ? `<div class="note err" style="margin-top:16px">${esc(S.fileError)}</div>` : ''}`;
    } else {
      const sh = S.sheets[S.sheetIndex];
      left = `
        <div class="file">${sheetIcon}
          <div class="grow"><b>${esc(S.file.name)}</b><span class="eyebrow">${S.file.type} · ${kb(S.file.size)} · ${plural(S.table.rows.length, 'row')}</span></div>
          <button class="btn small quiet" data-action="replace">Replace</button>
        </div>
        ${S.sheets.length > 1 ? `
          <div class="field" style="margin-top:20px"><label>Worksheet</label>
            <div class="sheets">${S.sheets.map((s, i) => `
              <label class="sheet-opt ${i === S.sheetIndex ? 'on' : ''}">
                <input type="radio" name="sheet" value="${i}" ${i === S.sheetIndex ? 'checked' : ''} data-action="sheet">
                <span class="grow">${esc(s.name)}<small>${esc((s.grid[I.detectHeaderRow(s.grid)] || []).filter(c => I.toText(c)).slice(0, 5).join(' · ') || 'Empty')}</small></span>
                <span class="mono faint">${plural(Math.max(0, s.rows - 1), 'row')}</span>
              </label>`).join('')}</div></div>` : ''}
        <div class="field" style="margin-top:20px">
          <label for="header-row">Header row</label>
          <div style="display:flex;align-items:center;gap:12px">
            <input class="input" id="header-row" type="number" min="1" max="${Math.min(sh.grid.length, 50)}" value="${S.headerRow + 1}" style="width:90px" data-action="header-row">
            <span class="hint">Row ${S.headerRow + 1} holds the column names; data starts on row ${S.headerRow + 2}.</span>
          </div>
        </div>
        <div class="field" style="margin-top:18px"><label>Columns found (${S.table.headers.length})</label>
          <div class="cols">${S.table.headers.map(h => `<span class="col-tag">${esc(h)}</span>`).join('')}</div>
        </div>
        ${S.fileError ? `<div class="note err" style="margin-top:16px">${esc(S.fileError)}</div>` : ''}`;
    }
    const canGo = S.file && S.eventId && !S.fileError && S.sourceLabel.trim();
    return `
      <div class="grid-2">
        <section class="card"><div class="card-h"><span class="eyebrow">Source</span></div>${left}</section>
        <section class="card">
          <div class="card-h"><span class="eyebrow">Destination</span></div>
          <div class="field"><label for="import-type">Import type</label>
            <select class="select" id="import-type"><option>Event attendance</option><option disabled>Paid-member roster: use the live officer console</option></select>
          </div>
          <div class="field"><label for="event">Event</label>
            <select class="select ${S.eventId ? '' : 'unset'}" id="event" data-action="event">
              <option value="">Choose the event this sheet is for…</option>
              ${events.map(e => `<option value="${esc(e.id)}" ${e.id === S.eventId ? 'selected' : ''}>${esc(eventLabel(e))}</option>`).join('')}
            </select>
            <span class="hint">Rows without their own event column are credited to this event.</span>
          </div>
          <div class="field"><label for="source-label">Source name</label>
            <input class="input" id="source-label" value="${esc(S.sourceLabel)}" placeholder="e.g. GM #3 Sign-in (responses)" data-action="source-label" ${S.file ? '' : 'disabled'}>
            <span class="hint" id="last-sync">${S.file ? (last ? 'Last successful sync: ' + esc(fmtDateTime(last)) : 'First import from this source') : 'Named after the file once you add one.'}</span>
          </div>
          <div class="note" style="margin-top:22px">Nothing is saved until you confirm on the review step.</div>
        </section>
      </div>
      <div class="actions"><span class="faint" style="font-size:13px">${!S.file ? 'Add a file to continue.' : !S.eventId ? 'Choose an event to continue.' : ''}</span>
        <div class="right"><button class="btn primary" data-action="to-map" ${canGo ? '' : 'disabled'}>Map columns <i>→</i></button></div>
      </div>`;
  }

  /* step 2 */
  function viewMap() {
    const t = S.table;
    const sample = idx => {
      const vals = [];
      for (const r of t.rows) { const v = I.toText(r[idx]); if (v && !vals.includes(v)) vals.push(v); if (vals.length === 3) break; }
      return vals.map(v => (v.length > 28 ? v.slice(0, 27) + '…' : v)).join('  ·  ');
    };
    const used = new Set(Object.values(S.mapping).filter(v => v != null));
    const ignored = t.headers.filter((h, i) => !used.has(i));
    const problems = I.mappingProblems(S.mapping);
    const required = new Set(['name', 'email']);
    const autoCount = [...S.autoKeys].filter(k => S.mapping[k] != null).length;
    return `
      <section class="card">
        <div class="card-h"><span class="eyebrow">Column mapping</span>
          <span class="faint" style="font-size:13px">${S.savedMapping ? 'Using the mapping you saved for this form · ' : autoCount ? `Auto-detected ${autoCount} of ${I.FIELDS.length} fields · ` : ''}<button class="link" data-action="automap">Re-detect</button></span>
        </div>
        ${mapStrip()}
        <table class="map-table" style="margin-top:22px">
          <thead><tr><th class="eyebrow">Field</th><th class="eyebrow">Column in your file</th><th class="eyebrow">Sample values</th></tr></thead>
          <tbody>${I.FIELDS.map(f => {
            const v = S.mapping[f.key];
            return `<tr>
              <td class="fname">${esc(f.label)}${required.has(f.key) ? '<span class="req">Key</span>' : ''}${S.autoKeys.has(f.key) && v != null ? '<span class="auto">Auto</span>' : ''}<small>${esc(f.target)}</small></td>
              <td><select class="select ${v == null ? 'unset' : ''}" data-action="map" data-field="${f.key}" aria-label="Column for ${esc(f.label)}">
                <option value="">— Not in this file —</option>
                ${t.headers.map((h, i) => `<option value="${i}" ${v === i ? 'selected' : ''}>${esc(h)}</option>`).join('')}
              </select></td>
              <td class="samples-cell">${v == null ? '' : esc(sample(v))}</td>
            </tr>`;
          }).join('')}</tbody>
        </table>
        ${ignored.length ? `<div style="margin-top:18px"><span class="eyebrow">Not imported</span><div class="cols">${ignored.map(h => `<span class="col-tag">${esc(h)}</span>`).join('')}</div></div>` : ''}
        ${problems.length ? `<div class="note err" style="margin-top:18px">${problems.map(esc).join('<br>')}</div>` : ''}
      </section>
      <div class="actions">
        <button class="btn quiet" data-action="back" data-to="source">← Back</button>
        <div class="right"><button class="btn primary" data-action="to-review" ${problems.length ? 'disabled' : ''}>Preview import <i>→</i></button></div>
      </div>`;
  }

  function mapStrip() {
    const parts = I.FIELDS.filter(f => S.mapping[f.key] != null)
      .map(f => `<span>“${esc(S.table.headers[S.mapping[f.key]])}”<span class="arr">→</span><b>${esc(f.target)}</b></span>`);
    return `<div class="map-strip">${parts.join('') || '<span class="faint">No columns mapped yet</span>'}</div>`;
  }

  /* step 3 */
  function viewReview() {
    const a = S.analysis, sm = a.summary, ev = store.eventById(S.eventId);
    const rows = S.filter === 'all' ? a.rows
      : S.filter === 'warnings' ? a.rows.filter(r => r.status !== 'error' && r.issues.some(x => x.level !== 'error'))
      : a.rows.filter(r => r.status === S.filter);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    S.page = Math.min(S.page, pages - 1);
    const slice = rows.slice(S.page * PAGE, S.page * PAGE + PAGE);
    const pill = (k, label, n, cls) => `<button class="pill ${S.filter === k ? 'on' : ''}" data-action="filter" data-filter="${k}">${cls ? `<span class="dot ${cls}"></span>` : ''}${label} <b>${n}</b></button>`;
    const writable = sm.ready + sm.review + sm.unmatched;

    return `
      <div class="grid-src">
        <section class="card"><div class="card-h" style="margin-bottom:12px"><span class="eyebrow">Source</span></div>
          <div class="file" style="border:0;padding:0;background:none">${sheetIcon}
            <div class="grow"><b>${esc(S.sourceLabel)}</b><span class="eyebrow">${esc(S.file.type)}${S.sheets.length > 1 ? ' · ' + esc(S.sheets[S.sheetIndex].name) : ''} · ${esc(ev ? ev.name : '')}</span></div>
          </div>
        </section>
        <section class="card"><div class="card-h" style="margin-bottom:12px"><span class="eyebrow">Column mapping</span><button class="link" data-action="back" data-to="map">Edit</button></div>${mapStrip()}</section>
      </div>
      <section class="card">
        <div class="card-h">
          <span class="eyebrow">Preview · ${rows.length ? `${S.page * PAGE + 1}–${S.page * PAGE + slice.length} of ${rows.length}` : '0'} rows${sm.blank ? ` · ${plural(sm.blank, 'blank row')} ignored` : ''}</span>
          <div class="filters">
            ${pill('all', 'All', sm.total)}${pill('ready', 'Ready', sm.ready, 's-ready')}${pill('review', 'Needs review', sm.review, 's-review')}
            ${pill('unmatched', 'Not a member', sm.unmatched, 's-unmatched')}${pill('duplicate', 'Duplicates', sm.duplicate, 's-duplicate')}
            ${pill('error', 'Errors', sm.error, 's-error')}${pill('warnings', 'Warnings', sm.warnings, 's-warn')}
          </div>
        </div>
        ${slice.length ? `<div class="table-wrap"><table class="data">
          <thead><tr><th>Row</th><th>Name</th><th>Email</th><th>Phone</th><th>Signed in</th><th>Check</th></tr></thead>
          <tbody>${slice.map(rowHtml).join('')}</tbody></table></div>` : `<div class="empty"><div class="serif">Nothing here</div>No rows match this filter.</div>`}
        ${pages > 1 ? `<div class="pager"><button class="btn small quiet" data-action="page" data-dir="-1" ${S.page ? '' : 'disabled'}>← Prev</button><span class="eyebrow">Page ${S.page + 1} of ${pages}</span><button class="btn small quiet" data-action="page" data-dir="1" ${S.page < pages - 1 ? '' : 'disabled'}>Next →</button></div>` : ''}
      </section>
      <div class="confirm-bar">
        <div class="tally">
          <span class="s-ready"><b>${sm.ready}</b> ready</span>
          ${sm.review ? `<span class="s-review"><b>${sm.review}</b> need review</span>` : ''}
          ${sm.unmatched ? `<span class="s-unmatched"><b>${sm.unmatched}</b> not a member</span>` : ''}
          ${sm.duplicate ? `<span><b>${sm.duplicate}</b> duplicate${sm.duplicate === 1 ? '' : 's'} skipped</span>` : ''}
          ${sm.error ? `<span class="s-error"><b>${sm.error}</b> error${sm.error === 1 ? '' : 's'}</span>` : ''}
        </div>
        <div class="right">
          <button class="btn quiet" data-action="cancel">Cancel</button>
          <button class="btn primary" data-action="confirm" ${writable ? '' : 'disabled'}>Confirm import</button>
        </div>
      </div>`;
  }

  function rowHtml(r) {
    const v = r.values, st = STATUS[r.status], open = S.open === r.rowNumber;
    const ts = r.issues.find(x => x.field === 'timestamp' && x.level === 'info');
    const warns = r.status === 'error' ? [] : r.issues.filter(x => x.level === 'warning');
    const to = r.match && r.match.memberId && r.status !== 'error'
      ? `<span class="cell-sub to">→ ${esc(r.match.memberName)} · ${esc(r.match.method)}</span>` : '';
    const timeCell = v.checkedIn
      ? `<span class="mono">${esc(v.checkedIn.display)}</span>${v.checkedIn.time ? `<span class="cell-sub">${esc(v.checkedIn.time)}</span>` : ''}${ts ? `<span class="was">was ${esc(r.original.timestamp)}</span>` : ''}`
      : r.original.timestamp ? `<span class="mono s-error">${esc(r.original.timestamp)}</span>` : '<span class="faint">—</span>';
    const label = ts && r.status === 'ready' ? 'Ready · date standardized'
      : r.status === 'ready' || r.status === 'unmatched' ? st.label
      : st.label + ': ' + r.reason.replace(/^Ambiguous: /, 'ambiguous, ').replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase());
    return `
      <tr class="row ${open ? 'open' : ''}" data-action="toggle" data-row="${r.rowNumber}" aria-expanded="${open}">
        <td class="rownum">${r.rowNumber}</td>
        <td>${esc(v.name) || '<span class="blank">(blank)</span>'}${to}</td>
        <td>${v.email ? `<span class="mono">${esc(v.email)}</span>` : r.original.email ? `<span class="mono s-error">${esc(r.original.email)}</span>` : '<span class="blank">(blank)</span>'}</td>
        <td>${v.phoneDisplay ? `<span class="mono">${esc(v.phoneDisplay)}</span>` : '<span class="faint">—</span>'}</td>
        <td>${timeCell}</td>
        <td><span class="check"><span class="dot ${st.cls}"></span><span><span class="check-label">${esc(label)}</span>${r.detail && r.status !== 'ready' ? `<span class="cell-sub">${esc(r.detail)}</span>` : ''}${warns.length ? `<span class="issues-inline">${warns.map(w => esc(w.message)).join(' · ')}</span>` : ''}</span></span></td>
      </tr>
      ${open ? detailHtml(r) : ''}`;
  }

  function detailHtml(r) {
    const v = r.values;
    const orig = I.FIELDS.filter(f => r.original[f.key] !== undefined)
      .map(f => `<li><span class="faint">${esc(f.label)}:</span> ${r.original[f.key] ? esc(r.original[f.key]) : '<span class="blank">(blank)</span>'}</li>`).join('');
    const std = [
      ['Name', v.name], ['Email', v.email], ['Phone', v.phoneDisplay], ['UT EID', v.eid], ['Class year', v.year],
      ['Signed in', v.checkedIn ? v.checkedIn.iso.replace('T', ' ') : ''], ['Event', (store.eventById(v.eventId) || {}).name],
    ].filter(x => x[1]).map(([k, x]) => `<li><span class="faint">${k}:</span> ${esc(x)}</li>`).join('');
    const cands = r.match && r.match.candidates && r.match.candidates.length
      ? `<h4 class="eyebrow" style="margin-top:16px">Possible members</h4><ul>${r.match.candidates.map(c => `<li class="cand"><span>${esc(c.name)}<br><small>${esc(c.reason || '')}</small></span>${c.score != null ? `<span class="mono faint">${Math.round(c.score * 100)}%</span>` : ''}</li>`).join('')}</ul>` : '';
    const notes = r.issues.map(x => `<li><span class="lvl ${x.level}">${x.level}</span>${esc(x.message)}</li>`).join('')
      + (r.status === 'ready' ? `<li><span class="lvl info">match</span>${esc(r.match.reason)} → ${esc(r.match.memberName)}</li>` : '')
      + (r.status === 'duplicate' ? `<li><span class="lvl info">skip</span>${esc(r.reason)} · ${esc(r.detail)}</li>` : '')
      + (r.status === 'review' || r.status === 'unmatched' ? `<li><span class="lvl warning">hold</span>${esc(r.reason)}${r.detail ? ' · ' + esc(r.detail) : ''}</li>` : '');
    return `<tr class="detail"><td colspan="6"><div class="detail-grid">
      <div><h4 class="eyebrow">As submitted</h4><ul>${orig}</ul></div>
      <div><h4 class="eyebrow">Standardized</h4><ul>${std}</ul></div>
      <div><h4 class="eyebrow">Checks</h4><ul>${notes || '<li class="faint">No issues</li>'}</ul>${cands}</div>
    </div></td></tr>`;
  }

  /* step 4 */
  function viewDone() {
    const run = S.run, c = run.counts, ev = store.eventById(run.eventId);
    const head = {
      succeeded: 'Import <em>complete</em>',
      completed_with_issues: 'Imported, with <em>items to review</em>',
      partial: 'Import <em>stopped partway</em>',
      failed: 'Import <em>failed</em>',
    }[run.status];
    const stat = (n, l) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`;
    const syncNote = run.status === 'partial' || run.status === 'failed'
      ? `Last successful sync is unchanged${store.lastSuccessfulSync(run.sourceKey) ? ' (' + esc(fmtDateTime(store.lastSuccessfulSync(run.sourceKey))) + ')' : ''}.`
      : `Last successful sync updated to ${esc(fmtDateTime(run.finishedAt))}.`;
    return `
      <section class="card receipt">
        <span class="status st-${run.status}"><span class="dot"></span>${RUN_STATUS[run.status]}</span>
        <h2>${head}</h2>
        <p class="muted">${esc(run.sourceLabel)} → ${esc(ev ? ev.name : '')}. ${syncNote}</p>
        ${run.note ? `<div class="note err" style="margin-top:16px">${esc(run.note)}. Rows saved before the failure are kept. Retrying the same file skips them as duplicates.</div>` : ''}
        <div class="stats">
          ${stat(c.processed, 'Rows processed')}${stat(c.attendance, 'Attendance created')}${stat(c.points, 'HOA points awarded')}${stat(c.duplicates, 'Duplicates skipped')}
          ${stat(c.review, 'Held for review')}${stat(c.unmatched, 'Not a member')}${stat(c.failed, 'Validation failures')}${stat(c.created, 'New records')}
        </div>
        <dl class="kv">
          <dt>File</dt><dd>${esc(run.fileName)}${run.sheetName ? ' · ' + esc(run.sheetName) : ''}</dd>
          <dt>Started</dt><dd>${esc(fmtDateTime(run.startedAt))} by ${esc(run.user)}</dd>
          <dt>Finished</dt><dd>${esc(fmtDateTime(run.finishedAt))}</dd>
          <dt>Run ID</dt><dd class="mono">${esc(run.id)}</dd>
        </dl>
      </section>
      <div class="actions">
        <button class="btn quiet" data-action="download-issues" ${S.analysis && S.analysis.rows.some(r => r.status !== 'ready') ? '' : 'disabled'}>Download issues (.csv)</button>
        <div class="right">
          ${run.status === 'partial' || run.status === 'failed' ? '<button class="btn" data-action="retry">Retry import</button>' : '<button class="btn" data-action="go-tab" data-tab="history">View history</button>'}
          <button class="btn primary" data-action="new">New import <i>→</i></button>
        </div>
      </div>`;
  }

  /* ---------- confirm modal ---------- */
  function openConfirm() {
    const sm = S.analysis.summary, ev = store.eventById(S.eventId);
    const pts = sm.ready * (ev ? ev.points : 1);
    const line = (l, n, cls) => `<li><span class="${cls || ''}">${l}</span><b>${n}</b></li>`;
    $('#modal-root').innerHTML = `
      <div class="overlay" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="m-title">
          <span class="eyebrow">${esc(S.sourceLabel)} → ${esc(ev ? ev.name : '')}</span>
          <h2 id="m-title">Confirm import</h2>
          <p class="muted" style="font-size:14px">These counts are rechecked against the database as rows are saved, so nothing is credited twice.</p>
          <ul>
            ${line('Attendance records to create', sm.ready, 's-ready')}
            ${line(`HOA points to award (${plural(ev ? ev.points : 1, 'pt')} each)`, pts)}
            ${line('Held for officer review', sm.review, 's-review')}
            ${line('Kept as non-members (not added to directory)', sm.unmatched, 's-unmatched')}
            ${line('Duplicates skipped', sm.duplicate)}
            ${line('Rejected as invalid', sm.error, 's-error')}
          </ul>
          <label class="toggle"><input type="checkbox" id="sim-fail" ${S.simulateFailure ? 'checked' : ''}>
            <span><b style="font-weight:400;color:var(--warn)">Sample data only:</b> simulate a dropped connection halfway through, to see how a partial import is kept and safely retried.</span></label>
          <div id="m-progress"></div>
          <div class="actions" style="margin-top:22px">
            <button class="btn quiet" data-action="close-modal">Cancel</button>
            <div class="right"><button class="btn primary" data-action="commit">Save to database</button></div>
          </div>
        </div>
      </div>`;
    setTimeout(() => { const b = document.querySelector('[data-action="commit"]'); if (b) b.focus(); }, 30);
  }
  const closeModal = () => { $('#modal-root').innerHTML = ''; };

  async function commit() {
    S.simulateFailure = !!($('#sim-fail') || {}).checked;
    document.querySelectorAll('.modal button').forEach(b => { b.disabled = true; });
    const prog = $('#m-progress');
    const ev = store.eventById(S.eventId);
    saveMapping();
    const run = await store.commitImport({
      analysis: S.analysis, sourceKey: sourceKey(), sourceLabel: S.sourceLabel.trim(), fileName: S.file.name, fileType: S.file.type,
      sheetName: S.sheets.length > 1 ? S.sheets[S.sheetIndex].name : '', eventId: S.eventId, simulateFailure: S.simulateFailure,
    }, (b, n) => {
      if (prog) prog.innerHTML = `<div class="progress"><i style="width:${n ? Math.round(b / n * 100) : 100}%"></i></div><span class="eyebrow">${b < n ? `Saving batch ${b + 1} of ${n}` : 'Finishing'} · ${esc(ev ? ev.name : '')}</span>`;
    });
    closeModal();
    S.run = run; S.step = 'done';
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function download(name, grid) {
    const url = URL.createObjectURL(new Blob([window.MinervaSample.toCSV(grid)], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadIssues() {
    const rows = S.analysis.rows.filter(r => r.status !== 'ready');
    download(`${S.sourceLabel || 'import'} – issues.csv`, [['Row', 'Status', 'Reason', 'Detail', 'Name', 'Email', 'Phone', 'Signed in (as submitted)']]
      .concat(rows.map(r => [r.rowNumber, STATUS[r.status].label, r.reason, r.detail, r.values.name, r.values.email || r.original.email || '', r.values.phoneDisplay, r.original.timestamp || ''])));
  }

  /* ---------- events ---------- */
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-action],[data-tab]');
    if (!el) return;
    if (el.matches('.nav a.soon')) { e.preventDefault(); return; }
    if (el.dataset.tab && !el.dataset.action) { setTab(el.dataset.tab); return; }
    const act = el.dataset.action;
    switch (act) {
      case 'sample': readFile(sampleFile(el.dataset.kind)).then(() => { if (!S.eventId) S.eventId = 'evt_gm3'; S.sourceLabel = 'GM #3 Sign-in (responses)'; render(); }); break;
      case 'replace': S = Object.assign(blankState(), { eventId: S.eventId }); render(); break;
      case 'to-map': S.step = 'map'; render(); break;
      case 'automap':
        S.mapping = I.autoMap(S.table.headers);
        S.autoKeys = new Set(Object.keys(S.mapping).filter(k => S.mapping[k] != null)); S.savedMapping = false; render(); break;
      case 'back': S.step = el.dataset.to; render(); break;
      case 'to-review': runAnalysis(); S.step = 'review'; render(); break;
      case 'filter': S.filter = el.dataset.filter; S.page = 0; S.open = null; render(); break;
      case 'page': S.page += Number(el.dataset.dir); S.open = null; render(); break;
      case 'toggle': { const n = Number(el.dataset.row); S.open = S.open === n ? null : n; render(); break; }
      case 'cancel': S = blankState(); render(); toast('Import cancelled. Nothing was saved.'); break;
      case 'confirm': openConfirm(); break;
      case 'close-modal': if (e.target === el && !document.querySelector('.modal button:disabled')) closeModal(); break;
      case 'commit': commit(); break;
      case 'retry': S.simulateFailure = false; runAnalysis(); S.step = 'review'; S.run = null; render(); toast('Re-checked against saved records. Already-saved rows now show as duplicates.'); break;
      case 'new': S = blankState(); render(); break;
      case 'go-tab': setTab(el.dataset.tab); break;
      case 'download-issues': downloadIssues(); break;
    }
  });

  document.addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'file-input' && el.files[0]) { readFile(el.files[0]); return; }
    if (el.id === 'me-switch') { store.signInAs(el.value); S = blankState(); render(); toast('Signed in as ' + store.currentUser().name + ' (sample)'); return; }
    switch (el.dataset.action) {
      case 'sheet': selectSheet(Number(el.value)); break;
      case 'header-row': {
        const n = Math.max(1, Math.min(Number(el.value) || 1, S.sheets[S.sheetIndex].grid.length));
        S.headerRow = n - 1; buildTable(); break;
      }
      case 'event': S.eventId = el.value; render(); break;
      case 'map': {
        const f = el.dataset.field, v = el.value === '' ? null : Number(el.value);
        if (v != null) Object.keys(S.mapping).forEach(k => { if (S.mapping[k] === v) S.mapping[k] = null; }); // one column feeds one field
        S.mapping[f] = v; S.autoKeys.delete(f); S.savedMapping = false; render(); break;
      }
    }
  });

  document.addEventListener('input', e => {
    if (e.target.dataset.action !== 'source-label') return;
    S.sourceLabel = e.target.value;
    const last = store.lastSuccessfulSync(sourceKey());
    const hint = $('#last-sync');
    if (hint) hint.textContent = last ? 'Last successful sync: ' + fmtDateTime(last) : 'First import from this source';
    const go = document.querySelector('[data-action="to-map"]');
    if (go) go.disabled = !(S.file && S.eventId && !S.fileError && S.sourceLabel.trim());
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('#modal-root').innerHTML && !document.querySelector('.modal button:disabled')) closeModal();
  });

  ['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => {
    const d = e.target.closest && e.target.closest('#drop');
    if (!d) return;
    e.preventDefault(); d.classList.add('over');
  }));
  document.addEventListener('dragleave', e => { const d = e.target.closest && e.target.closest('#drop'); if (d) d.classList.remove('over'); });
  document.addEventListener('drop', e => {
    const d = e.target.closest && e.target.closest('#drop');
    if (!d) return;
    e.preventDefault(); d.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) readFile(f);
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
  window.addEventListener('hashchange', () => { if (location.hash.slice(1) !== tab) setTab(location.hash.slice(1)); });

  // shared with officer.js
  window.MinervaAdmin = {
    store, views, render, setTab, toast, esc, plural, fmtDate, fmtDateTime, eventLabel, STATUS, RUN_STATUS,
    resetImport: () => { S = blankState(); },
    openModal: html => { $('#modal-root').innerHTML = `<div class="overlay" data-action="close-modal"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`; },
    closeModal, download,
  };

  render();
})();
