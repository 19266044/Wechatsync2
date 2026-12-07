// @vitest-environment jsdom
/**
 * 微信排版里的「非 <img> 图片」提取
 *
 * 背景：一篇公众号文章的正文里，
 *   - 16 个 <img data-src>（普通插图）
 *   - 10 处 background-image（海报、装饰条、引用卡片底纹）
 *   - 18 个 <svg>（其中 4 个是 <foreignObject> 包着的海报标题文字，10 个是 1×1 占位）
 *
 * 只处理 <img> 的话，海报背景和海报标题会整块消失 —— 头条会直接过滤 <svg>，
 * 微博会把 CSS 背景当成空 div。这组测试锁住这两类内容的提取。
 */
import { describe, it, expect, vi } from 'vitest'

// setup.ts 里把 @wechatsync/core 全量 mock 掉了（只留 adapterRegistry），
// 这里用 importOriginal 补回真实实现，否则 htmlToMarkdownNative 是 undefined
vi.mock('@wechatsync/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wechatsync/core')>()
  return { ...actual }
})

import { preprocessForPlatform } from '../src/lib/content-processor'
import { DEFAULT_PREPROCESS_CONFIG, normalizeImageUrl } from '@wechatsync/core'

const WEIBO_CONFIG = {
  ...DEFAULT_PREPROCESS_CONFIG,
  outputFormat: 'html' as const,
  extractBackgroundImages: true,
  flattenSvgText: true,
}

/** 还原公众号文章开头那段「海报 + 标题」结构 */
const BANNER_HTML = `
<section style="display: flex; flex-flow: row;">
  <section style="display: inline-block; width: 100%; background-image: url(&quot;https://mmbiz.qpic.cn/poster.png?from=appmsg&quot;); background-size: 100% 100% !important; background-position: 0% 0% !important; background-repeat: no-repeat;">
    <section style="display: grid; grid-template-rows: 100%;">
      <section style="display: flex;">
        <svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewbox="0 0 382 287">
          <svg width="90%" height="53%">
            <foreignobject width="100%" height="100%">
              <section style="height: 100%;"><section style="font-size: 96px;color: rgb(255, 243, 216);text-align: center;"><p><strong><span leaf="">喜报</span></strong></p></section></section>
            </foreignobject>
          </svg>
        </svg>
      </section>
      <svg viewbox="0 0 1 1" style="float:left;line-height:0;width:0;vertical-align:top;"></svg>
    </section>
  </section>
</section>
<p>正文段落</p>
<img data-src="https://mmecoa.qpic.cn/body.jpg?wx_fmt=jpeg&amp;from=appmsg" class="rich_pages wxw-img" />
`

