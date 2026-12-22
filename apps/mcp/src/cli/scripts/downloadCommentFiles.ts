/**
 * downloadCommentFiles — 提取 Teambition 任务评论区附件的下载直链（不落盘）。
 *
 * 数据源：任务评论（activity/list, action=comment）的两类附件——
 * - files（fileToken）：经 work/query?needSign=true 换 OSS 签名公网直链
 *   （需应用开通 tb-core:teambition:work:get 权限；未开通时该批整体 skipped 并带原因）；
 * - attachments（富文本评论内联附件）：downloadUrl 直出（内网地址已转公网）。
 */
import {
  getTaskDetail,
  getTaskComments,
  getCommentFileDownloadInfos,
  type CommentFileDownloadItem,
  type TbTaskComment,
} from '@easywork/teambition'

/** downloadCommentFiles options。 */
export interface DownloadCommentFilesOptions {
  /** 必填。任务短编号（形如 LTNQ-19995） */
  task: string
}

/** 单个评论附件直链（下载由调用方自行完成）。 */
export interface CommentFileLink {
  /** 文件名（接口未返回时回退 fileToken / attachment） */
  name: string
  /** OSS 公网签名下载直链（有时效，获取后尽快下载） */
  url: string
  /** 附件形态：file = 评论文件附件（fileToken 换链）；inline = 富文本评论内联附件 */
  source: 'file' | 'inline'
  /** 来源评论 id */
  commentId: string
  /** 来源评论创建人 userId */
  creatorId: string
}

/** downloadCommentFiles 返回（评论区附件直链汇总）。 */
export interface DownloadCommentFilesResult {
  taskId: string
  /** 评论总数（含无附件评论） */
  commentCount: number
  /** 附件直链列表（按评论顺序；name 重名不去重，由调用方落盘时自行处理） */
  files: CommentFileLink[]
  /** 跳过项：附件标识 + 原因（work/query 权限不足、接口未返回链接等） */
  skipped: Array<{ file: string; reason: string }>
}

/** 依赖注入（测试替换用；缺省绑定 @easywork/teambition 实现）。 */
export interface DownloadCommentFilesDeps {
  getDetail?: typeof getTaskDetail
  getComments?: typeof getTaskComments
  getDownloadInfos?: typeof getCommentFileDownloadInfos
}

/** OSS 签名地址可能是内网 endpoint（本机不可达），替换为公网域名。 */
const toPublicUrl = (url: string): string => url.replace('-internal.aliyuncs.com', '.aliyuncs.com')

/**
 * 汇总评论附件直链：fileToken 批量换签名链接（接口级失败整批 skipped）+ 富文本内联附件直出。
 * @param comments 评论列表（getTaskComments 返回）
 * @param getDownloadInfos fileToken → 下载信息函数
 * @returns files 直链列表 + skipped 未换到链接的附件及原因
 */
export async function collectCommentFileLinks(
  comments: TbTaskComment[],
  getDownloadInfos: typeof getCommentFileDownloadInfos,
): Promise<{ files: CommentFileLink[]; skipped: Array<{ file: string; reason: string }> }> {
  const files: CommentFileLink[] = []
  const skipped: Array<{ file: string; reason: string }> = []

  // 1. 评论文件附件：fileToken → work/query 签名直链（权限不足等接口级失败整批跳过并说明原因）
  const tokens = [...new Set(comments.flatMap((c) => c.files).filter(Boolean))]
  if (tokens.length > 0) {
    let queryFailed: string | null = null
    let items: CommentFileDownloadItem[] = []
    try {
      items = await getDownloadInfos(tokens)
    } catch (err) {
      queryFailed = (err as Error).message
    }
    if (queryFailed) {
      skipped.push(...tokens.map((t) => ({ file: t, reason: queryFailed as string })))
    } else {
      const byId = new Map(items.map((i) => [i.id, i]))
      for (const c of comments) {
        for (const token of c.files) {
          if (!token) continue
          const item = byId.get(token)
          if (item?.downloadUrl) {
            files.push({
              name: item.fileName,
              url: toPublicUrl(item.downloadUrl),
              source: 'file',
              commentId: c.id,
              creatorId: c.creatorId,
            })
          } else {
            skipped.push({ file: token, reason: '接口未返回该文件的下载链接' })
          }
        }
      }
    }
  }

  // 2. 富文本评论内联附件：条目带 downloadUrl 直出；缺链接的记录 skipped（不静默丢失）
  for (const c of comments) {
    for (const att of c.attachments) {
      if (!att || typeof att !== 'object') continue
      const a = att as Record<string, unknown>
      const name = String(a.fileName ?? a.name ?? 'attachment')
      if (typeof a.downloadUrl === 'string' && a.downloadUrl) {
        files.push({
          name,
          url: toPublicUrl(a.downloadUrl),
          source: 'inline',
          commentId: c.id,
          creatorId: c.creatorId,
        })
      } else {
        skipped.push({ file: `${c.id}:${name}`, reason: '内联附件缺少 downloadUrl，无法换取直链' })
      }
    }
  }

  return { files, skipped }
}

/**
 * 提取任务评论区附件直链：短编号换 taskId → 拉全部评论 → 附件直链汇总。
 * 过程信息走 stderr；结果以返回值交给域层（不落盘，下载由调用方完成）。
 * @param options 见 DownloadCommentFilesOptions
 * @param deps 依赖注入（测试替换；缺省用 @easywork/teambition 实现）
 */
export async function downloadCommentFiles(
  options: DownloadCommentFilesOptions,
  deps: DownloadCommentFilesDeps = {},
): Promise<DownloadCommentFilesResult> {
  const task = String(options.task ?? '').trim()
  if (!task) {
    throw new Error('缺少必填参数：task（任务短编号，形如 LTNQ-19995）')
  }

  const getDetail = deps.getDetail ?? getTaskDetail
  const getComments = deps.getComments ?? getTaskComments
  const getDownloadInfos = deps.getDownloadInfos ?? getCommentFileDownloadInfos

  // 1. 短编号换 taskId
  const detail = (await getDetail(task)) as { result?: Record<string, unknown>[] }
  const task0 = detail?.result?.[0]
  if (!task0?.taskId) {
    throw new Error(`未命中任务：${task}`)
  }
  const taskId = String(task0.taskId)
  console.error(`taskId : ${taskId}`)

  // 2. 拉全部评论 → 汇总附件直链
  const comments = await getComments(taskId)
  console.error(`评论数 : ${comments.length}`)
  const { files, skipped } = await collectCommentFileLinks(comments, getDownloadInfos)
  console.error(
    `附件直链 : ${files.length}${skipped.length > 0 ? `（skipped ${skipped.length}）` : ''}`,
  )

  return { taskId, commentCount: comments.length, files, skipped }
}
