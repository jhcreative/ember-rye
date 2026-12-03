// BACKLOG-0251 — a library image's description, editable where the image lives. Upload was the
// only place alt could be written, so an image that arrived without one stayed unlabelled for
// good. The saved value is also what a post's cover, a hero and the page's og:image use when
// the picture has no placement alt of its own (BACKLOG-0227).
import { useId, useState } from "react";

import { Button, TextInput, useToast } from "../primitives";
import { altDraft, MEDIA_ALT_MAX, updateMediaAlt } from "../../lib/media-alt";

export function MediaAltField({
  mediaId,
  filename,
  alt,
  onSaved,
}: {
  mediaId: string;
  filename: string;
  alt: string | null;
  /** The library's list holds the loader's copy; this keeps its search in step with an edit. */
  onSaved?: (alt: string | null) => void;
}) {
  const toast = useToast();
  const [saved, setSaved] = useState<string | null>(alt);
  const [draft, setDraft] = useState<string>(alt ?? "");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const plan = altDraft(draft, saved);
  const error =
    !plan.send && plan.reason === "too-long"
      ? `At most ${MEDIA_ALT_MAX} characters.`
      : undefined;

  async function save() {
    if (!plan.send) return;
    setBusy(true);
    const result = await updateMediaAlt(mediaId, plan.alt);
    setBusy(false);
    if (result.ok) {
      setSaved(result.alt);
      setDraft(result.alt ?? "");
      onSaved?.(result.alt);
    }
    toast({ message: result.message, tone: result.ok ? "success" : "error" });
  }

  return (
    <div className="tlr-media-alt">
      <TextInput
        id={`tlr-media-alt-${id}`}
        label={`Alt text for ${filename}`}
        hideLabel
        placeholder="Describe this image…"
        value={draft}
        onChange={setDraft}
        error={error}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          }
        }}
      />
      <Button variant="text" onClick={() => void save()} disabled={!plan.send || busy}>
        Save
      </Button>
    </div>
  );
}
