import { describe, expect, it } from "vitest";
import { attest } from "../src/attest.js";
import { changeId } from "../src/carried.js";
import { carry } from "../src/carry.js";
import { CARRIED_RUN_PREDICATE_TYPE } from "../src/constants.js";
import { FactoryError } from "../src/exec.js";
import { readNoteRaw } from "../src/note.js";
import { verifyCommit } from "../src/verify.js";
import { cli, commitFile, entry, examplePredicate, git, repo, sh, writeEntries } from "./helpers.js";

const lines = (n: number, replace: Record<number, string> = {}): string =>
  Array.from({ length: n }, (_, i) => replace[i + 1] ?? String(i + 1)).join("\n") + "\n";

/**
 * main: f.txt (1..20). topic: line 15 → X, with a passing factory-run note (tag `original`).
 * main then moves (other.txt) and topic is rebased onto it.
 */
function rebasedRepo(): { d: string; original: string; oldBase: string } {
  const d = repo("chore: base\n");
  commitFile(d, "f.txt", lines(20), "chore: lines\n");
  const oldBase = git(d, "rev-parse", "HEAD");
  git(d, "checkout", "-q", "-b", "topic");
  const original = commitFile(d, "f.txt", lines(20, { 15: "X" }), "feat: x\n\nWork-Unit: github:575\n");
  attest(d, { predicate: examplePredicate(), writeNote: "HEAD" });
  git(d, "checkout", "-q", "main");
  commitFile(d, "other.txt", "other\n", "chore: main moves\n");
  git(d, "checkout", "-q", "topic");
  sh(d, "git", ["rebase", "-q", "main"], undefined, { GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z" });
  return { d, original, oldBase };
}

function level(d: string, rev: string, acceptCarried = false) {
  const r = verifyCommit(d, git(d, "rev-parse", rev), { acceptCarried });
  return { level: r.level, codes: r.problems.map((p) => p.code), carriedFrom: r.carriedFrom };
}

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof FactoryError) return e.message;
    throw e;
  }
  throw new Error("expected a refusal");
}

describe("change id", () => {
  it("is stable across a conflict-free rebase and ignores diff config", () => {
    const { d, original, oldBase } = rebasedRepo();
    const before = changeId(d, oldBase, original);
    expect(before).toMatch(/^[0-9a-f]{40}$/);
    expect(changeId(d, "main", "HEAD")).toBe(before);
    git(d, "config", "diff.noprefix", "true");
    git(d, "config", "diff.algorithm", "patience");
    git(d, "config", "diff.renames", "copies");
    expect(changeId(d, "main", "HEAD")).toBe(before);
  });

  it("changes with whitespace and is null for an empty diff", () => {
    const { d, original, oldBase } = rebasedRepo();
    const id = changeId(d, oldBase, original);
    commitFile(d, "f.txt", lines(20, { 15: "X " }), "fix: whitespace\n");
    expect(changeId(d, "main", "HEAD")).not.toBe(id);
    expect(changeId(d, "HEAD", "HEAD")).toBeNull();
  });
});

