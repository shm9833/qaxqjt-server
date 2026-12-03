import Taro from '@tarojs/taro'
import { create } from 'zustand'

const STORAGE_KEY = 'qax_privacy_agreed_at'

interface PrivacyState {
  /** 用户是否已同意隐私政策（本地记忆，便于进入页面即展示完整功能） */
  agreed: boolean
  agreedAt: string | null
  markAgreed: () => void
  /** 撤回授权：清除本地标记与登录态，回到未授权状态 */
  withdraw: () => void
}

function readAgreedAt(): string | null {
  try {
    return (Taro.getStorageSync(STORAGE_KEY) as string) || null
  } catch {
    return null
  }
}

const initialAgreedAt = readAgreedAt()

export const usePrivacyStore = create<PrivacyState>((set) => ({
  agreed: Boolean(initialAgreedAt),
  agreedAt: initialAgreedAt,
  markAgreed: () => {
    const at = new Date().toISOString()
    try {
      Taro.setStorageSync(STORAGE_KEY, at)
    } catch {
      // 存储不可用时仅保留内存态
    }
    set({ agreed: true, agreedAt: at })
  },
  withdraw: () => {
    try {
      Taro.removeStorageSync(STORAGE_KEY)
      Taro.removeStorageSync('ticket_token')
      Taro.removeStorageSync('ticket_openid')
      Taro.removeStorageSync('ticket_user')
    } catch {
      // 忽略存储异常
    }
    set({ agreed: false, agreedAt: null })
  }
}))
