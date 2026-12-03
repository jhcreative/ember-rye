// Providers author surface (MOD-01, ADR-0029). The editor-side CRUD for the
// directory, built to the house admin-list pattern (ADR-0031): a Table with a
// thumbnail+name row, blue-utility Edit + quiet-trashcan Delete, and add/edit in a
// SidePanel (never an inline table expansion). Services are managed in their own
// SidePanel (Add + list with live provider counts). Same primitives as the Tags /
// Users tabs — it reads as the editor, not a bolted-on admin. Client-side fetch via
// the module API (same-origin cookie carries the editor session).
import { useCallback, useEffect, useState } from "react";

import { Badge } from "../../components/primitives/Badge";
import { Button } from "../../components/primitives/Button";
import { Cluster } from "../../components/primitives/Cluster";
import { Label } from "../../components/primitives/Label";
import { Select } from "../../components/primitives/Select";
import { SidePanel } from "../../components/primitives/SidePanel";
import { Stack } from "../../components/primitives/Stack";
import { Table } from "../../components/primitives/Table";
import { TextInput } from "../../components/primitives/TextInput";
import { Textarea } from "../../components/primitives/Textarea";
import type { SelectOption } from "../../components/primitives/Select";
import type { TableColumn } from "../../components/primitives/Table";
import { TrashIcon } from "../../components/icons/TrashIcon";
import { newestFirst } from "../../lib/newest-first";
import { ProviderFormActions, useFormActionsBar } from "./ProviderFormActions";
import {
  createProvider,
  createService,
  deleteProvider,
  deleteService,
  fetchCoreTags,
  fetchProviders,
  fetchRegions,
  fetchServices,
  setServedRegions,
  slugify,
  updateProvider,
  uploadImage,
  type ProviderRead,
  type ProviderWrite,
  type Region,
  type ServiceRead,
  type TagRef,
} from "./providers-api";
import styles from "./ProviderAdmin.module.scss";

type Status = "loading" | "ready" | "error";
type Editing = ProviderRead | "new" | null;

