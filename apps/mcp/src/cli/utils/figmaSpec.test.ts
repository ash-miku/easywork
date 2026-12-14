import { test } from 'node:test'
import assert from 'node:assert/strict'
import { colorToHex, formatSpecLines, summarizeSpecLines } from './figmaSpec'

const ORIGIN = { x: 100, y: 200 }

test('colorToHex：rgba(0-1) 转 #rrggbb，alpha×opacity<1 追加 /0.xx', () => {
  assert.equal(colorToHex({ r: 0, g: 0, b: 0 }), '#000000')
  assert.equal(colorToHex({ r: 0.9, g: 0.941, b: 0.945 }), '#e6f0f1')
  assert.equal(colorToHex({ r: 0, g: 0, b: 0, a: 0.9 }), '#000000/0.90')
  assert.equal(colorToHex({ r: 1, g: 0, b: 0 }, 0.5), '#ff0000/0.50')
  assert.equal(colorToHex({ r: 1, g: 0, b: 0, a: 0.5 }, 0.5), '#ff0000/0.25')
  assert.equal(colorToHex({ r: 1, g: 0, b: 0, a: 0.4 }, 0.5), '#ff0000/0.20')
})

test('formatSpecLines：容器行含 bg/bd/r/gap/p，TEXT 行含字号字重字体颜色', () => {
  const node = {
    id: '1',
    name: 'Div',
    type: 'FRAME',
    absoluteBoundingBox: { x: 120, y: 152, width: 283, height: 84 },
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
    strokes: [{ type: 'SOLID', color: { r: 0.941, g: 0.941, b: 0.941 } }],
    strokeWeight: 1,
    cornerRadius: 4,
    itemSpacing: 4,
    paddingLeft: 12,
    paddingRight: 12,
    paddingTop: 12,
    paddingBottom: 12,
    children: [
      {
        id: '2',
        name: 'Label',
        type: 'TEXT',
        characters: '已纳管数据源',
        absoluteBoundingBox: { x: 132, y: 164, width: 72, height: 16 },
        style: { fontSize: 12, fontWeight: 400, fontFamily: 'PingFang SC' },
        fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 0.9 }],
      },
    ],
  }
  const lines = formatSpecLines(node, { origin: ORIGIN })
  assert.equal(lines.length, 2)
  assert.match(lines[0]!, /^FRAME {2}"Div" {2}\(20,-48 283x84\)/)
  assert.match(lines[0]!, /bg#ffffff/)
  assert.match(lines[0]!, /bd#f0f0f0\/1/)
  assert.match(lines[0]!, /r4/)
  assert.match(lines[0]!, /gap4/)
  assert.match(lines[0]!, /p12\/12\/12\/12/)
  assert.match(
    lines[1]!,
    /^ T {2}"已纳管数据源" {2}\(32,-36 72x16\) {2}12 {2}400 {2}PingFang SC {2}#000000\/0\.90$/,
  )
})

test('formatSpecLines：visible=false 跳过；VECTOR 不展开；skipRegion 命中裁掉', () => {
  const node = {
    id: '1',
    name: 'Page',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 842 },
    children: [
      {
        id: 'nav',
        name: 'Nav',
        type: 'FRAME',
        visible: false,
        absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
      },
      {
        id: 'icon',
        name: 'Icon',
        type: 'VECTOR',
        absoluteBoundingBox: { x: 300, y: 100, width: 10, height: 10 },
        children: [
          {
            id: 'deep',
            name: 'Deep',
            type: 'TEXT',
            characters: 'x',
            absoluteBoundingBox: { x: 300, y: 100, width: 10, height: 10 },
          },
        ],
      },
      {
        id: 'topbar',
        name: 'TopBar',
        type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 60 },
      },
    ],
  }
  const lines = formatSpecLines(node, { origin: { x: 0, y: 0 }, skipRegion: { top: 70 } })
  const joined = lines.join('\n')
  assert.ok(!joined.includes('Nav'))
  assert.ok(joined.includes('VECTOR'))
  assert.ok(!joined.includes('Deep')) // VECTOR 不展开
  assert.ok(!joined.includes('TopBar')) // y<70 被跳过
})

test('formatSpecLines：textOnly 只输出 TEXT 行；maxDepth 限制展开', () => {
  const node = {
    id: '1',
    name: 'F',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [
      {
        id: '2',
        name: 'T',
        type: 'TEXT',
        characters: 'hi',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      },
      {
        id: '3',
        name: 'Inner',
        type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
        children: [
          {
            id: '4',
            name: 'T2',
            type: 'TEXT',
            characters: 'deep',
            absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
          },
        ],
      },
    ],
  }
  const onlyText = formatSpecLines(node, { origin: ORIGIN, textOnly: true })
  assert.equal(onlyText.length, 2)
  assert.match(onlyText[0]!, /"hi"/)
  assert.ok(!onlyText.join('\n').includes('FRAME'))

  const limited = formatSpecLines(node, { origin: ORIGIN, maxDepth: 1 })
  assert.ok(!limited.join('\n').includes('deep'))
})

test('summarizeSpecLines：统计行数 / TEXT 数 / 去重颜色 / 字号', () => {
  const node = {
    id: '1',
    name: 'F',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
    children: [
      {
        id: '2',
        name: 'A',
        type: 'TEXT',
        characters: 'a',
        absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
        style: { fontSize: 12 },
        fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
      },
      {
        id: '3',
        name: 'B',
        type: 'TEXT',
        characters: 'b',
        absoluteBoundingBox: { x: 0, y: 20, width: 10, height: 10 },
        style: { fontSize: 12 },
        fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
      },
    ],
  }
  const s = summarizeSpecLines(formatSpecLines(node, { origin: { x: 0, y: 0 } }))
  assert.equal(s.textCount, 2)
  assert.deepEqual(s.fontSizes, [12])
  assert.ok(s.colors.includes('#ffffff'))
  assert.ok(s.colors.includes('#000000'))
  assert.equal(s.lines, 3)
})

test('formatSpecLines：RECTANGLE（截图）不输出规格行', () => {
  const node = {
    id: '1',
    name: 'F',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [
      {
        id: 'shot',
        name: '截图',
        type: 'RECTANGLE',
        absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 50 },
        fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }],
      },
    ],
  }
  const lines = formatSpecLines(node, { origin: { x: 0, y: 0 } })
  assert.equal(lines.length, 1)
  assert.ok(!lines.join('\n').includes('RECTANGLE'))
})
