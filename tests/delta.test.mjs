import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createDelta, reconstruct } from '../scripts/delta.mjs';

test('installer delta recovers shifted and reordered bytes of the previous runtime', () => {
  const base = randomBytes(128 * 1024);
  const next = Buffer.concat([Buffer.from('new installer'), base.subarray(24986), randomBytes(520), base.subarray(32, 23110)]);
  const delta = createDelta(base, next);
  assert.ok(delta.length < next.length / 10);
  assert.deepEqual(reconstruct(base, delta), next);
  assert.throws(() => reconstruct(base, delta.subarray(0, delta.length - 3)));
  assert.throws(() => reconstruct(base.subarray(0, 20), delta));
});

test('a completely different installer is still a valid literal stream', () => {
  const base = Buffer.alloc(8192), next = randomBytes(6100);
  const patch = createDelta(base, next);
  assert.deepEqual(reconstruct(base, patch), next);
  assert.ok(patch.length > next.length * 0.9);
});
