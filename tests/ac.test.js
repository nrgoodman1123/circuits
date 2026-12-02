'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, example, approx, nodeIndex, element, mag, phaseDeg } = require('./helpers');

/** Complex node voltage at sweep point k. */
const V = (res, nl, name, k) => { const n = nodeIndex(nl, name); return [res.Vre[k * res.nn + n], res.Vim[k * res.nn + n]]; };
const div = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
const nearest = (res, f) => res.freqs.reduce((best, x, i) => (Math.abs(Math.log(x / f)) < Math.abs(Math.log(res.freqs[best] / f)) ? i : best), 0);

test('RC low-pass matches 1/(1 + jωRC) everywhere', () => {
  const { nl } = example('ac-rc');
  const res = CS.solver.acSweep(nl, { fStart: 10, fStop: 1e6, points: 50, sweep: 'dec' });
  const rc = 1000 * 220e-9;
  for (let k = 0; k < res.freqs.length; k += 7) {
    const w = 2 * Math.PI * res.freqs[k];
    const h = div(V(res, nl, 'Vo', k), V(res, nl, 'Vin', k));
    approx(mag(h), 1 / Math.sqrt(1 + (w * rc) ** 2), { rel: 1e-6 });
    approx(phaseDeg(h), (-Math.atan(w * rc) * 180) / Math.PI, { abs: 1e-6 });
  }
});

test('series RLC peaks at 1/(2π√LC)', () => {
  const { nl } = example('ac-rlc');
  const res = CS.solver.acSweep(nl, { fStart: 100, fStop: 100e3, points: 400, sweep: 'dec' });
  let best = 0;
  for (let k = 0; k < res.freqs.length; k++) if (mag(V(res, nl, 'OUT', k)) > mag(V(res, nl, 'OUT', best))) best = k;
  approx(res.freqs[best], 1 / (2 * Math.PI * Math.sqrt(1e-3 * 1e-6)), { rel: 0.01 });
  approx(mag(V(res, nl, 'OUT', best)), 1, { rel: 1e-3 }, 'at resonance all of V appears across R');
});

test('CE amplifier: midband gain −β(RC∥RL)/(rπ + (β+1)RE), high-frequency roll-off', () => {
  const { nl } = example('ce-amp');
  const opr = CS.solver.dcOperatingPoint(nl);
  const q = element(nl, 'Q1'), st = opr.state[q.index];
  const m = CS.components.bjtEval(q.comp, st.vbe, st.vbc);
  const rpi = 1 / m.dIb_dvbe, beta = m.dIc_dvbe / m.dIb_dvbe;
  const rcl = 1 / (1 / 4700 + 1 / 10000);
  const hand = (beta * rcl) / (rpi + (beta + 1) * 1000);
  const res = CS.solver.acSweep(nl, { fStart: 1, fStop: 1e9, points: 20, sweep: 'dec' });
  const g = (f) => { const k = nearest(res, f); return div(V(res, nl, 'VO', k), V(res, nl, 'VIN', k)); };
  approx(mag(g(1e3)), hand, { rel: 0.005 });
  approx(Math.abs(phaseDeg(g(1e4))), 180, { abs: 1 }, 'inverting');
  assert.ok(mag(g(1)) < 0.5 * hand, 'coupling capacitors cut low frequencies');
  assert.ok(mag(g(1e8)) < 0.5 * hand, 'device capacitances cut high frequencies');
});

test('NMOS common-source gain is −gm·RD', () => {
  const nl = build([['vsource', 10, 'V1', ['VDD', '0']], ['resistor', 1000, 'RD', ['VDD', 'D']], ['nmos', 1, 'M1', ['D', 'G', '0'], { k: 2e-3, cgs: 0, cgd: 0 }],
    ['vsource', 3, 'VB', ['B', '0']], ['acsource', 1, 'VS', ['G', 'B']]]);
  const res = CS.solver.acSweep(nl, { fStart: 1e3, fStop: 1e4, points: 2 });
  const g = div(V(res, nl, 'D', 0), V(res, nl, 'G', 0));
  approx(mag(g), 2e-3 * (3 - 1) * 1000, { rel: 1e-6 });
  approx(Math.abs(phaseDeg(g)), 180, { abs: 1e-6 });
});

test('op-amp gain-bandwidth: non-inverting ×11 has its corner at GBW/11', () => {
  const nl = build([['acsource', 1, 'VS', ['IN', '0']], ['resistor', 1e3, 'R1', ['M', '0']], ['resistor', 1e4, 'RF', ['M', 'OUT']], ['opamp', 1e5, 'U1', ['IN', 'M', 'OUT'], { gbw: 1e6 }]]);
  const res = CS.solver.acSweep(nl, { fStart: 100, fStop: 10e6, points: 400, sweep: 'dec' });
  const g0 = mag(V(res, nl, 'OUT', 0));
  approx(g0, 11, { rel: 1e-3 });
  const k3 = [...res.freqs].findIndex((f, k) => mag(V(res, nl, 'OUT', k)) < g0 / Math.SQRT2);
  approx(res.freqs[k3], 1e6 / 11, { rel: 0.02 });
});

test('VAC phase sets the AC phasor angle', () => {
  const nl = build([['acsource', 2, 'VS', ['A', '0'], { phase: 30 }], ['resistor', 1e3, 'R', ['A', '0']]]);
  const res = CS.solver.acSweep(nl, { fStart: 100, fStop: 1000, points: 2 });
  approx(mag(V(res, nl, 'A', 0)), 2, { rel: 1e-12 });
  approx(phaseDeg(V(res, nl, 'A', 0)), 30, { abs: 1e-9 });
});

test('a VAC across an inductor still drives in AC (only conflicts at DC)', () => {
  const nl = build([['acsource', 1, 'VS', ['P', '0']], ['transformer', 2, 'T1', ['P', '0', 'S', '0'], { lm: 0.1 }], ['resistor', 100, 'RL', ['S', '0']]]);
  const res = CS.solver.acSweep(nl, { fStart: 1, fStop: 1e3, points: 1, sweep: 'dec' });
  const k = nearest(res, 1e3), t = element(nl, 'T1').index;
  const zin = 1 / Math.hypot(res.Ire[k * res.ne + t], res.Iim[k * res.ne + t]);
  approx(zin, 1 / Math.hypot(1 / 400, 1 / (2 * Math.PI * 1e3 * 0.1)), { rel: 1e-6 }, '|Z_in| = 400 Ω ∥ jωL_m');
});

test('AC needs a VAC source', () => {
  assert.throws(() => CS.solver.acSweep(example('divider').nl, { fStart: 10, fStop: 100, points: 5 }), /needs at least one VAC/);
  assert.throws(() => CS.solver.acSweep(example('ac-rc').nl, { fStart: 100, fStop: 10, points: 5 }), /above the start/);
});
