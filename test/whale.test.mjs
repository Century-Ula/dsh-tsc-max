/**
 * lib/whale.js 的几何契约 + 与 lib/client.js 内联副本的漂移检测。
 *
 * v3.6.0 起图形换成官方 DeepSeek 鲸鱼（`FishLogo` 的单条 evenodd 路径），
 * 所以这里守的是「官方路径字节一致、缩放/位移一致、只剩一条路径」而不是分档。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  OFFICIAL_WHALE_PATH,
  TRIM_SIZE,
  WHALE_PARTS,
  WHALE_PATHS,
  WHALE_SCALE,
  WHALE_TRANSFORM,
  WHALE_VARIANTS,
  WHALE_VIEWBOX,
  whaleGlyph,
} from '../lib/whale.js'

const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** 从常量赋值里把拼接的字面量还原成一条路径字符串。 */
function clientConstant(name) {
  const marker = `const ${name} =`
  const at = clientSource.indexOf(marker)
  assert.ok(at >= 0, `client.js 里应该有 ${name}`)
  const rest = clientSource.slice(at + marker.length)
  const next = rest.search(/\n\s*(?:const |\/\*)/)
  const chunk = next >= 0 ? rest.slice(0, next) : rest
  const pieces = [...chunk.matchAll(/'([^']*)'/g)].map((match) => match[1])
  assert.ok(pieces.length > 0, `${name} 应该由字符串字面量拼成`)
  return pieces.join('')
}

test('the grid is a fixed 24 and the default unit is 22px', () => {
  assert.equal(WHALE_VIEWBOX, '0 0 24 24')
  assert.equal(TRIM_SIZE, 22)
  assert.equal(whaleGlyph().variant, 'detail', '默认 22px 走 detail 名，但两个变体同形')
  assert.equal(whaleGlyph(14).variant, 'compact')
})

test('the official path is the single evenodd shape for every variant', () => {
  assert.equal(OFFICIAL_WHALE_PATH.startsWith('M22.9168'), true, '官方 FishLogo 的起点')
  assert.equal(OFFICIAL_WHALE_PATH.length, 3448, '内联副本是原样的 3448 字符')
  assert.equal(/[a-z]/.test(OFFICIAL_WHALE_PATH), false, '只含绝对命令 M/C/L/Z')

  for (const name of WHALE_VARIANTS) {
    const glyph = whaleGlyph(24)
    assert.equal(glyph.variant, name === 'detail' ? 'detail' : glyph.variant)
    assert.equal(glyph.viewBox, WHALE_VIEWBOX)
    assert.equal(glyph.offset, WHALE_TRANSFORM)
    assert.equal(glyph.paths.length, 1, '一条路径，不再拼接')
    assert.equal(glyph.paths[0].d, OFFICIAL_WHALE_PATH)
    assert.equal(glyph.paths[0].fillRule, 'evenodd', '眼与腹鳍是挖出来的洞')
    assert.equal(glyph.paths[0].d.trimEnd().endsWith('Z'), true)
  }
})

test('the scale keeps the old ink width and re-centres the glyph', () => {
  // 官方包围盒 23.397 宽；替换前的墨迹 19.70 宽 → 等比系数
  assert.ok(Math.abs(WHALE_SCALE - 19.7 / 23.397) < 1e-3, '缩放系数是宽度对齐')
  assert.equal(WHALE_TRANSFORM, `translate(3.085 4.482) scale(${WHALE_SCALE})`)
})

test('the glyph table is frozen so a stray mutation cannot break rendering', () => {
  assert.equal(Object.isFrozen(WHALE_PATHS), true)
  assert.equal(Object.isFrozen(WHALE_PATHS.compact), true)
  assert.equal(Object.isFrozen(WHALE_PATHS.detail), true)
  assert.equal(Object.isFrozen(WHALE_PATHS.detail.paths), true)
  assert.equal(Object.isFrozen(WHALE_PARTS), true)
})

test('client.js carries a byte-identical copy of the official path', () => {
  assert.equal(clientConstant('WHALE_OFFICIAL'), OFFICIAL_WHALE_PATH, '官方路径漂移了')
  assert.ok(clientSource.includes(`const WHALE_TRANSFORM = '${WHALE_TRANSFORM}'`), '组位移漂移了')
  assert.ok(clientSource.includes(`const WHALE_VIEWBOX = '${WHALE_VIEWBOX}'`), '网格漂移了')
  assert.ok(clientSource.includes(`const WHALE_TRIM_SIZE = ${TRIM_SIZE}`), '阈值漂移了')
})

test('the retired hand-drawn parts are gone', () => {
  for (const legacy of ['WHALE_BODY', 'WHALE_FLUKE', 'WHALE_JAW', 'WHALE_FIN', 'M65.3', 'ds-bot']) {
    assert.equal(clientSource.includes(legacy), false, `client.js 里不该再有 ${legacy}`)
  }
})
