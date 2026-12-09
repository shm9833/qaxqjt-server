import { Input, Text, Textarea, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import PrivacyConsent from '../../components/PrivacyConsent'
import PrivacyEntry from '../../components/PrivacyEntry'
import { usePrivacyConsent } from '../../hooks/usePrivacyConsent'
import {
  createTicketOrder,
  ensureWxLogin,
  getTicketSession,
  mockPayTicketOrder,
  prepareTicketPayment,
  getWxOpenid
} from '../../services/ticket'
import { prefetchTemplateIds, requestSubscribe, reportAuthorize } from '../../services/subscribe'
import type { SubscribeResult } from '../../services/subscribe'
import { usePrivacyStore } from '../../stores/privacy'
import type { TicketSessionInfo } from '../../types/ticket'
import { countdownText, moneyText, sessionTimeText } from '../../utils/ticket'
import styles from './index.module.scss'

type TicketSessionFull = TicketSessionInfo & { freeFlag: boolean; identityRequired: boolean }

const HOLD_STORAGE_KEY = 'ticket_hold_v1'
const CONTACT_STORAGE_KEY = 'ticket_contact_v1'

interface HoldData {
  sessionId: string
  eventId: string
  eventTitle: string
  holdToken: string
  seatIds: string[]
  seats: Array<{ id: string; label: string; ticketTypeId: string | null }>
  expiresAt: string
}

function isValidIdCard(value: string) {
  const id = value.trim().toUpperCase()
  if (!/^\d{17}[\dX]$/.test(id)) return false
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  const codes = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2']
  let sum = 0
  for (let i = 0; i < 17; i += 1) sum += Number(id[i]) * weights[i]
  return codes[sum % 11] === id[17]
}

export default function Checkout() {
  const [hold, setHold] = useState<HoldData | null>(null)
  const [session, setSession] = useState<TicketSessionFull | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [idCard, setIdCard] = useState('')
  const [remark, setRemark] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [createdOrder, setCreatedOrder] = useState<{ orderNo: string; expireAt: string } | null>(null)
  const [now, setNow] = useState(Date.now())
  const [policyAccepted, setPolicyAccepted] = useState(false)
  const privacyAgreed = usePrivacyStore((state) => state.agreed)
  const markPrivacyAgreed = usePrivacyStore((state) => state.markAgreed)
  /** 隐私授权守卫：采集手机号/证件号前确保用户已明示同意两份协议 */
  const privacy = usePrivacyConsent()
  /** 订阅消息授权结果（点击事件内产生，后续异步流程回传后端留痕） */
  const subscribeRef = useRef<SubscribeResult | null>(null)

  // 预取订阅消息模板 ID：requestSubscribeMessage 必须在点击事件同步阶段调用，不能现取
  useEffect(() => {
    prefetchTemplateIds().catch(() => undefined)
  }, [])

  useEffect(() => {
    setPolicyAccepted(privacyAgreed)
  }, [privacyAgreed])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    const saved = Taro.getStorageSync(CONTACT_STORAGE_KEY)
    if (saved && typeof saved === 'object') {
      setName(saved.name || '')
      setPhone(saved.phone || '')
    }
    const data = Taro.getStorageSync(HOLD_STORAGE_KEY) as HoldData | ''
    if (!data || !data.holdToken || !data.sessionId) {
      setError('座位锁定信息已失效，请重新选座')
      setLoading(false)
      return
    }
    if (new Date(data.expiresAt).getTime() <= Date.now()) {
      setError('座位锁定已过期，请重新选座')
      setLoading(false)
      return
    }
    setHold(data)
    getTicketSession(data.sessionId)
      .then(info => {
        setSession(info)
        setLoading(false)
      })
      .catch(err => {
        setError((err as Error).message || '场次信息加载失败')
        setLoading(false)
      })
  }, [])

  const deadline = createdOrder?.expireAt || hold?.expiresAt || ''
  const remain = deadline ? Math.max(0, Math.floor((new Date(deadline).getTime() - now) / 1000)) : 0
  const expired = remain <= 0

  const groups = useMemo(() => {
    if (!hold || !session) return []
    const typeMap = new Map(session.ticketTypes.map(item => [item.id, item]))
    const map = new Map<string, { name: string; price: number; count: number; labels: string[] }>()
    hold.seats.forEach(seat => {
      const type = seat.ticketTypeId ? typeMap.get(seat.ticketTypeId) : undefined
      const key = type?.id || 'unknown'
      if (!map.has(key)) {
        map.set(key, {
          name: type?.name || '演出票',
          price: Number(type?.price) || 0,
          count: 0,
          labels: []
        })
      }
      const group = map.get(key)!
      group.count += 1
      group.labels.push(seat.label)
    })
    return Array.from(map.values())
  }, [hold, session])

  const free = !!session?.freeFlag
  const totalAmount = useMemo(() => groups.reduce((sum, g) => sum + g.price * g.count, 0), [groups])

  const idCardUpper = idCard.trim().toUpperCase()
  const idCardValid = isValidIdCard(idCardUpper)

  const seatLabels = useMemo(() => (hold ? hold.seats.map(s => s.label).join('、') : ''), [hold])

  const goBack = () => {
    Taro.navigateBack().catch(() => Taro.redirectTo({ url: '/pages/tickets/index' }))
  }

  const goTicket = (orderNo: string) => {
    Taro.removeStorageSync(HOLD_STORAGE_KEY)
    const tel = phone.trim()
    if (tel) Taro.setStorageSync('ticket_last_phone', tel)
    Taro.redirectTo({
      url: `/pages/eticket/index?orderNo=${orderNo}${tel ? `&phone=${encodeURIComponent(tel)}` : ''}`
    })
  }

  const payExisting = async (orderNo: string) => {
    const openid = await getWxOpenid().catch(() => '')
    const prep = await prepareTicketPayment(orderNo, openid || undefined)
    if (prep.mock) {
      await mockPayTicketOrder(orderNo)
      Taro.showToast({ title: '支付成功', icon: 'success' })
      setTimeout(() => goTicket(orderNo), 600)
      return
    }
    if (prep.manual) {
      // 未开通微信支付：转为线下收款，订单保留 24 小时，工作人员后台确认到账后出票
      if (prep.expireAt) setCreatedOrder({ orderNo, expireAt: prep.expireAt })
      await Taro.showModal({
        title: '订单已提交 · 待付款',
        content: `应付 ${moneyText(prep.amount)}。请到售票窗口付款或扫描收款码完成支付，工作人员确认到账后自动出票（本页可查看进度）。`,
        showCancel: false,
        confirmText: '查看订单'
      })
      goTicket(orderNo)
      return
    }
    if (!prep.payParams) {
      throw new Error('微信支付参数缺失，请稍后重试')
    }
    await Taro.requestPayment({
      timeStamp: prep.payParams.timeStamp,
      nonceStr: prep.payParams.nonceStr,
      package: prep.payParams.package,
      signType: prep.payParams.signType,
      paySign: prep.payParams.paySign
    })
    // 支付成功：回传本次授权结果（仅供统计与开演提醒可达性分析）
    reportAuthorize('payment', orderNo, subscribeRef.current).catch(() => undefined)
    Taro.showToast({ title: '支付成功', icon: 'success' })
    setTimeout(() => goTicket(orderNo), 600)
  }

  const togglePolicy = () => {
    setPolicyAccepted((prev) => {
      const next = !prev
      if (next) markPrivacyAgreed()
      return next
    })
  }

  const openPrivacyPolicy = () => {
    Taro.navigateTo({ url: '/pages/privacy/index' }).catch(() => undefined)
  }

  const openServiceTerms = () => {
    Taro.navigateTo({ url: '/pages/terms/index' }).catch(() => undefined)
  }

  const submit = async () => {
    if (expired) {
      Taro.showToast({ title: '座位锁定已过期，请重新选座', icon: 'none' })
      return
    }
    if (!policyAccepted) {
      Taro.showToast({ title: '请先阅读并同意《用户服务协议》与《隐私政策》', icon: 'none' })
      return
    }
    if (createdOrder) {
      // 再次支付已有订单：只请求「支付成功」模板（必须在点击事件同步阶段调用）
      const sub = requestSubscribe('payment')
      sub.then(result => {
        subscribeRef.current = result
      })
      setSubmitting(true)
      try {
        await payExisting(createdOrder.orderNo)
      } catch (err) {
        const msg = (err as any)?.errMsg || (err as Error).message || '支付失败'
        if (String(msg).includes('cancel')) {
          Taro.showToast({ title: '已取消支付，可再次点击继续支付', icon: 'none' })
        } else {
          Taro.showToast({ title: String(msg).slice(0, 40), icon: 'none' })
        }
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (!hold) return
    if (!name.trim()) {
      Taro.showToast({ title: '请填写取票人姓名', icon: 'none' })
      return
    }
    if (!/^1[3-9]\d{9}$/.test(phone.trim())) {
      Taro.showToast({ title: '请填写正确的手机号', icon: 'none' })
      return
    }
    if (session?.identityRequired && !isValidIdCard(idCard)) {
      Taro.showToast({ title: '请填写有效的身份证号', icon: 'none' })
      return
    }
    // 订阅消息授权：预约环节一次性请求「预约成功 + 支付成功 + 开演提醒」
    // 注意：必须在 await 任何网络请求之前发起，否则微信会判定非用户点击
    const sub = requestSubscribe('order')
    sub.then(result => {
      subscribeRef.current = result
    })
    // 采集手机号/证件号前的显式同意校验（置于订阅请求之后，避免打断用户点击手势链）
    if (!privacyAgreed) {
      const consentOk = await privacy.ensure()
      if (!consentOk) {
        Taro.showToast({ title: '需先同意《用户服务协议》与《隐私政策》', icon: 'none' })
        return
      }
    }
    setSubmitting(true)
    try {
      // 先确保微信登录态，使订单归属绑定到当前 openid；登录不可用时仍允许下单（详情页可用手机号兜底查看）
      await ensureWxLogin().catch(() => null)
      const result = await createTicketOrder({
        sessionId: hold.sessionId,
        holdToken: hold.holdToken,
        seatIds: hold.seatIds,
        customerName: name.trim(),
        phone: phone.trim(),
        idCard: session?.identityRequired ? idCard.trim().toUpperCase() : undefined,
        remark: remark.trim() || undefined
      })
      // 订单已生成：回传授权结果（预约成功模板随后由服务端发送）
      sub.then(subResult => reportAuthorize('order', result.order.orderNo, subResult)).catch(() => undefined)
      Taro.setStorageSync(CONTACT_STORAGE_KEY, { name: name.trim(), phone: phone.trim() })
      if (result.free) {
        Taro.showToast({ title: '预约成功', icon: 'success' })
        setTimeout(() => goTicket(result.order.orderNo), 600)
        return
      }
      setCreatedOrder({ orderNo: result.order.orderNo, expireAt: result.order.expireAt })
      await payExisting(result.order.orderNo)
    } catch (err) {
      Taro.showToast({ title: (err as Error).message || '提交失败，请重试', icon: 'none' })
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>正在确认订单信息…</Text>
      </View>
    )
  }

  if (error || !hold || !session) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>{error || '订单信息加载失败'}</Text>
        <View className={styles.retryBtn} onClick={goBack}>
          <Text className={styles.retryText}>重新选座</Text>
        </View>
      </View>
    )
  }

  return (
    <View className={styles.page}>
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{hold.eventTitle || '演出票务'}</Text>
        <Text className={styles.meta}>{sessionTimeText(session.startAt)}</Text>
        {!!session.venue?.name && <Text className={styles.meta}>{session.venue.name}</Text>}
        <Text className={styles.seats}>座位：{seatLabels || '待确认'}</Text>
      </View>

      <View className={styles.card}>
        <Text className={styles.cardTitle}>票种明细</Text>
        {groups.map((group, index) => (
          <View className={styles.itemRow} key={`${group.name}-${index}`}>
            <View className={styles.itemBody}>
              <Text className={styles.itemName}>{group.name}</Text>
              <Text className={styles.itemSeats}>{group.labels.join('、')}</Text>
            </View>
            <View className={styles.itemRight}>
              <Text className={styles.itemQty}>
                {group.price > 0 ? `${moneyText(group.price)} × ${group.count}` : '免费'}
              </Text>
              <Text className={styles.itemSubtotal}>{group.price > 0 ? moneyText(group.price * group.count) : '¥0'}</Text>
            </View>
          </View>
        ))}
      </View>

      <View className={styles.card}>
        <Text className={styles.cardTitle}>取票人信息</Text>
        <PrivacyEntry
          compact
          text='姓名、手机号仅用于本次预约与取票核验；含身份证场次将在存储时脱敏。'
        />
        <View className={styles.field}>
          <Text className={styles.label}>姓名</Text>
          <Input
            className={styles.input}
            value={name}
            placeholder='请填写取票人姓名'
            placeholderClass={styles.placeholder}
            maxlength={30}
            onInput={e => setName(e.detail.value)}
          />
        </View>
        <View className={styles.field}>
          <Text className={styles.label}>手机号</Text>
          <Input
            className={styles.input}
            value={phone}
            type='number'
            placeholder='用于接收取票与验票通知'
            placeholderClass={styles.placeholder}
            maxlength={11}
            onInput={e => setPhone(e.detail.value)}
          />
        </View>
        {session.identityRequired && (
          <View className={styles.field}>
            <Text className={styles.label}>身份证号</Text>
            <Input
              className={styles.input}
              value={idCard}
              type='idcard'
              placeholder='公益演出需实名核验'
              placeholderClass={styles.placeholder}
              maxlength={18}
              onInput={e => setIdCard(e.detail.value)}
            />
          </View>
        )}
        {session.identityRequired && !!idCardUpper && (
          <Text className={idCardValid ? styles.fieldHintOk : styles.fieldHintError}>
            {idCardValid
              ? '✓ 身份证号校验通过'
              : idCardUpper.length < 18
                ? `请输入完整的 18 位身份证号（已输入 ${idCardUpper.length} 位）`
                : '身份证号校验不通过，请核对出生日期与末位校验码'}
          </Text>
        )}
        <View className={styles.fieldColumn}>
          <Text className={styles.label}>备注</Text>
          <Textarea
            className={styles.textarea}
            value={remark}
            placeholder='选填，如有特殊需求可说明'
            placeholderClass={styles.placeholder}
            maxlength={200}
            onInput={e => setRemark(e.detail.value)}
          />
        </View>
      </View>

      {session.identityRequired && (
        <View className={styles.notice}>
          <Text className={styles.noticeText}>
            公益性演出免费预约，一个身份证号限约一场，入场时需出示本人身份证与电子票核验。身份证号加密存储，页面与通知中仅展示脱敏结果。
          </Text>
        </View>
      )}

      <View className={styles.card}>
        <View className={styles.totalRow}>
          <Text className={styles.totalLabel}>应付金额</Text>
          <Text className={styles.totalValue}>{free ? '免费' : moneyText(totalAmount)}</Text>
        </View>
        <Text className={styles.expireText}>
          {createdOrder ? '订单支付剩余时间' : '座位锁定剩余时间'} {countdownText(remain)}
        </Text>
      </View>

      {expired && (
        <View className={styles.expireBanner}>
          <Text className={styles.expireBannerText}>
            {createdOrder ? '订单已超时，座位已释放，请重新选座' : '座位锁定已过期，请重新选座'}
          </Text>
          <Text className={styles.expireBannerBtn} onClick={goBack}>
            重新选座
          </Text>
        </View>
      )}

      <View className={styles.policyRow} onClick={togglePolicy}>
        <View className={policyAccepted ? styles.checkboxOn : styles.checkbox}>
          {policyAccepted && <Text className={styles.checkboxTick}>✓</Text>}
        </View>
        <Text className={styles.policyText}>
          我已阅读并同意
          <Text
            className={styles.policyLink}
            onClick={(e) => {
              e.stopPropagation()
              openServiceTerms()
            }}
          >
            《用户服务协议》
          </Text>
          与
          <Text
            className={styles.policyLink}
            onClick={(e) => {
              e.stopPropagation()
              openPrivacyPolicy()
            }}
          >
            《隐私政策》
          </Text>
          ，授权使用上述信息完成预约与取票核验
        </Text>
      </View>

      <View className={styles.bar}>
        <View className={styles.barLeft}>
          <Text className={styles.barPrice}>{free ? '免费' : moneyText(totalAmount)}</Text>
          <Text className={styles.barHint}>{createdOrder ? '订单已创建' : `共 ${hold.seatIds.length} 张票`}</Text>
        </View>
        <View className={expired || submitting ? styles.barBtnDisabled : styles.barBtn} onClick={submit}>
          <Text className={styles.barBtnText}>
            {submitting ? '处理中…' : createdOrder ? '继续支付' : free ? '提交预约' : '提交并支付'}
          </Text>
        </View>
      </View>

      <PrivacyConsent visible={privacy.visible} onAgree={privacy.confirm} onReject={privacy.reject} />
    </View>
  )
}
