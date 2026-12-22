"""`ath ledger replace-claim <claim-id> <to>…` — a claim retires because living claims on the
same fact now state what it stated (§4.1 `replaced`, v47.2; into several, v47.3).

`plan_replace` plans a whole batch in one reading of the ledger, without writing. It enforces
the conditions a tool can see and refuses when one fails:
- both ends are claims of one living fact, and every `to` outlives the batch;
- some `to` witnesses the text state each statement was cited to: the same `expression` and
  `revision` on the roster. A ranged claim is matched at every revision it lists;
- each of several `to` holds a statement none of the others does;
- the claim is neither `disputed` nor `conflicting`, and no standing correction challenges it;
- no open or standing interpretation argues from it, and no other claim's value names it.
  Someone re-points those by hand first.

What only a person can judge is listed for review, never decided here: quotes the fact's
other claims do not hold, what the author recorded beyond the text (notes, reasoning),
citations to another text state, prose naming the claim, and a status that does not carry.

The pass writes one plan: the claims leave, the sources nothing else on the fact uses leave
with them, and the `replaced` rows are added, under each merged file id's spelling too. Older
rows pointing at a retired claim are retargeted and become `replaced`, shedding their remap.
`apply_replace` runs it behind the same `ath ledger check` gate `merge` uses.
"""

from __future__ import annotations

import html
import json
import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable, Iterator
from pathlib import Path

from ledger import ranged as ranged_mod
from ledger.merge import MergeError, _dump, apply_merge
from ledger.model import (
    CLAIM_ID_RE,
    CLOSED_STATUSES,
    CORPUS_URI_RE,
    as_to,
    is_redirect,
    load_claim_lineage_rows,
    load_json_dir,
    load_lineage_rows,
    row_targets,
    source_target,
)

ReplaceError = MergeError
Replacement = tuple[str, str | Iterable[str]]  # (claim id, to: one claim id or several)

#: the most unrelated text allowed between two pieces of one elided quote
MAX_GAP = 1500

_FULL_ID = r"[a-z0-9]+(?:--?[a-z0-9]+)*:[a-z0-9]+(?:--?[a-z0-9]+)*"
_NAMED_RE = re.compile(rf"(?<![\w:/-])(?:ledger://)?({_FULL_ID})(?:@[^\s#]+)?(#\d+)?")
_LIST_NUMBER_RE = re.compile(
    r"^\s*(?:\(?[0-9ivxlcdm]{1,4}(?:\.[0-9]+)*[.)]|\(?[a-z][.)]|[0-9]+(?:\.[0-9]+)+|[-•*])\s+",
    re.IGNORECASE)
_LOCATION_RE = re.compile(
    r"\b(?:printed|p|pp|pg|pages?|sections?|sec|tables?|rows?|columns?|cells?|figures?|fig|"
    r"box(?:es)?|annex(?:es)?|appendix|appendices|para(?:graph)?s?|items?|steps?|footnotes?|"
    r"equations?|eqs?|clauses?|parts?|chapters?|headings?|lines?|bullets?|sheets?|of|and|to|"
    r"in|on|the|see|[ivxlcdm]+|[a-z])\b|[\W\d_]+", re.IGNORECASE)


# ------------------------------------------------------------------ is the text held?


def _norm(s: object) -> str:
    """Letters and digits only: markup, entities, footnote marks, case and spacing dropped."""
    t = html.unescape(re.sub(r"</?[a-zA-Z][^<>]*>", "", str(s or "")))
    t = unicodedata.normalize("NFKC", re.sub(r"\[\^[^\]]+\]", "", t))
    return re.sub(r"[\W_]+", "", t.lower())


def _pieces(quote: str) -> list[str]:
    """A quote split where it skips text (elisions, table pipes, line breaks), each piece
    without a leading list number."""
    parts = re.split(r"…|\.\s?\.\s?\.+|\||\n", quote)
    return [n for p in parts if (n := _norm(_LIST_NUMBER_RE.sub("", p.strip())))]


