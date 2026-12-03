import { NOTES_REF } from "./constants.js";
import { git, tryGit } from "./exec.js";
import { remoteExists } from "./repo.js";

/**
 * The forced refspec that earlier versions configured. Every fetch from the remote overwrote the
 * local `refs/notes/factory` with it, discarding notes that were not pushed yet. `setup` replaces it.
 */
export const LEGACY_NOTES_REFSPEC = `+${NOTES_REF}:${NOTES_REF}`;

/** @deprecated The unsafe forced refspec; use {@link notesFetchRefspec}. Kept for compatibility. */
export const NOTES_REFSPEC = LEGACY_NOTES_REFSPEC;

/** Where a remote's notes are fetched to: never `refs/notes/factory` itself. */
export function notesTrackingRef(remote: string): string {
  return `refs/notes/remotes/${remote}/factory`;
}

/** The fetch refspec `setup` configures: the remote's notes land in a tracking ref, merged by `sync`. */
export function notesFetchRefspec(remote: string): string {
  return `+${NOTES_REF}:${notesTrackingRef(remote)}`;
}

export interface SetupResult {
  remote: string;
  /** The fetch refspec is configured after the call (null when the remote does not exist). */
  fetchRefspec: boolean | null;
  rewriteRef: boolean;
  /** A refspec that fetched straight into refs/notes/factory was removed (by setup or undo). */
  migrated: boolean;
  changed: boolean;
}

function getAll(cwd: string, key: string): string[] {
  const r = tryGit(cwd, ["config", "--get-all", key]);
  return r.status === 0
    ? r.stdout.toString("utf8").split("\n").filter(Boolean)
    : [];
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True for a fetch refspec whose destination is the local notes ref itself (forced or not). */
export function fetchesIntoNotesRef(refspec: string): boolean {
  const dst = refspec.trim().replace(/^\+/, "").split(":")[1];
  return dst === NOTES_REF;
}

/** The configured fetch refspecs of a remote that write straight into refs/notes/factory. */
export function unsafeNotesRefspecs(cwd: string, remote: string): string[] {
  return getAll(cwd, `remote.${remote}.fetch`).filter(fetchesIntoNotesRef);
}

function unset(cwd: string, key: string, value: string): void {
  git(cwd, ["config", "--unset-all", key, `^${escape(value)}$`]);
}

/**
 * Idempotently configures (or with `undo`, removes) the notes fetch refspec and notes.rewriteRef.
 * The refspec fetches the remote's notes into {@link notesTrackingRef}; any refspec that fetches
 * into `refs/notes/factory` directly (as earlier versions configured) is removed.
 */
export function setup(
  cwd: string,
  remote = "origin",
  undo = false,
): SetupResult {
  let changed = false;
  let migrated = false;
  const fetchKey = `remote.${remote}.fetch`;
  let fetchRefspec: boolean | null = null;
  if (remoteExists(cwd, remote)) {
    const wanted = notesFetchRefspec(remote);
    const current = getAll(cwd, fetchKey);
    for (const unsafe of new Set(current.filter(fetchesIntoNotesRef))) {
      unset(cwd, fetchKey, unsafe);
      migrated = true;
      changed = true;
    }
    const present = current.includes(wanted);
    if (!undo && !present) {
      git(cwd, ["config", "--add", fetchKey, wanted]);
      changed = true;
    } else if (undo && present) {
      unset(cwd, fetchKey, wanted);
      changed = true;
    }
    fetchRefspec = !undo;
  }
  const rewrite = getAll(cwd, "notes.rewriteRef").includes(NOTES_REF);
  if (!undo && !rewrite) {
    git(cwd, ["config", "--add", "notes.rewriteRef", NOTES_REF]);
    changed = true;
  } else if (undo && rewrite) {
    unset(cwd, "notes.rewriteRef", NOTES_REF);
    changed = true;
  }
  return { remote, fetchRefspec, rewriteRef: !undo, migrated, changed };
}
