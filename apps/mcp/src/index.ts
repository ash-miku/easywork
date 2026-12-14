#!/usr/bin/env node
/**
 * easywork-mcp — easywork 研发 MCP server 入口。
 *
 * stdio 传输；7 域 21 个原子工具（teambition / gitlab / review / commit / figma / dingtalk / ops）。
 * 工具零流程耦合：每个工具独立可用，流程由宿主 agent 自行编排。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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

// 仅作为可执行入口时启动（被测试 import 时不连 stdio）
const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isEntry) await main()
