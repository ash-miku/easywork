import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlToMarkdown } from './htmlToMarkdown'

test('块级基础：标题/段落/换行/分隔线，连续空行折叠', () => {
  const html = '<article><h2>标题</h2><p>第一段<br/>第二行</p><hr/><p>第二段</p></article>'
  assert.equal(
    htmlToMarkdown(html),
    ['## 标题', '', '第一段', '第二行', '', '---', '', '第二段'].join('\n'),
  )
})

test('行内标记：加粗/斜体/删除线/行内代码/链接，空标记不输出', () => {
  const html =
    '<p><b>粗</b>、<strong>也是粗</strong>、<em>斜</em>、<s>删</s>、<code>a &lt; b</code>、' +
    '<a href="https://x/y">链接</a>、<a>无地址</a>、<strong></strong></p>'
  assert.equal(
    htmlToMarkdown(html),
    '**粗**、**也是粗**、*斜*、~~删~~、`a < b`、[链接](https://x/y)、无地址、',
  )
})

test('图片：attachments 精确 key / 路径后缀 / 原样 src 三种解析', () => {
  const html =
    '<p><img src="objects/a/1.png" alt="图一"/><img src="sub/2.png"/><img src="https://cdn/3.png"/></p>'
  const md = htmlToMarkdown(html, {
    attachments: {
      'objects/a/1.png': 'https://oss/signed1',
      'prefix/sub/2.png': 'https://oss/signed2',
    },
  })
  assert.equal(md, '![图一](https://oss/signed1)![](https://oss/signed2)![](https://cdn/3.png)')
})

test('列表：无序/有序嵌套，子列表随父项缩进', () => {
  const html =
    '<ul><li>一<ul><li>嵌套</li></ul></li><li>二</li></ul><ol><li>第一步</li><li>第二步</li></ol>'
  assert.equal(
    htmlToMarkdown(html),
    ['- 一', '  - 嵌套', '- 二', '', '1. 第一步', '2. 第二步'].join('\n'),
  )
})

test('引用与代码块：逐行前缀 >；pre 保留原始空白与实体', () => {
  const html =
    '<blockquote><p>引用一<br/>引用二</p></blockquote>' +
    '<pre><code>const a = "&amp;&nbsp;"\n  if (a) {</code></pre>'
  assert.equal(
    htmlToMarkdown(html),
    ['> 引用一', '> 引用二', '', '```', 'const a = "& "', '  if (a) {', '```'].join('\n'),
  )
})

test('表格：th 首行补分隔行，单元格内管道转义', () => {
  const html =
    '<table><tr><th>列一</th><th>列二</th></tr><tr><td>a|b</td><td><b>c</b></td></tr></table>'
  assert.equal(
    htmlToMarkdown(html),
    ['| 列一 | 列二 |', '| --- | --- |', '| a\\|b | **c** |'].join('\n'),
  )
})

test('实体与空白：命名/数字实体解码，块外连续空白折叠为一个空格', () => {
  assert.equal(htmlToMarkdown('<p>a&amp;b &lt;c&gt; &#65;&#x42;</p>'), 'a&b <c> AB')
  assert.equal(htmlToMarkdown('<p>多   空\t白\n\n折叠</p>'), '多 空 白 折叠')
})

test('容错：未闭合标签收口、孤立闭合忽略、注释与 style/script 丢弃、未识别标签透明', () => {
  const html =
    '<div><p>未闭合段落<span>透明</p></div></span>' +
    '<!-- 注释 --><style>p{color:red}</style><script>var x=1</script>' +
    '<article><footer>尾部</footer></article>'
  assert.equal(htmlToMarkdown(html), '未闭合段落透明\n\n尾部')
})

test('纯文本/空内容：非 html 输入原样返回（实体仍解码），空段落输出空串', () => {
  assert.equal(htmlToMarkdown('just plain &amp; text'), 'just plain & text')
  assert.equal(htmlToMarkdown('<p></p>'), '')
  assert.equal(htmlToMarkdown(''), '')
})
