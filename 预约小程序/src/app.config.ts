export default defineAppConfig({
  pages: [
    'pages/home/index',
    'pages/plays/index',
    'pages/orders/index',
    'pages/mine/index',
    'pages/schedules/index',
    'pages/booking/index',
    'pages/detail/index',
    'pages/about/index',
    'pages/faq/index',
    'pages/tickets/index',
    'pages/event/index',
    'pages/seats/index',
    'pages/checkout/index',
    'pages/eticket/index',
    'pages/venue/index',
    'pages/my-tickets/index',
    'pages/message/index',
    'pages/message/detail',
    'pages/webview/index',
    'pages/privacy/index',
    'pages/terms/index'
  ],
  // 冒烟测试子包：仅测试工具代码，按需进入，不参与主包体积
  subPackages: [
    {
      root: 'smoke',
      pages: ['pages/index/index']
    }
  ],
  // 启用微信隐私协议校验：涉及隐私的接口调用前统一走自建授权弹窗
  // 手机号（open-type="getPhoneNumber"）不在 requiredPrivateInfos 声明范围内，
  // 需在公众平台「用户隐私保护指引」中声明手机号、身份证号等处理目的后生效
  __usePrivacyCheck__: true,
  // 定位权限说明：仅在用户主动点击「导航前往」时打开场馆位置（openLocation 不采集定位）
  permission: {
    'scope.userLocation': {
      desc: '用于在您主动点击「导航前往」时打开场馆位置并规划路线'
    }
  },
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#1B4B7F',
    navigationBarTitleText: '秦腔云预约',
    navigationBarTextStyle: 'white',
    backgroundColor: '#F8F6F1'
  },
  tabBar: {
    // 仅微信小程序启用自定义 tabBar；其他端保持系统 tabBar
    custom: process.env.TARO_ENV === 'weapp',
    color: '#8FA0B2',
    selectedColor: '#1B4B7F',
    backgroundColor: '#FFFFFF',
    borderStyle: 'white',
    list: [
      {
        pagePath: 'pages/home/index',
        text: '首页',
        iconPath: 'assets/tabbar/home.png',
        selectedIconPath: 'assets/tabbar/home-selected.png'
      },
      {
        pagePath: 'pages/plays/index',
        text: '演出',
        iconPath: 'assets/tabbar/plays.png',
        selectedIconPath: 'assets/tabbar/plays-selected.png'
      },
      {
        pagePath: 'pages/orders/index',
        text: '预约',
        iconPath: 'assets/tabbar/orders.png',
        selectedIconPath: 'assets/tabbar/orders-selected.png'
      },
      {
        pagePath: 'pages/mine/index',
        text: '我的',
        iconPath: 'assets/tabbar/mine.png',
        selectedIconPath: 'assets/tabbar/mine-selected.png'
      }
    ]
  }
})
