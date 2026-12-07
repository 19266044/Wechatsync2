/**
 * 头条号适配器
 *
 * 头条的发布接口受字节风控 SDK（a_bogus / msToken）保护，纯 HTTP 请求会被拒，
 * 必须在 mp.toutiao.com 的页面上下文（MAIN world）里发起，让页面 SDK 自动签名。
 * 因此这里通过 chrome.scripting.executeScript({ world: 'MAIN' }) 借页面能力。
 *
 * 接口蓝图来自上游已下线的实现 + 实测：
 *   POST https://mp.toutiao.com/mp/agw/article/publish?source=mp&type=article&aid=1231
 *   save=0 存草稿 / save=1 直接发布
 *   POST https://mp.toutiao.com/spice/image?upload_source=20020002&aid=1231&device_platform=web
 */
import {
  CodeAdapter,
  markdownToHtml,
  createLogger,
  downloadImageBlob,
  type ImageUploadResult,
  type Article,
  type AuthResult,
  type SyncResult,
  type PlatformMeta,
  type PublishOptions,
} from '@wechatsync/core'

const logger = createLogger('Toutiao')

const PUBLISH_URL = 'https://mp.toutiao.com/mp/agw/article/publish?source=mp&type=article&aid=1231&mp_publish_ab_val=0'
const IMAGE_URL = 'https://mp.toutiao.com/spice/image?upload_source=20020002&aid=1231&device_platform=web'
const EDITOR_URL = 'https://mp.toutiao.com/profile_v4/graphic/publish'
const TITLE_MIN = 2
const TITLE_MAX = 30

interface PublishResponse {
  code?: number
  err_no?: number
  message?: string
  data?: { pgc_id?: string | number }
}

export class ToutiaoAdapter extends CodeAdapter {
  readonly meta: PlatformMeta = {
    id: 'toutiao',
    name: '头条号',
    icon: 'https://sf1-ttcdn-tos.pstatp.com/obj/ttfe/pgcfe/sz/mp_logo.png',
    homepage: EDITOR_URL,
    capabilities: ['article', 'draft', 'image_upload'],
  }

  /** 头条使用 HTML 格式 */
  readonly preprocessConfig = {
    outputFormat: 'html' as const,
    // cleanForToutiao 会整段删掉 <svg>，海报上的标题文字要先拍平出来
    flattenSvgText: true,
    // 微信用 background-image 承载的海报/装饰图，不抽成 <img> 会连同 style 一起被清掉
    extractBackgroundImages: true,
  }

  /** 本次发布中上传失败的图片数量（失败图会被移除，避免正文留微信水印图） */
  private failedImageCount = 0

  async checkAuth(): Promise<AuthResult> {
    try {
      const res = await this.get<{
        data?: { user?: { id: number; screen_name: string; https_avatar_url: string } }
      }>('https://mp.toutiao.com/mp/agw/media/get_media_info')

      if (res?.data?.user?.id) {
        return {
          isAuthenticated: true,
          userId: String(res.data.user.id),
          username: res.data.user.screen_name,
          avatar: res.data.user.https_avatar_url,
        }
      }
      return { isAuthenticated: false }
    } catch (error) {
      logger.debug('checkAuth failed:', error)
      return { isAuthenticated: false, error: (error as Error).message }
    }
  }

