/*
 * App glue: toolbar, simulation controls, properties panel, results tables,
 * inline value editing, persistence.
 */
(function (CS) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { types } = CS.components;
  const { formatSI, parseSI, formatInput } = CS.units;
  const { CircuitError } = CS.solver;

  const STORAGE_KEY = 'circuit-sim:v1';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const TRACE_COLORS = ['#3b82f6', '#f59e0b', '#10b981', '#ef4444', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'];

  const state = {
    analysis: 'dc',     // 'dc' (live operating point) or 'tran' (run once, plot)
    simActive: false,   // DC results currently shown on the schematic
    result: null,
    netlist: null,
    error: null,
    runPending: false,
    exprs: { tran: '', ac: '', dcsweep: '' },       // plot expressions per analysis
    plots: { tran: null, ac: null, dcsweep: null }, // last plot per analysis
    dcs: { src: '', src2: '' },                     // DC sweep source names
    z: {                                            // R_in / R_out settings (node / part names)
      rin: { node: '', ref: '', remove: null },
      rout: { node: '', ref: '', remove: null },
    },
    zResult: null,
    view: 'circuit',    // schematic view: 'circuit' | 'dc' equivalent | 'ac' equivalent
    eqData: null,       // operating-point info for equivalent circuits (per netlist)
    eqPending: false,
  };

  // ------------------------------------------------------------------ editor
  const editor = new CS.Editor($('canvas'), {
    onChange: () => {
      save();
      updateUndoButtons();
      if (state.simActive) scheduleRun();
      if (state.view !== 'circuit') scheduleEquivalent();
      if (isZMode(state.analysis)) {
        updateZControls();
        if (state.zResult) { state.zResult.stale = true; renderResults(); }
      }
      if (isPlotMode(state.analysis)) {
        if (state.analysis === 'dcsweep') updateSweepSources();
        updateExprNames();
        for (const m of PLOT_MODES) if (state.plots[m]) state.plots[m].stale = true;
        if (state.plots[state.analysis]) $('plot-stale').hidden = false;
      }
      renderProps();
    },
    onSelect: () => { closeInlineEditor(); renderProps(); },
    onHover: (hit, x, y) => updateTooltip(hit, x, y),
    onToolChange: () => { closeInlineEditor(); updateToolbar(); },
    onEditValue: (comp) => openInlineEditor(comp),
    onTypeValue: (comp, ch) => openInlineEditor(comp, ch),
    onPlaced: (comp) => { if (types[comp.type].isLabel) setTimeout(() => openInlineEditor(comp), 0); },
    onKeyBuffer: (buf) => updateToolbar(buf),
  });

  CS.layout.init();
  const plot = new CS.Plot($('plot'));

  // ------------------------------------------------------------------ toolbar
  const SVG_SELECT = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M5 3l14 8-6 1.5L10 19z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  const SVG_WIRE = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 18h8V6h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4" cy="18" r="2" fill="currentColor"/><circle cx="20" cy="6" r="2" fill="currentColor"/></svg>';

  // Toolbar order: passives, sources, controlled sources & op-amp, switch, semiconductors, reference.
  const TOOL_ORDER = [
    'resistor', 'capacitor', 'inductor', 'transformer',
    'vsource', 'acsource', 'isource', 'switch',
    'vcvs', 'vccs', 'ccvs', 'cccs', 'opamp',
    'diode', 'zener', 'led', 'npn', 'pnp', 'nmos', 'pmos',
    'ground', 'label',
  ];
  const TOOLS = [
    { id: 'select', label: 'Select', key: 'S', svg: SVG_SELECT },
    { id: 'wire', label: 'Wire', key: 'W', svg: SVG_WIRE },
    ...TOOL_ORDER.filter((id) => types[id]).map((id) => ({ id, label: types[id].label, key: types[id].shortcut.toUpperCase() })),
  ];

  function buildToolbar() {
    const tb = $('toolbar');
    tb.innerHTML = '';
    TOOLS.forEach((t, i) => {
      if (i === 2) { const hr = document.createElement('div'); hr.className = 'tool-sep'; tb.appendChild(hr); }
      const b = document.createElement('button');
      b.className = 'tool';
      b.dataset.tool = t.id;
      b.title = `${t.label} (type ${t.key})`;
      b.innerHTML = `<span class="tool-icon">${t.svg || '<canvas width="44" height="26"></canvas>'}</span><span class="tool-label">${esc(t.label)}</span><kbd>${t.key}</kbd>`;
      b.addEventListener('click', () => { editor.setTool(t.id); editor.canvas.focus(); });
      tb.appendChild(b);
    });
    drawToolIcons();
    updateToolbar();
  }

  function drawIcon(cv, type, color) {
    const def = types[type];
    const dpr = window.devicePixelRatio || 1;
    const W = 44, H = 26;
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    let s = 9.5;
    const comp = { rot: 0, type, name: 'A' };
    if (type === 'ground') ctx.translate(W / 2, 5);
    else if (type === 'label') ctx.translate(W / 2 - 10, H / 2);
    else if (type === 'opamp') { s = 6.5; ctx.translate(W / 2 - 2 * s, H / 2); }
    else if (def.terminals.length === 3) { s = 5.6; ctx.translate(W / 2 - 1.4 * s, H / 2); }
    else if (def.terminals.length === 4) { s = 5.4; ctx.translate(W / 2 - 2 * s, H / 2); }
    else ctx.translate(W / 2 - 2 * s, H / 2);
    ctx.scale(s, s);
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.lineWidth = 1.6 / s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    def.draw(ctx, comp);
  }

  function drawToolIcons() {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--text').trim();
    document.querySelectorAll('#toolbar .tool').forEach((b) => {
      const cv = b.querySelector('canvas');
      if (cv) drawIcon(cv, b.dataset.tool, color);
    });
  }

  const HINTS = {
    select: 'Click a part, then just type a number to change its value · drag to move · drag from a terminal to wire',
    wire: 'Drag between points, or click to start and click to add corners · Esc / double-click to finish',
    label: 'Click a wire or terminal to attach a label · labels with the same name are connected · GND = ground',
  };

  function updateToolbar(keyBuf) {
    document.querySelectorAll('#toolbar .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === editor.tool));
    if (keyBuf) {
      const matches = TOOLS.filter((t) => t.key.toLowerCase().startsWith(keyBuf)).map((t) => `${t.key} ${t.label}`);
      $('hint').textContent = `Shortcut: ${keyBuf.toUpperCase()}…  (${matches.join(' · ')})`;
      return;
    }
    const def = types[editor.tool];
    $('hint').textContent = HINTS[editor.tool] ||
      (def ? `Click to place ${def.label} · Ctrl/⌘+R to rotate · Esc to finish` : '');
  }

  // ------------------------------------------------------------------ equivalent circuits
  /** DC operating point → small-signal / DC model values for every part (cached per netlist). */
  function eqData() {
    const nl = editor.netlist;
    if (state.eqData && state.eqData.netlist === nl) return state.eqData;
    const infos = new Map(), acOpen = new Set();
    let error = null;
    try {
      checkCircuit(nl);
      const res = CS.solver.dcOperatingPoint(nl);
      const f = res.frames[0];
      for (const el of nl.elements) {
        const inf = CS.equiv.info(el, f.v, f.ti[el.index], res.state);
        if (inf) infos.set(el.comp.id, inf);
      }
      for (const el of res.acOpened) acOpen.add(el.comp.id);
    } catch (e) {
      error = e.message;
    }
    state.eqData = { netlist: nl, infos, acOpen, error };
    return state.eqData;
  }

  const EQ_NOTES = {
    dc: 'DC equivalent — capacitors open, inductors shorted, VAC sources at their DC offset (usually 0 V); transistors and diodes are replaced by their DC models at the operating point.',
    ac: 'AC small-signal equivalent — capacitors shorted, inductors open, DC voltage sources → AC ground, DC current sources → open; transistors and diodes are replaced by their small-signal models.',
  };

  function applyEquivalent() {
    state.eqPending = false;
    const note = $('eq-note');
    if (state.view === 'circuit') {
      editor.setEquivalent(null);
      note.hidden = true;
      return;
    }
    const d = eqData();
    editor.setEquivalent({ mode: state.view, netlist: d.netlist, infos: d.infos, acOpen: d.acOpen });
    note.hidden = false;
    note.classList.toggle('error', !!d.error);
    note.textContent = d.error
      ? `Can't compute the operating point, so transistor and diode values are missing: ${d.error}`
      : EQ_NOTES[state.view];
  }

  function scheduleEquivalent() {
    if (state.eqPending) return;
    state.eqPending = true;
    requestAnimationFrame(() => { applyEquivalent(); renderProps(); });
  }

  function setView(v) {
    state.view = v;
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    applyEquivalent();
    $('props').dataset.for = '';
    renderProps();
  }

  const VIEW_BUTTONS = `<div class="seg" role="group" aria-label="Circuit view">
    <button data-view="circuit">Circuit</button><button data-view="dc">DC equivalent</button><button data-view="ac">AC equivalent</button></div>`;

  /** "Equivalent circuits" section of the Properties panel for one part. */
  function eqSectionHTML(c) {
    const models = CS.equiv.models(c.type);
    let html = '<div class="eq-section"><div class="eq-title">Equivalent circuits</div>';
    if (models) {
      const cur = CS.equiv.modelOf(c);
      html += `<label class="field"><span>Model</span><select id="p-eq-model">${models.map((m) =>
        `<option value="${m.value}"${m.value === cur ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>`;
    }
    html += VIEW_BUTTONS + '<div id="p-eq-desc" class="eq-desc"></div></div>';
    return html;
  }

  function updateEqSection(c) {
    const box = $('p-eq-desc');
    if (!box) return;
    document.querySelectorAll('#props [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
    const d = eqData();
    const inf = d.infos.get(c.id) || null, x = { acOpen: d.acOpen.has(c.id) };
    const list = (mode) => `<ul>${CS.equiv.describe(c, mode, inf, x).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    box.innerHTML = `<b>DC equivalent</b>${list('dc')}<b>AC (small-signal) equivalent</b>${list('ac')}`;
  }

  // ------------------------------------------------------------------ simulation
  function scheduleRun() {
    if (state.runPending) return;
    state.runPending = true;
    requestAnimationFrame(() => { state.runPending = false; if (state.simActive) runSimulation(); });
  }

  function runSimulation() {
    const nl = editor.netlist;
    state.simActive = true;
    state.error = null;
    const t0 = performance.now();
    try {
      checkCircuit(nl);
      const result = CS.solver.dcOperatingPoint(nl);
      state.result = result;
      state.netlist = nl;
      const ms = (performance.now() - t0).toFixed(0);
      const nNodes = nl.numNodes - 1;
      let msg = `DC operating point solved: ${nNodes} node${nNodes === 1 ? '' : 's'}, ${nl.elements.length} components (${ms} ms).`;
      if (result.method === 'source-stepping') msg += ' (Needed source stepping to converge.)';
      const names = (els) => els.map((el) => el.comp.name).join(', ');
      if (result.acShorted.length) msg += ` AC sources ignored (0 V DC, treated as shorts): ${names(result.acShorted)}.`;
      if (result.acOpened.length) msg += ` Left open because they are in parallel with a DC source or inductor: ${names(result.acOpened)}.`;
      if (result.warnings.length) setStatus(result.warnings[0], 'warn');
      else setStatus(msg, 'ok');
    } catch (e) {
      state.result = null;
      state.error = e instanceof CircuitError ? e.message : 'Unexpected error: ' + e.message;
      if (!(e instanceof CircuitError)) console.error(e);
      setStatus(state.error, 'error');
    }
    applyResults();
    updateSimUI();
    renderProps();
  }

  function checkCircuit(nl) {
    if (nl.errors.length) throw new CircuitError(nl.errors[0]);
    for (const el of nl.elements) {
      for (const p of el.def.params) {
        const err = p.validate && p.validate(el.comp[p.key]);
        if (err) throw new CircuitError(`${el.comp.name}: ${err}.`);
      }
    }
  }

  function stopSimulation(quiet) {
    state.simActive = false;
    state.result = null;
    state.error = null;
    editor.setResults(null);
    updateSimUI();
    renderResults();
    renderProps();
    if (!quiet) setStatus('Simulation stopped. Edit freely, then press Run.', 'info');
  }

  // ------------------------------------------------------------------ transient
  const PLOT_MODES = ['tran', 'ac', 'dcsweep'];
  const isPlotMode = (a) => PLOT_MODES.includes(a);

  /** Switch analysis. Leaving DC stops the live run; transient and AC each keep their own
   *  expression list and last plot. */
  function setAnalysis(a, { silent = false } = {}) {
    const prev = state.analysis;
    if (isPlotMode(prev)) state.exprs[prev] = $('tran-exprs').value;
    state.analysis = a;
    $('analysis').value = a;
    const plotMode = isPlotMode(a);
    const zMode = isZMode(a);
    editor.setHighlight(null);
    $('plot-empty').innerHTML = zMode
      ? 'Press <b>Run</b> to plot the impedance against frequency.'
      : 'Write expressions on the left, then press <b>Run</b> (Enter or Ctrl/⌘+Enter).';
    if ((plotMode || zMode) && state.simActive) stopSimulation(true); // switching away from DC stops the live run
    $('tran-panel').hidden = !plotMode && !(zMode && $('z-mode').value === 'sweep');
    $('tran-panel').classList.toggle('plot-only', zMode);
    $('z-settings').hidden = !zMode;
    if (zMode) { state.zResult = null; updateZControls(); plot.clear(); $('plot-empty').hidden = false; }
    $('tran-settings').hidden = a !== 'tran';
    $('ac-settings').hidden = a !== 'ac';
    $('dcs-settings').hidden = a !== 'dcsweep';
    if (a === 'dcsweep') updateSweepSources();
    $('dc-note').hidden = plotMode || zMode;
    $('dc-display').hidden = plotMode || zMode;
    $('dc-legend').hidden = plotMode || zMode;
    if (plotMode) {
      $('tran-exprs').value = state.exprs[a] || '';
      $('tran-exprs').placeholder = a === 'ac' ? 'V(Vo) / V(Vin)\ndb(V(OUT))\nI(R1)'
        : a === 'dcsweep' ? 'I(D1)\nIc(Q1)\nV(OUT)' : 'V(OUT)\nI(R1)\nV(Vin) / V(Vo)';
      showExprErrors([]);
      const last = state.plots[a];
      if (last) plot.setData(last.xs, last.traces, last.opts); else plot.clear();
      $('plot-empty').hidden = !!last;
      $('plot-stale').hidden = !(last && last.stale);
    }
    updateSimUI();
    editor.resize();
    if (plotMode) { plot.resize(); updateExprNames(); }
    if (zMode) plot.resize();
    renderResults();
    $('props').dataset.for = '';
    renderProps();
    save();
    if (!silent) {
      setStatus(a === 'tran' ? 'Transient mode: write expressions such as V(OUT) or I(R1), then press Run.'
        : a === 'ac' ? 'AC sweep mode: write expressions such as V(Vo)/V(Vin), set the frequency range, then press Run.'
        : a === 'dcsweep' ? 'DC sweep mode: pick a DC source to sweep, write expressions such as I(D1) or V(OUT), then press Run.'
        : a === 'rin' ? 'Input resistance: pick the input node and the signal source to remove, then press Run.'
        : a === 'rout' ? 'Output resistance: pick the output node and the load to remove, then press Run.'
          : 'DC mode: press Run to solve the operating point.', 'info');
    }
  }

  function exprLines() {
    return $('tran-exprs').value.split('\n')
      .map((text, i) => ({ text: text.trim(), line: i + 1 }))
      .filter((l) => l.text && !l.text.startsWith('#') && !l.text.startsWith('//'));
  }

  function showExprErrors(errs) {
    $('expr-errors').innerHTML = errs.map((e) => `<div>${esc(e)}</div>`).join('');
  }

  /** Compile every expression line (reporting all errors at once) before any solving. */
  function compileExprs(compileFn, resolver) {
    const lines = exprLines();
    if (!lines.length) {
      throw new CircuitError(state.analysis === 'ac'
        ? 'Add at least one expression to plot, e.g. V(Vo) / V(Vin) or V(OUT).'
        : 'Add at least one expression to plot, e.g. V(OUT) or I(R1).');
    }
    const compiled = [], errs = [];
    for (const l of lines) {
      try {
        compiled.push({ text: l.text, ...compileFn(CS.expr.parse(l.text), resolver) });
      } catch (e) {
        if (!(e instanceof CS.expr.ExprError)) throw e;
        errs.push(`Line ${l.line}: ${e.message}`);
      }
    }
    if (errs.length) {
      showExprErrors(errs);
      throw new CircuitError(errs.length === 1 ? errs[0] : `${errs.length} plot expressions have errors (listed in the plot panel).`);
    }
    return compiled;
  }

  function showPlot(mode, xs, traces, opts) {
    state.plots[mode] = { xs, traces, opts, stale: false };
    plot.setData(xs, traces, opts);
    $('plot-empty').hidden = true;
    $('plot-stale').hidden = true;
  }

  function reportRunError(e) {
    if (e instanceof CircuitError) setStatus(e.message, 'error');
    else { console.error(e); setStatus('Unexpected error: ' + e.message, 'error'); }
  }

  /** Run the transient analysis once, plot the expressions, then stop. */
  function runTransient() {
    const nl = editor.netlist;
    showExprErrors([]);
    try {
      checkCircuit(nl);
      const tStop = parseSI($('t-stop').value), dt = parseSI($('t-step').value);
      if (!(tStop > 0)) throw new CircuitError('Invalid stop time. Use values like 10m (10 ms) or 500u.');
      if (!(dt > 0)) throw new CircuitError('Invalid time step. Use values like 10u (10 µs).');
      const data = {};
      const compiled = compileExprs(CS.expr.compile, CS.expr.makeResolver(nl, data));

      const t0 = performance.now();
      const res = CS.solver.transient(nl, { tStop, dt, start: $('t-start').value });
      Object.assign(data, res);
      const n = res.steps + 1;
      const traces = compiled.map((c, i) => {
        const values = new Float64Array(n);
        for (let k = 0; k < n; k++) values[k] = c.at(k);
        return { label: c.text, unit: c.unit || '', color: TRACE_COLORS[i % TRACE_COLORS.length], values };
      });
      showPlot('tran', res.times, traces, { log: false, unit: 's', symbol: 't', key: 'tran' });
      const ms = (performance.now() - t0).toFixed(0);
      setStatus(`Transient: ${res.steps.toLocaleString()} steps of ${formatSI(dt, 's')} solved in ${ms} ms. Hover the plot to read values.`, 'ok');
    } catch (e) {
      reportRunError(e);
    }
    state.simActive = false;
    updateSimUI();
  }

  /** Continuous phase: remove ±360° jumps between neighbouring points. */
  function unwrapPhase(vals) {
    let prev = NaN, off = 0;
    for (let i = 0; i < vals.length; i++) {
      if (!isFinite(vals[i])) continue;
      let v = vals[i] + off;
      if (isFinite(prev)) {
        while (v - prev > 180) { v -= 360; off -= 360; }
        while (v - prev < -180) { v += 360; off += 360; }
      }
      vals[i] = v;
      prev = v;
    }
    return vals;
  }

  /** Run the AC sweep once and draw a Bode plot (magnitude + phase) of each expression. */
  function runAC() {
    const nl = editor.netlist;
    showExprErrors([]);
    try {
      checkCircuit(nl);
      const fStart = parseSI($('ac-fstart').value), fStop = parseSI($('ac-fstop').value);
      const points = parseSI($('ac-points').value), sweep = $('ac-sweep').value;
      if (!(fStart > 0)) throw new CircuitError('Invalid start frequency. Use values like 10, 1k or 100m.');
      if (!(fStop > 0)) throw new CircuitError('Invalid stop frequency. Use values like 1Meg or 20k.');
      if (!(points >= 1)) throw new CircuitError('Invalid number of points.');
      const data = {};
      const compiled = compileExprs(CS.expr.compileAC, CS.expr.makeResolverAC(nl, data));

      const t0 = performance.now();
      const res = CS.solver.acSweep(nl, { fStart, fStop, points, sweep });
      Object.assign(data, res);
      const n = res.freqs.length, dB = $('ac-mag').value === 'db';
      const traces = [];
      compiled.forEach((c, i) => {
        const color = TRACE_COLORS[i % TRACE_COLORS.length];
        const z = new Array(n);
        for (let k = 0; k < n; k++) z[k] = c.at(k);
        if (c.real) {
          traces.push({ label: c.text, unit: c.unit || '', color, values: Float64Array.from(z, (v) => v[0]) });
          return;
        }
        const mag = Float64Array.from(z, (v) => Math.hypot(v[0], v[1]));
        traces.push(dB
          ? { label: c.text, unit: 'dB', color, values: mag.map((m) => 20 * Math.log10(m)) }
          : { label: `|${c.text}|`, unit: c.unit || '', color, values: mag });
        const ph = unwrapPhase(Float64Array.from(z, (v) => (Math.atan2(v[1], v[0]) * 180) / Math.PI));
        traces.push({ label: `∠ ${c.text}`, unit: '°', color, values: ph, dashed: true });
      });
      showPlot('ac', res.freqs, traces, { log: sweep === 'dec', unit: 'Hz', symbol: 'f', key: 'ac' });
      const ms = (performance.now() - t0).toFixed(0);
      let msg = `AC sweep: ${n.toLocaleString()} points from ${formatSI(fStart, 'Hz')} to ${formatSI(fStop, 'Hz')}, driven by ${res.drivers.join(', ')} (${ms} ms). Hover the plot to read values.`;
      if (res.ignored.length) msg += ` Ignored (in parallel with a DC source/inductor): ${res.ignored.join(', ')}.`;
      setStatus(msg, 'ok');
    } catch (e) {
      reportRunError(e);
    }
    state.simActive = false;
    updateSimUI();
  }

  /** Run whichever plot analysis is selected. */
  // ------------------------------------------------------------------ input / output resistance
  const isZMode = (a) => a === 'rin' || a === 'rout';

  /** Fill the node / reference / remove pickers for the current mode, keeping or guessing choices. */
  function updateZControls() {
    const a = state.analysis;
    if (!isZMode(a)) return;
    const nl = editor.netlist, cfg = state.z[a], rin = a === 'rin';
    const nodes = nl.nodeInfo.filter((n) => n.node !== 0).map((n) => n.name);
    const parts = nl.elements.map((el) => el.comp);
    const opts = (vals, extra = '') => extra + vals.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    $('z-node-label').textContent = rin ? 'Input node' : 'Output node';
    $('z-remove-label').textContent = rin ? 'Remove (the signal source)' : 'Remove (the load)';
    $('z-node').innerHTML = nodes.length ? opts(nodes) : '<option value="">(no nodes yet)</option>';
    $('z-ref').innerHTML = opts(nodes, '<option value="">GND (ground)</option>');
    $('z-remove').innerHTML = '<option value="">Nothing</option>' +
      parts.map((c) => `<option value="${esc(c.name)}">${esc(c.name)} — ${esc(types[c.type].label)}</option>`).join('');
    const nodeOf = (c, t) => { const el = nl.elementByCompId.get(c.id); return el ? nl.nodeInfo[el.nodes[t]].name : null; };
    // sensible defaults: R_in at the VAC "+" node with the VAC removed; R_out at OUT/VO with RL removed
    if (!nodes.includes(cfg.node)) {
      const vac = parts.filter((c) => c.type === 'acsource');
      const outName = nodes.find((n) => /^(v?out|vo|output)$/i.test(n));
      cfg.node = rin ? (vac.length && nodeOf(vac[0], 0)) || nodes[0] || '' : outName || nodes[nodes.length - 1] || '';
      cfg.remove = null;
    }
    if (cfg.remove === null) {
      if (rin) {
        const vac = parts.filter((c) => c.type === 'acsource');
        // the VAC source; otherwise a voltage source sitting right on the input node
        const direct = parts.find((c) => (c.type === 'vsource' || c.type === 'acsource') && nodeOf(c, 0) === cfg.node);
        cfg.remove = vac.length === 1 ? vac[0].name : direct ? direct.name : '';
      } else {
        const load = parts.find((c) => c.type === 'resistor' && /^RL/i.test(c.name) &&
          (nodeOf(c, 0) === cfg.node || nodeOf(c, 1) === cfg.node));
        cfg.remove = load ? load.name : '';
      }
    }
    $('z-node').value = cfg.node;
    $('z-ref').value = nodes.includes(cfg.ref) ? cfg.ref : '';
    $('z-remove').value = parts.some((c) => c.name === cfg.remove) ? cfg.remove : '';
    $('z-sweep').hidden = $('z-mode').value !== 'sweep';
    $('z-help').textContent = (rin
      ? 'R_in = v_test / i_test with a 1 A test current into the input node. The chosen signal source is taken out (its series resistance goes with it), all other sources are zeroed.'
      : 'R_out = v_test / i_test with a 1 A test current into the output node. All independent sources are zeroed (voltage → short, current → open); the chosen load is taken out.') +
      ' Transistors and diodes use their small-signal models at the DC operating point.';
  }

  const fmtZ = (v) => (!isFinite(v) || Math.abs(v) > 1e12 ? '∞ (open — no small-signal path)' : formatSI(v, 'Ω', 4, 1e-6));

  function renderZResult() {
    const box = $('results'), r = state.zResult, name = state.analysis === 'rin' ? 'R_in' : 'R_out';
    if (!r) {
      box.innerHTML = `<p class="muted">Pick the ${state.analysis === 'rin' ? 'input' : 'output'} node, then press <b>Run</b> (or Enter) to compute ${name}.</p>`;
      return;
    }
    const imag = Math.abs(r.z[1]) > 1e-6 * Math.max(1, Math.abs(r.z[0]));
    box.innerHTML = `<div class="muted small">${esc(name)} at node <b>${esc(r.node)}</b>${r.ref ? ` (vs ${esc(r.ref)})` : ''}, mid-band</div>
      <div class="z-result">${esc(fmtZ(r.z[0]))}${imag ? `<small>${esc(formatSI(r.z[1], 'Ω', 3))} imaginary</small>` : ''}</div>
      <ul class="z-details">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      ${r.stale ? '<p class="small" style="color:var(--warn)">The circuit changed — press Run to update.</p>' : ''}`;
  }

  /** Compute R_in / R_out (always mid-band; plus |Z| and phase vs frequency when sweeping). */
  function runZ() {
    const a = state.analysis, nl = editor.netlist, cfg = state.z[a], rin = a === 'rin';
    try {
      checkCircuit(nl);
      updateZControls();
      const find = (n) => nl.nodeInfo.find((i) => i.name === n);
      const node = find($('z-node').value);
      if (!node) throw new CircuitError(`Pick the ${rin ? 'input' : 'output'} node.`);
      const ref = $('z-ref').value ? find($('z-ref').value) : nl.nodeInfo[0];
      const removeEl = $('z-remove').value ? nl.elements.find((el) => el.comp.name === $('z-remove').value) : null;
      const remove = new Set(removeEl ? [removeEl] : []);
      const t0 = performance.now();
      const mid = CS.solver.impedance(nl, { node: node.node, ref: ref.node, remove, midband: true });
      const notes = [];
      if (removeEl) notes.push(`${removeEl.comp.name} removed (${rin ? 'signal source' : 'load'}).`);
      else if (rin && nl.elements.some((el) => el.comp.type === 'acsource')) notes.push('Nothing removed — if a source drives this node directly, R_in measures the source instead (pick it under Remove).');
      notes.push('Independent sources zeroed: voltage sources → shorts, current sources → opens.');
      notes.push('Mid-band: capacitors shorted, inductors open, device capacitances ignored.');
      const nonlin = nl.elements.filter((el) => el.def.nonlinear).map((el) => el.comp.name);
      if (nonlin.length) notes.push(`Small-signal models at the DC operating point for ${nonlin.join(', ')}.`);
      state.zResult = { z: mid.z[0], node: node.name, ref: ref.node ? ref.name : '', notes, stale: false };
      state.error = null;
      editor.setHighlight({ node: node.node });
      let msg = `${rin ? 'R_in' : 'R_out'} at ${node.name} = ${fmtZ(mid.z[0][0])} (mid-band)`;
      if ($('z-mode').value === 'sweep') {
        const freqs = CS.solver.sweepFrequencies({ fStart: parseSI($('z-fstart').value), fStop: parseSI($('z-fstop').value), points: parseSI($('z-points').value), sweep: 'dec' });
        const sw = CS.solver.impedance(nl, { node: node.node, ref: ref.node, remove, midband: false, freqs });
        const label = `${rin ? 'Z_in' : 'Z_out'} at ${node.name}`;
        const mag = Float64Array.from(sw.z, (z) => Math.hypot(z[0], z[1]));
        const ph = unwrapPhase(Float64Array.from(sw.z, (z) => (Math.atan2(z[1], z[0]) * 180) / Math.PI));
        $('tran-panel').hidden = false;
        plot.resize();
        plot.setData(sw.freqs, [
          { label: `|${label}|`, unit: 'Ω', color: TRACE_COLORS[0], values: mag },
          { label: `∠ ${label}`, unit: '°', color: TRACE_COLORS[0], values: ph, dashed: true },
        ], { log: true, unit: 'Hz', symbol: 'f', key: state.analysis });
        $('plot-empty').hidden = true;
        $('plot-stale').hidden = true;
        msg += `; swept ${freqs.length} frequencies`;
      }
      setStatus(`${msg} in ${(performance.now() - t0).toFixed(0)} ms.`, 'ok');
    } catch (e) {
      state.zResult = null;
      reportRunError(e);
    }
    renderResults();
  }

  // ------------------------------------------------------------------ DC sweep
  const sweepable = () => editor.netlist.elements.filter((el) => el.comp.type === 'vsource' || el.comp.type === 'isource');

  /** Fill the two source dropdowns (by part name) and keep the current choices. */
  function updateSweepSources() {
    const els = sweepable();
    const opt = (el) => `<option value="${esc(el.comp.name)}">${esc(el.comp.name)} — ${el.comp.type === 'vsource' ? 'DC voltage' : 'DC current'} (now ${esc(formatSI(el.comp.value, el.comp.type === 'vsource' ? 'V' : 'A', 3))})</option>`;
    const s1 = $('dcs-src'), s2 = $('dcs-src2');
    s1.innerHTML = els.length ? els.map(opt).join('') : '<option value="">(add a DC voltage or current source)</option>';
    s2.innerHTML = '<option value="">None</option>' + els.map(opt).join('');
    if (els.some((el) => el.comp.name === state.dcs.src)) s1.value = state.dcs.src;
    else if (els.length) state.dcs.src = s1.value = els[0].comp.name;
    s2.value = els.some((el) => el.comp.name === state.dcs.src2) && state.dcs.src2 !== state.dcs.src ? state.dcs.src2 : '';
    state.dcs.src2 = s2.value;
    $('dcs-second').hidden = !s2.value;
  }

  /** Run the DC sweep once and plot each expression against the swept source. */
  function runDCSweep() {
    const nl = editor.netlist;
    showExprErrors([]);
    try {
      checkCircuit(nl);
      updateSweepSources();
      const find = (name) => sweepable().find((el) => el.comp.name === name);
      const el1 = find($('dcs-src').value);
      if (!el1) throw new CircuitError('Pick a DC voltage or current source to sweep (add one to the circuit first).');
      const vals = (a, b, c) => CS.solver.sweepValues(parseSI($(a).value), parseSI($(b).value), parseSI($(c).value));
      const inner = { el: el1, values: vals('dcs-start', 'dcs-stop', 'dcs-step') };
      const el2 = $('dcs-src2').value ? find($('dcs-src2').value) : null;
      if (el2 === el1) throw new CircuitError('The second source must be different from the swept one.');
      const outer = el2 ? { el: el2, values: vals('dcs-start2', 'dcs-stop2', 'dcs-step2') } : null;

      const data = {};
      const resolver = { ...CS.expr.makeResolver(nl, data), noTime: true };
      const compiled = compileExprs(CS.expr.compile, resolver);
      const t0 = performance.now();
      const res = CS.solver.dcSweep(nl, { inner, outer });
      const n = res.x.length, traces = [];
      const unitOf = (el) => (el.comp.type === 'vsource' ? 'V' : 'A');
      res.runs.forEach((run, o) => {
        Object.assign(data, run, { times: res.x });
        compiled.forEach((c, i) => {
          const values = new Float64Array(n);
          for (let k = 0; k < n; k++) values[k] = c.at(k);
          const tag = outer ? `  (${el2.comp.name} = ${formatSI(res.outer[o], unitOf(el2), 3)})` : '';
          traces.push({
            label: c.text + tag, unit: c.unit || '', values,
            color: TRACE_COLORS[(outer ? o : i) % TRACE_COLORS.length], dashed: !!outer && i > 0,
          });
        });
      });
      showPlot('dcsweep', res.x, traces, { log: false, unit: unitOf(el1), symbol: el1.comp.name, key: 'dcsweep' });
      const ms = (performance.now() - t0).toFixed(0);
      setStatus(`DC sweep of ${el1.comp.name}: ${n.toLocaleString()} points` +
        (outer ? ` × ${res.outer.length} values of ${el2.comp.name}` : '') + ` solved in ${ms} ms. Hover the plot to read values.`, 'ok');
    } catch (e) {
      reportRunError(e);
    }
    state.simActive = false;
    updateSimUI();
  }

  function runPlot() {
    if (state.analysis === 'ac') runAC();
    else if (state.analysis === 'dcsweep') runDCSweep();
    else runTransient();
  }

  function addExpr(text) {
    const ta = $('tran-exprs');
    const lines = ta.value.split('\n').map((l) => l.trim());
    if (!lines.some((l) => l.toLowerCase() === text.toLowerCase())) {
      ta.value = (ta.value.trim() ? ta.value.replace(/\s*$/, '') + '\n' : '') + text;
      state.exprs[state.analysis] = ta.value;
      save();
    }
    setStatus(`Added ${text} to the plot list. Press Run to plot.`, 'info');
  }

  /** Clickable chips listing the node and part names that can be used in expressions. */
  function updateExprNames() {
    const nl = editor.netlist;
    const nodes = nl.nodeInfo.filter((n) => n.node !== 0).map((n) => `V(${n.name})`);
    const parts = nl.elements.map((el) => `I(${el.comp.name})`);
    $('expr-names').innerHTML = [...nodes, ...parts]
      .map((t) => `<button class="expr-chip" data-expr="${esc(t)}">${esc(t)}</button>`).join('') || '<span class="muted">add parts first</span>';
  }

  function frame() {
    return state.result ? state.result.frames[0] : null;
  }

  function applyResults() {
    const r = state.result;
    if (!r) { editor.setResults(null); renderResults(); return; }
    const f = frame();
    const wireI = CS.netlist.computeWireCurrents(state.netlist, f.ti);
    editor.setResults({ netlist: state.netlist, v: f.v, i: f.i, ti: f.ti, wireI, vmax: r.vmax, imax: r.imax });
    renderResults();
  }

  // ------------------------------------------------------------------ UI updates
  function setStatus(msg, kind = 'info') {
    const el = $('status-msg');
    el.textContent = msg;
    el.title = msg;
    el.className = 'status-' + kind;
  }

  function updateSimUI() {
    const run = $('btn-run');
    const live = state.analysis === 'dc' && state.simActive;
    run.textContent = live ? '■ Stop' : '▶ Run';
    run.classList.toggle('running', live);
    run.title = state.analysis === 'tran' ? 'Run the transient analysis and plot (Enter)'
      : isZMode(state.analysis) ? 'Compute the resistance (Enter)'
      : state.analysis === 'ac' ? 'Run the AC sweep and plot (Enter)'
        : state.analysis === 'dcsweep' ? 'Run the DC sweep and plot (Enter)' : 'Run / stop simulation (Enter)';
  }

  function run() {
    if (isZMode(state.analysis)) runZ();
    else if (isPlotMode(state.analysis)) runPlot();
    else if (state.simActive) stopSimulation();
    else runSimulation();
  }

  function updateUndoButtons() {
    $('btn-undo').disabled = !editor.undoStack.length;
    $('btn-redo').disabled = !editor.redoStack.length;
  }

  function resultsAvailable() {
    return state.result && editor.resultsValid();
  }

  function renderResults() {
    const box = $('results');
    if (state.error) {
      box.innerHTML = `<div class="error-box">${esc(state.error)}</div>`;
      return;
    }
    if (isZMode(state.analysis)) { renderZResult(); return; }
    if (isPlotMode(state.analysis)) {
      box.innerHTML = `<p class="muted">${{ ac: 'AC sweep', dcsweep: 'DC sweep', tran: 'Transient' }[state.analysis]} results are shown as plots below the schematic. Switch to <b>DC operating point</b> to see live voltages and currents on the circuit.</p>`;
      return;
    }
    if (!resultsAvailable()) {
      box.innerHTML = `<p class="muted">Press <b>Run</b> (or Enter) to solve the circuit. Results update live as you edit.</p>`;
      return;
    }
    const nl = state.netlist, f = frame();
    let html = '<table class="tbl"><thead><tr><th>Node</th><th class="num">Voltage</th></tr></thead><tbody>';
    for (const info of nl.nodeInfo) {
      if (info.node === 0) continue;
      html += `<tr data-node="${info.node}"><td>${esc(info.name)}</td><td class="num">${formatSI(f.v[info.node], 'V', 4, 1e-9)}</td></tr>`;
    }
    html += '</tbody></table>';
    html += '<table class="tbl"><thead><tr><th>Part</th><th class="num">V</th><th class="num">I</th><th class="num">P</th></tr></thead><tbody>';
    for (const el of nl.elements) {
      const ti = f.ti[el.index];
      const [v, i] = el.def.tableVI(el, f.v, ti);
      html += `<tr data-comp="${esc(el.comp.id)}"><td>${esc(el.comp.name)}</td><td class="num">${formatSI(v, 'V', 3, 1e-9)}</td><td class="num">${formatSI(i, 'A', 3, 1e-12)}</td><td class="num">${formatSI(power(el, f), 'W', 3, 1e-12)}</td></tr>`;
    }
    html += '</tbody></table>';
    html += '<p class="muted small">Two-terminal parts: V and I from the first terminal (+ for sources) to the second. Transistors: V = V<sub>CE</sub>, I = I<sub>C</sub>. P &gt; 0 means the part absorbs power; P &lt; 0 means it delivers power.</p>';
    box.innerHTML = html;
  }

  /** Power absorbed by any part: Σ V(terminal) · I(into terminal). */
  function power(el, f) {
    const ti = f.ti[el.index];
    return el.nodes.reduce((p, n, t) => p + f.v[n] * ti[t], 0);
  }

  // Results-table hover → highlight on canvas; click → select.
  $('results').addEventListener('mouseover', (e) => {
    const tr = e.target.closest('tr');
    if (!tr) return;
    if (tr.dataset.node) editor.setHighlight({ node: +tr.dataset.node });
    else if (tr.dataset.comp) editor.setHighlight({ compId: tr.dataset.comp });
  });
  $('results').addEventListener('mouseleave', () => editor.setHighlight(null));
  $('results').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-comp]');
    if (tr) editor.select([tr.dataset.comp]);
  });

  // ------------------------------------------------------------------ properties panel
  function renderProps() {
    const box = $('props');
    const { comps, wires } = editor.getSelected();
    if (comps.length === 1 && wires.length === 0) {
      const c = comps[0], def = types[c.type];
      const key = `${c.id}|${c.type}|${state.analysis}|${c.eq || ''}|${c.closed ? 1 : 0}`;
      if (box.dataset.for === key) {
        updateEqSection(c);
        // Same part still shown: refresh values in place so focus/caret survive.
        const sync = (id, v) => { const el = $(id); if (el && document.activeElement !== el) { el.value = v; el.classList.remove('invalid'); } };
        sync('p-name', c.name);
        for (const p of def.params) sync('p-param-' + p.key, p.options ? c[p.key] : formatInput(c[p.key]));
        updatePropResults();
        return;
      }
      box.dataset.for = key;
      const sub = def.isLabel ? 'Net label' : def.noValue ? 'Reference node (0 V)' : esc(c.name);
      let html = `<div class="prop-head"><canvas id="p-icon"></canvas><div><div class="prop-title">${esc(def.label)}</div><div class="muted small">${sub}</div></div></div>`;
      if (!def.noValue || def.isLabel) {
        html += `<label class="field"><span>${def.isLabel ? 'Node name' : 'Name'}</span><input id="p-name" type="text" value="${esc(c.name)}" spellcheck="false" autocomplete="off"></label>`;
      }
      if (def.isLabel) {
        html += `<p class="muted small">Every label with the same name is the same node (no wire needed), and the node uses this name in the results. Name a label <b>GND</b> to connect it to ground.</p>`;
      }
      for (const p of def.params) {
        if (p.options) { // choice parameter → dropdown
          html += `<label class="field"><span>${esc(p.label)}</span><select id="p-param-${p.key}" data-key="${p.key}">${p.options.map((o) =>
            `<option value="${esc(o.value)}"${o.value === c[p.key] ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
          continue;
        }
        const stepBtns = p.inline !== false;
        html += `<label class="field"><span>${esc(p.label)}</span>
          <div class="value-row">${stepBtns ? `<button class="step" data-key="${p.key}" data-dir="-1" title="Previous value">−</button>` : ''}
          <input id="p-param-${p.key}" data-key="${p.key}" type="text" value="${esc(formatInput(c[p.key]))}" spellcheck="false" autocomplete="off">
          <span class="unit">${esc(p.unit)}</span>
          ${stepBtns ? `<button class="step" data-key="${p.key}" data-dir="1" title="Next value">+</button>` : ''}</div></label>`;
      }
      if (def.params.length) {
        html += `<p class="muted small">Tip: with a part selected, just start typing a number on the canvas. Prefixes work: 4.7k, 10u, 2.2M, 100n. +/−, ↑/↓ or scroll step through standard values.</p>`;
      }
      if (c.type === 'switch') {
        html += `<div class="btn-row"><button id="p-toggle" class="primary">${c.closed ? 'Open the switch' : 'Close the switch'}</button></div>
          <p class="muted small">Tip: click the switch on the canvas to flip it. With a live DC run, results update instantly.</p>`;
      }
      html += `<div class="btn-row"><button id="p-rotate">⟳ Rotate (Ctrl/⌘+R)</button><button id="p-delete" class="danger">Delete</button></div>`;
      const plotExprs = isPlotMode(state.analysis) ? plotExprsFor(c) : [];
      if (plotExprs.length) {
        html += `<div class="btn-row">${plotExprs.map((t) => `<button class="p-plot" data-expr="${esc(t)}">Plot ${esc(t)}</button>`).join('')}</div>`;
      }
      html += `<div id="p-results"></div>`;
      if (!def.noValue) html += eqSectionHTML(c);
      box.innerHTML = html;
      box.querySelectorAll('.p-plot').forEach((b) => { b.onclick = () => addExpr(b.dataset.expr); });
      box.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => setView(b.dataset.view); });
      if ($('p-eq-model')) $('p-eq-model').onchange = () => editor.updateComponent(c.id, { eq: $('p-eq-model').value });
      updateEqSection(c);
      const color = getComputedStyle(document.documentElement).getPropertyValue('--text').trim();
      drawIcon($('p-icon'), c.type, color);
      $('p-rotate').onclick = () => editor.rotateSelection();
      $('p-delete').onclick = () => editor.deleteSelection();
      if ($('p-toggle')) $('p-toggle').onclick = () => editor.toggleSwitch(c.id);
      bindInputs(c.id, def);
      updatePropResults();
      return;
    }
    box.dataset.for = '';
    if (wires.length === 1 && comps.length === 0) {
      const n = editor.netlist.pointNode.get(`${wires[0].x1},${wires[0].y1}`);
      const nodeExpr = isPlotMode(state.analysis) && n ? `V(${editor.netlist.nodeInfo[n].name})` : null;
      box.innerHTML = `<div class="prop-title">Wire</div><div id="p-results"></div>
        <div class="btn-row">${nodeExpr ? `<button id="p-plot-node">Plot ${esc(nodeExpr)}</button>` : ''}<button id="p-delete" class="danger">Delete</button></div>`;
      $('p-delete').onclick = () => editor.deleteSelection();
      if (nodeExpr) $('p-plot-node').onclick = () => addExpr(nodeExpr);
      updatePropResults();
      return;
    }
    if (comps.length + wires.length > 1) {
      box.innerHTML = `<div class="prop-title">${comps.length + wires.length} items selected</div>
        <p class="muted small">Drag to move them together. Ctrl/⌘+R rotates components.</p>
        <div class="btn-row"><button id="p-rotate">⟳ Rotate</button><button id="p-delete" class="danger">Delete</button></div>`;
      $('p-rotate').onclick = () => editor.rotateSelection();
      $('p-delete').onclick = () => editor.deleteSelection();
      return;
    }
    box.innerHTML = `<p class="muted">Nothing selected. Pick a part from the left toolbar (or type its shortcut) and click on the grid to place it. Select a part and type a number to set its value.</p>`;
  }

  /** Expressions offered by the Properties panel's "Plot" buttons in transient mode. */
  function plotExprsFor(c) {
    const nl = editor.netlist;
    if (types[c.type].isLabel) {
      const [x, y] = CS.components.terminalPositions(c)[0];
      const n = nl.pointNode.get(`${x},${y}`);
      return n ? [`V(${nl.nodeInfo[n].name})`] : [];
    }
    const el = nl.elementByCompId.get(c.id);
    if (!el) return [];
    if (c.type === 'nmos' || c.type === 'pmos') return [`Id(${c.name})`];
    if (c.type === 'npn' || c.type === 'pnp') return [`Ic(${c.name})`, `Ib(${c.name})`];
    return [`I(${c.name})`];
  }

  /** Parse and validate one parameter value. Returns { v } or { err }. */
  function checkParam(p, text) {
    const v = parseSI(text);
    if (!isFinite(v)) return { err: 'Not a number — try e.g. 4.7k, 10u, 2.2M' };
    const err = p.validate ? p.validate(v) : null;
    return err ? { err: err[0].toUpperCase() + err.slice(1) } : { v };
  }

  function checkName(def, text) {
    const n = (text || '').trim();
    if (!n) return { err: 'Name cannot be empty' };
    if (def.isLabel && !/^[A-Za-z0-9_+\-.]+$/.test(n)) return { err: 'Use letters, digits, _ + - . only' };
    return { v: n };
  }

  function bindInputs(id, def) {
    const comp = () => editor.getComp(id) || {};
    for (const p of def.params) {
      const inp = $('p-param-' + p.key);
      if (p.options) {
        inp.addEventListener('change', () => { if (inp.value !== comp()[p.key]) editor.updateComponent(id, { [p.key]: inp.value }); });
        continue;
      }
      const apply = (text) => {
        const r = checkParam(p, text);
        inp.classList.toggle('invalid', !!r.err);
        inp.title = r.err || '';
        if (r.err) return false;
        if (r.v !== comp()[p.key]) editor.updateComponent(id, { [p.key]: r.v });
        inp.value = formatInput(r.v);
        return true;
      };
      const step = (dir) => apply(String(p.step(comp()[p.key], dir)));
      inp.addEventListener('change', () => apply(inp.value));
      inp.addEventListener('input', () => inp.classList.toggle('invalid', !!checkParam(p, inp.value).err));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); }
        if (e.key === 'Enter') inp.blur();
        if (e.key === 'Escape') { inp.value = formatInput(comp()[p.key]); inp.classList.remove('invalid'); inp.blur(); }
      });
      inp.addEventListener('wheel', (e) => { e.preventDefault(); step(e.deltaY < 0 ? 1 : -1); }, { passive: false });
      document.querySelectorAll(`#props .step[data-key="${p.key}"]`).forEach((b) => b.addEventListener('click', () => step(+b.dataset.dir)));
    }
    const name = $('p-name');
    if (!name) return;
    name.addEventListener('change', () => {
      const r = checkName(def, name.value);
      name.classList.toggle('invalid', !!r.err);
      name.title = r.err || '';
      if (r.err) return;
      if (r.v !== comp().name) editor.updateComponent(id, { name: r.v });
    });
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') name.blur();
      if (e.key === 'Escape') { name.value = comp().name; name.classList.remove('invalid'); name.blur(); }
    });
  }

  function updatePropResults() {
    const box = $('p-results');
    if (!box) return;
    if (!resultsAvailable()) { box.innerHTML = ''; return; }
    const f = frame(), nl = state.netlist;
    const { comps, wires } = editor.getSelected();
    let rows = [];
    if (comps.length === 1) {
      const c = comps[0];
      const el = nl.elementByCompId.get(c.id);
      if (el && el.def.readout) {
        rows = el.def.readout(el, f.v, f.ti[el.index]);
        rows.push(['Power', formatSI(power(el, f), 'W', 4, 1e-12)]);
      } else if (el) {
        const [v, i] = el.def.tableVI(el, f.v, f.ti[el.index]);
        const p = power(el, f);
        rows = [
          ['Voltage across', formatSI(v, 'V', 4, 1e-9)],
          ['Current through', formatSI(i, 'A', 4, 1e-12)],
          [p < -1e-15 ? 'Power delivered' : 'Power absorbed', formatSI(Math.abs(p), 'W', 4, 1e-12)],
          ['Nodes', `${nl.nodeInfo[el.nodes[0]].name} → ${nl.nodeInfo[el.nodes[1]].name}`],
        ];
      } else if (types[c.type].isLabel) {
        const [x, y] = CS.components.terminalPositions(c)[0];
        const n = nl.pointNode.get(`${x},${y}`);
        if (n !== undefined) rows = [['Node', nl.nodeInfo[n].name], ['Voltage', formatSI(f.v[n], 'V', 4, 1e-9)]];
      }
    } else if (wires.length === 1) {
      const n = nl.pointNode.get(`${wires[0].x1},${wires[0].y1}`);
      if (n !== undefined) rows = [['Node', nl.nodeInfo[n].name], ['Voltage', formatSI(f.v[n], 'V', 4, 1e-9)]];
    }
    box.innerHTML = rows.length
      ? `<div class="readout">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>`
      : '';
  }

  // ------------------------------------------------------------------ inline editor (on canvas)
  let inline = null;

  /**
   * Small editor next to the part. For parts it edits the inline parameters (β for transistors,
   * amplitude + frequency for VAC...); for labels it edits the node name.
   * `firstChar` is the key the user started typing with.
   */
  function openInlineEditor(comp, firstChar) {
    closeInlineEditor();
    const def = types[comp.type];
    const fields = def.isLabel
      ? [{ key: 'name', label: 'Node name', unit: '', isName: true }]
      : def.params.filter((p) => p.inline !== false);
    if (!fields.length) return;
    const box = document.createElement('div');
    box.className = 'inline-edit';
    const fmt = (f) => (f.isName ? comp.name : formatInput(comp[f.key]));
    box.innerHTML = `<div class="ie-row"><b>${esc(def.isLabel ? 'Label' : comp.name)}</b>${fields.map((f) => `
      <label title="${esc(f.label)}">${fields.length > 1 || f.short ? `<span class="ie-label">${esc(f.short || f.label)}</span>` : ''}
        <input data-key="${f.key}" type="text" spellcheck="false" autocomplete="off" value="${esc(fmt(f))}" class="${f.isName ? 'ie-name' : ''}">
        ${f.unit ? `<span class="unit">${esc(f.unit)}</span>` : ''}</label>`).join('')}</div>
      <div class="ie-hint">Enter to apply · Esc to cancel${fields.length > 1 ? ' · Tab / space for next field' : ''}</div>
      <div class="ie-error" hidden></div>`;
    const wrap = document.querySelector('.canvas-wrap');
    wrap.appendChild(box);
    const [sx, sy] = editor.screenPosOf(comp);
    const bw = box.offsetWidth, bh = box.offsetHeight;
    box.style.left = Math.max(8, Math.min(sx + 24, wrap.clientWidth - bw - 8)) + 'px';
    box.style.top = Math.max(8, Math.min(sy + 24, wrap.clientHeight - bh - 8)) + 'px';

    const inputs = [...box.querySelectorAll('input')];
    const errBox = box.querySelector('.ie-error');
    inline = { box, id: comp.id };

    const commit = () => {
      const props = {};
      for (const inp of inputs) {
        const f = fields.find((q) => q.key === inp.dataset.key);
        const r = f.isName ? checkName(def, inp.value) : checkParam(f, inp.value);
        if (r.err) {
          inp.classList.add('invalid');
          errBox.textContent = r.err;
          errBox.hidden = false;
          inp.focus();
          return false;
        }
        if (r.v !== comp[f.key]) props[f.key] = r.v;
      }
      closeInlineEditor();
      if (Object.keys(props).length) editor.updateComponent(comp.id, props);
      return true;
    };

    inputs.forEach((inp, i) => {
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { e.preventDefault(); closeInlineEditor(); }
        else if ((e.key === ' ' || e.key === ',') && i < inputs.length - 1) {
          e.preventDefault();
          inputs[i + 1].focus();
          inputs[i + 1].select();
        }
      });
      inp.addEventListener('input', () => { inp.classList.remove('invalid'); errBox.hidden = true; });
    });
    // Clicking elsewhere applies the edit if it is valid, otherwise discards it.
    box.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!inline || inline.box !== box || box.contains(document.activeElement)) return;
        if (!commit()) closeInlineEditor();
      }, 0);
    });

    const first = inputs[0];
    first.focus();
    if (firstChar) { first.value = firstChar; first.setSelectionRange(1, 1); }
    else first.select();
  }

  function closeInlineEditor() {
    if (!inline) return;
    const b = inline.box;
    inline = null;
    b.remove();
    editor.canvas.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ tooltip
  function updateTooltip(hit, x, y) {
    const tip = $('tooltip');
    if (!hit || hit.kind === 'wireEnd') { tip.hidden = true; return; }
    const R = resultsAvailable() ? editor.results : null;
    let html = '';
    if (hit.comp) {
      const c = hit.comp, def = types[c.type];
      if (hit.kind === 'terminal') {
        const tn = def.terminalNames ? ` (${def.terminalNames[hit.index]})` : '';
        html = `<b>${esc(c.name || def.label)}</b> terminal ${hit.index + 1}${tn}<div class="muted">Drag to draw a wire</div>`;
      } else if (def.isLabel) {
        html = `<b>Label ${esc(c.name)}</b><div class="muted">Same name = same node</div>`;
      } else if (def.noValue) {
        html = `<b>Ground</b> · 0 V reference`;
      } else {
        html = `<b>${esc(c.name)}</b> ${esc(def.label)} · ${esc(def.summary(c))}`;
        const el = R && R.netlist.elementByCompId.get(c.id);
        if (el) {
          const f = { v: R.v, ti: R.ti };
          if (el.def.readout) {
            html += el.def.readout(el, R.v, R.ti[el.index]).map(([k, v]) => `<div>${esc(k)}: ${esc(v)}</div>`).join('');
          } else {
            const [v, i] = el.def.tableVI(el, R.v, R.ti[el.index]);
            html += `<div>V = ${formatSI(v, 'V', 4, 1e-9)}</div><div>I = ${formatSI(i, 'A', 4, 1e-12)}</div><div>P = ${formatSI(power(el, f), 'W', 4, 1e-12)}</div>`;
          }
        }
      }
    } else if (hit.kind === 'wire') {
      if (!R) { tip.hidden = true; return; }
      const name = R.netlist.nodeInfo[hit.node].name;
      html = `<b>Node ${esc(name)}</b><div>V = ${formatSI(R.v[hit.node], 'V', 4, 1e-9)}</div><div>I (this wire) = ${formatSI(Math.abs(R.wireI[hit.seg]), 'A', 3, 1e-12)}</div>`;
    }
    if (!html) { tip.hidden = true; return; }
    tip.innerHTML = html;
    tip.hidden = false;
    const wrap = tip.parentElement.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.min(x + 16, wrap.width - tw - 8) + 'px';
    tip.style.top = Math.min(y + 16, wrap.height - th - 8) + 'px';
  }

  // ------------------------------------------------------------------ persistence
  function simSettings() {
    if (isPlotMode(state.analysis)) state.exprs[state.analysis] = $('tran-exprs').value;
    return {
      analysis: state.analysis, tStop: $('t-stop').value, dt: $('t-step').value,
      start: $('t-start').value, exprs: state.exprs.tran,
      ac: {
        fStart: $('ac-fstart').value, fStop: $('ac-fstop').value, points: $('ac-points').value,
        sweep: $('ac-sweep').value, mag: $('ac-mag').value, exprs: state.exprs.ac,
      },
      z: {
        rin: state.z.rin, rout: state.z.rout, mode: $('z-mode').value,
        fStart: $('z-fstart').value, fStop: $('z-fstop').value, points: $('z-points').value,
      },
      dcsweep: {
        src: state.dcs.src, start: $('dcs-start').value, stop: $('dcs-stop').value, step: $('dcs-step').value,
        src2: state.dcs.src2, start2: $('dcs-start2').value, stop2: $('dcs-stop2').value, step2: $('dcs-step2').value,
        exprs: state.exprs.dcsweep,
      },
    };
  }
  function applySimSettings(sim) {
    if (!sim) return;
    if (sim.tStop) $('t-stop').value = sim.tStop;
    if (sim.dt) $('t-step').value = sim.dt;
    if (sim.start === 'op' || sim.start === 'zero') $('t-start').value = sim.start;
    const lines = (x) => (Array.isArray(x) ? x.join('\n') : typeof x === 'string' ? x : '');
    state.exprs.tran = lines(sim.exprs);
    const ac = sim.ac || {};
    if (ac.fStart) $('ac-fstart').value = ac.fStart;
    if (ac.fStop) $('ac-fstop').value = ac.fStop;
    if (ac.points) $('ac-points').value = ac.points;
    if (ac.sweep === 'dec' || ac.sweep === 'lin') $('ac-sweep').value = ac.sweep;
    if (ac.mag === 'db' || ac.mag === 'lin') $('ac-mag').value = ac.mag;
    updateAcPointsLabel();
    state.exprs.ac = lines(ac.exprs);
    const dcs = sim.dcsweep || {};
    for (const k of ['start', 'stop', 'step', 'start2', 'stop2', 'step2']) if (dcs[k] != null) $('dcs-' + k).value = dcs[k];
    state.dcs = { src: dcs.src || '', src2: dcs.src2 || '' };
    state.exprs.dcsweep = lines(dcs.exprs);
    const z = sim.z || {};
    state.z = {
      rin: { node: '', ref: '', remove: null, ...(z.rin || {}) },
      rout: { node: '', ref: '', remove: null, ...(z.rout || {}) },
    };
    if (z.mode === 'midband' || z.mode === 'sweep') $('z-mode').value = z.mode;
    for (const k of ['fStart', 'fStop', 'points']) if (z[k]) $('z-' + k.toLowerCase()).value = z[k];
    state.zResult = null;
    state.plots = { tran: null, ac: null, dcsweep: null };
    state.analysis = 'dc'; // so setAnalysis does not copy the old textarea over the loaded lists
    setAnalysis(['tran', 'ac', 'dcsweep', 'rin', 'rout'].includes(sim.analysis) ? sim.analysis : 'dc', { silent: true });
  }
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ circuit: JSON.parse(editor.serialize()), sim: simSettings() }));
    } catch (e) { /* storage unavailable */ }
  }
  function restore() {
    try {
      const s = localStorage.getItem(STORAGE_KEY);
      if (!s) return false;
      const d = JSON.parse(s);
      if (!d || !d.circuit || !Array.isArray(d.circuit.components) || !d.circuit.components.length) return false;
      editor.loadCircuit(d.circuit);
      applySimSettings(d.sim);
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadExample(id, undoable = true) {
    const ex = CS.examples.find((x) => x.id === id);
    if (!ex) return;
    editor.loadCircuit(ex.circuit, { undoable });
    applySimSettings(ex.sim || { analysis: 'dc' });
    editor.fitView();
    if (isZMode(state.analysis)) runZ();
    else if (isPlotMode(state.analysis)) runPlot();
    else runSimulation();
  }

  function updateAcPointsLabel() {
    $('ac-points-label').textContent = $('ac-sweep').value === 'lin' ? 'Total points' : 'Points / decade';
  }

  function download(filename, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ------------------------------------------------------------------ wiring up controls
  function init() {
    buildToolbar();

    const exSel = $('examples');
    for (const ex of CS.examples) {
      const o = document.createElement('option');
      o.value = ex.id;
      o.textContent = ex.name;
      exSel.appendChild(o);
    }
    exSel.addEventListener('change', () => { if (exSel.value) loadExample(exSel.value); exSel.value = ''; });

    $('btn-new').onclick = () => { stopSimulation(); editor.clear(); setStatus('New circuit. Undo (Ctrl+Z) brings the old one back.', 'info'); };
    $('btn-undo').onclick = () => editor.undo();
    $('btn-redo').onclick = () => editor.redo();
    $('btn-fit').onclick = () => editor.fitView();
    $('btn-export').onclick = () => {
      const data = JSON.stringify({ format: 'circuit-sim', version: 1, circuit: JSON.parse(editor.serialize()), sim: simSettings() }, null, 2);
      download('circuit.json', data, 'application/json');
    };
    $('btn-spice').onclick = () => {
      const nl = editor.netlist;
      if (!nl.elements.length) { setStatus('Nothing to export — add some components first.', 'warn'); return; }
      const { text, warnings } = CS.spice.exportNetlist(editor.serialize(), nl, simSettings());
      download('circuit.cir', text, 'text/plain');
      const n = nl.elements.length;
      setStatus(warnings.length
        ? `Exported circuit.cir with warnings: ${warnings.join(' ')}`
        : `Exported circuit.cir — SPICE netlist with ${n} part${n === 1 ? '' : 's'} (.${{ dc: 'op', dcsweep: 'dc' }[state.analysis] || state.analysis} analysis).`,
      warnings.length ? 'warn' : 'ok');
    };
    $('btn-import').onclick = () => $('file-input').click();
    $('file-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const d = JSON.parse(await file.text());
        const circ = d.circuit || d;
        if (!Array.isArray(circ.components)) throw new Error('missing components');
        editor.loadCircuit(circ, { undoable: true });
        applySimSettings(d.sim);
        editor.fitView();
        setStatus(`Imported ${file.name}.`, 'ok');
        if (state.simActive) runSimulation();
      } catch (err) {
        setStatus('Could not import that file: ' + err.message, 'error');
      }
    });

    $('btn-run').onclick = run;
    document.querySelectorAll('#view-toggle [data-view]').forEach((b) => { b.onclick = () => setView(b.dataset.view); });
    $('analysis').addEventListener('change', () => setAnalysis($('analysis').value));
    for (const [id, key] of [['z-node', 'node'], ['z-ref', 'ref'], ['z-remove', 'remove']]) {
      $(id).addEventListener('change', () => {
        const cfg = state.z[state.analysis];
        if (!cfg) return;
        cfg[key] = $(id).value;
        if (key === 'node' && state.analysis === 'rout') cfg.remove = null; // re-guess the load
        updateZControls();
        save();
      });
    }
    $('z-mode').addEventListener('change', () => {
      updateZControls();
      if ($('z-mode').value !== 'sweep') { $('tran-panel').hidden = true; editor.resize(); }
      save();
    });
    for (const id of ['z-fstart', 'z-fstop', 'z-points']) {
      $(id).addEventListener('change', () => save());
      $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); runZ(); } });
    }
    for (const [id, key] of [['dcs-src', 'src'], ['dcs-src2', 'src2']]) {
      $(id).addEventListener('change', () => { state.dcs[key] = $(id).value; updateSweepSources(); save(); });
    }
    for (const id of ['t-stop', 't-step', 't-start', 'ac-fstart', 'ac-fstop', 'ac-points', 'ac-sweep', 'ac-mag',
      'dcs-start', 'dcs-stop', 'dcs-step', 'dcs-start2', 'dcs-stop2', 'dcs-step2']) {
      $(id).addEventListener('change', () => save());
      $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); runPlot(); } });
    }
    $('btn-auto').onclick = () => {
      const est = CS.solver.estimateTimeScale(editor.netlist);
      if (!est) { setStatus('Nothing to estimate from: no capacitors, inductors or VAC sources. Pick a stop time yourself.', 'warn'); return; }
      $('t-stop').value = formatInput(est.tStop, 3);
      $('t-step').value = formatInput(est.dt, 3);
      save();
      setStatus(`Suggested from the circuit's time constants / sine periods: stop ${formatSI(est.tStop, 's')}, step ${formatSI(est.dt, 's')}.`, 'ok');
    };
    $('ac-sweep').addEventListener('change', () => {
      // sensible defaults when switching between "points per decade" and "total points"
      $('ac-points').value = $('ac-sweep').value === 'lin' ? '200' : '50';
      updateAcPointsLabel();
      save();
    });
    $('tran-exprs').addEventListener('input', () => { state.exprs[state.analysis] = $('tran-exprs').value; showExprErrors([]); save(); });
    $('tran-exprs').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runPlot(); }
    });
    $('expr-names').addEventListener('click', (e) => {
      const b = e.target.closest('.expr-chip');
      if (b) addExpr(b.dataset.expr);
    });

    for (const [id, keyName] of [['show-voltages', 'voltages'], ['show-currents', 'currents'], ['show-labels', 'labels']]) {
      $(id).addEventListener('change', () => { editor.display[keyName] = $(id).checked; editor.dirty = true; });
    }

    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag)) return;
      if (e.key === 'Enter') { e.preventDefault(); run(); }
    });

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onTheme = () => { editor.readTheme(); plot.readTheme(); plot.draw(); drawToolIcons(); $('props').dataset.for = ''; renderProps(); };
    if (mq.addEventListener) mq.addEventListener('change', onTheme);

    updateSimUI();
    updateUndoButtons();
    renderProps();
    renderResults();

    if (restore()) {
      editor.fitView();
      setStatus('Restored your last circuit. Press Run (or Enter) to simulate.', 'info');
    } else {
      loadExample('npn-ce', false);
    }
    updateUndoButtons();
    // Layout may settle after the first frame; fit once more then.
    requestAnimationFrame(() => { editor.resize(); editor.fitView(); });
  }

  init();
  CS.app = { state, editor, plot, runSimulation, runTransient, runAC, stopSimulation, setAnalysis, setView, loadExample };
})(window.CS = window.CS || {});
