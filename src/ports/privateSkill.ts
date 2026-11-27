/**
 * NEXT-10：private Skill 内容来源窄端口。
 *
 * 只接受宿主显式注入的合成/受控文本来源，按资源与版本分键；不扫描目录、
 * 不读取桌面 Skill、配置或认证状态。`signal` 中止只表示请求宿主尽快停止
 * 读取，不代表已结算；服务在底层 Promise 真正完成前仍占用该快照的名额。
 */

export interface PrivateSkillTextFile {
  readonly path: string;
  readonly text: string;
}

export interface PrivateSkillContentSource {
  read(signal?: AbortSignal): Promise<readonly PrivateSkillTextFile[]>;
}

/** 目录中已登记的 private Skill 描述符；不含来源、依赖或路径正文。 */
export interface PrivateSkillCatalogDescriptor {
  readonly resource_id: string;
  readonly version: string;
  readonly content_digest: string;
  readonly purpose: string;
  readonly files: readonly {
    readonly path: string;
    readonly byte_length: number;
    readonly digest_sha256: string;
  }[];
  readonly max_content_bytes: number;
}

/**
 * 只读目录端口：只回答“该版本是否登记为 private Skill”。
 *
 * 端口不提供目录扫描、公开条目或任何内容读取；返回 `undefined` 表示没有
 * 可绑定的 private Skill 登记。
 */
export interface PrivateSkillCatalogPort {
  findPrivateSkill(
    resource_id: string,
    version: string,
  ): PrivateSkillCatalogDescriptor | undefined;
}

export interface PrivateSkillBoundaryPorts {
  /** 键由 `privateSkillSourceKey` 生成；缺省表示该快照没有来源。 */
  readonly sources?:
    | Readonly<Record<string, PrivateSkillContentSource>>
    | undefined;
  /**
   * 可选：宿主已审查的离线目录。注入后快照必须与同版本 private Skill
   * 登记逐项一致；缺省表示仅按宿主声明接受（仍不读取内容）。
   */
  readonly catalog?: PrivateSkillCatalogPort | undefined;
}

export function privateSkillSourceKey(
  resource_id: string,
  version: string,
): string {
  return `${resource_id}@${version}`;
}