def _placed(pieces: list[str], text: str) -> bool:
    """True iff *pieces* occur in *text* in order, with at most `MAX_GAP` characters of
    other text between them."""
    longest = max(range(len(pieces)), key=lambda k: len(pieces[k]))
    at = text.find(pieces[longest])
    while at >= 0:
        lo, hi, ok = at, at + len(pieces[longest]), True
        for p in pieces[longest + 1:]:
            n = text.find(p, hi)
            if n < 0:
                ok = False
                break
            hi = n + len(p)
        for p in reversed(pieces[:longest]):
            n = text.rfind(p, 0, lo) if ok else -1
            if n < 0:
                ok = False
                break
            lo = n
        if ok and hi - lo - sum(map(len, pieces)) <= MAX_GAP:
            return True
        at = text.find(pieces[longest], at + 1)
    return False


def _norm_text(claim: dict) -> str:
    return "".join(_norm(e.get("quote")) for e in _evidence(claim))


def held(quote: str, text: str) -> bool:
    """Is *quote* inside *text* (already normalized)? Compares text, never meaning."""
    whole = _norm(quote)
    if not whole or whole in text:
        return True
    pieces = _pieces(quote)
    return not pieces or _placed(pieces, text)


# ------------------------------------------------------------------ text states


def text_states(fact: dict) -> dict[str, frozenset]:
    """{source key → the text states it speaks for}: the roster's `(expression, revision)`
    for its record (§4.2), or, where the roster gives neither, the source itself."""
    roster: dict[str, set] = defaultdict(set)
    for e in fact.get("artifacts") or []:
        m = CORPUS_URI_RE.match(str(e.get("uri") or "")) if isinstance(e, dict) else None
        if m and (e.get("expression") or e.get("revision")):
            roster[m.group(1)].add(("text", e.get("expression"), e.get("revision")))
    out: dict[str, frozenset] = {}
    sources = fact.get("sources") if isinstance(fact.get("sources"), dict) else {}
    for key, entry in sources.items():
        target = source_target(entry)
        if target is not None:
            out[key] = frozenset(roster.get(target[1]) or {target})
    return out


def _state_label(state: tuple) -> str:
    return "/".join(str(p) for p in state[1:] if p) if state[0] == "text" \
        else f"{state[0]} {str(state[1])[:16]}"


def _evidence(claim: dict) -> list[dict]:
    return [e for e in claim.get("evidence") or [] if isinstance(e, dict)]


def _sources_of(claim: dict) -> set[str]:
    """Every sources key a claim uses: evidence, and a ranged claim's reconciliations and
    closures (§6.1)."""
    rows = _evidence(claim) + [r for k in ("revisions", "closures")
                               for r in claim.get(k) or [] if isinstance(r, dict)]
    return {str(r["source"]) for r in rows if r.get("source")}


def _state_errors(
    claim: dict, targets: list[dict], fact: dict, states: dict[str, frozenset]
) -> list[str]:
    """Why *targets* do not witness the text states *claim* stated, statement by statement."""
    none: frozenset = frozenset()
    ids = ", ".join(repr(t["id"]) for t in targets)
    verb = "witnesses" if len(targets) == 1 else "witness"
    if ranged_mod.is_folded(claim):
        rr = ranged_mod.read_roster(fact)
        want = ranged_mod.stamp_revisions(claim) or []
        have = {r for t in targets for r in (
            *(ranged_mod.source_revision(fact, rr, e.get("source")) for e in _evidence(t)),
            *(ranged_mod.stamp_revisions(t) or []))}
        missing = [r for r in want if r not in have]
        return [f"ranged: no evidence of {ids} {verb} its revision(s) {', '.join(missing)}"] \
            if missing else []
    witnessed = none.union(*(states.get(k, none) for t in targets for k in _sources_of(t)))
    ev, value = _evidence(claim), claim.get("value")
    whole = none.union(*(states.get(e.get("source"), none) for e in ev
                         if e.get("element") is None))
    if not isinstance(value, list):
        cited = {None: none.union(*(states.get(e.get("source"), none) for e in ev))}
    else:
        cited = {i: whole for i in range(len(value))}
        for e in ev:
            if isinstance(e.get("element"), int) and e["element"] in cited:
                cited[e["element"]] |= states.get(e.get("source"), none)
    bad = {k: s for k, s in cited.items() if not s & witnessed}
    if not bad:
        return []
    seen = sorted({_state_label(s) for v in bad.values() for s in v}) or ["no source"]
    which = "the claim" if None in bad else f"{len(bad)} element(s) (" + ", ".join(
        f"#{k}" for k in list(bad)[:6]) + (", …)" if len(bad) > 6 else ")")
    return [f"{which} cite(s) only {', '.join(seen)}; {ids} {verb} "
            f"{', '.join(sorted(map(_state_label, witnessed))) or 'nothing'}"]


