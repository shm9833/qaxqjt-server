import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PRIVACY_AGREE_BUTTON_ID } from '../components/PrivacyConsent'
import { usePrivacyStore } from '../stores/privacy'

type NativeResolver = (result: Record<string, unknown>) => void

/**
 * 隐私授权守卫：
 * - 监听微信 onNeedPrivacyAuthorization，统一以自建弹窗承接
 * - ensure() 用于调用隐私接口前的主动校验
 */
export function usePrivacyConsent() {
  const agreed = usePrivacyStore((state) => state.agreed)
  const markAgreed = usePrivacyStore((state) => state.markAgreed)
  const [visible, setVisible] = useState(false)
  const nativeResolver = useRef<NativeResolver | null>(null)
  const pendingResolve = useRef<((ok: boolean) => void) | null>(null)

  useEffect(() => {
    if (process.env.TARO_ENV !== 'weapp') return
    const api = Taro as unknown as {
      onNeedPrivacyAuthorization?: (handler: (resolve: NativeResolver) => void) => void
      offNeedPrivacyAuthorization?: (handler: (resolve: NativeResolver) => void) => void
    }
    const handler = (resolve: NativeResolver) => {
      nativeResolver.current = resolve
      setVisible(true)
    }
    api.onNeedPrivacyAuthorization?.(handler)
    return () => api.offNeedPrivacyAuthorization?.(handler)
  }, [])

  const settle = useCallback((ok: boolean) => {
    setVisible(false)
    pendingResolve.current?.(ok)
    pendingResolve.current = null
  }, [])

  const confirm = useCallback(() => {
    nativeResolver.current?.({ buttonId: PRIVACY_AGREE_BUTTON_ID, event: 'agree' })
    nativeResolver.current = null
    markAgreed()
    settle(true)
  }, [markAgreed, settle])

  const reject = useCallback(() => {
    nativeResolver.current?.({ buttonId: PRIVACY_AGREE_BUTTON_ID, event: 'disagree' })
    nativeResolver.current = null
    settle(false)
  }, [settle])

  /** 主动校验：已同意直接放行，否则弹出说明，等待用户选择 */
  const ensure = useCallback(async () => {
    if (process.env.TARO_ENV !== 'weapp') return true
    if (agreed) return true
    setVisible(true)
    return new Promise<boolean>((resolve) => {
      pendingResolve.current = resolve
    })
  }, [agreed])

  return { visible, agreed, ensure, confirm, reject }
}
