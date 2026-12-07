import { describe, it, expect, vi } from 'vitest'
import {
  normalizeImageUrl,
  isWeixinImageHost,
  isLikelyHotlinkPlaceholder,
  buildImageFetchAttempts,
  downloadImageBlob,
  WEIXIN_PLACEHOLDER_MAX_BYTES,
} from '../image-fetch'

/**
 * 这组测试锁的是「微信图片变成『未经允许不可引用』水印图」这个 bug 的根因：
 *
 * 扩展 Service Worker 请求微信图床时会自动带 `Referer: chrome-extension://<id>/`，
 * 微信看到这个 Referer 返回 HTTP 200 + 一张约 2.8 KB 的占位图。
 * 占位图不是空文件，所以「体积小于 512 字节」这类判断拦不住。
 */
describe('image-fetch', () => {
  describe('normalizeImageUrl', () => {
    it('解码 HTML 里的 &amp;', () => {
      expect(normalizeImageUrl('https://a.com/x.jpg?wx_fmt=gif&amp;from=appmsg'))
        .toBe('https://a.com/x.jpg?wx_fmt=gif&from=appmsg')
    })

    it('去掉首尾空白', () => {
      expect(normalizeImageUrl('  https://a.com/x.jpg  ')).toBe('https://a.com/x.jpg')
    })
  })

  describe('isWeixinImageHost', () => {
    it('识别 mmbiz / mmecoa 等 qpic 子域', () => {
      expect(isWeixinImageHost('https://mmbiz.qpic.cn/a.png')).toBe(true)
      expect(isWeixinImageHost('https://mmecoa.qpic.cn/a.png')).toBe(true)
      expect(isWeixinImageHost('https://sz_mmecoa.qpic.cn/a.png')).toBe(true)
    })

    it('不误伤其它站点', () => {
      expect(isWeixinImageHost('https://wx3.sinaimg.cn/a.jpg')).toBe(false)
      expect(isWeixinImageHost('https://p3-sign.toutiaoimg.com/a.jpg')).toBe(false)
      // 只是域名里带 qpic 字样的钓鱼域名
      expect(isWeixinImageHost('https://qpic.cn.evil.com/a.png')).toBe(false)
    })
  })

  describe('isLikelyHotlinkPlaceholder', () => {
    it('微信图床上 2.8KB 的返回判定为占位图', () => {
      // 实测值：mmecoa 2839B / mmbiz 2090B
      expect(isLikelyHotlinkPlaceholder(2839, 'https://mmecoa.qpic.cn/a.jpg')).toBe(true)
      expect(isLikelyHotlinkPlaceholder(2090, 'https://mmbiz.qpic.cn/a.gif')).toBe(true)
    })

    it('真图不会被误判', () => {
      // 实测最小的一张真图 45KB
      expect(isLikelyHotlinkPlaceholder(45754, 'https://mmecoa.qpic.cn/a.jpg')).toBe(false)
    })

    it('非微信图床的小图不会被误判（图标、二维码是正常内容）', () => {
      expect(isLikelyHotlinkPlaceholder(2839, 'https://wx3.sinaimg.cn/a.jpg')).toBe(false)
      expect(isLikelyHotlinkPlaceholder(500, 'https://example.com/icon.png')).toBe(false)
    })

    it('阈值覆盖实测占位图大小', () => {
      expect(WEIXIN_PLACEHOLDER_MAX_BYTES).toBeGreaterThan(2839)
      expect(WEIXIN_PLACEHOLDER_MAX_BYTES).toBeLessThan(45754)
    })

    it('反向验证：旧的「小于 512 字节」判断拦不住占位图', () => {
      const OLD_THRESHOLD = 512
      // 旧逻辑会把 2839 字节当成真图（2839 > 512 → 放行）
      expect(2839).toBeGreaterThan(OLD_THRESHOLD)
      // 新逻辑能拦下
      expect(isLikelyHotlinkPlaceholder(2839, 'https://mmecoa.qpic.cn/a.jpg')).toBe(true)
      // 而真图（最小 45KB）依然放行
      expect(isLikelyHotlinkPlaceholder(45754, 'https://mmecoa.qpic.cn/a.jpg')).toBe(false)
    })
  })

  describe('buildImageFetchAttempts', () => {
    it('首次尝试必须显式 no-referrer', () => {
      const [first] = buildImageFetchAttempts('https://mmecoa.qpic.cn/a.jpg')
      expect(first.init.referrerPolicy).toBe('no-referrer')
      expect(first.url).toBe('https://mmecoa.qpic.cn/a.jpg')
    })

    it('webp 追加一次 jpeg 变体', () => {
      const attempts = buildImageFetchAttempts(
        'https://mmecoa.qpic.cn/a.jpg?wx_fmt=webp&amp;from=appmsg'
      )
      expect(attempts[0].url).toContain('wx_fmt=webp')
      expect(attempts[0].url).toContain('&from=appmsg')
      expect(attempts[1].url).toContain('wx_fmt=jpeg')
    })

    it('微信图床不追加「默认 Referer」的尝试（只会拿到占位图，浪费请求）', () => {
      const attempts = buildImageFetchAttempts('https://mmbiz.qpic.cn/a.png')
      expect(attempts).toHaveLength(1)
    })

    it('非微信站点保留一次默认策略兜底', () => {
      const attempts = buildImageFetchAttempts('https://example.com/a.png')
      expect(attempts).toHaveLength(2)
      expect(attempts[1].init.referrerPolicy).toBeUndefined()
    })
  })

  describe('downloadImageBlob', () => {
    const makeResponse = (size: number, ok = true) => ({
      ok,
      status: ok ? 200 : 403,
      blob: async () => ({ size }),
    }) as unknown as Response

    it('拿到占位图时继续尝试下一个候选，全失败返回 null', async () => {
      const fetcher = vi.fn(async () => makeResponse(2839))
      const result = await downloadImageBlob(fetcher, 'https://mmecoa.qpic.cn/a.jpg')

      expect(result).toBeNull()
      // webp 图会多试一次 jpeg 变体；这里不是 webp，只有一次 no-referrer 尝试
      expect(fetcher).toHaveBeenCalledTimes(1)
    })

    it('拿到真图直接返回，并带上实际请求的 URL', async () => {
      const fetcher = vi.fn(async () => makeResponse(397954))
      const result = await downloadImageBlob(fetcher, 'https://mmecoa.qpic.cn/a.jpg')

      expect(result?.blob.size).toBe(397954)
      expect(result?.url).toBe('https://mmecoa.qpic.cn/a.jpg')
    })

    it('HTTP 失败会换下一个候选（webp→jpeg）', async () => {
      const fetcher = vi.fn(async (url: string) =>
        url.includes('wx_fmt=webp') ? makeResponse(0, false) : makeResponse(120000)
      )
      const result = await downloadImageBlob(
        fetcher,
        'https://mmecoa.qpic.cn/a.jpg?wx_fmt=webp&from=appmsg'
      )

      expect(result?.url).toContain('wx_fmt=jpeg')
      expect(fetcher).toHaveBeenCalledTimes(2)
    })

    it('空文件不算成功', async () => {
      const fetcher = vi.fn(async () => makeResponse(0))
      expect(await downloadImageBlob(fetcher, 'https://example.com/a.png')).toBeNull()
    })

    it('请求抛异常不影响后续尝试', async () => {
      let call = 0
      const fetcher = vi.fn(async () => {
        call++
        if (call === 1) throw new Error('network')
        return makeResponse(90000)
      })
      const result = await downloadImageBlob(
        fetcher,
        'https://mmecoa.qpic.cn/a.jpg?wx_fmt=webp'
      )
      expect(result?.blob.size).toBe(90000)
    })
  })
})
