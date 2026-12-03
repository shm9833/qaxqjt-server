import Taro from '@tarojs/taro'
import { create } from 'zustand'
import { TAB_LIST } from '../constants/tabbar'

interface TabBarState {
  activeIndex: number
  setActiveIndex: (index: number) => void
}

/** 以当前页面路由作为初始高亮，避免深链进入非首页时首帧错位 */
function initialIndex() {
  const pages = Taro.getCurrentPages()
  const route = pages[pages.length - 1]?.route ?? ''
  return Math.max(0, TAB_LIST.findIndex((item) => item.route === route))
}

export const useTabBarStore = create<TabBarState>((set) => ({
  activeIndex: initialIndex(),
  setActiveIndex: (activeIndex) => set({ activeIndex })
}))
