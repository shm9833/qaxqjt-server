import { Input, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh, useReachBottom } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import EmptyState from '../../components/EmptyState'
import PlayCard from '../../components/PlayCard'
import { categories } from '../../data/plays'
import { useTabBarSync } from '../../hooks/useTabBarSync'
import { getPlays } from '../../services/api'
import { onRealtimeChange } from '../../services/realtime'
import type { Play } from '../../types'
import { todayStr } from '../../utils/format'
import { consumeTodayOnly } from '../../utils/playsFilter'
import { useSmokeProbe } from '../../utils/smokeProbe'
import styles from './index.module.scss'

const PAGE_SIZE = 6

export default function Plays() {
  useTabBarSync(1)
  useSmokeProbe('pages/plays/index', ['#smoke-plays-root', '#smoke-plays-summary', '#smoke-plays-item'])
  const [category, setCategory] = useState('全部')
  const [keyword, setKeyword] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [todayOnly, setTodayOnly] = useState(false)
  const [list, setList] = useState<Play[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 请求序号：只有最后一次请求的结果可以落地，避免快速切换筛选时旧数据覆盖新数据
  const seq = useRef(0)

  const fetchPage = async (targetPage: number, reset: boolean) => {
    const current = ++seq.current
    if (reset) setLoading(true)
    try {
      const res = await getPlays({
        category,
        keyword,
        date: todayOnly ? todayStr() : undefined,
        page: targetPage,
        pageSize: PAGE_SIZE
      })
      if (current !== seq.current) return
      setList((prev) => {
        if (reset) return res.list
        const seen = new Set(prev.map((p) => p.id))
        return [...prev, ...res.list.filter((p) => !seen.has(p.id))]
      })
      setTotal(res.total)
      setHasMore(res.hasMore)
      setPage(targetPage)
      setLoadError(false)
    } catch {
      if (current !== seq.current) return
      if (reset) {
        setList([])
        setTotal(0)
        setHasMore(false)
        setLoadError(true)
      }
      Taro.showToast({ title: '加载失败，请下拉重试', icon: 'none' })
    } finally {
      if (current === seq.current) setLoading(false)
    }
  }

  useEffect(() => {
    fetchPage(1, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, keyword, todayOnly])

  // 后台发布/下架剧目、调整排期后，实时刷新列表
  useEffect(() => {
    return onRealtimeChange((domain) => {
      if (domain === 'catalog' || domain === 'schedule') fetchPage(1, true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, keyword, todayOnly])

  // 首页「今日有戏」跳转过来时，启用当天筛选；其余情况每次切回都刷新余票
  useDidShow(() => {
    const needToday = consumeTodayOnly()
    if (needToday) {
      const changed = category !== '全部' || keyword !== '' || !todayOnly
      setCategory('全部')
      setKeyword('')
      setSearchInput('')
      setTodayOnly(true)
      // 筛选状态没变化时不会触发上面的 effect，这里补一次刷新
      if (!changed) fetchPage(1, true)
      return
    }
    fetchPage(1, true)
  })

  // 卸载时清理搜索防抖定时器
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  useReachBottom(() => {
    if (!hasMore || loading) return
    fetchPage(page + 1, false)
  })

  usePullDownRefresh(async () => {
    await fetchPage(1, true)
    Taro.stopPullDownRefresh()
  })

  const onInput = (value: string) => {
    setSearchInput(value)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setKeyword(value), 300)
  }

  const clearFilters = () => {
    if (timer.current) clearTimeout(timer.current)
    setCategory('全部')
    setKeyword('')
    setSearchInput('')
    setTodayOnly(false)
  }

  return (
    <View className={styles.page} id='smoke-plays-root'>
      <View className={styles.header}>
        <View className={styles.searchBox}>
          <Text className={styles.searchIcon}>⌕</Text>
          <Input
            className={styles.searchInput}
            value={searchInput}
            placeholder='搜剧目名、题材，如：火焰驹'
            placeholderClass={styles.placeholder}
            confirmType='search'
            onInput={(e) => onInput(e.detail.value)}
            onConfirm={() => {
              if (timer.current) clearTimeout(timer.current)
              setKeyword(searchInput)
            }}
          />
        </View>
        <ScrollView className={styles.tabs} scrollX enableFlex>
          {categories.map((item) => (
            <View
              key={item}
              className={item === category ? styles.tabActive : styles.tab}
              onClick={() => setCategory(item)}
            >
              <Text className={item === category ? styles.tabTextActive : styles.tabText}>{item}</Text>
            </View>
          ))}
        </ScrollView>
      </View>

      <View className={styles.body}>
        <View className={styles.summary} id='smoke-plays-summary'>
          <Text className={styles.summaryText}>共 {total} 部剧目</Text>
          {category !== '全部' && <Text className={styles.summaryTag}>{category}</Text>}
          {todayOnly && (
            <Text className={styles.summaryTag} onClick={() => setTodayOnly(false)}>
              今日演出 ✕
            </Text>
          )}
        </View>

        {loading && <Text className={styles.tip}>加载中…</Text>}

        {!loading && list.length === 0 && (
          <EmptyState
            text={loadError ? '加载失败，请检查网络后重试' : '没有找到相关剧目'}
            actionText={loadError ? '重新加载' : '清空筛选'}
            onAction={loadError ? () => fetchPage(1, true) : clearFilters}
          />
        )}

        {list.map((play) => (
          <PlayCard
            key={play.id}
            play={play}
            onClick={() => Taro.navigateTo({ url: `/pages/detail/index?id=${play.id}` })}
          />
        ))}

        {!loading && list.length > 0 && (
          <Text className={styles.more} id='smoke-plays-item'>{hasMore ? '上滑加载更多' : '— 已经到底了 —'}</Text>
        )}
      </View>
    </View>
  )
}
