import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chiSquareP, erfc, pct, sampleSizePerArm, srmPValue } from './stats.js';

const close = (a: number, b: number, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol, `${a} ≉ ${b}`);

test('erfc matches known values', () => {
  close(erfc(0), 1);
  close(erfc(1), 0.157299);
  close(erfc(-1), 1.842701);
});

test('chiSquareP: df=1 critical value 3.841 → p≈0.05', () => {
  close(chiSquareP(3.841, 1), 0.05, 1e-3);
  assert.equal(chiSquareP(0, 1), 1);
});

test('chiSquareP: df=2 critical value 5.991 → p≈0.05 (Wilson–Hilferty)', () => {
  close(chiSquareP(5.991, 2), 0.05, 5e-3);
});

test('srmPValue: a perfect 50/50 split is not a mismatch', () => {
  assert.equal(srmPValue([500, 500], [0.5, 0.5]), 1);
});

test('srmPValue: 600/400 at 50/50 is a clear mismatch', () => {
  assert.ok(srmPValue([600, 400], [0.5, 0.5]) < 0.001);
});

test('srmPValue: matches the S6 run (1506 vs 1494 → p≈0.83)', () => {
  close(srmPValue([1506, 1494], [0.5, 0.5]), 0.826, 0.01);
});

test('srmPValue: no traffic → p=1', () => {
  assert.equal(srmPValue([0, 0], [0.5, 0.5]), 1);
});

test('sampleSizePerArm: 10% vs 14% needs ~1,000 per arm', () => {
  const n = sampleSizePerArm(0.12, 0.04);
  assert.ok(n > 900 && n < 1200, String(n));
});

test('sampleSizePerArm: no difference → infinite', () => {
  assert.equal(sampleSizePerArm(0.1, 0), Infinity);
});

test('pct formats signed percentages', () => {
  assert.equal(pct(0.464), '+46.4%');
  assert.equal(pct(-0.071), '-7.1%');
});
