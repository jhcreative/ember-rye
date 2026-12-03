// BACKLOG-0412 → 0437 AC-6: the caret that jumped while typing fast.
//
// CodeEditor is controlled: every keystroke goes out through onChange and comes back as the
// `value` prop. The old reconcile wrote the prop into Monaco whenever it differed from Monaco's
// text. When the round-trip lags (a parent that batches, a form that restores a draft, a
// 30 ms-a-character typist), the prop that arrives is one Monaco ALREADY passed — "ab" while the
// buffer holds "abc" — so the old rule called setValue("ab"): the typed character vanished and
// the caret went to the start of the document, where the next characters landed.
//
// The guard remembers what the editor emitted since the parent last caught up. A prop equal to
// one of those is an echo, late or current, and is never written back. Anything else is a real
// external change (a draft restore, a reset, a "Clear custom code") and is applied. When the
// prop equals the buffer the two are in step, and the memory is cleared: so a later reset to a
// value the author once typed on the way somewhere else still applies.

/** How many emissions to remember. A lag longer than this many keystrokes is not a lag. */
const WINDOW = 64;

export class EchoGuard {
  private sent: string[] = [];

  /** The editor emitted `value` through onChange. */
  emitted(value: string): void {
    this.sent.push(value);
    if (this.sent.length > WINDOW) this.sent.shift();
  }

  /** Whether the incoming prop should be written into an editor holding `current`. */
  shouldApply(incoming: string, current: string): boolean {
    if (incoming === current) {
      this.sent = [];
      return false;
    }
    if (this.sent.includes(incoming)) return false;
    this.sent = [];
    return true;
  }
}
