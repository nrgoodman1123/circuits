/*
 * Canvas plotter for transient (time) and AC (frequency) results. Traces are grouped into
 * stacked panels by unit (V, A, dB, °, …) sharing one x axis, which can be linear (time) or
 * logarithmic (frequency). Hovering shows the values at that x.
 *
 * Annotations (per plot kind, kept across re-runs and resizes because they are stored in data
 * coordinates, not pixels):
 *   point — a dot pinned to a curve with a callout box showing (x, y). Drag the dot to slide it
 *           along the curve; drag the box to move the callout.
 *   slope — like point, but labels dy/dx at that point (per decade on a log x axis) with its
 *           unit, and draws the tangent line: V/s, A/s, S for A/V (plus 1/slope in Ω), dB/dec…
 *   text  — free text placed anywhere on a panel. Drag to move, double-click to edit.
 * Right-click or Delete removes the selected annotation. A small mode bar (Read / Point / Slope /
 * Text / Clear) is added in the top-right corner of the plot.
 */
(function (CS) {
  'use strict';
  const { formatSI } = CS.units;
  const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const UNIT_ORDER = ['dB', 'Ω', '°', 'V', 'A', 'W', 's', '']; // magnitude panels before phase
  const PLAIN_UNITS = new Set(['dB', '°']); // shown without SI prefixes

  function fmt(v, unit, digits = 3) {
    if (!isFinite(v)) return '—';
    if (PLAIN_UNITS.has(unit)) {
      const a = Math.abs(v);
      const s = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
      return `${s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')}${unit === '°' ? '°' : ' dB'}`;
    }
    return formatSI(v, unit, digits, 1e-15);
  }

  function niceStep(range, count) {
    const raw = range / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }

  /** y-range that ignores extreme spikes (e.g. a ratio passing through 0/0). */
  function robustRange(traces) {
    const vals = [];
    for (const t of traces) for (const v of t.values) if (isFinite(v)) vals.push(v);
    if (!vals.length) return [-1, 1];
    vals.sort((a, b) => a - b);
    let min = vals[0], max = vals[vals.length - 1];
    const q = (p) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(p * (vals.length - 1))))];
    const lo = q(0.01), hi = q(0.99);
    if (hi > lo && max - min > 20 * (hi - lo)) {
      const pad = (hi - lo) * 0.5;
      min = Math.max(min, lo - pad);
      max = Math.min(max, hi + pad);
    }
    if (min > 0 && min < max * 0.3) min = 0;
    if (max < 0 && max > min * 0.3) max = 0;
    if (max - min < 1e-15) { const p = Math.max(Math.abs(max) * 0.1, 1e-12); min -= p; max += p; }
    const pad = (max - min) * 0.08;
    return [min - pad, max + pad];
  }

  // ---------------------------------------------------------------- slope (derivative) labels
  /**
   * dy/du at sample i, where u = x on a linear axis or u = log10(x) on a log axis (so a Bode
   * slope comes out per decade). Central difference, one-sided at the ends or next to a gap.
   */
  function slopeAt(xs, ys, i, log) {
    const n = xs.length;
    const u = (k) => (log ? Math.log10(xs[k]) : xs[k]);
    const ok = (k) => k >= 0 && k < n && isFinite(ys[k]) && isFinite(u(k));
    if (!ok(i)) return NaN;
    const a = ok(i - 1) ? i - 1 : i, b = ok(i + 1) ? i + 1 : i;
    const du = u(b) - u(a);
    return a === b || du === 0 ? NaN : (ys[b] - ys[a]) / du;
  }

  /**
   * Unit of dy/dx. Log x axis: "per decade" (dB/dec, °/dec). Current over voltage is a
   * conductance (S) and voltage over current a resistance (Ω); for those the reciprocal unit is
   * given too so the label can show 1/slope (e.g. a diode's r_d from its I–V curve).
   */
  function slopeUnit(yUnit, xUnit, log) {
    const y = yUnit || '', x = xUnit || '';
    if (log) return { unit: `${y}/dec`, plain: !y || PLAIN_UNITS.has(y) };
    if (y === 'A' && x === 'V') return { unit: 'S', recip: 'Ω' };
    if (y === 'V' && x === 'A') return { unit: 'Ω', recip: 'S' };
    if (!x) return { unit: y, plain: PLAIN_UNITS.has(y) };
    return { unit: y ? `${y}/${x}` : `/${x}`, plain: PLAIN_UNITS.has(y) };
  }

  function fmtSlope(v, u) {
    if (!isFinite(v)) return '—';
    if (!u.plain) return formatSI(v, u.unit, 4, 1e-18);
    const a = Math.abs(v);
    const str = a !== 0 && (a < 1e-3 || a >= 1e6) ? v.toExponential(3) : v.toPrecision(4).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    return `${str} ${u.unit}`;
  }

  class Plot {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.xs = null;
      this.traces = [];
      this.cursor = null;
      this.opts = { log: false, unit: 's', symbol: 't' };
      this.ML = 72; this.MR = 14;
      this.panels = [];
      this.mode = 'read';
      this.notes = new Map(); // plot kind → annotations
      this.key = 'default';
      this.sel = null;
      this.drag = null;
      this.editing = null;
      this.readTheme();
      canvas.tabIndex = 0;
      this.buildTools();
      canvas.addEventListener('pointerdown', (e) => this.onDown(e));
      // A click that opens the text box must not then move focus back to the canvas (that would
      // blur and close the box straight away).
      canvas.addEventListener('mousedown', (e) => { if (this.editing) e.preventDefault(); });
      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerup', (e) => this.onUp(e));
      canvas.addEventListener('pointercancel', (e) => this.onUp(e));
      canvas.addEventListener('pointerleave', () => { if (!this.drag) { this.cursor = null; this.draw(); } });
      canvas.addEventListener('dblclick', (e) => this.onDblClick(e));
      canvas.addEventListener('contextmenu', (e) => this.onContext(e));
      canvas.addEventListener('keydown', (e) => this.onKey(e));
      if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
      this.resize();
    }

    readTheme() {
      const cs = getComputedStyle(document.documentElement);
      const g = (n) => cs.getPropertyValue(n).trim();
      this.pal = { bg: g('--panel'), text: g('--text'), muted: g('--muted'), grid: g('--border'), cursor: g('--accent') };
    }

    resize() {
      const p = this.canvas.parentElement;
      this.dpr = window.devicePixelRatio || 1;
      this.W = Math.max(1, p.clientWidth);
      this.H = Math.max(1, p.clientHeight);
      this.canvas.width = Math.round(this.W * this.dpr);
      this.canvas.height = Math.round(this.H * this.dpr);
      this.canvas.style.width = this.W + 'px';
      this.canvas.style.height = this.H + 'px';
      this.draw();
    }

    /**
     * xs: x values (times or frequencies). traces: [{ label, unit, color, values }].
     * opts: { log: logarithmic x axis, unit: x unit ('s' / 'Hz'), symbol: cursor label ('t' / 'f') }
     */
    setData(xs, traces, opts = {}) {
      this.cancelText();
      this.xs = xs;
      this.traces = traces;
      this.opts = { log: false, unit: 's', symbol: 't', ...opts };
      this.key = this.opts.key || 'default';
      this.cursor = null;
      this.sel = null;
      this.drag = null;
      this.toolbar.hidden = !(xs && xs.length > 1 && traces.length);
      this.updateTools();
      this.draw();
    }

    clear() { this.setData(null, []); }

    // x ↔ pixel mapping (linear or log10)
    xMap(x0, w) {
      const xs = this.xs, n = xs.length;
      if (this.opts.log) {
        const a = Math.log10(xs[0]), b = Math.log10(xs[n - 1]);
        return (x) => x0 + ((Math.log10(x) - a) / (b - a || 1)) * w;
      }
      const a = xs[0], b = xs[n - 1];
      return (x) => x0 + ((x - a) / (b - a || 1)) * w;
    }

    /** x value under pixel column px (clamped to the data range unless asked not to). */
    xAt(px, unclamped = false) {
      const xs = this.xs, n = xs.length;
      let frac = (px - this.ML) / (this.W - this.ML - this.MR);
      if (!unclamped) frac = Math.max(0, Math.min(1, frac));
      return this.opts.log
        ? Math.pow(10, Math.log10(xs[0]) + frac * (Math.log10(xs[n - 1]) - Math.log10(xs[0])))
        : xs[0] + frac * (xs[n - 1] - xs[0]);
    }

    /** Index of the sample closest to x (xs is monotonic increasing). */
    nearestIndex(target) {
      const xs = this.xs, n = xs.length;
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < target) lo = mid; else hi = mid; }
      const d = (i) => (this.opts.log ? Math.abs(Math.log(xs[i] / target)) : Math.abs(xs[i] - target));
      return d(lo) <= d(hi) ? lo : hi;
    }

    hover(e) {
      if (!this.xs || this.xs.length < 2) return;
      this.cursor = this.nearestIndex(this.xAt(this.local(e).x));
      this.draw();
    }

    // ---------------------------------------------------------------- annotations: UI
    buildTools() {
      const wrap = this.canvas.parentElement;
      const bar = document.createElement('div');
      bar.className = 'plot-tools';
      bar.hidden = true;
      bar.innerHTML =
        '<span class="plot-tip"></span>' +
        '<div class="seg" role="group" aria-label="What a click on the plot does">' +
        '<button data-mode="read" title="Hover to read values. Drag labels to move them.">Read</button>' +
        '<button data-mode="point" title="Click a curve to pin a label showing its x and y value">＋ Point</button>' +
        '<button data-mode="slope" title="Click a curve to label its slope (derivative) at that point, with units">↗ Slope</button>' +
        '<button data-mode="text" title="Click anywhere on the plot to type a text label">T Text</button>' +
        '</div>' +
        '<button class="plot-clear" title="Remove every label from this plot">Clear</button>';
      bar.addEventListener('pointerdown', (e) => e.stopPropagation());
      bar.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.mode) this.setMode(b.dataset.mode);
        else this.clearNotes();
        this.canvas.focus();
      });
      wrap.appendChild(bar);
      this.toolbar = bar;

      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'plot-text-input';
      inp.placeholder = 'Label text — Enter to place';
      inp.spellcheck = false;
      inp.hidden = true;
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); this.commitText(); this.canvas.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); this.cancelText(); this.canvas.focus(); }
      });
      inp.addEventListener('blur', () => this.commitText());
      wrap.appendChild(inp);
      this.textInput = inp;
      this.updateTools();
    }

    setMode(mode) {
      this.mode = mode;
      this.updateTools();
    }

    updateTools() {
      if (!this.toolbar) return;
      this.toolbar.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === this.mode));
      const n = this.notes.get(this.key);
      this.toolbar.querySelector('.plot-clear').disabled = !(n && n.length);
      this.toolbar.querySelector('.plot-tip').textContent = {
        read: '',
        point: 'Click a curve to pin its value',
        slope: 'Click a curve to measure its slope',
        text: 'Click where the text should go',
      }[this.mode];
      this.canvas.style.cursor = this.mode === 'point' || this.mode === 'slope' ? 'crosshair' : this.mode === 'text' ? 'text' : 'default';
    }

    get anns() {
      if (!this.notes.has(this.key)) this.notes.set(this.key, []);
      return this.notes.get(this.key);
    }

    clearNotes() {
      this.cancelText();
      this.notes.set(this.key, []);
      this.sel = null;
      this.updateTools();
      this.draw();
    }

    removeNote(a) {
      const list = this.anns, i = list.indexOf(a);
      if (i >= 0) list.splice(i, 1);
      if (this.sel === a) this.sel = null;
      this.updateTools();
      this.draw();
    }

    local(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    panelAt(p) {
      return this.panels.find((q) => p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y0 + q.h) || null;
    }

    hitTest(p) {
      const list = this.anns;
      for (let i = list.length - 1; i >= 0; i--) {
        const h = list[i]._hit;
        if (!h) continue;
        if (h.dot && Math.hypot(p.x - h.dot[0], p.y - h.dot[1]) <= 7) return { ann: list[i], part: 'dot' };
        const [bx, by, bw, bh] = h.box;
        if (p.x >= bx && p.x <= bx + bw && p.y >= by && p.y <= by + bh) return { ann: list[i], part: 'box' };
      }
      return null;
    }

    traceById(id) {
      for (const panel of this.panels) for (const t of panel.traces) if (`${t.label}|${t.unit}` === id) return { t, panel };
      return null;
    }

    onDown(e) {
      if (e.button !== 0 || !this.xs || this.xs.length < 2) return;
      this.canvas.focus({ preventScroll: true });
      this.commitText();
      const p = this.local(e);
      const hit = this.hitTest(p);
      if (hit) {
        this.sel = hit.ann;
        const a = hit.ann;
        this.drag = { ...hit, start: p, ox: a.ox, oy: a.oy, px: a._px, py: a._py };
        this.canvas.setPointerCapture(e.pointerId);
        this.draw();
        return;
      }
      this.sel = null;
      const panel = this.panelAt(p);
      if (panel && (this.mode === 'point' || this.mode === 'slope')) {
        // pin the curve in this panel closest to the click, at the clicked x
        const i = this.nearestIndex(panel.xInv(p.x));
        let best = null, bestD = Infinity;
        for (const t of panel.traces) {
          const v = t.values[i];
          if (!isFinite(v)) continue;
          const d = Math.abs(panel.Y(v) - p.y);
          if (d < bestD) { bestD = d; best = t; }
        }
        if (best) {
          // put the callout above the point unless that would hit the top of the panel (and the
          // mode bar), and to the right unless it would run off the plot
          const py = panel.Y(best.values[i]), px = panel.X(this.xs[i]);
          const a = {
            kind: this.mode, tid: `${best.label}|${best.unit}`, x: this.xs[i],
            ox: px + 170 > this.W - this.MR ? -166 : 14,
            oy: py - 60 < panel.y0 + (panel === this.panels[0] ? 34 : 4) ? 14 : -58,
          };
          this.anns.push(a);
          this.sel = a;
          this.drag = { ann: a, part: 'dot', start: p };
          this.canvas.setPointerCapture(e.pointerId);
          this.updateTools();
        }
      } else if (this.mode === 'text' && this.panels.length) {
        // text may go anywhere, margins included: it belongs to the nearest panel
        const dist = (q) => (p.y < q.y0 ? q.y0 - p.y : p.y > q.y0 + q.h ? p.y - q.y0 - q.h : 0);
        const near = this.panels.reduce((b, q) => (dist(q) < dist(b) ? q : b));
        e.preventDefault(); // keep focus for the text box
        this.openText(p, near, null);
      }
      this.draw();
    }

    onMove(e) {
      const d = this.drag;
      if (!d) {
        this.hover(e);
        if (!this.xs) return;
        const hit = this.hitTest(this.local(e));
        this.canvas.style.cursor = hit ? (hit.part === 'dot' ? 'ew-resize' : 'move')
          : this.mode === 'point' || this.mode === 'slope' ? 'crosshair' : this.mode === 'text' ? 'text' : 'default';
        return;
      }
      const p = this.local(e), a = d.ann;
      if (d.part === 'dot') {
        const i = this.nearestIndex(this.xAt(p.x));
        a.x = this.xs[i];
        this.cursor = i;
      } else if (a.kind !== 'text') {
        a.ox = d.ox + p.x - d.start.x;
        a.oy = d.oy + p.y - d.start.y;
      } else {
        const panel = this.panels.find((q) => q.unit === a.unit);
        if (panel) {
          a.x = panel.xInv(d.px + p.x - d.start.x);
          a.y = panel.yInv(Math.max(panel.y0, Math.min(panel.y0 + panel.h, d.py + p.y - d.start.y)));
        }
      }
      this.draw();
    }

    onUp(e) {
      if (!this.drag) return;
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      this.drag = null;
      this.draw();
    }

    onDblClick(e) {
      const hit = this.hitTest(this.local(e));
      if (hit && hit.ann.kind === 'text') {
        const panel = this.panels.find((q) => q.unit === hit.ann.unit);
        if (panel) this.openText({ x: hit.ann._px, y: hit.ann._py }, panel, hit.ann);
      }
    }

    onContext(e) {
      e.preventDefault();
      const hit = this.hitTest(this.local(e));
      if (hit) this.removeNote(hit.ann);
    }

    onKey(e) {
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel) {
        e.preventDefault(); e.stopPropagation();
        this.removeNote(this.sel);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (this.sel) { this.sel = null; this.draw(); } else this.setMode('read');
      }
    }

    openText(p, panel, ann) {
      const inp = this.textInput;
      this.editing = { p, panel, ann };
      inp.value = ann ? ann.text : '';
      inp.hidden = false;
      inp.style.left = Math.max(4, Math.min(this.W - 240, p.x - 4)) + 'px';
      inp.style.top = Math.max(4, Math.min(this.H - 30, p.y - 13)) + 'px';
      inp.focus();
      inp.select();
      setTimeout(() => { if (this.editing && document.activeElement !== inp) { inp.focus(); inp.select(); } }, 0);
      if (ann) ann.hidden = true;
      this.draw();
    }

    commitText() {
      const ed = this.editing;
      if (!ed) return;
      this.editing = null;
      const text = this.textInput.value.trim();
      this.textInput.hidden = true;
      if (ed.ann) {
        ed.ann.hidden = false;
        if (text) ed.ann.text = text; else this.removeNote(ed.ann);
      } else if (text) {
        const a = { kind: 'text', unit: ed.panel.unit, x: ed.panel.xInv(ed.p.x), y: ed.panel.yInv(ed.p.y), text };
        this.anns.push(a);
        this.sel = a;
      }
      this.updateTools();
      this.draw();
    }

    cancelText() {
      const ed = this.editing;
      if (!ed) return;
      this.editing = null;
      this.textInput.hidden = true;
      if (ed.ann) ed.ann.hidden = false;
      this.draw();
    }

    draw() {
      const ctx = this.ctx, pal = this.pal;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, this.W, this.H);
      this.panels = [];
      if (!this.xs || !this.traces.length) return;
      ctx.font = `11px ${FONT}`;
      const rank = (u) => { const i = UNIT_ORDER.indexOf(u); return i < 0 ? 50 : i; };
      const units = [...new Set(this.traces.map((t) => t.unit))].sort((a, b) => rank(a) - rank(b));
      const groups = units.map((u) => this.traces.filter((t) => t.unit === u));
      const bottom = 22, top = 6, gap = 10;
      const ph = (this.H - top - bottom - gap * (groups.length - 1)) / groups.length;
      groups.forEach((g, k) => this.drawPanel(g, top + k * (ph + gap), ph, k === groups.length - 1));
      this.drawNotes();
    }

    // ---------------------------------------------------------------- annotations: drawing
    /** Dashed tangent line through (px, py) with data slope m (per x, or per decade on a log axis). */
    drawTangent(panel, px, py, m, color) {
      const xs = this.xs, n = xs.length, ctx = this.ctx;
      const u = (x) => (this.opts.log ? Math.log10(x) : x);
      const duPerPx = (u(xs[n - 1]) - u(xs[0])) / (panel.x1 - panel.x0);
      const dyPerUnit = panel.h / (panel.max - panel.min);
      const k = -m * duPerPx * dyPerUnit; // pixel slope (canvas y grows downward)
      const half = 55 / Math.sqrt(1 + k * k);
      ctx.save();
      ctx.beginPath(); ctx.rect(panel.x0, panel.y0, panel.x1 - panel.x0, panel.h); ctx.clip();
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
      ctx.beginPath(); ctx.moveTo(px - half, py - k * half); ctx.lineTo(px + half, py + k * half); ctx.stroke();
      ctx.restore();
    }

    drawNotes() {
      const ctx = this.ctx, pal = this.pal;
      const clampX = (x, w) => Math.max(2, Math.min(this.W - w - 2, x));
      const clampY = (y, h) => Math.max(2, Math.min(this.H - h - 2, y));
      const roundRect = (x, y, w, h, r) => {
        ctx.beginPath();
        ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
      };
      for (const a of this.anns) {
        a._hit = null;
        if (a.hidden) continue;
        if (a.kind === 'point' || a.kind === 'slope') {
          const f = this.traceById(a.tid);
          if (!f) continue;
          const { t, panel } = f;
          const i = this.nearestIndex(a.x), v = t.values[i];
          if (!isFinite(v) || v < panel.min || v > panel.max) continue;
          const px = panel.X(this.xs[i]), py = panel.Y(v);
          const xLine = [`${this.opts.symbol} = ${formatSI(this.xs[i], this.opts.unit, 4)}`, pal.muted, `11px ${FONT}`];
          let lines;
          if (a.kind === 'slope') {
            const log = !!this.opts.log, m = slopeAt(this.xs, t.values, i, log);
            const u = slopeUnit(panel.unit, this.opts.unit, log);
            const who = panel.traces.length > 1 ? `d${t.label}/d${this.opts.symbol}` : 'slope';
            lines = [xLine, [`${who} = ${fmtSlope(m, u)}`, pal.text, `600 12px ${FONT}`]];
            if (u.recip && isFinite(m) && m !== 0) lines.push([`1/slope = ${formatSI(1 / m, u.recip, 4)}`, pal.muted, `11px ${FONT}`]);
            if (isFinite(m)) this.drawTangent(panel, px, py, m, t.color);
          } else {
            lines = [xLine, [panel.traces.length > 1 ? `${t.label} = ${fmt(v, panel.unit, 4)}` : fmt(v, panel.unit, 4), pal.text, `600 12px ${FONT}`]];
          }
          let w = 0;
          for (const [s, , font] of lines) { ctx.font = font; w = Math.max(w, ctx.measureText(s).width); }
          w += 14;
          const h = 4 + lines.length * 16;
          const bx = clampX(px + a.ox, w), by = clampY(py + a.oy, h);
          // leader line from the dot to the nearest edge point of the box
          const ex = Math.max(bx, Math.min(bx + w, px)), ey = Math.max(by, Math.min(by + h, py));
          ctx.strokeStyle = t.color; ctx.lineWidth = 1.25; ctx.setLineDash([]);
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(ex, ey); ctx.stroke();
          roundRect(bx, by, w, h, 5);
          ctx.globalAlpha = 0.94; ctx.fillStyle = pal.bg; ctx.fill(); ctx.globalAlpha = 1;
          ctx.lineWidth = this.sel === a ? 2.25 : 1.25;
          ctx.strokeStyle = this.sel === a ? pal.cursor : t.color;
          ctx.stroke();
          ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          lines.forEach(([s, color, font], k) => { ctx.font = font; ctx.fillStyle = color; ctx.fillText(s, bx + 7, by + 10 + k * 16); });
          ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = pal.bg; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = t.color; ctx.stroke();
          ctx.beginPath(); ctx.arc(px, py, 1.75, 0, Math.PI * 2); ctx.fillStyle = t.color; ctx.fill();
          a._hit = { dot: [px, py], box: [bx, by, w, h] };
        } else {
          const panel = this.panels.find((q) => q.unit === a.unit);
          if (!panel) continue;
          const px = panel.X(a.x), py = panel.Y(a.y);
          ctx.font = `13px ${FONT}`;
          const w = ctx.measureText(a.text).width + 10, h = 20;
          const bx = clampX(px - 5, w), by = clampY(py - h / 2, h);
          roundRect(bx, by, w, h, 4);
          ctx.globalAlpha = 0.8; ctx.fillStyle = pal.bg; ctx.fill(); ctx.globalAlpha = 1;
          if (this.sel === a) { ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = pal.cursor; ctx.stroke(); ctx.setLineDash([]); }
          ctx.fillStyle = pal.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          ctx.fillText(a.text, bx + 5, by + h / 2 + 0.5);
          a._px = px; a._py = py;
          a._hit = { box: [bx, by, w, h] };
        }
      }
      ctx.font = `11px ${FONT}`;
    }

    drawXGrid(x0, x1, y0, h, last) {
      const ctx = this.ctx, pal = this.pal, xs = this.xs, n = xs.length;
      const w = x1 - x0, X = this.xMap(x0, w), unit = this.opts.unit;
      ctx.strokeStyle = pal.grid; ctx.lineWidth = 1;
      ctx.fillStyle = pal.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      if (this.opts.log) {
        const d0 = Math.floor(Math.log10(xs[0])), d1 = Math.ceil(Math.log10(xs[n - 1]));
        const decades = d1 - d0;
        for (let d = d0; d <= d1; d++) {
          for (let m = 1; m <= 9; m++) {
            const x = m * Math.pow(10, d);
            if (x < xs[0] * 0.999 || x > xs[n - 1] * 1.001) continue;
            const px = Math.round(X(x)) + 0.5;
            ctx.globalAlpha = m === 1 ? 1 : 0.4;
            ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y0 + h); ctx.stroke();
            ctx.globalAlpha = 1;
            const label = m === 1 || (decades <= 2 && (m === 2 || m === 5));
            if (last && label) ctx.fillText(formatSI(x, unit, 3), px, y0 + h + 5);
          }
        }
      } else {
        const a = xs[0], b = xs[n - 1];
        const step = niceStep(b - a, Math.max(2, Math.floor(w / 90)));
        for (let x = Math.ceil(a / step) * step; x <= b * 1.0001; x += step) {
          const px = Math.round(X(x)) + 0.5;
          ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y0 + h); ctx.stroke();
          if (last) ctx.fillText(formatSI(x, unit, 3), px, y0 + h + 5);
        }
      }
    }

    drawPanel(traces, y0, h, last) {
      const ctx = this.ctx, pal = this.pal, xs = this.xs;
      const x0 = this.ML, x1 = this.W - this.MR, w = x1 - x0;
      const n = xs.length;
      const unit = traces[0].unit;
      let [min, max] = robustRange(traces);
      if (unit === '°') { // snap phase ranges to multiples of 45°
        min = Math.floor(min / 45) * 45; max = Math.ceil(max / 45) * 45;
        if (max - min < 90) { min -= 45; max += 45; }
      }
      const X = this.xMap(x0, w);
      const Y = (v) => y0 + h - ((v - min) / (max - min)) * h;
      this.panels.push({
        unit, traces, x0, x1, y0, h, min, max, X, Y,
        xInv: (px) => this.xAt(px, true),
        yInv: (py) => min + ((y0 + h - py) / h) * (max - min),
      });

      // y grid + labels
      ctx.strokeStyle = pal.grid; ctx.lineWidth = 1;
      ctx.fillStyle = pal.muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      let ys = niceStep(max - min, Math.max(2, Math.floor(h / 28)));
      if (unit === '°') ys = Math.max(45, Math.ceil(ys / 45) * 45);
      for (let v = Math.ceil(min / ys) * ys; v <= max; v += ys) {
        const y = Math.round(Y(v)) + 0.5;
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
        ctx.fillText(fmt(Math.abs(v) < ys * 1e-6 ? 0 : v, unit), x0 - 6, y);
      }
      this.drawXGrid(x0, x1, y0, h, last);
      ctx.strokeStyle = pal.grid;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, w, h);

      // traces: decimated to ~2 points per pixel, broken at non-finite values
      const step = Math.max(1, Math.floor(n / (w * 2)));
      ctx.save();
      ctx.beginPath(); ctx.rect(x0, y0, w, h); ctx.clip();
      ctx.lineJoin = 'round';
      const lim = (v) => Math.max(min - (max - min) * 10, Math.min(max + (max - min) * 10, v));
      for (const t of traces) {
        ctx.strokeStyle = t.color;
        ctx.lineWidth = 1.75;
        ctx.setLineDash(t.dashed ? [5, 3] : []);
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i < n; i += step) {
          const v = t.values[i];
          if (!isFinite(v)) { pen = false; continue; }
          const x = X(xs[i]), y = Y(lim(v));
          if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();

      const ci = this.cursor;
      if (ci != null) {
        const cx = Math.round(X(xs[ci])) + 0.5;
        ctx.strokeStyle = pal.cursor; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(cx, y0); ctx.lineTo(cx, y0 + h); ctx.stroke();
        for (const t of traces) {
          const v = t.values[ci];
          if (!isFinite(v) || v < min || v > max) continue;
          ctx.fillStyle = t.color;
          ctx.beginPath(); ctx.arc(cx, Y(v), 3, 0, Math.PI * 2); ctx.fill();
        }
        if (last) {
          const label = `${this.opts.symbol} = ${formatSI(xs[ci], this.opts.unit, 4)}`;
          const tw = ctx.measureText(label).width + 8;
          ctx.fillStyle = pal.cursor;
          ctx.fillRect(Math.min(cx - tw / 2, x1 - tw), y0 + h + 2, tw, 16);
          ctx.fillStyle = '#fff';
          ctx.textAlign = 'center'; ctx.textBaseline = 'top';
          ctx.fillText(label, Math.min(cx, x1 - tw / 2), y0 + h + 4);
        }
      }

      // legend (values at the cursor while hovering)
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      let lx = x0 + 8;
      const ly = y0 + 11;
      for (const t of traces) {
        const label = ci != null ? `${t.label} = ${fmt(t.values[ci], unit, 4)}` : t.label;
        const tw = ctx.measureText(label).width;
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = pal.bg;
        ctx.fillRect(lx - 4, ly - 8, tw + 22, 16);
        ctx.globalAlpha = 1;
        ctx.fillStyle = t.color;
        ctx.fillRect(lx, ly - 1.5, 10, 3);
        ctx.fillStyle = pal.text;
        ctx.fillText(label, lx + 14, ly);
        lx += tw + 30;
      }
    }
  }

  Plot.slopeAt = slopeAt;
  Plot.slopeUnit = slopeUnit;
  Plot.fmtSlope = fmtSlope;
  CS.Plot = Plot;
})(window.CS = window.CS || {});
