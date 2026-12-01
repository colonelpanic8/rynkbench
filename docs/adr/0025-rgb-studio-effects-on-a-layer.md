# 0025. RGB Studio effects on a layer

**Status:** Accepted.

## Context

[RGB Studio](https://moosylog.github.io/rgb_studio/) (moosylog/rgb_studio) designs keyboard lighting in the browser. Each effect is JavaScript: a function of a key's place (`nx`, `ny`, 0–1), the time `t` in seconds and its settings `params`, returning a CSS colour, with its settings described in a `/*CONFIG … CONFIG*/` JSON block. Its author asked for it in the Rynk UI, with room for one custom effect. The firmware cannot run that code, and no Rynk command uploads a custom animation. What a layer can store per key is a scene cell: Solid, Blink or Breathe, with a colour, a period and a phase, played by the firmware on the shared animation clock.

## Decision

- **A Layout properties tab, RGB Studio** (where the keyboard stores layer scenes, `lighting.scenes`). An ambient effect is pasted from Studio's code editor; its settings become controls; the effect is shown moving on this board. The pasted text is kept in the browser (`SETTING_KEYS.studioEffect`).
- **The effect's code runs in a worker** (`ui/lighting/studio.worker.ts`), ended after 4 s, so pasted or AI-written code never shares the page with the keyboard link and a loop that never returns cannot hang the app. Reading, drawing and fitting are pure (`model/lighting/studio.ts`).
- **Two ways onto a layer.** *Still frame:* one moment of the effect as solid colours. *Moving:* the loop is found from the drawn frames (the first lag at which they come back), and each key breathes in its brightest colour with its peak where the effect's is, from the loop's first harmonic; a key that hardly changes stays solid. The tab says how close the keyboard comes to the effect. One-colour waves, ripples and scanners come close (90 % or more); colour cycles such as rainbows cannot be stored per key and come out as pulses.
- **One operation, `set_layer_lights`:** the layer's own lights replaced by these, status lights included, through Guard, the draft and Undo. Keys the effect leaves dark show what is below.
- **Reactive effects stay in Studio**: they need key presses the keyboard does not report to a layer scene.

## Consequences

- Moving effects play on the keyboard with the app closed and survive a reboot, with no firmware change; each lit key costs a scene cell, so a whole-board effect takes 80 of a Glove80's 160.
- A firmware slot for one uploaded animation (frames per LED, replicated to the peripheral half) would play any ambient effect exactly. It needs new Rynk commands and a storage record, and is left for later; the worker's frames are what it would upload.
- Not tried on a keyboard: a browser run on the simulated Glove80 drew, fitted and stored the starting effect.
