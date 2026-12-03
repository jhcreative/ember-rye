import { createContext } from "react";

import type { FeaturedPage } from "../../lib/featured-page";

// BACKLOG-0447 AC-5 — the site's PUBLISHED pages, for a film's "Featured in" picker (VideoFields).
// The Content tab reads them from the public page list and provides them here, so a picker deep in
// the block stack is offered real pages only (never a typed URL) and can say, in red, when a stored
// address no longer resolves to one. Empty outside a provider: the picker offers None and flags any
// stored page, which is the honest answer when the list could not be read.
export const FeaturedPagesContext = createContext<readonly FeaturedPage[]>([]);
