import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { components } from "../../lib/api/types.gen";
import {
  FEED_STARTER_HTML,
  renderItem,
  type FeedItemView,
} from "../../lib/feed-template";
import { Button, Pointer } from "../primitives";
import { CodeEditor } from "../code/CodeEditor";
import { codeBoxHeight } from "../code/code-height";
import styles from "./FeedComposer.module.scss";
import { workbenchFetch } from "../../lib/session-expired";

// FEEDS-02b — the per-feed item composer. Lives under a feed row in the Feeds tab.
//
// Flow: enter a URL (in the row above) → expand → we live-fetch the feed via
// POST /api/feeds/inspect (admin; SSRF-guarded backend) and surface THIS feed's actual
// fields as insertable chips + one real sample item. The author composes the single-item
// display in HTML + CSS (Monaco, same editor as the Code tab); a live preview renders the
// sample through the author's template with the EXACT same escaping the public page uses
// (lib/feed-template.renderItem), so the preview can't drift from the rendered feed.
// "Copy to Code" emits the {{#feed.NAME}} loop + CSS for authors who prefer the Code tab
// (FEEDS-02 D-6: both Blocks and Code paths supported).

type FeedInspectResult = components["schemas"]["FeedInspectResult"];

interface FeedComposerProps {
  /** The binding name — used for the {{#feed.NAME}} loop in "Copy to Code". */
  feedName: string;
  /** The feed URL to inspect (owned by the row above). */
  url: string;
  itemHtml: string;
  onItemHtml: (next: string) => void;
  itemCss: string;
  onItemCss: (next: string) => void;
}

// The starting HTML (FEED_STARTER_HTML, in lib so its render is unit-tested) gives an author
// something other than a blank editor; everything in it is editable. Its CSS lives here.

const STARTER_CSS = `.feed-item { display: grid; gap: 0.4rem; }
.feed-item__img { width: 100%; height: 160px; object-fit: cover; border-radius: 4px; }
.feed-item__title { font-weight: 600; text-decoration: none; font-size: 1.05rem; }
.feed-item__date { font-size: 0.8rem; opacity: 0.7; }
.feed-item__summary { font-size: 0.9rem; }`;

function sampleToView(
  s: NonNullable<FeedInspectResult["sample"]>,
): FeedItemView {
  return {
    title: s.title ?? "",
    link: s.link ?? "",
    guid: s.guid ?? "",
    description_html: s.description_html ?? "",
    description_text: s.description_text ?? "",
    pub_date: s.pub_date ?? null,
    image: s.image ?? null,
    video: s.video ?? null,
  };
}

async function inspectFeed(url: string): Promise<FeedInspectResult> {
  const res = await workbenchFetch("/api/feeds/inspect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ url }),
  });
  if (!res.ok) throw new Error(`inspect failed (HTTP ${res.status})`);
  return (await res.json()) as FeedInspectResult;
}

