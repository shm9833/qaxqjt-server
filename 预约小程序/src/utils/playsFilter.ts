/**
 * 首页「今日有戏」的一次性筛选意图。
 * switchTab 不支持携带参数，用模块级标记在跳转后由演出页消费。
 */
let pendingTodayOnly = false

export function requestTodayOnly() {
  pendingTodayOnly = true
}

export function consumeTodayOnly(): boolean {
  const pending = pendingTodayOnly
  pendingTodayOnly = false
  return pending
}
