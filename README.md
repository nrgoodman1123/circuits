# Circuit Simulator

A small, dependency-free browser circuit simulator. Draw circuits on a snap-to-grid
canvas with DC voltage/current sources, VAC sources (sine, square, triangle, sawtooth, pulse), resistors, capacitors, inductors,
diodes, Zener diodes, LEDs, NPN/PNP transistors, NMOS/PMOS MOSFETs, op-amps, dependent sources
(VCVS/VCCS/CCVS/CCCS), switches, transformers, grounds and net labels, then solve the DC operating point (shown live on
the schematic), run a transient analysis and plot any voltage, current or expression over time, or
run an AC sweep and get Bode plots (magnitude and phase) of any transfer function.

## Running

Open `index.html` in a browser — no build step, no server required.
(Or serve the folder: `python3 -m http.server 8765` and visit http://localhost:8765.)

## Running the tests

The solver, netlist builder, expressions, SPICE export and example circuits are covered by a
test suite that runs on Node's built-in test runner (Node 18+, no packages to install):

```bash
npm test
```

(or `node --test tests/*.test.js`). The tests load the `js/` files into a sandbox, so no browser
is needed. Each analysis is checked against hand-derived formulas: divider/bridge nodal results,
β / KCL / KVL at a BJT bias point, MOSFET square law, RC/RL time constants, RC and RLC Bode
responses, CE-amplifier gain and R_in/R_out, op-amp GBW, and so on. The SPICE export is checked by
re-solving the exported text with a small independent SPICE solver in `tests/spice.test.js`.

| File | Covers |
| --- | --- |
| `tests/units.test.js` | SI parsing/formatting, E12 stepping |
| `tests/netlist.test.js` | wires, T-junctions, labels, ground, wire currents (KCL) |
| `tests/expr.test.js` | plot expressions (real and complex), units, errors |
| `tests/dc.test.js` | DC operating point for every part type, VAC handling, KCL on all examples |
| `tests/transient.test.js` | RC/RL steps, waveforms, switches, integrator, transformer, diode recovery |
| `tests/ac.test.js` | Bode responses, amplifier gain, GBW, phase, AC-only sources |
| `tests/sweep-impedance.test.js` | DC sweeps (I–V, BJT curves, VTC) and R_in / R_out |
| `tests/spice.test.js` | SPICE numbers, round-trip of node voltages, models, analysis cards |
| `tests/equivalents.test.js` | small-signal parameters and DC/AC equivalent labels |
| `tests/plot.test.js` | slope labels: derivative values and units |
| `tests/examples.test.js` | every example builds, solves and runs its saved analysis |

One test is marked **todo**: a lossless LC tank loses amplitude over time because the transient
uses backward Euler. It will pass once trapezoidal or Gear-2 integration is added.
The UI files (`editor.js`, `plot.js`, `app.js`) are not unit-tested.

## Using it

| Action | How |
| --- | --- |
| Place a part | Pick it in the toolbar or type its shortcut, then click on the grid: `R` resistor, `C` capacitor, `L` inductor, `VDC` DC voltage, `VAC` AC source, `I` DC current, `NPN` / `PNP` transistors, `NMOS` / `PMOS` MOSFETs, `D` diode, `ZD` Zener, `E` LED, `OP` op-amp, `VCVS` `VCCS` `CCVS` `CCCS` dependent sources, `SW` switch, `TR` transformer, `G` ground, `T` label. A short key acts at once (`C` capacitor) and a longer one takes over if you keep typing (`CCVS`). Multi-letter shortcuts are typed in sequence; the hint bar shows what you've typed so far. |
| Wire | `W`, then drag between points — or click to start, click to add corners; it ends on a terminal/wire, or press Esc / double-click. In Select mode you can also drag straight out of any terminal. |
| Edit values | Select a part and just start typing a number (or double-click it): a small editor opens on the canvas; Enter applies, Esc cancels. Prefixes work: `4.7k`, `10u`, `2.2M`, `100n`. Transistors edit β, MOSFETs Vth and k, diodes/LEDs Vf, Zeners Vz this way; the AC source has amplitude then frequency (Tab/space between them). All parameters are also in the side panel, which has +/−, ↑/↓ and scroll stepping. |
| Name nodes | `T` places a label; type its name. Every label with the same name is the same node (no wire needed) and the node uses that name in the results. A label named `GND` is ground. |
| Move / select | Drag parts (attached wires follow), drag empty space for a box selection, Shift-click to add. |
| Delete / rotate | `Del` / Ctrl/⌘+`R` |
| Select / wire tools | `S` (or Esc) / `W` |
| Pan / zoom | Right-drag or Space+drag; scroll wheel; `F` fits the view |
| Undo / redo | Ctrl/⌘+Z, Ctrl/⌘+Shift+Z |
| Simulate (DC) | **Run** (or Enter). Results update live as you edit; **Stop** returns to plain editing. |
| Simulate (transient) | Choose **Transient (plots)** in the analysis menu (this stops any live DC run), list expressions in the plot panel, press **Run** (Enter, or Ctrl/⌘+Enter in the box). It solves once, plots, and stops. |
| Simulate (AC sweep) | Choose **AC sweep (Bode plot)**, set the frequency range, list expressions such as `V(Vo) / V(Vin)`, press **Run**. Transient and AC keep separate expression lists and plots. |
| Resize panels | Drag the thin bar on the edge of the parts toolbar, the sidebar, the top of the plot panel, or between the expression list and the plot. Double-click a bar to reset it; with a bar focused, arrow keys nudge it (Shift for bigger steps). Sizes are remembered. |

**VAC source**: amplitude and frequency inline; in the side panel the waveform (sine — default,
square ±A, triangle, sawtooth, pulse 0→A), DC offset, phase and duty cycle. The waveform shapes
the transient; the DC analysis sees the offset; the AC sweep drives with amplitude ∠ phase.

**DC sweep** — choose **DC sweep (plots)**, pick a DC voltage or current source to sweep (start /
stop / step) and optionally a second source to step (one curve per value, e.g. base current for
BJT output characteristics). The DC operating point is re-solved at every point; plot any
expression (`I(D1)`, `Ic(Q1)`, `V(OUT)`) against the swept source. Exported to SPICE as `.dc`.

**Internal capacitances** (side panel only): BJTs have C_je, C_jc and transit time τ_F
(Cπ = C_je + τ_F·gm, Cμ = C_jc); MOSFETs C_gs and C_gd; diodes/LEDs/Zeners junction capacitance C_j
and transit time τ_T (diffusion capacitance, reverse recovery). They act in transient and the AC
sweep, so amplifiers roll off at high frequency (f_T shown in the equivalent-circuit panel). Set
them to 0 for ideal parts.

**DC operating point** — capacitors are open circuits and inductors short circuits. VAC
sources have no DC component, so they are 0 V (a short, or left open when in parallel with a DC
source or inductor).

**Transistors (NPN / PNP)** use the Ebers–Moll model and are solved with Newton–Raphson (with
SPICE-style junction limiting, falling back to source stepping). Parameters: β (BF), reverse
gain βR (BR), saturation current IS, and Early voltage VAF (0 = off). Selecting one shows its
region (forward active / saturation / cutoff), V_BE, V_CE, I_C, I_B, I_E and actual β.

**Op-amps** (`+in`, `−in`, `out` referred to ground): open-loop gain A inline (default 100k), and
in the side panel an output saturation level ±V (smooth limiting; 0 = none) and a gain-bandwidth
product (single pole at GBW/A, used by transient and AC; 0 = infinite). With negative feedback
you get the textbook virtual short; with none it behaves as a comparator.

**Dependent sources** have a control port on the left and an output port (diamond) on the right:
VCVS `v = μ·v_x`, VCCS `i = g·v_x`, CCVS `v = r·i_x`, CCCS `i = β·i_x`. Voltage-controlled
types sense `v_x = V(c+) − V(c−)` (no current drawn); current-controlled types have a built-in
0 V sense port and positive `i_x` is the current entering `c+` (top) and leaving `c−`, shown by
the arrows on the sense wire. Output currents flow from o+ through the
source to o− (SPICE convention).

**Switches** (SPST): **click a switch to open/close it** (or use the Properties button); with a
live DC run the results update immediately. Side panel: on-resistance and an optional transient
flip time, for "the switch opens at t = …" problems.

**Transformers**: ideal, turns ratio n = N1/N2 inline (v1 = n·v2, i2 = −i1/n, dots on the top
terminals; a load Z looks like n²·Z from the primary). An ideal transformer also couples DC; set a
magnetizing inductance L_m in the side panel to block DC like a real one.

**Diodes** use the Shockley model, specified the way datasheets do: forward voltage Vf at a
test current If (side panel: If, emission coefficient N). **Zener diodes** add reverse
breakdown: Vz (inline) at test current Izt, with an adjustable sharpness Nbv. **LEDs** are diodes
with Vf ≈ 2 V at 10 mA; in DC mode they glow in their colour and are tagged ON when forward
current exceeds the ON threshold, and appear dark / OFF otherwise (side panel: If, ON current,
colour as a wavelength in nm, N). Selecting any diode shows whether it is forward biased,
blocking, or (Zener) regulating in breakdown.

**MOSFETs (NMOS / PMOS)** use the square-law (level-1) model: threshold Vth and k = µC_ox·W/L
are edited inline, channel-length modulation λ in the side panel. The body is tied to the
source; drain and source swap automatically if V_DS reverses. Selecting one shows its region
(cutoff / triode / saturation), V_GS, V_DS, I_D and g_m. PMOS is drawn with its source on top.

**Input / output resistance** — choose **Input resistance (R_in)** or **Output resistance (R_out)**
in the analysis menu, pick the node (and optionally a reference node instead of ground), and the
part to take out: the signal source for R_in (its series resistance goes with it), the load for
R_out. The app guesses both (the VAC source and its "+" node; a node named OUT/VO and a resistor
named RL…). It solves the DC operating point, linearises transistors and diodes, zeroes all
independent sources (voltage → short, current → open), injects a 1 A test current and reports
R = v_test / i_test. Default is mid-band (capacitors shorted, inductors open, device capacitances
ignored — the hand-analysis picture); "Frequency sweep" also plots |Z| and phase against
frequency. Checked against hand results: CE amplifier R_in = R1∥R2∥(rπ+(β+1)RE), R_out = RC;
emitter follower R_out = RE∥(rπ + RS∥RB)/(β+1); inverting op-amp R_in = R1.

**Equivalent circuits.** The toggle at the top of the canvas (also in the Properties panel)
switches between **Circuit**, **DC equivalent** and **AC equivalent**. Every part is redrawn as
what it becomes, with values from the DC operating point:

| Part | DC equivalent | AC (small-signal) equivalent |
| --- | --- | --- |
| Resistor | unchanged | unchanged |
| Capacitor | open | short (mid-band) |
| Inductor | short | open (mid-band) |
| DC voltage / current source | itself | short (AC ground) / open |
| VAC source | its DC offset (0 V → short) | itself (vs) |
| BJT | V_BE battery + β·I_B source (forward active), V_CE(sat) battery (saturation), open (cutoff) | **hybrid-π**: rπ = β/gm, gm·vπ, ro = V_A/I_C — or **T model**: re = α/gm, α·ie, ro |
| MOSFET | gate open + I_D source (saturation), R_DS (triode), open (cutoff) | **hybrid-π**: gm·vgs, ro — or **T model**: 1/gm, gm·vgs, ro |
| Diode / LED / Zener | **constant-voltage drop**: V_D battery (on), V_Z battery (breakdown), open (off) — or **ideal**: short / open | r_d = N·V_T/I_D (r_z in breakdown) — or ideal: short / open |

Choose the model per part in the Properties panel's **Equivalent circuits** dropdown (saved with
the circuit). The panel also lists each equivalent with its formula and computed value, e.g.
`gm = I_C / V_T = 51.1 mS`, `rπ = β / gm = 1.96 kΩ`. In the DC view the live DC results still
show; the AC view hides them (they are DC quantities).

