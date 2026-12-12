"use client";

// The region and time zone picker on /account (app-business-core issue 522), and the quiet
// one-time save of the browser's own time zone. Both call app/account/locale-actions.ts.

import { useActionState, useEffect } from "react";
import { LOCALE_LABELS, localeConfig } from "@/config/locale";
import { rememberBrowserTimeZoneAction, saveRegionAction, type RegionState } from "./locale-actions";

const INPUT =
  "min-h-11 w-full rounded border border-border bg-background px-3 py-2 text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

export function RegionForm(props: {
  locale: string;
  timeZone: string;
  timeZones: string[];
}) {
  const [state, action, pending] = useActionState<RegionState, FormData>(saveRegionAction, null);
  return (
    <form action={action} className="mt-4 flex flex-col gap-4">
      <div>
        <label htmlFor="region-locale" className="block text-sm font-medium text-text-primary">
          Region
        </label>
        <p id="region-locale-help" className="text-sm text-text-secondary">
          How dates, numbers and money are written for you.
        </p>
        <select id="region-locale" name="locale" defaultValue={props.locale} aria-describedby="region-locale-help" className={INPUT}>
          {localeConfig.locales.map((value) => (
            <option key={value} value={value}>
              {LOCALE_LABELS[value] ?? value}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="region-time-zone" className="block text-sm font-medium text-text-primary">
          Time zone
        </label>
        <p id="region-time-zone-help" className="text-sm text-text-secondary">
          Times are shown, and reminders sent, on this clock.
        </p>
        <select
          id="region-time-zone"
          name="timeZone"
          defaultValue={props.timeZone}
          aria-describedby="region-time-zone-help"
          className={INPUT}
        >
          {props.timeZones.map((z) => (
            <option key={z} value={z}>
              {z.replace(/_/g, " ")}
            </option>
          ))}
        </select>
      </div>
      {state?.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
      {state?.saved ? (
        <p role="status" className="text-sm text-text-secondary">
          Saved.
        </p>
      ) : null}
      <div>
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save region and time zone"}
        </button>
      </div>
    </form>
  );
}

/**
 * Rendered only while the account has no time zone stored: tells the server, once, the zone
 * this browser is set to. Shows nothing.
 */
export function BrowserTimeZone() {
  useEffect(() => {
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return;
    }
    if (zone) void rememberBrowserTimeZoneAction(zone).catch(() => undefined);
  }, []);
  return null;
}
