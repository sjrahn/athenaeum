---
spec_id: ATH
part: III
title: "Athenaeum Specification — Part III: The Ledger"
version: 47.3
status: current
license: "CC BY-SA 4.0"
date_created: 2026-07-02
date_modified: 2026-10-28
---

# Athenaeum Specification — Part III: The Ledger

## 1. Overview

### 1.1 What this is

The **ledger** is the Athenaeum system's knowledge layer ([Part I](athenaeum.md)): the single fact substrate atop the corpus (faithful bytes, [Part II](corpus.md)) — with it, it forms the system's **end product**, consumed from outside by compilations and expert agents under the consumption contract (§12). It holds **concepts** — materialized real-world things (§4) carrying typed claims in which **every claim carries evidence**: `corpus://` URIs into captured bytes (span-precise where verified) and `ref://` URIs into mirrored reference datasets (§6.5) — and **interpretations**, the pre-assertion workspace beside them.

The name is meant literally: a ledger is claims with evidence and an audit trail. Entries are *posted* (claims — asserted, each with computable trust) or held in *suspense* (interpretations — not yet assertable). The boundary between the two is physical (§1.3), which is what lets every consumer of the fact graph trust that everything in it is asserted knowledge.

Amendment history lives in [`CHANGELOG.md`](CHANGELOG.md); the closed ATH-LEDGER line (1.0–1.9) is indexed there too. This text carries current law only.

### 1.2 One ledger

The ledger is not shared — it is the system's intermediate representation, read only by its owner's tooling and by consumers under §12 — so it is **one directory of the instance repository** (`ledger/`, beside `corpus/` — Part I §2.2), interpreting the instance's one corpus. Nowhere in the system is privacy a partition — not a repo, not a directory.

```
corpus ──interprets──▶  ledger  ──consumed──▶  compilations, agents  (publication is theirs, gated by §12)
```

- **Sensitivity is derived, not partitioned.** A claim citing private evidence is **private-backed** (§6.4). One thing is one file, whatever mix of sensitivities its claims carry.
- **The wall moves to publication.** Privacy is enforced where it is load-bearing: the consumption contract (§12) obliges any consumer publishing beyond the owner to filter on derived sensitivity, fail closed. Nothing inside the ledger needs a wall — everything inside it is the owner's.
- One knowledge substrate, many consumers: compilations target the ledger; expert agents read it directly. Knowledge is authored once, here — never re-authored per presentation.

### 1.3 The assertion boundary

**Claims are asserted; interpretations are not.** The claim `status` ladder (§5.3) is a state machine over *asserted* knowledge — a claim is born at the lowest rung its evidence supports and is promoted **in place** as evidence accrues. Uncertainty about an asserted claim is ladder position, not a separate file.

An interpretation exists when the epistemic content **isn't claim-shaped** (§7): an identity guess resolving to a graph merge, a working assessment with no settled predicate, negative/corrective knowledge whose job is to tombstone errors, or an ingestion need. Interpretations sit physically beside the facts so that no consumer of `facts/` ever has to filter speculation out of knowledge.

### 1.4 Terminology

| Term | Definition |
|---|---|
| **Concept** | A materialized real-world thing — the durable noun of the knowledge layer; records are its evidence and artifacts, never its identity (§4). |
| **Fact file** | JSON under `facts/{type}/{slug}.json` — a concept or an edge, holding claims. |
| **Concept schema** | A declared, validating shape for a concept type — `schemas/{type}.yaml` (§4.4). |
| **Artifact roster** | A concept's typed `corpus://` links: the records that are artifacts *of* the thing (§4.2). |
| **Lineage map** | `facts/LINEAGE.json` — the committed map every merged or renamed id retires into: `"old-id"` → `{"to": "survivor-id", "reason": …}` (§4.1), and, *(v49)* at claim grain, every claim that left a living file: `"file-id:short"` → `{"to": "fact-id[:short]", "reason": "split" \| "rekeyed" \| "ranged" \| "replaced"}` — *(v47.1)* `ranged` for a version-split claim folded into a ranged claim, with an `elements` remap (§5.6); *(v47.2)* `replaced` for a claim that other claims on the same fact now stand in for, its `to` a list where they are several *(v47.3)*; its keys stay occupied forever. |
| **Revision** | A distinct text state of a work — a patch, a draft, a certified text, a consolidation, a silent web edit, a dataset dump — witnessed by one or more rostered records and ordered by `against`, its predecessor; it carries no intent or status. Its name is its **tag** (§4.2). |
| **Ranged claim** | A claim under a `ranged: true` field (§4.4): one claim across every revision of its work, whose elements **hold** per revision — derived from evidence, never written. It is **folded** once it carries `revisions`, **unfolded** until then (§5.6). |
| **Reconciliation** | A ranged claim's record of having read one revision — a `revisions` entry, `transcribed` or `diffed` (§5.6). |
| **Closure** | A ranged claim's evidence-bearing record that an element stops holding at a revision (§5.6). |
| **Projection** | A ranged claim read at one revision: the elements holding there, with that revision's evidence, closures, status, and visibility — the only way a ranged claim is read as one text's content (§5.6, §12). |
| **Claim** | One atomic, typed, **asserted** statement with evidence (§5). |
| **Evidence** | A `corpus://` or `ref://` citation grounding a claim, graded by `kind` (§6). |
| **Reference dataset** | A locally-mirrored external database (Wikipedia, MusicBrainz, …), citable as evidence by native id via `ref://` — resolved at its `latest` snapshot tag, or pinned `@{tag}`; each snapshot's mirror is a corpus artifact (§6.5). |
| **Sensitivity** | The derived visibility of evidence, claims, and files — computed per grant set from record tenancy, never partitioned (§6.4). |
| **Interpretation** | A structured **pre-assertion** item: hypothesis, assessment, correction, or need (§7). |
| **Authentication bar** | The evidence threshold for `confirmed` (§5.4). |
| **Harvest rule** | A deterministic derivation minting auto-provenance concepts, roster entries, and claims from corpus record facts, keyed by origin-native identity (§10). |
| **Invariant** | A declared constraint over the fact graph, validated deterministically (§11). |
| **`ledger://` URI** | The external reference form for ledger content: `ledger://{id}`, `ledger://{id}:{short}`, an element `…#{N}`, and a ranged claim's projection `…@{expression}[/{tag}]` or `…@{tag}` (§12). |
| **Domain concept** | A concept carrying an `ontology:` block — the anchor of a domain: concept-scoped vocabulary and membership, with declared commitment (§15.4). |
| **Domain (`domain:`)** | A fact's membership in a domain concept's scope — vocabulary resolution through the domain's import closure, commitment carried from the domain (§15.4). |
| **Shared tier** | The instance-general vocabulary — every type, predicate, and schema not scoped to a domain; extension chains tie it to the spine (§15.1, §15.3). |
| **Spine** | The ontology reference datasets the instance registers as its extension-chain roots — mirror bytes as corpus artifacts, `spine: true` in the config, tooling-shipped adapters; every extension chain terminates in it (§15.2). |
| **Extension chain (`extends:`)** | A type's declared single-parent is-a chain into the spine — ISO 21838-1 D.2 conformance as data (§15.3). |
| **Presence claim** | A claim asserting the shape of its predicate's extension — `presence: "none"` (verifiably no value) or `"some"` (value exists, identity unknown) — in place of a value (§5.5). |

## 2. The corpus join

Evidence cites records **bare** — `corpus://{hash}` — and resolves by blake3 in the instance's corpus (§6.2): a hash either resolves or it doesn't. There is no per-corpus URI form and no ledger-side registry of what it interprets: the instance's layout (Part I §2.2) is the join — the ledger at `ledger/` interprets the corpus at `corpus/`, and the evidence's sensitivity is a **derived property** of the resolved record (§6.4), never URI syntax.

*(The pre-v26 `ledger.yaml` — a ledger-side list of registered corpora — is retired with the multi-corpus topology; the instance config (`athenaeum.yaml`, Part I §2.3) carries what remains: the tenancy floor and the reference-dataset registry.)*

## 3. Layout

```
ledger/
├── CLAUDE.md                  # the ledger's operating guide
├── facts/
│   ├── SCHEMA.md              # the fact model + authoring conventions
│   ├── VOCAB.md               # GENERATED — vocabulary registry (§8)
│   └── {type}/{slug}.json
├── schemas/
│   ├── {type}.yaml            # concept schemas — declared, validating type shapes (§4.4)
│   ├── {domain-id}/{type}.yaml # domain type senses — per-domain operational schemas (§15.4)
│   └── values/
│       └── {kind}.yaml        # value kinds — declared typed-value shapes (§4.5)
├── interpretations/
│   ├── SCHEMA.md
│   └── {slug}.json
├── harvest/
│   └── {slug}.yaml            # mechanical minting rules over the corpus (§10)
├── invariants/
│   └── {slug}.yaml            # declared constraints over the fact graph (§11)
├── demands/
│   └── {slug}.yaml            # completeness rules — what asserted content owes (§14)
├── open-questions.md          # work-list: generated block + curated items (§7.4)
├── coverage.md                # GENERATED corpus→ledger coverage ledger (§9)
└── docs/                      # process docs — never world knowledge
```

There is no `notes/` in the ledger: prose lives with consumers (§12). World knowledge lives only in `facts/` + `interpretations/`; the boundary is strict.

## 4. Facts

Fact files are **concepts** — durable real-world nouns (§4.2) — and **edges**, claim clusters spanning them (§4.3). Entry into the knowledge layer is **materialization**: a fact file exists because a real thing was recognized — a song, a vehicle, a procedure — never because a record arrived. **Records are evidence, never subjects.** No fact file may exist to describe, mirror, or shadow a corpus record, and no id may derive from record identity (§4.1): the corpus asserts nothing about the world; the ledger stores nothing about bytes. Where many records attest the same thing they converge on **one** concept — as evidence on its claims and entries on its artifact roster — deduplication by construction.

### 4.1 Identity

Fact and interpretation ids are **readable slugs** (`[a-z0-9]+(--?[a-z0-9]+)*`): human-meaningful, wikilink-friendly, stable. A double hyphen conventionally separates the two sides of a pair edge id (`steven-rahn--greg-rahn`). The id is the filename stem; a fact's `type` is its parent directory name; both equalities are validated. Ids MUST be unique across the ledger's facts *and* interpretations together.

**Identity is real-world identity.** A concept id names the thing, not any record of it. When identity is established mechanically it comes from **origin-native keys** — a source's own stable identifiers exposed in origin facts (§10) — so re-captures and mirrors of the same thing converge on the same concept rather than minting shadows.

**Ids carry lineage.** Once minted, an id never silently **changes meaning** — external consumers hold `ledger://` URIs (§12) the ledger does not control, and frozen corpus bytes name ids in prose forever. When concepts merge (an identity hypothesis resolving, §7.1) or a slug is renamed, the losing id retires into the **lineage map** — `facts/LINEAGE.json`, a flat committed object mapping `"old-id"` → `{"to": "survivor-id", "reason": "merged" | "renamed"}`; the `reason` vocabulary is closed, grown by amendment, and split by the row's grain (a file-grain row is `merged`/`renamed`, a claim-grain row below is `split`/`rekeyed`/`ranged` *(v47.1)*/`replaced` *(v47.2)*) — and the losing **file is deleted**: its claims move to the survivor, the type directories list only living concepts, and the merge's full story (date, moved claims, the diff itself) lives in the repository history. The map's semantics:

- **Retired slugs stay occupied.** Id uniqueness (§13.1) runs across facts, interpretations, *and the lineage map's keys* — a retired id can never be re-minted by accident, so an old reference can dangle loudly but never resolve silently to a different thing. Deliberate resurrection requires removing the row, a visible diff.
- **References resolve through the map, one hop only**: wikilinks, claim `object`s, `{"entity": …}` refs, `domain:` memberships (§15.4), and `ledger://` chase a key to its row's `to`. Merging into an id that is itself a key **retargets the older row** to the final survivor, so chains never form.
- **Claim ids carry lineage through the file id.** A claim's id is `{file-id}:{short}` (§5.1); when claims move to a merge's survivor each is **re-keyed to the survivor's prefix with its `short` preserved** — an external `ledger://{id}:{short}` then resolves through the map unchanged: the row maps the id half, the preserved short maps the rest. A short colliding with an existing claim on the survivor is **renamed**, and the merge emits a **migration worklist** naming every renamed claim and its dependents (the §11 amended-invariant shape) — a rename is loud, never silent. Outside merge-collision and the ranged fold below, tooling MUST NOT rewrite a short; internal references that name claims by id (`challenges`, `based_on`) are rewritten in the same pass that re-keys them, and a correction's `challenges` pin is re-stamped when the only delta is the re-key itself (§7.3 — the content the dispute examined is unchanged).
- **Claims that leave a living file** *(v49)*. A claim may move while its file lives on: it becomes, or joins, another fact (a statement's transaction line becoming its own `transaction` concept) — `split` — or it moves to a sibling concept (a series of claims re-homed onto the concept that should have held them) — `rekeyed`. The moved claim's **full id** retires into the same map as its own key: `"file-id:short"` → `{"to": "fact-id:short" | "fact-id", "reason": "split" | "rekeyed"}` — `to` names the claim it now is, or, for a claim that *became* a fact, that fact. A claim-grain key resolves **before** its file's row, still one hop only, and stays **occupied forever**: it may never name a living claim, and no claim may be minted or re-keyed onto it (a merge's collision rename skips it). Its `to` must live — a move or merge that retires the target retargets the row, so chains never form. The move is one pass, like a merge: the claim leaves, its evidence's sources come with it, internal references naming it are rewritten (a `based_on` or `challenges` naming a claim that became a *fact* is re-pointed by hand first — those fields take claim ids), and the row is added (`ath ledger move-claim`). External holders of the old id — `ledger://` URIs, frozen corpus prose — resolve through the row.
- **Claims folded into a ranged claim** *(v47.1)*. A third claim-grain reason, **`ranged`**: when a field is declared `ranged` (§4.4), each version-split claim under it — one version's content, under a short or qualifier naming the version — **folds** into the one ranged claim (§5.6). Its full id retires as a claim-grain row like any other (`to` the living ranged claim; resolving before the file row, one hop; occupied forever; retargeted, never chained), carrying keys only a `ranged` row carries: **`elements`** — the remap `{"old-index": new-index}` from the retired claim's positions to the survivor's (JSON object keys are strings; absent = identity) — an optional **`projection`** — the `{expression}[/{tag}]` or `{tag}` the retired claim stood for (§12) — and an optional, informational **`qualifier`** — the retired claim's version qualifier exactly as written (`"2.1"`, `"2.2.0"`), so the (fact, old qualifier) → projection mapping derives from the rows without parsing shorts; it never takes part in resolution. A `ledger://` reference through a `ranged` row lands on `to` with the row's `projection` applied when the reference carries no `@` of its own, and `#N` remapped; a `#N` the remap does not carry is unresolvable. A fold on a fact that survived a merge also writes the row under each retired file id's spelling of the claim (`old-file-id:short`), so every old spelling resolves in one hop. The fold is one pass, like a move: evidence moves onto the survivor's elements, internal references naming the retired claim are rewritten (a `challenges` pin re-stamped as an element pin, §7.3, where the only delta is the fold itself), and the rows are added.
- **Claims another claim replaces** *(v47.2)*. A fourth claim-grain reason, **`replaced`**: a claim retires because living claims on the same fact now state what it stated, written in their own right from the same text. The other reasons say where a claim **went**; this one says what stands **in its place**. Predicate, value, and element boundaries may all differ, so the row is a forwarding address and never an identity: `"file-id:short"` → `{"to": "fact-id:short", "reason": "replaced"}`, with no other key. Any number of claims may retire into one, and one may retire into several, below.
  - **When.** A claim retires as `replaced` only if all of these hold:
    - `to` is a living claim on the same fact, never a bare fact, and its evidence witnesses the text state the retired claim stated: the same `expression` and `revision` on the roster (§4.2). A cited record the roster gives no `expression` or `revision` matches only itself. Each statement needs one citation to that text state; a further citation to another one does not keep the claim living, but what it recorded (that a later edition repeats the clause, say) is reviewed like a note, below. A folded ranged claim (§5.6) is matched at every revision it lists.
    - Every statement the retired claim made of that text is held by `to` or by another living claim on the fact. A claim that is only partly held stays, until the rest is held too. A replacement that is a stated selection of the text replaces only what it selects.
    - The claim is neither `disputed` nor `conflicting`, and no `standing` correction challenges it. The dispute is settled first: its pin (§7.3) covers content the replacement does not carry, so it cannot be re-stamped onto it.
  - **Several replacements** *(v47.3)*. A claim may have drawn on more than one text: a rule set and the clarifications issued to it, a standard and its errata. Where separate claims hold its statements, `to` is a **list** of two or more distinct claims: `"file-id:short"` → `{"to": ["fact-id:short", …], "reason": "replaced"}`. Every condition above holds for the list together: each statement's text state (for a ranged claim, each revision) is witnessed by at least one of them. Each claim named holds a statement of the retired claim that no other claim named holds. The list has no order of rank: no member is the principal one. A single replacement is always written as a string, never as a list of one. Only a `replaced` row may carry a list: the other reasons say where one claim went, and it went to one place.
  - **What the text does not say is kept first.** A claim also carries what its author recorded: a `note` observing something about the source, an inference in `reasoning`. The replacement does not hold these by restating the text. Each is reviewed before the claim retires, and is either kept in the ledger or dropped on purpose. A `note` that only says where a quote sits needs no review: the replacement's evidence carries its own anchors. An observation about the source goes to the `note` of the matching evidence entry of the claim that replaces it; an inference goes to an interpretation, never to a `note` (§5.1). A copy in a consumer's own files does not count: knowledge lives in the ledger (§12).
  - **Status is not inherited.** The replacement keeps the status its own evidence earns (§5.4), even where the retired claim stood higher.
  - **References.** A `ledger://` reference to the retired claim lands on `to` as a whole claim, and the resolver reports that the claim was replaced. Where `to` is a list, it lands on all of them: the resolver names every one and chooses none *(v47.3)*. **A `#N` on it is unresolvable**: positions in the retired claim say nothing about positions in `to`. (An absent `elements` map means identity on a `ranged` row; a `replaced` row has no map, and nothing carries.) A reader who needs the retired wording reads the ledger at a commit that held it.
  - **Internal references.** An `open` or `standing` interpretation whose `based_on` names the claim is re-pointed by hand first, because its argument was made from the old reading and someone must confirm that it still follows. The pass refuses while one remains. A closed interpretation (`promoted`, `refuted`, `retired`) keeps the retired id in `based_on` and `challenges`: it records what was argued from at the time, and the row satisfies the reference. This is the one case where an internal reference may name a retired claim. A reference inside a claim value that carries `#N` is re-pointed by hand, like a standing `based_on`.
  - **Older rows.** A row whose `to` is the retired claim is retargeted to the replacement, and its reason becomes `replaced` whatever it was, dropping `elements`, `projection`, and `qualifier`. Kept as `ranged` without its map, it would read as identity and send an old `#N` to an unrelated element. A `replaced` row stays `replaced` when its own `to` later moves, folds, or is replaced. In a list, the member that went is exchanged for what it became, each claim is named once, and a list that comes down to one claim is written as a string again.
  - **The pass.** Like a fold, a replacement on a fact that survived a merge also writes the row under each retired file id's spelling of the claim. The claim leaves, sources that nothing else on the fact references leave with it, and the rows are added, all in one pass (`ath ledger replace-claim`).

