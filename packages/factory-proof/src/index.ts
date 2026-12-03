export * from "./constants.js";
export { FactoryError } from "./exec.js";
export { pae, decodeBase64, statementDigest, serializeStatement, makeEnvelope, envelopeDigest } from "./dsse.js";
export type { Envelope, Signature } from "./dsse.js";
export { validatePredicate, validateStatement, validateNote, validateCarriedPredicate, validateCarriedStatement } from "./schema.js";
export { buildStatement, recomputeVerdict, subjectName } from "./statement.js";
export type { Statement, Subject, Verdict, BuildStatementInput } from "./statement.js";
export {
  TRAILER_NAMES,
  isValidTrailer,
  factoryTrailerName,
  factoryTrailers,
  readCommitTrailers,
  parseTrailerLines,
  addTrailers,
  normalizeTrailerValue,
} from "./trailers.js";
export type { Trailer, TrailerName, TrailerInput } from "./trailers.js";
export { readNoteRaw, readNoteForWrite, mergeAttestations, writeNote, appendToNote } from "./note.js";
export type { Attestation, NoteDocument } from "./note.js";
export { sshSign, sshVerify, armoredSignature } from "./ssh.js";
export type { SignatureCheck } from "./ssh.js";
export { checkAttestation, checkTrailers, verifyCommit, isFailing } from "./verify.js";
export type { CommitResult, VerifyOptions, AttestationCheck, CheckContext } from "./verify.js";
export { decodeEntry, checkFactoryRunStatement } from "./entry.js";
export type { DecodedEntry, EntryFailure, FactoryRunCheck } from "./entry.js";
export { CHANGE_DIFF_ARGS, changeId, isAncestor, hasCommit, checkOriginal, checkCarriedStatement } from "./carried.js";
export type { CarriedPredicate, CarriedStatement, CarriedCheck } from "./carried.js";
export { carry } from "./carry.js";
export type { CarryOptions, CarryResult } from "./carry.js";
export { attest, addToNote } from "./attest.js";
export type { AttestOptions, AttestResult } from "./attest.js";
export {
  setup,
  NOTES_REFSPEC,
  LEGACY_NOTES_REFSPEC,
  notesFetchRefspec,
  notesTrackingRef,
  fetchesIntoNotesRef,
  unsafeNotesRefspecs,
} from "./setup.js";
export type { SetupResult } from "./setup.js";
export { sync, combineNotes, trackingRefs, unmergedNoteRefs } from "./sync.js";
export type { SyncOptions, SyncResult } from "./sync.js";
