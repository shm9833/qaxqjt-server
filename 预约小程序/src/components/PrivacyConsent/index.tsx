import { Button, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import styles from './index.module.scss'

export const PRIVACY_AGREE_BUTTON_ID = 'qax-privacy-agree-btn'

interface Props {
  visible: boolean
  onAgree: () => void
  onReject: () => void
}

const POINTS = [
  '仅在预约、取票与通知所必需的范围内收集信息',
  '手机号、证件号在页面展示时默认脱敏',
  '不向任何第三方出售您的个人信息',
  '可随时在「我的 - 隐私与授权」撤回授权'
]

/** 隐私授权弹窗：同意按钮使用微信原生 agreePrivacyAuthorization 能力 */
export default function PrivacyConsent({ visible, onAgree, onReject }: Props) {
  if (!visible) return null

  const privacyProps: Record<string, unknown> = {
    id: PRIVACY_AGREE_BUTTON_ID,
    openType: 'agreePrivacyAuthorization',
    onAgreePrivacyAuthorization: onAgree
  }

  const openPolicy = () => {
    Taro.navigateTo({ url: '/pages/privacy/index' }).catch(() => undefined)
  }

  const openTerms = () => {
    Taro.navigateTo({ url: '/pages/terms/index' }).catch(() => undefined)
  }

  return (
    <View className={styles.mask} catchMove onClick={onReject}>
      <View className={styles.sheet} onClick={(e) => e.stopPropagation()}>
        <View className={styles.badge}>
          <Text className={styles.shield}>🛡</Text>
        </View>
        <Text className={styles.title}>隐私保护说明</Text>
        <Text className={styles.desc}>为完成预约与取票核验，我们需要您授权以下必要信息：</Text>

        <View className={styles.points}>
          {POINTS.map((item) => (
            <View key={item} className={styles.point}>
              <View className={styles.dot} />
              <Text className={styles.pointText}>{item}</Text>
            </View>
          ))}
        </View>

        <Text className={styles.policyLine}>
          我们仅在预约与取票所必需的范围内收集您的手机号、姓名，以及实名制场次的身份证号，用于订单通知与入场核验；
          采集方式为您主动填写与微信授权（手机号经微信加密回传）。
        </Text>

        <View className={styles.linkRow}>
          <Text className={styles.link} onClick={openPolicy}>
            《隐私政策》
          </Text>
          <Text className={styles.linkSplit}>|</Text>
          <Text className={styles.link} onClick={openTerms}>
            《用户服务协议》
          </Text>
        </View>
        <Text className={styles.tip}>点击「同意并继续」即表示您已阅读并同意上述协议</Text>

        <Button className={styles.agree} {...privacyProps} onClick={onAgree}>
          同意并继续
        </Button>
        <View className={styles.reject} onClick={onReject}>
          <Text className={styles.rejectText}>暂不同意</Text>
        </View>
      </View>
    </View>
  )
}
