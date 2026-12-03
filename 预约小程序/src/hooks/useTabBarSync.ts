import { useDidShow } from '@tarojs/taro'
import { useTabBarStore } from '../stores/tabbar'

/** 每个 tab 页在 onShow 时同步底部栏高亮（微信会复用 tabBar 组件实例） */
export function useTabBarSync(index: number) {
  const setActiveIndex = useTabBarStore((state) => state.setActiveIndex)
  useDidShow(() => setActiveIndex(index))
}
