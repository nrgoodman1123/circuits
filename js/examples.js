/* Example circuits. Coordinates are grid units; rot is quarter-turns clockwise. */
(function (CS) {
  'use strict';

  // [type, x, y, rot, value, name, extraProps]
  function circuit(comps, wires) {
    return {
      components: comps.map(([type, x, y, rot, value, name, extra]) => ({ type, x, y, rot, value, name, ...(extra || {}) })),
      wires: wires.map(([x1, y1, x2, y2]) => ({ x1, y1, x2, y2 })),
    };
  }

  CS.examples = [
    {
      id: 'divider', name: 'Voltage divider',
      circuit: circuit(
        [['vsource', 2, 4, 1, 10, 'V1'], ['resistor', 2, 2, 0, 1000, 'R1'], ['resistor', 8, 2, 1, 2000, 'R2'], ['ground', 2, 8, 0]],
        [[2, 4, 2, 2], [6, 2, 8, 2], [8, 6, 8, 8], [2, 8, 8, 8]],
      ),
    },
    {
      id: 'bridge', name: 'Wheatstone bridge',
      circuit: circuit(
        [
          ['vsource', 2, 6, 1, 10, 'V1'],
          ['resistor', 6, 4, 1, 1000, 'R1'], ['resistor', 6, 8, 1, 2000, 'R2'],
          ['resistor', 14, 4, 1, 2000, 'R3'], ['resistor', 14, 8, 1, 1000, 'R4'],
          ['resistor', 8, 8, 0, 500, 'R5'],
          ['ground', 2, 14, 0],
        ],
        [
          [2, 6, 2, 2], [2, 2, 6, 2], [6, 2, 14, 2], [6, 4, 6, 2], [14, 2, 14, 4],
          [6, 8, 8, 8], [12, 8, 14, 8],
          [6, 12, 6, 14], [14, 12, 14, 14], [2, 10, 2, 14], [2, 14, 6, 14], [6, 14, 14, 14],
        ],
      ),
    },
    {
      id: 'npn-ce', name: 'NPN common-emitter bias (labels)',
      circuit: circuit(
        [
          ['vsource', -2, 6, 1, 12, 'V1'], ['ground', -2, 10, 0], ['label', -2, 4, 0, undefined, 'VCC'],
          ['resistor', 6, 2, 1, 47000, 'R1'], ['label', 6, 2, 0, undefined, 'VCC'],
          ['resistor', 6, 6, 1, 10000, 'R2'], ['ground', 6, 10, 0],
          ['npn', 12, 6, 0, 100, 'Q1', { br: 1, is: 1e-14, vaf: 0 }],
          ['resistor', 14, 0, 1, 4700, 'RC'], ['label', 14, 0, 0, undefined, 'VCC'],
          ['resistor', 14, 8, 1, 1000, 'RE'], ['ground', 14, 12, 0],
          ['label', 17, 4, 0, undefined, 'OUT'],
        ],
        [[-2, 6, -2, 4], [6, 6, 12, 6], [14, 4, 17, 4]],
      ),
    },
    {
      id: 'pnp-hs', name: 'PNP high-side transistor (labels)',
      circuit: circuit(
        [
          ['vsource', -2, 6, 1, 10, 'V1'], ['ground', -2, 10, 0], ['label', -2, 4, 0, undefined, 'VCC'],
          ['pnp', 10, 6, 2, 100, 'Q1', { br: 1, is: 1e-14, vaf: 0 }],
          ['label', 8, 2, 0, undefined, 'VCC'],
          ['resistor', 8, 8, 1, 1000, 'RL'], ['ground', 8, 12, 0],
          ['resistor', 10, 6, 0, 470000, 'RB'], ['ground', 14, 6, 0],
        ],
        [[-2, 6, -2, 4], [8, 4, 8, 2]],
      ),
    },
    {
      id: 'diodes', name: 'Diode, Zener regulator & LEDs',
      circuit: circuit(
        [
          ['vsource', -4, 6, 1, 9, 'V1'], ['ground', -4, 10, 0], ['label', -4, 4, 0, undefined, 'VCC'],
          // forward-biased LED (lights up)
          ['resistor', 4, 2, 1, 470, 'R1'], ['label', 4, 2, 0, undefined, 'VCC'],
          ['led', 4, 6, 1, 2, 'LED1', { ifr: 10e-3, ion: 1e-3, wl: 630, n: 2 }], ['ground', 4, 10, 0],
          // reverse-biased LED (stays dark)
          ['resistor', 16, 2, 1, 470, 'R2'], ['label', 16, 2, 0, undefined, 'VCC'],
          ['led', 16, 10, 3, 2, 'LED2', { ifr: 10e-3, ion: 1e-3, wl: 525, n: 2 }], ['ground', 16, 10, 0],
          // silicon diode
          ['resistor', 28, 2, 1, 1000, 'R3'], ['label', 28, 2, 0, undefined, 'VCC'],
          ['diode', 28, 6, 1, 0.7, 'D1', { ifr: 1e-3, n: 1 }], ['ground', 28, 10, 0],
          // Zener regulator with a load
          ['resistor', 40, 2, 1, 470, 'R4'], ['label', 40, 2, 0, undefined, 'VCC'],
          ['zener', 40, 10, 3, 5.1, 'DZ1', { izt: 5e-3, nbv: 1, vf: 0.7, ifr: 1e-3, n: 1 }], ['ground', 40, 10, 0],
          ['resistor', 48, 6, 1, 1000, 'RL'], ['ground', 48, 10, 0], ['label', 52, 6, 0, undefined, 'VREG'],
        ],
        [[-4, 6, -4, 4], [40, 6, 48, 6], [48, 6, 52, 6]],
      ),
    },
    {
      id: 'mos', name: 'NMOS amplifier driving a PMOS switch',
      circuit: circuit(
        [
          ['vsource', -2, 6, 1, 10, 'V1'], ['ground', -2, 10, 0], ['label', -2, 4, 0, undefined, 'VDD'],
          ['resistor', 4, 2, 1, 100000, 'R1'], ['label', 4, 2, 0, undefined, 'VDD'],
          ['resistor', 4, 6, 1, 47000, 'R2'], ['ground', 4, 10, 0],
          ['nmos', 8, 6, 0, 1, 'M1', { k: 2e-3, lambda: 0 }],
          ['resistor', 10, 0, 1, 1000, 'RD'], ['label', 10, 0, 0, undefined, 'VDD'], ['ground', 10, 8, 0],
          ['label', 13, 4, 0, undefined, 'OUT'],
          ['pmos', 20, 6, 0, 1, 'M2', { k: 2e-3, lambda: 0 }],
          ['label', 20, 6, 2, undefined, 'OUT'],
          ['label', 22, 2, 0, undefined, 'VDD'],
          ['resistor', 22, 8, 1, 1000, 'RL'], ['ground', 22, 12, 0],
        ],
        [[-2, 6, -2, 4], [4, 6, 8, 6], [10, 4, 13, 4], [22, 4, 22, 2]],
      ),
    },
    {
      id: 'opamp-inv', name: 'Op-amp inverting amplifier (gain −10)',
      circuit: circuit(
        [
          ['vsource', -6, 6, 1, 0.5, 'V1'], ['ground', -6, 10, 0], ['label', -6, 4, 0, undefined, 'VIN'],
          ['resistor', 4, 4, 0, 1000, 'R1'], ['label', 4, 4, 2, undefined, 'VIN'],
          ['opamp', 8, 5, 0, 1e5, 'U1', { vsat: 15, gbw: 1e6 }], ['ground', 8, 6, 0],
          ['resistor', 8, 1, 0, 10000, 'RF'],
          ['label', 14, 5, 0, undefined, 'VOUT'],
        ],
        [[-6, 6, -6, 4], [8, 4, 8, 1], [12, 1, 12, 5], [12, 5, 14, 5]],
      ),
    },
    {
      id: 'switch-led', name: 'Switch & LED — click the switch',
      circuit: circuit(
        [
          ['vsource', -2, 6, 1, 9, 'V1'], ['ground', -2, 10, 0],
          ['switch', 2, 2, 0, undefined, 'SW1', { closed: false, ron: 0.01, tsw: 0 }],
          ['resistor', 6, 2, 0, 470, 'R1'],
          ['led', 10, 2, 1, 2, 'LED1', { ifr: 10e-3, ion: 1e-3, wl: 525, n: 2 }], ['ground', 10, 6, 0],
        ],
        [[-2, 6, -2, 2], [-2, 2, 2, 2]],
      ),
    },
    {
      id: 'transformer', name: 'Step-down transformer 5:1 (transient)',
      sim: { analysis: 'tran', tStop: '50m', dt: '50u', start: 'op', exprs: ['V(VPRI)', 'V(VSEC)', 'I(RL)'] },
      circuit: circuit(
        [
          ['acsource', -2, 6, 1, 10, 'V1', { freq: 60 }], ['ground', -2, 10, 0], ['label', -2, 4, 2, undefined, 'VPRI'],
          ['transformer', 4, 6, 0, 5, 'T1', { lm: 0 }], ['ground', 4, 8, 0], ['ground', 8, 8, 0],
          ['resistor', 10, 4, 1, 100, 'RL'], ['label', 10, 4, 0, undefined, 'VSEC'],
        ],
        [[-2, 6, -2, 4], [-2, 4, 4, 4], [8, 4, 10, 4], [8, 8, 10, 8]],
      ),
    },
    {
      id: 'diode-iv', name: 'Diode I–V curve (DC sweep)',
      sim: { analysis: 'dcsweep', dcsweep: { src: 'V1', start: '-2', stop: '5', step: '10m', src2: '', exprs: ['I(D1)', 'V(VD)'] } },
      circuit: circuit(
        [
          ['vsource', -2, 6, 1, 1, 'V1'], ['ground', -2, 10, 0],
          ['resistor', 2, 2, 0, 100, 'R1'],
          ['diode', 6, 2, 1, 0.7, 'D1'], ['ground', 6, 6, 0], ['label', 9, 2, 0, undefined, 'VD'],
        ],
        [[-2, 6, -2, 2], [-2, 2, 2, 2], [6, 2, 9, 2]],
      ),
    },
    {
      id: 'bjt-curves', name: 'NPN output characteristics (DC sweep)',
      sim: { analysis: 'dcsweep', dcsweep: { src: 'VCE', start: '0', stop: '10', step: '50m', src2: 'IB', start2: '10u', stop2: '50u', step2: '10u', exprs: ['Ic(Q1)'] } },
      circuit: circuit(
        [
          ['isource', 0, 8, 3, 20e-6, 'IB'], ['ground', 0, 8, 0],
          ['npn', 6, 4, 0, 100, 'Q1', { br: 1, is: 1e-14, vaf: 50 }], ['ground', 8, 6, 0],
          ['vsource', 14, 2, 1, 5, 'VCE'], ['ground', 14, 6, 0],
        ],
        [[0, 4, 6, 4], [8, 2, 14, 2]],
      ),
    },
    {
      id: 'nmos-vtc', name: 'NMOS inverter transfer curve (DC sweep)',
      sim: { analysis: 'dcsweep', dcsweep: { src: 'VIN', start: '0', stop: '5', step: '10m', src2: '', exprs: ['V(OUT)', 'Id(M1)'] } },
      circuit: circuit(
        [
          ['vsource', -8, 6, 1, 5, 'VDD'], ['ground', -8, 10, 0], ['label', -8, 4, 0, undefined, 'VDD'],
          ['vsource', -2, 6, 1, 0, 'VIN'], ['ground', -2, 10, 0],
          ['nmos', 4, 6, 0, 1, 'M1', { k: 1e-3, lambda: 0 }], ['ground', 6, 8, 0],
          ['resistor', 6, 0, 1, 10000, 'RD'], ['label', 6, 0, 0, undefined, 'VDD'],
          ['label', 9, 4, 0, undefined, 'OUT'],
        ],
        [[-8, 6, -8, 4], [-2, 6, 4, 6], [6, 4, 9, 4]],
      ),
    },
    {
      id: 'square-rc', name: 'Square wave into RC (transient)',
      sim: { analysis: 'tran', tStop: '3m', dt: '2u', start: 'op', exprs: ['V(Vin)', 'V(Vo)', 'I(C1)'] },
      circuit: circuit(
        [
          ['acsource', 2, 4, 1, 5, 'V1', { freq: 1000, wave: 'square', offset: 0, phase: 0, duty: 50 }],
          ['resistor', 2, 2, 0, 1000, 'R1'], ['capacitor', 8, 2, 1, 100e-9, 'C1'], ['ground', 2, 8, 0],
          ['label', 2, 2, 2, undefined, 'Vin'], ['label', 8, 2, 0, undefined, 'Vo'],
        ],
        [[2, 4, 2, 2], [6, 2, 8, 2], [8, 6, 8, 8], [2, 8, 8, 8]],
      ),
    },
    {
      id: 'rc-tran', name: 'RC charging (transient)',
      sim: { analysis: 'tran', tStop: '5m', dt: '5u', start: 'zero', exprs: ['V(OUT)', 'I(C1)'] },
      circuit: circuit(
        [
          ['vsource', 2, 4, 1, 5, 'V1'], ['resistor', 2, 2, 0, 1000, 'R1'], ['capacitor', 8, 2, 1, 1e-6, 'C1'],
          ['ground', 2, 8, 0], ['label', 8, 2, 0, undefined, 'OUT'],
        ],
        [[2, 4, 2, 2], [6, 2, 8, 2], [8, 6, 8, 8], [2, 8, 8, 8]],
      ),
    },
    {
      id: 'rc-lowpass', name: 'Sine into RC low-pass (transient)',
      sim: { analysis: 'tran', tStop: '5m', dt: '5u', start: 'op', exprs: ['V(Vin)', 'V(Vo)', 'I(R1)'] },
      circuit: circuit(
        [
          ['acsource', 2, 4, 1, 5, 'V1', { freq: 1000 }], ['resistor', 2, 2, 0, 1000, 'R1'],
          ['capacitor', 8, 2, 1, 220e-9, 'C1'], ['ground', 2, 8, 0],
          ['label', 2, 2, 2, undefined, 'Vin'], ['label', 8, 2, 0, undefined, 'Vo'],
        ],
        [[2, 4, 2, 2], [6, 2, 8, 2], [8, 6, 8, 8], [2, 8, 8, 8]],
      ),
    },
    {
      id: 'ce-amp', name: 'Common-emitter amplifier (transient)',
      sim: { analysis: 'tran', tStop: '5m', dt: '5u', start: 'op', exprs: ['V(VIN)', 'V(VO)', 'V(VO) / V(VIN)', 'Ic(Q1)'] },
      circuit: circuit(
        [
          ['vsource', -8, 6, 1, 12, 'V1'], ['ground', -8, 10, 0], ['label', -8, 4, 0, undefined, 'VCC'],
          ['acsource', -2, 6, 1, 0.01, 'VS', { freq: 1000 }], ['ground', -2, 10, 0], ['label', -2, 4, 0, undefined, 'VIN'],
          ['capacitor', 2, 6, 0, 10e-6, 'CIN'],
          ['resistor', 6, 2, 1, 47000, 'R1'], ['label', 6, 2, 0, undefined, 'VCC'],
          ['resistor', 6, 6, 1, 10000, 'R2'], ['ground', 6, 10, 0],
          ['npn', 12, 6, 0, 100, 'Q1', { br: 1, is: 1e-14, vaf: 0 }],
          ['resistor', 14, 0, 1, 4700, 'RC'], ['label', 14, 0, 0, undefined, 'VCC'],
          ['resistor', 14, 8, 1, 1000, 'RE'], ['ground', 14, 12, 0],
          ['capacitor', 17, 4, 0, 10e-6, 'COUT'],
          ['resistor', 21, 4, 1, 10000, 'RL'], ['ground', 21, 8, 0], ['label', 23, 4, 0, undefined, 'VO'],
        ],
        [[-8, 6, -8, 4], [-2, 6, -2, 4], [-2, 6, 2, 6], [6, 6, 12, 6], [14, 4, 17, 4], [21, 4, 23, 4]],
      ),
    },
    {
      id: 'ac-rc', name: 'RC low-pass Bode plot (AC)',
      sim: {
        analysis: 'ac', exprs: ['V(Vo)'],
        ac: { fStart: '10', fStop: '1Meg', points: '50', sweep: 'dec', mag: 'db', exprs: ['V(Vo) / V(Vin)'] },
      },
      circuit: circuit(
        [
          ['acsource', 2, 4, 1, 1, 'V1', { freq: 1000 }], ['resistor', 2, 2, 0, 1000, 'R1'],
          ['capacitor', 8, 2, 1, 220e-9, 'C1'], ['ground', 2, 8, 0],
          ['label', 2, 2, 2, undefined, 'Vin'], ['label', 8, 2, 0, undefined, 'Vo'],
        ],
        [[2, 4, 2, 2], [6, 2, 8, 2], [8, 6, 8, 8], [2, 8, 8, 8]],
      ),
    },
    {
      id: 'ac-rlc', name: 'Series RLC band-pass (AC)',
      sim: {
        analysis: 'ac',
        ac: { fStart: '100', fStop: '100k', points: '100', sweep: 'dec', mag: 'db', exprs: ['V(OUT) / V(IN)', 'I(L1)'] },
      },
      circuit: circuit(
        [
          ['acsource', 2, 4, 1, 1, 'V1', { freq: 1000 }], ['ground', 2, 8, 0], ['label', 2, 2, 2, undefined, 'IN'],
          ['inductor', 2, 2, 0, 1e-3, 'L1'], ['capacitor', 6, 2, 0, 1e-6, 'C1'],
          ['resistor', 10, 2, 1, 20, 'R1'], ['ground', 10, 6, 0], ['label', 10, 2, 0, undefined, 'OUT'],
        ],
        [[2, 4, 2, 2]],
      ),
    },
    {
      id: 'ce-ac', name: 'Common-emitter amplifier frequency response (AC)',
      sim: {
        analysis: 'ac', exprs: ['V(VIN)', 'V(VO)'], tStop: '5m', dt: '5u', start: 'op',
        ac: { fStart: '100m', fStop: '1Meg', points: '30', sweep: 'dec', mag: 'db', exprs: ['V(VO) / V(VIN)'] },
      },
      circuit: null, // filled in below from the transient CE example
    },
  ];
  const ce = CS.examples.find((e) => e.id === 'ce-amp');
  CS.examples.find((e) => e.id === 'ce-ac').circuit = JSON.parse(JSON.stringify(ce.circuit));
})(window.CS = window.CS || {});
