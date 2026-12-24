/**
 * 解析 Teambition 项目 ID 与短编号前缀（支持直接传 projectId 或纯字母短编号前缀如 OYUZ）。
 */
import { listUserJoinedProjectIds, queryProjects, type TbProject } from '@easywork/teambition'

const PREFIX_RE = /^[A-Za-z]+$/

/** 项目解析依赖（测试注入用）。 */
export interface ResolveProjectDeps {
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: ResolveProjectDeps = {
  listUserJoinedProjectIds,
  queryProjects,
}

/**
 * 解析 projectId 或项目短编号前缀（如 OYUZ → projectId + uniqueIdPrefix）。
 * @param projectIdOrPrefix 项目 ID 或纯字母短编号前缀
 * @param options.lookupPrefix 传 projectId 时是否顺带反查 uniqueIdPrefix（默认 false）
 * @param deps 可选，依赖注入（单测用）
 */
export async function resolveProjectId(
  projectIdOrPrefix: string,
  options: { lookupPrefix?: boolean } = {},
  deps: ResolveProjectDeps = DEFAULT_DEPS,
): Promise<{ projectId: string; uniqueIdPrefix?: string }> {
  const input = String(projectIdOrPrefix ?? '').trim()
  if (!input) throw new Error('缺少必填参数：projectId')

  if (PREFIX_RE.test(input)) {
    const upper = input.toUpperCase()
    const joinedIds = await deps.listUserJoinedProjectIds()
    const projects = joinedIds.length
      ? (await deps.queryProjects({ projectIds: joinedIds })).filter(
          (p) => !p.isArchived && !p.isTemplate,
        )
      : []
    const hits = projects.filter((p) => p.uniqueIdPrefix?.trim().toUpperCase() === upper)
    if (hits.length === 1) {
      return {
        projectId: hits[0]!.id,
        uniqueIdPrefix: hits[0]!.uniqueIdPrefix?.trim().toUpperCase(),
      }
    }
    const candidates = projects
      .map((p) => `${p.name}(prefix=${p.uniqueIdPrefix || '无'}, id=${p.id})`)
      .join('；')
    if (hits.length > 1) {
      throw new Error(`前缀「${upper}」命中多个项目，请直接传 projectId：${candidates}`)
    }
    throw new Error(`未找到短编号前缀为「${upper}」的项目；当前参与项目：${candidates || '无'}`)
  }

  let uniqueIdPrefix: string | undefined
  if (options.lookupPrefix) {
    try {
      const [proj] = await deps.queryProjects({ projectIds: [input] })
      const p = proj?.uniqueIdPrefix?.trim()
      if (p && PREFIX_RE.test(p)) uniqueIdPrefix = p.toUpperCase()
    } catch (err) {
      console.error(
        `反查项目短编号前缀失败（不影响主操作）：${err instanceof Error ? err.message : err}`,
      )
    }
  }
  return { projectId: input, uniqueIdPrefix }
}
