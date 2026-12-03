// ModuleMount (ADR-0029, MOD-01) — renders an installed module's surface for a
// `page_mode === 'module'` page. Looks the module up in the registry by key and
// renders its Component directly (static import → normal SSR + hydration). If the
// key isn't installed (should not happen — the backend 422s a module page naming an
// uninstalled module at create time), it renders an honest "not installed" note.
//
// The mount passes ModuleComponentProps down (BLOG-04 SSR seam): the pillar's
// PUBLISHED children (server-fetched → rendered in the SERVER HTML so an answer
// engine with JS disabled sees them) plus site identity. A client-only module
// (Providers) simply ignores the props.
import { moduleRegistry } from "./index";
import type { ModuleComponentProps } from "./types";

export function ModuleMount({
  moduleKey,
  ...props
}: { moduleKey: string } & ModuleComponentProps) {
  const entry = moduleRegistry[moduleKey];
  if (!entry) {
    return (
      <p className="tlr-module-missing">
        This module (<code>{moduleKey}</code>) is not installed in this site.
      </p>
    );
  }
  const Component = entry.Component;
  return <Component {...props} />;
}
