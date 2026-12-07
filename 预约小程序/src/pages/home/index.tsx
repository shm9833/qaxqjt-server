import { Swiper, SwiperItem, Text, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useState, useEffect } from 'react'
import CoverImage from '../../components/CoverImage'
import SectionTitle from '../../components/SectionTitle'
import VersionUpdate from '../../components/version-update'
import LotteryBubble from '../../components/LotteryBubble'
import { useTabBarSync } from '../../hooks/useTabBarSync'
import { useVersionUpdate } from '../../hooks/useVersionUpdate'
import { getProfile, getUpcoming, UpcomingItem } from '../../services/api'
import { onRealtimeChange } from '../../services/realtime'
import { clearAppointmentNotice, readAppointmentNotice, AppointmentNotice } from '../../utils/appointmentNotice'
import { priceText, relativeDay } from '../../utils/format'
import { requestTodayOnly } from '../../utils/playsFilter'
import { useSmokeProbe } from '../../utils/smokeProbe'
import styles from './index.module.scss'

const QUICK = [
  { key: 'today', label: '今日有戏', desc: '今天演什么' },
  { key: 'all', label: '全部演出', desc: '本戏·折子戏' },
  { key: 'schedules', label: '档期预约', desc: '按日期挑场次' },
  { key: 'mine', label: '我的预约', desc: '查看预约进度' }
]

