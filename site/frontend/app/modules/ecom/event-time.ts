// Rendering an event's calendar moment (ECOM-FRESH-M2e). Pure + core-free, so it
// unit-tests standalone — the only way it gets tested at all, since `frontend-react` has
// no jsdom.
//
// THE PROBLEM THIS SOLVES. `starts_at` is a `timestamptz` — an absolute instant. "7pm" is
// a LOCAL reading of that instant, so rendering it requires knowing whose 7pm: the site's
// timezone. Core had no such setting until M2e added `site_settings.site_timezone`
// (ADR-0058 §4); without it a 7pm Pacific class renders as 2am to a UTC-clocked server.
//
// An IANA NAME is required, never a fixed offset, because only a name carries DST: a site
// that stored "-08:00" would be an hour wrong from March to November.

/** How an event's time is presented, or why it cannot be. */
export interface EventTimeDisplay {
  /** The human line: "Saturday 15 August 2026, 7:00 PM". */
  label: string;
  /** True when no site timezone is configured and the label falls back to UTC. The
   *  caller SAYS SO rather than showing a wrong local hour silently (AC-M2e.07). */
  unzoned: boolean;
  /** The machine value for `<time datetime>` and JSON-LD — always the stored instant,
   *  untouched by presentation. */
  machine: string;
}

// An EXPLICIT locale, not the runtime default. This renders on the SERVER, where the
// default locale is the container's rather than the visitor's — so `undefined` would make
// the SSR output depend on the host's environment and differ from what a client render
// would produce. `en-US` also gives the 12-hour clock the product's language assumes ("a
// group class at 7pm tonight"); a 24-hour "19:00" is correct but reads as someone else's
// convention to a US small-business audience.
const DATE_LOCALE = "en-US";

const DATE_PARTS: Intl.DateTimeFormatOptions = {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/**
 * Format an event's start for display in the site's timezone.
 *
 * `siteTimezone` null/empty → the label is rendered in UTC and `unzoned` is true. That
 * combination is the honest failure (PQ-5): the time still shows — an event with no
 * visible date is useless — but the surface is told the zone is unknown so it can say so,
 * instead of presenting a wrong local hour as though it were right.
 *
 * An UNKNOWN zone name is treated the same way rather than thrown: `Intl` rejects it, and
 * a storefront page must not 500 because a setting is mistyped. (The backend validates
 * the name on write, so this is the belt to that braces.)
 */
export function formatEventStart(
  startsAt: string,
  siteTimezone: string | null,
): EventTimeDisplay {
  const instant = new Date(startsAt);
  if (Number.isNaN(instant.getTime())) {
    // An unparseable stored value: say nothing rather than render "Invalid Date".
    return { label: "", unzoned: false, machine: startsAt };
  }

  const zone = siteTimezone?.trim() || null;
  if (zone) {
    try {
      return {
        label: new Intl.DateTimeFormat(DATE_LOCALE, {
          ...DATE_PARTS,
          timeZone: zone,
        }).format(instant),
        unzoned: false,
        machine: instant.toISOString(),
      };
    } catch {
      /* an unknown zone name falls through to the UTC path below */
    }
  }

  return {
    label: new Intl.DateTimeFormat(DATE_LOCALE, {
      ...DATE_PARTS,
      timeZone: "UTC",
    }).format(instant),
    unzoned: true,
    machine: instant.toISOString(),
  };
}

// ── Editing an event's time in the SITE's zone (M2e) ─────────────────────────────────
//
// THE DEFECT THESE FIX, found in a browser on 2026-07-30. A `datetime-local` input has no
// timezone: `new Date("2026-08-15T19:00")` is interpreted in the BROWSER's zone, and
// `d.getHours()` reports the browser's clock. So an editor in New York opened a Pacific
// site's 7:00 PM event and saw "10:00 PM" — while the public page correctly said 7:00 PM.
// The field's own hint said "the site's local clock", which made it a lie rather than
// merely an approximation, and an author who typed 7:00 would have published 4:00.
//
// Both directions therefore convert through the SITE's zone explicitly. The offset is
// derived from `Intl` at the relevant instant, so DST is handled by the zone database
// rather than by an assumption.

/** The zone's UTC offset in milliseconds at a given instant (DST-correct by construction:
 *  it asks Intl what the wall clock reads there AT that instant). */
function zoneOffsetMs(instant: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .formatToParts(instant)
    .reduce<Record<string, string>>((acc, p) => {
      acc[p.type] = p.value;
      return acc;
    }, {});
  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return asIfUtc - instant.getTime();
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

// The exact shape a `datetime-local` input produces: YYYY-MM-DDTHH:mm (seconds optional).
//
// CHECKED BEFORE PARSING, and that is load-bearing rather than defensive. JS date parsing
// is LENIENT: `Date.parse("not-a-date:00Z")` returns a real instant (2000-01-01T08:00Z on
// the machine this was found on) instead of NaN. Without this guard a garbage value would
// convert to a plausible-looking date and be STORED — the worst outcome, because nothing
// downstream can tell it from a date the author meant. Found by a test asserting that
// nonsense returns null, 2026-07-30.
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/**
 * A stored instant → the `datetime-local` value, read in the SITE's zone.
 *
 * With no zone configured this falls back to the browser's clock, which is the only thing
 * left to use — and the field's hint says so, rather than claiming a site clock it cannot
 * honour.
 */
export function instantToZonedInput(iso: string, zone: string | null): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (!zone) {
    return (
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
      `T${pad(d.getHours())}:${pad(d.getMinutes())}`
    );
  }
  const shifted = new Date(d.getTime() + zoneOffsetMs(d, zone));
  return (
    `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}` +
    `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
  );
}

/**
 * A `datetime-local` value, meaning wall-clock time in the SITE's zone → an absolute ISO
 * instant. Null when unparseable.
 *
 * The offset is applied TWICE. The first pass guesses using the offset at the naive
 * instant; the second corrects it using the offset at the guessed instant. Without the
 * second pass, a time within an hour of a DST transition converts an hour wrong — which
 * is exactly the class of bug that would surface twice a year and look like data entry.
 */
export function zonedInputToInstant(
  local: string,
  zone: string | null,
): string | null {
  const value = local.trim();
  if (!LOCAL_DATETIME.test(value)) return null;
  if (!zone) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  const naive = Date.parse(`${withSeconds}Z`);
  if (Number.isNaN(naive)) return null;
  let guess = naive;
  for (let i = 0; i < 2; i += 1) {
    guess = naive - zoneOffsetMs(new Date(guess), zone);
  }
  return new Date(guess).toISOString();
}
