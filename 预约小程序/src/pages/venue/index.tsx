import { Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useEffect, useMemo, useState } from 'react'
import { getTicketVenue } from '../../services/ticket'
import type { TicketVenueDetail } from '../../types/ticket'
import { parseVenueCoordinate } from '../../utils/location'
import styles from './index.module.scss'

export default function VenueDetail() {
  const router = useRouter()
  const venueId = (router.params.id || '').trim()

  const [venue, setVenue] = useState<TicketVenueDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = () => {
    if (!venueId) {
      setError('缺少场地参数')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    getTicketVenue(venueId)
      .then(data => {
        setVenue(data)
        setLoading(false)
      })
      .catch(err => {
        setError((err as Error).message || '场地信息加载失败')
        setLoading(false)
      })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId])

  const copyAddress = () => {
    if (!venue?.address) {
      Taro.showToast({ title: '暂无地址信息', icon: 'none' })
      return
    }
    Taro.setClipboardData({ data: venue.address })
      .then(() => Taro.showToast({ title: '地址已复制', icon: 'none' }))
      .catch(() => Taro.showToast({ title: '复制失败', icon: 'none' }))
  }

  const located = useMemo(() => parseVenueCoordinate(venue), [venue])

  const openLocation = () => {
    if (!venue) return
    if (!located) {
      Taro.showToast({ title: '场馆暂未配置有效坐标，已为您复制地址', icon: 'none' })
      copyAddress()
      return
    }
    Taro.openLocation({
      latitude: located.latitude,
      longitude: located.longitude,
      name: venue.name,
      address: venue.address,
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

  const callVenue = () => {
    if (!venue?.contactPhone) return
    Taro.makePhoneCall({ phoneNumber: venue.contactPhone })
  }

  if (loading) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>正在加载场地信息…</Text>
      </View>
    )
  }

  if (error || !venue) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>{error || '场地不存在'}</Text>
        <View className={styles.retryBtn} onClick={load}>
          <Text className={styles.retryText}>重新加载</Text>
        </View>
      </View>
    )
  }

  const region = [venue.province, venue.city, venue.district].filter(Boolean).join('')

  return (
    <View className={styles.page}>
      <View className={styles.hero}>
        <Text className={styles.name}>{venue.name}</Text>
        <Text className={styles.address}>{region ? `${region}${venue.address}` : venue.address}</Text>
        {venue.capacity > 0 && <Text className={styles.capacity}>可容纳约 {venue.capacity} 人</Text>}
      </View>

      <View className={styles.actionRow}>
        <View className={styles.actionPrimary} onClick={openLocation}>
          <Text className={styles.actionPrimaryText}>
            {located ? '导航前往' : '复制地址'}
          </Text>
        </View>
        <View className={styles.actionGhost} onClick={copyAddress}>
          <Text className={styles.actionGhostText}>复制地址</Text>
        </View>
        {!!venue.contactPhone && (
          <View className={styles.actionGhost} onClick={callVenue}>
            <Text className={styles.actionGhostText}>联系场地</Text>
          </View>
        )}
      </View>

      {venue.facilities.length > 0 && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>场地设施</Text>
          {venue.facilities.map((item, index) => (
            <View className={styles.facilityRow} key={`${item.name}-${index}`}>
              <View className={styles.dot} />
              <View className={styles.facilityBody}>
                <Text className={styles.facilityName}>{item.name}</Text>
                {!!item.desc && <Text className={styles.facilityDesc}>{item.desc}</Text>}
              </View>
            </View>
          ))}
        </View>
      )}

      {venue.transport.length > 0 && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>交通指引</Text>
          {venue.transport.map((item, index) => (
            <View className={styles.transportRow} key={`${item.line}-${index}`}>
              {!!item.type && (
                <View className={styles.transportTag}>
                  <Text className={styles.transportTagText}>{item.type}</Text>
                </View>
              )}
              <View className={styles.transportBody}>
                <Text className={styles.transportLine}>{item.line}</Text>
                {!!item.tip && <Text className={styles.transportTip}>{item.tip}</Text>}
              </View>
            </View>
          ))}
        </View>
      )}

      {!!venue.arrivalGuide && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>到场指引</Text>
          <Text className={styles.guide}>{venue.arrivalGuide}</Text>
        </View>
      )}

      {(venue.contactName || venue.contactPhone) && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>场地联系</Text>
          <View className={styles.contactRow}>
            <Text className={styles.contactLabel}>联系人</Text>
            <Text className={styles.contactValue}>{venue.contactName || '—'}</Text>
          </View>
          <View className={styles.contactRow}>
            <Text className={styles.contactLabel}>联系电话</Text>
            <Text className={styles.contactLink} onClick={callVenue}>
              {venue.contactPhone || '—'}
            </Text>
          </View>
        </View>
      )}

      <View className={styles.footerTip}>
        <Text className={styles.footerText}>建议提前 30 分钟到场，避开入场高峰</Text>
      </View>
    </View>
  )
}
