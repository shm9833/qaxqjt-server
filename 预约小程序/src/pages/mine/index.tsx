import { Switch, Text, View } from '@tarojs/components'
import type { BaseEventOrig, ButtonProps, SwitchProps } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useState } from 'react'
import Button from '../../components/Button'
import MaskedText from '../../components/MaskedText'
import PrivacyConsent from '../../components/PrivacyConsent'
import PrivacyEntry from '../../components/PrivacyEntry'
import Tag from '../../components/Tag'
import { usePrivacyConsent } from '../../hooks/usePrivacyConsent'
import { useTabBarSync } from '../../hooks/useTabBarSync'
import { getBookings, getProfile, getStats } from '../../services/api'
import { getUnread, getUnreadTotal, subscribeUnread } from '../../services/messages'
import { onRealtimeChange } from '../../services/realtime'
import { bindWxPhone, getWxProfile, wxLogin } from '../../services/ticket'
import type { WxUserProfile } from '../../services/ticket'
import { CURRENT_VERSION, isAutoCheckEnabled, setAutoCheckEnabled } from '../../services/version'
import { usePrivacyStore } from '../../stores/privacy'
import type { UserProfile } from '../../types'
import { maskPhone } from '../../utils/format'
import { useSmokeProbe } from '../../utils/smokeProbe'
import styles from './index.module.scss'

const PHONE = '13993839833'

/** 登录整体耗时上限：wx.login 取 code + 后端兑换 token 共用 */
const LOGIN_TIMEOUT = 15000

/** 给任意 Promise 加超时，确保按钮点击后一定会落到成功或失败分支 */
function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(message))
    }, ms)
    task.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

/** 把底层错误翻译成用户看得懂、能据此行动的一句话 */
function explainLoginError(err: unknown): string {
  const raw = String((err as Error)?.message || err || '')
  if (!raw) return '微信登录失败，请稍后重试'
  if (/超时|timeout/i.test(raw)) return '登录超时，请检查 Wi‑Fi 或移动数据后重试'
  if (/invalid code|rid:/i.test(raw)) return '登录凭证已失效，请再点一次「重新登录」'
  if (/domain|合法域名/i.test(raw)) return '网络域名未在小程序后台配置，请联系剧团技术支持'
  if (/网络|network|ssl|handshake/i.test(raw)) return '网络连接失败，请切换网络后重试'
  if (/112|privacy|隐私/i.test(raw)) return '请先同意隐私保护指引后再登录'
  return raw
}

type LoginTip = { tone: 'info' | 'error' | 'success'; text: string }

const MENU = [
  { key: 'orders', label: '我的预约', desc: '查看全部预约记录' },
  { key: 'my-tickets', label: '我的票夹', desc: '电子票 · 验票码' },
  { key: 'plays', label: '演出排期', desc: '看看最近演什么' },
  { key: 'webview', label: '网页版预约', desc: '在微信内打开完整预约页面' },
  { key: 'about', label: '剧团介绍', desc: '秦安县秦剧团文化演出有限公司' },
  { key: 'faq', label: '常见问题', desc: '预约、取票与退改' },
  { key: 'call', label: '联系剧团', desc: PHONE }
]

