// The script entry for a BROCHURE document — the one `vite.public-enhance.config.ts` builds
// and `root.tsx` emits when `documentHydrates()` is false (ADR-0093, PERF-04). Its whole job
// is to call the bootstrap; everything it does is in `public-enhance.ts`, which the hydrated
// path imports from the React Router build instead. Two entries, one implementation.
import { bootPublic } from "./public-enhance";

bootPublic();
