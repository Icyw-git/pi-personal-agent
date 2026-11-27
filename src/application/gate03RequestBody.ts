import { AppError, isAppError } from "../contracts/errors.js";

export async function readGate03Text(
  request: Request,
  contentType: string,
  maxBytes: number,
): Promise<string> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== contentType || request.body === null) throw new AppError("invalid_request");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError("deadline_exceeded")), 5_000);
  });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), timeout]);
      if (part.done) return text + decoder.decode();
      total += part.value.byteLength;
      if (total > maxBytes) throw new AppError("payload_too_large");
      text += decoder.decode(part.value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw isAppError(error) ? error : new AppError("invalid_request");
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
