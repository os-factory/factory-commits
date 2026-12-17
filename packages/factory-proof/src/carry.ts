import { readFileSync } from "node:fs";
import { CARRIED_RUN_PREDICATE_TYPE, STATEMENT_TYPE } from "./constants.js";
import { type CarriedPredicate, type CarriedStatement, changeId, isAncestor } from "./carried.js";
import { makeEnvelope, serializeStatement, statementDigest } from "./dsse.js";
import { FactoryError, tryGit } from "./exec.js";
import { type Attestation, readNoteForWrite } from "./note.js";
import { remoteUrl, resolveCommit, resolveTree } from "./repo.js";
import { validateCarriedStatement } from "./schema.js";
import { subjectName } from "./statement.js";
import { addToNote } from "./attest.js";
import { checkAttestation } from "./verify.js";

export interface CarryOptions {
  /** The commit that holds the original proof (C1). */
  from: string;
  /** The rebased commit (C2). */
  to: string;
  /** Branch or commit the rebased commit is based on: B2 = merge-base(C2, base). */
  base: string;
  /** Branch or commit the original commit was based on: B1 = merge-base(C1, oldBase). Defaults to `base`. */
  oldBase?: string;
  /** Defaults to the origin URL, or `local`. */
  repoUrl?: string;
  /** Appends the carried attestation to the note on C2. Default true. */
  writeNote?: boolean;
  /** RFC 3339 `carriedOn`; defaults to now. */
  carriedOn?: string;
}

export interface CarryResult {
  digest: string;
  commit: string;
  tree: string;
  from: string;
  /** The root factory-run commit (C1, or the root when C1 itself only had a carried proof). */
  original: string;
  originalDigest: string;
  base: string;
  oldBase: string;
  patchId: string;
  attestation: Attestation;
  noteWritten: string | null;
}

export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

function mergeBase(cwd: string, a: string, b: string): string {
  const r = tryGit(cwd, ["merge-base", a, b]);
  if (r.status !== 0) throw new FactoryError(`${a.slice(0, 12)} and ${b} have no common ancestor`);
  return r.stdout.toString("utf8").trim().split("\n")[0] ?? "";
}

/**
 * The proof to carry from C1: its passing factory-run entry, or the `original` of a carried
 * proof on C1 that passes extensions/carried-proof.md §5 (a chain flattens to its root).
 */
function sourceProof(cwd: string, c1: string): { kind: "run"; attestation: Attestation } | { kind: "carried"; predicate: CarriedPredicate } {
  const note = readNoteForWrite(cwd, c1);
  if (!note) throw new FactoryError(`refusing to carry: ${c1} has no note in refs/notes/factory`);
  const tree = resolveTree(cwd, c1);
  let carried: CarriedPredicate | undefined;
  const reasons: string[] = [];
  for (const entry of note.attestations) {
    const check = checkAttestation(entry, { commit: c1, tree, cwd, acceptCarried: true });
    if (!check.valid) {
      reasons.push(...check.problems.map((p) => `${p.code} ${p.message}`));
      continue;
    }
    if (check.carried) carried ??= check.carried.predicate;
    else if (check.verdict === "pass") return { kind: "run", attestation: entry };
  }
  if (carried) return { kind: "carried", predicate: carried };
  const why = reasons.length ? ` (${reasons.join("; ")})` : "";
  throw new FactoryError(`refusing to carry: ${c1} has no passing factory-run proof${why}`);
}

/** Writes a carried-run statement for C2 (extensions/carried-proof.md §4). */
export function carry(cwd: string, opts: CarryOptions): CarryResult {
  const c1 = resolveCommit(cwd, opts.from);
  const c2 = resolveCommit(cwd, opts.to);
  if (c1 === c2) throw new FactoryError("refusing to carry: the original and the rebased commit are the same");
  resolveCommit(cwd, opts.base);
  if (opts.oldBase) resolveCommit(cwd, opts.oldBase);
  const b2 = mergeBase(cwd, c2, opts.base);
  const source = sourceProof(cwd, c1);

  const patchId = changeId(cwd, b2, c2);
  if (!patchId) throw new FactoryError(`refusing to carry: ${c2.slice(0, 12)} has no change against its base ${b2.slice(0, 12)}`);

  let original: CarriedPredicate["original"];
  let oldBase: string;
  if (source.kind === "run") {
    oldBase = mergeBase(cwd, c1, opts.oldBase ?? opts.base);
    if (!isAncestor(cwd, oldBase, c1)) throw new FactoryError(`refusing to carry: ${oldBase} is not an ancestor of ${c1}`);
    const oldId = changeId(cwd, oldBase, c1);
    if (oldId !== patchId) {
      throw new FactoryError(
        `refusing to carry: the change differs (change id ${oldId ?? "empty"} on ${oldBase.slice(0, 12)}..${c1.slice(0, 12)}, ` +
          `${patchId} on ${b2.slice(0, 12)}..${c2.slice(0, 12)}); a conflict resolution or a different base changes it` +
          (opts.oldBase ? "" : " (pass --old-base when the original was based on another branch)"),
      );
    }
    original = { commit: c1, base: oldBase, attestation: source.attestation };
  } else {
    original = source.predicate.original;
    oldBase = original.base;
    if (source.predicate.patchId !== patchId) {
      throw new FactoryError(`refusing to carry: change id ${patchId} differs from ${source.predicate.patchId}, carried on ${c1.slice(0, 12)}`);
    }
  }

  const predicate: CarriedPredicate = {
    original,
    base: b2,
    patchId,
    producer: { name: "factory-proof", version: packageVersion() },
    carriedOn: opts.carriedOn ?? new Date().toISOString(),
  };
  const tree = resolveTree(cwd, c2);
  const statement: CarriedStatement = {
    _type: STATEMENT_TYPE,
    subject: [{ name: subjectName(opts.repoUrl ?? remoteUrl(cwd)), digest: { gitTree: tree, gitCommit: c2 } }],
    predicateType: CARRIED_RUN_PREDICATE_TYPE,
    predicate,
  };
  const valid = validateCarriedStatement(statement);
  if (!valid.valid) throw new FactoryError(`invalid carried statement: ${valid.error}`);
  const bytes = serializeStatement(statement);
  const digest = statementDigest(bytes);
  const attestation: Attestation = { predicateType: CARRIED_RUN_PREDICATE_TYPE, digest, envelope: makeEnvelope(bytes) };

  let noteWritten: string | null = null;
  if (opts.writeNote !== false) noteWritten = addToNote(cwd, c2, [attestation]).commit;
  return {
    digest,
    commit: c2,
    tree,
    from: c1,
    original: original.commit,
    originalDigest: original.attestation.digest,
    base: b2,
    oldBase,
    patchId,
    attestation,
    noteWritten,
  };
}
