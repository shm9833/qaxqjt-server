/**
 * 接口地址配置
 * - 生产环境 / 云端预览 / 小程序真机：https://api.qaxqjt.cn
 * - 本地 H5 联调（localhost / 127.0.0.1）：走同源相对路径，由 config/dev.ts 的 devServer.proxy 转发到后端，规避跨域
 * - 真机/微信小程序：需在公众平台「开发管理 → 服务器域名」把该域名加入 request 合法域名
 */
const isLocalH5Dev =
  process.env.TARO_ENV === 'h5' &&
  typeof window !== 'undefined' &&
  /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)

/** 微信小程序本地联调：development 构建指向本机后端（需在开发者工具关闭合法域名校验） */
const isWeappDev = process.env.TARO_ENV === 'weapp' && process.env.NODE_ENV === 'development'
const LOCAL_API_BASE = 'http://127.0.0.1:3001'

export const API_BASE_URL = isLocalH5Dev ? '' : isWeappDev ? LOCAL_API_BASE : 'https://api.qaxqjt.cn'

/**
 * 图片等静态资源域名。
 * api.qaxqjt.cn 的静态图片由 Node 直出，带 helmet 的
 * `Cross-Origin-Resource-Policy: same-origin`，微信小程序渲染层会按跨域资源策略拦截，
 * 表现为封面/剧照一直空白（<image> 触发 error）。www.qaxqjt.cn 由 nginx 直接静态直出、
 * 无该响应头，可安全用于 <image>。
 */
export const IMAGE_BASE_URL = isLocalH5Dev ? '' : isWeappDev ? LOCAL_API_BASE : 'https://www.qaxqjt.cn'

/** 后端接口版本前缀 */
export const API_PREFIX = '/v1'

/** 请求超时时间（毫秒） */
export const REQUEST_TIMEOUT = 15000

/**
 * 后端不可用时是否回退本地演示数据。
 * 仅对「只读」接口（剧目/场次）生效，提交预约失败会如实报错，不会伪造成功。
 * 恒为 false：线上用户断网时展示演示剧目会误导（演示剧目无法真实预约），
 * 因此读接口失败一律如实报错并提示「加载失败，请下拉重试」。
 * 本地需要离线预览演示数据时，临时改为 true 再构建。
 */
export const ENABLE_MOCK_FALLBACK = false
