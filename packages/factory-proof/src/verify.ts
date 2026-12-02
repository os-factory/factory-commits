import {
  CARRIED_RUN_PREDICATE_TYPE,
  FACTORY_RUN_PREDICATE_TYPE,
  INFORMATIONAL_CODES,
  type Level,
  levelRank,
  type Problem,
  type ProblemCode,
} from "./constants.js";
import { checkCarriedStatement, type CarriedStatement } from "./carried.js";
import { pae } from "./dsse.js";
import { checkFactoryRunStatement, decodeEntry } from "./entry.js";
import { type Attestation, readNoteRaw } from "./note.js";
import { resolveTree } from "./repo.js";
import { validateNote } from "./schema.js";
import { sshVerify } from "./ssh.js";
import type { Verdict } from "./statement.js";
import { factoryTrailerName, isValidTrailer, readCommitTrailers, type Trailer } from "./trailers.js";

export interface CommitResult {
  commit: string;
  level: Level;
  problems: Problem[];
  /**
   * extensions/carried-proof.md: present only when the level comes from a carried proof (accepted
   * with `acceptCarried`): the commit the original factory-run proof was attached to.
   */
  carriedFrom?: string;
}

export interface VerifyOptions {
  /** ssh allowed_signers file. Without it signatures are not checked and L2 is never reached. */
  allowedSigners?: string;
  /** Accept carried-run statements (extensions/carried-proof.md) as carried L1. Off by default. */
  acceptCarried?: boolean;
}

export interface AttestationCheck {
  /** The digest the note claims. */
  digest: string;
  problems: Problem[];
  /** True when the attestation passed every check of SPEC §9 step 3 (any verdict). */
  valid: boolean;
  verdict?: Verdict;
  payload?: Buffer;
  /** For a valid carried-run statement: the decoded statement. Never counts as a run on this tree. */
  carried?: CarriedStatement;
}

export interface CheckContext {
  commit: string;
  tree: string;
  /** Repository to read; needed to check carried-run statements. */
  cwd?: string;
  /** Check carried-run statements (extensions/carried-proof.md §5) instead of reporting PREDICATE_UNKNOWN. */
  acceptCarried?: boolean;
}

function short(digest: string): string {
  return digest.startsWith("sha256:") ? digest.slice(0, 19) : digest;
}

/** SPEC §9 step 3 for one note entry, stopping at the first failing check. */
export function checkAttestation(entry: Attestation, ctx: CheckContext): AttestationCheck {
  const id = short(entry.digest);
  const fail = (code: ProblemCode, message: string, payload?: Buffer): AttestationCheck => ({
    digest: entry.digest,
    problems: [{ code, message: `${id}: ${message}` }],
    valid: false,
    payload,
  });
  const decoded = decodeEntry(entry);
  if (!decoded.ok) return fail(decoded.code, decoded.message, decoded.payload);
  const { statement, payload } = decoded;
  if (statement.predicateType === CARRIED_RUN_PREDICATE_TYPE && ctx.acceptCarried && ctx.cwd !== undefined) {
    const carried = checkCarriedStatement(ctx.cwd, statement, ctx);
    if (!carried.ok) return fail(carried.code, carried.message, payload);
    return { digest: entry.digest, problems: [], valid: true, verdict: "pass", payload, carried: carried.statement };
  }
  if (statement.predicateType !== FACTORY_RUN_PREDICATE_TYPE) {
    return fail("PREDICATE_UNKNOWN", `predicate type ${statement.predicateType} is not recognized`, payload);
  }
  const check = checkFactoryRunStatement(statement, ctx);
  if (!check.ok) return fail(check.code, check.message, payload);
  return { digest: entry.digest, problems: [], valid: true, verdict: check.verdict, payload };
}

