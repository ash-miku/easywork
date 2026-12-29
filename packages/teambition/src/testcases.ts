import { request, type RequestOptions } from './request'
import type {
  CreateTestcasePayload,
  CreatedTestcase,
  CreateTestplanGroupPayload,
  LinkTestcaseToTaskParams,
  LinkTestcaseToTaskResult,
  ListTestplansOptions,
  QueryTestplanTestcasesOptions,
  QueryTestplanTestcasesResult,
  TbObjectLink,
  TbTestStep,
  TbTestcase,
  TbTestcaseCommongroupRef,
  TbTestcaseFlowStatus,
  TbTestcaseGroup,
  TbTestplanSummary,
  TestplanGroupsResult,
} from './testcaseTypes'

/** 可注入的请求函数签名（便于单测替换）。 */
export type TestcaseRequestFn = (path: string, options?: RequestOptions) => Promise<unknown>

const MAX_PAGES = 20
const MAX_COMMENT_LENGTH = 10000

/** Teambition 业务错误（含 HTTP 200 返回非 200 code / errorCode 的情况）。 */
export class TbBusinessError extends Error {
  readonly tbCode?: number
  readonly tbErrorCode?: string
  readonly requiredScopes?: string[]

  constructor(
    message: string,
    opts?: { tbCode?: number; tbErrorCode?: string; requiredScopes?: string[] },
  ) {
    super(message)
    this.name = 'TbBusinessError'
    this.tbCode = opts?.tbCode
    this.tbErrorCode = opts?.tbErrorCode
    this.requiredScopes = opts?.requiredScopes
  }
}

interface RawTbEnvelope {
  code?: unknown
  errorCode?: unknown
  errorMessage?: unknown
  accessDeniedDetail?: { requiredScopes?: unknown }
  nextPageToken?: unknown
  pageToken?: unknown
  totalSize?: unknown
  result?: unknown
}

/**
 * 校验 Teambition OpenAPI 业务响应：兼容 HTTP 200 下返回 code !== 200 或 errorCode 的场景。
 * @param raw 接口原始 JSON 响应
 * @param action 操作描述（用于错误信息）
 */
function assertTbEnvelope(raw: unknown, action: string): RawTbEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TbBusinessError(`${action}失败：返回格式异常`)
  }
  const env = raw as RawTbEnvelope
  const code = typeof env.code === 'number' ? env.code : undefined
  const errorCode =
    typeof env.errorCode === 'string' && env.errorCode.trim() ? env.errorCode.trim() : undefined
  const errorMessage =
    typeof env.errorMessage === 'string' && env.errorMessage.trim()
      ? env.errorMessage.trim()
      : undefined
  const requiredScopes = Array.isArray(env.accessDeniedDetail?.requiredScopes)
    ? env.accessDeniedDetail.requiredScopes.map((s) => String(s)).filter(Boolean)
    : undefined

  if (errorCode || (code !== undefined && code !== 200)) {
    const codeTag = errorCode
      ? code !== undefined
        ? `code=${code}, errorCode=${errorCode}`
        : `errorCode=${errorCode}`
      : `code=${code}`
    const scopeHint = requiredScopes?.length ? `（缺少权限：${requiredScopes.join(', ')}）` : ''
    throw new TbBusinessError(
      `${action}失败 (${codeTag})：${errorMessage || '服务端返回业务错误'}${scopeHint}`,
      { tbCode: code, tbErrorCode: errorCode, requiredScopes },
    )
  }

  return env
}

/** 读取下一页翻页 token（兼容 nextPageToken 与 pageToken 字段，防同 token 死循环）。 */
function readNextPageToken(env: RawTbEnvelope, currentToken: string): string {
  const raw =
    typeof env.nextPageToken === 'string' && env.nextPageToken
      ? env.nextPageToken
      : typeof env.pageToken === 'string' && env.pageToken
        ? env.pageToken
        : ''
  return raw && raw !== currentToken ? raw : ''
}

function asRecords(val: unknown): Record<string, unknown>[] {
  return Array.isArray(val) ? (val as Record<string, unknown>[]) : []
}

function asOptionalString(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined
  const s = String(val).trim()
  return s ? s : undefined
}

