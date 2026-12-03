import { useId, useState } from "react";
import type { ChangeEvent } from "react";

import { Label } from "./Label";
import { FieldError } from "./FieldError";
import {
  type UploadContext,
  recommendedSizeHint,
  isBelowRecommended,
  softRenderNotice,
} from "../../lib/section/upload-guidance";
import styles from "./ImageUpload.module.scss";

// ImageUpload — a labelled file-picker conforming to the form-control convention
// (Label + control + FieldError, token-styled, accessible). The native
// <input type="file"> stays a REAL named form field (so multipart Form submits
// work unchanged) but is visually hidden behind a styled trigger; a thumbnail
// preview + filename appear on select. `onSelect` is an optional hook for
// client-side preview/validation — the backend remains the authority on the file
// (type/size/dimensions), surfaced via `error` like every other control.
//
// BLOCKS-07 — contextual upload guidance. Two additions, both advisory UI (no
// contract change, RTS-2):
//   • `uploadContext` (a `useContext`-style UI prop) selects the recommended
//     MINIMUM source width, contextual to use (image-block ~2160 / section-float
//     ~1200 / general ~1800 — upload-guidance.ts, the single source of truth). The
//     recommendation is shown as VISIBLE DOM text (AC-1/AC-2), and the hint span
//     gets its own id wired into the input's aria-describedby so AT announces it
//     (AC-6) — not a tooltip-only string.
//   • the honesty gate (AC-3, PQ-5): when the chosen source's intrinsic width is
//     BELOW the recommendation, we say so — the image may render soft at full size
//     — and NEVER imply we will enlarge it (the backend is downscale-only; we tell
//     the truth instead of faking the pixels). Advisory, never a block.
interface ImageUploadProps {
  id: string;
  label: string;
  name?: string; // multipart field name (default "file")
  accept?: string;
  required?: boolean;
  /** Explicit hint override. When omitted and `uploadContext` is given, the
   *  contextual recommended-size guidance is used; otherwise the format default. */
  hint?: string;
  /** The upload's use-context (BLOCKS-07) — drives the recommended-minimum-size
   *  guidance. A render-time UI hint, never persisted (RTS-2). */
  uploadContext?: UploadContext;
  error?: string;
  buttonLabel?: string;
  /** Show the recommended-minimum size guidance + honest soft-render notice (BLOCKS-07).
   *  Default OFF (John, 2026-07-04 — "remove helper text for now"); the guidance logic is
   *  preserved behind this flag so it can be re-enabled without rebuilding it. */
  showGuidance?: boolean;
  onSelect?: (file: File | null) => void;
}

const DEFAULT_ACCEPT = "image/png,image/jpeg,image/webp";
const DEFAULT_FORMAT_HINT = "PNG, JPG, or WebP";

export function ImageUpload({
  id,
  label,
  name = "file",
  accept = DEFAULT_ACCEPT,
  required,
  hint,
  uploadContext,
  error,
  buttonLabel = "Choose image",
  showGuidance = false,
  onSelect,
}: ImageUploadProps) {
  const errorId = `${id}-error`;
  const hintId = useId();
  const softId = useId();
  const [preview, setPreview] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  // The intrinsic width of the chosen source, once measured (AC-3). undefined =
  // not yet known; we only ever warn on a KNOWN-small source, never on a missing
  // measurement (honest: no warning we can't justify).
  const [sourceWidth, setSourceWidth] = useState<number | undefined>(undefined);

  // The recommended-minimum guidance string (AC-1/AC-2/AC-5). An explicit `hint`
  // wins; otherwise the contextual recommendation when a context is given; else
  // the plain format hint. Always a VISIBLE node (AC-1 — never tooltip-only).
  const guidance =
    hint ??
    (uploadContext !== undefined
      ? recommendedSizeHint(uploadContext)
      : DEFAULT_FORMAT_HINT);

  const belowMin = isBelowRecommended(sourceWidth, uploadContext);

  // The input is described by whichever advisory text is present: the guidance
  // hint always (AC-6 — today it pointed ONLY at the error id), the honest
  // soft-render notice when applicable, and the error when present. AT announces
  // the guidance on focus, not just the error.
  const describedBy =
    [
      showGuidance ? hintId : null,
      showGuidance && belowMin ? softId : null,
      error ? errorId : null,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0] ?? null;
    setFileName(file?.name ?? null);
    setSourceWidth(undefined); // reset until the new source is measured
    onSelect?.(file);
    if (!file) {
      setPreview(null);
      return;
    }
    // Preview via a FileReader data: URL, NOT URL.createObjectURL → blob:. The instance
    // CSP is `img-src 'self' data: https:` (no blob:), so a blob: preview is BLOCKED and
    // logs a CSP error on every file-select. data: is already allowed, so the preview
    // works without loosening the policy (Orly). A data: string needs no revoke.
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : null;
      setPreview(url);
      // Measure the intrinsic width client-side so the honesty check (AC-3) runs BEFORE
      // upload — the author learns it may render soft while still choosing. The backend
      // stays the authority on type/size/decode-cap; this is advisory.
      if (url) {
        const probe = new Image();
        probe.onload = () => setSourceWidth(probe.naturalWidth);
        probe.src = url;
      }
    };
    reader.readAsDataURL(file);
  }

  return (
    <div className={styles.field}>
      <Label htmlFor={id}>{label}</Label>
      {/* The chosen image sits on TOP in a fixed 16:9 frame (object-fit: contain, so a
          non-16:9 source letterboxes on the grey); the trigger + filename move BELOW it
          (John, 2026-07-04). Before a pick there's no preview — the trigger row is all there is. */}
      <div className={styles.control}>
        {preview ? <img className={styles.preview} src={preview} alt="" /> : null}
        <div className={styles.controlRow}>
          {/* The label IS the visual button; clicking it opens the native picker.
              The input is visually hidden but focusable, so keyboard users tab to it
              and Space/Enter opens the picker (focus ring shows via :focus-within).
              Once an image is chosen the action is a REPLACE, so the label says so. */}
          <label className={styles.trigger}>
            {preview ? "Replace image" : buttonLabel}
            <input
              id={id}
              name={name}
              type="file"
              accept={accept}
              required={required}
              className={styles.input}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
              onChange={handleChange}
            />
          </label>
          {fileName ? <span className={styles.meta}>{fileName}</span> : null}
        </div>
      </div>
      {/* Recommended-minimum guidance + honest soft-render notice (BLOCKS-07, AC-1/AC-3).
          Hidden by default now (John: "remove helper text for now") — behind showGuidance
          so the feature stays intact, not deleted. */}
      {showGuidance ? (
        <>
          <span id={hintId} className={styles.guidance}>
            {guidance}
          </span>
          {belowMin ? (
            <span id={softId} className={styles.soft}>
              {softRenderNotice(uploadContext)}
            </span>
          ) : null}
        </>
      ) : null}
      <FieldError id={errorId} message={error} />
    </div>
  );
}
