import { useState } from 'react'
import { Check, ClipboardCopy, FileText, Loader2, Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'
import { buildCopyPayload, writeHtmlToClipboard } from '@/lib/clipboard-copy'
import { createLogger } from '@/lib/logger'
import type { Article } from './types'

const logger = createLogger('ArticleCard')

interface ArticleCardProps {
  article: Article | null
  onEdit?: () => void
  compact?: boolean
}

type CopyState =
  | { phase: 'idle' }
  | { phase: 'working'; done: number; total: number }
  | { phase: 'done'; images: number; failed: number }
  | { phase: 'error'; message: string }

export function ArticleCard({ article, onEdit, compact }: ArticleCardProps) {
  const [copyState, setCopyState] = useState<CopyState>({ phase: 'idle' })

  if (!article) {
    return (
      <div className="rounded-lg p-3 bg-muted/50">
        <div className="py-3 space-y-2">
          <div className="flex items-center justify-center text-muted-foreground">
            <FileText className="w-5 h-5 mr-2" />
            <span className="text-sm">当前页面未检测到文章</span>
          </div>
          <p className="text-xs text-muted-foreground text-center">
            请在文章页面使用
          </p>
        </div>
      </div>
    )
  }

  const handleCopy = async () => {
    if (copyState.phase === 'working') return

    const html = article.html
    if (!html) {
      setCopyState({ phase: 'error', message: '当前页面没有可复制的正文' })
      return
    }

    setCopyState({ phase: 'working', done: 0, total: 0 })
    try {
      const payload = await buildCopyPayload(
        html,
        (url, init) => fetch(url, init),
        (done, total) => setCopyState({ phase: 'working', done, total })
      )

      await writeHtmlToClipboard(payload.html, payload.plain)

      setCopyState({
        phase: 'done',
        images: payload.imageInlined,
        failed: payload.imageFailed.length,
      })
      window.setTimeout(() => setCopyState({ phase: 'idle' }), 4000)
    } catch (error) {
      logger.error('复制正文失败:', error)
      setCopyState({ phase: 'error', message: (error as Error).message || '复制失败' })
      window.setTimeout(() => setCopyState({ phase: 'idle' }), 4000)
    }
  }

  if (compact) {
    return (
      <div className="rounded-lg p-3 bg-muted/40 border">
        <div className="flex gap-3">
          {article.cover && (
            <img
              src={article.cover}
              alt=""
              className="w-14 h-14 rounded object-cover flex-shrink-0"
            />
          )}
          <div className="flex-1 min-w-0">
            <h2 className="font-medium text-sm line-clamp-2">{article.title}</h2>
          </div>
        </div>
      </div>
    )
  }

  const copying = copyState.phase === 'working'
  const progressLabel =
    copying && copyState.total > 0
      ? `${copyState.done}/${copyState.total}`
      : copying
        ? '准备中'
        : '复制'

  return (
    <div className="rounded-lg p-3 bg-green-50 dark:bg-green-950/20 border border-green-200 dark:border-green-900">
      <div className="flex items-center gap-1.5 mb-2">
        <Check className="w-3.5 h-3.5 text-green-600 dark:text-green-400" />
        <span className="text-xs font-medium text-green-700 dark:text-green-400">
          已识别文章，选择平台后同步
        </span>
      </div>
      <div className="flex gap-3">
        {article.cover && (
          <img
            src={article.cover}
            alt=""
            className="w-16 h-16 rounded object-cover flex-shrink-0"
          />
        )}
        <div className="flex-1 min-w-0">
          <h2 className="font-medium text-sm line-clamp-2">{article.title}</h2>
          {article.summary && (
            <p className="text-xs text-muted-foreground mt-1 line-clamp-1">
              {article.summary}
            </p>
          )}
        </div>
        <div className="flex-shrink-0 flex flex-col items-end gap-1 self-start">
          {onEdit && (
            <button
              onClick={onEdit}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:text-foreground hover:bg-green-100 dark:hover:bg-green-900/30 transition-colors"
              title="同步前预览和调整内容"
            >
              <Pencil className="w-3 h-3" />
              <span>调整</span>
            </button>
          )}
          <button
            onClick={handleCopy}
            disabled={copying}
            className={cn(
              'flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors',
              copying
                ? 'text-muted-foreground cursor-wait'
                : 'text-muted-foreground hover:text-foreground hover:bg-green-100 dark:hover:bg-green-900/30'
            )}
            title="复制正文（图片内嵌），可直接粘贴到富文本编辑器"
          >
            {copying ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <ClipboardCopy className="w-3 h-3" />
            )}
            <span>{progressLabel}</span>
          </button>
        </div>
      </div>

      {/* 复制结果提示 */}
      {copyState.phase === 'done' && (
        <p className="mt-2 text-[11px] text-green-700 dark:text-green-400 leading-relaxed">
          已复制{article.title ? `「${article.title}」` : '正文'}
          {copyState.images > 0 ? `，${copyState.images} 张图片已内嵌` : ''}
          ，可直接粘贴到富文本编辑器
          {copyState.failed > 0 && `（${copyState.failed} 张图片下载失败，已移除）`}
        </p>
      )}
      {copyState.phase === 'error' && (
        <p className="mt-2 text-[11px] text-red-600 dark:text-red-400 leading-relaxed">
          复制失败：{copyState.message}
        </p>
      )}
    </div>
  )
}
