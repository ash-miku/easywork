/**
 * figma 域工具（5 个）：登录、链接分析（原型/设计稿自动路由）、设计稿转 React 代码、
 * 视觉规格读取、节点图片导出。核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { loginFigma, startLoginFigma, pollLoginFigma } from '../cli/scripts/login-figma'
import { figmaToCode } from '../cli/scripts/figmaToCode'
import { figmaInspect } from '../cli/scripts/figmaInspect'
import { figmaExportImage } from '../cli/scripts/figmaExportImage'
import { figmaAnalyze } from '../cli/scripts/figmaAnalyze'
import { withImages, type McpImageAttachment } from '../cli/utils/imageFetch'
import { isHttpMode } from '../httpTransport'

/**
 * login 工具统一入口：无 loginId 时 stdio 单步 / http 两步第一步；
 * 带 loginId 时（仅 http）两步第二步，等待授权码并写入登录态。
 */
function handleLogin(
  loginId: string | undefined,
  start: () => Promise<{ loginId: string; authorizeUrl: string }>,
  poll: (id: string) => Promise<unknown>,
  stepLogin: () => Promise<unknown>,
): Promise<unknown> {
  if (loginId) {
    if (!isHttpMode()) throw new Error('loginId 仅 HTTP 模式支持（stdio 登录为单步式，无需携带）')
    return poll(loginId)
  }
  if (isHttpMode()) {
    return start().then((r) => ({
      ...r,
      next: '请把 authorizeUrl 给用户在浏览器打开，完成后携带 loginId 再次调用本工具确认',
    }))
  }
  return stepLogin()
}

