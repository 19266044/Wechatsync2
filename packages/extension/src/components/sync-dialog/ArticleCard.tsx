import { useState } from 'react'
import { Check, ClipboardCopy, Code2, FileText, Loader2, Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'
import { buildCopyPayload, writeHtmlToClipboard } from '@/lib/clipboard-copy'
import { createLogger } from '@/lib/logger'
import type { Article } from './types'

const logger = createLogger('ArticleCard')

/** rich = 富文本（text/plain 是纯文本）；html = text/plain 放 HTML 源码 */
type CopyMode = 'rich' | 'html'

interface ArticleCardProps {
  article: Article | null
  onEdit?: () => void
  compact?: boolean
}

type CopyState =
  | { phase: 'idle' }
  | { phase: 'working'; mode: CopyMode; done: number; total: number }
  | { phase: 'done'; mode: CopyMode; images: number; failed: number }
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

  const working = copyState.phase === 'working'

  const handleCopy = async (mode: CopyMode) => {
    if (working) return

    const html = article.html
    if (!html) {
      setCopyState({ phase: 'error', message: '当前页面没有可复制的正文' })
      return
    }

    setCopyState({ phase: 'working', mode, done: 0, total: 0 })
    try {
      const payload = await buildCopyPayload(
        html,
        (url, init) => fetch(url, init),
        (done, total) => setCopyState({ phase: 'working', mode, done, total }),
        { plainMode: mode === 'html' ? 'html' : 'text' }
      )

      await writeHtmlToClipboard(payload.html, payload.plain)

      setCopyState({
        phase: 'done',
        mode,
        images: payload.imageInlined,
        failed: payload.imageFailed.length,
      })
      window.setTimeout(() => setCopyState({ phase: 'idle' }), 5000)
    } catch (error) {
      logger.error('复制正文失败:', error)
      setCopyState({ phase: 'error', message: (error as Error).message || '复制失败' })
      window.setTimeout(() => setCopyState({ phase: 'idle' }), 5000)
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

  const progressLabel = (mode: CopyMode) => {
    if (!working || copyState.mode !== mode) return null
    return copyState.total > 0 ? `${copyState.done}/${copyState.total}` : '准备中'
  }

  const copyButtonClass = (active: boolean) =>
    cn(
      'flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors',
      active
        ? 'text-muted-foreground cursor-wait'
        : 'text-muted-foreground hover:text-foreground hover:bg-green-100 dark:hover:bg-green-900/30'
    )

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
            onClick={() => handleCopy('rich')}
            disabled={working}
            className={copyButtonClass(working && copyState.mode === 'rich')}
            title="复制富文本正文（图片内嵌），可直接粘贴到富文本编辑器"
          >
            {working && copyState.mode === 'rich' ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <ClipboardCopy className="w-3 h-3" />
            )}
            <span>{progressLabel('rich') ?? '复制'}</span>
          </button>
          <button
            onClick={() => handleCopy('html')}
            disabled={working}
            className={copyButtonClass(working && copyState.mode === 'html')}
            title="复制 HTML 源码（图片内嵌）。粘到编辑器的 HTML / 源码输入框，或直接存成 .html 文件"
          >
            {working && copyState.mode === 'html' ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Code2 className="w-3 h-3" />
            )}
            <span>{progressLabel('html') ?? 'HTML'}</span>
          </button>
        </div>
      </div>

      {copyState.phase === 'done' && (
        <p className="mt-2 text-[11px] text-green-700 dark:text-green-400 leading-relaxed">
          {copyState.mode === 'html'
            ? '已复制 HTML 源码（图片已内嵌）'
            : '已复制富文本正文'}
          {copyState.images > 0 ? `，${copyState.images} 张图片已内嵌` : ''}
          {copyState.mode === 'html'
            ? '，粘到编辑器的 HTML / 源码输入框即可'
            : '，可直接粘贴到富文本编辑器'}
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