def _spare(claim: dict, targets: list[dict]) -> tuple[list[str], list[str]]:
    """Of several claims named, those that hold no statement alone: (surely, perhaps). Only
    *perhaps* where a quote of the retired claim was found in none of them, because a person
    may place it there."""
    texts = [_norm_text(t) for t in targets]
    holders = [{k for k, x in enumerate(texts) if held(str(e["quote"]), x)}
               for e in _evidence(claim) if e.get("quote")]
    spare = [str(t["id"]) for k, t in enumerate(targets) if {k} not in holders]
    return ([], spare) if set() in holders else (spare, [])


# ------------------------------------------------------------------ what a person reviews


def _location_only(note: str) -> bool:
    """A `note` that only says where a quote sits: nothing is left once page, section and
    table words, numbers and punctuation are dropped."""
    return not _LOCATION_RE.sub("", note)


def _author_text(claim: dict) -> Iterator[tuple[str, int | None, str]]:
    """What the author recorded beyond the text: (where, element, text)."""
    for k in ("reasoning", "note"):
        if claim.get(k):
            yield k, None, str(claim[k])
    value = claim.get("value")
    for i, v in enumerate(value if isinstance(value, list) else [value]):
        if isinstance(v, dict) and v.get("note"):
            yield "value note", i if isinstance(value, list) else None, str(v["note"])
    for k in ("evidence", "revisions", "closures", "corrections"):
        for r in claim.get(k) or []:
            if isinstance(r, dict) and r.get("note"):
                yield f"{k} note", r.get("element"), str(r["note"])


def _strings(o: object) -> Iterator[str]:
    if isinstance(o, str):
        yield o
    elif isinstance(o, dict):
        for v in o.values():
            yield from _strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from _strings(v)


def _named(o: object, ids: set[str]) -> dict[str, bool]:
    """{claim id of *ids* named in any string of *o*: named with a `#N`}."""
    out: dict[str, bool] = {}
    for s in _strings(o):
        if ":" in s:
            for m in _NAMED_RE.finditer(s):
                if m.group(1) in ids:
                    out[m.group(1)] = out.get(m.group(1), False) or bool(m.group(2))
    return out


# ------------------------------------------------------------------ the plan


