/**
 * R4-b 已配对设备的合成契约。
 *
 * 这里只定义本机配对、设备解锁与一次批准的协议形状；没有真实 WebAuthn
 * 依赖、证书、HTTPS 监听或覆盖网络。合成 passkey 的签名只用于证明
 * “设备凭据 + 挑战摘要 + 来源 + 节点 + 用户验证”这一绑定被复查，
 * 不能据此声称已经接入真实手机或真实 RP ID。
 */

import type {
  ActionExecutionState,
  ActionVerificationState,
  PrivateActionView,
} from "./action.js";
import type { ObjectRef } from "./common.js";
import type {
  ActionRefId,
  ApprovalChallengeId,
  AttachmentId,
  DeviceId,
  PairingId,
  PlanId,
} from "./ids.js";
import type {
  CourseAssignmentSnapshot,
  CourseFileSnapshot,
  CourseSubmissionBaseline,
  CourseSubmissionMode,
  CourseSubmissionPlanState,
} from "./course.js";
import type {
  SocialPlatform,
  SocialReactPayload,
  SocialReactPlanState,
  SocialTarget,
  SocialVisibility,
} from "./social.js";
import type {
  MessagePlatform,
  MessageSendPlanState,
  MessageTarget,
  MessageVisibility,
} from "./message.js";

/** 合成私密工作台的固定来源；真实 RP ID/证书属于独立系统批次。 */
export const PAIRED_DEVICE_ORIGIN = "https://workbench.pi.local" as const;

export const PAIRING_CODE_TTL_MS = 2 * 60 * 1000;
export const PAIRING_MAX_ATTEMPTS = 5;
export const APPROVAL_CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const WEBAUTHN_REGISTRATION_CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const WEBAUTHN_LOGIN_CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const DEVICE_UNLOCK_TTL_MS = 10 * 60 * 1000;
/** 当前合成工作台 origin 对应的 RP ID；真实部署证书阶段需显式替换。 */
export const PAIRED_DEVICE_RP_ID = "workbench.pi.local";

export const WEBAUTHN_REGISTRATION_CHALLENGE_STATES = [
  "issued",
  "consumed",
  "expired",
] as const;
export type WebAuthnRegistrationChallengeState =
  (typeof WEBAUTHN_REGISTRATION_CHALLENGE_STATES)[number];

export interface WebAuthnRegistrationChallenge {
  readonly challenge_id: ApprovalChallengeId;
  readonly revision: number;
  readonly device_id: DeviceId;
  /** 服务端生成的一次性 base64url challenge。 */
  readonly challenge: string;
  readonly origin: string;
  readonly rp_id: string;
  readonly state: WebAuthnRegistrationChallengeState;
  readonly issued_at: string;
  readonly expires_at: string;
  readonly consumed_at?: string | undefined;
}

/** 设备台账中的真实 WebAuthn 公开材料；私钥始终留在认证器。 */
export interface StoredWebAuthnCredential {
  readonly algorithm: "webauthn-es256";
  readonly credential_id: string;
  readonly rp_id: string;
  readonly origin: string;
  readonly public_key_jwk: Readonly<Record<string, string>>;
  readonly sign_count: number;
  readonly created_at: string;
}

export interface WebAuthnRegistrationTicket {
  readonly challenge_id: ApprovalChallengeId;
  readonly challenge: string;
  readonly expires_at: string;
  readonly origin: string;
  readonly rp_id: string;
}

export interface WebAuthnRegistrationCompletion {
  readonly device_id: DeviceId;
  readonly revision: number;
  readonly credential_id: string;
  readonly sign_count: number;
  readonly registered_at: string;
}

export const WEBAUTHN_LOGIN_CHALLENGE_STATES = [
  "issued",
  "consumed",
  "expired",
] as const;
export type WebAuthnLoginChallengeState =
  (typeof WEBAUTHN_LOGIN_CHALLENGE_STATES)[number];

