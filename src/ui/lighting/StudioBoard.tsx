// The board lit by an RGB Studio effect, moving: either the effect as Studio
// draws it, or the lights a layer would store from it as the keyboard plays
// them. Keys without an LED stay plain caps.

import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardModel } from "../../model/keyboard";
import type { LightingEffect, LightingRgb8 } from "../../model/lighting-types";
import { cssRgb } from "../../model/lighting/color";
import { lightAt, type StudioFrame, type StudioKey } from "../../model/lighting/studio";
import { boardViewBox, rectAttrs } from "../canvas/geometry";

export type StudioShow =
  | { kind: "frames"; frames: StudioFrame[]; frameMs: number }
  | { kind: "lights"; lights: ReadonlyArray<{ led: number; effect: LightingEffect }> };

function useClock(running: boolean): number {
  const [now, setNow] = useState(0);
  const start = useRef<number | null>(null);
  useEffect(() => {
    if (!running) return;
    let frame = requestAnimationFrame(function tick(at) {
      start.current ??= at;
      setNow(at - start.current);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [running]);
  return now;
}

export function StudioBoard({ model, keys, show }: { model: KeyboardModel; keys: readonly StudioKey[]; show: StudioShow | null }) {
  const now = useClock(show !== null);
  const vb = boardViewBox(model);
  const lightByLed = useMemo(
    () => new Map(show?.kind === "lights" ? show.lights.map((cell) => [cell.led, cell.effect]) : []),
    [show],
  );
  const indexByLed = useMemo(() => new Map(keys.map((key, index) => [key.led, index])), [keys]);

  const colorOf = (led: number | undefined): LightingRgb8 | null => {
    if (led === undefined || !show) return null;
    if (show.kind === "lights") return lightAt(lightByLed.get(led) ?? null, now);
    const frame = show.frames[Math.floor(now / show.frameMs) % show.frames.length];
    const index = indexByLed.get(led);
    return frame && index !== undefined ? frame[index] : null;
  };

  return (
    <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className="block h-full w-full" aria-hidden>
      {model.keys.map((key) => {
        const { rect, rect2, r } = key.shape;
        const color = colorOf(key.ledId);
        return (
          <g key={`${key.row},${key.col}`} transform={`rotate(${r} ${rect.x} ${rect.y})`}>
            {[rect, ...(rect2 ? [rect2] : [])].map((part, i) => (
              <rect
                key={i}
                {...rectAttrs(part, 0.09)}
                rx={0.14}
                fill={color ? cssRgb(color) : "var(--color-cap-low)"}
                stroke="var(--color-line-strong)"
                strokeWidth={0.05}
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
}