/** SPEC §9 step 1: trailer problems and whether the commit reaches L0. */
export function checkTrailers(trailers: readonly Trailer[]): {
  linked: boolean;
  attestationDigests: string[];
  problems: Problem[];
} {
  const problems: Problem[] = [];
  const attestationDigests: string[] = [];
  let linked = false;
  for (const t of trailers) {
    const name = factoryTrailerName(t.key);
    if (!name) continue;
    if (!isValidTrailer(name, t.value)) {
      problems.push({ code: "TRAILER_MALFORMED", message: `${name}: ${JSON.stringify(t.value)} does not match its grammar` });
      continue;
    }
    if (name === "Work-Unit" || name === "Factory-Run") linked = true;
    if (name === "Factory-Attestation") attestationDigests.push(t.value);
  }
  return { linked, attestationDigests, problems };
}

/** Runs the verification procedure (SPEC §9) on one commit. */
export function verifyCommit(cwd: string, commit: string, opts: VerifyOptions = {}): CommitResult {
  const tree = resolveTree(cwd, commit);
  const trailers = checkTrailers(readCommitTrailers(cwd, commit));
  const problems: Problem[] = [...trailers.problems];
  let level: Level = trailers.linked ? "L0" : "none";
  const noteDigests = new Set<string>();
  let carriedFrom: string | undefined;

  const raw = readNoteRaw(cwd, commit);
  if (raw !== null) {
    let doc: unknown;
    let parsed = true;
    try {
      doc = JSON.parse(raw);
    } catch {
      parsed = false;
      problems.push({ code: "NOTE_INVALID_JSON", message: "the note is not valid JSON" });
    }
    const schema = parsed ? validateNote(doc) : { valid: false };
    if (parsed && !schema.valid) {
      problems.push({ code: "NOTE_SCHEMA", message: `note schema: ${schema.error ?? "invalid"}` });
    }
    if (parsed && schema.valid) {
      const attestations = (doc as { attestations: Attestation[] }).attestations;
      let recorded = false;
      let signed = false;
      for (const entry of attestations) {
        noteDigests.add(entry.digest);
        const check = checkAttestation(entry, { commit, tree, cwd, acceptCarried: opts.acceptCarried });
        problems.push(...check.problems);
        if (!check.valid || !check.payload) continue;
        // A carried proof is capped at L1: its signatures are not checked (carried-proof.md §5).
        if (check.carried) {
          carriedFrom ??= check.carried.predicate.original.commit;
          continue;
        }
        const passing = check.verdict === "pass";
        if (passing) recorded = true;
        if (!opts.allowedSigners) continue;
        const paeBytes = pae(entry.envelope.payloadType, check.payload);
        for (const sig of entry.envelope.signatures) {
          const result = sshVerify(paeBytes, sig, opts.allowedSigners);
          const who = sig.keyid ? ` by ${sig.keyid}` : "";
          if (result === "valid") {
            if (passing) signed = true;
          } else if (result === "invalid") {
            problems.push({ code: "SIGNATURE_INVALID", message: `${short(entry.digest)}: signature${who} is invalid` });
          } else {
            problems.push({
              code: "SIGNATURE_UNVERIFIED",
              message: `${short(entry.digest)}: signature${who} cannot be checked against the allowed signers`,
            });
          }
        }
      }
      if (recorded) level = signed ? "L2" : "L1";
      else if (carriedFrom !== undefined) level = "L1";
      if (recorded) carriedFrom = undefined;
    }
  }

  for (const d of trailers.attestationDigests) {
    if (!noteDigests.has(d)) {
      problems.push({ code: "TRAILER_ATTESTATION_NOT_FOUND", message: `Factory-Attestation ${short(d)} is not in the note` });
    }
  }
  return carriedFrom === undefined ? { commit, level, problems } : { commit, level, problems, carriedFrom };
}

/** True when a result fails verification: below the minimum level or with a non-informational problem. */
export function isFailing(result: CommitResult, minLevel: Level): boolean {
  return levelRank(result.level) < levelRank(minLevel) || result.problems.some((p) => !INFORMATIONAL_CODES.has(p.code));
}
