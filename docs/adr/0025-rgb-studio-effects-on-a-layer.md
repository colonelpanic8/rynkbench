# 0025. RGB Studio effects on the keyboard

**Status:** Accepted.

## Context

[RGB Studio](https://moosylog.github.io/rgb_studio/) (moosylog/rgb_studio) designs keyboard lighting in the browser. Each effect is JavaScript: a function of a key's place (`nx`, `ny`, 0–1), the time `t` in seconds and its settings `params`, returning a CSS colour, with its settings described in a `/*CONFIG … CONFIG*/` JSON block. Its author asked for it in the Rynk UI, with room for one custom effect. The firmware cannot run JavaScript. What a layer can store per key is a scene cell: Solid, Blink or Breathe, with a colour, a period and a phase, played by the firmware on the shared animation clock. The MoErgo firmware's optional `custom-effects` feature adds an effect program: bytecode its PaletteFX Custom effect interprets for every LED and frame, uploaded over four Rynk commands (`GetLightingProgramStatus`, `GetLightingProgramChunk`, `PutLightingProgramChunk`, `CommitLightingProgram`; format in rmk-palettefx `src/program.rs`).

## Decision

- **A Layout properties tab, RGB Studio** (where the keyboard stores layer scenes, `lighting.scenes`). An ambient effect is pasted from Studio's code editor; its settings become controls; the effect is shown moving on this board. The pasted text is kept in the browser (`SETTING_KEYS.studioEffect`).
- **The effect's code runs in a worker** (`ui/lighting/studio.worker.ts`), ended after 4 s, so pasted or AI-written code never shares the page with the keyboard link and a loop that never returns cannot hang the app. Reading, drawing and fitting are pure (`model/lighting/studio.ts`).
- **Run on the keyboard**, first and chosen by default where the keyboard has `lighting.program` (probed at connect) and a Custom effect: the effect, its settings baked in as constants, is compiled to a program (`model/lighting/program-*.ts`: a parser for the subset Studio's effects use, a compiler, and a reference VM that previews exactly what the keyboard draws), uploaded and loaded, and Custom is selected. Unsupported code is refused with the construct named. All 21 of Studio's ambient presets compile, at 74 to 298 bytes. The upload goes to the keyboard at once through `io.runProgram`, outside the draft and Undo, as Try out does; selecting Custom goes the way any effect choice does. Joining the program to the keyboard image is left for later (`docs/todo.md`).
- **Two ways onto a layer**, for any keyboard with layer scenes. *Still frame:* one moment of the effect as solid colours. *Moving:* the loop is found from the drawn frames (the first lag at which they come back), and each key breathes in its brightest colour with its peak where the effect's is, from the loop's first harmonic; a key that hardly changes stays solid. The tab says how close the keyboard comes to the effect. One-colour waves, ripples and scanners come close (90 % or more); colour cycles such as rainbows cannot be stored per key and come out as pulses.
- **One operation, `set_layer_lights`:** the layer's own lights replaced by these, status lights included, through Guard, the draft and Undo. Keys the effect leaves dark show what is below.
- **Reactive effects stay in Studio**: they need key presses the keyboard does not report to a layer scene.

## Consequences

- Moving effects play on the keyboard with the app closed and survive a reboot, with no firmware change; each lit key costs a scene cell, so a whole-board effect takes 80 of a Glove80's 160.
- A compiled effect runs exactly, apart from f32 rounding: hash-like effects (Starry, Rain) pick different keys than Studio does. A program is at most 1024 bytes; the Custom effect also follows the RGB Effects speed and brightness.
- Not tried on a keyboard yet: a browser run on the simulated Glove80 drew, fitted and stored the starting effect, and compiled, uploaded and selected it as Custom.
