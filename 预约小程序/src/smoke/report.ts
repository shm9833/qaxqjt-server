import Taro from '@tarojs/taro'
import type { SmokeReport } from './types'

export function reportToJson(report: SmokeReport): string {
  return JSON.stringify(report, null, 2)
}

/** 导出报告：优先写文件并转发到微信会话，失败时回退复制到剪贴板 */
export async function exportReport(report: SmokeReport): Promise<'shared' | 'copied'> {
  const json = reportToJson(report)
  const fileName = `smoke-${report.runId}.json`

  try {
    const fs = Taro.getFileSystemManager()
    const filePath = `${Taro.env.USER_DATA_PATH}/${fileName}`
    fs.writeFileSync(filePath, json, 'utf8')
    const wxApi = (globalThis as unknown as { wx?: { shareFileMessage?: (opts: Record<string, unknown>) => void } }).wx
    if (wxApi && typeof wxApi.shareFileMessage === 'function') {
      await new Promise<void>((resolve, reject) => {
        wxApi.shareFileMessage?.({
          filePath,
          fileName,
          success: () => resolve(),
          fail: (error: unknown) => reject(error)
        })
      })
      return 'shared'
    }
  } catch {
    // 低版本基础库或用户取消转发：回退到剪贴板
  }

  await Taro.setClipboardData({ data: json })
  return 'copied'
}
