// Works out which G-code files an export makes, in what order, and their names.
//
// Without a toolchanger: one file per bit. With one: one file per board, with a
// T# M6 before each bit.
//
// Cuts stay in the order of the operation list. A cut only joins an earlier
// file (or tool change) with the same bit when that can't matter: nothing cut
// in between may overlap it. So a cut-out never lands ahead of the pockets
// inside it.

import { generateGcode } from './postprocessor';

const plain = s => String(s ?? '').replace(/[()\r\n]/g, ' ').trim();

// Every separate cut: a tapered operation has one per pass.
function cuts(ops, tools) {
  const out = [];
  for (const op of ops) {
    const subs = op.toolpath.subToolpaths?.length ? op.toolpath.subToolpaths.filter(s => s.moves?.length) : [null];
    for (const sub of subs) {
      const id = sub ? sub.toolKey : op.toolId;
      const tool = tools.find(t => String(t.id) === String(id)) || null;
      const desc = tool ? tool.name : sub ? sub.toolDesc || sub.name : `${+(op.params?.toolDiameter || 6.35).toFixed(3)}mm bit`;
      const moves = sub ? sub.moves : op.toolpath.moves;
      const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      let x = null, y = null;
      for (const m of moves) {
        const px = x, py = y;
        x = m.x ?? x; y = m.y ?? y;
        if (m.type === 'rapid' || m.type === 'dwell') continue;
        for (const [a, b] of [[px, py], [x, y]]) if (a != null && b != null) { box.x0 = Math.min(box.x0, a); box.x1 = Math.max(box.x1, a); box.y0 = Math.min(box.y0, b); box.y1 = Math.max(box.y1, b); }
      }
      const r = (tool?.diameter || op.params?.toolDiameter || 12.7) / 2; // the bit is wider than its path
      out.push({ op, sub, tool, desc, key: tool ? `lib${tool.id}` : desc, box: { x0: box.x0 - r, y0: box.y0 - r, x1: box.x1 + r, y1: box.y1 + r } });
    }
  }
  return out;
}

const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export function groupByBit(ops, tools) {
  const groups = [];
  for (const cut of cuts(ops, tools)) {
    let home = null;
    for (let i = groups.length - 1; i >= 0; i--) {
      if (groups[i].key === cut.key) { home = groups[i]; break; }
      if (groups[i].cuts.some(c => overlap(c.box, cut.box))) break;
    }
    if (home) home.cuts.push(cut);
    else groups.push({ key: cut.key, tool: cut.tool, desc: cut.desc, cuts: [cut] });
  }
  return groups;
}

const numberOf = (tool, cfg) => cfg.toolNumbers?.[String(tool.id)] ?? tool.tool_number ?? tool.toolNumber ?? null;

// Why one program with tool changes can't be written, in words for the user.
export function changerProblems(groups, cfg) {
  const problems = [], used = new Map();
  for (const g of groups) {
    const { op, sub } = g.cuts[0], where = `${op.name}${sub ? `, ${sub.name}` : ''}`;
    if (!g.tool) { problems.push(`${where}: no bit picked from the Tool Library`); continue; }
    const n = numberOf(g.tool, cfg);
    if (n == null || !(n > 0)) { problems.push(`${g.tool.name}: no tool number`); continue; }
    if (used.has(n) && used.get(n).id !== g.tool.id) problems.push(`${used.get(n).name} and ${g.tool.name} are both T${n}`);
    used.set(n, g.tool);
  }
  return [...new Set(problems)];
}

// Comment lines go after the % that starts a program.
function withHeader(gcode, lines) {
  const top = lines.filter(Boolean).map(l => `(${plain(l)})\n`).join('');
  return gcode.startsWith('%\n') ? `%\n${top}${gcode.slice(2)}` : top + gcode;
}

// A cut as an operation of its own. `tool` is set only when the program has to
// load it (that is what makes the post write a tool change).
const asOp = ({ op, sub }, tool) => ({
  ...op, tool,
  ...(sub ? { name: `${op.name}, ${sub.name}`, params: { ...op.params, spindleRpm: sub.rpm || op.params.spindleRpm }, toolpath: { moves: sub.moves } } : {}),
});

// One program per bit. The bit is already in the spindle when it starts.
const splitPrograms = (groups, cfg, notes) => groups.map((g, i) => ({
  bit: g.desc,
  gcode: withHeader(generateGcode(g.cuts.map(c => asOp(c)), cfg), [groups.length > 1 && `File ${i + 1} of ${groups.length}`, `Bit: ${g.desc}`, ...notes]),
}));

// One program, changing bits as it goes.
const oneProgram = (groups, cfg, notes) => ({
  bit: groups.map(g => `T${numberOf(g.tool, cfg)}`).join(' '),
  gcode: withHeader(generateGcode(groups.flatMap(g => g.cuts.map(c => asOp(c, g.tool))), cfg), [...groups.map(g => `T${numberOf(g.tool, cfg)}: ${g.desc}`), ...notes]),
});

/**
 * boards: [{ name, ops, cfg, notes }], one per workspace with something to cut.
 * Returns { files: [{ suffix, bit, gcode, board }], problems }.
 *
 *   Star Board 1, Star Board 2            the board, one file per bit
 *   Star Board Inlay 1-1, … Inlay 2-1     inlay plug 1's files, then plug 2's
 *   Star Board, Star Board Inlay 1        with a toolchanger
 */
export function planExport(boards, tools, changer) {
  const plugs = boards.filter(b => b.ops.some(o => o.type === 'taperedplug')), rest = boards.filter(b => !plugs.includes(b));
  const files = [], problems = [], names = new Set();
  for (const b of [...rest, ...plugs]) {
    const groups = groupByBit(b.ops, tools);
    if (changer) problems.push(...changerProblems(groups, b.cfg));
    if (problems.length) continue;
    const programs = changer ? [oneProgram(groups, b.cfg, b.notes || [])] : splitPrograms(groups, b.cfg, b.notes || []);
    const isPlug = plugs.includes(b);
    let label = isPlug ? ` Inlay ${plugs.indexOf(b) + 1}` : rest.length > 1 ? ` ${safeName(b.name.split(' — ').pop())}` : '';
    for (let k = 2; names.has(label); k++) label = `${label.replace(/ \(\d+\)$/, '')} (${k})`;
    names.add(label);
    programs.forEach((p, i) => files.push({ ...p, board: b.id, suffix: label + (programs.length > 1 ? (isPlug ? `-${i + 1}` : ` ${i + 1}`) : '') }));
  }
  return { files: problems.length ? [] : files, problems: [...new Set(problems)] };
}

/** A name Windows will take. */
export const safeName = s => String(s ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
