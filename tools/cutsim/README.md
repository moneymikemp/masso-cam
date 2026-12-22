# Cut simulator

Runs DMDCAM's real toolpath code outside the app, "cuts" the result, and checks
for rapids through wood, overcut and uncut material. Use it before changing
anything in `src/renderer/cam`.

Needs Linux or WSL with gcc:

    cd tools/cutsim
    gcc -O3 sim.c -o sim -lm
    npx esbuild entry.js --bundle --platform=node --format=cjs --outfile=.bundle.cjs --loader:.js=jsx
    node ops.cjs      # every router operation
    node inlay.cjs    # cuts a pocket and plug, then fits them together

`ops.cjs` should show 0 rapid hits and 0.00 overcut. Two exceptions are normal:
Face (its rapids are outside the stock) and Thread (it expects a drilled hole).

Try another bit: `ANG=30 TIP=0 D=6.35 SQ=.127 node inlay.cjs` (included angle, tip
diameter, pocket depth and squeeze per side, mm).

`node preview.cjs` checks the in-app Cut Preview against this simulator and
plants bad rapids to make sure it catches them.
