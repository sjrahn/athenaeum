"""A media type never depends on the host: names are read from the tooling's own table,
and formats that have a byte signature are typed by it whatever they are called."""

from __future__ import annotations

import json
import subprocess
import sys

import pytest

from corpus import mime

# What each name answers, on every host. The first five are the ones the hosts' system
# tables disagreed on.
NAMES = {
    "x.m4a": "audio/mp4",
    "x.m4v": "video/mp4",
    "x.amr": "audio/AMR",
    "x.caf": "audio/x-caf",
    "x.xml": "text/xml",
    "x.vcf": "text/vcard",
    "x.hif": "image/heic",
    "x.yaml": "application/yaml",
    "x.mkv": "video/x-matroska",
    "x.jsonl": "application/x-ndjson",
    "x.eml": "message/rfc822",
    "x.1": "application/x-troff-man",
    "x.no-such-extension": None,
}


def _in_a_fresh_interpreter(code: str) -> list[str]:
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    return done.stdout.splitlines()


@pytest.mark.parametrize(("name", "expected"), NAMES.items())
def test_a_name_types_from_the_toolings_own_table(name, expected):
    assert mime.guess_type(name) == expected


def test_the_extension_of_a_type_is_the_toolings_own():
    assert mime.guess_extension("text/vcard") == ".vcf"


def test_the_hosts_table_cannot_change_an_answer(tmp_path):
    """A system mime file that contradicts every pinned name, loaded into the stdlib's
    process-wide state the way a host's own file is, changes nothing."""
    planted = tmp_path / "mime.types"
    planted.write_text("".join(f"application/x-planted {n.split('.', 1)[1]}\n" for n in NAMES))
    code = "\n".join(
        [
            "import json, mimetypes",
            f"mimetypes.init(files=[{str(planted)!r}])",
            "assert mimetypes.guess_type('x.m4a')[0] == 'application/x-planted'",
            "from corpus import mime",
            f"print(json.dumps([mime.guess_type(n) for n in {list(NAMES)!r}]))",
            "print(mime.sniff_head(b'', 'x.m4a'))",
        ]
    )
    out = _in_a_fresh_interpreter(code)
    assert json.loads(out[0]) == list(NAMES.values())
    assert out[1] == "audio/mp4"


def test_the_tooling_registers_nothing_on_the_stdlibs_shared_table():
    """Importing the module adds none of the tooling's registrations to the process-wide
    table: another library's lookups are not changed by the tooling being loaded."""
    code = "\n".join(
        [
            "import mimetypes",
            "import corpus.mime",
            "print('.jsonl' in mimetypes.types_map, mimetypes.types_map.get('.hif'))",
            "print(corpus.mime.guess_type('x.jsonl'), corpus.mime.guess_type('x.hif'))",
        ]
    )
    shared, own = _in_a_fresh_interpreter(code)
    assert shared.split()[0] == "False"
    assert shared.split()[1] != "image/heic"
    assert own == "application/x-ndjson image/heic"


@pytest.mark.parametrize(
    ("head", "expected"),
    [
        (b"#!AMR\n\x3c\x91\x17", "audio/AMR"),
        (b"#!AMR-WB\n\x44\x00", "audio/AMR-WB"),
        (b"caff\x00\x01\x00\x00desc", "audio/x-caf"),
    ],
)
def test_bytes_type_a_format_whatever_it_is_called(head, expected):
    assert mime.sniff_head(head) == expected
    assert mime.sniff_head(head, "x.bin") == expected
    assert mime.sniff_head(head, "x.m4a") == expected
