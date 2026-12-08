/**
 * 复制正文到剪贴板（图片内嵌）
 *
 * ## 为什么要把图片内嵌成 data URL
 *
 * 直接把 `<img src="https://mmecoa.qpic.cn/...">` 写进剪贴板，粘到富文本编辑器里
 * 时，浏览器会用**编辑器的域名**当 Referer 去加载这张图 —— 微信图床看到非微信
 * Referer 就返回那张「此图片来自微信公众平台 未经允许不可引用」的占位图。
 * 所以必须把图片变成自包含的 data URL，粘贴方不需要再发网络请求。
 *
 * ## 体积控制
 *
 * base64 会让体积膨胀约 1/3。一篇图多的文章（18 张、约 2.5 MB）内嵌后约 3.4 MB，
 * 剪贴板能接受，但粘进编辑器会明显卡顿。所以：
 * - 单张 > 300 KB 的 JPEG/PNG/WebP 会重编码成最长边 1400px、质量 0.85 的 JPEG
 * - GIF 保持原样（动图重编码会变成静态首帧，损失更大）
 * - 内嵌总量超过 12 MB 就停止内嵌，剩余图片按「失败」处理
 *
 * 失败的图片会**从正文里移除**，而不是留着原始链接 —— 留着链接等于把水印图
 * 又粘回去了。
 */

import { downloadImageBlob } from '@wechatsync/core'
import { createLogger } from './logger'

const logger = createLogger('ClipboardCopy')

/** 超过这个体积才考虑重编码 */
const SHRINK_THRESHOLD = 300 * 1024
/** 重编码后的最长边 */
const SHRINK_MAX_EDGE = 1400
/** 重编码质量 */
const SHRINK_QUALITY = 0.85
/** 内嵌图片总字节上限（base64 字符串长度） */
const MAX_INLINE_BYTES = 12 * 1024 * 1024

// ============ 粘贴前的 HTML 清理 ============

/**
 * 微信编辑器自己的 class。
 *
 * 这些 class 在公众号页面上由微信的 CSS 定义（占位灰底、点击高亮之类），
 * 到了别的编辑器里要么指不到任何规则，要么和对方同名 class 打架 —— 都不该带出去。
 */
const WECHAT_CLASS_TOKENS = new Set([
  'rich_pages',
  'wxw-img',
  'js_img_placeholder',
  'wx_img_placeholder',
  'wx_imgbc_placeholder',
  'mp_article_text_link',
  'wx_tap_link',
  'js_wx_tap_highlight',
  'js_poi_entry',
  'wx_poi_link',
  '__bg_gif',
])

/** 微信内部标记属性，没有任何语义，纯噪音 */
const DROP_ATTRS = ['nodeleaf', 'leaf', 'type', '_width', 'pointer-events']

/** 只对交互有意义、换到编辑器里毫无用处的样式 */
const DROP_STYLE_PROPS = new Set([
  '-webkit-tap-highlight-color',
  'pointer-events',
  'cursor',
  'user-select',
  '-webkit-user-select',
  'touch-action',
  'outline',
])

/**
 * 超过这个像素宽度的图片按「通栏图」处理。
 *
 * 微信会按自己的容器宽度（约 677px）给每张图写死 `width: 540px !important`，
 * 换到别的编辑器不是溢出就是缩成一小块。通栏图改成 width:100% 才跟着容器走。
 * 小于这个宽度的图（小图标、二维码）宽度是作者有意的，保留原值加 max-width 兜底。
 */
const FULL_WIDTH_IMAGE_PX = 400

/** 把 `a: b; c: d` 拆成有序键值对，并去掉 `!important` */
function parseStyle(style: string | null): Array<[string, string]> {
  if (!style) return []
  const pairs: Array<[string, string]> = []
  for (const part of style.split(';')) {
    const idx = part.indexOf(':')
    if (idx < 0) continue
    const prop = part.slice(0, idx).trim().toLowerCase()
    // !important 会锁死目标编辑器想按自己容器宽度调整图片的能力，一律去掉
    const value = part.slice(idx + 1).replace(/!important/gi, '').trim()
    if (!prop || !value) continue
    pairs.push([prop, value])
  }
  return pairs
}

/** 样式 → Map，顺手丢掉无用属性；后写的覆盖前面的，与 CSS 一致 */
function styleToMap(style: string | null): Map<string, string> {
  const map = new Map<string, string>()
  for (const [prop, value] of parseStyle(style)) {
    if (DROP_STYLE_PROPS.has(prop)) continue
    // visibility: visible 是微信 JS 补的，没有信息量；hidden 要保留
    if (prop === 'visibility' && value === 'visible') continue
    map.set(prop, value)
  }
  return map
}

