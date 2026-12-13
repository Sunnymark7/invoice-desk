import test from 'node:test';
import assert from 'node:assert/strict';
import {tourPlan} from '../dist/tour.js';

test('first-run exercise avoids optional sorting, deletion and financial actions',()=>{
  const quick=tourPlan('quick');
  assert.deepEqual(quick.steps,['import','preview','save','export','confirm','delivery']);
  for (const key of [null,'unknown','mileage','__proto__']) assert.equal(tourPlan(key),quick);
});

test('topic exercises run in full tour order, without repeated targets or real verification',()=>{
  const all=tourPlan('all').steps;
  assert.equal(new Set(all).size,all.length);
  for(const key of ['quick','organize','details','finance','export']){
    const plan=tourPlan(key);
    assert.equal(plan.key,key);
    assert.deepEqual(plan.steps,all.filter(step=>plan.steps.includes(step)));
  }
  assert.deepEqual(tourPlan('finance').steps,['finance','financeNext','financeFilter','financeBack']);
  assert.deepEqual(tourPlan('organize').steps,['sort','delete','undo']);
});
