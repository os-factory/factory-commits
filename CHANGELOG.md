# Changelog

## v0.1 (draft, unreleased)

- §7.4: proof stores other than `refs/notes/factory`, such as a hosted service. A store returns the same note document (§7.2) for a commit; verifiers MAY read from it, combine its document with the note and check every attestation themselves. The notes ref stays the default that every verifier supports. Additive: existing proofs and verifiers are unaffected.
- §11.1, design rule 3, §8: what a signature proves (the statement is unchanged and a holder of a trusted key signed it) and what it does not (that the stages ran, that a person approved it, that `environment.trust` is honest, when it was signed). New table of who can forge each kind of proof, and a paragraph on where enforcement happens. Touch-to-sign keys show a person was present, not that the run was honest. Informative.
- §7.1: fetch notes into a tracking ref (`+refs/notes/factory:refs/notes/remotes/origin/factory`) and merge them, combining two notes on one commit under the §7.2 rules. The forced `+refs/notes/factory:refs/notes/factory` refspec recommended before overwrote unpushed local notes on every fetch.
- First public draft: commit trailers, `refs/notes/factory`, the `factory-run` predicate, DSSE envelopes and statement digest, ssh signatures, levels L0–L3, verification procedure.
- Telemetry correlation profile and HTTP receiver profile.
- Merge-gate extension (L3).
- **Breaking:** `environment.trust` values renamed from `local`/`ci` to `self-reported`/`independent`, defined by whether the agent that made the change could alter the run, not by where the run happened. This is the last change made in place under the `v0.1` predicate type URI: later breaking changes follow the compatibility rules in [RFCS.md](RFCS.md#compatibility).
- Process: RFC pull requests stay open at least 24 hours (was 7 days). New compatibility rules in RFCS.md.
- Design rule 3 and §8: a signature proves integrity and accountability, not that the stages ran.
- New §11 Limitations: self-reported proofs, untested merged trees, test quality, each with optional mitigations.
- Carried-proof extension ([extensions/carried-proof.md](extensions/carried-proof.md)): a `carried-run` predicate records that a rebased tree holds the same change (same `git patch-id --verbatim`) as a tree that passed. Verifiers accept it only when asked to (`--accept-carried`) and report it as L1 with `carriedFrom`, never L2. New optional `factory-run` field `change: { base, patchId }`. New problem codes `CARRY_ORIGINAL_INVALID`, `CARRY_BASE_INVALID`, `CARRY_PATCH_MISMATCH`, `CARRY_ORIGINAL_UNAVAILABLE`. Additive: existing statements and verifiers are unaffected.