function mapToStyle(map: Map<string, string>): string {
  return Array.from(map.entries())
    .map(([prop, value]) => `${prop}: ${value}`)
    .join('; ')
}

/** 图片尺寸归一：通栏图改成 100% 宽，所有图都加 max-width 兜底 */
function normalizeImageStyle(img: Element): void {
  const map = styleToMap(img.getAttribute('style'))

  const width = map.get('width') || ''
  const px = /^([\d.]+)px$/i.exec(width)
  if (px && parseFloat(px[1]) >= FULL_WIDTH_IMAGE_PX) {
    map.set('width', '100%')
  }

  map.set('max-width', '100%')
  if (!map.has('height')) map.set('height', 'auto')

  img.setAttribute('style', mapToStyle(map))
}

/**
 * 按「粘贴到别的编辑器」的标准清理正文 DOM。
 *
 * 处理三类问题：
 * 1. 微信内部属性/class —— 别的编辑器不认，还可能撞名
 * 2. 写死的像素宽度 + `!important` —— 换容器就错位，且编辑器改不动
 * 3. 纯交互样式 —— 复制出去没有意义
 */
export function normalizeForPaste(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    for (const attr of DROP_ATTRS) el.removeAttribute(attr)

    const cls = el.getAttribute('class')
    if (cls !== null) {
      const kept = cls.split(/\s+/).filter(token => token && !WECHAT_CLASS_TOKENS.has(token))
      if (kept.length) el.setAttribute('class', kept.join(' '))
      else el.removeAttribute('class')
    }

    if (el.tagName === 'IMG') {
      normalizeImageStyle(el)
    } else if (el.hasAttribute('style')) {
      el.setAttribute('style', mapToStyle(styleToMap(el.getAttribute('style'))))
    }
  }
}

export interface CopyBuildResult {
  html: string
  plain: string
  /** 正文里的图片总数 */
  imageTotal: number
  /** 成功内嵌的图片数 */
  imageInlined: number
  /** 内嵌失败的图片地址 */
  imageFailed: string[]
  /** 内嵌后的 base64 总长度 */
  inlineBytes: number
  /** 是否因为超过体积上限而提前停止 */
  overflow: boolean
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

/** Blob → data URL */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

/**
 * 大图重编码成 JPEG，降低内嵌体积。
 * 失败时原样返回，绝不因为压缩把图片搞丢。
 */
async function shrinkBlob(blob: Blob): Promise<Blob> {
  if (blob.size <= SHRINK_THRESHOLD) return blob
  // 动图保留原样，重编码只剩第一帧
  if (/gif/i.test(blob.type)) return blob
  if (typeof createImageBitmap !== 'function') return blob

  try {
    const bitmap = await createImageBitmap(blob)
    const edge = Math.max(bitmap.width, bitmap.height) || 1
    const scale = Math.min(1, SHRINK_MAX_EDGE / edge)
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close?.()
      return blob
    }

    // PNG 透明区域转 JPEG 会变黑，先铺白底
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    bitmap.close?.()

    const encoded = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, 'image/jpeg', SHRINK_QUALITY)
    )
    if (encoded && encoded.size > 0 && encoded.size < blob.size) return encoded
    return blob
  } catch (error) {
    logger.debug('图片重编码失败，保留原图:', (error as Error).message)
    return blob
  }
}

/** 块级元素，纯文本输出时前后换行 */
const BLOCK_TAGS = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION',
  'LI', 'TR', 'TABLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'PRE',
])

function collectText(node: Node, out: string[]): void {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    out.push(node.nodeValue || '')
    return
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return

  const el = node as Element
  const tag = el.tagName

  if (tag === 'BR') {
    out.push('\n')
    return
  }
  if (tag === 'IMG') {
    out.push('[图片]')
    return
  }

  const isBlock = BLOCK_TAGS.has(tag)
  if (isBlock) out.push('\n')
  el.childNodes.forEach(child => collectText(child, out))
  if (isBlock) out.push('\n')
}

/** HTML → 纯文本，作为剪贴板的 text/plain 兜底 */
export function htmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const out: string[] = []
  collectText(doc.body, out)
  return out
    .join('')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 把正文 HTML 里的图片全部内嵌成 data URL。
 *
 * @param rawHtml 已预处理过的正文 HTML（图片的 src 应是真实地址）
 * @param fetcher 通常是 `(url, init) => fetch(url, init)`
 * @param onProgress 图片下载进度回调
 */
