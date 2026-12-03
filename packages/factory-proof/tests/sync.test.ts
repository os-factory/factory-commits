import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTE_TYPE } from "../src/constants.js";
import type { Attestation } from "../src/note.js";
import { combineNotes } from "../src/sync.js";
import { cli, commitFile, entry, examplePredicate, git, repo, sh, tempDir, writeEntries, writeRawNote } from "./helpers.js";

const NOTES = "refs/notes/factory";
const TRACKING = "refs/notes/remotes/origin/factory";

interface SyncJson {
  remote: string;
  trackingRef: string;
  fetched: boolean;
  combined: string[];
  pushed: boolean;
  notes: string | null;
  unsafeRefspecs: string[];
}

interface VerifyJson {
  commits: Array<{
    commit: string;
    level: string;
    problems: Array<{ code: string }>;
  }>;
}

/** A bare remote and a clone `a` with one pushed commit. */
function world(): { remote: string; a: string } {
  const remote = tempDir();
  git(remote, "init", "-q", "--bare", "-b", "main");
  const a = repo();
  git(a, "remote", "add", "origin", remote);
  git(a, "push", "-q", "origin", "main");
  return { remote, a };
}

function clone(remote: string): string {
  const d = tempDir();
  sh(d, "git", ["clone", "-q", remote, "."]);
  return d;
}

/** A passing factory-run entry for `rev`; `run` makes entries for the same tree differ. */
function proof(d: string, rev = "HEAD", run = "01JD4X7Q"): Attestation {
  const predicate = examplePredicate();
  predicate["run"] = {
    ...(predicate["run"] as Record<string, unknown>),
    id: run,
  };
  return entry({ tree: git(d, "rev-parse", `${rev}^{tree}`), predicate });
}

function digests(d: string, rev = "HEAD", ref = NOTES): string[] {
  const note = JSON.parse(git(d, "notes", `--ref=${ref}`, "show", rev)) as {
    attestations: Array<{ digest: string }>;
  };
  return note.attestations.map((a) => a.digest).sort();
}

const refOf = (d: string, ref: string): string | null => {
  try {
    return git(d, "rev-parse", "--verify", "--quiet", ref);
  } catch {
    return null;
  }
};

const syncJson = (d: string, ...args: string[]): SyncJson => {
  const r = cli(d, ["sync", ...args, "--json"]);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.json() as SyncJson;
};

