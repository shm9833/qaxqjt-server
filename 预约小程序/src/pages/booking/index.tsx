import {
  Checkbox,
  CheckboxGroup,
  Input,
  Label,
  Picker,
  ScrollView,
  Text,
  Textarea,
  View
} from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import {
  createAppointmentRegistration,
  getPlayOptionGroups,
  type PlayOptionGroup
} from '../../services/api'
import { onRealtimeChange } from '../../services/realtime'
import { saveAppointmentNotice } from '../../utils/appointmentNotice'
import {
  AGREE_NOTICE_MESSAGE,
  buildMiscOverride,
  playTitle,
  todayStr,
  validateBookingForm
} from '../../utils/bookingForm'
import { calculatePricing, formatMoney, type PricingResult } from '../../utils/pricing'
import styles from './index.module.scss'

/** 演出类型（与网页 booking.html 下拉选项完全一致） */
const SERVICE_TYPES = [
  '乡村庙会戏曲演出',
  '政府惠民下乡巡演',
  '节庆专场文艺演出',
  '企业商户庆典演出',
  '天水文旅合作演出',
  '校园戏曲研学',
  '网络直播与数字演出',
  '定制剧创作与专项排演',
  '其他'
]
const SERVICE_OPTIONS = ['请选择演出类型', ...SERVICE_TYPES]
const PAYER_OPTIONS = ['剧团承担（计入总金额）', '甲方包干（不计入总金额）']

/** 协议原文（与网页端一致）
 * 本表单收集姓名、手机号、单位等个人信息，同意范围必须包含《用户服务协议》《隐私政策》
 *
 * native：已内置原生协议页的文档走原生页，不经 web-view —— 原生页不受小程序「业务域名」
 * 白名单约束，且与授权弹窗 / 详情页 / 我的 / 结算页等既有入口保持同一条款同一渲染路径。
 */
const DOCS: Array<{ label: string; path: string; native?: string }> = [
  { label: '《用户服务协议》', path: 'terms.html', native: '/pages/terms/index' },
  { label: '《隐私政策》', path: 'privacy.html', native: '/pages/privacy/index' },
  { label: '《预约服务流程与交付标准》', path: 'delivery.html' },
  { label: '《违约民事责任细则》', path: 'breach-liability.html' },
  { label: '《未成年人保护政策》', path: 'minor-policy.html' }
]

/** 单个剧目行：仅当自身勾选状态变化时重渲染，避免点击一项导致整表 34 行全部重渲染 */
const PlayRow = memo(function PlayRow({
  id,
  title,
  checked
}: {
  id: string
  title: string
  checked: boolean
}) {
  return (
    <Label className={checked ? styles.playChipOn : styles.playChip}>
      <Checkbox className={styles.playCheckbox} value={id} checked={checked} color='#1b4b7f' />
      <Text className={checked ? styles.playChipTextOn : styles.playChipText}>{title}</Text>
    </Label>
  )
})

interface PlaySelectorProps {
  groups: PlayOptionGroup[]
  loading: boolean
  error: string
  selectedIds: string[]
  onRetry: () => void
  onChange: (ids: string[]) => void
}

/**
 * 剧目多选区（独立 memo）：
 * 姓名/电话/日期/备注等无关输入变化时不会重渲染整个剧目列表。
 */