  async publish(article: Article, options?: PublishOptions): Promise<SyncResult> {
    try {
      this.failedImageCount = 0
      const title = (article.title || '').trim()
      const titleLen = Array.from(title).length
      if (titleLen < TITLE_MIN || titleLen > TITLE_MAX) {
        throw new Error(`头条号标题需 ${TITLE_MIN}-${TITLE_MAX} 字，当前 ${titleLen} 字`)
      }

      logger.info('Starting publish...')

      // 1. 取 HTML 内容并做头条能接受的结构清理
      const rawHtml = article.html || markdownToHtml(article.markdown || '')
      let content = this.cleanForToutiao(rawHtml)

      // 2. 图片必须先传头条图床，正文不能留外链图片
      content = await this.processImages(
        content,
        src => this.uploadImageByUrl(src),
        {
          skipPatterns: ['pstatp.com', 'toutiao.com', 'byteimg.com'],
          onProgress: options?.onImageProgress,
          // 传不上去的外链图留在正文里，头条会渲染成微信的「未经允许不可引用」水印图
          removeOnFailure: true,
          onFailure: () => { this.failedImageCount++ },
        }
      )

      // 3. 包成头条的 pgc-img 结构
      content = content.replace(
        /<img\s+([^>]+?)\/?>/gi,
        '<div class="pgc-img"><img $1><p class="pgc-img-caption"></p></div>'
      )

      const draftOnly = options?.draftOnly ?? true
      const body = this.buildFormBody(article.title, content, draftOnly)

      // 4. 在页面 MAIN world 发起请求（让风控 SDK 签名）
      const res = await this.publishInPage(body)

      logger.debug('publish response:', res)

      const ok = (res.code === 0 || res.err_no === 0) && !!res.data?.pgc_id
      if (!ok) {
        throw new Error(res.message || '发布失败')
      }

      const id = String(res.data!.pgc_id)
      const postUrl = draftOnly
        ? `${EDITOR_URL}?pgc_id=${id}`
        : `https://www.toutiao.com/article/${id}/`

      return this.createResult(true, {
        postId: id,
        postUrl,
        draftOnly,
        message: draftOnly
          ? (this.failedImageCount > 0 ? `${this.failedImageCount} 张图片上传失败，已从正文移除` : undefined)
          : (this.failedImageCount > 0
              ? `已提交发布（${this.failedImageCount} 张图片上传失败，已移除），头条审核通过后可见`
              : '已提交发布，头条审核通过后可见'),
      })
    } catch (error) {
      logger.error('publish failed:', error)
      return this.createResult(false, { error: (error as Error).message })
    }
  }

