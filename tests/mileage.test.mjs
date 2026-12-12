import assert from 'node:assert/strict';
import test from 'node:test';
import {mileageCents, parseKilometres, parseMileageText} from '../dist/mileage.js';
import {loadApp, importSynthetic} from './app-harness.mjs';

test('completed trips use the navigation mileage beside the label, ignoring map scale, cost and speeds', () => {
  const source = '高德地图 20公里\n油费：¥43.55\n104 km/h\n69.7 km 01:52:35 37 km/h 104 km/h\n导航里程 驾驶时长 平均速度 最快速度\n再次导航';
  assert.deepEqual(parseMileageText(source), {kind:'actual', metres:69700});
  assert.deepEqual(parseMileageText('实 际 里 程：３３．９ 公里'), {kind:'actual', metres:33900});
});

test('route estimates keep candidates separate, and ambiguous OCR or speeds do not supply mileage', () => {
  assert.deepEqual(parseMileageText('51公里 ¥23 55公里 ¥10\n发送车机 开始导航'), {kind:'planned', metres:null, estimates:[51000,55000]});
  assert.deepEqual(parseMileageText('开始导航\n51公里'), {kind:'planned', metres:51000, estimates:[51000]});
  for (const source of ['导航里程\n33.9 9km', '导航里程\n51km/h', '导航里程 12km\n行驶里程 13km', '地图比例尺 5公里']) {
    assert.deepEqual(parseMileageText(source), {kind:'review', metres:null}, source);
  }
  assert.deepEqual(parseMileageText('33.9 km', true), {kind:'actual', metres:33900});
});

test('a missing trip distance cannot be supplied by a map scale or a speed', () => {
  for (const source of ['高德地图 20公里\n导航里程 驾驶时长 再次导航',
    '20公里\n01:01:00 50 km/h 105km/h\n导航里程 驾驶时长 再次导航',
    '导航里程 80 公里／小时', '导航里程 80 千米 / 时', '导航里程 80公里每小时', '时速 80 公里\n导航里程']) {
    assert.deepEqual(parseMileageText(source), {kind:'review', metres:null}, source);
  }
  assert.deepEqual(parseMileageText('80 公里 / 小时', true), {kind:'review', metres:null});
  assert.deepEqual(parseMileageText('比例尺 5公里\n51公里 80公里/小时\n开始导航'),
    {kind:'planned', metres:51000, estimates:[51000]});
});

test('batch vehicle changes follow the visible trips and invalidate only changed confirmations', async t => {
  const app = loadApp(); t.after(app.cleanup);
  const {run, node, context} = app;
  for (const [id, kind, metres] of [['A','planned',51000], ['B','planned',20000], ['C','actual',12000]]) {
    const file = {id, file:{name:id+'.jpg'}, kind:'image'};
    context.file = file;
    run('state.files.push(file)');
    await context.processPdfBytes(file, new Uint8Array([1]), 0, 1, [''], undefined, [], {kind, metres});
    const record = run('state.records.at(-1)');
    node('previewMileageKm').value = String(metres / 1000);
    node('previewMileageVehicle').value = 'electric';
    node('previewMileageAccepted').checked = true;
    assert.equal(context.saveMileagePreview(record), true);
  }
  const changeVehicle = value => node('mileageBatchVehicle').handlers.change({target:{value}});
  const [a, b, c] = run('state.records');
  run("reviewFilter = 'mileage'; reviewType = '因公驾车 · 路线规划'; renderInvoiceTable()");
  assert.equal(node('mileageDistance').textContent, '71 公里');
  node('reviewSearch').value = 'A.jpg';
  run('renderInvoiceTable()');
  assert.equal(node('mileageTotal').textContent, '¥25.50');
  changeVehicle('electric');
  assert.equal(a.confirmed, true);
  changeVehicle('fuel');
  assert.equal(a.mileage.vehicle, 'fuel');
  assert.equal(a.confirmed, false);
  assert.equal(a.included, false);
  assert.equal(a.status, 'review');
  assert.equal(node('mileagePending').textContent, '1 条待核对或选车型');
  assert.equal(node('mileageTotal').textContent, '¥0.00');
  assert.equal(run('buildDetailSnapshot().entries[0].row[2]'), '');
  assert.equal(run('totalAmount(countedRecords())'), 16);
  assert.equal(b.confirmed, true);
  assert.equal(b.mileage.vehicle, 'electric');
  node('reviewSearch').value = '';
  changeVehicle('fuel');
  assert.equal(c.mileage.vehicle, 'electric');
  assert.equal(c.confirmed, true);
  run("reviewType = ''");
  changeVehicle('fuel');
  assert.equal(c.confirmed, false);
  assert.equal(c.amount, 12);
  assert.equal(run('totalAmount(countedRecords())'), 12);
  node('reviewSearch').value = 'missing';
  run('renderInvoiceTable()');
  assert.equal(node('mileageBatchVehicle').disabled, true);
});