export function ProviderAdmin() {
  const [status, setStatus] = useState<Status>("loading");
  const [regions, setRegions] = useState<Region[]>([]);
  const [services, setServices] = useState<ServiceRead[]>([]);
  const [providers, setProviders] = useState<ProviderRead[]>([]);
  const [coreTags, setCoreTags] = useState<TagRef[]>([]);
  const [editing, setEditing] = useState<Editing>(null);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [locationsOpen, setLocationsOpen] = useState(false);
  const formActions = useFormActionsBar(editing !== null); // pinned Save/Cancel (rule 4)

  const reload = useCallback(async () => {
    try {
      const [rs, ss, ps, ts] = await Promise.all([
        fetchRegions(),
        fetchServices(),
        // No filters — the author list is always the whole directory.
        fetchProviders([], []),
        fetchCoreTags(),
      ]);
      setRegions(rs);
      setServices(ss);
      setProviders(newestFirst(ps, (p) => p.created_at));
      setCoreTags(ts);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (status === "error")
    return (
      <p className={styles.state} role="alert">
        The directory could not be loaded.
      </p>
    );

  const columns: TableColumn<ProviderRead>[] = [
    {
      key: "name",
      header: "Name",
      sortable: true,
      accessor: (p) => p.name,
      // First column: thumbnail + name (brand serif). Clicking it opens Edit (Table
      // wires onRowActivate on column 0 — a second door to the row's Edit link).
      cell: (p) => (
        <span className={styles.nameCell}>
          {/* No width/height attributes: the CSS sets a height and an `aspect-ratio`, which
              reserves the box and prevents the shift those attributes exist to prevent. Leaving
              36×36 on the tag would be declaring a square for an image the stylesheet crops
              to 4:5. */}
          {p.image ? (
            <img className={styles.thumb} src={p.image.url} alt="" />
          ) : (
            <span className={styles.thumbEmpty} aria-hidden="true" />
          )}
          <span className="tlr-page-title">{p.name}</span>
        </span>
      ),
    },
    {
      key: "services",
      header: "Services",
      accessor: (p) => p.services.map((s) => s.name).join(", "),
      cell: (p) =>
        p.services.length > 0 ? (
          // Cell sizes to its content up to 400px, then wraps to a second line;
          // each badge stays whole (no mid-name break) via nowrap on the cell.
          <div className={styles.servicesCell}>
            <Cluster gap="narrow">
              {p.services.map((s) => (
                <Badge key={s.slug} status="neutral">
                  {s.name}
                </Badge>
              ))}
            </Cluster>
          </div>
        ) : (
          <span className={styles.hint}>—</span>
        ),
    },
    {
      key: "regions",
      header: "Locations",
      // The data was already here — `ProviderRead.regions`, the same list the public card
      // renders beside its services (BACKLOG-0077 item 1). The admin showed WHAT a provider
      // does and not WHERE, on the surface John manages thirteen of them through.
      //
      // Codes, not names, and the reason is the same one the feed record gives: on a tag
      // "MA · NY" reads at a glance where "Massachusetts, New York" becomes a second sentence
      // competing with the name. The accessor keeps names so search still finds "Texas".
      accessor: (p) => p.regions.map((r) => `${r.code} ${r.name}`).join(", "),
      cell: (p) =>
        p.regions.length > 0 ? (
          <div className={styles.regionsCell}>
            <Cluster gap="narrow">
              {p.regions.map((r) => (
                <Badge key={r.code} status="neutral">
                  {r.code}
                </Badge>
              ))}
            </Cluster>
          </div>
        ) : (
          <span className={styles.hint}>—</span>
        ),
    },
    {
      key: "actions", skeleton: "short", // 0451: its shape while loading
      header: "",
      cell: (p) => (
        <div className="tlr-admin-row-actions">
          <Button variant="text" onClick={() => setEditing(p)}>
            Edit
          </Button>
        </div>
      ),
    },
    {
      key: "delete", skeleton: "short",
      header: "",
      // Far-right, set apart from Edit — the quiet trashcan (grey at rest, danger on
      // hover), the shared house delete idiom (styled under .tlr-admin-table).
      cell: (p) => (
        <Button
          variant="icon"
          label={`Delete provider ${p.name}`}
          icon={<TrashIcon />}
          className="tlr-admin-row-delete"
          onClick={async () => {
            if (!confirm(`Delete provider "${p.name}"? This cannot be undone.`)) return;
            await deleteProvider(p.slug);
            await reload();
          }}
        />
      ),
    },
  ];

  return (
    <>
      <Table
        columns={columns}
        rows={providers}
        rowKey={(p) => p.slug}
        loading={status === "loading"} // BACKLOG-0451: the Table's own skeleton, not an empty box
        searchable
        countUnit="provider"
        emptyMessage="No providers yet. Add one to build the directory."
        onRowActivate={(p) => setEditing(p)}
        // Two adds, so the standardized single-add is bypassed for the toolbar hatch:
        // +Provider (opens the provider form) and +Service (opens the Services panel).
        toolbarAction={
          <Cluster gap="narrow">
            <Button
              variant="text"
              className="tlr-view-link"
              onClick={() => setEditing("new")}
            >
              +Provider
            </Button>
            <Button
              variant="text"
              className="tlr-view-link"
              onClick={() => setServicesOpen(true)}
            >
              +Service
            </Button>
            {/* +Location sits beside +Service and is deliberately NOT the same verb.
                A service is a taxonomy the author writes; a region is seeded canonical
                vocabulary, so this panel PICKS from it (John's call, 2026-08-12) rather
                than minting one. Same chrome, different promise. */}
            <Button
              variant="text"
              className="tlr-view-link"
              onClick={() => setLocationsOpen(true)}
            >
              +Location
            </Button>
          </Cluster>
        }
      />

      {/* Edit / add in a SidePanel — generic title (ADR-0031), never the row's data. */}
      <SidePanel
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === "new" ? "New provider" : "Edit provider"}
        xwide
        toolbar={formActions.bar}
      >
        {editing !== null ? (
          <ProviderForm
            key={editing === "new" ? "new" : editing.slug}
            provider={editing === "new" ? null : editing}
            actionsHost={formActions.host}
            regions={regions}
            services={services}
            coreTags={coreTags}
            onDone={async () => {
              setEditing(null);
              await reload();
            }}
            onCancel={() => setEditing(null)}
          />
        ) : null}
      </SidePanel>

      {/* Service vocabulary — its own panel (Add + list with live provider counts). */}
      <SidePanel open={servicesOpen} onClose={() => setServicesOpen(false)} title="Services">
        <ServicesManager services={services} onChange={reload} />
      </SidePanel>

      {/* Locations — a PICKER over the seeded vocabulary, not a second Services panel. */}
      <SidePanel open={locationsOpen} onClose={() => setLocationsOpen(false)} title="Locations">
        <LocationsManager regions={regions} onChange={reload} />
      </SidePanel>
    </>
  );
}

// ---- Service vocabulary manager (in the Services SidePanel) ---------------------

function ServicesManager({
  services,
  onChange,
}: {
  services: ServiceRead[];
  onChange: () => Promise<void> | void;
}) {
  const [name, setName] = useState("");
  const add = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    await createService(slugify(trimmed), trimmed);
    setName("");
    await onChange();
  };
  return (
    <Stack gap="wide">
      <p className={styles.hint}>
        The vocabulary providers are tagged with. The count is how many providers offer each.
      </p>
      <div className={styles.addRow}>
        <TextInput
          label="New service"
          hideLabel
          placeholder="e.g. Plumbing"
          value={name}
          onChange={setName}
        />
        <Button variant="solid" onClick={add}>
          Add
        </Button>
      </div>
      {services.length === 0 ? (
        <p className={styles.hint}>No services yet.</p>
      ) : (
        <ul className={styles.serviceList}>
          {newestFirst(services, (s) => s.created_at).map((s) => (
            <li key={s.slug} className={styles.serviceRow}>
              <span className={styles.serviceName}>{s.name}</span>
              <span className={styles.serviceCount} title={`${s.provider_count} providers`}>
                {s.provider_count}
              </span>
              <Button
                variant="icon"
                label={`Delete service ${s.name}`}
                icon={<TrashIcon />}
                className={styles.serviceDelete}
                onClick={async () => {
                  await deleteService(s.slug);
                  await onChange();
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </Stack>
  );
}

// ---- Locations vocabulary (in the Locations SidePanel) -------------------------
//
// A PICKER, NOT A CREATOR (John, 2026-08-12; BACKLOG-0077 recorded both routes and this is
// route a). It reads like ServicesManager because John asked for "same side bar as +Service
// click", and it promises something different on purpose: a Service is a taxonomy the author
// writes, a Region is seeded canonical vocabulary whose `code` is a natural key the CSV
// import and the portability seam both address regions by. Minting one here would widen the
// UNIQUE(code) surface that has already cost this module a round trip (BACKLOG-0035).
//
// So the two lists differ in exactly one way that matters, and it is the control on the right.

function LocationsManager({
  regions,
  onChange,
}: {
  regions: Region[];
  onChange: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const served = regions.filter((r) => r.served);
  const available: SelectOption[] = regions
    .filter((r) => !r.served)
    .map((r) => ({ value: r.code, label: r.name }));

  // Every change PUTs the whole desired set — the endpoint is set-reconciled, so the client
  // never has to reason about which of add/remove it is doing.
  const apply = async (codes: string[]) => {
    setBusy(true);
    try {
      await setServedRegions(codes);
      await onChange();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="wide">
      <p className={styles.hint}>
        Where this practice works. Choosing a location here is what offers it on the provider
        form and on the public filters. The count is how many providers serve each.
      </p>
      <div className={styles.addRow}>
        <Select
          label="Add a location"
          hideLabel
          mode="autocomplete"
          placeholder="Search states & provinces…"
          className="tlr-states-field"
          options={available}
          value=""
          onChange={(code) => {
            if (code) void apply([...served.map((r) => r.code), code]);
          }}
        />
      </div>
      {served.length === 0 ? (
        <p className={styles.hint}>
          No locations chosen yet, so the provider form offers the whole vocabulary. Choose the
          ones you work in and it narrows to those.
        </p>
      ) : (
        <ul className={styles.serviceList}>
          {served.map((r) => (
            <li key={r.code} className={styles.serviceRow}>
              <span className={styles.serviceName}>{r.name}</span>
              <span className={styles.serviceCount} title={`${r.provider_count} providers`}>
                {r.provider_count}
              </span>
              {/* NOT the trashcan, and not DeleteButton (PQ-24). Both say "delete this
                  thing", and this deletes nothing: the region is canonical, it stays in the
                  vocabulary, and the providers linked to it keep their links. The affordance
                  has to name what actually happens or it is lying about a destructive act.

                  The region NAME is in the visible label rather than behind a hidden span:
                  a text Button takes no aria-label by design, and reaching for a
                  visually-hidden class would mean trusting one that is declared in
                  `section-editor.scss` and may not be in this surface's bundle — which is
                  BACKLOG-0081's defect, committed knowingly. A visible name serves the
                  screen-reader user and the sighted one with the same words. */}
              <Button
                variant="text"
                disabled={busy}
                onClick={() =>
                  void apply(served.filter((x) => x.code !== r.code).map((x) => x.code))
                }
              >
                Remove {r.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Stack>
  );
}

// ---- Provider create/edit form (in the SidePanel) ------------------------------

function ProviderForm({
  provider,
  actionsHost,
  regions,
  services,
  coreTags,
  onDone,
  onCancel,
}: {
  provider: ProviderRead | null;
  actionsHost: HTMLElement | null;
  regions: Region[];
  services: ServiceRead[];
  coreTags: TagRef[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(provider?.name ?? "");
  const [description, setDescription] = useState(provider?.description ?? "");
  const [email, setEmail] = useState(provider?.contact.email ?? "");
  const [phone, setPhone] = useState(provider?.contact.phone ?? "");
  const [website, setWebsite] = useState(provider?.contact.website ?? "");
  const [image, setImage] = useState<{ id: string; url: string } | null>(
    provider?.image ? { id: provider.image.id, url: provider.image.url } : null,
  );
  const [regionCodes, setRegionCodes] = useState<string[]>(
    provider?.regions.map((r) => r.code) ?? [],
  );
  // Services — restored to the UI (John, 2026-08-12), having been withheld since
  // 2026-08-10. The featured service below depends on this set, so hiding it would have
  // meant asking for a deep link to a service nobody could assign.
  const [serviceSlugs, setServiceSlugs] = useState<string[]>(
    provider?.services.map((s) => s.slug) ?? [],
  );
  // The FEATURED service (FEEDS-04) — one of the provider's own services, plus a deep link
  // straight to booking it. Held as two pieces of state rather than one object so a
  // half-filled form is representable WHILE TYPING; `save()` sends the pair or nothing.
  const [featuredSlug, setFeaturedSlug] = useState<string>(
    provider?.featured_service?.service_slug ?? "",
  );
  const [featuredUrl, setFeaturedUrl] = useState<string>(
    provider?.featured_service?.url ?? "",
  );
  // Placements — the CORE Page Tags this provider appears in (MOD-05). Distinct from the
  // module facets above (what it IS): a placement is where it PUBLISHES.
  const [tagIds, setTagIds] = useState<string[]>(
    provider?.placements.map((t) => t.id) ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // NARROWED TO WHAT THE SITE SERVES (BACKLOG-0077). Bloom works in two states and was being
  // offered sixty-two, which is a scan every time somebody adds a provider.
  //
  // WITH A FALLBACK, and the fallback is the load-bearing half: while NOTHING is marked
  // served, offer the whole vocabulary. A fresh instance has not said where it works yet, and
  // an empty picker on a new site would be a dead end — the same reasoning `list_regions`'s own
  // docstring already gives for returning every seeded region ("otherwise the first provider in
  // a new state could never be assigned it").
  //
  // A region already ON this provider is never hidden either, even if the site later stopped
  // serving it: the form would silently drop a link the author never touched, which is a
  // regression disguised as a filter (PP-8). It is filtered out of the ADD list because it is
  // already a chip, which is a different thing.
  const servedRegions = regions.filter((r) => r.served);
  const offerable = servedRegions.length > 0 ? servedRegions : regions;
  const regionOpts: SelectOption[] = offerable
    .filter((r) => !regionCodes.includes(r.code))
    .map((r) => ({ value: r.code, label: r.name }));
  const tagOpts: SelectOption[] = coreTags
    .filter((t) => !tagIds.includes(t.id))
    .map((t) => ({ value: t.id, label: t.name }));

  const serviceOpts: SelectOption[] = services
    .filter((sv) => !serviceSlugs.includes(sv.slug))
    .map((sv) => ({ value: sv.slug, label: sv.name }));
  // The featured picker offers ONLY services this provider is assigned to, and that is the
  // whole point: the API refuses any other value with a 422, so the invalid state is made
  // UNEXPRESSIBLE rather than merely rejected (the house standard). Losing a service the
  // provider no longer offers also clears the featured choice — see the effect below.
  const featuredOpts: SelectOption[] = serviceSlugs.map((slug) => ({
    value: slug,
    label: services.find((sv) => sv.slug === slug)?.name ?? slug,
  }));

  const regionName = (code: string) => regions.find((r) => r.code === code)?.name ?? code;
  const serviceName = (slug: string) =>
    services.find((sv) => sv.slug === slug)?.name ?? slug;
  // Placement chips carry a `#` — the signifier that they are SITE tags (a placement),
  // not the provider's own facets (ADR-0034 §6). The dropdown shows the bare name.
  const tagName = (id: string) => `#${coreTags.find((t) => t.id === id)?.name ?? id}`;

  async function save() {
    if (!name.trim()) {
      setError("A name is required.");
      return;
    }
    setSaving(true);
    setError(null);
    const body: ProviderWrite = {
      name: name.trim(),
      description: description.trim() || null,
      contact: {
        email: email.trim() || null,
        phone: phone.trim() || null,
        website: website.trim() || null,
      },
      image_media_id: image?.id ?? null,
      region_codes: regionCodes,
      service_slugs: serviceSlugs,
      // The pair or nothing. A slug with no URL is a promise with nothing behind it, and
      // the API refuses it — so an in-progress form simply sends no featured service
      // rather than a 422 the author did not ask for.
      featured_service:
        featuredSlug && featuredUrl.trim()
          ? { service_slug: featuredSlug, url: featuredUrl.trim() }
          : null,
      tag_ids: tagIds, // placements — set-reconciled (MOD-05)
    };
    try {
      if (provider) await updateProvider(provider.slug, body);
      else await createProvider(body);
      onDone();
    } catch (e) {
      setError(`Could not save (${String((e as Error).message)}).`);
      setSaving(false);
    }
  }

  // Canon FORMS-02: the save is disabled until the form is both VALID (has a name) and
  // DIRTY (changed from what loaded) — a submit never offers to send an unchanged or
  // invalid form.
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
  const dirty =
    name !== (provider?.name ?? "") ||
    description !== (provider?.description ?? "") ||
    email !== (provider?.contact.email ?? "") ||
    phone !== (provider?.contact.phone ?? "") ||
    website !== (provider?.contact.website ?? "") ||
    (image?.id ?? null) !== (provider?.image?.id ?? null) ||
    !sameSet(serviceSlugs, provider?.services.map((s) => s.slug) ?? []) ||
    // HOTFIX (John, 2026-08-19): featuredSlug/featuredUrl were missing here entirely —
    // Save stayed disabled for a featured-service-only edit no matter what was typed,
    // because `dirty` never went true. This is the frontend half of the same gap the
    // backend hotfix (router.py, _resolve_featured_service) closed on the write/read
    // side: the API was fixed to actually persist the field, but the form could not
    // reach `save()` at all when this was the only thing changed.
    featuredSlug !== (provider?.featured_service?.service_slug ?? "") ||
    featuredUrl !== (provider?.featured_service?.url ?? "") ||
    !sameSet(regionCodes, provider?.regions.map((r) => r.code) ?? []) ||
    !sameSet(tagIds, provider?.placements.map((t) => t.id) ?? []);
  const canSave = name.trim().length > 0 && dirty && !saving;

  // Introduction is capped at 200 words — accept up to the cap, truncate an over-long
  // paste to the first 200 rather than reject the whole edit.
  const introWords = description.trim() ? description.trim().split(/\s+/).length : 0;
  const setIntro = (v: string) => {
    const words = v.trim() ? v.trim().split(/\s+/) : [];
    setDescription(words.length <= 200 ? v : words.slice(0, 200).join(" "));
  };

  return (
    <div className={styles.formOuter}>
      <div className={styles.blocks}>
        {/* The field column — name, introduction, link, then contact, then regions.
            The first three are the order John set (2026-08-10): who they are, what they
            say, where to reach them. Contact and regions follow. */}
        <section className={styles.fields}>
          {/* Explicit ids tie each <label for> to its input — these are controlled
              (not form-engine) fields, so without an id TextInput has no name to fall
              back on and the label/input association is lost (a11y + testability). */}
          <TextInput id="provider-name" label="Name" value={name} onChange={setName} required />
          <div>
            <Textarea
              id="provider-introduction"
              label="Introduction"
              value={description}
              onChange={setIntro}
              rows={5}
            />
            <span className={styles.wordCount}>{introWords} / 200 words</span>
          </div>
          <TextInput id="provider-link" label="Link" value={website} onChange={setWebsite} />
          <div className={styles.emailPhoneRow}>
            <div className={styles.grow}>
              <TextInput id="provider-email" label="Email" value={email} onChange={setEmail} />
            </div>
            <div className={styles.phoneField}>
              <TextInput id="provider-phone" label="Phone" value={phone} onChange={setPhone} />
            </div>
          </div>

          {/* Services — restored 2026-08-12 (withheld 2026-08-10). The featured service
              below is chosen FROM this set, so the two are one control group. */}
          <ChipMultiSelect
            label="Services"
            selected={serviceSlugs}
            options={serviceOpts}
            nameOf={serviceName}
            onAdd={(v) => setServiceSlugs((cur) => [...cur, v])}
            onRemove={(v) => {
              setServiceSlugs((cur) => cur.filter((x) => x !== v));
              // Removing a service the provider no longer offers must also drop it as the
              // featured one. Leaving it would hold a value the picker can no longer show
              // and the API would 422 on save — an error about a control the author cannot
              // see. Unexpressible, not merely rejected.
              if (v === featuredSlug) {
                setFeaturedSlug("");
                setFeaturedUrl("");
              }
            }}
          />

          {/* PROGRESSIVE DISCLOSURE (John, 2026-08-12: "don't show it on load and don't ask
              for the data until relevant"). Two gates, each asking for the next thing only
              once the previous answer makes it meaningful:

                no services            -> no featured picker. Featuring one of nothing is
                                          not a question with an answer.
                services, none chosen  -> picker only. The URL would have no subject.
                a service chosen       -> the URL field appears, labelled with that service.

              This is also what keeps the invalid state unexpressible: the picker's options
              ARE the provider's services, so `featured_service.service_slug not in
              service_slugs` — the 422 the API raises — cannot be reached from this form. */}
          {serviceSlugs.length > 0 ? (
            <Select
              label="Featured service"
              value={featuredSlug}
              options={featuredOpts}
              placeholder="None"
              onChange={(v) => {
                setFeaturedSlug(v);
                if (!v) setFeaturedUrl("");
              }}
            />
          ) : null}

          {featuredSlug ? (
            <TextInput
              id="provider-featured-url"
              label={`Booking link for ${serviceName(featuredSlug)}`}
              type="url"
              value={featuredUrl}
              onChange={setFeaturedUrl}
            />
          ) : null}

          <ChipMultiSelect
            label="Regions"
            selected={regionCodes}
            options={regionOpts}
            nameOf={regionName}
            onAdd={(v) => setRegionCodes((cur) => [...cur, v])}
            onRemove={(v) => setRegionCodes((cur) => cur.filter((x) => x !== v))}
            mode="autocomplete"
            fieldClassName="tlr-states-field"
          />
        </section>

        {/* The portrait — floats right of the fields on a wide panel, wraps below on a
            narrow one, and previews at the 4:5 the public card publishes. */}
        <section className={styles.portraitCol}>
          <Label>Portrait</Label>
          <div className={styles.imageBox}>
            <div className={styles.imagePreview}>
              {image ? (
                <img src={image.url} alt="" />
              ) : (
                <span className={styles.imageEmpty} aria-hidden="true" />
              )}
            </div>
            <label className={styles.replace}>
              {image ? "Replace" : "Upload"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className={styles.fileInput}
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0];
                  if (!file) return;
                  try {
                    setImage(await uploadImage(file));
                  } catch {
                    setError("Image upload failed.");
                  }
                }}
              />
            </label>
          </div>
        </section>
      </div>

      {/* Placements — the CORE Page Tags this provider appears in: its feed membership.
          Distinct from the module facets above (what it IS); the `#` marks these as SITE
          tags (a placement — where it PUBLISHES), ADR-0034 §6. Autocomplete over core tags. */}
      <section className={styles.placements}>
        <ChipMultiSelect
          label="Appears in these feeds"
          selected={tagIds}
          options={tagOpts}
          nameOf={tagName}
          onAdd={(v) => setTagIds((cur) => [...cur, v])}
          onRemove={(v) => setTagIds((cur) => cur.filter((x) => x !== v))}
          mode="autocomplete"
        />
      </section>

      <ProviderFormActions host={actionsHost} saving={saving} isNew={!provider} canSave={canSave}
        error={error} onSave={save} onCancel={onCancel} />
    </div>
  );
}

// A "pick from a Select → adds a removable chip" multi-select, built on the Tailor
// Select (keyboard + pointer parity) + chips. Selecting resets the Select to its
// placeholder so it always offers the remaining options.
function ChipMultiSelect({
  label,
  selected,
  options,
  nameOf,
  onAdd,
  onRemove,
  emptyHint,
  // Autocomplete by default: an add-a-chip Select never wants select-mode's injected
  // value="" "(none)" row — which also renders the "Add…" placeholder in the bold VALUE
  // voice. Autocomplete keeps the placeholder muted AND opens the full list on one click
  // (the click-to-open canon; type-to-filter is the add-on). John, 2026-07-12.
  mode = "autocomplete",
  fieldClassName,
}: {
  label: string;
  selected: string[];
  options: SelectOption[];
  nameOf: (v: string) => string;
  onAdd: (v: string) => void;
  onRemove: (v: string) => void;
  emptyHint?: string;
  mode?: "select" | "autocomplete";
  fieldClassName?: string;
}) {
  return (
    <div className={styles.field}>
      <Label>{label}</Label>
      {selected.length > 0 ? (
        <Cluster gap="narrow">
          {selected.map((v) => (
            <span key={v} className={styles.chip}>
              {nameOf(v)}
              <button
                type="button"
                className={styles.chipX}
                aria-label={`Remove ${nameOf(v)}`}
                onClick={() => onRemove(v)}
              >
                ×
              </button>
            </span>
          ))}
        </Cluster>
      ) : emptyHint ? (
        <p className={styles.hint}>{emptyHint}</p>
      ) : null}
      {options.length > 0 ? (
        <Select
          label="Add another"
          hideLabel
          value=""
          placeholder="Add…"
          options={options}
          mode={mode}
          className={fieldClassName}
          onChange={(v) => v && onAdd(v)}
        />
      ) : null}
    </div>
  );
}