function buildGroupPath(
  group: TbTestcaseGroup,
  groupMap: Map<string, TbTestcaseGroup>,
): { names: string[]; ids: string[] } {
  const names: string[] = []
  const ids: string[] = []
  for (const aid of group.ancestorIds) {
    const ancestor = groupMap.get(aid)
    if (ancestor?.name) names.push(ancestor.name)
    if (aid) ids.push(aid)
  }
  if (group.name && !names.includes(group.name)) names.push(group.name)
  if (group.id && !ids.includes(group.id)) ids.push(group.id)
  if (names.length === 0) names.push('未分组')
  return { names, ids }
}

function resolveCaseGroup(
  cg: TbTestcaseCommongroupRef | undefined,
  groupMap: Map<string, TbTestcaseGroup>,
): { module: string; group: string; groupPath: string[]; groupIds: string[] } {
  if (!cg) return { module: '未分组', group: '', groupPath: ['未分组'], groupIds: [] }
  const directId = cg.id || ''
  const directFromMap = directId ? groupMap.get(directId) : undefined
  const ancestorIds = cg.ancestorIds ?? directFromMap?.ancestorIds ?? []
  const directName = cg.name || directFromMap?.name || ''

  const pathNames: string[] = []
  const pathIds: string[] = []
  for (const aid of ancestorIds) {
    const g = groupMap.get(aid)
    if (g?.name) pathNames.push(g.name)
    if (aid) pathIds.push(aid)
  }
  if (directName && !pathNames.includes(directName)) pathNames.push(directName)
  if (directId && !pathIds.includes(directId)) pathIds.push(directId)
  if (pathNames.length === 0) pathNames.push('未分组')

  return {
    module: directName || pathNames[pathNames.length - 1]!,
    group: pathNames[0] || '',
    groupPath: pathNames,
    groupIds: pathIds,
  }
}

function pickTestStep(raw: unknown): TbTestStep | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const step: TbTestStep = {
    desc: r.desc !== undefined && r.desc !== null ? String(r.desc) : '',
    expected: r.expected !== undefined && r.expected !== null ? String(r.expected) : '',
  }
  if (r.actual !== undefined && r.actual !== null) step.actual = String(r.actual)
  if (typeof r.resultStatus === 'string' || typeof r.resultStatus === 'number') {
    step.resultStatus = r.resultStatus
  }
  return step
}

function pickTestcase(
  raw: Record<string, unknown>,
  groupMap: Map<string, TbTestcaseGroup>,
): TbTestcase | null {
  const id = asOptionalString(raw.id ?? raw._id)
  if (!id) return null
  const title = raw.title !== undefined && raw.title !== null ? String(raw.title) : ''

  let commongroup: TbTestcaseCommongroupRef | undefined
  if (raw.commongroup && typeof raw.commongroup === 'object') {
    const cg = raw.commongroup as Record<string, unknown>
    commongroup = {
      ...(asOptionalString(cg._id ?? cg.id) ? { id: asOptionalString(cg._id ?? cg.id) } : {}),
      ...(asOptionalString(cg.name) ? { name: asOptionalString(cg.name) } : {}),
      ...(Array.isArray(cg.ancestorIds)
        ? { ancestorIds: cg.ancestorIds.map((x) => String(x)).filter(Boolean) }
        : {}),
    }
  }
  const { module, group, groupPath, groupIds } = resolveCaseGroup(commongroup, groupMap)

  const steps = Array.isArray(raw.steps)
    ? raw.steps.map(pickTestStep).filter((s): s is TbTestStep => s !== null)
    : []

  const priority =
    typeof raw.priority === 'number'
      ? raw.priority
      : typeof raw.priority === 'string' && /^-?\d+$/.test(raw.priority)
        ? Number(raw.priority)
        : 0

  const flowstatusId = asOptionalString(raw.flowstatusId ?? raw.flowStatusId)
  const executorId = asOptionalString(raw.executorId)
  const accomplished = asOptionalString(raw.accomplished)
  const fromHubTestcaseId = asOptionalString(raw.fromHubTestcaseId)
  const sfcId = asOptionalString(raw.sfcId)
  const testplanId = asOptionalString(raw.testplanId)
  const caseType =
    typeof raw.caseType === 'string' || typeof raw.caseType === 'number' ? raw.caseType : undefined
  const tagIds = Array.isArray(raw.tagIds)
    ? raw.tagIds.map((t) => String(t)).filter(Boolean)
    : undefined
  const customfields = Array.isArray(raw.customfields) ? raw.customfields : undefined

  return {
    id,
    title,
    precondition:
      raw.precondition !== undefined && raw.precondition !== null ? String(raw.precondition) : '',
    steps,
    ...(customfields !== undefined ? { customfields } : {}),
    priority,
    ...(caseType !== undefined ? { caseType } : {}),
    ...(flowstatusId ? { flowstatusId } : {}),
    ...(executorId ? { executorId } : {}),
    isDone: raw.isDone === true || raw.isDone === 1,
    ...(accomplished ? { accomplished } : {}),
    ...(commongroup ? { commongroup } : {}),
    module,
    group,
    groupPath,
    groupIds,
    ...(tagIds ? { tagIds } : {}),
    ...(fromHubTestcaseId ? { fromHubTestcaseId } : {}),
    ...(sfcId ? { sfcId } : {}),
    ...(testplanId ? { testplanId } : {}),
  }
}

