/**
 * figma 域工具（4 个）：登录、设计稿转 React 代码、视觉规格读取、节点图片导出。
 * 核心逻辑直接 import 脚本模块（进程内调用，无子进程）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import { loginFigma } from '../cli/scripts/login-figma'
import { figmaToCode } from '../cli/scripts/figmaToCode'
import { figmaInspect } from '../cli/scripts/figmaInspect'
import { figmaExportImage } from '../cli/scripts/figmaExportImage'

export function registerFigmaTools(server: McpServer): void {
  server.registerTool(
    'figma_login',
    {
      description:
        '登录 Figma（OAuth）：自动打开浏览器完成授权，登录态写入 ~/.easywork/user-token.json（全局共享、自动刷新）。figma_to_code / figma_inspect / figma_export_image 返回鉴权失败时调用本工具。',
      inputSchema: {},
    },
    async () => call(() => loginFigma()),
  )

  server.registerTool(
    'figma_to_code',
    {
      description:
        'Figma 设计稿转 React 代码（确定性脚本转换，非 AI 生成）：命中的组件转成黑盒 TSX、散装节点转 Flex/原生元素（IMAGE 填充节点还原为 <img> 与真实资源链接而非空 <div>），直接生成完整可运行的 .tsx 文件（import + export default function），单画板时默认拉取目标节点渲染预览图作为原生 MCP 图片块随结果返回。同时产出 IR（中间表示）落盘 irFile——IR 只含设计事实（几何/尺寸模式/组件身份/重复结构/文本保真），组件选型应以 IR + 项目组件库清单为准做语义决策（产出语义树后再渲染，勿凭 Figma 图层名手写组件）。传入节点为画布（CANVAS/SECTION）或含多个画板时按画板拆分，每个画板独立输出 .tsx + meta 并附画板清单；非 FRAME 的顶层子节点（如参考截图）跳过并在结果中列出。返回 { tsx, metaFile, meta, irFile } 或拆分时 { frames, outputs, skipped }——meta 内含黑盒节点 childrenSummary（内部文本/子组件/节点总数）；unresolved 列出未映射的组件实例（带主组件名），需逐项处理或说明。样式数值请用 figma_inspect 核对，多画板整体效果用 figma_export_image 查看。仅用于设计稿（还原 UI）；Figma 原型文档不适用本工具。',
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
        '读取 Figma 设计稿节点的视觉规格：列出画板清单，并把每个画板逐节点输出为文本（相对坐标、尺寸、填充/描边色、圆角、间距、内边距、文字字号/字重/颜色/行高），规格文件落盘并返回路径。组件选型以 figma_to_code 的映射结果或 IR 中的组件事实为准；本工具负责视觉数值核对与设计稿笔误排查；配合 figma_export_image 看整体效果。',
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
        '把 Figma 节点（通常是画板）渲染成图片下载到本地，返回文件路径，供宿主直接查看整体布局与页面状态。nodeIds 可取自 figma_inspect 的画板清单。',
      inputSchema: {
        url: z.string().optional().describe('Figma 设计稿链接（含 fileKey）；与 fileKey 二选一'),
        fileKey: z.string().optional().describe('Figma fileKey；与 url 二选一'),
        nodeIds: z.array(z.string()).describe('要导出的节点 id 列表（横线/冒号格式均可）'),
        scale: z.number().optional().describe('缩放倍数，默认 1，最大 4'),
        format: z.enum(['png', 'jpg']).optional().describe('图片格式，默认 png'),
      },
    },
    async ({ url, fileKey, nodeIds, scale, format }) =>
      call(() =>
        figmaExportImage({
          nodeIds,
          ...(url ? { url } : {}),
          ...(fileKey ? { fileKey } : {}),
          ...(scale != null ? { scale } : {}),
          ...(format ? { format } : {}),
        }),
      ),
  )
}
