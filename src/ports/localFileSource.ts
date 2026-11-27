/**
 * 用户点名的本地文件快照端口。
 *
 * 实现只读取普通文件并计算长度与摘要；不跟随符号链接，不返回路径，
 * 不把内容或文件基本名写入日志。
 */

import type { CourseFileSnapshot } from "../contracts/course.js";

export interface LocalFileSource {
  snapshot(path: string, maxBytes: number): CourseFileSnapshot;
}

/**
 * 派发前重新读取已批准文件的实际字节。
 *
 * 实现必须再次拒绝符号链接/目录/空文件，并核对基本名、字节长度与 SHA-256；
 * 任何一项与批准快照不一致时不返回字节。字节只在调用方内存中短暂存在，
 * 不落库、不写日志。
 */
export interface CourseFilePayloadSource {
  read(
    path: string,
    expected: CourseFileSnapshot,
    maxBytes: number,
  ): Uint8Array;
}
