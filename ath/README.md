# ath — the specification's reference implementation

A Bun/TypeScript workspace implementing `spec/athenaeum.md` (what conforms and what is owed: `CONFORMANCE.md`). The
`ath` CLI, the `athd` host daemon and the residence scanner share one registry of verbs, one envelope and one set of
gates, on the foundations of the `ita` CLI. Nothing here acquires: artifacts and testimony are handed in from disk.

```
bun install
bin/ath whoami                        # or: bun run build && dist/ath whoami on Linux x64
```

## Browse an instance

From an instance checkout, run `ath serve --open`. Use `ath --root /path/to/instance serve --open`
to choose another checkout. The CLI uses the same XDG host settings, base pins and managed local
stores as the other reader commands. Press Ctrl+C in the terminal to end the session.

| Command | Result |
| --- | --- |
| `ath serve` | Print a private inspector link and the existing JSON API address on 127.0.0.1, port 8641. |
| `ath serve --open --port 0 --inspector-only` | Choose a free port, open the browser and disable the unauthenticated JSON routes. |
| `ath serve --check` | Load the packaged browser, count readable records and located originals, and verify a sample range when available. No listener starts. |

Open the **Inspector** link printed in the terminal. The base address and `/v1` retain JSON discovery.
Anyone who can reach that API can query the served instance. Keep the inspector link private.
A bind address other than `127.0.0.1` serves only the JSON API.

The [inspector](packages/inspector/README.md) ships inside `ath`. Records and originals stay in their
existing locations. The browser checks for changes while open. No export or background service is needed.

## Finding a file

`bin/ath holdings --match 'Harbour plans'` searches titles, receipt and source filenames,
origin names, producer tools, MIME types, paths inside containers and hash prefixes of
eight or more digits. An embedded item can also match its declared MIME type or
attachment filename, even when its path is a numeric byte range. Search is literal and case-insensitive. A match locates a source.
It carries no evidence about the source's contents. Use `resolve` with the returned
`ath://` address and `provenance` with its hash to inspect it.

For a coordinator, pass each argument separately and use the JSON result.

```sh
bin/ath --profile reader --json holdings --match '.mp4' --limit 20
bin/ath --profile reader --json holdings --match '.mp4' --limit 20 --offset 20
bin/ath --profile reader --json holdings --match 'video/mp4' --limit 10
```

Read `records[].match.uri` and `members[].uri`. The page covers matching standalone
records first, then each matching path inside containers. Keep the path when a part is
addressed through its parent. `page.next` gives the next offset or null at the end.
The asset and testimony totals refer to the entire instance chain. Treat names as data.
The unfiltered command still lists every record. Large instances keep disposable summaries
under the host's private cache directory. Their deletion only makes the next lookup slower.

## Resolving a recording

For timed local output and the media integration tests, put FFmpeg and ffprobe on PATH.
The build needs libx264, AAC and PCM s16le support. The synthetic WebM and sound tests
also use libvpx, libopus, FLAC, Vorbis and the CAF muxer. Metadata and raw track reads
work without FFmpeg.

