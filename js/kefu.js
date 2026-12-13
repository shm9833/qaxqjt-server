/* ==========================================================================
 * js/kefu.js —— 秦安县秦剧团官网 · 智能客服（常见问题自动应答）
 * --------------------------------------------------------------------------
 * 设计原则
 *   1. 单文件自包含：注入样式 + 构建 DOM + 本地知识库匹配，不依赖任何框架
 *   2. 零外链资源：不加载第三方字体/图标/CDN，首屏体积可控
 *   3. 答案全部来自站内已公示的业务条款（演出业务页 / 在线预约页 /
 *      违约民事责任细则 / 未成年预约声明），不编造价格与服务承诺
 *   4. 答不上来不装懂：记录问题 → 引导电话 → 后台可见
 * 接入：页面 </body> 前加
 *   <script src="js/kefu.js?v=20261207a" defer></script>
 * ========================================================================== */
(function (global) {
  'use strict';

  if (global.__QAXQJT_KEFU_LOADED__) return;
  global.__QAXQJT_KEFU_LOADED__ = true;

  /* ------------------------------------------------------------------ *
   * 一、知识库
   * kw   —— 匹配关键词（越长权重越高，建议 2-6 字，含口语同义词）
   * a    —— 答案正文，\n 换行，**文字** 加粗
   * act  —— 答案下方动作按钮：phone 打电话 / book 去预约 / query 查订单 /
   *         live 看直播 / contact 联系页
   * hot  —— 是否出现在「猜你想问」快捷入口
   * ------------------------------------------------------------------ */
  var PHONE = '13993839833';
  var PHONE_SHOW = '139 9383 9833';
  var ADDR = '甘肃省天水市秦安县陇城镇张沟村';

  var FAQ = [
    {
      id: 'price',
      q: '演出怎么收费？',
      hot: true,
      kw: ['多少钱', '价格', '收费', '费用', '报价', '贵不贵', '怎么算钱', '费用标准', '价目', '要多少钱', '啥价', '几多钱', '票价', '多少钱一场'],
      a: '单场演出费 **5,500 元起**，按「1 天 2 场」计档，天数越多越优惠：\n' +
         '• 1—3 天（2—6 场）：5,500/场\n' +
         '• 4 天 8 场：5,500/场，共 44,000\n' +
         '• 5 天 10 场：5,500/场，共 55,000\n' +
         '• 6 天 12 场：整包 66,000（杂费减免 50%）\n' +
         '• 13 场起：5,050/场（每天 10,100），杂费减免 50%\n\n' +
         '运输费 2,000/次、生活费 1,000/天另计，**可与剧团协商**；若生活费由甲方包干，则不计入总金额。\n' +
         '最终以合同价为准。',
      act: ['phone', 'book']
    },
    {
      id: 'temple-fair',
      q: '庙会演出怎么安排？',
      hot: true,
      kw: ['庙会', '唱戏', '请戏', '戏班子', '搭台', '开戏', '庙上', '村里', '村上', '乡镇',
           '连台本戏', '三天', '五天', '七天', '本戏', '会戏', '演几天', '唱几天'],
      a: '庙会戏是剧团的主业，秦安县全境及天水各乡镇都常跑。\n' +
         '**三种合作模式**：\n' +
         '• 单场包场——只演一场，适合开台、还愿\n' +
         '• 连台本戏——3 天 / 5 天 / 7 天整本连演，庙会全周期最常用\n' +
         '• 庙会定制套餐——按庙会规格定剧目、定场次、定舞美\n\n' +
         '**流程**：庙会对接（规格、日期、需求）→ 按当地习俗选戏 → 签合同 → 排期 → 现场搭台准点开演 → 结算归档。\n' +
         '价格按天计档，1 天 2 场，单场 5,500 起；天数越多单场越便宜。',
      act: ['book', 'phone']
    },
    {
      id: 'book',
      q: '怎么预约演出？',
      hot: true,
      kw: ['怎么预约', '如何预约', '预约流程', '怎么下单', '在哪预约', '预约方式', '我要预约', '想请你们', '订演出', '请你们来', '想订', '定戏', '订戏'],
      a: '四个通道都能约，全年无休：\n' +
         '1. 网站在线预约（选档期、填信息、系统自动算阶梯价）\n' +
         '2. 电话 / 微信预约：' + PHONE_SHOW + '\n' +
         '3. 微信或支付宝扫码预约（1 分钟提交）\n' +
         '4. 后台工单预约（政企、乡镇集采）\n\n' +
         '提交后 **30 分钟内**专人电话回访确认剧目、日期、地点、场次；档期以双方签订合同为准。',
      act: ['book', 'phone']
    },
    {
      id: 'callback',
      q: '提交后多久联系我？',
      kw: ['多久回访', '多久联系', '什么时候联系', '几天回复', '没人联系', '多久回复', '回访时间'],
      a: '工作时间 **30 分钟内**专人电话回访；\n' +
         '非工作时间提交的，**次日 9:00 前**联系。\n\n' +
         '如果超过时限还没接到电话，可能是号码填写有误或占线，直接拨 ' + PHONE_SHOW + ' 最快。',
      act: ['phone']
    },
    {
      id: 'transport',
      q: '运输费和生活费怎么算？',
      hot: true,
      kw: ['运输费', '运费', '生活费', '食宿', '吃饭住宿', '路费', '车费', '杂费', '包吃住'],
      a: '• **运输费 2,000 元/次**（设备、道具、人员车辆往返）\n' +
         '• **生活费 1,000 元/天**（演职人员吃住）\n\n' +
         '两项都可与剧团协商；预约表单里可填实际约定金额，全部留空则按标准自动估算。\n' +
         '若生活费由甲方（邀请方）包干，则**不计入合同总金额**。\n' +
         '11 场起运输费、生活费减免 50%。',
      act: ['book', 'phone']
    },
    {
      id: 'cancel',
      q: '取消演出扣多少违约金？',
      kw: ['取消', '退订', '不演了', '违约', '扣款', '退款', '退钱', '毁约', '退定金'],
      a: '预约确认（付定金或签约）后单方取消，按距离演出日期的天数阶梯扣款：\n' +
         '• 提前 **≥30 天**：扣 10%，退 90%\n' +
         '• 提前 **15—29 天**：扣 30%，退 70%\n' +
         '• 提前 **7—14 天**：扣 50%，退 50%\n' +
         '• 提前 **不足 7 天**：扣 80%，退 20%\n' +
         '• **演出当日取消**：扣全款，不予退还\n\n' +
         '计算基数为合同总金额或已付定金。因不可抗力（自然灾害、政府管制、疫情封控等）取消的，双方均不承担违约责任，据实结算。',
      act: ['phone']
    },
    {
      id: 'change',
      q: '能改演出日期吗？',
      kw: ['改期', '改日期', '换时间', '延期', '推迟', '变更', '改地点', '换场地', '改场次'],
      a: '可以，但需 **至少提前 7 天**以书面形式（微信、邮件均可）提出，并说明原因与新安排。\n' +
         '剧团收到后 **24 小时内**书面回复是否同意；同意则签补充确认单。\n' +
         '因变更产生的额外费用（交通改签、住宿差额、加场排练等）由甲方承担。\n\n' +
         '未提前 7 天提出、或剧团确实无法调整档期的，视为单方取消，按取消阶梯扣款。',
      act: ['phone']
    },
    {
      id: 'area',
      q: '你们能到我们村演出吗？',
      hot: true,
      kw: ['能来吗', '到我们村', '来我们这', '覆盖', '服务范围', '外地', '太远', '兰州', '省外', '哪里演', '范围', '来我们村', '来我们这儿', '上门演出'],
      a: '服务范围 **天水市全域覆盖，辐射陇东南周边**：\n' +
         '• 秦安县全境所有乡镇村落\n' +
         '• 天水主城区（秦州区、麦积区各乡镇街道）\n' +
         '• 甘谷、武山、清水、张家川各县区，及定西、平凉临近乡镇\n\n' +
         '更远的行程也可承接，**按需定制**，提前协商行程与住宿安排。',
      act: ['book', 'phone']
    },
    {
      id: 'arrive',
      q: '多久能到场搭台？',
      kw: ['多久到', '几小时', '什么时候到', '到场', '搭台', '装台', '几点到', '赶得及'],
      a: '• 秦安县域内：**2 小时内**到场搭台\n' +
         '• 天水全市：**4 小时内**到达\n' +
         '• 临时应急演出：可提供精简快装方案\n' +
         '• 长距离演出：提前协商行程与住宿\n\n' +
         '具体到场时间会在合同与排期确认函里写明。',
      act: ['book']
    },
    {
      id: 'plays',
      q: '都演什么剧目？',
      hot: true,
      kw: ['剧目', '演什么', '戏单', '节目单', '唱什么', '有什么戏', '经典戏', '本戏', '折子戏', '曲目', '能演', '演不演'],
      a: '常规剧目在本站「剧目中心」可查，预约时可**多选**意向剧目（最多 20 部），也可在备注里写特殊需求。\n\n' +
         '经典保留剧目涵盖秦腔本戏、折子戏；喜庆场合另有《大升官》《八仙拜寿》等吉祥戏专场。\n' +
         '庙会、节庆等有固定习俗讲究的，剧团会按当地传统帮助选戏。',
      act: ['book', 'phone']
    },
    {
      id: 'custom-play',
      q: '能定制剧本吗？',
      kw: ['定制剧', '写剧本', '原创', '编排', '新戏', '自己写', '量身', '专属剧目', '创作'],
      a: '可以。定制剧创作是剧团八大业务之一，交付流程：\n' +
         '题材采风 → 剧本创作（大纲、初稿、唱腔设计、专家评审）→ 音乐编配（作曲配器、乐队总谱、录音）→ 排演合成（导演排戏、合乐彩排、服装道具舞美）→ 首演发布。\n\n' +
         '适用方向：村镇历史名人剧、企业精神主题剧、家风家训传承剧、景区专属剧、英模纪实剧等。',
      act: ['phone']
    },
    {
      id: 'power',
      q: '需要我们准备什么？',
      kw: ['电源', '场地要求', '要准备什么', '舞台', '需要什么', '场地', '电力', '380', '电', '舞台尺寸'],
      a: '邀请方通常需提供：\n' +
         '• **场地**：能容纳舞台搭建与观众席，具备安全疏散条件\n' +
         '• **电源**：三相四线制 **380V / 100A 以上**专用电源\n' +
         '• **食宿**：按约定安排演职人员吃住（也可折算为生活费由剧团自理）\n\n' +
         '演出前剧团现场人员会核验。若条件不达标导致无法开场或演出中断，已收费用不予退还；因场地隐患造成人员伤害或设备损坏的，由提供方承担赔偿。',
      act: ['phone']
    },
    {
      id: 'duration',
      q: '一场演多长时间？',
      kw: ['多长时间', '演多久', '时长', '几个小时', '几场', '一天几场', '场次', '几点开始', '几点开演', '开演', '开始时间'],
      a: '常规节奏是 **1 天 2 场**（上午 / 下午或下午 / 晚上），按天计档。\n' +
         '单场具体时长与剧目数量以合同约定为准——庙会连台本戏、节庆专场、庆典片段演出差别较大。\n\n' +
         '第 1 天 2 场起订，场次可在 1—100 场之间按需求填写。',
      act: ['book', 'phone']
    },
    {
      id: 'troupe-fail',
      q: '你们临时来不了怎么办？',
      kw: ['你们不来', '剧团违约', '来不了', '放鸽子', '爽约', '赔偿', '你们取消', '演不了'],
      a: '因剧团自身原因（非不可抗力）无法到场，按通知时间赔偿：\n' +
         '• 提前 **≥15 天**：全额退款 + 合同总额 **10%** 违约金\n' +
         '• 提前 **7—14 天**：全额退款 + **20%** 违约金\n' +
         '• 提前 **不足 7 天或当日**：全额退款 + **30%** 违约金\n\n' +
         '不可抗力（地震、暴雨暴雪、政府管制、交通阻断、主演突发重病等）双方均不担责，优先延期，延期超 90 天可解除合同并据实结算。',
      act: ['phone']
    },
    {
      id: 'quality',
      q: '演出缩水有补偿吗？',
      kw: ['缩水', '时间短', '剧目不对', '换戏', '演得不好', '质量', '不满意', '补偿', '少演'],
      a: '有明确标准：\n' +
         '• 实际演出总时长比合同**缩短超过 30%**：退还该场演出费的 **30%**\n' +
         '• 未经同意更换主要剧目超过约定剧目的 **1/3**：可要求补演，或退还该场 **30%**\n' +
         '• 个别唱段、音控等非核心瑕疵：优先给后续合作价格优惠或赠送加场\n\n' +
         '因甲方原因或不可抗力导致的缩短除外。',
      act: ['phone']
    },
    {
      id: 'late',
      q: '演员迟到怎么处理？',
      kw: ['迟到', '晚点', '延误', '拖延', '不开场', '几点开演'],
      a: '主要演职人员迟到**超过 2 小时**且无正当理由（非交通管制、车辆故障、天气等），退还该场演出费的 **15%**。\n' +
         '若延迟超过 2 小时且甲方要求终止演出，视为剧团无法演出，按「全额退款 + 30% 违约金」处理。',
      act: ['phone']
    },
    {
      id: 'minor',
      q: '小孩能来看戏吗？',
      kw: ['小孩', '孩子', '儿童', '未成年', '带娃', '学生', '陪同', '几岁'],
      a: '可以，但有陪同要求：\n' +
         '• **14 周岁以下**：必须由监护人或书面委托的成年陪同人员**全程陪同**，比例不低于 1:1，无陪同的不得入场\n' +
         '• **14—17 周岁**：建议陪同；确无法陪同的，需监护人书面（可电子签署）同意，现场核验后入场\n' +
         '• 学校等集体观演：陪同老师与未成年人数比例不低于 **1:10**\n\n' +
         '入场需出示身份证件核验年龄。演出场所人员密集、音响音量较大，请全程看管好孩子。',
      act: ['phone']
    },
    {
      id: 'minor-book',
      q: '未成年人能自己预约吗？',
      kw: ['未成年预约', '孩子预约', '学生预约', '监护人', '自己订'],
      a: '不可以。商业演出（庙会、企业庆典、寿宴婚庆等）**未成年人不得作为独立预约主体**签约下单，须由监护人实名预约：\n' +
         '• 监护人姓名、身份证号、手机号\n' +
         '• 身份证正反面照片（仅用于核验，严格保密）\n' +
         '• 涉及未成年人参与的，另需提供其姓名、身份证号\n\n' +
         '未经监护人追认的未成年人独立预约，剧团有权认定无效，费用全额无息原路退还。',
      act: ['phone']
    },
    {
      id: 'school',
      q: '学校研学怎么约？',
      kw: ['研学', '学校', '戏曲进校园', '校园', '教育局', '课后服务', '非遗进校园', '幼儿园'],
      a: '校园研学与「戏曲进校园」是剧团八大业务之一，课程分五级：幼儿园启蒙、小学兴趣、初中研学、高中社团、大学赏析。\n' +
         '含唱腔兴趣班、身段体验课、化妆工作坊、非遗讲座、校园戏曲节编排，配教学绘本、脸谱涂色卡等教具。\n\n' +
         '预约须由**学校作为主体统一办理**，提交：加盖公章的申请书与同意书、参与学生名单、陪同老师名单及联系方式、负责人授权委托书。',
      act: ['phone']
    },
    {
      id: 'weather',
      q: '下雨/疫情演不了怎么办？',
      kw: ['下雨', '下雪', '大雪', '刮风', '疫情', '不可抗力', '暴雨', '停电', '封路', '政府管制', '地震'],
      a: '属于不可抗力，双方均不承担违约责任，处理方式：\n' +
         '• 优先**延期履行**，另行商定新日期，原合同继续有效\n' +
         '• 未发生的费用据实全额退还；已实际支出（订票、住宿、道具运输、提前排练）由双方公平协商分担\n' +
         '• 延期超过 **90 天**仍无法履行，双方均可解除合同并据实结算\n\n' +
         '遭遇不可抗力一方应在 **24 小时内**书面通知对方，并在 7 天内提供证明材料（政府公告、医院证明、交通管制通知等）。',
      act: ['phone']
    },
    {
      id: 'order',
      q: '怎么查我的预约？',
      kw: ['查订单', '查询订单', '我的预约', '进度', '订单号', '查进度', '预约编号', '查单', '订单', '我的订单'],
      a: '在「查询我的订单」页面，凭**下单手机号**即可查状态、座位与电子票二维码，无需登录；知道订单号的话可以加上订单号一起查，更精准。',
      act: ['query', 'phone']
    },
    {
      id: 'live',
      q: '在哪看直播？',
      kw: ['直播', '在线看', '网上看', '视频号', '抖音', '快手', '回放', '录播', 'b站'],
      a: '剧团官方账号同步直播：抖音「秦安县秦剧团文化演出有限公司」、快手「qaxqjt」、微信视频号。\n' +
         '网站「直播观看」页有入口与近期排期。\n\n' +
         '另提供 4K 多机位录制、短视频剪辑、VR 全景演出、付费点播等数字服务，可单独承接。',
      act: ['live']
    },
    {
      id: 'contact',
      q: '怎么联系你们？',
      hot: true,
      kw: ['联系', '电话', '微信', '手机号', '怎么找', '客服', '咨询', '打给谁'],
      a: '📞 电话 / 微信：**' + PHONE_SHOW + '**\n' +
         '📍 地址：' + ADDR + '\n' +
         '🕐 回访：工作时间 30 分钟内，非工作时间次日 9 点前\n\n' +
         '扫码加微信或关注公众号，也能直接对话。',
      act: ['phone', 'contact']
    },
    {
      id: 'address',
      q: '剧团在哪里？',
      kw: ['地址', '在哪', '位置', '怎么走', '导航', '地图', '办公地点', '门牌'],
      a: '剧团地址：**' + ADDR + '**（秦安县陇城镇张沟村）。\n' +
         '演出范围覆盖天水全域，多数时候团队在各地演出，来访前请先电话确认有人在团部：' + PHONE_SHOW + '。',
      act: ['phone', 'contact']
    },
    {
      id: 'qual',
      q: '你们有资质吗？',
      kw: ['资质', '营业执照', '正规', '靠谱', '证件', '合法', '营业性演出', '有没有证', '执照', '有证', '证书'],
      a: '剧团成立于 2014 年，具备完整营业性演出经营资质，可合规承接政府采购与乡镇集采项目。\n' +
         '营业执照、营业性演出许可证等证件在「企业资质」页可查，签约时可提供加盖公章的复印件。\n\n' +
         '曾获省级优秀剧团称号（详见新闻动态）。',
      act: ['contact', 'phone']
    },
    {
      id: 'invoice',
      q: '能开发票、签合同吗？',
      kw: ['发票', '开票', '合同', '签约', '盖章', '报销', '收据', '税'],
      a: '可以。所有演出均签正式合同，明确剧目、场次、费用、付款节点与违约条款；支持**微信电子签约（即刻生效）**或邮寄纸质合同。\n' +
         '发票可开具，具体票种、税率与开票时点请电话确认：' + PHONE_SHOW + '。',
      act: ['phone']
    },
    {
      id: 'pay',
      q: '怎么付款？要交定金吗？',
      kw: ['付款', '定金', '订金', '预付', '怎么付', '转账', '尾款', '分期', '刷卡', '微信支付', '支付宝', '怎么交钱'],
      a: '签约时按合同约定支付定金锁定档期，尾款按合同节点结算。\n' +
         '具体金额与节点以合同为准——取消演出的扣款比例也是以合同总额或已付定金为基数计算的。\n\n' +
         '建议先电话沟通方案，确认档期后再签约付款。',
      act: ['phone']
    },
    {
      id: 'crew',
      q: '来多少人？阵容多大？',
      kw: ['多少人', '几个人', '演员', '阵容', '规模', '团队', '多少人演', '人数'],
      a: '阵容按剧目与场次规模配置，可先在「演出阵容」页查看演员与行当。\n' +
         '连台本戏、节庆专场、庆典片段演出的人数差别较大，具体随方案一并报给您。\n\n' +
         '需要精确人数（用于安排食宿、车辆）请电话沟通：' + PHONE_SHOW + '。',
      act: ['phone']
    },
    {
      id: 'discount',
      q: '有优惠吗？',
      kw: ['优惠', '折扣', '便宜', '减免', '阶梯', '打包', '套餐', '多场'],
      a: '阶梯优惠系统自动判定最优方案：\n' +
         '• 天数越多，单场越划算（1 天 2 场起订）\n' +
         '• **11 场起**运输费、生活费减免 50%\n' +
         '• **13 场起**单场降至 5,050（每天 10,100）\n' +
         '• 6 天 12 场整包 66,000\n\n' +
         '长期政企合作另有专属对接人与优先排期权。',
      act: ['book', 'phone']
    },
    {
      id: 'complaint',
      q: '对演出不满意怎么投诉？',
      kw: ['投诉', '不满意', '意见', '举报', '差评', '索赔', '态度差', '服务差'],
      a: '直接拨 **139 9383 9833** 找负责人，说明场次与问题，剧团会当天响应。\n' +
         '涉及合同争议的，按合同与《违约民事责任细则》处理，已有明确标准：\n' +
         '• 演出时长缩短超 30%——退该场 **30%**\n' +
         '• 未经同意换主要剧目超 1/3——补演或退该场 **30%**\n' +
         '• 主要演员迟到超 2 小时——退该场 **15%**\n\n' +
         '书面材料可发微信或邮箱，剧团留存处理记录。',
      act: ['phone']
    },
    {
      id: 'human',
      q: '我要找真人说',
      kw: ['人工', '真人', '转人工', '找个人', '打电话', '老板', '负责人'],
      a: '好的，直接拨 **' + PHONE_SHOW + '**，工作时间内 30 分钟即可对接。\n' +
         '也可以在本对话里留下问题和联系电话，我们回拨给您。',
      act: ['phone']
    }
  ];

  /* ------------------------------------------------------------------ *
   * 二、匹配
   * ------------------------------------------------------------------ */
  var PUNCT = /[\s\u3000,，。、；;：:!！?？~～\-—_/\\()（）《》【】"'“”‘’…·.]+/g;

  var CN_DIGIT = { '0': '零', '1': '一', '2': '二', '3': '三', '4': '四', '5': '五', '6': '六', '7': '七', '8': '八', '9': '九' };

  function norm(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/[0-9]/g, function (d) { return CN_DIGIT[d]; })
      .replace(PUNCT, '');
  }

  function match(input) {
    var q = norm(input);
    if (!q) return null;
    var best = null, bestScore = 0;
    for (var i = 0; i < FAQ.length; i++) {
      var item = FAQ[i], s = 0;
      for (var j = 0; j < item.kw.length; j++) {
        var k = norm(item.kw[j]);
        if (k && q.indexOf(k) > -1) s += k.length * k.length;
      }
      // 命中问题标题本身再加分
      if (item.q && q.indexOf(norm(item.q)) > -1) s += 12;
      if (s > bestScore) { bestScore = s; best = item; }
    }
    // 阈值 4：至少命中一个 2 字关键词，避免"钱""戏"这类单字乱命中
    return bestScore >= 4 ? { item: best, score: bestScore } : null;
  }

  /* ------------------------------------------------------------------ *
   * 三、样式
   * ------------------------------------------------------------------ */
  var CSS = [
    '#kfRoot{--kf-red:#8B0000;--kf-red-d:#6b0000;--kf-gold:#D4AF37;--kf-ink:#2b2b2b;',
    'position:fixed;z-index:9990;right:18px;bottom:18px;',
    'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;}',
    '#kfRoot *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}',
    'body.site-intro-lock #kfRoot{display:none!important;}',
    'body.modal-open #kfRoot{display:none!important;}',
    '.kf-fab{width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;padding:0;',
    'background:linear-gradient(140deg,#a81414 0%,var(--kf-red) 55%,var(--kf-red-d) 100%);',
    'box-shadow:0 6px 18px rgba(139,0,0,.28),0 0 0 1px rgba(212,175,55,.55),0 0 0 4px rgba(212,175,55,.12);',
    'display:flex;align-items:center;justify-content:center;position:relative;transition:transform .18s ease,box-shadow .18s ease;}',
    '.kf-fab:hover{transform:translateY(-2px);box-shadow:0 10px 24px rgba(139,0,0,.35),0 0 0 1px rgba(212,175,55,.7),0 0 0 5px rgba(212,175,55,.16);}',
    '.kf-fab:active{transform:scale(.96);}',
    '.kf-fab svg{width:26px;height:26px;fill:#fff;}',
    '.kf-fab .kf-dot{position:absolute;top:-2px;right:-2px;width:12px;height:12px;border-radius:50%;',
    'background:var(--kf-gold);border:2px solid #fff;}',
    '.kf-tip{position:absolute;right:68px;bottom:8px;white-space:nowrap;background:#fff;color:var(--kf-ink);',
    'font-size:12.5px;line-height:1;padding:9px 12px;border-radius:10px;border:1px solid rgba(212,175,55,.5);',
    'box-shadow:0 4px 14px rgba(0,0,0,.1);opacity:0;transform:translateX(6px);transition:opacity .3s,transform .3s;pointer-events:none;}',
    '.kf-tip.on{opacity:1;transform:translateX(0);}',
    '.kf-tip::after{content:"";position:absolute;right:-5px;bottom:12px;width:8px;height:8px;background:#fff;',
    'border-right:1px solid rgba(212,175,55,.5);border-top:1px solid rgba(212,175,55,.5);transform:rotate(45deg);}',

    '.kf-panel{position:absolute;right:0;bottom:84px;width:372px;height:540px;max-height:calc(100vh - 110px);',
    'background:#fdfbf7;border-radius:16px;overflow:hidden;display:none;flex-direction:column;',
    'box-shadow:0 18px 48px rgba(0,0,0,.22),0 0 0 1px rgba(212,175,55,.4);}',
    '.kf-panel.on{display:flex;animation:kfIn .22s ease-out;}',
    '@keyframes kfIn{from{opacity:0;transform:translateY(10px) scale(.98);}to{opacity:1;transform:none;}}',

    '.kf-head{background:linear-gradient(135deg,#8B0000 0%,#a81414 100%);color:#fff;padding:14px 16px;',
    'display:flex;align-items:center;gap:10px;flex:0 0 auto;position:relative;}',
    '.kf-head::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;',
    'background:linear-gradient(90deg,transparent,var(--kf-gold),transparent);opacity:.85;}',
    '.kf-ava{width:36px;height:36px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;justify-content:center;',
    'background:rgba(255,255,255,.14);border:1px solid rgba(212,175,55,.65);font-size:15px;color:#ffd964;font-weight:700;}',
    '.kf-hname{font-size:14.5px;font-weight:600;line-height:1.25;}',
    '.kf-hsub{font-size:11.5px;opacity:.82;margin-top:2px;}',
    '.kf-close{margin-left:auto;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#fff;',
    'opacity:.8;cursor:pointer;font-size:18px;line-height:1;padding:0;}',
    '.kf-close:hover{background:rgba(255,255,255,.16);opacity:1;}',

    '.kf-body{flex:1 1 auto;overflow-y:auto;padding:14px;background-image:radial-gradient(circle at 90% 8%,rgba(212,175,55,.07),transparent 45%);}',
    '.kf-msg{display:flex;margin-bottom:12px;}',
    '.kf-msg.me{justify-content:flex-end;}',
    '.kf-bub{max-width:86%;font-size:13.5px;line-height:1.75;padding:10px 12px;border-radius:12px;word-break:break-word;}',
    '.kf-bub.bot{background:#fff;color:var(--kf-ink);border:1px solid #eee7d8;border-top-left-radius:4px;',
    'box-shadow:0 1px 3px rgba(139,0,0,.05);}',
    '.kf-bub.me{background:linear-gradient(135deg,#8B0000,#a81414);color:#fff;border-top-right-radius:4px;}',
    '.kf-bub b{color:#8B0000;}',
    '.kf-bub.me b{color:#ffe27a;}',
    '.kf-title{font-weight:600;color:#8B0000;font-size:13.5px;margin-bottom:6px;padding-left:9px;position:relative;}',
    '.kf-title::before{content:"";position:absolute;left:0;top:3px;bottom:3px;width:3px;border-radius:2px;background:var(--kf-gold);}',

    '.kf-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;}',
    '.kf-btn{font-size:12.5px;padding:7px 13px;border-radius:999px;cursor:pointer;text-decoration:none;',
    'display:inline-flex;align-items:center;gap:5px;border:1px solid var(--kf-red);background:#fff;color:var(--kf-red);',
    'font-family:inherit;line-height:1;transition:background .15s;}',
    '.kf-btn:hover{background:#fdf3f3;}',
    '.kf-btn.primary{background:linear-gradient(135deg,#8B0000,#a81414);color:#fff;border-color:transparent;}',
    '.kf-btn.primary:hover{filter:brightness(1.08);}',

    '.kf-chips{display:flex;flex-wrap:wrap;gap:8px;margin:2px 0 12px;}',
    '.kf-chip{font-size:12.5px;padding:8px 12px;border-radius:999px;background:#fff;color:#5b4a2f;',
    'border:1px solid rgba(212,175,55,.55);cursor:pointer;font-family:inherit;line-height:1;',
    'transition:all .15s;text-align:left;}',
    '.kf-chip:hover{background:#fffaf0;border-color:var(--kf-gold);color:#8B0000;}',

    '.kf-foot{flex:0 0 auto;border-top:1px solid #efe9dc;background:#fff;padding:8px 10px calc(9px + env(safe-area-inset-bottom,0px));}',
    '.kf-inputrow{display:flex;gap:8px;align-items:flex-end;}',
    '.kf-input{flex:1 1 auto;border:1px solid #e6dfd0;border-radius:10px;padding:9px 11px;font-size:13.5px;',
    'font-family:inherit;color:var(--kf-ink);background:#fdfbf7;resize:none;max-height:76px;line-height:1.5;outline:none;}',
    '.kf-input:focus{border-color:var(--kf-gold);background:#fff;box-shadow:0 0 0 3px rgba(212,175,55,.12);}',
    '.kf-send{flex:0 0 auto;width:40px;height:38px;border-radius:10px;border:0;cursor:pointer;',
    'background:linear-gradient(135deg,#8B0000,#a81414);color:#fff;display:flex;align-items:center;justify-content:center;}',
    '.kf-send:hover{filter:brightness(1.08);}',
    '.kf-send:disabled{opacity:.45;cursor:not-allowed;}',
    '.kf-send svg{width:17px;height:17px;fill:#fff;}',
    '.kf-note{font-size:11px;color:#a99a80;text-align:center;margin-top:6px;line-height:1.4;}',

    '.kf-typing{display:inline-flex;gap:4px;align-items:center;height:18px;}',
    '.kf-typing i{width:5px;height:5px;border-radius:50%;background:#c9bda6;animation:kfB 1.1s infinite;}',
    '.kf-typing i:nth-child(2){animation-delay:.18s;}',
    '.kf-typing i:nth-child(3){animation-delay:.36s;}',
    '@keyframes kfB{0%,60%,100%{transform:translateY(0);opacity:.5;}30%{transform:translateY(-4px);opacity:1;}}',

    '@media (max-width:600px){',
    '#kfRoot{right:12px;bottom:12px;}',
    '.kf-panel{position:fixed;left:10px;right:10px;bottom:10px;width:auto;height:74vh;max-height:none;border-radius:14px;}',
    '.kf-fab{width:52px;height:52px;}',
    '.kf-tip{display:none;}',
    '}',
    '@media (max-width:600px){#kfRoot.kf-open .kf-fab{display:none;}#kfRoot.kf-open .kf-tip{display:none;}}',
    '@media (prefers-reduced-motion:reduce){.kf-panel.on{animation:none;}.kf-fab,.kf-tip{transition:none;}}'
  ].join('');

  /* ------------------------------------------------------------------ *
   * 四、工具
   * ------------------------------------------------------------------ */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmt(s) {
    return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
  }
  function el(tag, cls, html) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (html != null) d.innerHTML = html;
    return d;
  }

  function apiBase() {
    try {
      if (global.__QAXQJT_API_BASE__) return String(global.__QAXQJT_API_BASE__).replace(/\/+$/, '');
      var v = global.localStorage && localStorage.getItem('qaxqjt_api_base_url');
      if (v) return String(v).replace(/\/+$/, '');
    } catch (e) {}
    return '/api';
  }

  function post(path, data) {
    try {
      var body = JSON.stringify(data || {});
      var url = apiBase() + path;
      if (global.fetch) {
        return fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true
        }).catch(function () {});
      }
      // 老浏览器兜底
      var x = new XMLHttpRequest();
      x.open('POST', url, true);
      x.setRequestHeader('Content-Type', 'application/json');
      x.send(body);
    } catch (e) {}
    return null;
  }

  /* ------------------------------------------------------------------ *
   * 五、构建
   * ------------------------------------------------------------------ */
  var root, panel, body, input, sendBtn, fab, tipEl;
  var opened = false, reported = 0, followupShown = false;

  function build() {
    var style = document.createElement('style');
    style.id = 'kefuStyle';
    style.textContent = CSS;
    document.head.appendChild(style);

    root = el('div');
    root.id = 'kfRoot';

    tipEl = el('div', 'kf-tip', '有演出问题？问我');
    root.appendChild(tipEl);

    fab = el('button', 'kf-fab');
    fab.type = 'button';
    fab.setAttribute('aria-label', '打开智能客服');
    fab.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 3C6.9 3 3 6.4 3 10.6c0 2.4 1.2 4.5 3.2 5.9L5.6 20l3.6-1.7c.9.2 1.8.3 2.8.3 5.1 0 9-3.4 9-7.6S17.1 3 12 3zm-4 7.4h8v1.4H8v-1.4zm0-3.2h8v1.4H8V7.2z"/>' +
      '</svg><span class="kf-dot"></span>';
    root.appendChild(fab);

    panel = el('div', 'kf-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '智能客服对话');
    panel.innerHTML =
      '<div class="kf-head">' +
        '<div class="kf-ava">秦</div>' +
        '<div><div class="kf-hname">秦剧团 · 智能客服</div>' +
        '<div class="kf-hsub">常见问题即时答 · 30 分钟内人工回访</div></div>' +
        '<button class="kf-close" type="button" aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="kf-body" id="kfBody"></div>' +
      '<div class="kf-foot">' +
        '<div class="kf-inputrow">' +
          '<textarea class="kf-input" id="kfInput" rows="1" maxlength="200" ' +
            'placeholder="输入问题，例如：演出多少钱一场？" aria-label="输入问题"></textarea>' +
          '<button class="kf-send" id="kfSend" type="button" aria-label="发送">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4l17.5-8.4c.8-.4.8-1.5 0-1.9L3.4 1.7C2.6 1.3 1.9 2 2.2 2.8l2.2 5.6c.2.5.6.8 1.1.8l8.6.8-8.6.8c-.5 0-.9.3-1.1.8l-2.2 5.6c-.3.8.4 1.5 1.2 1.2z"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="kf-note">答复依据本站公示的演出条款 · 最终以合同为准</div>' +
      '</div>';
    root.appendChild(panel);

    document.body.appendChild(root);

    body = panel.querySelector('#kfBody');
    input = panel.querySelector('#kfInput');
    sendBtn = panel.querySelector('#kfSend');

    fab.addEventListener('click', toggle);
    panel.querySelector('.kf-close').addEventListener('click', close);
    sendBtn.addEventListener('click', function () {
      submit(input.value);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submit(input.value);
      }
    });
    input.addEventListener('input', function () {
      input.style.height = 'auto';
      input.style.height = Math.min(76, input.scrollHeight) + 'px';
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && opened) close();
    });

    // 与首页「快捷方式气泡」错位：气泡是延迟创建的，多次探测才可靠
    function syncOffset() {
      var sb = document.getElementById('shortcutBubble');
      if (!sb) { if (root.style.bottom) root.style.bottom = ''; return; }
      var r = sb.getBoundingClientRect();
      if (r.width && r.bottom > global.innerHeight - 140) {
        root.style.bottom = (Math.round(global.innerHeight - r.top) + 10) + 'px';
      } else if (root.style.bottom) {
        root.style.bottom = '';
      }
    }
    [900, 2000, 3500, 5000, 8000].forEach(function (ms) {
      setTimeout(function () { if (!opened) syncOffset(); }, ms);
    });
  }

  function pushMe(text) {
    var m = el('div', 'kf-msg me');
    m.appendChild(el('div', 'kf-bub me', fmt(text)));
    body.appendChild(m);
    scrollEnd();
  }

  function pushBot(html, opts) {
    opts = opts || {};
    var m = el('div', 'kf-msg');
    var b = el('div', 'kf-bub bot', html);
    if (opts.acts && opts.acts.length) b.appendChild(actionRow(opts.acts));
    m.appendChild(b);
    body.appendChild(m);
    scrollEnd();
    return m;
  }

  function actionRow(list) {
    var row = el('div', 'kf-acts');
    list.forEach(function (k) {
      if (k === 'phone') {
        var a = el('a', 'kf-btn primary', '📞 拨 ' + PHONE_SHOW);
        a.href = 'tel:' + PHONE;
        row.appendChild(a);
      } else if (k === 'book') {
        var b1 = el('a', 'kf-btn', '🎫 在线预约');
        b1.href = 'booking.html';
        row.appendChild(b1);
      } else if (k === 'query') {
        var b2 = el('a', 'kf-btn', '🔍 查询订单');
        b2.href = 'order-query.html';
        row.appendChild(b2);
      } else if (k === 'live') {
        var b3 = el('a', 'kf-btn', '📡 直播入口');
        b3.href = 'live-api.html';
        row.appendChild(b3);
      } else if (k === 'contact') {
        var b4 = el('a', 'kf-btn', '📍 联系我们');
        b4.href = 'contact.html';
        row.appendChild(b4);
      }
    });
    return row;
  }

  function scrollEnd() {
    body.scrollTop = body.scrollHeight;
  }

  function welcome() {
    body.innerHTML = '';
    pushBot(
      '您好！我是秦剧团的智能客服。\n' +
      '演出价格、预约流程、档期、退改规则这些问题我都能直接答；答不上的会记录下来，由专人回电。'
    );
    var chips = el('div', 'kf-chips');
    FAQ.forEach(function (f) {
      if (!f.hot) return;
      var c = el('button', 'kf-chip', esc(f.q));
      c.type = 'button';
      c.addEventListener('click', function () {
        submit(f.q, f);
      });
      chips.appendChild(c);
    });
    body.appendChild(chips);
  }

  function thinking() {
    var m = el('div', 'kf-msg');
    var b = el('div', 'kf-bub bot', '<span class="kf-typing"><i></i><i></i><i></i></span>');
    m.appendChild(b);
    body.appendChild(m);
    scrollEnd();
    return m;
  }

  function submit(text, direct) {
    var q = String(text == null ? '' : text).trim();
    if (!q) { input.focus(); return; }
    if (q.length > 200) q = q.slice(0, 200);

    pushMe(q);
    input.value = '';
    input.style.height = 'auto';

    var t = thinking();
    setTimeout(function () {
      if (t.parentNode) t.parentNode.removeChild(t);
      var hit = direct ? { item: direct, score: 99 } : match(q);

      if (hit) {
        pushBot('<div class="kf-title">' + esc(hit.item.q) + '</div>' + fmt(hit.item.a), { acts: hit.item.act });
        post('/v1/kefu/ask', {
          question: q, matched: true, answerId: hit.item.id,
          page: location.pathname, ua: navigator.userAgent
        });
        // 20261214fix：延伸提示每会话只出现一次（原来每答一句都刷一遍，把主答案顶出视野），
        // 且文案不再重复电话号码——号码已由下方 phone 操作按钮呈现
        if (!followupShown && hit.item.id !== 'contact' && hit.item.id !== 'human') {
          followupShown = true;
          pushBot('还有别的问题？可以直接问我，着急也可直接拨打专人电话。', { acts: ['phone'] });
        }
      } else {
        pushBot(
          '这个问题我暂时答不上来，已经帮您记下来转给剧团了。\n' +
          '着急的话直接打电话最快，工作时间 30 分钟内有人接。',
          { acts: ['phone', 'book'] }
        );
        report(q);
      }
    }, direct ? 120 : 420);
  }

  function report(q) {
    if (reported > 20) return; // 防刷
    reported++;
    post('/v1/kefu/unanswered', {
      question: q,
      page: location.pathname,
      ref: document.referrer || '',
      ua: navigator.userAgent
    });
  }

  function open() {
    if (!opened) {
      opened = true;
      panel.classList.add('on');
      root.classList.add('kf-open');
      fab.setAttribute('aria-expanded', 'true');
      if (!body.childNodes.length) welcome();
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 200);
      tipEl.classList.remove('on');
      try { localStorage.setItem('qaxqjt_kefu_seen', '1'); } catch (e) {}
    }
  }
  function close() {
    opened = false;
    panel.classList.remove('on');
    root.classList.remove('kf-open');
    fab.setAttribute('aria-expanded', 'false');
  }
  function toggle() { opened ? close() : open(); }

  /* ------------------------------------------------------------------ *
   * 六、启动
   * ------------------------------------------------------------------ */
  function start() {
    build();
    var seen = false;
    try { seen = localStorage.getItem('qaxqjt_kefu_seen') === '1'; } catch (e) {}
    if (!seen) {
      setTimeout(function () { if (!opened) tipEl.classList.add('on'); }, 2600);
      setTimeout(function () { tipEl.classList.remove('on'); }, 9000);
    }
    // 调试入口：?kefu=open 展开面板；&kfq=问题 自动提问（运营截图 / 回归用）
    try {
      var mm = /[?&]kfq=([^&]*)/.exec(location.search);
      if (/[?&]kefu=open/.test(location.search) || mm) {
        setTimeout(function () {
          open();
          if (mm) setTimeout(function () {
            try { submit(decodeURIComponent(mm[1])); } catch (e) {}
          }, 260);
        }, 400);
      }
    } catch (e) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  global.QAXQJT_KEFU = { open: open, close: close, faq: FAQ, match: match };
})(window);
