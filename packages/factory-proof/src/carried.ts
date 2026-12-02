import { FACTORY_RUN_PREDICATE_TYPE, type ProblemCode } from "./constants.js";
import { checkFactoryRunStatement, decodeEntry, isRecord } from "./entry.js";
import { tryGit } from "./exec.js";
import type { Attestation } from "./note.js";
import { validateCarriedStatement } from "./schema.js";
import type { Statement, Subject } from "./statement.js";

/** The carried-run predicate (extensions/carried-proof.md §2). */
export interface CarriedPredicate {
  original: { commit: string; base: string; attestation: Attestation };
  base: string;
  patchId: string;
  producer: { name: string; version: string };
  carriedOn?: string;
  [extra: string]: unknown;
}

export interface CarriedStatement {
  _type: string;
  subject: [Subject];
  predicateType: string;
  predicate: CarriedPredicate;
}

/**
 * The `git diff` arguments of the change id (extensions/carried-proof.md §1). Every flag pins a
 * setting that user or repository config could otherwise change.
 */
export const CHANGE_DIFF_ARGS = [
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--full-index",
  "--binary",
  "--diff-algorithm=myers",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--no-relative",
] as const;

/**
 * The change id of `commit` against `base`: `git patch-id --verbatim` of the pinned diff.
 * Null when the diff is empty (same tree) or either object is missing.
 */
export function changeId(cwd: string, base: string, commit: string): string | null {
  const diff = tryGit(cwd, [...CHANGE_DIFF_ARGS, base, commit, "--"]);
  if (diff.status !== 0 || diff.stdout.length === 0) return null;
  const id = tryGit(cwd, ["patch-id", "--verbatim"], diff.stdout);
  if (id.status !== 0) return null;
  const first = id.stdout.toString("utf8").trim().split(/\s+/)[0];
  return first && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(first) ? first : null;
}

/** True when `ancestor` is an ancestor of (or equal to) `commit`. False when either is missing. */
export function isAncestor(cwd: string, ancestor: string, commit: string): boolean {
  return tryGit(cwd, ["merge-base", "--is-ancestor", ancestor, commit]).status === 0;
}

/** True when the repository has `oid` as a commit. */
export function hasCommit(cwd: string, oid: string): boolean {
  return tryGit(cwd, ["cat-file", "-e", `${oid}^{commit}`]).status === 0;
}

function treeOf(cwd: string, commit: string): string | null {
  const r = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]);
  return r.status === 0 ? r.stdout.toString("utf8").trim() : null;
}

export type CarriedCheck =
  | { ok: true; statement: CarriedStatement; original: Statement }
  | { ok: false; code: ProblemCode; message: string };

/** extensions/carried-proof.md §5 step 4: the embedded original is a valid passing factory-run. */
export function checkOriginal(original: CarriedPredicate["original"]): { ok: true; statement: Statement } | { ok: false; message: string } {
  const entry = original.attestation;
  const decoded = decodeEntry(entry);
  if (!decoded.ok) return { ok: false, message: `original ${decoded.code}: ${decoded.message}` };
  if (decoded.statement.predicateType !== FACTORY_RUN_PREDICATE_TYPE) {
    return { ok: false, message: `original predicate type ${decoded.statement.predicateType} is not factory-run` };
  }
  const check = checkFactoryRunStatement(decoded.statement, { commit: original.commit });
  if (!check.ok) return { ok: false, message: `original ${check.code}: ${check.message}` };
  if (check.verdict !== "pass") return { ok: false, message: "original verdict is not pass" };
  return { ok: true, statement: check.statement };
}

/**
 * extensions/carried-proof.md §5 steps 2 to 9 for one decoded carried-run statement on `commit`
 * (step 1 is SPEC §9's, done by the caller). Stops at the first failing check.
 */
export function checkCarriedStatement(
  cwd: string,
  statement: Record<string, unknown>,
  ctx: { commit: string; tree: string },
): CarriedCheck {
  const fail = (code: ProblemCode, message: string): CarriedCheck => ({ ok: false, code, message });
  const schema = validateCarriedStatement(statement);
  if (!schema.valid) return fail("STATEMENT_INVALID", `carried statement schema: ${schema.error}`);
  const s = statement as unknown as CarriedStatement;
  const subject = s.subject[0];
  if (subject.digest.gitTree !== ctx.tree) {
    return fail("TREE_MISMATCH", `statement tree ${subject.digest.gitTree} is not the commit tree ${ctx.tree}`);
  }
  if (subject.digest.gitCommit !== undefined && subject.digest.gitCommit !== ctx.commit) {
    return fail("COMMIT_MISMATCH", `statement commit ${subject.digest.gitCommit} is not ${ctx.commit}`);
  }
  const p = s.predicate;
  const original = checkOriginal(p.original);
  if (!original.ok) return fail("CARRY_ORIGINAL_INVALID", original.message);

  if (!isAncestor(cwd, p.base, ctx.commit)) return fail("CARRY_BASE_INVALID", `base ${p.base} is not an ancestor of ${ctx.commit}`);
  const id = changeId(cwd, p.base, ctx.commit);
  if (id !== p.patchId) {
    return fail("CARRY_PATCH_MISMATCH", `change id of ${p.base.slice(0, 12)}..${ctx.commit.slice(0, 12)} is ${id ?? "empty"}, not ${p.patchId}`);
  }

  let checked = false;
  const { commit: c1, base: b1 } = p.original;
  if (hasCommit(cwd, c1) && hasCommit(cwd, b1)) {
    const t1 = treeOf(cwd, c1);
    const claimed = original.statement.subject[0].digest.gitTree;
    if (t1 !== claimed) return fail("CARRY_ORIGINAL_INVALID", `original statement tree ${claimed} is not the tree of ${c1}`);
    if (!isAncestor(cwd, b1, c1)) return fail("CARRY_BASE_INVALID", `original base ${b1} is not an ancestor of ${c1}`);
    const id1 = changeId(cwd, b1, c1);
    if (id1 !== p.patchId) {
      return fail("CARRY_PATCH_MISMATCH", `change id of ${b1.slice(0, 12)}..${c1.slice(0, 12)} is ${id1 ?? "empty"}, not ${p.patchId}`);
    }
    checked = true;
  }
  const change = original.statement.predicate["change"];
  if (isRecord(change)) {
    if (change["base"] !== b1 || change["patchId"] !== p.patchId) {
      return fail("CARRY_PATCH_MISMATCH", `the original records change ${String(change["patchId"])} on ${String(change["base"])}`);
    }
    checked = true;
  }
  if (!checked) {
    return fail("CARRY_ORIGINAL_UNAVAILABLE", `original commit ${c1} or base ${b1} is missing and the original records no change`);
  }
  return { ok: true, statement: s, original: original.statement };
}
