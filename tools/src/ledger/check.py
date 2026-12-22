"""The validation core — `spec/ledger.md` §13.1, deterministic and read-only.

Structure, graph, epistemics, evidence discipline, derived sensitivity,
schema conformance, invariants, and generated-view currency. Evidence
*content* verification (§13.2 — anchors, quotes, snapshot binding) is a
separate, heavier pass layered on top of this one.

Severity discipline: an `error` is a broken contract (rc 1); a `warning` is
work the ledger tracks but tolerates; a `note` is information.
"""

from __future__ import annotations

import functools
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from ath.manifest import MANIFEST_NAME, Instance, ManifestError, load_instance
from ledger import demands as demands_mod
from ledger import harvest as harvest_mod
from ledger import invariants as invariants_mod
from ledger import ontology, views
from ledger import ranged as ranged_mod
from ledger import tenancy as tenancy_mod
from ledger import values as values_mod
from ledger.corpora import CorpusJoin
from ledger.model import (
    ASOF_RE,
    CHALLENGE_KEYS,
    CLAIM_ID_RE,
    CLAIM_KEYS,
    CLAIM_STATUSES,
    CLOSED_STATUSES,
    CONCEPT_KEYS,
    CONFIDENCES,
    CORPUS_URI_RE,
    EDGE_KEYS,
    EVIDENCE_KEYS,
    EVIDENCE_KINDS,
    FULL_HASH_RE,
    HYPOTHESIS_STATUSES,
    INTERP_KEYS,
    INTERP_KINDS,
    NEED_ACTIONS,
    NEED_KEYS,
    PERIOD_RE,
    PRESENCE_VALUES,
    PROPOSES_EVIDENCE_KEYS,
    PROPOSES_NEW_KEYS,
    QUALIFIED_URI_RE,
    REF_URI_RE,
    ROSTER_KEYS,
    SLUG_RE,
    SOURCE_KEY_RE,
    SOURCE_REF_RE,
    SOURCES_ENTRY_KEYS,
    STANDING_STATUSES,
    STATE_RE,
    WIKILINK_RE,
    canonical_claim_state,
    is_edge,
    is_redirect,
    load_claim_lineage_rows,
    load_json_dir,
    load_lineage,
    resolve_claim_ref,
    row_targets,
)
from ledger.schemas import (
    extends_chain_errors,
    load_domain_schemas,
    load_schemas,
    spine_references,
)
from refdata.errors import (
    AdapterUnavailable,
    AmbiguousSpineLabel,
    InvalidSpineReference,
    MirrorCorrupt,
    MirrorUnavailable,
    NotSpineDataset,
    SpineIncapableAdapter,
    SpineTermNotFound,
)
from refdata.spine import resolve_term

if TYPE_CHECKING:
    from ath.manifest import Reference

_RETIRED_QUALIFIERS_HINT = "time lives in `period`/`asof`, never ad-hoc qualifiers"
# a schema expectation's positional display id (§4.4) — reordering a
# schema's list renumbers it, so nothing durable may reference one (§14)
_POSITIONAL_EXPECTATION_RE = re.compile(r"^expectation:([^\[]+)\[\d+\]$")


def _anchor_unknown_param(anchor: str) -> str | None:
    """*(v47, §6.2)* The first param of an evidence anchor that names no op or address axis
    the corpus knows — a free-text anchor ("Purchases data-table, page 2") parses as one
    such param, resolves nothing, and used to verify its quote record-wide. None for a
    `#fragment` or an anchor of known params (their CLASS is §13.2's check, not this)."""
    if not anchor or anchor.startswith("#"):
        return None
    from corpus import functional_uri as furi
    from corpus.transforms import op_class

    try:
        params = furi.parse(f"corpus://{'0' * 64}?{anchor}").params
    except Exception:
        return anchor
    known = _declared_address_params()
    return next((k for k, _ in params if op_class(k) is None and k not in known), None)


@functools.cache
def _declared_address_params() -> frozenset[str]:
    """Address axes the corpus prints that are not resolver ops: a section's range form
    (`pages=`, `spines=` — what `corpus toc` shows for a section, `segments.section_address`)
    and every param a packaged mime schema's `address_scheme` declares (`jsonpath=`)."""
    import importlib.resources

    import yaml

    from corpus import segments

    out = {
        str(getattr(s, "section_param", "")) for s in segments._SPAN_STRATEGIES.values()
    }
    root = importlib.resources.files("corpus") / "schemas_default" / "mime"
    for path in Path(str(root)).rglob("*.yaml"):
        try:
            schema = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except (OSError, yaml.YAMLError):
            continue
        for p in (schema.get("address_scheme") if isinstance(schema, dict) else None) or []:
            if isinstance(p, dict) and p.get("param"):
                out.add(str(p["param"]))
    out.discard("")
    return frozenset(out)


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=dict)

    def err(self, where: str, msg: str) -> None:
        self.errors.append(f"{where}: {msg}")

    def warn(self, where: str, msg: str) -> None:
        self.warnings.append(f"{where}: {msg}")

    def note(self, msg: str) -> None:
        self.notes.append(msg)

    @property
    def ok(self) -> bool:
        return not self.errors


def _load_instance_tolerant(ledger_root: Path, rep: Report) -> Instance | None:
    """The instance config sibling to `ledger_root` (spec/athenaeum.md §2.3)
    — None when no `athenaeum.yaml` is present at all (a bare ledger tree, as
    plenty of this module's own unit tests construct, or a `--no-corpus` dry
    run with nothing to join). A config that IS present but fails to parse —
    a tenancy tier/audience declaration error among others (§13.1
    Sensitivity) — surfaces here as a check error rather than crashing `ath
    ledger check`."""
    root = ledger_root.parent
    if not (root / MANIFEST_NAME).is_file():
        return None
    try:
        return load_instance(root)
    except ManifestError as e:
        rep.err(MANIFEST_NAME, str(e))
        return None


