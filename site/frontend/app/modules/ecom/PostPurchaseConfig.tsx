// PostPurchaseConfig — the merchant's paid-ending line (BACKLOG-0180), on the Orders tab beside
// the payments panel: what a buyer reads in the checkout drawer the moment a card is charged.
//
// WHY A FIELD. The line was a constant in module code — John's Rockstar sentence — so every
// merchant's buyer read about "Rockstar science, podcast & live event updates". The module's
// principle (shipping, coupons, tax): Rockstar's rules are the DEFAULT SHAPE, the merchant's to
// change. Blank = the module's neutral default, shown beneath so the merchant can read what
// speaks in their silence (PQ-26: a consequence the control cannot show).
//
// Persistence: the Commerce tab's discipline (FORMS-02) — 900ms debounce once the value differs
// from what was saved, a flush on unmount, a LOUD failure. The line is text, never markup.

import { useCallback, useEffect, useRef, useState } from "react";

import { Stack } from "../../components/primitives/Stack";
import { Textarea } from "../../components/primitives/Textarea";
import { useToast } from "../../components/primitives/Toast";
import {
  DRAFT_KEYS,
  fetchCommerceConfig,
  putCommerceConfig,
  type CommerceConfigRead,
} from "./ecom-api";
import {
  keepDraft,
  sessionIsExpired,
  takeDraft,
} from "../../lib/session-expired";

export function PostPurchaseConfig() {
  const [config, setConfig] = useState<CommerceConfigRead | null | undefined>(
    undefined,
  );
  useEffect(() => {
    let live = true;
    void fetchCommerceConfig().then((c) => {
      if (live) setConfig(c);
    });
    return () => {
      live = false;
    };
  }, []);
  if (config === undefined) return <p className="tlr-admin-hint">Loading…</p>;
  if (config === null) {
    return (
      <p className="tlr-admin-hint" role="alert">
        The post-purchase line could not be loaded. Reload the page to try
        again.
      </p>
    );
  }
  return <PaidLineField initial={config} />;
}

function PaidLineField({ initial }: { initial: CommerceConfigRead }) {
  const toast = useToast();
  const [line, setLine] = useState<string>(initial.paid_line ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const saved = useRef<string>(initial.paid_line ?? "");
  const lastAttempt = useRef<string | null>(null);
  const latest = useRef(line);
  latest.current = line;

  // A draft kept across a login bounce (BACKLOG-0193) — taken once on mount and, being
  // different from `saved`, autosaved as soon as the author is back.
  useEffect(() => {
    const kept = takeDraft<string>(DRAFT_KEYS.paidLine());
    if (kept != null) setLine(kept);
  }, []);

  const save = useCallback(
    async (value: string) => {
      lastAttempt.current = value;
      const result = await putCommerceConfig(value);
      if (result.ok) {
        saved.current = value;
        setMessage(null);
        toast({
          dedupeKey: "paid-line-save",
          tone: "success",
          message: "Saved",
        });
        return;
      }
      if (sessionIsExpired()) {
        // The seam is sending the page to /login; keep the line, show nothing.
        keepDraft(DRAFT_KEYS.paidLine(), value);
        return;
      }
      setMessage(result.message);
      toast({
        dedupeKey: "paid-line-save",
        tone: "error",
        message: result.message,
      });
    },
    [toast],
  );

  useEffect(() => {
    if (line === saved.current || line === lastAttempt.current) return;
    const timer = setTimeout(() => void save(line), 900);
    return () => clearTimeout(timer);
  }, [line, save]);

  useEffect(
    () => () => {
      const value = latest.current;
      if (value !== saved.current && value !== lastAttempt.current)
        void save(value);
    },
    [save],
  );

  return (
    <Stack gap="medium">
      <div className="tlr-section-head">
        <h2>After a paid order</h2>
      </div>
      <Textarea
        id="commerce-paid-line"
        label="What the buyer reads once the card is charged"
        rows={3}
        value={line}
        onChange={setLine}
        placeholder={initial.paid_line_default}
        error={message ?? undefined}
      />
      {/* PQ-26: what the box cannot show — a site with no sending key overrides it (0314). */}
      {!initial.receipt_emailed ? (
        <p className="tlr-admin-hint" role="status">
          Receipts aren&rsquo;t set up, so buyers read instead: &ldquo;
          {initial.paid_line_effective}&rdquo;
        </p>
      ) : line.trim() === "" ? (
        <p className="tlr-admin-hint">
          Left blank, the buyer reads: “{initial.paid_line_default}”
        </p>
      ) : null}
    </Stack>
  );
}
