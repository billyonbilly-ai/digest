"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
/** The browser's time zone; null while rendering on the server. */
export function useDetectedTimeZone(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => null,
  );
}

let zonesCache: string[] | null = null;
const browserZones = () =>
  (zonesCache ??= typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"]);
const noZones: string[] = [];

export function SchedulePicker({
  time,
  timeZone,
  onTime,
  onTimeZone,
}: {
  time: string;
  timeZone: string;
  onTime: (t: string) => void;
  onTimeZone: (z: string) => void;
}) {
  const detected = useDetectedTimeZone();
  // The full list only exists in the browser; the server renders the saved zone.
  const all = useSyncExternalStore(subscribe, browserZones, () => noZones);
  const zones = all.includes(timeZone) ? all : [timeZone, ...all];

  return (
    <div className="space-y-6">
      <div>
        <label htmlFor="digest-time" className="text-sm font-medium">
          Digest time
        </label>
        <input
          id="digest-time"
          type="time"
          value={time}
          step={300}
          required
          onChange={(e) => onTime(e.target.value)}
          className="mt-2 block min-h-11 w-40 rounded-md border border-muted bg-surface px-3 font-serif text-xl text-ink"
        />
      </div>
      <div>
        <label htmlFor="time-zone" className="text-sm font-medium">
          Time zone
        </label>
        <select
          id="time-zone"
          value={timeZone}
          onChange={(e) => onTimeZone(e.target.value)}
          aria-describedby="tz-hint"
          className="mt-2 block min-h-11 w-full rounded-md border border-muted bg-surface px-3 text-base text-ink"
        >
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <p id="tz-hint" className="mt-2 text-sm text-muted">
          {detected ? `Detected from this device: ${detected.replace(/_/g, " ")}.` : " "}
        </p>
      </div>
    </div>
  );
}
