// workbench.site.fine-print.tsx (FOOT-01) — Site → Fine Print: the footer's fine print panel.
// Was a top-level Footer tab (/workbench/site-footer); since 2026-09-18 (John) it is the
// fourth section of the Site tab's secondary row, keeping its OWN loader/action — the body
// carries only `footer_text`, nothing the Site layout's settings form holds. A mirror of
// workbench.content.feeds.tsx's loader/action/debounced-autosave shape, editing ONE site-level
// field with the PATCH contract the router already keeps: the body carries only
// `footer_text`; an all-blank form sends `footer_text: null`, which clears the panel.
//
// Authoring model: a title, up to four columns (one textarea each — a blank line separates
// paragraphs, exactly like a plain text editor), and the full-width lines (one per line).
// The backend caps (120 / 4 / 6 / 6 / 600) are enforced there and echoed here as the
// save error; the form itself only shapes text into the JSON the panel renders.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { data, redirect, useFetcher, type ShouldRevalidateFunctionArgs, type SubmitTarget } from "react-router";
import type { Route } from "./+types/workbench.site.fine-print";
import {
  backendErrorMessage,
  backendHeaders,
  type SiteSettingsRead,
  type SiteSettingsUpdate,
} from "../lib/api.server";
import { Button, Stack, useToast } from "../components/primitives";
import {
  DEFAULT_COLUMN,
  GUTTER_RESERVE,
  MIN_COLUMN,
  bandForWidth,
} from "../components/section/SectionEditor";
import { WidthHandle } from "../components/section/WidthHandle";

import { useForm } from "../components/forms/useForm";
import { finePrintOf } from "../lib/footer-fine-print";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

const MAX_COLUMNS = 4;

type FooterForm = { title: string; columns: string[]; lines: string };
type FooterText = NonNullable<SiteSettingsUpdate["footer_text"]>;

