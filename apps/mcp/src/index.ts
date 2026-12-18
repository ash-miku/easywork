#!/usr/bin/env node
/**
 * easywork-mcp — easywork 研发 MCP server 入口。
 *
 * 传输二选一：缺省 stdio（宿主 spawn 本地进程，token 走 ~/.easywork/user-token.json）；
 * EASYWORK_TRANSPORT=http 走 Streamable HTTP（remote 部署，token 走会话内存、磁盘零凭据，
 * 见 httpTransport）。工具定义与语义两种传输完全一致（见 server.ts）。
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isHttpMode, startHttpServer } from './httpTransport'

export { createMcpServer } from './server'

import { createMcpServer } from './server'

/** 判断当前模块是否作为可执行入口运行（兼容 npx / 全局 bin 软链） */
const isEntry = ((): boolean => {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isEntry) {
  if (isHttpMode()) {
    await startHttpServer()
  } else {
    const server = createMcpServer()
    await server.connect(new StdioServerTransport())
  }
}
