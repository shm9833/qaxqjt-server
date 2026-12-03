import { Text, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import CoverImage from '../../components/CoverImage'
import EmptyState from '../../components/EmptyState'
import { useTabBarSync } from '../../hooks/useTabBarSync'
import { cancelBooking, getBookingSyncInfo, getBookings } from '../../services/api'
import { onRealtimeChange } from '../../services/realtime'
import type { Booking, BookingStatus } from '../../types'
import { amountText, formatDateCN } from '../../utils/format'
import { useSmokeProbe } from '../../utils/smokeProbe'
import styles from './index.module.scss'

const TABS: { key: BookingStatus | 'all'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待确认' },
  { key: 'confirmed', label: '已确认' },
  { key: 'done', label: '已完成' }
]

// 服务端 Appointment.status 为 pending/confirmed/converted/cancelled/rejected，
// 这里同时兼容归一化后的客户端取值，避免历史缓存里残留原始值导致状态徽标空白
const STATUS_TEXT: Record<string, string> = {
  pending: '待确认',
  confirmed: '已确认',
  done: '已完成',
  converted: '已完成',
  canceled: '已取消',
  cancelled: '已取消',
  rejected: '已驳回'
}

const STATUS_CLASS: Record<string, string> = {
  pending: styles.pending,
  confirmed: styles.confirmed,
  done: styles.done,
  converted: styles.done,
  canceled: styles.canceled,
  cancelled: styles.canceled,
  rejected: styles.canceled
}

export default function Orders() {
  useTabBarSync(2)
  useSmokeProbe('pages/orders/index', ['#smoke-orders-root', '#smoke-orders-tabs'])
  const [tab, setTab] = useState<BookingStatus | 'all'>('all')
  const [list, setList] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [syncNotice, setSyncNotice] = useState('')

  // 并发/重复触发保护：同一时刻只允许一个请求在飞，实时事件再额外做节流，
  // 避免 realtime 每次版本推进都触发一次拉取而形成「每秒一次」的轮询风暴
  const inFlightRef = useRef(false)
  const queuedLoadRef = useRef<BookingStatus | 'all' | null>(null)
  const lastAutoLoadRef = useRef(0)
  const lastLoadAtRef = useRef(0)

  const load = async (status: BookingStatus | 'all', force = false) => {
    // 强制刷新发生在请求进行中时，排队补做一次，避免取消后的旧响应覆盖新状态
    if (inFlightRef.current) {
      if (force) queuedLoadRef.current = status
      return
    }
    const now = Date.now()
    // 1.5 秒内重复触发直接丢弃（实时事件、页面重渲染、定时器可能同时到达）
    if (!force && now - lastLoadAtRef.current < 1500) return
    lastLoadAtRef.current = now
    inFlightRef.current = true
    try {
      const data = await getBookings(status)
      // 已取消单据不在小程序列表展示（取消后立即消失）；后台预约管理仍全量可查，供运营追溯
      setList(data.filter(item => item.status !== 'canceled'))
      // 降级展示：状态同步不完整时给出轻提示，但照常展示本地记录，不阻塞浏览
      const info = getBookingSyncInfo()
      if (info.state === 'offline') {
        setSyncNotice('网络不可用，当前显示本地缓存的预约状态，联网后自动同步')
      } else if (info.state === 'partial' && info.unmatched > 0) {
        setSyncNotice(`有 ${info.unmatched} 条历史预约的场次已下架，状态与详情暂无法同步`)
      } else {
        setSyncNotice('')
      }
    } catch (err) {
      // 异常时收起骨架态并提示，避免一直停在「加载中…」
      Taro.showToast({ title: (err as Error).message || '加载失败，请稍后重试', icon: 'none' })
    } finally {
      inFlightRef.current = false
      setLoading(false)
      const queued = queuedLoadRef.current
      queuedLoadRef.current = null
      if (queued) void load(queued, true)
    }
  }

  useDidShow(() => {
    load(tab)
  })

  // 实时同步：后台审核 / 驳回 / 转订单、用户在其他端取消，都会推送 booking 域变更
  useEffect(() => {
    const off = onRealtimeChange((domain) => {
      if (domain !== 'booking') return
      const now = Date.now()
      if (now - lastAutoLoadRef.current < 2000) return
      lastAutoLoadRef.current = now
      load(tab)
    })
    return () => {
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  // 第三重保障：定时校验，避免实时连接中断后状态长期不更新
  useEffect(() => {
    const timer = setInterval(() => load(tab), 30 * 1000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  const onTab = (key: BookingStatus | 'all') => {
    setTab(key)
    setLoading(true)
    load(key, true)
  }

  const onCancel = (booking: Booking) => {
    Taro.showModal({
      title: '取消预约',
      content: `确定取消《${booking.playTitle}》${formatDateCN(booking.date)} ${booking.time} 的预约吗？取消后名额立即释放。`,
      confirmText: '取消预约',
      cancelText: '再想想',
      confirmColor: '#1B4B7F',
      success: async (res) => {
        if (!res.confirm) return
        try {
          await cancelBooking(booking.id)
          // 先移除当前列表项，再后台复核；记录仍可在「已取消」标签查看
          setList((current) => current.filter((item) => item.id !== booking.id))
          Taro.showToast({ title: '已取消，名额已释放', icon: 'none' })
          load(tab, true)
        } catch (err) {
          Taro.showToast({ title: (err as Error).message || '取消失败，请稍后重试', icon: 'none' })
        }
      }
    })
  }

  const onDetail = (booking: Booking) => {
    Taro.navigateTo({ url: `/pages/detail/index?id=${booking.playId}` })
  }

  return (
    <View className={styles.page} id='smoke-orders-root'>
      <View className={styles.tabs} id='smoke-orders-tabs'>
        {TABS.map((item) => (
          <View
            key={item.key}
            className={item.key === tab ? styles.tabItemActive : styles.tabItem}
            onClick={() => onTab(item.key)}
          >
            <Text className={item.key === tab ? styles.tabTextActive : styles.tabText}>{item.label}</Text>
            {item.key === tab && <View className={styles.tabLine} />}
          </View>
        ))}
      </View>

      <View className={styles.body}>
        {loading && <Text className={styles.tip}>加载中…</Text>}

        {!loading && syncNotice && (
          <View className={styles.syncNotice}>
            <Text className={styles.syncNoticeText}>{syncNotice}</Text>
          </View>
        )}

        {!loading && list.length === 0 && (
          <EmptyState
            text='这里还没有预约记录'
            actionText='去看演出'
            onAction={() => Taro.switchTab({ url: '/pages/plays/index' })}
          />
        )}

        {list.map((item) => (
          <View className={styles.card} key={item.id}>
            <View className={styles.head}>
              <CoverImage src={item.cover} className={styles.cover} mode='aspectFill' />
              <View className={styles.headBody}>
                <View className={styles.titleRow}>
                  <Text className={styles.title}>{item.playTitle}</Text>
                  <Text className={`${styles.status} ${STATUS_CLASS[item.status] || styles.pending}`}>{STATUS_TEXT[item.status] || '待确认'}</Text>
                </View>
                <Text className={styles.time}>
                  {formatDateCN(item.date)} {item.time}
                </Text>
                <Text className={styles.venue}>{item.venue}</Text>
              </View>
            </View>

            <View className={styles.info}>
              <View className={styles.infoItem}>
                <Text className={styles.infoLabel}>人数</Text>
                <Text className={styles.infoValue}>{item.count} 人</Text>
              </View>
              <View className={styles.infoItem}>
                <Text className={styles.infoLabel}>金额</Text>
                <Text className={styles.infoValue}>{amountText(item.amount)}</Text>
              </View>
              <View className={styles.infoItem}>
                <Text className={styles.infoLabel}>预约人</Text>
                <Text className={styles.infoValue}>{item.name}</Text>
              </View>
            </View>

            {item.remark && <Text className={styles.remark}>备注：{item.remark}</Text>}

            <View className={styles.foot}>
              <Text className={styles.orderNo}>单号 {item.id}</Text>
              <View className={styles.actions}>
                {(item.status === 'pending' || item.status === 'confirmed') && (
                  <View className={styles.btnGhost} onClick={() => onCancel(item)}>
                    <Text className={styles.btnGhostText}>取消预约</Text>
                  </View>
                )}
                <View className={styles.btnSolid} onClick={() => onDetail(item)}>
                  <Text className={styles.btnSolidText}>查看场次</Text>
                </View>
              </View>
            </View>
          </View>
        ))}
      </View>
    </View>
  )
}
