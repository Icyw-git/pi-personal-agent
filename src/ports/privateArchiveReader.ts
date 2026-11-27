import type { PrivatePdfRangeSource } from "./privatePdfReader.js";

export interface PrivateArchiveEntry {
  readonly index: number;
  readonly path: string;
  readonly byte_length: number;
  readonly compressed_length: number;
  readonly protected: boolean;
}

export interface PrivateArchiveListing {
  readonly total_entries: number;
  readonly entries: readonly PrivateArchiveEntry[];
  readonly truncated: boolean;
  readonly skipped_unsafe: number;
}

export interface PrivateArchiveEntryBytes {
  readonly path: string;
  readonly data: Uint8Array;
}

export type PrivateArchiveInput = Uint8Array | PrivatePdfRangeSource;

export interface PrivateArchiveReader {
  list(input: PrivateArchiveInput, signal?: AbortSignal): Promise<PrivateArchiveListing>;
  readEntry(
    input: PrivateArchiveInput,
    index: number,
    signal?: AbortSignal,
    maxBytes?: number,
  ): Promise<PrivateArchiveEntryBytes>;
}