describe("git factory setup (notes layout)", () => {
  it("fetches the remote's notes into a tracking ref, never into refs/notes/factory", () => {
    const { a } = world();
    expect(cli(a, ["setup", "--json"]).json()).toEqual({
      remote: "origin",
      fetchRefspec: true,
      rewriteRef: true,
      migrated: false,
      changed: true,
    });
    const fetch = git(a, "config", "--get-all", "remote.origin.fetch").split("\n");
    expect(fetch).toContain(`+${NOTES}:${TRACKING}`);
    expect(fetch.some((r) => r.endsWith(`:${NOTES}`))).toBe(false);
  });

  it("replaces the old forced refspec, says so, and is idempotent afterwards", () => {
    const { a } = world();
    git(a, "config", "--add", "remote.origin.fetch", `+${NOTES}:${NOTES}`);
    git(a, "config", "--add", "notes.rewriteRef", NOTES);
    const human = cli(a, ["setup"]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain("replaced the fetch refspec into refs/notes/factory");
    expect(human.stdout).toContain(TRACKING);
    expect(git(a, "config", "--get-all", "remote.origin.fetch").split("\n")).toEqual([
      "+refs/heads/*:refs/remotes/origin/*",
      `+${NOTES}:${TRACKING}`,
    ]);
    expect(cli(a, ["setup", "--json"]).json()).toEqual({
      remote: "origin",
      fetchRefspec: true,
      rewriteRef: true,
      migrated: false,
      changed: false,
    });
  });

  it("also removes a non-forced refspec into refs/notes/factory", () => {
    const { a } = world();
    git(a, "config", "--add", "remote.origin.fetch", `${NOTES}:${NOTES}`);
    expect((cli(a, ["setup", "--json"]).json() as { migrated: boolean }).migrated).toBe(true);
    expect(git(a, "config", "--get-all", "remote.origin.fetch")).not.toContain(`:${NOTES}\n`);
  });

  it("a plain git fetch no longer touches local refs/notes/factory", () => {
    const { a, remote } = world();
    writeEntries(a, "HEAD", [proof(a, "HEAD", "REMOTE")]);
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    cli(b, ["setup"]);
    writeEntries(b, "HEAD", [proof(b, "HEAD", "LOCAL")]);
    const before = refOf(b, NOTES);
    git(b, "fetch", "-q", "origin");
    git(b, "fetch", "-q", "origin", `${NOTES}:refs/notes/other`);
    expect(refOf(b, NOTES)).toBe(before);
    expect(refOf(b, TRACKING)).toBe(refOf(a, NOTES));
  });
});

describe("git factory sync", () => {
  it("pushes local notes when the remote has none, then is idempotent", () => {
    const { a, remote } = world();
    cli(a, ["setup"]);
    writeEntries(a, "HEAD", [proof(a)]);
    const first = syncJson(a);
    expect(first).toMatchObject({
      fetched: false,
      combined: [],
      pushed: true,
      notes: refOf(a, NOTES),
      unsafeRefspecs: [],
    });
    expect(refOf(remote, NOTES)).toBe(refOf(a, NOTES));
    expect(refOf(a, TRACKING)).toBe(refOf(a, NOTES));
    const again = syncJson(a);
    expect(again).toMatchObject({
      fetched: true,
      combined: [],
      pushed: false,
      notes: first.notes,
    });
    expect(cli(a, ["sync"]).stdout).toContain("already matches origin");
  });

  it("does nothing when neither side has notes", () => {
    const { a, remote } = world();
    expect(syncJson(a)).toMatchObject({
      fetched: false,
      pushed: false,
      notes: null,
    });
    expect(refOf(a, NOTES)).toBeNull();
    expect(refOf(remote, NOTES)).toBeNull();
  });

  it("merges disjoint notes from both sides and pushes the result", () => {
    const { a, remote } = world();
    const first = git(a, "rev-parse", "HEAD");
    writeEntries(a, first, [proof(a, first)]);
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    cli(b, ["setup"]);
    const second = commitFile(b, "b.txt", "b\n", "feat: second\n");
    git(b, "push", "-q", "origin", "main");
    writeEntries(b, second, [proof(b, second)]);
    // A non-fast-forward push is what users hit before: sync is the way out.
    expect(() => git(b, "push", "-q", "origin", NOTES)).toThrow();
    const r = syncJson(b);
    expect(r).toMatchObject({ fetched: true, combined: [], pushed: true });
    expect(digests(b, first)).toEqual([proof(a, first).digest]);
    expect(digests(b, second)).toEqual([proof(b, second).digest]);
    expect(refOf(remote, NOTES)).toBe(refOf(b, NOTES));
    // The merge keeps local history: the old local notes commit is an ancestor.
    expect(git(b, "rev-list", "--parents", "-n", "1", NOTES).split(" ")).toHaveLength(3);
  });

  it("combines two different notes on the same commit into one note the verifier accepts", () => {
    const { a, remote } = world();
    const head = git(a, "rev-parse", "HEAD");
    const theirs = proof(a, head, "REMOTE");
    writeRawNote(
      a,
      head,
      JSON.stringify({
        type: NOTE_TYPE,
        attestations: [theirs],
        summary: { verdict: "pass", by: "remote" },
      }),
    );
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    cli(b, ["setup"]);
    const mine = proof(b, head, "LOCAL");
    writeEntries(b, head, [mine]);
    const r = syncJson(b);
    expect(r).toMatchObject({ fetched: true, combined: [head], pushed: true });
    expect(digests(b, head)).toEqual([mine.digest, theirs.digest].sort());
    expect(
      (
        JSON.parse(git(b, "notes", `--ref=${NOTES}`, "show", head)) as {
          summary: unknown;
        }
      ).summary,
    ).toEqual({ verdict: "pass", by: "remote" });
    const v = cli(b, ["verify", "HEAD", "--json"]);
    expect(v.status).toBe(0);
    expect((v.json() as VerifyJson).commits[0]).toMatchObject({
      level: "L1",
      problems: [],
    });
    // The other side picks the combined note up by fast-forward.
    cli(a, ["setup"]);
    expect(syncJson(a)).toMatchObject({
      fetched: true,
      combined: [],
      pushed: false,
    });
    expect(digests(a, head)).toEqual(digests(b, head));
  });

  it("refuses to combine a note it cannot parse and leaves refs/notes/factory alone", () => {
    const { a, remote } = world();
    writeRawNote(a, "HEAD", "not json");
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    writeEntries(b, "HEAD", [proof(b)]);
    const before = refOf(b, NOTES);
    const r = cli(b, ["sync"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("remote note is not valid JSON");
    expect(r.stderr).toContain("refs/notes/factory is unchanged");
    expect(refOf(b, NOTES)).toBe(before);
    expect(refOf(remote, NOTES)).toBe(refOf(a, NOTES));
    expect(git(b, "rev-parse", "--git-path", "NOTES_MERGE_PARTIAL")).toBeTruthy();
    expect(cli(b, ["sync"]).stderr).not.toContain("in progress");
  });

  it("keeps local notes even when the old forced refspec is still configured, and warns", () => {
    const { a, remote } = world();
    writeEntries(a, "HEAD", [proof(a, "HEAD", "REMOTE")]);
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    git(b, "config", "--add", "remote.origin.fetch", `+${NOTES}:${NOTES}`);
    writeEntries(b, "HEAD", [proof(b, "HEAD", "LOCAL")]);
    const r = cli(b, ["sync", "--json"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("run git factory setup");
    expect((r.json() as SyncJson).unsafeRefspecs).toEqual([`+${NOTES}:${NOTES}`]);
    expect(digests(b)).toEqual([proof(b, "HEAD", "LOCAL").digest, proof(a, "HEAD", "REMOTE").digest].sort());
  });

  it("--no-push merges without publishing", () => {
    const { a, remote } = world();
    writeEntries(a, "HEAD", [proof(a)]);
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    const second = commitFile(b, "b.txt", "b\n", "feat: second\n");
    writeEntries(b, second, [proof(b, second)]);
    const remoteBefore = refOf(remote, NOTES);
    expect(syncJson(b, "--no-push")).toMatchObject({
      fetched: true,
      pushed: false,
    });
    expect(refOf(remote, NOTES)).toBe(remoteBefore);
    expect(digests(b, "HEAD~1")).toEqual([proof(a).digest]);
  });

  it("lets a fresh clone verify: verify points at sync, sync --no-push makes the note readable", () => {
    const { a, remote } = world();
    writeEntries(a, "HEAD", [proof(a)]);
    git(a, "push", "-q", "origin", NOTES);
    const b = clone(remote);
    cli(b, ["setup"]);
    git(b, "fetch", "-q", "origin");
    const before = cli(b, ["verify", "HEAD"]);
    expect(before.status).toBe(1);
    expect(before.stderr).toContain(`have a note in ${TRACKING}`);
    expect(before.stderr).toContain("git factory sync origin --no-push");
    syncJson(b, "--no-push");
    const after = cli(b, ["verify", "HEAD", "--json"]);
    expect(after.status).toBe(0);
    expect(after.stderr).toBe("");
    expect((after.json() as VerifyJson).commits[0]?.level).toBe("L1");
  });

  it("names a missing remote", () => {
    const d = repo();
    const r = cli(d, ["sync", "upstream"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("no remote named upstream");
  });
});

describe("combineNotes", () => {
  it("unions attestations by digest and merges signatures of a shared entry", () => {
    const d = tempDir();
    const base = proof(repoAt(d));
    const signed = (sig: string): Attestation => ({
      ...base,
      envelope: { ...base.envelope, signatures: [{ keyid: "", sig }] },
    });
    const other = proof(d, "HEAD", "OTHER");
    const note = combineNotes(
      { type: NOTE_TYPE, attestations: [signed("A")] },
      { type: NOTE_TYPE, attestations: [signed("B"), other] },
    );
    expect(note.attestations.map((x) => x.digest)).toEqual([base.digest, other.digest]);
    expect(note.attestations[0]?.envelope.signatures.map((s) => s.sig)).toEqual(["A", "B"]);
  });
});

function repoAt(d: string): string {
  git(d, "init", "-q", "-b", "main");
  commitFile(d, "a.txt", "a\n", "feat: x\n");
  return d;
}