describe("carry", () => {
  it("writes a carried proof that only an accepting verifier counts, as L1 with carriedFrom", () => {
    const { d, original, oldBase } = rebasedRepo();
    expect(level(d, "HEAD")).toEqual({ level: "L0", codes: [], carriedFrom: undefined });
    const r = carry(d, { from: original, to: "HEAD", base: "main" });
    expect(r.original).toBe(original);
    expect(r.oldBase).toBe(oldBase);
    expect(r.base).toBe(git(d, "rev-parse", "main"));
    expect(r.noteWritten).toBe(git(d, "rev-parse", "HEAD"));
    expect(level(d, "HEAD")).toEqual({ level: "L0", codes: ["PREDICATE_UNKNOWN"], carriedFrom: undefined });
    expect(level(d, "HEAD", true)).toEqual({ level: "L1", codes: [], carriedFrom: original });
  });

  it("still verifies when the original commit is gone, if the original recorded its change", () => {
    const d = repo("chore: base\n");
    commitFile(d, "f.txt", lines(20), "chore: lines\n");
    const oldBase = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "-b", "topic");
    const original = commitFile(d, "f.txt", lines(20, { 15: "X" }), "feat: x\n");
    const change = { base: oldBase, patchId: changeId(d, oldBase, original) };
    const e = entry({ tree: git(d, "rev-parse", "HEAD^{tree}"), predicate: { ...examplePredicate(), change } });
    writeEntries(d, "HEAD", [e]);
    git(d, "checkout", "-q", "main");
    commitFile(d, "other.txt", "other\n", "chore: main moves\n");
    git(d, "checkout", "-q", "topic");
    sh(d, "git", ["rebase", "-q", "main"], undefined, { GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z" });
    carry(d, { from: original, to: "HEAD", base: "main" });
    git(d, "reflog", "expire", "--expire=now", "--all");
    sh(d, "rm", ["-f", ".git/ORIG_HEAD"]);
    git(d, "gc", "-q", "--prune=now");
    expect(sh(d, "sh", ["-c", `git cat-file -e ${original}^{commit} 2>/dev/null && echo present || echo gone`])).toBe("gone");
    expect(level(d, "HEAD", true)).toEqual({ level: "L1", codes: [], carriedFrom: original });
  });

  it("refuses a different change, a missing or failing original, and an empty change", () => {
    const { d, original } = rebasedRepo();
    commitFile(d, "f.txt", lines(20, { 14: "Y", 15: "X" }), "fix: conflict resolution\n");
    expect(refusal(() => carry(d, { from: original, to: "HEAD", base: "main" }))).toMatch(/the change differs/);
    expect(refusal(() => carry(d, { from: "main", to: "HEAD", base: "main" }))).toMatch(/has no note/);
    expect(refusal(() => carry(d, { from: original, to: "main", base: "main" }))).toMatch(/has no change/);
    expect(refusal(() => carry(d, { from: original, to: original, base: "main" }))).toMatch(/are the same/);

    const failing = rebasedRepo();
    const p = examplePredicate();
    const stages = (p["stages"] as Array<Record<string, unknown>>).map((s) => (s["id"] === "lint" ? { ...s, status: "failed" } : s));
    const tree = git(failing.d, "rev-parse", `${failing.original}^{tree}`);
    writeEntries(failing.d, failing.original, [entry({ tree, predicate: { ...p, stages, verdict: "fail" } })]);
    expect(refusal(() => carry(failing.d, { from: failing.original, to: "HEAD", base: "main" }))).toMatch(/no passing factory-run/);
  });

  it("flattens a second carry to the root factory-run", () => {
    const { d, original } = rebasedRepo();
    carry(d, { from: original, to: "HEAD", base: "main" });
    const first = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "main");
    commitFile(d, "more.txt", "more\n", "chore: main moves again\n");
    git(d, "checkout", "-q", "topic");
    sh(d, "git", ["rebase", "-q", "main"], undefined, { GIT_COMMITTER_DATE: "2026-01-03T00:00:00Z" });
    const r = carry(d, { from: first, to: "HEAD", base: "main" });
    expect(r.from).toBe(first);
    expect(r.original).toBe(original);
    expect(level(d, "HEAD", true)).toEqual({ level: "L1", codes: [], carriedFrom: original });
  });

  it("a run on the commit's own tree wins over a carried proof", () => {
    const { d, original } = rebasedRepo();
    carry(d, { from: original, to: "HEAD", base: "main" });
    attest(d, { predicate: examplePredicate(), writeNote: "HEAD" });
    expect(level(d, "HEAD", true)).toEqual({ level: "L1", codes: [], carriedFrom: undefined });
  });

  it("note add checks a carried entry like verify does", () => {
    const { d, original } = rebasedRepo();
    const r = carry(d, { from: original, to: "HEAD", base: "main", writeNote: false });
    expect(readNoteRaw(d, "HEAD")).toBeNull();
    commitFile(d, "g.txt", "g\n", "feat: more\n");
    const file = `${d}/carried.json`;
    sh(d, "sh", ["-c", `cat > ${file}`], JSON.stringify(r.attestation));
    const res = cli(d, ["note", "add", "HEAD", "--attestation", file]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/TREE_MISMATCH/);
    expect(cli(d, ["note", "add", "HEAD~1", "--attestation", file]).status).toBe(0);
  });
});

