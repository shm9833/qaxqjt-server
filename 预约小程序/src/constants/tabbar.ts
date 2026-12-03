/** 底部 tabBar 配置：route 与 app.config.ts 的 pagePath 保持一致（不带前导斜杠） */
export interface TabItem {
  route: string
  text: string
  /** 图标键名，见 components/TabBar 内的 ICONS 映射 */
  icon: string
}

export const TAB_LIST: TabItem[] = [
  { route: 'pages/home/index', text: '首页', icon: 'home' },
  { route: 'pages/plays/index', text: '演出', icon: 'plays' },
  { route: 'pages/orders/index', text: '预约', icon: 'orders' },
  { route: 'pages/mine/index', text: '我的', icon: 'mine' }
]

/** 需要展示角标的 tab 下标（预约） */
export const BADGE_TAB_INDEX = 2
