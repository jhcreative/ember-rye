import { useId, useRef, useState } from "react";
import {
  ItemPanel,
  Label,
  MediaTileGrid,
  Segmented,
  SidePanel,
  TextInput,
  useImagePicker,
  type MediaTile,
} from "../primitives";
import { moveIndex } from "../primitives/media-tile-math";
import { responsiveSrc } from "../../lib/media-url";
import { MAX_VIDEO_TITLE_LEN, showsTitle, withEditDate } from "../../lib/section/video";
import { CapHint } from "./VideoFieldHints";
import { VideoCoverFrame } from "./VideoCoverFrame";
import { VideoFields } from "./VideoFields";
import {
  MAX_FILMS_PER_GALLERY,
  emptyFilm,
  filmFlag,
  rekeyByIds,
  type VideoAspect,
  type VideoGalleryBlock,
  type VideoGalleryFilm,
} from "../../lib/section/video-gallery";

// VideoGalleryEditor (BACKLOG-0393; cover-first since BACKLOG-0432) — a strip of YouTube films, one
// aspect for all of them.
//
// THE BLOCK IS ITS PUBLISHED COMPOSITION, AND NOTHING ELSE (PQ-23; John 2026-10-16: "make workbench
// representation cover image based, with side panel offering all the configs"). The gallery's
// title, then its films as cover tiles (the shared MediaTileGrid, BACKLOG-0434), each tile the film
// as it publishes: its own cover, else the gallery's, else YouTube's poster (16:9) or the black
// stage (9:16). Two util links ride the title row (PQ-28): **+ Film** and **Settings**.
//
//   a tile    → the Film panel (ItemPanel): the film as it publishes, Change / Clear cover, Move to
//               top / up / down, Remove; then VideoFields, full width: the link, the title, the
//               caption, the description and the upload date (BACKLOG-0396).
//   Settings  → the Gallery panel: the layout (Slides | Grid, BACKLOG-0433), the aspect, the title
//               and the cover for every film; the tiles take the layout, so the preview follows.
//   + Film    → an empty film, its panel open at once with the link focused; at twelve it gives
//               way to the cap line (AC-7: the editor stops before the save does).
//   a drag    → the film's new place (the grid's own gesture; Move is the keyboard's).
//
// It used to stack every control under the strip in one 480px column, so changing film 5's
// caption meant scrolling down to its card and back up to see it (John: "scrolling down and back
// up is annoying"). Now nothing stacks under the preview, and the panel keeps the film in view.
//
// Films keep their authored order (PQ-29's exemption: the order IS the content). A film without a
// valid link, a description or an upload date carries a flag on its tile ("Link needed",
// "Description needed") and is held out of the PUT until it has them (PQ-21). A film that saves but
// states no VideoObject is flagged too, in the same red ("No title: not in search", BACKLOG-0447).

const ASPECTS = [
  { value: "16:9" as const, label: "16:9" },
  { value: "9:16" as const, label: "9:16 (Shorts)" },
];
// BACKLOG-0433: the rail or a grid, in the image gallery's own words ("Slides", "Grid").
const LAYOUTS = [
  { value: "slide" as const, label: "Slides" },
  { value: "grid" as const, label: "Grid" },
];

/** A film's name in a sentence and in its controls' names: its title, else its place. */
const filmName = (film: VideoGalleryFilm, i: number) => (film.title ?? "").trim() || `film ${i + 1}`;

