/**
 * 本机终端隐藏密码输入。
 *
 * 只接受 TTY 直接键入；不读取 argv、环境变量或文件，不回显、不打印长度。
 * 密码只保存在本次调用的局部变量中，由调用方在连接结束后丢弃。
 */

import { StringDecoder } from "node:string_decoder";
import { AppError } from "../contracts/errors.js";

const MAX_PASSWORD_CHARS = 512;

export interface HiddenInput {
  readonly isTTY?: boolean | undefined;
  readonly isRaw?: boolean | undefined;
  setRawMode?(mode: boolean): void;
  resume(): void;
  pause(): void;
  on(event: "data", listener: (chunk: Buffer | string) => void): void;
  removeListener(event: "data", listener: (chunk: Buffer | string) => void): void;
}

export interface HiddenOutput {
  write(text: string): unknown;
}

export async function readPasswordHidden(
  prompt: string,
  input: HiddenInput = process.stdin,
  output: HiddenOutput = process.stderr,
  maxChars: number = MAX_PASSWORD_CHARS,
): Promise<string> {
  if (input.isTTY !== true) {
    throw new AppError("invalid_request", "密码必须从本机终端直接输入");
  }

  output.write(prompt);
  const previousRaw = input.isRaw === true;
  input.setRawMode?.(true);
  input.resume();
  const decoder = new StringDecoder("utf8");

  return new Promise<string>((resolve, reject) => {
    const characters: string[] = [];
    let settled = false;

    const cleanup = (): void => {
      input.removeListener("data", onData);
      input.setRawMode?.(previousRaw);
      input.pause();
      output.write("\n");
    };

    const finish = (error?: AppError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error === undefined) {
        resolve(characters.join(""));
      } else {
        reject(error);
      }
    };

    function onData(chunk: Buffer | string): void {
      const text = (typeof chunk === "string" ? chunk : decoder.write(chunk))
        .replace(/\u001b\[[0-9;?]*[@-~]/gu, "")
        .replace(/\u001bO[@-~]/gu, "")
        .replace(/\u001b./gu, "");
      for (const char of text) {
        if (char === "\u0003" || char === "\u0004") {
          finish(new AppError("invalid_request", "已取消"));
          return;
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b") {
          characters.pop();
          continue;
        }
        if (char < " " || char === "\u007f") {
          continue;
        }
        if (characters.length >= maxChars) {
          finish(new AppError("invalid_request", "密码超过允许长度"));
          return;
        }
        characters.push(char);
      }
    }

    input.on("data", onData);
  });
}
