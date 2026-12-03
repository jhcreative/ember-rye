import { Fragment, type ReactNode } from "react";
import type { ShouldRevalidateFunctionArgs } from "react-router";

import type { Route } from "./+types/workbench.audience.settings";
import type { SiteSettingsRead } from "../lib/api.server";
import { Stack, TextInput } from "../components/primitives";
import { SocialAddButton, SocialLinksEditor } from "../components/SocialLinksEditor";
import { moduleRegistry } from "../modules";
import { moduleConfigsForColumn, renderModuleConfigs } from "../lib/render-module-configs";
import { useAnalyticsSummary } from "../lib/useAnalyticsSummary";
import { analyticsSummaryLine } from "../lib/analytics-summary-line";
import { useSiteSettingsForm } from "../lib/site-settings-form";
import { loadSiteSettings, putSiteSettings } from "../lib/site-settings.server";

// Audience → Settings (ADR-0105, John 2026-09-29: "use 'Audience' at top level … include the
// current site/audience content"). Until then this was Site → Audience (2026-09-18), the Site
// row's index; it moved whole, with the Audience section it always described. Email (or any module declaring `siteConfigColumn: "left"`), Social and
// Analytics — the three ways a site reaches or measures the people who visit it. They were the
// third seamed column of the old Site form (moved back from the Commerce tab, John,
// 2026-09-02: none of the three is ecommerce identity). The ONE site-settings form and its
// autosave (lib/site-settings-form.ts, shared with Site) save through this route's own action.
//
// No <form> in any module's SiteConfig (checked: nesting a <form> inside this one would be
// invalid HTML) — safe as a child of THIS <form>, so Enter-to-save reaches those fields
// exactly like it does Analytics and Social.
export function meta() {
  return [{ title: "Workbench · Audience · Settings" }];
}

const HERE = "/workbench/audience/settings";

export async function loader({ request, context }: Route.LoaderArgs) {
  return loadSiteSettings(request, context.apiUrl, HERE);
}

export async function action({ request, context }: Route.ActionArgs) {
  return putSiteSettings(request, context.apiUrl, HERE);
}

// The debounced PUT re-baselines the form itself; a loader revalidation would race it and
// leave the status on "Unsaved changes" after a saved edit (the Site layout's own rule).
export function shouldRevalidate({ formMethod, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (formMethod && formMethod.toUpperCase() === "PUT") return false;
  return defaultShouldRevalidate;
}

export default function AudienceSettings({ loaderData }: Route.ComponentProps) {
  const { settings, loadError } = loaderData;
  if (loadError) {
    return (
      <p role="alert" className="tlr-admin-error">
        {loadError}
      </p>
    );
  }
  return <AudienceSettingsForm settings={settings} />;
}

function AudienceSettingsForm({ settings }: { settings: SiteSettingsRead | null }) {
  const { form, onSubmit } = useSiteSettingsForm(settings, HERE);
  const leftConfigs = moduleConfigsForColumn(moduleRegistry, "left");
  // GA-06 — its own read-only fetch, wired to nothing this form owns (see the note beside
  // its rendering below).
  const analyticsSummary = useAnalyticsSummary();

  // Email · Social · Analytics (John, 2026-09-30: "on audience/settings, put social second and
  // analytics third" — it read Email · Analytics · Social). Same columns, same seams.
  //
  // THREE IN A ROW on a wide screen, seamed — the saddle-stitch motif the Site form always
  // used between its columns (John, 2026-09-18 pm: "spread the three items in a row, use
  // vertical seam motif"); below the desktop breakpoint `.tlr-config-grid` stacks them and
  // turns each seam horizontal by its own rule. A module column exists only when a module
  // declares a left SiteConfig (Email); without one the row is Social | Analytics.
  const columns: ReactNode[] = [];
  if (leftConfigs.length > 0) {
    columns.push(<Stack gap="medium" key="modules">{renderModuleConfigs(leftConfigs)}</Stack>);
  }
  columns.push(
    <Stack gap="medium" key="social">
      {/* +Social follows the title in the column's pinned head (ADR-0105 canon rule 4). */}
      <div className="tlr-section-head">
        <h2>Social</h2>
        <SocialAddButton form={form} />
      </div>
      <SocialLinksEditor form={form} />
    </Stack>,
    <Stack gap="medium" key="analytics">
      <div className="tlr-section-head">
        <h2>Analytics</h2>
      </div>
      <Stack gap="narrow">
        <TextInput
          label="Google Analytics measurement ID"
          placeholder="G-XXXXXXXXXX"
          autoComplete="off"
          {...form.field("ga_measurement_id")}
        />
        <p className="tlr-admin-hint">
          Sends traffic to Google Analytics after cookie consent.
        </p>
        {/* GA-06 — the cookieless, consent-free visitor count. A separate read-only
            fetch, not a field of this form: it never enters form.values, never
            marks the form dirty, and never rides the autosave PUT (GA-01's own note
            above, binding here too). */}
        <p className="tlr-admin-hint">{analyticsSummaryLine(analyticsSummary)}</p>
      </Stack>
    </Stack>,
  );

  return (
    <form onSubmit={onSubmit}>
      {/* Two or three columns — the only shapes the grid paints (workbench.scss); each a
          literal class so GUARD-01 can see it (a template fragment is unverifiable). */}
      <div
        className={
          columns.length === 3
            ? "tlr-config-grid tlr-config-grid--audience tlr-config-grid--3"
            : "tlr-config-grid tlr-config-grid--audience tlr-config-grid--2"
        }
      >
        {columns.map((col, i) => (
          <Fragment key={i}>
            {i > 0 ? <div className="tlr-seam tlr-seam--vertical" aria-hidden="true" /> : null}
            {col}
          </Fragment>
        ))}
      </div>
    </form>
  );
}
