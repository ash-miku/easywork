/**
 * figma 域工具（2 个）：登录、设计稿转 React 代码。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { loginFigma } from '../cli/scripts/login-figma'
import { figmaToCode } from '../cli/scripts/figmaToCode'

export function registerFigmaTools(server: McpServer): void {
  server.registerTool(
    'figma_login',
    {
      description:
        '登录 Figma（OAuth）：自动打开浏览器完成授权，登录态写入 ~/.easywork/user-token.json（全局共享、自动刷新）。figma_to_code 返回鉴权失败时调用本工具。',
      inputSchema: {},
    },
    async () => call(() => loginFigma()),
  )

  server.registerTool(
    'figma_to_code',
    {
      description:
        'Figma 设计稿转 React 代码（确定性脚本转换，非 AI 生成）：命中的组件转成黑盒 TSX、散装节点转 Flex/原生元素（IMAGE 填充节点还原为 <img> 与真实资源链接而非空 <div>），直接生成完整可运行的 .tsx 文件（import + export default function），并默认拉取目标节点渲染预览图作为原生 MCP 图片块随结果返回。返回 { tsx, metaFile, meta }——tsx 为生成文件路径，metaFile 为伴随 meta JSON（componentName/imports/unresolved），读 metaFile 获取未解析节点信息。仅用于设计稿（还原 UI）；Figma 原型文档不适用本工具。',
      inputSchema: {
        url: z.string().describe('Figma 设计稿链接（含 fileKey 和 node-id）'),
        includePreview: z
          .boolean()
          .optional()
          .describe('是否拉取目标节点 PNG 预览图并以多模态图片块返回（默认 true）'),
      },
    },
    async ({ url, includePreview }) => call(() => figmaToCode(url, { includePreview })),
  )
}
