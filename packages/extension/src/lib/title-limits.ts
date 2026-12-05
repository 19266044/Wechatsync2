/**
 * 平台标题长度限制
 *
 * 各平台对文章标题有硬性长度限制，超限会直接导致发布失败
 * （例如微博返回「标题不符合规范」）。这里集中维护已知限制，
 * 供「发布前确认标题」步骤做实时校验与一键适配。
 *
 * 计数口径：按 Unicode 码点计（一个汉字 / 一个 emoji 均计 1），
 * 与平台「中英文字符」的口径基本一致。
 */

export interface TitleLimit {
  /** 标题最大字符数；未配置表示不校验 */
  max: number
  /** 展示给用户的说明 */
  note?: string
}

/** 平台标题长度限制表（仅收录有明确上限的平台） */
export const PLATFORM_TITLE_LIMITS: Record<string, TitleLimit> = {
  weibo: { max: 32, note: '微博头条文章标题上限 32 字，含符号' },
  weixin: { max: 64, note: '公众号标题上限 64 字' },
  zhihu: { max: 50, note: '知乎标题上限 50 字' },
  baijiahao: { max: 40, note: '百家号标题上限 40 字' },
  toutiao: { max: 30, note: '头条号标题上限 30 字' },
  bilibili: { max: 80, note: 'B 站专栏标题上限 80 字' },
  xiaohongshu: { max: 20, note: '小红书标题上限 20 字' },
}

/** 获取平台的标题上限，未收录返回 undefined */
export function getTitleLimit(platformId: string): number | undefined {
  return PLATFORM_TITLE_LIMITS[platformId]?.max
}

/** 按 Unicode 码点统计字符数 */
export function countTitleChars(text: string): number {
  return Array.from(text || '').length
}

/** 标题里适合作为截断点的分隔符（按可读性优先级） */
const BREAK_CHARS = ['|', '｜', '，', ',', '。', '；', ';', '·', '：', ':', '、', '—', '-', ' ']

/**
 * 把标题裁剪到 max 个字符以内。
 * 优先在分隔符处断开，避免把词切断；末尾补省略号（占用 1 个字符预算）。
 */
export function fitTitle(title: string, max: number): string {
  const chars = Array.from(title || '')
  if (chars.length <= max) return title

  const budget = Math.max(1, max - 1)
  let cut = chars.slice(0, budget).join('')

  // 找最后一个可读断点（不能太靠前，否则丢信息太多）
  let best = -1
  for (const ch of BREAK_CHARS) {
    const idx = cut.lastIndexOf(ch)
    if (idx > best) best = idx
  }
  if (best >= Math.floor(budget * 0.4)) {
    cut = cut.slice(0, best)
  }

  cut = cut.replace(/[\s|｜，,、:：·\-—]+$/, '')
  return `${cut}…`
}

/** 判断标题是否超出平台限制 */
export function isTitleOverLimit(title: string, platformId: string): boolean {
  const max = getTitleLimit(platformId)
  return max !== undefined && countTitleChars(title) > max
}

/** 标题类发布错误的识别（用于给出更友好的提示） */
export function looksLikeTitleError(message?: string): boolean {
  if (!message) return false
  return /标题/.test(message) && /(不符合|超|过长|限制|规范|违规)/.test(message)
}

/**
 * 把「发布前确认标题」的结果合并进文章对象。
 * 返回新对象，不修改原文章。
 */
export function applyTitleOverrides<T extends { title: string; titleOverrides?: Record<string, string> }>(
  article: T,
  overrides?: { title: string; platformTitles: Record<string, string> }
): T {
  if (!overrides) return article
  const titleOverrides = { ...overrides.platformTitles }
  const merged: T = { ...article, title: overrides.title || article.title }
  if (Object.keys(titleOverrides).length > 0) {
    merged.titleOverrides = titleOverrides
  } else {
    delete merged.titleOverrides
  }
  return merged
}

/** 取某平台最终使用的标题 */
export function resolveTitleForPlatform(
  article: { title: string; titleOverrides?: Record<string, string> },
  platformId: string
): string {
  return article.titleOverrides?.[platformId]?.trim() || article.title
}
