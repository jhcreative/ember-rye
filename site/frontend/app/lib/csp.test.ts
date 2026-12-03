// Unit tests for buildCsp(nonce) — the React variant's canonical CSP builder. Pure
// function, so every branch is cheap to pin. The runtime authority is server.js's JS
// mirror; these tests hold the directive set the mirror must match.
//
// BLOCKS-12 / AC-6 (Orly BP-6): the video facade adds exactly one external frame origin —
// https://www.youtube-nocookie.com — and NOTHING else. These tests are the executable
// evidence that the delta is that single origin and that a cookie-setting youtube.com embed
// would be blocked.

import { describe, it, expect } from "vitest";
import { buildCsp, parseModuleOrigins } from "./csp";

const VALID_NONCE = "aGVsbG8td29ybGQtbm9uY2U="; // base64 'hello-world-nonce'

// A module's ADR-0049 CSP contribution, in the shape a real instance carries. Synthetic
// origins: this file tests the MERGE, and pinning a specific module's origins here made
// the mechanism test hostage to that module's existence (it outlived ecom's removal by
// exactly one commit). A real module's declared values are asserted where they are
// declared — the scaffold's module-install test.
const MODULE_ORIGINS = "https://pay.example.com https://checkout.example.com";

describe("buildCsp", () => {
  it("emits the eleven-directive policy with the supplied nonce in script-src", () => {
    const header = buildCsp(VALID_NONCE);
    expect(header).toBe(
      [
        `default-src 'self'`,
        `script-src 'self' 'nonce-${VALID_NONCE}'`,
        `style-src 'self' 'unsafe-inline'`,
        `img-src 'self' data: https:`,
        // media-src mirrors img-src's third-party https posture for feed video (D-14).
        `media-src 'self' https:`,
        `font-src 'self'`,
        `connect-src 'self'`,
        `frame-src 'self' https://www.youtube-nocookie.com`,
        `base-uri 'self'`,
        `form-action 'self'`,
        `frame-ancestors 'none'`,
      ].join("; "),
    );
  });

  it("a BASE install advertises no contributed origin at all (ADR-0049)", () => {
    // The point of the module seam: a brochure site must not announce an origin it
    // cannot use. Asserted as the EXACT base directives rather than "does not contain
    // <some vendor>" — a named-vendor check silently becomes vacuous the moment that
    // module leaves, and stops guarding against the next hardcode.
    const header = buildCsp(VALID_NONCE);
    const directive = (name: string) =>
      header.split("; ").find((d) => d.startsWith(`${name} `));
    expect(directive("frame-src")).toBe("frame-src 'self' https://www.youtube-nocookie.com");
    expect(directive("form-action")).toBe("form-action 'self'");
    expect(directive("connect-src")).toBe("connect-src 'self'");
  });

  it("frame-src allows 'self' + youtube-nocookie ONLY on a base install (AC-6, Orly BP-6)", () => {
    const frameSrc = buildCsp(VALID_NONCE)
      .split("; ")
      .find((d) => d.startsWith("frame-src "));
    // 'self' keeps the editor's same-origin srcdoc feed-preview iframes working; the one
    // external origin is youtube-nocookie (Orly's review — dropping 'self' regressed those).
    expect(frameSrc).toBe("frame-src 'self' https://www.youtube-nocookie.com");
    // A cookie-setting youtube.com embed is NOT allowed by this policy.
    expect(frameSrc).not.toContain("https://www.youtube.com");
    expect(frameSrc).not.toContain("youtube.com ");
  });

  it("a contributing module's origins land in those two directives only", () => {
    const header = buildCsp(VALID_NONCE, {
      frameSrc: MODULE_ORIGINS,
      formAction: MODULE_ORIGINS,
    });
    const directive = (name: string) =>
      header.split("; ").find((d) => d.startsWith(`${name} `));

    expect(directive("frame-src")).toBe(
      `frame-src 'self' https://www.youtube-nocookie.com ${MODULE_ORIGINS}`,
    );
    expect(directive("form-action")).toBe(`form-action 'self' ${MODULE_ORIGINS}`);
    // The contribution is scoped: it must not leak into script-src or connect-src.
    expect(directive("script-src")).not.toContain("example.com");
    expect(directive("connect-src")).toBe("connect-src 'self'");
  });

  it("contributes to ONE directive when only one is declared", () => {
    const header = buildCsp(VALID_NONCE, { frameSrc: MODULE_ORIGINS });
    expect(header).toContain(`frame-src 'self' https://www.youtube-nocookie.com ${MODULE_ORIGINS}`);
    expect(header).toContain(`form-action 'self';`);
  });

  // ── ADR-0060 §5.4 — the narrowed script surface ────────────────────────────────────
  //
  // A base install must be unchanged by this feature existing. Only an instance that
  // installed a module mounting a processor in-page gets a wider script-src.

  it("a base install's script-src and connect-src are untouched by the narrowing", () => {
    const directive = (name: string) =>
      buildCsp(VALID_NONCE)
        .split("; ")
        .find((d) => d.startsWith(`${name} `));
    expect(directive("script-src")).toBe(`script-src 'self' 'nonce-${VALID_NONCE}'`);
    expect(directive("connect-src")).toBe("connect-src 'self'");
  });

  it("a payment module's origins extend script-src and connect-src (AC-M5.06)", () => {
    const header = buildCsp(VALID_NONCE, {
      scriptSrc: "https://js.example.com",
      connectSrc: MODULE_ORIGINS,
    });
    const directive = (name: string) =>
      header.split("; ").find((d) => d.startsWith(`${name} `));

    expect(directive("script-src")).toBe(
      `script-src 'self' 'nonce-${VALID_NONCE}' https://js.example.com`,
    );
    expect(directive("connect-src")).toBe(`connect-src 'self' ${MODULE_ORIGINS}`);
    // Scoped the same way the other two are: a script contribution is not a frame one.
    expect(directive("frame-src")).toBe("frame-src 'self' https://www.youtube-nocookie.com");
    expect(directive("form-action")).toBe("form-action 'self'");
  });

  // THE ONE THAT MATTERS. The nonce is what stops an injected inline <script>; allowing a
  // processor's HOST must not cost us that. With no 'strict-dynamic' in this policy the two
  // are additive — but a future edit that dropped the nonce while adding origins would look
  // harmless and would silently re-open T-T1, so it is asserted rather than assumed.
  it("the nonce SURVIVES a module contribution to script-src (T-T1)", () => {
    const scriptSrc = buildCsp(VALID_NONCE, { scriptSrc: "https://js.example.com" })
      .split("; ")
      .find((d) => d.startsWith("script-src "));
    expect(scriptSrc).toContain(`'nonce-${VALID_NONCE}'`);
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'strict-dynamic'");
  });

  it("a malformed script-src contribution widens nothing (T-T1)", () => {
    // The runtime guard drops rather than throws — a live site must not fail to boot over
    // a config typo — so the directive must come back exactly as a base install's.
    for (const bad of ["*", "https:", "https://*.example.com", "'unsafe-inline'"]) {
      const scriptSrc = buildCsp(VALID_NONCE, { scriptSrc: bad })
        .split("; ")
        .find((d) => d.startsWith("script-src "));
      expect(scriptSrc).toBe(`script-src 'self' 'nonce-${VALID_NONCE}'`);
    }
  });
});

