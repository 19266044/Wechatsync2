import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { adapterRegistry } from '@wechatsync/core'
import { syncToPlatform } from '../src/adapters'
import { countTitleChars, fitTitle, getTitleLimit, resolveTitleForPlatform } from '../src/lib/title-limits'

// setup 里把 @wechatsync/core 整个 mock 掉了（只留 adapterRegistry），
// 这里需要真实的适配器注册中心，所以覆盖成原始模块。
vi.mock('@wechatsync/core', async importOriginal => {
  const actual = await importOriginal<typeof import('@wechatsync/core')>()
  return { ...actual }
})

const TEST_PLATFORM = 'test-title-platform'

function registerAdapter(publish: ReturnType<typeof vi.fn>) {
  const meta = {
    id: TEST_PLATFORM,
    name: '测试平台',
    icon: '',
    homepage: '',
    capabilities: [] as never[],
  }
  adapterRegistry.setRuntime({} as never)
  adapterRegistry.register({
    meta,
    factory: () =>
      ({
        meta,
        init: async () => {},
        checkAuth: async () => ({ isAuthenticated: true }),
        publish,
      }) as never,
  })
}

beforeEach(() => {
  adapterRegistry.clear()
})

afterEach(() => {
  adapterRegistry.clear()
})

describe('平台级标题覆盖', () => {
  it('发布时使用 titleOverrides 中该平台的标题', async () => {
    const publish = vi.fn(async () => ({ platform: TEST_PLATFORM, success: true, timestamp: Date.now() }))
    registerAdapter(publish)

    await syncToPlatform(TEST_PLATFORM, {
      title: '这是一个很长的统一标题，超过了微博限制',
      markdown: '正文',
      titleOverrides: { [TEST_PLATFORM]: '截断后的短标题' },
    })

    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish.mock.calls[0][0].title).toBe('截断后的短标题')
  })

  it('没有该平台覆盖时沿用统一标题', async () => {
    const publish = vi.fn(async () => ({ platform: TEST_PLATFORM, success: true, timestamp: Date.now() }))
    registerAdapter(publish)

    await syncToPlatform(TEST_PLATFORM, {
      title: '统一标题',
      markdown: '正文',
      titleOverrides: { other: '别的平台的标题' },
    })

    expect(publish.mock.calls[0][0].title).toBe('统一标题')
  })
})

describe('标题长度工具', () => {
  const longTitle = '快讯 | TCWIN 天成高科亮相光明科学城论坛 · 2026，携透明显示屏光源方案现场展示'

  it('按码点计数（emoji 计 1）', () => {
    expect(countTitleChars('abc')).toBe(3)
    expect(countTitleChars('你好')).toBe(2)
    expect(countTitleChars('👍')).toBe(1)
    expect(countTitleChars(longTitle)).toBe(46)
  })

  it('微博限制为 32 字', () => {
    expect(getTitleLimit('weibo')).toBe(32)
    expect(getTitleLimit('unknown-platform')).toBeUndefined()
  })

  it('fitTitle 截断到上限以内并优先在分隔符处断开', () => {
    const fitted = fitTitle(longTitle, 32)
    expect(countTitleChars(fitted)).toBeLessThanOrEqual(32)
    expect(fitted.endsWith('…')).toBe(true)
    // 不应把「论坛」这个词切断
    expect(fitted).toContain('论坛')
  })

  it('未超限时原样返回', () => {
    expect(fitTitle('短标题', 32)).toBe('短标题')
  })

  it('resolveTitleForPlatform 优先取平台覆盖', () => {
    const article = { title: '长标题', titleOverrides: { weibo: '短标题' } }
    expect(resolveTitleForPlatform(article, 'weibo')).toBe('短标题')
    expect(resolveTitleForPlatform(article, 'zhihu')).toBe('长标题')
  })
})
