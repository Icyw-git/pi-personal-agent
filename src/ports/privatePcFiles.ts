import type { CourseFileSnapshot } from "../contracts/course.js";
import type { PrivatePdfRangeSource } from "./privatePdfReader.js";

export interface PrivatePcFile {
  readonly folder_id: string;
  readonly folder_label: string;
  readonly relative_path: string;
  readonly name: string;
  readonly byte_length?: number;
  readonly modified_at?: string;
}

export interface PrivatePcFileMatch extends PrivatePcFile {
  /** 来源内部版本，用于绑定搜索所得文件标识。 */
  readonly version: string;
}

export interface PrivatePcPdfReference {
  readonly file: PrivatePcFile;
  readonly version: string;
  readonly page: number;
}

export interface PrivatePcWorkbookReference {
  readonly file: PrivatePcFile;
  readonly version: string;
  readonly section: number;
  readonly row: number;
  readonly column: number;
}

export interface PrivatePcSharedFileReference {
  readonly file: PrivatePcFile;
  readonly version: string;
}

export interface PrivatePcLocalFileReference {
  readonly file: { readonly name: string };
  readonly local_path: string;
  readonly version: string;
}

export type PrivatePcFileReference = PrivatePcSharedFileReference | PrivatePcLocalFileReference;
export type PrivatePcSharedReference = PrivatePcSharedFileReference | PrivatePcPdfReference | PrivatePcWorkbookReference;
export type PrivatePcReference = PrivatePcSharedReference | PrivatePcLocalFileReference;

export interface PrivatePcHistoryQuery {
  readonly shared_folder_ids: ReadonlySet<string>;
  readonly query?: string | undefined;
  readonly folder_id?: string | undefined;
  readonly relative_path?: string | undefined;
  readonly limit: number;
}

export interface PrivateLocalPcHistoryQuery {
  readonly query?: string | undefined;
  readonly request_query?: string | undefined;
  readonly scope?: "current_conversation" | "all_conversations" | undefined;
  readonly limit: number;
}

export interface PrivatePcHistoryResult<Reference extends PrivatePcReference = PrivatePcSharedReference> {
  readonly matches: readonly {
    readonly reference: Reference;
    readonly request_id: string;
    readonly requested_at: string;
    readonly assertAvailable: () => void;
  }[];
  readonly partial: boolean;
  readonly partial_reasons: readonly ("scan_limit" | "result_limit")[];
}

export interface PrivatePcFileSource {
  readonly folders: readonly { readonly id: string; readonly label: string }[];
  search(
    query: string,
    limit: number,
    folderId?: string,
    relativePath?: string,
    acceptName?: (name: string) => boolean,
  ): {
    readonly matches: readonly PrivatePcFileMatch[];
    readonly partial: boolean;
    readonly partial_reasons: readonly ("scan_limit" | "result_limit" | "unavailable")[];
    readonly folders: readonly { readonly id: string; readonly label: string }[];
    readonly unavailable_folders: number;
  };
  snapshot(file: PrivatePcFile, maxBytes: number): CourseFileSnapshot;
  read(file: PrivatePcFile, version: CourseFileSnapshot, maxBytes: number): Uint8Array;
  openRange(file: PrivatePcFile, expectedVersion?: string): PrivatePcFileRange;
}

export interface PrivatePcFileRange extends PrivatePdfRangeSource {
  readonly version: string;
  readonly modified_at: string;
  verify(): void;
  close(): void;
}
