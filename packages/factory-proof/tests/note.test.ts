import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Attestation } from "../src/note.js";
import { CLI, GIT_ENV, cli, commitFile, entry, examplePredicate, git, repo, sh, tempDir } from "./helpers.js";

interface CliAsyncResult {
  status: number;
  stdout: string;
  stderr: string;
}

function cliAsync(cwd: string, args: string[]): Promise<CliAsyncResult> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { cwd, env: GIT_ENV });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    p.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    p.on("close", (code) => resolve({ status: code ?? -1, stdout, stderr }));
  });
}

function proofFor(d: string, rev: string, tag: string): Attestation {
  const commit = git(d, "rev-parse", rev);
  const tree = git(d, "rev-parse", `${rev}^{tree}`);
  const base = examplePredicate();
  const run = { ...(base["run"] as Record<string, unknown>), id: `run-${tag}` };
  return entry({ tree, commit, predicate: { ...base, run } });
}

function writeAttestation(d: string, name: string, a: Attestation): string {
  const f = join(d, name);
  writeFileSync(f, JSON.stringify(a));
  return f;
}

function noteDigests(d: string, rev: string): string[] {
  const raw = git(d, "notes", "--ref=refs/notes/factory", "show", rev);
  const note = JSON.parse(raw) as { attestations: Array<{ digest: string }> };
  return note.attestations.map((a) => a.digest).sort();
}

describe("git factory note add concurrency", () => {
  it("keeps all 12 notes when 12 note add run in parallel on different commits", async () => {
    const d = repo();
    const commits = [git(d, "rev-parse", "HEAD")];
    for (let i = 1; i < 12; i++) commits.push(commitFile(d, `f${i}.txt`, `${i}\n`, `feat: c${i}\n`));
    const files = commits.map((c, i) => writeAttestation(d, `att${i}.json`, proofFor(d, c, `diff-${i}`)));
    for (let round = 0; round < 3; round++) {
      git(d, "update-ref", "-d", "refs/notes/factory");
      const results = await Promise.all(
        files.map((f, i) => cliAsync(d, ["note", "add", commits[i]!, "--attestation", f, "--json"])),
      );
      for (const r of results) expect(r.status).toBe(0);
      const listed = git(d, "notes", "--ref=refs/notes/factory", "list").split("\n").filter(Boolean);
      expect(listed).toHaveLength(12);
    }
  });

  it("keeps all 4 attestations when 4 note add run in parallel on the same commit", async () => {
    const d = repo();
    const head = git(d, "rev-parse", "HEAD");
    const proofs = [0, 1, 2, 3].map((i) => proofFor(d, "HEAD", `same-${i}`));
    const files = proofs.map((a, i) => writeAttestation(d, `same${i}.json`, a));
    for (let round = 0; round < 4; round++) {
      git(d, "update-ref", "-d", "refs/notes/factory");
      const results = await Promise.all(files.map((f) => cliAsync(d, ["note", "add", "HEAD", "--attestation", f, "--json"])));
      for (const r of results) expect(r.status).toBe(0);
      expect(noteDigests(d, head)).toEqual(proofs.map((p) => p.digest).sort());
    }
  });

  it("adds several --attestation in one update", () => {
    const d = repo();
    const head = git(d, "rev-parse", "HEAD");
    const proofs = [0, 1, 2].map((i) => proofFor(d, "HEAD", `multi-${i}`));
    const files = proofs.map((a, i) => writeAttestation(d, `m${i}.json`, a));
    const r = cli(d, [
      "note",
      "add",
      "HEAD",
      "--attestation",
      files[0]!,
      "--attestation",
      files[1]!,
      "--attestation",
      files[2]!,
      "--json",
    ]);
    expect(r.status).toBe(0);
    expect(r.json()).toEqual({ commit: head, added: true });
    expect(noteDigests(d, head)).toEqual(proofs.map((p) => p.digest).sort());
    expect(git(d, "rev-list", "--count", "refs/notes/factory")).toBe("1");
    const again = cli(d, ["note", "add", "HEAD", "--attestation", files[0]!, "--attestation", files[1]!, "--json"]);
    expect(again.status).toBe(0);
    expect(again.json()).toEqual({ commit: head, added: false });
  });

  it("exits non-zero and does not report added when the notes ref cannot be updated", () => {
    const d = repo();
    const f = writeAttestation(d, "lock.json", proofFor(d, "HEAD", "lock"));
    mkdirSync(join(d, ".git", "refs", "notes"), { recursive: true });
    writeFileSync(join(d, ".git", "refs", "notes", "factory.lock"), "held");
    const r = cli(d, ["note", "add", "HEAD", "--attestation", f, "--json"]);
    expect(r.status).toBe(2);
    expect(r.stdout).not.toContain('"added":true');
    expect(r.stderr).toContain("cannot update refs/notes/factory");
  });

  it("keeps a note added while sync merges the remote's notes", async () => {
    const d = repo();
    commitFile(d, "b.txt", "b\n", "feat: b\n");
    commitFile(d, "c.txt", "c\n", "feat: c\n");
    commitFile(d, "d.txt", "d\n", "feat: d\n");
    const remote = tempDir();
    git(remote, "init", "-q", "--bare");
    git(d, "remote", "add", "origin", remote);
    git(d, "push", "-q", "origin", "main");
    const other = tempDir();
    sh(tempDir(), "git", ["clone", "-q", "-b", "main", remote, other]);
    const remoteProof = proofFor(other, "HEAD~3", "remote");
    const remoteFile = writeAttestation(other, "remote.json", remoteProof);
    expect(cli(other, ["note", "add", "HEAD~3", "--attestation", remoteFile]).status).toBe(0);
    git(other, "push", "-q", "origin", "refs/notes/factory:refs/notes/factory");
    const localProof = proofFor(d, "HEAD~2", "local");
    const localFile = writeAttestation(d, "local.json", localProof);
    expect(cli(d, ["note", "add", "HEAD~2", "--attestation", localFile]).status).toBe(0);
    const newProof = proofFor(d, "HEAD~1", "new");
    const newFile = writeAttestation(d, "new.json", newProof);
    const [s, n] = await Promise.all([
      cliAsync(d, ["sync", "--no-push", "--json"]),
      cliAsync(d, ["note", "add", "HEAD~1", "--attestation", newFile, "--json"]),
    ]);
    expect(s.status).toBe(0);
    expect(n.status).toBe(0);
    expect(noteDigests(d, git(d, "rev-parse", "HEAD~3"))).toEqual([remoteProof.digest]);
    expect(noteDigests(d, git(d, "rev-parse", "HEAD~2"))).toEqual([localProof.digest]);
    expect(noteDigests(d, git(d, "rev-parse", "HEAD~1"))).toEqual([newProof.digest]);
  });
});