// ── GA-03 / ADR-0087 — the runtime-conditional Google-origin widening ──────────────────────
//
// AC-GA-03.01: an instance with no GA configured must be byte-identical to before this
// parameter existed. AC-GA-03.02: a configured instance widens script-src and connect-src
// ONLY, with exactly the named origins.

describe("buildCsp — GA (ADR-0087)", () => {
  it("AC-GA-03.01: null/undefined/omitted ga_measurement_id is byte-identical to before", () => {
    const base = buildCsp(VALID_NONCE);
    expect(buildCsp(VALID_NONCE, {}, null)).toBe(base);
    expect(buildCsp(VALID_NONCE, {}, undefined)).toBe(base);
    expect(buildCsp(VALID_NONCE, {})).toBe(base);
  });

  it("an empty-string measurement id widens nothing (treated the same as null)", () => {
    expect(buildCsp(VALID_NONCE, {}, "")).toBe(buildCsp(VALID_NONCE));
  });

  it("AC-GA-03.02: a configured id widens script-src and connect-src only", () => {
    const header = buildCsp(VALID_NONCE, {}, "G-ABC1234DEF");
    const directive = (name: string) =>
      header.split("; ").find((d) => d.startsWith(`${name} `));

    expect(directive("script-src")).toBe(
      `script-src 'self' 'nonce-${VALID_NONCE}' https://www.googletagmanager.com`,
    );
    expect(directive("connect-src")).toBe(
      "connect-src 'self' https://www.googletagmanager.com " +
        "https://www.google-analytics.com https://*.google-analytics.com",
    );
    // Nothing else changes — same directives, same order, same values, as the base install.
    const baseDirectives = buildCsp(VALID_NONCE).split("; ");
    const gaDirectives = header.split("; ");
    expect(gaDirectives).toHaveLength(baseDirectives.length);
    const unaffected = [
      "default-src",
      "style-src",
      "img-src",
      "media-src",
      "font-src",
      "frame-src",
      "base-uri",
      "form-action",
      "frame-ancestors",
    ];
    for (const name of unaffected) {
      expect(directive(name)).toBe(
        baseDirectives.find((d) => d.startsWith(`${name} `)),
      );
    }
  });

  it("the nonce SURVIVES the GA widening (T-T1)", () => {
    const scriptSrc = buildCsp(VALID_NONCE, {}, "G-ABC1234DEF")
      .split("; ")
      .find((d) => d.startsWith("script-src "));
    expect(scriptSrc).toContain(`'nonce-${VALID_NONCE}'`);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'strict-dynamic'");
  });

  it("GA origins compose alongside a module's own script-src/connect-src contribution", () => {
    const header = buildCsp(
      VALID_NONCE,
      { scriptSrc: "https://js.example.com", connectSrc: MODULE_ORIGINS },
      "G-ABC1234DEF",
    );
    const directive = (name: string) =>
      header.split("; ").find((d) => d.startsWith(`${name} `));
    expect(directive("script-src")).toBe(
      `script-src 'self' 'nonce-${VALID_NONCE}' https://js.example.com ` +
        "https://www.googletagmanager.com",
    );
    expect(directive("connect-src")).toBe(
      `connect-src 'self' ${MODULE_ORIGINS} https://www.googletagmanager.com ` +
        "https://www.google-analytics.com https://*.google-analytics.com",
    );
  });
});

