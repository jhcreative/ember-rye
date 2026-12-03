#!/usr/bin/env bash
# apply-alteration.sh — put a site-wide CSS/JS layer on this RUNNING instance (ALT-02 AC-2).
#
# Usage:
#   ./scripts/apply-alteration.sh --css site.scss
#   ./scripts/apply-alteration.sh --css site.scss --js site.js
#   ./scripts/apply-alteration.sh --js site.js
#
# WHY THIS EXISTS, and it is not convenience.
#
# The scaffold's --site-css is the front door for a site that does not exist yet. This is the
# front door for one that does. ALT-00 D5 sets the condition plainly: **the sanctioned path has
# to be cheaper than the unsanctioned one at the moment of writing it**, not merely more
# correct. Without this, every later tweak to a live client site costs a full re-scaffold — and
# under deadline somebody will instead edit app.scss inside the instance tree, which the next
# rebuild deletes by construction. A mechanism that is right and slow loses to a file-tree edit
# every time, and then the rebuild eats the work. That is the exact failure ALT-00 was filed to
# close, reintroduced at the input.
#
# What you get by using this instead: the layer becomes an `alterations` row, so it travels in
# the export, shows in the Alterations ledger with its authorship date, and is compared by
# `verify` at the next cutover. An app.scss edit has none of those properties and no way to
# acquire them.
#
# WHERE THE SCSS IS COMPILED, and why not here: inside the FRONTEND container, which already
# carries dart-sass as a runtime dependency for page-scope code. The instance has no scaffold
# and no Tailor checkout, so there is no other compiler on the box — and standing one up would
# be a second implementation of a thing that already exists three feet away. Compiling in the
# frontend image also means the layer is built against the SAME token tree this site renders
# with, so `@use "tokens"` resolves to this client's own taste rather than to house values.
#
# RE-RUNNING IS SAFE. A byte-identical file writes nothing at all — `authored_at` is half of
# what `verify` compares, and moving it when nothing moved would make every instance built from
# this one report `changed` against a site that had not changed.
#
# PUBLIC ROUTES ONLY (ADR-0076). /login and /workbench are outside the alteration system
# entirely; no layer applied here can reach them, and that is structural, not a setting.
#
# THE AUTHORED SOURCE TRAVELS NOW, not just the compiled buffer (ADR-0089). `source` carries
# `css_text`/`js_text` alongside the basename, so a rebuilt instance can materialize the real
# `.scss`/`.js` back to disk (`core/materialize_alteration_source.py`) instead of needing it
# hand-copied — the exact gap `johnhiemstra-com-v5`'s rebuild hit (weak-spots audit #8).
#
# THIS RUN VERIFIES ITSELF (GATE-01, ADR-0089). Every apply that actually changes something is
# followed by an in-container fetch of `/` from the frontend service — never the public URL,
# same reasoning as `set-admin-password.sh`'s verify step: no dependency on DNS/TLS/host-port
# mapping. This is a liveness check, not a regression suite — it catches "the layer broke page
# rendering," nothing finer-grained. Scoped deliberately; see ADR-0089 for what's left undone.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTANCE="$(cd "$HERE/.." && pwd)"
cd "$INSTANCE"

COMPOSE=(docker compose)
[ -f docker-compose.local.yml ] && COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.local.yml)

CSS_SRC="" ; JS_SRC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --css) CSS_SRC="${2:?--css needs a path}"; shift 2 ;;
    --js)  JS_SRC="${2:?--js needs a path}";  shift 2 ;;
    -h|--help) sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "error: unknown argument '$1'" >&2; exit 2 ;;
  esac
done

die() { echo "error: $*" >&2; exit 2; }
[ -n "$CSS_SRC$JS_SRC" ] || die "pass --css and/or --js. Nothing to apply."

for f in "$CSS_SRC" "$JS_SRC"; do
  [ -z "$f" ] || [ -f "$f" ] || die "\"$f\" does not exist."
done
case "${CSS_SRC##*.}" in
  scss|css|"") : ;;
  *) die "--css expects .scss or .css, got \"${CSS_SRC##*.}\"" ;;
esac
if [ -n "$JS_SRC" ] && [ "${JS_SRC##*.}" != "js" ]; then
  die "--js expects .js, got \"${JS_SRC##*.}\""
fi

FE="$("${COMPOSE[@]}" ps -q frontend)"
BE="$("${COMPOSE[@]}" ps -q backend)"
[ -n "$FE" ] && [ -n "$BE" ] || die "this instance is not running — start it with \`docker compose up -d\` first."

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

