/**
 * 连接器 manifest 契约。
 *
 * manifest 由宿主代码审查并注册，是能力与出口的上限声明；它本身不授予权限，
 * 也不允许连接器自行扩大范围。allowed_hosts 只接受精确主机名，不支持通配符。
 */

export const CONNECTOR_SERVICES = [
  "email",
  "cloud_draft",
  "course",
  "social",
  "message",
] as const;
export type ConnectorService = (typeof CONNECTOR_SERVICES)[number];

export const CONNECTOR_CAPABILITIES = [
  "email.read",
  "email.send",
  "cloud_draft.read",
  "cloud_draft.create",
  "cloud_draft.update",
  "cloud_draft.delete",
  "course.read",
  "course.upload",
  "course.submit",
  "course.resubmit",
  "social.read",
  "social.react",
  "message.read",
  "message.send",
  "message.reply",
] as const;
export type ConnectorCapability = (typeof CONNECTOR_CAPABILITIES)[number];

export const CONNECTOR_AUTH_KINDS = [
  "password",
  "personal_access_token",
  "oauth2",
  "cookie_session",
  "qr_session",
] as const;
export type ConnectorAuthKind = (typeof CONNECTOR_AUTH_KINDS)[number];

export interface ConnectorManifest {
  readonly connector_id: string;
  readonly service: ConnectorService;
  readonly display_name: string;
  readonly auth_kind: ConnectorAuthKind;
  readonly capabilities: readonly ConnectorCapability[];
  readonly allowed_hosts: readonly string[];
  readonly receipt_query: boolean;
  readonly max_read_items?: number | undefined;
}

/** capability 的首段必须与 service 一致，避免课程连接器声明发信能力。 */
export function capabilityService(
  capability: ConnectorCapability,
): ConnectorService {
  return capability.slice(0, capability.indexOf(".")) as ConnectorService;
}
