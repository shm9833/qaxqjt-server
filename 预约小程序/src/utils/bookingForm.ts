import type { PricingMiscOverride } from './pricing'

/** 预约登记表表单值（与网页 booking.html 字段一一对应） */
export interface BookingFormValues {
  customerName: string
  phone: string
  organization: string
  serviceType: string
  /** 场次数量（表单里是字符串，校验时转数值） */
  shows: string
  preferredStartDate: string
  venue: string
  remarks: string
  agreed: boolean
}

/** 协议门禁提示：与页面实际展示的五项协议名称保持一致 */
export const AGREE_NOTICE_MESSAGE =
  '提交预约前必须阅读并勾选《用户服务协议》《隐私政策》《预约服务流程与交付标准》《违约民事责任细则》《未成年人保护政策》全部条款'

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`
}

/** 今天（YYYY-MM-DD，本地时区） */
export function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 手机号校验（与网页 Utils.isPhone 一致） */
export function isPhone(phone: string): boolean {
  return /^1[3-9]\d{9}$/.test(String(phone || '').trim())
}

/** 剧名统一加书名号：已含《》时不再叠加 */
export function playTitle(raw: string): string {
  const t = String(raw == null ? '' : raw).trim()
  if (!t) return ''
  return /[《》]/.test(t) ? t : `《${t}》`
}

/** 读取费用约定；全部留空返回 null（按档位标准自动估算） */
export function buildMiscOverride(
  transport: string,
  living: string,
  payer: 'troupe' | 'client'
): PricingMiscOverride | null {
  const t = String(transport || '').trim()
  const l = String(living || '').trim()
  const waived = payer === 'client'
  const hasT = t !== '' && isFinite(Number(t)) && Number(t) >= 0
  const hasL = !waived && l !== '' && isFinite(Number(l)) && Number(l) >= 0
  if (!hasT && !waived && !hasL) return null
  return {
    transportFee: hasT ? Number(t) : null,
    livingFee: hasL ? Number(l) : null,
    livingWaived: waived
  }
}

/**
 * 校验预约登记表（规则与提示文案与网页 FormValidator.validateAppointment 一致）
 * @returns 字段名 → 错误提示；空对象表示通过
 */
export function validateBookingForm(values: BookingFormValues): Record<string, string> {
  const errors: Record<string, string> = {}
  const name = String(values.customerName || '').trim()
  const phone = String(values.phone || '').trim()
  const org = String(values.organization || '').trim()
  const serviceType = String(values.serviceType || '').trim()
  const venue = String(values.venue || '').trim()
  const remarks = String(values.remarks || '').trim()
  const date = String(values.preferredStartDate || '').trim()

  if (!name) errors.customerName = '请填写联系人姓名'
  else if (name.length < 2) errors.customerName = '姓名至少2个字符'
  else if (name.length > 30) errors.customerName = '姓名不能超过30个字符'

  if (!phone) errors.phone = '请填写联系电话'
  else if (!isPhone(phone)) errors.phone = '请输入正确的手机号'

  if (org && org.length > 100) errors.organization = '合作单位名称不能超过100个字符'

  if (!serviceType) errors.serviceType = '请选择演出类型'

  const shows = parseInt(values.shows, 10)
  if (!values.shows || isNaN(shows)) errors.shows = '请填写预约场次'
  else if (shows < 1) errors.shows = '场次至少1场'
  else if (shows > 100) errors.shows = '单次预约不超过100场'

  if (!date) {
    errors.preferredStartDate = '请选择首选演出日期'
  } else {
    const parsed = new Date(`${date}T00:00:00`)
    if (isNaN(parsed.getTime())) {
      errors.preferredStartDate = '日期格式不正确'
    } else {
      const normalized = date.length >= 10 ? date.slice(0, 10) : date
      if (normalized < todayStr()) errors.preferredStartDate = '演出日期不能早于今天'
    }
  }

  if (!venue) errors.venue = '请填写演出地点'
  else if (venue.length < 4) errors.venue = '演出地点至少填写 4 个字符（省/县/村）'
  else if (venue.length > 200) errors.venue = '演出地点不能超过200个字符'

  if (remarks && remarks.length > 500) errors.remarks = '备注说明不能超过500个字符'

  if (!values.agreed) errors.agreeBookingNotice = AGREE_NOTICE_MESSAGE

  return errors
}