const PlaySelector = memo(function PlaySelector({
  groups,
  loading,
  error,
  selectedIds,
  onRetry,
  onChange
}: PlaySelectorProps) {
  return (
    <View className={styles.playsField}>
      <Text className={styles.label}>意向剧目（可多选）</Text>
      {loading && <Text className={styles.playsTip}>正在加载真实剧目清单…</Text>}
      {!loading && !!error && (
        <View className={styles.playsErrorBox}>
          <Text className={styles.playsTip}>剧目清单加载失败，可在备注中填写剧目需求</Text>
          <View className={styles.playsRetry} onClick={onRetry}>
            <Text className={styles.playsRetryText}>重新加载</Text>
          </View>
        </View>
      )}
      {!loading && !error && groups.length === 0 && (
        <Text className={styles.playsTip}>暂无可选剧目，请在下方备注中填写剧目需求</Text>
      )}
      {!loading && groups.length > 0 && (
        <ScrollView scrollY className={styles.playsScroll}>
          <CheckboxGroup onChange={(e) => onChange((e.detail.value || []) as string[])}>
            {groups.map((group) => (
              <View className={styles.playGroup} key={group.name}>
                <Text className={styles.playGroupTitle}>{group.name}</Text>
                <View className={styles.playsGrid}>
                  {group.plays.map((play) => (
                    <PlayRow
                      key={play.id}
                      id={play.id}
                      title={play.title}
                      checked={selectedIds.indexOf(play.id) >= 0}
                    />
                  ))}
                </View>
              </View>
            ))}
          </CheckboxGroup>
        </ScrollView>
      )}
      <Text className={styles.playsHint}>可多选，或在下方备注中填写其他剧目需求</Text>
    </View>
  )
})

/** 价格预览（独立 memo）：仅 pricing 对象变化时重渲染 */
const PricingPreview = memo(function PricingPreview({ pricing }: { pricing: PricingResult }) {
  return (
    <View className={styles.pricingCard}>
      <View className={styles.tierRow}>
        <Text className={styles.tierLabel}>优惠档次：</Text>
        <Text className={styles.tierBadge}>
          {pricing.tier.name} · {pricing.tier.discountText}
        </Text>
      </View>
      <Text className={styles.tierDesc}>{pricing.tier.desc}</Text>
      {pricing.breakdown.map((row) => (
        <View
          className={row.highlight ? styles.priceRowHighlight : styles.priceRow}
          key={row.label}
        >
          <Text className={row.highlight ? styles.priceLabelHighlight : styles.priceLabel}>
            {row.label}
          </Text>
          <Text className={row.highlight ? styles.priceValueHighlight : styles.priceValue}>
            {row.value}
          </Text>
        </View>
      ))}
      {pricing.savedAmount > 0 && (
        <View className={styles.savedRow}>
          <Text className={styles.savedText}>
            🎉 本单累计节省{' '}
            <Text className={styles.savedStrong}>¥{formatMoney(pricing.savedAmount)}</Text>
          </Text>
        </View>
      )}
    </View>
  )
})

