/** 冒烟测试使用的本地存储键（带命名空间，避免污染业务数据） */
export const SMOKE_ARM_KEY = 'qaxqjt_smoke_arm'
export const SMOKE_RESULT_PREFIX = 'qaxqjt_smoke_probe_'
export const SMOKE_REPORT_KEY = 'qaxqjt_smoke_last_report'

/** 页面探针默认等待数据渲染的时间 */
export const PROBE_DELAY_MS = 1200
/** 单个页面等待探针回传的上限 */
export const PROBE_TIMEOUT_MS = 6000
/** 单个接口校验上限 */
export const API_TIMEOUT_MS = 8000
/** 全量链路目标耗时 */
export const TOTAL_BUDGET_MS = 30000
