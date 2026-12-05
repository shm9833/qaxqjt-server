import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import Button from '../../components/Button'
import Card from '../../components/Card'
import PageShell from '../../components/PageShell'
import { usePrivacyStore } from '../../stores/privacy'
import styles from './index.module.scss'

const PHONE = '13993839833'

const COMMITMENTS = ['最小必要', '加密传输', '默认脱敏']

const COLLECT_ITEMS = [
  {
    name: '手机号',
    purpose: '预约结果通知、取票核验、订单找回',
    period: '演出结束后 90 天'
  },
  {
    name: '姓名',
    purpose: '现场取票与入场核验',
    period: '演出结束后 90 天'
  },
  {
    name: '身份证号',
    purpose: '仅实名制场次采集，用于一证一票核验',
    period: '演出结束后 30 天'
  },
  {
    name: '微信标识（openid）',
    purpose: '登录状态与票券归属判定',
    period: '账号存续期间'
  }
]

/** 隐私政策：信息收集清单、用途、保存期限、第三方、权利与联系方式 */
export default function Privacy() {
  const agreed = usePrivacyStore((state) => state.agreed)
  const agreedAt = usePrivacyStore((state) => state.agreedAt)
  const withdraw = usePrivacyStore((state) => state.withdraw)

  const onWithdraw = () => {
    Taro.showModal({
      title: '撤回隐私授权',
      content: '撤回后将清除本机登录态，已完成的预约不受影响，再次预约时需重新授权。',
      confirmText: '确认撤回',
      confirmColor: '#B3261E',
      success: (res) => {
        if (!res.confirm) return
        withdraw()
        Taro.showToast({ title: '已撤回授权', icon: 'success' })
      }
    })
  }

  const callService = () => {
    Taro.makePhoneCall({ phoneNumber: PHONE }).catch(() => undefined)
  }

  const agreedText = agreed ? (agreedAt ? `已授权 · ${agreedAt.slice(0, 10)}` : '已授权') : '尚未授权'

  return (
    <PageShell className={styles.page}>
      <View className={styles.hero}>
        <View className={styles.shieldWrap}>
          <Text className={styles.shield}>🛡</Text>
        </View>
        <Text className={styles.heroTitle}>隐私保护，是我们对您的承诺</Text>
        <Text className={styles.heroDesc}>秦安县秦剧团云端预约系统仅收集完成预约所必需的信息</Text>
        <View className={styles.chips}>
          {COMMITMENTS.map((item) => (
            <Text key={item} className={styles.chip}>
              {item}
            </Text>
          ))}
        </View>
        <Text className={styles.status}>{agreedText}</Text>
      </View>

      <Card title='我们会收集哪些信息'>
        {COLLECT_ITEMS.map((item) => (
          <View key={item.name} className={styles.item}>
            <Text className={styles.itemName}>{item.name}</Text>
            <Text className={styles.itemPurpose}>{item.purpose}</Text>
            <Text className={styles.itemPeriod}>保存至：{item.period}</Text>
          </View>
        ))}
        <Text className={styles.note}>
          我们不收集与预约无关的信息，也不会读取您的通讯录、相册或位置（场馆导航仅在您主动点击时调用）。
        </Text>
      </Card>

      <Card title='第三方共享'>
        <View className={styles.item}>
          <Text className={styles.itemName}>微信支付</Text>
          <Text className={styles.itemPurpose}>用于完成订单支付，共享订单号与金额，不共享证件信息。</Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>微信开放能力</Text>
          <Text className={styles.itemPurpose}>用于登录与手机号快捷授权，由微信安全校验后返回加密结果。</Text>
        </View>
        <Text className={styles.note}>除法律法规要求外，我们不会向任何第三方出售或提供您的个人信息。</Text>
      </Card>

      <Card title='您的权利'>
        <View className={styles.rightRow}>
          <Text className={styles.rightLabel}>查看与更正</Text>
          <Text className={styles.rightAction} onClick={callService}>
            联系客服
          </Text>
        </View>
        <View className={styles.rightRow}>
          <Text className={styles.rightLabel}>删除个人信息</Text>
          <Text className={styles.rightAction} onClick={callService}>
            联系客服
          </Text>
        </View>
        <View className={styles.rightRowLast}>
          <Text className={styles.rightLabel}>撤回隐私授权</Text>
          <Text className={styles.dangerAction} onClick={onWithdraw}>
            {agreed ? '立即撤回' : '未授权'}
          </Text>
        </View>
      </Card>

      <Card title='数据删除'>
        <View className={styles.item}>
          <Text className={styles.itemName}>删除范围</Text>
          <Text className={styles.itemPurpose}>
            预约记录、手机号、微信标识、姓名与证件信息、票券归属、评价内容及登录状态。
          </Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>申请方式</Text>
          <Text className={styles.itemPurpose}>
            方式一：拨打客服电话 {PHONE}（工作日 9:00-18:00）提出删除申请；方式二：在小程序「我的 → 隐私与授权」撤回授权后，通过客服提交删除申请。
          </Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>身份核验</Text>
          <Text className={styles.itemPurpose}>
            为保护数据安全，我们需核验预约手机号及预约编号（或短信验证码），核验通过后方可删除，防止他人冒名操作。
          </Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>处理时限</Text>
          <Text className={styles.itemPurpose}>
            核验通过后 15 个工作日内完成删除；情况复杂需延长的，最长不超过 30 个工作日，并会提前告知您。
          </Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>处理结果</Text>
          <Text className={styles.itemPurpose}>
            删除完成后通过电话或短信告知。删除后不可恢复，相关订单、票券、评价将一并删除；如有未完成的演出预约，需先处理完毕。
          </Text>
        </View>
        <Text className={styles.note}>
          法律法规要求留存的交易、财务及发票记录，将在法定期限内仅作必要留存，期满后删除或匿名化处理。如对处理结果有异议，可再次致电客服或向监管部门投诉。
        </Text>
      </Card>

      <Card title='联系我们'>
        <View className={styles.rightRow}>
          <Text className={styles.rightLabel}>预约咨询电话</Text>
          <Text className={styles.rightAction} onClick={callService}>
            {PHONE}
          </Text>
        </View>
        <View className={styles.rightRowLast}>
          <Text className={styles.rightLabel}>运营主体</Text>
          <Text className={styles.rightValue}>秦安县秦剧团文化演出有限公司</Text>
        </View>
      </Card>

      <Button variant='secondary' onClick={() => Taro.navigateBack().catch(() => undefined)}>
        返回
      </Button>

      <Text className={styles.footer}>隐私政策版本 v1.2 · 更新日期 2026-12-05</Text>
    </PageShell>
  )
}
