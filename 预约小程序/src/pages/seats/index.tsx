import { Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useRouter } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import SeatMap from '../../components/SeatMap'
import SeatMapBoundary from '../../components/SeatMap/boundary'
import { onRealtimeChange } from '../../services/realtime'
import { getSeatMap, getTicketEvent, getTicketSession, holdSeats } from '../../services/ticket'
import type { SeatLayout, TicketSeat, TicketSessionInfo, TicketTypeInfo } from '../../types/ticket'
import { moneyText, sessionTimeText } from '../../utils/ticket'
import styles from './index.module.scss'

type TicketSessionFull = TicketSessionInfo & { freeFlag: boolean; identityRequired: boolean }

const HOLD_STORAGE_KEY = 'ticket_hold_v1'
const POLL_INTERVAL = 5000

export default function SeatSelect() {
  const router = useRouter()
  const sessionId = (router.params.sessionId || '').trim()
  const eventId = (router.params.eventId || '').trim()

  const [session, setSession] = useState<TicketSessionFull | null>(null)
  const [eventTitle, setEventTitle] = useState('')
  const [layout, setLayout] = useState<SeatLayout | null>(null)
  const [seats, setSeats] = useState<TicketSeat[]>([])
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [tip, setTip] = useState('')
  const [syncedAt, setSyncedAt] = useState(0)
  const [syncWarn, setSyncWarn] = useState(false)

  const versionRef = useRef(-1)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const failCountRef = useRef(0)

  // 座位域版本变化时立即增量同步，5s 轮询仅作兜底
  useEffect(() => {
    return onRealtimeChange((domain) => {
      if (domain !== 'seat') return
      if (!sessionId) return
      getSeatMap(sessionId, versionRef.current)
        .then(applyMap)
        .catch(() => undefined)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const stopPolling = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  const applyMap = (raw: Awaited<ReturnType<typeof getSeatMap>>) => {
    // 结构校验：接口返回 null/非对象/字段类型异常时抛出，由调用方统一提示，避免静默白屏
    const data = raw as unknown as {
      version?: number
      changed?: boolean
      seats?: TicketSeat[]
      layout?: SeatLayout
    }
    if (!data || typeof data !== 'object') throw new Error('座位数据格式异常，请重新加载')
    if (data.version != null) {
      versionRef.current = Number(data.version)
    }
    if (data.seats !== undefined && data.seats !== null && !Array.isArray(data.seats)) {
      throw new Error('座位数据格式异常，请重新加载')
    }
    setSyncedAt(Date.now())
    if (data.changed === false) return
    if (Array.isArray(data.seats)) {
      setSeats(data.seats)
      const availableIds = new Set(data.seats.filter(item => item.status === 'available').map(item => item.id))
      setSelectedIds(prev => {
        const next = prev.filter(id => availableIds.has(id))
        if (next.length !== prev.length) setTip('部分座位已被他人占用，请重新选择')
        return next
      })
    }
    if (data.layout) setLayout(data.layout)
  }

  /** 增量同步：版本未变化时后端只返回 changed=false */
  const syncMap = () => {
    if (!sessionId) return
    getSeatMap(sessionId, versionRef.current)
      .then(data => {
        applyMap(data)
        failCountRef.current = 0
        setSyncWarn(false)
      })
      .catch(() => {
        // 单次失败静默（可能只是瞬时网络抖动）；连续 3 次失败才提示，避免打扰选座
        failCountRef.current += 1
        if (failCountRef.current >= 3) setSyncWarn(true)
      })
  }

  const startPolling = () => {
    stopPolling()
    timerRef.current = setInterval(syncMap, POLL_INTERVAL)
  }

  const initialLoad = () => {
    if (!sessionId) {
      setError('缺少场次参数，请返回重新选择')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    setSyncWarn(false)
    failCountRef.current = 0
    // 同步异常（如路由参数异常、服务层直接抛错）也要落到错误态，避免整页空白
    try {
      Promise.all([getSeatMap(sessionId), getTicketSession(sessionId)])
        .then(([map, sess]) => {
          setSession(sess || null)
          applyMap(map)
          setLoading(false)
          startPolling()
        })
        .catch(err => {
          setError((err as Error).message || '座位图加载失败，请稍后重试')
          setLoading(false)
        })
    } catch (err) {
      setError((err as Error).message || '座位图加载失败，请稍后重试')
      setLoading(false)
    }
    if (eventId) {
      getTicketEvent(eventId)
        .then(data => setEventTitle(data?.title || ''))
        .catch(() => setEventTitle(''))
    }
  }

  useEffect(() => {
    initialLoad()
    return () => stopPolling()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  useDidShow(() => {
    if (versionRef.current >= 0) {
      syncMap()
      startPolling()
    }
  })

  useDidHide(() => {
    stopPolling()
  })

  /** 后端锁座接口单次最多 10 座 */
  const maxSelect = 10

  const typeMap = useMemo(() => {
    const map: Record<string, TicketTypeInfo> = {}
    ;(session?.ticketTypes || []).forEach(t => {
      map[t.id] = t
    })
    return map
  }, [session])

  const seatIndex = useMemo(() => {
    const map: Record<string, TicketSeat> = {}
    seats.forEach(seat => {
      map[seat.id] = seat
    })
    return map
  }, [seats])

  const typeOfSeat = (seat: TicketSeat) => (seat.ticketTypeId ? typeMap[seat.ticketTypeId] : undefined)

  /** 每票种限购提示（混合票种时逐项展示，避免用全局最大/最小值误导用户） */
  const limitHint = useMemo(() => {
    const list = session?.ticketTypes || []
    if (!list.length) return ''
    if (list.length === 1) return `每单 ${list[0].minPerOrder}-${list[0].maxPerOrder} 张`
    return list.map(t => `${t.name} ${t.minPerOrder}-${t.maxPerOrder} 张`).join('，')
  }, [session])

  const priceOfSeat = (seat: TicketSeat) => {
    const list = session?.ticketTypes || []
    const matched = list.find(item => item.id === seat.ticketTypeId)
    if (matched) return Number(matched.price) || 0
    if (!list.length) return 0
    return Math.min(...list.map(item => Number(item.price) || 0))
  }

  const selectedSeats = useMemo(
    () => selectedIds.map(id => seatIndex[id]).filter(Boolean) as TicketSeat[],
    [selectedIds, seatIndex]
  )

  const totalAmount = useMemo(
    () => selectedSeats.reduce((sum, seat) => sum + priceOfSeat(seat), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedSeats, session]
  )

  const free = !!(session?.freeFlag)

  const toggleSeat = (seat: TicketSeat) => {
    setTip('')
    const type = typeOfSeat(seat)
    if (type && type.saleStatus === 'stopped') {
      setTip(`「${type.name}」已停售，暂不可选`)
      return
    }
    setSelectedIds(prev => {
      if (prev.includes(seat.id)) return prev.filter(id => id !== seat.id)
      if (prev.length >= maxSelect) {
        setTip(`单次最多选择 ${maxSelect} 个座位`)
        return prev
      }
      if (type) {
        // 按票种校验限购，与后端 createOrder 的 per-type 校验保持一致
        const count = prev.filter(id => seatIndex[id]?.ticketTypeId === type.id).length
        if (count + 1 > type.maxPerOrder) {
          setTip(`「${type.name}」每单最多 ${type.maxPerOrder} 张`)
          return prev
        }
      }
      return [...prev, seat.id]
    })
  }

  /** 提交前按票种校验起购/限购，避免锁座成功后在下单环节才被拒 */
  const validateSelection = () => {
    const groups: Record<string, TicketSeat[]> = {}
    selectedSeats.forEach(seat => {
      const key = seat.ticketTypeId || ''
      if (!groups[key]) groups[key] = []
      groups[key].push(seat)
    })
    const keys = Object.keys(groups)
    for (let i = 0; i < keys.length; i += 1) {
      const type = typeMap[keys[i]]
      if (!type) continue
      const list = groups[keys[i]]
      if (type.saleStatus === 'stopped') return `「${type.name}」已停售，请取消该座位`
      if (list.length < type.minPerOrder) return `「${type.name}」至少选择 ${type.minPerOrder} 张`
      if (list.length > type.maxPerOrder) return `「${type.name}」最多选择 ${type.maxPerOrder} 张`
    }
    return ''
  }

  const confirm = async () => {
    if (!selectedIds.length) {
      Taro.showToast({ title: '请先选择座位', icon: 'none' })
      return
    }
    const invalid = validateSelection()
    if (invalid) {
      Taro.showToast({ title: invalid, icon: 'none' })
      return
    }
    setSubmitting(true)
    try {
      const hold = await holdSeats(sessionId, selectedIds)
      Taro.setStorageSync(HOLD_STORAGE_KEY, {
        sessionId,
        eventId,
        eventTitle,
        holdToken: hold.holdToken,
        seatIds: hold.seatIds,
        seats: hold.seats,
        expiresAt: hold.expiresAt
      })
      stopPolling()
      Taro.navigateTo({ url: '/pages/checkout/index' })
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '锁座失败，请重试', icon: 'none' })
      syncMap()
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>正在加载票池座位…</Text>
      </View>
    )
  }

  if (error) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>{error}</Text>
        <View className={styles.retryBtn} onClick={initialLoad}>
          <Text className={styles.retryText}>重新加载</Text>
        </View>
      </View>
    )
  }

  return (
    <SeatMapBoundary
      title="选座页渲染失败"
      desc="页面遇到异常，点击下方按钮重新加载；若仍失败请返回重选场次"
      onRetry={initialLoad}
    >
      <View className={styles.page}>
      <View className={styles.header}>
        {!!eventTitle && <Text className={styles.title}>{eventTitle}</Text>}
        <Text className={styles.meta}>
          {session ? sessionTimeText(session.startAt) : '场次时间待定'}
          {session?.venue?.name ? ` · ${session.venue.name}` : ''}
        </Text>
        <View className={styles.syncRow}>
          <View className={syncedAt ? styles.syncDot : styles.syncDotIdle} />
          <Text className={styles.syncText}>
            {syncedAt ? '座位状态实时同步中，售出座位会自动置灰' : '正在连接座位服务…'}
          </Text>
        </View>
        <View className={styles.legend}>
          <View className={styles.legendItem}>
            <View className={styles.legendAvailable} />
            <Text className={styles.legendText}>可选</Text>
          </View>
          <View className={styles.legendItem}>
            <View className={styles.legendSelected} />
            <Text className={styles.legendText}>已选</Text>
          </View>
          <View className={styles.legendItem}>
            <View className={styles.legendSold} />
            <Text className={styles.legendText}>已售</Text>
          </View>
          <View className={styles.legendItem}>
            <View className={styles.legendHeld} />
            <Text className={styles.legendText}>锁定中</Text>
          </View>
        </View>
      </View>

      {!!tip && (
        <View className={styles.tipBar}>
          <Text className={styles.tipText}>{tip}</Text>
        </View>
      )}

      {syncWarn && (
        <View className={styles.warnBar} onClick={syncMap}>
          <Text className={styles.warnText}>座位状态同步中断，正在重试 · 点击立即刷新</Text>
        </View>
      )}

      <View className={styles.mapWrap}>
        <SeatMapBoundary onRetry={initialLoad}>
          <SeatMap
            layout={layout}
            seats={seats}
            selectedIds={selectedIds}
            ticketTypes={session?.ticketTypes}
            onToggle={toggleSeat}
            loading={loading}
          />
        </SeatMapBoundary>
      </View>

      <View className={styles.bar}>
        <View className={styles.barLeft}>
          <Text className={styles.barPrice}>{free ? '免费' : moneyText(totalAmount)}</Text>
          <Text className={styles.barHint}>
            已选 {selectedIds.length} 座 · {limitHint || `单次最多 ${maxSelect} 座`}
          </Text>
        </View>
        <View
          className={selectedIds.length && !submitting ? styles.barBtn : styles.barBtnDisabled}
          onClick={confirm}
        >
          <Text className={styles.barBtnText}>{submitting ? '锁座中…' : '确认选座'}</Text>
        </View>
      </View>
      </View>
    </SeatMapBoundary>
  )
}
