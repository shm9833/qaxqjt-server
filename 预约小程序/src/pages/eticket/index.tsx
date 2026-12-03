import { Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import {
  cancelTicketOrder,
  getTicketOrder,
  mockPayTicketOrder,
  prepareTicketPayment,
  getWxOpenid
} from '../../services/ticket'
import QrCode from '../../components/QrCode'
import { prefetchTemplateIds, requestSubscribe, reportAuthorize } from '../../services/subscribe'
import type { TicketOrderDetail } from '../../types/ticket'
import { maskPhone } from '../../utils/format'
import { countdownText, moneyText, orderStatusText, secondsLeft, sessionTimeText } from '../../utils/ticket'
import styles from './index.module.scss'

const E_TICKET_STATUS_TEXT: Record<string, string> = {
  valid: '待核销',
  used: '已核销',
  void: '已作废',
  refunded: '已退票'
}

export default function ETicket() {
  const router = useRouter()
  const orderNo = (router.params.orderNo || '').trim()
  const contact = Taro.getStorageSync('ticket_contact_v1')
  const phone = (
    router.params.phone ||
    Taro.getStorageSync('ticket_last_phone') ||
    (contact && typeof contact === 'object' ? contact.phone : '') ||
    ''
  ).trim()

  const [order, setOrder] = useState<TicketOrderDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = (silent = false) => {
    if (!orderNo) {
      setError('缺少订单号')
      setLoading(false)
      return
    }
    // 允许凭微信登录态（token）查看本人订单；phone 仅作兼容旧链路的兜底凭证，
    // 两者都没有时交由服务端返回「无权查看」
    if (!silent) {
      setLoading(true)
      setError('')
    }
    getTicketOrder(orderNo, phone || undefined)
      .then(data => {
        setOrder(data)
        setLoading(false)
      })
      .catch(err => {
        if (!silent) setError((err as Error).message || '订单加载失败')
        setLoading(false)
      })
  }

  useEffect(() => {
    load()
    // 预取订阅消息模板 ID（支付按钮点击时须同步发起授权，不能现取）
    prefetchTemplateIds().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderNo])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  // 支付回调可能稍有延迟，待支付状态自动轮询订单结果
  useEffect(() => {
    if (!order) return
    if (order.status !== 'pending_payment') {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
      return
    }
    if (pollRef.current) return
    pollRef.current = setInterval(() => load(true), 5000)
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.status])

  const remain = order ? secondsLeft(order.expireAt, now) : 0

  const copy = (text: string, tip: string) => {
    Taro.setClipboardData({ data: text })
      .then(() => Taro.showToast({ title: tip, icon: 'none' }))
      .catch(() => Taro.showToast({ title: '复制失败', icon: 'none' }))
  }

  const copyAddress = () => {
    if (!order?.venue?.address) {
      Taro.showToast({ title: '暂无地址信息', icon: 'none' })
      return
    }
    copy(order.venue.address, '地址已复制')
  }

  const pay = async () => {
    if (!order) return
    // 订阅消息：待支付订单再次付款时请求「支付成功」授权（须在点击事件同步阶段发起）
    const sub = requestSubscribe('payment')
    setBusy(true)
    try {
      const openid = await getWxOpenid().catch(() => '')
      const prep = await prepareTicketPayment(order.orderNo, openid || undefined)
      if (prep.mock) {
        await mockPayTicketOrder(order.orderNo)
        reportAuthorize('payment', order.orderNo, await sub).catch(() => undefined)
        Taro.showToast({ title: '支付成功', icon: 'success' })
        load(true)
        return
      }
      if (prep.manual) {
        const res = await Taro.showModal({
          title: '线下付款',
          content: `应付 ${moneyText(prep.amount)}\n收款方：${prep.payee || '秦安县秦剧团'}\n请到售票窗口付款或扫收款码支付，工作人员确认到账后自动出票。`,
          confirmText: '查看收款码',
          cancelText: '知道了'
        })
        if (res.confirm && prep.qrUrl) {
          if (/^https?:\/\//.test(prep.qrUrl)) {
            Taro.previewImage({ urls: [prep.qrUrl], current: prep.qrUrl }).catch(() => undefined)
          } else {
            copy(prep.qrUrl, '收款码地址已复制')
          }
        }
        load(true)
        return
      }
      if (!prep.payParams) throw new Error('微信支付参数缺失，请稍后重试')
      await Taro.requestPayment({
        timeStamp: prep.payParams.timeStamp,
        nonceStr: prep.payParams.nonceStr,
        package: prep.payParams.package,
        signType: prep.payParams.signType,
        paySign: prep.payParams.paySign
      })
      reportAuthorize('payment', order.orderNo, await sub).catch(() => undefined)
      Taro.showToast({ title: '支付成功', icon: 'success' })
      load(true)
    } catch (err) {
      const msg = (err as any)?.errMsg || (err as Error).message || '支付失败'
      if (String(msg).includes('cancel')) {
        Taro.showToast({ title: '已取消支付', icon: 'none' })
      } else {
        Taro.showToast({ title: String(msg).slice(0, 40), icon: 'none' })
      }
    } finally {
      setBusy(false)
    }
  }

  const cancelOrder = () => {
    if (!order) return
    Taro.showModal({
      title: '取消订单',
      content: '取消后座位将释放，确定取消该订单吗？',
      confirmText: '确定取消',
      cancelText: '再想想'
    }).then(res => {
      if (!res.confirm) return
      setBusy(true)
      cancelTicketOrder(order.orderNo, phone || undefined)
        .then(() => {
          Taro.showToast({ title: '订单已取消', icon: 'none' })
          load(true)
        })
        .catch(err => Taro.showToast({ title: (err as Error).message || '取消失败', icon: 'none' }))
        .finally(() => setBusy(false))
    })
  }

  if (loading) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>正在加载电子票…</Text>
      </View>
    )
  }

  if (error || !order) {
    return (
      <View className={styles.statePage}>
        <Text className={styles.stateText}>{error || '订单不存在'}</Text>
        <View className={styles.retryBtn} onClick={() => load()}>
          <Text className={styles.retryText}>重新加载</Text>
        </View>
      </View>
    )
  }

  const issued = ['issued', 'paid', 'checked_in'].includes(order.status)
  const manualPending = order.status === 'pending_payment' && order.paymentMethod === 'offline'

  return (
    <View className={styles.page}>
      <View className={styles.hero}>
        <Text className={styles.heroStatus}>{manualPending ? '待确认收款' : orderStatusText(order.status)}</Text>
        <Text className={styles.heroTitle}>{order.event?.title || '演出票务'}</Text>
        <Text className={styles.heroMeta}>{order.session ? sessionTimeText(order.session.startAt) : '场次时间待定'}</Text>
        {!!order.venue?.name && <Text className={styles.heroMeta}>{order.venue.name}</Text>}
      </View>

      {order.status === 'pending_payment' && (
        <View className={styles.payCard}>
          <View>
            <Text className={styles.payTitle}>
              {manualPending ? '待确认收款 ' : '待支付 '}
              {moneyText(order.payableAmount)}
            </Text>
            <Text className={styles.payHint}>
              {manualPending
                ? '请到售票窗口付款或扫收款码，工作人员确认到账后自动出票（本页每 5 秒自动刷新）'
                : `剩余 ${countdownText(remain)}，超时未支付将自动释放座位`}
            </Text>
          </View>
          <View className={styles.payActions}>
            <Text className={styles.cancelLink} onClick={cancelOrder}>
              取消
            </Text>
            {manualPending ? (
              <View className={styles.payBtn} onClick={pay}>
                <Text className={styles.payBtnText}>{busy ? '加载中…' : '付款说明'}</Text>
              </View>
            ) : (
              <View className={styles.payBtn} onClick={pay}>
                <Text className={styles.payBtnText}>{busy ? '支付中…' : '立即支付'}</Text>
              </View>
            )}
          </View>
        </View>
      )}

      {issued && order.tickets.length > 0 && (
        <View className={styles.ticketSection}>
          <Text className={styles.sectionTitle}>电子票 · {order.tickets.length} 张</Text>
          {order.tickets.map(ticket => (
            <View className={styles.ticketCard} key={ticket.ticketNo}>
              <View className={styles.ticketHead}>
                <View>
                  <Text className={styles.ticketNo}>票号 {ticket.ticketNo}</Text>
                  <Text className={styles.ticketSeat}>座位 {ticket.seatLabel}</Text>
                </View>
                <Text
                  className={ticket.status === 'valid' ? styles.ticketStatusValid : styles.ticketStatus}
                >
                  {E_TICKET_STATUS_TEXT[ticket.status] || ticket.status}
                </Text>
              </View>
              <View className={styles.codeBox}>
                <Text className={styles.codeLabel}>
                  {ticket.status === 'valid' ? '核销码 · 出示给工作人员扫码' : '核销码已失效'}
                </Text>
                {ticket.status === 'valid' ? (
                  <View className={styles.qrWrap}>
                    <QrCode value={ticket.qrPayload} sizePx={216} />
                  </View>
                ) : (
                  <View className={styles.qrDisabled}>
                    <Text className={styles.qrDisabledText}>
                      该票当前状态为「{E_TICKET_STATUS_TEXT[ticket.status] || ticket.status}」，不可再核销
                    </Text>
                  </View>
                )}
                <View className={styles.copyBtn} onClick={() => copy(ticket.qrPayload, '核销码已复制')}>
                  <Text className={styles.copyText}>复制核销码</Text>
                </View>
                {ticket.status === 'valid' && (
                  <Text className={styles.codeHint}>扫码失败时请调亮屏幕，或点击上方按钮复制核销码交由工作人员手动核验</Text>
                )}
              </View>
            </View>
          ))}
          <Text className={styles.ticketTip}>入场时向工作人员出示本页核销码，工作人员核验后即完成验票。</Text>
        </View>
      )}

      {!issued && order.status !== 'pending_payment' && (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>
            该订单当前状态为「{orderStatusText(order.status)}」，暂无可使用的电子票。
          </Text>
        </View>
      )}

      <View className={styles.card}>
        <Text className={styles.cardTitle}>订单信息</Text>
        <View className={styles.infoRow}>
          <Text className={styles.infoLabel}>订单号</Text>
          <Text className={styles.infoValue} onClick={() => copy(order.orderNo, '订单号已复制')}>
            {order.orderNo}
          </Text>
        </View>
        <View className={styles.infoRow}>
          <Text className={styles.infoLabel}>取票人</Text>
          <Text className={styles.infoValue}>
            {order.customerName} · {maskPhone(order.phone)}
          </Text>
        </View>
        <Text className={styles.privacyTip}>🛡 手机号与证件号已脱敏展示，仅用于本次预约取票核验。</Text>
        {!!order.idCardMasked && (
          <View className={styles.infoRow}>
            <Text className={styles.infoLabel}>身份证</Text>
            <Text className={styles.infoValue}>{order.idCardMasked}</Text>
          </View>
        )}
        {order.items.map((item, index) => (
          <View className={styles.infoRow} key={`${item.ticketName}-${index}`}>
            <Text className={styles.infoLabel}>{item.ticketName}</Text>
            <Text className={styles.infoValue}>
              {item.unitPrice > 0 ? `${moneyText(item.unitPrice)} × ${item.quantity}` : `${item.quantity} 张（免费）`}
            </Text>
          </View>
        ))}
        <View className={styles.infoRow}>
          <Text className={styles.infoLabel}>实付金额</Text>
          <Text className={styles.infoStrong}>{order.paidAmount > 0 ? moneyText(order.paidAmount) : '¥0'}</Text>
        </View>
        {!!order.venue?.address && (
          <View className={styles.infoRow}>
            <Text className={styles.infoLabel}>演出地点</Text>
            <Text className={styles.infoLink} onClick={copyAddress}>
              {order.venue.address}（复制地址）
            </Text>
          </View>
        )}
      </View>

      <View className={styles.footerTip}>
        <Text className={styles.footerText}>请提前 30 分钟到场，凭电子票核销入场</Text>
      </View>
    </View>
  )
}