Outright deletion — id and lineage row both — is reserved for content that should never have existed. An outright deletion keeps no row and carries no reason field — the repository history is its record (the no-dead-lineage rule: reasons ride rows only where rows exist). A claim that was sound and has been overtaken by a better one is not deleted outright; it retires as `replaced` *(v47.2)*.

### 4.2 Concept files — `facts/{type}/{slug}.json`

A materialized real-world thing and the claims intrinsic to it:

```jsonc
{
  "id": "gorguts",                 // slug; == filename stem; wikilink target
  "type": "artist",                // == directory name; schema-typed where one is declared (§4.4)
  "name": "Gorguts",
  "aliases": [],                   // optional
  "meta": "…",                     // optional authoring commentary — never a claim, needs no evidence
  "sensitivity": "private",        // optional asserted override, upward only (§6.4)
  "domain": "bsg-reimagined",      // optional — domain membership (§15.4)
  "period": "2026-07-08/2026-07-09",  // optional — the fact's own timebox (§5.2); mirrors an evidenced claim
  "artifacts": [                   // the roster — records that are artifacts OF this thing (optional)
    { "uri": "corpus://826482aa…", "role": "documents", "note": "Metal Archives band page" },
    { "uri": "corpus://3fc0d1b2…", "role": "interview" },
    { "uri": "corpus://91ee40c7…", "role": "manifests",     // a representation of the thing itself —
      "modality": "video", "expression": "full-recording" },//   which representation, the entry says
    { "uri": "corpus://5a02c9d4…", "role": "manifests",
      "modality": "audio", "expression": "broadcast-edit",
      "derived_from": "corpus://91ee40c7…", "derivation": "excerpt" }
  ],
  "claims": [ /* Claim objects, §5 */ ]
}
```

**The artifact roster** is the concept→record arrow that replaced corpus-side record classification: the corpus never declares "this record is an instance of class X"; the concept declares "these records are artifacts of me" — many records, one node, nothing dangling. A `role` is registered vocabulary (§8) naming a real relationship to the thing (`documents`, `performance-of`, `tablature-of`, `interview`); a role that cannot be phrased *of/about the concept* is a bucket, not a relationship, and does not belong. Roster entries carry harvest (`auto`) or asserted provenance under the §10 semantics; rostered URIs must resolve (§13).

**The roster is the manifestation tier.** Every record manifests *something* — a captured page manifests the page, an epub manifests the book, a recording manifests the episode — and the roster is where that reading lives: the concept is the **work**, and each rostered record is one **representation** of it. The relation is universal in principle and **materialized on demand** — a record with no roster entry stands as its own proxy (the deferral principle), and nothing gates on the link existing; what makes it exist is representation demand (§9). Optional entry fields say *which* representation an entry is, so that two captures of the same thing are never mistaken for two things — nor mistaken for one capture:

- **`modality`** — registered vocabulary (§8) naming the carrier (`audio`, `video`, `text`, `image`, `print-scan`, …). The signal that answers "the full recording is cited everywhere — does an audio edition even exist?" without opening a record.
- **`expression`** — a slug naming the **version** of the work an entry's record carries, as the work's issuer names it: a cut, an edition, a translation, a broadcast edit, a ruleset's version (`v2-1`) — the unit adopters adopt and consumers pin. Two entries differing in it are different versions of one work. It is optional *(v47.1)*: an unversioned work — a news article, a live web page — omits it. It starts as a plain descriptor; claims that target the version itself (an edition's publication date; a cut's runtime; a version's status) are never claims about the work's content, and must live where the version is addressable: on a concept the expression is **promoted** to, or *(v47.1)* in the work's **expression ledger** — an array claim under the type's `expression_ledger` field (§4.4), one element per version, each naming a rostered `expression` slug; the expression ledger satisfies the promotion requirement without minting a concept per version. Either way a reference to a version names its slug (or its concept's id), never the claim describing it. An expression-ledger element's account of what changed between texts MUST cite printed release notes or changelog text; a change summary derived by comparing the ledger's own content across revisions is a view (§5.6), never authored knowledge.
- **`revision`** + **`against`** *(v47.1)* — the **text state** an entry's record witnesses. A **revision** is a distinct text state of the work — a patch, a draft, a certified text, a consolidation, a silent web or news edit, a dataset dump — witnessed by one or more records. It carries no intent and no status: whether a text was a draft, certified, released, or is current is asserted in the expression ledger, never in its name. Its name is its **tag**, taken from the document's own printed identity where it prints one — a patch number (`2-1-2`), a draft (`d<date>`: `d2026-10-27`), a consolidation date (`c2026-06-21`), a printed update stamp kept **as printed** (`t2026-10-28T15:20` — with its zone only if it prints one; a zone-less stamp is never given `Z`) — else the observation time `t<ISO-8601 UTC>` (`t2026-10-28T15:20Z` — only the capture clock's own time carries `Z`). Tags are unique within the work and collide with none of its expression slugs; two different texts under one printed stamp (a stamp its publisher failed to bump) are two revisions, the later tagged by its observation time. An omitted `revision` denotes its expression's **sole** text state, named by the expression slug; a revision is otherwise named by its tag. Within one expression either every entry omits `revision` or every entry carries one. `against` names the revision's predecessor, ordering the work's texts: entries witnessing one revision agree on it, the order is acyclic, and it is owed (frontier, never an error) wherever a work holds more than one revision. Entries sharing `expression` and `revision` are interchangeable *content* in different carriers or encodings. A record witnesses at most one revision of a work — its entries on one fact agree on both fields. The roster reads the record's own printed identity ("Version 2.1", "patch 2.1.2", an update stamp), else the capture clock, and never depends on any claim: it is the stratum ranged claims scope by (§5.6).
- **`derived_from`** + **`derivation`** — the entry's record was mechanically produced from a sibling entry's record (`derivation` from registered vocabulary: `encode`, `remux`, `excerpt`, …); the referenced URI MUST itself be rostered on the concept. This is where encode-vs-remux lives — item-grain sameness stated at the roster, never as a concept, because a copy tier 1:1 with records is precisely the record shadow §4 prohibits.

All of them validate like everything else (§13.1): vocabulary registered, `derived_from` rostered, `against` naming a revision rostered on the same work, and none of them required — a bare `{uri, role}` entry remains complete. Candidate `derived_from`/same-expression pairs are a natural product of the corpus's derived-hash machinery (corpus §7.9, §12.9.1) surfacing as **hypotheses** in the interpretation workspace (§7) — proposed mechanically, asserted by judgment, never auto-merged.

**The timebox.** A concept MAY carry a top-level `period` — the fact's own timebox (§5.2): the calendar span of a bounded occurrence, the duration of an episode. It is a structural *summary* — what the schema's `period` expectation (§4.4), temporal invariants (§11), and timeline tooling read cheaply — while the *evidence* for that span rides a normal claim (for an `event`, the `occurs` claim). The two are bound by convention: the top-level value **mirrors** the evidenced timebox claim's `period`, so the summary never states a span the graph cannot back. Edges carry `period` the same way (§4.3); it stays optional on both, and its format is the §5.2 grammar.

A bare `{id, type, name}` **stub is valid** — every fact file is independently valid; there is no "incomplete" state. A stub is a signal: it marks the capture frontier and surfaces in the generated work-list. Any concept referenced as a claim `object` or an interpretation's `about` MUST have at least a stub — no dangling references. (A hypothesis's *draft* claim may instead name the fact its `proposes_new` would mint, §7.2 — the one reference to a thing the ledger does not yet hold, carried where doubt belongs rather than minted ahead of it.)

**Domains.** A fact MAY carry **`domain:`** — membership in a domain concept's scope — and a concept MAY itself carry an **`ontology:`** block, anchoring a domain. Both are §15.4's; nothing about them changes what a concept *is* here: a domain concept is an ordinary concept first, and membership is a resolution scope, never a partition.

### 4.3 Edge files — `facts/{edge-type}/{slug}.json`

A claim cluster not owned by a single concept — an event, an episode, a comparison, a dated series:

```jsonc
{
  "id": "…", "type": "…",
  "subject": "concept-id",         // the primary concept, for edge types that have one
  "participants": ["a", "b"],      // and/or the concepts the edge spans
  "title": "…",
  "period": "2026-09",
  "meta": "…",
  "claims": [ /* Claim objects */ ]
}
```

A file is an edge when it carries `subject` and/or `participants`; otherwise it is a concept. Long time-series and episodic clusters belong in edges.

### 4.4 Schemas — `schemas/{type}.yaml`

A schema is the declared shape of a fact type — a concept type or an edge type:

```yaml
type: song
description: A recorded or performed musical work.
extends: "bfo:generically dependent continuant"  # the extension chain into the spine (§15.3)
normalization_intent: |          # optional — prose that rides normalize demand (§6.3)
  Transcriptions of performances want per-track structural marks; lyrics are
  content, liner commentary is a separate span.
fields:                          # the type's registered predicates
  appears_on: { target: album, expected: true }  # relational + owed: frontier when missing
  composed_by: { target: artist }  # relational — the claim object must be an `artist`
  length: {}                     # attribute — value shape per SCHEMA.md conventions
  released: { value: instant }   # typed attribute — value validated under a declared kind (§4.5)
roster_roles: [tablature-of, performance-of, interview]
```

An edge type's schema may additionally declare its span, and a field may carry an enumerated value vocabulary — the pattern that keeps a tie's *kind* as data instead of a predicate taxonomy:

```yaml
type: relationship
description: A person↔person tie. The tie's kind is data, never new schema fields.
participants: [person, person]   # positional — participant i must resolve to type i
fields:
  kind:
    values: [friend, sibling, father-of, care-provider-of]  # enumerated value vocabulary
    target: person
    participant: true            # the object, when present, must be a participant
  interaction: {}
```

A field whose value is a **structured array** — a roster of objects, one checkable element each (§5.1) — may declare **`elements:`**, a mapping of element-key to a declaration reusing the per-field grammar above (`values` for an enumerated vocabulary, `target` for a typed fact reference, `value` for a declared kind — §4.5). It validates the objects *inside* the array the way `values`/`target` validate a scalar field:

```yaml
type: event
fields:
  attendance:                      # a structured array — one person per element
    elements:
      entity: { target: person }             # each element's `entity` is a person
      role:   { values: [worked, attended, performed] }
  lineup:
    elements:
      entity: { target: organization }        # each element's `entity` is an act (an org)
```

Undeclared element keys are admissible — they register nothing and validate nothing, exactly as unmarked fields do; an element carrying `{"handle": …}` or `{"name": …}` in place of `entity` is fine.

*(v47.1)* A field whose content is what a **text prints** — a ruleset's rules, a methodology's equations — rather than what holds of the thing may declare **`ranged: true`**: its claims are **ranged** (§5.6), one claim across every revision of the work (§4.2). Its element declarations MAY mark **`verbatim: true`** — keys transcribed byte-for-byte from the print, whose unchanged printing is the mechanical half of element identity across revisions — and **`locator: true`** — a revision-local printed label (an equation or clause number), never identity, carried per revision on evidence (§6.1). The type's version history is declared **`expression_ledger: true`** — at most one field per type, whose elements each carry `expression` naming a version rostered on the fact (§4.2) and MAY carry `change_summary` (the account of what changed, evidence-bound per §4.2):

```yaml
type: ruleset
fields:
  program-rule:
    ranged: true
  quantification-equation:
    ranged: true
    elements:
      symbol:     { verbatim: true }
      expression: { verbatim: true }        # the equation, as printed
      ref:        { locator: true }         # "Equation 3" — moves with renumbering
  versions:
    expression_ledger: true                 # never ranged
```

**Ranging is the content stratum only.** The expression ledger, and every field that identifies the work or orders its texts rather than stating what a text prints — its lineage: governing body, native kind, code, registry status — MUST NOT be ranged: their elements are facts *about* revisions, and ranging them would make a revision's properties hold "in a revision", the one loop the strata exist to prevent (§5.6). Declaring both `ranged` and `expression_ledger` on one field is an error. First declaring `ranged` on a field whose claims are split by version leaves those claims **unfolded** (§5.6): frontier on the fold worklist — the claims to fold into the ranged claim (§4.1, `ranged` rows) — never errors, never a silent break.

**Entity references resolve — always.** Independent of any `elements` declaration, every `{"entity": <id>}` object inside a claim value MUST resolve to an existing fact (through the lineage map, §4.1): the no-dangling-references rule (§4.2) extended to the roster shape structured-array claims carry (§5.1). Consumers' scope traversals follow these references (§12), so a dangling one would silently truncate a compilation — validation makes it an error at its source.

Any type's schema may declare **expectations** — conditional owed-ness, the declared half of gap-finding (§7.4):

```yaml
# on schemas/person.yaml — owed only for facts the `when` selects:
expectations:
  - id: close-family-coordinates   # optional stable name — required only to BLOCK its demands (§14)
    description: close family of steven-rahn — identity coordinates are chase-worthy
    when: { relationship: { kind: [sibling, father-of, mother-of], with: steven-rahn } }
    expect: [date_of_birth, phone, email]
# on schemas/employment.yaml — no `when`: owed on every fact of the type:
expectations:
  - description: every employment episode is timeboxed
    expect: [period]             # the reserved name `period` is the fact's own timebox
```

Semantics:

- **Validating, never generative.** A schema is data the checker reads (like invariants, §11), not code that produces anything. Only mis-shape is an error: a relational field whose object resolves outside its declared `target` (one type, or a list of admissible types — `{ target: [system, component] }` — for relations the graph legitimately makes to several), a field value outside its declared `values`, a typed field's value failing to parse under its declared kind (`value:` naming a §4.5 kind — an undeclared kind is itself an error), a declared **element** value outside its `values` or an element `entity` resolving outside its `target` type(s), an object on a `participant: true` field that is not one of the edge's participants, an edge whose participants diverge from the declared `participants` (count or positional type), an unregistered roster role.
- **Stubs stay valid.** A fact missing an owed field is *frontier*, not failure — `expected: true` marks a field owed unconditionally; an `expectations` entry marks its `expect` fields owed on the facts its `when` selects (no `when` — every fact of the type). An entry MAY declare **`id:`** — a stable slug in the demand-rule namespace (unique across `demands/` rules and all named expectations, §13.1): the name its demands are blocked under (§14). Unnamed entries evaluate identically; their positional display ids (`expectation:{type}[{i}]`) are display-only — reordering a schema's list renumbers them, so nothing durable may reference one. Either way conformance gaps sharpen the generated work-list (§7.4); they never invalidate a file. The `when` selector names an edge type: a fact is selected when it participates in an edge of that type — restricted, when given, to edges whose `kind` claim takes one of the listed `kind:` values and whose participants include `with:` (a fact is never selected by a `with:` naming itself). Unmarked fields are *admissible, not owed*: they register vocabulary and validate targets, and their absence means nothing (most organizations manufacture nothing). A type with no schema is equally legal: schemas are earned structure, not a gate.
- **Timeboxed fields.** A field may declare `timeboxed: true` — e.g. `residence: { target: place, timeboxed: true }` — meaning every claim under that predicate owes a `period`: an attested residence or employment episode without a timespan is half a fact, and `asof` alone records observation, never duration. Like owed fields, a missing timebox is *frontier* (a labeled chase on the work-list, §7.4), never an error — the gap says "find the start/end", which is exactly how new evidence that widens a period announces where it belongs.
- **Intent, not authorship.** A schema MAY declare **`normalization_intent:`** — prose stating what evidence against this type's facts wants from a formed surface. It is guidance the demand side *carries*, never a contract the corpus side obeys: when the citation discipline raises normalize demand on a record rostered to (or cited by) a fact of the type, the enqueue hint SHOULD compose this intent with what the graph already knows — the concept's participant identities as a codebook lexicon, its declared structure — under the queue's proposes/disposes seam (corpus §8.5): the ledger proposes what the bytes probably hold; the normalizer disposes against the bytes, never on the ledger's word. This is the back-channel that keeps shape knowledge from being re-derived per record: identity is established once (harvest, §10), and intent flows down with the demand instead of accreting as per-source overlay prose.
- **Extension and membership.** `extends:` names the type's single parent — a spine class (concept types), a spine relation (edge types), or another declared type (§15.3); missing is frontier, unresolvable or cyclic is an error. `requires_domain: true` marks a type whose facts MUST carry `domain:` (§15.4). A field MAY carry `extends:` naming a spine relation its predicate specializes (optional, §15.3) and MAY carry `invariants:` — field-attached constraints (§11). Domain type senses live at `schemas/{domain-id}/{type}.yaml`, the same grammar plus a `domain:` key matching the parent directory (§15.4).
- **Grown organically or imported** — declared when a real shape recurs, or adopted wholesale in a domain package (§10); either way a schema lands as a visible diff and its vocabulary registers (§8).

