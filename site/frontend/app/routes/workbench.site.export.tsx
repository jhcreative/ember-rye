import { SiteExport } from "../components/SiteExport";

// Site → Export (PORT-04), the last tab of the Site row (John, 2026-09-18). It was a SeamBand
// sliding in from the right; the reason it was behind a seam holds unchanged as a tab —
// nothing here is saved, something LEAVES THE BUILDING (two passphrases, irreversible), so it
// must never sit in the reading path of a routine visit to change a phone number. A tab is
// the same one deliberate gesture away. SiteExport keeps its own component and its own
// local state — it shares no field with the settings form and cannot make it look dirty.
export function meta() {
  return [{ title: "Workbench · Site · Export" }];
}

export default function EditorSiteExportTab() {
  return (
    <div className="tlr-site-pane--export">
      <SiteExport />
    </div>
  );
}
