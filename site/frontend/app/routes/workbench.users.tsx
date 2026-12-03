import { useEffect, useRef, useState } from "react";
import { data, Form, redirect, useNavigation, useSubmit } from "react-router";

import type { Route } from "./+types/workbench.users";
import {
  backendErrorMessage,
  backendHeaders,
  forwardedForHeaders,
  type UserCreate,
  type UserRead,
  type WhoAmI,
} from "../lib/api.server";
import { useForm } from "../components/forms/useForm";
import { required, email as emailRule, compose } from "../components/forms";
import {
  Badge,
  Button,
  ConfirmModal,
  Select,
  SidePanel,
  Stack,
  Table,
  type TableColumn,
  TextInput,
  DeleteButton,
} from "../components/primitives";
import { backendFailureMessage, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// /workbench/users — the Users tab (ADR-0026/0027). Was a placeholder
// ("Author management isn't here yet"); this is that management surface.
//
// Role hierarchy this UI reflects (the backend is the real authority — every
// control here is a convenience, not the security boundary):
//   agency  — baked-in JHC operator; may create/delete admin/editor/author.
//   admin   — client-side; may create/delete editor/author only (never
//             another admin, never agency, never themselves).
//   editor  — full content CRUD; NO user management (sees the roster,
//             read-only, same as author).
//   author  — CRUD on their own pages only; sees the roster, read-only.
//
// `me` (GET /api/auth/me) tells this route who's looking, so the Add/Delete
// controls and the role selector's "admin" option render only for the roles
// that can actually use them — a 403 tells you what you CAN'T do; asking
// first is better UX than showing a control that fails on click.

export async function loader({ request, context }: Route.LoaderArgs) {
  let meRes: Response;
  let usersRes: Response;
  try {
    [meRes, usersRes] = await Promise.all([
      fetch(`${context.apiUrl}/api/auth/me`, {
        headers: backendHeaders(request),
        signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
      }),
      fetch(`${context.apiUrl}/api/users`, {
        headers: backendHeaders(request),
        signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
      }),
    ]);
  } catch (err) {
    return {
      me: null as WhoAmI | null,
      users: [] as UserRead[],
      error: backendFailureMessage(err, PAGE_FETCH_TIMEOUT_MS),
    };
  }
  if (meRes.status === 401 || usersRes.status === 401) {
    throw redirect("/login?next=/workbench/users");
  }
  if (!meRes.ok || !usersRes.ok) {
    return {
      me: null as WhoAmI | null,
      users: [] as UserRead[],
      error: "Failed to load the roster.",
    };
  }
  const me = (await meRes.json()) as WhoAmI;
  const users = (await usersRes.json()) as UserRead[];
  return { me, users, error: null as string | null };
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  if (intent === "create") {
    const body: UserCreate = {
      first_name: String(form.get("first_name") ?? "").trim(),
      last_name: String(form.get("last_name") ?? "").trim(),
      email: String(form.get("email") ?? "").trim(),
      role: String(form.get("role") ?? "author") as UserCreate["role"],
    };
    if (!body.first_name || !body.last_name || !body.email) {
      return data({ error: "First name, last name, and email are all required." }, { status: 400 });
    }
    // `users.py` records `actor_ip` on this write. Without the forwarded address the
    // audit row names the frontend container — see forwardedForHeaders (BACKLOG-0086).
    // Safe to make this request "external" to general_limiter: creating an account is a
    // handful of deliberate acts in a site's life, not a render fan-out.
    const res = await fetch(`${context.apiUrl}/api/users`, {
      method: "POST",
      headers: { ...backendHeaders(request, true), ...forwardedForHeaders(request) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/users");
    if (!res.ok) {
      return data(
        { error: await backendErrorMessage(res, `Create failed (HTTP ${res.status}).`) },
        { status: res.status },
      );
    }
    return redirect("/workbench/users");
  }

  if (intent === "delete") {
    const id = String(form.get("id") ?? "").trim();
    // Deleting an account is the audit row most worth being able to trace — same
    // forwarding, same reason as the create above.
    const res = await fetch(`${context.apiUrl}/api/users/${id}`, {
      method: "DELETE",
      headers: { ...backendHeaders(request), ...forwardedForHeaders(request) },
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) throw redirect("/login?next=/workbench/users");
    if (!res.ok) {
      return data(
        { error: await backendErrorMessage(res, `Delete failed (HTTP ${res.status}).`) },
        { status: res.status },
      );
    }
    return redirect("/workbench/users");
  }

  return data({ error: "Unknown action." }, { status: 400 });
}

export function meta() {
  return [{ title: "Workbench · Users" }];
}

function displayName(u: UserRead): string {
  const full = [u.first_name, u.last_name].filter(Boolean).join(" ");
  return full || u.email;
}

export default function EditorUsers({ loaderData, actionData }: Route.ComponentProps) {
  const { me, users, error } = loaderData;
  const [addOpen, setAddOpen] = useState(false);
  const submit = useSubmit();
  // The user pending a remove confirmation (D-04) — drives the ConfirmModal below.
  const [pendingDelete, setPendingDelete] = useState<{ name: string; id: string } | null>(null);

  // Close the add panel once a create settles successfully. The action redirects to this
  // same route, so React Router keeps this component mounted and the panel would otherwise
  // stay open (EDT-01 — same fix as Tags, for a consistent SidePanel gesture). On error,
  // actionData carries the message and the panel stays open to show it.
  const navigation = useNavigation();
  const wasSubmitting = useRef(false);
  useEffect(() => {
    if (navigation.state === "submitting") {
      wasSubmitting.current = true;
    } else if (navigation.state === "idle" && wasSubmitting.current) {
      wasSubmitting.current = false;
      // BACKLOG-0092: SidePanel never unmounts its children (`open` only toggles the
      // native <dialog>), so closing it alone does not clear createForm's state — the
      // next "New user" open showed the PREVIOUS submission's values. Explicit reset.
      if (!actionData?.error) {
        setAddOpen(false);
        createForm.reset();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- createForm is declared below this effect; the only member it uses, reset, is a stable useCallback([]) in useForm, so omitting it cannot go stale
  }, [navigation.state, actionData]);

  // canManage: mirrors the backend's require_account_manager (agency/admin).
  // canCreateAdmin: mirrors the backend's agency-only "role=admin" check
  // inside POST /api/users. Both are UI convenience only — the backend
  // re-checks and is the real authority either way.
  const canManage = me?.role === "agency" || me?.role === "admin";
  const canCreateAdmin = me?.role === "agency";

  const roleOptions = [
    ...(canCreateAdmin ? [{ value: "admin", label: "Admin" }] : []),
    { value: "editor", label: "Editor" },
    { value: "author", label: "Author" },
  ];

  const createForm = useForm<{ first_name: string; last_name: string; email: string; role: string }>({
    initial: { first_name: "", last_name: "", email: "", role: "author" },
    validators: {
      first_name: required("First name is required"),
      last_name: required("Last name is required"),
      email: compose(required("Email is required"), emailRule()),
    },
  });

  const columns: TableColumn<UserRead>[] = [
    {
      key: "name",
      header: "Name",
      sortable: true,
      // Global search (below, on <Table searchable>) already covers this
      // column — no per-column filter input here too (that's a second,
      // redundant text box; the Table primitive itself is unchanged).
      accessor: (u) => displayName(u),
      // Same display face as the Pages tab's title column
      // (.tlr-page-title — the display face), so a person's name reads
      // with the same weight as a page title, not as plain body text.
      cell: (u) => <span className="tlr-page-title">{displayName(u)}</span>,
      // No floor of its own (BACKLOG-0313, John 2026-10-02: "every table … matching width for
      // first col"). It had 351px for "make name/email columns 30% wider" (2026-09-30); the
      // shared lead edge (the search box's right edge, 358px at the default gutter) is already
      // wider, and a floor here now ADDS to the gutter and count and broke the alignment (439).
    },
    {
      key: "email",
      header: "Email",
      sortable: true,
      accessor: (u) => u.email,
      cell: (u) => <code>{u.email}</code>,
      // The same 30%: it sized to its content before, 218px on a seeded instance (the longest
      // address there, create@johnhiemstra.com, at 1440). 218 × 1.3 ≈ 284px — a floor now, so
      // a longer address still widens it as before.
      minWidth: "284px",
    },
    {
      key: "role",
      header: "Role",
      sortable: true,
      accessor: (u) => u.role,
      // Same Badge primitive as the Status column — a role reads as a tag,
      // not plain text, consistent across both columns.
      cell: (u) => <Badge status="neutral">{u.role}</Badge>,
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      accessor: (u) => u.status,
      // 'inactive' → "Inactive" in the disabled-grey treatment (Badge's
      // `disabled` status) — visually reads as "not yet usable," distinct
      // from the green `active` pill, without a longer explanatory phrase.
      //
      // BACKLOG-0094 item 3: an `inactive` account with a logged reset-email
      // failure is a DIFFERENT state from "just hasn't logged in yet" — the
      // person can never self-activate until someone intervenes. Additive: a
      // second red Badge appears beside "Inactive" only when the backend
      // flags `reset_email_failed`; a merely-unactivated account is unchanged.
      // The badge's own visible text is the accessible name (Badge's contract
      // — colour is never the only signal, PQ-24's naming precedent applied
      // to a status signal rather than a delete control).
      cell: (u) =>
        u.status === "active" ? (
          <Badge status="green">active</Badge>
        ) : (
          <span className="tlr-status-tags">
            <Badge status="disabled">Inactive</Badge>
            {u.reset_email_failed ? (
              <Badge status="red">Reset email failed</Badge>
            ) : null}
          </span>
        ),
    },
    {
      key: "delete",
      header: "",
      cell: (u) =>
        canManage && u.email !== me?.email ? (
          <DeleteButton
            label={`Remove ${displayName(u)}`}
            onClick={() => setPendingDelete({ name: displayName(u), id: u.id })}
          />
        ) : null,
    },
  ];

  return (
    <>
      {error ? <p role="alert" className="tlr-admin-error">{error}</p> : null}
      {actionData?.error && !addOpen ? (
        <p role="alert" className="tlr-admin-error">{actionData.error}</p>
      ) : null}

      <Table
        columns={columns}
        rows={users}
        rowKey={(u) => u.id}
        searchable
        countUnit="user"
        emptyMessage="No users yet."
        addLabel={canManage ? "User" : undefined}
        onAdd={canManage ? () => setAddOpen(true) : undefined}
      />

      {canManage ? (
        <SidePanel open={addOpen} onClose={() => setAddOpen(false)} title="New user">
          {actionData?.error ? (
            <p role="alert" className="tlr-admin-error">{actionData.error}</p>
          ) : null}
          {/* No confirmation email and no first-login password step exist — the new person
              gets in through "Forgot password?" on the sign-in page (ADR-0027). The line
              used to say "set password at first /workbench login", a flow that was never
              built, so the first person a client added was locked out (Jony, 0011 #2). */}
          <p className="tlr-panel-intro">
            No email is sent. They sign in with “Forgot password?”
          </p>
          <Form method="post">
            <input type="hidden" name="intent" value="create" />
            {/* wide, not medium — this form's fields show FieldError messages
                (absolutely positioned, PQ-12); medium's gap is too tight to
                clear an error line before the next field's label, so it
                crowds (same reasoning login.tsx's form already applies —
                canon: any Stack wrapping FieldError-bearing fields uses
                "wide"). */}
            <Stack gap="wide">
              <TextInput label="First name" {...createForm.field("first_name")} required placeholder="Jamie" />
              <TextInput label="Last name" {...createForm.field("last_name")} required placeholder="Rivera" />
              <TextInput
                label="Email"
                type="email"
                {...createForm.field("email")}
                required
                placeholder="jamie@example.com"
              />
              <Select label="Role" {...createForm.field("role")} options={roleOptions} />
              <div className="tlr-admin-actions">
                <Button type="submit" disabled={!createForm.dirty || !createForm.isValid}>
                  Create user
                </Button>
              </div>
            </Stack>
          </Form>
        </SidePanel>
      ) : null}

      {/* Remove-user confirmation (D-04) — replaces native confirm(); posts the delete
          intent via the route action. */}
      <ConfirmModal
        open={pendingDelete !== null}
        title={pendingDelete ? `Remove ${pendingDelete.name} as a user?` : "Remove user?"}
        message="This can't be undone."
        destructive
        confirmLabel="Remove"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) submit({ intent: "delete", id: pendingDelete.id }, { method: "post" });
          setPendingDelete(null);
        }}
      />
    </>
  );
}
