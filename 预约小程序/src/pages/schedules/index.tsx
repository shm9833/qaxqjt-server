import { Input, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import EmptyState from '../../components/EmptyState'
import { getAllPlays, invalidateCatalog } from '../../services/api'
import { onRealtimeChange } from '../../services/realtime'
import type { Play, Session } from '../../types'
import { isSessionBookable, isSessionPast, remainingOf } from '../../utils/booking'
import { formatDateCN, relativeDay } from '../../utils/format'
import styles from './index.module.scss'

type TabKey = 'all' | 'open' | 'full'
type SlotKind = 'open' | 'full' | 'closed'

interface SlotRow {
  key: string
  date: string
  time: string
  playId: string
  playTitle: string
  venue: string
  session: Session
  bookable: boolean
  kind: SlotKind
  statusTag: string
  capacityKnown: boolean
}

interface DateGroup {
  date: string
  label: string
  week: string
  rows: SlotRow[]
}

const TABS: { key: TabKey; label: string }[] = [
  { key: 'all', label: '全部档期' },
  { key: 'open', label: '可预约' },
  { key: 'full', label: '已满 / 停售' }
]

/** 把剧目下的场次打平成档期条目，并派生可预约状态（与后端票池口径一致） */
function buildRows(plays: Play[]): SlotRow[] {
  const rows: SlotRow[] = []
  plays.forEach((play) => {
    play.sessions.forEach((session) => {
      // 已开演档期不再进入可选列表
      if (isSessionPast(session)) return
      const bookable = isSessionBookable(session)
      const remaining = remainingOf(session)
      let kind: SlotKind = 'open'
      let statusTag = session.capacityKnown ? `余 ${remaining}` : '可预约'
      if (!bookable) {
        if (session.status === 'closed') {
          kind = 'closed'
          statusTag = '已停售'
        } else {
          kind = 'full'
          statusTag = '已约满'
        }
      } else if (session.capacityKnown && remaining <= 10) {
        statusTag = `仅剩 ${remaining}`
      }
      rows.push({
        key: session.id,
        date: session.date,
        time: session.time,
        playId: play.id,
        playTitle: play.title,
        venue: session.venue || play.venue,
        session,
        bookable,
        kind,
        statusTag,
        capacityKnown: !!session.capacityKnown
      })
    })
  })
  rows.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
  return rows
}

function groupByDate(rows: SlotRow[]): DateGroup[] {
  const map = new Map<string, SlotRow[]>()
  rows.forEach((row) => {
    const list = map.get(row.date)
    if (list) list.push(row)
    else map.set(row.date, [row])
  })
  return [...map.entries()].map(([date, list]) => ({
    date,
    label: relativeDay(date),
    week: formatDateCN(date),
    rows: list
  }))
}

export default function Schedules() {
  const [plays, setPlays] = useState<Play[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [tab, setTab] = useState<TabKey>('all')
  const [selectedDate, setSelectedDate] = useState('all')
  const [keyword, setKeyword] = useState('')
  const shownRef = useRef(false)

  // silent=true 用于实时事件/定时校验触发的静默刷新，避免闪屏
  const load = async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setLoadError('')
    }
    try {
      const data = await getAllPlays()
      setPlays(data)
    } catch (err) {
      if (!silent) setLoadError((err as Error).message || '档期加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 实时同步：后台改档期 / 票池，或任一端新增、取消预约时，立即重拉最新余量
  useEffect(() => {
    const off = onRealtimeChange((domain) => {
      if (domain === 'catalog' || domain === 'schedule' || domain === 'booking') {
        invalidateCatalog()
        load(true)
      }
    })
    return () => {
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 第三重保障：定时校验，防止长连接异常时余量长期停留旧值
  useEffect(() => {
    const timer = setInterval(() => {
      load(true)
    }, 30 * 1000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 从详情页返回时刷新（预约成功后余量已变化）
  useDidShow(() => {
    if (!shownRef.current) {
      shownRef.current = true
      return
    }
    load(true)
  })

  usePullDownRefresh(() => {
    load().finally(() => Taro.stopPullDownRefresh())
  })

  const rows = useMemo(() => buildRows(plays), [plays])
  const openCount = useMemo(() => rows.filter((r) => r.bookable).length, [rows])

  // 日期选择：抽取全部可选日期，默认「全部日期」
  const dateOptions = useMemo(() => {
    const map = new Map<string, number>()
    rows.forEach((row) => {
      map.set(row.date, (map.get(row.date) || 0) + 1)
    })
    return [...map.entries()].map(([date, count]) => ({
      date,
      label: relativeDay(date),
      week: formatDateCN(date).split(' ').pop() || '',
      count
    }))
  }, [rows])

  const filtered = useMemo(() => {
    const kw = keyword.trim()
    return rows.filter((row) => {
      if (selectedDate !== 'all' && row.date !== selectedDate) return false
      if (tab === 'open' && !row.bookable) return false
      if (tab === 'full' && row.bookable) return false
      if (!kw) return true
      return row.playTitle.includes(kw) || row.venue.includes(kw)
    })
  }, [rows, tab, keyword, selectedDate])

  const groups = useMemo(() => groupByDate(filtered), [filtered])

  const onBook = (row: SlotRow) => {
    if (!row.bookable) {
      const tip =
        row.session.status === 'closed'
          ? '该档期已停售'
          : remainingOf(row.session) <= 0
            ? '该档期已约满，请选择其他档期'
            : '该档期暂不可预约'
      Taro.showToast({ title: tip, icon: 'none' })
      return
    }
    Taro.navigateTo({
      url: `/pages/detail/index?id=${row.playId}&sessionId=${row.key}`
    })
  }

  return (
    <View className={styles.page}>
      <View className={styles.hero}>
        <Text className={styles.heroTitle}>档期预约</Text>
        <Text className={styles.heroSub}>按日期挑选场次 · 余量三端实时同步</Text>
        <View className={styles.heroStats}>
          <View className={styles.stat}>
            <Text className={styles.statNum}>{openCount}</Text>
            <Text className={styles.statLabel}>可预约</Text>
          </View>
          <View className={styles.statDivider} />
          <View className={styles.stat}>
            <Text className={styles.statNum}>{rows.length}</Text>
            <Text className={styles.statLabel}>全部档期</Text>
          </View>
        </View>
      </View>

      <View className={styles.toolbar}>
        <View className={styles.searchBox}>
          <Text className={styles.searchIcon}>🔍</Text>
          <Input
            className={styles.searchInput}
            value={keyword}
            placeholder='搜索剧目 / 场馆'
            placeholderClass={styles.placeholder}
            onInput={(e) => setKeyword(e.detail.value)}
          />
          {keyword ? (
            <Text className={styles.searchClear} onClick={() => setKeyword('')}>
              ✕
            </Text>
          ) : null}
        </View>
        <View className={styles.tabs}>
          {TABS.map((item) => (
            <View
              key={item.key}
              className={item.key === tab ? styles.tabActive : styles.tab}
              onClick={() => setTab(item.key)}
            >
              <Text className={item.key === tab ? styles.tabTextActive : styles.tabText}>{item.label}</Text>
            </View>
          ))}
        </View>
        <ScrollView scrollX className={styles.dateBar} showScrollbar={false}>
          <View
            className={selectedDate === 'all' ? styles.dateChipActive : styles.dateChip}
            onClick={() => setSelectedDate('all')}
          >
            <Text className={selectedDate === 'all' ? styles.dateTextActive : styles.dateText}>全部日期</Text>
          </View>
          {dateOptions.map((opt) => (
            <View
              key={opt.date}
              className={selectedDate === opt.date ? styles.dateChipActive : styles.dateChip}
              onClick={() => setSelectedDate(opt.date)}
            >
              <Text className={selectedDate === opt.date ? styles.dateTextActive : styles.dateText}>
                {opt.label}
              </Text>
              <Text
                className={selectedDate === opt.date ? styles.dateWeekActive : styles.dateWeek}
              >
                {opt.week} · {opt.count}场
              </Text>
            </View>
          ))}
        </ScrollView>
      </View>

      <View className={styles.body}>
        {loading && <Text className={styles.tip}>正在同步档期…</Text>}

        {!loading && loadError && (
          <EmptyState text={loadError} actionText='重新加载' onAction={() => load()} />
        )}

        {!loading && !loadError && groups.length === 0 && (
          <EmptyState
            text={keyword ? '没有匹配的档期' : '暂无开放中的档期，敬请期待'}
            actionText={keyword ? '清空搜索' : '去看剧目'}
            onAction={() => (keyword ? setKeyword('') : Taro.switchTab({ url: '/pages/plays/index' }))}
          />
        )}

        {!loading &&
          !loadError &&
          groups.map((group) => (
            <View className={styles.group} key={group.date}>
              <View className={styles.groupHead}>
                <Text className={styles.groupLabel}>{group.label}</Text>
                <Text className={styles.groupWeek}>{group.week}</Text>
                <Text className={styles.groupCount}>{group.rows.length} 场</Text>
              </View>
              {group.rows.map((row) => (
                <View className={styles.slot} key={row.key} onClick={() => onBook(row)}>
                  <View className={styles.timeCol}>
                    <Text className={styles.time}>{row.time}</Text>
                    <Text className={styles.timeUnit}>开演</Text>
                  </View>
                  <View className={styles.slotBody}>
                    <Text className={styles.slotTitle}>{row.playTitle}</Text>
                    <Text className={styles.slotMeta}>{row.venue || '剧场待定'}</Text>
                    <View className={styles.slotTags}>
                      <Text className={`${styles.tag} ${styles[row.kind]}`}>{row.statusTag}</Text>
                      {row.session.statusText ? (
                        <Text className={styles.tagGhost}>{row.session.statusText}</Text>
                      ) : null}
                    </View>
                  </View>
                  <View
                    className={row.bookable ? styles.btn : styles.btnDisabled}
                    onClick={(e) => {
                      e.stopPropagation()
                      onBook(row)
                    }}
                  >
                    <Text className={row.bookable ? styles.btnText : styles.btnTextDisabled}>
                      {row.bookable ? '预约' : '不可约'}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          ))}
      </View>
    </View>
  )
}
