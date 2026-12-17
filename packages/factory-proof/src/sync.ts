import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { NOTES_REF } from "./constants.js";
import { FactoryError, git, tryGit } from "./exec.js";
import { mergeAttestations, type NoteDocument } from "./note.js";
import { remoteExists } from "./repo.js";
import { validateNote } from "./schema.js";
import { notesTrackingRef, unsafeNotesRefspecs } from "./setup.js";

export interface SyncOptions {
  remote?: string;
  /** Push the merged refs/notes/factory back to the remote (default true). */
  push?: boolean;
}

export interface SyncResult {
  remote: string;
  /** The tracking ref the remote's notes were fetched into. */
  trackingRef: string;
  /** The remote had a refs/notes/factory to fetch. */
  fetched: boolean;
  /** Commits whose notes existed on both sides with different content and were combined. */
  combined: string[];
  /** refs/notes/factory was pushed to the remote. */
  pushed: boolean;
  /** refs/notes/factory after the sync (null when neither side has notes). */
  notes: string | null;
  /** Configured fetch refspecs that still write straight into refs/notes/factory (run `setup`). */
  unsafeRefspecs: string[];
}

const MAX_ATTEMPTS = 3;

function revParse(cwd: string, ref: string): string | null {
  const r = tryGit(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref]);
  return r.status === 0 ? r.stdout.toString("utf8").trim() : null;
}

function isAncestor(cwd: string, a: string, b: string): boolean {
  return tryGit(cwd, ["merge-base", "--is-ancestor", a, b]).status === 0;
}

function gitPath(cwd: string, name: string): string {
  return resolve(cwd, git(cwd, ["rev-parse", "--git-path", name]));
}

/** The raw note on `object` in `ref`, or null. */
function noteIn(cwd: string, ref: string, object: string): string | null {
  const r = tryGit(cwd, ["notes", `--ref=${ref}`, "show", object]);
  return r.status === 0 ? r.stdout.toString("utf8") : null;
}

function parseNote(raw: string, object: string, side: string): NoteDocument {
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new FactoryError(`cannot merge the notes on ${object}: the ${side} note is not valid JSON`);
  }
  const v = validateNote(doc);
  if (!v.valid) throw new FactoryError(`cannot merge the notes on ${object}: the ${side} note is invalid (${v.error})`);
  return doc as NoteDocument;
}

/**
 * Combines two note documents for one commit as SPEC §7.2 asks of any writer: the union of their
 * attestations, de-duplicated by digest, with the signatures of both sides on a shared entry.
 * Other fields come from the local note, then from the remote one when the local note lacks them.
 */
export function combineNotes(local: NoteDocument, remote: NoteDocument): NoteDocument {
  const { note } = mergeAttestations(local, remote.attestations);
  return { ...remote, ...note };
}

/** The remote's refs/notes/factory, or null when it has none. */
function remoteNotes(cwd: string, remote: string): string | null {
  const r = tryGit(cwd, ["ls-remote", "--refs", remote, NOTES_REF]);
  if (r.status !== 0) throw new FactoryError(`cannot read ${remote}: ${r.stderr.trim() || `exit ${r.status}`}`);
  const line = r.stdout
    .toString("utf8")
    .split("\n")
    .find((l) => l.endsWith(`\t${NOTES_REF}`));
  return line ? (line.split("\t")[0] ?? null) : null;
}

/** Bounded retries when a concurrent writer moves refs/notes/factory during a sync merge. */
const MAX_MERGE_ATTEMPTS = 20;

/** Merges `tracking` into `target` (a notes ref). Returns the commits whose notes were combined. */
function mergeRefs(cwd: string, target: string, tracking: string): string[] {
  const m = tryGit(cwd, ["notes", `--ref=${target}`, "merge", "--quiet", "--strategy=manual", tracking]);
  if (m.status === 0) return [];
  const worktree = gitPath(cwd, "NOTES_MERGE_WORKTREE");
  if (!existsSync(gitPath(cwd, "NOTES_MERGE_PARTIAL")) || !existsSync(worktree)) {
    throw new FactoryError(`git notes merge failed: ${m.stderr.trim() || `exit ${m.status}`}`);
  }
  const combined: string[] = [];
  try {
    for (const object of readdirSync(worktree).sort()) {
      const mine = noteIn(cwd, target, object);
      const other = noteIn(cwd, tracking, object);
      let text: string;
      if (mine !== null && other !== null) {
        const note = combineNotes(parseNote(mine, object, "local"), parseNote(other, object, "remote"));
        text = `${JSON.stringify(note, null, 2)}\n`;
      } else {
        // One side removed the note and the other changed it: keep what is left, never drop it.
        text = mine ?? other ?? "";
      }
      writeFileSync(join(worktree, object), text);
      combined.push(object);
    }
    git(cwd, ["notes", `--ref=${target}`, "merge", "--commit"]);
  } catch (e) {
    tryGit(cwd, ["notes", `--ref=${target}`, "merge", "--abort"]);
    if (e instanceof FactoryError) {
      throw new FactoryError(`${e.message}; refs/notes/factory is unchanged, the remote's notes are in ${tracking}`);
    }
    throw e;
  }
  return combined;
}

