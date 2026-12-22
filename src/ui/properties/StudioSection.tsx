// Layout properties' RGB Studio tab: an effect from moosylog's RGB Studio,
// pasted from its code editor, shown on this board, then put on a layer. The
// keyboard cannot run Studio's code, so a layer stores either one still frame
// or each key breathing in its own colour and phase, fitted to the effect;
// the keyboard plays that on its own, unplugged too. Firmware with effect
// programs can instead run the effect itself, compiled, as its Custom effect.
// The preview shows what the keyboard will draw.

import { useState } from "react";
import { layerName } from "../../model/layer-names";
import type { StudioControl } from "../../model/lighting/studio";
import { Button, ErrorBanner, Segmented } from "../kit";
import { showToast } from "../messages/store";
import { StudioBoard, type StudioShow } from "../lighting/StudioBoard";
import { useWorkbench } from "../state";
import { useStudio, type Studio } from "./useStudio";

const STUDIO_URL = "https://moosylog.github.io/rgb_studio/";

const field = "rounded-lg border border-line bg-well px-2 py-1 text-body text-ink";

function ControlField({ name, control, value, onChange }: {
  name: string;
  control: StudioControl;
  value: number | string;
  onChange: (value: number | string) => void;
}) {
  return (
    <label className="flex items-center gap-2.5 text-body text-mute">
      <span className="w-24 shrink-0 truncate" title={name}>{name}</span>
      {control.type === "slider" && (
        <>
          <input
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={Number(value)}
            onChange={(e) => onChange(Number(e.target.value))}
            className="min-w-0 flex-1 accent-(--color-accent)"
          />
          <span className="tnum w-10 shrink-0 text-right text-small text-faint">{Number(value)}</span>
        </>
      )}
      {control.type === "color" && (
        <input type="color" value={String(value)} onChange={(e) => onChange(e.target.value)} className="h-7 w-12 cursor-pointer rounded border border-line bg-well" />
      )}
      {control.type === "select" && (
        <select
          value={String(value)}
          onChange={(e) => {
            const picked = Object.values(control.options).find((option) => String(option) === e.target.value);
            if (picked !== undefined) onChange(picked);
          }}
          className={field}
        >
          {Object.entries(control.options).map(([label, option]) => (
            <option key={label} value={String(option)}>{label}</option>
          ))}
        </select>
      )}
    </label>
  );
}

function PutOnLayer({ studio }: { studio: Studio }) {
  const { state } = useWorkbench();
  const [busy, setBusy] = useState(false);
  const target = layerName(state.layerMetadata, studio.layer);
  const seconds = studio.periodMs / 1000;
  const lit = studio.lights?.cells.length ?? 0;

  async function put() {
    setBusy(true);
    const result = await studio.put();
    setBusy(false);
    if (result.ok) {
      const action = state.batchMode ? "Drafted" : "Applied";
      showToast(`${action} ${studio.effect?.label ?? "the effect"} on ${target} · ${lit} keys`, { tone: "ok" });
    } else if (!result.guarded) showToast(result.message, { tone: "danger" });
  }

  return (
    <div className="flex flex-col gap-3 border-t border-line-soft pt-3">
      <Segmented
        items={[
          ...(studio.canRun ? [{ value: "program" as const, label: "Run on keyboard" }] : []),
          { value: "breathe", label: "Moving" },
          { value: "still", label: "Still frame" },
        ]}
        value={studio.mode}
        onChange={studio.setMode}
      />
      {studio.mode === "program" ? (
        <RunOnKeyboard studio={studio} />
      ) : studio.mode === "breathe" ? (
        <label className="flex items-center gap-2.5 text-body text-mute">
          <span className="w-24 shrink-0">Loop</span>
          <input
            type="number"
            min={0.1}
            max={60}
            step={0.05}
            value={seconds}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (next >= 0.1) studio.setPeriodMs(Math.round(next * 1000));
            }}
            className={`${field} w-20`}
          />
          <span className="text-small text-faint">s · {studio.periodFound ? "found in the effect" : "set by hand"}</span>
        </label>
      ) : (
        <label className="flex items-center gap-2.5 text-body text-mute">
          <span className="w-24 shrink-0">At</span>
          <input
            type="range"
            min={0}
            max={Math.max(studio.periodMs, studio.sampleMs)}
            step={studio.sampleMs}
            value={studio.stillAtMs}
            onChange={(e) => studio.setStillAtMs(Number(e.target.value))}
            className="min-w-0 flex-1 accent-(--color-accent)"
          />
          <span className="tnum w-10 shrink-0 text-right text-small text-faint">{(studio.stillAtMs / 1000).toFixed(2)}s</span>
        </label>
      )}
      {studio.mode !== "program" && (
      <div className="flex flex-wrap items-center gap-2.5">
        <select value={studio.layer} onChange={(e) => studio.setLayer(Number(e.target.value))} className={field} aria-label="Layer">
          {Array.from({ length: studio.layers }, (_, index) => (
            <option key={index} value={index}>{layerName(state.layerMetadata, index)}</option>
          ))}
        </select>
        <Button
          variant="primary"
          disabled={busy || !studio.lights || lit === 0}
          reason={studio.lights ? "The effect lights no key." : "The effect has not been drawn yet."}
          onClick={() => void put()}
        >
          Put on {target}
        </Button>
        {studio.lights && (
          <span className="text-small text-faint">
            {lit} keys · {Math.round(studio.lights.fidelity * 100)}% like the effect
          </span>
        )}
      </div>
      )}
      {studio.mode !== "program" && (
        <p className="text-small leading-relaxed text-faint">
          Replaces {target}'s own key lights. Keys the effect leaves dark show the effects and layers below.
        </p>
      )}
    </div>
  );
}

