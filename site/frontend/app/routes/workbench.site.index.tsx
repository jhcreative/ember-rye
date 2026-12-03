import { redirect } from "react-router";

// /workbench/site — lands on Brand (ADR-0105). Audience, which used to be this index, is its own
// top-level tab now (Audience → Settings); Brand keeps the address it already had.
export function loader() {
  throw redirect("/workbench/site/brand");
}

export default function SiteIndex() {
  return null;
}
