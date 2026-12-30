import React from 'react';
import { tBack, tLine, tText } from './theme';

// Sizes are always kept in mm. A tool's `units` ('inch' | 'mm') is only how it is typed and
// shown, and has nothing to do with the project's units. Tools from before had none: they
// follow the program until one is picked.
const MM = 25.4;
export const toolInch = (t, appInch) => (t?.units ? t.units === 'inch' : !!appInch);
export const showSize = (mm, inch) => +((mm ?? 0) / (inch ? MM : 1)).toFixed(inch ? 4 : 3);
export const readSize = (v, inch) => (inch ? v * MM : v);
export const sizeText = (t, appInch) => { const i = toolInch(t, appInch); return `⌀${showSize(t?.diameter, i)}${i ? '"' : ' mm'}`; };

export const newToolSize = inch => ({ units: inch ? 'inch' : 'mm', diameter: inch ? 6.35 : 6 });
export const newToolFeed = inch => ({
  material: 'MDF', spindle_rpm: 18000, stepover: 0.45,
  ...(inch ? { feed_rate: 100 * MM, plunge_rate: 30 * MM, depth_per_pass: 0.125 * MM } : { feed_rate: 2500, plunge_rate: 800, depth_per_pass: 3 }),
});

export function UnitPicker({ inch, onPick }) {
  return (
    <div style={{ display: 'flex' }} title="How this tool's sizes and feeds are typed and shown. It stays this way whatever the project is set to. Switching never changes the bit's real size.">
      {[['inch', 'IN'], ['mm', 'MM']].map(([key, name]) => {
        const on = (key === 'inch') === inch;
        return (
          <button key={key} type="button" aria-pressed={on} onClick={() => onPick(key)}
            style={{ padding: '3px 14px', fontSize: 11, cursor: 'pointer', fontWeight: on ? 700 : 400, border: `1px solid ${tLine(on ? '#5555cc' : '#2a2a50')}`, background: tBack(on ? '#2a2a5a' : '#0d0d20'), color: tText(on ? '#aaaaff' : '#8888aa') }}>{name}</button>
        );
      })}
    </div>
  );
}
