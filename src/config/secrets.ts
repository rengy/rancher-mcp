import { existsSync, readFileSync } from 'node:fs';

export interface TokenSource {
  token?: string;
  source?: 'config' | 'env' | 'file';
  problem?: string;
}

/** Resolve a token from direct value, env indirection, or file, in that order. */
export function resolveToken(
  input: { token?: string; tokenEnv?: string; tokenFile?: string },
  env: NodeJS.ProcessEnv,
): TokenSource {
  if (input.token) return { token: input.token.trim(), source: 'config' };
  if (input.tokenEnv) {
    const value = env[input.tokenEnv]?.trim();
    if (value) return { token: value, source: 'env' };
    return { problem: `环境变量 ${input.tokenEnv} 为空` };
  }
  if (input.tokenFile) {
    if (!existsSync(input.tokenFile)) return { problem: `令牌文件不存在：${input.tokenFile}` };
    try {
      const value = readFileSync(input.tokenFile, 'utf8').trim();
      if (value) return { token: value, source: 'file' };
      return { problem: `令牌文件为空：${input.tokenFile}` };
    } catch (error) {
      return {
        problem: `令牌文件不可读：${input.tokenFile}（${error instanceof Error ? error.message : String(error)}）`,
      };
    }
  }
  return {};
}
