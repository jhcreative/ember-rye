import { redirect } from "react-router";

// /workbench — lands on Content → Pages (ADR-0105). Every "back to the Workbench" link, the
// post-login `next`, and the header's Workbench link keep meaning "the page list".
export function loader() {
  throw redirect("/workbench/content");
}

export default function WorkbenchIndex() {
  return null;
}