function RunOnKeyboard({ studio }: { studio: Studio }) {
  const { state } = useWorkbench();
  const [busy, setBusy] = useState(false);
  const size = studio.program?.length ?? 0;

  async function run() {
    setBusy(true);
    const result = await studio.run();
    setBusy(false);
    if (result.ok) showToast(`Uploaded ${studio.effect?.label ?? "the effect"} to the keyboard`, { tone: "ok" });
    else showToast(result.message, { tone: "danger" });
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          variant="primary"
          disabled={busy || state.batchBusy || !studio.program || size > studio.programCapacity}
          reason={state.batchBusy ? "Wait for Send to finish." : studio.program ? `The keyboard takes up to ${studio.programCapacity} bytes.` : "The effect has not been compiled."}
          onClick={() => void run()}
        >
          Run on the keyboard
        </Button>
        {studio.program && studio.lights && (
          <span className="text-small text-faint">
            {size} of {studio.programCapacity} bytes · {Math.round(studio.lights.fidelity * 100)}% like the effect
          </span>
        )}
      </div>
      <p className="text-small leading-relaxed text-faint">
        Upload replaces the saved program immediately, even in Draft. If Custom appears in your draft,
        choose Send to start it. Adjust speed and brightness in RGB Effects.
      </p>
    </div>
  );
}

export function StudioSection() {
  const { bundle, state } = useWorkbench();
  const output = state.lightingOutputMode;
  const studio = useStudio();
  const [view, setView] = useState<"studio" | "keyboard">("keyboard");
  const show: StudioShow | null =
    view === "studio"
      ? studio.sample && { kind: "frames", frames: studio.sample, frameMs: studio.sampleMs }
      : studio.mode === "program"
        ? studio.programFrames && { kind: "frames", frames: studio.programFrames, frameMs: studio.sampleMs * 2 }
        : studio.lights && { kind: "lights", lights: studio.lights.cells };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-body font-semibold text-ink">{studio.effect?.label ?? "Effect"}</span>
          <div className="flex shrink-0 items-center gap-1">
            <a href={STUDIO_URL} target="_blank" rel="noreferrer" className="px-1.5 text-small text-accent hover:underline">
              Open RGB Studio
            </a>
            <Button variant="ghost" className="px-1.5 py-0 text-small" onClick={studio.reset}>
              Start over
            </Button>
          </div>
        </div>
        <textarea
          value={studio.source}
          onChange={(e) => studio.setSource(e.target.value)}
          spellCheck={false}
          rows={8}
          aria-label="Effect code"
          placeholder="Paste an ambient effect from RGB Studio's code editor"
          className="w-full resize-y rounded-lg border border-line bg-well p-2 font-mono text-small text-ink"
        />
        <p className="text-small text-faint">Preview runs pasted code automatically. Use effects you trust.</p>
        {studio.problem && <ErrorBanner message={studio.problem} />}
      </div>

      {studio.effect && Object.keys(studio.effect.controls).length > 0 && (
        <div className="flex flex-col gap-2">
          {Object.entries(studio.effect.controls).map(([name, control]) => (
            <ControlField
              key={name}
              name={name}
              control={control}
              value={studio.params[name] ?? control.value}
              onChange={(value) => studio.setParam(name, value)}
            />
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <Segmented
          size="sm"
          layout="fit"
          items={[
            { value: "keyboard", label: "On the keyboard" },
            { value: "studio", label: "In Studio" },
          ]}
          value={view}
          onChange={setView}
        />
        <div className="h-44 rounded-xl border border-line-soft bg-well p-2">
          <StudioBoard model={bundle.model} keys={studio.keys} show={show} />
        </div>
      </div>

      {output?.mode === "PoweredOnly" && output.powered_only_scope === "Local" && (
        <p className="text-small leading-relaxed text-mute">
          Each half checks its own USB power. Plug in both halves or choose Always on to light a half on battery.
        </p>
      )}
      {output?.mode === "AlwaysOff" && (
        <p className="text-small leading-relaxed text-mute">Lighting is set to Always off. Turn it on to see the effect.</p>
      )}
      {(state.lightingState?.output_brightness === 0 ||
        (studio.mode === "program" && state.lightingExtension?.state.value === 0)) && (
        <p className="text-small leading-relaxed text-mute">Brightness is zero. Raise it to see the effect.</p>
      )}
      {!studio.canRun && (
        <p className="text-small leading-relaxed text-mute">
          Run on keyboard needs firmware with the Custom effect on both halves. You can still save per-key lights to a layer.
        </p>
      )}
      {studio.effect && <PutOnLayer studio={studio} />}
    </div>
  );
}
