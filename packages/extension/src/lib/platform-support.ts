/**
 * 平台能力补充表
 *
 * 平台 meta.capabilities 里没有区分「草稿」和「直接发布」，
 * 这里维护一份已支持直接发布的平台清单（适配器里 draftOnly=false 会走发布接口）。
 */
export const DIRECT_PUBLISH_PLATFORMS: Record<string, string> = {
  weibo: '微博',
  toutiao: '头条号',
  baijiahao: '百家号',
}

export function supportsDirectPublish(platformId: string): boolean {
  return platformId in DIRECT_PUBLISH_PLATFORMS
}

/** 从已选平台里挑出支持直接发布的那些 */
export function pickDirectPublishPlatforms(platformIds: string[]): string[] {
  return platformIds.filter(supportsDirectPublish)
}
