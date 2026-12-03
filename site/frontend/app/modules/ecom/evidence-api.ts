// Payment-script evidence — the module's own types and fetchers (ECOM-FRESH-M6b).
//
// THESE TYPES ARE HAND-WRITTEN, AND THAT IS NOT AN OVERSIGHT. Module routers are injected at
// scaffold time and never reach the core OpenAPI spec, so `types.gen.ts` cannot contain them —
// `grep -c 'ecom/checkout' docs/api/openapi.json` returns 0 and always has. There is no drift
// to fix and no regeneration that would help; the api-contract gate is green and correct.
// Same posture as `ecom-api.ts` and the Providers module before it.
//
// They mirror `modules/ecom/backend/router.py`'s evidence response models. If you change one
// end, change this one — nothing automated will tell you.

import { workbenchFetch } from "../../lib/session-expired";

const API = "/api/modules/ecom/payments/evidence";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

/** The four figures the Commerce-tab panel shows. Anything needing a table has its own route. */
export interface EvidenceSummary {
  authorised_origin_count: number;
  last_observation_on: string | null;
  open_exception_count: number;
  retention_days: number;
  overflow_count: number;
  /** Distinct from a null date: AC-M6a.09 wants "not run yet" to be a state, not an inference. */
  has_ever_run: boolean;
}

export interface InventoryEntry {
  origin: string;
  justification: string;
}

export interface Observation {
  observed_on: string;
  origin: string;
  authorized: boolean;
  observations: number;
}

export interface ExceptionNote {
  author: string;
  body: string;
  state_from: string;
  state_to: string;
  created_at: string;
}

export interface ScriptException {
  id: string;
  origin: string;
  state: string;
  review_date: string | null;
  first_seen_at: string;
  last_seen_at: string;
  reopened_count: number;
  notes: ExceptionNote[];
  /** What the SERVER will accept next. The UI offers these and invents none of its own. */
  allowed_transitions: string[];
}

export interface EvidenceExport {
  document: string;
  digest: string;
  generated_at: string;
}

export async function fetchSummary(): Promise<EvidenceSummary> {
  return json(await workbenchFetch(`${API}/summary`, { credentials: "same-origin" }));
}

export async function fetchInventory(): Promise<InventoryEntry[]> {
  return json(await workbenchFetch(`${API}/inventory`, { credentials: "same-origin" }));
}

export async function fetchObservations(): Promise<Observation[]> {
  return json(await workbenchFetch(`${API}/observations`, { credentials: "same-origin" }));
}

export async function fetchExceptions(): Promise<ScriptException[]> {
  return json(await workbenchFetch(`${API}/exceptions`, { credentials: "same-origin" }));
}

/** The processor's own site-level state, for the Payments panel. */
export interface PaymentSurface {
  provider: string | null;
  configured: boolean;
  environment: string | null;
}

export async function fetchPaymentSurface(): Promise<PaymentSurface> {
  const res = await workbenchFetch("/api/modules/ecom/payments/config", {
    credentials: "same-origin",
  });
  // 503 is the honest "no processor installed" answer from the config route, not a failure.
  if (res.status === 503) return { provider: null, configured: false, environment: null };
  const body = await json<Record<string, unknown>>(res);
  // THE SHAPE THIS READS MUST MATCH THE SHAPE THE ROUTE SENDS (found 2026-08-04). It used to
  // look for `configured` and `environment` at the top level; the route sends neither there —
  // it 503s when unconfigured, and nests the public values under `values`. So the panel
  // reported "not configured" for every shop, INCLUDING a working one, and never showed
  // sandbox-versus-production at all. A payment-readiness line that is always wrong is worse
  // than no line: it says a shop cannot take money while it is taking money.
  //
  // A 200 from this route IS the confirmation — the 503 case returned above is the other half.
  const values = (body.values ?? {}) as Record<string, unknown>;
  return {
    provider: typeof body.provider === "string" ? body.provider : null,
    configured: typeof body.provider === "string",
    environment: typeof values.environment === "string" ? values.environment : null,
  };
}

export interface DispositionInput {
  state: string;
  note: string;
  review_date?: string | null;
}

/** Move an exception's state. The server re-checks every rule; this only carries the input. */
export async function patchDisposition(
  id: string,
  input: DispositionInput,
): Promise<ScriptException> {
  const res = await workbenchFetch(`${API}/exceptions/${id}`, {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    // The server's refusals carry a message written for the operator — "that origin is not in
    // the installed processor's declared allowlist" tells them what to DO. Replacing it with a
    // generic failure would throw away the only useful part of a 409.
    const body = (await res.json().catch(() => null)) as
      | { error?: { message?: string } }
      | null;
    throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as ScriptException;
}

export async function requestExport(): Promise<EvidenceExport> {
  return json(
    await workbenchFetch(`${API}/export`, { method: "POST", credentials: "same-origin" }),
  );
}
