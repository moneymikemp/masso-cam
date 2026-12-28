import { generateToolpath } from './toolpath';
import { reachNeeded, reachWarnings, boardReach } from './reach';
import { reliefStage } from './relief';
import { workspaceStock, stockLowerLeft } from '../store/AppContext';

/** The toolpath of an operation, with the tools, drawing and stock as they are in `state`. */
export function calculateOperation(op, state) {
  const { tools, entities } = state;
  const tool = tools.find(t => t.id === op.toolId);
  const toolDiameter = tool?.diameter || op.params.toolDiameter || 6.35;
  // Effective stepover: operation's "Max Stepover" is an upper bound;
  // tool DB's stepover is also an upper bound — whichever is lower wins.
  const toolDbStepover = tool?.feeds?.[0]?.stepover;
  const opStepover = op.params.stepover;
  let resolvedStepover;
  if (opStepover != null && toolDbStepover != null) {
    resolvedStepover = Math.min(opStepover, toolDbStepover);
  } else {
    resolvedStepover = opStepover ?? toolDbStepover;
  }
  // Plasma Cut gets the whole drawing: it adds the holes and nested parts
  // inside the selected shapes itself (see plasmaShapes in toolpath.js).
  const entitiesToUse = op.selectedIds?.length > 0 && op.type !== 'plasma'
    ? entities.filter(e => op.selectedIds.includes(e.id))
    : entities;
  const injectedParams = { ...op.params, toolDiameter };
  if (op.type === 'stlraster') injectedParams.toolDiameter = op.params.toolDiameter; // it looks its two bits up itself
  else if (resolvedStepover != null) injectedParams.stepover = resolvedStepover;
  const { stockConfig, board } = boardOf(op.workspaceId, state);
  const toolpath = generateToolpath(
    { ...op, params: injectedParams },
    entitiesToUse,
    { stockConfig, board, allEntities: entities, stlModel: state.stlModel, tools }
  );
  if (op.type === 'plasma' || !toolpath?.moves?.length) return toolpath;
  reliefStage(0.75, 0.99);
  const at = state.operations.findIndex(o => o.id === op.id);
  const before = state.operations.slice(0, Math.max(0, at)).filter(o => sameBoard(o, op) && o.enabled && o.type !== 'plasma' && o.toolpath?.moves?.length);
  const { problems, notes } = reachWarnings(reachNeeded({ ...op, toolpath }, before, tools, board));
  if (op.type === 'stlraster' && op.params.roughEnabled && !op.params.clearAround && (problems.length || notes.length))
    notes.push('If the tall wood around the model is what needs the long bit, turn on Clear Around Model, under Rough.');
  return problems.length || notes.length ? { ...toolpath, warnings: [...problems, ...(toolpath.warnings || []), ...notes] } : toolpath;
}

const sameBoard = (a, b) => (a.workspaceId ?? 'default') === (b.workspaceId ?? 'default');

function boardOf(workspaceId, state) {
  const stockConfig = workspaceStock(state, workspaceId ?? 'default'), ll = stockLowerLeft(stockConfig);
  return { stockConfig, board: { x0: ll.x, y0: ll.y, x1: ll.x + stockConfig.width, y1: ll.y + stockConfig.length, thickness: stockConfig.thickness } };
}

/** Bits too short for what is about to be exported, with the tools as they are now. */
export function shortBits(state) {
  return (state.workspaces || []).flatMap(ws => {
    const ops = state.operations.filter(o => o.type !== 'plasma' && o.enabled && o.toolpath?.moves?.length && (o.workspaceId ?? 'default') === ws.id);
    return ops.length ? boardReach(ops, state.tools || [], boardOf(ws.id, state).board) : [];
  });
}
