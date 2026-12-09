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
    method: '由您点击「手机号快捷授权」按钮后，经微信加密回传；也可在预约页手动填写',
    purpose: '预约结果通知、取票核验、订单找回',
    period: '演出结束后 90 天'
  },
  {
    name: '姓名',
    method: '由您在预约页面手动填写',
    purpose: '现场取票与入场核验',
    period: '演出结束后 90 天'
  },
  {
    name: '身份证号',
    method: '由您在实名核验页面手动填写，仅实名制场次需要',
    purpose: '仅实名制场次采集，用于一证一票核验',
    period: '演出结束后 30 天'
  },
  {
    name: '微信标识（openid）',
    method: '您使用微信登录授权时由微信开放能力自动生成，不含您的手机号明文',
    purpose: '登录状态与票券归属判定',
    period: '账号存续期间'
  }
]

const COLLECT_METHODS = [
  '您主动填写：在预约、实名核验等页面由您手工录入的信息（如姓名、证件号、联系方式）。',
  '微信授权获取：通过微信开放能力在您点击授权按钮后获取（如手机号快捷授权），由微信加密后回传，我们无法从中还原您的微信绑定手机号。',
  '系统自动生成：为完成登录与订单归属判定，由系统生成与您账号绑定的微信标识（openid）。'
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

  const openTerms = () => {
    Taro.navigateTo({ url: '/pages/terms/index' }).catch(() => undefined)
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
            <Text className={styles.itemMethod}>采集方式：{item.method}</Text>
            <Text className={styles.itemPurpose}>使用目的：{item.purpose}</Text>
            <Text className={styles.itemPeriod}>保存至：{item.period}</Text>
          </View>
        ))}
        <Text className={styles.note}>
          我们不收集与预约无关的信息，也不会读取您的通讯录、相册或位置（场馆导航仅在您主动点击时调用）。
        </Text>
      </Card>

      <Card title='我们如何收集信息'>
        {COLLECT_METHODS.map((text, i) => (
          <Text key={i} className={styles.bullet}>
            {text}
          </Text>
        ))}
        <Text className={styles.note}>
          上述信息全部通过加密通道（HTTPS）传输至我方服务器。我们仅在您完成相应操作、且已取得您的授权同意后才会采集；您拒绝提供时，相应功能将无法使用，但不影响您浏览演出信息等其他功能。
        </Text>
      </Card>

      <Card title='存储地点与安全措施'>
        <View className={styles.item}>
          <Text className={styles.itemName}>存储地点</Text>
          <Text className={styles.itemPurpose}>您的全部个人信息存储于中华人民共和国境内服务器，不会向境外传输。</Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>安全措施</Text>
          <Text className={styles.itemPurpose}>
            传输全程加密；证件号码等敏感信息在库内加密存储；界面展示时默认脱敏（如身份证仅显示前 4 位与后 2 位）；
            仅授权岗位人员可在必要范围内访问；关键操作留存审计日志。
          </Text>
        </View>
      </Card>

      <Card title='本地缓存'>
        <View className={styles.item}>
          <Text className={styles.itemName}>缓存内容</Text>
          <Text className={styles.itemPurpose}>
            仅在本机保存：隐私授权同意时间、登录态令牌、最近一次预约的姓名与手机号（用于下次预约快速填写）。这些内容不上传至第三方。
          </Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>清除方式</Text>
          <Text className={styles.itemPurpose}>
            在「我的 - 隐私与授权」点击「撤回隐私授权」即可清除本机登录态与上述缓存；也可通过微信「清除缓存」删除。
          </Text>
        </View>
      </Card>

      <Card title='未成年人保护'>
        <View className={styles.item}>
          <Text className={styles.itemName}>保护措施</Text>
          <Text className={styles.itemPurpose}>
            未满 18 周岁的未成年人须在监护人陪同下使用本小程序，并由监护人代为或同意完成实名信息填写。
            如监护人发现我们在非必要情况下收集了未成年人信息，可通过下方联系方式向我们提出删除请求，我们将在核实后尽快处理。
          </Text>
        </View>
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

      <Card title='本政策的更新'>
        <View className={styles.item}>
          <Text className={styles.itemName}>更新方式</Text>
          <Text className={styles.itemPurpose}>
            本政策如有修订，将在本页面公布并更新版本号与更新日期。涉及处理目的、方式、范围或保存期限等重大变更的，
            我们将通过站内消息或短信另行显著告知，并在您下一次使用相关功能前再次征求您的同意。
          </Text>
        </View>
        <View className={styles.item}>
          <Text className={styles.itemName}>同意方式</Text>
          <Text className={styles.itemPurpose}>
            您在隐私授权弹窗点击「同意并继续」，或点击「同意并继续」完成下单实名，即视为已阅读并同意本政策。
            您可在「我的 - 隐私与授权」随时撤回同意。
          </Text>
        </View>
      </Card>

      <Card title='相关协议'>
        <View className={styles.rightRow}>
          <Text className={styles.rightLabel}>使用本小程序前请阅读</Text>
          <Text className={styles.rightAction} onClick={openTerms}>
            《用户服务协议》
          </Text>
        </View>
        <View className={styles.rightRowLast}>
          <Text className={styles.rightLabel}>个人信息处理规则</Text>
          <Text className={styles.rightValue}>本政策（隐私政策）</Text>
        </View>
      </Card>

      <Button variant='secondary' onClick={() => Taro.navigateBack().catch(() => undefined)}>
        返回
      </Button>

      <Text className={styles.footer}>隐私政策版本 v1.3 · 更新日期 2026-12-09</Text>
    </PageShell>
  )
}
