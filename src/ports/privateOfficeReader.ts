import type { TablePreviewWindow } from "../contracts/tablePreview.js";
import type { PrivatePdfRangeSource } from "./privatePdfReader.js";

export type OfficeFormat = "docx" | "xlsx" | "pptx";

export interface WorksheetPosition {
  readonly row: number;
  readonly column: number;
  readonly row_count?: number;
  readonly column_count?: number;
}

export type WorksheetPreview =
  | (TablePreviewWindow & {
      readonly status: "ok";
      readonly rowNumbers: readonly number[];
      readonly previousRow: number | undefined;
    })
  | { readonly status: "empty" }
  | { readonly status: "out_of_range" };

export interface OfficeSectionInput {
  readonly section: number;
  readonly offset: number;
  readonly max_chars: number;
  readonly worksheet?: WorksheetPosition;
}

export type OfficeSection =
  | {
      readonly status: "ok";
      readonly title: string;
      readonly section_count: number;
      readonly content: string;
      readonly next_offset?: number;
      readonly worksheet?: WorksheetPreview;
    }
  | { readonly status: "section_out_of_range"; readonly section_count: number }
  | { readonly status: "protected_or_legacy" | "invalid_office" | "office_too_large" };

export type ReadPrivateOfficeSection = (
  bytes: Buffer | PrivatePdfRangeSource,
  format: OfficeFormat,
  input: OfficeSectionInput,
  signal?: AbortSignal,
) => Promise<OfficeSection>;

export type ReadPrivateWorkbookWindow = (
  file: PrivatePdfRangeSource,
  section: number,
  position: WorksheetPosition,
  signal?: AbortSignal,
) => Promise<OfficeSection>;
