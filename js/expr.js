/*
 * Plot expressions for transient results.
 *
 *   V(node)          node voltage — node is a label name (VCC, OUT…) or an auto name (N1, N2…)
 *   V(a, b)          V(a) − V(b)
 *   I(part)          current through a part (R1, C1, V1…); collector current for a transistor
 *   Ib(Q1) Ic(Q1) Ie(Q1)   BJT terminal currents (into the terminal)
 *   Id(M1) Ig(M1) Is(M1)   MOSFET terminal currents (into the terminal)
 *   numbers          2, 0.5, 1e-3, 4.7k, 10m …   constants: pi   time: t
 *   operators        + − * / ^ and parentheses
 *   functions        abs sqrt exp ln log log10 db sin cos tan atan min max sgn
 *
 *
 * AC analysis (complex phasors): V( ) and I( ) are complex; also
 *   f (frequency, Hz), w (angular frequency), j (imaginary unit)
 *   mag/abs  db (20·log10|x|)  ph/phase (degrees)  re  im  conj  sqrt exp ln log10
 *
 * parse(text) → AST (throws ExprError on syntax errors)
 * compile(ast, resolver) → { at(k) → value, unit }              (transient: real numbers)
 * compileAC(ast, resolver) → { at(k) → [re, im], unit, real }   (AC: complex numbers)
 */
