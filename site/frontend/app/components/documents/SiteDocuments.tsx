import { useRef, useState } from "react";

import { formatBytes } from "../../lib/format-bytes";
import {
  deleteDocument,
  uploadDocument,
  type DocumentReferrer,
  type SiteDocument,
} from "../../lib/site-documents";
import { ListThumb } from "../ListThumb";
import {
  Button,
  ConfirmModal,
  DeleteButton,
  SidePanel,
  Stack,
  Table,
  TextInput,
  type TableColumn,
} from "../primitives";
import s from "./SiteDocuments.module.scss";

// BACKLOG-0155 — the Documents surface: a PDF a page links to, with an address that survives
// every rebuild. Upload one, copy its address into a page's link, delete it once nothing links
// it (the server refuses while something does, and names what).
//
// ADR-0105 — Content → Documents, a list like its four siblings: the Table primitive with the
// count, search and the standard "+Document" add control, the create form in a SidePanel (the
// ADR-0031 gesture Pages and Tags use), each row led by its file type (no preview pipeline — a
// PDF has no picture of its own here). Every capability of the old row list stays: upload with
// an optional address name and title, the address, the size, Download, delete-with-confirm and
// the refusal that names the pages still linking it.

interface Props {
  initial: SiteDocument[];
}

export function SiteDocuments({ initial }: Props) {
  const [docs, setDocs] = useState<SiteDocument[]>(initial);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [referrers, setReferrers] = useState<DocumentReferrer[]>([]);
  const [pending, setPending] = useState<SiteDocument | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function upload(file: File) {
    setBusy(true);
    setReferrers([]);
    const r = await uploadDocument(file, name, title);
    setBusy(false);
    setMessage(r.message);
    if (r.ok && r.value) {
      setDocs((d) => [r.value as SiteDocument, ...d]);
      setName("");
      setTitle("");
      // The panel closes on success, so the confirmation reads under the list it changed; a
      // refusal keeps the panel open with its reason beside the form that caused it.
      setAddOpen(false);
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  async function remove(doc: SiteDocument) {
    setPending(null);
    const r = await deleteDocument(doc.id);
    setMessage(r.ok ? `Deleted ${doc.url}.` : r.message);
    setReferrers(r.referrers ?? []);
    if (r.ok) setDocs((d) => d.filter((x) => x.id !== doc.id));
  }

  const columns: TableColumn<SiteDocument>[] = [
    {
      key: "title",
      header: "Title",
      sortable: true,
      width: "270px",
      accessor: (d) => d.title || d.name,
      cell: (d) => (
        <span>
          <ListThumb fileType="PDF" />
          <span className="tlr-page-title">{d.title || d.name}</span>
        </span>
      ),
    },
    {
      key: "actions",
      header: "",
      cell: (d) => (
        <div className="tlr-admin-row-actions">
          <Button variant="text" href={d.url}>
            Download
          </Button>
        </div>
      ),
    },
    {
      key: "url",
      header: "Address",
      sortable: true,
      accessor: (d) => d.url,
      cell: (d) => <code>{d.url}</code>,
    },
    {
      key: "size_bytes",
      header: "Size",
      sortable: true,
      accessor: (d) => d.size_bytes,
      cell: (d) => formatBytes(d.size_bytes),
    },
    {
      key: "delete",
      header: "",
      cell: (d) => <DeleteButton label={`Delete ${d.title || d.name}`} onClick={() => setPending(d)} />,
    },
  ];

  // One status line, wherever the reader is looking: in the panel while it is open, else above
  // the list. Never both — a second live region would say the same thing twice.
  const status = message ? (
    <p className={s.message} role="status">
      {message}
    </p>
  ) : null;

  return (
    <>
      {addOpen ? null : status}
      {referrers.length > 0 ? (
        <ul>
          {referrers.map((r) => (
            <li key={`${r.label}${r.href}`}>
              <a href={r.href}>{r.label}</a>
            </li>
          ))}
        </ul>
      ) : null}

      <Table
        columns={columns}
        rows={docs}
        rowKey={(d) => d.id}
        searchable
        countUnit="document"
        emptyMessage="No documents yet."
        addLabel="Document"
        onAdd={() => {
          setMessage(null);
          setAddOpen(true);
        }}
      />

      <SidePanel open={addOpen} onClose={() => setAddOpen(false)} title="New document">
        <Stack gap="medium">
          <p className="tlr-admin-hint">
            A PDF your pages link to. Visitors download it.
          </p>
          <p id="document-name-hint" className="tlr-admin-hint">
            Becomes <code>/api/documents/name.pdf</code>. Blank uses the file name.
          </p>
          <div className={s.form}>
            <TextInput
              label="Address name (optional)"
              id="document-name"
              value={name}
              onChange={setName}
              placeholder="speaker-kit"
              describedBy="document-name-hint"
            />
            <TextInput label="Title (optional)" id="document-title" value={title} onChange={setTitle} />
            <label className={s.fileTrigger} aria-disabled={busy || undefined}>
              {busy ? "Uploading…" : "Upload PDF"}
              <input
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                className={s.fileInput}
                disabled={busy}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  if (f) void upload(f);
                }}
              />
            </label>
          </div>
          {addOpen ? status : null}
        </Stack>
      </SidePanel>

      <ConfirmModal
        open={pending !== null}
        title="Delete this document?"
        message={pending ? `${pending.url} will stop working. This cannot be undone.` : undefined}
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (pending) void remove(pending);
        }}
        onCancel={() => setPending(null)}
      />
    </>
  );
}
