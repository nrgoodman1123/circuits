'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, approx } = require('./helpers');
const { parseSI, formatSI, formatInput, stepE12, stepLinear } = CS.units;

test('parseSI reads SI prefixes, units and exponents', () => {
  const cases = [
    ['4.7k', 4700], ['10u', 10e-6], ['10uF', 10e-6], ['10µ', 10e-6], ['2.2Meg', 2.2e6], ['2.2MEG', 2.2e6],
    ['1M', 1e6], ['1m', 1e-3], ['1ms', 1e-3], ['100n', 100e-9], ['33p', 33e-12], ['5f', 5e-15],
    ['1e3', 1000], ['-2.5', -2.5], ['.5', 0.5], ['5V', 5], ['1kΩ', 1000], ['1Ohm', 1], ['3A', 3], [' 12 ', 12],
  ];
  for (const [text, want] of cases) approx(parseSI(text), want, { rel: 1e-12 }, `parseSI(${JSON.stringify(text)})`);
  assert.equal(parseSI(42), 42);
});

test('parseSI rejects garbage', () => {
  for (const bad of ['', 'abc', '1x', 'k', '1..2', null, undefined]) assert.ok(Number.isNaN(parseSI(bad)), `${bad}`);
});

test('formatSI picks a prefix and trims zeros', () => {
  assert.equal(formatSI(0.0047, 'A'), '4.7 mA');
  assert.equal(formatSI(4700, 'Ω'), '4.7 kΩ');
  assert.equal(formatSI(2.2e6, 'Ω'), '2.2 MΩ');
  assert.equal(formatSI(1e-6, 'F'), '1 µF');
  assert.equal(formatSI(999.96, 'V'), '1 kV'); // rounding carries into the next prefix
  assert.equal(formatSI(-5, 'V'), '-5 V');
  assert.equal(formatSI(1e-20, 'A'), '0 A'); // below the zero threshold
  assert.equal(formatSI(Infinity, 'V'), '—');
});

test('formatInput gives compact editable text', () => {
  assert.equal(formatInput(4700), '4.7k');
  assert.equal(formatInput(1e-6), '1µ');
  assert.equal(formatInput(0), '0');
  assert.equal(parseSI(formatInput(2.2e6)), 2.2e6); // round-trips
});

test('stepE12 walks the E12 series in both directions', () => {
  assert.equal(stepE12(1000, 1), 1200);
  assert.equal(stepE12(1000, -1), 820);
  assert.equal(stepE12(8200, 1), 10000);
  assert.equal(stepE12(2200, 1), 2700);
  assert.equal(stepE12(-1000, 1), -820); // keeps the sign: towards zero for negative values
  assert.equal(stepE12(0, 1), 1);
});

test('stepLinear uses sensible voltage steps', () => {
  assert.equal(stepLinear(5, 1), 6);
  assert.equal(stepLinear(5, -1), 4);
  assert.equal(stepLinear(1, 1), 1.1);
  assert.equal(stepLinear(20, 1), 25);
});
