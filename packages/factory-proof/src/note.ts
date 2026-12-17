import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTE_TYPE, NOTES_REF } from "./constants.js";
import type { Envelope } from "./dsse.js";
import { FactoryError, git, run, tryGit } from "./exec.js";
import { validateNote } from "./schema.js";

export interface Attestation {
  predicateType: string;
  digest: string;
  envelope: Envelope;
}

export interface NoteDocument {
  type: typeof NOTE_TYPE;
  attestations: Attestation[];
  summary?: Record<string, unknown>;
  [extra: string]: unknown;
}

/** The raw note text on a commit in refs/notes/factory, or null when there is none. */
export function readNoteRaw(cwd: string, commit: string): string | null {
  const list = tryGit(cwd, ["notes", `--ref=${NOTES_REF}`, "list", commit]);
  if (list.status !== 0) return null;
  const blob = list.stdout.toString("utf8").trim();
  if (!blob) return null;
  return git(cwd, ["cat-file", "blob", blob]);
}

/** Reads and validates the note for writing. Refuses (exit 2) to overwrite a note it cannot parse. */
export function readNoteForWrite(cwd: string, commit: string): NoteDocument | null {
  const raw = readNoteRaw(cwd, commit);
  if (raw === null) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new FactoryError(`existing note on ${commit} is not valid JSON; refusing to overwrite it`);
  }
  const v = validateNote(doc);
  if (!v.valid) throw new FactoryError(`existing note on ${commit} is invalid (${v.error}); refusing to overwrite it`);
  return doc as NoteDocument;
}

/**
 * SPEC §7.2: append, de-duplicate by digest, never drop existing attestations.
 * An entry whose digest is already present contributes only its new signatures
 * (signatures never change the digest, SPEC §5.2).
 */
export function mergeAttestations(
  existing: NoteDocument | null,
  add: readonly Attestation[],
): { note: NoteDocument; added: Attestation[] } {
  const note: NoteDocument = existing
    ? { ...existing, attestations: [...existing.attestations] }
    : { type: NOTE_TYPE, attestations: [] };
  const added: Attestation[] = [];
  for (const a of add) {
    const i = note.attestations.findIndex((e) => e.digest === a.digest);
    const current = note.attestations[i];
    if (!current) {
      note.attestations.push(a);
      added.push(a);
      continue;
    }
    const known = new Set(current.envelope.signatures.map((s) => s.sig));
    const fresh = a.envelope.signatures.filter((s) => !known.has(s.sig));
    if (fresh.length === 0) continue;
    note.attestations[i] = {
      ...current,
      envelope: { ...current.envelope, signatures: [...current.envelope.signatures, ...fresh] },
    };
    added.push(a);
  }
  return { note, added };
}

/** Bounded retries when another writer moves refs/notes/factory between our read and our update. */
const MAX_REF_ATTEMPTS = 20;

function revParseRef(cwd: string, ref: string): string | null {
  const r = tryGit(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref]);
  return r.status === 0 ? r.stdout.toString("utf8").trim() : null;
}

/** Path of `commit` in the notes tree of `parent` (flat 40-hex, or an existing fanout path). */
function noteTreePath(cwd: string, parent: string | null, commit: string): string {
  if (parent) {
    const r = tryGit(cwd, ["ls-tree", "-r", "--name-only", parent]);
    if (r.status === 0) {
      const hit = r.stdout
        .toString("utf8")
        .split("\n")
        .find((p) => p === commit || p.endsWith(`/${commit}`));
      if (hit) return hit;
    }
  }
  return commit;
}

/**
 * Builds a notes commit that sets the note on `commit` to `note`, on top of `parent` when there is
 * one. The commit is not attached to any ref: the caller moves refs/notes/factory with a
 * compare-and-swap so a concurrent writer's note is never overwritten.
 */
function buildNotesCommit(cwd: string, parent: string | null, commit: string, note: NoteDocument): string {
  const dir = mkdtempSync(join(tmpdir(), "factory-notes-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  try {
    const read = run("git", ["read-tree", parent ? `${parent}^{tree}` : "--empty"], { cwd, env });
    if (read.status !== 0) throw new FactoryError(`git read-tree failed: ${read.stderr.trim() || `exit ${read.status}`}`);
    const blob = git(cwd, ["hash-object", "-w", "--stdin"], `${JSON.stringify(note, null, 2)}\n`);
    const path = noteTreePath(cwd, parent, commit);
    const upd = run("git", ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { cwd, env });
    if (upd.status !== 0) throw new FactoryError(`git update-index failed: ${upd.stderr.trim() || `exit ${upd.status}`}`);
    const tree = run("git", ["write-tree"], { cwd, env });
    if (tree.status !== 0) throw new FactoryError(`git write-tree failed: ${tree.stderr.trim() || `exit ${tree.status}`}`);
    const args = ["commit-tree", tree.stdout.toString("utf8").trim(), "-m", "factory: update note"];
    if (parent) args.push("-p", parent);
    return git(cwd, args);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Moves refs/notes/factory from `old` to `next` only when it still points at `old`. */
function compareAndSwap(cwd: string, next: string, old: string | null, message: string): boolean {
  return tryGit(cwd, ["update-ref", "-m", message, NOTES_REF, next, old ?? ""]).status === 0;
}

export function writeNote(cwd: string, commit: string, note: NoteDocument): void {
  for (let attempt = 1; attempt <= MAX_REF_ATTEMPTS; attempt++) {
    const old = revParseRef(cwd, NOTES_REF);
    const next = buildNotesCommit(cwd, old, commit, note);
    if (compareAndSwap(cwd, next, old, "factory: write note")) return;
  }
  throw new FactoryError(`cannot update ${NOTES_REF}: the ref could not be moved (gave up after ${MAX_REF_ATTEMPTS} attempts)`);
}

/**
 * Appends attestations to a commit's note. Returns the ones that were not already present.
 *
 * The note is rebuilt from the ref value that was read and the ref is moved with
 * `git update-ref <ref> <new> <old>`, which fails if another writer moved it meanwhile; on failure
 * the note is read and merged again, a bounded number of times. Never reports success for a note
 * that was not written.
 */
export function appendToNote(cwd: string, commit: string, attestations: readonly Attestation[]): Attestation[] {
  for (let attempt = 1; attempt <= MAX_REF_ATTEMPTS; attempt++) {
    const old = revParseRef(cwd, NOTES_REF);
    const { note, added } = mergeAttestations(readNoteForWrite(cwd, commit), attestations);
    if (added.length === 0) return [];
    const next = buildNotesCommit(cwd, old, commit, note);
    if (compareAndSwap(cwd, next, old, "factory: add note")) return added;
  }
  throw new FactoryError(`cannot update ${NOTES_REF} on ${commit}: the ref could not be moved (gave up after ${MAX_REF_ATTEMPTS} attempts)`);
}