### 4.5 Value kinds — `schemas/values/{kind}.yaml`

A **value kind** is a declared typed-value shape: what a field's claim `value` must parse as when the field references it (`{ value: money }`, §4.4). Kinds are the ledger's answer to typed quantities — money that sums, instants that order, coordinates that are coordinates — **without a global type ontology**: a kind is **instance-declared data**, like schemas and invariants, composed from a small **closed primitive-constraint vocabulary** the distribution's checker interprets. The closed part sits where it is mechanical (parsing a decimal, recognizing an ISO-4217 code), never where it is ontological; kinds themselves grow organically per instance and register in `VOCAB.md` (§8) like every other vocabulary.

```yaml
kind: money
description: An amount of a currency.
shape:
  amount:   { constraint: decimal }        # a decimal string — never a JSON float
  currency: { constraint: iso-4217 }
required: [amount, currency]
```

```yaml
kind: body-weight                          # instance-minted — organic, like any vocabulary
description: A measured body weight.
shape:
  amount: { constraint: decimal }
  unit:   { constraint: enum, values: [kg, lb] }
required: [amount, unit]
```

- **The primitive-constraint vocabulary is closed** — grown by amendment, like the corpus's semantic types, never minted per instance: `string`, `number`, `integer`, `boolean`, `decimal` (a decimal string, preserving precision JSON numbers cannot), `enum` (+ `values:`), `pattern` (+ `pattern:`), `range` (+ `min:`/`max:`, on numbers), `iso-instant`, `iso-date`, `iana-zone`, `iso-4217`, `latitude`, `longitude`. This is the `period`-grammar class of closedness — mechanical world-structure the validator must be code for — not the predicate class.
- **A typed claim value is the kind's object shape** (or, on a structured array, one object per element): `required` fields present, every present field parsing under its constraint, undeclared fields inadmissible. Mis-shape is a §13.1 error, exactly as a `values` violation is; a **missing** typed field stays frontier under the ordinary owed-ness rules (§4.4, §14). The human gloss, where wanted, rides `qualifiers` — never mixed into the typed object.
- **No conversion, no operations.** Values are stored as attested; unit vocabularies are plain `enum` constraints the instance owns. Deterministic conversion or arithmetic, where ever wanted, is consumer- or tooling-side work over the validated shapes — never silent mutation of asserted values. A `coordinate` kind buys a validated shape; nearness and containment stay unspecified (Part I §9).
- **Kinds register and retire like vocabulary** (§8): reuse before minting, visible diffs, retired kinds error in use. A kind's shape change is contract change — validation emits the migration worklist of nonconforming claims (the §11 amended-invariant shape), and so does first declaring `value:` on a field with existing prose claims: typing an existing field is deliberate and measured, never a silent break.
- **Shipped kinds are imports, never law.** The distribution carries common kind declarations (`money`, `quantity`, `instant`, `duration`, `coordinate`) as templates an instance **adopts** — the declared-import seam (§10): adoption is a visible diff and is itself the evidence of need. Nothing forces an instance to hold a kind it doesn't use; nothing stops it refining its own.
- **Kinds are data, not code.** The checker interprets declarations; it never loads instance code. An algorithmic-validity seam (check digits and the like) is designed but deferred until a declared kind needs one (Part I §9).

## 5. Claims

### 5.1 The Claim object

```jsonc
{
  "id": "lateral-raise:targets",   // "{file-id}:{short}" — unique within the ledger
  "predicate": "targets",          // registered in VOCAB.md (§8)
  "value": "…",                    // literal (string/number/bool/array/object) — ATTRIBUTE claims
  "object": "lateral-deltoid",     // a concept id — RELATIONAL claims
  "qualifiers": { "attribution": "…" },
  "period": "2019/..",             // when the fact HOLDS (§5.2)
  "status": "provisional",         // the ladder (§5.3)
  "asof": "2026-06-22",            // when the fact was OBSERVED
  "reasoning": "…",                // the argument, for anything not stated verbatim by the source
  "evidence": [ /* evidence entries anchoring this fact's sources, §6 — ≥1 unless the file is a pure stub */ ]
}
```

Field semantics:

