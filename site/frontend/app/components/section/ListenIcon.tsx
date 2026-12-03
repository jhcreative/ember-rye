import { createElement } from "react";
import {
  LISTEN_ICON_CLASS,
  LISTEN_ICON_ELEMENTS,
  LISTEN_ICON_STROKE_WIDTH,
  LISTEN_ICON_VIEWBOX,
  type ListenPlatform,
} from "../../lib/listen-platforms";

// The editor's listen icon (BACKLOG-0310) — the React half of `platformIconSvg`. It draws the
// SAME element table (lib/listen-platforms), with the same root attributes in the same order,
// so `renderToStaticMarkup(<ListenIcon …/>)` is byte-for-byte the string the public page
// carries (pinned in listen-platforms.test.ts). Decorative: the button's label names the
// platform, so the icon is aria-hidden.
export function ListenIcon({ platform }: { platform: ListenPlatform }) {
  return (
    <svg
      className={LISTEN_ICON_CLASS}
      viewBox={LISTEN_ICON_VIEWBOX}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={LISTEN_ICON_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {LISTEN_ICON_ELEMENTS[platform].map(({ tag, ...attrs }, i) =>
        createElement(tag, { key: i, ...attrs }),
      )}
    </svg>
  );
}
