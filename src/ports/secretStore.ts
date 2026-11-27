/**
 * 宿主秘密存储端口。
 *
 * target 是不含业务含义的凭据引用；秘密只在这一端口内以 string 出现。
 * 适配器必须使用 OS 受保护存储，不得回退到普通文件或环境变量。
 */

export interface SecretStore {
  set(target: string, secret: string): Promise<void>;
  get(target: string): Promise<string | null>;
  delete(target: string): Promise<boolean>;
}