export function FeedComposer({
  feedName,
  url,
  itemHtml,
  onItemHtml,
  itemCss,
  onItemCss,
}: FeedComposerProps) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<FeedInspectResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"html" | "css" | null>(null);
  // Each of the three compose sections collapses independently (like the Code tab columns).
  const [collapsed, setCollapsed] = useState({
    html: false,
    css: false,
    preview: false,
  });
  const toggle = (k: "html" | "css" | "preview") =>
    setCollapsed((c) => ({ ...c, [k]: !c[k] }));
  // BACKLOG-0437: the boxes start short (168px) and grow together with the taller of the two
  // open editors, up to the full-height box they used to be (the SCSS caps it, and says why the
  // preview keeps that full box). The chrome is the box's 1px border, top and bottom (border-box);
  // the section headings sit outside the boxes.
  const [contentH, setContentH] = useState({ html: 0, css: 0 });
  const onHtmlHeight = useCallback((px: number) => setContentH((h) => ({ ...h, html: px })), []);
  const onCssHeight = useCallback((px: number) => setContentH((h) => ({ ...h, css: px })), []);
  const boxHeight = codeBoxHeight(
    [collapsed.html ? 0 : contentH.html, collapsed.css ? 0 : contentH.css],
    2,
    Number.POSITIVE_INFINITY,
  );
  // Re-inspect only when the URL actually changed since the last successful fetch.
  const inspectedUrl = useRef<string | null>(null);

  const runInspect = useCallback(async () => {
    const u = url.trim();
    if (!u) {
      setError("Add the feed URL above first.");
      setResult(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await inspectFeed(u);
      setResult(r);
      inspectedUrl.current = u;
      if (r.status === "error")
        setError("Couldn't read that feed — check the URL.");
    } catch {
      setError("Couldn't reach the feed.");
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [url]);

  // Auto-inspect when shown / when the URL changed — DEBOUNCED so it fires after the URL
  // stops changing for a beat, never on every keystroke (no fetch storm, no status flicker).
  useEffect(() => {
    const u = url.trim();
    if (!u || inspectedUrl.current === u || loading) return;
    const id = window.setTimeout(() => void runInspect(), 600);
    return () => window.clearTimeout(id);
  }, [url, runInspect, loading]);

  const previewDoc = useMemo(() => {
    const body = result?.sample
      ? renderItem(itemHtml || FEED_STARTER_HTML, sampleToView(result.sample))
      : null;
    if (body === null) return null;
    return (
      `<!doctype html><meta charset="utf-8">` +
      `<style>body{margin:12px;font-family:system-ui,sans-serif;color:#111}` +
      `img{max-width:100%;height:auto}${itemCss}</style>${body}`
    );
  }, [result, itemHtml, itemCss]);

  function insertStarter() {
    if (!itemHtml.trim()) onItemHtml(FEED_STARTER_HTML);
    if (!itemCss.trim()) onItemCss(STARTER_CSS);
  }

  async function copy(kind: "html" | "css") {
    const text =
      kind === "html"
        ? `{{#feed.${feedName || "NAME"}}}\n${itemHtml || FEED_STARTER_HTML}\n{{/feed.${feedName || "NAME"}}}\n` +
          `{{^feed.${feedName || "NAME"}}}<p>Nothing to show yet.</p>{{/feed.${feedName || "NAME"}}}`
        : itemCss;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      window.setTimeout(() => setCopied((c) => (c === kind ? null : c)), 1500);
    } catch {
      /* clipboard blocked — no-op; the editors still hold the source */
    }
  }

  return (
    <div className={styles.panel}>
      {/* Discovery row — fields this feed actually provides, as insertable tokens.
              Module feeds never reach this component — Tailor owns their format. */}
      <div className={styles.discovery}>
        {
          <>
            <Button
              variant="text"
              onClick={() => void runInspect()}
              disabled={loading}
            >
              {loading
                ? "Reading feed…"
                : result
                  ? "Re-read feed"
                  : "Read feed fields"}
            </Button>
            {/* Status is OUT OF FLOW (abs-pos) so its updates never reflow the chips/editors
                    below (PQ-12) — re-reading the feed no longer jolts the page. */}
            <span
              className={styles.statusMsg}
              data-tone={error ? "error" : "ok"}
              aria-live="polite"
            >
              {loading
                ? ""
                : error
                  ? error
                  : result
                    ? `${result.item_count ?? 0} item${(result.item_count ?? 0) === 1 ? "" : "s"} found`
                    : ""}
            </span>
          </>
        }
      </div>

      {result?.fields && (
        <ul className={styles.chips} aria-label="Available feed fields">
          {result.fields.map((f) => {
            const token =
              f.kind === "html" ? `{{{${f.name}}}}` : `{{${f.name}}}`;
            return (
              <li key={f.name}>
                <button
                  type="button"
                  className={f.populated ? styles.chip : styles.chipEmpty}
                  title={
                    f.populated
                      ? `${f.label} — e.g. ${f.example}  (click to copy ${token})`
                      : `${f.label} — not provided by this feed`
                  }
                  onClick={() => void navigator.clipboard?.writeText(token)}
                >
                  {token}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {!itemHtml.trim() && (
        <Button variant="text" onClick={insertStarter}>
          Insert starter template
        </Button>
      )}

      {/* Compose: HTML + CSS editors, live preview — each section collapses. */}
      <div className={styles.editors} style={{ ["--tlr-code-grow" as string]: `${boxHeight}px` }}>
        <section className={styles.editorCol}>
          <button
            type="button"
            className={styles.editorHeader}
            aria-expanded={!collapsed.html}
            onClick={() => toggle("html")}
          >
            <Pointer direction={collapsed.html ? "right" : "down"} />
            <span className={styles.editorLabel}>Item HTML</span>
          </button>
          {!collapsed.html && (
            <div className={styles.editorHost}>
              <CodeEditor
                value={itemHtml}
                language="html"
                onChange={onItemHtml}
                ariaLabel={`${feedName || "feed"} item HTML`}
                onContentHeight={onHtmlHeight}
              />
            </div>
          )}
        </section>

        <section className={styles.editorCol}>
          <button
            type="button"
            className={styles.editorHeader}
            aria-expanded={!collapsed.css}
            onClick={() => toggle("css")}
          >
            <Pointer direction={collapsed.css ? "right" : "down"} />
            <span className={styles.editorLabel}>Item CSS</span>
          </button>
          {!collapsed.css && (
            <div className={styles.editorHost}>
              <CodeEditor
                value={itemCss}
                language="scss"
                onChange={onItemCss}
                ariaLabel={`${feedName || "feed"} item CSS`}
                onContentHeight={onCssHeight}
              />
            </div>
          )}
        </section>

        <section className={styles.editorCol}>
          <button
            type="button"
            className={styles.editorHeader}
            aria-expanded={!collapsed.preview}
            onClick={() => toggle("preview")}
          >
            <Pointer direction={collapsed.preview ? "right" : "down"} />
            <span className={styles.editorLabel}>Live preview</span>
          </button>
          {!collapsed.preview &&
            (previewDoc ? (
              <iframe
                className={styles.preview}
                title={`${feedName || "feed"} item preview`}
                srcDoc={previewDoc}
                sandbox=""
              />
            ) : (
              <p className={styles.previewEmpty}>
                Read the feed to preview a real item here.
              </p>
            ))}
        </section>
      </div>

      <div className={styles.actions}>
        <Button variant="text" onClick={() => void copy("html")}>
          {copied === "html" ? "Copied ✓" : "Copy HTML to Code"}
        </Button>
        <Button variant="text" onClick={() => void copy("css")}>
          {copied === "css" ? "Copied ✓" : "Copy CSS"}
        </Button>
      </div>
    </div>
  );
}
