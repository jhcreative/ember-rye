// BACKLOG-0252 — WHICH LINE, not only which section. BACKLOG-0157 gave every Section entry the
// section's identity ("Section paragraph — <headline>"), so two paragraphs inside ONE section
// still shared one accessible name: a screen-reader user heard the same label twice, and a
// locator could only count (`.nth(1)`), which PQ-10 forbids and an insert above silently breaks.
//
// When a section holds more than one line of a kind, each line's base name carries its ordinal
// within that kind ("Section paragraph 2"); a lone line keeps its plain name, so nothing that
// named a single line changes. Keyed by the editor's entry key (`c{i}` / `c{i}.i{j}`).

type ContentNode = { type: string; items?: unknown[] | null };

const BASE: Record<"p" | "h3" | "li", string> = {
  p: "Section paragraph",
  h3: "Section subheading",
  li: "List item",
};

export function sectionLineNames(content: readonly ContentNode[]): Map<string, string> {
  const lines: { key: string; kind: "p" | "h3" | "li" }[] = [];
  content.forEach((n, i) => {
    if (n.type === "ul" || n.type === "ol") {
      (n.items ?? []).forEach((_, j) => lines.push({ key: `c${i}.i${j}`, kind: "li" }));
    } else if (n.type === "p" || n.type === "h3") {
      lines.push({ key: `c${i}`, kind: n.type });
    }
  });
  const total = { p: 0, h3: 0, li: 0 };
  for (const l of lines) total[l.kind] += 1;
  const seen = { p: 0, h3: 0, li: 0 };
  const names = new Map<string, string>();
  for (const l of lines) {
    seen[l.kind] += 1;
    names.set(l.key, total[l.kind] > 1 ? `${BASE[l.kind]} ${seen[l.kind]}` : BASE[l.kind]);
  }
  return names;
}
