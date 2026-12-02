/*
 * SPICE netlist export (.cir) — readable by ngspice, LTspice, PSpice, Xyce…
 *
 * Mapping of this simulator's parts to SPICE:
 *   resistor / capacitor / inductor   R / C / L
 *   DC voltage / DC current           V … DC v  /  I … DC i  (SPICE: current flows n+ → source → n−, same as here)
 *   AC sine                           V … DC 0 AC A SIN(0 A f)   (AC A = sweep excitation for .ac)
 *   NPN / PNP                         Q c b e model;  .model NPN/PNP (IS BF BR [VAF])  — same Ebers–Moll equations
 *   NMOS / PMOS                       M d g s s model W=L;  .model NMOS/PMOS (LEVEL=1 VTO KP LAMBDA) — KP = k
 *   diode / Zener / LED               D a k model;  .model D (IS N [BV IBV NBV]); IS from "Vf at If"
 *   ground, labels                    node 0 / node names
 *
 * Node names: labels keep their (sanitised) names, other nodes are N1, N2…, ground is 0.
 * The layout is embedded as a "*@circuit-sim" comment so a future import can restore the drawing.
 */
(function (CS) {
  'use strict';
  const { types, VT } = CS.components;

  const SUFFIXES = [[1e12, 'T'], [1e9, 'G'], [1e6, 'Meg'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];

  /** SPICE number: 4.7k, 10u, 2.2Meg (note: in SPICE "M" means milli, so mega is "Meg"). */
  function num(v) {
    if (v === 0) return '0';
    if (!isFinite(v)) return '0';
    const a = Math.abs(v);
    const trim = (s) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);
    for (const [m, s] of SUFFIXES) {
      if (a >= m * 0.9999999) return trim((v / m).toPrecision(6)) + s;
    }
    return v.toExponential(5).replace(/\.?0+e/, 'e');
  }

  const sanitize = (s) => String(s || '').trim().replace(/[^A-Za-z0-9_]/g, '_') || 'X';

  /** SPICE element letter for each part type. */
  const LETTER = {
    resistor: 'R', capacitor: 'C', inductor: 'L', vsource: 'V', acsource: 'V', isource: 'I',
    npn: 'Q', pnp: 'Q', nmos: 'M', pmos: 'M', diode: 'D', zener: 'D', led: 'D',
  };

  function diodeIS(c, vf) {
    return c.ifr / (Math.exp(vf / (c.n * VT)) - 1);
  }

  /**
   * Build the netlist text.
   *   circuitJSON — editor.serialize() (components + wires, embedded for a future import)
   *   nl       — CS.netlist.build(circuit)
   *   sim      — { analysis: 'dc'|'tran'|'ac', tStop, dt, start: 'op'|'zero', exprs,
   *                ac: { fStart, fStop, points, sweep: 'dec'|'lin', exprs } }
   *   title    — first-line title
   * Returns { text, warnings }.
   */
  function exportNetlist(circuitJSON, nl, sim = {}, title = 'Circuit Simulator export') {
    const warnings = [];
    const lines = [];
    const units = CS.units;

    // ---- node names (unique, case-insensitive like SPICE)
    const nodeName = new Array(nl.numNodes);
    const used = new Set(['0']);
    nodeName[0] = '0';
    for (let n = 1; n < nl.numNodes; n++) {
      let base = sanitize(nl.nodeInfo[n].name);
      if (base === '0') base = 'N0';
      let name = base, k = 2;
      while (used.has(name.toLowerCase())) name = `${base}_${k++}`;
      used.add(name.toLowerCase());
      nodeName[n] = name;
    }

    // ---- element names (must start with the right letter, unique)
    const usedEl = new Set();
    const elName = (el) => {
      const letter = LETTER[el.comp.type];
      let base = sanitize(el.comp.name);
      if (base[0].toUpperCase() !== letter) base = letter + base;
      let name = base, k = 2;
      while (usedEl.has(name.toLowerCase())) name = `${base}_${k++}`;
      usedEl.add(name.toLowerCase());
      return name;
    };

    // ---- models, de-duplicated by their parameter text
    const models = new Map(); // text → name
    const modelCount = {};
    const model = (prefix, kind, params) => {
      const body = `${kind}(${params})`;
      if (!models.has(body)) {
        modelCount[prefix] = (modelCount[prefix] || 0) + 1;
        models.set(body, `${prefix}${modelCount[prefix]}`);
      }
      return models.get(body);
    };

    const N = (el, t) => nodeName[el.nodes[t]];
    const elementLines = [];
    const notes = [];
    const acOpen = CS.solver.acSourcesToOpen(nl);

    for (const el of nl.elements) {
      const c = el.comp, name = elName(el);
      switch (c.type) {
        case 'resistor':
        case 'capacitor':
        case 'inductor':
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} ${num(c.value)}`);
          break;
        case 'vsource':
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} DC ${num(c.value)}`);
          break;
        case 'isource':
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} DC ${num(c.value)}`);
          break;
        case 'acsource':
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} DC 0 AC ${num(c.value)} SIN(0 ${num(c.value)} ${num(c.freq)})`);
          if (acOpen.has(el)) {
            notes.push(`${name} is in parallel with a DC source or inductor. This simulator leaves it open for DC, but SPICE will report a voltage-source loop.`);
          }
          break;
        case 'npn':
        case 'pnp': {
          const p = [`IS=${num(c.is)}`, `BF=${num(c.value)}`, `BR=${num(c.br)}`];
          if (c.vaf > 0) p.push(`VAF=${num(c.vaf)}`);
          const m = model(c.type === 'npn' ? 'QNPN' : 'QPNP', c.type.toUpperCase(), p.join(' '));
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} ${N(el, 2)} ${m}`);
          break;
        }
        case 'nmos':
        case 'pmos': {
          const vto = c.type === 'nmos' ? c.value : -c.value;
          const m = model(c.type === 'nmos' ? 'NMOD' : 'PMOD', c.type.toUpperCase(),
            `LEVEL=1 VTO=${num(vto)} KP=${num(c.k)} LAMBDA=${num(c.lambda)}`);
          // body tied to source; W = L so that KP·W/L equals this simulator's k
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} ${N(el, 2)} ${N(el, 2)} ${m} W=10u L=10u`);
          break;
        }
        case 'diode':
        case 'led': {
          const m = model(c.type === 'led' ? 'LEDMOD' : 'DMOD', 'D', `IS=${num(diodeIS(c, c.value))} N=${num(c.n)}`);
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} ${m}` +
            (c.type === 'led' ? `   ; LED ${num(c.wl)}nm, Vf=${num(c.value)}V @ ${num(c.ifr)}A, lit above ${num(c.ion)}A` : ''));
          break;
        }
        case 'zener': {
          const p = `IS=${num(diodeIS(c, c.vf))} N=${num(c.n)} BV=${num(c.value)} IBV=${num(c.izt)}` +
            (c.nbv !== 1 ? ` NBV=${num(c.nbv)}` : '');
          const m = model('ZMOD', 'D', p);
          elementLines.push(`${name} ${N(el, 0)} ${N(el, 1)} ${m}`);
          break;
        }
        default:
          warnings.push(`${c.name}: no SPICE equivalent, skipped.`);
      }
    }

    // ---- assemble
    lines.push(`* ${title}`);
    lines.push(`* Exported ${new Date().toISOString().replace('T', ' ').slice(0, 19)} from Circuit Simulator`);
    lines.push('* Node 0 is ground. Labelled nodes keep their label names.');
    if (!nl.hasGround) {
      warnings.push('The circuit has no ground; SPICE needs node 0.');
      lines.push('* WARNING: no ground in this circuit — SPICE requires a node 0.');
    }
    for (const n of notes) lines.push(`* NOTE: ${n}`);
    lines.push('');
    lines.push(...elementLines);
    if (models.size) {
      lines.push('');
      for (const [body, name] of models) lines.push(`.model ${name} ${body}`);
    }
    lines.push('');
    const tStop = units.parseSI(sim.tStop), dt = units.parseSI(sim.dt);
    const tranLine = tStop > 0 && dt > 0
      ? `.tran ${num(dt)} ${num(tStop)}${sim.start === 'zero' ? ' UIC' : ''}`
      : '.tran 10u 10m';
    const ac = sim.ac || {};
    const f1 = units.parseSI(ac.fStart), f2 = units.parseSI(ac.fStop), pts = units.parseSI(ac.points);
    const acLine = f1 > 0 && f2 > f1 && pts >= 1
      ? `.ac ${ac.sweep === 'lin' ? 'lin' : 'dec'} ${Math.round(pts)} ${num(f1)} ${num(f2)}`
      : '.ac dec 50 10 1Meg';
    // The selected analysis is active; the others are left commented out for quick switching.
    const active = sim.analysis === 'tran' ? 'tran' : sim.analysis === 'ac' ? 'ac' : 'op';
    for (const [kind, line] of [['op', '.op'], ['tran', tranLine], ['ac', acLine]]) {
      lines.push(kind === active ? line : `* ${line}`);
      if (kind === active && kind === 'tran' && sim.start === 'zero') {
        lines.push('* UIC: start from zero (no DC operating point), like "Start from: Zero" here.');
      }
    }
    const exprText = active === 'ac' ? ac.exprs : active === 'tran' ? sim.exprs : '';
    const exprs = String(exprText || '').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
    if (exprs.length) {
      lines.push('* Plot expressions used in Circuit Simulator (node names above):');
      for (const e of exprs) lines.push(`*   ${e}`);
    }
    lines.push('');
    // Layout for a future round-trip import (ignored by SPICE: comment line).
    lines.push(`*@circuit-sim ${JSON.stringify(JSON.parse(circuitJSON))}`);
    lines.push('.end');
    lines.push('');
    return { text: lines.join('\n'), warnings, nodeName };
  }

  CS.spice = { exportNetlist, num };
})(window.CS = window.CS || {});
