"""`ath ledger` — the ledger's deterministic surface.

Everything resolves through the instance (spec Part I §2.2): the ledger at
`ledger/`, the corpus at `corpus/` (the instance `visibility:` is the tenancy
floor), and the reference datasets `ref://` citations may name. There is
deliberately no bare `ledger` command.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Sequence
from pathlib import Path

from ath.manifest import ManifestError, Reference, find_root, load_instance, load_references
from ledger.corpora import CorpusJoin, RegisteredCorpus

_USAGE = """\
usage: ath ledger <command> [options...]

The ledger's deterministic surface (spec/ledger.md).

Commands:
  check         the validation contract (§13.1) — rc 1 on errors
  verify        evidence-content verification (§13.2): anchors resolve,
                quotes match verbatim; --stamp writes snapshot bindings
  resolve QUERY entity resolution before minting (#174) — id/name/alias/
                token candidates against the derived index; rc 1 on no match
  index         ensure/rebuild the derived resolution index (.cache/,
                uncommitted); --rebuild forces, --stats prints counts
  demands [ID]  the completeness rule layer (§14): a fact's demands with
                state visible (OPEN/BLOCKED/SATISFIED — satisfied hidden
                unless --all); --draft PATH evaluates a fact file not yet
                landed in the tree; no ID prints a ledger-wide per-rule
                summary. Never errors on open demands (rc 0 regardless).
  dedupe        coalescence proposer (#177) — candidate duplicate concepts/
                edges, near-duplicate predicates, dead schema surface;
                READ-ONLY, proposes only, never merges/writes; --json,
                --section concepts|predicates|schemas; --review [PATH]
                writes the concepts section as a self-contained HTML
                judgment page (#182) instead of printing it (default path
                <ledger>/.cache/dedupe-review.html)
  harvest       run the mechanical minting rules (harvest/*.yaml, §10):
                strip auto output, sweep the corpora, re-mint
  promote ID    move a hypothesis's proposed claim into its fact (§7.2)
  stamp ID      (re-)pin a correction's challenge to the claim state (§7.3)
  supersede OLD NEW  rewrite corpus citations old→new on re-capture, gated by
                content continuity; --retire reclaims the old bytes (§13.3)
  merge LOSER SURVIVOR  merge LOSER into SURVIVOR (#176, §4.1): claims re-key
                (shorts preserved, collisions renamed), sources unify,
                references rewrite ledger-wide, lineage row added, loser
                file deleted; dry-run by default, --apply executes, --json
                for the plan
  move-claim CLAIM TO --reason split|rekeyed  one claim leaves a file that
                lives on (§4.1, v49): TO is `fact:short` (the claim moves
                there, sources re-hoisted) or a bare fact id (the claim
                became that fact); internal references rewrite, the
                claim-grain lineage row is added; dry-run by default,
                --apply executes behind the check gate, --json for the plan;
                --batch FILE runs many moves (`CLAIM TO [REASON]` per line)
                behind one gate
  replace-claim CLAIM TO [TO ...]  a claim retires because other claims on
                the same fact now state what it stated (§4.1 `replaced`,
                v47.2): TO is the living claim that stands in its place, on the
                same text state, or the several that do together (v47.3).
                Refuses a disputed claim and one an open or standing
                interpretation or another claim's value names; lists for review
                what only a person can judge (quotes not found, the author's
                notes, prose naming it, status); dry-run by default, --apply
                behind the check gate, --json for the plan; --batch FILE retires
                many (`CLAIM TO [TO ...]` per line) in one pass
  migrate-ranged FACT PREDICATE  fold version-split claims into one ranged
                claim (v47.1, §5.6): revisions from the roster, the oldest
                claim's indices kept, later claims matched by authored notes
                or the auto-merge/adjudicate/append-and-close classes, inert
                migration closures, `ranged` lineage rows; dry-run by
                default, --apply behind the check gate, --json for the plan,
                --report PATH writes the plan + projections table; --batch
                FILE runs many folds (`FACT PREDICATE [SHORT]` per line)
                behind one gate; --no-corpus gates without the corpus join
  project REF   a ranged claim's projection (§12, v47.1): REF is
                [ledger://]{id}:{short}[@{expression}[/{tag}]|@{tag}][#{N}],
                resolved through the lineage map's one hop (a `ranged` row
                applies its projection and remaps #N); --json; rc 1 when
                unresolvable
  carry CLAIM --revision R  re-anchor a ranged claim's CARRIED elements at a
                `diffed` revision (v47.1, §5.6): each unchanged quote that
                matches exactly one formed segment of R's record becomes
                evidence there (carried → attested); ambiguity and misses go
                to the author; dry-run by default, --apply behind the check gate
  revision-diff CLAIM R1 R2  the derived view of a ranged claim between two
                reconciled revisions (v47.1, §5.6): opened, closed (with each
                closure's note and replaced_by), kept, pending-closure; --json
  projections   the {fact: {old version qualifier: projection}} table the
                `ranged` lineage rows carry (non-normative view); --json
  remap-el      §12.28 addressing remap for evidence anchors: legacy el=N →
                child-index paths, mapped against the artifacts (dry-run by
                default; --apply writes)
  remap-el-ordinal  v35 addressing remap for evidence anchors: dotted/legacy
                el= → document-order ordinals, mapped against the artifacts
                (dry-run by default; --apply writes)
  worklist REF  dependents to revisit — REF is a fact id, a corpus hash,
                or an invariant id
  scope SPEC    scope evaluation (§12.1) — seed, traverse, close. SPEC is a
                JSON object, a path to one, or '-' (stdin); prints the
                evaluation as JSON (--ids: member ids, one per line).
                Owner-plane and unfiltered: the read surface's /scope is
                where the publication filter applies
  regen         rewrite the generated views (VOCAB.md, the open-questions
                block; --coverage additionally sweeps corpora for coverage.md)
  export        plane-projected RDF projection of the fact graph (§15.7):
                --plane owner (default) | public | audience:{name}; --out
                DIR|- (default stdout); --gate runs the conformance gate
                (ISO/IEC 21838-1 Annex D.5.1) over the owner-plane export,
                honestly-unverifiable without a reasoner

All commands resolve the ledger, corpus, and reference datasets through the
instance config (athenaeum.yaml, walked up from the current directory; --root
to point elsewhere).
"""


def _base_parser(prog: str, description: str) -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog=prog, description=description)
    ap.add_argument("--root", type=Path, default=None,
                    help="instance root (default: walk up for athenaeum.yaml; "
                         "$ATHENAEUM_ROOT overrides)")
    return ap


def _system(root: Path | None) -> tuple[Path, CorpusJoin, dict[str, Reference]]:
    """(ledger root, corpus join, registered datasets by name) from the instance."""
    base = find_root(root)
    instance = load_instance(base)
    if not (instance.ledger_root / "facts").is_dir():
        raise ManifestError(f"{instance.ledger_root} has no facts/ — not a ledger tree "
                            "(spec/ledger.md §3)")
    registered = [
        RegisteredCorpus(
            name="corpus",
            root=instance.corpus_root,
            private=instance.visibility == "private",
        )
    ]
    datasets = {r.dataset: r for r in load_references(base)}
    return instance.ledger_root, CorpusJoin(registered), datasets


def _cmd_check(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger check", "Validate the ledger (spec/ledger.md §13.1).")
    ap.add_argument("--no-corpus", action="store_true",
                    help="skip the corpus join (resolution/binding-staleness/sensitivity "
                         "checks)")
    ns = ap.parse_args(list(argv))
    ledger_root, join, datasets = _system(ns.root)
    from ledger.check import run_check

    rep = run_check(ledger_root, join, datasets, no_corpus=ns.no_corpus)
    for n in rep.notes:
        print(f"note: {n}")
    for w in rep.warnings:
        print(f"WARN  {w}")
    for e in rep.errors:
        print(f"ERROR {e}")
    # The conformance gate (§13.1 Ontology / §15.7): runs at check time over the
    # owner-plane export + the registered spine, wherever the environment provides
    # a reasoner — honestly unverifiable where it cannot. No spine registered =
    # no ontology layer yet, nothing to gate; --no-corpus skips (no join).
    gate_failed = False
    if not ns.no_corpus and any(r.spine for r in datasets.values()):
        from ledger.export import ExportError, export_ledger, gate_owner_export

        base = find_root(ns.root)
        instance = load_instance(base)
        corpora_roots = [c.root for c in join.corpora]
        try:
            owner_text, _ = export_ledger(ledger_root, join, datasets, instance,
                                          plane="owner", corpora_roots=corpora_roots)
        except ExportError as e:
            print(f"note: conformance gate not run — owner-plane export failed: {e}")
        else:
            result, spine_notes = gate_owner_export(
                owner_text, list(datasets.values()), corpora_roots,
                work_dir=ledger_root / ".cache" / "gate",
            )
            for n in spine_notes:
                print(f"note: {n}")
            if result.status == "failed":
                print(f"ERROR conformance gate failed — {result.detail}")
                gate_failed = True
            else:
                print(f"note: conformance gate: {result.status} — {result.detail}")
    print(f"\n{rep.counts.get('facts', 0)} fact files, "
          f"{rep.counts.get('claims', 0)} claims, "
          f"{rep.counts.get('interpretations', 0)} interpretations — "
          f"{len(rep.errors)} errors, {len(rep.warnings)} warnings")
    return 0 if rep.ok and not gate_failed else 1


def _cmd_regen(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger regen",
                      "Rewrite the generated views (VOCAB.md, open-questions block).")
    ap.add_argument("--coverage", action="store_true",
                    help="also regenerate coverage.md (sweeps every corpus record)")
    ns = ap.parse_args(list(argv))
    ledger_root, join, _ = _system(ns.root)
    from ledger import views
    from ledger.model import load_json_dir
    from ledger.schemas import load_schemas

    facts, _ = load_json_dir(ledger_root, "facts/*/*.json")
    interps, _ = load_json_dir(ledger_root, "interpretations/*.json")
    schemas, _ = load_schemas(ledger_root)
    (ledger_root / views.VOCAB_PATH).write_text(
        views.fresh_vocab(ledger_root, facts), encoding="utf-8"
    )
    print(f"wrote {views.VOCAB_PATH}")
    fresh = views.fresh_openq(ledger_root, facts, interps, schemas)
    if fresh is None:
        print(f"{views.OPENQ_PATH}: markers missing — block not written", file=sys.stderr)
        return 1
    (ledger_root / views.OPENQ_PATH).write_text(fresh, encoding="utf-8")
    print(f"wrote the generated block in {views.OPENQ_PATH}")
    if ns.coverage:
        from ledger.coverage import COVERAGE_PATH, render_coverage

        (ledger_root / COVERAGE_PATH).write_text(
            render_coverage(ledger_root, join.corpora), encoding="utf-8"
        )
        print(f"wrote {COVERAGE_PATH}")
    _print_expectation_satisfaction(ledger_root, facts, interps, schemas)
    return 0


def _print_expectation_satisfaction(
    ledger_root: Path, facts: dict[Path, dict], interps: dict[Path, dict],
    schemas: dict[str, dict],
) -> None:
    """One line per schema declaring `expectations:` (§4.4): how much of the
    live population satisfies them. A newly-minted schema whose population
    already satisfies every expectation is otherwise silent everywhere — the
    §7.4 frontier only ever shows open/blocked demands — so an operator
    can't tell "bound and satisfied" from "matches nothing" without this."""
    from ledger import demands as demands_mod
    from ledger import values as values_mod
    from ledger.model import is_edge, is_redirect, load_lineage
    from ledger.schemas import load_domain_schemas

    live = [f for f in facts.values() if not is_redirect(f)]
    edges = [f for f in live if is_edge(f)]
    facts_by_id = {str(f.get("id")): f for f in live}
    rules, _ = demands_mod.load_demand_rules(ledger_root)
    kinds, _ = values_mod.load_kinds(ledger_root)
    lineage, _ = load_lineage(ledger_root)
    domain_schemas, _ = load_domain_schemas(ledger_root)
    summary = demands_mod.schema_expectation_satisfaction(
        schemas, facts_by_id, rules=rules, kinds=kinds, edges=edges,
        interps=list(interps.values()), lineage=lineage, domain_schemas=domain_schemas,
    )
    for ftype in sorted(summary):
        row = summary[ftype]
        if row["total"] == 0:
            print(f"{ftype}: expectations bind 0 concepts — schema matches nothing "
                  "in the live population")
        else:
            plural = "" if row["concepts"] == 1 else "s"
            print(f"{ftype}: {row['satisfied']}/{row['total']} expectations satisfied "
                  f"({row['concepts']} concept{plural})")


def _fact_ids(args: Sequence[str]) -> set[str]:
    """Fact ids from command-line arguments that may be ids or fact-file paths: an
    argument naming an existing `.json` file reads as the `id` that file declares."""
    out: set[str] = set()
    for a in args:
        p = Path(a)
        if a.endswith(".json") or p.is_file():
            try:
                fid = json.loads(p.read_text(encoding="utf-8")).get("id")
            except (OSError, json.JSONDecodeError, AttributeError) as e:
                raise ValueError(f"{a}: not a readable fact file ({e})") from e
            if not isinstance(fid, str):
                raise ValueError(f"{a}: declares no fact id")
            out.add(fid)
        else:
            out.add(a)
    return out


def _cmd_verify(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger verify",
                      "Verify evidence content: anchors + verbatim quotes (§13.2).")
    ap.add_argument("ids", nargs="*",
                    help="fact ids or fact-file paths to verify (default: all)")
    ap.add_argument("--stamp", action="store_true",
                    help="write snapshot-binding stamps on passing evidence")
    ns = ap.parse_args(list(argv))
    ledger_root, join, datasets = _system(ns.root)
    try:
        wanted = _fact_ids(ns.ids)
    except ValueError as e:
        print(f"ath ledger verify: {e}", file=sys.stderr)
        return 2
    import time
    from datetime import date

    from ledger.verify import verify_ledger

    started = time.monotonic()
    last = [0.0]

    def progress(done: int, total: int, current: str) -> None:
        # stderr, at most every 10 s (and on the first fact): a long run shows how far it is
        now = time.monotonic()
        if done and now - last[0] < 10:
            return
        last[0] = now
        print(f"verify: facts {done}/{total} ({100 * done // max(total, 1)}%) "
              f"{int(now - started)}s — {current}", file=sys.stderr, flush=True)

    res = verify_ledger(ledger_root, join, datasets, stamp=ns.stamp,
                        only_ids=wanted or None,
                        today=date.today().isoformat(), progress=progress)
    if missing := sorted(wanted - res.visited):
        # a named fact that matched nothing must never read as a clean pass
        print(f"ath ledger verify: no fact with id {', '.join(missing)} — nothing "
              "verified for it", file=sys.stderr)
        return 2
    for n in res.notes:
        print(f"note: {n}")
    for w in res.warnings:
        print(f"WARN  {w}")
    for e in res.errors:
        print(f"ERROR {e}")
    scoped = (f" ({res.record_scoped} record-scoped: anchor unresolvable, "
              "quote found record-wide)" if res.record_scoped else "")
    derived = (f" ({res.derived_resolved} derived-resolved via corpus resolver)"
              if res.derived_resolved else "")
    if res.demand:
        # (1.8, §13.2.4) the standing normalize-demand aggregate: deferred-surface
        # citations per record, claim evidence + interpretation references alike
        ranked = sorted(res.demand.items(), key=lambda kv: (-kv[1], kv[0]))
        print(f"\nnormalize demand — {len(res.demand)} record(s) cited on deferred "
              "surfaces (cite-then-pressure, §13.2.4):")
        for h, n in ranked[:10]:
            print(f"  corpus://{h[:12]}… x{n}")
        if len(ranked) > 10:
            print(f"  … and {len(ranked) - 10} more")
    deferred = f", {res.deferred} deferred" if res.deferred else ""
    print(f"\n{res.verified} verified{scoped}{derived}, {res.unverifiable} "
          f"unverifiable{deferred}, {res.stamped} stamped — {len(res.errors)} errors, "
          f"{len(res.warnings)} warnings")
    return 0 if res.ok else 1


def _cmd_resolve(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger resolve",
                      "Entity resolution before minting (#174).")
    ap.add_argument("query")
    ap.add_argument("--type", dest="type_filter", default=None,
                    help="filter candidates by type (concept/edge type, or interp kind)")
    ap.add_argument("--limit", type=int, default=15)
    ap.add_argument("--json", action="store_true", help="print the full candidate list as JSON")
    ap.add_argument("--ids", action="store_true", help="print bare ids only, one per line")
    ap.add_argument("--all", action="store_true", help="include interpretations")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger.index import load_or_build, resolve_query

    idx = load_or_build(ledger_root)
    cands = resolve_query(idx, ns.query, type_filter=ns.type_filter,
                          include_interpretations=ns.all, limit=ns.limit)
    if ns.json:
        print(json.dumps(cands, indent=2))
    elif ns.ids:
        for c in cands:
            print(c["id"])
    else:
        for c in cands:
            basis = c["basis"]
            if c.get("note"):
                basis = f"{basis}, {c['note']}"
            print(f"{c['id']}\t{c['type']}\t{c['name']}\t({basis})")
    return 0 if cands else 1


def _cmd_index(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger index",
                      "Ensure/rebuild the derived resolution index (uncommitted, .cache/).")
    ap.add_argument("--rebuild", action="store_true", help="force a rebuild")
    ap.add_argument("--stats", action="store_true", help="print index statistics")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger import index as index_mod

    if ns.rebuild:
        idx = index_mod.build_index(ledger_root)
        index_mod.write_cache(ledger_root, idx)
        print(f"rebuilt ({idx['stamp']['files']} files)")
    else:
        fresh = index_mod.is_fresh(ledger_root)
        idx = index_mod.load_or_build(ledger_root)
        print("fresh" if fresh else f"rebuilt ({idx['stamp']['files']} files)")
    if ns.stats:
        print(f"entries: {len(idx['entries'])}  names: {len(idx['names'])}  "
              f"citations: {len(idx['citations'])}  skipped: {len(idx['skipped'])}")
        print(f"stamp: {idx['stamp']}")
    return 0


def _print_demands(demands: list[dict], *, show_satisfied: bool) -> None:
    from ledger import demands as demands_mod

    if not demands:
        print("no demands apply")
        return
    by_state: dict[str, list[dict]] = {"open": [], "blocked": [], "satisfied": []}
    for d in demands:
        by_state.setdefault(str(d.get("state")), []).append(d)
    if not show_satisfied and not by_state["open"] and not by_state["blocked"]:
        print(f"all {len(demands)} demands satisfied")
        return
    for state in ("open", "blocked", "satisfied"):
        if state == "satisfied" and not show_satisfied:
            continue
        items = by_state.get(state, [])
        if not items:
            continue
        print(f"{state.upper()} ({len(items)}):")
        for d in items:
            line = f"  {d['fact']} owes {d['field']} ({d['rule']})"
            if d.get("why"):
                line += f" — {d['why']}"
            if state == "satisfied" and d.get("satisfied_by"):
                line += f" ← {d['satisfied_by']}"
            print(line)
            shape_label = demands_mod.format_shape(d.get("shape") or {})
            if shape_label:
                print(f"    {shape_label}")
            if state == "blocked" and d.get("need"):
                need = d["need"]
                print(f"    blocked on {need.get('action', '?')}: {need.get('why', '')}")


def _print_intent_trailer(fact: dict, schemas: dict[str, dict]) -> None:
    """The type's declared `normalization_intent` (§4.4), when one exists —
    the enqueue-with-intent seam (§6.3) is agent-side; this just makes the
    intent readable at the demand surface, beside the fields it's owed for."""
    schema = schemas.get(str(fact.get("type"))) or {}
    intent = schema.get("normalization_intent")
    if not intent:
        return
    print(f"\nnormalization_intent (schemas/{fact.get('type')}.yaml):")
    for line in str(intent).strip("\n").splitlines():
        print(f"  {line}")


def _cmd_demands(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger demands",
        "The completeness rule layer (§14): a fact's demands, or a ledger-wide summary.",
    )
    ap.add_argument("fact_id", nargs="?", default=None,
                    help="fact id to evaluate (omit for a ledger-wide per-rule summary)")
    ap.add_argument("--draft", metavar="PATH", default=None,
                    help="evaluate a draft fact JSON file not yet landed in the tree")
    ap.add_argument("--all", action="store_true", help="also show satisfied demands")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger import demands as demands_mod
    from ledger import values as values_mod
    from ledger.model import is_edge, is_redirect, load_json_dir, load_lineage
    from ledger.schemas import load_schemas

    facts, _ = load_json_dir(ledger_root, "facts/*/*.json")
    interps, _ = load_json_dir(ledger_root, "interpretations/*.json")
    schemas, _ = load_schemas(ledger_root)
    kinds, _ = values_mod.load_kinds(ledger_root)
    rules, rule_errors = demands_mod.load_demand_rules(ledger_root)
    lineage, _ = load_lineage(ledger_root)
    for e in rule_errors:
        print(f"WARN  {e}", file=sys.stderr)

    live = [f for f in facts.values() if not is_redirect(f)]
    edges = [f for f in live if is_edge(f)]
    facts_by_id = {str(f.get("id")): f for f in live}
    interp_list = list(interps.values())

    def _evaluate(fact: dict) -> list[dict]:
        return demands_mod.evaluate_demands(
            fact, rules=rules, schemas=schemas, kinds=kinds,
            facts_by_id=facts_by_id, edges=edges, interps=interp_list, lineage=lineage,
        )

    if ns.draft:
        try:
            fact = json.loads(Path(ns.draft).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as e:
            print(f"ath ledger demands: {ns.draft}: {e}", file=sys.stderr)
            return 1
        _print_demands(_evaluate(fact), show_satisfied=ns.all)
        _print_intent_trailer(fact, schemas)
        return 0

    if ns.fact_id:
        fact = facts_by_id.get(ns.fact_id)
        if fact is None:
            print(f"ath ledger demands: unknown fact {ns.fact_id!r}", file=sys.stderr)
            return 1
        _print_demands(_evaluate(fact), show_satisfied=ns.all)
        _print_intent_trailer(fact, schemas)
        return 0

    # no id: a ledger-wide summary — counts per rule, by state
    counts: dict[str, dict[str, int]] = {}
    for fact in live:
        for d in _evaluate(fact):
            bucket = counts.setdefault(str(d["rule"]), {"open": 0, "blocked": 0, "satisfied": 0})
            bucket[str(d["state"])] += 1
    if not counts:
        print("no demands")
        return 0
    for rule_id in sorted(counts):
        b = counts[rule_id]
        print(f"{rule_id}\topen={b['open']}\tblocked={b['blocked']}\tsatisfied={b['satisfied']}")
    return 0


def _cmd_dedupe(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger dedupe",
        "Coalescence proposer (#177) — candidate duplicate concepts/edges, "
        "near-duplicate predicates, dead schema surface. READ-ONLY: proposes, "
        "never merges or writes.",
    )
    ap.add_argument("--json", action="store_true", help="print the full report as JSON")
    ap.add_argument("--section", choices=["concepts", "predicates", "schemas"], default=None,
                    help="restrict to one section (default: all three)")
    ap.add_argument(
        "--review", nargs="?", const="", default=None, metavar="PATH",
        help="write the concepts section as a self-contained HTML judgment page (#182) "
             "to PATH (default: <ledger_root>/.cache/dedupe-review.html) instead of "
             "printing it; composes with nothing else",
    )
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger.dedupe import propose

    if ns.review is not None:
        if ns.json:
            print("ath ledger dedupe: --review cannot be combined with --json",
                  file=sys.stderr)
            return 2
        from ledger.review import classify_groups, render_review

        report = propose(ledger_root)
        page = render_review(ledger_root, report)
        out_path = Path(ns.review) if ns.review else ledger_root / ".cache" / "dedupe-review.html"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = out_path.with_name(out_path.name + ".tmp")
        tmp.write_text(page, encoding="utf-8")
        os.replace(tmp, out_path)
        open_n, adjudicated_n = classify_groups(ledger_root, report["concepts"])
        print(f"review page: {out_path} ({open_n} open, {adjudicated_n} adjudicated groups)")
        return 0

    report = propose(ledger_root)
    if ns.section:
        report = {ns.section: report[ns.section], "skipped": report["skipped"]}
    if ns.json:
        print(json.dumps(report, indent=2))
        return 0

    if "concepts" in report:
        concepts = report["concepts"]
        print(f"== concepts ({len(concepts)} candidate group(s)) ==")
        for c in concepts:
            if c["basis"] == "name-collision":
                print(f"name-collision\t{c['key']}\t" + "\t".join(c["ids"]))
            elif c["basis"] == "id-containment":
                print(f"id-containment\t{c['type']}\t" + "\t".join(c["ids"]))
            else:
                print(f"shared-external-id\t{c['key']}\t" + "\t".join(c["ids"]))
        print()

    if "predicates" in report:
        preds = report["predicates"]
        print(f"== predicates ({len(preds)} candidate pair(s)) ==")
        for p in preds:
            print(f"{p['basis']}\t{p['a']} ({p['count_a']})\t{p['b']} ({p['count_b']})")
        print()

    if "schemas" in report:
        s = report["schemas"]
        print(f"== schemas ({len(s['reports'])} schema(s)) ==")
        for r in s["reports"]:
            print(f"{r['type']}\tfacts={r['fact_count']}\t"
                  f"unused_fields={r['unused_fields']}\tunused_roles={r['unused_roles']}\t"
                  f"all_fields_unused={r['all_fields_unused']}")
        print(f"\nschemaless types ({len(s['schemaless_types'])}):")
        for row in s["schemaless_types"]:
            print(f"{row['type']}\t{row['fact_count']} fact(s)")
        print()

    if report["skipped"]:
        print(f"skipped ({len(report['skipped'])}):")
        for s in report["skipped"]:
            print(f"  {s}")
    return 0


def _cmd_harvest(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger harvest",
                      "Strip auto output, sweep the corpora, re-mint (§10).")
    ns = ap.parse_args(list(argv))
    ledger_root, join, _ = _system(ns.root)
    from ledger.harvest import run_harvest

    run = run_harvest(ledger_root, join.corpora)
    for n in run.notes:
        print(f"note: {n}")
    print(f"stripped {run.stripped_files} auto files + {run.stripped_entries} entries; "
          f"{run.matched_records} record matches → {run.minted} concepts minted, "
          f"{run.rostered} rostered, {run.claimed} claims")
    print("run `ath ledger regen && ath ledger check` to refresh views and validate")
    return 0


def _cmd_promote(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger promote",
        "Promote a claim-shaped hypothesis (§7.2): land its `proposes` draft claim, "
        "minting the fact its `proposes_new` names first.",
    )
    ap.add_argument("id")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger.promote import PromoteError, promote

    try:
        landed = promote(ledger_root, ns.id)
    except PromoteError as e:
        print(f"ath ledger promote: {e}", file=sys.stderr)
        return 1
    print(f"promoted → {landed}")
    return 0


def _cmd_stamp(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger stamp", "(Re-)pin a correction's challenge (§7.3).")
    ap.add_argument("id")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger.promote import PromoteError, stamp

    try:
        state = stamp(ledger_root, ns.id)
    except PromoteError as e:
        print(f"ath ledger stamp: {e}", file=sys.stderr)
        return 1
    print(f"pinned {ns.id} → {state}")
    return 0


def _cmd_worklist(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger worklist",
                      "Dependents to revisit for a fact id / corpus hash / invariant.")
    ap.add_argument("ref")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger.worklist import worklist

    rows = worklist(ledger_root, ns.ref)
    for row in rows:
        print(row)
    print(f"\n{len(rows)} dependents")
    return 0


def _read_scope_spec(arg: str) -> dict:
    """The scope spec from the CLI argument: inline JSON (starts with `{` or
    `[`), `-` for stdin, else a path. Raises ValueError with a clear message."""
    if arg == "-":
        raw, where = sys.stdin.read(), "stdin"
    elif arg.lstrip()[:1] in ("{", "["):
        raw, where = arg, "argument"
    else:
        path = Path(arg)
        if not path.is_file():
            raise ValueError(f"{arg}: not a file (a spec is inline JSON, a path, or '-')")
        raw, where = path.read_text(encoding="utf-8"), str(path)
    try:
        spec = json.loads(raw)
    except json.JSONDecodeError as e:
        raise ValueError(f"{where}: spec is not valid JSON: {e}") from e
    if not isinstance(spec, dict):
        raise ValueError(f"{where}: scope spec must be a JSON object")
    return spec


def _cmd_scope(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger scope",
        "Evaluate a scope spec (spec/ledger.md §12.1): seed, traverse, close — the one "
        "library call, as a shell primitive. Owner-plane: the result is the full "
        "membership; the read surface's /scope applies the publication filter.")
    ap.add_argument("spec", help="the scope spec: inline JSON, a path to a JSON file, "
                                 "or '-' to read stdin")
    ap.add_argument("--ids", action="store_true",
                    help="print member ids one per line instead of the JSON result")
    ns = ap.parse_args(list(argv))
    try:
        spec = _read_scope_spec(ns.spec)
    except ValueError as e:
        print(f"ath ledger scope: {e}", file=sys.stderr)
        return 2
    ledger_root, join, datasets = _system(ns.root)
    from ledger.scope import evaluate_scope

    try:
        result = evaluate_scope(
            ledger_root, spec,
            references=list(datasets.values()),
            corpora_roots=[c.root for c in join.corpora],
        )
    except (ValueError, NotImplementedError) as e:
        print(f"ath ledger scope: {e}", file=sys.stderr)
        return 2
    if ns.ids:
        for m in result["members"]:
            print(m["id"])
    else:
        print(json.dumps(result, indent=2, sort_keys=True))
    return 0


def _cmd_supersede(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger supersede",
                      "Rewrite corpus citations old→new when a record is re-captured (§13.3).")
    ap.add_argument("old", help="the superseded record hash")
    ap.add_argument("new", help="the replacement record hash")
    ap.add_argument("--retire", action="store_true",
                    help="reclaim the old record's bytes (corpus rm) once no diverged "
                         "citation still references it")
    ns = ap.parse_args(list(argv))
    ledger_root, join, _ = _system(ns.root)
    from ledger.supersede import SupersedeError, resolve_hash_arg, supersede

    try:
        old = resolve_hash_arg(join, ns.old)
        new = resolve_hash_arg(join, ns.new)
    except SupersedeError as e:
        print(f"ath ledger supersede: {e}", file=sys.stderr)
        return 2

    res = supersede(ledger_root, old, new, join, retire=ns.retire)
    if not res.ok:
        print(f"ath ledger supersede: {res.note}", file=sys.stderr)
        return 2
    for rw in res.rewrites:
        print(f"rewrote  {rw.fact}: {rw.old_uri[:20]}… → corpus://{res.new[:12]}…")
    for dv in res.divergences:
        print(f"DIVERGED {dv.fact}: {dv.uri[:20]}… [{dv.address}] — left as-is, re-anchor it")
    if res.retired:
        print(f"retired old record {res.old[:12]}… (bytes reclaimed)")
    if res.note:
        print(f"note: {res.note}")
    print(
        f"\n{len(res.rewrites)} citation(s) rewritten across {len(res.facts_touched)} fact(s), "
        f"{len(res.divergences)} diverged"
    )
    # A leftover divergence is a real problem to resolve; signal it non-zero.
    return 1 if res.divergences else 0


def _print_merge_plan(summary: dict, loser: str, survivor: str, *, dry_run: bool) -> None:
    label = "DRY RUN" if dry_run else "APPLYING"
    print(f"[{label}] merge {loser} → {survivor}")
    if summary["errors"]:
        print("REFUSED:")
        for e in summary["errors"]:
            print(f"  {e}")
        return
    for w in summary["warnings"]:
        print(f"warn: {w}")
    renamed = {r["old"] for r in summary["claim_renames"]}
    print(f"claims moved: {len(summary['claims_moved'])}")
    for row in summary["claims_moved"]:
        mark = " (renamed)" if row["old"] in renamed else ""
        print(f"  {row['old']} -> {row['new']}{mark}")
    if summary["sources_unified"]:
        print(f"sources unified: {len(summary['sources_unified'])}")
        for row in summary["sources_unified"]:
            note = f" — {row['note']}" if row.get("note") else ""
            print(f"  {row['loser_key']} -> {row['survivor_key']} ({row['target']}){note}")
    if summary["sources_added"]:
        print(f"sources added (fresh keys): {len(summary['sources_added'])}")
        for row in summary["sources_added"]:
            print(f"  {row['loser_key']} -> {row['new_key']} ({row['target']})")
    if summary["aliases_added"]:
        print(f"aliases added: {', '.join(summary['aliases_added'])}")
    if summary["meta"]:
        print(f"meta: {summary['meta']}")
    if summary["sensitivity"]:
        print(f"sensitivity: {summary['sensitivity']}")
    if summary["artifacts_added"]:
        print(f"artifacts added: {len(summary['artifacts_added'])}")
    if summary["references_rewritten"]:
        print(f"references rewritten: {len(summary['references_rewritten'])}")
        for row in summary["references_rewritten"]:
            extra = " ".join(f"{k}={v}" for k, v in row.items() if k not in ("file", "kind"))
            print(f"  {row['file']} :: {row['kind']} {extra}")
    if summary["challenges_repinned"]:
        print(f"challenges re-pinned: {len(summary['challenges_repinned'])}")
        for row in summary["challenges_repinned"]:
            print(f"  {row['interp']} :: {row['claim']} {row['old_state']} -> {row['new_state']}")
    print(f"lineage row: {loser} -> {survivor}")
    if summary["lineage_retargeted"]:
        print(f"lineage rows retargeted: {len(summary['lineage_retargeted'])}")
        for row in summary["lineage_retargeted"]:
            print(f"  {row['key']}: {row['old_target']} -> {row['new_target']}")
    print(f"files touched: {len(summary['files_touched'])}")
    for f in summary["files_touched"]:
        print(f"  {f}")
    print(f"files deleted: {summary['files_deleted']}")


def _cmd_merge(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger merge",
        "Merge a losing fact into a survivor (#176, §4.1) — dry-run by default.",
    )
    ap.add_argument("loser")
    ap.add_argument("survivor")
    ap.add_argument("--apply", action="store_true", help="execute the merge (default: dry-run)")
    ap.add_argument("--json", action="store_true", help="print the full plan as JSON")
    ns = ap.parse_args(list(argv))
    ledger_root, join, datasets = _system(ns.root)
    from ledger.merge import MergeError, apply_merge, plan_merge

    plan = plan_merge(ledger_root, join, ns.loser, ns.survivor)
    summary = {k: v for k, v in plan.items() if not k.startswith("_")}
    if ns.json:
        print(json.dumps(summary, indent=2))
    else:
        _print_merge_plan(summary, ns.loser, ns.survivor, dry_run=not ns.apply)
    if summary["errors"]:
        return 1
    if not ns.apply:
        print("\n(dry run — pass --apply to execute)")
        return 0
    try:
        apply_merge(ledger_root, plan, join, datasets)
    except MergeError as e:
        print(f"ath ledger merge: {e}", file=sys.stderr)
        return 1
    print(f"\napplied: {ns.loser} → {ns.survivor}")
    return 0


def _cmd_move_claim(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger move-claim",
        "Move one claim out of a file that lives on (§4.1, v49) — dry-run by default.",
    )
    ap.add_argument("claim", nargs="?", help="the claim id that moves (`file-id:short`)")
    ap.add_argument("to", nargs="?", help="`fact-id:short` (the claim moves there) or "
                                          "`fact-id` (the claim became that fact)")
    ap.add_argument("--reason", choices=["split", "rekeyed"],
                    help="split: it became, or joined, another fact; rekeyed: it moved "
                         "to a sibling concept (with --batch: the default for a line that "
                         "names none)")
    ap.add_argument("--batch", type=Path, metavar="FILE",
                    help="many moves, one `CLAIM TO [REASON]` per line (`#` comments), "
                         "applied in order behind ONE check gate — any refusal or new "
                         "check error rolls them all back")
    ap.add_argument("--apply", action="store_true", help="execute (default: dry-run)")
    ap.add_argument("--json", action="store_true", help="print the full plan as JSON")
    ns = ap.parse_args(list(argv))
    if ns.batch is not None:
        if ns.claim or ns.to:
            ap.error("--batch takes its moves from FILE, not CLAIM TO")
        try:
            moves = _read_move_batch(ns.batch, ns.reason)
        except (OSError, ValueError) as e:
            ap.error(str(e))
    else:
        if not (ns.claim and ns.to and ns.reason):
            ap.error("CLAIM, TO and --reason are required (or --batch FILE)")
        moves = [(ns.claim, ns.to, ns.reason)]
    ledger_root, join, datasets = _system(ns.root)
    from ledger.moveclaim import MoveError, apply_moves, preview_moves

    plans = preview_moves(ledger_root, moves)
    summaries = [{k: v for k, v in plan.items() if not k.startswith("_")} for plan in plans]
    if ns.json:
        print(json.dumps(summaries[0] if ns.batch is None else summaries, indent=2))
    else:
        for summary in summaries:
            _print_move(summary, ns.apply)
    refused = any(summary["errors"] for summary in summaries)
    if refused:
        if ns.batch is not None:
            print(f"\nrefused at move {len(summaries)} of {len(moves)}; nothing applied",
                  file=sys.stderr)
        return 1
    if not ns.apply:
        print("\n(dry run — pass --apply to execute)")
        return 0
    try:
        apply_moves(ledger_root, moves, join, datasets)
    except MoveError as e:
        print(f"ath ledger move-claim: {e}", file=sys.stderr)
        return 1
    if ns.batch is None:
        print(f"\napplied: {ns.claim} → {ns.to}")
    else:
        print(f"\napplied {len(moves)} moves behind one check gate")
    return 0


def _read_move_batch(path: Path, default_reason: str | None) -> list[tuple[str, str, str]]:
    """`CLAIM TO [REASON]` per line; blank lines and `#` comments skipped."""
    moves: list[tuple[str, str, str]] = []
    for ln, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        parts = raw.split("#", 1)[0].split()
        if not parts:
            continue
        if len(parts) not in (2, 3):
            raise ValueError(f"{path}:{ln}: expected `CLAIM TO [REASON]`, got {raw.strip()!r}")
        reason = parts[2] if len(parts) == 3 else default_reason
        if reason is None:
            raise ValueError(f"{path}:{ln}: no REASON and no --reason default")
        moves.append((parts[0], parts[1], reason))
    if not moves:
        raise ValueError(f"{path}: no moves")
    return moves


def _print_move(summary: dict, apply: bool) -> None:
    print(f"[{'APPLYING' if apply else 'DRY RUN'}] move-claim {summary['claim']} → "
          f"{summary['to']} ({summary['reason']})")
    for e in summary["errors"]:
        print(f"  REFUSED: {e}")
    for w in summary["warnings"]:
        print(f"  WARN   {w}")
    for r in summary["references_rewritten"]:
        print(f"  rewrite {r['kind']} in {r['file']}")
    for r in summary["challenges_repinned"]:
        print(f"  repin  challenge {r['interp']}")
    for r in summary["lineage_retargeted"]:
        print(f"  retarget lineage {r['key']}: {r['old_target']} → {r['new_target']}")
    for key, row in summary["lineage_row"].items():
        print(f"  lineage {key} → {row['to']} ({row['reason']})")


def _cmd_replace_claim(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger replace-claim",
        "Retire a claim that other claims on its fact now stand in for (§4.1 `replaced`, "
        "v47.2) — dry-run by default.",
    )
    ap.add_argument("claim", nargs="?", help="the claim id that retires (`file-id:short`)")
    ap.add_argument("to", nargs="*", help="the living claim on the same fact that stands in "
                                          "its place, or the several that do together")
    ap.add_argument("--batch", type=Path, metavar="FILE",
                    help="many, one `CLAIM TO [TO ...]` per line (`#` comments), in one pass "
                         "behind ONE check gate")
    ap.add_argument("--apply", action="store_true", help="execute (default: dry-run)")
    ap.add_argument("--json", action="store_true",
                    help="print the full plan as JSON, every item for review included")
    ns = ap.parse_args(list(argv))
    if ns.batch is not None:
        if ns.claim or ns.to:
            ap.error("--batch takes its claims from FILE, not CLAIM TO")
        try:
            rows = [ln.split("#", 1)[0].split()
                    for ln in ns.batch.read_text(encoding="utf-8").splitlines()]
        except OSError as e:
            ap.error(str(e))
        if bad := next((r for r in rows if len(r) == 1), None):
            ap.error(f"{ns.batch}: expected `CLAIM TO [TO ...]`, got {bad[0]!r}")
        batch = [(r[0], r[1:]) for r in rows if r]
    elif ns.claim and ns.to:
        batch = [(ns.claim, ns.to)]
    else:
        ap.error("CLAIM and TO are required (or --batch FILE)")
    ledger_root, join, datasets = _system(ns.root)
    from ledger.replaceclaim import ReplaceError, apply_replace, plan_replace

    plan = plan_replace(ledger_root, batch)
    if ns.json:
        print(json.dumps({k: v for k, v in plan.items() if not k.startswith("_")}, indent=2,
                         ensure_ascii=False))
    else:
        _print_replace(plan, ns.apply)
    if plan["errors"]:
        print(f"\nrefused ({len(plan['errors'])} reasons); nothing applied", file=sys.stderr)
        return 1
    if not ns.apply:
        print("\n(dry run — pass --apply to execute)", file=sys.stderr if ns.json else None)
        return 0
    try:
        apply_replace(ledger_root, plan, join, datasets)
    except ReplaceError as e:
        print(f"ath ledger replace-claim: {e}", file=sys.stderr)
        return 1
    print(f"\napplied: {len(plan['replaced'])} claim(s) retired as replaced",
          file=sys.stderr if ns.json else None)
    return 0


def _print_replace(plan: dict, apply: bool) -> None:
    from ledger.model import row_targets

    mode = "APPLYING" if apply else "DRY RUN"
    n = sum(r["elements"] for r in plan["replaced"].values())
    print(f"[{mode}] replace-claim: {len(plan['replaced'])} claim(s), {n} element(s)")
    for e in plan["errors"]:
        print(f"  REFUSED: {e}")
    for w in plan["warnings"]:
        print(f"  WARN   {w}")
    for key, row in plan["rows"].items():
        print(f"  lineage {key} → {', '.join(row_targets(row))} (replaced)")
    for r in plan["lineage_retargeted"]:
        print(f"  retarget lineage {r['key']}: {r['old_target']} → "
              f"{', '.join(row_targets({'to': r['new_target']}))} "
              f"({r['old_reason']} → replaced)")
    for fid, keys in plan["sources_pruned"].items():
        print(f"  sources leave {fid}: {', '.join(keys)}")
    for r in plan["review"]:
        items = r["items"]
        first = items[0] if isinstance(items[0], str) else json.dumps(items[0],
                                                                      ensure_ascii=False)
        print(f"  review {r['claim']}: {r['kind']} ({len(items)}): {first[:140]}")
    print(f"  notes that only locate a quote, not listed: {plan['location_only']}")


def _print_fold(plan: dict, apply: bool) -> None:
    mode = "APPLYING" if apply else "DRY RUN"
    print(f"[{mode}] migrate-ranged {plan['fact']} {plan['predicate']}")
    for e in plan["errors"]:
        print(f"  REFUSED: {e}")
    rep = plan.get("report") or {}
    for k in ("revisions", "elements", "closures", "auto_merge", "authored_continue",
              "authored_changed", "appended", "migration_closures",
              "authored_closures", "lifecycle_closures", "locators_moved",
              "note_parts_dropped"):
        if k in rep:
            print(f"  {k}: {rep[k]}")
    if rep.get("authored_unmarked"):
        print(f"  WARN authored_unmarked: {len(rep['authored_unmarked'])} element(s) in "
              "an identity-noted claim carry no note — appended as new, their "
              "predecessors closed for real (see --json/--report)")
    if rep.get("adjudicate"):
        print(f"  adjudicate: {len(rep['adjudicate'])} pair(s) (see --json/--report)")
    for key, row in plan.get("rows", {}).items():
        print(f"  lineage {key} → {row['to']} @{row.get('projection')}")
    for r in plan.get("references_rewritten", []):
        print(f"  rewrite based_on in {r}")


def _cmd_migrate_ranged(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger migrate-ranged",
                      "Fold one fact's version-split claims of a ranged predicate into one "
                      "ranged claim (v47.1) — dry-run by default.")
    ap.add_argument("fact", nargs="?")
    ap.add_argument("predicate", nargs="?")
    ap.add_argument("--short", default=None,
                    help="the folded claim's short (default: the predicate)")
    ap.add_argument("--batch", type=Path, metavar="FILE",
                    help="many folds, one `FACT PREDICATE [SHORT]` per line (`#` comments), "
                         "applied in order behind ONE check gate — any refusal or new "
                         "check error rolls them all back")
    ap.add_argument("--no-corpus", action="store_true",
                    help="gate on `ath ledger check --no-corpus`: skips the corpus join, "
                         "so resolution and sensitivity are NOT re-checked — run the full "
                         "check afterwards")
    ap.add_argument("--apply", action="store_true", help="execute (default: dry-run)")
    ap.add_argument("--json", action="store_true", help="print the plan as JSON")
    ap.add_argument("--report", type=Path, default=None, metavar="PATH",
                    help="write the plan (claim, rows, report, projections) as JSON")
    ns = ap.parse_args(list(argv))
    if ns.batch is not None:
        if ns.fact or ns.predicate or ns.short:
            ap.error("--batch takes its folds from FILE, not FACT PREDICATE/--short")
        try:
            folds = _read_fold_batch(ns.batch)
        except (OSError, ValueError) as e:
            ap.error(str(e))
    else:
        if not (ns.fact and ns.predicate):
            ap.error("FACT and PREDICATE are required (or --batch FILE)")
        folds = [(ns.fact, ns.predicate, ns.short)]
    ledger_root, join, datasets = _system(ns.root)
    from ledger.migrate_ranged import FoldError, apply_folds, plan_fold, preview_folds

    plans = (preview_folds(ledger_root, folds) if ns.batch is not None
             else [plan_fold(ledger_root, ns.fact, ns.predicate, ns.short)])
    summaries = [{k: v for k, v in plan.items() if not k.startswith("_")} for plan in plans]
    doc = summaries[0] if ns.batch is None else summaries
    if ns.report is not None:
        ns.report.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n",
                             encoding="utf-8")
    if ns.json:
        print(json.dumps(doc, indent=2, ensure_ascii=False))
    else:
        for plan in plans:
            _print_fold(plan, ns.apply)
    if any(plan["errors"] for plan in plans):
        if ns.batch is not None:
            print(f"\nrefused at fold {len(plans)} of {len(folds)}; nothing applied",
                  file=sys.stderr)
        return 1
    if not ns.apply:
        print("\n(dry run — pass --apply to execute)")
        return 0
    try:
        applied = apply_folds(ledger_root, folds, None if ns.no_corpus else join, datasets)
    except FoldError as e:
        print(f"ath ledger migrate-ranged: {e}", file=sys.stderr)
        return 1
    print()
    for plan in applied:
        print(f"applied: {', '.join(plan['retired']) or plan['fact']} → "
              f"{plan['claim']['id']}")
    if ns.batch is not None:
        print(f"{len(applied)} folds behind one check gate")
    if ns.no_corpus:
        print("gated without the corpus join — run `ath ledger check` before committing")
    return 0


def _read_fold_batch(path: Path) -> list[tuple[str, str, str | None]]:
    """`FACT PREDICATE [SHORT]` per line; blank lines and `#` comments skipped."""
    folds: list[tuple[str, str, str | None]] = []
    for ln, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        parts = raw.split("#", 1)[0].split()
        if not parts:
            continue
        if len(parts) not in (2, 3):
            raise ValueError(f"{path}:{ln}: expected `FACT PREDICATE [SHORT]`, "
                             f"got {raw.strip()!r}")
        folds.append((parts[0], parts[1], parts[2] if len(parts) == 3 else None))
    if not folds:
        raise ValueError(f"{path}: no folds")
    return folds


def _cmd_project(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger project",
                      "A ranged claim's projection at one revision (§12, v47.1).")
    ap.add_argument("ref")
    ap.add_argument("--json", action="store_true")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger import ranged as ranged_mod

    by_id, claim_rows, lineage, ranged_field = ranged_mod.load_reference_context(ledger_root)
    r = ranged_mod.resolve_reference(ns.ref, by_id, claim_rows, lineage, ranged_field)
    doc = ranged_mod.projection_json(r)
    if ns.json:
        print(json.dumps(doc, indent=2, ensure_ascii=False))
    else:
        for hop in r.hops:
            print(f"via {hop}")
        if r.claim_ids:
            print(f"replaced: {r.replaced} is retired; it stands for all of these, different "
                  f"claims, each read by its own id (§12): {', '.join(r.claim_ids)}")
        elif r.replaced:
            print(f"replaced: {r.replaced} is retired; what follows is {r.claim_id}, "
                  "a different claim (§12)")
        if r.projection is not None:
            p = r.projection
            print(f"{r.claim_id} @{r.selection} → revision {p.revision} "
                  f"(status {p.status}; through {', '.join(p.through)})")
            for el in doc["elements"]:
                print(f"  #{el['index']}\t{el['mode']}\t"
                      f"{json.dumps(el['value'], ensure_ascii=False)[:120]}")
            for c in p.closures:
                print(f"  closed #{c.get('element')}: {c.get('note', '')}")
        elif r.whole is not None:
            print(f"{r.claim_id}: read whole")
        if r.error:
            print(f"unresolvable: {r.error}", file=sys.stderr)
    return 1 if r.error else 0


def _cmd_carry(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger carry",
                      "Upgrade a ranged claim's carried elements to attested by exact, "
                      "unique quote match (v47.1) — dry-run by default.")
    ap.add_argument("claim")
    ap.add_argument("--revision", required=True)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--json", action="store_true")
    ns = ap.parse_args(list(argv))
    ledger_root, join, datasets = _system(ns.root)
    from ledger.carry import CarryError, apply_carry, plan_carry

    plan = plan_carry(ledger_root, join, ns.claim, ns.revision)
    summary = {k: v for k, v in plan.items() if not k.startswith("_")}
    if ns.json:
        print(json.dumps(summary, indent=2, ensure_ascii=False))
    else:
        print(f"[{'APPLYING' if ns.apply else 'DRY RUN'}] carry {ns.claim} at {ns.revision}: "
              f"{len(plan['carried'])} re-anchored, {len(plan['to_author'])} to the author")
        for e in plan["errors"]:
            print(f"  REFUSED: {e}")
        for a in plan["to_author"]:
            print(f"  author #{a['element']}: {a['why']}")
    if plan["errors"]:
        return 1
    if not ns.apply:
        print("\n(dry run — pass --apply to execute)")
        return 0
    try:
        apply_carry(ledger_root, plan, join, datasets)
    except CarryError as e:
        print(f"ath ledger carry: {e}", file=sys.stderr)
        return 1
    return 0


def _cmd_revision_diff(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger revision-diff",
                      "What a ranged claim opens and closes between two revisions — a "
                      "derived view, never authored knowledge (v47.1, §5.6).")
    ap.add_argument("claim", help="the ranged claim id (`fact:short`)")
    ap.add_argument("r1")
    ap.add_argument("r2")
    ap.add_argument("--json", action="store_true")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger import ranged as ranged_mod

    by_id, _rows, _lineage, _rf = ranged_mod.load_reference_context(ledger_root)
    fact = by_id.get(ns.claim.split(":", 1)[0])
    claim = next((c for c in (fact or {}).get("claims") or []
                  if isinstance(c, dict) and c.get("id") == ns.claim), None)
    if claim is None or not ranged_mod.is_folded(claim):
        print(f"ath ledger revision-diff: no folded ranged claim {ns.claim!r}",
              file=sys.stderr)
        return 1
    try:
        diff = ranged_mod.revision_diff(claim, fact, ranged_mod.read_roster(fact),
                                        ns.r1, ns.r2)
    except ValueError as e:
        print(f"ath ledger revision-diff: {e}", file=sys.stderr)
        return 1
    if ns.json:
        print(json.dumps(diff, indent=2, ensure_ascii=False))
        return 0
    value = claim.get("value") if isinstance(claim.get("value"), list) else []

    def show(i: int) -> str:
        return json.dumps(value[i], ensure_ascii=False)[:110] if i < len(value) else ""

    print(f"{ns.claim}: {ns.r1} → {ns.r2}: {len(diff['opened'])} opened, "
          f"{len(diff['closed'])} closed, {len(diff['kept'])} kept, "
          f"{len(diff['pending'])} pending-closure")
    for i in diff["opened"]:
        print(f"  + #{i}\t{show(i)}")
    for c in diff["closed"]:
        notes = "; ".join(str(x.get("note", "")) for x in c["closures"])
        print(f"  - #{c['element']}\t{notes[:110]}")
    for i in diff["pending"]:
        print(f"  ? #{i}\tpending-closure (migration, unadjudicated)")
    return 0


def _cmd_projections(argv: Sequence[str]) -> int:
    ap = _base_parser("ath ledger projections",
                      "The version-qualifier → projection table the `ranged` lineage "
                      "rows carry (v47.1, non-normative).")
    ap.add_argument("--json", action="store_true")
    ns = ap.parse_args(list(argv))
    ledger_root, _, _ = _system(ns.root)
    from ledger import ranged as ranged_mod
    from ledger.model import load_claim_lineage_rows

    table, conflicts = ranged_mod.projection_table_checked(
        load_claim_lineage_rows(ledger_root))
    for c in conflicts:
        print(f"CONFLICT {c}", file=sys.stderr)
    if ns.json:
        print(json.dumps(table, indent=2, ensure_ascii=False, sort_keys=True))
    else:
        for fact, m in sorted(table.items()):
            for q, p in sorted(m.items()):
                print(f"{fact}\t{q}\t@{p}")
    return 0


def _cmd_remap_el(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger remap-el",
        "§12.28 addressing remap for evidence anchors: legacy el=N → child-index "
        "paths, mapped against the artifacts through the same engine the corpus "
        "remap uses (dry-run by default).",
    )
    ap.add_argument("--apply", action="store_true", help="write the rewrites")
    ap.add_argument(
        "--manifest",
        action="append",
        default=[],
        metavar="PATH",
        help="corpus `remap-el` run manifest (repeat once per hub). REQUIRED: it is the "
        "eligibility set — only records the corpus remap actually rewrote may have "
        "their anchors rewritten, since a record it HELD keeps the legacy grammar.",
    )
    ns = ap.parse_args(list(argv))
    ledger_root, join, _ = _system(ns.root)
    from ledger.remap_el import load_migrated_ids, remap_ledger_el

    if not ns.manifest:
        print(
            "ath ledger remap-el: --manifest is required (one per hub, from `corpus "
            "remap-el`). Without it no record is eligible: an anchor rewritten to a "
            "path on a record the corpus remap held would point a §6.1.1 address at a "
            "record that still reads legacy integers.",
            file=sys.stderr,
        )
        return 2
    paths_in = [Path(p) for p in ns.manifest]
    missing = [str(p) for p in paths_in if not p.is_file()]
    if missing:
        print(f"ath ledger remap-el: manifest not found: {', '.join(missing)}", file=sys.stderr)
        return 2
    migrated = load_migrated_ids(paths_in)
    print(f"eligibility: {len(migrated)} record(s) migrated by the corpus remap")

    res = remap_ledger_el(ledger_root, join, apply=ns.apply, migrated=migrated)
    for h in res.holds:
        print(f"HOLD {h.fact}: {h.anchor[:60]} — {h.reason}", file=sys.stderr)
    verb = "rewrote" if ns.apply else "would rewrite"
    forms = ", ".join(f"{k}={v}" for k, v in sorted(res.forms.items())) or "none"
    print(
        f"{verb} {len(res.rewrites)} anchor(s)/citation(s) across "
        f"{len(res.facts_touched)} file(s) ({forms}); {len(res.holds)} held, "
        f"{res.skipped_not_migrated} on records the corpus remap did not migrate"
    )
    if ns.apply:
        print("run `ath ledger check && ath ledger verify` — the gates must be green "
              "in the same change (spec/ledger.md §13)")
    return 1 if res.holds else 0


def _cmd_remap_el_ordinal(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger remap-el-ordinal",
        "v35 addressing remap for evidence anchors: dotted/legacy el= → document-order "
        "ordinals, mapped against the artifacts through the same engine the corpus "
        "remap uses (dry-run by default).",
    )
    ap.add_argument("--apply", action="store_true", help="write the rewrites")
    ap.add_argument(
        "--manifest",
        action="append",
        default=[],
        metavar="PATH",
        help="corpus `remap-el-ordinal` run manifest (repeat once per hub). REQUIRED: "
        "unlike the 3.6 precedent, a record's post-migration stamp cannot say whether "
        "its addresses USED TO BE dotted or legacy, so the manifest supplies both the "
        "eligibility set and each record's source generation.",
    )
    ns = ap.parse_args(list(argv))
    ledger_root, join, _ = _system(ns.root)
    from ledger.remap_el_ordinal import load_migration_generations, remap_ledger_el_ordinal

    if not ns.manifest:
        print(
            "ath ledger remap-el-ordinal: --manifest is required (one per hub, from "
            "`corpus remap-el-ordinal`). Without it no record is eligible: an anchor "
            "rewritten against the wrong source generation would point a §6.1.1 "
            "ordinal at the wrong element.",
            file=sys.stderr,
        )
        return 2
    paths_in = [Path(p) for p in ns.manifest]
    missing = [str(p) for p in paths_in if not p.is_file()]
    if missing:
        print(
            f"ath ledger remap-el-ordinal: manifest not found: {', '.join(missing)}",
            file=sys.stderr,
        )
        return 2
    generations = load_migration_generations(paths_in)
    print(f"eligibility: {len(generations)} record(s) migrated by the corpus remap")

    res = remap_ledger_el_ordinal(ledger_root, join, apply=ns.apply, generations=generations)
    for h in res.holds:
        print(f"HOLD {h.fact}: {h.anchor[:60]} — {h.reason}", file=sys.stderr)
    verb = "rewrote" if ns.apply else "would rewrite"
    forms = ", ".join(f"{k}={v}" for k, v in sorted(res.forms.items())) or "none"
    print(
        f"{verb} {len(res.rewrites)} anchor(s)/citation(s) across "
        f"{len(res.facts_touched)} file(s) ({forms}); {len(res.holds)} held, "
        f"{res.skipped_not_migrated} on records the corpus remap did not migrate"
    )
    if ns.apply:
        print("run `ath ledger check && ath ledger verify` — the gates must be green "
              "in the same change (spec/ledger.md §13)")
    return 1 if res.holds else 0


def _cmd_export(argv: Sequence[str]) -> int:
    ap = _base_parser(
        "ath ledger export",
        "Plane-projected, deterministic RDF export of the fact graph (§15.7).",
    )
    ap.add_argument("--plane", default="owner",
                    help="owner (default, unfiltered) | public | audience:{name}")
    ap.add_argument("--out", default="-", metavar="DIR|-",
                    help="write export.ttl into DIR, or '-' for stdout (default)")
    ap.add_argument("--gate", action="store_true",
                    help="also run the conformance gate (ISO/IEC 21838-1 Annex D.5.1) over "
                         "the owner-plane export; honestly-unverifiable without a reasoner "
                         "on PATH ($ATHENAEUM_REASONER overrides)")
    ns = ap.parse_args(list(argv))
    base = find_root(ns.root)
    instance = load_instance(base)
    ledger_root, join, datasets = _system(ns.root)
    from ledger.export import ExportError, export_ledger, gate_owner_export

    corpora_roots = [c.root for c in join.corpora]
    try:
        text, report = export_ledger(ledger_root, join, datasets, instance, plane=ns.plane,
                                     corpora_roots=corpora_roots)
    except ExportError as e:
        print(f"ath ledger export: {e}", file=sys.stderr)
        return 2

    # The export IS the primary output — it goes to stdout by default, so
    # every diagnostic below prints to stderr to keep a piped `--out -` clean.
    if ns.out == "-":
        print(text, end="")
    else:
        out_dir = Path(ns.out)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / "export.ttl"
        out_path.write_text(text, encoding="utf-8")
        print(f"wrote {out_path}", file=sys.stderr)

    for n in report.notes:
        print(f"note: {n}", file=sys.stderr)
    if report.unverified_spine_refs:
        print(f"unverified spine references ({len(report.unverified_spine_refs)}):",
              file=sys.stderr)
        for u in report.unverified_spine_refs:
            print(f"  {u}", file=sys.stderr)
    if report.unexpressed_invariants:
        print(f"invariants SHACL cannot express ({len(report.unexpressed_invariants)}):",
              file=sys.stderr)
        for u in report.unexpressed_invariants:
            print(f"  {u}", file=sys.stderr)
    print(f"plane={report.plane} spec_version={report.spec_version} "
          f"instance_commit={report.instance_commit or 'absent'} triples={report.triples}",
          file=sys.stderr)

    if ns.gate:
        owner_text = text
        if ns.plane != "owner":
            owner_text, _ = export_ledger(ledger_root, join, datasets, instance, plane="owner",
                                          corpora_roots=corpora_roots)
        result, spine_notes = gate_owner_export(
            owner_text, list(datasets.values()), corpora_roots,
            work_dir=ledger_root / ".cache" / "gate",
        )
        for n in spine_notes:
            print(f"note: {n}", file=sys.stderr)
        print(f"conformance gate: {result.status} — {result.detail}", file=sys.stderr)
        if result.status == "failed":
            return 1
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("-h", "--help", "help"):
        print(_USAGE, end="")
        return 0
    cmd, rest = args[0], args[1:]
    handlers = {
        "check": _cmd_check,
        "regen": _cmd_regen,
        "export": _cmd_export,
        "verify": _cmd_verify,
        "resolve": _cmd_resolve,
        "index": _cmd_index,
        "demands": _cmd_demands,
        "dedupe": _cmd_dedupe,
        "harvest": _cmd_harvest,
        "promote": _cmd_promote,
        "stamp": _cmd_stamp,
        "worklist": _cmd_worklist,
        "scope": _cmd_scope,
        "supersede": _cmd_supersede,
        "merge": _cmd_merge,
        "move-claim": _cmd_move_claim,
        "replace-claim": _cmd_replace_claim,
        "remap-el": _cmd_remap_el,
        "project": _cmd_project,
        "migrate-ranged": _cmd_migrate_ranged,
        "projections": _cmd_projections,
        "revision-diff": _cmd_revision_diff,
        "carry": _cmd_carry,
        "remap-el-ordinal": _cmd_remap_el_ordinal,
    }
    try:
        if cmd in handlers:
            return handlers[cmd](rest)
    except ManifestError as e:
        print(f"ath ledger: {e}", file=sys.stderr)
        return 2
    print(f"ath ledger: unknown command {cmd!r}", file=sys.stderr)
    print("Run 'ath ledger --help' to see available commands.", file=sys.stderr)
    return 2