describe('微信排版图片提取', () => {
  describe('extractBackgroundImages', () => {
    it('把 background-image 变成真实的 <img>，并清掉这条声明', () => {
      const { html } = preprocessForPlatform(
        `<section style="background-image: url('https://mmbiz.qpic.cn/a.png'); padding: 8px;"><p>卡片</p></section>`,
        WEIBO_CONFIG
      )

      expect(html).toContain('src="https://mmbiz.qpic.cn/a.png"')
      expect(html).not.toContain('background-image')
      // 其它样式保留
      expect(html).toContain('padding')
      // 文字内容不丢
      expect(html).toContain('卡片')
    })

    it('元素内已有 <img> 时不重复插入', () => {
      const { html } = preprocessForPlatform(
        `<section style="background-image: url('https://mmbiz.qpic.cn/bg.png')"><img src="https://mmecoa.qpic.cn/real.jpg" /></section>`,
        WEIBO_CONFIG
      )

      // 只有原来那张图，没有再插一张背景图
      expect(html.match(/<img/g)?.length).toBe(1)
      expect(html).toContain('mmecoa.qpic.cn/real.jpg')
    })

    it('data: 和相对路径不处理', () => {
      const { html } = preprocessForPlatform(
        `<section style="background-image: url(data:image/png;base64,AAAA)"><p>x</p></section>
         <section style="background-image: url(/static/a.png)"><p>y</p></section>`,
        WEIBO_CONFIG
      )

      expect(html.match(/<img/g)).toBeNull()
    })

    it('配置关闭时保持原样', () => {
      const { html } = preprocessForPlatform(
        `<section style="background-image: url('https://mmbiz.qpic.cn/a.png')"><p>卡片</p></section>`,
        { ...DEFAULT_PREPROCESS_CONFIG, outputFormat: 'html' as const }
      )

      expect(html).toContain('background-image')
      expect(html.match(/<img/g)).toBeNull()
    })

    it('线上懒加载背景图：style 里是 1×1 透明 gif，真地址在 data-lazy-bgimg', () => {
      // 这是从 mp.weixin.qq.com 实时 DOM 里抓下来的真实结构（9/10 的背景图都是这样）
      const { html } = preprocessForPlatform(
        `<section style="background-repeat: no-repeat; background-image: url(&quot;data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7&quot;); background-size: 100% 100% !important;" data-lazy-bgimg="https://mmecoa.qpic.cn/mmecoa_png/real-bg/640?from=appmsg"><p>卡片</p></section>`,
        WEIBO_CONFIG
      )

      expect(html).toContain('src="https://mmecoa.qpic.cn/mmecoa_png/real-bg/640?from=appmsg"')
      expect(html).not.toContain('R0lGODlhAQABAIAAAAAAAP')
      expect(html).not.toContain('background-image')
      expect(html).toContain('卡片')
    })

    it('只有 data-lazy-bgimg 没有 background-image 也能提取', () => {
      const { html } = preprocessForPlatform(
        `<section data-lazy-bgimg="https://mmbiz.qpic.cn/x.png"><p>y</p></section>`,
        WEIBO_CONFIG
      )

      expect(html).toContain('src="https://mmbiz.qpic.cn/x.png"')
    })
  })

  describe('flattenSvgText', () => {
    it('foreignObject 里的文字被拍平成普通段落，svg 消失', () => {
      const { html } = preprocessForPlatform(BANNER_HTML, WEIBO_CONFIG)

      expect(html).toContain('喜报')
      expect(html).not.toContain('<svg')
      expect(html).not.toContain('foreignObject')
    })

    it('1×1 占位 svg 被删掉', () => {
      const { html } = preprocessForPlatform(
        `<p>a</p><svg viewbox="0 0 1 1" style="width:0"></svg><p>b</p>`,
        WEIBO_CONFIG
      )

      expect(html).not.toContain('<svg')
      expect(html).toContain('a')
      expect(html).toContain('b')
    })

    it('海报背景被抽走后，浅色标题文字去掉 color 以免白底看不见', () => {
      const { html } = preprocessForPlatform(BANNER_HTML, WEIBO_CONFIG)

      expect(html).toContain('喜报')
      expect(html).not.toContain('rgb(255, 243, 216)')
      // 字号保留（版式信息）
      expect(html).toContain('font-size: 96px')
    })

    it('背景没被抽走时保留原文字颜色', () => {
      const { html } = preprocessForPlatform(
        `<section style="background-color: #8b0000">
           <svg viewbox="0 0 10 10"><foreignobject><p style="color: rgb(255, 243, 216)">喜报</p></foreignobject></svg>
         </section>`,
        { ...DEFAULT_PREPROCESS_CONFIG, outputFormat: 'html' as const, flattenSvgText: true }
      )

      expect(html).toContain('rgb(255, 243, 216)')
    })

    it('普通内联 svg 图标不受影响', () => {
      const { html } = preprocessForPlatform(
        `<p><svg viewbox="0 0 24 24" width="24" height="24"><path d="M0 0h24v24H0z"/></svg>图标</p>`,
        WEIBO_CONFIG
      )

      expect(html).toContain('<svg')
      expect(html).toContain('图标')
    })
  })

  describe('完整流程（模拟公众号海报 + 插图）', () => {    it('海报背景、海报标题、正文插图三者都不丢', () => {
      const { html } = preprocessForPlatform(BANNER_HTML, WEIBO_CONFIG)

      // 1. 海报背景图变成 <img>
      expect(html).toContain('mmbiz.qpic.cn/poster.png')
      // 2. 海报标题文字保留
      expect(html).toContain('喜报')
      // 3. 正文插图（data-src 懒加载）转成 src
      expect(html).toMatch(/<img[^>]+src="https:\/\/mmecoa\.qpic\.cn\/body\.jpg/)
      // 4. 没有遗留 svg / 空壳
      expect(html).not.toContain('<svg')
    })

    it('正文插图数量与原始 data-src 数量一致', () => {
      const raw = Array.from({ length: 5 }, (_, i) =>
        `<p><img data-src="https://mmecoa.qpic.cn/${i}.jpg?wx_fmt=jpeg&amp;from=appmsg" /></p>`
      ).join('')

      const { html } = preprocessForPlatform(raw, WEIBO_CONFIG)
      // 注意用 \b 而不是 <img[^>]+：懒加载转正后 src 是第一个属性，<img 后面直接就是空格
      const srcs = [...html.matchAll(/<img\b[^>]*?\ssrc="([^"]+)"/g)].map(m => m[1])

      expect(srcs).toHaveLength(5)
      // 序列化后的 HTML 里 & 会被转义成 &amp;（这是正确的），
      // 真正发请求前必须还原，否则微信图床会 404
      expect(srcs[0]).toContain('&amp;from=appmsg')
      expect(normalizeImageUrl(srcs[0])).toContain('&from=appmsg')
      expect(normalizeImageUrl(srcs[0])).not.toContain('&amp;')
    })
  })
})
