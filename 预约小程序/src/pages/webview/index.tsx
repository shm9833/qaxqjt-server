import { Text, View, WebView, Button as TaroButton } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useEffect, useState } from 'react'
import { wxLogin } from '../../services/ticket'

/**
 * 小程序 web-view 承载 H5 预约页
 * 流程：Taro.login 取 code → 后端换客户态 JWT → 以 #wx_token= 传给 H5，
 * 由 js/wx-h5-login.js 消费后写入 localStorage，用户在微信内免登录。
 */
const BOOKING_URL = 'https://www.qaxqjt.cn/booking.html'

/** 站点根域名：web-view 只接受完整 URL，相对路径（如 '/lottery.html'）会直接加载失败 */
const SITE_BASE = 'https://www.qaxqjt.cn'

export default function Webview() {
  const router = useRouter()
  // 通用 web-view 入口（如预约登记页的协议原文）；缺省时保持原「H5 预约页」流程
  let docUrl = ''
  try {
    docUrl = router.params.url ? decodeURIComponent(router.params.url) : ''
  } catch {
    docUrl = router.params.url || ''
  }
  // 相对路径补全为绝对地址：抽奖气泡等入口传的是 '/lottery.html'
  if (docUrl && docUrl.startsWith('/')) {
    docUrl = `${SITE_BASE.replace(/\/$/, '')}${docUrl}`
  }
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [webViewError, setWebViewError] = useState(false)
  const [fullUrl, setFullUrl] = useState('')
  /** 原始 errMsg：web-view 失败时微信给出的唯一可定位信息，必须原样保留并展示 */
  const [errMsg, setErrMsg] = useState('')

  useEffect(() => {
    let alive = true
    /** 通用入口同样注入登录态：抽奖页 gateOf() 靠 ticket_token 判定 ready/guest，
     *  不带 token 一律视为访客（只转盘不触发财务）→ 真实签约用户无法抽奖。 */
    const injectToken = async () => {
      // 已有缓存 token 直接复用；未登录/过期再静默 wxLogin 换新
      let token: string = ''
      try { token = Taro.getStorageSync('ticket_token') || '' } catch { token = '' }
      if (!token) {
        const data = await wxLogin()
        token = data.token
      }
      if (!alive) return
      const openid = Taro.getStorageSync('ticket_openid') || ''
      const params = [
        `wx_token=${encodeURIComponent(token)}`,
        openid ? `wx_openid=${encodeURIComponent(openid)}` : ''
      ].filter(Boolean).join('&')
      const url = `${docUrl}${docUrl.includes('#') ? '&' : '#'}${params}`
      setSrc(url)
      setFullUrl(url)
    }
    if (docUrl) {
      injectToken().catch((err: Error) => {
        if (alive) setError(err?.message || '微信登录失败，请稍后重试')
      })
      return () => {
        alive = false
      }
    }
    wxLogin()
      .then((data) => {
        if (!alive) return
        const params = [
          `wx_token=${encodeURIComponent(data.token)}`,
          `wx_openid=${encodeURIComponent(data.user?.openid || '')}`
        ].join('&')
        const url = `${BOOKING_URL}#${params}`
        setSrc(url)
        setFullUrl(url)
      })
      .catch((err: Error) => {
        if (alive) setError(err?.message || '微信登录失败，请稍后重试')
      })
    return () => {
      alive = false
    }
  }, [docUrl])

  /** web-view 加载失败
   * 关键：保留微信给出的原始 errMsg（域名未配置 / 网络失败 / 页面不存在 各不相同），
   * 统一文案会让用户与客服都无法判断原因；同时落日志便于事后定位。
   */
  const handleWebViewError = (event: any) => {
    const raw: string = event?.detail?.errMsg || ''
    setWebViewError(true)
    setErrMsg(raw)
    setError('页面加载失败')
    console.error('[webview] 页面加载失败', JSON.stringify({ errMsg: raw, url: fullUrl }))
  }

  /** 域名类错误（业务域名白名单未配置）单独给一句可执行提示 */
  const domainError = /domain|合法域名|业务域名|url not in/i.test(errMsg)

  const copyLink = () => {
    const urlToCopy = fullUrl || BOOKING_URL
    Taro.setClipboardData({
      data: urlToCopy,
      success: () => {
        Taro.showToast({ title: '链接已复制', icon: 'success' })
      },
      fail: () => {
        Taro.showToast({ title: '复制失败，请重试', icon: 'none' })
      }
    })
  }

  const retry = () => {
    setError('')
    setWebViewError(false)
    setErrMsg('')
    // 重新加载：重新设置 src 触发 web-view 刷新
    const currentSrc = src
    setSrc('')
    setTimeout(() => setSrc(currentSrc), 100)
  }

  if (error) {
    return (
      <View style={{ padding: '120rpx 48rpx' }}>
        <Text style={{ display: 'block', textAlign: 'center', color: '#1B4B7F', fontSize: '30rpx', marginBottom: '32rpx', lineHeight: '1.6' }}>
          {error}
        </Text>
        <Text style={{ display: 'block', textAlign: 'center', color: '#8FA0B2', fontSize: '28rpx', marginBottom: '24rpx', lineHeight: '1.6' }}>
          {webViewError
            ? '您可以复制链接到浏览器打开，或稍后重试'
            : '请检查网络后重试，或复制链接到浏览器打开'}
        </Text>
        {domainError && (
          <Text style={{ display: 'block', textAlign: 'center', color: '#B3541E', fontSize: '26rpx', marginBottom: '16rpx', lineHeight: '1.6' }}>
            该文档域名未在小程序后台「业务域名」中配置，运营配置后即可正常打开；您也可复制链接到浏览器查看。
          </Text>
        )}
        {!!errMsg && (
          <Text style={{ display: 'block', textAlign: 'center', color: '#A8B4C0', fontSize: '22rpx', marginBottom: '48rpx', lineHeight: '1.6' }}>
            错误码：{errMsg}
          </Text>
        )}
        <TaroButton
          style={{
            marginBottom: '24rpx',
            backgroundColor: '#1B4B7F',
            color: '#FFFFFF',
            fontSize: '32rpx',
            borderRadius: '12rpx'
          }}
          onClick={retry}
        >
          重试
        </TaroButton>
        <TaroButton
          style={{
            backgroundColor: '#F8F6F1',
            color: '#1B4B7F',
            fontSize: '32rpx',
            borderRadius: '12rpx',
            border: '2rpx solid #1B4B7F'
          }}
          onClick={copyLink}
        >
          复制链接
        </TaroButton>
      </View>
    )
  }

  if (!src) {
    return (
      <View style={{ padding: '120rpx 48rpx' }}>
        <Text style={{ display: 'block', textAlign: 'center', color: '#8FA0B2', fontSize: '28rpx' }}>
          正在加载页面…
        </Text>
      </View>
    )
  }

  return <WebView src={src} onError={handleWebViewError} />
}
