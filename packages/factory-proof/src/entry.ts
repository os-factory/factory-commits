import { PAYLOAD_TYPE, type ProblemCode } from "./constants.js";
import { decodeBase64, type Envelope, statementDigest } from "./dsse.js";
import type { Attestation } from "./note.js";
import { validateStatement } from "./schema.js";
import { recomputeVerdict, type Statement, type Verdict } from "./statement.js";

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export interface EntryFailure {
  ok: false;
  code: ProblemCode;
  message: string;
  payload?: Buffer;
}

export interface DecodedEntry {
  ok: true;
  /** A JSON object with a string `predicateType`; not yet checked against a schema. */
  statement: Record<string, unknown> & { predicateType: string };
  payload: Buffer;
}

/**
 * The checks of SPEC §9 step 3 every predicate type shares, in order: base64, digest,
 * payload type, JSON, and a string predicate type.
 */
export function decodeEntry(entry: Pick<Attestation, "digest" | "envelope">): DecodedEntry | EntryFailure {
  const env: Envelope = entry.envelope;
  const payload = decodeBase64(env.payload);
  if (!payload) return { ok: false, code: "STATEMENT_INVALID", message: "payload is not valid base64" };
  const actual = statementDigest(payload);
  if (actual !== entry.digest) return { ok: false, code: "DIGEST_MISMATCH", message: `payload digest is ${actual}`, payload };
  if (env.payloadType !== PAYLOAD_TYPE) {
    return { ok: false, code: "STATEMENT_INVALID", message: `payloadType is ${JSON.stringify(env.payloadType)}`, payload };
  }
  let statement: unknown;
  try {
    statement = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    return { ok: false, code: "STATEMENT_INVALID", message: "payload is not UTF-8 JSON", payload };
  }
  if (!isRecord(statement) || typeof statement["predicateType"] !== "string") {
    return { ok: false, code: "STATEMENT_INVALID", message: "payload is not a statement", payload };
  }
  return { ok: true, statement: statement as DecodedEntry["statement"], payload };
}

export type FactoryRunCheck =
  | { ok: true; statement: Statement; verdict: Verdict }
  | { ok: false; code: ProblemCode; message: string };

/**
 * The factory-run checks of SPEC §9 step 3 after the predicate type: statement schema, tree,
 * commit (when the statement names one) and verdict recomputation. `tree` is optional so a
 * carried original can be checked before its commit's tree is known.
 */
export function checkFactoryRunStatement(
  statement: Record<string, unknown>,
  ctx: { commit: string; tree?: string },
): FactoryRunCheck {
  const schema = validateStatement(statement);
  if (!schema.valid) return { ok: false, code: "STATEMENT_INVALID", message: `statement schema: ${schema.error}` };
  const s = statement as unknown as Statement;
  const subject = s.subject[0];
  if (ctx.tree !== undefined && subject.digest.gitTree !== ctx.tree) {
    return { ok: false, code: "TREE_MISMATCH", message: `statement tree ${subject.digest.gitTree} is not the commit tree ${ctx.tree}` };
  }
  if (subject.digest.gitCommit !== undefined && subject.digest.gitCommit !== ctx.commit) {
    return { ok: false, code: "COMMIT_MISMATCH", message: `statement commit ${subject.digest.gitCommit} is not ${ctx.commit}` };
  }
  const recorded = s.predicate["verdict"];
  const recomputed = recomputeVerdict(s.predicate);
  if (recorded !== recomputed) {
    return { ok: false, code: "VERDICT_MISMATCH", message: `recorded verdict ${String(recorded)}, recomputed ${recomputed}` };
  }
  return { ok: true, statement: s, verdict: recomputed };
}
