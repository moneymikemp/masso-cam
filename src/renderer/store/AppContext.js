import { packModel, unpackModel } from '../cam/relief';
import { followText, textIdOf } from '../cam/textBox';
import React, { createContext, useContext, useReducer, useCallback, useEffect } from 'react';
import { v4 as uuid } from 'uuid';
import { followDims } from '../cad/dims';

const AppContext = createContext(null);

// ── Tapered Pocket / Plug link helpers ────────────────────────────────────────

// Default plug height offset: 0.075 in expressed in mm.
const PLUG_HEIGHT_OFFSET_MM = 25.4 * 0.075; // ≈ 1.905 mm

// Non-depth shared fields: bit geometry, corner angle, lead-in.
// Depth is intentionally excluded — the plug gets pocket_depth + offset, not an
// identical copy of the pocket depth.
function extractSharedNonDepth(params) {
  const tc = params.passes?.taperContour || {};
  return {
    topZ:             params.topZ,
    sharpCornerAngle: params.sharpCornerAngle,
    _tc: {
      tipDia:          tc.tipDia,
      ballTip:         tc.ballTip,
      bitDia:          tc.bitDia,
      angle:           tc.angle,
      leadInStyle:     tc.leadInStyle,
      leadInRampAngle: tc.leadInRampAngle,
      leadInArcRadius: tc.leadInArcRadius,
    },
  };
}

function applySharedNonDepth(targetParams, shared) {
  const ptc = targetParams.passes?.taperContour || {};
  const stc = shared._tc || {};
  const top = {};
  if (shared.topZ             != null) top.topZ             = shared.topZ;
  if (shared.sharpCornerAngle != null) top.sharpCornerAngle = shared.sharpCornerAngle;
  const tc = {};
  if (stc.tipDia          != null) tc.tipDia          = stc.tipDia;
  if (stc.ballTip         != null) tc.ballTip         = stc.ballTip;
  if (stc.bitDia          != null) tc.bitDia          = stc.bitDia;
  if (stc.angle           != null) tc.angle           = stc.angle;
  if (stc.leadInStyle     != null) tc.leadInStyle     = stc.leadInStyle;
  if (stc.leadInRampAngle != null) tc.leadInRampAngle = stc.leadInRampAngle;
  if (stc.leadInArcRadius != null) tc.leadInArcRadius = stc.leadInArcRadius;
  return {
    ...targetParams,
    ...top,
    passes: {
      ...targetParams.passes,
      taperContour: { ...ptc, ...tc },
    },
  };
}

export const CAD_TABS = ['props', 'stock'];
function savedCadPaths() { try { return localStorage.getItem('dmdcam.cadPaths') === '1'; } catch { return false; } }
function savedSnaps() {
  const all = { end: true, mid: true, center: true, cross: true, tan: true };
  try { return { ...all, ...JSON.parse(localStorage.getItem('dmdcam.snaps') || '{}') }; } catch { return all; }
}

export const initialState = {
  // Project
  projectPath: null,
  projectName: '', // typed by the user; names the .dmdcam and .nc files
  dirty: false,

  // DXF geometry
  entities: [],
  layers: {},
  bounds: null,

  // Selection
  selectedEntityIds: [],
  hoveredEntityId: null,

  // Workspaces (named setups — each has its own operations)
  workspaces: [{ id: 'default', name: 'Default', color: '#5555cc', wcsX: 0, wcsY: 0, wcsZ: 0 }],
  activeWorkspaceId: 'default',

  // Operations
  operations: [],
  selectedOperationId: null,

  // Tools
  tools: [],
  selectedToolId: null,

  // Stock
  stockConfig: {
    width: 200,
    length: 200,
    thickness: 19,
    datum: 'bl',
    topZ: 0,
    wcs: 'G54',
    stockOriginX: 0,  // world-space X of the datum point
    stockOriginY: 0,  // world-space Y of the datum point
    stockOffset: 0,   // uniform per-side margin applied around part bounds (mm)
  },

  dims: [], // dimensions on the drawing, see cad/dims.js
  showDims: true,
  snaps: savedSnaps(),
  stlModel: null, // 3D model to carve, from makeModel() in cam/relief.js

  // Machine / post config
  machineConfig: {
    name: 'My Masso G3',
    workAreaX: 1200,
    workAreaY: 900,
    workAreaZ: 150,
    maxSpindle: 24000,
    minSpindle: 1000,
    maxFeedXY: 10000,
    maxFeedZ: 3000,
    maxRapid: 10000,
    homeX: 0,
    homeY: 0,
    homeZ: 150,
    safeZ: 25,
  },

  // App-wide display/entry units ('mm' | 'inch'); null until the user picks
  // one, and until then the router post's units are used. Read via appUnits().
  units: null,
  // The PLASMA machine's X0 Y0 corner ('ll' | 'lr', from ⚙ Machine).
  // The PLASMA machine's table, from ⚙ Machine (postProcessors.js plasmaTable):
  // X0 Y0 corner, which axis runs the length, and the X/Y travel (mm, 0 = not set).
  plasmaTable: { origin: 'll', longAxis: 'y', travelX: 0, travelY: 0 },

  postConfig: {
    name: 'Masso G3',
    postProcessor: 'massoG3',
    units: 'mm',
    coolant: 'off',
    spindleDelay: 3,
    lineNumbering: true,
    lineIncrement: 10,
    decimals: 3,
    safeZ: 25,
    toolChangeZ: 50,
    homeAtEnd: false,
    homeX: 0,
    homeY: 0,
    programHeader: '',
    programFooter: '',
    toolNumbers: {},
  },

  // Machine profiles — persisted globally in electron-store, not per-project
  machineProfiles: [],
  activeProfileId: null,

  // UI state
  viewport: { zoom: 1, panX: 0, panY: 0 },
  showToolpaths: true,
  showCadPaths: savedCadPaths(), // the CAD tab has its own
  showRapids: true,
  tabPlacementActive: false,
  tabPlacementOpId: null,
  dogboneSelectionActive: false,
  dogboneSelectionOpId: null,
  textPlacementActive: false,
  textPlacementOpId: null,
  activePanelTab: 'stock',  // the stock comes first; everything else depends on it. operations | tools | machine | gcode
  gcodeOutput: '',
  statusMessage: '',
  medialAxisPolylines: null,  // set by V-carve skeleton toggle

  // Drawing tools
  activeTool: 'select',  // 'select' | 'line' | 'circle' | 'arc' | 'rect'
  gridSnap: false, // to the grid lines: 1/4" or 10 mm
  cadMode: false,
  // PLASMA screen: its own operations (Plasma Cut) and post, kept apart from CAM's router operations.
  plasmaMode: false,
  // The 3D tab: carving an STL model.
  carveMode: false,

  // Z-depth slider (0 = show all, 1..N = show passes up to index N-1)
  zSliderPos: 0,

  // Reference image (not saved in project)
  refImage: null, // { dataUrl, x, y, mmPerPixel, opacity }

  // Temporary preview entities for offset/array modals
  previewEntities: [],
  // Part List (PLASMA screen): [{ id, name, path or sourceIds (from the drawing), sourceIndex, entities, qty, fill, materialKey, priority, rotation }]
  partList: [],
  // Sheets laid out by Part List → Apply: [{ id, name, x, y, w, l }] (mm, world)
  nestSheets: [],

  // The text box being drawn, edited or resized on CAD:
  // { id, spec, layer, entities (its letters so far), open (panel showing), isNew }
  textEdit: null,

  // Undo/redo for entity edits (snapshots of entities array, capped at 50)
  entityHistory: [],
  entityFuture: [],
};