/**
 * 获取项目下的测试计划列表（GET /v3/project/{projectId}/testplan，自动翻页）。
 * @param projectId 项目 ID
 * @param opts 可选参数（includeSuspended / pageSize / operatorId）
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function listTestplans(
  projectId: string,
  opts?: ListTestplansOptions,
  requestFn: TestcaseRequestFn = request,
): Promise<TbTestplanSummary[]> {
  const pid = String(projectId ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')

  const pageSize = opts?.pageSize && opts.pageSize > 0 ? opts.pageSize : 100
  const plans: TbTestplanSummary[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: String(pageSize) })
    if (opts?.includeSuspended !== undefined) {
      params.set('includeSuspended', String(opts.includeSuspended))
    }
    if (pageToken) params.set('pageToken', pageToken)

    const env = assertTbEnvelope(
      await requestFn(`/v3/project/${pid}/testplan?${params.toString()}`, {
        operatorId: opts?.operatorId,
      }),
      '查询测试计划列表',
    )
    for (const r of asRecords(env.result)) {
      const id = asOptionalString(r.id ?? r._id)
      const name = asOptionalString(r.name)
      if (!id || !name) continue
      plans.push({
        id,
        name,
        ...(asOptionalString(r.dueDate) ? { dueDate: asOptionalString(r.dueDate) } : {}),
        ...(asOptionalString(r.startDate) ? { startDate: asOptionalString(r.startDate) } : {}),
        ...(r.isSuspended !== undefined
          ? { isSuspended: r.isSuspended === true || r.isSuspended === 1 }
          : {}),
        ...(asOptionalString(r.created) ? { created: asOptionalString(r.created) } : {}),
        ...(asOptionalString(r.updated) ? { updated: asOptionalString(r.updated) } : {}),
      })
    }
    pageToken = readNextPageToken(env, pageToken)
    if (!pageToken) break
  }

  return plans
}

/**
 * 获取测试计划的分组列表（GET /v3/project/{projectId}/testplan/{testplanId}/commongroup，自动翻页），
 * 构建 groupId → 分组与完整路径映射。
 * @param projectId 项目 ID
 * @param testplanId 测试计划 ID
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function getTestplanGroups(
  projectId: string,
  testplanId: string,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<TestplanGroupsResult> {
  const pid = String(projectId ?? '').trim()
  const tpid = String(testplanId ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')
  if (!tpid) throw new Error('testplanId 不能为空')

  const groups: TbTestcaseGroup[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: '100' })
    if (pageToken) params.set('pageToken', pageToken)

    const env = assertTbEnvelope(
      await requestFn(`/v3/project/${pid}/testplan/${tpid}/commongroup?${params.toString()}`, {
        operatorId,
      }),
      '查询测试计划分组',
    )
    for (const r of asRecords(env.result)) {
      const id = asOptionalString(r.id ?? r._id)
      const name = asOptionalString(r.name)
      if (!id || !name) continue
      groups.push({
        id,
        name,
        ancestorIds: Array.isArray(r.ancestorIds)
          ? r.ancestorIds.map((x) => String(x)).filter(Boolean)
          : [],
        ...(r.isRoot !== undefined ? { isRoot: r.isRoot === true || r.isRoot === 1 } : {}),
      })
    }
    pageToken = readNextPageToken(env, pageToken)
    if (!pageToken) break
  }

  const groupMap = new Map<string, TbTestcaseGroup>()
  for (const g of groups) groupMap.set(g.id, g)

  const pathById = new Map<string, string[]>()
  for (const g of groups) {
    pathById.set(g.id, buildGroupPath(g, groupMap).names)
  }

  return { groups, groupMap, pathById }
}

/**
 * 查询测试计划下的执行测试用例（GET /v3/project/{projectId}/testcase/query，自动翻页并标记 truncated）。
 * 同时并行拉取分组树以解析 module/groupPath。
 * @param projectId 项目 ID
 * @param testplanId 测试计划 ID
 * @param opts 可选参数（pageSize / operatorId）
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function queryTestplanTestcases(
  projectId: string,
  testplanId: string,
  opts?: QueryTestplanTestcasesOptions,
  requestFn: TestcaseRequestFn = request,
): Promise<QueryTestplanTestcasesResult> {
  const pid = String(projectId ?? '').trim()
  const tpid = String(testplanId ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')
  if (!tpid) throw new Error('testplanId 不能为空')

  const pageSize = opts?.pageSize && opts.pageSize > 0 ? opts.pageSize : 100

  const fetchAllPages = async (): Promise<{
    rawItems: Record<string, unknown>[]
    totalSize?: number
    truncated: boolean
  }> => {
    const rawItems: Record<string, unknown>[] = []
    let totalSize: number | undefined
    let pageToken = ''
    let truncated = false

    for (let i = 0; i < MAX_PAGES; i++) {
      const params = new URLSearchParams({
        testplanId: tpid,
        pageSize: String(pageSize),
      })
      if (pageToken) params.set('pageToken', pageToken)

      const env = assertTbEnvelope(
        await requestFn(`/v3/project/${pid}/testcase/query?${params.toString()}`, {
          operatorId: opts?.operatorId,
        }),
        '查询测试计划执行用例',
      )
      if (typeof env.totalSize === 'number') totalSize = env.totalSize
      rawItems.push(...asRecords(env.result))

      pageToken = readNextPageToken(env, pageToken)
      if (!pageToken) break
      if (i === MAX_PAGES - 1) truncated = true
    }

    return { rawItems, totalSize, truncated }
  }

  const [{ groupMap }, { rawItems, totalSize, truncated }] = await Promise.all([
    getTestplanGroups(pid, tpid, opts?.operatorId, requestFn),
    fetchAllPages(),
  ])
  const testcases = rawItems
    .map((raw) => pickTestcase(raw, groupMap))
    .filter((tc): tc is TbTestcase => tc !== null)

  return { testcases, ...(totalSize !== undefined ? { totalSize } : {}), truncated }
}

/**
 * 查询项目测试用例工作流状态列表（GET /v3/project/{projectId}/testcase/flowstatus/list，自动翻页）。
 * @param projectId 项目 ID
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function listTestcaseFlowStatuses(
  projectId: string,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<TbTestcaseFlowStatus[]> {
  const pid = String(projectId ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')

  const statuses: TbTestcaseFlowStatus[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: '100' })
    if (pageToken) params.set('pageToken', pageToken)

    const env = assertTbEnvelope(
      await requestFn(`/v3/project/${pid}/testcase/flowstatus/list?${params.toString()}`, {
        operatorId,
      }),
      '查询测试用例工作流状态',
    )
    for (const r of asRecords(env.result)) {
      if (r.isDeleted === true || r.isDeleted === 1) continue
      const id = asOptionalString(r.id ?? r._id)
      const name = asOptionalString(r.name)
      if (!id || !name) continue
      statuses.push({
        id,
        name,
        ...(asOptionalString(r.kind) ? { kind: asOptionalString(r.kind) } : {}),
        ...(typeof r.pos === 'number' ? { pos: r.pos } : {}),
      })
    }
    pageToken = readNextPageToken(env, pageToken)
    if (!pageToken) break
  }

  return statuses
}

/**
 * 查询执行用例的关联对象列表（GET /v3/testcase/{testcaseId}/objectlink/list?projectId=&parentType=testcase）。
 * @param testcaseId 执行用例 ID
 * @param projectId 项目 ID（必填，缺失会触发 TB 资源归属 403）
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function listTestcaseObjectLinks(
  testcaseId: string,
  projectId: string,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<TbObjectLink[]> {
  const tcid = String(testcaseId ?? '').trim()
  const pid = String(projectId ?? '').trim()
  if (!tcid) throw new Error('testcaseId 不能为空')
  if (!pid) throw new Error('projectId 不能为空')

  const links: TbObjectLink[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({
      projectId: pid,
      parentType: 'testcase',
      pageSize: '100',
    })
    if (pageToken) params.set('pageToken', pageToken)

    const env = assertTbEnvelope(
      await requestFn(`/v3/testcase/${tcid}/objectlink/list?${params.toString()}`, { operatorId }),
      '查询用例关联对象',
    )
    for (const r of asRecords(env.result)) {
      const id = asOptionalString(r.id ?? r._id ?? r.objectlinkId) ?? ''
      const linkedId = asOptionalString(r.linkedId)
      const linkedType = asOptionalString(r.linkedType)
      if (!linkedId || !linkedType) continue
      links.push({
        id,
        ...(asOptionalString(r.parentId) ? { parentId: asOptionalString(r.parentId) } : {}),
        ...(asOptionalString(r.parentType) ? { parentType: asOptionalString(r.parentType) } : {}),
        linkedId,
        linkedType,
        ...(asOptionalString(r.title) ? { title: asOptionalString(r.title) } : {}),
        ...(asOptionalString(r.created) ? { created: asOptionalString(r.created) } : {}),
      })
    }
    pageToken = readNextPageToken(env, pageToken)
    if (!pageToken) break
  }

  return links
}

/**
 * 更新测试计划执行用例的工作流状态（PUT /v3/project/{projectId}/testplan/{testplanId}/testcase/{testcaseId}/flowStatusId）。
 * @param projectId 项目 ID
 * @param testplanId 测试计划 ID
 * @param testcaseId 执行用例 ID
 * @param flowStatusId 目标工作流状态 ID
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function updateTestcaseFlowStatus(
  projectId: string,
  testplanId: string,
  testcaseId: string,
  flowStatusId: string,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<unknown> {
  const pid = String(projectId ?? '').trim()
  const tpid = String(testplanId ?? '').trim()
  const tcid = String(testcaseId ?? '').trim()
  const fsid = String(flowStatusId ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')
  if (!tpid) throw new Error('testplanId 不能为空')
  if (!tcid) throw new Error('testcaseId 不能为空')
  if (!fsid) throw new Error('flowStatusId 不能为空')

  const env = assertTbEnvelope(
    await requestFn(`/v3/project/${pid}/testplan/${tpid}/testcase/${tcid}/flowStatusId`, {
      method: 'PUT',
      body: { flowStatusId: fsid },
      operatorId,
    }),
    '更新测试用例状态',
  )
  return env.result ?? { ok: true }
}

/**
 * 为测试计划执行用例发表纯文本评论（POST /v3/project/{projectId}/testplan/{testplanId}/testcase/{testcaseId}/comment/create）。
 * 仅支持纯文本，最大长度 10000 字符。
 * @param projectId 项目 ID
 * @param testplanId 测试计划 ID
 * @param testcaseId 执行用例 ID
 * @param content 评论正文（1~10000 字符）
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function addTestcaseComment(
  projectId: string,
  testplanId: string,
  testcaseId: string,
  content: string,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<unknown> {
  const pid = String(projectId ?? '').trim()
  const tpid = String(testplanId ?? '').trim()
  const tcid = String(testcaseId ?? '').trim()
  const bodyContent = String(content ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')
  if (!tpid) throw new Error('testplanId 不能为空')
  if (!tcid) throw new Error('testcaseId 不能为空')
  if (!bodyContent) throw new Error('content 不能为空')
  if (bodyContent.length > MAX_COMMENT_LENGTH) {
    throw new Error(`content 超过最大长度 ${MAX_COMMENT_LENGTH} 字符（当前 ${bodyContent.length}）`)
  }

  const env = assertTbEnvelope(
    await requestFn(`/v3/project/${pid}/testplan/${tpid}/testcase/${tcid}/comment/create`, {
      method: 'POST',
      body: { content: bodyContent },
      operatorId,
    }),
    '发表测试用例评论',
  )
  return env.result ?? { ok: true }
}

/** 判断错误是否为缺少 testcase:objectlink:create 权限导致的 403 / 00005。 */
function isPermissionDeniedError(err: unknown): boolean {
  if (err instanceof TbBusinessError) {
    return err.tbCode === 403 || err.tbErrorCode === '00005'
  }
  if (err instanceof Error) {
    return /\b403\b|"errorCode"\s*:\s*"00005"|NoPermission|testcase:objectlink:create/i.test(
      err.message,
    )
  }
  return false
}

