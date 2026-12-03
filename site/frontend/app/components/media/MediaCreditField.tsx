// BACKLOG-0342 — a library image's caption and credit, written where the image lives, beside its
// alt. They show under a post's cover, and the credit is the cover ImageObject's creditText: a
// CC-BY picture can meet its own licence on the page. Folded under one disclosure so the grid
// stays a grid of pictures (Jony): most images never need either.
import { useId, useState } from "react";

import { Button, TextInput, useToast } from "../primitives";
import { creditDraft, type MediaCredit, updateMediaCredit } from "../../lib/media-credit";

export function MediaCreditField({
  mediaId,
  filename,
  initial,
  onSaved,
}: {
  mediaId: string;
  filename: string;
  initial: MediaCredit;
  /** The library's list holds the loader's copy; this keeps a remounted card current (S1). */
  onSaved?: (saved: MediaCredit) => void;
}) {
  const toast = useToast();
  const id = useId();
  const [saved, setSaved] = useState<MediaCredit>(initial);
  const [draft, setDraft] = useState({
    caption: initial.caption ?? "",
    credit: initial.credit ?? "",
    credit_url: initial.credit_url ?? "",
  });
  const [busy, setBusy] = useState(false);
  // Open by hand, or because there is something to show; never snapped shut by a save (N9).
  const [open, setOpen] = useState(!!(initial.caption || initial.credit));
  const plan = creditDraft(draft, saved);
  const errorFor = (field: keyof MediaCredit) =>
    !plan.send && plan.reason !== "unchanged" && plan.field === field ? plan.message : undefined;

  async function save() {
    if (!plan.send) return;
    setBusy(true);
    const result = await updateMediaCredit(mediaId, plan.body);
    setBusy(false);
    if (result.ok) {
      setSaved(result.saved);
      setDraft({
        caption: result.saved.caption ?? "",
        credit: result.saved.credit ?? "",
        credit_url: result.saved.credit_url ?? "",
      });
      onSaved?.(result.saved);
    }
    toast({ message: result.message, tone: result.ok ? "success" : "error" });
  }

  const set = (field: keyof MediaCredit) => (value: string) =>
    setDraft((d) => ({ ...d, [field]: value }));
  // Short visible labels in the card; the filename rides in each field's accessible description
  // so a screen reader still knows which picture (N9: "Credit link for IMG_2026…" wrapped).
  const about = `tlr-media-credit-about-${id}`;

  return (
    <details
      className="tlr-media-credit"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="tlr-admin-hint">Caption &amp; credit</summary>
      <span id={about} hidden>
        {filename}
      </span>
      <TextInput
        id={`tlr-media-caption-${id}`}
        label="Caption"
        describedBy={about}
        value={draft.caption}
        onChange={set("caption")}
        error={errorFor("caption")}
      />
      <TextInput
        id={`tlr-media-credit-${id}`}
        label="Credit"
        describedBy={about}
        placeholder="Photo: name, licence"
        value={draft.credit}
        onChange={set("credit")}
        error={errorFor("credit")}
      />
      <TextInput
        id={`tlr-media-credit-url-${id}`}
        label="Credit link"
        describedBy={about}
        type="url"
        placeholder="https://"
        value={draft.credit_url}
        onChange={set("credit_url")}
        error={errorFor("credit_url")}
      />
      <Button variant="text" onClick={() => void save()} disabled={!plan.send || busy}>
        Save
      </Button>
    </details>
  );
}
