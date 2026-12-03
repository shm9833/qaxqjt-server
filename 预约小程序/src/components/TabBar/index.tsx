import { Image, Text, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useState } from 'react'
import homeActiveIcon from '../../assets/tabbar/home-selected.png'
import homeIcon from '../../assets/tabbar/home.png'
import mineActiveIcon from '../../assets/tabbar/mine-selected.png'
import mineIcon from '../../assets/tabbar/mine.png'
import ordersActiveIcon from '../../assets/tabbar/orders-selected.png'
import ordersIcon from '../../assets/tabbar/orders.png'
import playsActiveIcon from '../../assets/tabbar/plays-selected.png'
import playsIcon from '../../assets/tabbar/plays.png'
import { BADGE_TAB_INDEX, TAB_LIST } from '../../constants/tabbar'
import { readBookings, subscribeBookings } from '../../services/api'
import { useTabBarStore } from '../../stores/tabbar'
import styles from './index.module.scss'

const ICONS: Record<string, [string, string]> = {
  home: [homeIcon, homeActiveIcon],
  plays: [playsIcon, playsActiveIcon],
  orders: [ordersIcon, ordersActiveIcon],
  mine: [mineIcon, mineActiveIcon]
}

/**
 * 自定义底部 tabBar
 * 高亮态存于全局 store：切换 tab 时即时反馈，各 tab 页在 onShow 时校正
 */
export default function TabBar() {
  const active = useTabBarStore((state) => state.activeIndex)
  const setActiveIndex = useTabBarStore((state) => state.setActiveIndex)
  const [pending, setPending] = useState(0)

  // 角标：本机待确认预约数量；预约 / 取消 / 后台状态同步后即时刷新
  useEffect(() => {
    const refresh = () => setPending(readBookings().filter((item) => item.status === 'pending').length)
    refresh()
    const unsubscribe = subscribeBookings(refresh)
    return () => {
      unsubscribe()
    }
  }, [active])

  // 每次切页时校正一次（自定义 tabBar 实例常驻，切页后可能已错过变更事件）
  useDidShow(() => {
    setPending(readBookings().filter((item) => item.status === 'pending').length)
  })

  const onTap = (index: number) => {
    const item = TAB_LIST[index]
    if (index === active) {
      // 重复点击当前 tab：回到页面顶部
      Taro.pageScrollTo({ scrollTop: 0, duration: 200 })
      return
    }
    setActiveIndex(index)
    Taro.switchTab({ url: `/${item.route}` })
  }

  return (
    <View className={styles.tabbar}>
      {TAB_LIST.map((item, index) => {
        const [icon, activeIcon] = ICONS[item.icon]
        const isActive = index === active
        return (
          <View key={item.route} className={styles.item} onClick={() => onTap(index)}>
            <View className={styles.iconWrap}>
              <Image className={styles.icon} src={isActive ? activeIcon : icon} mode='aspectFit' />
              {index === BADGE_TAB_INDEX && pending > 0 && (
                <Text className={styles.badge}>{pending > 99 ? '99+' : pending}</Text>
              )}
            </View>
            <Text className={isActive ? styles.textActive : styles.text}>{item.text}</Text>
          </View>
        )
      })}
    </View>
  )
}