(function (CS) {
  'use strict';

  class ExprError extends Error {}

  const SI = { T: 1e12, G: 1e9, M: 1e6, meg: 1e6, k: 1e3, K: 1e3, m: 1e-3, u: 1e-6, 'µ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15 };
  const PROBES = { v: 'V', i: 'I', ib: 'Ib', ic: 'Ic', ie: 'Ie', id: 'Id', ig: 'Ig', is: 'Is' };
  const FUNCS = {
    abs: [1, Math.abs], sqrt: [1, Math.sqrt], exp: [1, Math.exp], ln: [1, Math.log], log: [1, Math.log],
    log10: [1, Math.log10], db: [1, (x) => 20 * Math.log10(Math.abs(x))],
    sin: [1, Math.sin], cos: [1, Math.cos], tan: [1, Math.tan], atan: [1, Math.atan],
    sgn: [1, Math.sign], min: [2, Math.min], max: [2, Math.max],
  };

  function parse(src) {
    let pos = 0;
    const err = (msg) => {
      throw new ExprError(pos < src.length ? `${msg} at “${src.slice(pos, pos + 10)}”` : msg);
    };
    const peek = () => {
      while (pos < src.length && /\s/.test(src[pos])) pos++;
      return src[pos];
    };
    const eat = (c) => (peek() === c ? (pos++, true) : false);

    function expr() {
      let n = term();
      for (;;) {
        const c = peek();
        if (c === '+' || c === '-') { pos++; n = { op: c, a: n, b: term() }; } else return n;
      }
    }
    function term() {
      let n = unary();
      for (;;) {
        const c = peek();
        if (c === '*' || c === '/') { pos++; n = { op: c, a: n, b: unary() }; } else return n;
      }
    }
    function unary() {
      const c = peek();
      if (c === '-') { pos++; return { op: 'neg', a: unary() }; }
      if (c === '+') { pos++; return unary(); }
      return power();
    }
    function power() {
      const base = primary();
      if (peek() === '^') { pos++; return { op: '^', a: base, b: unary() }; }
      return base;
    }
    function primary() {
      const c = peek();
      if (c === undefined) err('Expression ends too early');
      if (eat('(')) {
        const n = expr();
        if (!eat(')')) err('Missing “)”');
        return n;
      }
      const rest = src.slice(pos);
      let m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(rest);
      if (m) {
        pos += m[0].length;
        let v = parseFloat(m[0]);
        const s = /^(meg|Meg|MEG|[TGMkKmuµnpf])(?![A-Za-z0-9_])/.exec(src.slice(pos));
        if (s) { pos += s[0].length; v *= SI[s[1].toLowerCase() === 'meg' ? 'meg' : s[1]]; }
        return { num: v };
      }
      m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
      if (!m) err('Unexpected character');
      pos += m[0].length;
      const name = m[0], lname = name.toLowerCase();
      if (PROBES[lname] && peek() === '(') {
        pos++;
        const close = src.indexOf(')', pos);
        if (close < 0) err('Missing “)”');
        const args = src.slice(pos, close).split(',').map((a) => a.trim());
        pos = close + 1;
        if (args.some((a) => !a)) {
          throw new ExprError(`${PROBES[lname]}( ) needs a name inside, e.g. ${PROBES[lname] === 'V' ? 'V(N1)' : 'I(R1)'}`);
        }
        return { probe: PROBES[lname], args };
      }
      if (peek() === '(') {
        if (!FUNCS[lname] && !AC_FUNCS[lname]) throw new ExprError(`Unknown function “${name}”`);
        pos++;
        const args = [];
        if (!eat(')')) {
          do args.push(expr()); while (eat(','));
          if (!eat(')')) err('Missing “)”');
        }
        const arity = (FUNCS[lname] || AC_FUNCS[lname])[0];
        if (args.length !== arity) {
          throw new ExprError(`${lname}() takes ${arity} argument${arity > 1 ? 's' : ''}`);
        }
        return { fn: lname, args };
      }
      if (lname === 't' || lname === 'time') return { time: true };
      if (lname === 'f' || lname === 'freq') return { freq: true };
      if (lname === 'w' || lname === 'omega') return { omega: true };
      if (lname === 'j') return { imag: true };
      if (lname === 'pi') return { num: Math.PI };
      if (PROBES[lname]) throw new ExprError(`${name} needs a name in parentheses, e.g. ${PROBES[lname] === 'V' ? 'V(N1)' : 'I(R1)'}`);
      throw new ExprError(`Unknown name “${name}” — use V(node) for voltages and I(part) for currents`);
    }

    if (!src.trim()) throw new ExprError('Empty expression');
    const ast = expr();
    if (peek() !== undefined) err('Unexpected text');
    return ast;
  }

  // ---- complex arithmetic ([re, im])
  const cAdd = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const cSub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const cMul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
  const cDiv = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
  const cAbs = (a) => Math.hypot(a[0], a[1]);
  const cLn = (a) => [Math.log(cAbs(a)), Math.atan2(a[1], a[0])];
  const cExp = (a) => { const r = Math.exp(a[0]); return [r * Math.cos(a[1]), r * Math.sin(a[1])]; };
  const cPow = (a, b) => (a[0] === 0 && a[1] === 0 ? [0, 0] : cExp(cMul(b, cLn(a))));
  const DEG = 180 / Math.PI;
  /** name → [arity, fn, unitRule, givesReal] ; unitRule: 'same' keeps the argument's unit. */
  const AC_FUNCS = {
    mag: [1, (a) => [cAbs(a), 0], 'same', true],
    abs: [1, (a) => [cAbs(a), 0], 'same', true],
    db: [1, (a) => [20 * Math.log10(cAbs(a)), 0], 'dB', true],
    ph: [1, (a) => [Math.atan2(a[1], a[0]) * DEG, 0], '°', true],
    phase: [1, (a) => [Math.atan2(a[1], a[0]) * DEG, 0], '°', true],
    re: [1, (a) => [a[0], 0], 'same', true],
    im: [1, (a) => [a[1], 0], 'same', true],
    conj: [1, (a) => [a[0], -a[1]], 'same', false],
    sqrt: [1, (a) => cPow(a, [0.5, 0]), '', false],
    exp: [1, cExp, '', false],
    ln: [1, cLn, '', false],
    log: [1, cLn, '', false],
    log10: [1, (a) => { const l = cLn(a); return [l[0] / Math.LN10, l[1] / Math.LN10]; }, '', false],
  };

  // Unit bookkeeping: null = plain number, '' = dimensionless/mixed, otherwise a unit symbol.
  function mulUnit(a, b) {
    if (a === null) return b;
    if (b === null) return a;
    if ((a === 'V' && b === 'A') || (a === 'A' && b === 'V')) return 'W';
    return '';
  }
  function divUnit(a, b) {
    if (b === null) return a;
    if (a === b) return '';
    if (a === 'V' && b === 'A') return 'Ω';
    return '';
  }

  /**
   * resolver: {
   *   node(name) → node index,               (throws ExprError if unknown)
   *   current(name, kind) → (k) → amps,      kind ∈ I, Ib, Ic, Ie
   *   v(k, node) → volts, time(k) → seconds
   * }
   */
  function compile(ast, R) {
    if ('num' in ast) { const v = ast.num; return { at: () => v, unit: null }; }
    if (ast.time) {
      if (R.noTime) throw new ExprError('t (time) is only available in transient analysis');
      return { at: (k) => R.time(k), unit: 's' };
    }
    if (ast.freq || ast.omega || ast.imag) {
      throw new ExprError(`${ast.imag ? 'j' : ast.freq ? 'f' : 'w'} is only available in AC analysis`);
    }
    if (ast.probe === 'V') {
      if (ast.args.length > 2) throw new ExprError('V( ) takes one node, or two for a difference: V(a, b)');
      const a = R.node(ast.args[0]);
      if (ast.args.length === 1) return { at: (k) => R.v(k, a), unit: 'V' };
      const b = R.node(ast.args[1]);
      return { at: (k) => R.v(k, a) - R.v(k, b), unit: 'V' };
    }
    if (ast.probe) {
      if (ast.args.length !== 1) throw new ExprError(`${ast.probe}( ) takes one part name, e.g. ${ast.probe}(R1)`);
      return { at: R.current(ast.args[0], ast.probe), unit: 'A' };
    }
    if (ast.fn) {
      if (!FUNCS[ast.fn]) throw new ExprError(`${ast.fn}() is only available in AC analysis`);
      const args = ast.args.map((a) => compile(a, R));
      const fn = FUNCS[ast.fn][1];
      const unit = ['abs', 'min', 'max'].includes(ast.fn) ? args[0].unit : ast.fn === 'db' ? 'dB' : '';
      if (args.length === 1) { const a = args[0].at; return { at: (k) => fn(a(k)), unit }; }
      const a = args[0].at, b = args[1].at;
      return { at: (k) => fn(a(k), b(k)), unit };
    }
    if (ast.op === 'neg') { const a = compile(ast.a, R); return { at: (k) => -a.at(k), unit: a.unit }; }
    const A = compile(ast.a, R), B = compile(ast.b, R);
    const a = A.at, b = B.at;
    switch (ast.op) {
      case '+':
      case '-': {
        const unit = A.unit === B.unit ? A.unit : A.unit === null ? B.unit : B.unit === null ? A.unit : '';
        return ast.op === '+' ? { at: (k) => a(k) + b(k), unit } : { at: (k) => a(k) - b(k), unit };
      }
      case '*': return { at: (k) => a(k) * b(k), unit: mulUnit(A.unit, B.unit) };
      case '/': return { at: (k) => a(k) / b(k), unit: divUnit(A.unit, B.unit) };
      case '^': return { at: (k) => Math.pow(a(k), b(k)), unit: A.unit === null && B.unit === null ? null : '' };
      default: throw new ExprError('Bad expression');
    }
  }

  /**
   * AC version of compile(): every value is a complex phasor [re, im]. `real` is true when the
   * result is inherently real (e.g. db(…), ph(…), mag(…)), so it is plotted as-is rather than as
   * magnitude + phase.
   */
  function compileAC(ast, R) {
    if ('num' in ast) { const v = [ast.num, 0]; return { at: () => v, unit: null, real: true }; }
    if (ast.time) throw new ExprError('t (time) is only available in transient analysis — use f for frequency');
    if (ast.freq) return { at: (k) => [R.freq(k), 0], unit: 'Hz', real: true };
    if (ast.omega) return { at: (k) => [2 * Math.PI * R.freq(k), 0], unit: 'rad/s', real: true };
    if (ast.imag) { const v = [0, 1]; return { at: () => v, unit: null, real: false }; }
    if (ast.probe === 'V') {
      if (ast.args.length > 2) throw new ExprError('V( ) takes one node, or two for a difference: V(a, b)');
      const a = R.node(ast.args[0]);
      if (ast.args.length === 1) return { at: (k) => R.v(k, a), unit: 'V', real: false };
      const b = R.node(ast.args[1]);
      return { at: (k) => cSub(R.v(k, a), R.v(k, b)), unit: 'V', real: false };
    }
    if (ast.probe) {
      if (ast.args.length !== 1) throw new ExprError(`${ast.probe}( ) takes one part name, e.g. ${ast.probe}(R1)`);
      return { at: R.current(ast.args[0], ast.probe), unit: 'A', real: false };
    }
    if (ast.fn) {
      const spec = AC_FUNCS[ast.fn];
      if (!spec) throw new ExprError(`${ast.fn}() is not available in AC analysis (use mag, db, ph, re, im, conj, sqrt, exp, ln, log10)`);
      const arg = compileAC(ast.args[0], R);
      const fn = spec[1], a = arg.at;
      const unit = spec[2] === 'same' ? arg.unit : spec[2];
      return { at: (k) => fn(a(k)), unit, real: spec[3] || arg.real };
    }
    if (ast.op === 'neg') {
      const A = compileAC(ast.a, R), a = A.at;
      return { at: (k) => { const v = a(k); return [-v[0], -v[1]]; }, unit: A.unit, real: A.real };
    }
    const A = compileAC(ast.a, R), B = compileAC(ast.b, R);
    const a = A.at, b = B.at, real = A.real && B.real;
    switch (ast.op) {
      case '+':
      case '-': {
        const unit = A.unit === B.unit ? A.unit : A.unit === null ? B.unit : B.unit === null ? A.unit : '';
        return { at: ast.op === '+' ? (k) => cAdd(a(k), b(k)) : (k) => cSub(a(k), b(k)), unit, real };
      }
      case '*': return { at: (k) => cMul(a(k), b(k)), unit: mulUnit(A.unit, B.unit), real };
      case '/': return { at: (k) => cDiv(a(k), b(k)), unit: divUnit(A.unit, B.unit), real };
      case '^': return { at: (k) => cPow(a(k), b(k)), unit: A.unit === null && B.unit === null ? null : '', real };
      default: throw new ExprError('Bad expression');
    }
  }

  /** Name lookups shared by the transient and AC resolvers. */
  function lookups(netlist) {
    const norm = (s) => s.trim().toLowerCase();
    const list = (arr) => (arr.length ? arr.join(', ') : 'none');
    return {
      node(name) {
        if (/^(gnd|0)$/i.test(name.trim())) return 0;
        const info = netlist.nodeInfo.find((n) => norm(n.name) === norm(name));
        if (!info) throw new ExprError(`No node named “${name}”. Nodes: ${list(netlist.nodeInfo.filter((n) => n.node !== 0).map((n) => n.name))}`);
        return info.node;
      },
      part(name, kind) {
        const el = netlist.elements.find((e) => norm(e.comp.name) === norm(name));
        if (!el) throw new ExprError(`No part named “${name}”. Parts: ${list(netlist.elements.map((e) => e.comp.name))}`);
        const three = ['npn', 'pnp', 'nmos', 'pmos'].includes(el.comp.type); // transistors only
        if (kind !== 'I' && !three) throw new ExprError(`${kind}( ) only works on transistors; use I(${el.comp.name})`);
        const mos = el.comp.type === 'nmos' || el.comp.type === 'pmos';
        if (mos && ['Ib', 'Ic', 'Ie'].includes(kind)) throw new ExprError(`${el.comp.name} is a MOSFET — use Id(${el.comp.name}), Ig( ) or Is( )`);
        if (three && !mos && ['Id', 'Ig', 'Is'].includes(kind)) throw new ExprError(`${el.comp.name} is a BJT — use Ic(${el.comp.name}), Ib( ) or Ie( )`);
        return el;
      },
    };
  }

  /** Resolver over a netlist and an AC result (filled in after compiling). */
  function makeResolverAC(netlist, data) {
    const L = lookups(netlist);
    const nn = netlist.numNodes, ne = netlist.elements.length;
    return {
      node: L.node,
      current(name, kind) {
        const idx = L.part(name, kind).index;
        if (kind === 'Ib' || kind === 'Ig') return (k) => [data.IBre[k * ne + idx], data.IBim[k * ne + idx]];
        if (kind === 'Ie' || kind === 'Is') {
          return (k) => [-(data.Ire[k * ne + idx] + data.IBre[k * ne + idx]), -(data.Iim[k * ne + idx] + data.IBim[k * ne + idx])];
        }
        return (k) => [data.Ire[k * ne + idx], data.Iim[k * ne + idx]];
      },
      v: (k, n) => [data.Vre[k * nn + n], data.Vim[k * nn + n]],
      freq: (k) => data.freqs[k],
    };
  }

  /** Resolver over a netlist and a transient result. */
  function makeResolver(netlist, data) {
    const norm = (s) => s.trim().toLowerCase();
    const nodeNames = netlist.nodeInfo.filter((n) => n.node !== 0).map((n) => n.name);
    const partNames = netlist.elements.map((el) => el.comp.name);
    const list = (arr) => (arr.length ? arr.join(', ') : 'none');
    return {
      node(name) {
        if (/^(gnd|0)$/i.test(name.trim())) return 0;
        const info = netlist.nodeInfo.find((n) => norm(n.name) === norm(name));
        if (!info) throw new ExprError(`No node named “${name}”. Nodes: ${list(nodeNames)}`);
        return info.node;
      },
      current(name, kind) {
        const el = netlist.elements.find((e) => norm(e.comp.name) === norm(name));
        if (!el) throw new ExprError(`No part named “${name}”. Parts: ${list(partNames)}`);
        const three = ['npn', 'pnp', 'nmos', 'pmos'].includes(el.comp.type); // transistors only
        if (kind !== 'I' && !three) throw new ExprError(`${kind}( ) only works on transistors; use I(${el.comp.name})`);
        const mos = el.comp.type === 'nmos' || el.comp.type === 'pmos';
        if (mos && ['Ib', 'Ic', 'Ie'].includes(kind)) throw new ExprError(`${el.comp.name} is a MOSFET — use Id(${el.comp.name}), Ig( ) or Is( )`);
        if (three && !mos && ['Id', 'Ig', 'Is'].includes(kind)) throw new ExprError(`${el.comp.name} is a BJT — use Ic(${el.comp.name}), Ib( ) or Ie( )`);
        const ne = netlist.elements.length, idx = el.index; // data arrays are filled in after compiling
        // I = main current (collector / drain); IB = middle terminal (base / gate)
        if (kind === 'Ib' || kind === 'Ig') return (k) => data.IB[k * ne + idx];
        if (kind === 'Ie' || kind === 'Is') return (k) => -(data.I[k * ne + idx] + data.IB[k * ne + idx]);
        return (k) => data.I[k * ne + idx];
      },
      v: (k, n) => data.V[k * netlist.numNodes + n],
      time: (k) => data.times[k],
    };
  }

  CS.expr = { parse, compile, compileAC, makeResolver, makeResolverAC, ExprError, FUNCS, AC_FUNCS };
})(window.CS = window.CS || {});
