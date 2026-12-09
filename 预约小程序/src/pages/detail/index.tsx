import { Input, ScrollView, Text, Textarea, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import CoverImage from '../../components/CoverImage'
import { createBooking, getPlayById, getProfile, invalidateCatalog, remainingOf } from '../../services/api'
import { onRealtimeChange } from '../../services/realtime'
import {
  firstBookableSession,
  isSessionBookable,
  isSessionPast,
  playBookingGate,
  seatSummary
} from '../../utils/booking'
import type { Play, Session } from '../../types'
import { amountText, dateRangeText, formatMonthDay, relativeDay } from '../../utils/format'
import styles from './index.module.scss'

export default function Detail() {
  const router = useRouter()
  const id = router.params.id || ''
  // 从「档期预约」页进入时携带目标场次，直接选中该档期
  const presetSessionId = router.params.sessionId || ''
  const shownRef = useRef(false)

  const [play, setPlay] = useState<Play | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [count, setCount] = useState(1)

  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [remark, setRemark] = useState('')
  const [submitting, setSubmitting] = useState(false)
  // 收集姓名/手机号前必须取得明示同意（对应审核 3.4）
  const [agreed, setAgreed] = useState(false)

  // silent=true 用于实时事件/回到页面触发的静默刷新，避免 loading 遮罩闪烁、且失败时不清空已有数据
  const load = (silent = false) => {
    if (!silent) setLoading(true)
    if (!silent) setLoadError('')
    getPlayById(id)
      .then((data) => {
        setPlay(data || null)
        setLoading(false)
        if (!data) return
        if (!silent) {
          const preset = presetSessionId
            ? data.sessions.find((s) => s.id === presetSessionId && isSessionBookable(s))
            : undefined
          const first = preset || firstBookableSession(data)
          if (first) setSessionId(first.id)
        }
        const profile = getProfile()
        if (profile) {
          setName(profile.name)
          setPhone(profile.phone)
        }
      })
      .catch((err) => {
        // 弱网 / 后端异常时不能一直停在「正在加载剧目…」；静默刷新失败时保留旧数据
        if (!silent) {
          setLoadError((err as Error).message || '请检查网络后重试')
        }
        setLoading(false)
      })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // 实时同步：后端改排期 / 票池 / 座位时，即时刷新本页展示
  useEffect(() => {
    if (!id) return
    const off = onRealtimeChange((domain) => {
      if (domain === 'catalog' || domain === 'schedule' || domain === 'seat') {
        invalidateCatalog()
        load(true)
      }
    })
    return () => {
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // 回到详情页（如预约成功返回、切换 Tab 回来）时拉取最新排期/票池
  useDidShow(() => {
    // 首次显示与 useEffect 的初次加载重复，跳过以免重复请求
    if (!shownRef.current) {
      shownRef.current = true
      return
    }
    load(true)
  })

  // 排期刷新后，若当前选中场次已不可约，自动切换到首个可约场次；都不可约则清空
  useEffect(() => {
    if (!play) return
    if (sessionId) {
      const cur = play.sessions.find((s) => s.id === sessionId)
      if (cur && !isSessionBookable(cur)) {
        const nb = firstBookableSession(play)
        setSessionId(nb ? nb.id : '')
      }
    } else {
      const nb = firstBookableSession(play)
      if (nb) setSessionId(nb.id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [play])

  const selected = play?.sessions.find((s) => s.id === sessionId)
  const remaining = selected ? remainingOf(selected) : 0
  const maxCount = Math.max(Math.min(remaining, 6), 1)
  const total = play ? play.price * count : 0
  // 剧目级预约开放判定：仅当存在可约场次时开放预约入口
  const gate = play ? playBookingGate(play) : { open: false, reason: '' }

  const pickSession = (s: Session) => {
    if (!isSessionBookable(s)) {
      const ssum = seatSummary(s)
      const tip = isSessionPast(s)
        ? '该场次已开演'
        : s.status === 'closed'
          ? '该场次已停售'
          : ssum.remaining <= 0
            ? '该场次已约满'
            : '该场次暂未开放预约'
      Taro.showToast({ title: tip, icon: 'none' })
      return
    }
    setSessionId(s.id)
    const cap = Math.min(remainingOf(s), 6)
    setCount((c) => Math.min(c, cap > 0 ? cap : 1))
  }

  const stepCount = (delta: number) => {
    const next = count + delta
    if (next < 1) return
    if (next > maxCount) {
      Taro.showToast({ title: `本场最多可约 ${maxCount} 人`, icon: 'none' })
      return
    }
    setCount(next)
  }

  const openForm = () => {
    if (!gate.open) {
      Taro.showToast({ title: gate.reason || '暂无可预约场次', icon: 'none' })
      return
    }
    if (!selected) {
      Taro.showToast({ title: '请先选择场次', icon: 'none' })
      return
    }
    if (!isSessionBookable(selected)) {
      Taro.showToast({ title: '该场次暂不可预约', icon: 'none' })
      return
    }
    setAgreed(false)
    setShowForm(true)
  }

  const submit = async () => {
    if (!play || !selected || submitting) return
    if (name.trim().length < 2) {
      Taro.showToast({ title: '请填写真实姓名', icon: 'none' })
      return
    }
    if (!/^1[3-9]\d{9}$/.test(phone.trim())) {
      Taro.showToast({ title: '手机号格式不正确', icon: 'none' })
      return
    }
    if (!agreed) {
      Taro.showToast({ title: '请先阅读并同意《用户服务协议》与《隐私政策》', icon: 'none' })
      return
    }
    setSubmitting(true)
    try {
      const booking = await createBooking({
        playId: play.id,
        sessionId: selected.id,
        name,
        phone,
        count,
        remark
      })
      // P0-1：统一「受理标题 + 30 分钟内电话回访」口径（后端 notice 优先）
      const noticeTitle = (booking && booking.notice && booking.notice.title) || '预约已受理'
      const noticeText =
        (booking && booking.notice && booking.notice.message) ||
        '业务进行中，剧团专人将在 30 分钟内与您电话回访，确认演出剧目、日期、地点、场次等细节。'
      setShowForm(false)
      setSubmitting(false)
      Taro.showModal({
        title: noticeTitle,
        content: noticeText,
        showCancel: false,
        confirmText: '查看我的预约',
        success: () => Taro.switchTab({ url: '/pages/orders/index' })
      })
    } catch (err) {
      setSubmitting(false)
      const msg = err instanceof Error ? err.message : '预约失败，请重试'
      Taro.showToast({ title: msg, icon: 'none' })
    }
  }

  if (loadError) {
    return (
      <View className={styles.loadingPage}>
        <View className={styles.errorBox}>
          <Text className={styles.errorTitle}>剧目加载失败</Text>
          <Text className={styles.errorText}>{loadError}</Text>
          <View className={styles.retryBtn} onClick={() => load()}>
            <Text className={styles.retryText}>重新加载</Text>
          </View>
        </View>
      </View>
    )
  }

  if (loading) {
    return (
      <View className={styles.loadingPage}>
        <Text className={styles.loadingText}>正在加载剧目…</Text>
      </View>
    )
  }

  if (!play) {
    return (
      <View className={styles.loadingPage}>
        <Text className={styles.loadingText}>剧目不存在或已下架</Text>
      </View>
    )
  }

  return (
    <View className={styles.page}>
      <View className={styles.hero}>
        <CoverImage src={play.banner || play.cover} className={styles.heroImg} mode='aspectFill' />
        <View className={styles.heroMask}>
          <View className={styles.heroTop}>
            <Text className={styles.heroCategory}>{play.category}</Text>
            <Text className={styles.heroPrice}>{play.price > 0 ? `${play.price} 元 / 张` : '公益免费'}</Text>
          </View>
          <Text className={styles.heroTitle}>{play.title}</Text>
          <View className={styles.heroTags}>
            {play.tags.map((tag) => (
              <Text className={styles.heroTag} key={tag}>
                {tag}
              </Text>
            ))}
          </View>
        </View>
      </View>

      <View className={styles.card}>
        <View className={styles.metaRow}>
          <Text className={styles.metaLabel}>演出时长</Text>
          <Text className={styles.metaValue}>{play.duration} 分钟</Text>
        </View>
        <View className={styles.metaRow}>
          <Text className={styles.metaLabel}>演出单位</Text>
          <Text className={styles.metaValue}>{play.troupe}</Text>
        </View>
        <View className={styles.metaRow}>
          <Text className={styles.metaLabel}>演出场馆</Text>
          <Text className={styles.metaValue}>{play.venue}</Text>
        </View>
        <View className={styles.metaRowLast}>
          <Text className={styles.metaLabel}>票价</Text>
          <Text className={styles.metaValue}>{play.price > 0 ? `${play.price} 元 / 张` : '公益免费'}</Text>
        </View>
      </View>

      <View className={styles.card}>
        <Text className={styles.cardTitle}>剧情简介</Text>
        <Text className={styles.intro}>{play.intro}</Text>
      </View>

      {play.stills.length > 0 && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>剧照</Text>
          <ScrollView scrollX className={styles.stillsScroll} showScrollbar={false}>
            {play.stills.map((url, i) => (
              <View
                key={i}
                className={styles.stillItem}
                onClick={() => Taro.previewImage({ urls: play.stills, current: url })}
              >
                <CoverImage src={url} className={styles.stillImg} mode='aspectFill' />
              </View>
            ))}
          </ScrollView>
        </View>
      )}

      <View className={styles.card}>
        <Text className={styles.cardTitle}>选择场次</Text>
        {play.sessions.length === 0 && <Text className={styles.intro}>暂无排期，敬请期待</Text>}
        {play.sessions.map((s) => {
          const left = remainingOf(s)
          const unlimited = s.capacityKnown === false
          const active = s.id === sessionId
          const bookable = isSessionBookable(s)
          const past = isSessionPast(s)
          const ssum = seatSummary(s)
          const disabled = !bookable
          const multiday = !!s.dateEnd && s.dateEnd !== s.date
          let tag = '可预约'
          let tagCls = styles.tagOpen
          let rightText = unlimited ? '票池充足' : `余 ${left}`
          if (!bookable) {
            if (s.status === 'closed') {
              tag = '已停售'
              tagCls = styles.tagClosed
              rightText = '已停售'
            } else if (past) {
              tag = '已开演'
              tagCls = styles.tagDisabled
              rightText = '已开演'
            } else if (ssum.remaining <= 0) {
              tag = '已满'
              tagCls = styles.tagFull
              rightText = '已满'
            } else {
              tag = '未开放'
              tagCls = styles.tagDisabled
              rightText = '未开放'
            }
          }
          return (
            <View
              key={s.id}
              className={`${styles.session} ${active ? styles.sessionActive : ''} ${disabled ? styles.sessionDisabled : ''}`}
              onClick={() => pickSession(s)}
            >
              <View className={styles.sessionDate}>
                <Text className={styles.sessionDay}>{dateRangeText(s.date, s.dateEnd)}</Text>
                <Text className={styles.sessionWeek}>{s.week || (multiday ? '连演' : relativeDay(s.date))}</Text>
              </View>
              <View className={styles.sessionBody}>
                <View className={styles.sessionTimeRow}>
                  <Text className={styles.sessionTime}>{s.time}</Text>
                  <Text className={`${styles.sessionTag} ${tagCls}`}>{tag}</Text>
                </View>
                <Text className={styles.sessionVenue}>{s.venue}</Text>
                {s.venueCity && <Text className={styles.sessionCity}>{s.venueCity}</Text>}
                {ssum.known && (
                  <View className={styles.seatLine}>
                    <View className={styles.seatProgress}>
                      <View className={styles.seatFill} style={{ width: `${(ssum.ratio * 100).toFixed(0)}%` }} />
                    </View>
                    <Text className={styles.seatNum}>
                      已售 {ssum.booked}/{ssum.total} · 余 {ssum.remaining}
                    </Text>
                  </View>
                )}
              </View>
              <View className={styles.sessionRight}>
                <Text className={disabled ? styles.leftNone : styles.leftText}>{rightText}</Text>
                <View className={`${styles.radio} ${active ? styles.radioActive : ''}`}>
                  {active && <View className={styles.radioDot} />}
                </View>
              </View>
            </View>
          )
        })}
      </View>

      {!gate.open && play.sessions.length > 0 && (
        <View className={styles.bookingBanner}>
          <Text className={styles.bookingBannerText}>· {gate.reason} ·</Text>
        </View>
      )}

      <View className={styles.tips}>
        <Text className={styles.tipsText}>
          提示：提交预约后请留意手机，剧团将电话确认。开演前 30 分钟凭姓名与手机号入场。
        </Text>
      </View>

      <View className={styles.bottomBar}>
        <View className={styles.stepper}>
          <View className={styles.stepBtn} onClick={() => stepCount(-1)}>
            <Text className={styles.stepText}>−</Text>
          </View>
          <Text className={styles.stepValue}>{count}</Text>
          <View className={styles.stepBtn} onClick={() => stepCount(1)}>
            <Text className={styles.stepText}>＋</Text>
          </View>
        </View>
        <View className={styles.total}>
          <Text className={styles.totalLabel}>合计</Text>
          <Text className={styles.totalValue}>{amountText(total)}</Text>
        </View>
        <View
          className={`${styles.submit} ${!gate.open ? styles.submitDisabled : ''}`}
          onClick={openForm}
        >
          <Text className={!gate.open ? styles.submitTextDisabled : styles.submitText}>
            {gate.open ? (selected ? '立即预约' : '选择场次') : gate.reason}
          </Text>
        </View>
      </View>

      {showForm && (
        <View className={styles.mask} onClick={() => setShowForm(false)}>
          <View className={styles.sheet} onClick={(e) => e.stopPropagation()}>
            <View className={styles.sheetHead}>
              <Text className={styles.sheetTitle}>确认预约信息</Text>
              <Text className={styles.sheetClose} onClick={() => setShowForm(false)}>
                ×
              </Text>
            </View>
            <Text className={styles.sheetShow}>
              {play.title} · {selected ? `${formatMonthDay(selected.date)} ${selected.time}` : ''} · {count} 人
            </Text>
            <View className={styles.sheetPrivacy}>
              <Text className={styles.sheetPrivacyIcon}>🛡</Text>
              <Text className={styles.sheetPrivacyText}>
                姓名与手机号仅用于本次预约通知与取票核验，不对外提供；电子票页面手机号将脱敏展示。
              </Text>
            </View>

            <View className={styles.field}>
              <Text className={styles.fieldLabel}>姓名</Text>
              <Input
                className={styles.fieldInput}
                placeholder='请填写取票人姓名'
                maxlength={20}
                value={name}
                onInput={(e) => setName(e.detail.value)}
              />
            </View>
            <View className={styles.field}>
              <Text className={styles.fieldLabel}>手机号</Text>
              <Input
                className={styles.fieldInput}
                type='number'
                placeholder='用于接收获票通知'
                maxlength={11}
                value={phone}
                onInput={(e) => setPhone(e.detail.value)}
              />
            </View>
            <View className={styles.field}>
              <Text className={styles.fieldLabel}>备注</Text>
              <Textarea
                className={styles.fieldTextarea}
                placeholder='选填，如座位偏好、团队人数'
                maxlength={80}
                value={remark}
                onInput={(e) => setRemark(e.detail.value)}
              />
            </View>

            <View className={styles.agreeRow}>
              <View className={styles.agreeHead} onClick={() => setAgreed((v) => !v)}>
                <View className={agreed ? styles.agreeBoxOn : styles.agreeBox}>
                  {agreed && <Text className={styles.agreeTick}>✓</Text>}
                </View>
                <Text className={styles.agreeText}>我已阅读并同意</Text>
              </View>
              <View className={styles.agreeLinks}>
                <Text
                  className={styles.agreeLink}
                  onClick={() => Taro.navigateTo({ url: '/pages/terms/index' }).catch(() => undefined)}
                >
                  《用户服务协议》
                </Text>
                <Text className={styles.agreeText}>与</Text>
                <Text
                  className={styles.agreeLink}
                  onClick={() => Taro.navigateTo({ url: '/pages/privacy/index' }).catch(() => undefined)}
                >
                  《隐私政策》
                </Text>
              </View>
            </View>

            <View className={styles.sheetSubmit} onClick={submit}>
              <Text className={styles.sheetSubmitText}>{submitting ? '提交中…' : '确认提交预约'}</Text>
            </View>
            <Text className={styles.sheetTip}>授权手机号与姓名仅用于本次预约与取票核验，可随时在「我的 - 隐私与授权」撤回</Text>
          </View>
        </View>
      )}
    </View>
  )
}