// Each workspace has its own board (an inlay's plug is cut from other wood than
// its pocket). state.stockConfig is the active workspace's; the rest wait in
// workspace.stock.
const keepStock = state => state.workspaces.map(w => (w.id === state.activeWorkspaceId ? { ...w, stock: state.stockConfig } : w));

export function workspaceStock(state, id) {
  return id === state.activeWorkspaceId ? state.stockConfig : state.workspaces.find(w => w.id === id)?.stock || state.stockConfig;
}

function reducer(state, action) {
  switch (action.type) {

    case 'SET_DXF': {
      const { entities, layers, bounds } = action.payload;
      return { ...state, entities, layers, bounds, ...(action.payload.fresh && { dims: [] }), selectedEntityIds: [], entityHistory: [], entityFuture: [], textEdit: null, dirty: true };
    }

    case 'SET_STL_MODEL':
      return { ...state, stlModel: action.payload, dirty: true };

    case 'SET_LAYERS': return { ...state, layers: action.payload };

    case 'TOGGLE_LAYER': {
      const layers = { ...state.layers };
      if (layers[action.payload]) {
        layers[action.payload] = { ...layers[action.payload], visible: !layers[action.payload].visible };
      }
      return { ...state, layers };
    }

    case 'SELECT_ENTITIES':
      return { ...state, selectedEntityIds: action.payload };

    case 'TOGGLE_ENTITY_SELECT': {
      const id = action.payload;
      const sel = state.selectedEntityIds.includes(id)
        ? state.selectedEntityIds.filter(x => x !== id)
        : [...state.selectedEntityIds, id];
      return { ...state, selectedEntityIds: sel };
    }

    case 'HOVER_ENTITY':
      return { ...state, hoveredEntityId: action.payload };

    // Workspaces
    case 'ADD_WORKSPACE': {
      const ws = { id: uuid(), name: 'Workspace', color: '#5555cc', wcsX: 0, wcsY: 0, wcsZ: 0, ...action.payload };
      const kept = keepStock(state);
      ws.stock = { ...state.stockConfig, ...action.payload.stock };
      return { ...state, workspaces: [...kept, ws], activeWorkspaceId: ws.id, stockConfig: ws.stock };
    }
    case 'SET_ACTIVE_WORKSPACE':
      return { ...state, workspaces: keepStock(state), activeWorkspaceId: action.payload, stockConfig: workspaceStock(state, action.payload),
        gcodeOutput: action.payload === state.activeWorkspaceId ? state.gcodeOutput : '' }; // the preview is one workspace's
    // The drawing moved: every other workspace's board moves with it.
    case 'SHIFT_OTHER_STOCKS': {
      const { dx, dy } = action.payload;
      return { ...state, workspaces: state.workspaces.map(w => (w.id === state.activeWorkspaceId || !w.stock ? w
        : { ...w, stock: { ...w.stock, stockOriginX: (w.stock.stockOriginX ?? 0) + dx, stockOriginY: (w.stock.stockOriginY ?? 0) + dy } })) };
    }
    case 'DELETE_WORKSPACE': {
      if (state.workspaces.length <= 1) return state;
      const remaining = state.workspaces.filter(w => w.id !== action.payload);
      const fallbackId = remaining[0].id;
      const operations = state.operations.map(op =>
        op.workspaceId === action.payload ? { ...op, workspaceId: fallbackId } : op
      );
      const newActiveId = state.activeWorkspaceId === action.payload ? fallbackId : state.activeWorkspaceId;
      return { ...state, workspaces: remaining, activeWorkspaceId: newActiveId, operations, stockConfig: workspaceStock(state, newActiveId) };
    }
    case 'UPDATE_WORKSPACE': {
      const workspaces = state.workspaces.map(w =>
        w.id === action.payload.id ? { ...w, ...action.payload } : w
      );
      return { ...state, workspaces };
    }
    case 'RENAME_WORKSPACE': {
      const workspaces = state.workspaces.map(w =>
        w.id === action.payload.id ? { ...w, name: action.payload.name } : w
      );
      return { ...state, workspaces };
    }

    // Operations
    case 'ADD_OPERATION': {
      const op = {
        workspaceId: action.payload.workspaceId ?? state.activeWorkspaceId,
        id: uuid(),
        name: action.payload.name || `Operation ${state.operations.length + 1}`,
        type: action.payload.type || 'contour',
        enabled: true,
        toolId: null,
        selectedIds: [],
        params: action.payload.params || getDefaultParams(action.payload.type),
        toolpath: null,
        ...action.payload,
      };
      return { ...state, operations: [...state.operations, op], selectedOperationId: op.id, dirty: true };
    }

    case 'UPDATE_OPERATION': {
      let operations = state.operations.map(op =>
        op.id === action.payload.id ? { ...op, ...action.payload.changes, toolpath: null } : op
      );
      const updatedOp  = operations.find(o => o.id === action.payload.id);
      const newLinked  = updatedOp?.params?.linkedOpId ?? null;
      const oldLinked  = state.operations.find(o => o.id === action.payload.id)?.params?.linkedOpId ?? null;

      // Bidirectional back-link maintenance when the user changes the Link dropdown.
      if (newLinked !== oldLinked) {
        // Clear the old partner's back-link if it still pointed to this op.
        if (oldLinked) {
          operations = operations.map(op =>
            op.id === oldLinked && op.params?.linkedOpId === action.payload.id
              ? { ...op, params: { ...op.params, linkedOpId: null }, toolpath: null }
              : op
          );
        }
        // Set the new partner's back-link to this op.
        if (newLinked) {
          operations = operations.map(op =>
            op.id === newLinked
              ? { ...op, params: { ...op.params, linkedOpId: action.payload.id }, toolpath: null }
              : op
          );
        }
      }

      // Propagate shared settings to the linked partner.
      if (newLinked && (updatedOp.type === 'taperedpocket' || updatedOp.type === 'taperedplug')) {
        const shared = extractSharedNonDepth(updatedOp.params);

        operations = operations.map(op => {
          if (op.id !== newLinked) return op;
          let newParams = applySharedNonDepth(op.params, shared);

          // Depth is asymmetric: pocket drives the plug via plugHeightOffset.
          // Plug never writes its depth back to the pocket.
          if (updatedOp.type === 'taperedpocket') {
            const offset = op.params.plugHeightOffset ?? PLUG_HEIGHT_OFFSET_MM;
            newParams = { ...newParams, pocketDepth: (updatedOp.params.pocketDepth ?? 5) + offset };
          }

          return { ...op, params: newParams, toolpath: null };
        });

        // When the plug itself changed (e.g. user edited plugHeightOffset), re-derive
        // the plug's pocketDepth from the linked pocket's current depth + the new offset.
        if (updatedOp.type === 'taperedplug') {
          const pocket = operations.find(o => o.id === newLinked);
          if (pocket) {
            const offset = updatedOp.params.plugHeightOffset ?? PLUG_HEIGHT_OFFSET_MM;
            const derived = (pocket.params.pocketDepth ?? 5) + offset;
            operations = operations.map(o =>
              o.id === action.payload.id
                ? { ...o, params: { ...o.params, pocketDepth: derived }, toolpath: null }
                : o
            );
          }
        }
      }

      return { ...state, operations, dirty: true };
    }

    case 'STOP_RECALC':
      return { ...state, operations: state.operations.map(o => (o.recalc ? { ...o, recalc: false } : o)) };
    case 'RECALC_OPERATION':
      return { ...state, operations: state.operations.map(op => (op.id === action.payload && !op.toolpath ? { ...op, recalc: true } : op)) };

    case 'SET_OPERATION_TOOLPATH': {
      // Worked out in the background: only good for what it was worked out from.
      const { from } = action.payload, now = from && state.operations.find(op => op.id === action.payload.id);
      if (from && !now) return state;
      if (from && (now.params !== from.params || now.toolId !== from.toolId || (from.stlModel !== undefined && state.stlModel !== from.stlModel) || (from.fits && !from.fits(now, state)) || workspaceStock(state, now.workspaceId ?? 'default') !== from.stock)) {
        return { ...state, operations: state.operations.map(op => (op === now ? { ...op, toolpath: null, recalc: true } : op)) };
      }
      const operations = state.operations.map(op =>
        op.id === action.payload.id ? { ...op, toolpath: action.payload.toolpath, recalc: false } : op
      );
      return { ...state, operations };
    }

    case 'DELETE_OPERATION': {
      const dying = state.operations.find(op => op.id === action.payload);
      const dyingLinkedId = dying?.params?.linkedOpId ?? null;
      let operations = state.operations.filter(op => op.id !== action.payload);
      // Clear the partner's back-link so it doesn't point to a ghost op.
      if (dyingLinkedId) {
        operations = operations.map(op =>
          op.id === dyingLinkedId && op.params?.linkedOpId === action.payload
            ? { ...op, params: { ...op.params, linkedOpId: null } }
            : op
        );
      }
      const selId = state.selectedOperationId === action.payload
        ? (operations[0]?.id || null) : state.selectedOperationId;
      return { ...state, operations, selectedOperationId: selId, dirty: true };
    }

    case 'REORDER_OPERATIONS': {
      return { ...state, operations: action.payload, dirty: true };
    }

    case 'SELECT_OPERATION':
      return { ...state, selectedOperationId: action.payload };

    case 'TOGGLE_OPERATION':
      return {
        ...state,
        operations: state.operations.map(op =>
          op.id === action.payload ? { ...op, enabled: !op.enabled } : op
        ),
        dirty: true,
      };

    case 'ASSIGN_SELECTED_TO_OPERATION': {
      const operations = state.operations.map(op =>
        op.id === action.payload ? { ...op, selectedIds: [...state.selectedEntityIds], toolpath: null } : op
      );
      return { ...state, operations, dirty: true };
    }

    // Tools
    case 'SET_TOOLS': return { ...state, tools: action.payload };
    case 'SELECT_TOOL':  return { ...state, selectedToolId: action.payload };

    // Entity editing
    case 'ADD_ENTITIES': {
      const newLayers = { ...state.layers };
      if (!newLayers['0']) newLayers['0'] = { name: '0', color: '#4488ff', visible: true };
      return {
        ...state,
        entities: [...state.entities, ...action.payload],
        layers: newLayers,
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: [],
        dirty: true,
      };
    }
    // One edit, one undo: shapes changed, taken out and put in. Cuts that used
    // a shape taken out carry on with what took its place.
    case 'EDIT_ENTITIES': {
      // from: { new id: [the ids it was made of] }, so each cut gets only what its own shapes became.
      const { change = [], remove = [], add = [], from } = action.payload;
      const map = new Map(change.map(e => [e.id, e])), gone = new Set(remove);
      const swap = ids => (ids?.some(id => gone.has(id)) ? [...ids.filter(id => !gone.has(id)), ...add.filter(e => !from?.[e.id] || from[e.id].some(id => ids.includes(id))).map(e => e.id)] : ids);
      const at = state.entities.findIndex(e => gone.has(e.id));
      const kept = state.entities.filter(e => !gone.has(e.id)).map(e => map.get(e.id) || e);
      return {
        ...state,
        entities: at < 0 ? [...kept, ...add] : [...kept.slice(0, at), ...add, ...kept.slice(at)],
        layers: add.length && !state.layers['0'] ? { ...state.layers, 0: { name: '0', color: '#4488ff', visible: true } } : state.layers,
        operations: gone.size ? state.operations.map(op => ({ ...op, selectedIds: swap(op.selectedIds), ...(op.boundaryIds && { boundaryIds: swap(op.boundaryIds) }) })) : state.operations,
        selectedEntityIds: swap(state.selectedEntityIds),
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: [],
        dirty: true,
      };
    }
    case 'TRANSFORM_ENTITIES': {
      const map = {};
      for (const e of action.payload) map[e.id] = e;
      return {
        ...state,
        entities: state.entities.map(e => map[e.id] ? { ...e, ...map[e.id] } : e),
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: [],
        dirty: true,
      };
    }
    case 'SET_PART_LIST': return { ...state, partList: action.payload, dirty: true };
    // Part List → Apply: swap the previous nest's sheets (entities tagged
    // nestSheet, Plasma Cuts with params.sheet) for the new ones.
    // remove: the drawing's own copies of parts the nest replaces. A Plasma
    // Cut on the whole drawing, or only on removed entities, would now cut
    // the sheets a second time (or nothing), so it goes too.
    case 'APPLY_PART_NEST': {
      const { add, ops, sheets, remove = [] } = action.payload;
      const gone = new Set(remove);
      const stale = op => op.type === 'plasma' && !op.params?.sheet && gone.size > 0
        && (!op.selectedIds?.length || op.selectedIds.every(id => gone.has(id)));
      return {
        ...state,
        entities: [...state.entities.filter(e => !e.nestSheet && !gone.has(e.id)), ...add],
        operations: [...state.operations.filter(op => !op.params?.sheet && !stale(op)), ...ops],
        nestSheets: sheets,
        selectedEntityIds: [],
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: [],
        dirty: true,
      };
    }
    case 'SET_TEXT_EDIT': return { ...state, textEdit: action.payload, activeTool: 'select' };
    case 'PATCH_TEXT_EDIT': {
      const { spec, entities } = action.payload;
      if (!state.textEdit) return state;
      return { ...state, textEdit: { ...state.textEdit, ...(entities && { entities }), ...(spec && { spec: { ...state.textEdit.spec, ...spec } }) } };
    }
    // Finish the text: its new letters take the old ones' place, as one undo step.
    case 'COMMIT_TEXT': {
      const t = state.textEdit;
      if (!t) return state;
      const base = { ...state, textEdit: null };
      const old = state.entities.filter(e => textIdOf(e) === t.id);
      if (!t.entities.length) return base; // nothing typed: leave the drawing alone
      const at = old.length ? state.entities.indexOf(old[0]) : state.entities.length;
      const rest = state.entities.filter(e => textIdOf(e) !== t.id);
      const entities = [...rest.slice(0, at), ...t.entities, ...rest.slice(at)];
      return {
        ...base, entities,
        layers: state.layers['0'] ? state.layers : { ...state.layers, 0: { name: '0', color: '#4488ff', visible: true } },
        operations: followText(state.operations, state.entities, entities),
        selectedEntityIds: t.entities.map(e => e.id),
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: [],
        dirty: true,
      };
    }
    case 'DELETE_ENTITIES': {
      const ids = new Set(action.payload);
      if (!ids.size) return state;
      return {
        ...state,
        entities: state.entities.filter(e => !ids.has(e.id)),
        selectedEntityIds: state.selectedEntityIds.filter(id => !ids.has(id)),
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: [],
        dirty: true,
      };
    }
    case 'UNDO_ENTITY': {
      if (!state.entityHistory.length) return state;
      const prev = state.entityHistory[state.entityHistory.length - 1];
      return {
        ...state,
        entities: prev,
        operations: followText(state.operations, state.entities, prev),
        textEdit: null,
        entityHistory: state.entityHistory.slice(0, -1),
        entityFuture: [state.entities, ...state.entityFuture.slice(0, 49)],
        selectedEntityIds: [],
        dirty: true,
      };
    }
    case 'REDO_ENTITY': {
      if (!state.entityFuture.length) return state;
      const next = state.entityFuture[0];
      return {
        ...state,
        entities: next,
        operations: followText(state.operations, state.entities, next),
        textEdit: null,
        entityHistory: [...state.entityHistory.slice(-49), state.entities],
        entityFuture: state.entityFuture.slice(1),
        selectedEntityIds: [],
        dirty: true,
      };
    }

    // Drawing tools
    case 'SET_ACTIVE_TOOL': return { ...state, activeTool: action.payload };
    case 'TOGGLE_SNAP': {
      const snaps = { ...state.snaps, [action.payload]: !state.snaps[action.payload] };
      try { localStorage.setItem('dmdcam.snaps', JSON.stringify(snaps)); } catch { /* only a convenience */ }
      return { ...state, snaps };
    }
    case 'TOGGLE_CAD_PATHS': {
      const on = !state.showCadPaths;
      try { localStorage.setItem('dmdcam.cadPaths', on ? '1' : '0'); } catch { /* only a convenience */ }
      return { ...state, showCadPaths: on };
    }
    case 'TOGGLE_DIMS': return { ...state, showDims: !state.showDims };
    // A new list of dimensions, as one undo step.
    case 'SET_DIMS':
      return { ...state, dims: action.payload, showDims: true, entities: [...state.entities], entityHistory: [...state.entityHistory.slice(-49), state.entities], entityFuture: [], dirty: true };
    case 'TOGGLE_GRID_SNAP':  return { ...state, gridSnap: !state.gridSnap };
    case 'PLASMA_MATERIALS_SAVED': return { ...state, plasmaMaterialsVersion: (state.plasmaMaterialsVersion || 0) + 1 };
    case 'SET_SCREEN': {
      const cad = action.payload === 'cad';
      const from = state.textEdit ? reducer(state, { type: 'COMMIT_TEXT' }) : state;
      return {
        ...from, cadMode: cad, plasmaMode: action.payload === 'plasma', carveMode: action.payload === '3d',
        // Drawing tools and Props belong to CAD: put them away on the way out.
        activeTool: cad ? state.activeTool : 'select',
        // Picking tabs, corners or a text spot is finished from the Ops tab, which CAD doesn't have.
        ...(cad && { tabPlacementActive: false, tabPlacementOpId: null, dogboneSelectionActive: false, dogboneSelectionOpId: null, textPlacementActive: false, textPlacementOpId: null }),
        // CAD and the others each come back to the tab they were on.
        ...(cad ? !state.cadMode && { camTab: state.activePanelTab } : state.cadMode && { cadTab: state.activePanelTab }),
        // Nothing to cut yet: start at the stock, so it isn't forgotten.
        activePanelTab: cad ? (state.cadMode ? state.activePanelTab : state.cadTab || 'stock') : action.payload === '3d' ? 'operations' : !cad && !state.operations.some(op => (op.type === 'plasma') === (action.payload === 'plasma')) ? 'stock'
          : state.cadMode ? state.camTab || 'operations' : state.activePanelTab,
      };
    }
    case 'SET_REF_IMAGE':     return { ...state, refImage: action.payload };
    case 'UPDATE_REF_IMAGE':  return { ...state, refImage: state.refImage ? { ...state.refImage, ...action.payload } : null };
    case 'SET_PREVIEW_ENTITIES': return { ...state, previewEntities: action.payload || [] };

    // Machine
    case 'SET_MACHINE_CONFIG': return { ...state, machineConfig: { ...state.machineConfig, ...action.payload }, dirty: true };
    case 'SET_UNITS':          return { ...state, units: action.payload };
    case 'SET_PLASMA_TABLE':   return { ...state, plasmaTable: action.payload };
    case 'SET_POST_CONFIG':    return { ...state, postConfig: { ...state.postConfig, ...action.payload }, dirty: true };
    // Restore persisted user preferences without marking the project dirty.
    case 'APPLY_SAVED_PREFS': return { ...state, postConfig: { ...state.postConfig, ...action.payload } };
    case 'SET_STOCK_CONFIG': {
      const stockConfig = { ...state.stockConfig, ...action.payload };
      const a = stockLowerLeft(state.stockConfig), b = stockLowerLeft(stockConfig);
      const moved = Math.abs(a.x - b.x) > 1e-6 || Math.abs(a.y - b.y) > 1e-6 || stockConfig.width !== state.stockConfig.width || stockConfig.length !== state.stockConfig.length;
      // Operations that clear out to the edge of the board need calculating again.
      // Zero on the other face of the wood: cuts that started at its top still do.
      const dz = (stockConfig.topZ ?? 0) - (state.stockConfig.topZ ?? 0);
      const follow = op => {
        const p = op.params;
        if (!dz || op.type === 'plasma' || (op.workspaceId ?? 'default') !== state.activeWorkspaceId || p?.topZ == null || Math.abs(p.topZ - (state.stockConfig.topZ ?? 0)) > 1e-6) return op;
        return { ...op, params: { ...p, topZ: stockConfig.topZ, ...(p.safeZ != null ? { safeZ: p.safeZ + dz } : {}) }, toolpath: null };
      };
      const operations = !moved ? (dz ? state.operations.map(follow) : state.operations) : state.operations.map(follow).map(op => {
        if ((op.workspaceId ?? 'default') !== state.activeWorkspaceId) return op;
        if (op.type === 'taperedplug') { const { stockW, stockH, ...params } = op.params; return { ...op, params, toolpath: null }; } // the Stock tab decides now
        if (op.type === 'vcarve5' && op.params?.carve === 'around') return { ...op, toolpath: null };
        return (op.type === 'pocket' || op.type === 'adaptive') && op.params?.cutSide === 'outside' && !op.params.boundaryIds?.length ? { ...op, toolpath: null } : op;
      });
      return { ...state, stockConfig, operations, dirty: true };
    }

    // Machine profiles
    case 'SET_MACHINE_PROFILES': {
      // Ensure all profiles have a machineConfig (migration for profiles created before this field existed)
      const mcDefaults = { workAreaX: 1200, workAreaY: 900, workAreaZ: 150, maxSpindle: 24000, minSpindle: 1000, maxFeedXY: 10000, maxFeedZ: 3000, maxRapid: 10000, homeX: 0, homeY: 0, homeZ: 150 };
      const profiles = action.payload.map(p => ({ ...p, machineConfig: { ...mcDefaults, ...p.machineConfig } }));
      return { ...state, machineProfiles: profiles };
    }

    case 'ADD_MACHINE_PROFILE':
      return { ...state, machineProfiles: [...state.machineProfiles, action.payload] };

    case 'UPDATE_MACHINE_PROFILE': {
      const profiles = state.machineProfiles.map(p => p.id === action.payload.id ? { ...p, ...action.payload } : p);
      const isActive = state.activeProfileId === action.payload.id;
      const newPostConfig = isActive
        ? { ...state.postConfig, ...action.payload.settings, postProcessor: action.payload.postProcessor, toolNumbers: action.payload.toolNumbers || {} }
        : state.postConfig;
      const newMachineConfig = isActive
        ? { ...state.machineConfig, ...(action.payload.machineConfig || {}), name: action.payload.name }
        : state.machineConfig;
      return { ...state, machineProfiles: profiles, postConfig: newPostConfig, machineConfig: newMachineConfig };
    }

    case 'DELETE_MACHINE_PROFILE': {
      const profiles = state.machineProfiles.filter(p => p.id !== action.payload);
      const newActiveId = state.activeProfileId === action.payload ? (profiles[0]?.id || null) : state.activeProfileId;
      const newActive = profiles.find(p => p.id === newActiveId);
      const newPostConfig = newActive
        ? { ...state.postConfig, ...newActive.settings, postProcessor: newActive.postProcessor, toolNumbers: newActive.toolNumbers || {} }
        : state.postConfig;
      const newMachineConfig = newActive
        ? { ...state.machineConfig, ...(newActive.machineConfig || {}), name: newActive.name }
        : state.machineConfig;
      return { ...state, machineProfiles: profiles, activeProfileId: newActiveId, postConfig: newPostConfig, machineConfig: newMachineConfig };
    }

    case 'SET_ACTIVE_PROFILE': {
      const profile = state.machineProfiles.find(p => p.id === action.payload);
      const newPostConfig = profile
        ? { ...state.postConfig, ...profile.settings, postProcessor: profile.postProcessor, toolNumbers: profile.toolNumbers || {} }
        : state.postConfig;
      const newMachineConfig = profile
        ? { ...state.machineConfig, ...(profile.machineConfig || {}), name: profile.name }
        : state.machineConfig;
      return { ...state, activeProfileId: action.payload, postConfig: newPostConfig, machineConfig: newMachineConfig };
    }

    // Viewport
    case 'SET_VIEWPORT': return { ...state, viewport: { ...state.viewport, ...action.payload } };
    case 'RESET_VIEWPORT': return { ...state, viewport: { zoom: 1, panX: 0, panY: 0 } };

    // UI
    case 'SET_PANEL_TAB': // cuts and G-code are not on CAD: go where they are
      return { ...(state.cadMode && !CAD_TABS.includes(action.payload) ? reducer(state, { type: 'SET_SCREEN', payload: 'cam' }) : state), activePanelTab: action.payload };
    case 'SET_GCODE':           return { ...state, gcodeOutput: action.payload };
    case 'SET_STATUS':          return { ...state, statusMessage: action.payload };
    case 'TOGGLE_TOOLPATHS':    return { ...state, showToolpaths: !state.showToolpaths };
    case 'TOGGLE_RAPIDS':       return { ...state, showRapids: !state.showRapids };
    case 'SET_Z_SLIDER':        return { ...state, zSliderPos: action.payload };
    case 'SET_MEDIAL_AXIS':     return { ...state, medialAxisPolylines: action.payload };

    case 'SET_TAB_PLACEMENT':
      return { ...state, tabPlacementActive: action.payload.active, tabPlacementOpId: action.payload.opId ?? null };

    // Update tab positions WITHOUT clearing the toolpath so the contour outline
    // stays visible for snap-to during manual placement.  The G-code becomes
    // stale until the user clicks Calculate.
    case 'UPDATE_TAB_POSITIONS': {
      const operations = state.operations.map(op =>
        op.id === action.payload.opId
          ? { ...op, params: { ...op.params, tabPositions: action.payload.positions } }
          : op
      );
      return { ...state, operations, dirty: true };
    }

    case 'SET_DOGBONE_SELECTION':
      return { ...state, dogboneSelectionActive: action.payload.active, dogboneSelectionOpId: action.payload.opId ?? null };

    case 'SET_TEXT_PLACEMENT':
      return { ...state, textPlacementActive: action.payload.active, textPlacementOpId: action.payload.opId ?? null };

    case 'UPDATE_DOGBONE_CORNERS': {
      const operations = state.operations.map(op =>
        op.id === action.payload.opId
          ? { ...op, params: { ...op.params, selectedCorners: action.payload.corners } }
          : op
      );
      return { ...state, operations, dirty: true };
    }

    // Project
    case 'SET_PROJECT_PATH': return { ...state, projectPath: action.payload };
    case 'SET_PROJECT_NAME': return { ...state, projectName: action.payload, dirty: true };
    case 'SET_DIRTY':        return { ...state, dirty: action.payload };
    case 'LOAD_PROJECT': {
      const p = action.payload;
      const rawWorkspaces = p.workspaces?.length
        ? p.workspaces
        : [{ id: 'default', name: 'Default', color: '#5555cc' }];
      const stock = p.stockConfig || state.stockConfig; // older projects have one for all
      const workspaces = rawWorkspaces.map(w => ({ wcsX: 0, wcsY: 0, wcsZ: 0, stock, ...w }));
      // Older projects may use the retired V-Carve 1-4. They become the current
      // V-Carve with the same bit and depth, and need recalculating.
      const operations = (p.operations || []).map(op => ({
        workspaceId: 'default', ...op,
        ...(/^vcarve[234]?$/.test(op.type) ? { type: 'vcarve5', toolpath: null } : {}),
      }));
      return {
        ...state,
        entities:      p.entities || [],
        dims:          p.dims || [],
        layers:        p.layers || {},
        bounds:        p.bounds || null,
        operations,
        workspaces,
        activeWorkspaceId: workspaces[0].id,
        postConfig:    p.postConfig || state.postConfig,
        machineConfig: p.machineConfig || state.machineConfig,
        stockConfig:   workspaces[0].stock,
        activePanelTab: operations.length ? 'operations' : 'stock',
        partList:      p.partList || [],
        nestSheets:    p.nestSheets || [],
        stlModel:      unpackModel(p.stlModel),
        gcodeOutput:   '',
        selectedEntityIds: [],
        selectedOperationId: null,
        projectName: p.projectName || '',
        projectPath: null, // a new project has no file yet; opening one sets it next
        entityHistory: [],
        entityFuture: [],
        previewEntities: [],
        refImage: null,
        textEdit: null,
        dirty: false,
      };
    }

    default:
      return state;
  }
}

