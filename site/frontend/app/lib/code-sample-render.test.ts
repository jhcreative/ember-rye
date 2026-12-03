import { describe, expect, it } from "vitest";

import { codeSampleName, renderCodeSample } from "./code-sample-render";
import type { components } from "./api/types.gen";

type CodeSampleBlock = components["schemas"]["CodeSampleBlock"];

const sample = (over: Partial<CodeSampleBlock> = {}): CodeSampleBlock => ({
  type: "code_sample",
  code: "const x = 1;",
  language: null,
  caption: null,
  ...over,
});

describe("renderCodeSample (BACKLOG-0417)", () => {
  it("renders a figure, a focusable named <pre> and a <code>, nothing else", () => {
    expect(renderCodeSample(sample())).toBe(
      '<figure class="tlr-code-sample">' +
        '<pre class="tlr-code-sample-pre" tabindex="0" role="region" aria-label="Code sample">' +
        "<code>const x = 1;</code></pre></figure>",
    );
  });

  it("escapes every character that could become markup — a sample that LOOKS like HTML stays text", () => {
    const hostile = `</code></pre><script>alert("x")</script><img src=x onerror='y'> & &amp;`;
    const html = renderCodeSample(sample({ code: hostile, language: "<b>", caption: `"><i>` }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<i>");
    expect(html).toContain(
      "<code>&lt;/code&gt;&lt;/pre&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;" +
        "&lt;img src=x onerror=&#39;y&#39;&gt; &amp; &amp;amp;</code>",
    );
    // Exactly one <pre>, one <code>: the author's `</pre>` closed nothing.
    expect(html.match(/<pre\b/g)).toHaveLength(1);
    expect(html.match(/<\/pre>/g)).toHaveLength(1);
    expect(html.match(/<code>/g)).toHaveLength(1);
    // The attribute cannot be broken out of either.
    expect(html).toContain('aria-label="&quot;&gt;&lt;i&gt;"');
  });

  it("keeps whitespace verbatim, with nothing between <pre> and <code> to eat a first newline", () => {
    const code = "\n\tindented\n\n  trailing  \n";
    const html = renderCodeSample(sample({ code }));
    expect(html).toContain(`aria-label="Code sample"><code>${code}</code></pre>`);
  });

  it("shows the language as a label and names the region by it", () => {
    const html = renderCodeSample(sample({ language: "TypeScript" }));
    expect(html).toContain('<span class="tlr-code-sample-lang">TypeScript</span>');
    expect(html).toContain('aria-label="TypeScript code sample"');
    expect(html).not.toContain("<figcaption");
  });

  it("a caption is the figcaption and the region's name", () => {
    const html = renderCodeSample(sample({ language: "Shell", caption: "Install it" }));
    expect(html).toContain('<figcaption class="tlr-code-sample-caption">Install it</figcaption>');
    expect(html).toContain('aria-label="Install it"');
    expect(html.indexOf("</pre>")).toBeLessThan(html.indexOf("<figcaption"));
  });

  it("is honest-empty when there is no visible code (PQ-5)", () => {
    expect(renderCodeSample(sample({ code: "" }))).toBe("");
    expect(renderCodeSample(sample({ code: " \n\t " }))).toBe("");
  });

  it("names: caption, else language, else the generic name; blank labels are no labels", () => {
    expect(codeSampleName({ caption: " ", language: " " })).toBe("Code sample");
    expect(codeSampleName({ caption: null, language: "Python" })).toBe("Python code sample");
    expect(codeSampleName({ caption: "A loop", language: "Python" })).toBe("A loop");
  });
});
