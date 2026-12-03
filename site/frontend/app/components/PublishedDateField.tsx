// BACKLOG-0454 — a post's Published date, beside its Address on the Content tab.
//
// Editors and above set it (backdating an old episode, a re-run, an import); an author sees it
// read-only, with no control the server would refuse (BLOG-06 AC-06.04: an author owns a post but
// does not choose its date). Day precision; the save stores the day at 12:00 UTC and sends it only
// when it changed (lib/published-date.ts). Shown only for an item whose module dates its items
// (`itemEditor.dated`), so a product never carries one.
import { Button, Label, TextInput, Value } from "./primitives";
import { formatAbsoluteDate } from "./primitives/Date";
import { mayEditEditorFields, useViewerRole } from "../lib/viewer-role";
import { localToday, publishedOnError } from "../lib/published-date";

interface Props {
  /** The form's `published_on`: `YYYY-MM-DD`, or "" for no date yet. */
  value: string;
  onChange: (next: string) => void;
  status: "draft" | "published";
}

export function PublishedDateField({ value, onChange, status }: Props) {
  const role = useViewerRole();
  if (!mayEditEditorFields(role)) {
    return (
      <div className="tlr-admin-field-stack">
        <Label>Published</Label>
        <Value variant="readonly">
          {value ? formatAbsoluteDate(`${value}T12:00:00Z`) : "Not published yet"}
        </Value>
      </div>
    );
  }
  return (
    <div className="tlr-admin-field-stack">
      <TextInput
        id="page-published-on"
        label="Published"
        type="date"
        value={value}
        // AC-6: a live post's date can be changed, never emptied (the input's own clear does
        // nothing then); a draft's can.
        onChange={(next) => (next === "" && status === "published" ? undefined : onChange(next))}
        error={publishedOnError(value, localToday(), new Date())}
      />
      {/* AC-6: a draft's date can be cleared (it then takes the publish moment); a live post's
          cannot, because the server would fall back to its create date without saying so. */}
      {status === "draft" && value ? (
        <Button variant="text" onClick={() => onChange("")}>
          Clear
        </Button>
      ) : null}
    </div>
  );
}