// A calculated toolpath is only good for the shapes and stock it was made from.
// When those change it is dropped and marked `recalc`; App.jsx calculates it again.
// Picking another X0 Y0 doesn't move the board, so a carving on it stays good.
function sameWood(a, b) {
  const p = stockLowerLeft(a), q = stockLowerLeft(b);
  return [[p.x, q.x], [p.y, q.y], ...['width', 'length', 'thickness', 'topZ'].map(k => [a[k] ?? 0, b[k] ?? 0])].every(([u, v]) => Math.abs(u - v) < 1e-6);
}

function withRecalc(state, action) {
  const next = reducer(state, action);
  const redrawn = next.entities !== state.entities;
  if (action.type === 'LOAD_PROJECT' || (!redrawn && !['SET_STOCK_CONFIG', 'SET_STL_MODEL'].includes(action.type)) || !next.operations.length) return next;
  const before = new Map(state.operations.map(op => [op.id, op]));
  let changed = null; // ids of shapes that are new, gone or different
  const touched = op => {
    if (op.type === 'stlraster') return next.stlModel !== state.stlModel || ((op.workspaceId ?? 'default') === state.activeWorkspaceId && !sameWood(next.stockConfig, state.stockConfig));
    if (!redrawn) return false;
    if (!changed) {
      const old = new Map(state.entities.map(e => [e.id, e]));
      changed = new Set();
      for (const e of next.entities) { if (old.get(e.id) !== e) changed.add(e.id); old.delete(e.id); }
      for (const id of old.keys()) changed.add(id);
    }
    if (op.type === 'plasma' || !op.selectedIds?.length) return changed.size > 0; // these also use shapes they don't list
    return [...op.selectedIds, ...(op.boundaryIds || []), ...(op.params?.boundaryIds || [])].some(id => changed.has(id));
  };
  const operations = next.operations.map(op => {
    const had = before.get(op.id)?.toolpath;
    return had && (!op.toolpath || (op.toolpath === had && touched(op))) ? { ...op, toolpath: null, recalc: true } : op;
  });
  return { ...next, operations };
}

