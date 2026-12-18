#!/usr/bin/env node
/**
 * 姓名解析为 Teambition userId（CLI 调试入口 + 核心函数）。
 * 用法: node resolveUserId.js --name <姓名关键字> [--page-size <n>]
 */
import { searchOrgMembers } from '@easywork/teambition'

/** resolveUserId 工具 options。 */
export interface ResolveUserIdOptions {
  /** 必填。成员姓名关键字（如「江杰」） */
  name: string
  /** 可选。每页数量 */
  pageSize?: number
}

/**
 * 姓名解析 userId 核心函数：按姓名关键字搜索企业成员，返回精简字段（含 userId）。
 * 原子工具：查询后直接返回数据，不落盘。
 * @param options.name 必填，姓名关键字（支持模糊）
 * @param options.pageSize 可选，每页数量
 * @returns 成员列表（[{ userId, name, title, email, isDisabled }]，同名多条全返回）
 */
export async function resolveUserIdTool(options: ResolveUserIdOptions): Promise<unknown> {
  const { name, pageSize } = options
  if (!name || !String(name).trim()) {
    throw new Error('缺少必填参数：--name（姓名关键字）')
  }
  console.error(`resolveUserId name : ${String(name).trim()}`)
  return searchOrgMembers(String(name).trim(), { pageSize })
}
