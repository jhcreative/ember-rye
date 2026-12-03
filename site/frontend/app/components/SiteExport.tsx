import { useState } from "react";

import { isSiteBusy } from "../lib/busy-refusal";
import { formatBytes } from "../lib/format-bytes";
import { Button, Stack, TextInput } from "./primitives";
import "./site-export.scss";

/**
 * PORT-04 — download this site's complete export, sealed under a passphrase.
 *
 * Two secrets, doing two different jobs, and the copy has to make that plain or people
 * will type the same thing twice:
 *
 *   - the account password RE-AUTHENTICATES. A live session is not authority to carry the
 *     whole site out, because the archive contains every user's password hash.
 *   - the passphrase SEALS the file. It is never sent anywhere but this request and never
 *     stored, so nobody — including us — can open the download without it.
 *
 * THE PASSPHRASE IS CONFIRMED, and that is not ceremony. A mistyped passphrase produces a
 * file that is permanently unopenable: there is no reset, no recovery, and the mistake is
 * invisible until the day someone needs the backup. Confirming costs one field.
 */

const MIN_PASSPHRASE = 12;

/**
 * The sentence for a refused export. 401 here means the PASSWORD was wrong, not the session:
 * saying "signed out" would send someone to log in again and fail again. A 429 is the export
 * limiter (its window in `Retry-After`, 300 s) unless `Retry-After` is a few seconds, which is
 * the bcrypt pool saying the site is busy re-checking passwords (Cesar's R2, 2026-12-01).
 */
export function exportFailureMessage(response: Pick<Response, "status" | "headers">): string {
  if (response.status === 401) return "That password is not correct. The export was not created.";
  if (response.status === 429) {
    return isSiteBusy(response)
      ? "The site is busy. Try again in a few seconds. The export was not created."
      : "Too many export attempts. Try again in a few minutes.";
  }
  if (response.status === 403) return "Your role does not permit exporting this site.";
  return `The export failed (${response.status}).`;
}

type Status =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "done"; filename: string; bytes: number; mediaMissing: number }
  | { kind: "error"; message: string };

export function SiteExport() {
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const passphraseTooShort = passphrase.length > 0 && passphrase.length < MIN_PASSPHRASE;
  const mismatch = confirm.length > 0 && confirm !== passphrase;
  const ready =
    password.length > 0 && passphrase.length >= MIN_PASSPHRASE && confirm === passphrase;

  // FORMS-02: a submit never offers to send an invalid form. Disabled until every field
  // is present AND coherent — not disabled-until-touched, which lets an empty form look
  // submittable.
  const disabled = !ready || status.kind === "working";

  async function download() {
    setStatus({ kind: "working" });
    try {
      const response = await fetch("/api/portability/export", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, passphrase }),
      });

      if (!response.ok) {
        setStatus({ kind: "error", message: exportFailureMessage(response) });
        return;
      }

      const mediaMissing = Number(response.headers.get("X-Tailor-Media-Missing") ?? "0");
      const disposition = response.headers.get("Content-Disposition") ?? "";
      const filename =
        /filename="([^"]+)"/.exec(disposition)?.[1] ?? "tailor-export.tar.gz.tailor";

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(url);

      // The secrets do not stay in the DOM once they have done their job.
      setPassword("");
      setPassphrase("");
      setConfirm("");
      setTouched({});
      setStatus({ kind: "done", filename, bytes: blob.size, mediaMissing });
    } catch {
      setStatus({
        kind: "error",
        message: "The export could not be downloaded. Check your connection and try again.",
      });
    }
  }

  // TWO COLUMNS on a wide band — the fields a person fills, and the guidance explaining what
  // they are agreeing to — wrapping to one when the band is narrow (John, 2026-08-08: "fit
  // above fold on widescreen, not long scrolling single column until mobile"). The guidance is
  // moved, not cut: it warns about a file nobody can recover if the passphrase is wrong.
  // BACKLOG-0294 cut it to one line; the password field's label says the rest.
  return (
    <Stack gap="medium">
      <div className="tlr-section-head">
        <h2>Export</h2>
      </div>

      <p className="tlr-admin-hint">
        Downloads the whole site in a form a rebuild can load.
      </p>

      <div className="tlr-export-split">
      <div className="tlr-export-col">
      {/* "wide" (24px), not "medium" (16px): FieldError sits at input-bottom + ~18px
          (2px margin + a ~16px line at $tlr-font-size-label/1.3), so "medium" left the
          error text overlapping the next field's label by ~2px — the crowding John
          flagged. "wide" leaves ~6px of real clearance. */}
      <Stack gap="wide">
      <TextInput
        label="Your password"
        id="export-password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        onBlur={() => setTouched((t) => ({ ...t, password: true }))}
        error={touched.password && !password ? "Enter your password to continue." : undefined}
        required
      />
      <TextInput
        label="Passphrase for the file"
        id="export-passphrase"
        type="password"
        autoComplete="new-password"
        value={passphrase}
        onChange={setPassphrase}
        onBlur={() => setTouched((t) => ({ ...t, passphrase: true }))}
        error={
          passphraseTooShort
            ? `Use at least ${MIN_PASSPHRASE} characters.`
            : touched.passphrase && !passphrase
              ? "Choose a passphrase for the downloaded file."
              : undefined
        }
        required
      />

      <TextInput
        label="Repeat the passphrase"
        id="export-passphrase-confirm"
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={setConfirm}
        onBlur={() => setTouched((t) => ({ ...t, confirm: true }))}
        error={mismatch ? "The two passphrases do not match." : undefined}
        required
      />

      <div>
        <Button onClick={download} disabled={disabled}>
          {status.kind === "working" ? "Preparing the download…" : "Download export"}
        </Button>
      </div>
      </Stack>
      </div>

      {/* The guidance column: the passphrase warning, beside the fields rather than
          interleaved through them. */}
      <div className="tlr-export-col tlr-export-guidance">
        <p className="tlr-admin-hint">
          <strong>The passphrase</strong> encrypts the file. Lose it, lose the file.
        </p>
      </div>
      </div>

      {/* Honest status (PQ-5, AC-9): a real sentence about a real state. No progress bar —
          the browser draws the real one from Content-Length, and a second, invented one
          would be decoration that can only lie. */}
      {status.kind === "working" && (
        <p className="tlr-admin-hint" role="status">
          Collecting pages and images. Large sites take a moment; the download starts on its
          own.
        </p>
      )}

      {status.kind === "done" && (
        <p className="tlr-admin-hint" role="status">
          Saved <strong>{status.filename}</strong> ({formatBytes(status.bytes)}).
          {status.mediaMissing > 0 && (
            <>
              {" "}
              <strong>
                {status.mediaMissing} image{status.mediaMissing === 1 ? "" : "s"} could not
                be read
              </strong>{" "}
              and {status.mediaMissing === 1 ? "is" : "are"} missing from the file. That is a
              problem with the stored images, not with the export &mdash; worth looking into
              before you rely on this copy.
            </>
          )}
        </p>
      )}

      {status.kind === "error" && (
        <p className="tlr-admin-hint" role="alert">
          {status.message}
        </p>
      )}
    </Stack>
  );
}
