export interface PrivateChartInput {
  readonly title: string;
  readonly unit?: string | undefined;
  readonly points: readonly { readonly label: string; readonly value: number }[];
}

/** Render a chart in memory, returning PNG bytes. */
export type RenderPrivateChart = (input: PrivateChartInput) => Promise<Buffer>;
