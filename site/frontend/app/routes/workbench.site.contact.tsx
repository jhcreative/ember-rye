import { useOutletContext } from "react-router";
import { Cluster, Stack, StatesSelect, TextInput } from "../components/primitives";
import type { SiteOutletContext } from "./workbench.site";

// Site → Contact (John, 2026-09-18 — the Site tab's secondary row). Where the business is:
// email, phone, the postal address, and the timezone that address implies. The form and its
// autosave live in the layout (workbench.site.tsx); this section only renders fields into it.
export function meta() {
  return [{ title: "Workbench · Site · Contact" }];
}

export default function EditorSiteContact() {
  const { form, onSubmit } = useOutletContext<SiteOutletContext>();

  return (
    <form onSubmit={onSubmit} className="tlr-site-pane--contact">
      {/* `gap="wide"` (24px), not `narrow` (8px) — John, 2026-08-20. This section hosts
          Contact Email, the one field here with a live validator, and FieldError's own
          contract (`FieldError.module.scss`) is explicit: the message is absolutely
          positioned OUT OF FLOW so it never reflows the form on appearing/clearing, and
          "the consuming form leaves room below each field ... for the message" — the
          inter-field gap IS that room. 8px is not enough room for an ~18px error line
          (measured: `.error` renders at 16.2px tall + 2px margin-top); the message
          visually collided with the PHONE label below it, invisible enough that a real
          typo here silently blocked the ENTIRE form's autosave (isValid gates all
          fields together, not per-field) for days without ever showing why. 24px clears
          it with margin (measured against the actual box, not eyeballed). */}
      <Stack gap="wide">
        <div className="tlr-section-head">
          <h2>Contact</h2>
        </div>
        <TextInput label="Contact email" type="email" autoComplete="email" {...form.field("contact_email")} />
        <TextInput label="Phone" type="text" autoComplete="tel" {...form.field("contact_phone")} />
        <TextInput label="Address line 1" {...form.field("address_line1")} />
        <TextInput label="Address line 2" {...form.field("address_line2")} />
        {/* The four short address fields pair off onto two rows (John, 2026-08-03) —
            four one-per-line fields spent four rows on values that are a word, a state,
            five digits and two letters. Same Cluster + flex-child pattern the Page tab
            uses for Parent + Status; it wraps back to one per line when the column is
            too narrow to hold a pair. City flexes; the other three are sized to what
            they hold rather than stretched to fill (PQ-15). */}
        <Cluster gap="wide">
          <div className="tlr-contact-flex">
            <TextInput label="City" {...form.field("address_city")} />
          </div>
          <StatesSelect label="State / region" {...form.field("address_region")} />
        </Cluster>
        <Cluster gap="wide">
          <div className="tlr-contact-short">
            <TextInput label="Postal code" {...form.field("address_postal_code")} />
          </div>
          <div className="tlr-contact-short">
            <TextInput label="Country" {...form.field("address_country")} />
          </div>
        </Cluster>
        {/* BACKLOG-0500 — where the business serves, for a business with no public address
            (or one that serves beyond it). The Organization states it as `areaServed`. */}
        <TextInput label="Area served" placeholder="Worldwide" {...form.field("area_served")} />

        {/* ECOM-FRESH-M2e. Beside the address because it IS part of where the business
            is — and a postal address without a timezone is exactly the gap that made a
            7pm event render as 2am. An IANA NAME, never an offset: only a name carries
            DST, so "-08:00" would be wrong from March. The backend validates the name
            against the system zone database and 422s an unknown one. */}
        <TextInput label="Timezone" placeholder="America/Los_Angeles" {...form.field("site_timezone")} />
      </Stack>
    </form>
  );
}
