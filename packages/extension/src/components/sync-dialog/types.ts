export interface Platform {
  id: string
  name: string
  icon: string
  homepage?: string
  isAuthenticated: boolean
  username?: string
}

export interface Article {
  title: string
  content: string
  /** 预处理后的正文 HTML（复制到剪贴板时用） */
  html?: string
  summary?: string
  cover?: string
  /** 平台级标题覆盖（发布前确认标题时设置，键为平台 id） */
  titleOverrides?: Record<string, string>
}

/** 发布前确认标题的结果 */
export interface SyncTitleOverrides {
  /** 统一标题 */
  title: string
  /** 仅针对特定平台的标题（超限平台单独裁剪时使用） */
  platformTitles: Record<string, string>
  /** 发布方式：草稿（默认，安全）/ 直接发布 */
  publishMode?: 'draft' | 'publish'
}

export interface SyncResult {
  platform: string
  platformName?: string
  success: boolean
  postUrl?: string
  draftOnly?: boolean
  message?: string
  error?: string
}

export type SyncStage = 'starting' | 'uploading_images' | 'saving' | 'completed' | 'failed'

export interface PlatformProgress {
  platform: string
  platformName: string
  stage: SyncStage
  imageProgress?: { current: number; total: number }
  error?: string
}

export type DialogStatus = 'loading' | 'idle' | 'syncing' | 'completed' | 'failed' | 'cancelled'

export interface SyncDialogProps {
  // Data
  article: Article | null
  platforms: Platform[]
  status: DialogStatus
  selectedPlatforms: string[]
  results: SyncResult[]
  platformProgress: Map<string, PlatformProgress>
  error: string | null

  // Actions
  onTogglePlatform: (id: string) => void
  onSelectAll: () => void
  onDeselectAll: () => void
  onStartSync: (overrides?: SyncTitleOverrides) => void
  onRetryFailed: (overrides?: SyncTitleOverrides) => void
  onReset: () => void
  onCancel?: () => void

  // Optional
  onEditArticle?: () => void
  onClose?: () => void
  className?: string
}
