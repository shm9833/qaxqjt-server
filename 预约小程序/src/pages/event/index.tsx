import { ScrollView, Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useEffect, useMemo, useState } from 'react'
import CoverImage from '../../components/CoverImage'
import { assetUrl } from '../../services/http'
import { getTicketEvent, getTicketVenue } from '../../services/ticket'
import type { TicketEventDetail, TicketSessionInfo, TicketVenueDetail } from '../../types/ticket'
import { moneyText, sessionTimeText, TYPE_META } from '../../utils/ticket'
import { parseVenueCoordinate } from '../../utils/location'
import styles from './index.module.scss'

const SESSION_STATUS_TEXT: Record<TicketSessionInfo['status'], string> = {
  onsale: '售票中',
  closed: '已停售',
  cancelled: '已取消',
  finished: '已结束'
}

export default function EventDetail() {
  const router = useRouter()
  const eventId = (router.params.id || '').trim()

  const [detail, setDetail] = useState<TicketEventDetail | null>(null)
  const [sessionId, setSessionId] = useState('')
  const [venue, setVenue] = useState<TicketVenueDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [venueLoading, setVenueLoading] = useState(false)
  const [error, setError] = useState('')

  const load = () => {
    if (!eventId) {
      setError('缺少演出参数，请返回列表重新进入')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    getTicketEvent(eventId)
      .then(data => {
        setDetail(data)
        const sessions = Array.isArray(data?.sessions) ? data.sessions : []
        const preferred = sessions.find(s => s.status === 'onsale' && s.availableSeats > 0) || sessions[0]
        setSessionId(preferred ? preferred.id : '')
        setLoading(false)
      })
      .catch(err => {
        setDetail(null)
        setError((err as Error).message || '演出详情加载失败，请稍后重试')
        setLoading(false)
      })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId])

  const session = useMemo<TicketSessionInfo | null>(() => {
    if (!detail?.sessions) return null
    return detail.sessions.find(item => item.id === sessionId) || null
  }, [detail, sessionId])

  const venueId = session?.venue?.id || ''
  useEffect(() => {
    if (!venueId) {
      setVenue(null)
      return
    }
    let alive = true
    setVenueLoading(true)
    getTicketVenue(venueId)
      .then(data => {
        if (alive) setVenue(data)
      })
      .catch(() => {
        if (alive) setVenue(null)
      })
      .finally(() => {
        if (alive) setVenueLoading(false)
      })
    return () => {
      alive = false
    }
  }, [venueId])

  const meta = detail ? TYPE_META[detail.type] || TYPE_META.commercial : TYPE_META.commercial

  const minPrice = useMemo(() => {
    if (!session || !session.ticketTypes.length) return null
    return Math.min(...session.ticketTypes.map(item => Number(item.price) || 0))
  }, [session])

  const free = !!(detail?.freeFlag || (session && minPrice === 0))

  const priceLabel = () => {
    if (free) return '免费'
    if (minPrice == null) return '待定'
    return moneyText(minPrice)
  }

  const locationPoint = useMemo(() => {
    const source = venue || session?.venue
    return source ? parseVenueCoordinate(source) : null
  }, [venue, session])

  const openLocation = () => {
    if (!locationPoint) {
      copyAddress()
      return
    }
    Taro.openLocation({
      latitude: locationPoint.latitude,
      longitude: locationPoint.longitude,
      name: venue?.name || session?.venue?.name || '',
      address: venue?.address || session?.venue?.address || '',
      scale: 18
    }).catch(() => {
      Taro.showModal({
        title: '无法打开地图',
        content: '可能是当前设备未安装可用的地图应用，是否复制场馆地址？',
        confirmText: '复制地址',
        cancelText: '取消'
      })
        .then(res => {
          if (res.confirm) copyAddress()
        })
        .catch(() => copyAddress())
    })
  }

  const copyAddress = () => {
    const address = venue?.address || session?.venue?.address || ''
    if (!address) {
      Taro.showToast({ title: '暂无地址信息', icon: 'none' })
      return
    }
    Taro.setClipboardData({ data: address })
      .then(() => Taro.showToast({ title: '地址已复制', icon: 'none' }))
  }

  const goSeats = () => {
    if (!session) {
      Taro.showToast({ title: '请先选择场次', icon: 'none' })
      return
    }
    if (session.status !== 'onsale') {
      Taro.showToast({ title: `该场次${SESSION_STATUS_TEXT[session.status]}`, icon: 'none' })
      return
    }
    if (session.availableSeats <= 0) {
      Taro.showToast({ title: '该场次已售罄', icon: 'none' })
      return
    }
    Taro.navigateTo({
      url: `/pages/seats/index?sessionId=${session.id}&eventId=${eventId}`
    })
  }

  const goVenue = () => {
    if (!venueId) return
    Taro.navigateTo({ url: `/pages/venue/index?id=${venueId}` })
  }

  if (loading) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>正在加载演出详情…</Text>
      </View>
    )
  }

  if (error || !detail) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>{error || '演出不存在或已下架'}</Text>
        <View className={styles.retryBtn} onClick={load}>
          <Text className={styles.retryText}>重新加载</Text>
        </View>
      </View>
    )
  }

  return (
    <View className={styles.page}>
      <View className={styles.hero}>
        {detail.posterUrl ? (
          <CoverImage src={assetUrl(detail.posterUrl)} className={styles.poster} mode='aspectFill' />
        ) : (
          <View className={styles.posterFallback}>
            <Text className={styles.posterFallbackText}>{meta.short}</Text>
          </View>
        )}
        <View className={styles.heroMask}>
          <View className={styles.typeBadge} style={{ color: meta.color, background: meta.bg }}>
            <Text className={styles.typeBadgeText}>{detail.typeLabel || meta.label}</Text>
          </View>
          <Text className={styles.title}>{detail.title}</Text>
          {!!detail.subtitle && <Text className={styles.subtitle}>{detail.subtitle}</Text>}
          {!!detail.organizer && <Text className={styles.organizer}>主办：{detail.organizer}</Text>}
        </View>
      </View>

      {detail.identityRequired && (
        <View className={styles.notice}>
          <Text className={styles.noticeTitle}>公益性演出 · 实名免费预约</Text>
          <Text className={styles.noticeText}>
            本场为公益惠民演出，免费预约但一人一座，入场需核验本人身份证，请如实填写取票人信息。
          </Text>
        </View>
      )}

      <View className={styles.card}>
        <Text className={styles.cardTitle}>选择场次</Text>
        {detail.sessions.length === 0 && <Text className={styles.tip}>暂未开放场次，敬请期待</Text>}
        {detail.sessions.length > 0 && (
          <ScrollView className={styles.sessionScroll} scrollX enhanced showScrollbar={false}>
            <View className={styles.sessionLine}>
              {detail.sessions.map(item => {
                const active = item.id === sessionId
                return (
                  <View
                    key={item.id}
                    className={active ? styles.sessionItemActive : styles.sessionItem}
                    onClick={() => setSessionId(item.id)}
                  >
                    <Text className={active ? styles.sessionTimeActive : styles.sessionTime}>
                      {sessionTimeText(item.startAt)}
                    </Text>
                    <Text className={active ? styles.sessionMetaActive : styles.sessionMeta}>
                      {SESSION_STATUS_TEXT[item.status]} · 余 {item.availableSeats}
                    </Text>
                  </View>
                )
              })}
            </View>
          </ScrollView>
        )}
      </View>

      {session && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>票种与价格</Text>
          {session.ticketTypes.length === 0 && <Text className={styles.tip}>暂未配置票种</Text>}
          {session.ticketTypes.map(ticket => (
            <View className={styles.ticketRow} key={ticket.id}>
              <View className={styles.ticketBody}>
                <Text className={styles.ticketName}>{ticket.name}</Text>
                {!!ticket.description && <Text className={styles.ticketDesc}>{ticket.description}</Text>}
                <Text className={styles.ticketLimit}>
                  每单 {ticket.minPerOrder}-{ticket.maxPerOrder} 张 · 余 {ticket.remaining}
                </Text>
              </View>
              <Text className={styles.ticketPrice}>{ticket.price > 0 ? moneyText(ticket.price) : '免费'}</Text>
            </View>
          ))}
        </View>
      )}

      <View className={styles.card}>
        <View className={styles.cardHead}>
          <Text className={styles.cardTitle}>演出地点</Text>
          {!!venueId && (
            <Text className={styles.cardMore} onClick={goVenue}>
              场地详情 〉
            </Text>
          )}
        </View>
        {session?.venue ? (
          <>
            <Text className={styles.venueName}>{session.venue.name}</Text>
            <Text className={styles.venueAddress}>{session.venue.address || '地址待补充'}</Text>
            <View className={styles.venueActions}>
              <View className={styles.venueBtn} onClick={openLocation}>
                <Text className={styles.venueBtnText}>
                  {locationPoint ? '导航前往' : '复制地址'}
                </Text>
              </View>
              <View className={styles.venueBtnGhost} onClick={copyAddress}>
                <Text className={styles.venueBtnGhostText}>复制地址</Text>
              </View>
            </View>
            {venueLoading && <Text className={styles.tip}>正在加载场地信息…</Text>}
            {!venueLoading && venue && venue.facilities.length > 0 && (
              <View className={styles.subBlock}>
                <Text className={styles.subTitle}>场地设施</Text>
                <View className={styles.chips}>
                  {venue.facilities.map((item, index) => (
                    <View className={styles.chip} key={`${item.name}-${index}`}>
                      <Text className={styles.chipText}>
                        {item.name}
                        {item.desc ? ` · ${item.desc}` : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}
            {!venueLoading && venue && venue.transport.length > 0 && (
              <View className={styles.subBlock}>
                <Text className={styles.subTitle}>交通指引</Text>
                {venue.transport.map((item, index) => (
                  <Text className={styles.guideLine} key={`${item.line}-${index}`}>
                    {item.type ? `【${item.type}】` : ''}
                    {item.line}
                    {item.tip ? `（${item.tip}）` : ''}
                  </Text>
                ))}
              </View>
            )}
            {!venueLoading && venue && !!venue.arrivalGuide && (
              <View className={styles.subBlock}>
                <Text className={styles.subTitle}>到场指引</Text>
                <Text className={styles.guideText}>{venue.arrivalGuide}</Text>
              </View>
            )}
          </>
        ) : (
          <Text className={styles.tip}>场次地点待公布</Text>
        )}
      </View>

      {!!detail.description && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>演出介绍</Text>
          <Text className={styles.description}>{detail.description}</Text>
        </View>
      )}

      {!!detail.contactPhone && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>咨询电话</Text>
          <Text className={styles.phone} onClick={() => Taro.makePhoneCall({ phoneNumber: detail.contactPhone })}>
            {detail.contactPhone}
          </Text>
        </View>
      )}

      <View className={styles.footerTip}>
        <Text className={styles.footerText}>请提前 30 分钟到场，凭电子票核销入场</Text>
      </View>

      <View className={styles.bar}>
        <View className={styles.barLeft}>
          <Text className={styles.barPrice}>{priceLabel()}</Text>
          <Text className={styles.barHint}>{free ? '一人一座 · 需实名' : '选座后在线支付'}</Text>
        </View>
        <View className={free ? styles.barBtnFree : styles.barBtn} onClick={goSeats}>
          <Text className={styles.barBtnText}>{free ? '实名免费预约' : '选座购票'}</Text>
        </View>
      </View>
    </View>
  )
}
