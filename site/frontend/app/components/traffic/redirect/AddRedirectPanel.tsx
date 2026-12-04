import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useFetcher } from "react-router";

import { Button } from "../../primitives/Button";
import { FieldError } from "../../primitives/FieldError";
import { Select } from "../../primitives/Select";
import { SidePanel } from "../../primitives/SidePanel";
import { TextInput } from "../../primitives/TextInput";
import r from "./redirect.module.scss";
import type { PublishedPage } from "../../../lib/traffic/ledger-types";
import { redirectSkipWords, validateSitePath } from "../../../lib/traffic/redirect";

// "Add a redirect" (BACKLOG-0265 S4; Jony §4.3, D-35, D-36; John approved the minimal panel,
// a full redirect-map editor is its own ticket).
//
// ONE RULE, ONE CLICK, NOTHING AUTOMATIC (Orly M-5). FROM is the 404 row's path, read-only.
// TO is chosen from the published pages, or typed; whichever was touched last wins. The panel
// runs the site-path rules before sending (lib/traffic/redirect.ts mirrors the backend's), the
// route action sends `PUT /api/redirects` with exactly one rule, and the backend validates and
// audits again. A skip keeps the panel open with the reason in words; nothing closes on a skip.

export type RedirectActionResult =
  | { ok: true; from: string; to: string }
  | { ok: false; from: string; to: string; skip?: string; message?: string };

export function AddRedirectPanel({
  from,
  pages,
  onClose,
  onAdded,
}: {
  from: string | null;
  pages: readonly PublishedPage[];
  onClose: () => void;
  onAdded: (from: string, to: string) => void;
}) {
  return (
    <SidePanel open={from !== null} onClose={onClose} title="Add a redirect" titleTransform="none">
      {from !== null ? (
        <RedirectForm key={from} from={from} pages={pages} onAdded={onAdded} onCancel={onClose} />
      ) : null}
    </SidePanel>
  );
}

function RedirectForm({
  from,
  pages,
  onAdded,
  onCancel,
}: {
  from: string;
  pages: readonly PublishedPage[];
  onAdded: (from: string, to: string) => void;
  onCancel: () => void;
}) {
  const fetcher = useFetcher<RedirectActionResult>();
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState("");
  const [last, setLast] = useState<"select" | "text">("select");
  const [error, setError] = useState("");
  const handled = useRef<unknown>(null);
  const errorId = useId();
  const busy = fetcher.state !== "idle";

  useEffect(() => {
    const d = fetcher.data;
    if (fetcher.state !== "idle" || !d || handled.current === d) return;
    handled.current = d;
    if (d.ok) onAdded(d.from, d.to);
    else
      setError(
        d.skip ? redirectSkipWords(d.skip, d.from, d.to) : (d.message ?? "The redirect wasn't added."),
      );
  }, [fetcher.state, fetcher.data, onAdded]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const to = last === "text" ? typed : picked;
    const checked = validateSitePath(to);
    if (!checked.ok) return setError(checked.reason);
    if (checked.path === from) return setError(redirectSkipWords("self-redirect", from, from));
    setError("");
    void fetcher.submit({ intent: "add-redirect", from, to: checked.path }, { method: "post" });
  };

  return (
    <form className={r.form} onSubmit={submit} noValidate>
      <div>
        <span className={r.label}>From</span>
        <p className={r.from}>{from}</p>
      </div>
      <Select
        label="To"
        mode="autocomplete"
        placeholder="Choose a page"
        value={picked}
        onChange={(v) => {
          setPicked(v);
          setLast("select");
        }}
        options={pages
          .filter((p) => p.path !== from)
          .map((p) => ({ value: p.path, label: `${p.title} (${p.path})` }))}
      />
      <TextInput
        label="or type a path"
        value={typed}
        placeholder="/shop"
        onChange={(v) => {
          setTyped(v);
          setLast("text");
        }}
        describedBy={error ? errorId : undefined}
      />
      <FieldError id={errorId} message={error || undefined} />
      <p className={r.help}>
        Visitors and search engines asking for {from} will be sent to the page you choose, permanently.
      </p>
      <div className={`${r.actions} tlr-admin-actions`}>
        <Button type="submit" disabled={busy}>
          Add redirect
        </Button>
        <button type="button" className={r.cancel} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
