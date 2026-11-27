export const TABLE_PREVIEW_ROWS = 30;
export const TABLE_PREVIEW_COLUMNS = 12;
export const TABLE_PREVIEW_CELL_CHARS = 1_024;

export interface TablePreviewWindow {
  readonly rows: readonly (readonly string[])[];
  readonly columnCount: number;
  readonly nextRow: number | undefined;
  readonly nextColumn: number | undefined;
  readonly clipped: boolean;
}