export function VideoGalleryEditor({
  block,
  onChange,
}: {
  block: VideoGalleryBlock;
  onChange: (block: VideoGalleryBlock) => void;
}) {
  const uid = useId();
  const pickImage = useImagePicker();
  const aspect: VideoAspect = block.aspect === "9:16" ? "9:16" : "16:9";
  const layout = block.layout === "grid" ? "grid" : "slide";
  const films = Array.isArray(block.items) ? block.items : [];
  const galleryCover = (block.cover_media_id ?? "").trim();
  const title = (block.title ?? "").trim();

  // Films carry no ids, so each is known by a client-side key that moves WITH it through a
  // reorder and a removal: the open panel stays on its film, and a half-typed link never passes
  // to a neighbour. Re-seeded if the list changes underneath (the save toast's Undo).
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  // The ids the keys were last matched to: an Undo that keeps the count but reorders or swaps
  // films changes these, and the keys must follow, or the open panel shows the wrong film (review
  // L-3). The editor's own moves and removals keep them in step (setFilms), so they never re-seed.
  const keyedIds = useRef<string[]>([]);
  const ids = films.map((f) => f.youtube_id ?? "");
  if (keys.current.length !== films.length || ids.some((id, i) => id !== keyedIds.current[i])) {
    keys.current = rekeyByIds(keyedIds.current, keys.current, ids, () => nextKey.current++);
    keyedIds.current = ids;
  }
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [focusKey, setFocusKey] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const openAt = openKey === null ? -1 : keys.current.indexOf(openKey);
  const open = openAt >= 0 ? films[openAt] : undefined;

  const setFilms = (items: VideoGalleryFilm[], order: number[]) => {
    keys.current = order;
    keyedIds.current = items.map((f) => f.youtube_id ?? "");
    onChange({ ...block, items });
  };
  // An edit to a film dates it if it has no date yet (a film stored before 1.1.1): from then on it
  // is a changed film and needs a description to save (0396, 2026-10-17).
  const patchFilm = (i: number, patch: Partial<VideoGalleryFilm>) =>
    // The author's own link edit keeps the film's key (setFilms records its new id).
    setFilms(
      films.map((f, j) => (j === i ? { ...f, ...withEditDate(f, patch) } : f)),
      keys.current,
    );
  const move = (from: number, to: number) =>
    setFilms(moveIndex(films, from, to), moveIndex(keys.current, from, to));

  async function pickCover(current: string): Promise<string | null> {
    const r = await pickImage({ metadata: "none", title: "Cover", initial: { media_id: current || undefined } });
    return r?.media_id ?? null;
  }

  function addFilm() {
    const key = nextKey.current++;
    setFilms([...films, emptyFilm()], [...keys.current, key]);
    setFocusKey(key);
    setOpenKey(key);
  }

  const tiles: MediaTile[] = films.map((film, i) => {
    const name = filmName(film, i);
    const filmTitle = (film.title ?? "").trim();
    return {
      key: keys.current[i],
      index: i,
      label: filmTitle ? `Edit film: ${filmTitle}` : `Edit film ${i + 1}`,
      name,
      // The tile prints what the page prints (PQ-23): no title under it when the switch is off.
      title: showsTitle(film) ? filmTitle : undefined,
      // Red for a hold and for a film search won't list (BACKLOG-0447 AC-2): the words say which.
      flag: filmFlag(film),
      media: (
        <VideoCoverFrame
          youtubeId={film.youtube_id}
          cover={(film.cover_media_id ?? "").trim() || galleryCover}
          aspect={aspect}
          title={filmTitle}
          size="tile"
        />
      ),
    };
  });

  const openCover = (open?.cover_media_id ?? "").trim();

  return (
    <div className="tlr-video-gallery-editor" role="group" aria-label="Video gallery">
      <div className="tlr-video-gallery-editor-head">
        {title ? <h2 className="tlr-video-gallery-title">{title}</h2> : null}
        {films.length < MAX_FILMS_PER_GALLERY ? (
          <button type="button" className="tlr-image-block-replace" onClick={addFilm}>
            + Film
          </button>
        ) : (
          <span className="tlr-admin-hint">A gallery holds {MAX_FILMS_PER_GALLERY} films.</span>
        )}
        <button
          type="button"
          className="tlr-image-block-replace"
          aria-haspopup="dialog"
          onClick={() => setSettingsOpen(true)}
        >
          Settings
        </button>
      </div>
      <MediaTileGrid
        tiles={tiles}
        label="Films"
        layout={layout === "grid" ? "grid" : "rail"}
        aspect={aspect}
        onOpen={(i) => setOpenKey(keys.current[i])}
        onReorder={move}
      />

      <ItemPanel
        open={open !== undefined}
        onClose={() => {
          setOpenKey(null);
          setFocusKey(null);
        }}
        title="Film"
        preview={
          open ? (
            <VideoCoverFrame
              youtubeId={open.youtube_id}
              cover={openCover || galleryCover}
              aspect={aspect}
              title={(open.title ?? "").trim()}
              size="panel"
            />
          ) : null
        }
        change={{
          label: openCover ? "Change cover" : "Add a cover",
          onClick: () => {
            const at = openAt;
            void pickCover(openCover).then((id) => id && patchFilm(at, { cover_media_id: id }));
          },
        }}
        clear={openCover ? { label: "Clear cover", onClick: () => patchFilm(openAt, { cover_media_id: null }) } : null}
        order={open ? { position: openAt, count: films.length, onMove: (to) => move(openAt, to) } : undefined}
        remove={
          open
            ? {
                label: `Remove ${filmName(open, openAt)}`,
                onClick: () => {
                  setFilms(
                    films.filter((_, j) => j !== openAt),
                    keys.current.filter((_, j) => j !== openAt),
                  );
                  setOpenKey(null);
                },
              }
            : undefined
        }
      >
        {open && openKey !== null ? (
          <VideoFields
            key={openKey}
            value={open}
            focusLink={focusKey === openKey}
            onChange={(patch) => patchFilm(openAt, patch)}
            titlePlaceholder="The film's name, for search and the play button"
            captionPlaceholder="Shown under the film"
            showTitleLabel="Show the title under the film"
          />
        ) : null}
      </ItemPanel>

      <SidePanel open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Gallery">
        <div className="tlr-video-gallery-settings">
          <Segmented
            label="Layout"
            options={LAYOUTS}
            value={layout}
            onChange={(next) => {
              // The rail is the default and stores no key (T-1): "Slides" removes it.
              const { layout: _was, ...rest } = block;
              onChange(next === "grid" ? { ...rest, layout: "grid" } : rest);
            }}
          />
          <Segmented
            label="Aspect"
            options={ASPECTS}
            value={aspect}
            onChange={(next) => onChange({ ...block, aspect: next })}
          />
          <TextInput
            id={`${uid}-title`}
            label="Title"
            value={block.title ?? ""}
            onChange={(next) => onChange({ ...block, title: next || null })}
            placeholder="Shown above the films"
            maxLength={MAX_VIDEO_TITLE_LEN}
          />
          <CapHint value={block.title} max={MAX_VIDEO_TITLE_LEN} noun="gallery title" />
          <div className="tlr-video-gallery-settings-cover">
            <Label>Cover for every film</Label>
            {galleryCover ? (
              <img className="tlr-video-gallery-settings-thumb" src={responsiveSrc(galleryCover, 300)} alt="" />
            ) : null}
            <div className="tlr-video-cover-controls">
              <button
                type="button"
                className="tlr-image-block-replace"
                onClick={() =>
                  void pickCover(galleryCover).then((id) => id && onChange({ ...block, cover_media_id: id }))
                }
              >
                {galleryCover ? "Change cover" : "Add a cover"}
              </button>
              {galleryCover ? (
                <button
                  type="button"
                  className="tlr-image-block-replace"
                  onClick={() => onChange({ ...block, cover_media_id: null })}
                >
                  Clear cover
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </SidePanel>
    </div>
  );
}
