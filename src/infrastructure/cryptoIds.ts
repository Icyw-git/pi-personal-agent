import { randomUUID } from "node:crypto";
import type { IdGenerator, IdKind } from "../ports/idGenerator.js";

export class CryptoIdGenerator implements IdGenerator {
  next(kind: IdKind): string {
    return `${kind}_${randomUUID()}`;
  }
}
