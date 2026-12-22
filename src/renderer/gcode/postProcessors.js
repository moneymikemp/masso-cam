// Post-processor registry for DMDCAM.
// Defines coreGenerate() (shared move emitter) plus hook sets for each supported
// controller.  postprocessor.js imports generateForPP() and dispatches to the
// correct hook set based on cfg.postProcessor.

import { applyPathRules } from './pathRules';
import { fitArcs } from './fitArcs';

// Text going inside a G-code ( ) comment: controllers reject a '(' or ')' in
// a comment (LinuxCNC stops with "nested comment"), and some choke on
// non-ASCII, so brackets replace parentheses and dashes/quotes go plain.
export function commentText(s) {
  return String(s ?? '')
    .replace(/\(/g, '[').replace(/\)/g, ']')
    .replace(/[\u2012-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ').trim();
}

// ── Shared move emitter ───────────────────────────────────────────────────────

export function coreGenerate(operations, cfg, hooks) {
  // Retracts at tool changes and at the end must clear the tallest operation.
  let highest = -Infinity;
  for (const op of operations) if (op.enabled && op.type !== 'plasma') for (const m of op.toolpath?.moves || []) if (m.type === 'rapid' && m.z > highest) highest = m.z;
  if (highest > -Infinity) cfg = { ...cfg, safeZ: Math.max(cfg.safeZ ?? 25, highest), toolChangeZ: Math.max(cfg.toolChangeZ ?? 50, highest) };
  const dec = cfg.units === 'inch' ? 4 : 3;
  const uf  = cfg.units === 'inch' ? 1 / 25.4 : 1;
  const lines = [];
  let lineNum = cfg.lineIncrement || 10;
  let currentToolId = null;
  let currentSpindle = 0;
  let currentFeed = 0;
  let modalG = null;

  function n() {
    if (!cfg.lineNumbering) return '';
    const s = `N${lineNum} `;
    lineNum += (cfg.lineIncrement || 10);
    return s;
  }
  function fmt(v)  { return (v * uf).toFixed(dec); }
  function fmtC(v) { return (v * uf).toFixed(dec + 1); } // arc centers: one more digit keeps both ends on the same radius
  function fmtF(v) { return (v * uf).toFixed(cfg.units === 'inch' ? 2 : 0); }

  const sox = cfg.stockOriginX ?? 0;
  const soy = cfg.stockOriginY ?? 0;
  function fmtX(v) { return fmt(v - sox); }
  function fmtY(v) { return fmt(v - soy); }

  // pos/traveled (mm, world) and state are for posts that need them (CommandCNC
  // touch-off spacing, end-of-cut extension); op is the operation being posted.
  const ctx = { cfg, n, fmt, fmtF, fmtX, fmtY, pos: { x: 0, y: 0 }, traveled: 0, state: {}, op: null };
  function moveTo(move) {
    const x = move.x ?? ctx.pos.x, y = move.y ?? ctx.pos.y;
    ctx.traveled += Math.hypot(x - ctx.pos.x, y - ctx.pos.y);
    ctx.pos = { x, y };
  }

  function emit(l) { lines.push(l); }
  function emitAll(arr) { if (arr?.length) arr.forEach(l => emit(l)); }

  emitAll(hooks.programStart(ctx));

  function emitMoves(moves) {
    modalG = null; currentFeed = 0;
    for (let mi = 0; mi < moves.length; mi++) {
      const move = moves[mi];
      if (move.x !== undefined || move.y !== undefined) moveTo(move);
      switch (move.type) {
        case 'rapid': {
          const p = ['G0'];
          if (move.x !== undefined) p.push(`X${fmtX(move.x)}`);
          if (move.y !== undefined) p.push(`Y${fmtY(move.y)}`);
          if (move.z !== undefined) p.push(`Z${fmt(move.z)}`);
          emit(`${n()}${p.join(' ')}`); modalG = 'G0'; break;
        }
        case 'feed': {
          const p = [];
          if (modalG !== 'G1') { p.push('G1'); modalG = 'G1'; }
          if (move.x !== undefined) p.push(`X${fmtX(move.x)}`);
          if (move.y !== undefined) p.push(`Y${fmtY(move.y)}`);
          if (move.z !== undefined) p.push(`Z${fmt(move.z)}`);
          if (move.f !== undefined && move.f !== currentFeed) {
            p.push(`F${fmtF(move.f)}`); currentFeed = move.f;
          }
          if (p.length > 0) emit(`${n()}${p.join(' ')}`); break;
        }
        case 'arc_cw': {
          const p = ['G2'];
          if (move.x !== undefined) p.push(`X${fmtX(move.x)}`);
          if (move.y !== undefined) p.push(`Y${fmtY(move.y)}`);
          if (move.z !== undefined) p.push(`Z${fmt(move.z)}`);
          if (move.i !== undefined) p.push(`I${fmtC(move.i)}`);
          if (move.j !== undefined) p.push(`J${fmtC(move.j)}`);
          if (move.f !== undefined) { p.push(`F${fmtF(move.f)}`); currentFeed = move.f; }
          emit(`${n()}${p.join(' ')}`); modalG = 'G2'; break;
        }
        case 'arc_ccw': {
          const p = ['G3'];
          if (move.x !== undefined) p.push(`X${fmtX(move.x)}`);
          if (move.y !== undefined) p.push(`Y${fmtY(move.y)}`);
          if (move.z !== undefined) p.push(`Z${fmt(move.z)}`);
          if (move.i !== undefined) p.push(`I${fmtC(move.i)}`);
          if (move.j !== undefined) p.push(`J${fmtC(move.j)}`);
          if (move.f !== undefined) { p.push(`F${fmtF(move.f)}`); currentFeed = move.f; }
          emit(`${n()}${p.join(' ')}`); modalG = 'G3'; break;
        }
        case 'dwell':
          emit(`${n()}G4 P${hooks.dwellMs ? Math.round(move.p) : +(move.p / 1000).toFixed(3)}`); break; // move.p is ms
        // Plasma: torch on/off around each cut (only the plasma posts define
        // these). torchOn also gets the cut's length, up to its torch_off.
        // The hooks may move Z with their own feed, so G1 and F go out again.
        case 'torch_on': {
          let cutLength = 0, at = { ...ctx.pos };
          for (let k = mi + 1; k < moves.length && moves[k].type !== 'torch_off'; k++) {
            const m = moves[k];
            if (m.x === undefined && m.y === undefined) continue;
            const to = { x: m.x ?? at.x, y: m.y ?? at.y };
            cutLength += Math.hypot(to.x - at.x, to.y - at.y);
            at = to;
          }
          emitAll(hooks.torchOn?.(ctx, { cutLength, thcOff: !!move.thcOff, thcNote: move.thcNote })); modalG = null; currentFeed = 0; break;
        }
        // Plasma path rules: THC off/on partway along a cut.
        case 'thc':
          emitAll(hooks.thc?.(ctx, move.on)); break;
        case 'torch_off':
          emitAll(hooks.torchOff?.(ctx)); modalG = null; currentFeed = 0; break;
        default: break;
      }
    }
  }

  for (const op of operations) {
    if (!op.enabled) continue;
    const { toolpath, tool, params } = op;
    if (!toolpath?.moves?.length) continue;

    ctx.op = op;
    emit('');
    emit(`(--- ${commentText(op.name)} [${op.type}] ---)`);
    emitAll(hooks.opStart?.(op, ctx));
    if (op.type !== 'plasma') emit(`; ${params?.climb === false ? 'Conventional' : 'Climb'}`);
    if (tool) emit(`(Tool: ${commentText(tool.name)} dia=${tool.diameter}mm)`);
    if (toolpath.warnings?.length) {
      toolpath.warnings.forEach(w => emit(`(WARNING: ${commentText(w)})`));
    }

    if (tool && tool.id !== currentToolId) {
      const toolNum = cfg.toolNumbers?.[String(tool.id)] ?? tool.tool_number ?? tool.toolNumber ?? 1;
      emit('');
      emitAll(hooks.toolChange({ ...tool, _resolvedNum: toolNum }, ctx));
      currentToolId = tool.id;
      currentSpindle = 0;
    }

    const rpm = params?.spindleRpm || tool?.feeds?.[0]?.spindle_rpm || 18000;
    if (op.type !== 'plasma' && rpm !== currentSpindle) {
      emitAll(hooks.spindleOn(rpm, ctx));
      currentSpindle = rpm;
    }

    emitAll(hooks.coolantOn(ctx));

    if (toolpath.subToolpaths?.length > 0) {
      let activeToolKey = null;
      for (const sub of toolpath.subToolpaths) {
        if (!sub.moves?.length) continue;
        emit('');
        emit(`(Pass: ${commentText(sub.name)})`);
        const subKey = sub.toolKey ?? sub.toolHint ?? null;
        if (subKey !== activeToolKey) {
          emitAll(hooks.subPassChange(sub, ctx));
          activeToolKey = subKey;
        }
        emitAll(hooks.coolantOn(ctx));
        emitMoves(sub.moves);
      }
    } else {
      const ready = hooks.prepareMoves ? hooks.prepareMoves(toolpath.moves, ctx) : toolpath.moves;
      emitMoves(op.type === 'plasma' ? fitArcs(ready) : ready);
    }
  }

  emit('');
  emit('(--- End of Program ---)');
  emitAll(hooks.programEnd(ctx));

  return lines.join('\n');
}

// ── Settings spec field helpers ───────────────────────────────────────────────
// Used by MachineProfilesModal to render form fields dynamically.

const SPEC_UNITS          = { key:'units',          label:'Output Units',       type:'select',   options:[{v:'mm',l:'Metric (mm) — G21'},{v:'inch',l:'Imperial (inch) — G20'}] };
const SPEC_COOLANT        = { key:'coolant',         label:'Coolant',            type:'select',   options:[{v:'off',l:'Off'},{v:'flood',l:'Flood (M8)'},{v:'mist',l:'Mist (M7)'}] };
const SPEC_SPINDLE_DELAY  = { key:'spindleDelay',    label:'Spindle Ramp Delay', type:'number',   unit:'sec', min:0, max:30, step:0.5, note:'Dwell after M3 before moving' };
const SPEC_SAFE_Z         = { key:'safeZ',           label:'Safe Z',             type:'number',   unit:'mm',  step:1 };
const SPEC_TOOL_CHANGE_Z  = { key:'toolChangeZ',     label:'Tool Change Z',      type:'number',   unit:'mm',  step:1 };
const SPEC_LINE_NUMBERING = { key:'lineNumbering',   label:'Line Numbers',       type:'checkbox' };
const SPEC_LINE_INCREMENT = { key:'lineIncrement',   label:'Line Increment',     type:'number',   min:1, max:100, step:1 };
const SPEC_HOME_AT_END    = { key:'homeAtEnd',       label:'Home at End (G28)',  type:'checkbox' };
const SPEC_HEADER         = { key:'programHeader',   label:'Program Header',     type:'textarea', note:'Custom lines after the main header block' };
const SPEC_FOOTER         = { key:'programFooter',   label:'Program Footer',     type:'textarea', note:'Custom lines before M30 / M2' };

const COMMON_SPEC = [SPEC_UNITS, SPEC_COOLANT, SPEC_SPINDLE_DELAY, SPEC_SAFE_Z, SPEC_TOOL_CHANGE_Z, SPEC_LINE_NUMBERING, SPEC_LINE_INCREMENT, SPEC_HOME_AT_END, SPEC_HEADER, SPEC_FOOTER];

const COMMON_DEFAULTS = {
  units: 'mm', coolant: 'off', spindleDelay: 3, safeZ: 25, toolChangeZ: 50,
  lineNumbering: true, lineIncrement: 10, homeAtEnd: false,
  programHeader: '', programFooter: '',
};

// ── Hook utilities ────────────────────────────────────────────────────────────

function pushFooter(arr, { cfg }) {
  if (cfg.programFooter) { arr.push(''); cfg.programFooter.split('\n').forEach(l => arr.push(l)); }
}

// ── Masso G3 ─────────────────────────────────────────────────────────────────
// - No G43/G49 (Masso handles tool offsets internally)
// - T# M6 format
// - G4 P in milliseconds

const massoG3Hooks = {
  dwellMs: true,
  programStart: ({ cfg, n }) => {
    const ls = [
      '%',
      `(DMDCAM - Masso G3 - Generated ${new Date().toLocaleString()})`,
      `(Units: ${cfg.units === 'mm' ? 'Metric mm' : 'Imperial inch'})`,
      '',
      `${n()}${cfg.units === 'mm' ? 'G21' : 'G20'}`,
      `${n()}G90 G17 G94`,
    ];
    if (cfg.wcs) ls.push(`${n()}${cfg.wcs} (Work offset)`);
    ls.push('(NOTE: No G43/G49 - Masso handles tool offsets internally)');
    if (cfg.programHeader) { ls.push('', '(--- Custom Header ---)'); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
    return ls;
  },
  toolChange: ({ _resolvedNum, name }, { cfg, n, fmt }) => {
    const ls = [
      `${n()}G0 Z${fmt(cfg.toolChangeZ)} (Retract)`,
      `${n()}M5 (Spindle off)`,
    ];
    if (cfg.coolant !== 'off') ls.push(`${n()}M9 (Coolant off)`);
    ls.push(`${n()}T${_resolvedNum} M6 (Tool: ${commentText(name)})`);
    return ls;
  },
  spindleOn: (rpm, { cfg, n }) => {
    const ls = [`${n()}S${rpm} M3`];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${Math.round(cfg.spindleDelay * 1000)}`);
    return ls;
  },
  coolantOn: ({ cfg, n }) => {
    if (cfg.coolant === 'flood') return [`${n()}M8`];
    if (cfg.coolant === 'mist')  return [`${n()}M7`];
    return [];
  },
  subPassChange: (sub, { cfg, n, fmt }) => {
    const ls = [
      `${n()}G0 Z${fmt(cfg.safeZ)}`,
      `${n()}M5`,
      `${n()}M0 (Install: ${commentText(sub.toolDesc || sub.name)})`,
      `${n()}S${sub.rpm || 18000} M3`,
    ];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${Math.round(cfg.spindleDelay * 1000)}`);
    return ls;
  },
  programEnd: (ctx) => {
    const { cfg, n, fmt } = ctx;
    const ls = [`${n()}M5 (Spindle off)`];
    if (cfg.coolant !== 'off') ls.push(`${n()}M9 (Coolant off)`);
    if (cfg.homeAtEnd) {
      ls.push(`${n()}G0 Z${fmt(cfg.toolChangeZ)}`);
      ls.push(`${n()}G28 (Return to machine home)`);
    } else {
      ls.push(`${n()}G0 Z${fmt(cfg.safeZ)}`);
    }
    pushFooter(ls, ctx);
    ls.push(`${n()}M30`);
    ls.push('%');
    return ls;
  },
};

// ── LinuxCNC ──────────────────────────────────────────────────────────────────
// - G43/G49 tool length compensation (optional)
// - M3 S{rpm} order (M-code before S-word)
// - G4 P in seconds
// - M2 or M30 end code

const linuxcncHooks = {
  programStart: ({ cfg, n }) => {
    const ls = [
      '%',
      `(DMDCAM - LinuxCNC - Generated ${new Date().toLocaleString()})`,
      `(Units: ${cfg.units === 'mm' ? 'Metric mm' : 'Imperial inch'})`,
      '',
      `${n()}${cfg.units === 'mm' ? 'G21' : 'G20'}`,
      `${n()}G90 G17 G94 G40 G49`,
    ];
    if (cfg.wcs) ls.push(`${n()}${cfg.wcs}`);
    if (cfg.programHeader) { ls.push('', '(--- Custom Header ---)'); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
    return ls;
  },
  toolChange: ({ _resolvedNum, name }, { cfg, n, fmt }) => {
    const ls = [
      `${n()}G0 Z${fmt(cfg.toolChangeZ)}`,
      `${n()}M5`,
    ];
    if (cfg.coolant !== 'off') ls.push(`${n()}M9`);
    ls.push(`${n()}G49 (Cancel tool length comp)`);
    ls.push(`${n()}T${_resolvedNum} M6 (${commentText(name) || 'Tool change'})`);
    if (cfg.toolLengthComp) ls.push(`${n()}G43 H${_resolvedNum} (Tool length compensation)`);
    return ls;
  },
  spindleOn: (rpm, { cfg, n }) => {
    const ls = [`${n()}M3 S${rpm}`];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${cfg.spindleDelay}`);
    return ls;
  },
  coolantOn: ({ cfg, n }) => {
    if (cfg.coolant === 'flood') return [`${n()}M8`];
    if (cfg.coolant === 'mist')  return [`${n()}M7`];
    return [];
  },
  subPassChange: (sub, { cfg, n, fmt }) => {
    const ls = [
      `${n()}G0 Z${fmt(cfg.safeZ)}`,
      `${n()}M5`,
      `${n()}M0 (Install: ${commentText(sub.toolDesc || sub.name)})`,
      `${n()}M3 S${sub.rpm || 18000}`,
    ];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${cfg.spindleDelay}`);
    return ls;
  },
  programEnd: (ctx) => {
    const { cfg, n, fmt } = ctx;
    const ls = [`${n()}M5`];
    if (cfg.coolant !== 'off') ls.push(`${n()}M9`);
    if (cfg.toolLengthComp) ls.push(`${n()}G49`);
    if (cfg.homeAtEnd) {
      ls.push(`${n()}G0 Z${fmt(cfg.toolChangeZ)}`);
      ls.push(`${n()}G28`);
    } else {
      ls.push(`${n()}G0 Z${fmt(cfg.safeZ)}`);
    }
    pushFooter(ls, ctx);
    ls.push(`${n()}${cfg.programEndCode || 'M2'}`);
    ls.push('%');
    return ls;
  },
};

// ── GRBL ──────────────────────────────────────────────────────────────────────
// - No automatic tool changes (M0 manual pause)
// - S value is scaled 0–$30 (cfg.maxSpindleSpeed) from real RPM
// - No coolant M-codes by default
// - G4 P in seconds
// - M2 program end, no % delimiters

const grblHooks = {
  programStart: ({ cfg, n }) => {
    const ls = [
      `(DMDCAM - GRBL 1.1 - Generated ${new Date().toLocaleString()})`,
      `(Units: ${cfg.units === 'mm' ? 'mm' : 'inch'})`,
      '',
      `${n()}${cfg.units === 'mm' ? 'G21' : 'G20'}`,
      `${n()}G90 G17 G94`,
    ];
    if (cfg.wcs) ls.push(`${n()}${cfg.wcs}`);
    if (cfg.programHeader) { ls.push(''); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
    return ls;
  },
  toolChange: ({ _resolvedNum, name }, { cfg, n, fmt }) => [
    `${n()}G0 Z${fmt(cfg.safeZ)}`,
    `${n()}M5`,
    `${n()}M0 (Manual tool change: T${_resolvedNum} ${commentText(name)})`,
  ],
  spindleOn: (rpm, { cfg, n }) => {
    const maxS = cfg.maxSpindleSpeed || 1000;
    const machineMax = cfg.machineMaxSpindle || 24000;
    const s = Math.min(Math.round((rpm / machineMax) * maxS), maxS);
    const ls = [`${n()}M3 S${s}`];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${cfg.spindleDelay}`);
    return ls;
  },
  coolantOn: () => [],
  subPassChange: (sub, { cfg, n, fmt }) => [
    `${n()}G0 Z${fmt(cfg.safeZ)}`,
    `${n()}M5`,
    `${n()}M0 (Change to: ${commentText(sub.toolDesc || sub.name)})`,
    ...grblHooks.spindleOn(sub.rpm || 18000, { cfg, n }),
  ],
  programEnd: (ctx) => {
    const { cfg, n, fmt } = ctx;
    const ls = [`${n()}M5`, `${n()}G0 Z${fmt(cfg.safeZ)}`];
    pushFooter(ls, ctx);
    ls.push(`${n()}M2`);
    return ls;
  },
};

// ── Mach3 ─────────────────────────────────────────────────────────────────────
// - T# M6 tool change
// - M3 S{rpm} spindle (S after M-code)
// - M8/M9 coolant, G4 P in seconds
// - M30 program end

const mach3Hooks = {
  programStart: ({ cfg, n }) => {
    const ls = [
      '%',
      `(DMDCAM - Mach3 - Generated ${new Date().toLocaleString()})`,
      `(Units: ${cfg.units === 'mm' ? 'Metric mm' : 'Imperial inch'})`,
      '',
      `${n()}${cfg.units === 'mm' ? 'G21' : 'G20'}`,
      `${n()}G90 G17 G94`,
    ];
    if (cfg.wcs) ls.push(`${n()}${cfg.wcs}`);
    if (cfg.programHeader) { ls.push('', '(--- Custom Header ---)'); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
    return ls;
  },
  toolChange: ({ _resolvedNum, name }, { cfg, n, fmt }) => {
    const ls = [
      `${n()}G0 Z${fmt(cfg.toolChangeZ)}`,
      `${n()}M5`,
    ];
    if (cfg.coolant !== 'off') ls.push(`${n()}M9`);
    ls.push(`${n()}T${_resolvedNum} M6 (${commentText(name) || 'Tool change'})`);
    return ls;
  },
  spindleOn: (rpm, { cfg, n }) => {
    const ls = [`${n()}M3 S${rpm}`];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${cfg.spindleDelay}`);
    return ls;
  },
  coolantOn: ({ cfg, n }) => {
    if (cfg.coolant === 'flood') return [`${n()}M8`];
    if (cfg.coolant === 'mist')  return [`${n()}M7`];
    return [];
  },
  subPassChange: (sub, { cfg, n, fmt }) => {
    const ls = [
      `${n()}G0 Z${fmt(cfg.safeZ)}`,
      `${n()}M5`,
      `${n()}M0 (Install: ${commentText(sub.toolDesc || sub.name)})`,
      `${n()}M3 S${sub.rpm || 18000}`,
    ];
    if (cfg.spindleDelay > 0) ls.push(`${n()}G4 P${cfg.spindleDelay}`);
    return ls;
  },
  programEnd: (ctx) => {
    const { cfg, n, fmt } = ctx;
    const ls = [`${n()}M5`];
    if (cfg.coolant !== 'off') ls.push(`${n()}M9`);
    if (cfg.homeAtEnd) {
      ls.push(`${n()}G0 Z${fmt(cfg.toolChangeZ)}`);
      ls.push(`${n()}G28`);
    } else {
      ls.push(`${n()}G0 Z${fmt(cfg.safeZ)}`);
    }
    pushFooter(ls, ctx);
    ls.push(`${n()}M30`);
    ls.push('%');
    return ls;
  },
};

// ── Mach4, UCCNC, Centroid CNC12 ─────────────────────────────────────────────
// These share the same tool change / spindle / coolant / footer as Mach3.
// Only the program start comment differs.

function makeMach3Variant(controllerName) {
  return {
    ...mach3Hooks,
    programStart: ({ cfg, n }) => {
      const ls = [
        '%',
        `(DMDCAM - ${controllerName} - Generated ${new Date().toLocaleString()})`,
        `(Units: ${cfg.units === 'mm' ? 'Metric mm' : 'Imperial inch'})`,
        '',
        `${n()}${cfg.units === 'mm' ? 'G21' : 'G20'}`,
        `${n()}G90 G17 G94`,
      ];
      if (cfg.wcs) ls.push(`${n()}${cfg.wcs}`);
      if (cfg.programHeader) { ls.push('', '(--- Custom Header ---)'); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
      return ls;
    },
  };
}

const mach4Hooks    = makeMach3Variant('Mach4');
const uccncHooks    = makeMach3Variant('UCCNC');
const centroidHooks = makeMach3Variant('Centroid CNC12');

// ── DMD-C3 Plasma (FluidNC) ───────────────────────────────────────────────────
// For the DMD-C3 Plasma Control app, which runs programs on a FluidNC board
// and fills in each pierce (touch-off, pierce height, delay, cut height)
// from its own Material Library. So this post writes only the path:
// - M3 / M5 around each cut (torch on/off), no S word
// - no tool changes, spindle speeds, coolant, Z moves or G28
// - the "(DMD-C3 material: …)" tag, so the Plasma app picks the material
//   and warns if a different one's kerf doesn't match the path
// Used from the PLASMA screen only (not listed in Machine Profiles).

const dmdPlasmaHooks = {
  programStart: ({ cfg, n }) => {
    const ls = [
      `(DMDCAM - DMD-C3 Plasma FluidNC - Generated ${new Date().toLocaleString()})`,
    ];
    if (cfg.plasmaMaterialTag) ls.push(cfg.plasmaMaterialTag);
    ls.push(
      `(Units: ${cfg.units === 'mm' ? 'mm' : 'inch'})`,
      '',
      `${n()}${cfg.units === 'mm' ? 'G21' : 'G20'}`,
      `${n()}G90 G17 G94`,
      `${n()}M5`,
    );
    if (cfg.programHeader) { ls.push(''); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
    return ls;
  },
  toolChange: () => [],
  spindleOn: () => [],
  coolantOn: () => [],
  subPassChange: () => [],
  torchOn: ({ n }) => [`${n()}M3`],
  torchOff: ({ n }) => [`${n()}M5`],
  programEnd: (ctx) => {
    const { n } = ctx;
    const ls = [`${n()}M5`];
    pushFooter(ls, ctx);
    ls.push(`${n()}M30`);
    return ls;
  },
};

// ── CandCNC CommandCNC plasma (LinuxCNC + DTHC IV) ────────────────────────────
// Follows CandCNC's SheetCam post "CandCNCPlasmaLLCNC" rev 30B: DTHC values
// set with M68 E0 Q<code><value> (3 = volts, 4 = amps, 8 = air psi, 5 = THC
// delay ×10, 1 = soft-pierce amps, 10/20 = THC off/on, 80/89 = AutoSet
// on/off, 900 = global THC on), M67 E0 Q20/Q10 to switch the THC with
// motion, and CommandCNC's o<touchoff>/o<endcut> subroutines. Kerf is
// already in the path (G40). Per-cut values (op._cut: pierceHeight,
// cutHeight, pierceDelay, volts, amps — mm/s/V/A) come from the material
// library; the rest are machine settings (lengths in mm).

const cncNote = cfg => (code, note) => (cfg.comments ? `${code}  (${note})` : code);

const commandCncHooks = {
  programStart: ({ cfg, fmt, state }) => {
    const c = cncNote(cfg);
    state.setup = null;
    state.touchedAt = null;
    const ls = [`(DMDCAM - CandCNC CommandCNC Plasma - Generated ${new Date().toLocaleString()})`];
    if (cfg.plasmaMaterialName) ls.push(`(Material: ${commentText(cfg.plasmaMaterialName)})`);
    ls.push(
      cfg.units === 'mm' ? 'G21 (Units: Metric)' : 'G20 (Units: Inches)',
      'F10.0',
      'G90 G40',
      c(`G64 P${fmt(0.254)} Q${fmt(0.0254)}`, 'path blending tolerances'),
      c('M68 E0 Q10', 'DTHC is OFF'),
    );
    if (cfg.programHeader) { ls.push(''); cfg.programHeader.split('\n').forEach(l => ls.push(l)); }
    ls.push(`G0 Z${fmt(cncRapidZ(cfg))}`);
    return ls;
  },
  // Per operation: THC reset, the material's DTHC values when they change
  // (with the optional check-settings pause), and AutoSet.
  opStart: (op, { cfg, state }) => {
    const c = cncNote(cfg);
    const cut = op._cut || {};
    const ls = [c('M68 E0 Q900', 'Reset global DTHC to ON'), 'G4 P0.1'];
    const setup = JSON.stringify([cut.volts, cut.amps, cfg.rs485, cfg.airPressure, cfg.dthcDelay]);
    if (setup !== state.setup) {
      state.setup = setup;
      if (cut.volts > 0) ls.push(c(`M68 E0 Q3${Math.round(cut.volts)}`, `Preset Volts set to ${Math.round(cut.volts)} Volts`), 'G4 P.1');
      else ls.push('(No Preset Volts)');
      if (cfg.rs485) {
        if (!(cut.amps > 0)) ls.push('(WARNING: No amps for this material - set the cutter by hand)');
        if (cut.amps > 0) ls.push(c(`M68 E0 Q4${Math.round(cut.amps)}`, `Preset Amps set to ${Math.round(cut.amps)} Amps`), 'G4 P.1');
        if (cfg.airPressure > 0) ls.push(c(`M68 E0 Q8${Math.round(cfg.airPressure)}`, `Air pressure set to ${Math.round(cfg.airPressure)} PSI`), 'G4 P.1');
        else ls.push('(Default Air Pressure)');
      }
      if (cfg.dthcDelay > 0) ls.push(c(`M68 E0 Q5${String(Math.round(cfg.dthcDelay * 10)).padStart(2, '0')}`, `DTHC Delay set to ${cfg.dthcDelay} Seconds`), 'G4 P.1');
      ls.push(c('M68 E0 Q10', 'DTHC is OFF'), 'G4 P.1');
      if (cfg.pauseAfterSetup) ls.push('(MSG, Check the DTHC settings loaded from the G-code - change anything before you press RESUME)', 'M1');
    }
    ls.push(cfg.autoSet ? c('M68 E0 Q80', 'Auto Preset is active') : c('M68 E0 Q89', 'Auto Preset is not active'), 'G4 P0.1');
    return ls;
  },
  toolChange: () => [],
  spindleOn: () => [],
  coolantOn: () => [],
  subPassChange: () => [],
  torchOn: ({ cfg, fmt, fmtF, state, traveled, op }, { cutLength, thcOff, thcNote }) => {
    const c = cncNote(cfg);
    const cut = op?._cut || {};
    const ls = [];
    const due = state.touchedAt === null || cfg.touchOffMode !== 'distance' || traveled - state.touchedAt >= (cfg.touchOffDistance || 0);
    if (due) {
      state.touchedAt = traveled;
      ls.push(`G0 Z${fmt(cncPlungeSafety(cfg))}`, c('o<touchoff> call', 'Touch off from CommandCNC'));
    }
    let plunge = cfg.plungeRate || 762;
    if (cfg.rs485 && cfg.softPierce > 0 && cfg.softPierce < 100) {
      ls.push(c(`M68 E0 Q1${Math.round(cfg.softPierce / 10)}`, 'Set pierce AMPS'), 'G4 P.1');
      plunge *= cfg.softPierce / 100;
    }
    ls.push(c(`G0 Z${fmt(cut.pierceHeight ?? 3.81)}`, 'Z move to pierce height'), 'M3 S100');
    if (cut.pierceDelay > 0) ls.push(`G4 P${+cut.pierceDelay.toFixed(3)}`);
    ls.push(c(`G1 Z${fmt(cut.cutHeight ?? 1.524)} F${fmtF(plunge)}`, 'Z move to cut height'));
    if (thcOff) ls.push(c('M67 E0 Q10', `DTHC OFF ${thcNote || 'path rules'}`));
    else ls.push(cutLength > (cfg.minDthcLength || 0) ? c('M67 E0 Q20', 'Auto DTHC is ON') : c('M67 E0 Q10', 'Auto DTHC OFF min cut'));
    return ls;
  },
  // Path rules (SheetCam style): slower with the THC off on small holes,
  // tight curves and sharp corners, and THC off near the end of each cut.
  prepareMoves: (moves, { cfg }) => (cfg.pathRules ? applyPathRules(moves, {
    holeDia: cfg.ruleHoleDia, holeFeed: cfg.ruleHoleFeed, arcDia: cfg.ruleArcDia, cornerAngle: cfg.ruleCornerAngle,
    slowFeed: cfg.ruleSlowFeed, margin: cfg.ruleMargin, endOff: cfg.ruleEndOff, minThcLength: cfg.minDthcLength || 0,
  }) : moves),
  thc: ({ cfg }, on) => [cncNote(cfg)(on ? 'M67 E0 Q20' : 'M67 E0 Q10', on ? 'DTHC ON' : 'DTHC OFF')],
  torchOff: ({ cfg, fmt, fmtX, fmtY, pos }) => {
    const c = cncNote(cfg);
    return [
      c(`G0 X${fmtX(pos.x + 0.0254)} Y${fmtY(pos.y + 0.0254)}`, 'Add tiny extension'),
      'M5',
      c('o<endcut> call', 'Sync Z from the DTHC'),
      'G4 P0.5',
      `G0 Z${fmt(cncRapidZ(cfg))}`,
    ];
  },
  programEnd: (ctx) => {
    const { cfg, fmt } = ctx;
    const c = cncNote(cfg);
    const ls = [
      `G0 Z${fmt(cncRapidZ(cfg))}`,
      c('G0 X0 Y0', 'End of job'),
      c('M68 E0 Q900', 'Reset global DTHC to ON'), 'G4 P0.1',
      c('M68 E0 Q80', 'Auto Preset is active'), 'G4 P0.1',
      c('M68 E0 Q10', 'DTHC is off'), 'G4 P0.2',
      'M5', 'M65 P4', 'M9',
    ];
    pushFooter(ls, ctx);
    ls.push('M30');
    return ls;
  },
};

// Same rules as the CandCNC post: touch-off starts at least 0.375" up, and
// rapids must clear it (else twice it).
function cncPlungeSafety(cfg) { return Math.max(9.525, cfg.plungeSafety || 0); }
function cncRapidZ(cfg) { const p = cncPlungeSafety(cfg); return (cfg.rapidHeight || 0) > p ? cfg.rapidHeight : p * 2; }

// Where the operator zeroes X and Y on the plate. Programs are written from
// that corner (lower-right: X runs negative; upper/back: Y runs negative),
// and ▦ Nest packs into it. "Lower" is the Y0 side, the bottom of the screen.
const SPEC_ORIGIN = { key:'origin', label:'Program Origin (X0 Y0)', type:'select', options:[
  {v:'ll',l:'Lower-left corner of the sheet'},{v:'lr',l:'Lower-right corner of the sheet'},
  {v:'ul',l:'Upper-left (back-left) corner of the sheet'},{v:'ur',l:'Upper-right (back-right) corner of the sheet'},
], note:'The corner you jog to and zero X and Y at (lower = bottom of the screen)' };

// The table's X and Y travel: exports warn when a program needs more, and
// the PLASMA screen draws it from X0 Y0. 0 = not set.
const SPEC_TRAVEL_X = { key:'travelX', label:'Table Travel X', type:'length', note:'How far the torch can move in X (0 = no check)' };
const SPEC_TRAVEL_Y = { key:'travelY', label:'Table Travel Y', type:'length', note:'How far the torch can move in Y (0 = no check)' };

// Which machine axis runs the table's length. ▦ Nest turns each sheet to
// match, so its long side lies along that axis (on screen, X is across).
const SPEC_LONG_AXIS = { key:'longAxis', label:'Table Length Runs Along', type:'select', options:[{v:'y',l:'Y — X is across the table (most tables)'},{v:'x',l:'X — X runs the length of the table'}], note:'Nested sheets are turned so their long side runs this way' };

/**
 * The PLASMA machine's table: { origin: 'll' | 'lr' | 'ul' | 'ur', longAxis: 'y' | 'x',
 * travelX, travelY (mm, 0 = not set) }. machine: { postProcessor, settings }.
 */
export function plasmaTable(machine) {
  const pp = POST_PROCESSORS[machine?.postProcessor] || POST_PROCESSORS.dmdPlasma;
  const s = { ...pp.defaultSettings, ...(machine?.settings?.[pp.id] || {}) };
  return { origin: s.origin || 'll', longAxis: s.longAxis || 'y', travelX: +s.travelX || 0, travelY: +s.travelY || 0 };
}

// Plasma settings lengths are mm ('length' fields show in the app's units).
const CNC_SPEC = [
  SPEC_UNITS,
  SPEC_ORIGIN,
  SPEC_LONG_AXIS,
  SPEC_TRAVEL_X,
  SPEC_TRAVEL_Y,
  { key:'rapidHeight',      label:'Rapid Height',             type:'length', note:'Z for moves between cuts, above the plate' },
  { key:'plungeSafety',     label:'Touch-off Start Height',   type:'length', note:'Rapid down to here before probing (0.375" minimum)' },
  { key:'touchOffMode',     label:'Touch-off',                type:'select', options:[{v:'every',l:'Before every pierce'},{v:'distance',l:'After a set travel distance'}] },
  { key:'touchOffDistance', label:'Touch-off Distance',       type:'length', showIf: s => s.touchOffMode === 'distance', note:'Travel between touch-offs' },
  { key:'plungeRate',       label:'Plunge Rate',              type:'feed',   note:'Z speed from pierce height down to cut height' },
  { key:'rs485',            label:'Hypertherm RS485 (TAP)',   type:'checkbox', note:'CommandCNC sets amps (and air) on the Powermax' },
  { key:'airPressure',      label:'Air Pressure',             type:'number', unit:'psi', min:0, max:120, step:1, showIf: s => s.rs485, note:'0 = Powermax sets it' },
  { key:'softPierce',       label:'Soft Pierce',              type:'number', unit:'%', min:30, max:100, step:10, showIf: s => s.rs485, note:'Pierce at this % of the cut amps (100 = off)' },
  { key:'dthcDelay',        label:'DTHC Delay',               type:'number', unit:'sec', min:0, max:10, step:0.1, note:'After reaching cut height, before the THC adjusts' },
  { key:'minDthcLength',    label:'Min Cut Length for DTHC',  type:'length', note:'Shorter cuts (small holes) run with the THC off' },
  { key:'pathRules',        label:'Path Rules',               type:'checkbox', note:'Slow down with the THC off on small holes, tight curves and sharp corners (as SheetCam path rules)' },
  { key:'ruleHoleDia',      label:'Small Holes Under',        type:'length', showIf: s => s.pathRules, note:'Diameter — the whole hole at the hole feed, THC off' },
  { key:'ruleHoleFeed',     label:'Hole Feed',                type:'number', unit:'%', min:10, max:100, step:1, showIf: s => s.pathRules },
  { key:'ruleArcDia',       label:'Tight Curves Under',       type:'length', showIf: s => s.pathRules, note:'Curve diameter — slowed, THC off' },
  { key:'ruleCornerAngle',  label:'Corners Tighter Than',     type:'number', unit:'°', min:0, max:180, step:1, showIf: s => s.pathRules, note:'Included angle — slowed, THC off' },
  { key:'ruleSlowFeed',     label:'Curve/Corner Feed',        type:'number', unit:'%', min:10, max:100, step:1, showIf: s => s.pathRules },
  { key:'ruleMargin',       label:'THC Off Before/After',     type:'length', showIf: s => s.pathRules, note:'Around each curve or corner' },
  { key:'ruleEndOff',       label:'THC Off Before End',       type:'length', showIf: s => s.pathRules },
  { key:'autoSet',          label:'AutoSet',                  type:'checkbox', note:'DTHC samples the arc voltage at the start of each cut' },
  { key:'pauseAfterSetup',  label:'Pause to Check DTHC',      type:'checkbox', note:'M1 after the volts/amps are loaded — press Resume to cut' },
  { key:'comments',         label:'Comments in G-code',       type:'checkbox' },
  { key:'fileExt',          label:'File Extension',           type:'select', options:[{v:'tap',l:'.tap'},{v:'ngc',l:'.ngc'},{v:'nc',l:'.nc'}] },
  SPEC_HEADER,
  SPEC_FOOTER,
];

// From a working CommandCNC table's SheetCam program (CandCNC rev 29B post):
// zeroed lower-right, 0.9" rapids, touch-off from 0.5", 100 ipm plunge, RS485 with 75 psi.
const CNC_DEFAULTS = {
  units: 'inch', origin: 'lr', longAxis: 'y', travelX: 0, travelY: 0, rapidHeight: 22.86, plungeSafety: 12.7, touchOffMode: 'every', touchOffDistance: 25.4,
  plungeRate: 2540, rs485: true, airPressure: 75, softPierce: 100, dthcDelay: 1, minDthcLength: 12.7,
  // Path rules, from the same table's SheetCam rule set.
  pathRules: true, ruleHoleDia: 38.1, ruleHoleFeed: 65, ruleArcDia: 19.05, ruleCornerAngle: 45,
  ruleSlowFeed: 94, ruleMargin: 2.54, ruleEndOff: 1.016,
  autoSet: true, pauseAfterSetup: true, comments: true, fileExt: 'tap', programHeader: '', programFooter: '',
  lineNumbering: false,
};

// ── Post-Processor Registry ───────────────────────────────────────────────────
export const POST_PROCESSORS = {
  massoG3: {
    id: 'massoG3',
    label: 'Masso G3',
    description: 'Masso G3 CNC controller (Fanuc dialect, no G43/G49)',
    defaultSettings: { ...COMMON_DEFAULTS },
    settingsSpec: COMMON_SPEC,
    hooks: massoG3Hooks,
  },
  linuxcnc: {
    id: 'linuxcnc',
    label: 'LinuxCNC',
    description: 'LinuxCNC (formerly EMC2) — supports G43/G49 tool length comp',
    defaultSettings: { ...COMMON_DEFAULTS, toolLengthComp: true, programEndCode: 'M2' },
    settingsSpec: [
      SPEC_UNITS, SPEC_COOLANT, SPEC_SPINDLE_DELAY, SPEC_SAFE_Z, SPEC_TOOL_CHANGE_Z,
      { key:'toolLengthComp',  label:'Tool Length Comp (G43)', type:'checkbox', note:'Emit G43 H# after each tool change' },
      { key:'programEndCode',  label:'Program End Code',       type:'select',   options:[{v:'M2',l:'M2 — end program'},{v:'M30',l:'M30 — end + rewind'}] },
      SPEC_LINE_NUMBERING, SPEC_LINE_INCREMENT, SPEC_HOME_AT_END, SPEC_HEADER, SPEC_FOOTER,
    ],
    hooks: linuxcncHooks,
  },
  grbl: {
    id: 'grbl',
    label: 'GRBL',
    description: 'GRBL 1.1 — hobby CNC, laser cutters. Single-tool or M0 manual change.',
    defaultSettings: { ...COMMON_DEFAULTS, coolant: 'off', maxSpindleSpeed: 1000, machineMaxSpindle: 24000 },
    settingsSpec: [
      SPEC_UNITS, SPEC_SPINDLE_DELAY, SPEC_SAFE_Z,
      { key:'maxSpindleSpeed',   label:'GRBL Max S ($30)',   type:'number', min:1, max:10000, step:1,    note:'$30 firmware setting (usually 1000)' },
      { key:'machineMaxSpindle', label:'Machine Max RPM',    type:'number', min:1000, max:60000, step:1000, note:'Real RPM at S=max — used to scale output' },
      SPEC_LINE_NUMBERING, SPEC_LINE_INCREMENT, SPEC_HEADER, SPEC_FOOTER,
    ],
    hooks: grblHooks,
  },
  mach3: {
    id: 'mach3',
    label: 'Mach3',
    description: 'Mach3 CNC controller',
    defaultSettings: { ...COMMON_DEFAULTS },
    settingsSpec: COMMON_SPEC,
    hooks: mach3Hooks,
  },
  mach4: {
    id: 'mach4',
    label: 'Mach4',
    description: 'Mach4 CNC controller',
    defaultSettings: { ...COMMON_DEFAULTS },
    settingsSpec: COMMON_SPEC,
    hooks: mach4Hooks,
  },
  uccnc: {
    id: 'uccnc',
    label: 'UCCNC',
    description: 'UCCNC motion controller',
    defaultSettings: { ...COMMON_DEFAULTS },
    settingsSpec: COMMON_SPEC,
    hooks: uccncHooks,
  },
  centroid: {
    id: 'centroid',
    label: 'Centroid CNC12',
    description: 'Centroid CNC12 controller',
    defaultSettings: { ...COMMON_DEFAULTS },
    settingsSpec: COMMON_SPEC,
    hooks: centroidHooks,
  },
  dmdPlasma: {
    id: 'dmdPlasma',
    label: 'DMD-C3 Plasma (FluidNC)',
    description: 'DMD-C3 Plasma Control on FluidNC — torch M3/M5 only; the app adds pierce heights and delays',
    plasmaOnly: true,
    defaultSettings: { ...COMMON_DEFAULTS, lineNumbering: false, units: 'inch', origin: 'll', longAxis: 'y', travelX: 0, travelY: 0 },
    settingsSpec: [SPEC_UNITS, SPEC_ORIGIN, SPEC_LONG_AXIS, SPEC_TRAVEL_X, SPEC_TRAVEL_Y, SPEC_HEADER, SPEC_FOOTER],
    hooks: dmdPlasmaHooks,
  },
  commandCnc: {
    id: 'commandCnc',
    label: 'CandCNC CommandCNC (Plasma)',
    description: 'CandCNC CommandCNC on LinuxCNC with DTHC IV — touch-offs, pierce heights and delays, THC codes (from CandCNC rev 30B post)',
    plasmaOnly: true,
    defaultSettings: CNC_DEFAULTS,
    settingsSpec: CNC_SPEC,
    hooks: commandCncHooks,
  },
};

// Machine Profiles lists router/mill posts; the plasma posts are the PLASMA screen's own (⚙ Plasma Machine).
export const PP_LIST = Object.values(POST_PROCESSORS).filter(pp => !pp.plasmaOnly);
export const PLASMA_PP_LIST = Object.values(POST_PROCESSORS).filter(pp => pp.plasmaOnly);

// Dispatch to the correct post-processor by ID.
export function generateForPP(ppId, operations, cfg) {
  const pp = POST_PROCESSORS[ppId] || POST_PROCESSORS.massoG3;
  return coreGenerate(operations, cfg, pp.hooks);
}
