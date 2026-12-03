// Client-side feed-video facade enhancer (D-14). Mirrors the YouTube facade
// (video-facade-enhance): the poster + play <button> are fully server-rendered (defaultFeedCard)
// and contact NOTHING third-party at rest. A CLICK swaps the button for an inline
// <video controls autoplay> — and only then does the third-party mp4 load, allowed by the CSP
// `media-src 'self' https:`. Loaded lazily from PageView (gated on the markup), like the other
// enhancers, so it adds zero weight to video-less pages (BP-3).
//
// SECURITY (Orly BP-6): the video URL was https-vetted server-side (safeHref) before it reached
// `data-video-src`; we re-check the https scheme HERE before assigning it to a <video> src —
// never hand an unchecked value to the element. A plain media element: no script, no frame, no
// storage access — the SAME third-party posture a feed <img> already carries. Nothing loads
// until the explicit click.
//
// enhanceFeedVideos(root) returns a cleanup that removes every listener it added, so PageView
// can re-run it per client navigation without leaking.

export function enhanceFeedVideos(root: ParentNode = document): () => void {
  const buttons = Array.from(
    root.querySelectorAll<HTMLButtonElement>(".tlr-feed-video-play[data-video-src]"),
  );
  if (buttons.length === 0) return () => {};

  const cleanups: Array<() => void> = [];

  for (const btn of buttons) {
    const src = btn.dataset.videoSrc ?? "";
    if (!/^https:\/\//i.test(src)) continue; // https-only gate (defence in depth beyond safeHref)
    const poster = btn.dataset.poster ?? "";

    const load = () => {
      const frame = btn.parentElement; // .tlr-feed-video
      if (!frame) return;

      const video = document.createElement("video");
      video.className = "tlr-feed-video-el";
      video.src = src;
      if (poster) video.poster = poster;
      video.controls = true;
      video.autoplay = true; // the click that loaded the player also starts it — one gesture
      video.setAttribute("playsinline", ""); // iOS: play in place, not fullscreen takeover

      // Replace the button with the player in place; move focus into it so a keyboard user
      // who pressed the button lands on the now-focusable player.
      frame.replaceChildren(video);
      video.focus?.();
    };

    // A real <button>, so Enter/Space activate it natively → this click handler fires.
    btn.addEventListener("click", load);
    cleanups.push(() => btn.removeEventListener("click", load));
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}
