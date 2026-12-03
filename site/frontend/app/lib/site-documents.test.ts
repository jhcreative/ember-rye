// BACKLOG-0155 — the Documents surface's calls: an unreadable list is `null` (never an empty
// library), an upload's refusal speaks the server's message, a refused delete carries its
// referrers verbatim.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSessionExpiredForTest } from "./session-expired";
import { deleteDocument, listDocuments, uploadDocument } from "./site-documents";

const realFetch = globalThis.fetch;

beforeEach(() => {
  resetSessionExpiredForTest();
  vi.stubGlobal("window", {
    location: { pathname: "/workbench/content/documents", search: "", assign: vi.fn() },
    sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllGlobals();
});

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const DOC = {
  id: "d1",
  name: "speaker-kit",
  title: "Speaker kit",
  url: "/api/documents/speaker-kit.pdf",
  size_bytes: 10,
  created_at: "2026-09-24T00:00:00Z",
};

describe("listDocuments", () => {
  it("200 → the rows", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json([DOC], 200));
    expect(await listDocuments()).toEqual([DOC]);
  });

  it("a failure is null, not an empty list", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json({}, 500));
    expect(await listDocuments()).toBeNull();
  });
});

describe("uploadDocument", () => {
  it("sends the file with the name and title the editor typed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(DOC, 201));
    globalThis.fetch = fetchMock;
    const file = new File([new Uint8Array([37, 80, 68, 70, 45])], "kit.pdf", { type: "application/pdf" });
    const r = await uploadDocument(file, " speaker-kit ", "Speaker kit");
    expect(r.ok).toBe(true);
    expect(r.value?.url).toBe("/api/documents/speaker-kit.pdf");
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get("name")).toBe("speaker-kit");
    expect(form.get("title")).toBe("Speaker kit");
    expect(form.get("file")).toBeInstanceOf(File);
  });

  it("an empty name is left out, so the server names it from the file", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(DOC, 201));
    globalThis.fetch = fetchMock;
    await uploadDocument(new File(["%PDF-"], "kit.pdf"), "  ", "");
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.has("name")).toBe(false);
    expect(form.has("title")).toBe(false);
  });

  it("a refusal speaks the server's message", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      json({ error: { code: "UNSUPPORTED_DOCUMENT_TYPE", message: "Documents must be PDF files." } }, 415),
    );
    const r = await uploadDocument(new File(["<html>"], "x.pdf"), "", "");
    expect(r).toEqual({ ok: false, message: "Documents must be PDF files." });
  });
});

describe("deleteDocument", () => {
  it("204 → ok", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    expect((await deleteDocument("d1")).ok).toBe(true);
  });

  it("409 DOCUMENT_IN_USE → the referrers, verbatim", async () => {
    const referrers = [{ label: "Page: Speaking", href: "/workbench/speaking" }];
    globalThis.fetch = vi.fn().mockResolvedValue(
      json({ error: { code: "DOCUMENT_IN_USE", message: "Still linked.", details: { referrers } } }, 409),
    );
    expect(await deleteDocument("d1")).toEqual({ ok: false, message: "Still linked.", referrers });
  });
});
