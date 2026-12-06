import test from 'node:test'
import assert from 'node:assert/strict'
import { extractRtfImageUrls } from './getTbTask'

test('extractRtfImageUrls 优先按 HTML 顺序提取 img，并用 attachments 兜底且按路径去重', () => {
  const html = [
    '<p><img src="https://oss.test/rich-text-attachment/a.png?Expires=1&amp;Sig=new1" /></p>',
    '<p><img src="https://oss.test/rich-text-attachment/b.png?Expires=1&amp;Sig=new2" /></p>',
  ].join('')
  const rtfValueToken = JSON.stringify({
    attachments: {
      '/rich-text-attachment/a.png':
        'https://oss.test/rich-text-attachment/a.png?Expires=2&Sig=dup',
      '/rich-text-attachment/c.png':
        'https://oss.test/rich-text-attachment/c.png?Expires=2&Sig=only-in-token',
    },
  })

  const urls = extractRtfImageUrls({
    taskId: 't1',
    rtfField: 'note',
    html,
    rtfValueToken,
  })

  assert.deepEqual(urls, [
    'https://oss.test/rich-text-attachment/a.png?Expires=1&Sig=new1',
    'https://oss.test/rich-text-attachment/b.png?Expires=1&Sig=new2',
    'https://oss.test/rich-text-attachment/c.png?Expires=2&Sig=only-in-token',
  ])
})
