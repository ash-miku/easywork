#!/usr/bin/env node
/**
 * easywork-mcp — easywork 研发 MCP server 入口。
 *
 * stdio 传输；7 域 23 个原子工具（teambition / gitlab / review / commit / figma / dingtalk / ops）。
 * 工具零流程耦合：每个工具独立可用，流程由宿主 agent 自行编排。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerTeambitionTools } from './domains/teambition'
import { registerGitlabTools } from './domains/gitlab'
import { registerReviewTools } from './domains/review'
import { registerCommitTools } from './domains/commit'
import { registerFigmaTools } from './domains/figma'
import { registerDingtalkTools } from './domains/dingtalk'
import { registerOpsTools } from './domains/ops'

const __dirname = dirname(fileURLToPath(import.meta.url))

/** 读本包版本（产物态 dist/index.js → ../package.json；开发态 src/index.ts → ../package.json 同样成立）。 */
function readVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version)
  } catch {
    return '0.0.0'
  }
}

/** 组装完整 McpServer（注册全部域工具）；测试经 InMemoryTransport 复用本工厂。 */
export function createMcpServer(): McpServer {
  const server = new McpServer({ name: 'easywork-mcp', version: readVersion() })
  registerTeambitionTools(server)
  registerGitlabTools(server)
  registerReviewTools(server)
  registerCommitTools(server)
  registerFigmaTools(server)
  registerDingtalkTools(server)
  registerOpsTools(server)
  return server
}

async function main(): Promise<void> {
  const server = createMcpServer()
  await server.connect(new StdioServerTransport())
}

/** 判断当前模块是否作为可执行入口运行（兼容 npx / 全局 bin 软链） */
const isEntry = ((): boolean => {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()
if (isEntry) await main()
