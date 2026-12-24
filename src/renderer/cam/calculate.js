import { generateToolpath } from './toolpath';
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
  const stockConfig = workspaceStock(state, op.workspaceId ?? 'default'), ll = stockLowerLeft(stockConfig);
  const board = { x0: ll.x, y0: ll.y, x1: ll.x + stockConfig.width, y1: ll.y + stockConfig.length, thickness: stockConfig.thickness };
  return generateToolpath(
    { ...op, params: injectedParams },
    entitiesToUse,
    { stockConfig, board, allEntities: entities, stlModel: state.stlModel, tools }
  );
}
