"""`replaced` claim-grain lineage rows and `ath ledger replace-claim` (spec/ledger.md §4.1,
§7.3, §12, §13.1; v47.2, owner ruling 2026-12-22).

A claim retires because living claims on the same fact now state what it stated, written in
their own right from the same text. The row is a forwarding address, never an identity.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from ledger import ranged as ranged_mod
from ledger._cli import _cmd_replace_claim
from ledger.check import run_check
from ledger.corpora import CorpusJoin
from ledger.merge import MergeError, apply_merge, plan_merge
from ledger.migrate_ranged import apply_fold, plan_fold
from ledger.model import load_claim_lineage_rows
from ledger.moveclaim import plan_move
from ledger.replaceclaim import _location_only, apply_replace, held, plan_replace
from tests.test_ledger_check import system  # noqa: F401 — a fixture
from tests.test_migrate_ranged_v47_1 import _setup

H1, H2, H3 = "a" * 64, "b" * 64, "c" * 64
OLD, NEW = "tool05:rules", "tool05:elements"
Q1 = "The project emissions shall be calculated each year."
Q2 = "(b) Default values may be used where no meter is installed."


def _write(root: Path, rel: str, obj: dict) -> None:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, indent=2), encoding="utf-8")


def _read(root: Path, rel: str) -> dict:
    return json.loads((root / rel).read_text(encoding="utf-8"))


def _array(cid: str, quotes: list[tuple[str, str]], **over) -> dict:
    return {"id": cid, "predicate": cid.split(":")[1], "status": "provisional",
            "asof": "2026-01-01", "value": [{"rule": q} for _s, q in quotes],
            "evidence": [{"source": s, "kind": "direct", "element": i, "quote": q}
                         for i, (s, q) in enumerate(quotes)], **over}


def _interp(iid: str, status: str, **over) -> dict:
    kind = over.pop("kind", "assessment")
    return {"id": iid, "kind": kind, "about": ["tool05"], "statement": "x", "reasoning": "y",
            "based_on": [f"corpus://{H1}"], "status": status, **over}


def _errors(root: Path) -> list[str]:
    return run_check(root, CorpusJoin([]), {}, no_corpus=True).errors


def _fact(claims: list[dict], **over) -> dict:
    return {"id": "tool05", "type": "tool", "name": "Tool 05",
            "sources": {"s1": {"record": H1}, "s2": {"record": H2}, "s3": {"record": H3}},
            "artifacts": [{"uri": f"corpus://{H1}", "expression": "v3-0", "role": "text"},
                          {"uri": f"corpus://{H2}", "expression": "v3-0", "role": "text"},
                          {"uri": f"corpus://{H3}", "expression": "v2-0", "role": "text"}],
            "claims": claims, **over}


@pytest.fixture()
def ledger(tmp_path: Path) -> Path:
    (tmp_path / "interpretations").mkdir()
    _write(tmp_path, "facts/tool/tool05.json", _fact([
        _array(OLD, [("s2", "project emissions shall be calculated … each year"),
                     ("s2", "Default values may be used")]),
        _array(NEW, [("s1", Q1), ("s1", Q2)]),
        _array("tool05:history", [("s3", "Version 2.0 was adopted.")]),
    ]))
    return tmp_path


def _edit(root: Path, fn) -> None:
    fact = _read(root, "facts/tool/tool05.json")
    fn(fact, {c["id"].split(":")[1]: c for c in fact["claims"]})
    _write(root, "facts/tool/tool05.json", fact)


# ---------- the pass ---------- #


def test_the_claim_leaves_with_its_own_sources_and_the_row_stands(ledger):
    plan = plan_replace(ledger, [(OLD, NEW)])
    assert plan["errors"] == [] and plan["review"] == []
    apply_replace(ledger, plan)
    fact = _read(ledger, "facts/tool/tool05.json")
    assert [c["id"] for c in fact["claims"]] == [NEW, "tool05:history"]
    assert set(fact["sources"]) == {"s1", "s3"}, "s2 was the retired claim's alone"
    assert len(fact["artifacts"]) == 3, "the roster is not the claim's to take"
    assert _read(ledger, "facts/LINEAGE.json") == {OLD: {"to": NEW, "reason": "replaced"}}
    assert _errors(ledger) == []


def test_planning_writes_nothing(ledger):
    before = {p: p.read_bytes() for p in ledger.rglob("*.json")}
    assert plan_replace(ledger, [(OLD, NEW)])["errors"] == []
    assert {p: p.read_bytes() for p in ledger.rglob("*.json")} == before


def test_a_new_check_error_rolls_everything_back(ledger):
    before = {p: p.read_bytes() for p in ledger.rglob("*.json")}
    plan = plan_replace(ledger, [(OLD, NEW)])
    plan["_writes"]["facts/LINEAGE.json"] = json.dumps({OLD: {"to": "tool05",
                                                             "reason": "replaced"}})
    with pytest.raises(MergeError, match="rolled back"):
        apply_replace(ledger, plan)
    assert {p: p.read_bytes() for p in ledger.rglob("*.json")} == before


def test_several_claims_retire_into_one(ledger):
    _edit(ledger, lambda f, c: f["claims"].append(_array("tool05:params", [("s1", "meter")])))
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW), ("tool05:params", NEW)]))
    assert {r["to"] for r in load_claim_lineage_rows(ledger).values()} == {NEW}


def test_a_merged_files_spelling_gets_the_row_too(ledger):
    _write(ledger, "facts/LINEAGE.json", {"tool-5": {"to": "tool05", "reason": "renamed"}})
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW)]))
    assert load_claim_lineage_rows(ledger) == {
        OLD: {"to": NEW, "reason": "replaced"}, "tool-5:rules": {"to": NEW,
                                                                 "reason": "replaced"}}
    assert _errors(ledger) == []


# ---------- refusals ---------- #


@pytest.mark.parametrize(("batch", "why"), [
    ([], "no replacements"),
    ([(OLD, "tool05")], "never names a bare fact"),
    ([(OLD, "tool05:nope")], "no living claim 'tool05:nope'"),
    ([("tool05:nope", NEW)], "no living claim 'tool05:nope'"),
    ([(OLD, OLD)], "retires in the same pass"),
    ([(OLD, "tool05:history"), ("tool05:history", NEW)], "retires in the same pass"),
    ([(OLD, NEW), (OLD, NEW)], "listed twice"),
])
def test_both_ends_must_stand(ledger, batch, why):
    plan = plan_replace(ledger, batch)
    assert why in " ".join(plan["errors"]) and plan["_writes"] == {}


def test_a_claim_on_another_fact_is_a_move(ledger):
    _write(ledger, "facts/tool/tool06.json", {
        "id": "tool06", "type": "tool", "name": "Tool 06", "sources": {"s1": {"record": H1}},
        "claims": [_array("tool06:elements", [("s1", Q1)])]})
    assert "on another fact" in plan_replace(ledger, [(OLD, "tool06:elements")])["errors"][0]


def test_every_statement_needs_the_replacements_text_state(ledger):
    err = plan_replace(ledger, [("tool05:history", NEW)])["errors"]
    assert len(err) == 1 and "another text state" in err[0] and "v2-0" in err[0]
    # one element cited to another edition alone is enough to keep the claim
    _edit(ledger, lambda f, c: c["rules"]["evidence"][1].update(source="s3"))
    err = plan_replace(ledger, [(OLD, NEW)])["errors"]
    assert "1 element(s) (#1)" in err[0]


def test_a_further_citation_to_another_edition_is_listed_not_refused(ledger):
    _edit(ledger, lambda f, c: c["rules"]["evidence"].append(
        {"source": "s3", "kind": "direct", "element": 0, "quote": "repeated in 2.0"}))
    plan = plan_replace(ledger, [(OLD, NEW)])
    assert plan["errors"] == []
    assert plan["review"] == [{"claim": OLD, "kind": "also cites", "items": ["v2-0"]}]


def test_an_unrostered_record_matches_only_itself(ledger):
    _edit(ledger, lambda f, c: f.update(artifacts=[]))
    assert "another text state" in plan_replace(ledger, [(OLD, NEW)])["errors"][0]


@pytest.mark.parametrize("status", ["disputed", "conflicting"])
def test_a_dispute_is_settled_first(ledger, status):
    _edit(ledger, lambda f, c: c["rules"].update(status=status))
    assert f"is {status}" in " ".join(plan_replace(ledger, [(OLD, NEW)])["errors"])


def test_a_standing_correction_is_settled_first(ledger):
    _write(ledger, "interpretations/fix.json", _interp(
        "fix", "standing", kind="correction", challenges={"claim": OLD}))
    assert "standing correction 'fix'" in plan_replace(ledger, [(OLD, NEW)])["errors"][0]


@pytest.mark.parametrize(("kind", "status"), [("assessment", "standing"),
                                              ("hypothesis", "open")])
def test_a_live_argument_is_repointed_by_hand(ledger, kind, status):
    _write(ledger, "interpretations/arg.json", _interp("arg", status, kind=kind,
                                                       confidence="likely", based_on=[OLD]))
    assert "re-point it by hand first" in plan_replace(ledger, [(OLD, NEW)])["errors"][0]


def test_a_claim_value_naming_it_is_repointed_by_hand(ledger):
    _edit(ledger, lambda f, c: c["history"]["value"][0].update(ref=f"ledger://{OLD}#1"))
    assert "names 'tool05:rules' by element" in plan_replace(ledger, [(OLD, NEW)])["errors"][0]


# ---------- closed interpretations keep the id they argued from ---------- #


def test_a_closed_interpretation_keeps_the_retired_id(ledger):
    pin = "blake3:" + "0" * 64
    _write(ledger, "interpretations/arg.json", _interp("arg", "retired", based_on=[OLD]))
    _write(ledger, "interpretations/fix.json", _interp(
        "fix", "retired", kind="correction", based_on=[OLD],
        challenges={"claim": OLD, "state": pin, "element": 99}))
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW)]))
    rep = run_check(ledger, CorpusJoin([]), {}, no_corpus=True)
    assert rep.errors == [], "the row satisfies both references"
    assert not [w for w in rep.warnings if "fix" in w], "the pin is not read against `to`"
    # re-opened, the same references dangle
    for iid in ("arg", "fix"):
        o = _read(ledger, f"interpretations/{iid}.json")
        _write(ledger, f"interpretations/{iid}.json", {**o, "status": "standing"})
    errs = _errors(ledger)
    assert sum("based_on" in e for e in errs) == 2 and any("challenges" in e for e in errs)


def test_only_a_replaced_row_satisfies_a_closed_reference(ledger):
    _write(ledger, "interpretations/arg.json", _interp("arg", "retired",
                                                       based_on=["tool05:gone"]))
    _write(ledger, "facts/LINEAGE.json", {"tool05:gone": {"to": NEW, "reason": "rekeyed"}})
    assert any("based_on" in e for e in _errors(ledger))


# ---------- the row ---------- #


def test_the_row_names_a_claim_and_carries_no_other_key(ledger):
    _write(ledger, "facts/LINEAGE.json", {"tool05:a": {"to": "tool05", "reason": "replaced"}})
    assert any("never a bare fact" in e for e in _errors(ledger))
    _write(ledger, "facts/LINEAGE.json", {
        "tool05:a": {"to": NEW, "reason": "replaced", "elements": {"0": 0}}})
    assert any("unknown keys ['elements']" in e for e in _errors(ledger))
    _write(ledger, "facts/LINEAGE.json", {"tool-5": {"to": "tool05", "reason": "replaced"}})
    assert any("reason 'replaced' not in" in e for e in _errors(ledger)), "claim grain only"


def test_older_rows_retarget_and_shed_their_remap(ledger):
    _write(ledger, "facts/LINEAGE.json", {
        "tool05:rules-v3-0": {"to": OLD, "reason": "ranged", "elements": {"0": 1},
                              "projection": "v3-0", "qualifier": "3.0"},
        "tool05:elsewhere": {"to": "tool05:history", "reason": "rekeyed"}})
    plan = plan_replace(ledger, [(OLD, NEW)])
    assert plan["lineage_retargeted"] == [{"key": "tool05:rules-v3-0", "old_target": OLD,
                                           "new_target": NEW, "old_reason": "ranged"}]
    apply_replace(ledger, plan)
    assert _read(ledger, "facts/LINEAGE.json") == {
        "tool05:rules-v3-0": {"to": NEW, "reason": "replaced"},
        "tool05:elsewhere": {"to": "tool05:history", "reason": "rekeyed"},
        OLD: {"to": NEW, "reason": "replaced"}}


def test_a_replaced_row_stays_replaced_when_its_claim_moves(ledger):
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW)]))
    _write(ledger, "facts/tool/tool06.json", {"id": "tool06", "type": "tool",
                                              "name": "Tool 06", "sources": {}, "claims": []})
    # into a sibling claim: the row follows
    plan = plan_move(ledger, NEW, "tool06:elements", "rekeyed")
    row = json.loads(plan["_writes"]["facts/LINEAGE.json"])[OLD]
    assert row == {"to": "tool06:elements", "reason": "replaced"}
    # becoming a fact: a `replaced` row never names one
    assert "never names a bare fact" in plan_move(ledger, NEW, "tool06", "split")["errors"][0]


def test_a_replaced_row_follows_a_merge(ledger):
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW)]))
    _write(ledger, "facts/tool/tool-five.json", {"id": "tool-five", "type": "tool",
                                                 "name": "Tool 5", "sources": {}, "claims": []})
    plan = plan_merge(ledger, None, "tool05", "tool-five")
    apply_merge(ledger, plan)
    assert load_claim_lineage_rows(ledger)[OLD] == {"to": "tool-five:elements",
                                                    "reason": "replaced"}
    assert _errors(ledger) == []


@pytest.mark.parametrize("reason", ["ranged", "replaced"])
def test_move_claim_writes_only_moves(ledger, reason):
    assert "is not a move's" in plan_move(ledger, NEW, "tool06:x", reason)["errors"][0]


def test_a_replaced_row_follows_a_fold(system: Path) -> None:  # noqa: F811
    ledger = _setup(system)
    _write(ledger, "facts/LINEAGE.json", {
        "std:old-rules": {"to": "std:program-rule-v2-1", "reason": "replaced"}})
    apply_fold(ledger, plan_fold(ledger, "std", "program-rule"), CorpusJoin([]), {})
    rows = load_claim_lineage_rows(ledger)
    assert rows["std:old-rules"] == {"to": "std:program-rule", "reason": "replaced"}
    assert rows["std:program-rule-v2-1"]["reason"] == "ranged"
    assert _errors(ledger) == []


def test_a_ranged_claim_is_matched_at_every_revision(system: Path) -> None:  # noqa: F811
    ledger = _setup(system)
    apply_fold(ledger, plan_fold(ledger, "std", "program-rule"), CorpusJoin([]), {})
    fact = _read(ledger, "facts/ruleset/std.json")
    folded = fact["claims"][0]
    one = _array("std:elements", [(folded["evidence"][0]["source"], Q1)])
    _write(ledger, "facts/ruleset/std.json", {**fact, "claims": [folded, one]})
    err = plan_replace(ledger, [("std:program-rule", "std:elements")])["errors"]
    assert "never retires into several" in err[0]
    every = [(k, Q1) for k in fact["sources"]]
    _write(ledger, "facts/ruleset/std.json", {
        **fact, "claims": [folded, _array("std:elements", every)]})
    assert plan_replace(ledger, [("std:program-rule", "std:elements")])["errors"] == []


# ---------- references (§12) ---------- #


def _resolve(root: Path, ref: str) -> ranged_mod.Resolved:
    return ranged_mod.resolve_reference(ref, *ranged_mod.load_reference_context(root))


def test_a_reference_lands_on_the_whole_claim_and_says_so(ledger):
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW)]))
    r = _resolve(ledger, f"ledger://{OLD}")
    assert r.error == "" and r.claim_id == NEW and r.whole["id"] == NEW
    assert r.replaced == OLD and ranged_mod.projection_json(r)["replaced"] == OLD
    assert _resolve(ledger, f"ledger://{NEW}").replaced is None


def test_an_element_does_not_carry(ledger):
    apply_replace(ledger, plan_replace(ledger, [(OLD, NEW)]))
    r = _resolve(ledger, f"ledger://{OLD}#0")
    assert "unresolvable" in r.error and r.whole is None and r.element is None


# ---------- review: what only a person can judge ---------- #


def test_quotes_not_held_and_the_authors_notes_are_listed(ledger):
    def edit(fact, c):
        c["rules"]["reasoning"] = "Read together with section 4."
        c["rules"]["status"] = "confirmed"
        c["rules"]["evidence"][0]["note"] = "printed p. 12, Section 5.1"
        c["rules"]["evidence"][1].update(quote="Default values shall never be used",
                                         note="The print omits the unit.")
    _edit(ledger, edit)
    _write(ledger, "interpretations/arg.json", _interp("arg", "standing",
                                                       reasoning=f"see {OLD}."))
    plan = plan_replace(ledger, [(OLD, NEW)])
    assert plan["errors"] == [] and plan["location_only"] == 1
    assert {r["kind"]: r["items"] for r in plan["review"]} == {
        "not found": [{"element": 1, "quote": "Default values shall never be used"}],
        "author's notes": [
            {"where": "reasoning", "element": None, "text": "Read together with section 4."},
            {"where": "evidence note", "element": 1, "text": "The print omits the unit."}],
        "status": ["confirmed → provisional"],
        "named in prose": ["interpretations/arg.json"]}


@pytest.mark.parametrize(("quote", "is_held"), [
    ("The project emissions shall be calculated", True),
    ("project emissions … each year", True),
    ("each year … project emissions", False),
    ("Default values | no meter", True),
    ("The CO<sub>2</sub> emissions", False),
    ("(c) Default values", True),
])
def test_a_quote_is_split_where_it_skips_text(quote, is_held):
    from ledger.replaceclaim import _norm
    assert held(quote, _norm(Q1) + _norm(Q2)) is is_held


@pytest.mark.parametrize(("note", "only"), [
    ("printed p. 12", True), ("Section 5.1, Table 3, row 4", True), ("Annex II, para. (b)", True),
    ("Table 3 prints no unit", False), ("as printed", False)])
def test_location_only_notes(note, only):
    assert _location_only(note) is only


# ---------- the command ---------- #


def test_the_batch_command_is_dry_by_default(ledger, capsys, monkeypatch):
    monkeypatch.setattr("ledger._cli._system", lambda _root: (ledger, None, None))
    batch = ledger / "batch.txt"
    batch.write_text(f"# one\n{OLD} {NEW}  # held\n\n", encoding="utf-8")
    assert _cmd_replace_claim(["--batch", str(batch)]) == 0
    assert "dry run" in capsys.readouterr().out
    assert not (ledger / "facts/LINEAGE.json").exists()
    assert _cmd_replace_claim(["--batch", str(batch), "--apply"]) == 0
    assert load_claim_lineage_rows(ledger) == {OLD: {"to": NEW, "reason": "replaced"}}
    assert _cmd_replace_claim([OLD, NEW]) == 1, "already retired"
