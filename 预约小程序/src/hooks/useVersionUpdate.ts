import { useDidShow } from '@tarojs/taro'
import { useCallback, useState } from 'react'
import { logUpdateEvent, getMiniProgramEnv } from '../services/updater'
import {
  CURRENT_VERSION,
  fetchVersionInfo,
  getSkippedVersion,
  isAutoCheckEnabled,
  needUpdate
} from '../services/version'
import type { VersionInfo } from '../services/version'

/** 两次自动检测的最小间隔：避免频繁切页造成重复请求，同时保证发布后能及时感知 */
const CHECK_INTERVAL = 5 * 60 * 1000
/** 本次会话已提示过的重要更新版本（重要更新不因「稍后提醒」永久静默） */
const shownImportantVersions = new Set<string>()

let lastCheckAt = 0

/**
 * 版本更新检测 hook（首页挂载即可）。
 *
 * 触发规则（与后台「版本发布配置」一致）：
 * 1. 版本号差异检测：latestVersion 高于当前版本时提示；
 * 2. 重要功能更新：important=true 时忽略「自动检测已关闭」与「已跳过该版本」，
 *    本次会话至少主动提示一次；
 * 3. 强制升级：force=true 或当前版本低于 minVersion 时不可取消，必须升级。
 */
export function useVersionUpdate(currentVersion: string = CURRENT_VERSION) {
  const [visible, setVisible] = useState(false)
  const [info, setInfo] = useState<VersionInfo | null>(null)

  const check = useCallback(async () => {
    // 非正式版（开发版/预览版/体验版）跳过自动检测：
    // 这些环境 miniProgram.version 为空，CURRENT_VERSION 回退为兜底值，
    // 与服务端 latestVersion 比较必然产生假升级提示（2026-12-10 真机误报 1.0.25）
    const env = getMiniProgramEnv()
    if (env.envVersion !== 'release') {
      logUpdateEvent('server_check_skipped_dev', { envVersion: env.envVersion })
      return
    }
    const now = Date.now()
    if (now - lastCheckAt < CHECK_INTERVAL) return
    lastCheckAt = now

    logUpdateEvent('server_check_start', { currentVersion })
    const next = await fetchVersionInfo('weapp')
    if (!next) {
      logUpdateEvent('server_check_failed', { currentVersion })
      return
    }
    const result = needUpdate(currentVersion, next)
    logUpdateEvent('server_check_done', {
      currentVersion,
      latestVersion: next.latestVersion,
      update: result.update,
      force: result.force,
      important: next.important
    })
    if (!result.update) return

    if (!result.force && !next.important) {
      if (!isAutoCheckEnabled()) {
        logUpdateEvent('server_check_skipped', { reason: 'auto-check-disabled' })
        return
      }
      if (getSkippedVersion() === next.latestVersion) {
        logUpdateEvent('server_check_skipped', { reason: 'version-skipped', version: next.latestVersion })
        return
      }
    }

    // 重要更新：同一会话只主动弹一次，避免每次切回首页都打断用户；强制更新不受限制
    if (!result.force && next.important) {
      if (shownImportantVersions.has(next.latestVersion)) return
      shownImportantVersions.add(next.latestVersion)
    }

    setInfo(next)
    setVisible(true)
  }, [currentVersion])

  useDidShow(() => {
    void check()
  })

  const close = useCallback(() => setVisible(false), [])

  return { visible, currentVersion, info, close }
}