**Transient analysis** uses backward Euler with Newton–Raphson at every time step (so
transistors work; a step that will not converge is automatically split into smaller ones). It
starts either from the DC operating point (VAC sources at their offset) or from zero with sources
switching on at t = 0. "Auto time settings" suggests a stop time and step from the circuit's
RC / L/R / LC time constants and the sine periods.

**AC sweep** sweeps frequency (logarithmic with N points per decade, or linear with N points)
across a start–stop range. It first solves the DC operating point, linearises every transistor and
diode around it (gm, rπ, g_ds, diode r_d), then solves the complex small-signal circuit at each
frequency: R → 1/R, C → jωC, L → jωL. **Every VAC source drives with its amplitude at its phase**
(its own frequency and waveform are ignored); DC voltage sources are AC shorts and DC current sources AC
opens. A complex expression is drawn as magnitude (dB or linear, solid) plus unwrapped phase
(degrees, dashed) on a log-frequency axis; expressions that are already real — `db( )`, `mag( )`,
`ph( )`, `re( )`, `im( )` — are drawn as single curves. Device capacitances aren't modelled, so
transistor stages stay flat at high frequency.

Plot expressions (one per line; `#` starts a comment):

| Write | Meaning |
| --- | --- |
| `V(N1)`, `V(Vin)`, `v(vo)` | node voltage — auto names (N1, N2…) or label names, case-insensitive |
| `V(a, b)` | V(a) − V(b) |
| `I(R1)` | current through a part (from its first terminal to its second); collector current for transistors |
| `Ib(Q1)`, `Ic(Q1)`, `Ie(Q1)` | BJT terminal currents |
| `Id(M1)`, `Ig(M1)`, `Is(M1)` | MOSFET terminal currents |
| `V(Vin) / V(Vo)`, `V(OUT) * I(R1)`, `(V(A) - V(B)) / 1k` | arithmetic: `+ − * / ^ ( )`, numbers with SI prefixes, `t` (time), `pi` |
| `abs sqrt exp ln log10 db sin cos tan atan min max sgn` | functions (transient) |
| `V(Vo) / V(Vin)`, `db(V(OUT))`, `ph(I(R1))`, `mag( )`, `re( )`, `im( )`, `conj( )` | AC: complex phasors and functions |
| `f`, `w`, `j` — e.g. `1/(1 + j*f/1k)` | AC: frequency, angular frequency, imaginary unit (compare with a formula) |