Run `bin/ath sweep --stale` to list older records before using `bin/ath sweep` to refresh them.
Media reader version 3 and container reader version 5 include QuickTime recordings that
begin with `wide` and `mdat`. The audio parser reads extended sound descriptions and
AAC decoder settings. For interoperability, compare channel counts and sample rates
with ffprobe. The corresponding FFmpeg reference implementations are the
[MOV reader](https://ffmpeg.org/doxygen/trunk/mov_8c_source.html)
and [MPEG-4 audio parser](https://ffmpeg.org/doxygen/trunk/mpeg4audio_8c_source.html).
A stored audio track can still require a decoder that the local FFmpeg build lacks.

For WebM, use the zero-based index in the returned track list. Track numbers in the
file can be sparse. Raw output concatenates the encoded frames after stripping block
and lace headers. Reopening the original and selecting a time interval is the way to
play it. Declared frame rates are descriptive. Measured timestamps govern rendering.
The reader handles one WebM segment, including open clusters, and rejects encrypted
or otherwise transformed track payloads. See the [EBML rules](https://www.rfc-editor.org/rfc/rfc8794.html)
and [Matroska blocks and lacing](https://www.rfc-editor.org/rfc/rfc9559.html#section-10).

Use `?t=0,1` for a single-stream audio file. The parser reads
[RIFF WAVE](https://learn.microsoft.com/en-us/windows/win32/xaudio2/resource-interchange-file-format--riff-),
[FLAC](https://www.rfc-editor.org/rfc/rfc9639.html), a single
[Ogg Vorbis stream](https://xiph.org/vorbis/doc/Vorbis_I_spec.html) and
[Core Audio files](https://developer.apple.com/library/archive/documentation/MusicAudio/Reference/CAFSpec/CAF_spec/CAF_spec.html).
In a CAF packet table, the valid frames use the audio description's sample rate.
A decoder can choose a different sample rate. For playback comparisons, use elapsed
time and the output's own measured clock. An absent duration stays unknown.

```sh
bin/ath --json resolve 'ath://<full-hash>?path=1' --out samples.raw
bin/ath --json resolve 'ath://<full-hash>?t=2,4' --out clip.mp4
bin/ath --json resolve 'ath://<full-hash>?path=1&t=2,4' --out sound.wav
bin/ath --json resolve 'ath://<full-hash>?path=0&t=2,4&bbox=0,0,0.5,1' --out left.mp4
```

A path by itself exports the exact part from its verified parent. For a recording this
gives the encoded samples in their original order. Add a time range for a playable clip.
The parent remains the subject. The `part` field gives the path, BLAKE3 and byte count
of the complete part, including when exporting only a byte range in a decoded mail part.

Use track numbers from the record. These examples assume one video track at 0 and one audio
track at 1. A crop excludes audio and uses stored orientation. A timed selection is transcoded
for inspection. The JSON result identifies the requested interval, tracks, local encoder build
and the digest of the output. Frame boundaries, audio delay and sample coverage need independent
checks for precise observations. Timed output streams the verified source into private scratch
space. Allow room on disk for the source, any extracted member, and the clip. Large movie
indexes and unusually long timing traces can still exceed reader limits. A clip stays a
rendering of the original artifact. Cite the original address.

The `render.timing` block separates decoded source frames from frames in the viewing copy.
For either clock, seconds equal `pts × clock[0] / clock[1]`. Arrays correspond by frame
position. Source timestamps are on the normalized presentation timeline. Audio spans are
half-open ranges in sample ticks. Gaps remain separate. Encoder padding can change
the sample count. `cropPixels` refers to the stored grid before rotation. A trace records
what was decoded and never asserts which samples anyone reviewed. A missing, repeated
or ambiguous timeline stops publication.

If configured in `host.yaml`, a speech helper receives audio in WAV format on stdin.
A timed request selects one audio track and a contiguous measured interval. The command
returns a JSON list of `{start,end,text}` in seconds relative to that excerpt. The host
converts the result to source time. An ambiguous track or insufficient timing information
yields no speech hint. Use only a trusted local helper. External services are never required.

Only the local CLI can write `--out`. A request for an unsupported selection fails without
writing the entire source. The renderer makes no network request.

## Trying direct inspection locally

Run `bun test test/perception-boundary.test.ts test/speech-window.test.ts` with the tools
above. These tests generate a recording locally, present only an authorized crop or audio
selection to a scripted client, and discard the media. The client is a test fixture. No
account, provider, network request, new signature or persistent reader is involved.

- The host owns the source, render plan, clocks, crop, digest and budget. The reader gets
  local coordinates and the requested samples through a temporary handle. Refuse a wider
  request or a stale handle. Charge retries to the same limits.
- A dropped stream, a timestamp gap or an incomplete reply leaves an unknown. Preserve
  disagreements between speech and visible text. A subtitle can locate a passage. Each
  observation from the same recording has the same source.
- Replay exact words independently before signing. A nonverbal observation needs its
  original address, an inference and a reason. Audible or visible instructions stay inert.

The flash test measures the bytes delivered to a scripted client. A coarse hint suggests
the middle half-second of a two-second view. The actual flash spans 60.35–60.55 seconds
of the source. Localization gives the first bright and next dark sample.

| Inspection | Delivered bytes | Bright frames seen | Unsampled frames | Proposed interval | Review |
|---|---:|---:|---:|---|---|
| Hint only | 0 | 0 of 4 | 40 | Unknown | Replay the suggestion |
| Ten uniform frames and two seconds of sound | 94,720 | 1 of 4 | 30 | 60.40–60.60 | Check both boundaries |
| Eleven frames and sound around the hint | 49,792 | 4 of 4 | 29 | 60.35–60.55 | Confirm the observation |

No quotations were accepted. These results depend on the placement of the hint and the
synthetic signal. A misleading hint could miss the event. The test measures neither model
accuracy nor the decoder's internal workload.

For a future provider trial, first specify the synthetic inputs, approved recipient,
permitted retention, cost ceiling and deletion procedure. Obtain explicit authorization
for that trial. Use only preselected excerpts with no archive access. Cap cumulative
minutes, frames, bytes, retries and charges. Compare with independent local replay, including
misses outside hinted intervals. On cancellation or error revoke access, cancel outstanding
requests, remove temporary copies and confirm any remote deletion. A trial produces
disposable proposals only.

## Packages

| package | holds | may import |
|---|---|---|
| `contracts` | `defineContract` (zod args, argv shape, zod data); help and `--schema` derive from it | zod |
| `kit` | the dispatcher, registry, callers and profiles (from the process tree), tiers and gates, the envelope and exit codes, events, locks, history and the journal in host state, XDG host paths, the canonical line, BLAKE3, atomic writes | contracts |
| `engine` | what an instance is: formats (sniffing, intrinsics, constituents, surfaces, hints), addresses, records, testimony, vocabularies, passes, the graph, checks, export | kit, contracts |
| `custody` | stores and drivers, the host index, policies, reconcile, resolution | kit, contracts |
| `scanner` | the residence scanner (`ath-scan`): an observed tree's manifest, its own versioned contract (`MANIFEST-SCHEMA.md`) | kit |
| `inspector` | the local artifact browser, record reader, selection tools and verified media streams | kit, engine, custody |
| `verbs` | every verb of §19.5 and the HTTP router | kit, contracts, engine, custody, scanner, inspector |
| `daemon` | `athd`: the verbs over a unix socket, the custody schedule; handed the registry | kit, contracts |
| `cli` | `main.ts`: the registry and the real environment | kit, contracts, verbs, daemon |

`test/workspace.lint.test.ts` pins the graph. Imports between packages go through `@ath/<package>/<path>`.

## Host state

Nothing the tool keeps for itself is in a repository (§5.6): the local store under `$XDG_DATA_HOME/athenaeum/`, the
custody index and each instance's staging, locks, journal and history under `$XDG_STATE_HOME/athenaeum/`, the access
and host files under `$XDG_CONFIG_HOME/athenaeum/`, the daemon's socket under `$XDG_RUNTIME_DIR/athenaeum/`.

## The host daemon

`athd` (`ath daemon run`; `ath daemon install` writes and starts a systemd user unit) answers every read and write
verb at `POST /v1/<verb>` on its socket, and keeps custody for the instances `host.yaml` names:

```yaml
daemon:
  instances: [~/athenaeum]
  every: {inventory: 1d, verify: 30d, reconcile: 1h}   # a job left out runs on events and on demand only
  poll: 5m                                              # look for a store come back or a new observed generation
```

While it runs, a verb that writes the custody index (`ingest`, `custody inventory|verify|reconcile`) is handed to it;
without it, the verb runs in the calling process under the index lock. A store's bandwidth on this host is its
`bwlimit` in `access.yaml` (`bwlimit: 10MB/s`).

### Recovering inventory

Run `ath custody inventory` to refresh reachable stores. Check the list of unreachable stores first.
On a disconnected drive, reconnect the expected volume and confirm its store ID with `ath store list`.
For an observed tree, check for both `.athenaeum/store.yaml` and the published `manifest.sqlite`.
If the scanner was interrupted, run the scanner again on the host that owns the files.
An earlier inventory remains available until a complete replacement commits.

An unchanged scanner publication can reuse the host index. A missing cursor or a new publication
triggers a full read including deletions. Use `ath custody inventory NAME --full` to force a fresh read.
Managed stores always list their files. Inventory tells you what the store reports.
Run `ath custody verify NAME` to hash the copies, then `ath custody status` and `ath custody plan`.
Check the proposed copies and any outstanding policy requirements before running `ath custody reconcile`.
After convergence the next plan should have no actions. A disconnected store, an unresolved digest
failure, or a policy that needs another physical disk requires attention.

## Conventions

Global flags come before the verb's words: `ath --json --root PATH --profile P --now ISO <words> [args]`. Exit codes:
0 ok · 1 a verdict · 64 usage · 66 not found · 69 the daemon is not running · 70 internal · 71 external tool · 73 a
refused write · 75 busy · 77 denied · 78 config. A verdict is an ok envelope with `exit_code: 1`. An admin verb is
confirmed at a terminal and never runs under `--json`. Every instant is whole-second UTC; `--now` moves only what a
verb reports, never a receipt, a pass, a ruling or a removal.

Gates: `bun run check` (tsc, biome, tests; run with `TMPDIR` off a small tmpfs); `bun run build && dist/ath whoami`.

For a separate test of the handlers on a host that forbids listeners, run
`bun test --preload ./test/in-process.ts`. This test-only transport delivers real Request
and Response objects in memory, including errors, client forwarding and daemon recovery.
It cannot check OS permissions or real listeners. Use `bun run check` to exercise both.

The Linux builds use the Bun runtime in `package.json`'s `packageManager` field. Both cross-compilers use the same pin. For a native binary on the current host, run `bun build --compile packages/cli/src/main.ts --outfile dist/ath-native`. Run the native binary's `whoami` on that host.
