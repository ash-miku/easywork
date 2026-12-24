#!/usr/bin/env node
/**
 * 更新指定 GitLab Merge Request（标题、描述、指派人、评审人、目标分支、squash、删源分支、标签或状态）。
 * 原子工具：显式传 iid（及可选 projectId），仅提交传入的更新字段。
 */
import {
  updateMergeRequest,
  type MergeRequestStateEvent,
  type UpdateMergeRequestPayload,
  type UpdatedMergeRequest,
} from '@easywork/gitlab'
import { resolveOrEncodeGitlabProjectId } from '../utils/getGitlabProjectId'

/** gl_update_mr 工具入参。 */
export interface UpdateGitlabMrArgs {
  /** 可选：GitLab 项目 ID 或项目路径（缺省从当前仓库 git origin 解析） */
  projectId?: string | number
  /** 必填：MR 项目内编号 iid（正整数） */
  iid: number
  /** 可选：新标题 */
  title?: string
  /** 可选：新描述（传空字符串可清空） */
  description?: string
  /** 可选：单个指派人用户 id（传 0 取消指派） */
  assigneeId?: number
  /** 可选：多个指派人用户 id 列表（传 [] 清空） */
  assigneeIds?: number[]
  /** 可选：评审人用户 id 列表（传 [] 清空） */
  reviewerIds?: number[]
  /** 可选：目标分支 */
  targetBranch?: string
  /** 可选：是否合并时 squash */
  squash?: boolean
  /** 可选：是否合并后删除源分支 */
  removeSourceBranch?: boolean
  /** 可选：标签列表（数组或逗号分隔字符串；传 [] 或 "" 清空标签） */
  labels?: string[] | string
  /** 可选：状态流转事件（close 关闭 / reopen 重新打开） */
  stateEvent?: MergeRequestStateEvent
}

/** 外部依赖注入（单测用）。 */
export interface UpdateGitlabMrDeps {
  resolveProjectId?: (projectId?: string | number) => string
  updateMergeRequest?: (
    projectId: string | number,
    mrIid: string | number,
    payload: UpdateMergeRequestPayload,
  ) => Promise<UpdatedMergeRequest>
}

function assertNonNegativeIntArray(name: string, values: number[]): number[] {
  for (const v of values) {
    if (!Number.isInteger(v) || v < 0) {
      throw new Error(`${name} 包含非法用户 id：${v}`)
    }
  }
  return values
}

/**
 * 更新 GitLab Merge Request 核心函数：校验入参 → 组装局部更新 payload → 调 GitLab PUT API。
 * @param args 更新入参（iid 必填，且至少传一个待更新字段）
 * @param deps 可选依赖注入（单测用）
 */
export async function updateGitlabMr(
  args: UpdateGitlabMrArgs,
  deps: UpdateGitlabMrDeps = {},
): Promise<UpdatedMergeRequest> {
  const iid = Number(args.iid)
  if (!Number.isInteger(iid) || iid <= 0) {
    throw new Error(`iid 必须是正整数：${args.iid}`)
  }

  if (args.assigneeId !== undefined && args.assigneeIds !== undefined) {
    throw new Error('assigneeId 与 assigneeIds 不能同时传入')
  }

  const payload: UpdateMergeRequestPayload = {}

  if (args.title !== undefined) {
    const t = args.title.trim()
    if (!t) throw new Error('title 不能为空白')
    payload.title = t
  }
  if (args.description !== undefined) {
    payload.description = args.description
  }
  if (args.assigneeId !== undefined) {
    const aid = Number(args.assigneeId)
    if (!Number.isInteger(aid) || aid < 0) {
      throw new Error(`assigneeId 必须是非负整数（0 表示取消指派）：${args.assigneeId}`)
    }
    payload.assignee_id = aid
  }
  if (args.assigneeIds !== undefined) {
    payload.assignee_ids = assertNonNegativeIntArray('assigneeIds', args.assigneeIds)
  }
  if (args.reviewerIds !== undefined) {
    payload.reviewer_ids = assertNonNegativeIntArray('reviewerIds', args.reviewerIds)
  }
  if (args.targetBranch !== undefined) {
    const tb = args.targetBranch.trim()
    if (!tb) throw new Error('targetBranch 不能为空白')
    payload.target_branch = tb
  }
  if (args.squash !== undefined) {
    payload.squash = args.squash
  }
  if (args.removeSourceBranch !== undefined) {
    payload.remove_source_branch = args.removeSourceBranch
  }
  if (args.labels !== undefined) {
    payload.labels = Array.isArray(args.labels)
      ? args.labels
          .map((l) => l.trim())
          .filter(Boolean)
          .join(',')
      : args.labels.trim()
  }
  if (args.stateEvent !== undefined) {
    payload.state_event = args.stateEvent
  }

  if (Object.keys(payload).length === 0) {
    throw new Error(
      '至少需要提供一个待更新字段（title/description/assigneeId/assigneeIds/reviewerIds/targetBranch/squash/removeSourceBranch/labels/stateEvent）',
    )
  }

  const resolvePid = deps.resolveProjectId ?? resolveOrEncodeGitlabProjectId
  const updateFn = deps.updateMergeRequest ?? updateMergeRequest
  const projectId = resolvePid(args.projectId)

  console.error(
    `updateMr projectId=${projectId} iid=${iid} fields=${Object.keys(payload).join(',')}`,
  )
  return updateFn(projectId, iid, payload)
}
