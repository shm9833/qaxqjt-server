import Taro from '@tarojs/taro'
import { request } from './http'

/**
 * 小程序订阅消息
 *
 * 约定：
 *   1) 模板 ID 由后端配置中心下发（GET /ticket/public/subscribe/templates），小程序不硬编码
 *   2) requestSubscribeMessage 必须在用户点击事件的同步阶段调用，故模板 ID 需提前预取缓存
 *   3) 用户勾选结果回传后端留痕（POST /ticket/public/subscribe/authorize）
 */

export type SubscribeScene = 'order' | 'payment' | 'reminder'

export interface SubscribeTemplateIds {
  order: string
  payment: string
  reminder: string
}

export interface SubscribeResult {
  /** 用户点了「允许」的模板 */
  accepted: string[]
  /** 用户点了「拒绝」的模板 */
  rejected: string[]
  /** 被后台封禁的模板 */
  banned: string[]
  /** 微信原始回执，排查用 */
  raw: any
}

const CACHE_KEY = 'ticket_subscribe_templates'
const CACHE_TTL = 12 * 60 * 60 * 1000

/** 读取缓存的模板 ID（同步，供点击事件内立即调用） */
export function cachedTemplateIds(): SubscribeTemplateIds | null {
  const cached = Taro.getStorageSync(CACHE_KEY)
  if (!cached || !cached.ids) return null
  if (cached.at && Date.now() - cached.at > CACHE_TTL) return null
  return cached.ids as SubscribeTemplateIds
}

/** 拉取并缓存模板 ID（进页面时预取；失败静默，不影响下单） */
export async function prefetchTemplateIds(): Promise<SubscribeTemplateIds | null> {
  const cached = cachedTemplateIds()
  if (cached) return cached
  try {
    const ids = await request<SubscribeTemplateIds>('/ticket/public/subscribe/templates')
    Taro.setStorageSync(CACHE_KEY, { at: Date.now(), ids })
    return ids
  } catch {
    return null
  }
}

/**
 * 发起订阅授权（必须在点击事件里直接调用，之前不要 await 网络请求）
 * @param scene order：预约环节（一次请求 预约成功 + 支付成功 + 开演提醒，避免多次弹窗）
 *              payment：再次支付已有订单时只请求支付成功
 */
export function requestSubscribe(scene: SubscribeScene): Promise<SubscribeResult> {
  const ids = cachedTemplateIds()
  const wanted =
    scene === 'payment'
      ? [ids?.payment]
      : [ids?.order, ids?.payment, ids?.reminder]
  const tmplIds = wanted.filter((id): id is string => !!id).slice(0, 3)
  const empty: SubscribeResult = { accepted: [], rejected: [], banned: [], raw: null }
  if (!tmplIds.length) return Promise.resolve(empty)

  return new Promise<SubscribeResult>(resolve => {
    // 注：@tarojs/taro 该版本 requestSubscribeMessage 的 d.ts 参数形状与微信原生不一致，这里按原生 API 传参
    Taro.requestSubscribeMessage({
      tmplIds,
      success: (res: any) => {
        const accepted: string[] = []
        const rejected: string[] = []
        const banned: string[] = []
        tmplIds.forEach(id => {
          const status = String(res?.[id] || '')
          if (status === 'accept') accepted.push(id)
          else if (status === 'ban') banned.push(id)
          else if (status) rejected.push(id)
        })
        resolve({ accepted, rejected, banned, raw: res })
      },
      // 用户取消 / 基础库不支持：按拒绝处理，不打断主流程
      fail: () => resolve(empty)
    } as any)
  })
}

/** 授权结果回传后端（失败静默，仅影响统计与开演提醒可达性） */
export async function reportAuthorize(
  scene: SubscribeScene,
  orderNo: string | undefined,
  result: SubscribeResult | null
): Promise<void> {
  if (!result) return
  const results = [
    ...result.accepted.map(templateId => ({ templateId, status: 'accept' })),
    ...result.rejected.map(templateId => ({ templateId, status: 'reject' })),
    ...result.banned.map(templateId => ({ templateId, status: 'ban' }))
  ]
  if (!results.length) return
  try {
    await request('/ticket/public/subscribe/authorize', {
      method: 'POST',
      data: { scene, orderNo, results }
    })
  } catch {
    // 授权留痕失败不打扰用户
  }
}
