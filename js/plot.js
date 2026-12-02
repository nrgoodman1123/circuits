/*
 * Canvas plotter for transient (time) and AC (frequency) results. Traces are grouped into
 * stacked panels by unit (V, A, dB, °, …) sharing one x axis, which can be linear (time) or
 * logarithmic (frequency). Hovering shows the values at that x.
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

  class Plot {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.xs = null;
      this.traces = [];
      this.cursor = null;
      this.opts = { log: false, unit: 's', symbol: 't' };
      this.ML = 72; this.MR = 14;
      this.readTheme();
      canvas.addEventListener('pointermove', (e) => this.hover(e));
      canvas.addEventListener('pointerleave', () => { this.cursor = null; this.draw(); });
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
      this.xs = xs;
      this.traces = traces;
      this.opts = { log: false, unit: 's', symbol: 't', ...opts };
      this.cursor = null;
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

    hover(e) {
      if (!this.xs || this.xs.length < 2) return;
      const r = this.canvas.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - r.left - this.ML) / (this.W - this.ML - this.MR)));
      const xs = this.xs, n = xs.length;
      const target = this.opts.log
        ? Math.pow(10, Math.log10(xs[0]) + frac * (Math.log10(xs[n - 1]) - Math.log10(xs[0])))
        : xs[0] + frac * (xs[n - 1] - xs[0]);
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < target) lo = mid; else hi = mid; }
      const d = (i) => (this.opts.log ? Math.abs(Math.log(xs[i] / target)) : Math.abs(xs[i] - target));
      this.cursor = d(lo) < d(hi) ? lo : hi;
      this.draw();
    }

    draw() {
      const ctx = this.ctx, pal = this.pal;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, this.W, this.H);
      if (!this.xs || !this.traces.length) return;
      ctx.font = `11px ${FONT}`;
      const rank = (u) => { const i = UNIT_ORDER.indexOf(u); return i < 0 ? 50 : i; };
      const units = [...new Set(this.traces.map((t) => t.unit))].sort((a, b) => rank(a) - rank(b));
      const groups = units.map((u) => this.traces.filter((t) => t.unit === u));
      const bottom = 22, top = 6, gap = 10;
      const ph = (this.H - top - bottom - gap * (groups.length - 1)) / groups.length;
      groups.forEach((g, k) => this.drawPanel(g, top + k * (ph + gap), ph, k === groups.length - 1));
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

  CS.Plot = Plot;
})(window.CS = window.CS || {});
