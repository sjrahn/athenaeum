# athenaeum

The Athenaeum system's shared tooling distribution — one Python package
shipping three libraries and two CLIs:

| Package | Surface | Contract |
|---|---|---|
| `corpus` | `corpus <subcommand>` — parse, lint, resolve, derive views, shape, and orchestrate the capture → ingest → (demand-driven) normalize pipeline | [ATH Part II](../spec/corpus.md) |
| `ath` | `ath <verb>` — instance verbs against the instance config (`init`, `status`, `issue`, `corpus`, `ledger`, `ref`) | [ATH Part I](../spec/athenaeum.md) |
| `ledger` | `ath ledger check\|verify\|harvest\|promote\|stamp\|worklist\|scope\|regen` — the knowledge layer's deterministic surface | [ATH Part III](../spec/ledger.md) |

Also bundled: the **universal** corpus schemas (`mime`, `origin`, `atom/**`,
`context/issue/**`). Each instance supplies only its own records and its
own corpus-local schema extensions; the ledger carries no tooling of its own.

Consumers of the system's product use this distribution **as a library**
(ATH Part I §5): the codex kit — `~/workspaces/codices/tools`, with its own
`codex` CLI and the ATH-CODEX contract — is the reference consumer. The
distribution itself carries no consumer tooling (v15).

## Install

Both CLIs come from ONE uv tool install of this directory (editable, so a
`src/` edit is live in the installed CLIs without reinstalling), made by
`install.sh` at the versions `uv.lock` names:

```bash
tools/install.sh                            # extras: capture,media,fingerprint,crypto
tools/install.sh capture,media,office,zim   # or a chosen set
```

A bare `uv tool install` does not read `uv.lock`: it resolves whatever is newest
that day, so hosts drift apart by install date and run versions the suite never
ran. `install.sh` exports the lock as constraints and installs against them. The
interpreter is Python 3.14 (`requires-python` holds it there: a dependency has no
wheel for a later one yet).

Consuming repos never vendor or path-depend on this package — the CLIs
auto-discover the corpus root / instance config by cwd ($ATHENAEUM_ROOT overrides).

The editable install makes `src/` edits live, but NOT dependency changes: when an
extra gains a package (v41 added `pillow-heif` to `media` — without it a HEIC
member cannot be decoded and `reattest` skips the record), every deployment
re-runs `tools/install.sh` to pick it up.

## Dev quickstart

```bash
cd tools
uv sync --extra capture --extra media --extra office --extra fingerprint --extra tokens
uv run --no-sync python -m pytest -q      # the suite — expect all green (gotcha #2: not `uv run pytest`)
uv run --no-sync ruff check src tests     # expect clean

# Heavy backends are opt-in via extras:
#   capture (Playwright)  media (yt-dlp)  office (openpyxl/xlrd/python-docx)
#   fingerprint (imagehash/pyacoustid/simhash)  tokens  azure  s3
```

## Platform differences

The tooling aims to answer the same on every host. One place it does not:

- **A drafted PDF band's `bbox` differs by platform in the fourth decimal.** The PDF
  drafter takes a content band's edges from pdfium's glyph boxes, and pdfium on macOS
  arm64 and on Linux x86-64 places them a few ten-thousandths of the page apart on the
  same file (observed: `page=1&bbox=0,0.0992,1,0.0831` on Linux,
  `page=1&bbox=0,0.0991,1,0.083` on macOS; the largest difference seen is 0.0003).
  Accepted as it is. What it means in use:
  - Records drafted on one platform read, resolve and verify on the other: a region
    anchor is matched by overlap, not by its characters.
  - Anything that derives addresses again on the other platform — `corpus reattest`, a
    fresh draft or normalize of a PDF that already has stored `page=N&bbox=…` addresses —
    writes them a few ten-thousandths off. The diff is noise, and a stored address no
    longer equals the anchors citing it character for character, though they still
    overlap. Re-derive a PDF's addresses on the platform that drafted it where that
    matters.
  - `tests/test_drafters.py` holds a drafted band to a thousandth for this reason.

Media types are not such a place: a type comes from the bytes, or from the tooling's
own extension table (`corpus/mime.py`, the `mime.types` beside it), never from the
host's.

## Layout

```
tools/
├── pyproject.toml          # one distribution: packages src/{corpus,ath,ledger,refdata}
├── README.md
├── src/
│   ├── corpus/             # the corpus library + `corpus` CLI (+ schemas_default/)
│   ├── ath/                # the umbrella CLI: instance config, init/status, delegation shims
│   └── ledger/             # model, check, verify, harvest, promote, views, coverage
└── tests/
```

## Conformance authority

The specification in [`../spec/`](../spec/) — one document, four parts, one
version — is the contract. Where this implementation needs something the spec
doesn't cover, the spec gets updated first (the repo root `CLAUDE.md` states
the same law).