def plan_replace(ledger_root: Path, replacements: Iterable[Replacement]) -> dict:
    """Plan every replacement of the batch together. `errors` holds every refusal, not the
    first alone; a refused plan carries no writes."""
    batch = [(cid, [to] if isinstance(to, str) else list(to)) for cid, to in replacements]
    plan: dict = {
        "replaced": {}, "errors": [], "warnings": [], "review": [], "location_only": 0,
        "sources_pruned": {}, "rows": {}, "lineage_retargeted": [], "files_touched": [],
        "_writes": {}, "_originals": {},
    }

    def refuse(msg: str) -> None:
        plan["errors"].append(msg)

    facts, _ = load_json_dir(ledger_root, "facts/*/*.json")
    interps, _ = load_json_dir(ledger_root, "interpretations/*.json")
    by_id = {str(o.get("id")): (p, o) for p, o in facts.items() if not is_redirect(o)}
    claims = {str(c.get("id")): c for _p, o in by_id.values() for c in o.get("claims") or []
              if isinstance(c, dict)}
    file_rows, lineage_errors = load_lineage_rows(ledger_root)
    plan["warnings"].extend(lineage_errors)
    claim_rows = load_claim_lineage_rows(ledger_root)

    # ------------------------------------------------ both ends, before anything is read
    pairs: dict[str, list[str]] = {}
    if not batch:
        refuse("no replacements given")
    going = {cid for cid, _to in batch}
    for cid, targets in batch:
        m = CLAIM_ID_RE.match(cid)
        if cid in pairs:
            refuse(f"{cid!r} is listed twice")
        elif not m:
            refuse(f"{cid!r} is not a claim id `{{file-id}}:{{short}}`")
        elif cid not in claims:
            refuse(f"no living claim {cid!r}")
        elif not targets or len(set(targets)) != len(targets):
            refuse(f"{cid}: name each claim that stands in its place once")
        else:
            before = len(plan["errors"])
            for to in targets:
                tm = CLAIM_ID_RE.match(to)
                if not tm:
                    refuse(f"{cid}: `to` {to!r} is not a claim id — a `replaced` row never "
                           "names a bare fact")
                elif to not in claims:
                    refuse(f"{cid}: no living claim {to!r}")
                elif m.group(1) != tm.group(1):
                    refuse(f"{cid}: {to!r} is on another fact — a claim that went elsewhere is "
                           "a move (`ath ledger move-claim`)")
                elif to in going:
                    refuse(f"{cid}: {to!r} retires in the same pass — name the claim that "
                           "stands")
            if len(plan["errors"]) == before:
                pairs[cid] = targets

    # ------------------------------------------------ per claim: conditions and review
    standing = defaultdict(list)
    for o in interps.values():
        ch = o.get("challenges")
        if isinstance(ch, dict) and o.get("status") not in CLOSED_STATUSES:
            standing[str(ch.get("claim"))].append(str(o.get("id")))
    texts: dict[str, dict] = {}
    for cid, tos in pairs.items():
        claim, targets, fid = claims[cid], [claims[t] for t in tos], cid.split(":", 1)[0]
        fact = by_id[fid][1]
        statuses = {claim.get("status")} | {r.get("status") for r in claim.get("revisions") or []
                                            if isinstance(r, dict)}
        for st in sorted(statuses & {"disputed", "conflicting"}):
            refuse(f"{cid} is {st} — settle the dispute first (§7.3)")
        for iid in standing[cid]:
            refuse(f"{cid}: the standing correction {iid!r} challenges it — settle it first "
                   "(§7.3)")
        if fid not in texts:  # what stays on the fact, by text state
            states = text_states(fact)
            by_state: dict[tuple, str] = defaultdict(str)
            for c in fact.get("claims") or []:
                if isinstance(c, dict) and str(c.get("id")) not in going:
                    for e in _evidence(c):
                        for s in states.get(e.get("source"), ()):
                            by_state[s] += _norm(e.get("quote"))
            texts[fid] = {"states": states, "by_state": by_state}
        states, by_state = texts[fid]["states"], texts[fid]["by_state"]
        for msg in _state_errors(claim, targets, fact, states):
            refuse(f"{cid}: another text state — {msg}")
        spare, perhaps = _spare(claim, targets) if len(targets) > 1 else ([], [])
        for t in spare:
            refuse(f"{cid}: {t!r} is not needed — the other claims named hold every statement")

        unheld, beside, plain = [], set(), 0
        witnessed = {s for t in targets for k in _sources_of(t) for s in states.get(k, ())}
        for e in _evidence(claim):
            mine = states.get(e.get("source"), frozenset())
            if mine and not mine & witnessed:
                beside |= {_state_label(s) for s in mine}
            elif not e.get("quote"):
                unheld.append({"element": e.get("element"), "quote": None})
            elif not any(held(str(e["quote"]), by_state[s]) for s in mine):
                unheld.append({"element": e.get("element"), "quote": str(e["quote"])})
        author = []
        for where, el, text in _author_text(claim):
            if _location_only(text):
                plain += 1
            else:
                author.append({"where": where, "element": el, "text": text})
        plan["location_only"] += plain
        value = claim.get("value")
        plan["replaced"][cid] = {
            "to": as_to(tos), "elements": len(value) if isinstance(value, list) else 1,
            "status": [claim.get("status"), *(t.get("status") for t in targets)]}
        if unheld:
            plan["review"].append({"claim": cid, "kind": "not found", "items": unheld})
        if perhaps:
            plan["review"].append({"claim": cid, "kind": "perhaps not needed",
                                   "items": perhaps})
        if beside:
            plan["review"].append({"claim": cid, "kind": "also cites", "items": sorted(beside)})
        if author:
            plan["review"].append({"claim": cid, "kind": "author's notes", "items": author})
        if claim.get("status") == "confirmed" and (
                low := [t for t in targets if t.get("status") != "confirmed"]):
            plan["review"].append({"claim": cid, "kind": "status", "items": [
                f"confirmed → {t.get('status')}" + (f" ({t['id']})" if len(targets) > 1 else "")
                for t in low]})

    # ------------------------------------------------ internal references (§4.1)
    retiring = set(pairs)
    for path, o in sorted(interps.items()):
        rel, closed = str(path.relative_to(ledger_root)), o.get("status") in CLOSED_STATUSES
        for b in o.get("based_on") or []:
            if b in retiring and not closed:
                refuse(f"{rel}: based_on names {b!r}, and it is {o.get('status')} — confirm "
                       "the argument still follows and re-point it by hand first")
        prose = {k: v for k, v in o.items() if k not in ("based_on", "challenges")}
        for cid in _named(prose, retiring):
            plan["review"].append({"claim": cid, "kind": "named in prose", "items": [rel]})
    for cid, c in claims.items():
        if cid in retiring:
            continue
        for named, numbered in _named(c.get("value"), retiring).items():
            refuse(f"{cid}: its value names {named!r}{' by element' if numbered else ''} — "
                   "re-point it by hand first")
        rest = {k: v for k, v in c.items() if k not in ("id", "value")}
        for named in _named(rest, retiring):
            plan["review"].append({"claim": named, "kind": "named in prose", "items": [cid]})
    if plan["errors"]:
        return plan

    # ------------------------------------------------ the claims and their sources leave
    originals, writes = plan["_originals"], plan["_writes"]
    for fid in sorted({cid.split(":", 1)[0] for cid in pairs}):
        path, fact = by_id[fid]
        gone = [claims[cid] for cid in pairs if cid.split(":", 1)[0] == fid]
        fact["claims"] = [c for c in fact["claims"]
                          if not (isinstance(c, dict) and c.get("id") in pairs)]
        used = {k for c in fact["claims"] if isinstance(c, dict) for k in _sources_of(c)}
        sources = fact.get("sources") if isinstance(fact.get("sources"), dict) else {}
        pruned = sorted({k for c in gone for k in _sources_of(c)} & set(sources) - used)
        for k in pruned:
            del sources[k]
        if pruned:
            plan["sources_pruned"][fid] = pruned
        rel = str(path.relative_to(ledger_root))
        originals[rel], writes[rel] = path.read_text(encoding="utf-8"), _dump(fact)
        plan["files_touched"].append(rel)

    # ------------------------------------------------------------------ lineage
    lineage_path = ledger_root / "facts" / "LINEAGE.json"
    before = lineage_path.read_text(encoding="utf-8") if lineage_path.is_file() else None
    raw = json.loads(before) if before else {}
    for key, row in claim_rows.items():
        old = row_targets(row)
        if hit := [t for t in old if t in pairs]:
            plan["lineage_retargeted"].extend(
                {"key": key, "old_target": t, "new_target": as_to(pairs[t]),
                 "old_reason": row["reason"]} for t in hit)
            raw[key] = {"to": as_to(n for t in old for n in pairs.get(t, [t])),
                        "reason": "replaced"}
    for cid, tos in pairs.items():
        fid, short = cid.split(":", 1)
        to = as_to(tos)
        plan["rows"][cid] = {"to": to, "reason": "replaced"}
        for old_file in sorted(k for k, v in file_rows.items() if v.get("to") == fid):
            plan["rows"].setdefault(f"{old_file}:{short}", {"to": to, "reason": "replaced"})
    plan["rows"] = {k: v for k, v in plan["rows"].items() if k not in claim_rows}
    raw.update(plan["rows"])
    rel = str(lineage_path.relative_to(ledger_root))
    originals[rel], writes[rel] = before, json.dumps(raw, indent=1, ensure_ascii=False) + "\n"
    return plan


def apply_replace(ledger_root: Path, plan: dict, join=None, datasets=None) -> None:
    """Execute a refusal-free `plan_replace`, gated by `ath ledger check` (`apply_merge`)."""
    apply_merge(ledger_root, plan, join, datasets, verb="replace-claim")
