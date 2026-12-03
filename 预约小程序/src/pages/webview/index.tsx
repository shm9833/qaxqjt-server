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

export default function Webview() {
  const router = useRouter()
  // 通用 web-view 入口（如预约登记页的协议原文）；缺省时保持原「H5 预约页」流程
  let docUrl = ''
  try {
    docUrl = router.params.url ? decodeURIComponent(router.params.url) : ''
  } catch {
    docUrl = router.params.url || ''
  }
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [webViewError, setWebViewError] = useState(false)
  const [fullUrl, setFullUrl] = useState('')

  useEffect(() => {
    let alive = true
    if (docUrl) {
      setSrc(docUrl)
      setFullUrl(docUrl)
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

  const handleWebViewError = () => {
    setWebViewError(true)
    setError('页面加载失败')
  }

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
        <Text style={{ display: 'block', textAlign: 'center', color: '#8FA0B2', fontSize: '28rpx', marginBottom: '48rpx', lineHeight: '1.6' }}>
          {webViewError
            ? '您可以复制链接到浏览器打开，或稍后重试'
            : '请检查网络后重试，或复制链接到浏览器打开'}
        </Text>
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
