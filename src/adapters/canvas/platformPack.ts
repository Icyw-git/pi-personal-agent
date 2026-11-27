/** Canvas 声明与惰性工厂；令牌回调由既有 vault 作用域提供。 */
import { definePlatformPack } from "../../application/platformPackRegistry.js";
import { CanvasReadConnector, type CanvasReadConnectorOptions } from "./canvasReadConnector.js";
import { CanvasUploadConnector } from "./canvasUploadConnector.js";
import { canvasManifest } from "./manifest.js";

export const canvasPlatformPack = definePlatformPack(
  {
    pack_id: "canvas-sjtu",
    version: "1.0.0",
    host_api_version: 1,
    credential_storage: "vault",
    connectors: [canvasManifest],
  },
  (options: CanvasReadConnectorOptions) => ({
    read: new CanvasReadConnector(options),
    upload: new CanvasUploadConnector(options),
  }),
);
