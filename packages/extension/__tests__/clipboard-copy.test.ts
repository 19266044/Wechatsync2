// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'

// setup.ts 把 @wechatsync/core 全量 mock 掉了（只留 adapterRegistry），
// 这里用 importOriginal 补回真实实现，否则 downloadImageBlob 是 undefined
vi.mock('@wechatsync/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wechatsync/core')>()
  return { ...actual }
})

import { buildCopyPayload, htmlToPlainText } from '../src/lib/clipboard-copy'

/** 造一个假的 fetch，记录每次请求的 init */
function makeFetcher(map: Record<string, Uint8Array>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const bytes = map[url]
    if (!bytes) {
      return { ok: false, status: 404, blob: async () => new Blob([]) } as unknown as Response
    }
    return {
      ok: true,
      status: 200,
      blob: async () => new Blob([bytes], { type: 'image/png' }),
    } as unknown as Response
  }
  return { fetcher, calls }
}

/** 造一段「不是占位图」的字节（> 8192，避开微信图床占位图判定） */
function bigBytes(size = 9000): Uint8Array {
  return new Uint8Array(size).fill(7)
}

describe('htmlToPlainText', () => {
  it('块级元素之间换行，图片占位成 [图片]', () => {
    const text = htmlToPlainText('<p>第一段</p><p>第二段<img src="x.png"></p>')
    expect(text).toContain('第一段')
    expect(text).toContain('第二段')
    expect(text).toContain('[图片]')
    // 两段之间要有空行
    expect(text).toMatch(/第一段\s*\n+\s*第二段/)
  })

  it('折叠多余空白和连续空行', () => {
    const text = htmlToPlainText('<div>a</div><div></div><div></div><div>b</div>')
    expect(text).not.toMatch(/\n{3,}/)
  })

  it('去掉 script/style 之外的行内多余空格', () => {
    expect(htmlToPlainText('<p>a    b</p>')).toBe('a b')
  })
})

describe('buildCopyPayload', () => {
  it('把 http 图片内嵌成 data URL', async () => {
    const url = 'https://example.com/a.png'
    const { fetcher } = makeFetcher({ [url]: bigBytes() })

    const result = await buildCopyPayload(`<p>正文</p><img src="${url}">`, fetcher)

    expect(result.imageTotal).toBe(1)
    expect(result.imageInlined).toBe(1)
    expect(result.imageFailed).toHaveLength(0)
    expect(result.html).toContain('src="data:image/png;base64,')
    expect(result.html).not.toContain('example.com/a.png')
  })

  it('下载图片时必须带 no-referrer（否则微信图床返回占位图）', async () => {
    const url = 'https://mmecoa.qpic.cn/x/640?wx_fmt=jpeg'
    const { fetcher, calls } = makeFetcher({ [url]: bigBytes(20000) })

    await buildCopyPayload(`<img src="${url}">`, fetcher)

    expect(calls).toHaveLength(1)
    expect(calls[0].init?.referrerPolicy).toBe('no-referrer')
    expect(calls[0].init?.credentials).toBe('omit')
  })

  it('下载失败的图片会被移除，不留原始链接（否则粘贴出来就是水印图）', async () => {
    const ok = 'https://example.com/ok.png'
    const bad = 'https://example.com/bad.png'
    const { fetcher } = makeFetcher({ [ok]: bigBytes() })

    const result = await buildCopyPayload(
      `<p>正文</p><img src="${ok}"><img src="${bad}">`,
      fetcher
    )

    expect(result.imageTotal).toBe(2)
    expect(result.imageInlined).toBe(1)
    expect(result.imageFailed).toEqual([bad])
    expect(result.html).not.toContain(bad)
    expect(result.html).toContain('data:image/png;base64,')
  })

  it('已经是 data URL 的图片原样保留，不重复下载', async () => {
    const inline = 'data:image/png;base64,AAAA'
    const { fetcher, calls } = makeFetcher({})

    const result = await buildCopyPayload(`<img src="${inline}">`, fetcher)

    expect(calls).toHaveLength(0)
    expect(result.imageTotal).toBe(0)
    expect(result.html).toContain(inline)
  })

  it('同一张图重复出现只下载一次', async () => {
    const url = 'https://example.com/dup.png'
    const { fetcher, calls } = makeFetcher({ [url]: bigBytes() })

    const result = await buildCopyPayload(
      `<img src="${url}"><p>x</p><img src="${url}">`,
      fetcher
    )

    expect(calls).toHaveLength(1)
    expect(result.imageTotal).toBe(2)
    expect(result.imageInlined).toBe(2)
  })

  it('清掉 srcset/sizes 等会干扰粘贴的属性', async () => {
    const url = 'https://example.com/a.png'
    const { fetcher } = makeFetcher({ [url]: bigBytes() })

    const result = await buildCopyPayload(
      `<img src="${url}" srcset="a.png 2x" sizes="100vw" loading="lazy" data-src="${url}">`,
      fetcher
    )

    expect(result.html).not.toContain('srcset')
    expect(result.html).not.toContain('loading=')
    expect(result.html).not.toContain('data-src')
  })

  it('进度回调能覆盖到最后一张', async () => {
    const a = 'https://example.com/a.png'
    const b = 'https://example.com/b.png'
    const { fetcher } = makeFetcher({ [a]: bigBytes(), [b]: bigBytes() })
    const seen: string[] = []

    await buildCopyPayload(
      `<img src="${a}"><img src="${b}">`,
      fetcher,
      (done, total) => seen.push(`${done}/${total}`)
    )

    expect(seen).toEqual(['1/2', '2/2'])
  })
})
