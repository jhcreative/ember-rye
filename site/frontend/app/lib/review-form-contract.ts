// The review form's contract (ECOM-REV-01), shared by the server renderer (`feed-reviews.ts`)
// and the client enhancer (`review-form-enhance.ts`). Its own tiny module so the lazily
// loaded enhancer chunk carries these four constants and not the whole server renderer
// (`feed-reviews` pulls section-render, the slider shell and the JSON-LD serializer).

/** Where the form posts. Same-origin: Caddy routes `/api/` to the backend on every instance,
 *  which is what lets the JS-off `<form method="post">` work with no enhancer at all. */
export const REVIEW_FORM_ACTION = "/api/feeds/reviews";
/** The text bounds the backend enforces (`schemas.feeds.REVIEW_SUBMISSION_TEXT_*`), repeated
 *  here as the form's `minlength`/`maxlength` so the browser refuses what the server would. */
export const REVIEW_TEXT_MIN = 10;
export const REVIEW_TEXT_MAX = 600;
export const REVIEW_NAME_MAX = 80;
/** The one thing the visitor is told after submitting, on both paths (the enhancer swaps the
 *  form for it; the JS-off 303 returns to the page with `?review=sent` and the renderer puts
 *  it where the form was). Nothing about "pending" leaks — it says what is true: a human
 *  reads it next. */
export const REVIEW_SENT_MESSAGE = "Thanks — your review is waiting to be read.";
