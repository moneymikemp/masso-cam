// How long a bit has to be.
//
// The job is cut on a coarse grid, in order. Wherever the bit goes, the wood
// still standing right beside it says how far up the bit has to be clear.

import { createSim, previewPasses } from './cutSim';
import { tell } from './relief';

const COLLET_R = 19; // mm — half of a typical collet nut

/** Lengths typed into the Tool Library, mm. 0 = not given. */
export const bitLengths = tool => ({ cut: +tool?.cutLength || 0, shank: +tool?.shankDiameter || 0, out: +tool?.stickout || 0 });

export function toolOfPass(op, passName, tools) {
  const find = id => (id ? tools.find(t => String(t.id) === String(id)) || null : null);
  const sub = op.toolpath?.subToolpaths?.find(s => `${op.name}: ${s.name}` === passName);
  return find(sub ? sub.toolKey : op.toolId);
}

/**
 * before: operations already cut on this board, op: the one to check (all with
 * toolpaths). Returns [{ name, tool, need, needCollet }] in mm, one per pass:
 * the most wood standing above the bit's tip beside the bit / within the collet.
 */
export function reachNeeded(op, before, tools, board) {
  const mine = previewPasses([{ ...op, enabled: true }], tools);
  if (!mine.length) return [];
  const top = op.params?.topZ ?? 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of mine) for (const m of p.moves) if (m.z < top) { x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y); }
  if (!isFinite(x0)) return [];
  const edge = COLLET_R + 2;
  x0 -= edge; y0 -= edge; x1 += edge; y1 += edge;
  const res = Math.max(0.4, Math.sqrt((x1 - x0) * (y1 - y0) / 8e5)), W = Math.ceil((x1 - x0) / res) + 1, H = Math.ceil((y1 - y0) / res) + 1;
  const sim = createSim({ x0, y0, res, W, H }, top, null);
  const inside = board && x0 + edge > board.x0 - 25 && x1 - edge < board.x1 + 25 && y0 + edge > board.y0 - 25 && y1 - edge < board.y1 + 25;
  const onBoard = inside
    ? (i, j) => { const x = x0 + i * res, y = y0 + j * res; return x > board.x0 && x < board.x1 && y > board.y0 && y < board.y1; } : () => true;
  const carve = (p, from) => { for (let i = Math.max(1, from); i < p.moves.length; i++) if (!p.moves[i].rapid) sim.carve(p.moves[i - 1], p.moves[i], p.cutter, false); };
  for (const p of previewPasses(before, tools)) carve(p, 1);

  // Highest wood within r of a spot, but no more than `enough` matters.
  const beside = (x, y, r, skip) => {
    const ci = Math.round((x - x0) / res), cj = Math.round((y - y0) / res), n = Math.ceil(r / res);
    let z = -Infinity;
    for (let j = Math.max(0, cj - n); j <= Math.min(H - 1, cj + n); j += skip) for (let i = Math.max(0, ci - n); i <= Math.min(W - 1, ci + n); i += skip) {
      if ((i - ci) ** 2 + (j - cj) ** 2 > n * n || !onBoard(i, j)) continue;
      const h = top - sim.depth[j * W + i];
      if (h > z) z = h;
    }
    return z;
  };
  const all = mine.reduce((n, p) => n + p.moves.length, 0);
  let gone = 0;
  return mine.map(p => {
    const tool = toolOfPass(op, p.name, tools), { shank } = bitLengths(tool);
    const wide = p.cutter.R > 50 ? 3.175 : p.cutter.R; // a taper typed in without a diameter has no end
    const r = Math.max(wide, shank / 2) + res;
    let need = 0, needCollet = 0;
    for (let i = 1; i < p.moves.length; i++) {
      const a = p.moves[i - 1], b = p.moves[i];
      if ((++gone & 1023) === 0) tell(gone / all);
      if (b.rapid) continue;
      sim.carve(a, b, p.cutter, false);
      const low = Math.min(a.z, b.z);
      if (top - low <= need + 0.05 && top - low <= needCollet + 0.05) continue; // can't beat what was found
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4));
      for (let k = 1; k <= n; k++) {
        const t = k / n, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
        if (top - z > need + 0.05) need = Math.max(need, beside(x, y, r, 1) - z);
        if (top - z > needCollet + 0.05) needCollet = Math.max(needCollet, beside(x, y, COLLET_R, 3) - z);
      }
    }
    return { name: p.name.startsWith(`${op.name}: `) ? p.name.slice(op.name.length + 2) : '', tool, need, needCollet, dia: wide * 2 };
  });
}

/** From reachNeeded(): problems = the bit is too short; notes = its length isn't known and the cut is deep. */
export function reachWarnings(list) {
  const len = v => `${(v / 25.4).toFixed(2)}" (${v.toFixed(1)} mm)`, problems = [], notes = [];
  for (const { name, tool, need, needCollet, dia } of list) {
    const { cut, shank, out: stick } = bitLengths(tool), pass = name ? `${name}: ` : '';
    if (cut > 0 && need > cut + 0.25) {
      problems.push(`${pass}BIT TOO SHORT. ${tool.name} has a ${len(cut)} cutting length and this needs ${len(need)}. ${shank > dia + 0.05 ? 'Its thicker shank' : 'The part above the flutes'} would rub or hit the wood.`);
    }
    if (!(cut > 0) && need > dia * 3) notes.push(`${pass}This needs a bit that cuts at least ${len(need)} long. ${tool ? `${tool.name} has no Cutting Length in the Tool Library, so check it by hand.` : 'Check yours by hand.'}`);
    if (stick > 0 && needCollet > stick) problems.push(`${pass}COLLET WOULD HIT. ${tool.name} sticks out ${len(stick)} and this needs more than ${len(needCollet)}.`);
  }
  return { problems, notes };
}

/** The bit length problems of a whole board, operations in cutting order. */
export const boardReach = (ops, tools, board) => ops.flatMap((op, i) => reachWarnings(reachNeeded(op, ops.slice(0, i), tools, board)).problems.map(w => `${op.name}: ${w}`));