export interface BuildCopyOptions {
  /**
   * `text/plain` 里放什么：
   * - `text`（默认）纯文本，图片位置写成 [图片]
   * - `html` 直接放 HTML 源码 —— 粘到编辑器的「HTML / 源码」输入框里就是完整标记，
   *   粘到富文本编辑器里浏览器会优先用 text/html，仍然按排版渲染
   */
  plainMode?: 'text' | 'html'
}

export async function buildCopyPayload(
  rawHtml: string,
  fetcher: Fetcher,
  onProgress?: (done: number, total: number) => void,
  options?: BuildCopyOptions
): Promise<CopyBuildResult> {
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html')
  const allImages = Array.from(doc.body.querySelectorAll('img'))
  const targets = allImages.filter(img => /^https?:\/\//i.test(img.getAttribute('src') || ''))

  // 同一张图在正文里可能出现多次，缓存一下避免重复下载
  const cache = new Map<string, string | null>()
  const failed: string[] = []
  let inlined = 0
  let inlineBytes = 0
  let overflow = false
  let done = 0

  for (const img of targets) {
    const src = img.getAttribute('src') || ''

    if (cache.has(src)) {
      const cached = cache.get(src)!
      if (cached) {
        img.setAttribute('src', cached)
        inlined++
      } else {
        failed.push(src)
      }
      done++
      onProgress?.(done, targets.length)
      continue
    }

    if (overflow) {
      // 已经超上限，剩下的不再下载，直接移除
      failed.push(src)
      cache.set(src, null)
      done++
      onProgress?.(done, targets.length)
      continue
    }

    try {
      const downloaded = await downloadImageBlob(fetcher, src)
      if (!downloaded) throw new Error('下载失败')

      const shrunk = await shrinkBlob(downloaded.blob)
      const dataUrl = await blobToDataUrl(shrunk)

      if (inlineBytes + dataUrl.length > MAX_INLINE_BYTES) {
        overflow = true
        failed.push(src)
        cache.set(src, null)
      } else {
        inlineBytes += dataUrl.length
        cache.set(src, dataUrl)
        img.setAttribute('src', dataUrl)
        inlined++
      }
    } catch (error) {
      logger.debug('图片内嵌失败:', src, (error as Error).message)
      failed.push(src)
      cache.set(src, null)
    }

    done++
    onProgress?.(done, targets.length)
  }

  // 清理会干扰粘贴的属性
  doc.body.querySelectorAll('img').forEach(img => {
    ;['srcset', 'sizes', 'loading', 'decoding', 'crossorigin', 'referrerpolicy',
      'data-src', 'data-original', 'data-actualsrc', '_src'].forEach(attr => {
      img.removeAttribute(attr)
    })
  })

  // 内嵌失败的图片直接删掉：留着原始链接等于把水印图又粘回去
  const failedSet = new Set(failed)
  doc.body.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || ''
    if (failedSet.has(src)) img.remove()
  })

  // 清掉微信内部属性/class、写死的像素宽度、无用的交互样式
  normalizeForPaste(doc.body)

  const html = doc.body.innerHTML
  return {
    html,
    plain: options?.plainMode === 'html' ? html : htmlToPlainText(html),
    imageTotal: targets.length,
    imageInlined: inlined,
    imageFailed: failed,
    inlineBytes,
    overflow,
  }
}

/**
 * 把 HTML 写进剪贴板。
 *
 * 优先 `navigator.clipboard.write`（带 text/html），失败回退到
 * `execCommand('copy')` —— 后者在扩展页面里只要有 `clipboardWrite` 权限
 * 就能在没有用户手势的情况下工作，而前者要求「瞬时用户激活」，
 * 下载图片花掉十几秒后激活早就过期了。
 */
export async function writeHtmlToClipboard(html: string, plain: string): Promise<void> {
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ])
      return
    }
  } catch (error) {
    logger.debug('clipboard.write 失败，回退 execCommand:', (error as Error).message)
  }

  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.style.cssText =
    'position:fixed;left:-99999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;'
  host.innerHTML = html
  document.body.appendChild(host)

  try {
    const range = document.createRange()
    range.selectNodeContents(host)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const ok = document.execCommand('copy')
    selection?.removeAllRanges()
    if (!ok) throw new Error('浏览器拒绝了剪贴板写入')
  } finally {
    host.remove()
  }
}