function extractObjectlinkId(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  const r = result as Record<string, unknown>
  return asOptionalString(r.objectlinkId ?? r.id ?? r._id)
}

/**
 * 关联执行测试用例与缺陷/任务：
 * 1. 优先调执行用例侧原生接口 POST /v3/project/{projectId}/testplan/{testplanId}/testcase/{testcaseId}/objectlink/create；
 * 2. 若返回 403 / errorCode=00005（未开通 testcase:objectlink:create），自动降级走任务侧
 *    POST /v3/task/{taskId}/objectlinks（linkedType="testcase"），并显式返回 linkMethod 与 fallbackReason。
 * @param params 关联参数
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function linkTestcaseToTask(
  params: LinkTestcaseToTaskParams,
  requestFn: TestcaseRequestFn = request,
): Promise<LinkTestcaseToTaskResult> {
  const pid = String(params?.projectId ?? '').trim()
  const tpid = String(params?.testplanId ?? '').trim()
  const tcid = String(params?.testcaseId ?? '').trim()
  const tid = String(params?.taskId ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')
  if (!tpid) throw new Error('testplanId 不能为空')
  if (!tcid) throw new Error('testcaseId 不能为空')
  if (!tid) throw new Error('taskId 不能为空')

  try {
    const primaryEnv = assertTbEnvelope(
      await requestFn(`/v3/project/${pid}/testplan/${tpid}/testcase/${tcid}/objectlink/create`, {
        method: 'POST',
        body: { linkedId: tid, linkedType: 'task' },
        operatorId: params.operatorId,
      }),
      '执行用例关联任务',
    )
    const objectlinkId = extractObjectlinkId(primaryEnv.result)
    return {
      linkMethod: 'testcase_objectlink',
      ...(objectlinkId ? { objectlinkId } : {}),
    }
  } catch (err) {
    if (!isPermissionDeniedError(err)) throw err
    const fallbackReason = err instanceof Error ? err.message : String(err)

    const fallbackEnv = assertTbEnvelope(
      await requestFn(`/v3/task/${tid}/objectlinks`, {
        method: 'POST',
        body: { linkedId: tcid, linkedType: 'testcase' },
        operatorId: params.operatorId,
      }),
      '任务侧降级关联测试用例',
    )
    const objectlinkId = extractObjectlinkId(fallbackEnv.result)
    return {
      linkMethod: 'task_objectlink_fallback',
      ...(objectlinkId ? { objectlinkId } : {}),
      fallbackReason,
    }
  }
}

/**
 * 在测试计划下创建用例分组（POST /v3/project/{projectId}/testplan/{testplanId}/commongroup/create）。
 * 传入 parentId 可创建多级子分组。
 * @param projectId 项目 ID
 * @param testplanId 测试计划 ID
 * @param payload 分组名称与可选父分组 ID
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function createTestplanGroup(
  projectId: string,
  testplanId: string,
  payload: CreateTestplanGroupPayload,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<TbTestcaseGroup> {
  const pid = String(projectId ?? '').trim()
  const tpid = String(testplanId ?? '').trim()
  const name = String(payload?.name ?? '').trim()
  const parentId = asOptionalString(payload?.parentId)
  if (!pid) throw new Error('projectId 不能为空')
  if (!tpid) throw new Error('testplanId 不能为空')
  if (!name) throw new Error('分组名称 name 不能为空')

  const body: Record<string, unknown> = { name }
  if (parentId) body.parentId = parentId

  const env = assertTbEnvelope(
    await requestFn(`/v3/project/${pid}/testplan/${tpid}/commongroup/create`, {
      method: 'POST',
      body,
      operatorId,
    }),
    '创建测试计划分组',
  )
  const r = (env.result && typeof env.result === 'object' ? env.result : {}) as Record<
    string,
    unknown
  >
  const id = asOptionalString(r.id ?? r._id ?? r.commongroupId)
  if (!id) throw new TbBusinessError('创建测试计划分组失败：响应缺少分组 id')

  return {
    id,
    name: asOptionalString(r.name) ?? name,
    ancestorIds: Array.isArray(r.ancestorIds)
      ? r.ancestorIds.map((x) => String(x)).filter(Boolean)
      : parentId
        ? [parentId]
        : [],
    ...(typeof r.isRoot === 'boolean' ? { isRoot: r.isRoot } : {}),
  }
}

/**
 * 在项目中创建测试用例（POST /v3/project/{projectId}/testcase/create）。
 * 传入 testplanId 时直接在对应测试计划下创建执行用例（并同步入项目用例库）。
 * @param projectId 项目 ID
 * @param payload 用例字段（title 必填，其余按需传入）
 * @param operatorId 可选操作人 ID
 * @param requestFn 可选，请求函数注入（测试用）
 */
