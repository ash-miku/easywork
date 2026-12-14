#!/usr/bin/env node
// 在指定 MR discussion thread 下回复评论，可选 resolve，可选先 push。原子工具：MR iid / 分支显式传参。
// CLI 调试用法: node replyMrThread.js --mr-iid <iid> --discussion-id <did> --body <text> [--resolve] [--branch <name>]
import { spawnSync } from 'node:child_process'
import { createMergeRequestNote, resolveDiscussion } from '@easywork/gitlab'
import { resolveOrEncodeGitlabProjectId } from '../utils/getGitlabProjectId'
import { resolveProjectRoot } from '../utils/projectRoot'

/** 回复 MR thread 入参。 */
export interface ReplyMrThreadArgs {
  /** MR 的 iid */
  mrIid: number
  /** 可选的 GitLab 项目 ID 或路径（缺省从当前仓库 git origin 解析） */
  projectId?: string | number
  /** 目标 discussion 的 id */
  discussionId: string
  /** 评论内容 */
  body: string
  /** 回复后是否 resolve 该 discussion */
  resolve?: boolean
  /** 回复前先推送的分支名（可选；传入则执行 git push -u origin <branch>） */
  branch?: string
}

/** 回复结果。 */
export interface ReplyMrThreadResult {
  /** 目标 discussion id */
  discussion_id: string
  /** 新建 note 的 id */
  note_id: unknown
  /** 是否已 resolve（resolve 失败但评论已发出时为 false） */
  resolved: boolean
  /** 是否执行了 push */
  pushed: boolean
}

/**
 * 在指定 MR discussion thread 下回复评论核心函数。可选先 push、可选 resolve。
 * resolve 失败但评论已发出时不算整体失败：返回 resolved:false 的正常结果。
 * @param args 强类型入参（见 ReplyMrThreadArgs）
 * @returns { discussion_id, note_id, resolved, pushed }
 */
export async function replyMrThread(args: ReplyMrThreadArgs): Promise<ReplyMrThreadResult> {
  if (!args.mrIid || !Number.isFinite(Number(args.mrIid))) {
    throw new Error(`mrIid 必须是数字：${args.mrIid}`)
  }
  if (!args.discussionId) {
    throw new Error('缺少必填参数：discussionId')
  }
  if (!args.body) {
    throw new Error('缺少必填参数：body')
  }
  const mrIid = Number(args.mrIid)
  const discussionId = args.discussionId
  const body = args.body
  const shouldResolve = args.resolve === true
  const pushBranch = typeof args.branch === 'string' ? args.branch : ''
  const projectId = resolveOrEncodeGitlabProjectId(args.projectId)

  // 可选 push：先推送修复代码再回复（git push -u origin <branch>，在用户项目根执行）
  if (pushBranch) {
    console.error(`git push -u origin ${pushBranch}`)
    const r = spawnSync('git', ['push', '-u', 'origin', pushBranch], {
      stdio: 'inherit',
      cwd: resolveProjectRoot(),
    })
    if (r.status !== 0) {
      throw new Error(`git push 失败（exit ${r.status}）`)
    }
  }

  console.error(`projectId    : ${projectId}`)
  console.error(`mrIid        : ${mrIid}`)
  console.error(`discussionId : ${discussionId}`)
  console.error(`body         : ${body.slice(0, 80)}${body.length > 80 ? '...' : ''}`)
  console.error(`resolve      : ${shouldResolve}`)

  const note = await createMergeRequestNote(projectId, mrIid, discussionId, body)
  console.error(`回复成功：note_id=${note.id}`)

  let resolved = false
  if (shouldResolve) {
    try {
      await resolveDiscussion(projectId, mrIid, discussionId, true)
      resolved = true
      console.error(`已 resolve discussion: ${discussionId}`)
    } catch (e) {
      // 降级：评论已发出，仅 resolve 失败不算整体失败
      console.error(`resolve 失败（评论已发出）：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return {
    discussion_id: discussionId,
    note_id: note.id,
    resolved,
    pushed: Boolean(pushBranch),
  }
}