export default function Mine() {
  useTabBarSync(3)
  useSmokeProbe('pages/mine/index', ['#smoke-mine-root', '#smoke-mine-stats'])
  const privacy = usePrivacyConsent()
  const privacyAgreed = usePrivacyStore((state) => state.agreed)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [stats, setStats] = useState({ total: 0, active: 0, tickets: 0 })
  const [wxUser, setWxUser] = useState<WxUserProfile | null>(null)
  const [wxBusy, setWxBusy] = useState(false)
  const [loginTip, setLoginTip] = useState<LoginTip | null>(null)
  const [autoCheckUpdate, setAutoCheckUpdate] = useState(true)
  const [unread, setUnread] = useState(getUnreadTotal())

  const onToggleAutoCheck = (event: BaseEventOrig<SwitchProps.onChangeEventDetail>) => {
    const enabled = !!event.detail.value
    setAutoCheckUpdate(enabled)
    setAutoCheckEnabled(enabled)
  }

  useDidShow(() => {
    setProfile(getProfile())
    setAutoCheckUpdate(isAutoCheckEnabled())
    // 先与后台同步预约状态（确认 / 驳回 / 换设备回填），再统计，避免「进行中」长期滞后
    getBookings('all')
      .catch(() => undefined)
      .then(() => setStats(getStats()))
    // 已有会话则向后台校验；无会话不自动登录，等用户点「微信一键登录」
    if (Taro.getStorageSync('ticket_token')) {
      getWxProfile()
        .then(({ user }) => setWxUser(user))
        .catch(() => setWxUser(null))
    } else {
      // 撤回隐私授权/退出登录后 token 已被清除，同步清空页面登录态，避免残留旧用户信息
      setWxUser(null)
    }
    // 每次进入「我的」拉一次未读汇总，红点与消息中心保持一致
    getUnread().catch(() => undefined)
  })

  // 未读数在本机内共享：消息页标记已读 / 全部已读后，入口红点同步收敛
  useEffect(() => subscribeUnread(setUnread), [])

  // 实时同步：后台推送新消息（message 域）时刷新未读数
  useEffect(() => {
    const off = onRealtimeChange((domain) => {
      if (domain !== 'message') return
      getUnread().catch(() => undefined)
    })
    return () => {
      off()
    }
  }, [])

  const onWxLogin = async () => {
    if (wxBusy) return
    setWxBusy(true)
    // 反馈全部落在页面内（卡片状态文案 + 按钮文案），不再依赖 showLoading/showToast：
    // 安卓真机上原生 loading 与 toast/modal 互斥且有竞态，会把结果提示吞掉，表现为「点了没反应」
    setLoginTip({ tone: 'info', text: '正在调起微信登录…' })
    try {
      const data = await withTimeout(wxLogin(), LOGIN_TIMEOUT, '登录超时，请检查网络后重试')
      setWxUser(data.user)
      setLoginTip({ tone: 'success', text: '登录成功，订单与电子票已同步' })
      Taro.showToast({ title: '登录成功', icon: 'success' })
    } catch (err) {
      const text = explainLoginError(err)
      // 错误不仅要弹窗，还必须留在页面上，用户关掉弹窗后仍能看到原因
      setLoginTip({ tone: 'error', text })
      Taro.showModal({
        title: '微信登录未完成',
        content: text,
        showCancel: false,
        confirmText: '知道了'
      })
    } finally {
      setWxBusy(false)
    }
  }

  const onGetPhone = async (e: BaseEventOrig<ButtonProps.onGetPhoneNumberEventDetail>) => {
    const detail = e?.detail || {}
    if (!detail.errMsg || !detail.errMsg.includes('ok')) {
      // 区分「用户主动取消」与「授权能力不可用」，后者给出可见原因，避免点了没有任何反馈
      if (String(detail.errMsg || '').includes('deny') || String(detail.errMsg || '').includes('cancel')) {
        return Taro.showToast({ title: '已取消授权，可手动填写', icon: 'none' })
      }
      return Taro.showModal({
        title: '手机号授权未完成',
        content: String(detail.errMsg || '微信未返回授权结果，可改用手动填写手机号'),
        showCancel: false,
        confirmText: '知道了'
      })
    }
    setWxBusy(true)
    setLoginTip({ tone: 'info', text: '正在校验微信授权…' })
    try {
      const payload = detail.code
        ? { code: detail.code }
        : { encryptedData: detail.encryptedData, iv: detail.iv }
      const data = await withTimeout(bindWxPhone(payload), LOGIN_TIMEOUT, '绑定超时，请检查网络后重试')
      setWxUser(data.user)
      setLoginTip({ tone: 'success', text: '手机号已绑定' })
      Taro.showToast({ title: '手机号已绑定', icon: 'success' })
    } catch (err) {
      const text = explainLoginError(err)
      setLoginTip({ tone: 'error', text })
      Taro.showModal({
        title: '手机号绑定失败',
        content: `${text}，也可改用手动填写`,
        showCancel: false,
        confirmText: '知道了'
      })
    } finally {
      setWxBusy(false)
    }
  }

  const onManualPhone = async () => {
    // 手动填写手机号同样属于收集个人信息：未取得同意前先弹出隐私授权说明
    const ok = await privacy.ensure()
    if (!ok) {
      return Taro.showToast({ title: '需先同意《用户服务协议》与《隐私政策》', icon: 'none' })
    }
    // Taro 类型未同步微信 showModal 的 editable 能力（运行时已支持），此处按参数类型转换
    const res = await Taro.showModal({
      title: '绑定手机号',
      editable: true,
      placeholderText: '请输入 11 位手机号'
    } as unknown as Parameters<typeof Taro.showModal>[0])
    const phone = String((res as unknown as { content?: string }).content || '').trim()
    if (!res.confirm) return
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      return Taro.showToast({ title: '手机号格式不正确', icon: 'none' })
    }
    setWxBusy(true)
    try {
      const data = await withTimeout(bindWxPhone({ phone }), LOGIN_TIMEOUT, '绑定超时，请检查网络后重试')
      setWxUser(data.user)
      setLoginTip({ tone: 'success', text: '手机号已绑定' })
      Taro.showToast({ title: '手机号已绑定', icon: 'success' })
    } catch (err) {
      const text = explainLoginError(err)
      setLoginTip({ tone: 'error', text })
      Taro.showToast({ title: text, icon: 'none', duration: 2500 })
    } finally {
      setWxBusy(false)
    }
  }

  const onMenu = (key: string) => {
    if (key === 'orders') return Taro.switchTab({ url: '/pages/orders/index' })
    if (key === 'plays') return Taro.switchTab({ url: '/pages/plays/index' })
    if (key === 'call') {
      return Taro.makePhoneCall({ phoneNumber: PHONE }).catch(() => undefined)
    }
    return Taro.navigateTo({ url: `/pages/${key}/index` })
  }

  const openPrivacy = () => {
    Taro.navigateTo({ url: '/pages/privacy/index' }).catch(() => undefined)
  }

  const openTerms = () => {
    Taro.navigateTo({ url: '/pages/terms/index' }).catch(() => undefined)
  }

  const openMessages = () => {
    Taro.navigateTo({ url: '/pages/message/index' }).catch(() => undefined)
  }

  /** 登录/绑定结果的页面内提示样式（不依赖原生浮层，安卓上一定可见） */
  const tipClass = (tone: LoginTip['tone']) =>
    tone === 'error' ? styles.wxTipError : tone === 'success' ? styles.wxTipSuccess : styles.wxTipInfo

  return (
    <View className={`${styles.page} qax-page-enter`} id='smoke-mine-root'>
      <View className={styles.header}>
        <View className={styles.avatar}>
          <Text className={styles.avatarText}>{profile?.name ? profile.name.slice(0, 1) : '戏'}</Text>
        </View>
        <View className={styles.profile}>
          <Text className={styles.name}>{profile?.name || '未填写预约信息'}</Text>
          <Text className={styles.phone}>
            {profile?.phone ? maskPhone(profile.phone) : '首次预约时自动记住姓名与手机号'}
          </Text>
        </View>
        <View className={styles.privacyBadge}>
          <Text className={styles.privacyBadgeIcon}>🛡</Text>
          <Text className={styles.privacyBadgeText}>{privacyAgreed ? '已保护' : '待授权'}</Text>
        </View>
      </View>

      <View className={styles.body}>
        <PrivacyEntry text='手机号与证件信息仅用于预约取票，页面展示默认脱敏。' />

        <View className={styles.wxCard}>
          {wxUser ? (
            <>
              <View className={styles.wxInfo}>
                <View className={styles.wxTitleRow}>
                  <Text className={styles.wxTitle}>微信已登录</Text>
                  <Tag tone='success'>安全登录</Tag>
                </View>
                <Text className={styles.wxDesc}>
                  {wxUser.phone ? (
                    <>
                      手机号 <MaskedText value={wxUser.phone} kind='phone' />
                    </>
                  ) : (
                    '绑定手机号后可在本机查看票券'
                  )}
                </Text>
              </View>
              {wxUser.phone ? (
                <Button variant='ghost' size='sm' block={false} onClick={onManualPhone} disabled={wxBusy}>
                  更换手机号
                </Button>
              ) : (
                <View className={styles.wxActions}>
                  <Button
                    size='sm'
                    block={false}
                    openType='getPhoneNumber'
                    onGetPhoneNumber={onGetPhone}
                    disabled={wxBusy}
                  >
                    一键绑定手机号
                  </Button>
                  <Button variant='ghost' size='sm' block={false} onClick={onManualPhone} disabled={wxBusy}>
                    手动填写
                  </Button>
                </View>
              )}
              {loginTip && <Text className={tipClass(loginTip.tone)}>{loginTip.text}</Text>}
            </>
          ) : (
            <>
              <View className={styles.wxInfo}>
                <Text className={styles.wxTitle}>微信授权登录</Text>
                <Text className={styles.wxDesc}>登录后可同步订单与电子票，换设备不丢失</Text>
              </View>
              <Button size='sm' block={false} onClick={onWxLogin} disabled={wxBusy}>
                {wxBusy ? '登录中…' : loginTip?.tone === 'error' ? '重新登录' : '微信一键登录'}
              </Button>
              {loginTip && <Text className={tipClass(loginTip.tone)}>{loginTip.text}</Text>}
            </>
          )}
        </View>

        <View className={styles.stats} id='smoke-mine-stats'>
          <View className={styles.statItem}>
            <Text className={styles.statValue}>{stats.total}</Text>
            <Text className={styles.statLabel}>预约总数</Text>
          </View>
          <View className={styles.statDivider} />
          <View className={styles.statItem}>
            <Text className={styles.statValue}>{stats.active}</Text>
            <Text className={styles.statLabel}>进行中</Text>
          </View>
          <View className={styles.statDivider} />
          <View className={styles.statItem}>
            <Text className={styles.statValue}>{stats.tickets}</Text>
            <Text className={styles.statLabel}>预约人次</Text>
          </View>
        </View>

        <View className={styles.menu}>
          <View className={styles.menuItem} onClick={openMessages}>
            <View className={styles.menuBody}>
              <View className={styles.msgTitleRow}>
                <Text className={styles.menuLabel}>消息中心</Text>
                {unread > 0 && <Text className={styles.msgBadge}>{unread > 99 ? '99+' : unread}</Text>}
              </View>
              <Text className={styles.menuDesc}>预约、订单、退款与系统通知</Text>
            </View>
            <Text className={styles.arrow}>〉</Text>
          </View>
          <View className={styles.menuItem} onClick={openPrivacy}>
            <View className={styles.menuBody}>
              <Text className={styles.menuLabel}>隐私与授权</Text>
              <Text className={styles.menuDesc}>信息收集清单 · 保存期限 · 撤回授权</Text>
            </View>
            <Tag tone={privacyAgreed ? 'water' : 'warning'}>{privacyAgreed ? '已授权' : '未授权'}</Tag>
            <Text className={styles.arrow}>〉</Text>
          </View>
          <View className={styles.menuItem} onClick={openTerms}>
            <View className={styles.menuBody}>
              <Text className={styles.menuLabel}>用户服务协议</Text>
              <Text className={styles.menuDesc}>预约购票规则 · 支付退款 · 服务条款</Text>
            </View>
            <Text className={styles.arrow}>〉</Text>
          </View>
          {MENU.map((item) => (
            <View className={styles.menuItem} key={item.key} onClick={() => onMenu(item.key)}>
              <View className={styles.menuBody}>
                <Text className={styles.menuLabel}>{item.label}</Text>
                <Text className={styles.menuDesc}>{item.desc}</Text>
              </View>
              <Text className={styles.arrow}>〉</Text>
            </View>
          ))}
          <View className={styles.menuItem}>
            <View className={styles.menuBody}>
              <Text className={styles.menuLabel}>自动检查更新</Text>
              <Text className={styles.menuDesc}>启动时检测新版本并提示升级</Text>
            </View>
            <Switch checked={autoCheckUpdate} color='#1B4B7F' onChange={onToggleAutoCheck} />
          </View>
        </View>

        <View className={styles.footer}>
          <Text className={styles.footerTitle}>秦安县秦剧团文化演出有限公司云端预约管理系统</Text>
          <Text className={styles.footerSub}>版本 V{CURRENT_VERSION}</Text>
          <Text className={styles.footerSub}>陇ICP备2026010386号-1</Text>
        </View>
      </View>

      <PrivacyConsent visible={privacy.visible} onAgree={privacy.confirm} onReject={privacy.reject} />
    </View>
  )
}