export async function loader({ request, context }: Route.LoaderArgs) {
  let unauthenticated = false;
  try {
    const auth = await fetch(`${context.apiUrl}/api/auth/me`, {
      headers: backendHeaders(request),
      signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
    });
    unauthenticated = auth.status === 401;
  } catch {
    unauthenticated = false;
  }
  if (unauthenticated) throw redirect("/login?next=/workbench/site/fine-print");
  const res = await fetch(`${context.apiUrl}/api/site-settings`, {
    headers: backendHeaders(request),
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect("/login?next=/workbench/site/fine-print");
  if (!res.ok) {
    return { settings: null as SiteSettingsRead | null, loadError: `Couldn’t load the site settings (HTTP ${res.status}).` };
  }
  return { settings: (await res.json()) as SiteSettingsRead, loadError: null as string | null };
}

type ActionResult = { error: string | null };

export async function action({ request, context }: Route.ActionArgs) {
  const payload = (await request.json()) as SiteSettingsUpdate;
  const res = await fetch(`${context.apiUrl}/api/site-settings`, {
    method: "PUT",
    headers: backendHeaders(request, true),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect("/login?next=/workbench/site/fine-print");
  if (!res.ok) {
    return data<ActionResult>({ error: await backendErrorMessage(res, `Save failed (HTTP ${res.status}).`) }, { status: res.status });
  }
  return { error: null } satisfies ActionResult;
}

export function meta() {
  return [{ title: "Workbench · Footer" }];
}

export function shouldRevalidate({ formMethod, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean {
  if (formMethod && formMethod.toUpperCase() === "PUT") return false;
  return defaultShouldRevalidate;
}

/** paragraphs ⇄ textarea text: a blank line separates paragraphs. */
export function paragraphsToText(ps: string[]): string {
  return ps.join("\n\n");
}
export function textToParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter((p) => p.length > 0);
}

function toForm(s: SiteSettingsRead | null): FooterForm {
  const fp = finePrintOf((s as { footer_text?: unknown } | null)?.footer_text);
  return {
    title: fp?.title ?? "",
    columns: fp && fp.columns.length > 0 ? fp.columns.map(paragraphsToText) : [""],
    lines: (fp?.lines ?? []).join("\n"),
  };
}

/** The wire shape — null when the whole form is blank (clears the panel). */
export function toFooterText(v: FooterForm): FooterText | null {
  const title = v.title.trim() || null;
  const columns = v.columns.map(textToParagraphs).filter((c) => c.length > 0);
  const lines = v.lines.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
  if (!title && columns.length === 0 && lines.length === 0) return null;
  return { title, columns, lines } as FooterText;
}

export default function EditorSiteFooterTab({ loaderData }: Route.ComponentProps) {
  const { settings, loadError } = loaderData;
  const fetcher = useFetcher<ActionResult>();
  const form = useForm<FooterForm>({ initial: toForm(settings) });

  // What the last save SENT (BACKLOG-0285): on success it, not the screen, is the clean
  // baseline, so an edit typed while the PUT was in flight stays dirty and is saved next.
  const sentRef = useRef<FooterForm>(form.values);
  function put(values: FooterForm) {
    sentRef.current = values;
    const body: SiteSettingsUpdate = { footer_text: toFooterText(values) };
    // Explicit action: a child of the Site layout, and a fetcher submit with no action would
    // be resolved against the current match rather than this file's own PATCH-shaped action.
    fetcher.submit(body as unknown as SubmitTarget, {
      method: "put",
      encType: "application/json",
      action: "/workbench/site/fine-print",
    });
  }

  useEffect(() => {
    if (!form.dirty) return;
    const t = setTimeout(() => put(form.values), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- put is re-created every render; listing it would restart the 900ms debounce on unrelated renders (a fetcher state change mid-save)
  }, [form.values, form.dirty]);

  const toast = useToast();
  const savedSnapshotRef = useRef<FooterForm>(form.values);
  const undoSaveRef = useRef(false);
  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.error === null) {
      const previous = savedSnapshotRef.current;
      const wasUndo = undoSaveRef.current;
      undoSaveRef.current = false;
      const saved = sentRef.current;
      form.markSaved(saved);
      savedSnapshotRef.current = saved;
      if (wasUndo) return;
      toast({
        dedupeKey: "site-footer-save",
        tone: "success",
        message: "Saved",
        action: {
          label: "Undo",
          onClick: () => {
            undoSaveRef.current = true;
            savedSnapshotRef.current = previous;
            form.reset(previous);
            put(previous);
          },
        },
      });
    } else {
      toast({ dedupeKey: "site-footer-save", tone: "error", message: fetcher.data.error });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per completed save; form, put and toast change identity every render, and form.reset inside would re-trigger it
  }, [fetcher.state, fetcher.data]);

  const columns = form.values.columns;
  const setColumns = (next: string[]) => form.field("columns").onChange(next);

  // THE STAGE (John, 2026-09-18 pm: "make the fine print tab work the same way as the Panel
  // UI, where blocks represent actual screen display in terms of font, weight, max-widths,
  // and a responsive slider on the right for the author to test different widths").
  //
  // The editor renders the PUBLIC fine-print markup — the same classes root.tsx emits
  // (`.tlr-footer-fine-print`, `__title`, `__columns`, `__column`, `__line`) on the footer's
  // own surface — and puts a field where each piece of text goes, styled to INHERIT the
  // display's face, weight, size and colour (`.tlr-fine-print-field`). What the author types
  // is what the page shows, at the size it shows it. The width is the Content tab's own
  // rule: one `WidthHandle` on the right, `--tlr-col-width` on the stage, the stage a
  // CSS container named `footer` so the columns wrap by the public stylesheet's own
  // `@container footer` rule — not a re-implemented breakpoint.
  const [columnWidth, setColumnWidth] = useState(DEFAULT_COLUMN);
  const [maxWidth, setMaxWidth] = useState(DEFAULT_COLUMN);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      const room = el.clientWidth;
      if (room <= 0) return;
      const max = Math.max(MIN_COLUMN, Math.min(DEFAULT_COLUMN, room - 2 * GUTTER_RESERVE));
      setMaxWidth(max);
      setColumnWidth((w) => Math.min(w, max));
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (loadError) {
    return <p role="alert" className="tlr-admin-error">{loadError}</p>;
  }
  const lines = form.values.lines.split("\n");
  const setLines = (next: string[]) => form.field("lines").onChange(next.join("\n"));

  return (
    <div className="tlr-admin">
      <Stack gap="medium">
        {/* No help line (John, 2026-10-02: "get rid of help"): the stage IS the composition. */}
        <div
          ref={stageRef}
          className="tlr-blockstack tlr-fine-print-stage"
          style={{ "--tlr-col-width": `${columnWidth}px` } as CSSProperties}
        >
          <WidthHandle
            width={columnWidth}
            band={bandForWidth(columnWidth)}
            onResize={setColumnWidth}
            max={maxWidth}
          />
          <div className="tlr-fine-print-surface">
            <section
              className="tlr-footer-fine-print"
              aria-label="Fine print, as it renders"
              style={{ "--tlr-fine-print-columns": columns.length || 1 } as CSSProperties}
            >
              <input
                className="tlr-footer-fine-print__title tlr-fine-print-field"
                aria-label="Title"
                placeholder="The Fine Print"
                value={form.values.title}
                onChange={(e) => form.field("title").onChange(e.currentTarget.value)}
              />
              <div className="tlr-footer-fine-print__columns">
                {columns.map((text, i) => (
                  <div className="tlr-footer-fine-print__column" key={i}>
                    <textarea
                      className="tlr-fine-print-field tlr-fine-print-field--column"
                      aria-label={`Column ${i + 1}`}
                      placeholder={`Column ${i + 1}`}
                      rows={Math.max(3, text.split("\n").length)}
                      value={text}
                      onChange={(e) =>
                        setColumns(columns.map((c, j) => (j === i ? e.currentTarget.value : c)))
                      }
                    />
                    {columns.length > 1 ? (
                      <button
                        type="button"
                        className="tlr-fine-print-remove"
                        aria-label={`Remove column ${i + 1}`}
                        onClick={() => setColumns(columns.filter((_, j) => j !== i))}
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              {lines.map((line, i) => (
                // A textarea, not an input (John, 2026-10-02: "make them wrap and grow, behave like
                // they do in browser"): it wraps at the public line's 70ch cap and grows a row per
                // wrap. Still ONE line of the fine print — each is a separate entry joined by "\n" —
                // so Enter adds no break and a pasted break becomes a space.
                <textarea
                  key={i}
                  className="tlr-footer-fine-print__line tlr-fine-print-field tlr-fine-print-field--line"
                  aria-label={`Line ${i + 1}`}
                  placeholder="A full-width line"
                  rows={1}
                  value={line}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.preventDefault();
                  }}
                  onChange={(e) =>
                    setLines(
                      lines.map((l, j) =>
                        j === i ? e.currentTarget.value.replace(/\r?\n/g, " ") : l,
                      ),
                    )
                  }
                />
              ))}
            </section>
          </div>
            {/* The acts that change the SHAPE rather than the words — quiet, centred under the
                box (John, 2026-10-02), so the stage stays the display and not a form. Inside the
                stage, at the box's own width, so "centred" means under the box and not the page. */}
            <div className="tlr-admin-actions tlr-fine-print-actions">
            {columns.length < MAX_COLUMNS ? (
              <Button variant="text" onClick={() => setColumns([...columns, ""])}>
                +Column
              </Button>
            ) : null}
            <Button variant="text" onClick={() => setLines([...lines, ""])}>
              +Line
            </Button>
            {lines.length > 1 || lines[0] !== "" ? (
              <Button
                variant="text"
                onClick={() => setLines(lines.slice(0, -1).length ? lines.slice(0, -1) : [""])}
              >
                Remove last line
              </Button>
            ) : null}
          </div>
        </div>

      </Stack>
    </div>
  );
}
