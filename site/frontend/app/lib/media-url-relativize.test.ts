// BACKLOG-0215 — the save boundary makes a pasted same-instance / dev-host media URL relative.
import { describe, expect, it } from "vitest";
import { relativizeMediaUrls } from "./media-url";

const INCIDENT = "http://localhost:8627/api/media/speaker-heather.jpg?w=900";
const RELATIVE = "/api/media/speaker-heather.jpg?w=900";

describe("relativizeMediaUrls (BACKLOG-0215)", () => {
  it("rewrites the incident URL inside a Code block's html", () => {
    const body = {
      blocks: [{ type: "code", html: `<img src="${INCIDENT}" alt="Heather">` }],
    };
    const out = relativizeMediaUrls(body, []);
    expect(out.blocks[0].html).toBe(`<img src="${RELATIVE}" alt="Heather">`);
  });

  it.each([
    "http://localhost",
    "https://localhost:8443",
    "http://127.0.0.1:8629",
    "http://0.0.0.0:8693",
    "http://[::1]:8628",
  ])("treats %s as a dev host", (origin) => {
    expect(relativizeMediaUrls(`${origin}/api/media/x.jpg`, [])).toBe(
      "/api/media/x.jpg",
    );
  });

  it("rewrites this instance's own host, either scheme, case-insensitively", () => {
    const html = `<img src="https://RockstarBlends.com/api/media/a.jpg"><img src="http://rockstarblends.com/api/media/b.jpg">`;
    expect(relativizeMediaUrls(html, ["rockstarblends.com"])).toBe(
      `<img src="/api/media/a.jpg"><img src="/api/media/b.jpg">`,
    );
  });

  it("covers CSS url() and code-mode buffers", () => {
    const body = {
      html: "",
      scss: `.x{background:url(${INCIDENT})}`,
      js: `const s = "${INCIDENT}";`,
    };
    const out = relativizeMediaUrls(body, []);
    expect(out.scss).toBe(`.x{background:url(${RELATIVE})}`);
    expect(out.js).toBe(`const s = "${RELATIVE}";`);
  });

  it.each([
    "https://other-site.com/api/media/x.jpg",
    "http://localhost:8627/blog/hemp",
    "https://localhost.example.com/api/media/x.jpg",
    "/api/media/x.jpg",
  ])("leaves %s alone", (url) => {
    expect(
      relativizeMediaUrls(`<a href="${url}">x</a>`, ["rockstarblends.com"]),
    ).toBe(`<a href="${url}">x</a>`);
  });

  it("does not mutate its input and passes non-strings through", () => {
    const body = { blocks: [{ html: INCIDENT, n: 3, ok: true, none: null }] };
    const out = relativizeMediaUrls(body, []);
    expect(body.blocks[0].html).toBe(INCIDENT);
    expect(out.blocks[0]).toEqual({
      html: RELATIVE,
      n: 3,
      ok: true,
      none: null,
    });
  });
});