export default function BookingRegistration() {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [organization, setOrganization] = useState('')
  const [serviceType, setServiceType] = useState('')
  const [serviceIndex, setServiceIndex] = useState(0)
  const [shows, setShows] = useState('1')
  const [transport, setTransport] = useState('')
  const [livingPayer, setLivingPayer] = useState<'troupe' | 'client'>('troupe')
  const [living, setLiving] = useState('')
  const [date, setDate] = useState('')
  const [venue, setVenue] = useState('')
  const [remarks, setRemarks] = useState('')
  const [agreed, setAgreed] = useState(false)

  const [playGroups, setPlayGroups] = useState<PlayOptionGroup[]>([])
  const [playsLoading, setPlaysLoading] = useState(true)
  const [playsError, setPlaysError] = useState('')
  const [selectedPlayIds, setSelectedPlayIds] = useState<string[]>([])

  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const today = todayStr()

  const loadPlays = useCallback(() => {
    setPlaysLoading(true)
    setPlaysError('')
    getPlayOptionGroups()
      .then((groups) => {
        // 剧名格式只处理一次；分组/组内顺序由接口数据决定，前端不写死
        setPlayGroups(
          groups.map((group) => ({
            name: group.name,
            plays: group.plays.map((play) => ({
              id: play.id,
              title: playTitle(play.title),
              genre: play.genre
            }))
          }))
        )
        setPlaysLoading(false)
      })
      .catch((err: Error) => {
        setPlayGroups([])
        setPlaysError(err?.message || '剧目清单加载失败')
        setPlaysLoading(false)
      })
  }, [])

  // 进入页面即同步一次；后台剧目/分类变更后实时刷新
  useDidShow(() => {
    loadPlays()
  })

  useEffect(() => {
    return onRealtimeChange((domain) => {
      if (domain === 'catalog') loadPlays()
    })
  }, [loadPlays])

  const plays = useMemo(
    () => playGroups.reduce<PlayOptionGroup['plays']>((all, group) => all.concat(group.plays), []),
    [playGroups]
  )

  const miscOverride = useMemo(
    () => buildMiscOverride(transport, living, livingPayer),
    [transport, living, livingPayer]
  )

  // 场次/费用约定变化 → 价格预览毫秒级同步渲染（与网页 PricingEngine 同口径）
  const pricing = useMemo(
    () => calculatePricing(parseInt(shows, 10) || 1, undefined, miscOverride),
    [shows, miscOverride]
  )

  const selectedPlays = useMemo(
    () => plays.filter((play) => selectedPlayIds.indexOf(play.id) >= 0),
    [plays, selectedPlayIds]
  )

  // 稳定回调：避免无关输入重渲染时给 PlaySelector 传入新引用
  const handlePlaysChange = useCallback((ids: string[]) => {
    setSelectedPlayIds(ids)
  }, [])

  const clearError = (key: string) => {
    setErrors((prev) => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const toNumberOrNull = (value: string): number | null => {
    const v = String(value || '').trim()
    if (v === '' || !isFinite(Number(v)) || Number(v) < 0) return null
    return Number(v)
  }

  const resetForm = () => {
    setName('')
    setPhone('')
    setOrganization('')
    setServiceType('')
    setServiceIndex(0)
    setShows('1')
    setTransport('')
    setLivingPayer('troupe')
    setLiving('')
    setDate('')
    setVenue('')
    setRemarks('')
    setAgreed(false)
    setSelectedPlayIds([])
    setErrors({})
  }

  const handleReset = () => {
    resetForm()
    Taro.showToast({ title: '↺ 表单已重置（所有字段恢复默认）', icon: 'none', duration: 2000 })
  }

  const toggleAgree = () => {
    setAgreed((prev) => {
      const next = !prev
      if (next) clearError('agreeBookingNotice')
      return next
    })
  }

  /** 打开协议原文
   * 1) 已有原生协议页的文档（服务协议 / 隐私政策）直接开原生页 —— 不走 web-view，
   *    因此不受小程序「业务域名」白名单约束，避免用户点开就是「页面加载失败」。
   * 2) 其余文档走 web-view 加载站点原文；web-view 不可用时降级为「复制链接到浏览器打开」。
   */
  const openDoc = (path: string, native?: string) => {
    if (native) {
      Taro.navigateTo({ url: native }).catch(() => undefined)
      return
    }
    const url = `${`https://www.qaxqjt.cn`.replace(/\/$/, '')}/${path}`
    Taro.navigateTo({ url: `/pages/webview/index?url=${encodeURIComponent(url)}` }).catch(() =>
      Taro.setClipboardData({ data: url })
    )
  }

  const goHome = () => {
    Taro.switchTab({ url: '/pages/home/index' }).catch(() => {
      Taro.reLaunch({ url: '/pages/home/index' }).catch(() => undefined)
    })
  }

  const handleSubmit = async () => {
    if (submitting) return

    // 协议门禁：未勾选时按钮保持可点，点击给出明确提示并定位到协议区
    if (!agreed) {
      setErrors((prev) => ({ ...prev, agreeBookingNotice: AGREE_NOTICE_MESSAGE }))
      Taro.showToast({
        title: `⚠️ ${AGREE_NOTICE_MESSAGE}`,
        icon: 'none',
        duration: 2500
      })
      Taro.pageScrollTo({ selector: '#booking-agree', duration: 300 }).catch(() => undefined)
      return
    }

    const result = validateBookingForm({
      customerName: name,
      phone,
      organization,
      serviceType,
      shows,
      preferredStartDate: date,
      venue,
      remarks,
      agreed
    })
    setErrors(result)
    const errorCount = Object.keys(result).length
    if (errorCount > 0) {
      Taro.showToast({ title: `请检查表单填写（共 ${errorCount} 项）`, icon: 'none', duration: 2200 })
      Taro.pageScrollTo({ selector: '#booking-errors', duration: 300 }).catch(() => undefined)
      return
    }

    setSubmitting(true)
    try {
      const saved = await createAppointmentRegistration({
        customerName: name,
        phone,
        organization,
        serviceType,
        shows: parseInt(shows, 10) || 1,
        preferredStartDate: date,
        venue,
        selectedPlays,
        remarks,
        transportFee: toNumberOrNull(transport),
        livingFee: livingPayer === 'client' ? null : toNumberOrNull(living),
        livingWaived: livingPayer === 'client',
        estimatedBudget: pricing.finalTotal,
        agreed
      })
      // 预约编号带回首页展示，供查看与复制
      saveAppointmentNotice(saved.appointmentNo)
      resetForm()
      setSubmitting(false)
      // 验收要求：提交成功后自动弹出标准受理弹窗（标题/正文优先取后端 notice）
      Taro.showModal({
        title: (saved.notice && saved.notice.title) || '预约已受理',
        content:
          (saved.notice && saved.notice.message) ||
          '业务进行中，剧团专人将在 30 分钟内与您电话回访，确认演出剧目、日期、地点、场次等细节。',
        showCancel: false,
        confirmText: '返回首页',
        success: () => goHome()
      })
    } catch (err) {
      setSubmitting(false)
      Taro.showToast({
        title: (err as Error)?.message || '提交失败，请稍后重试',
        icon: 'none',
        duration: 3000
      })
    }
  }

  const errorList = Object.values(errors)

  return (
    <View className={`${styles.page} qax-page-enter`}>
      <View className={styles.hero}>
        <Text className={styles.heroTitle}>🎫 在线预约</Text>
        <Text className={styles.heroDesc}>填写以下信息，提交后24小时内专人与您联系</Text>
      </View>

      <View className={styles.card}>
        <Text className={styles.formTitle}>🎭 演出预约登记表</Text>
        <Text className={styles.formSub}>
          带 <Text className={styles.required}>*</Text> 为必填项，请如实填写
        </Text>

        {errorList.length > 0 && (
          <View className={styles.errorBox} id='booking-errors'>
            <Text className={styles.errorBoxTitle}>❌ 请检查以下项：</Text>
            {errorList.map((msg) => (
              <Text className={styles.errorBoxItem} key={msg}>
                • {msg}
              </Text>
            ))}
          </View>
        )}

        <View className={styles.sectionTitle}>
          <View className={styles.stepNum}>
            <Text className={styles.stepNumText}>1</Text>
          </View>
          <Text className={styles.sectionName}>联系信息</Text>
        </View>

        <View className={`${styles.field} ${errors.customerName ? styles.fieldError : ''}`}>
          <Text className={styles.label}>
            联系人姓名 <Text className={styles.required}>*</Text>
          </Text>
          <Input
            className={styles.input}
            value={name}
            placeholder='请输入您的姓名'
            placeholderClass={styles.placeholder}
            maxlength={30}
            onInput={(e) => {
              setName(e.detail.value)
              clearError('customerName')
            }}
          />
        </View>
        {!!errors.customerName && <Text className={styles.errorTip}>{errors.customerName}</Text>}

        <View className={`${styles.field} ${errors.phone ? styles.fieldError : ''}`}>
          <Text className={styles.label}>
            联系电话 <Text className={styles.required}>*</Text>
          </Text>
          <Input
            className={styles.input}
            value={phone}
            type='number'
            placeholder='请输入手机号码'
            placeholderClass={styles.placeholder}
            maxlength={11}
            onInput={(e) => {
              setPhone(e.detail.value)
              clearError('phone')
            }}
          />
        </View>
        {!!errors.phone && <Text className={styles.errorTip}>{errors.phone}</Text>}

        <View className={`${styles.field} ${errors.organization ? styles.fieldError : ''}`}>
          <Text className={styles.label}>合作单位/组织机构</Text>
          <Input
            className={styles.input}
            value={organization}
            placeholder='如：XX镇文化站、XX村委会、XX企业等'
            placeholderClass={styles.placeholder}
            maxlength={100}
            onInput={(e) => {
              setOrganization(e.detail.value)
              clearError('organization')
            }}
          />
        </View>
        {!!errors.organization && <Text className={styles.errorTip}>{errors.organization}</Text>}

        <View className={styles.sectionTitle}>
          <View className={styles.stepNum}>
            <Text className={styles.stepNumText}>2</Text>
          </View>
          <Text className={styles.sectionName}>演出信息</Text>
        </View>

        <View className={`${styles.field} ${errors.serviceType ? styles.fieldError : ''}`}>
          <Text className={styles.label}>
            演出类型 <Text className={styles.required}>*</Text>
          </Text>
          <Picker
            mode='selector'
            range={SERVICE_OPTIONS}
            value={serviceIndex}
            onChange={(e) => {
              const idx = Number(e.detail.value)
              setServiceIndex(idx)
              setServiceType(idx === 0 ? '' : SERVICE_TYPES[idx - 1])
              clearError('serviceType')
            }}
          >
            <View className={styles.pickerValue}>
              <Text className={serviceType ? styles.pickerText : styles.pickerPlaceholder}>
                {serviceType || '请选择演出类型'}
              </Text>
              <Text className={styles.pickerArrow}>⌄</Text>
            </View>
          </Picker>
        </View>
        {!!errors.serviceType && <Text className={styles.errorTip}>{errors.serviceType}</Text>}

        <View className={`${styles.field} ${errors.shows ? styles.fieldError : ''}`}>
          <Text className={styles.label}>
            预约场次数量 <Text className={styles.required}>*</Text>
          </Text>
          <Input
            className={styles.input}
            value={shows}
            type='number'
            placeholder='请输入场次数量（1-100）'
            placeholderClass={styles.placeholder}
            maxlength={3}
            onInput={(e) => {
              setShows(e.detail.value)
              clearError('shows')
            }}
          />
        </View>
        {!!errors.shows && <Text className={styles.errorTip}>{errors.shows}</Text>}

        <View className={styles.feeBlock}>
          <Text className={styles.feeBlockTitle}>费用约定（运输费 / 生活费，可与剧团协商后填写）</Text>
          <View className={styles.feeGrid}>
            <View className={styles.feeCell}>
              <Text className={styles.feeLabel}>运输费（按次·元）</Text>
              <Input
                className={styles.feeInput}
                value={transport}
                type='digit'
                placeholder='留空=按档位标准'
                placeholderClass={styles.placeholder}
                onInput={(e) => setTransport(e.detail.value)}
              />
            </View>
            <View className={styles.feeCell}>
              <Text className={styles.feeLabel}>生活费承担方</Text>
              <Picker
                mode='selector'
                range={PAYER_OPTIONS}
                value={livingPayer === 'troupe' ? 0 : 1}
                onChange={(e) => {
                  const isClient = Number(e.detail.value) === 1
                  setLivingPayer(isClient ? 'client' : 'troupe')
                  if (isClient) setLiving('')
                }}
              >
                <View className={styles.feePicker}>
                  <Text className={styles.feePickerText}>
                    {livingPayer === 'troupe' ? '剧团承担' : '甲方包干'}
                  </Text>
                  <Text className={styles.pickerArrow}>⌄</Text>
                </View>
              </Picker>
            </View>
            <View className={styles.feeCell}>
              <Text className={styles.feeLabel}>生活费（元·剧团承担时填写）</Text>
              <Input
                className={styles.feeInput}
                value={livingPayer === 'client' ? '' : living}
                type='digit'
                disabled={livingPayer === 'client'}
                placeholder='留空=按档位标准'
                placeholderClass={styles.placeholder}
                onInput={(e) => setLiving(e.detail.value)}
              />
            </View>
            <View className={styles.feeHintCell}>
              <Text className={styles.feeHint}>
                按约定填写后计入报价；全部留空则按档位标准自动估算
              </Text>
            </View>
          </View>
        </View>

        <View className={`${styles.field} ${errors.preferredStartDate ? styles.fieldError : ''}`}>
          <Text className={styles.label}>
            演出日期 <Text className={styles.required}>*</Text>
          </Text>
          <Picker
            mode='date'
            start={today}
            value={date || today}
            onChange={(e) => {
              setDate(e.detail.value)
              clearError('preferredStartDate')
            }}
          >
            <View className={styles.pickerValue}>
              <Text className={date ? styles.pickerText : styles.pickerPlaceholder}>
                {date || '请选择演出日期'}
              </Text>
              <Text className={styles.pickerArrow}>⌄</Text>
            </View>
          </Picker>
        </View>
        {!!errors.preferredStartDate && (
          <Text className={styles.errorTip}>{errors.preferredStartDate}</Text>
        )}

        <View className={`${styles.field} ${errors.venue ? styles.fieldError : ''}`}>
          <Text className={styles.label}>
            演出地点 <Text className={styles.required}>*</Text>
          </Text>
          <Input
            className={styles.input}
            value={venue}
            placeholder='省/市/县/乡镇/村（详细地址）'
            placeholderClass={styles.placeholder}
            maxlength={200}
            onInput={(e) => {
              setVenue(e.detail.value)
              clearError('venue')
            }}
          />
        </View>
        {!!errors.venue && <Text className={styles.errorTip}>{errors.venue}</Text>}

        <PlaySelector
          groups={playGroups}
          loading={playsLoading}
          error={playsError}
          selectedIds={selectedPlayIds}
          onRetry={loadPlays}
          onChange={handlePlaysChange}
        />

        <View className={styles.sectionTitle}>
          <View className={styles.stepNum}>
            <Text className={styles.stepNumText}>3</Text>
          </View>
          <Text className={styles.sectionName}>价格实时预览</Text>
        </View>

        <PricingPreview pricing={pricing} />

        <View className={styles.sectionTitle}>
          <View className={styles.stepNum}>
            <Text className={styles.stepNumText}>4</Text>
          </View>
          <Text className={styles.sectionName}>补充说明</Text>
        </View>

        <View className={`${styles.field} ${errors.remarks ? styles.fieldError : ''}`}>
          <Text className={styles.label}>特殊需求/备注说明</Text>
          <Textarea
            className={styles.textarea}
            value={remarks}
            placeholder='请填写其他特殊要求、演出预算、附加服务需求等信息...'
            placeholderClass={styles.placeholder}
            maxlength={500}
            onInput={(e) => {
              setRemarks(e.detail.value)
              clearError('remarks')
            }}
          />
        </View>
        {!!errors.remarks && <Text className={styles.errorTip}>{errors.remarks}</Text>}

        <View className={styles.agreeRow} id='booking-agree'>
          <View className={styles.agreeHead} onClick={toggleAgree}>
            <View className={agreed ? styles.checkboxOn : styles.checkbox}>
              {agreed && <Text className={styles.checkboxTick}>✓</Text>}
            </View>
            <Text className={styles.agreeText}>我已详细阅读并同意</Text>
          </View>
          <View className={styles.agreeLinks}>
            {DOCS.map((doc, index) => (
              <Text key={doc.path} className={styles.agreeLink} onClick={() => openDoc(doc.path, doc.native)}>
                {doc.label}
                {index < DOCS.length - 1 ? '、' : ' '}
              </Text>
            ))}
            <Text className={styles.agreeText}>全部条款</Text>
          </View>
          {!!errors.agreeBookingNotice && (
            <Text className={styles.agreeError}>⚠️ {errors.agreeBookingNotice}</Text>
          )}
        </View>

        <View className={styles.formActions}>
          <View className={styles.resetBtn} onClick={handleReset}>
            <Text className={styles.resetBtnText}>重置表单</Text>
          </View>
          <View
            className={agreed ? styles.submitBtn : styles.submitBtnDisabled}
            onClick={handleSubmit}
          >
            <Text className={styles.submitBtnText}>
              {submitting ? '⏳ 提交中，请稍候...' : '🎫 提交预约申请'}
            </Text>
          </View>
        </View>
      </View>

      <View className={styles.footer}>
        <Text className={styles.footerText}>秦安县秦剧团文化演出有限公司 · 咨询电话 13993839833</Text>
      </View>
    </View>
  )
}
