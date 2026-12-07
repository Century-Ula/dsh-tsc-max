/**
 * 把 lib/whale.js 的几何导出成 .preview/whale-spec.json，交给 rasterize.py 渲染。
 * 单一事实来源：设计图里出现的就是插件真正画的路径，不存在「文档里一套、代码里一套」。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WHALE_PATHS, WHALE_VARIANTS, WHALE_VIEWBOX } from '../../lib/whale.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const out = resolve(root, '.preview/whale-spec.json')

const [, , vbW, vbH] = WHALE_VIEWBOX.split(/\s+/).map(Number)

const spec = {
  viewBox: [0, 0, vbW, vbH],
  sizes: [12, 14, 16, 18, 20, 24, 32],
  fg: [232, 238, 252],
  bg: [26, 27, 43],
  altBg: [247, 248, 252],
  variants: Object.fromEntries(
    WHALE_VARIANTS.map((name) => [name, WHALE_PATHS[name].paths.map((item) => ({ ...item }))]),
  ),
  offsets: Object.fromEntries(WHALE_VARIANTS.map((name) => [name, WHALE_PATHS[name].offset])),
  /* 替换前那颗图标的真实像素（用户「图2」的裁剪，2026-12-07 19:00 随消息发来）。 */
  before:
    'C:/Users/admin/.dsh/attachments/v1/objects/fd/fdd4702ed6062b4d7ecccfbb8b72c2590c6e1515ffba37f3c1619f325d00bf18',
  /* 替换后的来源画稿（用户「图1」原图）。 */
  reference:
    'C:/Users/admin/.dsh/attachments/v1/objects/18/182e8ac01831486a99cbada7cda34ff2d44592473244b764b1215298ec243fc6',
}

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, `${JSON.stringify(spec, null, 2)}\n`)
console.log(`ok ${out}`)
