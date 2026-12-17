# `git factory` CLI contract (v0.1)

The `factory-proof` package installs the executable **`git-factory`**, so it runs as `git factory …`. Any other implementation (Go, shell) that follows this contract can replace it. Producers such as harnesses call these commands and parse `--json` output; they never import a library.

General rules:

- Runs in the current repository (`-C <path>` changes it, like git).
- `--json` prints one JSON object on stdout. Human output otherwise. Diagnostics go to stderr.
- Exit codes: `0` success / verified, `1` verification failed (level below `--min-level`, or problems found), `2` usage or environment error (not a repo, bad input, missing tool).
- Never prints secrets or key material. Never makes network calls, except `git factory sync`, which fetches from and pushes to the remote it is given.

## `git factory attest`

Build a statement from a predicate, wrap it in a DSSE envelope, optionally sign it and write it to a note.

```
git factory attest --predicate <file|-> [--tree <tree-sha> | --rev <rev>] [--commit <sha>]
                   [--repo-url <url>] [--sign-key <ssh-key-path> --signer <principal>]
                   [--write-note <rev>] [--out <file>] [--json]
```

- The tree defaults to the tree of `--rev`, which defaults to `HEAD`. Use `--tree "$(git write-tree)"` before a commit exists.
- `--repo-url` defaults to the `origin` URL with credentials stripped, or `local`. The subject name is `git+<url>`.
- The predicate is validated against the schema before anything is written. An invalid predicate exits `2`.
- `--write-note <rev>` appends the attestation to the note on `<rev>`, de-duplicated by digest. It refuses (exit 2) when the rev's tree differs from the statement's tree.
- `--out` writes the attestation entry (`{predicateType, digest, envelope}`) to a file.
- `--json` output: `{ "digest": "sha256:…", "tree": "…", "attestation": { "predicateType", "digest", "envelope" }, "noteWritten": "<commit sha>" | null }`

## `git factory note add`

```
git factory note add <rev> --attestation <file|->...    [--json]
```

Appends existing attestation entries (as written by `attest --out` or `carry --out`) to the note on `<rev>`. Repeat `--attestation` to add several entries in one update. It checks the digest and the tree match first, and every check of the carried-proof extension for a `carried-run` entry.

The note is written atomically: the new notes commit is built from the ref value that was read and `refs/notes/factory` is moved with a compare-and-swap (`git update-ref <ref> <new> <old>`), retrying a bounded number of times if another writer moved it meanwhile. If the note cannot be written, the command exits non-zero and never reports `added: true`. `--json` output: `{ "commit": "…", "added": true|false }` (false when already present).

## `git factory show`

```
git factory show [<rev>] [--json]
```

Prints the note on `<rev>` (default `HEAD`): trailers, attestations with digest, predicate type, run id, verdict, signature count. `--json` output: `{ "commit", "tree", "trailers": {…}, "note": <note document> | null }`

## `git factory verify`

```
git factory verify [<rev> | <rev-range>] [--allowed-signers <file>] [--min-level L0|L1|L2|L3] [--accept-carried] [--json]
```

Runs the verification procedure (SPEC §9) on one commit (default `HEAD`) or each commit of a range (`A..B`). `--json` output is the **conformance output format**:

```json
{ "commits": [ { "commit": "<sha>", "level": "none|L0|L1|L2|L3", "problems": [ { "code": "TREE_MISMATCH", "message": "…" } ] } ] }
```

Exits `1` when any commit is below `--min-level` (default `L1` for a single rev, `none` for a range) or has problems. Exits `0` otherwise.

`--accept-carried` checks carried proofs ([extensions/carried-proof.md](../../extensions/carried-proof.md) §5). It is off by default: without it a `carried-run` statement is `PREDICATE_UNKNOWN`. A commit whose level comes from a carried proof is reported as `L1` with `carriedFrom`, the commit the original proof was on. The field is absent otherwise, and absent when a `factory-run` statement on the commit's own tree also passes:

