/**
 * 微信图床 Referer 改写规则（网络层保险）
 *
 * ## 为什么还需要这一层
 *
 * `downloadImageBlob()` 已经对每次请求显式设置了 `referrerPolicy: 'no-referrer'`，
 * 这是首选做法。但它是「逐调用点」生效的 —— 只要有一条代码路径忘了传这个选项
 * （历史遗留的 `fetch(src)`、第三方库自己发请求、页面里 CSS 背景图由浏览器发起……），
 * 就会重新拿到 2839 字节的「此图片来自微信公众平台 未经允许不可引用」占位图，
 * 而且 HTTP 状态码是 200、不是空文件，肉眼和代码都很难第一时间发现。
 *
 * 所以这里再补一层：用 declarativeNetRequest 的 session rule，把发往微信图床的
 * 请求头 `Referer` 统一改写成 `https://mp.weixin.qq.com/`。
 * 这是微信自己页面发图时用的值，实测返回真图：
 *
 * | Referer                     | 大小      | 内容   |
 * | --------------------------- | --------- | ------ |
 * | `chrome-extension://xxx/`   | 2839 B    | 占位图 |
 * | 无 Referer                  | 397954 B  | 真图   |
 * | `https://mp.weixin.qq.com/` | 397954 B  | 真图   |
 *
 * 用 session rule（`updateSessionRules`）而不是静态规则，好处是不用改 manifest、
 * 规则随浏览器会话生命周期自动清理，也不会在用户浏览器里永久留下痕迹。
 */

/** 规则 ID，固定值便于幂等更新 */
const RULE_ID = 9001

/** 微信系图床域名（含子域） */
const WEIXIN_IMAGE_DOMAINS = ['qpic.cn', 'qlogo.cn']

/**
 * 注册/更新 Referer 改写规则。
 *
 * 幂等：重复调用只是覆盖同 ID 的规则，不会叠加。
 * 失败不抛出 —— 这层是保险，注册失败时 `downloadImageBlob` 的
 * `no-referrer` 仍然生效，不该因为保险没挂上就中断同步。
 */
export async function ensureWeixinImageRefererRule(): Promise<boolean> {
  if (!chrome.declarativeNetRequest?.updateSessionRules) {
    return false
  }

  const rule: chrome.declarativeNetRequest.Rule = {
    id: RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
      requestHeaders: [
        {
          header: 'referer',
          operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
          value: 'https://mp.weixin.qq.com/',
        },
      ],
    },
    condition: {
      requestDomains: WEIXIN_IMAGE_DOMAINS,
      // 扩展 fetch 走 xmlhttprequest；页面里 <img>/CSS 背景走 image/other
      resourceTypes: [
        'xmlhttprequest',
        'image',
        'media',
        'other',
      ] as chrome.declarativeNetRequest.ResourceType[],
    },
  }

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [RULE_ID],
      addRules: [rule],
    })
    return true
  } catch (error) {
    console.warn('[Wechatsync] 微信图床 Referer 规则注册失败:', error)
    return false
  }
}
