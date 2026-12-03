import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useState } from 'react'
import styles from './index.module.scss'

const PHONE = '13993839833'

const FAQS = [
  {
    q: '如何预约演出？',
    a: '在「演出」页选择剧目，进入详情后选择场次与人数，填写姓名和手机号提交即可。提交成功后可在「预约」页查看记录。'
  },
  {
    q: '预约需要付费吗？',
    a: '票价以剧目详情页为准。标注「公益免费」的场次无需付费，其余场次按票价现场结算，本小程序仅做预约登记。'
  },
  {
    q: '一个场次最多可以约几张？',
    a: '单次预约最多 6 人，且不能超过该场次剩余票数。若显示「已满」，请选择其他场次。'
  },
  {
    q: '如何取消预约？',
    a: '进入「预约」页，在对应记录上点击「取消预约」并确认即可。建议在开演前一天完成取消，方便剧团调整座位。'
  },
  {
    q: '预约后如何入场？',
    a: '开演前 30 分钟到场，向工作人员报出预约姓名与手机号核验入场，无需换纸质票。'
  },
  {
    q: '儿童需要单独预约吗？',
    a: '需要。为保证座位与安全，儿童同样占用一个名额，请在人数中选择实际到场总人数。'
  }
]

export default function Faq() {
  const [open, setOpen] = useState(0)

  const callTroupe = () => {
    Taro.makePhoneCall({ phoneNumber: PHONE }).catch(() => undefined)
  }

  return (
    <View className={styles.page}>
      <View className={styles.header}>
        <Text className={styles.headerTitle}>常见问题</Text>
        <Text className={styles.headerSub}>预约、入场与取消的常见疑问</Text>
      </View>

      <View className={styles.list}>
        {FAQS.map((item, index) => {
          const active = open === index
          return (
            <View className={styles.item} key={item.q}>
              <View className={styles.question} onClick={() => setOpen(active ? -1 : index)}>
                <Text className={styles.index}>{index + 1}</Text>
                <Text className={styles.qText}>{item.q}</Text>
                <Text className={active ? styles.arrowUp : styles.arrowDown}>{active ? '−' : '+'}</Text>
              </View>
              {active && <Text className={styles.answer}>{item.a}</Text>}
            </View>
          )
        })}
      </View>

      <View className={styles.contact} onClick={callTroupe}>
        <Text className={styles.contactLabel}>还有其他问题？致电剧团</Text>
        <Text className={styles.contactPhone}>{PHONE}</Text>
      </View>
    </View>
  )
}
