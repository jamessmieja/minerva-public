import test from 'node:test';
import assert from 'node:assert/strict';
import { M, S, newStore, assertNoDuplicateCredit } from './helpers.mjs';

const gm4 = store => store.state.attendance.filter(a => a.eventId === 'evt_gm4').length;

test('first sync imports the form responses and records success', async () => {
  const store = newStore();
  const run = await store.syncGoogleSource('src_gm4');
  assert.ok(['succeeded', 'completed_with_issues'].includes(run.status), run.note);
  assert.equal(run.trigger, 'sync');
  assert.equal(run.sourceChanges.firstSync, true);
  assert.equal(run.counts.processed, 29);
  assert.equal(gm4(store), run.counts.attendance);
  assert.ok(run.counts.attendance >= 28);
  const src = store.listGoogleSources()[0];
  assert.ok(src.lastSuccessAt);
  assert.equal(src.lastError, null);
  assert.equal(src.cursor.rows, 29);
});

test('syncing again with no changes processes nothing', async () => {
  const store = newStore();
  await store.syncGoogleSource('src_gm4');
  const before = gm4(store);
  const again = await store.syncGoogleSource('src_gm4');
  assert.equal(again.counts.processed, 0);
  assert.equal(again.sourceChanges.unchanged, 29);
  assert.equal(gm4(store), before);
});

test('incremental sync: new responses are added, edits and deletions are reported but never double-credit or delete', async () => {
  const store = newStore();
  await store.syncGoogleSource('src_gm4');
  const before = gm4(store);
  const changed = store.simulateFormActivity('src_gm4');
  assert.deepEqual(changed, { added: 4, edited: 1, removed: 1 });
  const run = await store.syncGoogleSource('src_gm4');
  assert.equal(run.sourceChanges.added, 4);
  assert.equal(run.sourceChanges.edited.length, 1);
  assert.equal(run.sourceChanges.removed, 1);
  assert.equal(run.counts.processed, 5);
  assert.equal(run.counts.attendance, 4, 'the edited response belongs to someone already credited');
  assert.equal(gm4(store), before + 4, 'the deleted response keeps its attendance');
  assertNoDuplicateCredit(store);
});

test('concurrent syncs of one source: the second is turned away, and nothing doubles', async () => {
  const store = newStore();
  store.google.latency = 20;
  const [a, b] = await Promise.all([store.syncGoogleSource('src_gm4'), store.syncGoogleSource('src_gm4')]);
  assert.ok(a.skipped || b.skipped);
  assert.ok(!(a.skipped && b.skipped));
  assertNoDuplicateCredit(store);
});

test('a sync and an upload of the same responses cannot double-credit', async () => {
  const store = newStore();
  const I = globalThis.MinervaIngest;
  const grid = store.state.remoteSheets[S.GM4_SHEET_ID].worksheets['Form Responses 1'];
  const table = I.toTable(JSON.parse(JSON.stringify(grid)), 0);
  const analysis = I.analyze(table, I.autoMap(table.headers), Object.assign(store.getContext(), { defaultEventId: 'evt_gm4', sourceKey: 'upload' }));
  store.delay = 3;
  await Promise.all([store.syncGoogleSource('src_gm4'), store.commitImport({ analysis, sourceKey: 'upload', sourceLabel: 'GM4 export', fileName: 'gm4.csv', eventId: 'evt_gm4' })]);
  assertNoDuplicateCredit(store);
  assert.equal(new Set(store.state.attendance.filter(a => a.eventId === 'evt_gm4').map(a => a.memberId)).size, gm4(store));
});

test('a Google error marks the source, keeps the last success time, and the next sync recovers', async () => {
  const store = newStore();
  await store.syncGoogleSource('src_gm4');
  const lastGood = store.listGoogleSources()[0].lastSuccessAt;
  store.simulateFormActivity('src_gm4');
  store.google.failNext = 'Google Sheets API quota exceeded';
  const failed = await store.syncGoogleSource('src_gm4');
  assert.equal(failed.status, 'failed');
  const src = store.listGoogleSources()[0];
  assert.equal(src.status, 'error');
  assert.match(src.lastError, /quota/);
  assert.equal(src.lastSuccessAt, lastGood);
  assert.equal(store.listRuns()[0].id, failed.id, 'failed syncs appear in import history');

  const ok = await store.syncGoogleSource('src_gm4');
  assert.equal(ok.counts.attendance, 4);
  assert.notEqual(store.listGoogleSources()[0].lastSuccessAt, lastGood);
});

test('connecting a source validates the link, worksheet and access', async () => {
  const store = newStore();
  await assert.rejects(() => store.checkGoogleSheet('https://example.com/not-a-sheet'), M.ValidationError);
  await assert.rejects(() => store.checkGoogleSheet('https://docs.google.com/spreadsheets/d/1NotSharedWithMinervaSyncAccount000/edit'), /Share it/);
  const info = await store.checkGoogleSheet('https://docs.google.com/spreadsheets/d/' + S.GM4_SHEET_ID + '/edit#gid=0');
  assert.deepEqual(info.worksheets.map(w => w.name), ['Form Responses 1', 'Summary']);
  assert.throws(() => store.connectGoogleSource({ url: info.spreadsheetId, worksheet: 'Form Responses 1', label: 'Dup', eventId: 'evt_gm4' }), e => /already connected/.test(e.fields.url));
  const src = store.connectGoogleSource({ url: 'https://docs.google.com/spreadsheets/d/' + S.GM4_SHEET_ID + '/edit', worksheet: 'Summary', label: 'Summary tab', eventMode: 'fixed', eventId: 'evt_gm4' });
  const run = await store.syncGoogleSource(src.id);
  assert.equal(run.status, 'failed');
  assert.match(run.note, /Column check failed/);
});
