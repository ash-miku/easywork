#!/usr/bin/env node
/**
 * figmaCache — figma 工具共享缓存层（版本感知 + TTL 护栏）。
 *
 * 目录约定（.yunqudev/figma/ 下）：
 *   <fileKey>/file-meta.json            文件级元信息缓存（folder_name + version + lastModified + fetchedAt）
 *   <fileKey>/<nodeId>/tree.json        节点树缓存（nodeId 横线格式）
 *
 * 失效策略（两层）：
 * 1. 版本比对（事后失效）：拉取 API 后将响应 version/lastModified 回写，本地树缓存与
 *    file-meta 的版本不一致时视为过期重拉；文件被移动文件夹会 touch，version 随之变化。
 * 2. TTL 护栏（事前自愈，META_TTL_MS）：Figma 无条件请求/轻量版本探测端点（OpenAPI spec
 *    无 ETag/304），快路径命中的「本地版本自洽」无法证明与远端一致，故限定缓存的
 *    信任窗口——TTL 过期后即使本地版本一致也强制拉 API 核实，文件改动最迟 TTL 后自愈。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { request } from '@easywork/figma'
import { tmpdir } from 'node:os'
import { resolveProjectRoot } from './projectRoot'

/** Figma 文件下载类请求超时：大文件实测 2 分钟以上，60s 会误报超时。 */
export const FILE_REQUEST_TIMEOUT = 180000

/** file-meta 缓存 TTL：快路径版本自洽的信任窗口，过期强制拉 API 核实（自愈上限）。 */
export const META_TTL_MS = 60 * 60 * 1000

/** file-meta.json 结构（含缓存校验字段）。 */
export interface FigmaFileMetaCache {
  /** 文件所在文件夹名（原型/设计稿判定依据）。 */
  folderName: string
  /** 文件版本号（取自节点树响应 version）。 */
  version: string
  /** 文件最后触碰时间（取自节点树响应 lastModified）。 */
  lastModified: string
  /** 本条缓存写入时刻（epoch ms），TTL 判定用。 */
  fetchedAt: number
}

/** 节点树缓存文件外层结构（含校验字段 + 原始响应）。 */
interface TreeCacheFile {
  version: string
  lastModified: string
  data: unknown
}

/** 解析后的节点树（与 Figma /nodes 响应的单节点段一致）。 */
export interface FigmaNodeTree {
  document: Record<string, unknown> | undefined
  components?: Record<string, unknown>
  componentSets?: Record<string, unknown>
}

/** 节点树响应中用于缓存校验的文件级字段。 */
export interface TreeFreshness {
  version?: string
  lastModified?: string
}

function figmaRootDir(): string {
  // stdio：cwd 在用户项目内（有 .git）→ 项目盘缓存（原行为）；
  // remote：server 部署目录无 .git → 进程临时目录（缓存仅为性能优化数据，非凭据）
  const root = resolveProjectRoot()
  if (existsSync(join(root, '.git'))) return resolve(root, '.yunqudev', 'figma')
  return resolve(tmpdir(), 'easywork-mcp', 'figma')
}

function fileMetaCachePath(fileKey: string): string {
  return resolve(figmaRootDir(), fileKey, 'file-meta.json')
}

function treeCachePath(fileKey: string, nodeIdDash: string): string {
  return resolve(figmaRootDir(), fileKey, nodeIdDash, 'tree.json')
}

/** 归一化 nodeId 为横线格式（落盘目录名用）。 */
export function normalizeNodeIdDash(nodeId: string): string {
  return nodeId.replace(/:/g, '-')
}

/** 读 file-meta 缓存；不存在或结构非法返回 null。 */
export function readFileMetaCache(fileKey: string): FigmaFileMetaCache | null {
  const file = fileMetaCachePath(fileKey)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FigmaFileMetaCache>
    if (!raw.folderName || !raw.version) return null
    return {
      folderName: raw.folderName,
      version: raw.version,
      lastModified: raw.lastModified ?? '',
      fetchedAt: Number(raw.fetchedAt ?? 0),
    }
  } catch {
    return null
  }
}

/** 写 file-meta 缓存（fetchedAt 自动取当前时刻）。 */
export function writeFileMetaCache(
  fileKey: string,
  meta: Omit<FigmaFileMetaCache, 'fetchedAt'> & { fetchedAt?: number },
): void {
  const file = fileMetaCachePath(fileKey)
  mkdirSync(resolve(file, '..'), { recursive: true })
  writeFileSync(
    file,
    JSON.stringify({ ...meta, fetchedAt: meta.fetchedAt ?? Date.now() }, null, 2) + '\n',
    'utf8',
  )
}

/** file-meta 缓存是否在 TTL 信任窗口内（窗口内版本自洽即可信）。 */
export function isMetaFresh(meta: FigmaFileMetaCache | null): boolean {
  return !!meta && Date.now() - meta.fetchedAt < META_TTL_MS
}

/**
 * 获取文件元信息（folder_name），带版本感知缓存：
 * 缓存的 version/lastModified 与传入节点树响应一致时直接命中；
 * 否则重查 /files/:key/meta 并回写。fetcher 可注入（测试用）。
 * @returns folderName（API 不可用且无缓存时抛错）
 */
