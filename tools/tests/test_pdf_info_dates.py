"""A PDF whose `/Info` dates are not PDF dates (`D:YYYYMMDD…`) drafts without them —
pypdf raises on the parse, which must not abort a draft or a reattest sweep."""

from __future__ import annotations

import io

from pypdf import PdfReader, PdfWriter

from corpus import pdf_introspect


def _pdf(**meta: str) -> PdfReader:
    w = PdfWriter()
    w.add_blank_page(width=200, height=200)
    w.add_metadata(meta)
    buf = io.BytesIO()
    w.write(buf)
    return PdfReader(io.BytesIO(buf.getvalue()))


def test_a_free_form_date_is_dropped_not_fatal():
    reader = _pdf(**{"/Title": "T", "/CreationDate": "28/4/2006 18:21:40",
                     "/ModDate": "yesterday"})
    info = pdf_introspect.document_info(reader)
    assert info["title"] == "T"
    assert "creation_date" not in info and "modification_date" not in info


def test_pdf_dates_still_parse():
    reader = _pdf(**{"/CreationDate": "D:20060428182140Z",
                     "/ModDate": "D:20060501090000+02'00'"})
    info = pdf_introspect.document_info(reader)
    assert info["creation_date"] == "2006-04-28T18:21:40Z"
    assert info["modification_date"] == "2006-05-01T09:00:00+02:00"


def test_a_pdf_pypdf_cannot_open_drafts_a_blocking_issue_not_a_crash(tmp_path, run_drafter):
    """A trailer with `startxref N%%EOF` on one line and nothing before it pypdf can walk
    back over: pypdf refuses the file; the drafter reports it and the sweep carries on."""
    from corpus.draft import pdf as pdf_draft

    src = tmp_path / "bad.pdf"
    src.write_bytes(b"%PDF-1.7\nstartxref 9%%EOF")
    result, blocks = run_drafter(pdf_draft.draft, src)
    assert blocks == []
    [issue] = result["issues"]
    assert (issue["id"], issue["subtype"], issue["severity"]) == (
        "partial-content", None, "blocking")