describe("parseModuleOrigins — the header cannot be widened by a bad env value", () => {
  it("accepts concrete https origins, with or without a port", () => {
    expect(parseModuleOrigins("https://a.example.com https://b.example.com:8443")).toEqual([
      "https://a.example.com",
      "https://b.example.com:8443",
    ]);
  });

  it("treats absent/empty as no contribution", () => {
    expect(parseModuleOrigins(undefined)).toEqual([]);
    expect(parseModuleOrigins(null)).toEqual([]);
    expect(parseModuleOrigins("")).toEqual([]);
    expect(parseModuleOrigins("   ")).toEqual([]);
  });

  it("drops a value carrying a directive separator — the injection that matters (T-T1)", () => {
    // Were this to pass through, everything after `;` would be parsed as a NEW
    // directive and script-src's nonce protection would be gone.
    expect(
      parseModuleOrigins("https://evil.example.com;script-src 'unsafe-inline'"),
    ).toEqual([]);
  });

  it("drops wildcards and bare schemes that would widen the directive to the web", () => {
    expect(parseModuleOrigins("*")).toEqual([]);
    expect(parseModuleOrigins("https:")).toEqual([]);
    expect(parseModuleOrigins("https://*.example.com")).toEqual([]);
    expect(parseModuleOrigins("'unsafe-inline'")).toEqual([]);
  });

  it("drops non-https and path-bearing forms", () => {
    expect(parseModuleOrigins("http://example.com")).toEqual([]);
    expect(parseModuleOrigins("//example.com")).toEqual([]);
    expect(parseModuleOrigins("https://example.com/path")).toEqual([]);
    expect(parseModuleOrigins("data:")).toEqual([]);
  });

  it("keeps the good tokens when a list is partly malformed, and de-dupes", () => {
    expect(
      parseModuleOrigins("https://ok.example.com * https://ok.example.com http://no.example.com"),
    ).toEqual(["https://ok.example.com"]);
  });

  it("does NOT include unsafe-inline in script-src", () => {
    const scriptSrc = buildCsp(VALID_NONCE)
      .split("; ")
      .find((d) => d.startsWith("script-src "));
    expect(scriptSrc).toBeDefined();
    expect(scriptSrc).not.toContain(`'unsafe-inline'`);
    expect(scriptSrc).toContain(`'nonce-${VALID_NONCE}'`);
  });

  it("rejects an empty nonce — caller bug surfaces here, not in the browser", () => {
    expect(() => buildCsp("")).toThrow(/invalid nonce/);
  });

  it("rejects a non-string nonce", () => {
    // @ts-expect-error deliberate wrong type (undefined) to assert the runtime guard
    expect(() => buildCsp(undefined)).toThrow(/invalid nonce/);
    // @ts-expect-error deliberate wrong type (a number) to assert the runtime guard
    expect(() => buildCsp(123)).toThrow(/invalid nonce/);
  });

  it("rejects a nonce with invalid characters", () => {
    expect(() => buildCsp("has space")).toThrow(/invalid nonce/);
    expect(() => buildCsp(`has'quote`)).toThrow(/invalid nonce/);
    expect(() => buildCsp(`<script>`)).toThrow(/invalid nonce/);
  });
});
