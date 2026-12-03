// Images › Images (route: /workbench/:slug/media/images) — the second of the Images tab's two
// secondary tabs (v0.9.83 item 4; Galleries leads at /media). One component, two routes: the
// view is decided by which route rendered it, so each is deep-linkable and the bar lights the
// right tab.
import { MediaTab } from "./workbench.$slug.media";

export default function EditorMediaImagesTab() {
  return <MediaTab view="images" />;
}
