'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, example, approx, nodeIndex, element } = require('./helpers');

const { slopeAt, slopeUnit, fmtSlope } = CS.Plot;

test('slopeAt: exact for straight lines, central difference elsewhere', () => {
  const xs = Float64Array.from({ length: 11 }, (_, k) => k * 0.1);
  const line = xs.map((x) => 3 * x - 1);
  for (let i = 0; i < xs.length; i++) approx(slopeAt(xs, line, i, false), 3, { rel: 1e-9 }, `i = ${i}`);
  const sq = xs.map((x) => x * x);
  approx(slopeAt(xs, sq, 5, false), 1, { rel: 1e-9 }, 'central difference of x² is exact');
  approx(slopeAt(xs, sq, 0, false), 0.1, { rel: 1e-9 }, 'one-sided at the start');
});

test('slopeAt: skips gaps, refuses a missing point', () => {
  const xs = Float64Array.of(0, 1, 2, 3), ys = Float64Array.of(0, 2, NaN, 6);
  approx(slopeAt(xs, ys, 1, false), 2, { rel: 1e-9 }, 'falls back to the finite neighbour');
  assert.ok(Number.isNaN(slopeAt(xs, ys, 2, false)));
  assert.ok(Number.isNaN(slopeAt(Float64Array.of(1), Float64Array.of(1), 0, false)), 'one point has no slope');
});

test('slopeAt on a log axis is per decade', () => {
  const f = Float64Array.from({ length: 41 }, (_, k) => 10 ** (1 + k / 10));
  const db = f.map((x) => -20 * Math.log10(x));
  approx(slopeAt(f, db, 20, true), -20, { rel: 1e-9 });
});

test('slope units', () => {
  const u = (y, x, log) => slopeUnit(y, x, log);
  assert.equal(u('V', 's', false).unit, 'V/s');
  assert.equal(u('A', 's', false).unit, 'A/s');
  assert.deepEqual({ ...u('A', 'V', false) }, { unit: 'S', recip: 'Ω' }, 'dI/dV is a conductance');
  assert.deepEqual({ ...u('V', 'A', false) }, { unit: 'Ω', recip: 'S' }, 'dV/dI is a resistance');
  assert.equal(u('V', 'V', false).unit, 'V/V');
  assert.equal(u('', 's', false).unit, '/s');
  assert.equal(u('V', '', false).unit, 'V');
  assert.deepEqual({ ...u('dB', 'Hz', true) }, { unit: 'dB/dec', plain: true });
  assert.equal(u('°', 'Hz', true).unit, '°/dec');
  assert.equal(u('Ω', 'Hz', true).unit, 'Ω/dec');
  assert.equal(fmtSlope(-20.0004, u('dB', 'Hz', true)), '-20 dB/dec');
  assert.equal(fmtSlope(2500, u('V', 's', false)), '2.5 kV/s');
  assert.equal(fmtSlope(0.0385, u('A', 'V', false)), '38.5 mS');
});

test('on real results: RC charging slope is (V − v)/RC, diode 1/slope is r_d, RC Bode roll-off is −20 dB/dec', () => {
  // RC charging (5 V, 1 kΩ, 1 µF) from zero: dv/dt at t = τ is 5·e⁻¹/τ
  let { nl } = example('rc-tran');
  const r = CS.solver.transient(nl, { tStop: 5e-3, dt: 1e-6, start: 'zero' });
  const out = nodeIndex(nl, 'OUT'), v = Float64Array.from({ length: r.steps + 1 }, (_, k) => r.V[k * r.nn + out]);
  approx(slopeAt(r.times, v, 1000, false), 5 * Math.exp(-1) / 1e-3, { rel: 0.01 });

  // diode I–V: dI/dV = I/VT, so 1/slope = r_d = VT/I
  ({ nl } = example('diode-iv'));
  const values = CS.solver.sweepValues(0.5, 0.8, 0.001);
  const sw = CS.solver.dcSweep(nl, { inner: { el: element(nl, 'V1'), values } });
  const d = element(nl, 'D1').index, I = Float64Array.from(values, (_, k) => sw.runs[0].I[k * sw.ne + d]);
  const k = 150, ratio = (1 / slopeAt(values, I, k, false)) / (CS.components.VT * (1 + 0) / I[k]);
  assert.ok(ratio > 0.9 && ratio < 1.6, `r_d ratio ${ratio} (series R and n raise it a little)`);

  // RC low-pass far above its corner: −20 dB/decade
  ({ nl } = example('ac-rc'));
  const ac = CS.solver.acSweep(nl, { fStart: 10, fStop: 1e7, points: 50, sweep: 'dec' });
  const vo = nodeIndex(nl, 'Vo'), vi = nodeIndex(nl, 'Vin');
  const db = Float64Array.from(ac.freqs, (_, k) => 20 * Math.log10(Math.hypot(ac.Vre[k * ac.nn + vo], ac.Vim[k * ac.nn + vo]) / Math.hypot(ac.Vre[k * ac.nn + vi], ac.Vim[k * ac.nn + vi])));
  approx(slopeAt(ac.freqs, db, ac.freqs.length - 3, true), -20, { rel: 0.002 });
});