  /**
   * 头条只保留 P / DIV / IMG / H3 / STRONG / UL / LI / BLOCKQUOTE / PRE，
   * 样式全丢、外链被吃。这里提前清掉会被丢弃或导致报错的节点。
   */
  private cleanForToutiao(html: string): string {
    return html
      // 脚本/样式/iframe/视频等直接删除
      .replace(/<(script|style|iframe|noscript|svg|video|audio)[\s\S]*?<\/\1>/gi, '')
      // 链接只留文字（头条不允许正文外链）
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1')
      // 去掉内联样式与无用属性
      .replace(/\sstyle="[^"]*"/gi, '')
      .replace(/\sdata-[\w-]+="[^"]*"/gi, '')
      .replace(/\sclass="[^"]*"/gi, '')
      // 空 figure
      .replace(/<figure[^>]*>\s*<\/figure>/gi, '')
      // 多余空行
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  private buildFormBody(title: string, content: string, draftOnly: boolean): string {
    const extra = JSON.stringify({
      content_source: 100000000402,
      content_word_cnt: content.length,
      is_multi_title: 0,
      sub_titles: [],
      gd_ext: {
        entrance: '',
        from_page: 'publisher_mp',
        enter_from: 'PC',
        device_platform: 'mp',
        is_message: 0,
      },
    })

    const formData = new URLSearchParams()
    formData.append('pgc_id', '0')
    formData.append('source', '29')
    formData.append('extra', extra)
    formData.append('content', content)
    formData.append('title', title)
    formData.append('search_creation_info', JSON.stringify({ searchTopOne: 0, abstract: '', clue_id: '' }))
    formData.append('title_id', `${Date.now()}_${Math.random().toString().slice(2, 18)}`)
    formData.append('mp_editor_stat', '{}')
    formData.append('is_refute_rumor', '0')
    formData.append('save', draftOnly ? '0' : '1')
    formData.append('timer_status', '0')
    formData.append('timer_time', '')
    formData.append('educluecard', '')
    formData.append('draft_form_data', JSON.stringify({ coverType: 3 }))
    formData.append('pgc_feed_covers', '[]')
    formData.append('article_ad_type', '3')
    formData.append('is_fans_article', '0')
    formData.append('govern_forward', '0')
    formData.append('praise', '0')
    formData.append('disable_praise', '0')
    formData.append('tree_plan_article', '0')
    formData.append('activity_tag', '0')
    formData.append('trends_writing_tag', '0')
    formData.append('claim_exclusive', '0')
    return formData.toString()
  }

  /** 确保有一个 mp.toutiao.com 的 tab 可用于执行页面上下文请求 */
  private async ensureToutiaoTab(): Promise<number> {
    const tabs = await chrome.tabs.query({ url: 'https://mp.toutiao.com/*' })
    const existing = tabs.find(t => typeof t.id === 'number')
    if (existing?.id) return existing.id

    logger.info('No mp.toutiao.com tab found, creating one...')
    const tab = await chrome.tabs.create({ url: EDITOR_URL, active: false })
    const tabId = tab.id!

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener)
        reject(new Error('头条页面加载超时'))
      }, 30000)

      const listener = (updatedTabId: number, info: chrome.tabs.TabChangeInfo) => {
        if (updatedTabId === tabId && info.status === 'complete') {
          clearTimeout(timeout)
          chrome.tabs.onUpdated.removeListener(listener)
          // 给页面 SDK 一点初始化时间
          setTimeout(resolve, 1200)
        }
      }
      chrome.tabs.onUpdated.addListener(listener)
    })

    return tabId
  }

  /** 在页面 MAIN world 发起发布请求 */
  private async publishInPage(body: string): Promise<PublishResponse> {
    const tabId = await this.ensureToutiaoTab()
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: async (url: string, payload: string) => {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: payload,
            credentials: 'include',
          })
          const data = await response.json()
          return { success: true, data }
        } catch (e) {
          return { success: false, error: (e as Error).message }
        }
      },
      args: [PUBLISH_URL, body],
    })

    const result = results[0]?.result as
      | { success: boolean; data?: PublishResponse; error?: string }
      | undefined

    if (!result?.success) {
      throw new Error(result?.error || '发布请求失败')
    }
    return result.data || {}
  }

  /** 获取 x-secsdk-csrf-token（图片上传保险起见带上） */
  private async getCsrfToken(): Promise<string> {
    try {
      const response = await this.runtime.fetch('https://mp.toutiao.com/ttwid/check/', {
        method: 'HEAD',
        credentials: 'include',
        headers: {
          'x-secsdk-csrf-request': '1',
          'x-secsdk-csrf-version': '1.2.22',
        },
      })
      return response.headers.get('x-ware-csrf-token') || ''
    } catch {
      return ''
    }
  }

  protected async uploadImageByUrl(src: string): Promise<ImageUploadResult> {
    // 微信图床必须「不带 Referer」请求，否则返回的是那张
    // 「此图片来自微信公众平台 未经允许不可引用」占位图（HTTP 200、约 2.8KB），
    // 传上去正文里就是水印图。详见 @wechatsync/core 的 lib/image-fetch.ts
    const downloaded = await downloadImageBlob(
      (url, init) => this.runtime.fetch(url, init),
      src,
      msg => logger.debug(`[download] ${msg}`)
    )

    if (!downloaded) {
      throw new Error('图片下载失败: ' + src)
    }

    const imageBlob = downloaded.blob

    const csrfToken = await this.getCsrfToken()
    const formData = new FormData()
    formData.append('image', imageBlob, 'image.jpg')

    const uploadResponse = await this.runtime.fetch(IMAGE_URL, {
      method: 'POST',
      credentials: 'include',
      headers: csrfToken ? { 'x-secsdk-csrf-token': csrfToken } : undefined,
      body: formData,
    })

    const res = (await uploadResponse.json()) as {
      code?: number
      message?: string
      data?: {
        image_uri?: string
        image_url?: string
        image_width?: number
        image_height?: number
        image_mime_type?: string
      }
    }

    logger.debug('image upload response:', res)

    if (res.code !== 0 || !res.data?.image_url || !res.data?.image_uri) {
      throw new Error(res.message || '图片上传失败')
    }

    return {
      url: res.data.image_url,
      attrs: {
        'ic-uri': '',
        'image_type': res.data.image_mime_type || 'image/jpeg',
        'mime_type': '',
        'web_uri': res.data.image_uri,
        'img_width': String(res.data.image_width || 0),
        'img_height': String(res.data.image_height || 0),
      },
    }
  }
}
