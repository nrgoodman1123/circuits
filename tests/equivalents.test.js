'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, example, approx, element } = require('./helpers');

const E = CS.equiv;
const infoFor = (id, part) => {
  const { nl } = example(id);
  const r = CS.solver.dcOperatingPoint(nl);
  const el = element(nl, part);
  return { el, inf: E.info(el, r.frames[0].v, r.frames[0].ti[el.index], r.state) };
};

test('model choice: families, defaults and stored choice', () => {
  assert.equal(E.family('npn'), 'bjt');
  assert.equal(E.family('pmos'), 'mos');
  assert.equal(E.family('led'), 'diode');
  assert.equal(E.family('resistor'), null);
  assert.equal(E.modelOf({ type: 'npn' }), 'hybrid-pi');
  assert.equal(E.modelOf({ type: 'npn', eq: 't' }), 't');
  assert.equal(E.modelOf({ type: 'diode', eq: 'nonsense' }), 'cvd', 'unknown choice falls back to the default');
  assert.equal(E.modelOf({ type: 'capacitor' }), null);
});

test('BJT small-signal parameters: gm = Ic/VT, rπ = β/gm, re = α/gm', () => {
  const { inf } = infoFor('npn-ce', 'Q1');
  assert.equal(inf.region, 'Forward active');
  approx(inf.gm, inf.ic / CS.components.VT, { rel: 0.01 });
  approx(inf.rpi, inf.beta / inf.gm, { rel: 0.01 });
  approx(inf.re, inf.alpha / inf.gm, { rel: 1e-9 });
  assert.equal(inf.ro, Infinity, 'no Early effect → ro = ∞');
});

test('MOSFET small-signal parameters: gm = k·V_ov in saturation', () => {
  const { el, inf } = infoFor('mos', 'M1');
  assert.equal(inf.region, 'Saturation');
  approx(inf.gm, el.comp.k * inf.vov, { rel: 1e-6 });
  approx(inf.gm, 2 * inf.id / inf.vov, { rel: 1e-6 });
});

test('diode small-signal resistance r_d = n·VT / I_D and on/off/breakdown state', () => {
  const d = infoFor('diodes', 'D1').inf;
  assert.equal(d.on, 'on');
  approx(d.rd, CS.components.VT / d.id, { rel: 0.01 });
  assert.equal(infoFor('diodes', 'LED2').inf.on, 'off');
  const zeners = example('diodes').nl.elements.filter((e) => e.comp.type === 'zener');
  assert.ok(zeners.length > 0);
  assert.equal(infoFor('diodes', zeners[0].comp.name).inf.on, 'breakdown');
});

test('passives and sources become shorts / opens in the right mode', () => {
  const lab = (type, mode, x, extra) => {
    const l = E.labels({ type, name: 'P', ...extra }, mode, null, x);
    return l && l[0].text;
  };
  assert.match(lab('capacitor', 'dc'), /open/);
  assert.match(lab('capacitor', 'ac'), /short/);
  assert.match(lab('inductor', 'dc'), /short/);
  assert.match(lab('inductor', 'ac'), /open/);
  assert.match(lab('vsource', 'ac'), /AC ground/);
  assert.match(lab('isource', 'ac'), /open/);
  assert.match(lab('acsource', 'dc'), /short/);
  assert.match(lab('acsource', 'dc', { acOpen: true }), /open/);
  assert.equal(lab('acsource', 'dc', {}, { offset: 1 }), null, 'with an offset it stays a DC source');
  assert.equal(lab('resistor', 'dc'), null);
  assert.equal(lab('vsource', 'dc'), null);
});

test('every part of every example has a readable description in both modes', () => {
  for (const ex of CS.examples) {
    const { nl } = example(ex.id);
    const r = CS.solver.dcOperatingPoint(nl);
    for (const el of nl.elements) {
      const inf = E.info(el, r.frames[0].v, r.frames[0].ti[el.index], r.state);
      for (const mode of ['dc', 'ac']) {
        const what = `${ex.id} ${el.comp.name} ${mode}`;
        const text = [].concat(E.describe(el.comp, mode, inf, {}) || [], (E.labels(el.comp, mode, inf, {}) || []).map((l) => l.text));
        for (const s of text) {
          assert.equal(typeof s, 'string', what);
          assert.doesNotMatch(s, /undefined|NaN|\[object/, what);
        }
      }
    }
  }
});
