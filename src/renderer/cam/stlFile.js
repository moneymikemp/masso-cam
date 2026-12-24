import { STLLoader } from 'three/examples/jsm/loaders/STLLoader';
import { makeModel } from './relief';

/** Asks for an STL file. Gives the model, null if none was picked, or throws. */
export function pickStl() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.stl';
    input.style.display = 'none';
    document.body.appendChild(input);
    const done = (fn, v) => { input.remove(); fn(v); };
    input.addEventListener('cancel', () => done(resolve, null));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return done(resolve, null);
      try {
        const geometry = new STLLoader().parse(await file.arrayBuffer());
        const model = makeModel(geometry.getAttribute('position').array, file.name.replace(/\.stl$/i, ''));
        geometry.dispose();
        if (!model) throw new Error('no shapes in it');
        done(resolve, model);
      } catch (e) { done(reject, new Error(`${file.name} could not be read: ${e.message}`)); }
    });
    input.click();
  });
}