# ── Compile ──────────────────────────────────────────────────────────────────
CSS=""
if [ -n "$CSS_SRC" ]; then
  if [ "${CSS_SRC##*.}" = "css" ]; then
    CSS="$(cat "$CSS_SRC")"
  else
    docker cp "$CSS_SRC" "$FE:/tmp/site-layer.scss" >/dev/null

    # THE TOKEN TREE — where `@use "tokens"` resolves. It is this SITE'S tree (its own
    # `_taste-generated.scss`, the client's resolved rhythm, not the house values); that is the
    # whole reason the compile is worth doing here rather than accepting plain CSS.
    #
    # 1. The running image's own copy, /app/app/styles (BACKLOG-0311, Tailor ≥ 1.0.1). Preferred:
    #    it is the tree the running build was made from, and it is the only copy on a deployed box,
    #    whose /srv/<slug> holds compose, Caddyfile, .env and scripts/ — no source tree. Before
    #    1.0.1 the runtime image never carried it, and every .scss apply on a box died here.
    # 2. This host's instance directory (an image older than 1.0.1, run from a local scaffold),
    #    shipped into the container.
    if "${COMPOSE[@]}" exec -T frontend test -f /app/app/styles/tokens/_index.scss </dev/null; then
      STYLES=/app/app/styles
    elif [ -d "$INSTANCE/frontend/app/styles" ]; then
      docker cp "$INSTANCE/frontend/app/styles" "$FE:/tmp/tlr-styles" >/dev/null
      STYLES=/tmp/tlr-styles
    else
      die "this image carries no app/styles (Tailor < 1.0.1) and there is no frontend/app/styles here — cannot resolve @use \"tokens\". Pass a plain .css file, or rebuild the image on Tailor ≥ 1.0.1."
    fi

    # style/charset pinned, not defaulted: the output feeds an alteration fingerprint and must
    # not move because a future sass changed a default. Same flags the scaffold emitter uses,
    # so a layer applied here and the same layer passed to `--site-css` compile identically.
    CSS="$("${COMPOSE[@]}" exec -T -e TLR_STYLES="$STYLES" frontend node -e '
      const sass = require("sass");
      const fs = require("fs");
      try {
        const out = sass.compileString(fs.readFileSync("/tmp/site-layer.scss", "utf8"), {
          loadPaths: [process.env.TLR_STYLES, "/tmp"],
          style: "expanded",
          charset: false,
        });
        process.stdout.write(out.css);
      } catch (e) {
        process.stderr.write(String(e.message || e));
        process.exit(3);
      }
    ')" || die "\"$(basename "$CSS_SRC")\" did not compile — see the sass error above."
  fi
fi

JS=""
[ -z "$JS_SRC" ] || JS="$(cat "$JS_SRC")"

# ── Record ───────────────────────────────────────────────────────────────────
# `source` is provenance and is excluded from the fingerprint by the backend, so re-applying
# the same content from a renamed file is still `unchanged` — `css_text`/`js_text` sit under
# the same excluded key for the same reason (ADR-0089): the AUTHORED text is provenance too,
# not a fact about what renders (the compiled `css`/`js` buffers already say that).
CSS="$CSS" JS="$JS" \
CSS_NAME="$([ -n "$CSS_SRC" ] && basename "$CSS_SRC" || echo "")" \
JS_NAME="$([ -n "$JS_SRC" ] && basename "$JS_SRC" || echo "")" \
CSS_TEXT="$([ -n "$CSS_SRC" ] && cat "$CSS_SRC" || echo "")" \
JS_TEXT="$([ -n "$JS_SRC" ] && cat "$JS_SRC" || echo "")" \
python3 -c '
import json, os
# Only the halves given are sent. The layer is ONE row with two buffers; sending `"js": ""`
# for a half this call was not given erased a JS layer on every CSS-only apply (2026-09-22).
# The backend keeps an omitted half from the row it is replacing.
rec, src = {}, {}
if os.environ["CSS_NAME"]:
    rec["css"] = os.environ["CSS"]
    src["css"] = os.environ["CSS_NAME"]
    src["css_text"] = os.environ["CSS_TEXT"]
if os.environ["JS_NAME"]:
    rec["js"] = os.environ["JS"]
    src["js"] = os.environ["JS_NAME"]
    src["js_text"] = os.environ["JS_TEXT"]
rec["source"] = src
print(json.dumps(rec, indent=2))
' > "$WORK/site-layer.json"

docker cp "$WORK/site-layer.json" "$BE:/tmp/site-layer.json" >/dev/null
APPLY_OUTPUT="$("${COMPOSE[@]}" exec -T backend python -m core.site_alteration \
  --record /tmp/site-layer.json --origin "operator")"
echo "$APPLY_OUTPUT"

# ── Verify (GATE-01) ─────────────────────────────────────────────────────────
if echo "$APPLY_OUTPUT" | grep -q "source-updated"; then
  echo
  echo "Source updated, output unchanged — the row now carries the file you edited (BACKLOG-0140);"
  echo "nothing to verify, because nothing that renders moved."
elif echo "$APPLY_OUTPUT" | grep -q "unchanged"; then
  echo
  echo "No verification needed — nothing changed."
else
  echo
  echo "Verifying: fetching / from the frontend service (in-container, not the public URL)..."
  STATUS="$("${COMPOSE[@]}" exec -T frontend node -e '
    const http = require("http");
    const req = http.get("http://localhost:3000/", (res) => {
      process.stdout.write(String(res.statusCode));
      res.resume();
    });
    req.on("error", () => { process.stdout.write("0"); });
    req.setTimeout(10000, () => { req.destroy(); process.stdout.write("0"); });
  ')"
  if [ "$STATUS" != "200" ]; then
    echo "WARNING: / returned \"$STATUS\" after this alteration was applied." >&2
    echo "The new content is LIVE despite this — apply-alteration does not auto-revert." >&2
    echo "Fix it, or re-apply the PREVIOUS file (a byte-identical re-apply is a no-op 'unchanged'" >&2
    echo "the run before this one already proved out, so it is a safe revert)." >&2
    exit 1
  fi
  echo "Verified: / returns 200."
fi

echo
echo "Live now — no rebuild needed. The next request to any PUBLIC route serves it."
echo "Ledger: /workbench/alterations    (never /login or /workbench itself — ADR-0076)"