```json
{ "commits": [ { "commit": "<sha>", "level": "L1", "problems": [], "carriedFrom": "<original commit sha>" } ] }
```

The human output marks it too: `<sha> L1 (carried from <sha>)`.

### Problem codes (stable)

| Code | Meaning |
|---|---|
| `TRAILER_MALFORMED` | A factory trailer does not match its grammar |
| `NOTE_INVALID_JSON` | The note isn't valid JSON |
| `NOTE_SCHEMA` | The note doesn't match the note schema |
| `DIGEST_MISMATCH` | `attestations[].digest` isn't the SHA-256 of the payload |
| `STATEMENT_INVALID` | The payload isn't a valid statement (bad base64 or JSON, schema failure) |
| `PREDICATE_UNKNOWN` | Unrecognized predicate type (reported, skipped, not fatal on its own) |
| `TREE_MISMATCH` | Statement `gitTree` ≠ commit tree, for example copied by `notes.rewriteRef` onto a rebased commit (reported, skipped, not fatal on its own) |
| `COMMIT_MISMATCH` | Statement `gitCommit` present and ≠ commit, for example copied onto an amended commit (reported, skipped, not fatal on its own) |
| `VERDICT_MISMATCH` | Recorded verdict disagrees with the recomputed one |
| `SIGNATURE_INVALID` | A signature fails verification against the allowed signers |
| `SIGNATURE_UNVERIFIED` | A signature whose scheme can't be checked (reported, not fatal on its own) |
| `TRAILER_ATTESTATION_NOT_FOUND` | A `Factory-Attestation` trailer's digest isn't in the note |
| `CARRY_ORIGINAL_INVALID` | `--accept-carried`: the embedded original isn't a valid passing `factory-run` statement, or doesn't match the original commit |
| `CARRY_BASE_INVALID` | `--accept-carried`: a recorded base isn't an ancestor of its commit |
| `CARRY_PATCH_MISMATCH` | `--accept-carried`: a change id differs from the recorded `patchId` |
| `CARRY_ORIGINAL_UNAVAILABLE` | `--accept-carried`: the original commit or base is missing and the original records no `change` |

`PREDICATE_UNKNOWN`, `SIGNATURE_UNVERIFIED`, `TREE_MISMATCH` and `COMMIT_MISMATCH` are informational (SPEC §8): they don't make verify exit `1` on their own. A statement reported as `TREE_MISMATCH` or `COMMIT_MISMATCH` never counts toward a level, so a commit with only such statements stays below L1.

## `git factory carry`

```
git factory carry <original> <rebased> --base <rev> [--old-base <rev>] [--repo-url <url>]
                  [--no-note] [--out <file>] [--json]
```

Writes a carried proof ([extensions/carried-proof.md](../../extensions/carried-proof.md)) for `<rebased>`, a rebase of `<original>` that kept the change identical.