// Dimensions follow the drawing, and come back with it on undo.
const dimsAt = new WeakMap(); // drawing → the dimensions it had
// Undo brings back shapes under their old ids; the cuts that had them get them back.
const picksAt = new WeakMap(); // drawing → { cut id: its shapes }
const picksOf = op => ({ selectedIds: op.selectedIds, boundaryIds: op.boundaryIds });
function givePicksBack(state, next) {
  const was = picksAt.get(next.entities), old = new Set(state.entities.map(e => e.id)), now = new Set(next.entities.map(e => e.id));
  const back = (ids, then) => {
    if (!ids) return ids;
    const lost = (then || []).filter(id => now.has(id) && !old.has(id) && !ids.includes(id)), kept = ids.filter(id => now.has(id));
    // Never emptied: a cut with no shapes listed would take the whole drawing.
    return (lost.length || kept.length < ids.length) && (kept.length || lost.length) ? [...kept, ...lost] : ids;
  };
  return next.operations.map(op => {
    const then = was?.[op.id], selectedIds = back(op.selectedIds, then?.selectedIds), boundaryIds = back(op.boundaryIds, then?.boundaryIds);
    return selectedIds === op.selectedIds && boundaryIds === op.boundaryIds ? op : { ...op, selectedIds, ...(boundaryIds && { boundaryIds }) };
  });
}
export function withDims(state, action) {
  let next = withRecalc(state, action);
  if (next.entities === state.entities) return next;
  dimsAt.set(state.entities, state.dims);
  picksAt.set(state.entities, Object.fromEntries(state.operations.map(op => [op.id, picksOf(op)])));
  if (/^(UNDO|REDO)_ENTITY$/.test(action.type)) next = { ...next, operations: givePicksBack(state, next) };
  if (action.type === 'UNDO_ENTITY' || action.type === 'REDO_ENTITY') return { ...next, dims: dimsAt.get(next.entities) ?? next.dims };
  if (!state.dims.length || next.dims !== state.dims) return next;
  return { ...next, dims: followDims(state.dims, state.entities, next.entities) };
}