export default function Home() {
  useTabBarSync(0)
  useSmokeProbe('pages/home/index', [
    '#smoke-home-root',
    '#smoke-home-hero',
    '#smoke-home-quick',
    '#smoke-home-upcoming-item|#smoke-home-upcoming-empty'
  ])
  const { visible: updateVisible, currentVersion, info: updateInfo, close: closeUpdate } = useVersionUpdate()
  const [banners, setBanners] = useState<UpcomingItem[]>([])
  const [upcoming, setUpcoming] = useState<UpcomingItem[]>([])
  const [loading, setLoading] = useState(true)
  const [nickname, setNickname] = useState('')
  const [appointmentNotice, setAppointmentNotice] = useState<AppointmentNotice | null>(null)

  const loadUpcoming = () => {
    getUpcoming(6)
      .then((list) => {
        setBanners(list.slice(0, 3))
        setUpcoming(list)
        setLoading(false)
      })
      .catch(() => {
        // 接口不可用时结束骨架态，避免「正在为您查场次…」无限停留
        setBanners([])
        setUpcoming([])
        setLoading(false)
      })
  }

  // 首次进入与每次切回首页都重新拉取，避免余票长时间停留在旧数据
  useDidShow(() => {
    const profile = getProfile()
    setNickname(profile?.name || '')
    setAppointmentNotice(readAppointmentNotice())
    loadUpcoming()
  })

  // 后台发布新演出/调整排期后，实时刷新首页
  useEffect(() => {
    return onRealtimeChange((domain) => {
      if (domain === 'catalog' || domain === 'schedule') loadUpcoming()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const goDetail = (id: string) => Taro.navigateTo({ url: `/pages/detail/index?id=${id}` })
  const goPlays = () => Taro.switchTab({ url: '/pages/plays/index' })
  const goOrders = () => Taro.switchTab({ url: '/pages/orders/index' })
  const goTickets = () => Taro.navigateTo({ url: '/pages/tickets/index' })
  const goBookingForm = () => Taro.navigateTo({ url: '/pages/booking/index' })
  const copyAppointmentNo = () => {
    if (!appointmentNotice) return
    Taro.setClipboardData({ data: appointmentNotice.appointmentNo })
  }
  const dismissAppointmentNotice = () => {
    clearAppointmentNotice()
    setAppointmentNotice(null)
  }
  const openPrivacy = () => Taro.navigateTo({ url: '/pages/privacy/index' }).catch(() => undefined)

  const onQuick = (key: string) => {
    if (key === 'mine') return goOrders()
    if (key === 'schedules') return Taro.navigateTo({ url: '/pages/schedules/index' })
    if (key === 'today') requestTodayOnly()
    goPlays()
  }

  return (
    <View className={`${styles.page} qax-page-enter`} id='smoke-home-root'>
      <VersionUpdate
        visible={updateVisible}
        currentVersion={currentVersion}
        info={updateInfo}
        onClose={closeUpdate}
      />
      <View className={styles.hero} id='smoke-home-hero'>
        <View className={styles.heroText}>
          <Text className={styles.troupe}>秦安县秦剧团文化演出有限公司</Text>
          <Text className={styles.slogan}>
            {nickname ? `${nickname}，戏已备好` : '云端预约 · 好戏开锣'}
          </Text>
        </View>
        <View className={styles.searchBar} onClick={goPlays}>
          <Text className={styles.searchIcon}>⌕</Text>
          <Text className={styles.searchText}>搜剧目、折子戏</Text>
        </View>
      </View>

      <View className={styles.privacyPromise} onClick={openPrivacy}>
        <View className={styles.privacyShieldWrap}>
          <Text className={styles.privacyShield}>🛡</Text>
        </View>
        <View className={styles.privacyBody}>
          <Text className={styles.privacyTitle}>隐私保护 · 全程守护</Text>
          <Text className={styles.privacyDesc}>仅收集预约必需信息 · 页面默认脱敏 · 可随时撤回授权</Text>
        </View>
        <Text className={styles.privacyArrow}>〉</Text>
      </View>

      {appointmentNotice && (
        <View className={styles.appointmentNotice}>
          <View className={styles.noticeBody}>
            <Text className={styles.noticeTitle}>🎫 预约已受理</Text>
            <Text className={styles.noticeNo}>预约编号：{appointmentNotice.appointmentNo}</Text>
          </View>
          <View className={styles.noticeCopy} onClick={copyAppointmentNo}>
            <Text className={styles.noticeCopyText}>复制编号</Text>
          </View>
          <View className={styles.noticeClose} onClick={dismissAppointmentNotice}>
            <Text className={styles.noticeCloseText}>×</Text>
          </View>
        </View>
      )}

      {banners.length > 0 && (
        <Swiper className={styles.swiper} circular autoplay interval={4500} indicatorDots indicatorColor='rgba(255,255,255,0.4)' indicatorActiveColor='#ffffff'>
          {banners.map((item) => (
            <SwiperItem key={item.session.id}>
              <View className={styles.banner} onClick={() => goDetail(item.play.id)}>
                <CoverImage src={item.play.banner} className={styles.bannerImg} mode='aspectFill' />
                <View className={styles.bannerMask}>
                  <Text className={styles.bannerTag}>{item.play.category}</Text>
                  <Text className={styles.bannerTitle}>{item.play.title}</Text>
                  <Text className={styles.bannerMeta}>
                    {relativeDay(item.session.date)} {item.session.time} · {item.session.venue}
                  </Text>
                  <View className={styles.bannerFoot}>
                    <Text className={styles.bannerPrice}>{priceText(item.play.price)}</Text>
                    <Text className={styles.bannerBtn}>去预约</Text>
                  </View>
                </View>
              </View>
            </SwiperItem>
          ))}
        </Swiper>
      )}

      <View className={styles.quick} id='smoke-home-quick'>
        {QUICK.map((item) => (
          <View className={styles.quickItem} key={item.key} onClick={() => onQuick(item.key)}>
            <Text className={styles.quickLabel}>{item.label}</Text>
            <Text className={styles.quickDesc}>{item.desc}</Text>
          </View>
        ))}
      </View>

      <View className={styles.ticketEntry} onClick={goTickets}>
        <View className={styles.ticketEntryBody}>
          <Text className={styles.ticketEntryTitle}>演出票务</Text>
          <Text className={styles.ticketEntryDesc}>庙会 · 商业演出 · 公益专场，在线选座</Text>
        </View>
        <Text className={styles.ticketEntryArrow}>〉</Text>
      </View>

      <View className={styles.bookingEntry} onClick={goBookingForm}>
        <View className={styles.bookingEntryBody}>
          <Text className={styles.bookingEntryTitle}>演出预约登记</Text>
          <Text className={styles.bookingEntryDesc}>填写演出需求 · 阶梯优惠实时估算</Text>
        </View>
        <Text className={styles.bookingEntryArrow}>〉</Text>
      </View>

      <View className={styles.section} id='smoke-home-upcoming'>
        <SectionTitle title='近期开演' extra='全部演出 〉' onMore={goPlays} />
        {loading && <Text className={styles.tip}>正在为您查场次…</Text>}
        {!loading && upcoming.length === 0 && (
          <Text className={styles.tip} id='smoke-home-upcoming-empty'>
            近期暂无排期，敬请期待
          </Text>
        )}
        {upcoming.map((item, index) => (
          <View
            className={styles.row}
            key={item.session.id}
            id={index === 0 ? 'smoke-home-upcoming-item' : undefined}
            onClick={() => goDetail(item.play.id)}
          >
            <CoverImage src={item.play.cover} className={styles.rowCover} mode='aspectFill' />
            <View className={styles.rowBody}>
              <Text className={styles.rowTitle}>{item.play.title}</Text>
              <Text className={styles.rowMeta}>
                {relativeDay(item.session.date)} {item.session.time}
              </Text>
              <Text className={styles.rowVenue}>{item.session.venue}</Text>
            </View>
            <View className={styles.rowRight}>
              <Text className={styles.rowPrice}>{priceText(item.play.price)}</Text>
              <Text
                className={
                  item.session.capacityKnown === false
                    ? styles.rowLeft
                    : item.remaining > 0
                      ? styles.rowLeft
                      : styles.rowFull
                }
              >
                {item.session.capacityKnown === false
                  ? '可预约'
                  : item.remaining > 0
                    ? `余 ${item.remaining}`
                    : '已满'}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <View className={styles.about}>
        <View className={styles.aboutHead}>
          <View className={styles.badge}>
            <Text className={styles.badgeText}>秦</Text>
          </View>
          <View className={styles.aboutTitleWrap}>
            <Text className={styles.aboutTitle}>秦安县秦剧团文化演出有限公司</Text>
            <Text className={styles.aboutSub}>成立于 2014 年 · 甘肃天水秦安</Text>
          </View>
        </View>
        <Text className={styles.aboutText}>
          扎根陇东南六十余载，以秦腔本戏、折子戏与现代戏演出为主业，常年送戏下乡、驻场演出。
          本平台可在线查看排期、预约座位，到剧场凭手机号取票。
        </Text>
        <View className={styles.aboutMore} onClick={() => Taro.navigateTo({ url: '/pages/about/index' })}>
          <Text className={styles.aboutMoreText}>了解剧团</Text>
        </View>
      </View>

      <View
        className={styles.footer}
        onLongPress={() => Taro.navigateTo({ url: '/smoke/pages/index/index' })}
      >
        <Text className={styles.footerText}>秦安县秦剧团文化演出有限公司云端预约管理系统 V1.0</Text>
      </View>

      {/* 签约抽奖气泡：固定右下、避让安全区，首屏延迟出现避免与首屏内容抢注意力 */}
      <LotteryBubble emphasize href="/pages/webview/index?url=%2Flottery.html" />
    </View>
  )
}