Traces are grouped into panels by unit (V, A, W, Ω, dimensionless…). Hover the plot to read
values; the "Click to add" chips and the Properties panel's *Plot* buttons insert names for you.
Auto node names (N1, N2…) can change when you edit the circuit — label the nodes you plot.

**Plot labels.** The bar in the plot's top-right corner sets what a click does:

| Mode | Click | Then |
| --- | --- | --- |
| **Read** | nothing; hover to read values | drag any label to move it |
| **＋ Point** | on a curve: pins a dot with a callout showing x and y (e.g. `t = 1.03 ms`, `2.888 mA`). The nearest curve in that panel is chosen. | drag the dot to slide it along the curve (the value updates); drag the box to move the callout |
| **↗ Slope** | on a curve: labels the derivative dy/dx at that point and draws the tangent line (see below) | same as Point — slide the dot and the slope updates |
| **T Text** | anywhere on the plot: type a label, Enter to place (Esc cancels) | drag to move; double-click to edit |

Slope labels use the curve's own unit divided by the x-axis unit: `V/s` or `A/s` in a transient,
`V/V` for a transfer curve, and on a log-frequency (Bode) axis the slope is per decade —
`dB/dec` (−20 dB/dec for each pole) or `°/dec`. Current against voltage is shown as a conductance
in `S` together with `1/slope` in `Ω` (a diode's dynamic resistance r_d from its I–V curve), and
voltage against current as `Ω`. The derivative is a central difference on the simulated points,
so use a fine step for accurate slopes.

Right-click a label, or select it and press Delete, to remove it; **Clear** removes them all.
Labels belong to each plot kind (transient, AC, DC sweep, impedance), stay put when you resize or
re-run, and are not saved with the circuit.

**Title, axis labels and scales.** Press **Axes** in the plot's bar (or double-click the title area,
the x axis, or a y axis) to open the editor. It has a plot title, and for the x axis and every y
panel (one per unit: V, A, dB, °…) a label, Min / Max, and a Log checkbox:

