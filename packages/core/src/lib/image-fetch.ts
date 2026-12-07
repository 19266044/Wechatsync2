/**
 * 第三方图片下载（微信图床防盗链处理）
 *
 * ## 背景：为什么会拿到「此图片来自微信公众平台 未经允许不可引用」
 *
 * 微信图床（`mmbiz.qpic.cn` / `mmecoa.qpic.cn`）会按 Referer 判定盗链。
 * 扩展的 Service Worker 发起请求时，浏览器会自动带上
 * `Referer: chrome-extension://<扩展ID>/`，微信服务端看到这个 Referer 会
 * **返回 HTTP 200 + 一张 2~3 KB 的占位图**（就是那句「未经允许不可引用」）。
 *
 * 实测数据（2026-12，同一张 `mmecoa_jpg` 图）：
 *
 * | Referer                            | 状态 | 大小      | 内容   |
 * | ---------------------------------- | ---- | --------- | ------ |
 * | `chrome-extension://xxxx/`         | 200  | 2839 B    | 占位图 |
 * | 无 Referer                         | 200  | 397954 B  | 真图   |
 * | `https://mp.weixin.qq.com/`        | 200  | 397954 B  | 真图   |
 *
 * 关键点：占位图**也是 200 且不是空文件**，所以「blob.size < 512 视为占位图」
 * 这种门槛完全拦不住它 —— 占位图会被当成真图上传到微博/头条图床，
 * 正文里就出现了那张水印图。
 *
 * 因此下载必须显式 `referrerPolicy: 'no-referrer'`。
 * 注意：`fetch(url, { referrer: 'https://mp.weixin.qq.com/' })` 没用 ——
 * 按 Fetch 规范，跨源的 `referrer` 会被降级成 "client"，
 * 最终还是 `chrome-extension://...`。
 */

/** 微信系图床域名（这些域名会因为 Referer 是扩展协议而返回占位图） */
const WEIXIN_IMAGE_HOST_PATTERNS = [
  /(^|\.)qpic\.cn$/i,
  /(^|\.)qlogo\.cn$/i,
  /(^|\.)qq\.com$/i,
]

/** 微信「未经允许不可引用」占位图的大小上限（实测 2.0~2.9 KB，取 8 KB 留余量） */
export const WEIXIN_PLACEHOLDER_MAX_BYTES = 8192

/** HTML 里的 `&amp;` 直接请求会 404 */
export function normalizeImageUrl(src: string): string {
  return src.replace(/&amp;/g, '&').trim()
}

export function isWeixinImageHost(url: string): boolean {
  try {
    const host = new URL(normalizeImageUrl(url)).hostname
    return WEIXIN_IMAGE_HOST_PATTERNS.some(re => re.test(host))
  } catch {
    return false
  }
}

/**
 * 判断下载到的内容是不是微信的防盗链占位图。
 *
 * 只对微信系图床生效：其它站点的小图（图标、二维码）是正常内容，
 * 不能因为体积小就丢掉。
 */
export function isLikelyHotlinkPlaceholder(blobSize: number, url: string): boolean {
  return isWeixinImageHost(url) && blobSize > 0 && blobSize <= WEIXIN_PLACEHOLDER_MAX_BYTES
}

export interface ImageFetchAttempt {
  url: string
  init: RequestInit
}

/**
 * 生成下载尝试序列。
 *
 * 1. 无 Referer（首选，微信图床唯一可靠的取图方式）
 * 2. webp 换 jpeg（部分平台图床不认 webp）
 * 3. 非微信域名再兜底一次默认策略
 */
export function buildImageFetchAttempts(src: string): ImageFetchAttempt[] {
  const normalized = normalizeImageUrl(src)
  const noReferrer: RequestInit = {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  }

  const attempts: ImageFetchAttempt[] = [{ url: normalized, init: noReferrer }]

  if (/wx_fmt=webp/i.test(normalized)) {
    attempts.push({
      url: normalized.replace(/wx_fmt=webp/gi, 'wx_fmt=jpeg'),
      init: noReferrer,
    })
  }

  // 微信图床只认「无 Referer」或「微信自己的 Referer」，扩展造不出后者，
  // 再加默认策略的尝试只会拿到占位图，所以不浪费请求。
  if (!isWeixinImageHost(normalized)) {
    attempts.push({ url: normalized, init: { credentials: 'omit' } })
  }

  return attempts
}

export interface DownloadedImage {
  blob: Blob
  /** 实际下载成功的 URL（可能是 webp→jpeg 改写后的） */
  url: string
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

/**
 * 下载图片并过滤掉防盗链占位图。
 *
 * @returns 成功返回 blob，全部尝试失败返回 null
 */
export async function downloadImageBlob(
  fetcher: Fetcher,
  src: string,
  onDebug?: (message: string) => void
): Promise<DownloadedImage | null> {
  for (const attempt of buildImageFetchAttempts(src)) {
    try {
      const response = await fetcher(attempt.url, attempt.init)
      if (!response.ok) {
        onDebug?.(`download failed (${response.status}): ${attempt.url}`)
        continue
      }

      const blob = await response.blob()

      if (isLikelyHotlinkPlaceholder(blob.size, attempt.url)) {
        onDebug?.(`got weixin hotlink placeholder (${blob.size}B): ${attempt.url}`)
        continue
      }

      if (blob.size === 0) {
        onDebug?.(`empty image: ${attempt.url}`)
        continue
      }

      return { blob, url: attempt.url }
    } catch (error) {
      onDebug?.(`download error: ${(error as Error).message}`)
    }
  }

  return null
}
