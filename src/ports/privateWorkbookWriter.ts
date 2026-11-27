export type WorkbookCell = string | number | boolean | null;

export interface WorkbookSheet {
  readonly name: string;
  readonly rows: readonly (readonly WorkbookCell[])[];
  readonly header_row?: boolean | undefined;
}

export type RenderPrivateWorkbook = (
  sheets: readonly WorkbookSheet[],
  signal?: AbortSignal,
) => Promise<Buffer>;