export async function createTestcase(
  projectId: string,
  payload: CreateTestcasePayload,
  operatorId?: string,
  requestFn: TestcaseRequestFn = request,
): Promise<CreatedTestcase> {
  const pid = String(projectId ?? '').trim()
  const title = String(payload?.title ?? '').trim()
  if (!pid) throw new Error('projectId 不能为空')
  if (!title) throw new Error('用例标题 title 不能为空')

  const body: Record<string, unknown> = { title }
  const testplanId = asOptionalString(payload.testplanId)
  const commongroupId = asOptionalString(payload.commongroupId)
  const executorId = asOptionalString(payload.executorId)
  if (testplanId) body.testplanId = testplanId
  if (commongroupId) body.commongroupId = commongroupId
  if (payload.precondition !== undefined) body.precondition = String(payload.precondition)
  if (Array.isArray(payload.steps)) {
    body.steps = payload.steps.map((s) => ({
      desc: String(s.desc ?? ''),
      expected: String(s.expected ?? ''),
    }))
  }
  if (typeof payload.priority === 'number' && Number.isFinite(payload.priority)) {
    body.priority = payload.priority
  }
  if (executorId) body.executorId = executorId
  if (payload.caseType !== undefined) body.caseType = payload.caseType
  if (Array.isArray(payload.tagIds) && payload.tagIds.length > 0) {
    body.tagIds = payload.tagIds.map((t) => String(t).trim()).filter(Boolean)
  }

  const env = assertTbEnvelope(
    await requestFn(`/v3/project/${pid}/testcase/create`, {
      method: 'POST',
      body,
      operatorId,
    }),
    '创建测试用例',
  )
  const r = (env.result && typeof env.result === 'object' ? env.result : {}) as Record<
    string,
    unknown
  >
  const id = asOptionalString(r.id ?? r._id)
  if (!id) throw new TbBusinessError('创建测试用例失败：响应缺少用例 id')

  const retTestplanId = asOptionalString(r.testplanId) ?? testplanId
  const retExecutorId = asOptionalString(r.executorId) ?? executorId
  const fromHubTestcaseId = asOptionalString(r.fromHubTestcaseId)
  const flowstatusId = asOptionalString(r.flowstatusId ?? r.flowStatusId)

  return {
    id,
    title: asOptionalString(r.title) ?? title,
    projectId: asOptionalString(r.projectId) ?? pid,
    ...(retTestplanId ? { testplanId: retTestplanId } : {}),
    ...(commongroupId ? { commongroupId } : {}),
    ...(fromHubTestcaseId ? { fromHubTestcaseId } : {}),
    ...(flowstatusId ? { flowstatusId } : {}),
    ...(retExecutorId ? { executorId: retExecutorId } : {}),
    ...(r.precondition !== undefined && r.precondition !== null
      ? { precondition: String(r.precondition) }
      : {}),
    ...(typeof payload.priority === 'number' ? { priority: payload.priority } : {}),
  }
}
