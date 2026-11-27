/** SMTP 包只构造适配器，transport 的认证和资源所有权仍在原组合根。 */
import { definePlatformPack } from "../../application/platformPackRegistry.js";
import {
  SMTP_SJTU_MANIFEST,
  SmtpSendConnector,
  type SmtpSendConnectorOptions,
} from "./smtpSendConnector.js";

export const smtpPlatformPack = definePlatformPack(
  {
    pack_id: "smtp-sjtu",
    version: "1.0.0",
    host_api_version: 1,
    credential_storage: "ephemeral",
    connectors: [SMTP_SJTU_MANIFEST],
  },
  (options: SmtpSendConnectorOptions) => ({
    email: new SmtpSendConnector(options),
  }),
);
