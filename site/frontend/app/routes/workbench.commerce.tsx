// /workbench/commerce — RETIRED as a tab (John, 2026-09-09): every commerce configuration
// surface lives on the shop pillar's own tabs now (/workbench/shop → Sellables · Coupons ·
// Shipping & Tax · Orders · Page; the ecom module's `editorTabs`). This route stays only so a
// bookmark lands somewhere honest — the page list — rather than 404ing. The one-level-deeper
// `/workbench/commerce/:moduleKey/:view` routes are kept as aliases for emailed deep links.
import { redirect } from "react-router";

export function loader() {
  throw redirect("/workbench");
}

export default function CommerceRetired() {
  return null;
}
