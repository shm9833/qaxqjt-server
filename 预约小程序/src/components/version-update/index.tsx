import { Switch, Text, View } from '@tarojs/components'
import type { BaseEventOrig, SwitchProps } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useState } from 'react'
import {
  APPLY_FALLBACK_DELAY,
  applyUpdate,
  checkForUpdate,
  exitForUpdate,
  getMiniProgramEnv,
  isUpdateReady,
  logUpdateEvent,
  setVersionDialogVisible
} from '../../services/updater'
import type { UpdateCheckResult } from '../../services/updater'
import { isAutoCheckEnabled, needUpdate, setAutoCheckEnabled, setSkippedVersion } from '../../services/version'
import type { VersionInfo } from '../../services/version'
import './index.scss'

interface Props {
  visible: boolean
  currentVersion: string
  info: VersionInfo | null
  onClose: () => void
}

/** 版本更新弹窗：强制更新时不可取消，非强制可稍后提醒 */
export default function VersionUpdate({ visible, currentVersion, info, onClose }: Props) {
  const [autoCheck, setAutoCheck] = useState(true)
  const [upgrading, setUpgrading] = useState(false)

  useEffect(() => {
    if (visible) setAutoCheck(isAutoCheckEnabled())
  }, [visible])

  // 弹窗展示期间抑制 app.tsx 的系统更新弹窗，避免两个升级提示叠加
  useEffect(() => {
    setVersionDialogVisible(visible)
    return () => setVersionDialogVisible(false)
  }, [visible])

  useEffect(() => {
    if (!visible) setUpgrading(false)
  }, [visible])

  if (!visible || !info) return null

  const { force } = needUpdate(currentVersion, info)
  const important = info.important === true
  const changelog = info.changelog || []

  const onMaskClick = () => {
    if (!force) onClose()
  }

  /**
   * 按检测结果给出差异化指引，避免所有失败都提示同一句话造成误解。
   * - ready：安装包已就绪但未自动重启
   * - no-update：微信端尚未下发新版本（多为审核/发布中）
   * - timeout：下载较慢或网络受限
   * - failed：下载/安装失败
   * - unsupported：开发工具/体验版不支持自动更新
   */
  const showManualGuide = (result: UpdateCheckResult) => {
    const env = getMiniProgramEnv()
    logUpdateEvent('manual_guide', { result, ...env })

    if (result === 'unsupported') {
      Taro.showModal({
        title: '当前环境不支持自动升级',
        content:
          '微信开发者工具与体验版不会下发正式安装包。请在微信「发现-小程序」中打开正式版，或关闭开发者工具后重新进入即可获取新版本。',
        showCancel: false,
        confirmText: '知道了'
      })
      return
    }

    let content = '微信客户端尚未完成新版本下载，请先退出小程序，稍后重新打开即可自动生效。'
    if (result === 'no-update') {
      content =
        '微信端暂未下发新版本，可能仍在审核或发布中。稍后会重新检测，也可以先退出小程序，稍后重新打开。'
    } else if (result === 'timeout') {
      content = '新版本下载较慢或网络受限。建议切换至稳定网络后重试，或退出小程序稍后重新打开。'
    } else if (result === 'failed') {
      content = '新版本下载失败。请检查网络后重试，或退出小程序稍后重新打开。'
    } else if (result === 'ready') {
      content = '更新包已就绪，但未能自动重启。请先退出小程序，重新打开即可使用新版本。'
    }

    Taro.showModal({
      title: result === 'ready' ? '更新已就绪' : '暂未获取到更新包',
      content,
      confirmText: '退出小程序',
      cancelText: '稍后再试',
      success: res => {
        logUpdateEvent('guide_choice', { result, confirm: res.confirm })
        if (!res.confirm) return
        if (!exitForUpdate()) {
          Taro.showToast({ title: '请手动关闭小程序后重新打开', icon: 'none', duration: 2500 })
        }
      },
      fail: err => {
        logUpdateEvent('guide_modal_error', { message: String(err?.errMsg || err) })
        Taro.showToast({ title: '请手动关闭小程序后重新打开', icon: 'none', duration: 2500 })
      }
    })
  }

  /**
   * 立即升级：
   * 1. 安装包已下载（onUpdateReady 已触发）→ 直接 applyUpdate 重启；
   * 2. 尚未下载 → 主动 checkForUpdate 等待微信下载，就绪后 applyUpdate；
   * 3. 等待超时/失败 → 弹出明确指引，绝不静默返回。
   */
  const onUpgrade = async () => {
    if (upgrading) return
    logUpdateEvent('tap_upgrade', {
      currentVersion,
      latestVersion: info.latestVersion,
      force,
      ready: isUpdateReady()
    })
    setUpgrading(true)
    let applied = false
    let result: UpdateCheckResult = 'failed'
    try {
      Taro.showLoading({ title: '正在获取更新…', mask: true })
      if (isUpdateReady()) {
        result = 'ready'
      } else {
        logUpdateEvent('native_not_ready')
        result = await checkForUpdate()
      }
      if (result === 'ready') {
        const applyResult = applyUpdate()
        applied = applyResult === 'applied'
        logUpdateEvent('apply_result', { applyResult })
      } else {
        logUpdateEvent('check_result_ui', { result })
      }
    } catch (err) {
      result = 'failed'
      logUpdateEvent('upgrade_error', { message: String(err) })
    } finally {
      try {
        Taro.hideLoading()
      } catch {
        // 页面已重启时 hideLoading 可能失败，忽略
      }
      setUpgrading(false)
    }
    if (applied) {
      // applyUpdate 正常会立即重启；若页面仍存活说明未生效，兜底提示用户手动退出
      setTimeout(() => {
        logUpdateEvent('apply_no_restart')
        showManualGuide('ready')
      }, APPLY_FALLBACK_DELAY)
      return
    }
    logUpdateEvent('upgrade_fallback', { result })
    showManualGuide(result)
  }

  const onLater = () => {
    logUpdateEvent('tap_later', { version: info.latestVersion })
    setSkippedVersion(info.latestVersion)
    onClose()
  }

  /** 开关语义：打开 = 不再自动提示，同时写入 update_auto_check=0 */
  const onToggleAutoCheck = (event: BaseEventOrig<SwitchProps.onChangeEventDetail>) => {
    const noAutoPrompt = !!event.detail.value
    logUpdateEvent('toggle_auto_check', { noAutoPrompt })
    setAutoCheck(!noAutoPrompt)
    setAutoCheckEnabled(!noAutoPrompt)
  }

  return (
    <View className='version-update-mask' onClick={onMaskClick}>
      <View className='version-update-dialog' onClick={event => event.stopPropagation()}>
        <Text className='version-update-title'>
          {force ? '重要更新（必须升级）' : important ? '重要功能更新' : `发现新版本 v${info.latestVersion}`}
        </Text>
        {force && <Text className='version-update-force'>当前版本过低，升级后即可继续使用</Text>}
        {!force && important && (
          <Text className='version-update-force'>本次更新包含重要功能，建议立即升级体验</Text>
        )}
        {changelog.length > 0 && (
          <View className='version-update-log'>
            {changelog.map((line, index) => (
              <Text className='version-update-log-item' key={`${index}-${line}`}>
                · {line}
              </Text>
            ))}
          </View>
        )}
        <Text className='version-update-current'>当前版本 v{currentVersion}</Text>
        <View className='version-update-actions'>
          {!force && (
            <View className='version-update-btn is-ghost' onClick={onLater}>
              <Text className='version-update-btn-text is-ghost'>稍后提醒</Text>
            </View>
          )}
          <View
            className={`version-update-btn is-primary${upgrading ? ' is-busy' : ''}`}
            onClick={onUpgrade}
          >
            <Text className='version-update-btn-text is-primary'>
              {upgrading ? '正在获取更新…' : '立即升级'}
            </Text>
          </View>
        </View>
        <View className='version-update-auto'>
          <Text className='version-update-auto-label'>
            {important ? '重要更新仍会提示，升级后不再打扰' : '不再自动提示（可在设置中开启）'}
          </Text>
          <Switch checked={!autoCheck} color='#1B4B7F' onChange={onToggleAutoCheck} />
        </View>
      </View>
    </View>
  )
}