- **`value` + `object` together is legitimate**: on a relational claim, `object` is the machine edge and `value` a human gloss. One claim's worth of content per claim — if a `value` hides several independently-checkable assertions of different confidence, split it.
- **Structured values over prose blobs**: list-shaped knowledge (form cues, ingredients, steps, spec tables) takes array/object values, one checkable element each. Evidence binds to a single element via `element` where a source attests part of the array (§6.1) — the array stays one claim precisely because partial backing is expressible.
- **Typed values parse.** Under a field declaring `value:` (§4.4), the claim's `value` is the referenced kind's object shape (§4.5) — or, on a structured array, one such object per declared element. The gloss rides `qualifiers`, never the typed object.
- **`reasoning`** carries inference rationale — never smuggled into an evidence `note`.
- Wikilinks (`[[slug]]`) in string values are permitted and validated against fact ids.
- Never store a relation *and* its inverse; symmetric relations are stored once. Which side stores a directed relation is a ledger convention, documented per type (`facts/SCHEMA.md`).
- **Attribute the voice.** Advice, technique, opinion, analysis are claims about what someone asserts: `status: reported`, the speaker in `attribution`. Two voices stay two claims.
- **Presence claims** (§5.5): a claim may carry `presence: "none" | "some"` in place of the value/object family — a presence claim carries neither.
- **Ranged claims** *(v47.1, §5.6)* additionally carry **`revisions`** and MAY carry **`closures`** and **`corrections`**. A folded ranged claim carries no qualifier and no short naming a version, expression, or revision: which text states an element is derived from its evidence, never written. Qualifiers that are not the version (a tier, a program, a cited fact's `pin`) stay identity-bearing — a different value is a different claim — and content scope a text states (vintage, jurisdiction, project type) stays inside the value.

### 5.2 Time

- **`period`** — when the fact is/was true of the world: ISO date, month, or year; range `a/b`; open range `a/..`; `~` prefix for circa.
- **`asof`** — when the supporting observation was made (a record's origin `snapshot` date is the natural choice). On a ranged claim (§5.6) `asof` is per revision — the latest snapshot among the records that revision's evidence and reconciliation cite, derived, never stored — and the claim's `asof` is the maximum over its revisions *(v47.1)*.
- Time never rides in ad-hoc qualifiers. Time-varying measurements are datapoints: keep `asof`, put the axis in a qualifier, land long series in an edge.

### 5.3 The epistemic ladder — `status`

The state machine over asserted claims. Epistemic only — time lives in `period`/`asof`. A claim moves up **in place**; it is never re-filed.

| Status | Meaning |
|---|---|
| `confirmed` | Authenticated per the bar (§5.4). |
| `provisional` | A single non-authoritative source states it directly and plainly. The default birth state; seek corroboration. |
| `inferred` | Deduced from evidence, not stated verbatim — the argument lives in `reasoning`. |
| `reported` | A person asserts it (advice, opinion, testimony); name the voice in `attribution`. |
| `disputed` | A standing, specific reason to doubt it — a `correction` interpretation cites it (§7). Keep the evidence. |
| `conflicting` | Independent sources disagree; keep all evidence, explain per evidence `note`. |

Every rung is an assertion. Pre-assertion content (a suspicion, a guess) is an interpretation, not a low-status claim (§1.3). A ledger MAY retire statuses it has no use for (registered per §8); it MUST NOT mint new ones.

**A ranged claim holds a ladder position per revision** *(v47.1, §5.6)*: `revisions[].status`, each moving in place as that revision's evidence accrues. The claim-level `status` MUST equal the weakest of them, ranked `confirmed` > `provisional` > `inferred` > `reported` > `conflicting` > `disputed` — `confirmed` only when every revision confirms, and a dispute standing at any revision shows on the claim. A projection carries its own revision's status, never the claim-level one: adding a first-read revision never downgrades what a reader of an earlier one sees. A correction scoped to an element (§7.3) disputes the revisions that element holds in; an unscoped one disputes them all.

### 5.4 The authentication bar

A claim may be **`confirmed`** only when it has:

> at least one **authoritative** evidence artifact, **or** two or more **independent** sources — records of different provenance (different corpus hashes) and/or `ref://` citations, one reference dataset counting **once** however many of its entries are cited — and nothing else in the graph contradicting it.

The bar counts only evidence resolving on **verifiable surfaces**. An evidence entry citing a **deferred surface** — a record whose mime declares `citation_surface: segments` (corpus §7.1) and which persists no segments yet — is admissible on every lower rung but contributes nothing toward `confirmed`: not as the authoritative artifact, not toward record independence. (Environment gaps are different: evidence whose derivation op the verifying environment merely cannot run is verifiable *in principle* and still counts — deferral is a property of the surface, never of the machine.) When the record's declared surface lands, the same evidence starts counting; that promotion path is what deferral buys.

**Array-valued claims clear the bar per element.** Where a claim's `value` is an array, each element must individually meet the bar, counting the claim's whole-value evidence (entries with no `element`) plus the entries bound to that element (`element`, §6.1) — the authoritative artifact or the two independent sources may differ from element to element. A claim whose elements all clear confirms; one uncorroborated element holds the whole claim below `confirmed`, and validation names it. This is the same bar applied at the value's real grain — it neither weakens the whole-claim reading (a claim with no element-bound evidence is checked exactly as a scalar) nor licenses splitting arrays to dodge it.

**Ranged claims clear the bar per (element, revision)** *(v47.1)*. At a revision *r*, an element attested there counts its own evidence from *r* plus the claim's whole-value entries from *r* (an entry's revision is derived through its record's roster entry, §5.6) — on an array-valued ranged claim a whole-value entry counts toward the bar but **attests** no element, since holding, closure, and completeness are per element (on a scalar ranged claim the value is the one element and its entries attest it); a **carried** element inherits its result from `against`, because the `diffed` reconciliation that carries it cites *r*'s record. A revision's `status` may be `confirmed` only when every element holding in it clears.

Validation enforces the bar mechanically. Corroboration is multiple evidence entries on one claim; conflict is `conflicting` with all evidence kept; a graph contradiction is `disputed` plus the challenging `correction`.

### 5.5 Presence claims

A claim MAY assert, in place of a value, the **shape of its predicate's extension** on this fact:

```jsonc
{ "id": "elizabeth-i:child", "predicate": "child", "presence": "none",
  "status": "confirmed", "asof": "2026-08-25",
  "evidence": [ /* the sources attesting the absence */ ] }
```

- **`presence: "none"`** — the fact verifiably has no value under this predicate. Distinct from silence: absence of a claim means nothing (§4.4), while a presence claim is an evidence-bearing assertion of absence.
- **`presence: "some"`** — a value exists but its identity is unknown: known-existence, unidentified ("this person has a father; no source names him"). The claim that closes the existence question while the identity question stays open.
- **Shape.** `presence` stands in place of the value/object family: a presence claim carries neither `value` nor `object` (an ordinary claim carries either or both, §5.1). `element` bindings do not apply to presence claims; a field's declared value kind (§4.4) does not bind them — there is no value to parse.
- **Otherwise ordinary.** The full ladder applies; the bar (§5.4) applies unchanged — for `none`, the evidence attests the absence itself (a source stating it, an authoritative record whose scope covers it; sweep-backed negative evidence remains the named extension point in §6). Invariants count presence claims as matching claims. A presence claim **satisfies demands** under its predicate (§14): a confirmed "verifiably none" settles an owed field the way a value does — `blocked` remains for demands no source can settle either way.
- **Never mechanical.** Harvest MUST NOT mint presence claims (§10): absence is never derivable from the harvest fact base.
- **Contradiction is the ordinary machinery.** A later value claim under a predicate carrying a standing `presence: "none"` is a graph contradiction — `conflicting`/`disputed` with a correction (§7.3), never a silent replacement.

### 5.6 Ranged claims *(v47.1)*

Some content holds of a **text**, not of the thing: a methodology's equations are what a version of it prints, and the next patch may print them again, renumbered, or not at all. A field declared `ranged: true` (§4.4) holds such content as **one claim across every revision** of the work (§4.2). Which revisions state an element is **derived** — evidence entry → `source` → record → its roster entry's revision — never written on the entry, never a qualifier, never a short.

```jsonc
// roster: { "uri": "corpus://24d0857c…", "role": "authoritative-version", "expression": "v2-1", "revision": "2-1-0" },
//         { "uri": "corpus://2b6fd3c7…", …, "expression": "v2-1", "revision": "2-1-2", "against": "2-1-0" }, …
{
  "id": "isometric--standard:program-rule",
  "predicate": "program-rule",                // schema: program-rule { ranged: true }
  "status": "provisional",                    // the weakest revision (§5.3)
  "asof": "2026-10-28",                       // the latest revision's (§5.2)
  "reasoning": "…",                           // method only
  "revisions": [
    { "revision": "2-1-0", "mode": "transcribed", "source": "s1", "status": "confirmed" },
    { "revision": "2-1-2", "against": "2-1-0", "mode": "diffed", "source": "s2", "status": "confirmed",
      "note": "every element re-compared against the 2.1.2 print" },
    { "revision": "d2026-10-27", "against": "2-1-2", "mode": "transcribed", "source": "s3", "status": "provisional" },
    { "revision": "2-2-0", "against": "d2026-10-27", "mode": "transcribed", "source": "s5", "status": "provisional",
      "note": "certified text differs substantively from the draft" }
  ],
  "value": [ /* 0 … 120 … 155 … 158: append-only across revisions */ ],
  "evidence": [
    { "source": "s1", "element": 0, "kind": "authoritative", "anchor": "el=964", "quote": "… the number of Credits issued …" },
    { "source": "s3", "element": 0, "kind": "authoritative", "anchor": "el=[1116-1181]", "quote": "… the number of Certificates issued …" }
    // element 0: attested at 2-1-0, d2026-10-27 and 2-2-0 (its s5 entry elided), carried at 2-1-2
  ],
  "closures": [
    { "element": 120, "revision": "2-1-2", "source": "s2", "anchor": "el=4402",
      "quote": "Project Proponents undergoing Validation must disclose:",
      "note": "obligated party changed from Projects to Project Proponents", "replaced_by": [155] }
  ]
}
```

- **Strata.** Four layers, every dependency pointing down: the **roster** (§4.2 — record → work, `expression`, `revision`, `against`; read from the record's own printed identity, never from a claim); the **version history** (the expression ledger and the work's lineage — properties *of* versions and revisions: draft, certified, current, in force; never ranged, §4.4); **ranged content** (what each revision prints, scoped by the roster alone); and **read-time applicability** ("the rules in force for a project adopting `v2-1` on *d*" — a consumer's join of holding with version history, never asserted in the ledger). The scope is **attributive**: an element holding in *r* asserts that *r*'s text prints it — a fact about a document's content, evidenced by that document — never that it governs anything. A text that legislates its own applicability ("projects validate against the most recent certified version") is ranged content like any other; an applicability engine reads it, and holding never consults it.
- **Reconciliation.** Each `revisions` entry records one reading of one revision: `revision` (its tag, or the expression slug of a sole text state, §4.2), `mode`, `source` (a sources key whose record witnesses that revision — the record-level cite grounding the reconciliation), `status` (§5.3), optional `against` (a revision listed earlier in the table and, where the roster orders both, an ancestor of this one — the base the reading was reconciled against; required under `diffed`, and whenever the roster orders this revision after a revision the table already lists, so a later text can never skip the completeness rule by omitting its base), optional `note` (the per-revision narrative — `reasoning` carries method only). A revision appears at most once. A revision **not** in the table has **no defined element set** on the claim: unreconciled, which is not empty.
  - **`transcribed`** — the revision's text was read whole: its element set is declared **complete**. Every element holding at `against` MUST carry evidence from the revision or a closure at it — absence is asserted only inside a declared-complete revision, never inferred from silence (lost evidence would otherwise silently retract content). Completeness is a claim about the transcription, **within the claim's stated method**: the scope and exclusions its `reasoning` states are not absences. A printed element the transcription missed is an **omission**, repaired by attesting the element at that revision — appending that revision's evidence, neither a correction (the value is unchanged) nor a closure — after which the revision's projection includes it; until then the projection under-reports, and no check can see it.
  - **`diffed`** — the revision was compared against `against` and only its differences recorded: elements not closed carry forward.
- **Holding.** For a revision *r* in the table, element *E* **holds in *r*** iff it is **attested** — *E* has an evidence entry whose record witnesses *r* — or **carried** — *r* is `diffed`, *E* holds in *r*'s `against`, and *E* has no closure at *r* — or **pending-closure** — *r* is `transcribed`, *E* holds in *r*'s `against`, and *E*'s only closure at *r* is an inert migration closure (below). A scalar ranged claim holds the same way, its value as the one element; its closures carry no `element`, and a changed value is a new claim beside it, never an in-place edit.
- **Identity.** An element **continues** into a later revision — one element, more evidence — iff that revision's print still states its stored value: every **verbatim** key (§4.4) printed unchanged, which is mechanically checkable; every other value key still a faithful reading, which is the author's judgment backed by the quote the revision's evidence carries. A **defined-term rename** in the print (*Credits* → *Certificates*) keeps the element: the new print's quote is appended and the paraphrase is not re-keyed. **Locator** keys are never identity: renumbering under unchanged text keeps the element, its label at each revision riding that revision's evidence (§6.1). Otherwise *E* is **closed** at the revision and a new element appended. Identity is an authoring-time judgment recorded as evidence, never value equality computed after the fact — two transcriptions of one print paraphrase it differently, and one value stands under changed wording.
- **Corrections.** A changed print is never an in-place edit. An element is edited in place only as a **correction** — the ledger misread the text, the text did not change — and the edit MUST hold against every revision the element is attested in; one that does not is a close-and-append. Every correction MUST leave a trace: a claim-level `corrections` entry `{element, at, key, was, note}` (`at` the edit's date, `key` the value key edited, `was` its prior value), or a `correction` interpretation challenging the element (§7.3) — a consumer whose compared bytes stop matching sees why, never a silent change. Revision-local locators (section numbers, segment addresses) never ride an element's value; they belong in the evidence `note`.
- **Closures.** A closure is `{element, revision, source, anchor?, quote?, note, replaced_by?, basis?}`. Absence cannot be quoted: the closure cites *r*'s record — record-level, or anchored at the passage that replaced *E*, quoting the replacement where one exists — and its `note` says what changed. It names a revision in the table, closes an element that holds at that revision's `against` and is attested nowhere at it, and its `replaced_by` names in-range elements holding at the revision. A closure stands for its own revision: a later text printing *E* again attests it there.
- **Migration closures.** A closure carrying `basis: "migration"` — written mechanically when version-split claims fold into a ranged claim (§4.1) and an element found no match — stands only on a `transcribed` revision and is **inert** until adjudicated: the element holds there as **pending-closure** (Holding, above) and stays in the revision's projection, while the closure satisfies the completeness rule and stands on the work-list as frontier. Adjudication confirms it (dropping `basis`) or drops it. A migration closure is never a settled assertion of change — an unmatched pair may be paraphrase drift; adjudication that changes a revision's element set SHOULD be announced to consumers pinned to that revision as a re-pin event.
- **Order.** The `value` array is **append-only across revisions**: a closure never deletes, reorders, or renumbers an element, and a new element takes the next free index on the one claim, whatever revision it opens at — so `#N` names the same bytes in every revision it holds in (§12).
- **Folded and unfolded.** A claim under a `ranged` field is **folded** once it carries `revisions`; until then it is **unfolded** — a version-split claim awaiting its fold (§4.1, `ranged` rows), or any claim the field held before it was declared ranged. An unfolded claim is frontier on the fold worklist, never an error; it is read whole, has no projection, and references to it carry no `@` (§12). Every ranged-claim rule — this section, the qualifier ban (§5.1), the per-revision ladder, bar and `asof` (§5.2–§5.4), evidence scoping (§6.1), projection visibility (§6.4), per-projection invariants (§11), projection and the `@` rule (§12), and the ranged checks (§13.1) — applies to **folded** claims only.
- **Unversioned works.** A work with no versions, only captures — a news article, a live registry or web page — omits `expression` and is a single chain of tagged revisions. A capture whose text differs from the terminal revision is a new revision, tagged by its printed update stamp as printed, else its observation time, `against` the previous one; an identical recapture witnesses the same revision (§13.3). The terminal revision of the chain is current **by derivation** — no version history is asserted. A closure there records that the document stopped stating something — a correction or a silent edit. **A capture proves a text existed when captured, not when it changed**: a change is bounded only by the last capture of the old text and the first of the new, so "holds in *r*" means "observed in the revision captured at *t*", never an effective date. When a change took effect is a claim of its own, resting on its own evidence (a printed "updated" stamp, a changelog) — and the same bound holds for an unannounced in-place edit to a versioned work's live page. Ranging scopes **where** a statement is printed, never whether it is true: a ranged `reported` claim says which revisions of an article state X, its truth still graded by the ladder, and a printed retraction closes the element without un-saying it.
- **Derived views.** What a revision opens and closes is derivable from holding; a revision diff is a view, never re-authored as knowledge (§4.2). *(Non-normative: the tooling owes `ath ledger project` (a projection, §12), `ath ledger revision-diff` (the view), and `ath ledger carry` — re-anchoring a carried element's unchanged quote into the later revision's record by exact, unique match, upgrading carried to attested and handing ambiguity to the author.)*

## 6. Evidence

### 6.1 Sources and evidence entries

Citations are two-level: a fact-level **`sources` table** names each cited artifact once, and per-claim **evidence entries** anchor spans of it. One backing record cited by five claims is one sources entry and five span-precise entries — the artifact's hash and its verification binding (§13.2) live at the altitude they are true at: per *(fact, source)*, never per entry.

```jsonc
// fact-level, sibling of "claims":
"sources": {
  "s1": { "record": "826482aa…<full 64-hex blake3>",           // a corpus record,
          "verified": { "touch": "…", "at": "2026-07-11" } },   //   stamped by verify (§13.2)
  "s2": { "ref": "musicbrainz/artist/{mbid}" }                  // or a reference-dataset entry (§6.5)
},

// each claim evidence entry:
{
  "source": "s1",                       // the load-bearing field — a key in this fact's sources
  "anchor": "time_range=00:54-00:58",   // optional span parameters, no leading `?`; omitted = record-level cite
  "quote": "…",                         // optional verbatim span from the resolved content
  "note": "…",                          // optional human hint about the ARTIFACT (what/why)
  "kind": "direct",                     // authoritative | direct | incidental
  "element": 2                          // optional: binds this entry to value[2] of an array-valued claim
}
```

- **Source keys** match `^[a-z][a-z0-9-]{0,31}$`, are local to their fact, and carry no meaning — renames are free (challenge pins canonicalize on the derived citation, §7.3).
- A sources entry carries exactly one of **`record`** (a full 64-hex blake3) or **`ref`** (`{dataset}/{id}`, §6.5). Two entries in one fact naming the same target is a validation error — the table exists so each artifact appears once. Every entry must be referenced by at least one evidence entry or, on a folded ranged claim, by a reconciliation's or closure's `source` (§5.6: absence is cited by the record) (unreferenced = warning); every `evidence.source` must resolve in its own fact's table (unresolved = error).
- The **derived citation** is `corpus://{record}` — plus, when an `anchor` is present, `?` and the anchor verbatim (or the anchor alone when it begins with `#`, the fragment form) — or `ref://{ref}`. All §6.2 discipline applies to the derived form.
- **`element`** — a 0-based integer index into the claim's array `value`, binding the entry to that one element where the source attests part of the array. Only legal on a claim whose `value` is an array, and only in range — anything else is a check error (§13.1). One element per entry: a quote backing several elements becomes several entries, each quoting what backs its element. Omitted = the entry supports the whole value (every element). The binding feeds the §5.4 per-element bar and reads as documentation everywhere else; §13.2 verification of the entry is unchanged.
- **Evidence on a (folded) ranged claim** *(v47.1, §5.6)* MUST cite a record rostered on the claim's own fact at a revision listed in the claim's `revisions` — and on a work whose roster omits `expression`, every roster entry the claim cites MUST carry `revision` — so no evidence on a ranged claim is unscoped: a supporting record (a changelog tab, a references page) is rostered at the revision whose text it accompanies. `ref://` evidence is not admissible on a ranged claim. An element-bound entry MAY carry **`locators`** — `{"<key>": "<label>"}`, the element's `locator: true` keys (§4.4) as printed in that revision (`{"ref": "Equation 3"}`). On a ranged claim a locator lives only there, never in the element's value: a projection returns each element's label from its own revision's evidence — for a carried element, the nearest along the `against` chain.
- Rosters (`artifacts[].uri`) and interpretation `based_on` lists (§7.2) are references, not evidence: they keep the direct URI form. A draft claim inside `proposes` likewise cites inline (`uri:`) — it has no fact table to reference; `ledger promote` materializes its citations into the target fact's sources table.

**`kind` grades the artifact so trust is computed, not vibed:**

- `authoritative` — an artifact whose *function* is to certify the datum (a manual for its product's specs, a monograph or government database for a drug's properties, an official statement for its own content). Authority is **scoped**.
- `direct` — a first-party statement in informal media.
- `incidental` — a passing mention or background detail; the weakest grade.

### 6.2 Citation discipline

- The derived citation MUST resolve: **`corpus://{hash}`** with the full 64-hex blake3 — anchor parameters per the corpus functional-URI grammar (`spec/corpus.md` §6): **address-class ops** (`el=`, `page=`, `time_range=`, `frame=`, `page=N&bbox=`, `path=`, `msg=N&part=M`, `prop=`, `turn=`, …), optionally ending in **one reading-class op** (`page=N&text`, `part=M&text`, `members`), or a `#fragment` — never a view, instrument, or engine op (corpus §6.2 **op classes**, v43: a contact sheet, a `mark=` overlay, a `probe`, a page's `geometry`, a live `transcribe` are tools for the normalizer or the querier, not evidence; an anchor carrying one is a citation defect, §13.2) — or **`ref://{dataset}/{id}`** into a registered reference dataset (§6.5). (Rosters and `based_on` references, which carry direct URIs, obey the same grammar.)
- **Resolution is content-addressed, never scoped.** A hash resolves by blake3 in the corpus — it resolves or it doesn't; there is no scoping syntax. The resolved record's tenancy (and hence the evidence's sensitivity, §6.4) is a derived property, not URI syntax. A hash that does not resolve is a validation error.
- **Anchor only as precisely as verified.** A record-level cite is always safe; a wrong anchor is bad provenance — worse than none. Segment addresses printed by the corpus tooling (`corpus body` / `corpus toc`) are ground truth. Every anchor is expected to resolve mechanically — against the record's stored rendering or through a derivation op (`spec/corpus.md` §6.2) — and §13.2 verifies it there; an anchor that cannot be mechanically resolved is a citation defect, not a tolerated form. **An anchor is never prose** *(v47)*: it is functional-URI parameters every one of which names an op or address axis the corpus knows, or a `#fragment` — words describing the place ("the transactions table, page 2") belong in `note`, and an anchor made of them is a check error (§13.1), never a record-wide cite in disguise. (An anchor whose surface has no text projection — an image region, an untranscribed span — still resolves and bounds-checks; it simply carries no `quote`.)
- **Quotes are verbatim spans** of the resolved content at the cited anchor — they exist to be machine-checked (§13.2). Paraphrase belongs in `note` or `reasoning`, never in `quote`. A `|` in a quote separates table **cells**, and cells cite **one row** *(v47)*: a transaction is quoted from its own row (`Mar 04 | SAFEWAY #4907 | 52.18`); a claim resting on two rows cites each with its own entry, and what a row's cells cannot carry — which column a value sits in — belongs in `note`.

### 6.3 Source honesty

Only assert what a source shows. Model knowledge is a *lead* for searching or capturing, never evidence.

Citability keys to **verifiable surfaces**, never to record state: the record's **faithful rendering** — segment bodies under their form (form-span renderings) and a derivation op's mechanical output (engine-pinned, `spec/corpus.md` §6.4) — and **attested byte-facts** (artifact-block fields, the members roster, structural byte-marks, corpus §4.4.6) all verify (§13.2); citing into a formless record's derived body is legitimate evidence, machine-checked like any other, with the op version pinned on the binding (§13.2).

*(Residue clause, corpus CHANGELOG 3.5)* A record ingested before the corpus's faithfulness sweep may still carry retired descriptive fields — section-header/segment descriptions, section entries, the frontmatter `title`/`description` override; verification reads them **tolerantly** where they exist (an existing anchor into one still resolves) but they are never a surface **new** evidence may cite — a fresh claim cites the faithful rendering or the byte-facts, never a field the corpus grammar no longer writes.

One distinction, keyed per-mime: a record whose mime declares `citation_surface: segments` (corpus §7.1 — formats whose raw/derived whole-record text is presentation soup, e.g. captured HTML DOMs) is a **deferred surface until persisted segments exist**. Claim evidence against it is admissible — cite freely; the citation is itself the normalize demand (§13.2.4) — but it is excluded from the §5.4 bar, and its quotes are held unmatched until the formed surface lands: record-wide matching against presentation soup is never attempted, because a match there would be structurally misleading rather than merely weak. What the record already attests mechanically — byte-facts, origin fields, derivation-op output — remains a verifiable surface and verifies now. Interpretations reference deferred surfaces exactly as freely (§13.2) — that is how a discovery read from a raw capture surfaces before it can be asserted.

**Evidence strength never keys to form state**: status assignment (§8) weighs source authority and independence — a claim meeting the confirmed bar on formless-record evidence is confirmed, and a record governed by a **terminal contract** (corpus §7.8) is a complete source whose derived surfaces are permanent, including a manifest record's attested member roster (first-class direct evidence for containment and existence facts).

Prefer the **formed** surface where one exists or is declared: span-precise anchors (`turn=`) bind tighter and survive tooling upgrades better than derived-body offsets — so when citing more than incidentally into a formless record whose artifact has a natural markdown shape, **raise demand** with `corpus enqueue` (the queue is standing demand, `spec/corpus.md` §8.5); the ledger contributes by enqueuing, never by authoring records — and the enqueue SHOULD carry intent through the queue's `--hint` seam: the fact type's declared `normalization_intent` (§4.4) composed with what the graph knows (participant identities as a codebook lexicon, declared structure), proposed for the normalizer to dispose against the bytes. The demand signal keys to formless-**for-now** alone: enqueuing a terminal record raises nothing — no better surface is coming — and where a needed surface is a container *member*, the demand is a **`promote`** need (`corpus promote 'corpus://<container-id>?<member-address>'`; then form the promoted record) — never "normalize the container." Promoted members land **bodiless** until formed. When the source isn't captured, that is a `capture` need (§7); when the real world could settle it directly, an `observe` need.

### 6.4 Sensitivity — derived, not declared

Tenancy at the knowledge layer is computed, not partitioned (§1.2):

- **The tier set is instance-declared.** Tenancy names form an open set in the value-kinds mold (§4.5) — the mechanics here, the set the instance's. Two tiers are **reserved** with fixed semantics: **`public`** — the publishable tier, the one the §12 wall keys on — and **`private`** — the floor, the owner's alone, never grantable. The instance MAY declare further tiers (`family`, `accountant`, …) in its config (`spec/athenaeum.md` §2.3): slugs, colliding with no reserved name. An instance declaring nothing has exactly the `public | private` binary — every pre-tier instance is already conformant, byte-identically.
- **Record tenancy is a derived set, never stored.** A record's tenancy is the **union** of the tiers its origins declare (origin overlays MAY declare `tenancy: {tier}` from the declared set — deployment metadata the ledger reads schema-first; the corpus itself never consumes it), plus every tier inherited through an origin's `corpus://` lineage (a promoted member takes its container's tenancy, chased transitively). A record whose origins declare nothing falls closed to the **instance's declared `visibility:` floor** (a declared tier; default `private` — fail closed; `spec/athenaeum.md` §2.3). Union generalizes any-public-wins: bytes demonstrably public are public evidence even if also captured privately — an additional capture only ever *widens* a record's disclosure, never narrows it.
- **Visibility is grant intersection.** A reader holds a **grant set** of tiers; a record is **visible** to grant set G iff its tier set intersects G. The public reading is G = {`public`}; every declared audience (`spec/athenaeum.md` §2.3) holds its granted tiers plus `public`, implicitly, and never `private`; the owner reads everything. **Evidence sensitivity is this lookup**: a cited hash is visible to G iff its holding record is; otherwise it is private to that reading (fail closed). `ref://` evidence derives the same way: its visibility is the tenancy of the resolved snapshot's mirror-artifact record (§6.5) — public for a public-origin mirror (a Wikipedia ZIM), fail closed for one declaring nothing (a licensed export).
- **A claim is visible to G** iff *every* evidence entry it carries is visible to G and it asserts no `sensitivity: private` (the owner-only restriction). **Private-backed** means *not visible to {`public`}* — the term every publication sentence in this specification keys on, unchanged. The assertion stays binary and **upward only** — derived privacy is a floor no assertion lowers, and per-claim narrowing to a specific tier is deliberately not grammar (a claim's audience comes from its evidence; `sensitivity: private` withdraws it to the owner entirely). (A claim can be private on public evidence — a claim about your home citing a public map; the reverse cannot exist.)
- **A ranged claim is visible per projection** *(v47.1, §5.6)*. Its projection at revision *r* is visible to G iff every evidence entry, closure, and reconciliation cite it carries — *r*'s own, and those of each revision its carried elements are carried through along the `against` chain — is visible to G, and the claim asserts no `sensitivity: private`: one private draft's evidence never privatizes the public revisions beside it. The unprojected claim follows the rule above, reading its closures' and reconciliations' cites as evidence too — private-backed if any of them is, fail closed (a closure may quote a private record).
- **A fact file is visible to G** iff any claim or roster entry it carries is visible to G and the file asserts no `sensitivity: private`. A file visible to no grant set but the owner's is **private** — existence itself can be the leak, per reading.
- Sensitivity gates **nothing inside the ledger** — everything here is the owner's. It is the claim metadata the consumption contract's publication filter keys on (§12): computed at its source, enforced at the boundary — and with tiers, enforced per audience the same way (Part I §5.1).

### 6.5 Reference datasets — `ref://`

Some sources are linked, not captured **per entry**. The corpus captures the world's *ephemera* — pages rot, so bytes are frozen under faithfulness obligations. Reference datasets mirror the world's *databases* — Wikipedia, MusicBrainz, OpenStreetMap: versioned, bulk-distributed, queried in place from a local mirror. The mirror bytes themselves **are corpus artifacts**: each registered snapshot's mirror (a ZIM file, a dump) is an ordinary **terminal-contract record** (corpus §7.8 — the artifact is its own terminal representation), which buys capture provenance, content-addressed integrity, store-backend distribution, and gc protection with no new machinery. What stays deliberately un-corpus-like is the **entry grain**: no per-entry records, no blake3 per article, no faithfulness pass over database rows — `ref://` is the sole citation surface for a mirror's *content*.

- **Citation form: `ref://{dataset}/{id}`** — the dataset's **native identity** (a page slug, an MBID, an OSM element id), never a URL — resolved at the dataset's **`latest`** snapshot tag; **`ref://{dataset}@{tag}/{id}`** pins a registered snapshot permanently. Datasets are registered in the instance config (`spec/athenaeum.md` §2.3): a format **adapter** — declared there, or derived schema-first from the mirror-artifact record's mime overlay `ref_adapter` (`spec/corpus.md` §7.1; an explicit declaration wins — the bootstrap and override path) — an explicit **`latest:`** tag (declared, never inferred), and a **`snapshots:`** map of tag → mirror-artifact blake3. A `ref://` into an unregistered dataset — or a pin naming an unregistered tag — is a validation error.
- **Bare tracks; pinned freezes.** A bare citation asserts corroboration by the dataset *as maintained*: verification resolves it through `latest` and stamps the resolved tag **and** artifact hash on the sources entry (§13.2), so bumping `latest` flags every bare citer for re-verification — each quote either still matches (re-stamp) or the entry changed (re-anchor, or pin the old tag deliberately). A pinned citation asserts the dataset's state *at that snapshot* — drift-free by construction; it pairs naturally with the claim's `asof` for point-in-time content. **Authoring convention: default to bare.** Pin only for genuinely point-in-time assertions or where a moved `latest` no longer carries the quote — a pin exempts evidence from drift detection, and that exemption must be deliberate, never a habit.
- **Resolution is downward.** The resolver maps `(dataset, tag)` → the snapshot's mirror-artifact blake3 → bytes through the corpus's custody routes (Part IV) — an attached location or store location over the mirrors directory serves the file in place; an adapter needing a sidecar index (an OSM extract's) keeps it as cache-mold derived state under the corpus's `cache/refidx/`, keyed by mirror blake3, gc-exempt by name (Part IV §6.4) — and the dataset's adapter renders the entry (an article's text, a release's fields) for quote verification (§13.2). Content resolution requires the mirror bytes locally materialized; where they are absent — or the dataset's adapter is unavailable in the verifying environment — content verification reports **unverifiable**, never failure, while grammar, registration, and snapshot-binding checks stay mechanical everywhere. Claim evidence citing a mirror's corpus hash *directly* draws a warning: the record exists for provenance and distribution; its content's honest citation surface is `ref://` (§13.1).
- **Graded like any evidence.** `kind` applies unchanged: a MusicBrainz release entry is `authoritative` for its own tracklist; a Wikipedia passage is typically `direct` or `incidental`. For the authentication bar, one dataset is **one independent source** however many of its entries a claim cites (§5.4). Sensitivity derives from the resolved snapshot record's tenancy like all evidence (§6.4).
- **Never swept.** Harvest (§10) runs over corpus record facts only — mirror *content* is never harvested, and enrichment from a dataset is authored ledger work citing `ref://`, demand-pulled like everything else. Coverage (§9) discharges at the mirror grain: snapshot records roster on the dataset's own concept (role `snapshot-of` or similar), never per entry.
- **External identity lands here.** A concept's ids in the world's databases (a Wikidata QID, an MBID) are ordinary claims citing the dataset itself — `predicate: musicbrainz-id`, evidence `ref://musicbrainz/artist/{mbid}` — made once on the concept, never stamped per record.
- **Anchors are entry-level.** A `ref://` citation carries no span parameters — quotes verify against the adapter's rendered entry as a whole. Per-dataset anchor grammar is out of scope (Part I §9) until real citations demand it.

## 7. Interpretations

### 7.1 What they are

Structured, evidence-linked **pre-assertion** items, physically beside the facts. A claim that is merely uncertain still lives in `facts/` — that is what the ladder is for. An interpretation exists when the thing itself isn't claim-shaped:

- an **identity guess** — "these two mentions are the same thing"; resolves by a graph merge, not a status bump;
- a **working assessment** — a synthesis with no settled predicate shape (including coverage-gap assessments: "the corpus attests X only shallowly; here is what to capture");
- a **correction** — durable negative/corrective knowledge ("X is NOT attested"; "claim Y is wrong"), including challenges to existing claims; refuted hypotheses stay as **tombstones** so future harvesters don't re-infer them;
- a **need** — an ingestion/verification request, carried on whichever interpretation needs it. Citations found while reading content land here too (the corpus carries only mechanically-declared references): a source a record cites is a `capture`/`search` need — or, where the domain cares about the citation itself, an edge with span evidence.

### 7.2 The Interpretation object — `interpretations/{slug}.json`

```jsonc
{
  "id": "…",                       // slug; shares the ledger id namespace (§4.1)
  "kind": "hypothesis",            // hypothesis | assessment | correction
  "about": ["concept-or-edge-id"],
  "statement": "…",
  "confidence": "likely",          // hypotheses only: speculative | plausible | likely
  "reasoning": "…",
  "based_on": ["corpus://…", "file-id:short"],   // empty = a hunch, not repo material
  "would_resolve": ["…"],
  "proposes": { /* a draft Claim object (§5.1), for claim-shaped hypotheses */ },
  "proposes_new": { "id": "…", "type": "…", "name": "…",            // hypotheses only (v47): a fact
                    "claims": [ /* draft Claim objects on it */ ] },  //   not yet minted, and its claims
  "challenges": { "claim": "file-id:short", "state": "blake3:…" },  // corrections only: the claim under challenge, pinned as it stood (§7.3)
  "needs": [
    { "action": "capture", "why": "…" },                       // enqueue | search | capture | observe | promote
    { "action": "enqueue", "record": "corpus://…", "why": "…" },
    { "action": "promote", "record": "corpus://…?path=…", "why": "…" },
    { "action": "search", "demand": "hat-colour", "why": "…" } // a blocked demand names its rule (§14)
  ],
  "status": "open",                // §7.3
  "resolution": null,
  "asof": "2026-07-02"
}
```

**`proposes`** is the typed edge between the two state machines: a claim-shaped hypothesis carries its draft claim, so promotion is mechanical — tooling moves the proposed claim into the target fact file at the highest status the bar allows, stamps `resolution` with the claim id, and sets `status: promoted` (`ledger promote <id>`).

**`proposes_new`** *(v47)* is the same edge for a thing the ledger has **no fact for yet** — the hypothesis that an event the trip was for, or a venue the gig was held at, exists at all. It names the concept to mint (`id` — a slug in the shared namespace, §4.1, **untaken** while the hypothesis is open; `type`; `name`) and the draft claims it would carry (`claims`, each a draft Claim whose id targets the new fact, citing inline like `proposes`). A `proposes` beside it may target the new fact or name it as its `object`. Minting a stub ahead of the doubt is the wrong shape — a stub asserts the thing exists (§4.2), which is exactly what the hypothesis has not established — and a mint proposal left in prose (`statement`, `would_resolve`) cannot promote. Promotion mints `facts/{type}/{id}.json` and lands every draft, all validated before anything is written: a promotion lands whole or not at all.

### 7.3 Lifecycle

```
             ┌── promoted ──→ the content now lives as claim(s) — on a fact `proposes_new` minted, where
             │                one is proposed; resolution names the `proposes` claim, else the minted fact
hypothesis ──┤   (open)
             └── refuted  ──→ TOMBSTONE — kept so future harvesters don't re-infer it

assessment / correction:  standing ──→ retired (superseded / no longer relevant)
```

A `correction` challenging an existing claim names it in **`challenges`** — the typed edge for corrections, as `proposes` is for hypotheses — which pins the claim's content identity as it stood at filing (`state`: a blake3 hash of the claim object's canonical JSON — keys sorted, minimal separators — **excluding `status`**, since the dispute mechanism moves it, and with **each evidence entry canonicalized to its derived citation** (§6.1) so the pin is invariant under source-key renames; verification bindings live on the sources table (§13.2), outside the claim object, so they never enter the hash; stamped and checked by tooling); the challenged claim carries `status: disputed` until resolved, and validation cross-checks the pair. The pin is a guard, not decoration: a claim edited after the challenge flags its correction for **re-review** rather than letting the dispute silently apply to content it never examined — the same drift detection snapshot binding gives evidence (§13.2), extended to the claim the dispute is about. A claim does not retire as `replaced` (§4.1) while a `standing` correction challenges it. A `retired` correction whose claim has been replaced keeps its `challenges` as written: its `state`, `element`, and `revisions` describe the retired claim and are never read against the replacement *(v47.2)*.

**Element pins** *(v47.1)*. `challenges` MAY name **`element: N`** on an array-valued claim: the dispute is about that element, and on a ranged claim the entry also carries **`revisions: [<tags>]`** — the set of revisions the pin was stamped over. The pin hashes exactly three things, canonicalized as above: the element's value, its closures (§5.6), and the evidence bound to the element from exactly those revisions (on a claim with no `revisions`, all evidence bound to the element). An edit to that value, to that evidence, or a closure re-flags the correction for re-review; an append elsewhere on the claim, or the element's attestation at a new revision, does not. Re-stamping refreshes the set to the claim's current revisions.

### 7.4 Generated work-lists

`open-questions.md` carries a generated block over every `open`/`standing` interpretation and its `needs`, plus the stub-concept and completeness frontier — owed fields, unmet expectations, missing timeboxes, and open/blocked demands, all fed by the one demand engine (§4.2, §4.4, §14); hand-curated items live outside the marked block. Edit the interpretation files, never the generated block. One interpretation per checkable statement.

## 8. Vocabulary

Every predicate, qualifier key, concept type, edge type, roster role, roster `modality` and `derivation` term (§4.2), value kind (§4.5), and demand rule (§14) in use is registered in the ledger's **`VOCAB.md`** — generated with counts and one-line definitions, never hand-maintained:

- Reuse before minting; a new term lands as a visible diff, never a silent addition.
- Vocabulary grows organically — minted when real evidence needs it, never pre-built. The one sanctioned pre-built form is a **declared import**: an adopted domain bundle's vocabulary (§10, the domain-package seam) enters `VOCAB.md` marked as imported — adoption is itself the evidence of need.
- **Retired vocabulary** stays listed with its reason; using a retired term is a validation error.
- Per-type conventions (e.g. an applicability discipline for vehicle-variant claims) live in `facts/SCHEMA.md` beside the vocabulary they govern; shapes that harden graduate into schemas (§4.4).
- **Two tiers** (§15.1): unscoped vocabulary is the shared tier; domain-scoped vocabulary registers under its domain concept — `VOCAB.md` gains per-domain sections and qualified display (`vessel @ bsg-reimagined`). Reuse-before-minting applies across a fact's whole resolution set (§15.4); a domain never shadows a shared name.
- **Extension chains are owed** (§15.3): an in-use type without `extends:` is work-list frontier — the one standing owed-ness of vocabulary itself.

## 9. Coverage

The ledger carries the **coverage obligation for the corpus**: every in-scope record should be *represented* — cited as evidence by at least one fact or interpretation, or rostered by a concept (§4.2). `coverage.md` is the generated ledger (covered / backlog / out-of-scope with reasons). A represented-but-shallow topic becomes a coverage-gap assessment with `capture` needs — the ledger is *designed* to generate ingestion demand. Coverage is how the ledger proves the compendium thesis over the corpus: nothing captured goes unrepresented silently.

**Representation demand.** The backlog is not a mood — each uncovered record carries the **prescribed work item** the manifestation reading gives it (§4.2): identify the thing this record manifests; materialize it if new (a stub suffices — §4.2); roster the record with its representation fields. That makes coverage **drainable** exactly as the corpus's normalization queue is (corpus §8.5): frontier, never a validation error; workable record-by-record; converging, because re-captures and mirrors roster onto concepts that already exist rather than minting anew (§10's convergence, manually applied). Where a harvest rule can do it deterministically, it already does — representation demand is the *residue* harvest cannot reach, which is precisely the interpretive work worth an authoring pass. The obligation's horizon is total — **eventually every in-scope record is rostered or cited** — while its schedule stays demand-and-capacity-driven: a mechanism with a direction, never a gate.

Coverage also reads in the **other direction**: a concept's rostered manifestation that no claim has ever cited is visible per concept — the audio edition exists, the graph has only ever leaned on the video — so an authoring pass choosing evidence, and a reader auditing it, can see the representations the claims have not touched.

(Presentation scope is a consumer concern, outside the system (§12). Coverage is not gated by sensitivity — private records are covered, privately.)

## 10. Harvest — mechanical claims

Interpretation is authored; membership and structure often need not be. The ledger MAY declare **harvest rules** — `harvest/{slug}.yaml` — deterministic derivations that sweep the corpus and mint concepts, roster entries, and claims mechanically. Harvest is the ledger-side successor of the corpus's retired `classify_when` engine: the corpus asserts nothing about what its records mean; the same deterministic membership mints knowledge in the layer that owns it.

```yaml
id: metal-archives-bands
description: Materialize a band concept from every Metal Archives band page.
match:                            # deterministic predicate over corpus record facts
  origin.host: {equals: www.metal-archives.com}
  origin.path: {glob: "/bands/*/*"}
mint:                             # templated from the matched record's facts
  concept: { id: "band-{origin.path[2]}", type: band, name: "{origin.path[1]}" }
  roster:  [ { role: documents } ]                 # the matched record, rostered on the concept
  claims:
    - { predicate: "…", value: "…", evidence_kind: direct }
```

Semantics:

- **Deterministic.** A harvest run is a pure function of the corpus's mechanical record facts — no LLM, no network, no clock. The **fact base** is exactly what the corpus pipeline exposes mechanically: `mime`, `origin.uri`/`host`/`path`/`fragment`/`query.<k>`, `origin.id`, any stored origin-block field (`origin.<field>` — producer-declared provenance is mechanical by definition), **`form.id` (the record's section-opener form ids) and `form.<field>` (a whole-record form section's mechanical header fields — codebooks and span envelope facts, mechanical by construction, corpus §7.8)**, `media.<field>` — with the operator grammar (`equals`/`in`/`glob`/`matches`/`exists`; `all_of`/`any_of`/`none_of`; exact-by-default, missing-fact-is-false). Body content — including titles and keywords — is permanently excluded: the canonical false-positive source stays out of deterministic rules. The grammar additionally carries the `domain:` fact axis and the opt-in `isa:` operator (§15.5); existing operators are unchanged.
- **Keyed by the world, never the record.** A minted concept id MUST derive from **origin-native identity** — the source's own stable key exposed in origin facts (a site's entity id in the path, a catalog number in a query param) — never from record identity. A rule that can only key by hash cannot mint concepts (the record-shadow prohibition, §4); it can still roster records onto, and mint claims against, concepts that exist. This is what makes harvest converge: re-captures and mirrors of the same thing match the same key and accumulate as roster entries and evidence on **one** concept.
- **Auto provenance, asserted wins.** Harvested concepts, roster entries, and claims carry `provenance: auto` and are stripped and regenerated on every run (rules or records changed → output converges); anything a human edits loses its `auto` mark and the harvester never touches it again. An auto claim never overwrites an asserted one.
- **Born low.** A harvested claim's evidence is the matched record (span-level where the rule can address it); its status is capped at `provisional` — confirmation is earned through the bar (§5.4), never minted.
- **Minting into domains.** `mint.concept` MAY carry `domain:` — a domain concept the rule names statically; the minted type must resolve in that domain's closure (§15.4). Harvest MUST NOT mint presence claims (§5.5).
- **Registered like everything else.** Harvested types, predicates, and roster roles appear in `VOCAB.md` (§8) with their counts; a new rule lands as a visible diff, and its first run *is* the review surface.

*(Non-normative — the domain-package seam.)* Concept schemas (§4.4), harvest rules (§10), invariants (§11), types + predicates (§8), and per-type authoring conventions (`facts/SCHEMA.md`) are deliberately shaped as **one bundleable unit**: together they are a complete declarative domain model — a music package's song/album/artist schemas and roster roles; a fiction package's character/scene schemas, no-overlap invariants, and narrative-position conventions; a methodology package's condition/parameter types and citation disciplines. A bundling/import mechanism is intentionally deferred until a second real domain demands it; when adopted, a package's vocabulary enters `VOCAB.md` as a **declared import**, never a silent mint — adoption is the evidence of need that the organic-growth rule (§8) requires.

## 11. Invariants

Declared constraints over the fact graph — the **coherence** third of ledger integrity (evidence verification, §13.2, is the **grounding** third; demands, §14, the **completeness** third). An invariant is data, not code: `invariants/{slug}.yaml`:

```yaml
id: residence-no-overlap
description: A person has at most one primary residence at a time.
applies_to: { type: person, predicate: residence }
constraint: temporal-no-overlap
severity: error                  # error | warning
```

Built-in constraint kinds:

| Kind | Holds when |
|---|---|
| `unique` | at most one matching claim per fact file (optionally `per:` a qualifier key — e.g. one price per retailer) |
| `exclusive` | at most one of an enumerated predicate/value set holds per fact file |
| `temporal-no-overlap` | the `period`s of matching claims on one fact file do not overlap |
| `requires` | a matching claim implies another claim exists (predicate template) |
| `cardinality` | matching-claim count per fact file within declared bounds |

Semantics:

- **Deterministic**, run by validation (§13.1); a violation names the exact claims.
- **Resolution is human, and binary**: either the invariant is wrong — amend it, and validation emits the **migration worklist** of claims and dependent notes to revisit — or a claim is wrong — challenge it with a `correction` (§7), sending it to `disputed`. An invariant is never silently bent.
- **Grown organically**, like vocabulary: declare an invariant when a real inconsistency class appears, never ahead of one. A new invariant lands as a visible diff, and its first validation run *is* the audit.
- **Ranged claims evaluate per projection** *(v47.1, §5.6)*: an invariant over a ranged predicate holds at every revision the fact's ranged claims reconcile, over the elements holding there; a violation names the revision.
- **Field-attached sugar** (§4.4): a schema field MAY carry `invariants:` — the same constraint kinds, `applies_to` implied by the declaring type and field — absorbed as sugar over this section exactly as `expectations:` are sugar over demands (§14). One engine, two homes; violations report identically.

## 12. The consumption contract

The corpus + ledger join is the system's **end product** (Part I §5): an interpreted archive whose every claim is evidence-backed, graded, and sensitivity-derived. Consumers — compilations (the codex estate), expert agents, deliverable pipelines — sit outside the system and read the product under this contract.

Ledger content is referenced as:

```
ledger://{id}                                      → a fact (concept or edge) or an interpretation
ledger://{id}:{short}                              → a specific claim
ledger://{id}:{short}#{N}                          → element N of an array-valued claim
ledger://{id}:{short}@{expression}[/{tag}][#{N}]   → a ranged claim's projection on a versioned work (§5.6)
ledger://{id}:{short}@{tag}[#{N}]                  → … on an unversioned work
```

The grammar is the normative **reference** form *(v47.1)* — what consumers write and pin. *(Implementation note, non-normative: the RDF export (§15.7) mints IRIs from references — `{id}:{short}` → `{id}#{short}` — since a `:` after `//` would parse as the authority's port.)* `@` reads as an expression on a work whose roster declares expressions, else as a tag — the tag-uniqueness rule (§4.2) keeps it unambiguous — and it is the same `@{tag}` pinning grammar a reference-dataset citation uses (`ref://{dataset}@{tag}/{id}`, §6.5): one pinning grammar across the ledger. **Projection** *(v47.1)*:

- **Selection.** `@{expression}/{tag}` names that revision, which must be one of that expression's; `@{tag}` names a revision of an unversioned work; a bare `@{expression}` names the expression's sole revision, or the terminal revision of its revisions in the roster's `against` order — two revisions of one expression neither of which precedes the other make it ambiguous. A selected revision the claim has not reconciled has no defined element set. Ambiguous, unknown, or unreconciled, the reference is **unresolvable** — never a fallback. The consequence is deliberate: rostering a new revision of an expression makes every bare `@{expression}` reference unresolvable on each ranged claim that has not reconciled it, until it is reconciled — a loud signal, so a consumer pinned bare re-pins explicitly. On a claim that is not ranged, `@` selects nothing and the claim reads whole; on an **unfolded** ranged claim (§5.6), which has no projection, `@` is unresolvable.
- **Read through a projection.** A consumer reading a ranged claim's content MUST read it through a projection, never its raw `value` as one version's content. A projection returns the elements holding at the revision — `pending-closure` elements included — each with its holding mode (attested, carried, or pending-closure, §5.6), that revision's evidence and closures, its status and `asof` (§5.2, §5.3), and its visibility (§6.4). `{short}@{x}#{N}` where *N* does not hold at *x* is unresolvable — closed and not-yet-opened elements alike.
- **Refs carry their projection.** A `#N` reference to a ranged claim with no `@` inherits the reader's projection **only when it names the fact the reader is projecting**. A cross-fact reference to a folded ranged claim's elements — a program importing a methodology's rules, a standard's claim pulled into a package, a parameter table cited from another work — MUST carry its own `@`; without one it is unresolvable, so re-pinning one fact never silently re-projects references into another.
- **A replaced claim is not the claim that was cited** *(v47.2)*. A reference that resolves through a `replaced` row (§4.1) lands on a different claim. A consumer MUST present what it finds as that claim, with that claim's status, and MUST NOT present it as the content originally cited. Where the row names several claims *(v47.3)*, the reference stands for all of them: a consumer MUST NOT present one of them as if it held the whole, and a consumer that needs a single claim treats the reference as unresolvable.
- **Pin revisions when freezing.** A consumer freezing a deliverable SHOULD pin by revision (`@v2-1/2-1-2`), so that a new patch reaches it only through an explicit re-pin; a bare `@{expression}` is for browsing.

- **Read knowledge here; never re-author it.** Facts, claims, and interpretations are citable; **generated views are not** — and no consumer's derived prose is a citation target for anything. A consumer that hand-authors facts into its own output has left the contract: knowledge lives in the ledger, authored once. Within the ledger, plain slugs suffice — wikilinks and `object` references resolve by id, following the lineage map (§4.1) so references survive merges and renames.
- **Render the epistemic state honestly.** A consumer surfacing claims carries their ladder position with them — a `provisional` claim MUST NOT present like a `confirmed` one, interpretive content (standing corrections, open questions) presents as interpretive, and conditional-domain content presents as depiction, never as world-fact (§15.4). The ladder survives into presentation; that is the honesty the ledger bought.
- **Publication filters on sensitivity, fail closed.** What a published deliverable may *contain* is governed by derived sensitivity (§6.4) — a filter over content, never a URI form. A consumer publishing beyond the owner MUST NOT emit private-backed claim content, the ids of fully-private fact files, or evidence bytes and derived assets that resolve only privately; private-backed content is excluded or explicitly stubbed, never leaked. This is the system's publication wall. A publishing consumer SHOULD read exclusively through the read surface's **public plane** (Part I §5.1) — the wall pre-applied in system code, so the obligation is discharged by construction; a consumer with raw instance access bears the obligation unchanged. *(Non-normative: the codex kit's public-profile leak check remains a consumer-side reference for raw-access consumers.)*
- **Pin the tuple when freezing.** A consumer freezing a deliverable SHOULD record its reproducibility tuple — the instance commit, the touch identity of every record cited or resolved (§13.2), and every `ref://` citation's stamped snapshot binding — tag + mirror-artifact blake3 (§6.5, §13.2) — so ledger or corpus movement beneath a frozen build is a *detected transition* (`ath ledger worklist` names the dependents), never silent rot discovered by readers.
- **Evidence resolution materializes; it never originates.** A consumer's own `corpus://`/`ref://` reads happen only to render citations the ledger already asserts (footnotes, embeds, rasters) — never as a second, independent evidence path. When materializing a citation, the anchor's resolved scope is the quote's context payload — a consumer SHOULD load the coarse selection to contextualize the quoted span, rather than peeking arbitrarily around it.

### 12.1 Scope selection and traversal

Compilations are compiled from **scoped** facts; the scope's semantics are specified once, here, and exposed as one library call and as the read surface's query parameters — never re-implemented per consumer. A **scope evaluation** is deterministic: seed, traverse, close.

- **Seed** — the starting set: explicit fact ids; every fact of a type; or the facts matched by a deterministic predicate over fact fields and claim predicates/values — including the `domain:` axis and the `isa:` operator (§15.5) — in the operator grammar the ledger already speaks (§10: `equals` / `in` / `glob` / `matches` / `exists`; `all_of` / `any_of` / `none_of`; exact-by-default, missing-is-false).
- **Traverse** — which reference kinds to follow, to what depth: relational claim `object`s, `{"entity": …}` references inside claim values, wikilinks in string values, roster `uri`s, and edge participation (an edge joins the scope when a participant is in it, and its participants are then reachable). Every hop resolves through the lineage map (§4.1) before it counts — a scope never sees a retired id.
- **Close** — the evaluation is a visited-set closure: cycle-safe, order-deterministic (ids sorted at each frontier), reproducible for a given instance commit. **Evidence chasing** is a scope parameter, not a traversal kind: `none` (facts only), `references` (evidence entries carried as URIs), or `resolved` (each citation materialized through the corpus resolver or `ref://` adapter — read-time resolution under the contract above, never an evidence path). **Commitment** is a scope parameter: conditional-domain facts are included by default, carried with their bracket; a scope may exclude them (§15.5). **Projection** is a scope parameter *(v47.1)*: a scope MAY carry `@` selections (§12) — per fact, or one applied to every ranged claim it reaches — and carries each ranged claim it selects for as that projection (§5.6); a ranged claim a selection cannot resolve on is reported unresolvable, never read whole.

Sensitivity is orthogonal: a scope evaluation computes membership; what a consumer may *emit* from it stays governed by the publication filter — on the public plane and every audience plane alike, the projection for the reader's grant set (§6.4) applies after scoping, fail closed.

## 13. Validation

### 13.1 The check contract

Validation is deterministic, ledger-local plus read-only corpus access. It MUST verify at minimum:

**Structure** — JSON well-formedness; id == filename stem; type == directory; id uniqueness across facts + interpretations; claim-id format and uniqueness; concept/edge shape.

**Sensitivity** — derived sensitivity (§6.4) computes for every claim (all evidence resolves against the corpus or registered datasets, so every visibility determination is total); asserted `sensitivity` overrides are upward only. The tenancy declarations hold: declared tier names are slugs colliding with no reserved name, and audience names are slugs colliding with no plane name (`public`, `private`, `owner` are never audience names — Part I §5.1); every origin-overlay `tenancy:`, the `visibility:` floor, and every audience grant names a **declared** tier — an unknown name is an error, and the record it would have widened stays at the floor until fixed (fail closed); no audience is granted `private`.

**Graph** — no dangling claim `object`s, `about`s, `based_on` claim ids, wikilinks, or `{"entity": <id>}` references inside claim values (§4.4); no relation stored with its inverse; the lineage map (§4.1) satisfies references and resolves in one hop (every row's `to` names a living fact — or, for a claim-grain row, a living fact or claim, or several claims on a `replaced` row — never another key; every row's `reason` is from its grain's closed vocabulary; keys collide with no living id, a claim-grain key with no living claim; no fact file carries a retired shape); a `ranged` claim-grain row *(v47.1)* names a living claim as `to`, its `projection` parses under §12, its `elements` maps index strings to integer indices of that claim, and its `qualifier`, where present, is a string; a `replaced` claim-grain row *(v47.2)* names a living claim as `to`, never a bare fact, or a list of two or more distinct living claims *(v47.3)*, and carries no key but `to` and `reason`.

**Epistemics** — the authentication bar for every `confirmed` claim, counting only verifiable-surface evidence (§5.4) — per element for array-valued claims, naming each element that fails; `element` bindings well-formed: integer, in range, on an array `value` only; `disputed` ⇄ standing `correction` pairing, with `challenges` pins current (a pinned claim edited since its challenge was filed flags the correction for re-review, §7.3); `reported` claims carrying `attribution`; retired vocabulary unused; `proposes`, `proposes_new`, and `challenges` objects well-formed (against §5.1, §7.2, and §7.3) — a draft claim's target and `object` name a known fact or the one its hypothesis's `proposes_new` mints, and an open hypothesis's `proposes_new.id` is untaken; presence claims well-formed: `presence` never co-occurring with `value` or `object`, `presence` from `none | some`, no `element` bindings on presence claims (§5.5). Ranged claims *(v47.1, §5.6)*: `revisions`, `closures`, and `corrections` on no claim outside a `ranged` field — a claim under one without `revisions` is unfolded, frontier on the fold worklist, never an error, and the checks that follow apply to folded claims only; every `revisions` entry names a revision rostered on the fact, at most once, its `source` witnessing it and its `against` listed earlier, consistent with the roster order, and present where required (under `diffed`, and wherever the roster orders the revision after one the table already lists); every evidence entry's record witnesses a listed revision (§6.1); closures well-formed — a listed revision, a `source` witnessing that revision, an element holding at its `against` with no attestation at the closing revision, `replaced_by` in range and holding there, `basis: migration` only on a `transcribed` revision; on a work whose roster omits `expression`, every roster entry the claim cites carrying `revision`; **completeness** under `transcribed` — every element holding at `against` attested or closed at the revision (an inert migration closure counts); the bar per (element, revision) (§5.4); the claim-level `status` equal to the weakest revision's (§5.3); `corrections` entries well-formed; element-scoped `challenges` pins (§7.3) in range.

**Evidence** — URI grammar and resolution discipline (§6.2), every anchor param naming a known op or address axis (a prose anchor is an error, v47); cited and rostered records exist (bare-hash resolution in the corpus); `ref://` citations name registered datasets — and, when pinned, registered snapshot tags: a pin whose tag is no longer registered is an error, a dangling pin — (§6.5); claim evidence citing a corpus hash registered as a mirror artifact warns — the content's citation surface is `ref://` (§6.5); roster representation fields (§4.2) are well-formed — `modality`/`derivation` terms registered (§8), a `derived_from` URI rostered on the same concept, tags unique within the work and colliding with no expression slug, every entry of one expression carrying `revision` or none, a record's entries on one fact agreeing on `expression` and `revision`, `against` naming a revision of the same work, acyclic *(v47.1)*; every citation resolves to a **verifiable surface** and passes §13.2.

**Harvest** — harvested (`provenance: auto`) concepts, roster entries, and claims converge with the current rules (stale output is an error the harvester fixes); no minted id derives from record identity (§10); no auto claim shadows an asserted one; harvested claims respect the `provisional` cap (§10).

**Schemas** — declared schemas (§4.4) hold: relational fields target the declared type(s); field values stay within declared `values`; declared **element** values stay within their `values` and element `entity`s resolve within their `target` type(s); `participant: true` objects name a participant; edge participants match the declared `participants`; roster roles are registered; ranged declarations hold *(v47.1, §4.4)* — no field both `ranged` and `expression_ledger`, at most one expression ledger per type, every expression-ledger element naming a rostered `expression`, and a `change_summary` carrying evidence bound to its element (§4.2); conformance gaps — owed fields, unmet expectations, and missing timeboxes alike — land on the work-list as frontier, never as stub errors.

**Ontology** — `ontology:` blocks well-formed (§15.4): `commitment` from `real | conditional`, `imports` resolve to domain concepts and form a DAG, minted types well-formed with no shared-tier shadowing; every `domain:` membership resolves (through the lineage map) to a domain concept; every fact's type and predicates resolve in its resolution set, unambiguously; a domain-minted type's facts carry `domain:`; `requires_domain` honored; a domain concept's own type and membership resolve outside its own closure; `extends:` chains (§15.3) acyclic and spine-terminated where declared, frontier where missing; spine references resolve through the registered spine datasets (label or native id — unresolvable is an error, a deprecated term warns, absent mirror bytes report honestly unverifiable, §15.2); the conformance gate (§15.7) runs where the environment provides a reasoner and reports honestly-unverifiable where it cannot.

**Value kinds** — kind declarations (§4.5) are well-formed: every `constraint:` names a primitive the distribution knows, `required` names declared shape fields, no `value:` references an undeclared or retired kind. Typed claim values parse under their kind's declared shape, each present field checked by its constraint; a field newly typed over nonconforming existing claims, or a kind whose shape changed under standing claims, emits the migration worklist. A **missing** typed field is frontier, never an error.

**Demands** — demand rules (§14) are well-formed: the `when` condition parses under the operator grammar — `id:` `equals`/`in` operands resolve through the lineage map, `related:` names a known `via` kind, carries `edge:` only under `via: edge`, its `where` parses, and no `related:` nests inside a `where` — every owed `field` is declarable vocabulary, a `needs` entry's `demand:` names a declared rule or a named expectation id (§4.4) — never a positional display id — and the demand-rule namespace is collision-free (rule ids and expectation `id:`s unique together). Demand evaluation itself emits **no errors and no warnings** — open and blocked demands are frontier, reported on the work-list only. Filing is never denied.

**Invariants** — every declared invariant (§11) holds; violations name the claims; an amended invariant emits its migration worklist.

**Views** — `VOCAB.md`, `open-questions.md` generated blocks, and `coverage.md` regenerable and current. Validation SHOULD additionally expose the **disagreement view**: attributed (`reported`) claims diverging from `confirmed` claims on the same predicate — the enumerated gap between what voices assert and what evidence establishes, which downstream experts surface as "the community believes X; the evidence says Y."

### 13.2 Evidence verification (the anti-hallucination gate)

Beyond record existence, validation MUST — once per claim edit, and on demand — verify the evidence *content*:

1. **Anchor resolution**: every span parameter resolves against the cited record (the segment address exists; the page/region/time-range is within bounds). **The anchor is the quote's scope** *(v47)*: an axis anchor (`page=2`, `msg=3`, `time_range=…`) scopes to the stored segments within that unit; a **region** anchor — one carrying `bbox=`, a place finer than its unit — scopes to the stored segment(s) at exactly that address, and a page region (`page=N&bbox=…`) that is no stored address scopes to the stored segments of its page its region overlaps (overlapping none, it does not resolve) — never to the whole page, where a quote could assemble itself from unrelated segments.
2. **Quote verification**: every `quote` is found verbatim (modulo whitespace and presentational-markup normalization — inline markers such as `<u>…</u>` vanish before matching, so a quote cites the *rendered* text and never truncates around markup) within the content the URI resolves to — and, where that content holds a table, a quote carrying `|` cells within **one table row** of it *(v47; a markdown pipe-table row or an HTML `<tr>` of the stored rendering — over a scope with no table, `|` stays a plain in-order separator)*: in-order matching across the whole scope let a quote join one row's merchant to the next row's amount. A quote that fails against a **re-derived** surface (a normalization or derivation-op pass that shifted the text) is flagged for **re-anchoring by re-evaluation within its anchor's resolved scope** — the anchor is the repair scope; record-wide fuzzy matching is never the repair. The citable content is the record's **faithful rendering** — segment bodies under their form (form-span renderings) and the derivation ops' mechanical output — plus attested byte-facts (artifact-block fields, the members roster, structural byte-marks; §6.3). *(Residue clause)* A record ingested before the corpus's faithfulness sweep may still carry retired descriptive fields; verification reads them **tolerantly** where present — an existing anchor into one still resolves and its quote still checks — but a fresh claim's evidence may never cite one: new evidence cites the faithful rendering or the byte-facts, never a field the corpus grammar no longer writes.
3. **Snapshot binding**: verification records the cited record's content state (its latest `touch` identity) — for `ref://` evidence, the **resolved snapshot's tag and its mirror-artifact blake3** (§6.5): a bare citation resolves through `latest` and is flagged for re-verification when the resolved tag or its artifact hash moves (the hash is the true pin — the config is mutable, the hash is not; a re-pointed tag flags exactly as a moved `latest` does); a pinned citation is drift-free by construction, its residual failure modes being mirror absence (honestly unverifiable) and tag deregistration (a §13.1 error) — on the fact's **sources entry**: one binding per *(fact, source)*, shared by every evidence entry anchored to it, so a later authoring pass or mirror update flags the evidence for re-verification instead of silently rotting. Re-stamping is touch-keyed: an unchanged touch never rewrites the binding. For evidence whose anchored content resolves through a **derivation op** rather than the stored record body, the binding additionally pins the op's version label (`spec/corpus.md` §6.4): the touch chain does not move when resolver tooling upgrades, so the op pin is what flags a derived surface's drift — exactly as the touch flags a re-authored one. The binding's `verified` object carries an **`ops` map** — `"ops": {"<axis-param>": "<engine-pin>"}`, e.g. `{"prop": "vcard-prop@1", "path": "archive-path@2"}` — one entry per derivation-op axis any of that source's evidence resolves through, valued with the engine pin current at stamp time (read from the resolver's own registry introspection, never hand-written). Anchors resolvable from the record's stored body pin nothing — the touch already covers them; only derived-surface resolution pins. At verification, a source whose evidence resolves through an op whose current engine differs from the pinned one is flagged for re-verification (warning), and re-stamping is pin-keyed exactly as it is touch-keyed: an unchanged pin never rewrites the binding. Correspondingly, verification MUST resolve a derived-surface anchor **through the corpus resolver** (the derivation ops themselves — ledger depends on corpus, so this is a library call, never a re-implementation) and check the quote against the derived output; the honestly-unverifiable class narrows to anchors whose op the verifying environment genuinely cannot run (artifact bytes absent, an optional extra not installed), which stay honestly unverifiable, never errors. **Class before resolution** *(v43)*: an anchor is checked against the corpus op classes (corpus §6.2) before any resolver call — a **view**, **instrument**, or **engine** op in an anchor is a citation defect at the claim's severity (an error on a confirmed claim), reported as such and never resolved, never held as unverifiable: the honest-unverifiable path is for surfaces this environment cannot run, not for anchors that should not exist. Only address-class ops, optionally ending in one reading-class op, reach the resolver.

Verifying against derived surfaces makes member anchors first-class: a `?path=` member's bytes derive mechanically through their container, so anchors and quotes into members verify like any other surface — no honest citation form remains unverifiable by construction. A container-member sidecar (Part II §7.2) is not a member and has no address of its own *(v45)*: it is cited **through its frame** — `?path=<frame>&sidecar`, or `?sidecar` on the promoted frame — a reading an anchor may end in, whose quote verifies against the sidecar's verbatim bytes.

*(v47.1)* A ranged claim's closure that carries a `quote` (§5.6) is verified exactly as an evidence entry is — anchor resolution, quote verification, snapshot binding — against its own `source`'s record.

4. **Deferred-surface classification**: before any quote matching, the cited record's mime is checked against its declared **citation surface** (corpus §7.1). Evidence citing a `segments`-surface record with **no persisted segments** is classified **`deferred`** — neither failed nor warned: its quotes are held unmatched (record-wide matching against such a surface — a raw HTML DOM's nav chrome, script payloads, inlined framing — produces matches that are structurally misleading rather than merely weak), it stamps no binding, and it is excluded from the §5.4 bar. What such a record already attests mechanically still verifies now: a quote found on an attested byte-fact surface, or an anchor resolving through a derivation op (an element-scoped script reading, `el=<N>&script`, included: corpus §6.2 — the payload one element names, never record-wide), verifies exactly as on any record — verification checks what is checkable and defers the rest (a quote that *fails* against a mechanically derived surface is still a failure; deferral is never a shield for a wrong quote). Verification **aggregates deferred citations per record** — claim evidence and interpretation references alike — and reports the aggregate as standing normalize demand: the citation is the pressure signal (cite-then-pressure). `raw`-surface records (the default) are unaffected: their record-wide fallback stays legitimate per §6.3. When a deferred record's declared surface lands (its touch moves), the held quotes verify on the next pass — deferral resolves by forming, never by re-authoring evidence.

A claim whose evidence fails verification is flagged at the severity of its status (`confirmed` failing = error; lower rungs = warning). This is the mechanical guarantee behind the system's thesis: a citation is not decoration — it is a checked invariant.

*(Implementation note, non-normative: the shared ledger package (`ath ledger …`) implements this contract. Beyond checking, it ships the revision-workflow generator — `ath ledger worklist`: record → the claims and rosters citing it; fact → its dependents (claims, edges, wikilinks, interpretations); invariant → the claims violating it. Every edit to the durable layer deterministically yields the list of dependents to revisit; the worklist is the revision process, not a lint report. Consumers track their own derived prose's dependence on facts on their side of the boundary — §12's tuple pin is what makes that mechanical.)*

### 13.3 Supersession — following a re-captured record

A corpus record's identity is the blake3 of its bytes (`spec/corpus.md` §2), so a source re-captured with more content lands as a **new** record — a Claude Code session that grew by a few turns (`corpus session capture`, `spec/corpus.md` §12.8) is the motivating case. Citations must follow the content without a human re-checking each one, and without a synthetic stable id papering over the change. **`ath ledger supersede <old> <new>`** does this, gated by **content continuity** (`corpus continuity`, `spec/corpus.md` §12.8): for every ledger citation of `<old>` — fact `sources` entries (judged per referencing evidence entry, anchor by anchor) and roster `artifacts[].uri`s — it re-points the citation to `<new>` (anchors verbatim) **only** where the addressed content is preserved in `<new>` (byte-identical, or contained as a prefix the new capture extends). When every entry riding a sources key is preserved, the key's `record` is rewritten in place; when only some are, the entry **splits** — preserved evidence entries move to a fresh sources key for `<new>`, diverged ones stay behind on `<old>` (the same-target uniqueness rule is satisfied: old and new are distinct records). A citation whose content **diverged** (a compacted or rewritten source) is left untouched and reported for re-anchoring — no quote is silently moved onto content it was never checked against, so no separate "dirty" flag is required: a genuine break stays visibly on the old id, which `check` (§13.1, dangling citation) and `verify` (§13.2, broken anchor/quote) already surface. `--retire` then reclaims the old record's bytes (`corpus rm`), refused while any diverged citation still references it. This is the corpus-citation analogue of the concept-level lineage row (§4.1): lineage followed forward, one content-address to the next, only where the evidence still holds. *(Since the v26 merge, the citation re-point and the record retire land in one commit — the atomicity the two-repo topology could not give it.)*

**Supersession is not a revision** *(v47.1)*. Where a work's text states matter — its roster carries revisions, and ranged claims read them (§5.6) — a recapture whose text is unchanged is a supersession: another snapshot of the same revision, the citation re-points, and no revision is added. A recapture whose text changed is a **new revision** (§4.2): rostered with its own tag, `against` its predecessor, and reconciled on the ranged claims that read it — never superseded onto, because the old record stays the evidence for what the old text printed. Elsewhere the content-continuity gate above is unchanged: a capture that extends its record (a session that grew) re-points what it preserves.

---

## 14. Demands — the completeness rule layer

Ledger integrity's third third (§11): **grounding** is verified (§13.2), **coherence** is declared (§11), and **completeness** is declared here — rules stating what asserted content *owes*. A demand rule is **data, not code**, evaluated deterministically; the schema declares, the tooling evaluates, the authoring pass judges and satisfies. One rule set, two read modes: **batch** — the §7.4 work-list frontier — and **interactive** — the authoring-time demand surface, the scribe's autocomplete: assert, ask what the assertion now owes, chase.

Schema `expectations:` (§4.4) are the type-local form of the same layer, absorbed unchanged as sugar over the general grammar; cross-type rules land beside the invariants they mirror: `demands/{slug}.yaml`:

```yaml
id: hat-colour
description: An asserted hat owes its colour, from the closed vocabulary.
when:                              # condition over the fact and its one-hop neighborhood —
                                   #   the §10 operator grammar
  claim: { predicate: wearing, value: { in: [hat, cap, beanie] } }
owes:
  - field: hat_colour              # answer shape rides from the field's own declaration
```

- **Conditions are fact-first**: the fact's `id` (the §10 operator grammar over the living id; `equals`/`in` operands resolve through the lineage map (§4.1) so a rule survives merges and renames, while `glob`/`matches` match living ids as written), its `type`, its claims (predicate + value/object match), its roster, and its edge participation (`edge: { {edge-type}: {kind?, with?, target_type?} }` — the §4.4 `when` selector, generalized), composed with `all_of`/`any_of`/`none_of`. Identity exclusion is the idiom for perspective: a rule that owes something of *whoever hosts the appointment* excludes the graph's visiting subject with `none_of: [{id: {equals: …}}]` — data, visible in the rule, honest about whom it exempts. Conditions additionally carry the `domain:` fact axis and the `isa:` operator (§15.5).
- **Cross-fact conditions are one hop.** A condition MAY reach a fact's immediate neighbors: `related: { via: {kind}, edge?: …, where?: {condition}, exists?: true|false }`. `via` names a fact-reaching §12.1 traversal kind — `object` | `entity` | `wikilink` | `edge` (with `edge:` carrying the §4.4 selector to narrow which edges count; `roster` is deliberately not among them — roster rows target corpus records, never facts (§4.2), so a roster `via` could never hold and is malformed, not vacuous) — and the neighbor set is that hop, lineage-resolved, exactly as a scope evaluation would take it. `where` is this same condition grammar evaluated against each neighbor, **except `related:` itself — one hop is deliberate**; multi-hop reach is scope's business (§12.1), never a rule condition's. `exists: true` (the default) holds iff some neighbor matches `where` (or any neighbor exists, when `where` is omitted); `exists: false` holds iff none does. Missing-is-false throughout: a fact with no neighbors along `via` fails `exists: true` and passes `exists: false`. Deeper reach — conditions over a closure, aggregate counts — remains the named extension point, landing as amendment to this section, never a redesign: the rule-engine trajectory is intentional, and growth is grammar, not invention.
- **What a demand carries.** The owed field — and, riding along from that field's own declaration (§4.4, §4.5), its answer shape: a value kind, a closed `values:` vocabulary, or a relational `target` type. The demand surface returns demands **with their shapes attached**, so an authoring pass fills a constrained slot rather than free text. (Value-level completeness needs no rule at all: a `money` kind's `required` fields make the currency demand structural — rules cover the conditional cases.)
- **Filing is never denied.** A fact with unmet demands is a legitimate, visible state — the interpretations precedent applied to completeness. A demand is **open** (owed, unmet — frontier, never a validation error), **satisfied** (the demanded claim exists, having cleared the ordinary evidence discipline — demands direct attention and never lower the bar), or **blocked**.
- **Blocked is productive.** A demand unsatisfiable with current sources is declared so — an interpretation whose `needs` entry names the demand (`demand: {rule-id}` beside `action`/`why`, §7.2; the id is a declared `demands/` rule or a **named** expectation (`id:`, §4.4) — a positional `expectation:{type}[{i}]` display id is never a blocking target, and validation says so pointing at the one-line fix) — and that declaration *is* ingestion pressure: "no source attests the birth year" files the `capture`/`search` need naming what to chase. Demand-pull pointed at acquisition: the system asks the world for better sources, and an unsatisfiable demand is a good outcome, not a failure. Blocked state is **derived, never stored**: a demand is blocked while an open interpretation names it; capture lands, the ordinary worklist flags the interpretation, satisfaction re-derives.
- **Anti-churn is mechanical.** Open demands are frontier — `check` output is untouched. The surface returns them grouped per fact, deduplicated per rule firing, blocked state visible. A blocked demand leaves the hot set and does not re-fire while its interpretation stands; it resurfaces when the world changes — new evidence on the fact, or the rule amended (which, like an amended invariant, emits its migration worklist).
- **Honest retraction is the hallucination mitigation.** An authoring pass that cannot ground an answer declares the blocker instead of fabricating one; the constrained answer shape and the ordinary §13.2 gate do the rest. The system *wants* the feelers out — demands exist to provoke them; blocked is how an honest feeler retracts.
- **Grown organically**, like invariants: declare a demand rule when a real completeness class appears; a new rule lands as a visible diff, and its first evaluation is the review surface. Rules and their vocabulary register (§8).

The surfaces: **`ath ledger demands <fact-id>`** (and evaluation against a draft fact file, for mid-authoring use), the read surface's owner-plane demand endpoint, and the §7.4 work-list — all the same deterministic evaluation.

## 15. Ontology — the spine and the anchored domains

### 15.1 The two tiers and the spine

The ledger's vocabulary (§8) carries an ontological backbone. Every concept and edge type in use ultimately **extends** the **registered spine** — the BFO-2020 top-level ontology and the Common Core Ontologies mid-level, held by the instance as registered reference datasets (§15.2) — and vocabulary lives in exactly two tiers:

- **The shared tier** — the instance-general vocabulary: every type, predicate, schema, and registered term as this specification already defines them. Storage is unchanged (`schemas/{type}.yaml`, `VOCAB.md`); the tier gains extension chains into the spine (§15.3).
- **Domains** — concept-anchored vocabulary: a concept MAY carry an **`ontology:` block**, making it a **domain concept** that scopes vocabulary and membership to itself (§15.4).

Principles, each load-bearing:

- **One substrate.** A domain is a concept. Domain identity is concept identity — the slug is the namespace, unique by construction (§4.1), carried by the lineage map through merges and renames, addressable by wikilink and `ledger://` like everything else. There is no module registry, no parallel ontology tree, and no new identity grammar anywhere in this section.
- **A domain is a real thing.** A domain concept is an ordinary concept first (§4): a narrative universe, a franchise, a show, a system — something materialized because it was recognized, carrying its own claims and roster. A concept minted solely to house vocabulary is the bucket §4.2 prohibits; discipline-level vocabulary ("fiction", "automotive") belongs to the shared tier, never to an invented topic concept.
- **Organic, with promotion.** Vocabulary mints where evidence needs it (§8): domain-specific terms mint in their domain; what recurs across domains promotes to the shared tier. A domain that outgrows its first anchor re-seats to a better concept mechanically (§15.4). Nothing is pre-built.
- **Conformance is ISO/IEC 21838-1 Annex D.** Unique extension chains (D.2) compose transitively through the spine (D.3) and are demonstrated by a standard reasoner over the export (D.5.1 — §15.7). The chain declarations are data; the lint is graph traversal; the reasoner runs at check time, never at runtime.

### 15.2 The registered spine

The spine is **instance data, not distribution code**. Each spine source — BFO-2020 and the CCO release, per the adoption rulings — is a **reference dataset** (§6.5): its release bytes are an ordinary mirror artifact in the corpus (a terminal-contract record — capture provenance, content-addressed integrity, custody routes, and gc protection with no new machinery), registered in the instance config (Part I §2.3) with tag-keyed snapshots and a declared `latest:`, and marked **`spine: true`** — the flag that admits it as an extension-chain root. The distribution ships the **adapters** — the format knowledge for reading a BFO-2020 table set or a CCO release tree — and nothing else: which releases an instance trusts, at which bytes, is the instance's own declared, pinned, visible-diff state, updated independently of any tooling release.

- **Reference form.** Declarations reference spine terms as `{dataset}:{id}` — the registered dataset's name plus the term's native identity (`cco:ont00001017`) — or its **label** where the label is unique in the resolved release (`cco:Material Artifact`, `bfo:site`); tooling surfaces the resolved pair, and the derived form is an ordinary `ref://{dataset}/{id}` (§6.5). **A reference that does not resolve against the resolved release is a validation error** — never a warning: nothing human-checks an opaque IRI by eye, and a plausible fabricated reference is precisely the failure class this gate exists to stop. Where the mirror bytes are not locally materialized, resolution reports **honestly unverifiable**, never failure (the §6.5 idiom — CI holds the mirrors).
- **Always bare — one spine version per instance.** Extension chains resolve at each spine dataset's `latest` only; the per-citation `@{tag}` pin (§6.5) is deliberately not admitted in `extends:` — per-type pins would mix spine versions inside one ontology, which the conformance gate (§15.7) cannot make coherent. The instance-wide pin point is the registration itself: the tag names the release, the snapshot's artifact blake3 is the true pin.
- **Updating is a registration diff.** Register the new snapshot, bump `latest` — one visible config diff — and validation re-resolves every chain: a reference the new release no longer carries **errors** loudly; one resolving to a term the release marks deprecated **warns**; and the conformance gate (§15.7) re-runs against the new spine. A spine migration keeps both snapshots registered until its sweep completes.
- **Extend, never modify.** The spine's whole value is shared semantics — divergence belongs in the shared tier and the domains, as extensions. A deliberate fork remains possible and honest — it is a new registered snapshot whose mirror bytes and capture provenance say exactly what it is — but its cost (every interoperability dividend of a shared spine) is the forker's to carry, knowingly.

The distribution's templates carry the default registration shape (BFO-2020 + CCO, per the rulings); capturing the release bytes is an ordinary owner-gated capture, and registration follows it. An instance with no spine registered has no ontology layer yet — every `extends:` is frontier and the gate has nothing to run against; the layer activates by registration, exactly as the reference-dataset layer did (v17).

### 15.3 Extension chains — `extends:`

Every concept and edge type in use owes a chain into the spine, declared in its schema (§4.4) by the key **`extends:`** — exactly **one** parent:

- a spine **class**, for concept types (`extends: "cco:Organization"`);
- a spine **relation**, for edge types (relations, not categories, are what edges specialize);
- or **another declared type**, resolvable where the declaring type resolves (§15.4) — chains compose.

The chain is derived by following `extends:` upward. It MUST be acyclic and MUST terminate in the spine; exactly one parent per type is D.2(2a)'s "unique chain of is-a relations" as a lint rule. The D.2(2b) defined-class escape is deliberately deferred (Part I §9) until a real type needs it.

A **missing** `extends:` on an in-use type is **frontier**, never an error — surfaced on the work-list (§7.4) like every owed thing — and the v39 migration seeds chains for every type in use at landing, so the frontier is only ever a new mint awaiting its chain. A minimal schema (`type`, `description`, `extends:`) is legal and imposes no field validation: the chain declaration is earned structure's floor, not a gate on minting.

A predicate MAY declare `extends:` in its field declaration (§4.4), naming a spine relation or property — optional; an unextended predicate projects as an instance-local property (§15.7).

### 15.4 Domains — concept-anchored ontology

A concept MAY carry an **`ontology:` block**:

```jsonc
// facts/continuity/bsg-reimagined.json (excerpt)
{
  "id": "bsg-reimagined",
  "type": "continuity",            // resolves OUTSIDE this domain — see guards
  "name": "Battlestar Galactica (2003 continuity)",
  "ontology": {
    "commitment": "conditional",   // real (default) | conditional
    "imports": [],                 // other domain concepts; DAG, lineage-resolved
    "types": {
      "vessel": { "extends": "cco:Material Artifact", "description": "An in-universe craft." }
    }
  },
  "claims": [ /* ordinary claims about the property itself */ ]
}
```

- **Membership.** Any fact MAY carry a top-level **`domain:`** — a domain concept's id, resolved through the lineage map (§4.1) like every reference. Membership scopes vocabulary resolution and carries the domain's commitment.
- **Resolution is upward.** A member fact's types and predicates resolve in its domain's **import closure** (the domain, its imports, transitively) ∪ the shared tier ∪ the spine — nothing else. A fact with no `domain:` resolves in the shared tier ∪ spine alone. Reuse-before-minting (§8) applies across the whole resolution set. A name resolving ambiguously across the closure (two imported domains minting the same type) is a validation error — loud, resolved by rename or import restructuring, never by precedence.
- **Domain-minted types.** Declared in `ontology.types`, same grammar as the shared tier (`extends:` chains into the closure, the shared tier, or the spine; missing chain = frontier). A fact whose type is domain-minted MUST carry `domain:` naming a domain whose closure declares it. The directory layout is unchanged — `facts/{type}/{slug}.json`, type = directory name — and two domains minting the same type name coexist: ids stay globally unique, the `domain:` field selects the sense, `VOCAB.md` renders the qualified form (`vessel @ bsg-reimagined`). A domain type's operational schema (fields, expectations), when earned, lives at **`schemas/{domain-id}/{type}.yaml`** — the §4.4 grammar plus a `domain:` key that MUST equal the parent directory name.
- **No shadowing.** A domain MUST NOT mint a type or predicate name that resolves in the shared tier — the shared term is the reuse target; a genuinely divergent sense takes a distinct name, or the divergence promotes. Cross-domain reuse of a name is fine (disjoint scopes).
- **The economy default.** Prefer a shared-tier generic type plus `domain:` membership; mint a domain type sense only when the kind is genuinely domain-specific. (The precedent is Wikidata's two-tier threshold: per-work variation stays qualified claims; a version earns its own item only on distinctive features.) A shared type whose instances are meaningless without domain context MAY declare **`requires_domain: true`** in its schema — a fact of that type without `domain:` is then a validation error.
- **Commitment.** `real` (default) or **`conditional`** — ISO/IEC 21838-2 §4.9.3(b): the domain's members and minted vocabulary use the full machinery of the system with **no existence commitment**. The bracket is declared once, on the domain, wholesale; member facts never override it. It changes nothing inside the ledger — evidence discipline (§6) and the bar (§5.4) apply unchanged, because evidence always attested what artifacts state and depict, never that a claim's subject exists — and it binds at the edges: presentation renders conditional content as depiction, never as world-fact (§12), and the export never asserts it (§15.7). Claims from real facts to conditional facts (a portrayal, an appearance, a depiction) are ordinary out-of-universe claims about the fiction — always legitimate.
- **Guards**, each validated (§13.1):
  - a domain concept's own `type` — and its own `domain:`, if any — MUST resolve outside its own import closure (no self-anchoring);
  - `imports` name domain concepts only and form a DAG (no cycles), lineage-resolved;
  - `commitment` is one of `real | conditional`.
- **Re-seating.** Moving a domain to a better concept — the first work to the continuity that outgrew it — is a mechanical remap: the `ontology:` block moves, member `domain:` fields re-point, `schemas/{domain-id}/` renames, and the pass emits the migration worklist (§11's amended-invariant shape). Where the old domain concept itself merges or renames, the lineage map already carries every reference, `domain:` fields included. Domains are grown at the leaf and promoted when reality proves the recurrence — never designed upfront.

### 15.5 Condition-grammar growth

The shared operator grammar (§10) gains, everywhere it runs — harvest `match`, invariant `applies_to`, demand and expectation `when`, scope seeds (§12.1):

- **The `domain:` fact axis** — operators over the fact's domain membership, `equals`/`in` operands lineage-resolved exactly as `id:` operands are (§14).
- **The `isa:` operator on `type:`** — matches when the fact's type equals the operand **or reaches it through `extends:` chains** (transitive closure over the declared DAG — deterministic, datalog-class, no reasoner). The operand names a shared-tier type or a spine class (label or opaque id). The existing operators are **unchanged**: `equals`/`in`/`glob`/`matches` stay literal — subsumption matching is opt-in by operator, never a silent redefinition of rules already deployed.

Scope evaluation (§12.1) gains the same two seed axes, plus a **commitment parameter**: include or exclude conditional-domain facts (default include, carried with their bracket visible).

### 15.6 Correspondence across domains

- **No cross-domain merge.** The lineage map's merge is **within-domain identity** — two mints that should have been one entity from the start. Across domains, and categorically across differing commitment, correspondence is **claims, never merges**: typed, evidence-bearing, graded, revisable. (The grounds are SKOS's own: merged resources are interchangeable in every statement, and separately-governed, separately-committed scopes are precisely where that must not happen. Merging a conditional concept into a real one is a category error outright.)
- **Hub-and-spoke.** When one thing has many domain-specific versions — a character across continuities — version concepts link **hub-ward** to one central concept, one claim per version, never pairwise (n links, not n²). The hub is minted at the second version, per the organic rule; the reading is the librarians' ladder — hub at work level, versions at expression level. Cross-spoke links exist only where a work itself asserts the connection (a crossover), as ordinary evidenced claims.
- **The version threshold.** A version earns its own concept only when it has distinctive features; mere per-work variation stays qualified claims on the one concept. The correspondence predicates (`version_of` and kin) are shared-tier vocabulary, minted organically when the first hub is.

### 15.7 The export projection

**`ath ledger export`** — a one-way, deterministic, regenerable projection of the fact graph into RDF. The ledger's JSON is the source of truth — the system's intermediate representation — and is **not constrained by the limits of the projection**: IR-side verification (§13, §11, §14) is the authority; the export carries what the target can express and no consumer round-trips it. RDF is how the product speaks, never how the ledger thinks.

- **Plane-projected — the wall applies.** An export computes for a grant set (Part I §5.1): the **owner plane** (the default — local artifacts, the conformance gate) or, explicitly, the **public plane** or a declared audience plane. On any plane but the owner's, the §12 publication filter is pre-applied, fail closed: private-backed claims, the ids of fully-private fact files, evidence that resolves only privately, and the `ontology:` declarations of domain concepts not visible to the grant set are never emitted. An export handed beyond the owner is a publication; the plane — not the recipient's care — is the wall.
- **Target and shape.** The projection targets **RDF 1.2** — the triple-term + `rdf:reifies` "triple annotation" pattern, whose non-assertion semantics are normative in the target itself. Every claim exports as a **reifier** carrying its status, `asof`, `period`, qualifiers, and evidence (PROV-O derivation to the anchored `corpus://`/`ref://` URIs; quoted entries carry quotation-grade derivation). The tooling pins the dated editions of the target specifications it implements.
- **The assertion map** (normative). `confirmed`, `provisional`, and `inferred` claims **assert** their triple and annotate it; `reported`, `disputed`, and `conflicting` claims are **described, never asserted** — reifier and triple term only. The line is principled: the first three are the ledger asserting the world is so (however graded); the last three are assertions *about* assertions — a voice's testimony, a standing dispute, source disagreement. Presence claims (§5.5) have no triple and export as reifier-only descriptions carrying their presence marker. **Conditional-domain claims are never asserted on any plane**, whatever their status — the commitment bracket, expressed in the target's own non-assertion semantics. Interpretations are never exported at all.
- **Vocabulary mapping.** Concepts and edges export as OWL **individuals**, never classes. Types export as classes subclassed per their `extends:` chains into the registered spine. The record↔bytes joint is generic dependence (the spine's own relation — no intermediate pattern-individuals the ledger cannot address). The artifact roster projects as IAO aboutness (the record is about the concept; quoted evidence entries as mention-grade). The lineage map exports as the deprecation pattern — retired IRI kept, deprecated, equivalence to the survivor. Invariants export as SHACL shapes **where the target expresses them** — a partial projection for interchange; the IR engine remains the authority (open-world OWL cannot state them, and no reasoner is ever consulted about instance data at runtime).
- **The conformance gate** (ISO/IEC 21838-1 Annex D.5.1). Validation includes the gate: where the verifying environment provides a standard OWL 2 reasoner, it MUST demonstrate that the owner-plane export combined with the registered spine (its mirrors materialized) is consistent, and the spine logically interpretable in it; where the environment cannot, the gate reports **honestly unverifiable**, never a silent pass (the §13.2 idiom — CI provides the reasoner). The gate runs over export artifacts at check time — never in any authoring or query path. The reasoner is implementation detail this specification never names.
- **Reproducibility.** Every export stamps the §12 tuple — specification version, instance commit, the spine snapshot bindings (resolved tag + mirror-artifact blake3, §6.5), plane — so a consumer pinning an export pins what produced it.

### 15.8 Worked sketch (non-normative)

The fiction pattern, end to end, in the instance's idiom. The continuity concept anchors a conditional domain (its own type, `continuity`, resolves in the shared tier — media vocabulary extending the spine). The character rides the **shared** `character` type (economy default; the schema declares `requires_domain: true`) with membership selecting the universe; only `vessel` is domain-minted, because no shared kind fits. Evidence discipline is unchanged throughout — the in-universe claim anchors a time-coded quote in a real record, exactly like any claim:

```jsonc
// facts/character/william-adama.json
{
  "id": "william-adama", "type": "character", "domain": "bsg-reimagined",
  "name": "William Adama",
  "sources": { "s1": { "record": "<miniseries-pt1 blake3>" } },
  "claims": [{
    "id": "william-adama:commands", "predicate": "commands", "object": "galactica",
    "status": "provisional",
    "evidence": [{ "source": "s1", "anchor": "time_range=41:05-41:12",
                   "quote": "This is the Commander.", "kind": "direct" }]
  }]
}
```

`galactica` is a `vessel` fact carrying `domain: "bsg-reimagined"`. Edward James Olmos is a real `person`; his `portrays → william-adama` claim is an ordinary out-of-universe claim and exports asserted. Adama's `commands` claim exports described-never-asserted (conditional domain), whatever its rung. A second continuity arriving later mints its own membership and, at that moment, the hub concept and its `version_of` spokes (§15.6) — and if the first domain's anchor proves too narrow (a film that grew into a franchise), the domain re-seats (§15.4) without an id changing anywhere.

## Appendix A: Worked example (non-normative)

One concept carrying a public claim and a private-backed claim (one file — sensitivity is derived, §6.4), an artifact roster, and a claim-shaped hypothesis with `proposes`:

```jsonc
// ledger/facts/vehicle/pontiac-g8.json
{
  "id": "pontiac-g8", "type": "vehicle", "name": "Pontiac G8",
  "artifacts": [
    { "uri": "corpus://3a71…", "role": "documents", "note": "service manual" }   // rosters keep direct URIs (§6.1)
  ],
  "sources": {
    "s1": { "record": "3a71…<64hex>", "verified": { "touch": "corpus.compile@0.1.0+claude-sonnet-5", "at": "2026-07-11" } },
    "s2": { "record": "9c02…<64hex>" },
    "s3": { "record": "55ab…<64hex>" }
  },
  "claims": [{
    "id": "pontiac-g8:platform", "predicate": "platform", "object": "gm-zeta",
    "status": "confirmed", "asof": "2026-06-30",
    "evidence": [
      { "source": "s1", "anchor": "el=42", "quote": "…built on GM's Zeta platform…", "kind": "authoritative" },
      { "source": "s2", "anchor": "page=3", "kind": "direct" }
    ]
  },
  {
    // 55ab…'s record derives private tenancy → this claim is private-backed (§6.4);
    // public-facing consumers exclude it under the consumption contract (§12)
    "id": "pontiac-g8:owned-by", "predicate": "owned_by", "object": "steven-rahn",
    "status": "confirmed", "asof": "2026-05-12",
    "evidence": [{ "source": "s3", "anchor": "page=1", "quote": "…", "kind": "authoritative", "note": "bill of sale" }]
  }]
}
```

```jsonc
// ledger/interpretations/base-v6-transmission-is-5l40e.json
{
  "id": "base-v6-transmission-is-5l40e", "kind": "hypothesis",
  "about": ["pontiac-g8"], "confidence": "likely",
  "statement": "The base V6's automatic is the 5L40-E.",
  "based_on": ["corpus://71fe…?el=18"],
  "proposes": {
    "id": "pontiac-g8:base-v6-transmission", "predicate": "transmission",
    "object": "5l40e", "qualifiers": { "applies_to": "base-v6" },
    "evidence": [{ "uri": "corpus://71fe…?el=18", "kind": "incidental" }]
  },
  "would_resolve": ["a service-manual spec table naming the V6 transmission"],
  "status": "open", "asof": "2026-07-02"
}
```
