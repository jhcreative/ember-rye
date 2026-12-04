// TrustStripConfig (BACKLOG-0195) — the merchant's promises, written ONCE, rendered on every
// product page under the fold: the brand's mark over a caption × N, no links. Per-shop in
// commerce config (Pete + Cesar + Jony on the ticket): "the same on every product" is only
// true by construction when there is one place to write it. Same neighbourhood as the
// paid-ending line — the words that are the merchant's, not the module's.
//
// A Save button, not an autosave: the strip is a list edited as a whole (add, reorder by
// retyping, remove), and a row half-typed must never reach the page — the same shape as the
// tax and shipping tables. Disabled until dirty && valid (FORMS-02). Keeps its draft across
// a login bounce (BACKLOG-0193).

import { useEffect, useState } from "react";

import { WorkbenchSection } from "../../components/WorkbenchSection";
import { Button } from "../../components/primitives/Button";
import { DeleteButton } from "../../components/primitives/DeleteButton";
import { useImagePicker } from "../../components/primitives/ImagePicker";
import { Stack } from "../../components/primitives/Stack";
import { TextInput } from "../../components/primitives/TextInput";
import { useToast } from "../../components/primitives/Toast";
import { keepDraft, sessionIsExpired, takeDraft } from "../../lib/session-expired";
import {
  DRAFT_KEYS,
  fetchCommerceConfig,
  type StorefrontRead,
  putTrustStrip,
  TRUST_STRIP_CAPTION_MAX,
  TRUST_STRIP_MAX_ITEMS,
  type TrustStripItem,
} from "./ecom-api";
import styles from "./EcomTaxConfig.module.scss";

const STRIP_DRAFT_KEY = DRAFT_KEYS.config("/trust-strip");

