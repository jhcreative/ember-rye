/**
 * Bytes as a human reads them.
 *
 * Lives in `app/lib` rather than beside the component that uses it, and that placement is
 * the difference between tested and untested: this package's vitest is node-only with no
 * jsdom and no testing-library, so a `.test.ts` that imports a `.tsx` fails to COLLECT —
 * which looks nothing like a failing test and reports as zero tests run. Pure functions in
 * `app/lib` are how anything in this package gets a unit test at all.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${bytes} bytes`;

  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // One decimal below 10 (2.4 MB reads better than 2 MB), none above — the extra digit
  // stops carrying information once the number is big enough.
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}
