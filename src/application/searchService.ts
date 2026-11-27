/**
 * 本地搜索用例。
 *
 * 索引重建只收录当前仍可使用的对象：已遗忘的事实、已归档/忽略的收集项
 * 和被 tombstone 阻止的事实都不进入索引。
 */

import type {
  CommitmentState,
  FactState,
  InboxState,
} from "../contracts/common.js";
import type { PersonalFact, SearchDoc } from "../contracts/entities.js";
import type { InboxItemId } from "../contracts/ids.js";
import type { PrivateSearchHit } from "../contracts/views.js";
import { factStateAt, maxFactSourceRevision } from "../domain/fact.js";
import { tombstoneBlocks } from "../domain/tombstone.js";
import { parseInput, searchInputSchema } from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import {
  appendActivity,
  readObjectText,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";
import { readStoredEmail } from "./storedEmail.js";

const MAX_SEARCH_TEXT = 4_000;
const DEFAULT_CURRENT_SEARCH_RESULTS = 10;
const MAX_CURRENT_SEARCH_RESULTS = 50;
const DEFAULT_CURRENT_SEARCH_PREVIEW = 400;

export interface CurrentWorkspaceSearchInput {
  readonly query?: string | undefined;
  readonly fact_kind?: PersonalFact["kind"] | undefined;
  readonly limit?: number | undefined;
  readonly excerpt_chars?: number | undefined;
}

export interface CurrentWorkspaceSearchHit {
  readonly entity_kind: "inbox_item" | "commitment" | "fact";
  readonly state: InboxState | CommitmentState | FactState;
  readonly text: string;
  readonly time: string;
  readonly fact_kind?: PersonalFact["kind"] | undefined;
  readonly source_kind?: "email" | undefined;
}

export interface EmailSourceLocator {
  readonly object_id: InboxItemId;
  readonly revision: number;
}

function boundText(text: string): string {
  const normalized = text.replace(/\s+/gu, " ").trim();
  return normalized.length <= MAX_SEARCH_TEXT
    ? normalized
    : normalized.slice(0, MAX_SEARCH_TEXT);
}

function joinParts(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => part !== undefined).join(" ");
}

export interface RebuildSearchResult {
  readonly indexed: number;
}

export class SearchService {
  constructor(private readonly deps: ApplicationDeps) {}

