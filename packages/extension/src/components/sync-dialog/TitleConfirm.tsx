import { useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, Send, Sparkles, Type } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PLATFORM_TITLE_LIMITS, countTitleChars, fitTitle, getTitleLimit } from '@/lib/title-limits'
import { supportsDirectPublish } from '@/lib/platform-support'
import type { Platform, SyncTitleOverrides } from './types'

interface TitleConfirmProps {
  /** 原文标题 */
  articleTitle: string
  /** 本次要发布的平台（仅已选中的） */
  platforms: Platform[]
  /** 上次确认过的平台级标题，用于重试时回填 */
  initialPlatformTitles?: Record<string, string>
  /** 确认按钮文案 */
  submitLabel?: string
  onConfirm: (overrides: SyncTitleOverrides) => void
  onCancel: () => void
}

/**
 * 发布前确认标题。
 *
 * 各平台标题长度限制不同（微博 32 字、公众号 64 字…），超限会直接发布失败。
 * 这里允许：
 *  1. 修改统一标题，实时看到各平台的字数占用；
 *  2. 为超限平台单独设置标题（不牺牲其他平台的长标题）；
 *  3. 一键把超限标题按平台上限智能截断。
 */
export function TitleConfirm({
  articleTitle,
  platforms,
  initialPlatformTitles,
  submitLabel = '确认并发布',
  onConfirm,
  onCancel,
}: TitleConfirmProps) {
  const [title, setTitle] = useState(articleTitle || '')
  const [platformTitles, setPlatformTitles] = useState<Record<string, string>>(
    initialPlatformTitles || {}
  )
  const [expanded, setExpanded] = useState<string | null>(null)
  const [publishMode, setPublishMode] = useState<'draft' | 'publish'>('draft')

  // 已选平台里支持直接发布的
  const directPublishPlatforms = platforms.filter(p => supportsDirectPublish(p.id))

  // 平台生效标题 = 平台自定义标题（非空）> 统一标题
  const effectiveTitle = (platformId: string) => {
    const custom = platformTitles[platformId]?.trim()
    return custom || title
  }

  const rows = useMemo(() => {
    return platforms.map(p => {
      const limit = getTitleLimit(p.id)
      const text = platformTitles[p.id]?.trim() || title
      const count = countTitleChars(text)
      return {
        platform: p,
        limit,
        note: PLATFORM_TITLE_LIMITS[p.id]?.note,
        count,
        over: limit !== undefined && count > limit,
        custom: !!platformTitles[p.id]?.trim(),
      }
    })
  }, [platforms, platformTitles, title])

  const overRows = rows.filter(r => r.over)
  const titleCount = countTitleChars(title)

  // 一键适配：所有已选平台都超限时直接改统一标题；否则只给超限平台加单独标题
  const handleAutoFit = () => {
    if (overRows.length === 0) return

    const allOver = rows.every(r => r.over)
    if (allOver) {
      const minLimit = Math.min(...rows.map(r => r.limit as number))
      setTitle(fitTitle(title, minLimit))
      setPlatformTitles({})
      return
    }

    const next: Record<string, string> = { ...platformTitles }
    for (const row of overRows) {
      if (row.limit === undefined) continue
      next[row.platform.id] = fitTitle(row.custom ? platformTitles[row.platform.id] : title, row.limit)
    }
    setPlatformTitles(next)
  }

  const handleConfirm = () => {
    const finalTitle = title.trim() || articleTitle
    const overrides: Record<string, string> = {}
    for (const [id, value] of Object.entries(platformTitles)) {
      const v = value.trim()
      if (v && v !== finalTitle) overrides[id] = v
    }
    onConfirm({ title: finalTitle, platformTitles: overrides, publishMode })
  }

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex-1 min-h-0 space-y-3 overflow-y-auto pr-0.5">
        <div className="rounded-lg border bg-background p-3 space-y-2">
        <div className="flex items-center gap-1.5">
          <Type className="w-3.5 h-3.5 text-primary" />
          <span className="text-sm font-medium">发布前确认标题</span>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          部分平台标题有硬性长度限制，超长会直接发布失败。
        </p>

        <textarea
          value={title}
          onChange={e => setTitle(e.target.value)}
          rows={2}
          placeholder="请输入标题"
          className={cn(
            'w-full resize-none rounded-md border bg-background px-2.5 py-2 text-sm leading-relaxed',
            'focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/40'
          )}
        />
        <div className="flex items-center justify-between text-xs">
          <span className={cn('text-muted-foreground', titleCount > 64 && 'text-amber-600')}>
            {titleCount} 字
          </span>
          {title !== articleTitle && (
            <button
              onClick={() => setTitle(articleTitle)}
              className="text-muted-foreground hover:text-foreground transition-colors"
            >
              恢复原标题
            </button>
          )}
        </div>
      </div>

      {/* 各平台字数占用 */}
      <div className="rounded-lg border bg-background p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">平台标题限制</span>
          {overRows.length > 0 && (
            <button
              onClick={handleAutoFit}
              className="flex items-center gap-1 text-xs text-primary hover:underline"
            >
              <Sparkles className="w-3 h-3" />
              一键适配
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          {rows.map(row => {
            const isOpen = expanded === row.platform.id
            return (
              <div key={row.platform.id} className="rounded-md">
                <div className="flex items-center gap-2 text-xs">
                  <img src={row.platform.icon} alt="" className="w-3.5 h-3.5 rounded-sm flex-shrink-0" />
                  <span className="truncate">{row.platform.name}</span>

                  {row.limit === undefined ? (
                    <span className="ml-auto text-muted-foreground">{row.count} 字</span>
                  ) : (
                    <span
                      className={cn(
                        'ml-auto flex items-center gap-1 tabular-nums',
                        row.over ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-500'
                      )}
                    >
                      {row.over ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : (
                        <Check className="w-3 h-3" />
                      )}
                      {row.count} / {row.limit}
                    </span>
                  )}

                  <button
                    onClick={() => setExpanded(isOpen ? null : row.platform.id)}
                    className={cn(
                      'flex items-center gap-0.5 rounded px-1 py-0.5 transition-colors',
                      row.custom
                        ? 'text-primary hover:bg-primary/10'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                    title="为该平台单独设置标题"
                  >
                    {row.custom ? '已单独设置' : '单独设置'}
                    <ChevronDown className={cn('w-3 h-3 transition-transform', isOpen && 'rotate-180')} />
                  </button>
                </div>

                {row.over && (
                  <p className="mt-1 text-[11px] text-red-600 dark:text-red-400 leading-relaxed pl-5">
                    超出 {row.count - (row.limit as number)} 字，发布会失败
                    {row.note ? `（${row.note}）` : ''}
                  </p>
                )}

                {isOpen && (
                  <div className="mt-1.5 pl-5 space-y-1">
                    <input
                      value={platformTitles[row.platform.id] ?? ''}
                      onChange={e =>
                        setPlatformTitles(prev => ({ ...prev, [row.platform.id]: e.target.value }))
                      }
                      placeholder={row.limit ? `留空则使用统一标题（上限 ${row.limit} 字）` : '留空则使用统一标题'}
                      className={cn(
                        'w-full rounded-md border bg-background px-2 py-1.5 text-xs',
                        'focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/40'
                      )}
                    />
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span
                        className={cn(
                          row.limit !== undefined &&
                            countTitleChars(platformTitles[row.platform.id] || title) > row.limit &&
                            'text-red-600 dark:text-red-400'
                        )}
                      >
                        {countTitleChars(platformTitles[row.platform.id] || title)} 字
                        {row.limit ? ` / ${row.limit}` : ''}
                      </span>
                      <div className="flex items-center gap-2">
                        {row.limit !== undefined && (
                          <button
                            onClick={() =>
                              setPlatformTitles(prev => ({
                                ...prev,
                                [row.platform.id]: fitTitle(
                                  prev[row.platform.id]?.trim() || title,
                                  row.limit as number
                                ),
                              }))
                            }
                            className="text-primary hover:underline"
                          >
                            自动截断
                          </button>
                        )}
                        <button
                          onClick={() =>
                            setPlatformTitles(prev => {
                              const next = { ...prev }
                              delete next[row.platform.id]
                              return next
                            })
                          }
                          className="hover:text-foreground"
                        >
                          恢复统一标题
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {directPublishPlatforms.length > 0 && (
        <div className="rounded-lg border bg-background p-3 space-y-2">
          <div className="flex items-center gap-1.5">
            <Send className="w-3.5 h-3.5 text-primary" />
            <span className="text-xs font-medium text-muted-foreground">发布方式</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setPublishMode('draft')}
              className={cn(
                'rounded-md border px-2 py-1.5 text-xs transition-colors',
                publishMode === 'draft'
                  ? 'border-primary bg-primary/10 text-primary font-medium'
                  : 'text-muted-foreground hover:bg-muted'
              )}
            >
              存草稿
            </button>
            <button
              onClick={() => setPublishMode('publish')}
              className={cn(
                'rounded-md border px-2 py-1.5 text-xs transition-colors',
                publishMode === 'publish'
                  ? 'border-amber-500 bg-amber-50 text-amber-700 font-medium dark:bg-amber-950/30 dark:text-amber-400'
                  : 'text-muted-foreground hover:bg-muted'
              )}
            >
              直接发布
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            {publishMode === 'draft'
              ? '各平台存为草稿，你确认后再自己点发布。'
              : `${directPublishPlatforms.map(p => p.name).join('、')} 会直接公开发布（可能进入平台审核），其余平台仍存草稿。`}
          </p>
        </div>
      )}

      {overRows.length > 0 && (
        <div className="rounded-lg bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-600 dark:text-red-400 leading-relaxed">
          {overRows.map(r => r.platform.name).join('、')} 标题超限，直接发布会失败。点「一键适配」可自动截断。
        </div>
      )}
      </div>

      <div className="flex-shrink-0 flex gap-2">
        <button
          onClick={onCancel}
          className="flex-1 py-2.5 text-sm rounded-lg bg-muted text-foreground hover:bg-muted/80 transition-colors"
        >
          取消
        </button>
        <button
          onClick={handleConfirm}
          className="flex-1 py-2.5 text-sm font-medium rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  )
}
