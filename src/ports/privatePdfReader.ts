export type PrivatePdfResult<T extends object = object> =
  | ({ readonly status: "ok"; readonly page_count: number } & T)
  | { readonly status: "page_out_of_range"; readonly page_count: number }
  | { readonly status: "password_required" | "invalid_pdf" };

export type PrivatePdfPage = PrivatePdfResult<{ readonly text: string }>;

export interface PrivatePdfRangeSource {
  readonly byte_length: number;
  read(begin: number, end: number): Uint8Array;
}

export type PrivatePdfInput = Uint8Array | PrivatePdfRangeSource;

export type ReadPrivatePdfPage = (
  bytes: PrivatePdfInput,
  pageNumber: number,
) => Promise<PrivatePdfPage>;

export interface PrivatePdfPreview {
  inspect(bytes: PrivatePdfInput, pageNumber: number): Promise<PrivatePdfResult>;
  render(bytes: PrivatePdfInput, pageNumber: number): Promise<PrivatePdfResult<{ readonly png: Uint8Array }>>;
}
