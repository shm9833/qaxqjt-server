import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import styles from './index.module.scss'

interface Props {
  /** 自定义说明文案 */
  text?: string
  className?: string
  /** 紧凑模式（用于表单底部） */
  compact?: boolean
}

/** 隐私政策入口：全站统一的水调蓝提示条 */
export default function PrivacyEntry({ text, className = '', compact = false }: Props) {
  const openPolicy = () => {
    Taro.navigateTo({ url: '/pages/privacy/index' }).catch(() => undefined)
  }

  const openTerms = () => {
    Taro.navigateTo({ url: '/pages/terms/index' }).catch(() => undefined)
  }

  return (
    <View
      className={[styles.entry, compact ? styles.compact : '', className].filter(Boolean).join(' ')}
      onClick={openPolicy}
    >
      <Text className={styles.icon}>🛡</Text>
      <Text className={styles.text}>
        {text || '我们仅收集预约必需信息，全程加密传输，展示默认脱敏。'}
        <Text className={styles.link}>查看《隐私政策》</Text>
        <Text
          className={styles.link}
          onClick={(e) => {
            e.stopPropagation()
            openTerms()
          }}
        >
          《用户服务协议》
        </Text>
      </Text>
      <Text className={styles.arrow}>›</Text>
    </View>
  )
}
