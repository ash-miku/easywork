import { request } from './request'

export interface AddTaskCommentPayload {
  /** 评论内容 */
  content: string
  /** 评论内容格式，默认原文输出（如需 markdown 等格式则显式传入） */
  renderMode?: string
  /** 评论附件 token */
  fileTokens?: string[]
  /** 评论 at 成员列表，单次 at 上限 30 */
  mentionUserIds?: string[]
  /**
   * 是否通过钉钉私聊提醒被 @ 的成员（仅当 mentionUserIds 非空时生效）。
   * 文档默认值为 true，但实测应用身份调用下可能不推送，显式传 true 兜底。
   */
  isDingtalkPM?: boolean
}

/**
 * 评论任务（在任务评论区添加一条评论）。
 * @param taskId 任务 ID
 * @param payload 评论参数
 */
export const addTaskComment = async (
  taskId: string,
  payload: AddTaskCommentPayload,
  operatorId?: string,
): Promise<unknown> => {
  if (!taskId) {
    throw new Error('taskId 不能为空')
  }
  if (!payload?.content) {
    throw new Error('content 不能为空')
  }

  return request(`/v3/task/${taskId}/comment`, {
    method: 'POST',
    operatorId,
    body: {
      content: payload.content,
      renderMode: payload.renderMode,
      fileTokens: payload.fileTokens,
      mentionUserIds: payload.mentionUserIds,
      isDingtalkPM: payload.isDingtalkPM,
    },
  })
}
