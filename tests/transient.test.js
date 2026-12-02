'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, example, approx, nodeIndex, element } = require('./helpers');

/** Run a transient and return v(node, t) / i(part, t) samplers. */
function tran(nl, opts) {
  const r = CS.solver.transient(nl, opts);
  const k = (t) => Math.round(t / opts.dt);
  return {
    r,
    v: (name, t) => r.V[k(t) * r.nn + nodeIndex(nl, name)],
    i: (part, t) => r.I[k(t) * r.ne + element(nl, part).index],
    peak(name, from = 0) {
      let m = 0, i = nodeIndex(nl, name);
      for (let s = 0; s <= r.steps; s++) if (r.times[s] >= from) m = Math.max(m, Math.abs(r.V[s * r.nn + i]));
      return m;
    },
  };
}

// Backward Euler is first-order accurate: allow ~1 % at 200 steps per time constant / period.
const BE = { rel: 0.01 };

test('RC charging from zero: V(τ) = V(1 − e⁻¹)', () => {
  const t = tran(example('rc-tran').nl, { tStop: 5e-3, dt: 5e-6, start: 'zero' });
  approx(t.v('OUT', 1e-3), 5 * (1 - Math.exp(-1)), BE);
  approx(t.v('OUT', 5e-3), 5 * (1 - Math.exp(-5)), BE);
  approx(t.v('OUT', 0), 0, { abs: 1e-12 }, 'zero start');
});

test('RL step: I(t) = V/R·(1 − e^(−tR/L))', () => {
  const nl = build([['vsource', 10, 'V1', ['A', '0']], ['resistor', 100, 'R1', ['A', 'B']], ['inductor', 10e-3, 'L1', ['B', '0']]]);
  const t = tran(nl, { tStop: 0.5e-3, dt: 0.5e-6, start: 'zero' });
  approx(t.i('L1', 0.1e-3), 0.1 * (1 - Math.exp(-1)), BE);
});

test('start from the operating point: a DC circuit stays put', () => {
  const t = tran(example('npn-ce').nl, { tStop: 1e-3, dt: 1e-5, start: 'op' });
  approx(t.v('OUT', 0), t.v('OUT', 1e-3), { rel: 1e-6 });
});

test('sine into an RC low-pass: steady-state amplitude A/√(1+(ωRC)²)', () => {
  const t = tran(example('rc-lowpass').nl, { tStop: 5e-3, dt: 5e-6, start: 'op' });
  const w = 2 * Math.PI * 1000, rc = 1000 * 220e-9;
  approx(t.peak('Vo', 4e-3), 5 / Math.sqrt(1 + (w * rc) ** 2), { rel: 0.02 });
  approx(t.peak('Vin', 4e-3), 5, { rel: 1e-3 });
});

test('VAC waveforms, offset, duty and phase', () => {
  const sample = (props, tt) => {
    const nl = build([['acsource', props.A, 'VS', ['A', '0'], { freq: 1000, ...props }], ['resistor', 1e3, 'R', ['A', '0']]]);
    const t = tran(nl, { tStop: 2e-3, dt: 1e-6, start: 'op' });
    return tt.map((x) => t.v('A', x));
  };
  const near = (got, want, what) => got.forEach((g, i) => approx(g, want[i], { abs: 1e-9 }, `${what}[${i}]`));
  near(sample({ A: 1, wave: 'square', offset: 0.5, duty: 25 }, [0, 0.1e-3, 0.5e-3, 1.1e-3]), [0.5, 1.5, -0.5, 1.5], 'square');
  near(sample({ A: 2, wave: 'triangle' }, [0.125e-3, 0.25e-3, 0.6e-3]), [1, 2, -0.8], 'triangle');
  near(sample({ A: 2, wave: 'sawtooth' }, [0.25e-3, 0.6e-3]), [1, -1.6], 'sawtooth');
  near(sample({ A: 2, wave: 'pulse', duty: 30 }, [0.1e-3, 0.5e-3]), [2, 0], 'pulse');
  near(sample({ A: 2, wave: 'sine' }, [0.25e-3, 0.6e-3]), [2, 2 * Math.sin(2 * Math.PI * 0.6)], 'sine');
  near(sample({ A: 1, wave: 'sine', phase: 90 }, [1e-3]), [1], 'sine phase 90° starts at the peak');
});

