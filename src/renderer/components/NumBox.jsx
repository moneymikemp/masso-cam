import React, { useRef, useState } from 'react';

/**
 * Use in place of <input type="number">. What is being typed is left alone until the
 * box is left, so ".004" and "1.05" can be typed straight in; without this, the value
 * coming back ("0", "1") overwrites them halfway. Clicking in picks the whole number.
 * Numbers reach onChange as they are typed, except an unfinished one (nothing yet but
 * zeros, or below the minimum), which waits for Enter or leaving the box. An empty box
 * goes back to what it was, unless it has a placeholder, where empty means something.
 */
export default function NumBox({ value, onChange, onFocus, onBlur, onKeyDown, ...rest }) {
  const [draft, setDraft] = useState(null);
  const held = useRef(false);
  const min = rest.min === undefined ? -Infinity : +rest.min;
  const send = text => onChange?.({ target: { value: text } });
  const settle = () => {
    if (held.current && !(min > 0 && +draft <= 0)) send(draft);
    held.current = false;
  };
  return (
    <input {...rest} type="number" step={rest.step ?? 'any'} value={draft ?? value ?? ''}
      onFocus={e => {
        const box = e.target;
        setTimeout(() => { if (document.activeElement === box) box.select(); }, 0);
        onFocus?.(e);
      }}
      onChange={e => {
        const text = e.target.value, n = parseFloat(text);
        const typing = document.activeElement === e.target;
        setDraft(typing ? text : null);
        held.current = typing && !isNaN(n) && (n === 0 || n < min);
        if (text === '' ? rest.placeholder !== undefined && !e.target.validity?.badInput : !held.current) send(text);
      }}
      onKeyDown={e => { if (e.key === 'Enter') settle(); onKeyDown?.(e); }}
      onBlur={e => {
        settle();
        if (e.target.validity?.badInput) e.target.value = ''; // a lone "." or "-"
        setDraft(null);
        onBlur?.(e);
      }} />
  );
}
