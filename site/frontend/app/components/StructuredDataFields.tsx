import {
  Label,
  Segmented,
  TextInput,
  Textarea,
  type SegmentedOption,
} from "./primitives";
import type { UseForm } from "./forms/useForm";
import {
  badProfileLines,
  type EntityType,
  type PageFormExtras,
  type ServiceProvider,
} from "../lib/page-form-extras";

// BACKLOG-0500 — what this page states it IS, beyond a WebPage: a Person it is about, the
// ProfilePage of one person (an About page), or a Service it sells with no Product. Set here,
// not only through the API. Four choices, so a Segmented (PQ-18, PQ-27). Every field binds to
// the master form (lib/page-form-extras.ts), which projects them into `structured_data` and
// holds back an incomplete one (PQ-21). Madi's rule is the author's to keep: state only what
// the page shows, so the words here are the page's own.

const TYPE_OPTIONS: SegmentedOption<EntityType>[] = [
  { value: "", label: "None" },
  { value: "Person", label: "Person" },
  { value: "ProfilePage", label: "Profile" },
  { value: "Service", label: "Service" },
];

const PROVIDER_OPTIONS: SegmentedOption<ServiceProvider>[] = [
  { value: "Organization", label: "Business" },
  { value: "Person", label: "Person" },
];

export function StructuredDataFields<F extends PageFormExtras>({
  form,
}: {
  form: UseForm<F>;
}) {
  const v = form.values;
  const set = <K extends keyof PageFormExtras>(key: K) =>
    form.field(key).onChange;
  const nameError = v.sd_name.trim()
    ? undefined
    : "A name is required to state this.";
  const bad = badProfileLines(v.sd_same_as);
  return (
    <>
      <div className="tlr-admin-field-stack">
        <Label>Structured data</Label>
        <Segmented
          label="This page states"
          hideLabel
          options={TYPE_OPTIONS}
          value={v.sd_type}
          onChange={set("sd_type")}
        />
      </div>
      {v.sd_type === "Person" || v.sd_type === "ProfilePage" ? (
        <>
          <TextInput
            id="page-sd-name"
            label="Person's name"
            value={v.sd_name}
            onChange={set("sd_name")}
            error={nameError}
          />
          <TextInput
            id="page-sd-job-title"
            label="Job title"
            value={v.sd_job_title}
            onChange={set("sd_job_title")}
          />
          <Textarea
            id="page-sd-same-as"
            label="Profiles elsewhere"
            rows={3}
            placeholder="One https:// link per line: Instagram, a podcast, a publisher page."
            value={v.sd_same_as}
            onChange={set("sd_same_as")}
            error={
              bad.length
                ? `Not an https:// link, so not saved: ${bad[0]}`
                : undefined
            }
          />
        </>
      ) : null}
      {v.sd_type === "Service" ? (
        <>
          <TextInput
            id="page-sd-service-name"
            label="Service name"
            value={v.sd_name}
            onChange={set("sd_name")}
            error={nameError}
          />
          <Textarea
            id="page-sd-description"
            label="Service description"
            rows={3}
            maxLength={1000}
            value={v.sd_description}
            onChange={set("sd_description")}
          />
          <TextInput
            id="page-sd-area-served"
            label="Area served"
            placeholder="Worldwide"
            value={v.sd_area_served}
            onChange={set("sd_area_served")}
          />
          <div className="tlr-admin-field-stack">
            <Label>Provided by</Label>
            <Segmented
              label="Provided by"
              hideLabel
              options={PROVIDER_OPTIONS}
              value={v.sd_provider}
              onChange={set("sd_provider")}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
