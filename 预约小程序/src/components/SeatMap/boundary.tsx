import { Text, View } from '@tarojs/components'
import { Component, type ReactNode } from 'react'
import styles from './boundary.module.scss'

interface Props {
  children: ReactNode
  onRetry?: () => void
  title?: string
  desc?: string
}

interface State {
  failed: boolean
}

/**
 * 座位图渲染兜底：模板或数据异常时不再白屏，
 * 改为展示明确提示与「重新加载」入口。
 */
export default class SeatMapBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    // 保留到控制台，便于真机调试定位
    // eslint-disable-next-line no-console
    console.error('[SeatMap] render failed', error)
  }

  handleRetry = () => {
    this.setState({ failed: false })
    if (this.props.onRetry) this.props.onRetry()
  }

  render() {
    if (this.state.failed) {
      return (
        <View className={styles.wrap}>
          <Text className={styles.title}>{this.props.title || '座位图渲染失败'}</Text>
          <Text className={styles.desc}>
            {this.props.desc || '请点击下方按钮重新加载，若仍失败请返回重选场次'}
          </Text>
          <View className={styles.btn} onClick={this.handleRetry}>
            <Text className={styles.btnText}>重新加载</Text>
          </View>
        </View>
      )
    }
    return this.props.children
  }
}
