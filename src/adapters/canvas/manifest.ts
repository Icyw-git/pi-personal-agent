/**
 * Canvas 连接器 manifest。
 *
 * 主机、能力与认证方式固定在代码中；个人访问令牌由 Windows 凭据管理器保存，
 * 本文件不包含任何账户、令牌或课程信息。
 */

import type { ConnectorManifest } from "../../contracts/connector.js";

export const CANVAS_CONNECTOR_ID = "canvas-readonly-v1";
export const CANVAS_HOST = "oc.sjtu.edu.cn";

export const canvasManifest: ConnectorManifest = {
  connector_id: CANVAS_CONNECTOR_ID,
  service: "course",
  display_name: "上海交通大学 Canvas",
  auth_kind: "personal_access_token",
  capabilities: ["course.read", "course.upload"],
  allowed_hosts: [CANVAS_HOST, "s3.jcloud.sjtu.edu.cn"],
  receipt_query: false,
  max_read_items: 100,
};

export function canvasBaseUrl(): string {
  return `https://${CANVAS_HOST}`;
}