- Empty Min / Max means automatic; numbers take SI prefixes (`2m`, `10k`, `1Meg`). Setting only one
  end keeps the other automatic. An entry that is not a number is outlined in red and ignored.
- Log x needs x values above 0 (frequency, not time from 0). Log y leaves out values ≤ 0 — handy
  for a diode's I–V curve over many decades.
- Changes apply as you type; **Reset all** returns to automatic with no title or labels; Esc or
  Enter closes the editor. Settings are kept per plot kind across re-runs (not saved with the circuit).
- Point and slope labels follow the axes: on a log y axis the tangent line is drawn correctly, and
  slopes are per decade on a log x axis.

The status bar at the bottom is only for messages; long errors wrap instead of being cut off.

Wires are colored by voltage (blue negative → gray 0 V → red positive), each node gets a
voltage tag (labelled nodes show it at the label), and every part shows its current. Hover
anything for exact values.

Circuits autosave in the browser; **Export/Import** saves them as JSON (this app's lossless format).

**Export SPICE** downloads `circuit.cir`, a standard SPICE netlist you can run in ngspice, LTspice,
PSpice or Xyce. Labelled nodes keep their names (other nodes are N1, N2…, ground is 0). Parts map
to SPICE as: R/C/L; `V … DC` and `I … DC`; VAC as `V … DC offset AC A φ` with `SIN(…)` or `PULSE(…)` for its waveform; BJTs as
`Q` with an `NPN`/`PNP` model (IS, BF, BR, VAF — the same equations); MOSFETs as `M d g s s` with a
LEVEL=1 model (VTO, KP = k, LAMBDA; W = L); diodes, LEDs and Zeners as `D` with IS computed from
"Vf at If", N, and BV/IBV/NBV for Zeners (SPICE's breakdown curve differs slightly in shape). The
analysis line is `.op` (DC), `.tran step stop [UIC]` (transient; "Start from: Zero" → UIC) or
`.ac dec|lin points fstart fstop` (AC), with the other two commented out. The schematic layout is embedded as a `*@circuit-sim`
comment line for a future SPICE import.

## Code layout

```
js/units.js        SI-prefix parsing/formatting, E12 stepping
js/components.js   component registry: geometry, drawing, MNA stamps
js/netlist.js      drawing → nodes (union-find over grid points), wire currents
js/solver.js       MNA solver: DC operating point and transient (Newton–Raphson for transistors)
js/expr.js         plot-expression parser/compiler: V(), I(), labels, arithmetic, functions
js/plot.js         plots (transient, DC sweep, Bode) and plot labels
js/layout.js       resizable panels (drag handles)
js/spice.js        SPICE netlist (.cir) export
js/equivalents.js  DC / AC equivalent-circuit models, drawings and formulas
js/editor.js       canvas editor + result rendering
js/examples.js     example circuits
js/app.js          UI glue
```

### How the AC analysis is built

- `solver.acSweep()` solves the DC operating point, then for each frequency builds a complex MNA
  system (`ComplexMNA`) and solves it with complex Gaussian elimination (`solveComplex`).
- Every part has `stampAC(sys, el, ω, state)` and `currentsAC(...)` in `components.js`; nonlinear
  parts linearise around their converged DC state.
- `expr.compileAC()` evaluates plot expressions with complex arithmetic; `plot.js` draws the
  log-frequency axis and the dB / degree panels.
