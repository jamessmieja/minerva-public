import test from 'node:test';
import assert from 'node:assert/strict';
import { newStore, tableFrom, sampleTable, analyzeTable, importAnalysis, importSample, assertNoDuplicateCredit, memberByName } from './helpers.mjs';

const credited = (store, eventId = 'evt_gm3') => store.state.attendance.filter(a => a.eventId === eventId).length;

test('a clean import credits every ready row once and logs the run', async () => {
  const store = newStore();
  const a = analyzeTable(store, sampleTable(store));
  assert.deepEqual([a.summary.ready, a.summary.review, a.summary.unmatched, a.summary.duplicate, a.summary.error], [77, 3, 1, 1, 2]);
  const run = await importAnalysis(store, a);
  assert.equal(run.status, 'completed_with_issues');
  assert.equal(run.counts.attendance, 77);
  assert.equal(run.counts.points, 770, '10 points per GM');
  assert.equal(run.counts.review, 3);
  assert.equal(run.counts.unmatched, 1);
  assert.equal(run.counts.failed, 2);
  assert.equal(credited(store), 77);
  assert.equal(store.listRuns()[0].id, run.id);
  assert.ok(store.lastSuccessfulSync('gm3'));
  assert.ok(run.errors.every(e => e.original), 'failed rows keep their original values for investigation');
  assertNoDuplicateCredit(store);
});

test('re-importing the same file creates nothing new', async () => {
  const store = newStore();
  await importSample(store);
  const before = { att: store.state.attendance.length, pts: store.state.points.length, queue: store.state.reviewQueue.length };
  const again = await importSample(store);
  assert.equal(again.counts.attendance, 0);
  assert.equal(again.counts.points, 0);
  assert.equal(again.counts.created, 0);
  assert.equal(store.state.attendance.length, before.att);
  assert.equal(store.state.points.length, before.pts);
  assert.equal(store.state.reviewQueue.length, before.queue, 'held rows are not queued twice');
  assertNoDuplicateCredit(store);
});

test('two imports of the same file running at once cannot double-credit', async () => {
  const store = newStore();
  const table = sampleTable(store);
  const a1 = analyzeTable(store, table);
  const a2 = analyzeTable(store, table); // both previews taken before either save
  store.delay = 5;
  const [r1, r2] = await Promise.all([importAnalysis(store, a1), importAnalysis(store, a2)]);
  assert.equal(r1.counts.attendance + r2.counts.attendance, 77);
  assert.equal(credited(store), 77);
  assertNoDuplicateCredit(store);
});

test('a failure partway keeps saved rows, leaves last sync alone, and a retry finishes the job', async () => {
  const store = newStore();
  const failed = await importSample(store, { simulateFailure: true });
  assert.equal(failed.status, 'partial');
  assert.ok(failed.counts.attendance > 0 && failed.counts.attendance < 77);
  assert.equal(store.lastSuccessfulSync('gm3'), null);
  const saved = credited(store);
  assert.equal(saved, failed.counts.attendance);

  const retry = await importSample(store);
  assert.equal(retry.counts.attendance, 77 - saved);
  assert.equal(credited(store), 77);
  assert.ok(store.lastSuccessfulSync('gm3'));
  assertNoDuplicateCredit(store);
});

test('a fully failed import is logged and does not move any last sync time', async () => {
  const store = newStore();
  await importSample(store);
  const lastGood = store.lastSuccessfulSync('gm3');
  const small = tableFrom([['Name', 'Email'], ['Maria Garcia', 'mgarcia@utexas.edu'], ['Chris Tran', 'ctran@utexas.edu']]);
  const run = await importAnalysis(store, analyzeTable(store, small, 'evt_gm4', 'gm4'), { sourceKey: 'gm4', eventId: 'evt_gm4', simulateFailure: true });
  assert.equal(run.status, 'failed');
  assert.equal(run.counts.attendance, 0);
  assert.equal(store.lastSuccessfulSync('gm4'), null);
  assert.equal(store.lastSuccessfulSync('gm3'), lastGood);
  assert.equal(store.listRuns()[0].id, run.id);
});

test('a failed row can be corrected and retried exactly once', async () => {
  const store = newStore();
  const run = await importSample(store);
  const missing = run.errors.find(e => e.message === 'Missing email');
  assert.ok(missing);

  const stillBad = await store.retryFailedRow(run.id, missing.row, {});
  assert.equal(stillBad.outcome, 'error');

  const ok = await store.retryFailedRow(run.id, missing.row, { email: 'ctran@utexas.edu', name: 'Chris Tran' });
  assert.equal(ok.outcome, 'ready');
  assert.ok(store.state.attendance.some(a => a.memberId === memberByName(store, 'Chris Tran').id && a.eventId === 'evt_gm3'));
  assert.equal(store.getRun(run.id).errors.find(e => e.row === missing.row).outcome, 'ready');
  await assert.rejects(() => store.retryFailedRow(run.id, missing.row, {}), /already retried/);
  assertNoDuplicateCredit(store);
});

test('retrying a row that is already credited does not add points', async () => {
  const store = newStore();
  const run = await importSample(store);
  const bad = run.errors.find(e => /Malformed date/.test(e.message));
  const first = await store.retryFailedRow(run.id, bad.row, { timestamp: '9/3/2026 7:02 PM' });
  assert.equal(first.outcome, 'ready');
  const pts = store.state.points.length;
  // a second, separate failure for the same person and event
  store.state.runs[0].errors.push({ row: 999, name: 'Lucas Romero', message: 'x', original: { name: 'Lucas Romero', email: 'lromero@utexas.edu', timestamp: '9/3/2026 7:30 PM' }, eventId: 'evt_gm3', resolvedBy: null });
  const second = await store.retryFailedRow(store.state.runs[0].id, 999, {});
  assert.equal(second.outcome, 'duplicate');
  assert.equal(store.state.points.length, pts);
  assertNoDuplicateCredit(store);
});

test('error report rows include the submitted values', async () => {
  const store = newStore();
  const run = await importSample(store);
  const rows = store.errorReportRows(run.id);
  assert.equal(rows.length, 2);
  assert.ok(rows.some(r => r.includes('Chris T.')));
});
