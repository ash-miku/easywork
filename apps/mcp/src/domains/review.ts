/**
 * review 域工具（1 个）：对 code review 报告做 commit 门禁纯校验。
 * 只校验入参报告，不落盘、不读磁盘、不执行 git；报告文件由调用方写入项目
 * .yunqudev/reviews/，git 提交由调用方执行。核心逻辑直接 import 脚本模块
 * （进程内调用，无子进程）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { call } from '../toolResult'
import {
  enforceReviewGate,
  enforceTddGate,
  type ReviewIssue,
  type ReviewReport,
  type TddInfo,
} from '../cli/utils/reviewGate'
import { isFrontendProject } from '../cli/utils/isFrontendProject'

/**
 * 对报告做门禁纯校验：reviewedFiles 覆盖 stagedFiles、无未解决 P0/P1、
 * 前端项目含 TDD 证据/豁免。isFrontend 显式传入优先；否则 projectRoot 可用时
 * 按目录扫描推断；两者都不可得按 non-frontend 处理并在返回中说明。
 */
function checkReviewReport(input: {
  stagedFiles: string[]
  report: {
    verdict: ReviewReport['verdict']
    summary: string
    reviewedFiles: string[]
    issues?: ReviewIssue[]
    tdd?: TddInfo
  }
  projectRoot?: string
  isFrontend?: boolean
}): unknown {
  const { stagedFiles, projectRoot } = input
  const report: ReviewReport = {
    verdict: input.report.verdict,
    summary: input.report.summary,
    reviewedFiles: input.report.reviewedFiles,
    issues: input.report.issues ?? [],
    tdd: input.report.tdd,
    createdAt: '',
  }
  const reviewGate = enforceReviewGate(report, stagedFiles)

  let isFrontendSource: 'explicit' | 'inferred' | 'default-non-frontend'
  let isFrontend: boolean
  if (typeof input.isFrontend === 'boolean') {
    isFrontend = input.isFrontend
    isFrontendSource = 'explicit'
  } else if (projectRoot) {
    isFrontend = isFrontendProject(projectRoot)
    isFrontendSource = 'inferred'
  } else {
    isFrontend = false
    isFrontendSource = 'default-non-frontend'
  }
  const tddGate = enforceTddGate(report, isFrontend)

  return {
    ok: reviewGate.ok && tddGate.ok,
    staged: stagedFiles,
    isFrontend,
    isFrontendSource,
    isFrontendNote:
      isFrontendSource === 'default-non-frontend'
        ? '未提供 isFrontend 与 projectRoot，按 non-frontend 处理（不启用 TDD 门禁）；前端项目请显式传 isFrontend=true'
        : undefined,
    reviewGate,
    tddGate,
    report: {
      verdict: report.verdict,
      summary: report.summary,
      reviewedFiles: report.reviewedFiles,
      issueCount: report.issues.length,
      tdd: report.tdd,
    },
  }
}

export function registerReviewTools(server: McpServer): void {
  server.registerTool(
    'review_check_report',
    {
      description:
        '对一份 code review 报告做 commit 门禁纯校验：reviewedFiles 覆盖全部 staged 文件、无未解决 P0/P1 问题、前端项目需含 TDD 证据/豁免。返回 ok/staged/isFrontend/reviewGate/tddGate/…。只校验入参报告，不落盘不读磁盘不执行 git：报告文件由调用方写入项目 .yunqudev/reviews/，git 提交由调用方执行。前端项目报告必须带 tdd 字段：走了 TDD 传 { applied: true, evidence }；未走传 { applied: false, exemptReason }（no-test-infra/non-frontend/no-behavior-change/user-optout）。',
      inputSchema: {
        stagedFiles: z.array(z.string()).describe('当前已暂存（staged）文件列表'),
        report: z.object({
          verdict: z.enum(['approved', 'changes-requested']),
          summary: z.string().describe('review 总结（结论与整体评价）'),
          reviewedFiles: z
            .array(z.string())
            .describe('本次 review 过的文件列表（须覆盖全部 staged 文件）'),
          issues: z
            .array(
              z.object({
                severity: z.enum(['P0', 'P1', 'P2', 'P3']).describe('P0 阻断 / P1 重要 / P2 / P3'),
                file: z.string(),
                line: z.number().optional(),
                note: z.string().describe('问题描述'),
                resolved: z.boolean().describe('该问题是否已在本次改动中修复'),
              }),
            )
            .optional()
            .describe('发现的问题列表（P0/P1 未 resolved 会阻断 commit）'),
          tdd: z
            .object({
              applied: z.boolean().describe('是否走了 TDD（RED→GREEN）'),
              evidence: z
                .string()
                .optional()
                .describe('applied=true 必填：行为契约/测试文件/RED→GREEN 简述'),
              exemptReason: z
                .enum(['no-test-infra', 'non-frontend', 'no-behavior-change', 'user-optout'])
                .optional()
                .describe('applied=false 必填：豁免原因'),
              exemptNote: z.string().optional().describe('豁免补充说明'),
            })
            .optional()
            .describe('TDD 证据或豁免（前端项目必填）'),
        }),
        projectRoot: z
          .string()
          .optional()
          .describe('项目根目录绝对路径（用于推断是否前端项目，决定是否启用 TDD 门禁）'),
        isFrontend: z
          .boolean()
          .optional()
          .describe('显式指定是否前端项目（remote 模式用；缺省按 projectRoot 推断）'),
      },
    },
    async ({ stagedFiles, report, projectRoot, isFrontend }) =>
      call(async () => checkReviewReport({ stagedFiles, report, projectRoot, isFrontend })),
  )
}