/**
 * Merges `tracking` into refs/notes/factory. Returns the commits whose notes were combined.
 *
 * The merge runs on a temporary ref and refs/notes/factory is moved with a compare-and-swap, so a
 * concurrent `note add` that moved the ref meanwhile is never overwritten: the merge is redone on
 * top of the new value, a bounded number of times.
 */
function mergeInto(cwd: string, tracking: string): string[] {
  const theirs = revParse(cwd, tracking);
  if (!theirs) return [];
  for (let attempt = 1; attempt <= MAX_MERGE_ATTEMPTS; attempt++) {
    const local = revParse(cwd, NOTES_REF);
    if (!local) {
      // Create only: the empty old value makes update-ref fail if the ref appeared meanwhile.
      const u = tryGit(cwd, ["update-ref", "-m", `factory sync: from ${tracking}`, NOTES_REF, theirs, ""]);
      if (u.status === 0) return [];
      continue;
    }
    if (isAncestor(cwd, theirs, local)) return [];
    const tmp = `${NOTES_REF}-sync-${process.pid}-${attempt}`;
    git(cwd, ["update-ref", tmp, local]);
    try {
      const combined = mergeRefs(cwd, tmp, tracking);
      const merged = revParse(cwd, tmp);
      if (!merged) return [];
      const u = tryGit(cwd, ["update-ref", "-m", "factory sync: merge", NOTES_REF, merged, local]);
      if (u.status === 0) return combined;
    } finally {
      tryGit(cwd, ["update-ref", "-d", tmp]);
    }
  }
  throw new FactoryError(`cannot merge ${tracking} into ${NOTES_REF}: the ref could not be moved (gave up after ${MAX_MERGE_ATTEMPTS} attempts)`);
}

const REJECTED = /\[rejected\]|non-fast-forward|fetch first|stale info|cannot lock ref/i;

/**
 * Fetches the remote's refs/notes/factory into its tracking ref (refs/notes/remotes/<remote>/factory),
 * merges it into the local refs/notes/factory, and (unless `push: false`) pushes the result.
 *
 * Never overwrites or deletes local notes: the local ref only moves by fast-forward or by a merge
 * commit whose conflicting notes are combined attestation by attestation (SPEC §7.2). The push is
 * not forced; if the remote moved meanwhile, the round trip is retried.
 */
export function sync(cwd: string, opts: SyncOptions = {}): SyncResult {
  const remote = opts.remote ?? "origin";
  const push = opts.push ?? true;
  if (!remoteExists(cwd, remote)) throw new FactoryError(`no remote named ${remote}`);
  if (existsSync(gitPath(cwd, "NOTES_MERGE_PARTIAL"))) {
    throw new FactoryError("a notes merge is in progress: finish it with git notes merge --commit or --abort, then sync again");
  }
  const tracking = notesTrackingRef(remote);
  const combined = new Set<string>();
  for (let attempt = 1; ; attempt++) {
    const remoteSha = remoteNotes(cwd, remote);
    if (remoteSha) {
      // An explicit refspec and an empty --refmap: a configured refspec (even an old forced one
      // into refs/notes/factory) is not applied to this fetch.
      git(cwd, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", remote, `+${NOTES_REF}:${tracking}`]);
      for (const c of mergeInto(cwd, tracking)) combined.add(c);
    }
    const local = revParse(cwd, NOTES_REF);
    let pushed = false;
    if (push && local && local !== remoteSha) {
      const p = tryGit(cwd, ["push", "--quiet", remote, `${NOTES_REF}:${NOTES_REF}`]);
      if (p.status !== 0) {
        if (REJECTED.test(p.stderr) && attempt < MAX_ATTEMPTS) continue;
        throw new FactoryError(`cannot push ${NOTES_REF} to ${remote}: ${p.stderr.trim() || `exit ${p.status}`}`);
      }
      git(cwd, ["update-ref", "-m", "factory sync: pushed", tracking, local]);
      pushed = true;
    }
    return {
      remote,
      trackingRef: tracking,
      fetched: remoteSha !== null,
      combined: [...combined],
      pushed,
      notes: local,
      unsafeRefspecs: unsafeNotesRefspecs(cwd, remote),
    };
  }
}

/**
 * Tracking refs (refs/notes/remotes/<remote>/factory) that hold a note on `commit`. Used to tell a
 * reader that notes were fetched but not merged into refs/notes/factory yet.
 */
export function unmergedNoteRefs(cwd: string, commit: string, refs = trackingRefs(cwd)): string[] {
  return refs.filter((ref) => tryGit(cwd, ["notes", `--ref=${ref}`, "list", commit]).status === 0);
}

/** Every refs/notes/remotes/<remote>/factory in the repository. */
export function trackingRefs(cwd: string): string[] {
  const r = tryGit(cwd, ["for-each-ref", "--format=%(refname)", "refs/notes/remotes/"]);
  if (r.status !== 0) return [];
  return r.stdout
    .toString("utf8")
    .split("\n")
    .filter((ref) => /^refs\/notes\/remotes\/.+\/factory$/.test(ref));
}