export function AppProvider({ children }) {
  const [state, dispatch] = useReducer(withDims, initialState);

  // Load machine profiles from electron-store on first mount.
  // Falls back to legacy pref.* keys if no profiles have been saved yet.
  useEffect(() => {
    if (!window.electron) return;
    window.electron.storeGet('machineProfiles').then(profiles => {
      if (profiles?.length) {
        dispatch({ type: 'SET_MACHINE_PROFILES', payload: profiles });
        window.electron.storeGet('activeProfileId').then(activeId => {
          const id = (activeId && profiles.find(p => p.id === activeId)) ? activeId : profiles[0].id;
          dispatch({ type: 'SET_ACTIVE_PROFILE', payload: id });
        });
      } else {
        // Legacy fallback: load old pref.* keys for existing installs without profiles
        Promise.all([
          window.electron.storeGet('pref.units'),
          window.electron.storeGet('pref.safeZ'),
          window.electron.storeGet('pref.toolChangeZ'),
        ]).then(([units, safeZ, toolChangeZ]) => {
          const overrides = {};
          if (units       != null) overrides.units       = units;
          if (safeZ       != null) overrides.safeZ       = safeZ;
          if (toolChangeZ != null) overrides.toolChangeZ = toolChangeZ;
          if (Object.keys(overrides).length > 0) {
            dispatch({ type: 'APPLY_SAVED_PREFS', payload: overrides });
          }
        });
      }
    });
  }, []);

  // App-wide units (top-bar IN/MM switch).
  useEffect(() => {
    if (!window.electron) return;
    window.electron.storeGet('appUnits').then(u => {
      if (u === 'mm' || u === 'inch') dispatch({ type: 'SET_UNITS', payload: u });
    });
  }, []);

  const getProject = useCallback(() => ({
    projectName: state.projectName,
    entities: state.entities,
    dims: state.dims,
    layers: state.layers,
    bounds: state.bounds,
    operations: state.operations,
    workspaces: keepStock(state),
    postConfig: state.postConfig,
    machineConfig: state.machineConfig,
    stockConfig: state.stockConfig,
    partList: state.partList,
    nestSheets: state.nestSheets,
    stlModel: packModel(state.stlModel),
  }), [state]);

  return (
    <AppContext.Provider value={{ state, dispatch, getProject }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  return useContext(AppContext);
}

// Default parameters for each operation type
/**
 * The stock's lower-left corner (world mm). Plasma programs always use it as
 * X0 Y0, whatever datum the router side has set (stockOriginX/Y is the datum).
 */
/** The units the app shows and takes lengths in: 'mm' or 'inch'. */
export function appUnits(state) {
  return state.units || state.postConfig?.units || 'mm';
}

/** A corner ('ll' | 'lr' | 'ul' | 'ur') of a rectangle { x, y, w, l } (x, y = its lower-left). */
export function rectCorner(r, corner = 'll') {
  return { x: r.x + (corner[1] === 'r' ? r.w : 0), y: r.y + (corner[0] === 'u' ? r.l : 0) };
}

/** The plasma program's X0 Y0 on the stock: the corner ⚙ Machine says. */
export function plasmaZero(stockConfig, corner) {
  const ll = stockLowerLeft(stockConfig);
  return rectCorner({ ...ll, w: stockConfig?.width || 0, l: stockConfig?.length || 0 }, corner);
}

export function stockLowerLeft(stockConfig) {
  const { datum = 'bl', width = 0, length = 0, stockOriginX = 0, stockOriginY = 0 } = stockConfig || {};
  const fx = datum[1] === 'l' ? 0 : datum[1] === 'c' ? 0.5 : 1;
  const fy = datum[0] === 'b' ? 0 : datum[0] === 'm' ? 0.5 : 1;
  return { x: stockOriginX - fx * width, y: stockOriginY - fy * length };
}

export function getDefaultParams(type) {
  const base = { safeZ: 25, topZ: 0, feedRate: 1500, plungeRate: 500, spindleRpm: 18000, totalDepth: 10, depthPerPass: 3 };
  switch (type) {
    // Plasma Cut: mm / mm-per-min; defaults are Mild Steel 1/8" from the plasma material library.
    case 'plasma':   return { materialId: 'mild-steel', thicknessId: '1-8', materialName: 'Mild Steel 1/8"', kerf: 1.143, feedRate: 3556, leadInStyle: 'arc', leadInLength: 3.556, overcut: 0 };
    case 'contour':  return { ...base, toolDiameter: 6.35, cutSide: 'outside', stockToLeave: 0, leadInStyle: 'ramp', rampAngle: 3, leadInArcRadius: null, rampEntry: true, tabs: false, tabMode: 'auto', tabHeight: 1.5, tabWidth: 12, tabCount: 4, tabPositions: [], tabProfile: 'dmd', finishPass: false, finishStockToLeave: 0 };
    case 'pocket':   return { ...base, toolDiameter: 6.35, stepover: 0.45, leadInStyle: 'plunge', rampAngle: 3, finishPass: true, finishAllowance: 0.2, startFromCenter: false };
    case 'adaptive': return { ...base, toolDiameter: 6.35, stepover: 0.35, optimalLoad: 0.3, leadInStyle: 'ramp', rampAngle: 2, depthPerPass: 5 };
    case 'face':     return { ...base, toolDiameter: 25.4, stepover: 0.75, depthPerPass: 1, totalDepth: 3, feedRate: 3000, plungeRate: 800, angle: 0, leadInStyle: 'plunge', rampAngle: 3, stockLeft: 2, stockRight: 2, stockFront: 2, stockBack: 2 };
    case 'drill':    return { safeZ: 25, topZ: 0, feedRate: 300, spindleRpm: 3000, totalDepth: 20, peckDepth: 0, dwellTime: 0, retractHeight: 2, chipBreak: false };
    case 'bore':     return { safeZ: 25, topZ: 0, feedRate: 600, plungeRate: 200, totalDepth: 20, toolDiameter: 6.35, helicalPitch: 1.5, direction: 'climb' };
    case 'circular': return { ...base, toolDiameter: 6.35, stepover: 0.4, leadInStyle: 'ramp', helicalEntry: true };
    case 'engrave':  return { safeZ: 25, topZ: 0, feedRate: 800, plungeRate: 300, depth: 1.5 };
    case 'trace':    return { safeZ: 25, topZ: 0, feedRate: 800, plungeRate: 300, depth: 0.5 };
    case 'slot':     return { ...base, toolDiameter: 6.35, rampEntry: true, rampAngle: 3 };
    case 'chamfer':  return { toolDiameter: 6.35, chamferAngle: 45, chamferWidth: 1.0, topZ: 0, safeZ: 25, feedRate: 800, plungeRate: 300, spindleRpm: 18000, stockToLeave: 0 };
    case 'vcarve5':    return { carve: 'inside', edgeBorder: 0, safeZ: 25, topZ: 0, feedRate: 1500, plungeRate: 300, spindleRpm: 18000, halfAngle: 15, tipDiameter: 0, maxDepth: 15, flatTool: 'vbit', flatFirst: 'vbit', flatStepover: 0.5,
      passes: {
        bulkEndmill:   { enabled: true, toolId: null, diameter: 6.35, rpm: 15000, feed: 762, plunge: 337.82, depthPerPass: 0, leadInStyle: 'helical', wallStock: 0.05 },
        detailEndmill: { enabled: false, toolId: null, diameter: 3.175, rpm: 18000, feed: 508, plunge: 254, depthPerPass: 0, leadInStyle: 'helical', wallStock: 0.05 },
      } };
    case 'cornerlift': return { safeZ: 25, topZ: 0, feedRate: 1500, plungeRate: 300, spindleRpm: 18000, halfAngle: 15, tipDiameter: 0, maxDepth: 15, cornerAngle: 110 };
    case 'thread':        return { safeZ: 25, topZ: 0, feedRate: 400, plungeRate: 200, totalDepth: 15, toolDiameter: 6.35, pitch: 1.25, internal: true, direction: 'right', spindleRpm: 1000 };
    // Mike's proven inlay feeds (mm/min): one full-depth pass per bit.
    case 'taperedpocket': return {
      topZ: 0, safeZ: 10, pocketDepth: 5, mirrorX: false,
      passes: {
        taperContour:  { enabled: true, toolId: null, tipDia: 0.5,    angle: 10.18, rpm: 20000, feed: 381, plunge: 337.82, depthPerPass: 0 },
        taperCleanup:  { enabled: true, toolId: null, tipDia: 0.5,    angle: 10.18, rpm: 20000, feed: 381, plunge: 337.82, depthPerPass: 0 },
        detailEndmill: { enabled: true, toolId: null, diameter: 2, rpm: 20000, feed: 254, plunge: 88.9, depthPerPass: 0, wallStock: 0.254 },
        bulkEndmill:   { enabled: true, toolId: null, diameter: 6.35, rpm: 15000, feed: 762, plunge: 337.82, depthPerPass: 0, leadInStyle: 'helical', wallStock: 0.254 },
      },
    };
    case 'taperedplug': return {
      topZ: 0, safeZ: 10, pocketDepth: 5, mirror: 'x',
      fitTolerance: 0.127,
      passes: {
        taperContour:  { enabled: true, toolId: null, tipDia: 0.5,    angle: 10.18, rpm: 20000, feed: 381, plunge: 337.82, depthPerPass: 0 },
        taperCleanup:  { enabled: true, toolId: null, tipDia: 0.5,    angle: 10.18, rpm: 20000, feed: 381, plunge: 337.82, depthPerPass: 0 },
        detailEndmill: { enabled: true, toolId: null, diameter: 3.175, rpm: 18000, feed: 508, plunge: 508, depthPerPass: 0, wallStock: 0.254 },
        bulkEndmill:   { enabled: true, toolId: null, diameter: 6.35, rpm: 15000, feed: 762, plunge: 337.82, depthPerPass: 0, leadInStyle: 'helical', wallStock: 0.254 },
      },
    };
    case 'stlraster': return { topZ: 0, safeZ: 6.35, feedRate: 2540, plungeRate: 762, spindleRpm: 18000, direction: 'x', edges: 'past',
      roughEnabled: true, toolShape: 'flat', toolDiameter: 6.35, toolTipDia: 1, toolTaper: 5, roughDepthPerPass: 3.175, roughStepover: 2.54, clearAround: false, clearKeep: 0, roughAllowance: 0.508, roughFeedRate: 2540,
      finishEnabled: true, finishToolId: null, finishShape: 'ball', finishToolDiameter: 3.175, finishTipDia: 1, finishTaper: 5, finishDepthPerPass: 3.175, stepover: 0.381, finishRpm: 18000, finishPlungeRate: 762, zOffset: 0,
      cutOut: false, cutToolId: '', cutToolDiameter: 6.35, cutDepthPerPass: 3.175, cutGap: 0, cutBelow: 0, cutFeedRate: 2032, cutRpm: 18000, cutTabs: true, cutTabCount: 4, cutTabProfile: 'dmd', cutTabWidth: 12.7, cutTabHeight: 3.175, cutTabSlide: 0 };
    case 'dogbone': return { safeZ: 25, topZ: 0, feedRate: 1500, plungeRate: 500, spindleRpm: 18000, totalDepth: 10, depthPerPass: 3, toolDiameter: 6.35, cornerMode: 'auto', selectedCorners: [] };
    case 'text':    return {
      safeZ: 25, topZ: 0, feedRate: 1500, plungeRate: 500, spindleRpm: 18000,
      totalDepth: 1.5, depthPerPass: 0.5, toolDiameter: 6.35, stepover: 0.45,
      text: 'DMDCAM', fontFamily: '', fontPath: null,
      fontSize: 10, textX: 0, textY: 0, outputMode: 'engraved',
      textContoursRel: null, textBoundsRel: null,
    };
    default:         return base;
  }
}
