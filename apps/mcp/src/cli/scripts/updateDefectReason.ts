#!/usr/bin/env node
// 回写缺陷任务的「缺陷原因及修复方案」自定义字段（富文本）。
// 字段 id 按项目动态解析（自定义字段 id 是项目级的，重建后会变，不能硬编码）。
// 用法: node updateDefectReason.js --tb-id <短编号> --reason <markdown> [--task-id <长id>] [--field-id <cfId>]
import {
  getTaskDetail,
  getTaskById,
  createRtfToken,
  updateTaskCustomfield,
  searchCustomfields,
  type CustomfieldDefinition,
} from '@easywork/teambition'

/** updateDefectReason options。 */
export interface UpdateDefectReasonOptions {
  /** 可选。任务短编号（如 OYUZ-668）；与 taskId 至少提供一个 */
  tbId?: string
  /** 可选。任务长 id；与 tbId 至少提供一个 */
  taskId?: string
  /** 必填。缺陷原因和修复方案（markdown 文本，不能为空白） */
  reason: string
  /** 可选。自定义字段 id（默认按名称自动解析；多候选报错时显式指定） */
  fieldId?: string
}

/**
 * 从项目自定义字段中挑出「缺陷原因及修复方案」字段（名称含「缺陷原因」与「修复方案」，兼容"及/和"两种命名）。
 * @param fields 项目自定义字段定义列表
 * @returns 唯一匹配的字段定义
 * @throws 零匹配或多匹配（多匹配列出候选，调用方用 fieldId 显式指定后重试）
 */
export function pickDefectField(fields: CustomfieldDefinition[]): CustomfieldDefinition {
  const hits = fields.filter((f) => f.name.includes('缺陷原因') && f.name.includes('修复方案'))
  if (hits.length === 0) {
    throw new Error(
      `项目自定义字段中未找到「缺陷原因及修复方案」（现有：${fields.map((f) => f.name).join('、') || '无'}）`,
    )
  }
  if (hits.length > 1) {
    throw new Error(
      `匹配到多个「缺陷原因」字段：${hits.map((f) => `${f.name}(${f.id})`).join('、')}——用 fieldId 显式指定其中之一`,
    )
  }
  return hits[0]
}

/**
 * 回写缺陷任务的「缺陷原因及修复方案」自定义字段（富文本）。
 * 字段 id 解析：fieldId 直传优先，否则按任务所属项目搜索自定义字段、按名称匹配。
 * @param options.tbId 可选，任务短编号
 * @param options.taskId 可选，任务长 id（优先于 tbId）
 * @param options.reason 必填，markdown 格式的缺陷原因和修复方案
 * @param options.fieldId 可选，自定义字段 id（跳过名称解析）
 * @returns { ok: true, taskId, field, cfId }
 */
export async function updateDefectReasonTool(options: UpdateDefectReasonOptions): Promise<unknown> {
  const { tbId, taskId: taskIdArg, reason, fieldId } = options

  if ((!tbId && !taskIdArg) || !reason) {
    throw new Error('缺少必填参数：--tb-id 或 --task-id 至少提供一个，且 --reason 必填')
  }
  if (!reason.trim()) {
    throw new Error('reason 不能为空')
  }

  // 1. 定位 taskId 与 projectId：优先直传 taskId，否则按短编号查询
  let taskId = taskIdArg
  let projectId: string | undefined
  if (tbId) {
    const detail = (await getTaskDetail([tbId])) as {
      result?: Array<{ taskId?: string; projectId?: string }>
    }
    const task = detail?.result?.[0]
    if (!taskId) taskId = task?.taskId
    projectId = task?.projectId
    if (!taskId) {
      throw new Error(`按短编号 ${tbId} 未查到任务（缺 taskId）`)
    }
  } else {
    // 仅 taskId：尽力取 projectId（名称解析需要）；取不到且未传 fieldId 时给出明确指引
    const byId = (await getTaskById(taskId as string)) as {
      result?: { projectId?: string }
    }
    projectId = byId?.result?.projectId
  }
  if (!taskId) throw new Error('未能定位 taskId')
  console.error(`taskId : ${taskId}`)

  // 2. 解析目标字段：fieldId 直传优先，否则按项目名称匹配
  let field: CustomfieldDefinition
  if (fieldId) {
    field = { id: fieldId, name: '缺陷原因及修复方案（fieldId 指定）', type: 'rtf' }
  } else {
    if (!projectId) {
      throw new Error('按名称解析字段需要任务所属项目：改用 tbId（短编号）查询，或显式传 fieldId')
    }
    field = pickDefectField(await searchCustomfields(projectId))
  }
  console.error(`field  : ${field.name} (${field.id})`)

  // 3. 创建富文本 token 并回写自定义字段
  const token = await createRtfToken(`task:${taskId}`, reason)
  if (!token) {
    throw new Error('未拿到 rtfValueToken')
  }
  await updateTaskCustomfield(taskId, field.id, [{ title: field.name, metaString: token }])
  return { ok: true, taskId, field: field.name, cfId: field.id }
}
