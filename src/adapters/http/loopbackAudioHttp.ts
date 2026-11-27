import { request } from "node:http";
import { Readable } from "node:stream";
import { AppError } from "../../contracts/errors.js";

/** Use the configured loopback endpoint directly, with no proxy or redirects. */
export function postLoopbackAudio(url: URL, encoded: Request, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: "POST", headers: Object.fromEntries(encoded.headers), agent: false, signal,
    }, (incoming) => {
      if (incoming.statusCode !== 200) {
        incoming.destroy();
        reject(new AppError("connector_unavailable", "本机语音服务暂不可用"));
        return;
      }
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>));
    });
    outgoing.once("error", reject);
    const body = Readable.fromWeb(encoded.body!);
    body.once("error", (error) => outgoing.destroy(error));
    body.pipe(outgoing);
  });
}