test('switch flipping at t closes an RC charge path', () => {
  const nl = build([['vsource', 5, 'V1', ['A', '0']], ['switch', 0, 'SW1', ['A', 'B'], { closed: false, tsw: 1e-3 }],
    ['resistor', 1000, 'R1', ['B', 'C']], ['capacitor', 1e-6, 'C1', ['C', '0']]]);
  const t = tran(nl, { tStop: 3e-3, dt: 1e-6, start: 'op' });
  approx(t.v('C', 0.9e-3), 0, { abs: 1e-9 }, 'still open');
  approx(t.v('C', 2e-3), 5 * (1 - Math.exp(-1)), BE, 'one τ after closing');
});

test('op-amp integrator ramps at −Vin/RC then clamps at the rail', () => {
  const nl = build([['vsource', 1, 'V1', ['IN', '0']], ['resistor', 1000, 'R1', ['IN', 'M']], ['capacitor', 1e-6, 'C1', ['M', 'OUT']], ['opamp', 1e5, 'U1', ['0', 'M', 'OUT']]]);
  const t = tran(nl, { tStop: 30e-3, dt: 10e-6, start: 'zero' });
  approx(t.v('OUT', 1e-3), -1, { rel: 0.01 });
  approx(t.v('OUT', 5e-3), -5, { rel: 0.01 });
  approx(t.v('OUT', 30e-3), -15, { rel: 0.01 });
});

test('transformer steps a sine down by n', () => {
  const t = tran(example('transformer').nl, { tStop: 50e-3, dt: 50e-6, start: 'op' });
  approx(t.peak('VSEC'), 2, { rel: 1e-3 });
});

test('BJT amplifier: inverted output, gain ≈ −3.1', () => {
  const t = tran(example('ce-amp').nl, { tStop: 5e-3, dt: 5e-6, start: 'op' });
  approx(t.peak('VO', 3e-3) / t.peak('VIN', 3e-3), 3.105, { rel: 0.02 });
  assert.ok(t.v('VO', 0.25e-3) < 0 && t.v('VIN', 0.25e-3) > 0, 'output is inverted');
});

test('diode stored charge causes reverse recovery', () => {
  const nl = build([['acsource', 5, 'VS', ['A', '0'], { freq: 1e5, wave: 'square' }], ['resistor', 1e3, 'R1', ['A', 'B']], ['diode', 0.7, 'D1', ['B', '0'], { tt: 20e-9 }]]);
  const t = tran(nl, { tStop: 20e-6, dt: 2e-9, start: 'op' });
  let mn = 0;
  for (let s = 0; s <= t.r.steps; s++) if (t.r.times[s] > 5e-6 && t.r.times[s] < 6e-6) mn = Math.min(mn, t.r.I[s * t.r.ne + element(nl, 'D1').index]);
  approx(mn, -5.7e-3, { rel: 0.05 }, 'brief reverse current ≈ −(5 V + V_D)/1 kΩ');
});

test('input validation', () => {
  const nl = example('rc-tran').nl;
  assert.throws(() => CS.solver.transient(nl, { tStop: 0, dt: 1e-6 }), /positive/);
  assert.throws(() => CS.solver.transient(nl, { tStop: 1e-3, dt: 1e-2 }), /smaller than the stop time/);
  assert.throws(() => CS.solver.transient(nl, { tStop: 1, dt: 1e-6 }), /time steps/);
});

test('lossless LC tank keeps oscillating at full amplitude', { todo: 'backward Euler damps oscillations — needs trapezoidal / Gear-2 integration' }, () => {
  // 1 V step into series L–C: V_C swings between 0 and 2 V forever with no resistance.
  const nl = build([['vsource', 1, 'V1', ['A', '0']], ['inductor', 1e-3, 'L1', ['A', 'B']], ['capacitor', 1e-6, 'C1', ['B', '0']]]);
  const T = 2 * Math.PI * Math.sqrt(1e-3 * 1e-6);
  const t = tran(nl, { tStop: 20 * T, dt: T / 100, start: 'zero' });
  approx(t.peak('B', 19 * T), 2, { rel: 0.02 });
});
