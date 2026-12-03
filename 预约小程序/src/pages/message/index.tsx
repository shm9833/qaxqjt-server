import { Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh, useReachBottom } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import EmptyState from '../../components/EmptyState'
import {
  cacheMessage,
  getUnread,
  getUnreadTotal,
  listMessages,
  markAllRead,
  markRead,
  subscribeUnread
} from '../../services/messages'
import type { MessageItem } from '../../services/messages'
import { onRealtimeChange } from '../../services/realtime'
import { MESSAGE_CATEGORY_META, formatMessageTime, openMessagePagePath } from '../../utils/message'
import styles from './index.module.scss'

const PAGE_SIZE = 20

/** 分类 tabs：'' 表示不传 category（全部） */
const TABS: Array<{ key: string; label: string }> = [
  { key: '', label: '全部' },
  { key: 'appointment', label: '预约' },
  { key: 'order', label: '订单' },
  { key: 'refund', label: '退款' },
  { key: 'system', label: '系统' }
]

export default function MessageList() {
  const [category, setCategory] = useState('')
  const [list, setList] = useState<MessageItem[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [unread, setUnread] = useState(getUnreadTotal())
  const [marking, setMarking] = useState(false)

  // 请求序号：分类切换 / 实时刷新时丢弃过期响应，避免旧数据覆盖新列表
  const seqRef = useRef(0)
  const firstShowRef = useRef(false)
  const lastRealtimeRef = useRef(0)

  useEffect(() => subscribeUnread(setUnread), [])

  const fetchPage = async (targetPage: number, reset: boolean) => {
    if (reset) {
      setLoading(true)
      setError('')
    } else {
      setLoadingMore(true)
    }
    const current = ++seqRef.current
    try {
      const res = await listMessages({
        category: category || undefined,
        page: targetPage,
        pageSize: PAGE_SIZE
      })
      if (current !== seqRef.current) return
      setList((prev) => (reset ? res.items : [...prev, ...res.items]))
      setPage(res.meta.page || targetPage)
      setHasMore(targetPage * res.meta.pageSize < res.meta.total)
      setError('')
    } catch (err) {
      if (current !== seqRef.current) return
      if (reset) {
        setList([])
        setError((err as Error).message || '消息加载失败，请稍后重试')
      } else {
        Taro.showToast({ title: '加载更多失败，请稍后重试', icon: 'none' })
      }
    } finally {
      if (current === seqRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    void fetchPage(1, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category])

  // 回到列表（如从详情页返回）时静默刷新，已读状态与未读数及时收敛
  useDidShow(() => {
    if (!firstShowRef.current) {
      firstShowRef.current = true
      return
    }
    void fetchPage(1, true)
  })

  // 实时同步：后台推送新消息 / 其他端已读，都会推进 message 域版本
  useEffect(() => {
    const off = onRealtimeChange((domain) => {
      if (domain !== 'message') return
      const now = Date.now()
      if (now - lastRealtimeRef.current < 1500) return
      lastRealtimeRef.current = now
      // 同时拉未读汇总与首屏列表：新消息到达后红点、列表一起更新
      getUnread().catch(() => undefined)
      void fetchPage(1, true)
    })
    return () => {
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category])

  useReachBottom(() => {
    if (!hasMore || loading || loadingMore) return
    void fetchPage(page + 1, false)
  })

  usePullDownRefresh(async () => {
    await fetchPage(1, true)
    Taro.stopPullDownRefresh()
  })

  const onTab = (key: string) => {
    if (key === category) return
    setCategory(key)
    setList([])
    setHasMore(false)
  }

  const onOpen = (item: MessageItem) => {
    cacheMessage(item)
    if (!item.readAt) {
      const readAt = new Date().toISOString()
      // 先发起已读上报（不等待结果），失败也照常跳转，不阻塞用户查看内容
      markRead(item.id).catch(() => undefined)
      setList((prev) => prev.map((row) => (row.id === item.id ? { ...row, readAt } : row)))
      cacheMessage({ ...item, readAt })
    }
    const pagePath = (item.pagePath || '').trim()
    if (!pagePath) {
      Taro.navigateTo({ url: `/pages/message/detail?id=${encodeURIComponent(item.id)}` }).catch(() => undefined)
      return
    }
    openMessagePagePath(pagePath)
  }

  const onMarkAll = async () => {
    if (marking) return
    if (unread === 0) {
      Taro.showToast({ title: '暂无未读消息', icon: 'none' })
      return
    }
    setMarking(true)
    try {
      await markAllRead()
      const readAt = new Date().toISOString()
      setList((prev) => prev.map((row) => (row.readAt ? row : { ...row, readAt })))
      Taro.showToast({ title: '已全部标记为已读', icon: 'success' })
      void fetchPage(1, true)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '操作失败，请稍后重试', icon: 'none' })
    } finally {
      setMarking(false)
    }
  }

  return (
    <View className={styles.page}>
      <View className={styles.header}>
        <View className={styles.tabs}>
          {TABS.map((item) => (
            <View
              key={item.key}
              className={item.key === category ? styles.tabActive : styles.tab}
              onClick={() => onTab(item.key)}
            >
              <Text className={item.key === category ? styles.tabTextActive : styles.tabText}>{item.label}</Text>
              {item.key === category && <View className={styles.tabLine} />}
            </View>
          ))}
        </View>
        <View className={styles.markAll} onClick={onMarkAll}>
          <Text className={unread > 0 ? styles.markAllText : styles.markAllTextDisabled}>
            {marking ? '处理中…' : '全部已读'}
          </Text>
        </View>
      </View>

      {loading && list.length === 0 && <Text className={styles.tip}>正在加载消息…</Text>}

      {!loading && !!error && (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>{error}</Text>
          <View className={styles.emptyBtn} onClick={() => fetchPage(1, true)}>
            <Text className={styles.emptyBtnText}>重新加载</Text>
          </View>
        </View>
      )}

      {!loading && !error && list.length === 0 && <EmptyState text='还没有消息，剧团通知会显示在这里' />}

      {list.map((item) => {
        const meta = MESSAGE_CATEGORY_META[item.category] || MESSAGE_CATEGORY_META.system
        return (
          <View className={styles.card} key={item.id} onClick={() => onOpen(item)}>
            <View className={item.readAt ? styles.dotHidden : styles.dot} />
            <View className={styles.cardBody}>
              <View className={styles.titleRow}>
                <Text className={styles.title}>{item.title}</Text>
                <Text className={styles.time}>{formatMessageTime(item.createdAt)}</Text>
              </View>
              {!!item.body && <Text className={styles.summary}>{item.body}</Text>}
              <View className={styles.badge} style={{ color: meta.color, background: meta.bg }}>
                <Text className={styles.badgeText}>{meta.label}</Text>
              </View>
            </View>
          </View>
        )
      })}

      {loadingMore && <Text className={styles.footerTip}>加载更多…</Text>}
      {!loading && !loadingMore && list.length > 0 && !hasMore && (
        <Text className={styles.footerTip}>没有更多消息了</Text>
      )}
    </View>
  )
}