- The base of `<rebased>` is `git merge-base <rebased> <base>`. The base of `<original>` is `git merge-base <original> <old-base>`; `--old-base` defaults to `--base`. Pass the branch the change targets, for example `--base origin/main`. For a stacked pull request, pass the branch below it: `--base <lower branch> --old-base <lower branch's old head>`.
- It refuses (exit 2) when `<original>` has no passing `factory-run` proof, when the change id of the two commits differs (a conflict resolution, or a base that changed the change's context lines), or when there is no change.
- When `<original>` only has a carried proof, its root `factory-run` is carried instead, so a chain is always one hop.
- It appends the entry to the note on `<rebased>`, unless `--no-note`. `--out` also writes the entry to a file.
- `--json` output: `{ "digest", "commit", "tree", "from", "original", "originalDigest", "base", "oldBase", "patchId", "attestation", "noteWritten": "<sha>" | null }`. `from` is `<original>`; `original` is the root commit whose `factory-run` is embedded.

## `git factory trailers`

```
git factory trailers <message-file> [--work-unit <[source:]id>]... [--run <id>[;trace=<hex>]]
                     [--policy <id[@v]>] [--agent <name[/v][;model=m]>] [--attestation <sha256:…>]
```

Adds trailers in place using `git interpret-trailers`. It validates each value against the SPEC §3 grammar (exit `2` on a bad value), replaces an existing trailer of the same name (except `Work-Unit`, which is added if different), and is idempotent. Built to be called from a `commit-msg` or `prepare-commit-msg` hook.

## `git factory setup`

```
git factory setup [--remote origin] [--undo] [--json]
```

Idempotently adds `+refs/notes/factory:refs/notes/remotes/<remote>/factory` to the remote's fetch refspecs and sets `notes.rewriteRef refs/notes/factory`. A fetch then brings the remote's notes into that tracking ref and never touches the local `refs/notes/factory`, so notes you have not pushed yet are never overwritten. `git factory sync` merges the tracking ref into `refs/notes/factory`.

Earlier versions configured `+refs/notes/factory:refs/notes/factory`, which made every fetch from the remote replace the local notes with the remote's. Running `setup` again removes any fetch refspec whose destination is `refs/notes/factory` (forced or not), adds the tracking one, and says so.

`--undo` removes the tracking refspec, any refspec into `refs/notes/factory` and `notes.rewriteRef`. `--json` output: `{ "remote", "fetchRefspec": true|false|null, "rewriteRef": bool, "migrated": bool, "changed": bool }` (`fetchRefspec` is `null` when the remote doesn't exist; `migrated` is `true` when a refspec into `refs/notes/factory` was removed).

## `git factory sync`

```
git factory sync [<remote>] [--no-push] [--json]
```

The notes round trip, so you never hand-write notes plumbing (`<remote>` defaults to `origin`):

1. fetches the remote's `refs/notes/factory` into `refs/notes/remotes/<remote>/factory` (a fetch that ignores configured refspecs, so it is safe even before `setup` was re-run);
2. merges it into the local `refs/notes/factory`: a fast-forward when one side is behind, else a notes merge commit. When both sides have a different note on the same commit, the two note documents are combined as SPEC §7.2 asks of every writer: the union of their attestations, de-duplicated by `digest`, with the signatures of both sides on a shared entry, and the local `summary` (the remote's when the local note has none). If either note is not a valid note document, `sync` aborts the merge, leaves `refs/notes/factory` unchanged and exits `2` naming the commit;
3. pushes `refs/notes/factory` to the remote, without force. If the remote moved meanwhile, it starts over (three attempts).

It never deletes or rewinds `refs/notes/factory`, locally or on the remote, and is idempotent: a second run fetches, finds nothing to merge and nothing to push. `--no-push` stops after the merge: use it to read the remote's notes (for example on a fresh clone, before `git factory verify`), or in a repository where only a gate pushes notes (SPEC §7.3).

It warns on stderr when the remote still has a fetch refspec into `refs/notes/factory`; run `git factory setup` to replace it.

`--json` output: `{ "remote", "trackingRef", "fetched": bool, "combined": ["<sha>", …], "pushed": bool, "notes": "<sha>" | null, "unsafeRefspecs": ["…"] }`. `fetched` is `false` when the remote has no notes; `combined` lists the commits whose notes were combined; `notes` is `refs/notes/factory` afterwards.

### Reading notes on a fresh clone

`git factory verify` reads `refs/notes/factory` only (SPEC §9). It does not read other proof stores (SPEC §7.4). On a fresh clone, run `git factory sync --no-push` (or `git factory sync`) before verifying. When a commit has no note in `refs/notes/factory` but a fetched tracking ref has one, `verify` and `show` say so on stderr and name the `sync` command; the exit code and `--json` output are unchanged.

## `git factory digest`

```
git factory digest <envelope-or-attestation-file|->
```

Prints the statement digest (SPEC §5.2).

## `git factory --version`

Prints `factory-proof <version> (factory-commits v0.1)`.