export function TrustStripConfig() {
  const toast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const [captions, setCaptions] = useState<string[]>([]);
  // The strip's OWN mark (ecom15) — a media id, or null for the site's icon mark. Rockstar's
  // strip wants the star cluster, not the header's mortar-and-pestle (John, 2026-09-22).
  const [savedMark, setSavedMark] = useState<string | null>(null);
  const [mark, setMark] = useState<string | null>(null);
  const [markUrl, setMarkUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A row's error shows only once it has been BLURRED (Cesar's cold read): a freshly added
  // empty row is a value in progress, not a mistake, and must not flash red on arrival.
  const [touched, setTouched] = useState<Set<number>>(new Set());
  // BACKLOG-0197 — the live free-shipping line as the PUBLIC storefront says it, so the
  // merchant writing "FREE SHIPPING OVER $150" sees the exact string the till would quote
  // next to it — one formatter, the server's. Read-only here; it is set on the Shipping form.
  const [freeOver, setFreeOver] = useState<string | null>(null);
  const pickImage = useImagePicker();

  useEffect(() => {
    let live = true;
    void fetch("/api/modules/ecom/storefront", { headers: { accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<StorefrontRead>) : null))
      .then((storefront) => live && setFreeOver(storefront?.free_shipping_over_display ?? null))
      .catch(() => undefined);
    void fetchCommerceConfig().then((config) => {
      if (!live) return;
      if (!config) {
        setFailed(true);
        return;
      }
      const stored = config.trust_strip.map((i) => i.caption);
      setSaved(stored);
      setSavedMark(config.trust_strip_mark_media_id);
      setMark(config.trust_strip_mark_media_id);
      setMarkUrl(
        config.trust_strip_mark_media_id ? `/api/media/${config.trust_strip_mark_media_id}?w=400` : null,
      );
      // A draft kept across a login bounce sits over the server's view, dirty.
      setCaptions(takeDraft<string[]>(STRIP_DRAFT_KEY) ?? stored);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);

  const trimmed = captions.map((c) => c.trim());
  const dirty = JSON.stringify(trimmed) !== JSON.stringify(saved) || mark !== savedMark;
  const errors = captions.map((c) =>
    c.trim() === ""
      ? "A promise needs words."
      : c.trim().length > TRUST_STRIP_CAPTION_MAX
        ? `${TRUST_STRIP_CAPTION_MAX} characters at most.`
        : "",
  );
  const valid = errors.every((e) => e === "") && captions.length <= TRUST_STRIP_MAX_ITEMS;

  function patch(index: number, next: string) {
    setCaptions(captions.map((c, i) => (i === index ? next : c)));
  }

  async function save() {
    setSaving(true);
    try {
      const items: TrustStripItem[] = trimmed.map((caption) => ({ caption }));
      const result = await putTrustStrip(items, mark);
      if (result.ok && result.read) {
        // Re-seed from the SERVER's view (whitespace-normalised captions), never local state.
        const stored = result.read.trust_strip.map((i) => i.caption);
        setSaved(stored);
        setCaptions(stored);
        setSavedMark(result.read.trust_strip_mark_media_id);
        setMark(result.read.trust_strip_mark_media_id);
        toast({ message: "Trust strip saved.", tone: "success" });
      } else if (sessionIsExpired()) {
        keepDraft(STRIP_DRAFT_KEY, captions);
      } else {
        toast({ message: result.message, tone: "error" });
      }
    } finally {
      setSaving(false);
    }
  }

  if (failed) {
    return (
      <p className="tlr-admin-hint" role="alert">
        The trust strip could not be loaded. Reload the page to try again.
      </p>
    );
  }
  if (!loaded) return <p className="tlr-admin-hint">Loading…</p>;

  // +Promise and Save follow the title and pin on scroll (ADR-0105 canon rule 4). A new
  // promise is still APPENDED, not put on top: the strip's order is the order the product page
  // shows, so it is hand-ordered content (rule 5's exemption).
  return (
    <WorkbenchSection
      title="Product pages"
      actions={
        <>
          {captions.length < TRUST_STRIP_MAX_ITEMS ? (
            <Button variant="text" className={styles.addState} onClick={() => setCaptions([...captions, ""])}>
              +Promise
            </Button>
          ) : null}
          <Button onClick={save} disabled={!dirty || !valid || saving}>
            {saving ? "Saving…" : "Save trust strip"}
          </Button>
        </>
      }
    >
      <Stack gap="medium">
        {captions.length === 0 ? (
          // Honest empty (PQ-5): what the page shows when there is no strip — nothing.
          <p className="tlr-admin-hint">No trust strip: product pages show none.</p>
        ) : (
          captions.map((caption, index) => (
            <div key={index} className={styles.row}>
              <span className={styles.captionCell}>
                <TextInput
                  label={`Promise ${index + 1}`}
                  value={caption}
                  onChange={(next) => patch(index, next)}
                  error={touched.has(index) && errors[index] ? errors[index] : undefined}
                  onBlur={() => setTouched((prev) => new Set(prev).add(index))}
                />
              </span>
              <DeleteButton
                label={`Remove promise ${index + 1}`}
                onClick={() => {
                  setCaptions(captions.filter((_, i) => i !== index));
                  setTouched((prev) => new Set([...prev].filter((i) => i !== index).map((i) => (i > index ? i - 1 : i))));
                }}
              />
            </div>
          ))
        )}
        <div className={styles.row}>
          {markUrl ? (
            <img src={markUrl} alt="" width={40} height={40} style={{ width: 40, height: 40, objectFit: "contain" }} />
          ) : null}
          <Button
            variant="text"
            onClick={async () => {
              const r = await pickImage({ metadata: "none", title: "Strip mark" });
              if (!r) return;
              setMark(r.media_id);
              setMarkUrl(r.url);
            }}
          >
            {mark ? "Change mark" : "Choose a mark"}
          </Button>
          {mark ? (
            <Button
              variant="text"
              onClick={() => {
                setMark(null);
                setMarkUrl(null);
              }}
            >
              Use the site mark
            </Button>
          ) : null}
        </div>
        {/* PQ-26: the one consequence the rows cannot show — where these words land. */}
        <p className="tlr-admin-hint">
          Shown under the price on every product page as the brand’s mark over each promise, with no links.
        </p>
        <p className="tlr-admin-hint">
          {freeOver === null
            ? "The checkout has no free-shipping line: a promise about free shipping here is one it cannot keep. Set one on the Shipping form."
            : `The checkout ships free on orders of ${freeOver} or more (the Shipping form). A caption that quotes a number should quote this one.`}
        </p>
      </Stack>
    </WorkbenchSection>
  );
}