  rebuild(actor: unknown): RebuildSearchResult {
    requireActor(actor);
    return runCommand(this.deps, "rebuildSearchIndex", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const docs: SearchDoc[] = [];
        const addDoc = (
          entityKind: SearchDoc["entity_kind"],
          entityId: string,
          revision: number,
          generation: number,
          text: string,
        ): void => {
          const bounded = boundText(text);
          if (bounded.length === 0) {
            return;
          }
          docs.push({
            entity_kind: entityKind,
            entity_id: entityId,
            revision,
            generation,
            text: bounded,
          });
        };

        for (const item of tx.listInboxItems()) {
          if (item.state === "archived" || item.state === "dismissed") {
            continue;
          }
          addDoc(
            "inbox_item",
            item.inbox_item_id,
            item.revision,
            item.generation,
            readObjectText(tx, item.content_ref, ""),
          );
        }

        for (const commitment of tx.listCommitments()) {
          if (commitment.state === "dismissed") {
            continue;
          }
          addDoc(
            "commitment",
            commitment.commitment_id,
            commitment.revision,
            commitment.generation,
            joinParts([
              readObjectText(tx, commitment.title_ref, ""),
              commitment.next_action_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.next_action_ref, ""),
              commitment.waiting_for_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.waiting_for_ref, ""),
              commitment.project_or_course_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.project_or_course_ref, ""),
            ]),
          );
        }

        for (const fact of tx.listFacts()) {
          if (this.isFactIndexable(tx, fact, now)) {
            addDoc(
              "fact",
              fact.fact_id,
              fact.revision,
              fact.generation,
              readObjectText(tx, fact.value_ref, ""),
            );
          }
        }

        tx.replaceSearchIndex(docs);
        appendActivity(
          this.deps,
          tx,
          now,
          "search.rebuilt",
          "search",
          "search_index",
          1,
          1,
        );
        return { indexed: docs.length };
      }),
    );
  }

  search(actor: unknown, input: unknown): readonly PrivateSearchHit[] {
    requireActor(actor);
    const parsed = parseInput(searchInputSchema, input);
    return runCommand(this.deps, "search", () =>
      this.deps.store.read((tx) => {
        const now = this.deps.clock.now();
        const excludedFacts = tx.listFacts()
          .filter((fact) => !this.isFactIndexable(tx, fact, now))
          .map(({ fact_id }) => fact_id);
        return tx.searchDocs(parsed.query, this.deps.limits.maxSearchResults, excludedFacts)
          .map((doc) => ({
            entity_kind: doc.entity_kind,
            entity_id: doc.entity_id,
            revision: doc.revision,
            generation: doc.generation,
            text: doc.text,
          }));
      }),
    );
  }

  /**
   * 直接搜索当前私密对象，不依赖可能尚未重建的持久索引。
   *
   * 返回给自然语言工具的结果不含内部标识、revision 或 generation；
   * 状态、时间与命中摘录足以让 Pi 回答用户，又不能让模型把内部标识
   * 当作可操作引用。调用方必须先核验配对设备仍有效。
   */
  searchCurrentForPairedDevice(
    actor: unknown,
    input: CurrentWorkspaceSearchInput,
    confirmedFactsOnly = false,
  ): {
    readonly hits: readonly CurrentWorkspaceSearchHit[];
    readonly total_matches: number;
    readonly email_sources?: readonly EmailSourceLocator[] | undefined;
  } {
    requirePairedDeviceActor(actor);
    const query = normalizeSearchText(input.query ?? "");
    if (query.length === 0 && input.fact_kind === undefined) {
      return { hits: [], total_matches: 0 };
    }
    const normalizedQuery = query.toLocaleLowerCase("zh-CN");
    const factKindFilter = input.fact_kind;
    const confirmedOnly = confirmedFactsOnly || factKindFilter !== undefined;
    const limit = Math.max(
      1,
      Math.min(
        input.limit ?? DEFAULT_CURRENT_SEARCH_RESULTS,
        MAX_CURRENT_SEARCH_RESULTS,
      ),
    );
    const excerptChars = Math.max(
      120,
      Math.min(
        input.excerpt_chars ?? DEFAULT_CURRENT_SEARCH_PREVIEW,
        800,
      ),
    );

    return runCommand(this.deps, "search", () =>
      this.deps.store.read((tx) => {
        const now = this.deps.clock.now();
        const collected: Array<
          CurrentWorkspaceSearchHit & {
            readonly match_index: number;
            readonly entity_id: string;
            readonly email_source?: EmailSourceLocator | undefined;
          }
        > = [];

        const add = (
          entityKind: CurrentWorkspaceSearchHit["entity_kind"],
          entityId: string,
          state: CurrentWorkspaceSearchHit["state"],
          text: string,
          time: string,
          factKind?: PersonalFact["kind"],
          emailSource?: EmailSourceLocator,
        ): void => {
          const bounded = normalizeSearchText(text);
          const matchIndex = bounded
            .toLocaleLowerCase("zh-CN")
            .indexOf(normalizedQuery);
          if (matchIndex === -1 || bounded.length === 0) {
            return;
          }
          collected.push({
            entity_kind: entityKind,
            state,
            text: previewAroundMatch(bounded, matchIndex, excerptChars),
            time,
            match_index: matchIndex,
            entity_id: entityId,
            ...(factKind === undefined ? {} : { fact_kind: factKind }),
            email_source: emailSource,
          });
        };

        for (const item of factKindFilter === undefined ? tx.listInboxItems() : []) {
          if (item.state === "archived" || item.state === "dismissed") {
            continue;
          }
          const content = readObjectText(tx, item.content_ref, "");
          const isEmail = item.source.source_kind === "email";
          const email = isEmail ? readStoredEmail(content) : undefined;
          add(
            "inbox_item",
            item.inbox_item_id,
            item.state,
            email === undefined ? content : joinParts([email.subject, email.from, email.body]),
            item.updated_at,
            undefined,
            isEmail
              ? { object_id: item.inbox_item_id, revision: item.revision }
              : undefined,
          );
        }

        for (const commitment of factKindFilter === undefined ? tx.listCommitments() : []) {
          if (commitment.state === "dismissed") {
            continue;
          }
          add(
            "commitment",
            commitment.commitment_id,
            commitment.state,
            joinParts([
              readObjectText(tx, commitment.title_ref, ""),
              commitment.next_action_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.next_action_ref, ""),
              commitment.waiting_for_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.waiting_for_ref, ""),
              commitment.project_or_course_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.project_or_course_ref, ""),
            ]),
            commitment.updated_at,
          );
        }

        for (const fact of tx.listFacts()) {
          if ((factKindFilter !== undefined && fact.kind !== factKindFilter) ||
              (confirmedOnly && fact.state !== "confirmed") || !this.isFactIndexable(tx, fact, now)) {
            continue;
          }
          add(
            "fact",
            fact.fact_id,
            fact.state,
            readObjectText(tx, fact.value_ref, ""),
            fact.observed_at,
            fact.kind,
          );
        }

        collected.sort((left, right) =>
          left.match_index - right.match_index ||
          right.time.localeCompare(left.time) ||
          left.entity_kind.localeCompare(right.entity_kind) ||
          left.entity_id.localeCompare(right.entity_id)
        );
        const selected = collected.slice(0, limit);
        return {
          hits: selected.map((hit) => ({
            entity_kind: hit.entity_kind,
            state: hit.state,
            text: hit.text,
            time: hit.time,
            ...(hit.fact_kind === undefined ? {} : { fact_kind: hit.fact_kind }),
            ...(hit.email_source === undefined ? {} : { source_kind: "email" as const }),
          })),
          email_sources: selected.flatMap((hit) =>
            hit.email_source === undefined ? [] : [hit.email_source]),
          total_matches: collected.length,
        };
      }),
    );
  }

  private isFactIndexable(
    tx: DomainTransaction,
    fact: PersonalFact,
    now: string,
  ): boolean {
    const state = factStateAt(fact, now);
    if ((state !== "candidate" && state !== "confirmed") || !fact.allowed_purposes.includes("context_use")) {
      return false;
    }
    const tombstones = tx.listTombstonesFor("fact", fact.fact_id);
    return !tombstoneBlocks(
      tombstones,
      "fact",
      fact.fact_id,
      fact.generation,
      maxFactSourceRevision(fact),
    );
  }
}

function normalizeSearchText(text: string): string {
  return boundText(text);
}

function previewAroundMatch(
  text: string,
  matchIndex: number,
  maxChars: number,
): string {
  if (text.length <= maxChars) {
    return text;
  }
  const contextBefore = Math.max(
    0,
    Math.min(maxChars / 4, matchIndex),
  );
  const start = Math.max(
    0,
    Math.min(
      matchIndex - contextBefore,
      text.length - maxChars,
    ),
  );
  const end = start + maxChars;
  return [
    start > 0 ? "…" : "",
    text.slice(start, end),
    end < text.length ? "…" : "",
  ].join("");
}
