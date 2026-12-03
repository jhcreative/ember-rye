// BACKLOG-0511 — a library image's stable name, written where the image lives, beside its alt and
// its caption and credit. Folded under one disclosure like the credit (Jony): most images never
// need a name, and the grid stays a grid of pictures. The hint says what naming does, because it
// is the one field here that publishes the picture.
import { useId, useState } from "react";

import { Button, TextInput, useToast } from "../primitives";
import {
  aliasDraft,
  MEDIA_ALIAS_MAX,
  namedMediaUrl,
  updateMediaAlias,
} from "../../lib/media-alias";

export function MediaAliasField({
  mediaId,
  filename,
  initial,
  onSaved,
}: {
  mediaId: string;
  filename: string;
  initial: string | null;
  /** The library's list holds the loader's copy; this keeps a remounted card current. */
  onSaved?: (saved: string | null) => void;
}) {
  const toast = useToast();
  const id = useId();
  const [saved, setSaved] = useState<string | null>(initial);
  const [draft, setDraft] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(!!initial);
  const plan = aliasDraft(draft, saved);
  const about = `tlr-media-alias-about-${id}`;
  const hintId = `tlr-media-alias-hint-${id}`;

  async function save() {
    if (!plan.send) return;
    setBusy(true);
    const result = await updateMediaAlias(mediaId, plan.alias);
    setBusy(false);
    if (result.ok) {
      setSaved(result.saved);
      setDraft(result.saved ?? "");
      onSaved?.(result.saved);
    }
    toast({ message: result.message, tone: result.ok ? "success" : "error" });
  }

  return (
    <details
      className="tlr-media-credit"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="tlr-admin-hint">Stable name</summary>
      <span id={about} hidden>
        {filename}
      </span>
      <TextInput
        id={`tlr-media-alias-${id}`}
        label="Name"
        describedBy={`${about} ${hintId}`}
        placeholder="footer-photo"
        maxLength={MEDIA_ALIAS_MAX}
        value={draft}
        onChange={setDraft}
        error={
          !plan.send && plan.reason !== "unchanged" ? plan.message : undefined
        }
      />
      {/* The one thing to know before naming: a name is guessable, a uuid is not (Orly). */}
      <p id={hintId} className="tlr-admin-hint">
        Naming an image publishes it: anyone with the name sees it.
      </p>
      {saved ? (
        // The URL to paste into site CSS, as data: what the saved name resolves.
        <code className="tlr-media-alias-url">{namedMediaUrl(saved)}</code>
      ) : null}
      <Button
        variant="text"
        onClick={() => void save()}
        disabled={!plan.send || busy}
      >
        Save
      </Button>
    </details>
  );
}
