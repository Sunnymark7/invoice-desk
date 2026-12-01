import assert from 'node:assert/strict';
import test from 'node:test';
import {mileageCents, parseKilometres, parseMileageText} from '../dist/mileage.js';

test('completed trips use the navigation mileage beside the label, ignoring map scale, cost and speeds', () => {
  const source = '高德地图 20公里\n油费：¥43.55\n104 km/h\n69.7 km 01:52:35 37 km/h 104 km/h\n导航里程 驾驶时长 平均速度 最快速度\n再次导航';
  assert.deepEqual(parseMileageText(source), {kind:'actual', metres:69700});
  assert.deepEqual(parseMileageText('实 际 里 程：３３．９ 公里'), {kind:'actual', metres:33900});
});

test('route estimates, conflicting mileage, speed and duplicated OCR digits never become a claim', () => {
  assert.deepEqual(parseMileageText('51公里 ¥23 55公里 ¥10\n发送车机 开始导航'), {kind:'planned', metres:null});
  for (const source of ['导航里程\n33.9 9km', '导航里程\n51km/h', '导航里程 12km\n行驶里程 13km', '地图比例尺 5公里']) {
    assert.deepEqual(parseMileageText(source), {kind:'review', metres:null}, source);
  }
  assert.deepEqual(parseMileageText('33.9 km', true), {kind:'actual', metres:33900});
});

test('explicit vehicle selection applies per-trip rates and rounds each supplement to cents', () => {
  assert.equal(mileageCents(parseKilometres('51.9'), 'fuel'), 5190);
  assert.equal(mileageCents(parseKilometres('51.9'), 'electric'), 2595);
  assert.equal(mileageCents(parseKilometres('1.01'), 'electric'), 51);
  assert.equal(mileageCents(parseKilometres('51.9'), ''), null);
  for (const value of ['-1', '4.0001', '1e2', 'NaN', '0', '123456']) assert.equal(parseKilometres(value), null, value);
});
