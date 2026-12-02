/*
 * Unit helpers: parsing/formatting values with SI prefixes and stepping
 * through standard (E12) component values.
 */
(function (CS) {
  'use strict';

  const PREFIX_BY_EXP = {
    12: 'T', 9: 'G', 6: 'M', 3: 'k', 0: '',
    '-3': 'm', '-6': 'µ', '-9': 'n', '-12': 'p', '-15': 'f',
  };
  const PARSE_MULT = {
    T: 1e12, G: 1e9, M: 1e6, meg: 1e6, k: 1e3, K: 1e3,
    m: 1e-3, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15,
  };

  /** Parse "4.7k", "10uF", "2.2 MΩ", "1e-3", "5V" ... Returns NaN if invalid. */
  function parseSI(input) {
    if (typeof input === 'number') return isFinite(input) ? input : NaN;
    let s = String(input == null ? '' : input).trim().replace(/\s+/g, '');
    if (!s) return NaN;
    // Strip a trailing unit symbol (case-sensitive so "m" (milli) is never eaten).
    s = s.replace(/(ohms?|Ohms?|Ω|Hz|F|H|V|A|s)$/, '');
    const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(meg|MEG|Meg|[TGMkKmuµμnpf])?$/);
    if (!m) return NaN;
    let v = parseFloat(m[1]);
    if (m[2]) v *= PARSE_MULT[m[2].toLowerCase() === 'meg' ? 'meg' : m[2]];
    return v;
  }

  function toSig(x, digits) {
    let s = x.toPrecision(digits);
    if (s.includes('e')) s = String(parseFloat(s));
    if (s.includes('.')) s = s.replace(/\.?0+$/, '');
    return s;
  }

  /** Format a number with an SI prefix: formatSI(0.0047, 'A') -> "4.7 mA". */
  function formatSI(v, unit = '', digits = 3, zeroBelow = 1e-15) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a < zeroBelow) return '0 ' + unit;
    let e = Math.floor(Math.log10(a) / 3) * 3;
    e = Math.max(-15, Math.min(12, e));
    let str = toSig(v / Math.pow(10, e), digits);
    if (Math.abs(parseFloat(str)) >= 1000 && e < 12) {
      e += 3;
      str = toSig(v / Math.pow(10, e), digits);
    }
    return str + ' ' + PREFIX_BY_EXP[e] + unit;
  }

  /** Compact form for text inputs: 4700 -> "4.7k". */
  function formatInput(v, digits = 4) {
    if (!isFinite(v)) return '';
    if (v === 0) return '0';
    return formatSI(v, '', digits, 0).replace(/\s+/g, '');
  }

  const E12 = [1, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];

  /** Step to the next/previous E12 standard value (keeps sign). */
  function stepE12(v, dir) {
    if (v < 0) return -stepE12(-v, -dir);
    if (!(v > 0)) return dir > 0 ? 1 : 1;
    const dec = Math.floor(Math.log10(v) + 1e-9);
    const cands = [];
    for (let d = dec - 1; d <= dec + 1; d++) {
      for (const m of E12) cands.push(Number((m * Math.pow(10, d)).toPrecision(3)));
    }
    if (dir > 0) return cands.find((c) => c > v * 1.0001) ?? v;
    for (let i = cands.length - 1; i >= 0; i--) if (cands[i] < v * 0.9999) return cands[i];
    return v;
  }

  /** Linear step for sources: 0.1 below 2, 1 below 20, 5 above. */
  function stepLinear(v, dir) {
    const a = Math.abs(v);
    const step = a < 2 - 1e-9 ? 0.1 : a < 20 - 1e-9 ? 1 : 5;
    let next = v + dir * step;
    if (dir < 0 && a >= 2 - 1e-9 && a < 2 + 1e-9) next = v - 0.1 * Math.sign(v || 1);
    return Number(next.toFixed(9));
  }

  CS.units = { parseSI, formatSI, formatInput, stepE12, stepLinear };
})(window.CS = window.CS || {});
