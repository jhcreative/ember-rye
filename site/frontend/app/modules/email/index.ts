// Email module frontend entry (ECOM-FRESH-M1b). The scaffold injects a static import of
// `emailModule` into the core app/modules/index.ts registry.
//
// Note what is NOT here: no editor console, no public surface worth rendering. Email declares no
// `mount.page_key` — it is an integration, not content — so it contributes these: the
// `email-signup` CAPABILITY (which tells core's block panel it is safe to offer the Signup block),
// a `SiteConfig` section for the settings it owns, and the Signup block's per-block list picker
// (BACKLOG-0429) and owner-notice address line (BACKLOG-0431).
import { lazy } from "react";

import type { ModuleEntry } from "../types";

// BACKLOG-0132 — the ADMIN surfaces below are LAZY on purpose. This entry is imported by
// core's module registry, which every route imports (ADR-0029) and which is a `manualChunks`
// branch, so anything reachable statically from here lands in the chunk EVERY PUBLIC PAGE
// downloads. Measured on a three-module instance before this change: 91 KB of module code and
// 48 KB of workbench-only primitives on a brochure page. `lazy()` returns a value assignable
// to `ComponentType`, so the module contract is unchanged; core renders these behind
// `AdminSurface`'s Suspense boundary. The PUBLIC fields stay static — the registry must still
// resolve a module synchronously during SSR.
// The whole of this module's frontend is admin: `Component` renders nothing publicly, so
// before this change a brochure page carried the entire email config UI for no reason.
const EmailSiteConfig = lazy(() =>
  import("./EmailSiteConfig").then((m) => ({ default: m.EmailSiteConfig })),
);

// BACKLOG-0429 — one Signup block's own destination, picked by name. Lazy for the same reason.
const SignupListPicker = lazy(() =>
  import("./SignupListPicker").then((m) => ({ default: m.SignupListPicker })),
);

// BACKLOG-0431 — where a Signup block's owner notice goes. Lazy for the same reason.
const SignupNotifyAddress = lazy(() =>
  import("./SignupNotifyAddress").then((m) => ({
    default: m.SignupNotifyAddress,
  })),
);

export const emailModule: ModuleEntry = {
  // No public mount: a module page for email would be a page a visitor could reach that renders
  // configuration, which is exactly wrong.
  Component: () => null,
  // Core asks the registry "can anything accept a signup?" without naming this module (ADR-0047).
  capabilities: ["email-signup"],
  SiteConfig: EmailSiteConfig,
  SignupListPicker,
  SignupNotifyAddress,
  siteConfigLabel: "Email",
  title: "Email sync",
  summary:
    "Sends people who sign up on your site to your own email provider, and keeps a record of " +
    "what they agreed to.",
};
