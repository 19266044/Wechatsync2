import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { ArticleCard } from './ArticleCard'
import { PlatformList } from './PlatformList'
import { PromoBanner } from './PromoBanner'
import { SharePrompt } from './SharePrompt'
import { TipBar } from './TipBar'
import { TitleConfirm } from './TitleConfirm'
import { looksLikeTitleError } from '@/lib/title-limits'
import type { SyncDialogProps, SyncTitleOverrides } from './types'

/**
 * Unified sync dialog component.
 *
 * Single continuous view — platforms transition in-place from selection → progress → results.
 * Prop-driven — can be used in popup, editor overlay, or content script iframe.
 */
export function SyncDialog({
  article,
  platforms,
  status,
  selectedPlatforms,
  results,
  platformProgress,
  error,
  onTogglePlatform,
  onSelectAll,
  onDeselectAll,
  onStartSync,
  onRetryFailed,
  onReset,
  onCancel,
  onEditArticle,
  onClose,
  className,
}: SyncDialogProps) {
  const selectedSet = new Set(selectedPlatforms)
  const authenticatedPlatforms = platforms.filter(p => p.isAuthenticated)
  const failedCount = results.filter(r => !r.success).length

  const isIdle = status === 'idle' || status === 'loading'
  const isSyncing = status === 'syncing'
  const isCompleted = status === 'completed'
  const isFinished = isCompleted || status === 'failed' || status === 'cancelled'

  // 发布前确认标题：null = 未进入确认步骤
  const [confirmMode, setConfirmMode] = useState<'sync' | 'retry' | null>(null)

  // 状态回到 idle 时收起确认面板（例如取消/重置）
  useEffect(() => {
    if (status !== 'idle' && status !== 'loading') setConfirmMode(null)
  }, [status])

  const selectedPlatformList = platforms.filter(p => selectedPlatforms.includes(p.id))

  // 标题类失败（如微博「标题不符合规范」）给出可操作提示
  const titleErrorPlatforms = results
    .filter(r => !r.success && looksLikeTitleError(r.error))
    .map(r => r.platformName || platforms.find(p => p.id === r.platform)?.name || r.platform)

  const handleSelectAll = () => {
    if (selectedPlatforms.length === authenticatedPlatforms.length) {
      onDeselectAll()
    } else {
      onSelectAll()
    }
  }

  const handleConfirmTitle = (overrides: SyncTitleOverrides) => {
    const mode = confirmMode
    setConfirmMode(null)
    if (mode === 'retry') {
      onRetryFailed(overrides)
    } else {
      onStartSync(overrides)
    }
  }

  // ── 发布前确认标题 ──
  if (confirmMode && article) {
    return (
      <div className={cn('flex flex-col', className)}>
        <div className="flex-1 min-h-0 p-4">
          <TitleConfirm
            articleTitle={article.title}
            platforms={selectedPlatformList}
            initialPlatformTitles={article.titleOverrides}
            submitLabel={confirmMode === 'retry' ? `确认并重试 ${failedCount} 个平台` : `确认并发布到 ${selectedPlatforms.length} 个平台`}
            onConfirm={handleConfirmTitle}
            onCancel={() => setConfirmMode(null)}
          />
        </div>
      </div>
    )
  }

  return (
    <div className={cn('flex flex-col', className)}>
      {/* Scrollable content — single continuous layout */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {/* Promo banner — idle, show before article when no article */}
        {isIdle && !article && <PromoBanner />}

        {/* Article card — compact during sync/complete */}
        <ArticleCard
          article={article}
          compact={isSyncing || isFinished}
          onEdit={isIdle ? onEditArticle : undefined}
        />

        {/* Promo banner — idle, show after article when article exists */}
        {isIdle && article && <PromoBanner />}

        {/* Unified platform list — transitions in-place */}
        {article && (
          <PlatformList
            platforms={platforms}
            selected={selectedSet}
            status={status}
            results={results}
            platformProgress={platformProgress}
            selectedPlatforms={selectedPlatforms}
            onToggle={onTogglePlatform}
            onSelectAll={handleSelectAll}
          />
        )}

        {/* Share/review prompt — after sync completed */}
        {isCompleted && <SharePrompt />}

        {/* 标题类失败提示 */}
        {isFinished && titleErrorPlatforms.length > 0 && (
          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-700 dark:text-amber-400 leading-relaxed">
            {titleErrorPlatforms.join('、')} 返回「标题不符合规范」，通常是标题超出该平台字数限制。
            点「重试失败项」可修改标题后重试。
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="rounded-lg p-3 text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30">
            {error}
          </div>
        )}

        {/* No article hint */}
        {!article && authenticatedPlatforms.length > 0 && (
          <div className="text-xs text-muted-foreground text-center py-1">
            已登录 {authenticatedPlatforms.length} 个平台
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex-shrink-0 border-t p-4 space-y-3">
        {(isSyncing || isFinished) && <TipBar />}
        {isFinished ? (
          <div className="flex gap-2">
            {failedCount > 0 && (
              <button
                onClick={() => setConfirmMode('retry')}
                className="flex-1 py-2.5 text-sm bg-primary/10 text-primary rounded-lg hover:bg-primary/20 transition-colors"
              >
                重试失败项 ({failedCount})
              </button>
            )}
            <button
              onClick={onReset}
              className={cn(
                'py-2.5 rounded-lg font-medium transition-colors',
                failedCount > 0
                  ? 'flex-1 bg-muted text-foreground hover:bg-muted/80'
                  : 'w-full bg-primary text-primary-foreground hover:bg-primary/90'
              )}
            >
              完成
            </button>
          </div>
        ) : isSyncing ? (
          <button
            onClick={onCancel || onReset}
            className="w-full py-2.5 rounded-lg font-medium bg-muted text-foreground hover:bg-muted/80 transition-colors"
          >
            取消
          </button>
        ) : (
          <button
            onClick={() => setConfirmMode('sync')}
            disabled={!article || selectedPlatforms.length === 0 || status === 'loading'}
            className={cn(
              'w-full py-2.5 rounded-lg font-medium transition-colors',
              !article || selectedPlatforms.length === 0
                ? 'bg-muted text-muted-foreground cursor-not-allowed'
                : 'bg-primary text-primary-foreground hover:bg-primary/90'
            )}
          >
            {!article
              ? '请先打开文章页面'
              : selectedPlatforms.length === 0
                ? '请选择同步平台'
                : `下一步：确认标题并发布到 ${selectedPlatforms.length} 个平台`
            }
          </button>
        )}
      </div>
    </div>
  )
}
