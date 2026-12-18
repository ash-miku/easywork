#!/usr/bin/env node
import { build, type BuildOptions } from 'esbuild'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const DIST = join(ROOT, 'dist')

const options: BuildOptions = {
  entryPoints: [join(ROOT, 'src', 'server.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(DIST, 'server.bundle.js'),
  banner: {
    js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);",
  },
  logLevel: 'info',
}

await build(options)

// tokenCli（人员 token 发放/吊销）打包进镜像，服务器上 docker exec 使用
await build({
  ...options,
  entryPoints: [join(ROOT, 'scripts', 'tokenCli.ts')],
  outfile: join(DIST, 'tokenCli.js'),
})

mkdirSync(DIST, { recursive: true })
writeFileSync(join(DIST, 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n')
