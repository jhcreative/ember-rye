// Which URL changes re-run an Audience tab's loader (ADR-0105; the rule the one-page Traffic
// tab had, BACKLOG-0265 S3/S4). The class filter (`?class=`) and the crawl matrix's AI view
// (`?ai=`) only narrow what is already loaded, so they skip it; "Add redirect" sets its row's
// badge in place, so a write doesn't re-run ingest and the reads. A revalidate on the same URL
// (Try again, Keep counting) or any other change — the period, the tab — runs it as usual.

import type { ShouldRevalidateFunctionArgs } from "react-router";

export function audienceShouldRevalidate({
  currentUrl,
  nextUrl,
  formData,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
  if (formData?.get("intent") === "add-redirect") return false;
  if (currentUrl.pathname !== nextUrl.pathname || currentUrl.href === nextUrl.href)
    return defaultShouldRevalidate;
  const strip = (u: URL) => {
    const sp = new URLSearchParams(u.search);
    sp.delete("class");
    sp.delete("ai");
    sp.sort();
    return sp.toString();
  };
  return strip(currentUrl) === strip(nextUrl) ? false : defaultShouldRevalidate;
}