def run_check(
    ledger_root: Path,
    join: CorpusJoin,
    datasets: Mapping[str, Reference],
    *,
    no_corpus: bool = False,
) -> Report:
    rep = Report()
    facts, parse_errors = load_json_dir(ledger_root, "facts/*/*.json")
    interps, interp_parse_errors = load_json_dir(ledger_root, "interpretations/*.json")
    for e in parse_errors + interp_parse_errors:
        rep.errors.append(e)

    for stray in sorted(ledger_root.glob("facts/*.json")):
        if stray.name == "LINEAGE.json":  # the lineage map (§4.1) lives here by design
            continue
        rep.err(f"facts/{stray.name}", "fact files live under facts/{type}/, not facts/")

    schemas, schema_errors = load_schemas(ledger_root)
    rep.errors.extend(schema_errors)
    # domain type senses (§15.4): schemas/{domain-id}/{type}.yaml — a separate
    # namespace from the shared tier's, resolved per-fact via its own
    # `domain:` (ontology.effective_schema, used throughout the fact/claims
    # pass below wherever the shared-tier schema was looked up by bare type).
    domain_schemas, domain_schema_errors = load_domain_schemas(ledger_root)
    rep.errors.extend(domain_schema_errors)
    kinds, kind_errors = values_mod.load_kinds(ledger_root)
    rep.errors.extend(kind_errors)
    invs, inv_errors = invariants_mod.load_invariants(ledger_root)
    rep.errors.extend(inv_errors)
    # field-attached invariants sugar (§4.4, §11): a schema field's own
    # `invariants:` list absorbs into the same engine, shared + domain-sense
    # schemas alike — merged into the ordinary rule list `evaluate` runs.
    field_invariant_rules, field_invariant_errors = invariants_mod.field_invariant_rules(
        schemas, domain_schemas,
    )
    rep.errors.extend(field_invariant_errors)
    invs = invs + field_invariant_rules
    demand_rules, demand_errors = demands_mod.load_demand_rules(ledger_root)
    rep.errors.extend(demand_errors)
    blockable_demand_ids = demands_mod.blockable_ids(demand_rules, schemas)

    # the demand-rule namespace (§13.1, §4.4): declared `demands/` rule ids
    # and named schema expectation ids share one collision-free space —
    # cross-schema duplicates aren't caught by `load_schemas` (schema-local
    # only), so checked here across the whole set.
    exp_id_locations: dict[str, list[tuple[str, int]]] = {}
    for ftype, schema in schemas.items():
        if not isinstance(schema, dict):
            continue
        for i, exp in enumerate(schema.get("expectations") or []):
            if isinstance(exp, dict) and isinstance(exp.get("id"), str):
                exp_id_locations.setdefault(exp["id"], []).append((ftype, i))
    for exp_id, locs in exp_id_locations.items():
        first_where = f"schemas/{locs[0][0]}.yaml"
        if exp_id in demand_rules:
            rep.err(first_where, f"expectation id {exp_id!r} collides with declared demand "
                                 f"rule demands/{exp_id}.yaml — the demand-rule namespace is "
                                 "collision-free (§13.1)")
        other_types = {t for t, _i in locs if t != locs[0][0]}
        if other_types:
            where_list = ", ".join(f"schemas/{t}.yaml expectations[{i}]" for t, i in locs)
            rep.err(first_where, f"expectation id {exp_id!r} declared in more than one "
                                 f"schema ({where_list}) — the demand-rule namespace is "
                                 "collision-free (§13.1)")

    # value kinds (§4.5, §13.1): a schema field/element `value:` naming an
    # undeclared kind is an error at the schema, independent of any claim
    # actually using the field — checked structurally here rather than only
    # on use, the same way a dangling `value:` should surface immediately.
    # Domain-sense schemas (§15.4) carry the same field grammar, so they get
    # the identical check.
    def _check_field_kinds(swhere: str, schema: dict) -> None:
        for fname, fspec in (schema.get("fields") or {}).items():
            if not isinstance(fspec, dict):
                continue
            fkind = fspec.get("value")
            if isinstance(fkind, str) and fkind not in kinds:
                rep.err(swhere, f"field {fname!r} value {fkind!r} names an undeclared "
                                f"value kind (§4.5)")
            for ekey, edecl in (fspec.get("elements") or {}).items():
                if not isinstance(edecl, dict):
                    continue
                ekind = edecl.get("value")
                if isinstance(ekind, str) and ekind not in kinds:
                    rep.err(swhere, f"field {fname!r} element {ekey!r} value {ekind!r} "
                                    "names an undeclared value kind (§4.5)")

    for tname, schema in schemas.items():
        _check_field_kinds(f"schemas/{tname}.yaml", schema)
    for did, types in domain_schemas.items():
        for tname, schema in types.items():
            _check_field_kinds(f"schemas/{did}/{tname}.yaml", schema)

    # extension chains (§15.3): acyclic, and terminated only at a declared type
    # or a spine-form reference — structural lint over the schema set alone.
    # A missing `extends:` is frontier (never checked here); resolving a
    # spine-form reference against the registered spine datasets happens
    # below, once the ontology layer (domains) is resolved.
    rep.errors.extend(extends_chain_errors(schemas))

    # -------------------------------------------------- resolution availability
    resolve_live = not no_corpus and join.complete
    if no_corpus:
        rep.note("corpus join skipped (--no-corpus): resolution, binding-staleness, and "
                 "sensitivity checks not run")
    elif not join.complete:
        rep.warn("corpus join", f"registered corpora missing on disk "
                 f"({', '.join(join.missing)}) — resolution, binding-staleness, and "
                 "sensitivity checks NOT run; this check result certifies structure only")

    # ------------------------------------------------------- tenancy declarations
    # (§13.1 Sensitivity) — the instance config's tier/audience declarations,
    # loaded tolerantly (a bare ledger tree, or a config that fails to parse,
    # surfaces here rather than crashing `ath ledger check`); `visibility:`
    # naming a declared tier is enforced by `load_instance` itself, so a
    # config that loads at all already satisfies that obligation.
    instance = _load_instance_tolerant(ledger_root, rep)
    declared_tiers = instance.declared_tiers if instance is not None else frozenset(
        {"public", "private"})
    if resolve_live and instance is not None:
        from corpus.schemas import load_origin_overlays

        reported_overlay_tenancy: set[tuple[Path, str]] = set()
        for c in join.corpora:
            if not c.available:
                continue
            try:
                overlays = load_origin_overlays(c.root)
            except Exception:  # a malformed overlay file is corpus lint's to catch
                continue
            for oid, oschema in overlays:
                tenancy = oschema.get("tenancy") if isinstance(oschema, dict) else None
                if not isinstance(tenancy, str) or tenancy in declared_tiers:
                    continue
                key = (c.root, oid)
                if key in reported_overlay_tenancy:
                    continue
                reported_overlay_tenancy.add(key)
                rep.err(f"{c.name} origin/{oid}",
                        f"origin overlay {oid!r} declares tenancy {tenancy!r} — not a "
                        "declared tier; declare it under tenancy.tiers in "
                        "athenaeum.yaml or fix the overlay (§6.4)")

    # ---------------------------------------------------------------- indexes
    ids: dict[str, Path] = {}
    live_facts: dict[str, dict] = {}
    fact_paths: dict[str, Path] = {}
    claims_by_id: dict[str, tuple[Path, dict, dict]] = {}

    def rel(p: Path) -> str:
        return str(p.relative_to(ledger_root))

    for f, o in facts.items():
        fid = o.get("id")
        stem = f.stem
        if fid != stem:
            rep.err(rel(f), f"id {fid!r} != filename stem {stem!r}")
        if not isinstance(fid, str) or not SLUG_RE.match(fid or ""):
            rep.err(rel(f), f"id {fid!r} is not a readable slug")
        dirname = f.parent.name
        if o.get("type") != dirname:
            rep.err(rel(f), f"type {o.get('type')!r} != directory {dirname!r}")
        if isinstance(fid, str):
            if fid in ids:
                rep.err(rel(f), f"duplicate id {fid!r} (also {rel(ids[fid])})")
            ids[fid] = f
            fact_paths[fid] = f
            # a legacy redirect-shape file (§4.1, is_redirect) is never live —
            # it errors below in the main fact-files pass and contributes
            # nothing to resolution; lineage (facts/LINEAGE.json) is the only
            # source of redirect chasing now
            if not is_redirect(o):
                live_facts[fid] = o

    for f, o in interps.items():
        iid = o.get("id")
        if iid != f.stem:
            rep.err(rel(f), f"id {iid!r} != filename stem {f.stem!r}")
        if not isinstance(iid, str) or not SLUG_RE.match(iid or ""):
            rep.err(rel(f), f"id {iid!r} is not a readable slug")
        if isinstance(iid, str):
            if iid in ids:
                rep.err(rel(f), f"duplicate id {iid!r} (also {rel(ids[iid])}) — facts and "
                                "interpretations share one namespace")
            ids[iid] = f

    # the lineage map (§4.1): id uniqueness runs across facts + interpretations
    # + the map's own KEYS, so a retired slug can never be re-minted by accident
    lineage, lineage_errors = load_lineage(ledger_root)
    rep.errors.extend(lineage_errors)
    for key, target in lineage.items():
        if key in ids:
            rep.err("facts/LINEAGE.json", f"lineage key {key!r} collides with a living id "
                                          f"(also {rel(ids[key])})")
        if target not in live_facts:
            if target in lineage:
                rep.err("facts/LINEAGE.json", f"lineage row {key!r} -> {target!r}: "
                                              f"{target!r} is itself a retired id — retarget "
                                              "to the final survivor (one-hop rule)")
            else:
                rep.err("facts/LINEAGE.json", f"lineage row {key!r} -> {target!r}: "
                                              f"{target!r} does not exist")

    def resolve_id(ref: str) -> str | None:
        """A fact reference through at most one lineage-map hop → live id, or None."""
        if ref in live_facts:
            return ref
        if ref in lineage:
            target = lineage[ref]
            return target if target in live_facts else None
        return None

    # needed inside the fact loop below (per-source resolution checks), so
    # computed ahead of the claims pass that used to compute it
    retired = views.retired_terms(ledger_root)
    used_sources: dict[Path, set[str]] = {}

    # *(17, §6.5/§13.1)* every registered mirror-artifact hash, hash -> the
    # (dataset, tag) that registered it — first registrant wins on a hash
    # collision across datasets (vanishingly unlikely; a blake3 collision or a
    # deliberately shared mirror). Built once, purely from the manifest (no
    # corpus join needed), and consulted below wherever claim evidence could
    # cite a mirror's bytes directly instead of through `ref://`.
    mirror_hash_owner: dict[str, tuple[str, str]] = {}
    for dname, dref in datasets.items():
        for tag, snap in (dref.snapshots or {}).items():
            mirror_hash_owner.setdefault(snap.artifact, (dname, tag))

    # ------------------------------------------------------------- ontology (§15)
    #
    # Domain concepts, resolved from the live snapshot already built above
    # (`live_facts`, `resolve_id`) — every guard §13.1's Ontology paragraph
    # names, in one place.
    domains = ontology.load_domains(live_facts)

    for did, block in sorted(domains.items()):
        dwhere = rel(fact_paths[did])
        unknown = set(block) - ontology.ONTOLOGY_KEYS
        if unknown:
            rep.err(dwhere, f"ontology: unknown keys {sorted(unknown)} (§15.4)")
        block_commitment = block.get("commitment", "real")
        if block_commitment not in ontology.COMMITMENTS:
            rep.err(dwhere, f"ontology.commitment must be one of "
                            f"{sorted(ontology.COMMITMENTS)}, got {block_commitment!r} (§15.4)")
        imports = block.get("imports")
        if imports is not None and not (
            isinstance(imports, list) and all(isinstance(i, str) for i in imports)
        ):
            rep.err(dwhere, "ontology.imports must be a list of domain-concept ids (§15.4)")
            imports = []
        for imp in imports or []:
            live_imp = resolve_id(imp)
            if live_imp is None:
                rep.err(dwhere, f"ontology.imports {imp!r} does not resolve to a living "
                                "fact (§15.4)")
            elif live_imp not in domains:
                rep.err(dwhere, f"ontology.imports {imp!r} resolves to {live_imp!r}, which "
                                "carries no ontology: block — imports name domain concepts "
                                "only (§15.4)")
        types = block.get("types")
        if types is not None and not isinstance(types, dict):
            rep.err(dwhere, "ontology.types must be a mapping of type name to declaration "
                            "(§15.4)")
            types = {}
        for tname, tdecl in (types or {}).items():
            twhere = f"{dwhere} :: ontology.types.{tname}"
            if not isinstance(tdecl, dict):
                rep.err(twhere, "type declaration must be a mapping (§15.4)")
                continue
            bad = set(tdecl) - ontology.DOMAIN_TYPE_KEYS
            if bad:
                rep.err(twhere, f"unknown keys {sorted(bad)}")
            ext = tdecl.get("extends")
            if ext is not None and not (isinstance(ext, str) and ext.strip()):
                rep.err(twhere, "extends must be a non-empty string (§15.3)")
            if tname in schemas:
                rep.err(twhere, f"mints type {tname!r}, which already resolves in the "
                                "shared tier — no shared-tier shadowing (§15.4)")

    # imports form a DAG (§15.4); domain-minted types' own extends chains
    # (§15.3 applied to the §15.4 minting grammar) are acyclic and resolve.
    rep.errors.extend(ontology.import_cycle_errors(domains, resolve_id))
    rep.errors.extend(ontology.domain_type_chain_errors(domains, schemas))

    all_minted = ontology.all_domain_minted_types(domains)
    for did in sorted(domains):
        closure = ontology.import_closure(did, domains, resolve_id)
        dom_fact = live_facts.get(did)
        if dom_fact is not None:
            dwhere = rel(fact_paths[did])
            # self-anchoring guard (§15.4): a domain concept's own type — and
            # its own domain:, if any — MUST resolve outside its own closure.
            if dom_fact.get("type") in ontology.domain_types(closure, domains):
                rep.err(dwhere, f"domain's own type {dom_fact.get('type')!r} resolves "
                                "inside its own import closure — no self-anchoring (§15.4)")
            own_dom = dom_fact.get("domain")
            if isinstance(own_dom, str) and own_dom and resolve_id(own_dom) in closure:
                rep.err(dwhere, f"domain's own domain: {own_dom!r} resolves inside "
                                "its own import closure — no self-anchoring (§15.4)")
        for tname, owners in ontology.ambiguous_type_names(closure, domains).items():
            rep.err(rel(fact_paths[did]), f"type {tname!r} is ambiguous across this "
                                          f"domain's import closure — minted by "
                                          f"{', '.join(owners)} (§15.4)")

    # every fact's `domain:` membership and domain-minted type resolve in its
    # resolution set (§15.4) — checked over every live fact, domain concepts
    # included (a domain can itself carry `domain:` membership, §15.4).
    for fid, o in live_facts.items():
        where = rel(fact_paths[fid])
        dom = o.get("domain")
        if isinstance(dom, str) and dom:
            live_dom = resolve_id(dom)
            if live_dom is None:
                rep.err(where, f"domain {dom!r} does not resolve to a living fact (§15.4)")
            elif live_dom not in domains:
                rep.err(where, f"domain {dom!r} resolves to {live_dom!r}, which carries no "
                               "ontology: block — membership names a domain (§15.4)")
        ftype = o.get("type")
        if ftype in all_minted:
            if not (isinstance(dom, str) and dom):
                rep.err(where, f"type {ftype!r} is domain-minted (by "
                               f"{', '.join(all_minted[ftype])}) but this fact carries no "
                               "domain: (§15.4)")
            else:
                live_dom = resolve_id(dom)
                if live_dom is not None and live_dom in domains:
                    dtypes = ontology.domain_types(
                        ontology.import_closure(live_dom, domains, resolve_id), domains,
                    )
                    if ftype not in dtypes:
                        rep.err(where, f"type {ftype!r} is domain-minted but domain "
                                       f"{dom!r}'s import closure does not declare it (§15.4)")

    # spine references (§15.2): schema-level + domain-minted-type-level,
    # resolved through the registered spine datasets — degrades to frontier
    # (a note) when no spine dataset is registered at all (no athenaeum.yaml,
    # or none marked spine: true), never a crash; grammar/registration/
    # ambiguity failures are errors, a deprecated term warns, and an absent
    # mirror or unavailable adapter is honestly unverifiable (a note).
    all_spine_refs = set(spine_references(schemas)) | ontology.domain_spine_references(domains)
    for dtypes_schemas in domain_schemas.values():
        all_spine_refs |= spine_references(dtypes_schemas)
    has_spine = any(d.spine for d in datasets.values())
    if all_spine_refs and not has_spine:
        rep.note(f"ontology: {len(all_spine_refs)} spine reference(s) declared — no spine "
                 "dataset registered yet (frontier, §15.2)")
    elif has_spine:
        references_list = list(datasets.values())
        corpora_roots = [c.root for c in join.corpora]
        for spine_ref in sorted(all_spine_refs):
            try:
                term = resolve_term(spine_ref, references_list, corpora_roots)
            except (InvalidSpineReference, NotSpineDataset, SpineIncapableAdapter,
                    SpineTermNotFound, AmbiguousSpineLabel) as e:
                rep.err("ontology: spine reference", f"{spine_ref!r}: {e}")
                continue
            except (MirrorUnavailable, AdapterUnavailable, MirrorCorrupt) as e:
                rep.note(f"ontology: spine reference {spine_ref!r} honestly unverifiable "
                         f"— {e}")
                continue
            if term.deprecated:
                rep.warn("ontology: spine reference", f"{spine_ref!r} resolves to a "
                         f"deprecated term ({term.dataset}:{term.native_id} "
                         f"{term.label!r})")

    # harvest rules' static domain-minting (§10, §15.4) — well-formedness
    # (shape) is `harvest.load_rules`'s own job and raises loudly there; the
    # semantic half (does the named domain/type actually resolve?) needs the
    # live ledger, so it runs here.
    try:
        harvest_rules = harvest_mod.load_rules(ledger_root)
    except harvest_mod.HarvestError as e:
        rep.err("harvest", str(e))
    else:
        rep.errors.extend(
            harvest_mod.domain_mint_errors(harvest_rules, domains, resolve_id)
        )

    # ------------------------------------------------------------- fact files
    all_claims: list[tuple[Path, dict, dict]] = []
    # v47.1: each fact's revision stratum, read once here and looked up by fact in the
    # claims pass below — never carried over from whichever fact this loop saw last
    roster_revs_by_fact: dict[Path, ranged_mod.RosterRevisions] = {}
    for f, o in facts.items():
        where = rel(f)
        if is_redirect(o):
            rep.err(where, "carries the legacy redirect shape (merged_into) — fold into "
                           "facts/LINEAGE.json (§4.1)")
            continue

        edge = is_edge(o)
        allowed = EDGE_KEYS if edge else CONCEPT_KEYS
        unknown = set(o) - allowed
        if unknown:
            kind = "edge" if edge else "concept"
            rep.err(where, f"unknown {kind} keys {sorted(unknown)}")
        if not edge and not o.get("name"):
            rep.err(where, "concept has no name (the minimum stub is id/type/name)")
        aliases = o.get("aliases")
        if aliases is not None and not (
            isinstance(aliases, list) and all(isinstance(a, str) for a in aliases)
        ):
            rep.err(where, "aliases must be a list of strings")
        if o.get("sensitivity") is not None and o.get("sensitivity") != "private":
            rep.err(where, "asserted sensitivity must be 'private' — the override is "
                           "upward only (derived privacy is the floor)")
        if o.get("provenance") not in (None, "auto"):
            rep.err(where, f"file provenance must be 'auto' when present "
                           f"(got {o.get('provenance')!r})")
        # the fact's own timebox (§4.2/§4.3) — concept or edge — same grammar as
        # a claim period; mirrors an evidenced timebox claim by convention
        if "period" in o and not PERIOD_RE.match(str(o["period"])):
            rep.warn(where, f"odd period format {o['period']!r}")
        # `requires_domain: true` (§15.4): string-presence only — a fact of a
        # type declaring it MUST carry a top-level `domain:` key; resolving
        # that value to an actual domain concept is a later pass's job.
        type_schema = schemas.get(str(o.get("type")))
        if isinstance(type_schema, dict) and type_schema.get("requires_domain") \
                and "domain" not in o:
            rep.err(where, f"schema: {o.get('type')} declares requires_domain: true — "
                           "fact carries no top-level domain: (§15.4)")
        if edge:
            subj = o.get("subject")
            if subj is not None and resolve_id(str(subj)) is None:
                rep.err(where, f"dangling subject {subj!r}")
            for p in o.get("participants") or []:
                if resolve_id(str(p)) is None:
                    rep.err(where, f"dangling participant {p!r}")
            declared_parts = (schemas.get(str(o.get("type"))) or {}).get("participants")
            if declared_parts:
                parts = [str(p) for p in o.get("participants") or []]
                if len(parts) != len(declared_parts):
                    rep.err(where, f"schema: {o.get('type')} declares participants "
                                   f"{declared_parts}, found {len(parts)}")
                else:
                    for i, (pid, want) in enumerate(zip(parts, declared_parts,
                                                        strict=True)):
                        resolved = resolve_id(pid)
                        got = live_facts.get(resolved or "", {}).get("type")
                        # dangling participants already errored above
                        if got is not None and got != want:
                            rep.err(where, f"schema: participants[{i}] {pid!r} is a "
                                           f"{got!r}, declared {want!r}")

        # *(17, §6.5)* deliberately no mirror-hash-as-evidence warning here: a
        # roster entry citing a mirror artifact's corpus hash is not evidence
        # standing in for `ref://` content — it's the coverage-discharge
        # mechanism itself ("snapshot records roster on the dataset's own
        # concept ... never per entry"). Warning here would fight the spec's
        # own design.
        # the roster's own uri set — used below to check that a `derived_from`
        # (§4.2) names a sibling entry actually rostered on this same concept
        roster_uris = {str(e.get("uri")) for e in (o.get("artifacts") or [])
                       if isinstance(e, dict)}
        for entry in o.get("artifacts") or []:
            if not isinstance(entry, dict):
                rep.err(where, "roster entries must be objects")
                continue
            unknown = set(entry) - ROSTER_KEYS
            if unknown:
                rep.err(where, f"roster entry unknown keys {sorted(unknown)}")
            role = entry.get("role")
            if not role or not re.match(r"^[a-z0-9]+(-[a-z0-9]+)*$", str(role)):
                rep.err(where, f"roster role {role!r} missing or not slug-shaped")
            elif str(role) in retired:
                rep.err(where, f"retired vocabulary roster role {role!r} "
                               "(see facts/VOCAB.md Retired)")
            if entry.get("provenance") not in (None, "auto"):
                rep.err(where, f"roster provenance must be 'auto' when present "
                               f"(got {entry.get('provenance')!r})")
            uri = str(entry.get("uri", ""))
            m = CORPUS_URI_RE.match(uri)
            if not m:
                if QUALIFIED_URI_RE.match(uri):
                    rep.err(where, f"roster uri {uri!r} uses the retired qualified form — "
                                   "cite bare corpus://{hash} (resolution is content-"
                                   "addressed, never scoped)")
                else:
                    rep.err(where, f"roster uri {uri!r} is not a corpus:// full-hash URI")
            elif resolve_live and not join.resolves(m.group(1)):
                rep.err(where, f"rostered corpus://{m.group(1)[:12]}… resolves in no "
                               "registered corpus")
            # §15.4: a domain-sense schema (schemas/{domain}/{type}.yaml) governs
            # a domain-member fact exactly as a shared-tier schema governs any
            # other — `roster_roles` included.
            schema = ontology.effective_schema(o, schemas, domain_schemas)
            declared_roles = schema.get("roster_roles")
            if role and declared_roles and str(role) not in declared_roles:
                rep.err(where, f"roster role {role!r} not among the {o.get('type')!r} "
                               f"schema's roster_roles {declared_roles}")

            # representation fields (§4.2, §13.1) — the manifestation tier.
            # None of the four is required; a bare {uri, role} entry stays
            # complete. `modality` and `derivation` are registered vocabulary
            # (§8): registration-by-use means a NEW term is only ever a VOCAB
            # diff, never an error — the checkable violation is a RETIRED term,
            # rejected here exactly as claim predicates/qualifiers (and `role`
            # above) are.
            modality = entry.get("modality")
            if modality is not None and not (isinstance(modality, str) and modality):
                rep.err(where, f"roster modality {modality!r} must be a non-empty string")
            elif modality is not None and modality in retired:
                rep.err(where, f"retired vocabulary roster modality {modality!r} "
                               "(see facts/VOCAB.md Retired)")
            derivation = entry.get("derivation")
            if derivation is not None and not (isinstance(derivation, str) and derivation):
                rep.err(where, f"roster derivation {derivation!r} must be a non-empty string")
            elif derivation is not None and derivation in retired:
                rep.err(where, f"retired vocabulary roster derivation {derivation!r} "
                               "(see facts/VOCAB.md Retired)")
            expression = entry.get("expression")
            if expression is not None and not (
                isinstance(expression, str) and SLUG_RE.match(expression)
            ):
                rep.err(where, f"roster expression {expression!r} is not a readable slug")
            derived_from = entry.get("derived_from")
            has_derived_from = "derived_from" in entry
            has_derivation = "derivation" in entry
            if has_derived_from != has_derivation:
                rep.err(where, "roster derived_from and derivation must travel together "
                               "(§4.2) — one names the sibling record, the other the "
                               "mechanical relation to it")
            if derived_from is not None:
                dm = CORPUS_URI_RE.match(str(derived_from))
                if not dm:
                    rep.err(where, f"roster derived_from {derived_from!r} is not a "
                                   "corpus:// full-hash URI")
                elif str(derived_from) not in roster_uris:
                    rep.err(where, f"roster derived_from {derived_from!r} is not itself "
                                   "rostered on this concept (§4.2)")
        # v47.1 (§4.2, §13.1 Evidence): the revision stratum — tags, the `against`
        # order, and one revision per record, read off the roster alone
        roster_revs_by_fact[f] = roster_revs = ranged_mod.read_roster(o)
        for msg in roster_revs.errors:
            rep.err(where, msg)

        # the per-fact sources table: claim evidence cites a `source` key
        # (validated in the claims pass below) that resolves here to exactly
        # one record|ref target — resolution and binding staleness are
        # checked ONCE per source, not once per citing evidence entry
        sources = o.get("sources")
        if sources is not None and not isinstance(sources, dict):
            rep.err(where, "sources must be a mapping of source-key to {record|ref, "
                           "verified?}")
            sources = None
        if isinstance(sources, dict):
            targets_seen: dict[tuple[str, str], str] = {}
            for skey, sentry in sources.items():
                swhere = f"{where} :: sources.{skey}"
                if not isinstance(skey, str) or not SOURCE_KEY_RE.match(skey):
                    rep.err(where, f"source key {skey!r} is not local-slug shaped "
                                   "(^[a-z][a-z0-9-]{0,31}$)")
                if not isinstance(sentry, dict):
                    rep.err(swhere, "sources entry must be an object")
                    continue
                unknown = set(sentry) - SOURCES_ENTRY_KEYS
                if unknown:
                    rep.err(swhere, f"unknown sources-entry keys {sorted(unknown)}")
                has_record, has_ref = "record" in sentry, "ref" in sentry
                if has_record == has_ref:
                    rep.err(swhere, "a sources entry must carry exactly one of "
                                   "record|ref")
                    continue
                v = sentry.get("verified")
                if v is not None and not isinstance(v, dict):
                    rep.err(swhere, "verified must be an object")
                if has_record:
                    h = str(sentry["record"])
                    if not FULL_HASH_RE.match(h):
                        rep.err(swhere, f"record {h!r} is not a full 64-hex blake3 hash")
                    dup = targets_seen.get(("record", h))
                    if dup is not None:
                        rep.err(swhere, f"duplicate source for record {h[:12]}… (also "
                                       f"{dup!r}) — one sources entry per target")
                    else:
                        targets_seen[("record", h)] = skey
                    owner = mirror_hash_owner.get(h)
                    if owner is not None:
                        odset, otag = owner
                        rep.warn(swhere, f"record {h[:12]}… is the mirror artifact for "
                                        f"{odset!r}@{otag!r} — the mirror record exists "
                                        "for provenance and distribution; its content's "
                                        f"honest citation surface is ref://{odset}/{{id}}, "
                                        "not the corpus hash directly (§6.5, §13.1)")
                    if resolve_live and FULL_HASH_RE.match(h):
                        if not join.resolves(h):
                            rep.err(swhere, f"cites corpus://{h[:12]}… which resolves "
                                           "in no registered corpus")
                        elif isinstance(v, dict) and v.get("touch") and join.touch(h) \
                                and v["touch"] != join.touch(h):
                            rep.warn(swhere, f"corpus://{h[:12]}… touched since this "
                                            "source was verified — re-run `ath ledger "
                                            "verify`")
                else:
                    r = str(sentry["ref"])
                    rm = SOURCE_REF_RE.match(r)
                    if not rm:
                        rep.err(swhere, f"ref {r!r} is not a {{dataset}}/{{id}} citation")
                    elif rm.group(1) not in datasets:
                        rep.err(swhere, f"ref:// dataset {rm.group(1)!r} is not "
                                       "registered in the manifest's references:")
                    elif rm.group(2) is not None \
                            and rm.group(2) not in datasets[rm.group(1)].snapshots:
                        # *(17, §13.1)* the dataset is registered but the pinned
                        # tag is not one of its snapshots — a dangling pin. A pin
                        # into an unregistered dataset is caught by the branch
                        # above and never reaches here, so exactly one error.
                        rep.err(swhere, f"ref:// pin {rm.group(1)!r}@{rm.group(2)!r} is a "
                                       f"dangling pin: {rm.group(2)!r} is not a registered "
                                       f"snapshot tag on {rm.group(1)!r} (§13.1)")
                    dup = targets_seen.get(("ref", r))
                    if dup is not None:
                        rep.err(swhere, f"duplicate source for ref {r!r} (also {dup!r}) "
                                       "— one sources entry per target")
                    else:
                        targets_seen[("ref", r)] = skey

        for c in o.get("claims") or []:
            if not isinstance(c, dict):
                rep.err(where, "claims must be objects")
                continue
            all_claims.append((f, o, c))
            cid = c.get("id")
            if isinstance(cid, str):
                if cid in claims_by_id:
                    rep.err(where, f"duplicate claim id {cid!r} "
                                   f"(also {rel(claims_by_id[cid][0])})")
                claims_by_id[cid] = (f, o, c)

    # *(v49, §4.1)* claim-grain lineage rows — one claim that left a file which lives on.
    # A key is a retired CLAIM id: occupied forever, so it may not name a living claim; its
    # `to` (a fact id, or a claim id) must live, one hop only, like a file-grain row's.
    claim_rows = load_claim_lineage_rows(ledger_root)
    # v47.1 (§4.1, §13.1 Graph): a `ranged` row names a living CLAIM, its `projection`
    # parses under §12, and its `elements` maps index strings to indices of that claim
    for key, row in claim_rows.items():
        if row.get("reason") != "ranged":
            continue
        target = row["to"]
        if not CLAIM_ID_RE.match(target):
            rep.err("facts/LINEAGE.json", f"ranged row {key!r}: `to` {target!r} must be "
                                          "the living ranged claim it folded into")
            continue
        proj = row.get("projection")
        if proj is not None and not ranged_mod.selection_well_formed(proj):
            rep.err("facts/LINEAGE.json", f"ranged row {key!r}: projection {proj!r} is not "
                                          "`{expression}[/{tag}]` or `{tag}` (§12)")
        q = row.get("qualifier")
        if q is not None and not isinstance(q, str):
            rep.err("facts/LINEAGE.json", f"ranged row {key!r}: qualifier must be a string")
        els = row.get("elements")
        if els is None:
            continue
        tclaim = claims_by_id.get(target, (None, None, None))[2]
        tv = tclaim.get("value") if isinstance(tclaim, dict) else None
        size = len(tv) if isinstance(tv, list) else None
        if not isinstance(els, dict):
            rep.err("facts/LINEAGE.json", f"ranged row {key!r}: elements must map "
                                          "old-index strings to new indices")
            continue
        for ok, nv in els.items():
            if not (isinstance(ok, str) and ok.isdigit()) or isinstance(nv, bool) \
                    or not isinstance(nv, int):
                rep.err("facts/LINEAGE.json", f"ranged row {key!r}: elements entry "
                                              f"{ok!r}: {nv!r} is not \"index\": index")
            elif size is not None and not 0 <= nv < size:
                rep.err("facts/LINEAGE.json", f"ranged row {key!r}: elements {ok!r} → {nv} "
                                              f"is out of range for {target!r}")
    # v47.2 (§4.1, §13.1 Graph): a `replaced` row names a living CLAIM (its living is the
    # one-hop loop's to check, below), and carries no key but `to` and `reason` (the row
    # shape, `load_lineage_rows`)
    for key, row in claim_rows.items():
        if row.get("reason") == "replaced" and not all(map(CLAIM_ID_RE.match, row_targets(row))):
            rep.err("facts/LINEAGE.json", f"replaced row {key!r}: `to` {row['to']!r} must be "
                                          "the living claim that stands in its place, never "
                                          "a bare fact (§4.1)")
    for key in claim_rows:
        if key in claims_by_id:
            rep.err("facts/LINEAGE.json", f"claim-grain lineage key {key!r} collides with a "
                                          f"living claim (in {rel(claims_by_id[key][0])}) — "
                                          "a retired claim id stays occupied")
    for key, target in ((k, t) for k, row in claim_rows.items() for t in row_targets(row)):
        tm = CLAIM_ID_RE.match(target)
        if target in claim_rows or (tm and tm.group(1) in lineage) or target in lineage:
            rep.err("facts/LINEAGE.json", f"lineage row {key!r} -> {target!r}: {target!r} is "
                                          "itself retired — retarget to where it lives now "
                                          "(one-hop rule)")
        elif tm and target not in claims_by_id:
            rep.err("facts/LINEAGE.json", f"lineage row {key!r} -> {target!r}: no living "
                                          f"claim {target!r}")
        elif not tm and target not in live_facts:
            rep.err("facts/LINEAGE.json", f"lineage row {key!r} -> {target!r}: "
                                          f"{target!r} does not exist")

    def moved(claim_ref: str) -> str:
        """The §4.1 hint for an internal reference naming a claim that has moved."""
        to = resolve_claim_ref(claim_ref, claim_rows, lineage)
        return (f" — it moved to {', '.join(map(repr, to))} (facts/LINEAGE.json); internal "
                "references are rewritten when a claim moves (§4.1)") if to != [claim_ref] else ""

    def replaced_for(claim_ref: str, status: object) -> bool:
        """*(v47.2, §4.1)* The one case where an internal reference may name a retired
        claim: a CLOSED interpretation keeps the id it argued from, and a `replaced` row
        satisfies it. An open or standing one is re-pointed by hand."""
        return status in CLOSED_STATUSES \
            and (claim_rows.get(claim_ref) or {}).get("reason") == "replaced"

    # ------------------------------------------------------------------ claims
    private_claims = 0
    unfolded_claims = 0  # v47.1: claims under a ranged field awaiting their fold
    private_files = 0

    for f, o, c in all_claims:
        cid = str(c.get("id", "?"))
        where = f"{rel(f)} :: {cid}"
        roster_revs = roster_revs_by_fact.get(f) or ranged_mod.read_roster(o)
        m = CLAIM_ID_RE.match(cid)
        if not m or m.group(1) != o.get("id"):
            rep.err(where, f"claim id must be '{o.get('id')}:{{short}}'")
        unknown = set(c) - CLAIM_KEYS
        if unknown:
            rep.err(where, f"unknown claim keys {sorted(unknown)}")
        pred = c.get("predicate")
        if not pred:
            rep.err(where, "missing predicate")
        elif str(pred) in retired:
            rep.err(where, f"retired vocabulary {pred!r} (see facts/VOCAB.md Retired)")
        st = c.get("status")
        if st not in CLAIM_STATUSES:
            rep.err(where, f"bad status {st!r} (allowed: {sorted(CLAIM_STATUSES)})")
        # presence claims (§5.5): `presence` stands in place of value/object —
        # asserting the shape of the predicate's extension, not a value. The
        # bar (§5.4), status ladder, and evidence discipline apply unchanged;
        # `element` bindings on presence-claim evidence are already rejected
        # below by the ordinary "not an array" check (presence claims carry
        # no `value`, so `value_is_array` is always False for them).
        if "presence" in c:
            presence = c.get("presence")
            if presence not in PRESENCE_VALUES:
                rep.err(where, f"presence {presence!r} must be one of "
                               f"{sorted(PRESENCE_VALUES)} (§5.5)")
            if "value" in c or "object" in c:
                rep.err(where, "a claim carries exactly one of value, object, or "
                               "presence — this one carries presence alongside "
                               f"{sorted(set(c) & {'value', 'object'})} (§5.5)")
        quals = c.get("qualifiers") or {}
        if not isinstance(quals, dict):
            rep.err(where, "qualifiers must be a mapping")
            quals = {}
        for qk in quals:
            if str(qk) in retired:
                rep.err(where, f"retired vocabulary qualifier {qk!r}")
            if str(qk) in ("when", "dates", "year", "period", "status"):
                rep.err(where, f"qualifier {qk!r} — {_RETIRED_QUALIFIERS_HINT}")
        if st == "reported" and not quals.get("attribution"):
            rep.err(where, "reported claims must name the voice in qualifiers.attribution")
        if c.get("provenance") not in (None, "auto"):
            rep.err(where, f"claim provenance must be 'auto' when present "
                           f"(got {c.get('provenance')!r})")
        if c.get("provenance") == "auto" and st not in (None, "provisional"):
            rep.err(where, f"harvested (auto) claims are capped at provisional (got {st!r})")
        if c.get("sensitivity") is not None and c.get("sensitivity") != "private":
            rep.err(where, "asserted claim sensitivity must be 'private' (upward only)")
        if "period" in c and not PERIOD_RE.match(str(c["period"])):
            rep.warn(where, f"odd period format {c['period']!r}")
        if "asof" in c and not ASOF_RE.match(str(c["asof"])):
            rep.warn(where, f"odd asof format {c['asof']!r}")
        if "asof" not in c and "period" not in c:
            rep.warn(where, "no asof or period (when was this observed/true?)")

        # §15.4: claims on a domain-member fact validate against its domain's
        # own type sense when one is declared, the shared-tier schema otherwise.
        fspec = (ontology.effective_schema(o, schemas, domain_schemas).get("fields") or {}) \
            .get(str(pred))
        if not isinstance(fspec, dict):
            fspec = {}
        values = fspec.get("values")
        if values is not None and c.get("value") is not None \
                and str(c.get("value")) not in values:
            rep.err(where, f"schema: {o.get('type')}.{pred} value {c.get('value')!r} "
                           f"not among declared values {values}")
        # value kinds (§4.5, §5.1): a field declaring `value:` types the claim's
        # whole `value` as that kind's object shape — or, on a structured
        # array, one object per element (ledger.md §4.5, §5.1). Absent =
        # frontier, never an error (§4.4, §14); an undeclared kind is flagged
        # structurally above, not repeated per claim.
        fkind = fspec.get("value")
        if isinstance(fkind, str) and fkind in kinds and c.get("value") is not None:
            validator = (values_mod.validate_array_value if isinstance(c["value"], list)
                        else values_mod.validate_value)
            for issue in validator(kinds[fkind], c["value"]):
                rep.err(where, f"schema: {o.get('type')}.{pred} {issue}")
        obj = c.get("object")
        if fspec.get("participant") and obj is not None:
            parts = [str(p) for p in o.get("participants") or []]
            if str(obj) not in parts:
                rep.err(where, f"schema: {o.get('type')}.{pred} object must be one of "
                               f"the edge's participants {parts} (got {obj!r})")
        if obj is not None:
            target = resolve_id(str(obj))
            if target is None:
                rep.err(where, f"dangling object {obj!r}")
            else:
                want = fspec.get("target")
                got = live_facts.get(target, {}).get("type")
                admissible = want if isinstance(want, list) else [want] if want else []
                if admissible and got not in admissible:
                    rep.err(where, f"schema: {o.get('type')}.{pred} targets {want!r}, "
                                   f"object {obj!r} is a {got!r}")
        for s in _iter_strings(c.get("value")):
            for link in WIKILINK_RE.findall(s):
                if resolve_id(link) is None:
                    rep.err(where, f"wikilink [[{link}]] doesn't match a fact id")
        # universal (§4.4): every {"entity": <id>} inside a claim value resolves —
        # the no-dangling rule extended to the roster shape structured-array
        # claims carry. Consumers' scope traversals follow these refs (§12), so
        # a dangle would silently truncate a compilation; it errors at its source.
        for eid in _iter_entity_refs(c.get("value")):
            if resolve_id(eid) is None:
                rep.err(where, f"dangling entity reference {eid!r} in claim value")
        # declared elements (§4.4): validate the objects inside a structured
        # array claim value against the field's element declarations — enum
        # `values` and typed `entity` `target`s; undeclared keys, missing keys,
        # and non-dict elements validate nothing (parse tolerantly).
        elements = fspec.get("elements")
        if isinstance(elements, dict) and isinstance(c.get("value"), list):
            for el in c["value"]:
                if not isinstance(el, dict):
                    continue
                for ekey, edecl in elements.items():
                    if not isinstance(edecl, dict) or ekey not in el:
                        continue
                    ev = el[ekey]
                    evalues = edecl.get("values")
                    if evalues is not None and str(ev) not in evalues:
                        rep.err(where, f"schema: {o.get('type')}.{pred} element {ekey!r} "
                                       f"value {ev!r} not among declared values {evalues}")
                    etarget = edecl.get("target")
                    if etarget is not None and isinstance(ev, str):
                        resolved = resolve_id(ev)
                        if resolved is not None:  # dangle owned by the universal rule
                            got = live_facts.get(resolved, {}).get("type")
                            admissible = (etarget if isinstance(etarget, list)
                                          else [etarget])
                            if got not in admissible:
                                rep.err(where, f"schema: {o.get('type')}.{pred} element "
                                               f"{ekey!r} {ev!r} is a {got!r}, declared "
                                               f"target {etarget!r}")
                    ekind = edecl.get("value")
                    if isinstance(ekind, str) and ekind in kinds:
                        for issue in values_mod.validate_value(kinds[ekind], ev):
                            rep.err(where, f"schema: {o.get('type')}.{pred} element "
                                           f"{ekey!r} {issue}")

        # v47.1 (§4.2, §4.4, §13.1 Schemas): the expression ledger — one element per
        # version, each naming a rostered `expression`; a `change_summary` is evidence-
        # bound (printed release notes, never a summary derived from the ledger)
        if fspec.get("expression_ledger") is True:
            v = c.get("value")
            if not isinstance(v, list):
                rep.err(where, f"schema: {o.get('type')}.{pred} is the expression ledger "
                               "(§4.4) — its value is an array, one element per version")
            else:
                bound = {e.get("element") for e in (c.get("evidence") or [])
                         if isinstance(e, dict)}
                for i, el in enumerate(v):
                    if not isinstance(el, dict):
                        continue
                    ex = el.get("expression")
                    if ex is None:
                        rep.err(where, f"schema: {o.get('type')}.{pred} element {i} names "
                                       "no `expression` — each expression-ledger element "
                                       "names a rostered version (§4.2)")
                    elif ex not in roster_revs.expressions:
                        rep.err(where, f"schema: {o.get('type')}.{pred} element {i} "
                                       f"expression {ex!r} is not rostered on this fact "
                                       "(§4.2)")
                    if el.get("change_summary") is not None and i not in bound:
                        rep.err(where, f"schema: {o.get('type')}.{pred} element {i} "
                                       "change_summary carries no evidence bound to its "
                                       "element — it MUST cite printed release notes or "
                                       "changelog text (§4.2)")

        # v47.1 (§5.6): a claim under a `ranged` field is folded once it carries
        # `revisions` — then every ranged rule applies — and unfolded (fold-worklist
        # frontier, read whole) until then; the ranged keys belong on no other claim
        is_ranged_field = fspec.get("ranged") is True
        folded = is_ranged_field and ranged_mod.is_folded(c)
        stray = sorted(set(c) & ranged_mod.RANGED_CLAIM_KEYS)
        if stray and not is_ranged_field:
            rep.err(where, f"carries {stray} but {o.get('type')}.{pred} is not a ranged "
                           "field (§4.4, §5.6)")
        elif stray and not folded:
            rep.err(where, f"carries {stray} without `revisions` — closures and "
                           "corrections belong to a folded ranged claim (§5.6)")
        if is_ranged_field and not folded:
            unfolded_claims += 1
        if folded:
            for msg in ranged_mod.check_claim(c, o, roster_revs):
                rep.err(where, msg)
            # a reconciliation or closure cites the sources table like evidence does
            # (§5.6: absence is cited by the record) — so it references the entry (§6.1)
            for ent in [*(c.get("revisions") or []), *(c.get("closures") or [])]:
                if isinstance(ent, dict) and isinstance(ent.get("source"), str):
                    used_sources.setdefault(f, set()).add(ent["source"])
        if not folded and any(isinstance(e, dict) and "locators" in e
                              for e in (c.get("evidence") or [])):
            rep.err(where, "evidence carries `locators` on a claim that is not a folded "
                           "ranged claim (§6.1)")

        fact_sources = o.get("sources") if isinstance(o.get("sources"), dict) else {}
        evs = c.get("evidence") or []
        if not evs:
            rep.err(where, "no evidence")
        value_is_array = isinstance(c.get("value"), list)
        # *(1.8, §5.4)* the bar counts only verifiable-surface evidence: entries
        # citing a DEFERRED surface (a segments-surface record persisting no
        # segments yet — join.deferred_surface) are admissible but carry nothing
        # toward `confirmed`. `ref://` entries and environment-limited ops stay
        # countable — verifiable in principle; a reference dataset is ONE
        # independent source however many of its entries are cited *(17)*.
        # Offline (no live corpora) the surface state is unknowable, so
        # everything counts: fail open here, because inventing bar failures a
        # resolver never saw helps no one. Each entry reduces to
        # (countable, kind, independent-source id, element) so the bar can
        # evaluate whole-claim or per-element *(19, §5.4)*.
        ev_infos: list[tuple[bool, object, tuple[str, str] | None, int | None]] = []
        bar_infos: list[ranged_mod.BarInfo] = []
        for e in evs:
            if not isinstance(e, dict):
                rep.err(where, "evidence entries must be objects")
                continue
            unknown = set(e) - EVIDENCE_KEYS
            if "uri" in unknown:
                rep.err(where, "evidence entry carries the retired inline `uri` field "
                               "— migrate to the sources-table shape (source + "
                               "optional anchor)")
                unknown = unknown - {"uri"}
            if unknown:
                rep.err(where, f"unknown evidence keys {sorted(unknown)}")
            kind = e.get("kind")
            if kind not in EVIDENCE_KINDS:
                rep.err(where, f"evidence kind {kind!r} missing/invalid "
                               f"(authoritative|direct|incidental)")
            el = e.get("element")
            if el is not None:
                # *(19, §6.1)* `element` binds the entry to value[el] of an
                # array-valued claim — integer, in range, arrays only
                if isinstance(el, bool) or not isinstance(el, int):
                    rep.err(where, f"evidence `element` {el!r} is not an integer index")
                    el = None
                elif not value_is_array:
                    rep.err(where, "evidence carries `element` but the claim's "
                                   "value is not an array (§6.1)")
                    el = None
                elif not 0 <= el < len(c["value"]):
                    rep.err(where, f"evidence `element` {el} out of range for the "
                                   f"{len(c['value'])}-element value")
                    el = None
            entry_countable = True  # flipped only by a provably deferred surface
            src_id: tuple[str, str] | None = None
            anchor = e.get("anchor")
            for key in ("anchor", "quote"):
                if e.get(key) is not None and not isinstance(e[key], str):
                    # a scratch object left in the slot reads to verify as "no anchor" /
                    # "no quote": the entry would pass as a record-level cite it never was
                    rep.err(where, f"evidence `{key}` must be a string, not "
                                   f"{type(e[key]).__name__} (§6.1)")
            if not isinstance(anchor, str):
                anchor = None
            if isinstance(anchor, str) and anchor.startswith("?"):
                rep.err(where, f"anchor {anchor!r} must not carry a leading '?'")
            elif isinstance(anchor, str) and (unknown := _anchor_unknown_param(anchor)):
                rep.err(where, f"anchor {anchor!r} is not a functional-URI address: "
                               f"`{unknown[:40]}` names no op or axis (§6.2) — re-anchor "
                               f"at a stored address (`corpus toc`), or drop the anchor "
                               f"for a record-level cite and put the words in `note`")
            skey = e.get("source")
            if not skey or not isinstance(skey, str):
                rep.err(where, "evidence entry has no source")
            elif skey not in fact_sources:
                rep.err(where, f"evidence.source {skey!r} does not resolve in this "
                               "fact's sources")
            else:
                used_sources.setdefault(f, set()).add(skey)
                # resolution and binding staleness already checked once, at
                # the sources-table pass above — here only the authentication
                # bar (distinct records) and per-claim privacy are derived
                entry = fact_sources[skey]
                if isinstance(entry, dict) and "record" in entry:
                    h = str(entry["record"])
                    if FULL_HASH_RE.match(h):
                        src_id = ("record", h)
                        if resolve_live and join.deferred_surface(h) is True:
                            entry_countable = False
                elif isinstance(entry, dict) and "ref" in entry:
                    srm = SOURCE_REF_RE.match(str(entry["ref"]))
                    if srm:
                        # the dataset, not the entry: one dataset = one
                        # independent source however many entries cite it (§5.4)
                        src_id = ("dataset", srm.group(1))
                    if anchor:
                        # §6.5 "Anchors are entry-level": a ref:// citation carries
                        # no span parameters — quotes verify against the adapter's
                        # rendered entry as a whole, so an `anchor` on evidence
                        # citing a ref source is a grammar error, not merely unchecked.
                        rep.err(where, f"evidence.source {skey!r} cites ref://"
                                       f"{entry['ref']} with anchor {anchor!r} — ref:// "
                                       "citations carry no span parameters (§6.5)")
            ev_infos.append((entry_countable, kind, src_id, el))
            bar_infos.append((e, entry_countable, kind, src_id))

        # derived sensitivity (§6.4) — the one shared computation
        # (`ledger.tenancy`, reused unchanged by the read surface, spec Part I
        # §5.1) rather than reimplemented here. Skipped (asserted-only) when
        # the corpus join isn't live, matching every other resolution-gated
        # check above.
        priv = (tenancy_mod.claim_private_backed(c, fact_sources, join, datasets,
                                                  declared=declared_tiers)
                if resolve_live else c.get("sensitivity") == "private")

        def _bar(infos: list[tuple[bool, object, tuple[str, str] | None, int | None]],
                 ) -> tuple[bool, set[tuple[str, str]]]:
            auth = any(cnt and k == "authoritative" for cnt, k, _s, _e in infos)
            srcs = {s for cnt, _k, s, _e in infos if cnt and s is not None}
            return auth, srcs

        if folded:
            # v47.1 (§5.4): a folded ranged claim clears the bar per (element,
            # revision) — its claim-level status is the weakest revision's, checked above
            for rev, failing in ranged_mod.bar_failures(c, o, roster_revs,
                                                        bar_infos).items():
                rep.err(where, f"revision {rev!r} is `confirmed` but fails the "
                               "authentication bar at element grain (§5.4): element(s) "
                               f"{', '.join(map(str, failing))} lack an authoritative "
                               "artifact or ≥2 independent sources from that revision "
                               "(or, carried, from its `against`)")
        elif st == "confirmed" and evs:
            if value_is_array and any(inf[3] is not None for inf in ev_infos):
                # *(19, §5.4)* per-element bar: whole-value entries (no
                # `element`) count toward every element, bound entries toward
                # theirs alone; every element must clear
                failing = []
                for i in range(len(c["value"])):
                    auth, srcs = _bar([inf for inf in ev_infos
                                       if inf[3] is None or inf[3] == i])
                    if not (auth or len(srcs) >= 2):
                        failing.append(i)
                if failing:
                    rep.err(where, "fails the authentication bar for `confirmed` at "
                                   f"element grain (§5.4): element(s) "
                                   f"{', '.join(map(str, failing))} lack an "
                                   "authoritative artifact or ≥2 independent sources")
            else:
                auth, srcs = _bar(ev_infos)
                if not (auth or len(srcs) >= 2):
                    has_auth = any(k == "authoritative" for _c, k, _s, _e in ev_infos)
                    all_srcs = {s for _c, _k, s, _e in ev_infos if s is not None}
                    if has_auth or len(all_srcs) >= 2:
                        # the classic bar shape is met, but only by deferred surfaces —
                        # name the actual defect so the fix (form, or demote) is legible
                        rep.err(where, "fails the authentication bar for `confirmed`: its "
                                       "bar-carrying evidence cites deferred surfaces — "
                                       "records whose declared citation surface has no "
                                       "persisted segments yet (§5.4, 1.8). Form the "
                                       "records (the citations are standing demand) or "
                                       "demote the claim")
                    else:
                        rep.err(where, "fails the authentication bar for `confirmed` (needs an "
                                       "authoritative artifact or ≥2 independent sources)")
        if priv:
            private_claims += 1

    # sources entries no evidence references — a warning, never an error
    # (the table may legitimately hold a source ahead of the claim that uses it)
    for f, o in facts.items():
        if is_redirect(o):
            continue
        sources = o.get("sources")
        if not isinstance(sources, dict):
            continue
        used = used_sources.get(f, set())
        for skey in sources:
            if isinstance(skey, str) and skey not in used:
                rep.warn(rel(f), f"sources entry {skey!r} is not referenced by any "
                                 "evidence")

    # file-level derived sensitivity (§6.4) — `ledger.tenancy.fact_is_private`
    # recomputes each claim's privacy afresh (cheap: one pass, no corpus I/O
    # beyond `join`'s own per-hash cache) rather than the per-claim `_private`
    # stash this loop used to thread through; same shared function the read
    # surface's public projection calls.
    if unfolded_claims:
        # frontier, never an error (§5.6 Folded and unfolded)
        rep.counts["unfolded_claims"] = unfolded_claims
        rep.note(f"ranged: {unfolded_claims} unfolded claim(s) under ranged fields — the "
                 "fold worklist (§4.1 `ranged` rows, §5.6)")
    if resolve_live:
        for _f, o in facts.items():
            if is_redirect(o):
                continue
            if tenancy_mod.fact_is_private(o, join, datasets, declared=declared_tiers):
                private_files += 1
        rep.counts["private_claims"] = private_claims
        rep.counts["private_files"] = private_files
        rep.note(f"sensitivity: {private_claims} private-backed claims, "
                 f"{private_files} private fact files (derived, §6.4)")

    def check_draft_claim(dc: dict, label: str, where: str, mint: str | None) -> None:
        """One draft Claim (§7.2) — `proposes`, or an entry of `proposes_new.claims` —
        whose target and `object` name a known fact or the one `proposes_new` mints."""
        pid = str(dc.get("id", ""))
        pm = CLAIM_ID_RE.match(pid)
        if not pm:
            rep.err(where, f"{label}.id {pid!r} must be '{{fact-id}}:{{short}}'")
        elif label != "proposes" and pm.group(1) != mint:
            rep.err(where, f"{label}.id {pid!r} must target the minted fact "
                           f"{mint!r} — a claim on a known fact is `proposes`")
        elif pm.group(1) != mint and resolve_id(pm.group(1)) is None:
            rep.err(where, f"{label} targets unknown fact {pm.group(1)!r}"
                           + ("" if mint else " — a fact not yet minted is "
                              "proposed with `proposes_new` (§7.2)"))
        if not dc.get("predicate"):
            rep.err(where, f"{label} has no predicate")
        pobj = dc.get("object")
        if pobj is not None and str(pobj) != mint and resolve_id(str(pobj)) is None:
            rep.err(where, f"{label} object {pobj!r} names no fact — mint it with "
                           "`proposes_new` (§7.2), or propose on a known one")
        pevs = dc.get("evidence")
        if not pevs:
            rep.warn(where, f"{label} carries no evidence — promotion will need it")
        elif isinstance(pevs, list):
            # proposes predates the fact it targets, so its evidence
            # stays in the pre-reforge inline-`uri` shape (design
            # corner: interpretations are unchanged) — `promote` hoists
            # it into the target fact's sources table at landing time
            for pe in pevs:
                if not isinstance(pe, dict):
                    rep.err(where, f"{label} evidence entries must be objects")
                    continue
                pbad = set(pe) - PROPOSES_EVIDENCE_KEYS
                if "source" in pbad or "anchor" in pbad:
                    rep.err(where, f"{label} evidence carries a sources-table "
                                   "`source`/`anchor` key — proposes has no fact "
                                   "of its own to reference; keep the inline `uri` "
                                   "form until promotion")
                    pbad = pbad - {"source", "anchor"}
                if pbad:
                    rep.err(where, f"{label} evidence unknown keys {sorted(pbad)}")
                pkind = pe.get("kind")
                if pkind not in EVIDENCE_KINDS:
                    rep.err(where, f"{label} evidence kind {pkind!r} "
                                   "missing/invalid (authoritative|direct|incidental)")
                puri = str(pe.get("uri", ""))
                pcm = CORPUS_URI_RE.match(puri)
                prm = REF_URI_RE.match(puri)
                if pcm:
                    if resolve_live and not join.resolves(pcm.group(1)):
                        rep.err(where, f"{label} evidence cites "
                                       f"corpus://{pcm.group(1)[:12]}… which "
                                       "resolves in no registered corpus")
                    owner = mirror_hash_owner.get(pcm.group(1))
                    if owner is not None:
                        odset, otag = owner
                        rep.warn(where, f"{label} evidence cites "
                                       f"corpus://{pcm.group(1)[:12]}…, the mirror "
                                       f"artifact for {odset!r}@{otag!r} — the "
                                       "mirror record's honest citation surface is "
                                       f"ref://{odset}/{{id}}, not the corpus hash "
                                       "directly (§6.5, §13.1)")
                elif prm:
                    if "?" in prm.group(3):
                        # §6.5 "Anchors are entry-level": REF_URI_RE's id
                        # group is greedy (`(.+)$`), so a param'd uri
                        # still MATCHES — it doesn't fall through to the
                        # generic "not a citation" error below; the
                        # rejection has to be explicit here instead.
                        rep.err(where, f"{label} evidence ref:// uri "
                                       f"{puri!r} carries a span parameter — "
                                       "ref:// citations carry no anchors "
                                       "(§6.5)")
                    if prm.group(1) not in datasets:
                        rep.err(where, f"{label} evidence ref:// dataset "
                                       f"{prm.group(1)!r} is not registered")
                    elif prm.group(2) is not None \
                            and prm.group(2) not in datasets[prm.group(1)].snapshots:
                        rep.err(where, f"{label} evidence ref:// pin "
                                       f"{prm.group(1)!r}@{prm.group(2)!r} is a "
                                       f"dangling pin: {prm.group(2)!r} is not a "
                                       f"registered snapshot tag on "
                                       f"{prm.group(1)!r} (§13.1)")
                elif QUALIFIED_URI_RE.match(puri):
                    rep.err(where, f"{label} evidence uri {puri!r} uses the "
                                   "retired qualified form — cite bare "
                                   "corpus://{hash}")
                else:
                    rep.err(where, f"{label} evidence uri {puri!r} is not a "
                                   "corpus:// or ref:// citation")
        bad = set(dc) - (CLAIM_KEYS - {"status"})
        if bad:
            rep.err(where, f"{label} unknown keys {sorted(bad)} (status is "
                           "assigned at promotion)")

    # --------------------------------------------------------- interpretations
    standing_challenges: dict[str, str] = {}  # claim id -> interp id
    for f, o in interps.items():
        where = rel(f)
        unknown = set(o) - INTERP_KEYS
        if unknown:
            rep.err(where, f"unknown keys {sorted(unknown)}")
        kind, st = o.get("kind"), o.get("status")
        if kind not in INTERP_KINDS:
            rep.err(where, f"bad kind {kind!r}")
        if kind == "hypothesis":
            if st not in HYPOTHESIS_STATUSES:
                rep.err(where, f"hypothesis status must be {sorted(HYPOTHESIS_STATUSES)}, "
                               f"got {st!r}")
            if o.get("confidence") not in CONFIDENCES:
                rep.err(where, f"hypothesis needs confidence {sorted(CONFIDENCES)}")
        elif kind in INTERP_KINDS:
            if st not in STANDING_STATUSES:
                rep.err(where, f"{kind} status must be {sorted(STANDING_STATUSES)}, "
                               f"got {st!r}")
            if o.get("confidence") is not None:
                rep.warn(where, "confidence is a hypothesis field")
        if st in ("promoted", "refuted") and not o.get("resolution"):
            rep.err(where, f"status {st} requires a resolution")
        if not o.get("statement"):
            rep.err(where, "missing statement")
        if not o.get("reasoning"):
            rep.warn(where, "no reasoning")
        if "asof" in o and not ASOF_RE.match(str(o["asof"])):
            rep.warn(where, f"odd asof format {o['asof']!r}")

        based = o.get("based_on") or []
        if not based:
            rep.err(where, "empty based_on — an interpretation must be evidence-linked "
                           "(a bare hunch is not repo material)")
        for b in based:
            b = str(b)
            cm = CORPUS_URI_RE.match(b)
            if cm:
                if resolve_live and not join.resolves(cm.group(1)):
                    rep.err(where, f"based_on corpus://{cm.group(1)[:12]}… resolves in no "
                                   "registered corpus")
                continue
            rm = REF_URI_RE.match(b)
            if rm:
                if rm.group(1) not in datasets:
                    rep.err(where, f"based_on ref:// dataset {rm.group(1)!r} unregistered")
                elif rm.group(2) is not None \
                        and rm.group(2) not in datasets[rm.group(1)].snapshots:
                    rep.err(where, f"based_on ref:// pin {rm.group(1)!r}@{rm.group(2)!r} is "
                                   f"a dangling pin: {rm.group(2)!r} is not a registered "
                                   f"snapshot tag on {rm.group(1)!r} (§13.1)")
                continue
            if QUALIFIED_URI_RE.match(b):
                rep.err(where, f"based_on {b!r} uses the retired qualified corpus form")
                continue
            if b not in claims_by_id and not replaced_for(b, st):
                rep.err(where, f"based_on entry {b!r} is neither a citation nor a known "
                               f"claim id{moved(b)}")
        for a in o.get("about") or []:
            if resolve_id(str(a)) is None:
                rep.err(where, f"about entry {a!r} is not a known fact id")

        proposes = o.get("proposes")
        proposes_new = o.get("proposes_new")
        mint: str | None = None

        if proposes_new is not None:
            # *(v47, §7.2)* the hypothesis that a thing the ledger has no fact for exists:
            # the concept to mint and the draft claims it would carry — `promote` mints it
            if kind != "hypothesis":
                rep.err(where, "proposes_new belongs on hypotheses")
            if not isinstance(proposes_new, dict):
                rep.err(where, "proposes_new must be an object {id, type, name, claims}")
            else:
                nbad = set(proposes_new) - PROPOSES_NEW_KEYS
                if nbad:
                    rep.err(where, f"proposes_new unknown keys {sorted(nbad)}")
                nid = str(proposes_new.get("id") or "")
                if not SLUG_RE.match(nid):
                    rep.err(where, f"proposes_new.id {nid!r} is not a fact slug (§4.1)")
                else:
                    mint = nid
                    if st == "open" and (nid in ids or nid in lineage):
                        rep.err(where, f"proposes_new.id {nid!r} already exists — a claim "
                                       "on a known fact is `proposes`, not a mint")
                    elif st == "promoted" and resolve_id(nid) is None:
                        rep.err(where, f"promoted, but the minted fact {nid!r} is gone")
                if not SLUG_RE.match(str(proposes_new.get("type") or "")):
                    rep.err(where, "proposes_new.type must be a concept type slug (§4.2)")
                if not str(proposes_new.get("name") or "").strip():
                    rep.err(where, "proposes_new has no name")
                nclaims = proposes_new.get("claims", [])
                if not isinstance(nclaims, list):
                    rep.err(where, "proposes_new.claims must be a list of draft claims")
                elif mint is not None:
                    for dc in nclaims:
                        if isinstance(dc, dict):
                            check_draft_claim(dc, "proposes_new claim", where, mint)
                        else:
                            rep.err(where, "proposes_new.claims entries must be draft "
                                           "Claim objects")

        if proposes is not None:
            if kind != "hypothesis":
                rep.err(where, "proposes belongs on hypotheses")
            if not isinstance(proposes, dict):
                rep.err(where, "proposes must be a draft Claim object")
            else:
                check_draft_claim(proposes, "proposes", where, mint)

        challenges = o.get("challenges")
        if challenges is not None:
            if kind != "correction":
                rep.err(where, "challenges belongs on corrections")
            if not isinstance(challenges, dict) or set(challenges) - CHALLENGE_KEYS:
                rep.err(where, "challenges must be {claim, state, element?, revisions?}")
            else:
                target = str(challenges.get("claim", ""))
                if target not in claims_by_id and replaced_for(target, st):
                    pass  # the pin describes the retired claim: never read against `to` (§7.3)
                elif target not in claims_by_id:
                    rep.err(where, f"challenges unknown claim {target!r}{moved(target)}")
                else:
                    if st == "standing":
                        standing_challenges[target] = str(o.get("id"))
                    state = challenges.get("state")
                    if not state:
                        rep.warn(where, "challenge pin unstamped — set state to the "
                                        "canonical claim state (blake3 of the claim minus "
                                        "status)")
                    elif not STATE_RE.match(str(state)):
                        rep.err(where, f"challenge state {state!r} is not blake3:<64hex>")
                    else:
                        _, claim_fact, claim = claims_by_id[target]
                        claim_sources = claim_fact.get("sources") \
                            if isinstance(claim_fact.get("sources"), dict) else {}
                        el = challenges.get("element")
                        cvalue = claim.get("value")
                        if el is not None and not (
                                isinstance(el, int) and not isinstance(el, bool)
                                and isinstance(cvalue, list) and 0 <= el < len(cvalue)):
                            rep.err(where, f"challenges element {el!r} is not an in-range "
                                           "index of an array-valued claim (§7.3)")
                        revs = challenges.get("revisions")
                        if revs is not None and (el is None or not (
                                isinstance(revs, list)
                                and all(isinstance(r, str) for r in revs))):
                            rep.err(where, "challenges revisions must be a list of revision "
                                           "names, and only beside `element` (§7.3)")
                        current = (ranged_mod.challenge_state(challenges, claim, claim_fact)
                                   if isinstance(el, int) and not isinstance(el, bool)
                                   else canonical_claim_state(claim, claim_sources))
                        if current != state:
                            rep.warn(where, f"claim {target!r} edited since this challenge "
                                            "was filed — correction needs re-review "
                                            "(re-stamp after review)")

        for n in o.get("needs") or []:
            if not isinstance(n, dict):
                rep.err(where, "needs entries must be objects")
                continue
            unknown = set(n) - NEED_KEYS
            if unknown:
                rep.err(where, f"unknown need keys {sorted(unknown)}")
            if n.get("action") not in NEED_ACTIONS:
                rep.err(where, f"bad need action {n.get('action')!r}")
            if n.get("action") == "enqueue" and not CORPUS_URI_RE.match(str(n.get("record", ""))):
                rep.err(where, "enqueue need requires a bare corpus:// record")
            if n.get("action") == "promote":
                m = CORPUS_URI_RE.match(str(n.get("record", "")))
                if not m or not m.group(2):
                    rep.err(where, "promote need requires a member corpus:// record "
                                   "(container hash + member address, e.g. "
                                   "corpus://<hash>?path=…)")
            if not n.get("why"):
                rep.err(where, "need requires a why")
            demand = n.get("demand")
            if demand is not None and str(demand) not in blockable_demand_ids:
                demand_s = str(demand)
                m = _POSITIONAL_EXPECTATION_RE.match(demand_s)
                if m:
                    rep.err(where, f"needs entry demand {demand_s!r} is a positional "
                                   "display id — never a blocking target (§14); give the "
                                   f"expectation a stable 'id:' in schemas/{m.group(1)}.yaml "
                                   "or declare demands/<slug>.yaml")
                else:
                    rep.err(where, f"need names undeclared demand rule {demand!r} (§14)")

    # disputed ⇄ standing correction pairing
    for f, _o, c in all_claims:
        if c.get("status") == "disputed":
            cid = str(c.get("id"))
            if cid not in standing_challenges:
                rep.err(f"{rel(f)} :: {cid}", "disputed claim has no standing correction "
                                              "challenging it")
    for target, iid in standing_challenges.items():
        _, _, claim = claims_by_id[target]
        if claim.get("status") not in ("disputed", "conflicting"):
            rep.err(f"interpretations/{iid}.json",
                    f"standing challenge against {target!r} whose status is "
                    f"{claim.get('status')!r} — the challenged claim carries disputed")

    # ---------------------------------------------------------------- invariants
    for sev, msg in invariants_mod.evaluate(
        invs, facts, lineage=lineage, schemas=schemas, domains=domains,
        references=list(datasets.values()), corpora_roots=[c.root for c in join.corpora],
    ):
        (rep.errors if sev == "error" else rep.warnings).append(msg)

    # the disagreement view (§13.1 Views): what voices assert vs what the
    # evidence establishes, enumerated — never an error, always surfaced
    for _f, o in facts.items():
        by_pred: dict[object, list[dict]] = {}
        for c in o.get("claims") or []:
            if isinstance(c, dict):
                by_pred.setdefault(c.get("predicate"), []).append(c)
        for pred, cs in by_pred.items():
            confirmed = [c for c in cs if c.get("status") == "confirmed"]
            for r in (c for c in cs if c.get("status") == "reported"):
                for k in confirmed:
                    if (r.get("value"), r.get("object")) != (k.get("value"), k.get("object")):
                        voice = (r.get("qualifiers") or {}).get("attribution", "?")
                        rep.note(f"disagreement: {o.get('id')}.{pred} — {voice} asserts "
                                 f"{r.get('id')}; the evidence says {k.get('id')}")

    # --------------------------------------------------------------------- views
    vocab_path = ledger_root / views.VOCAB_PATH
    if not vocab_path.is_file():
        rep.warn(views.VOCAB_PATH, "missing — run `ath ledger regen`")
    elif views.fresh_vocab(ledger_root, facts) != vocab_path.read_text(encoding="utf-8"):
        rep.warn(views.VOCAB_PATH, "stale — run `ath ledger regen`")
    openq_path = ledger_root / views.OPENQ_PATH
    if not openq_path.is_file():
        rep.warn(views.OPENQ_PATH, "missing — run `ath ledger regen`")
    else:
        fresh = views.fresh_openq(ledger_root, facts, interps, schemas)
        if fresh is None:
            rep.warn(views.OPENQ_PATH, "generated-block markers missing "
                                       f"({views.OPENQ_MARKS[0]} … {views.OPENQ_MARKS[1]})")
        elif fresh != openq_path.read_text(encoding="utf-8"):
            rep.warn(views.OPENQ_PATH, "stale — run `ath ledger regen`")

    rep.counts["facts"] = len(facts)
    rep.counts["interpretations"] = len(interps)
    rep.counts["claims"] = len(all_claims)
    return rep


def _iter_strings(v: object):
    if isinstance(v, str):
        yield v
    elif isinstance(v, list):
        for x in v:
            yield from _iter_strings(x)
    elif isinstance(v, dict):
        for x in v.values():
            yield from _iter_strings(x)


def _iter_entity_refs(v: object):
    """Ids from every {"entity": <str>} object inside a claim value (§4.4).

    The roster shape (conv. 7): an act's or member's id rides an `entity` key.
    A non-string `entity` is ignored — parse tolerantly, validate nothing.
    """
    if isinstance(v, dict):
        e = v.get("entity")
        if isinstance(e, str):
            yield e
        for x in v.values():
            yield from _iter_entity_refs(x)
    elif isinstance(v, list):
        for x in v:
            yield from _iter_entity_refs(x)
