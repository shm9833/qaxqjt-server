/**
 * 场馆定位坐标工具
 * ------------------------------------------------------------------
 * 微信 `wx.openLocation` 只接受 GCJ-02（火星坐标系）经纬度：
 *   - 直接把 GPS 设备（WGS-84）或百度地图（BD-09）坐标传给 openLocation，
 *     在国内会固定偏移 300~600 米，表现为“导航到隔壁路口/河对岸”。
 *   - 因此所有点位在进入地图前统一做一次坐标系归一化与合法性校验。
 *
 * 数据约定：后台场馆表单填写的经纬度默认按 GCJ-02 理解（高德/腾讯地图取点），
 * 若场馆显式声明 coordSystem 为 wgs84 / bd09，则先转换再交给 openLocation。
 */

export type CoordSystem = 'gcj02' | 'wgs84' | 'bd09'

export interface LatLng {
  latitude: number
  longitude: number
}

export interface VenueLike {
  latitude?: number | string | null
  longitude?: number | string | null
  coordSystem?: string | null
}

const PI = Math.PI
/** 克拉索夫斯基椭球长半轴 */
const AXIS = 6378245.0
/** 椭球偏心率平方 */
const EE = 0.00669342162296594323

function outOfChina(lat: number, lng: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

/** WGS-84（GPS 原始坐标）→ GCJ-02（微信地图） */
export function wgs84ToGcj02(lat: number, lng: number): LatLng {
  if (outOfChina(lat, lng)) return { latitude: lat, longitude: lng }
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((AXIS * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((AXIS / sqrtMagic) * Math.cos(radLat) * PI)
  return { latitude: lat + dLat, longitude: lng + dLng }
}

/** GCJ-02 → WGS-84（迭代反解，收敛到亚米级） */
export function gcj02ToWgs84(lat: number, lng: number): LatLng {
  if (outOfChina(lat, lng)) return { latitude: lat, longitude: lng }
  let wgsLat = lat
  let wgsLng = lng
  for (let i = 0; i < 3; i += 1) {
    const gcj = wgs84ToGcj02(wgsLat, wgsLng)
    wgsLat += lat - gcj.latitude
    wgsLng += lng - gcj.longitude
  }
  return { latitude: wgsLat, longitude: wgsLng }
}

/** BD-09（百度地图）→ GCJ-02 */
export function bd09ToGcj02(lat: number, lng: number): LatLng {
  const xPi = (PI * 3000.0) / 180.0
  const x = lng - 0.0065
  const y = lat - 0.006
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * xPi)
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * xPi)
  return { latitude: z * Math.sin(theta), longitude: z * Math.cos(theta) }
}

/** 按声明坐标系统一转为 GCJ-02；未知/缺省按 GCJ-02 原样返回 */
export function toGcj02(lat: number, lng: number, system?: string | null): LatLng {
  const s = String(system || 'gcj02').toLowerCase()
  if (s === 'wgs84' || s === 'wgs-84' || s === 'gps') return wgs84ToGcj02(lat, lng)
  if (s === 'bd09' || s === 'bd-09' || s === 'baidu') return bd09ToGcj02(lat, lng)
  return { latitude: lat, longitude: lng }
}

/** 数值化：兼容后端 Decimal 序列化成字符串、以及带空格的脏数据 */
export function toNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(String(value).trim())
  return Number.isFinite(n) ? n : null
}

/** 经纬度合法性：范围内、非 (0,0) 空点 */
export function isValidLatLng(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false
  // (0,0) 位于几内亚湾，绝大多数业务场景代表“未填写”
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return false
  return true
}

/**
 * 解析场馆坐标：
 *   - 空值/非法值返回 null
 *   - 兼容 Decimal 字符串
 *   - 兼容填写时纬度/经度填反（中国范围内纬度 3~54、经度 73~136，可安全纠正）
 *   - 按 coordSystem 统一转换为 GCJ-02
 */
export function parseVenueCoordinate(venue: VenueLike | null | undefined): LatLng | null {
  if (!venue) return null
  let lat = toNumber(venue.latitude)
  let lng = toNumber(venue.longitude)
  if (lat == null || lng == null) return null

  // 纬度不可能超过 90：形如 latitude=105.67、longitude=34.86 可确定为填反，自动纠正。
  // 反方向（34/105）本身就是合法中国坐标，禁止猜测交换，避免把正确坐标改错。
  if (Math.abs(lat) > 90 && Math.abs(lng) <= 90) {
    const tmp = lat
    lat = lng
    lng = tmp
  }

  if (!isValidLatLng(lat, lng)) return null
  const gcj = toGcj02(lat, lng, venue.coordSystem)
  return isValidLatLng(gcj.latitude, gcj.longitude) ? gcj : null
}

/** 球面距离（米），Haversine 公式 */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371008.8
  const rad = (d: number) => (d * PI) / 180
  const dLat = rad(b.latitude - a.latitude)
  const dLng = rad(b.longitude - a.longitude)
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

/** 距离文案：1 km 内显示米，超过显示公里 */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return ''
  if (meters < 1000) return `${Math.round(meters)} m`
  const km = meters / 1000
  return `${km < 10 ? km.toFixed(2) : km.toFixed(1)} km`
}
