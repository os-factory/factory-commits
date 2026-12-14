# Extension: carried proof across a rebase, v0.1 draft

A `factory-run` statement binds one exact tree (SPEC §2, §8). Rebasing a branch onto a base that moved produces new trees, so every rebased commit loses its proof, even when the change itself is identical. For a stack of N pull requests, one sync means N full re-runs before a required proof check is green again.

This extension adds an explicit, opt-in claim: *tree T2 is the change that was verified in tree T1, replayed onto a new base*. It never turns into a plain L1. A verifier accepts it only when asked to, and reports it as its own case.

> **What a carried proof does not prove.** The change was verified on its old base. The combination of the change with the new base was never run (SPEC §11.2). A carried proof only says that the change is the same, byte for byte, as one that passed. Whether that is enough is a policy decision for the repository, which is why acceptance is off by default.

## 1. Change id

The **change id** of a commit `C` against a base commit `B` is the first field of:

```sh
git diff --no-color --no-ext-diff --no-textconv --no-renames --full-index --binary \
         --diff-algorithm=myers --src-prefix=a/ --dst-prefix=b/ --no-relative B C \
  | git patch-id --verbatim
```

The flags pin every setting that changes the diff text (user config, rename detection, prefixes, algorithm). `--verbatim` keeps whitespace, so a change that differs only in whitespace has a different id. Binary changes are covered by `--binary`.

A rebase without conflicts keeps the change id: line numbers and `index` lines do not count. A conflict resolution, or a moved base that touches the change's context lines, changes it, and the proof cannot be carried.

When `B` and `C` have the same tree, the diff is empty and there is no change id. Nothing can be carried.

## 2. The `carried-run` predicate

Predicate type: `https://os-factory.dev/factory-commits/carried-run/v0.1`

Schemas: [`schemas/carried-run.predicate.schema.json`](../schemas/carried-run.predicate.schema.json), [`schemas/carried-run.statement.schema.json`](../schemas/carried-run.statement.schema.json).

The statement follows SPEC §4.1: one subject, `gitTree` REQUIRED (the rebased tree T2), `gitCommit` OPTIONAL (the rebased commit).

| Field | Req. | Meaning |
|---|---|---|
| `original.commit` | MUST | The commit the original proof was attached to (C1) |
| `original.base` | MUST | The base the change id of C1 is computed against (B1) |
| `original.attestation` | MUST | The original `factory-run` note entry, copied as stored: `{ predicateType, digest, envelope }` |
| `base` | MUST | The base of the rebased commit (B2) |
| `patchId` | MUST | The change id (§1). Equal for `B1..C1` and `B2..C2` |
| `producer.name`, `producer.version` | MUST | The tool that wrote the carried statement |
| `carriedOn` | MAY | RFC 3339 timestamp |

Embedding the original envelope makes the carried statement self-contained: a server-side rebase (GitHub "Update branch", `gh stack sync`) copies no notes, and the old commits are often missing from a CI clone.

`original.attestation` MUST hold a `factory-run` statement, never another `carried-run`. A proof carried a second time points at the same root: the change id doesn't change across patch-identical rebases, so a chain flattens to one hop.

A note holding a `carried-run` statement goes on the rebased commit. Its subject tree equals that commit's tree, so the placement rule of SPEC §7.1 holds. Verifiers that don't implement this extension report it as `PREDICATE_UNKNOWN` and ignore it, so a carried proof never raises the level of a commit for them.

## 3. Recording the change id in `factory-run`

A `factory-run` predicate MAY carry `change`:

```json
"change": { "base": "<commit sha>", "patchId": "<change id>" }
```

It says the run's tree is `base` plus the change with id `patchId` (§1). Producers SHOULD fill it when they know the base, for example the merge base with the branch the change targets. It lets a verifier check a carry when the original commit is no longer in the repository (§5, step 8).

## 4. Writer

