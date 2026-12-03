// The line beside a Signup block's "Email me when someone signs up" box (BACKLOG-0431). Pure, so
// it is testable in this package's node-only vitest; SignupNotifyAddress.tsx only renders it.

/** What the editor reads beside the box: the address the notice will go to, or that none is set.
 *  "None set" is said out loud rather than left blank, because a ticked box with nowhere to send
 *  is the quiet failure the owner most needs to see (PQ-5). */
export function notifyAddressLine(
  notifyEmail: string | null | undefined,
): string {
  const to = (notifyEmail ?? "").trim();
  return to ? `Notices go to ${to}` : "No notification address set";
}