describe("cli", () => {
  it("carry --json and verify --accept-carried", () => {
    const { d, original } = rebasedRepo();
    const res = cli(d, ["carry", original, "HEAD", "--base", "main", "--json"]);
    expect(res.status).toBe(0);
    const out = res.json() as Record<string, unknown>;
    expect(out["original"]).toBe(original);
    expect((out["attestation"] as Record<string, unknown>)["predicateType"]).toBe(CARRIED_RUN_PREDICATE_TYPE);

    const strict = cli(d, ["verify", "HEAD"]);
    expect(strict.status).toBe(1);
    const accepted = cli(d, ["verify", "HEAD", "--accept-carried"]);
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toMatch(new RegExp(`L1 \\(carried from ${original.slice(0, 12)}\\)`));
    expect(cli(d, ["show", "HEAD"]).stdout).toMatch(`carried    from ${original}`);
  });

  it("verify --accept-carried passes next to a factory-run that notes.rewriteRef copied (#21)", () => {
    const d = repo("chore: base\n");
    git(d, "config", "notes.rewriteRef", "refs/notes/factory");
    commitFile(d, "f.txt", lines(20), "chore: lines\n");
    git(d, "checkout", "-q", "-b", "topic");
    const original = commitFile(d, "f.txt", lines(20, { 15: "X" }), "feat: x\n\nWork-Unit: github:575\n");
    attest(d, { predicate: examplePredicate(), writeNote: "HEAD" });
    git(d, "checkout", "-q", "main");
    commitFile(d, "other.txt", "other\n", "chore: main moves\n");
    git(d, "checkout", "-q", "topic");
    sh(d, "git", ["rebase", "-q", "main"], undefined, { GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z" });
    expect(level(d, "HEAD")).toEqual({ level: "L0", codes: ["TREE_MISMATCH"], carriedFrom: undefined });
    expect(cli(d, ["carry", original, "HEAD", "--base", "main"]).status).toBe(0);
    expect(level(d, "HEAD", true)).toEqual({ level: "L1", codes: ["TREE_MISMATCH"], carriedFrom: original });
    expect(cli(d, ["verify", "HEAD", "--accept-carried"]).status).toBe(0);
    expect(cli(d, ["verify", "HEAD"]).status).toBe(1);

    // A reword keeps the tree; the copied carried-run names the old commit.
    sh(d, "git", ["commit", "-q", "--amend", "-m", "feat: x, reworded\n\nWork-Unit: github:575\n"], undefined, {
      GIT_COMMITTER_DATE: "2026-01-03T00:00:00Z",
    });
    expect(level(d, "HEAD", true).codes.sort()).toEqual(["COMMIT_MISMATCH", "TREE_MISMATCH"]);
    expect(level(d, "HEAD", true).level).toBe("L0");
    expect(cli(d, ["carry", original, "HEAD", "--base", "main"]).status).toBe(0);
    expect(level(d, "HEAD", true)).toEqual({ level: "L1", codes: ["TREE_MISMATCH", "COMMIT_MISMATCH"], carriedFrom: original });
    expect(cli(d, ["verify", "HEAD", "--accept-carried"]).status).toBe(0);
  });

  it("carry needs --base", () => {
    const { d, original } = rebasedRepo();
    const res = cli(d, ["carry", original, "HEAD"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/usage: git factory carry/);
  });
});
