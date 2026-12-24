/** 有合并权限的项目成员(access_level >= 40 且 active)。 */
export interface MergeMember {
  id: number
  name: string
  username: string
}

/** Merge Request 关键信息。 */
export interface MergeRequestInfo {
  state: string
  title: string
  target_branch: string
  source_branch: string
  description?: string
  web_url?: string
  assignee?: MergeMember | null
  assignees?: MergeMember[]
  reviewers?: MergeMember[]
  squash?: boolean
  remove_source_branch?: boolean
  labels?: string[]
}
