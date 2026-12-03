import { View } from '@tarojs/components'
import { useMemo } from 'react'
import { createQrMatrix, qrRuns } from '../../utils/qrcode'
import styles from './index.module.scss'

interface QrCodeProps {
  /** 二维码内容，如电子票 qrPayload */
  value: string
  /** 渲染边长（px） */
  sizePx?: number
}

export default function QrCode({ value, sizePx = 220 }: QrCodeProps) {
  const code = useMemo(() => {
    if (!value) return null
    try {
      return qrRuns(createQrMatrix(value))
    } catch (err) {
      return null
    }
  }, [value])

  if (!code) return null

  const unit = sizePx / code.total
  const round = (n: number) => Math.round(n * 100) / 100

  return (
    <View className={styles.qrBox} style={{ width: `${sizePx}px`, height: `${sizePx}px` }}>
      {code.runs.map((run, index) => (
        <View
          key={index}
          className={styles.qrDot}
          style={{
            left: `${round(run.x * unit)}px`,
            top: `${round(run.y * unit)}px`,
            width: `${round(run.width * unit + 0.4)}px`,
            height: `${round(run.height * unit + 0.4)}px`
          }}
        />
      ))}
    </View>
  )
}
