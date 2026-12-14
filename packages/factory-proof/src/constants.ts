export const SPEC_VERSION = "v0.1";
export const STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
export const FACTORY_RUN_PREDICATE_TYPE = "https://os-factory.dev/factory-commits/factory-run/v0.1";
/** extensions/carried-proof.md: a factory-run proof carried across a patch-identical rebase. */
export const CARRIED_RUN_PREDICATE_TYPE = "https://os-factory.dev/factory-commits/carried-run/v0.1";
export const NOTE_TYPE = "https://os-factory.dev/factory-commits/note/v0.1";
export const PAYLOAD_TYPE = "application/vnd.in-toto+json";
export const NOTES_REF = "refs/notes/factory";
export const SSH_NAMESPACE = "factory-commits";

export const LEVELS = ["none", "L0", "L1", "L2", "L3"] as const;
export type Level = (typeof LEVELS)[number];

export function levelRank(level: Level): number {
  return LEVELS.indexOf(level);
}

export const PROBLEM_CODES = [
  "TRAILER_MALFORMED",
  "NOTE_INVALID_JSON",
  "NOTE_SCHEMA",
  "DIGEST_MISMATCH",
  "STATEMENT_INVALID",
  "PREDICATE_UNKNOWN",
  "TREE_MISMATCH",
  "COMMIT_MISMATCH",
  "VERDICT_MISMATCH",
  "SIGNATURE_INVALID",
  "SIGNATURE_UNVERIFIED",
  "TRAILER_ATTESTATION_NOT_FOUND",
  "CARRY_ORIGINAL_INVALID",
  "CARRY_BASE_INVALID",
  "CARRY_PATCH_MISMATCH",
  "CARRY_ORIGINAL_UNAVAILABLE",
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];

/**
 * Codes reported for information only (SPEC §8): they never make verify fail on their own.
 * TREE_MISMATCH and COMMIT_MISMATCH name a statement about another tree or commit, such as one
 * `notes.rewriteRef` copied onto a rebased or amended commit (SPEC §7.1). It never counts toward
 * L1 or L2, so a note holding only such statements stays below L1.
 */
export const INFORMATIONAL_CODES: ReadonlySet<ProblemCode> = new Set<ProblemCode>([
  "PREDICATE_UNKNOWN",
  "SIGNATURE_UNVERIFIED",
  "TREE_MISMATCH",
  "COMMIT_MISMATCH",
]);

export interface Problem {
  code: ProblemCode;
  message: string;
}
