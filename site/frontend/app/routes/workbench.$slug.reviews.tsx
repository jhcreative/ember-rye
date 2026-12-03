import { useOutletContext } from "react-router";
import { ReviewsTable } from "../components/reviews/ReviewsTable";
import type { EditorOutletContext } from "./workbench.$slug";

// Reviews tab (route: /workbench/:slug/reviews) — ECOM-REV-02. The page's review dataset on
// the Table primitive, read in full in the SidePanel; approve / reject / delete. The layout
// appends this tab only for a page a module calls a review target (`isReviewTarget`), the
// same predicate that puts "Add your review" on the public page. A hand-typed URL for any
// other page renders the empty dataset honestly — there is nothing to hide, and nothing
// there.
//
// No loader of its own: the page is the layout's, and the list is fetched by the component
// on mount and after every act (the same idiom as the Feeds tab's pending queue).
export function meta() {
  return [{ title: "Workbench · Reviews" }];
}

export default function EditorReviewsTab() {
  const { page } = useOutletContext<EditorOutletContext>();
  return <ReviewsTable pageId={page.id} pageTitle={page.title} />;
}
