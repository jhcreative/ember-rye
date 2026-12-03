import { useEffect, useState } from "react";
import { Label } from "./Label";
import { Value } from "./Value";
import styles from "./Date.module.scss";

// Date — a read-only labelled date: <Label> over a read-only <Value> in a column.
// `value` is an ISO date string (the capped input shape). Named `DateField`
// internally so it doesn't shadow the global Date used to format — exported as
// `Date` from the barrel.
//
//   format="date"     → "Jun 8, 2026"
//   format="datetime" → "Jun 8, 2026, 14:02 UTC"
//   format="relative" → "3 days ago" / "in 2 hours" / "just now"
//
// HYDRATION-SAFE RELATIVE TIME: relative depends on `now`, which the server and
// the client don't share. So the server (and the first client render) show the
// ABSOLUTE value — deterministic, no mismatch — and a client-only effect then
// swaps to the relative phrasing and keeps it fresh. Absolute modes never touch
// `now`, so they're stable by construction (fixed locale + UTC).
type DateFormat = "date" | "datetime" | "relative";

interface DateFieldProps {
  label: string;
  value: string; // ISO date string
  format?: DateFormat;
}

// Exported so a TABLE CELL can pin the same locale and time zone this primitive pins
// (BACKLOG-0071). The Alterations ledger hand-rolled its own `toLocaleDateString(undefined, …)`
// with no `timeZone`, which is two different dates: `undefined` locale reorders the parts per
// the reader's machine, and the missing zone shifts a UTC timestamp across a day boundary for
// anyone west of it. That ledger exists to be compared BY EYE against another instance's, so a
// date that renders differently on two laptops defeats the surface's only job.
export function formatAbsoluteDate(iso: string, withTime = false): string {
  return formatAbsolute(iso, withTime);
}

function formatAbsolute(iso: string, withTime: boolean): string {
  const d = new Date(iso);
  // Honest: unparseable input shows raw, not "Invalid Date" (PQ-5).
  if (Number.isNaN(d.getTime())) return iso;
  const base: Intl.DateTimeFormatOptions = {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  };
  if (withTime) {
    return `${d.toLocaleString("en-US", {
      ...base,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })} UTC`;
  }
  return d.toLocaleDateString("en-US", base);
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31536000],
  ["month", 2592000],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const sec = Math.round((then - Date.now()) / 1000); // <0 = past
  if (Math.abs(sec) < 30) return "just now";
  // `numeric: "auto"` gives natural phrasing ("yesterday", "3 days ago").
  const rtf = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
  for (const [unit, secs] of RELATIVE_UNITS) {
    if (Math.abs(sec) >= secs) return rtf.format(Math.round(sec / secs), unit);
  }
  return rtf.format(sec, "second");
}

export function DateField({ label, value, format = "date" }: DateFieldProps) {
  // Absolute is the server + first-client render (deterministic). For relative,
  // the effect below replaces it after hydration.
  const [display, setDisplay] = useState(() =>
    formatAbsolute(value, format === "datetime"),
  );

  useEffect(() => {
    if (format !== "relative") return;
    const tick = () => setDisplay(formatRelative(value));
    tick(); // swap absolute → relative right after hydration
    const id = setInterval(tick, 60_000); // relative phrasing drifts — keep fresh
    return () => clearInterval(id);
  }, [format, value]);

  return (
    <div className={styles.field}>
      <Label>{label}</Label>
      <Value variant="readonly">{display}</Value>
    </div>
  );
}
