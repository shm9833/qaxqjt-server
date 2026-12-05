import Taro from '@tarojs/taro'
import { request } from './http'

/** 版本平台：桌面安装版 / 微信小程序 */
export type VersionPlatform = 'desktop' | 'weapp'

/** 服务端返回的单个平台版本信息（与后端契约一致） */
export interface PlatformVersion {
  latestVersion: string
  minVersion: string
  /** 强制升级：不可跳过，必须升级后才能继续使用 */
  force: boolean
  /** 重要功能更新：用户关闭自动检测或跳过该版本后，仍主动提示一次 */
  important: boolean
  releasedAt: string
  changelog: string[]
  downloadUrl: string
  sha256: string
  size: number
}

/** 接口完整返回：平台 + 服务端当前时间 + 版本条目 */
export interface VersionInfo extends PlatformVersion {
  platform: VersionPlatform
  currentServerTime?: string
}

/** 当前小程序版本：优先取微信账号信息里的版本号（线上为真实发版号），开发环境回退到发布版本 */
export const CURRENT_VERSION = (() => {
  try {
    const version = (Taro.getAccountInfoSync?.() as any)?.miniProgram?.version
    if (typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)) return version
  } catch {
    // 非微信环境或接口不可用：使用兜底版本
  }
  return '1.0.25'
})()

/** 用户跳过提示的版本号 */
export const SKIP_VERSION_KEY = 'update_skip_version'
/** 自动检测开关：'0' 表示用户已关闭 */
export const AUTO_CHECK_KEY = 'update_auto_check'

type JsonRecord = Record<string, unknown>

/** 仅接受普通对象，其余类型（null/数组/基础类型）一律视为无效 */
function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null
}

/** 解析响应：兼容 {data:{...}} 包装与直接返回的单条版本对象 */
function pickEntry(raw: unknown, platform: VersionPlatform): JsonRecord | null {
  const root = asRecord(raw)
  if (!root) return null
  const source = asRecord(root.data) || root
  const nested = asRecord(source[platform])
  if (nested) return nested
  if (typeof source.latestVersion === 'string') return source
  return null
}

function normalizeInfo(raw: unknown, platform: VersionPlatform): VersionInfo | null {
  const entry = pickEntry(raw, platform)
  if (!entry || typeof entry.latestVersion !== 'string' || !entry.latestVersion) return null
  return {
    platform,
    latestVersion: entry.latestVersion,
    minVersion: typeof entry.minVersion === 'string' && entry.minVersion ? entry.minVersion : entry.latestVersion,
    force: entry.force === true,
    important: entry.important === true,
    releasedAt: typeof entry.releasedAt === 'string' ? entry.releasedAt : '',
    changelog: Array.isArray(entry.changelog)
      ? entry.changelog.filter((line): line is string => typeof line === 'string' && line !== '')
      : [],
    downloadUrl: typeof entry.downloadUrl === 'string' ? entry.downloadUrl : '',
    sha256: typeof entry.sha256 === 'string' ? entry.sha256 : '',
    size: Number.isFinite(Number(entry.size)) ? Number(entry.size) : 0
  }
}

/**
 * 获取最新版本信息。
 * 请求后端公开接口；失败时静默返回 null（不抛错，不阻塞业务）。
 */
export async function fetchVersionInfo(platform: VersionPlatform = 'weapp'): Promise<VersionInfo | null> {
  try {
    const data = await request<VersionInfo>('/app/version', { query: { platform } })
    return normalizeInfo(data, platform)
  } catch {
    return null
  }
}

function parseVersion(version: string): number[] | null {
  if (typeof version !== 'string') return null
  const matched = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/i)
  if (!matched) return null
  return [Number(matched[1]), Number(matched[2]), Number(matched[3])]
}

/** 标准 x.y.z 数值比较：a>b 返回 1，a<b 返回 -1，相等或非法输入返回 0 */
export function compareVersion(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (let i = 0; i < 3; i += 1) {
    if (left[i] > right[i]) return 1
    if (left[i] < right[i]) return -1
  }
  return 0
}

/** 判断是否需要更新：低于 minVersion 或 force=true 时为强制更新 */
export function needUpdate(
  current: string,
  info: PlatformVersion | null | undefined
): { update: boolean; force: boolean } {
  if (!info || !info.latestVersion) return { update: false, force: false }
  if (compareVersion(current, info.latestVersion) >= 0) return { update: false, force: false }
  const belowMin = !!info.minVersion && compareVersion(current, info.minVersion) < 0
  return { update: true, force: info.force === true || belowMin }
}

/** 自动检测是否开启（默认开启，仅 '0' 视为关闭） */
export function isAutoCheckEnabled(): boolean {
  return Taro.getStorageSync(AUTO_CHECK_KEY) !== '0'
}

export function setAutoCheckEnabled(enabled: boolean): void {
  Taro.setStorageSync(AUTO_CHECK_KEY, enabled ? '1' : '0')
}

/** 用户选择「稍后提醒」时记录的版本号 */
export function getSkippedVersion(): string {
  return String(Taro.getStorageSync(SKIP_VERSION_KEY) || '')
}

export function setSkippedVersion(version: string): void {
  if (version) Taro.setStorageSync(SKIP_VERSION_KEY, version)
  else Taro.removeStorageSync(SKIP_VERSION_KEY)
}
