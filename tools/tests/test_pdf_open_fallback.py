"""A PDF pypdf refuses but pdfium opens reads through a pdfium re-save (`open_reader`):
the drafter's body, the canonical hash and `page=<N>&text` all reach its text, and a
quote against the body verifies. A PDF pypdf opens is never re-saved. The fixture is a
real text PDF whose trailer is mangled to `startxref N%%EOF` on one line — pypdf's
backward scan for a line starting `%%EOF` runs off the start of the file.
"""

from __future__ import annotations

import io
import re

import pypdfium2 as pdfium
import pytest
from pypdf import PdfReader

from corpus import content_hash, pdf_introspect, resolver
from corpus.draft import pdf as pdf_draft
from tests.test_html_text_and_cid import _corpus, _stage_record
from tests.test_pdf_words_rotation import _pdf

_GOOD = _pdf()  # one page: "HEADERWORD" + "body line text"
_BROKEN = re.sub(rb"startxref\s+(\d+)\s+%%EOF\s*$", rb"startxref \1%%EOF", _GOOD)


def test_fixture_precondition():
    assert _BROKEN != _GOOD
    with pytest.raises(Exception):  # noqa: B017 — pypdf's error type is not the point
        len(PdfReader(io.BytesIO(_BROKEN)).pages)
    assert len(pdfium.PdfDocument(_BROKEN)) == 1


def test_open_reader_falls_back_and_reads_the_text(tmp_path):
    src = tmp_path / "b.pdf"
    src.write_bytes(_BROKEN)
    reader = pdf_introspect.open_reader(src)
    assert "body line text" in pdf_introspect.extract_page_text(reader, 0)


def test_a_readable_pdf_is_not_resaved(tmp_path, monkeypatch):
    src = tmp_path / "g.pdf"
    src.write_bytes(_GOOD)

    def boom(*a, **k):
        raise AssertionError("pdfium re-save on a file pypdf opens")

    monkeypatch.setattr(pdfium.PdfDocument, "save", boom)
    pdf_introspect.open_reader(src)
    content_hash.compute("blake3-canonical-pdf", src)


def test_neither_reader_reraises_pypdfs_error(tmp_path):
    src = tmp_path / "x.pdf"
    src.write_bytes(b"%PDF-1.7\nstartxref 9%%EOF")
    with pytest.raises(Exception) as ei:
        pdf_introspect.open_reader(src)
    assert type(ei.value).__module__.startswith("pypdf")


def test_canonical_hash_is_stable_and_matches_the_intact_file(tmp_path):
    good, bad = tmp_path / "g.pdf", tmp_path / "b.pdf"
    good.write_bytes(_GOOD)
    bad.write_bytes(_BROKEN)
    h = content_hash.compute("blake3-canonical-pdf", bad)
    assert h == content_hash.compute("blake3-canonical-pdf", bad)
    assert h == content_hash.compute("blake3-canonical-pdf", good)


def test_draft_body_and_page_text_agree(tmp_path, run_drafter):
    src = tmp_path / "b.pdf"
    src.write_bytes(_BROKEN)
    result, blocks = run_drafter(pdf_draft.draft, src)
    assert result["issues"] == [] and result["fields"]["page_count"] == 1
    [seg] = [b for b in blocks if b.atom == "text"]
    assert seg.address.startswith("page=1")
    assert "body line text" in seg.body

    root = _corpus(tmp_path / "c")
    rid = _stage_record(root, _BROKEN, mime="application/pdf", name="b.pdf")
    text = resolver.resolve(f"corpus://{rid}?page=1&text", root).read_text(encoding="utf-8")
    assert "body line text" in text
