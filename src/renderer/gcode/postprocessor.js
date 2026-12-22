// Post-processor dispatch layer.
// All move-emission logic lives in postProcessors.js (coreGenerate + hooks).
// This file keeps its original public API so callers don't change.

import { generateForPP } from './postProcessors';

export const DEFAULT_POST_CONFIG = {
  name: 'Masso G3',
  postProcessor: 'massoG3',
  units: 'mm',
  coolant: 'off',
  spindleDelay: 3,
  lineNumbering: true,
  lineIncrement: 10,
  decimals: 3,
  safeZ: 25.0,
  toolChangeZ: 50.0,
  homeAtEnd: false,
  homeX: 0,
  homeY: 0,
  programHeader: '',
  programFooter: '',
  toolNumbers: {},
};

export function generateGcode(operations, postConfig = {}) {
  const cfg = { ...DEFAULT_POST_CONFIG, ...postConfig };
  return generateForPP(cfg.postProcessor || 'massoG3', operations, cfg);
}

export function estimateCycleTime(operations) {
  let totalSeconds = 0;
  const RAPID_SPEED = 5000;

  for (const op of operations) {
    if (!op.enabled || !op.toolpath?.moves) continue;
    let prevX = 0, prevY = 0, prevZ = 25;

    for (const move of op.toolpath.moves) {
      const x = move.x ?? prevX;
      const y = move.y ?? prevY;
      const z = move.z ?? prevZ;
      const dist = Math.hypot(x - prevX, y - prevY, z - prevZ);

      if (move.type === 'rapid') totalSeconds += (dist / RAPID_SPEED) * 60;
      else if (move.type === 'feed') totalSeconds += (dist / (move.f || op.params?.feedRate || 1000)) * 60;
      else if (move.type === 'dwell') totalSeconds += (move.p || 0) / 1000;

      if (move.x !== undefined) prevX = move.x;
      if (move.y !== undefined) prevY = move.y;
      if (move.z !== undefined) prevZ = move.z;
    }
  }
  return totalSeconds;
}

export function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}