export function registerFigmaTools(server: McpServer): void {
  server.registerTool(
    'figma_login',
    {
      description:
        '登录 Figma（OAuth）：stdio 模式自动打开浏览器完成授权；HTTP 模式为两步式——首调返回 authorizeUrl 与 loginId，用户授权后携带 loginId 再调确认。登录态全局共享、自动刷新。figma_analyze / figma_to_code / figma_inspect / figma_export_image 返回鉴权失败或权限不足（FigmaScopeError，scope 无法随 token 刷新升级，需重新授权）时调用本工具。',
      inputSchema: {
        loginId: z.string().optional().describe('两步式登录第二步：传首调返回的 loginId'),
      },
    },
    async ({ loginId }) =>
      call(() => handleLogin(loginId, startLoginFigma, pollLoginFigma, loginFigma)),
  )

  server.registerTool(
    'figma_analyze',
    {
      description:
        '分析 Figma 链接（自动识别原型/设计稿，返回 type 字段区分）：原型（文件夹名含「原型」）返回 annotations 数组（Dev Mode 注释原文 + 关联节点 id/坐标/父链）及 summary 需求说明 markdown；设计稿返回 frames 画板结构摘要数组（类型统计与文本预览）。version 为本次数据的缓存快照版本（1 小时信任窗口内不重查，怀疑设计稿已更新可再次调用强制刷新）。原型仅用于需求澄清，不转代码——需要还原 UI 时向用户索要设计稿链接。',
      inputSchema: {
        url: z.string().describe('Figma 链接（含 fileKey 和 node-id），原型或设计稿均可'),
      },
    },
    async ({ url }) => call(() => figmaAnalyze({ url })),
  )

  server.registerTool(
    'figma_to_code',
    {
      description:
        'Figma 设计稿转 React 代码（确定性脚本转换，非 AI 生成）：命中的组件转成黑盒 TSX、散装节点转 Flex/原生元素（IMAGE 填充节点还原为 <img> 与真实资源链接而非空 <div>），返回 { tsx, meta, ir } 内容（tsx 为完整可运行组件源码，meta 含组件名/imports/未解析节点统计，ir 为设计事实中间表示）；单画板时默认拉取目标节点渲染预览图作为原生 MCP 图片块随结果返回。传入节点为画布（CANVAS/SECTION）或含多个画板时按画板拆分，返回 frames 画板清单与 outputs 逐画板 { tsx, meta }；非 FRAME 的顶层子节点（如参考截图）跳过并在 skipped 列出。仅用于设计稿，原型用 figma_analyze。',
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

  server.registerTool(
    'figma_inspect',
    {
      description:
        '读取 Figma 设计稿节点的视觉规格：返回 frames 画板清单与 specs 逐画板规格文本（相对坐标、尺寸、填充/描边色、圆角、间距、内边距、文字字号/字重/颜色/行高）及 summary 摘要，内容直接返回不落盘。视觉数值核对与设计稿笔误排查用本工具；配合 figma_export_image 看整体效果。',
      inputSchema: {
        url: z.string().describe('Figma 设计稿链接（含 fileKey 和 node-id）'),
        frameIds: z
          .array(z.string())
          .optional()
          .describe('只输出指定画板（nodeId，横线/冒号格式均可）；缺省输出全部画板'),
        skipRegion: z
          .object({
            left: z.number().optional().describe('跳过相对坐标 x < left 的节点（如左侧导航 190）'),
            top: z.number().optional().describe('跳过相对坐标 y < top 的节点（如顶栏 70）'),
          })
          .optional()
          .describe('跳过壳层区域；缺省不跳过'),
        maxDepth: z.number().optional().describe('递归深度上限'),
        textOnly: z.boolean().optional().describe('只输出 TEXT 行（快速抓文案）'),
      },
    },
    async ({ url, frameIds, skipRegion, maxDepth, textOnly }) =>
      call(() =>
        figmaInspect({
          url,
          ...(frameIds ? { frameIds } : {}),
          ...(skipRegion ? { skipRegion } : {}),
          ...(maxDepth != null ? { maxDepth } : {}),
          ...(textOnly != null ? { textOnly } : {}),
        }),
      ),
  )

  server.registerTool(
    'figma_export_image',
    {
      description:
        '把 Figma 节点（通常是画板）渲染成图片，并以原生 MCP 图片块随结果返回（摘要 JSON 返回 { images: [{ nodeId, mimeType, bytes, error? }] }，不把 base64 文本撑入上下文），供宿主直接查看整体布局与页面状态；单个节点失败在 error 字段标注不整体失败。',
      inputSchema: {
        url: z.string().optional().describe('Figma 设计稿链接（含 fileKey）；与 fileKey 二选一'),
        fileKey: z.string().optional().describe('Figma fileKey；与 url 二选一'),
        nodeIds: z.array(z.string()).describe('要导出的节点 id 列表（横线/冒号格式均可）'),
        scale: z.number().optional().describe('缩放倍数，默认 1，最大 4'),
        format: z.enum(['png', 'jpg']).optional().describe('图片格式，默认 png'),
      },
    },
    async ({ url, fileKey, nodeIds, scale, format }) =>
      call(async () => {
        const res = await figmaExportImage({
          nodeIds,
          ...(url ? { url } : {}),
          ...(fileKey ? { fileKey } : {}),
          ...(scale != null ? { scale } : {}),
          ...(format ? { format } : {}),
        })
        const attachments: McpImageAttachment[] = []
        const summary = res.images.map((item) => {
          if (item.dataBase64 && item.mimeType) {
            attachments.push({
              data: item.dataBase64,
              mimeType: item.mimeType,
              label: `Figma 节点 ${item.nodeId}`,
            })
            return {
              nodeId: item.nodeId,
              mimeType: item.mimeType,
              bytes: Buffer.from(item.dataBase64, 'base64').length,
            }
          }
          return {
            nodeId: item.nodeId,
            ...(item.error ? { error: item.error } : {}),
          }
        })
        if (attachments.length > 0) {
          return withImages({ images: summary }, attachments)
        }
        return { images: summary }
      }),
  )
}