export interface WebAuthnLoginChallenge {
  readonly challenge_id: ApprovalChallengeId;
  readonly revision: number;
  readonly device_id: DeviceId;
  /** 服务端生成的一次性 base64url challenge。 */
  readonly challenge: string;
  readonly origin: string;
  readonly rp_id: string;
  readonly state: WebAuthnLoginChallengeState;
  readonly issued_at: string;
  readonly expires_at: string;
  readonly consumed_at?: string | undefined;
}

export interface WebAuthnLoginTicket {
  readonly challenge_id: ApprovalChallengeId;
  readonly challenge: string;
  readonly expires_at: string;
  readonly origin: string;
  readonly rp_id: string;
}

export const PAIRING_STATES = ["issued", "consumed", "exhausted"] as const;
export type PairingState = (typeof PAIRING_STATES)[number];

/**
 * 配对票据只保存一次性配对码的摘要；明文配对码仅在发起配对的本地响应中出现一次。
 * 手机丢失或配对码泄露时，冻结/吊销设备即可使其失效。
 */
export interface DevicePairing {
  readonly pairing_id: PairingId;
  readonly revision: number;
  readonly device_id: DeviceId;
  readonly code_digest_ref: ObjectRef;
  readonly code_expires_at: string;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly state: PairingState;
  readonly consumed_at?: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 本机发起配对后的私密响应；配对码只在这里返回，不进入日志或通知。 */
export interface DevicePairingTicket {
  readonly pairing_id: PairingId;
  readonly device_id: DeviceId;
  readonly pairing_code: string;
  readonly expires_at: string;
  readonly max_attempts: number;
}

/** 合成 passkey 凭据；只保存验证器生成的公开材料，不保存私钥或签名原文。 */
export interface DeviceCredential {
  readonly credential_id: string;
  readonly device_id: DeviceId;
  readonly verifier: string;
  readonly node_id: string;
  readonly origin: string;
  readonly algorithm: "synthetic-hmac-sha256";
  readonly created_at: string;
}

export interface DevicePairingCompletion {
  readonly device_id: DeviceId;
  readonly revision: number;
  readonly node_id: string;
  readonly credential_id: string;
  readonly origin: string;
  readonly paired_at: string;
}

export const APPROVAL_CHALLENGE_STATES = [
  "issued",
  "consumed",
  "invalidated",
  "expired",
] as const;
export type ApprovalChallengeState =
  (typeof APPROVAL_CHALLENGE_STATES)[number];

/**
 * NEXT-03：挑战所属动作台账。
 *
 * 同一挑战表可服务多个台账，但摘要绑定主体类型；不能把邮件挑战交给
 * social 或课程提交批准，也不能从邮件的设备批准推导其他台账已经支持。
 * 旧行在 v25 迁移中统一记为 `email_action`；v26 起增加课程提交，
 * v30 起增加消息发送。课程上传的手机批准/派发仍需要本机文件路径，
 * 尚未纳入。
 */
export const APPROVAL_SUBJECT_KINDS = [
  "email_action",
  "social_react",
  "course_submission",
  "message_send",
] as const;
export type ApprovalSubjectKind = (typeof APPROVAL_SUBJECT_KINDS)[number];

/**
 * 设备批准挑战。
 *
 * 摘自 PRIVACY §10.2：绑定台账、plan id/revision、账户主体、载荷摘要、期限和 nonce。
 * `challenge_digest_ref` 保存设备的签名目标文本；明文摘要只返回给已配对的设备。
 * 消费挑战与签发批准必须在同一事务内完成，避免“挑战已用但批准未落盘”。
 */
export interface ApprovalChallenge {
  readonly challenge_id: ApprovalChallengeId;
  readonly revision: number;
  readonly subject_kind: ApprovalSubjectKind;
  readonly device_id: DeviceId;
  /**
   * 计划标识的命名空间由 `subject_kind` 决定：邮件/social 使用 `plan_`，
   * 课程提交使用 `submit_plan_`。不在这里强制单一品牌类型，避免把课程
   * 计划 id 伪装成邮件计划；读取方必须先校验 `subject_kind` 再规范化。
   */
  readonly plan_id: string;
  readonly plan_revision: number;
  readonly account_subject_ref: ObjectRef;
  readonly payload_digest_ref: ObjectRef;
  readonly nonce_ref: ObjectRef;
  readonly challenge_digest_ref: ObjectRef;
  readonly state: ApprovalChallengeState;
  readonly issued_at: string;
  readonly expires_at: string;
  readonly consumed_at?: string | undefined;
  readonly invalidated_at?: string | undefined;
  /** 消费时记录 assertion，用于区分“同一签名重放”和“另一签名复用挑战”。 */
  readonly assertion_id?: string | undefined;
}

/** 设备端解锁后的完整私密预览；不含 nonce 明文与任何附件内容。 */
export interface DeviceApprovalPreview {
  readonly challenge_id: ApprovalChallengeId;
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly challenge_digest: string;
  readonly expires_at: string;
  readonly origin: typeof PAIRED_DEVICE_ORIGIN;
  readonly effect: "approve_plan_only";
  /** 批准只签发计划批准；执行必须由同一设备另发明确请求。 */
  readonly dispatch_requires_separate_request: true;
  readonly view: PrivateActionView;
  readonly attachment_summaries: readonly DeviceAttachmentSummary[];
}

export interface DeviceAttachmentSummary {
  readonly attachment_id: AttachmentId;
  readonly file_name: string;
  readonly content_type: string;
  readonly byte_length: number;
  readonly content_digest: string;
}

/**
 * NEXT-03：social 互动计划的设备私密预览。
 *
 * 只包含确认目标反应所需的计划快照；不返回批准 nonce、账户主体引用或
 * 其他台账字段。目标对象 id 只在已解锁的设备通道出现。
 */
export interface SocialDeviceApprovalView {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly safe_ref: ActionRefId;
  readonly platform: SocialPlatform;
  readonly target: SocialTarget;
  readonly visibility: SocialVisibility;
  readonly payload: SocialReactPayload;
  readonly payload_digest: string;
  readonly state: SocialReactPlanState;
  readonly expires_at: string;
}

/** social 挑战预览；批准与派发仍是两个独立请求。 */
export interface SocialDeviceApprovalPreview {
  readonly challenge_id: ApprovalChallengeId;
  readonly subject_kind: "social_react";
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly challenge_digest: string;
  readonly expires_at: string;
  readonly origin: typeof PAIRED_DEVICE_ORIGIN;
  readonly effect: "approve_plan_only";
  readonly dispatch_requires_separate_request: true;
  readonly view: SocialDeviceApprovalView;
}

/** social 设备批准后的安全回执；不返回 nonce 或账户主体引用。 */
export interface SocialDeviceApprovalResult {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly approved_at: string;
  readonly expires_at: string;
  readonly approver_device_id: DeviceId;
}

/**
 * NEXT-03：课程提交计划的设备私密预览。
 *
 * 只含确认最终提交所需的计划快照：作业版本、提交基线、有序文件快照与
 * 计划摘要。不含本地路径、远端上传 URL、签名参数、批准 nonce 或账户
 * 主体引用；文件快照只保留基本名、字节数与摘要。
 */
export interface CourseSubmissionDeviceApprovalView {
  readonly plan_id: string;
  readonly revision: number;
  readonly safe_ref?: ActionRefId | undefined;
  readonly mode: CourseSubmissionMode;
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly assignment: CourseAssignmentSnapshot;
  readonly baseline: CourseSubmissionBaseline;
  readonly supersedes?: CourseSubmissionBaseline | undefined;
  readonly files: readonly CourseFileSnapshot[];
  readonly plan_digest: string;
  readonly state: CourseSubmissionPlanState;
}

/** 课程提交挑战预览；批准与派发仍是两个独立请求。 */
export interface CourseSubmissionDeviceApprovalPreview {
  readonly challenge_id: ApprovalChallengeId;
  readonly subject_kind: "course_submission";
  readonly plan_id: string;
  readonly plan_revision: number;
  readonly challenge_digest: string;
  readonly expires_at: string;
  readonly origin: typeof PAIRED_DEVICE_ORIGIN;
  readonly effect: "approve_plan_only";
  readonly dispatch_requires_separate_request: true;
  readonly view: CourseSubmissionDeviceApprovalView;
}

/** 课程提交设备批准后的安全回执；不返回 nonce 或账户主体引用。 */
export interface CourseSubmissionDeviceApprovalResult {
  readonly plan_id: string;
  readonly revision: number;
  readonly approved_at: string;
  readonly expires_at: string;
  readonly approver_device_id: DeviceId;
}

/**
 * NEXT-11 切片 3：消息发送计划的设备私密预览。
 *
 * 只在已解锁的配对设备通道返回最终正文、目标会话与公开范围；不返回
 * 批准 nonce、账户主体引用、载荷对象引用或派发回执中的消息 id。正文来自 private
 * 载荷对象，并在读取时重算摘要；对象缺失或漂移都会失败关闭。
 */
export interface MessageDeviceApprovalView {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly safe_ref: ActionRefId;
  readonly platform: MessagePlatform;
  readonly target: MessageTarget;
  readonly visibility: MessageVisibility;
  readonly body: string;
  readonly in_reply_to_message_id?: string | undefined;
  readonly payload_digest: string;
  readonly state: MessageSendPlanState;
  readonly expires_at: string;
}

/** 消息挑战预览；批准与派发仍是两个独立请求。 */
export interface MessageDeviceApprovalPreview {
  readonly challenge_id: ApprovalChallengeId;
  readonly subject_kind: "message_send";
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly challenge_digest: string;
  readonly expires_at: string;
  readonly origin: typeof PAIRED_DEVICE_ORIGIN;
  readonly effect: "approve_plan_only";
  readonly dispatch_requires_separate_request: true;
  readonly view: MessageDeviceApprovalView;
}

/** 消息设备批准后的安全回执；不返回 nonce 或账户主体引用。 */
export interface MessageDeviceApprovalResult {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly approved_at: string;
  readonly expires_at: string;
  readonly approver_device_id: DeviceId;
}

/** 合成 assertion 输入；真实 WebAuthn 响应会在独立批次替换该形状。 */
export interface SyntheticPasskeyAssertionInput {
  readonly credential_id: string;
  readonly origin: string;
  readonly node_id: string;
  readonly user_verification: boolean;
  readonly assertion_id: string;
  readonly signature: string;
}

export interface DeviceApprovalRequest extends SyntheticPasskeyAssertionInput {
  readonly challenge_id: ApprovalChallengeId;
  readonly expected_revision: number;
}

/** 附件下载必须由设备再次确认；响应含私密字节，只在已解锁设备通道返回。 */
export interface DeviceAttachmentDownload {
  readonly attachment_id: AttachmentId;
  readonly file_name: string;
  readonly content_type: string;
  readonly byte_length: number;
  readonly content_digest: string;
  readonly content: string;
  readonly content_encoding: "utf8" | "base64";
  readonly downloaded_at: string;
}

export const DEVICE_HOST_STATES = ["reachable", "offline", "unknown"] as const;
export type DeviceHostState = (typeof DEVICE_HOST_STATES)[number];

/**
 * 主机状态只回答问题本身。
 *
 * 明确声明不修改电源、锁屏、防火墙、端口或服务，离线时也不尝试唤醒。
 */
export interface DeviceHostStatus {
  readonly state: DeviceHostState;
  readonly requires_unlock: true;
  readonly host_modifications: "none";
  readonly checked_at: string;
}

/** 设备页面展示残余风险，不声称已阻止截屏、通知预览或系统备份。 */
export const DEVICE_RESIDUAL_RISKS = [
  "手机截屏可能保留私密正文",
  "系统通知预览与输入法云同步可能外泄内容",
  "设备云备份可能包含本地缓存，需在系统中自行关闭",
] as const;

/** 设备页面与本地工作台共用安全响应头形状。 */
export interface DevicePageResponse {
  readonly status: 200;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type DeviceActionPageSummary = {
  readonly plan_id: PlanId;
  readonly safe_ref: string;
  readonly revision: number;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly challenge_id?: ApprovalChallengeId | undefined;
};