export async function getFolderName(
  fileKey: string,
  freshness: TreeFreshness,
  fetcher: typeof request = request,
): Promise<string> {
  const cached = readFileMetaCache(fileKey)
  const sameVersion =
    cached &&
    freshness.version !== undefined &&
    cached.version === freshness.version &&
    cached.lastModified === (freshness.lastModified ?? '')
  if (sameVersion) return cached!.folderName

  const meta = (await fetcher(`/files/${fileKey}/meta`, { timeout: 30000 })) as {
    file?: { folder_name?: string }
  }
  const folderName = String(meta.file?.folder_name ?? '')
  writeFileMetaCache(fileKey, {
    folderName,
    version: String(freshness.version ?? ''),
    lastModified: String(freshness.lastModified ?? ''),
  })
  return folderName
}

/**
 * 加载 Figma 节点树（版本感知缓存）：
 * 1. 缓存存在且 file-meta 缓存的 version 与树缓存一致 → 命中返回
 * 2. 缓存存在但版本可能过期 → 请求 API（version 由响应携带）→ 与缓存 version 比对：
 *    - 响应 version 与缓存相同 → 数据没变，回写 meta 校验字段后仍可用旧缓存？不——
 *      此时直接采用新响应（已拉取），回写树缓存即可
 * 3. 缓存不存在 → 请求 API 并回写
 * @returns { tree, folderName } folderName 由 getFolderName 基于本次响应 version 解析
 */
export async function loadNodeTree(
  fileKey: string,
  nodeId: string,
  fetcher: typeof request = request,
): Promise<{ tree: FigmaNodeTree; folderName: string; version: string }> {
  const nodeIdDash = normalizeNodeIdDash(nodeId)
  const cacheFile = treeCachePath(fileKey, nodeIdDash)

  // 无论如何都要确认 freshness：优先用 file-meta 缓存的 version（避免每次都拉树）。
  // 若无任何缓存信息，必须请求 API 才能拿到 version。
  const cachedMeta = readFileMetaCache(fileKey)
  const cachedTreeRaw = existsSync(cacheFile) ? safeReadJson<TreeCacheFile>(cacheFile) : null

  // 快路径：树缓存 + meta 缓存同时存在，版本互相一致，且 meta 在 TTL 信任窗口内 → 全命中。
  // TTL 过期即失去「版本自洽=与远端一致」的信任，必须拉 API 核实（自愈护栏）。
  if (
    cachedTreeRaw &&
    cachedMeta &&
    isMetaFresh(cachedMeta) &&
    cachedTreeRaw.version === cachedMeta.version &&
    cachedTreeRaw.lastModified === cachedMeta.lastModified
  ) {
    process.stderr.write(`从缓存读取：${cacheFile}\n`)
    return {
      tree: extractTree(cachedTreeRaw.data),
      folderName: cachedMeta.folderName,
      version: cachedMeta.version,
    }
  }

  // 慢路径：请求 API（大树超时放宽到 3 分钟）
  process.stderr.write('缓存缺失或已过期，请求 Figma API...\n')
  const data = (await fetcher(`/files/${fileKey}/nodes`, {
    query: { ids: nodeId },
    timeout: FILE_REQUEST_TIMEOUT,
  })) as Record<string, unknown> & {
    version?: string
    lastModified?: string
    nodes?: Record<
      string,
      {
        document?: Record<string, unknown>
        components?: Record<string, unknown>
        componentSets?: Record<string, unknown>
      }
    >
  }

  const version = String(data.version ?? '')
  const lastModified = String(data.lastModified ?? '')

  // 回写树缓存
  try {
    mkdirSync(resolve(cacheFile, '..'), { recursive: true })
    writeFileSync(
      cacheFile,
      JSON.stringify({ version, lastModified, data } satisfies TreeCacheFile, null, 2),
      'utf8',
    )
    process.stderr.write(`已回写缓存：${cacheFile}\n`)
  } catch (err) {
    process.stderr.write(`回写缓存失败（非阻断）：${(err as Error).message}\n`)
  }

  // 刷新 file-meta 缓存（version 变了 → folder_name 也重新确认）
  const folderName = await getFolderName(fileKey, { version, lastModified }, fetcher)

  const node = data.nodes ? Object.values(data.nodes)[0] : undefined
  return {
    tree: {
      document: node?.document,
      ...(node?.components ? { components: node.components } : {}),
      ...(node?.componentSets ? { componentSets: node.componentSets } : {}),
    },
    folderName,
    version,
  }
}

/** 从缓存 data（原始 /nodes 响应）提取单节点树。 */
function extractTree(data: unknown): FigmaNodeTree {
  const d = data as {
    nodes?: Record<
      string,
      {
        document?: Record<string, unknown>
        components?: Record<string, unknown>
        componentSets?: Record<string, unknown>
      }
    >
  }
  const node = d.nodes ? Object.values(d.nodes)[0] : undefined
  return {
    document: node?.document,
    ...(node?.components ? { components: node.components } : {}),
    ...(node?.componentSets ? { componentSets: node.componentSets } : {}),
  }
}

function safeReadJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

/** 原型文件夹判定：folder_name 含「原型」。 */
export function isPrototypeFolder(folderName: string): boolean {
  return folderName.includes('原型')
}
