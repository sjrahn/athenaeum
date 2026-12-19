# Athenaeum inspector

Run `ath serve --open` in an instance. Keep the terminal open while browsing. Use
`--port 0` to start another session alongside the first. The connection panel lists
the instance and its stores, refreshes the catalogue and accepts a link from a different
local session. A web request cannot set the checkout, host directory or store path.

Search by title, filename, MIME type, hash prefix or `ath://` address. Filters can include
nested names and recorded readings. Select **Artifact** for the source, **Record** for
the rendered record and **YAML** for its source. For a record spanning several layers,
the inspector labels the merged view and shows its canonical YAML.

## Inspect a selection

| Material | Interaction |
| --- | --- |
| Audio or video | Pick the track, drag the handles or Shift-drag an interval, then play or loop it. |
| Image or video | Choose **Draw region** and drag on the frame. Move or resize the box. |
| PDF | Choose a page, select a line or word, or draw a box to inspect the text inside. |
| HTML or text | Select a block or select text in the source to locate the corresponding bytes. |
| CSV or TSV | Select a column, row or cell. Row and column numbers start at zero. |
| Mail or archive | Follow a member path and explore the enclosed material. |

Copy the resulting `ath://` address for a reader command or a citation. Page numbers
start at one. Byte and time intervals include the start and exclude the end. Bookmarks
and selections live in the tab. Copy anything you want to keep before leaving it.

## Local reads

The browser has one HTML response with its JavaScript, CSS, PDF renderer and license notices.
The application fetches summaries, records, YAML, display previews and originals from the
session URL. The generic HTML contains no catalogue, record, store credentials or originals.
The host can display a record even when its store is offline. Locating a copy by size and
path during discovery is separate from verifying the BLAKE3 digest when opening the file.

The inspector reads local, managed copies. It never invokes a remote store driver. On hosts
with FFmpeg and Poppler's `pdftoppm` on PATH it can also generate thumbnails, filmstrips,
waveforms and PDF posters. Codec support for playback depends on the browser. The inspector
displays HTML as inert content. It delegates nested extraction and hash verification to the
same engine and custody code used by the CLI.

The server rechecks record files and store configuration. It holds disposable summaries,
verified handles and display previews in memory. Nested extraction can use temporary files.
The visible browser checks for changes every 20 seconds and when focus returns. Use the
refresh button for an immediate check. A new session has a new link. Browser history or
downloaded files can contain private material.

## Packaging and tests

`src/client.ts` uses a Bun macro to bundle `web/` at compile time. The browser and native CLI
load the same PDFium build. The embedded client needs no external scripts, asset directory
or separate runtime. The ordinary `bun run build` command includes the inspector. An uncompiled
checkout builds the UI on first use.

From the `ath` workspace, run these commands after `bun install --frozen-lockfile`.

- `bun run check` includes route isolation, changes to bindings, corruption, verified ranges,
  segment addresses and the existing JSON API.
- `bun run test:inspector` compiles a native CLI, builds both regression instances and a
  disposable library from the exemplars, and compares API responses to their underlying files.
- `bun run test:inspector --webkit` adds the macOS WebKit interaction and layout checks.
  These use the system Cocoa and WebKit frameworks, Clang, FFmpeg and Poppler.
  They pass requests to the same CLI router through a pipe. Listener coverage lives in
  `test/export.test.ts`.

The vendored browser decoders are fflate 0.8.2 (MIT) and the Zstandard decoder distributed
with Three.js. Their license texts are in `vendor/` and accompany the single-file client.