test('mixed batches count a route plan only once it has a reviewed distance and vehicle', async t => {
  const app = loadApp(); t.after(app.cleanup);
  await importSynthetic(app, 'invoice', '00000000123456789012', '10.00');
  const file = {id:'trip', file:{name:'travel.jpg'}, kind:'image'};
  app.context.file = file;
  app.run('state.files.push(file)');
  await app.context.processPdfBytes(file, new Uint8Array([1]), 0, 1, [''], undefined, [], {kind:'planned', metres:null, estimates:[51000,55000]});
  app.run('globalThis.trip = state.records.find(isMileageRecord)');
  assert.equal(app.run("state.records.filter(r=>matchesReviewFilter(r,'mileage')).length"), 1);
  assert.equal(app.run('financeRecords().length'), 1);
  assert.equal(app.run('totalAmount(countedRecords())'), 10);
  app.node('previewMileageKm').value = '51';
  app.node('previewMileageVehicle').value = 'electric';
  assert.equal(app.run('saveMileagePreview(trip)'), true);
  assert.equal(app.run('totalAmount(countedRecords())'), 10);
  assert.equal(app.run('buildDetailSnapshot().entries[1].row[2]'), '');
  app.node('previewMileageAccepted').checked = true;
  assert.equal(app.run('saveMileagePreview(trip)'), true);
  assert.equal(app.run('totalAmount(countedRecords())'), 35.5);
  assert.equal(app.run('buildDetailSnapshot().entries[1].row[2]'), '25.50');
  assert.equal(app.run('reimbursementTable(buildDetailSnapshot().entries).entries[1].row[4]'), '因公驾车');
  assert.equal(app.run('captureDraft().records[1].mileage.metres'), 51000);
  app.run("reviewType = '因公驾车 · 路线规划'");
  assert.equal(app.run('visibleInvoiceRecords()[0].id'), app.context.trip.id);
  assert.equal(app.run('visibleInvoiceRecords().length'), 1);
  app.run("sortInvoiceGroups('type', false, true)");
  assert.equal(app.run('orderMode'), 'type');
  const types = Array.from(app.run('buildExportIndex().entries.map(({record}) => reviewTypeLabel(record))'));
  assert.deepEqual(types, [...types].sort((a, b) => a.localeCompare(b, 'zh-CN')));
});

test('explicit vehicle selection applies per-trip rates and rounds each supplement to cents', () => {
  assert.equal(mileageCents(parseKilometres('51.9'), 'fuel'), 5190);
  assert.equal(mileageCents(parseKilometres('51.9'), 'electric'), 2595);
  assert.equal(mileageCents(parseKilometres('1.01'), 'electric'), 51);
  assert.equal(mileageCents(parseKilometres('51.9'), ''), null);
  for (const value of ['-1', '4.0001', '1e2', 'NaN', '0', '123456']) assert.equal(parseKilometres(value), null, value);
});
