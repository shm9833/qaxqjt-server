import { Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import CoverImage from '../../components/CoverImage'
import { assetUrl } from '../../services/http'
import { listMyTicketOrders } from '../../services/ticket'
import type { MyTicketOrder, TicketOrderStatus } from '../../types/ticket'
import { moneyText, orderStatusText, sessionTimeText, TYPE_META } from '../../utils/ticket'
import styles from './index.module.scss'

type StatusFilter = 'all' | 'pending_payment' | 'issued' | 'checked_in' | 'cancelled'

const FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'pending_payment', label: '待支付' },
  { key: 'issued', label: '已出票' },
  { key: 'checked_in', label: '已核销' },
  { key: 'cancelled', label: '已取消' }
]

function matchFilter(status: TicketOrderStatus, filter: StatusFilter) {
  if (filter === 'all') return true
  if (filter === 'issued') return status === 'issued' || status === 'paid'
  if (filter === 'cancelled') return status === 'cancelled' || status === 'expired' || status === 'refunded'
  return status === filter
}

export default function MyTickets() {
  const [phone, setPhone] = useState('')
  const [appliedPhone, setAppliedPhone] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [orders, setOrders] = useState<MyTicketOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const loadedRef = useRef(false)

  /** 按微信登录身份加载名下票券；phone 仅作附加筛选 */
  const fetchOrders = (targetPhone: string, silent = false) => {
    if (!silent) {
      setLoading(true)
      setError('')
    }
    return listMyTicketOrders(targetPhone || undefined)
      .then(list => {
        setOrders(Array.isArray(list) ? list : [])
        setError('')
      })
      .catch(err => {
        setOrders([])
        setError((err as Error).message || '票券加载失败，请稍后重试')
      })
      .finally(() => {
        loadedRef.current = true
        setLoading(false)
      })
  }

  useEffect(() => {
    fetchOrders('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useDidShow(() => {
    if (loadedRef.current) fetchOrders(appliedPhone, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })

  usePullDownRefresh(() => {
    fetchOrders(appliedPhone).finally(() => Taro.stopPullDownRefresh())
  })

  const query = () => {
    const value = phone.trim()
    if (value && !/^1[3-9]\d{9}$/.test(value)) {
      Taro.showToast({ title: '请输入正确的手机号', icon: 'none' })
      return
    }
    if (!value) {
      // 未填写手机号时点击“筛选”：给出明确反馈，而不是无反应
      if (appliedPhone) {
        setAppliedPhone('')
        setFilter('all')
        fetchOrders('')
        Taro.showToast({ title: '已切换为全部票券', icon: 'none' })
        return
      }
      if (loading) return
      if (orders.length === 0) {
        Taro.showToast({ title: '当前没有票券可筛选，可先浏览演出', icon: 'none' })
        return
      }
      setFilter('all')
      Taro.showToast({ title: '当前已展示全部票券', icon: 'none' })
      return
    }
    setAppliedPhone(value)
    setFilter('all')
    fetchOrders(value)
  }

  const showAll = () => {
    setAppliedPhone('')
    setPhone('')
    setFilter('all')
    fetchOrders('')
  }

  const filtered = useMemo(() => orders.filter(item => matchFilter(item.status, filter)), [orders, filter])

  const goOrder = (orderNo: string) => {
    const tel = appliedPhone.trim()
    Taro.navigateTo({
      url: `/pages/eticket/index?orderNo=${orderNo}${tel ? `&phone=${encodeURIComponent(tel)}` : ''}`
    })
  }

  return (
    <View className={styles.page}>
      <View className={styles.searchCard}>
        <Text className={styles.searchTitle}>我的票夹</Text>
        <Text className={styles.searchHint}>已按微信登录身份展示名下票券；填写取票手机号可进一步筛选</Text>
        <View className={styles.searchRow}>
          <Input
            className={styles.input}
            value={phone}
            type='number'
            maxlength={11}
            placeholder='选填：取票手机号'
            placeholderClass={styles.placeholder}
            onInput={e => setPhone(e.detail.value)}
            onConfirm={query}
          />
          <View className={styles.searchBtn} onClick={query}>
            <Text className={styles.searchBtnText}>筛选</Text>
          </View>
        </View>
        {!!appliedPhone && (
          <Text className={styles.changePhone} onClick={showAll}>
            查看全部票券
          </Text>
        )}
      </View>

      {!loading && !error && orders.length > 0 && (
        <View className={styles.filters}>
          {FILTERS.map(item => (
            <View
              key={item.key}
              className={filter === item.key ? styles.filterActive : styles.filter}
              onClick={() => setFilter(item.key)}
            >
              <Text className={filter === item.key ? styles.filterTextActive : styles.filterText}>{item.label}</Text>
            </View>
          ))}
        </View>
      )}

      {loading && <Text className={styles.tip}>正在加载票券…</Text>}

      {!loading && !!error && (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>{error}</Text>
          <View className={styles.emptyBtn} onClick={() => fetchOrders(appliedPhone)}>
            <Text className={styles.emptyBtnText}>重新加载</Text>
          </View>
        </View>
      )}

      {!loading && !error && orders.length === 0 && (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>
            {appliedPhone ? '该手机号下暂无订单，可切换查看全部票券' : '还没有可展示的订单，去选一场好戏吧'}
          </Text>
          <View className={styles.emptyBtn} onClick={() => Taro.navigateTo({ url: '/pages/tickets/index' })}>
            <Text className={styles.emptyBtnText}>浏览演出</Text>
          </View>
        </View>
      )}

      {!loading && !error && orders.length > 0 && filtered.length === 0 && (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>当前筛选条件下暂无订单</Text>
          <View className={styles.emptyBtn} onClick={() => setFilter('all')}>
            <Text className={styles.emptyBtnText}>查看全部状态</Text>
          </View>
        </View>
      )}

      {filtered.map(item => {
        const meta = TYPE_META[item.orderType] || TYPE_META.commercial
        return (
          <View className={styles.card} key={item.orderNo} onClick={() => goOrder(item.orderNo)}>
            {item.posterUrl ? (
              <CoverImage src={assetUrl(item.posterUrl)} className={styles.cover} mode='aspectFill' />
            ) : (
              <View className={styles.coverFallback}>
                <Text className={styles.coverFallbackText}>{meta.short}</Text>
              </View>
            )}
            <View className={styles.body}>
              <View className={styles.titleRow}>
                <Text className={styles.title}>{item.title}</Text>
                <Text className={styles.status}>{orderStatusText(item.status)}</Text>
              </View>
              <View className={styles.badgeRow}>
                <View className={styles.badge} style={{ color: meta.color, background: meta.bg }}>
                  <Text className={styles.badgeText}>{item.typeLabel || meta.label}</Text>
                </View>
                {item.freeFlag && <Text className={styles.freeTag}>公益免费</Text>}
              </View>
              {!!item.startAt && <Text className={styles.meta}>{sessionTimeText(item.startAt)}</Text>}
              {!!item.venueName && <Text className={styles.meta}>{item.venueName}</Text>}
              {!!item.seatLabels && (
                <Text className={styles.seats}>
                  {item.seatLabels} · {item.quantity} 张
                </Text>
              )}
              <View className={styles.footRow}>
                <Text className={styles.amount}>
                  {item.paidAmount > 0 ? moneyText(item.paidAmount) : item.freeFlag ? '免费' : moneyText(item.payableAmount)}
                </Text>
                <Text className={styles.detail}>查看电子票 〉</Text>
              </View>
            </View>
          </View>
        )
      })}

      <View className={styles.footerTip}>
        <Text className={styles.footerText}>如遇订单异常，请联系剧场工作人员协助处理</Text>
      </View>
    </View>
  )
}
