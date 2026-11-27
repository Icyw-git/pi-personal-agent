/** L0 包：没有凭据和网络，故障注入仍由 FakeEmailConnector 提供。 */
import { definePlatformPack } from "../../application/platformPackRegistry.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
  type FakeEmailConnectorOptions,
} from "./fakeEmailConnector.js";

export const fakeEmailPlatformPack = definePlatformPack(
  {
    pack_id: "fake-email",
    version: "1.0.0",
    host_api_version: 1,
    credential_storage: "none",
    connectors: [FAKE_EMAIL_MANIFEST],
  },
  (options: FakeEmailConnectorOptions) => ({
    email: new FakeEmailConnector(options),
  }),
);
