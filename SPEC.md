# Factory Commits v0.1 (draft)

Factory Commits records, in git, how a change was produced and verified. A repository that follows it, with its proofs in git notes, can answer from `git` alone: *which commits on `main` landed without the required proof, and what verified each of the others?*

> **Draft.** Breaking changes are allowed until 1.0. URIs under `https://os-factory.dev/` are provisional and may change before 1.0.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## 1. Terms

| Term | Meaning |
|---|---|
| **Work unit** | The reason a change exists: an issue, ticket, incident or request. Identified by an opaque id and an optional source (`github`, `linear`, …). |
| **Factory run** | One execution of verification stages against one git tree. Identified by a run id unique within the repository. |
| **Stage** | One named check inside a run (`typecheck`, `unit`, `browser-e2e`, …). |
| **Policy** | The rule deciding which stages are required. v0.1 records which policy applied; it does not standardize a policy language. |
| **Statement** | An [in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) whose predicate is a `factory-run` (§4). |
| **Envelope** | A [DSSE](https://github.com/secure-systems-lab/dsse) envelope carrying a statement, signed or not. |
| **Producer** | A tool that creates statements and writes them to git (a harness, a CI job, a script). |
| **Verifier** | A tool that checks proofs (§9). |
| **Proof store** | Where note documents are kept and looked up by commit: the notes ref `refs/notes/factory` (the default), or another store such as a hosted service (§7.4). |
| **Gate** | The process that verifies the commit landing on the protected branch and is the only writer of notes there (§8). |

## 2. Design rules

1. **The tree is the subject.** A statement names the git tree it verified. Squash, rebase and amend often keep the tree, so the proof survives them. The commit is bound by where the note is attached.
2. **Proof attaches after the commit.** A statement about commit X cannot live inside X, because its content would change X's id. Proof lives in git notes by default, or in another proof store (§7.4).
3. **A trailer is a claim; a signature is accountability.** Trailers are written by the author or agent and are untrusted on their own. A signature proves that a statement was not changed after signing and which key signed it, so only holders of that key can forge it. It does not prove that the stages ran, nor that a person approved it (§11.1).
4. **Git holds the ledger, not the data.** Statements and summaries go in git, or in a proof store that returns the same documents (§7.4). Logs, screenshots and traces stay elsewhere, referenced by digest.
5. **Reuse before invent.** Only the `factory-run` predicate, the trailer names and the note layout are new.

## 3. Commit trailers (L0)

Trailers are standard [git trailers](https://git-scm.com/docs/git-interpret-trailers) at the end of the commit message. All are OPTIONAL. A producer that writes them MUST use this grammar:

| Trailer | Grammar | Example |
|---|---|---|
| `Work-Unit` | `[<source>:]<id>` | `Work-Unit: github:416` |
| `Factory-Run` | `<run-id>[; trace=<32 lowercase hex>]` | `Factory-Run: 01JD4X7Q; trace=4bf92f3577b34da6a3ce929d0e0e4736` |
| `Factory-Policy` | `<policy-id>[@<version>]` | `Factory-Policy: default@3` |
| `Factory-Agent` | `<name>[/<version>][; model=<model>]` | `Factory-Agent: claude-code/2.1; model=claude-opus-5-5` |
| `Factory-Attestation` | `sha256:<64 lowercase hex>` | `Factory-Attestation: sha256:9f2c…` |

- `<source>` matches `[a-z0-9][a-z0-9-]*`. When a `Work-Unit` value contains `:`, everything before the first `:` is the source.
- `<id>`, `<run-id>`, `<policy-id>`, `<name>` and `<model>` contain no whitespace and no `;`.
- `Factory-Attestation` is the statement digest (§5.2) of a statement whose subject tree equals the commit's tree.
- A commit MAY carry several `Work-Unit` trailers. It SHOULD carry at most one of each other trailer.
- Trailer names are matched case-insensitively, as git does. Values are parsed strictly as written above (`; trace=` with one space).
- In `Factory-Agent`, `<name>` ends at the first `/`. In `Factory-Policy`, `<policy-id>` ends at the first `@`. In `Work-Unit`, the `<id>` after the source MAY contain `:`.

## 4. The `factory-run` predicate

Predicate type: `https://os-factory.dev/factory-commits/factory-run/v0.1`

Schema: [`schemas/factory-run.predicate.schema.json`](schemas/factory-run.predicate.schema.json). Example: [`schemas/examples/factory-run.statement.json`](schemas/examples/factory-run.statement.json).

### 4.1 Statement

```json
{
  "_type": "https://in-toto.io/Statement/v1",
  "subject": [{ "name": "git+https://github.com/acme/app", "digest": { "gitTree": "<40 or 64 hex>" } }],
  "predicateType": "https://os-factory.dev/factory-commits/factory-run/v0.1",
  "predicate": { "…": "§4.2" }
}
```

- `subject` MUST contain exactly one entry.
- `subject[0].digest.gitTree` is REQUIRED: the tree hash the run verified.
- `subject[0].digest.gitCommit` is OPTIONAL. Producers that build the statement before the commit exists omit it.
- `subject[0].name` SHOULD be `git+<repository URL>` with credentials removed. When there is no remote, or the remote is a filesystem path or `file://` URL, it MUST be `git+local` (a local path would violate §6). An scp-style remote `user@host:path` is written `ssh://host/path`.

### 4.2 Predicate fields

| Field | Req. | Meaning |
|---|---|---|
| `run.id` | MUST | Factory run id. Equals the `Factory-Run` trailer value without parameters |
| `run.startedOn`, `run.finishedOn` | SHOULD | RFC 3339 timestamps |
| `workUnit.id` | SHOULD | Work unit id. Equals the `Work-Unit` trailer's `<id>` |
| `workUnit.source` | MAY | Work unit source |
| `workUnit.attemptId` | MAY | Producer-specific attempt id |
| `workUnit.url`, `workUnit.title` | MAY | Privacy-sensitive (§6) |
| `policy.id` | SHOULD | Policy id |
| `policy.version`, `policy.digest` | MAY | Version string and/or `{ "sha256": … }` of the policy file |
| `policy.required` | MUST | Ids of the stages the policy required. MAY be empty |
| `stages[]` | MUST | Stages that ran or were deliberately skipped |
| `stages[].id` | MUST | Stage id, unique in the run |
| `stages[].status` | MUST | `passed`, `failed`, `error` or `skipped` |
| `stages[].addedBy` | SHOULD | `policy` (required by policy) or `agent` (added beyond policy) |
| `stages[].kind` | MAY | Free-form category, e.g. `build`, `test`, `verify` |
| `stages[].durationMs` | MAY | Non-negative integer |
| `stages[].artifacts[]` | MAY | `{ "name", "digest": { "sha256" }, "uri"? }`. The digest is the proof; the uri is a hint |
| `verdict` | MUST | `pass` or `fail` (§4.3) |
| `producer.name`, `producer.version` | MUST | The tool that built the statement, e.g. `har` / `2.0.0` |
| `agent.name`, `agent.version`, `agent.model` | MAY | The coding agent that made the change |
| `environment.trust` | MUST | `self-reported` (the agent that made the change could have altered the run or the statement, e.g. on a developer machine) or `independent` (the run and its signing key are out of that agent's reach). Producers MUST write `self-reported` unless both conditions hold. The field is written by the producer, so it is a claim, not evidence (§11.1) |
| `environment.executor` | MAY | e.g. `local`, `github-actions` |
| `telemetry.traceId`, `telemetry.spanId` | MAY | OTel ids of the run span ([telemetry profile](profiles/telemetry.md)) |
| `change.base`, `change.patchId` | MAY | The base commit the change was made on and its change id, so the run can be carried across a rebase ([extensions/carried-proof.md](extensions/carried-proof.md#3-recording-the-change-id-in-factory-run)) |

Unknown fields MUST be ignored by verifiers. Producers MAY add fields under `extensions.<reverse-dns or URL>`.

### 4.3 Verdict rule

`verdict` MUST be `pass` if and only if every id in `policy.required` appears in `stages` with `status: passed`. A verifier MUST recompute the verdict and reject a statement whose `verdict` disagrees.

## 5. Envelopes and digests

### 5.1 Envelope

A statement is stored in a DSSE envelope with `payloadType: "application/vnd.in-toto+json"` and `payload` the base64 of the statement's UTF-8 JSON bytes. `signatures` MAY be empty (an unsigned envelope, level L1).

### 5.2 Statement digest

The **statement digest** is `sha256:` followed by the lowercase hex SHA-256 of the decoded `payload` bytes. It identifies the statement independently of its signatures: adding a signature never changes it. The `Factory-Attestation` trailer, the note's `attestations[].digest` and the telemetry attribute `factory.attestation.digest` all carry this value.

Producers MUST NOT re-serialize a payload after computing its digest. Verifiers MUST hash the payload bytes as stored.

### 5.3 Signatures (L2)

v0.1 defines one signature scheme that needs nothing beyond git's own tooling:

- **`ssh`:** `sig` is the base64 encoding of the armored output of `ssh-keygen -Y sign -n factory-commits -f <key>` over the DSSE pre-authentication encoding (PAE) of the envelope; `keyid` is the signer principal. Verify with `ssh-keygen -Y verify -n factory-commits -I <principal> -f <allowed_signers>` over the same PAE bytes.

Other schemes (Sigstore keyless for CI) are extensions. When the verifier is given trusted signers:

- a signature whose key is not among the trusted signers, or whose scheme it cannot check, is reported as **unverified** (`SIGNATURE_UNVERIFIED`, informational), never as valid;
- a signature from a trusted key that fails verification is **invalid** (`SIGNATURE_INVALID`).

Without trusted signers, signatures are not checked and nothing is reported about them.

## 6. Privacy

History is permanent and often public.

- Statements, notes and trailers MUST NOT contain prompts, transcripts, file contents, diffs, secrets, credentials, email addresses or absolute local file paths.
- `workUnit.url`, `workUnit.title`, artifact `uri`s and `agent.model` MAY be omitted. Producers SHOULD make them opt-in for public repositories.
- Cost and token counts are not part of the predicate. Producers MAY put them in the note `summary` (§7.2) as opt-in.

## 7. Notes and proof stores (L1)

### 7.1 Ref and placement

Proofs live in the notes ref **`refs/notes/factory`**. The note attached to a commit holds every envelope that applies to that commit. A producer MUST add a `factory-run` statement only to the note of a commit whose tree equals its `gitTree` (and whose id equals its `gitCommit`, when present). Merge statements written by a gate ([extensions/merge-gate.md](extensions/merge-gate.md)) and carried proofs ([extensions/carried-proof.md](extensions/carried-proof.md)) are other predicate types: verifiers that don't implement those extensions report them as `PREDICATE_UNKNOWN` and ignore them for L1 and L2.

Producers SHOULD configure, once per clone:

```sh
git config --add remote.origin.fetch '+refs/notes/factory:refs/notes/remotes/origin/factory'
git config notes.rewriteRef refs/notes/factory   # keep notes across rebase / amend
```

With `notes.rewriteRef`, git copies a commit's note onto the commit that replaces it (amend, rebase). When the rewrite keeps the tree, the copied statements still apply, unless they name the old commit in `gitCommit`. When it changes the tree, as a rebase onto a base that moved does, the copied statements describe the old tree. The note keeps them (§7.2), and the producer re-verifies the new tree or carries the proof ([extensions/carried-proof.md](extensions/carried-proof.md)). Verifiers report a statement for another tree or commit (`TREE_MISMATCH`, `COMMIT_MISMATCH`) and skip it (§9): it never counts toward a level and does not fail the commit on its own.

A fetch SHOULD NOT write the remote's notes straight into the local `refs/notes/factory`: a forced refspec such as `+refs/notes/factory:refs/notes/factory` replaces local notes that were not pushed yet. Fetch them into a tracking ref, as above, and merge it into `refs/notes/factory`. Where both sides hold a different note for the same commit, the merged note is the two documents combined under the rules of §7.2 (attestations de-duplicated by `digest`, signatures added, none dropped); a line-based merge such as `git notes merge -s cat_sort_uniq` does not produce valid JSON. Verifiers read the local `refs/notes/factory`, not tracking refs (§9), so a reader merges fetched notes before verifying. `git factory sync` does the fetch, the merge and the push.

### 7.2 Note document

A note is one UTF-8 JSON object. Schema: [`schemas/note.schema.json`](schemas/note.schema.json).

```json
{
  "type": "https://os-factory.dev/factory-commits/note/v0.1",
  "attestations": [
    { "predicateType": "https://os-factory.dev/factory-commits/factory-run/v0.1",
      "digest": "sha256:…",
      "envelope": { "payloadType": "application/vnd.in-toto+json", "payload": "…", "signatures": [] } }
  ],
  "summary": { "verdict": "pass" }
}
```

- `attestations[].digest` MUST equal the statement digest of its envelope.
- Writers MUST read the existing note, append new attestations, de-duplicate by `digest`, and write the result. They MUST NOT drop attestations they did not create.
- When an entry with the same `digest` already exists, writers MUST add to its envelope any signatures not already present, so signing an existing statement raises it to L2.
- `summary` is OPTIONAL and untrusted: a convenience for humans and dashboards.

### 7.3 Single writer on shared branches

Only the gate (§8) SHOULD push `refs/notes/factory` to a shared remote. Local producers write notes for their own commits. Proofs reach the gate through the pull request, CI artifacts, a proof store (§7.4) or the gate re-running the stages.

### 7.4 Other proof stores

`refs/notes/factory` is the default proof store, and every verifier MUST support it. A team MAY keep its proofs in another proof store instead, or as well: for example a hosted service, so that proofs are not added to the repository's refs.

A proof store other than the notes ref:

- MUST return, given a repository and a commit id, the note document (§7.2) for that commit, or nothing. The document is the same JSON object a note would hold: the envelopes as written, unchanged.
- MUST follow the §7.2 writer rules: append, de-duplicate by `digest`, add signatures, never drop an attestation it did not create.
- is subject to §6 like the notes ref.

v0.1 does not standardize the store's API, only what a lookup returns.

A verifier MAY be configured with other proof stores. It then reads the note document for `C` from each of them and from `refs/notes/factory`, combines them under the §7.2 rules, and runs §9 on the result. It MUST check every attestation itself. A store's own verdict, level or summary is untrusted, like a note's `summary`: a store is a transport, not a signer. Who can forge a proof in a store is covered in §11.1.

Proofs kept only outside git are lost if the store goes away. A `Factory-Attestation` trailer still pins the statement digest in the commit, so an envelope exported from the store, for example to `refs/notes/factory`, can be checked again later. A team that needs its history to be self-contained SHOULD export its proofs to the notes ref.

## 8. Levels

| Level | Name | A commit is at this level when… |
|---|---|---|
| **L0** | Linked | It has a well-formed `Work-Unit` or `Factory-Run` trailer |
| **L1** | Recorded | Its note document (§7.2, §7.4) holds a valid statement whose subject tree equals the commit's tree, with verdict `pass` |
| **L2** | Signed | L1, and that envelope has at least one signature valid for a trusted signer |
| **L3** | Gated | L2, and a statement from a trusted gate binds the merged commit (see [extensions/merge-gate.md](extensions/merge-gate.md)) |

L2 means the statement was signed with a trusted key, so only a holder of that key could have written it. For a `self-reported` statement it does not prove that the stages ran (§11.1).

Levels are reported per commit. A repository's level for a range is the lowest level of its commits. L1 does not require L0 (trailers are optional). Problems are reported alongside the level and do not change it; a verifier fails a commit that has problems or is below the required level. Some problems are **informational** and do not fail a commit on their own: `PREDICATE_UNKNOWN` (a predicate type the verifier does not implement), `SIGNATURE_UNVERIFIED` (§5.3), and `TREE_MISMATCH` and `COMMIT_MISMATCH` (a statement about another tree or commit, such as one `notes.rewriteRef` copied, §7.1). The attestations they are reported for never count toward L1 or L2, so a commit whose note holds only such attestations stays below L1.

## 9. Verification procedure

Given a commit `C` with tree `T`:

1. Parse trailers. A malformed factory trailer is a **problem**. Record whether `C` reaches L0.
2. Read the note on `C` in `refs/notes/factory`, and from any other proof store the verifier is configured with, combining them under the §7.2 rules (§7.4). If there is none, stop at L0 (or "none").
3. Validate the note against the schema. For each attestation:
   1. Recompute the statement digest from the envelope payload. It MUST equal `digest`.
   2. Decode the statement and validate it. `predicateType` MUST be recognized; other predicate types are reported and skipped.
   3. `subject[0].digest.gitTree` MUST equal `T`. If `gitCommit` is present, it MUST equal `C`. Otherwise the statement is about another tree or commit: it is reported (informational, §8) and skipped.
   4. Recompute the verdict (§4.3).

   Each attestation reports at most one problem: the first failing check in this order (base64 decode, digest, payload type and JSON, predicate type, statement schema, tree, commit, verdict).
4. `C` is L1 if at least one attestation passes step 3 with verdict `pass`.
5. If trusted signers are configured, check signatures (§5.3). `C` is L2 if a passing attestation carries a valid trusted signature.
6. If `C` has a `Factory-Attestation` trailer, its value MUST equal the digest of an attestation in the note. Otherwise it's a problem.

A repository audit is this procedure over `git rev-list` of a range.

## 10. Conformance

An implementation conforms to v0.1 when it produces the expected results for every case in [`test-vectors/`](test-vectors/), run with [`conformance/`](conformance/). Producers MUST emit statements and notes that validate against the schemas. Verifiers MUST report the same level and problem codes as the test vectors.

## 11. Limitations

This section is informative. It describes what v0.1 does not guarantee and the mitigations a team may adopt. None of them is required.

### 11.1 Self-reported proofs

Most statements are produced on the developer's machine, where the coding agent usually runs as the developer, with no sandbox. Such an agent can read any key the developer can and run any producer. It can write and sign a statement for stages that never ran, or change a result before it is signed. v0.1 does not prevent this.

**What a signature proves.** A valid signature proves that the statement was not changed after signing, and that it was signed by a holder of a trusted key. Its value is in narrowing who can forge a proof:

| Proof | Who can forge it |
|---|---|
| L1, unsigned | Anyone who can write the proof store. For `refs/notes/factory`: any process on a clone, or anyone allowed to push the notes ref. For another store (§7.4): its operator and anyone it accepts writes from |
| L2, `self-reported` | Anyone who can use the signing key, which includes an agent running as the developer |
| L2, from an independent signer | Only the independent runner, as long as its key is out of the agents' reach |

**What a signature does not prove.**

- That the stages ran, or ran on the tree they name. The signer signs the statement the producer gives it.
- That a person read or approved the statement. A key the agent can use signs whatever the agent asks it to.
- That the producer was honest about `environment.trust`. The field is inside the signed statement, so the signature only proves who wrote it.
- When it was signed. `run.startedOn` and `run.finishedOn` are written by the producer, and v0.1 has no timestamping, transparency log or key revocation.

A signature on a `self-reported` statement therefore establishes accountability, not evidence. The key's owner answers for the proof, as they do for a signed commit and for the code their agent wrote, whether or not they saw it being signed.

**Where enforcement happens.** Nothing on the developer's machine enforces a proof. A pre-commit hook or a local check is a convenience: `git commit --no-verify` skips it, and an agent can edit or remove it. A proof is enforced only where the agent cannot reach, by a gate (§8) that verifies the commit before it lands on the protected branch and refuses it below the required level. How much a team trusts that gate's decision depends on which proofs it accepts: self-reported proofs, proofs re-checked by spot checks, or only proofs from an independent signer.

Possible mitigations:

- **Touch-to-sign key.** A hardware-backed ssh key that needs a physical touch for each signature (for example `ed25519-sk`). `ssh-keygen -Y sign` already supports these keys, so §5.3 is unchanged. An agent cannot sign without the developer, so each signature shows that a person was present. It does not show that the run was honest: the developer touches the key for whatever statement the producer prepared. Use a key dedicated to factory signing, so that a touch requested for this purpose cannot be mistaken for a commit signature or an ssh login.
- **Spot checks.** A runner the agent does not control re-runs the required stages on a random sample of trees that have `self-reported` proofs and compares the verdicts. A mismatch is evidence of a false proof, and the signature tells you whose key made it.
- **Independent runner.** A runner the agent does not control produces `independent` statements, signed with a key kept apart from developer keys. Because `environment.trust` is written by the producer, a verifier that requires `independent` must also check that the signer is one of the independent signers. A later version may standardize that check.

### 11.2 The merged tree may be untested

When the base branch moves after a run, the commit that lands has a tree no run verified. A gate MUST NOT reuse a proof for a different tree ([extensions/merge-gate.md](extensions/merge-gate.md)), so the merged commit stays below L1.

Possible mitigations:

- **Up-to-date branches.** Require the branch to be up to date before merging. The producer re-runs on the rebased tree, and a squash or rebase merge then lands that exact tree.
- **Merge queue.** A queue builds the commit that will land, and a producer verifies it before it lands.
- **Gate re-run.** The gate re-runs the required stages on the merged tree.
- **Carried proof.** For a rebase that keeps the change identical (same change id), a producer records a carried proof instead of re-running ([extensions/carried-proof.md](extensions/carried-proof.md)). A verifier accepts it only when the repository opts in, and reports it as carried L1. It doesn't make the new combination tested: it records that the change is the one that passed.

### 11.3 Test quality

A statement records that the required stages ran on a tree and passed. It does not say whether those stages check the right things. The agent that made a change may also have written or weakened its tests. Judging test quality is out of scope.

A team that wants that judgment can add a stage for it, such as a `review` stage run by a reviewing agent or a person, and list it in `policy.required`. It is then recorded and enforced like any other stage.

## Appendix: telemetry

How OpenTelemetry data correlates with proofs is defined in the [telemetry profile](profiles/telemetry.md). A verifier never needs telemetry.
