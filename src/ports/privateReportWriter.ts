export type RenderPrivateReport = (input: {
  readonly title: string;
  readonly text: string;
  readonly signal?: AbortSignal | undefined;
}) => Promise<Uint8Array>;
