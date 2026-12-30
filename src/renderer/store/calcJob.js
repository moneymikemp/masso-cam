import { useSyncExternalStore } from 'react';
import { run, close } from '../cam/background';
import { packToolpath, unpackToolpath, buffersOf } from '../cam/steps';
import { workspaceStock } from './AppContext';

// Works out slow toolpaths in the background. One at a time.

/** Cuts that can take long: these never run in the window. */
export const SLOW = new Set(['stlraster', 'pocket', 'adaptive', 'taperedpocket', 'taperedplug', 'vcarve5', 'cornerlift']);

let job = null;      // { op, stlModel, stock, text, pct, picked, since }
let byHand = false;  // the last one was cancelled with the button
let sent = null;     // the model the worker already has
const watchers = new Set();
const show = next => { job = next; watchers.forEach(f => f()); };

/** What is being worked out: { op, text, pct, since }, or null. pct is null when it can't tell how far it is. */
const watch = f => { watchers.add(f); return () => watchers.delete(f); };
export const useCalc = () => useSyncExternalStore(watch, () => job);
/** Which operation is being worked out, for parts that don't show how far it is. */
export const useCalcId = () => useSyncExternalStore(watch, () => job?.op.id ?? null);

const board = o => o.workspaceId ?? 'default';

/** The parts of the project the work needs, small enough to post. */
export function forWorker(state, operations, entities = []) {
  return { tools: state.tools || [], entities, stockConfig: state.stockConfig, workspaces: state.workspaces, activeWorkspaceId: state.activeWorkspaceId,
    operations: operations.map(o => ({ ...o, toolpath: packToolpath(o.toolpath) })) };
}
const memory = s => s.operations.flatMap(o => buffersOf(o.toolpath));

function giveModel(model) {
  if (sent === model) return;
  sent = model;
  run('calc', 'model', model);
}

// The shapes a cut is made from; with none listed it uses the whole drawing.
const pickedOf = (state, op) => {
  if (op.type === 'stlraster') return [];
  const ids = new Set([...(op.selectedIds || []), ...(op.boundaryIds || []), ...(op.params?.boundaryIds || [])]);
  return op.selectedIds?.length ? state.entities.filter(e => ids.has(e.id)) : state.entities;
};
export const samePicked = (state, op, picked) => { const now = pickedOf(state, op); return now.length === picked.length && now.every((e, i) => e === picked[i]); };

const same = (state, op) => {
  const now = state.operations.find(o => o.id === op.id);
  return !!now && now.params === op.params && now.toolId === op.toolId && now.enabled === op.enabled && (op.type !== 'stlraster' || state.stlModel === job.stlModel) && workspaceStock(state, board(op)) === job.stock && samePicked(state, now, job.picked);
};

export function cancelCalc() {
  if (!job) return;
  close('calc'); // it can't stop itself in the middle
  sent = null;
  show(null);
}

/** The Cancel button. What was waiting to be made again stays undone until it is asked for. */
export function stopCalc(dispatch) {
  if (!job) return;
  const { op } = job;
  byHand = true;
  cancelCalc();
  dispatch({ type: 'STOP_RECALC' });
  dispatch({ type: 'SET_STATUS', payload: `${op.name}: stopped. ⟳ Calculate on the Ops tab makes it.` });
}

/** Stops work on something that has changed since, and puts it in line to be done again. */
export function dropOldCalc(state, dispatch) {
  if (!job || same(state, job.op)) return;
  const { id } = job.op;
  cancelCalc();
  dispatch({ type: 'RECALC_OPERATION', payload: id });
}

/** Resolves true when the toolpath is in, false when it failed or was dropped, 'stopped' when the Cancel button was used. */
export async function startCalc(op, state, dispatch, text = `Calculating ${op.name}`) {
  if (job?.op.id === op.id && same(state, op)) return false;
  cancelCalc();
  byHand = false;
  const carving = op.type === 'stlraster', picked = pickedOf(state, op);
  const mine = { op, stlModel: state.stlModel, stock: workspaceStock(state, board(op)), text, pct: carving ? 0 : null, picked, since: Date.now() };
  show(mine);
  try {
    if (carving) giveModel(state.stlModel);
    const at = state.operations.findIndex(o => o.id === op.id);
    const small = forWorker(state, state.operations.filter((o, i) => i <= at && board(o) === board(op) && o.type !== 'plasma'), carving ? [] : state.entities);
    const packed = await run('calc', 'calculate', { op: { ...op, toolpath: null }, state: small }, {
      transfer: memory(small),
      onProgress: ({ pct }) => { if (carving && job && job.op === op && pct > job.pct) show({ ...job, pct }); },
    }).done;
    if (!packed) return byHand ? 'stopped' : false;
    const toolpath = unpackToolpath(packed);
    show(null);
    dispatch({ type: 'SET_OPERATION_TOOLPATH', payload: { id: op.id, toolpath, from: { params: op.params, toolId: op.toolId, ...(carving && { stlModel: mine.stlModel }), stock: mine.stock, fits: (now, s) => samePicked(s, now, picked) } } });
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
