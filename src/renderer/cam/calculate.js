import { generateToolpath } from './toolpath';
import { workspaceStock } from '../store/AppContext';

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
  if (resolvedStepover != null) injectedParams.stepover = resolvedStepover;
  // For stlraster: resolve the separate finish-pass tool diameter if one is selected.
  if (op.type === 'stlraster' && injectedParams.finishToolId) {
    const finishTool = tools.find(t => t.id === injectedParams.finishToolId);
    if (finishTool) injectedParams.finishToolDiameter = finishTool.diameter;
  }
  return generateToolpath(
    { ...op, params: injectedParams },
    entitiesToUse,
    { stockConfig: workspaceStock(state, op.workspaceId ?? 'default'), allEntities: entities, stlHeightmap: state.stlHeightmap }
  );
}
