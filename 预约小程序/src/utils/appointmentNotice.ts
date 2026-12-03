import Taro from '@tarojs/taro'

/** 预约成功提示在首页展示 10 分钟，过期自动失效 */
const KEY = 'qaxqjt_appointment_notice'
const TTL = 10 * 60 * 1000

export interface AppointmentNotice {
  appointmentNo: string
  at: number
}

export function saveAppointmentNotice(appointmentNo: string): void {
  if (!appointmentNo) return
  try {
    Taro.setStorageSync(KEY, JSON.stringify({ appointmentNo, at: Date.now() }))
  } catch {
    // 存储不可用时静默降级，不阻断首页跳转
  }
}

export function readAppointmentNotice(): AppointmentNotice | null {
  try {
    const raw = Taro.getStorageSync(KEY)
    if (!raw) return null
    const data = JSON.parse(String(raw)) as AppointmentNotice
    if (!data || !data.appointmentNo || !data.at || Date.now() - data.at > TTL) {
      Taro.removeStorageSync(KEY)
      return null
    }
    return data
  } catch {
    return null
  }
}

export function clearAppointmentNotice(): void {
  try {
    Taro.removeStorageSync(KEY)
  } catch {
    // 忽略清理失败
  }
}
