export interface PresentationSlide {
  readonly title: string;
  readonly body?: readonly string[] | undefined;
  readonly notes?: string | undefined;
  readonly layout?: "title" | "content" | undefined;
}

export type RenderPrivatePresentation = (
  slides: readonly PresentationSlide[],
  signal?: AbortSignal,
) => Promise<Buffer>;
