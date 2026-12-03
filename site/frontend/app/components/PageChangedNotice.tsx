import { Button } from "./primitives";
import { KEPT_CHANGE_LINE, PAGE_CHANGED_LINE } from "../lib/page-changed";

// BACKLOG-0456 — the editor's one line when the page moved under it (AC-2), and, after the
// reload, the offer of the change it kept. The refusal outranks the offer; nothing shows at
// rest. Reload is a real document reload, so the newer version comes from the server, not
// from memory. Sits in the save-failure float (top-right, never reflowing the editor).
export function PageChangedNotice({
  changed,
  kept,
  onRestore,
  onDiscard,
}: {
  changed: boolean;
  kept: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  if (changed) {
    return (
      <p role="alert" className="tlr-admin-error tlr-admin-error-float">
        {PAGE_CHANGED_LINE}{" "}
        <Button variant="text" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </p>
    );
  }
  if (!kept) return null;
  return (
    <p role="status" className="tlr-admin-error tlr-admin-error-float">
      {KEPT_CHANGE_LINE}{" "}
      <Button variant="text" onClick={onRestore}>
        Restore my change
      </Button>{" "}
      <Button variant="text" onClick={onDiscard}>
        Discard it
      </Button>
    </p>
  );
}
