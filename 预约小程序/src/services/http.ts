import Taro from '@tarojs/taro'
import { API_BASE_URL, API_PREFIX, IMAGE_BASE_URL, REQUEST_TIMEOUT } from '../config/api'

/** 后端统一响应包裹：{ ok, data, meta, error } */
interface ApiEnvelope<T> {
  ok: boolean
  data: T
  meta?: Record<string, any>
  error?: { code?: string; message?: string }
}

export class ApiError extends Error {
  code?: string
  status?: number

  constructor(message: string, code?: string, status?: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  data?: Record<string, any>
  query?: Record<string, string | number | undefined>
}

function buildQuery(query?: RequestOptions['query']): string {
  if (!query) return ''
  const pairs = Object.keys(query)
    .filter((key) => query[key] !== undefined && query[key] !== '')
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(query[key]))}`)
  return pairs.length ? `?${pairs.join('&')}` : ''
}

/** 把后端的相对资源地址（如 /uploads/a.jpg）补全为绝对地址 */
export function assetUrl(url?: string): string {
  if (!url) return ''
  if (url.startsWith('data:')) return url
  // 历史缓存里可能存的是 api 域名的绝对地址，统一改写到图片域名
  // （api 的图片响应带 Cross-Origin-Resource-Policy: same-origin，会被小程序渲染层拦截）
  const legacyUpload = url.match(/^https?:\/\/api\.qaxqjt\.cn(\/uploads\/.*)$/)
  if (legacyUpload) return `${IMAGE_BASE_URL}${legacyUpload[1]}`
  if (/^(https?:)?\/\//.test(url)) return url
  // 上传图片走 www（nginx 静态直出，无 cross-origin-resource-policy 拦截）
  const base = url.startsWith('/uploads/') ? IMAGE_BASE_URL : API_BASE_URL
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`
}

/** 调用后端接口并拆掉统一响应包裹，失败时抛出 ApiError */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', data, query } = options
  const url = `${API_BASE_URL}${API_PREFIX}${path}${buildQuery(query)}`
  // 登录后统一带上客户态 token；未登录时不带，公开接口照常可用
  const token = Taro.getStorageSync('ticket_token')
  const header: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) header.Authorization = `Bearer ${token}`
  let body: ApiEnvelope<T> | undefined
  let statusCode = 0
  // GET 为幂等请求，弱网瞬时失败时自动重试一次；写操作不重试，避免重复提交
  const maxAttempts = method === 'GET' ? 2 : 1
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await Taro.request({
        url,
        method,
        data,
        timeout: REQUEST_TIMEOUT,
        header,
        dataType: 'json'
      })
      body = res.data as ApiEnvelope<T> | undefined
      statusCode = res.statusCode
      break
    } catch {
      if (attempt >= maxAttempts) {
        throw new ApiError('网络连接失败，请检查网络后重试', 'NETWORK_ERROR')
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  if (statusCode === 401) {
    // token 过期/失效：清理本地会话，交由页面重新登录
    Taro.removeStorageSync('ticket_token')
  }
  if (!body || typeof body !== 'object' || typeof body.ok !== 'boolean') {
    throw new ApiError(`接口返回异常（HTTP ${statusCode}）`, 'BAD_RESPONSE', statusCode)
  }
  if (body.ok === false) {
    throw new ApiError(body.error?.message || '请求失败', body.error?.code, statusCode)
  }
  if (statusCode >= 400) {
    throw new ApiError(`请求失败（HTTP ${statusCode}）`, 'HTTP_ERROR', statusCode)
  }
  return body.data
}
