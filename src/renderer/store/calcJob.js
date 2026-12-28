import { useSyncExternalStore } from 'react';
import { run, close } from '../cam/background';
import { packToolpath, unpackToolpath, buffersOf } from '../cam/steps';
import { workspaceStock } from './AppContext';

// Works out a 3D carving in the background. One at a time.

let job = null;      // { op, stlModel, stock, text, pct }
let sent = null;     // the model the worker already has
const watchers = new Set();
const show = next => { job = next; watchers.forEach(f => f()); };

/** The carving being worked out: { op, text, pct }, or null. */
const watch = f => { watchers.add(f); return () => watchers.delete(f); };
export const useCalc = () => useSyncExternalStore(watch, () => job);
/** Which operation is being worked out, for parts that don't show how far it is. */
export const useCalcId = () => useSyncExternalStore(watch, () => job?.op.id ?? null);

const board = o => o.workspaceId ?? 'default';

/** The parts of the project the work needs, small enough to post. */
export function forWorker(state, operations) {
  return { tools: state.tools || [], entities: [], stockConfig: state.stockConfig, workspaces: state.workspaces, activeWorkspaceId: state.activeWorkspaceId,
    operations: operations.map(o => ({ ...o, toolpath: packToolpath(o.toolpath) })) };
}
const memory = s => s.operations.flatMap(o => buffersOf(o.toolpath));

function giveModel(model) {
  if (sent === model) return;
  sent = model;
  run('calc', 'model', model);
}

const same = (state, op) => {
  const now = state.operations.find(o => o.id === op.id);
  return !!now && now.params === op.params && now.toolId === op.toolId && now.enabled === op.enabled && state.stlModel === job.stlModel && workspaceStock(state, board(op)) === job.stock;
};

export function cancelCalc() {
  if (!job) return;
  close('calc'); // it can't stop itself in the middle
  sent = null;
  show(null);
}

/** Stops work on something that has changed since, and puts it in line to be done again. */
export function dropOldCalc(state, dispatch) {
  if (!job || same(state, job.op)) return;
  const { id } = job.op;
  cancelCalc();
  dispatch({ type: 'RECALC_OPERATION', payload: id });
}

/** Resolves true when the toolpath is in, false when it was cancelled or failed. */
export async function startCalc(op, state, dispatch, text = `Calculating ${op.name}`) {
  if (job?.op.id === op.id && same(state, op)) return false;
  cancelCalc();
  const mine = { op, stlModel: state.stlModel, stock: workspaceStock(state, board(op)), text, pct: 0 };
  show(mine);
  try {
    giveModel(state.stlModel);
    const at = state.operations.findIndex(o => o.id === op.id);
    const small = forWorker(state, state.operations.filter((o, i) => i <= at && board(o) === board(op) && o.type !== 'plasma'));
    const packed = await run('calc', 'calculate', { op: { ...op, toolpath: null }, state: small }, {
      transfer: memory(small),
      onProgress: ({ pct }) => { if (job && job.op === op && pct > job.pct) show({ ...job, pct }); },
    }).done;
    if (!packed) return false;
    const toolpath = unpackToolpath(packed);
    show(null);
    dispatch({ type: 'SET_OPERATION_TOOLPATH', payload: { id: op.id, toolpath, from: { params: op.params, toolId: op.toolId, stlModel: mine.stlModel, stock: mine.stock } } });
    dispatch({ type: 'SET_STATUS', payload: toolpath.moves.length ? `${op.name} is ready: ${toolpath.moves.length.toLocaleString()} moves` : toolpath.warnings?.[0] || `${op.name}: nothing to cut` });
    return true;
  } catch (e) {
    console.error(e);
    show(null);
    dispatch({ type: 'SET_OPERATION_TOOLPATH', payload: { id: op.id, toolpath: null } });
    dispatch({ type: 'SET_STATUS', payload: `${op.name} could not be calculated: ${e.message}` });
    return false;
  }
}

/** Bits too short for the export, checked in the background when there is a big carving in it. */
export function shortBitsAway(state) {
  const small = forWorker(state, state.operations.filter(o => o.type !== 'plasma' && o.enabled && o.toolpath?.moves?.length));
  return run('check', 'shortBits', { state: small }, { transfer: memory(small) }).done;
}