A writer (for example `git factory carry`, see [CLI.md](../packages/factory-proof/CLI.md#git-factory-carry)) is given the original commit C1, the rebased commit C2, and the bases B1 and B2. It MUST refuse when:

- C1 has no `factory-run` statement that passes SPEC §9 step 3 with verdict `pass` (a carried proof on C1 that passes §5 is accepted instead, and its `original` is reused);
- B1 is not an ancestor of C1, or B2 is not an ancestor of C2;
- the change id of `B1..C1` differs from the change id of `B2..C2`, or there is none.

Writers SHOULD record bases that are merge bases with the branch the change targets, so the change id covers the whole change and not only its last commit.

## 5. Verifying a carried proof

Acceptance is opt-in: a verifier MUST NOT accept a `carried-run` statement unless asked to (for example `git factory verify --accept-carried`). Without acceptance it reports `PREDICATE_UNKNOWN` as for any unrecognized predicate.

With acceptance, for commit C with tree T, each `carried-run` entry is checked in this order. Like SPEC §9, an entry reports at most one problem: the first failing check.

1. Base64, statement digest, payload type and JSON, as in SPEC §9 step 3.
2. The statement matches the `carried-run` statement schema (`STATEMENT_INVALID`).
3. `subject[0].digest.gitTree` equals T (`TREE_MISMATCH`). If `gitCommit` is present, it equals C (`COMMIT_MISMATCH`). As in SPEC §9, these two are informational: a `carried-run` that `notes.rewriteRef` copied onto a later rewrite of C is reported and skipped.
4. `original.attestation` is a valid `factory-run` entry: its digest equals the SHA-256 of its payload, the statement matches the `factory-run` statement schema, its recomputed verdict equals the recorded one and is `pass`, and its `gitCommit`, if present, equals `original.commit` (`CARRY_ORIGINAL_INVALID`).
5. `base` is an ancestor of C (`CARRY_BASE_INVALID`).
6. The change id of `base..C` equals `patchId` (`CARRY_PATCH_MISMATCH`).
7. If the repository has both `original.commit` and `original.base`: the tree of `original.commit` equals the original statement's `gitTree` (`CARRY_ORIGINAL_INVALID`), `original.base` is an ancestor of `original.commit` (`CARRY_BASE_INVALID`), and the change id of `original.base..original.commit` equals `patchId` (`CARRY_PATCH_MISMATCH`).
8. If the original predicate has `change`: its `base` equals `original.base` and its `patchId` equals `patchId` (`CARRY_PATCH_MISMATCH`).
9. If neither step 7 nor step 8 applied, the original change cannot be checked (`CARRY_ORIGINAL_UNAVAILABLE`).

C is **carried L1** when it does not reach L1 through a `factory-run` statement and at least one `carried-run` entry passes every step. The verifier reports level `L1` together with the original commit (`carriedFrom` in the [CLI output](../packages/factory-proof/CLI.md#git-factory-verify)), so reviewers can tell it from a run on this tree.

A carried proof is capped at L1. Its signatures, and those of the embedded original, are not checked and never raise it to L2: the original signer vouched for T1, not T2, and no signer vouches for the combination with the new base.

## 6. Policy

The repository decides, in CI, whether carried proofs count. A gate or proof check SHOULD expose this as an explicit setting that defaults to off (for example an `accept-carried: true` input). A merge gate ([merge-gate.md](merge-gate.md)) MUST NOT copy a `carried-run` statement into a merged commit's note as if it were a run on that tree. Its merge statement MAY list the carried statement in `inputAttestations`.

## 7. Problem codes

| Code | Meaning |
|---|---|
| `CARRY_ORIGINAL_INVALID` | The embedded original is not a valid passing `factory-run` statement, or doesn't match the original commit |
| `CARRY_BASE_INVALID` | A recorded base is not an ancestor of its commit |
| `CARRY_PATCH_MISMATCH` | A change id differs from the recorded `patchId` |
| `CARRY_ORIGINAL_UNAVAILABLE` | The original change can't be checked: the original commit or base is missing and the original predicate records no `change` |

All four make verification fail. They are reported only when acceptance is on.
