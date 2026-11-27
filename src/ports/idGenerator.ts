export const ID_KINDS = [
  "object",
  "inbox",
  "commitment",
  "fact",
  "tombstone",
  "event",
  "source",
  "request",
  "run",
  "projection",
  "plan",
  "draft",
  "upload",
  "upload_dispatch",
  "submit_plan",
  "submit_dispatch",
  "credential",
  "operation",
  "approval",
  "intent",
  "receipt",
  "outbox",
  "delivery",
  "attachment",
  "action_ref",
  "nonce",
  "device",
  "pairing",
  "challenge",
  "automation",
  "occurrence",
  "suggestion",
  "auth_session",
  "work_item",
  "public_conversation",
] as const;

export type IdKind = (typeof ID_KINDS)[number];

export interface IdGenerator {
  next(kind: IdKind): string;
}
