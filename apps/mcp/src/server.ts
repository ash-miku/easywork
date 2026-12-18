/**
 * McpServer 工厂：注册全部域工具；stdio 与 HTTP 两种传输共用（HTTP 每 session 一个实例）。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerTeambitionTools } from './domains/teambition'
import { registerGitlabTools } from './domains/gitlab'
import { registerReviewTools } from './domains/review'
import { registerFigmaTools } from './domains/figma'
import { registerDingtalkTools } from './domains/dingtalk'
import { registerOpsTools } from './domains/ops'
import { ORCHESTRATION_GUIDE } from './orchestrationGuide'

const __dirname = dirname(fileURLToPath(import.meta.url))

/** 读本包版本（产物态 dist/server.js → ../package.json；开发态 src/ → ../package.json 同样成立）。 */
function readVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version)
  } catch {
    return '0.0.0'
  }
}

/** 组装完整 McpServer（注册全部域工具）；测试经 InMemoryTransport 复用本工厂。 */
export function createMcpServer(): McpServer {
  // 不随 initialize 注入长篇编排指南，避免占用宿主上下文或与个人全局规范冲突；需要时可经 resource 按需读取
  const server = new McpServer({ name: 'easywork-mcp', version: readVersion() })
  registerTeambitionTools(server)
  registerGitlabTools(server)
  registerReviewTools(server)
  registerFigmaTools(server)
  registerDingtalkTools(server)
  registerOpsTools(server)
  // 编排指南 resource：instructions 之外的第二通道，宿主 agent 可按需主动读取
  server.registerResource(
    'agent-orchestration',
    'orchestration://guide',
    {
      title: '工具编排指南',
      description: '工具编排指南：MR 流程/门禁/Figma 路由',
      mimeType: 'text/markdown',
    },
    async () => ({
      contents: [
        { uri: 'orchestration://guide', mimeType: 'text/markdown', text: ORCHESTRATION_GUIDE },
      ],
    }),
  )
  return server
}
