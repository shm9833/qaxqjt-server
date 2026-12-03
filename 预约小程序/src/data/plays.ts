import type { Play } from '../types'

const TROUPE = '秦安县秦剧团文化演出有限公司'

/** 剧目库：字段与线上 /api/plays 对齐 */
export const plays: Play[] = [
  {
    id: 'p01',
    title: '火焰驹',
    category: '本戏',
    cover: 'https://picsum.photos/id/1082/300/300',
    banner: 'https://picsum.photos/id/1082/750/400',
    stills: ['https://picsum.photos/id/1082/600/400', 'https://picsum.photos/id/1082/750/400', 'https://picsum.photos/id/1074/600/400'],
    tags: ['经典本戏', '义烈', '唱做并重'],
    intro:
      '秦腔传统名剧。宋时李彦荣挂帅出征，其弟李彦贵家道中落，被岳父退婚。黄桂英不改初衷，丫鬟芸香仗义相助，艾谦骑火焰驹千里传讯，终使冤情得雪、夫妻团圆。全剧情节跌宕，唱腔高亢激越，是秦腔须生与正旦的对工戏。',
    duration: 150,
    troupe: TROUPE,
    venue: '秦安县文化中心剧场',
    price: 50,
    sessions: [
      { id: 's0101', playId: 'p01', date: '2026-11-15', time: '19:30', venue: '秦安县文化中心剧场', quota: 200, booked: 168, status: 'onsale' },
      { id: 's0102', playId: 'p01', date: '2026-11-16', time: '14:30', venue: '秦安县文化中心剧场', quota: 200, booked: 200, status: 'full' }
    ]
  },
  {
    id: 'p02',
    title: '三滴血',
    category: '本戏',
    cover: 'https://picsum.photos/id/1018/300/300',
    banner: 'https://picsum.photos/id/1018/750/400',
    stills: ['https://picsum.photos/id/1018/600/400', 'https://picsum.photos/id/1018/750/400', 'https://picsum.photos/id/1019/600/400'],
    tags: ['公案', '喜剧', '名家范本'],
    intro:
      '以\"滴血认亲\"荒唐断案为线索，写周天佑、李遇春两家的离合悲欢。县令晋信书迷信滴血认亲，错断骨肉，引出连串误会与笑料，最终真相大白。此剧结构精巧、行当齐全，是秦腔最负盛名的代表作之一。',
    duration: 145,
    troupe: TROUPE,
    venue: '秦安县人民剧院',
    price: 40,
    sessions: [
      { id: 's0201', playId: 'p02', date: '2026-11-18', time: '19:30', venue: '秦安县人民剧院', quota: 180, booked: 92, status: 'onsale' },
      { id: 's0202', playId: 'p02', date: '2026-11-19', time: '14:30', venue: '秦安县人民剧院', quota: 180, booked: 40, status: 'onsale' }
    ]
  },
  {
    id: 'p03',
    title: '周仁回府',
    category: '本戏',
    cover: 'https://picsum.photos/id/1036/300/300',
    banner: 'https://picsum.photos/id/1036/750/400',
    stills: ['https://picsum.photos/id/1036/600/400', 'https://picsum.photos/id/1036/750/400', 'https://picsum.photos/id/1037/600/400'],
    tags: ['须生重头', '忠义', '哭墓'],
    intro:
      '明代严年专权，周仁为救义兄之妻，忍痛以己妻李兰英代嫁，兰英自刎明志。周仁背负骂名，终在墓前哭诉真相。\"悔路\"\"哭墓\"两折唱段苍凉悲壮，为秦腔须生必学剧目。',
    duration: 140,
    troupe: TROUPE,
    venue: '秦安县文化中心剧场',
    price: 50,
    sessions: [
      { id: 's0301', playId: 'p03', date: '2026-11-21', time: '19:30', venue: '秦安县文化中心剧场', quota: 160, booked: 155, status: 'onsale' },
      { id: 's0302', playId: 'p03', date: '2026-11-22', time: '19:30', venue: '秦安县文化中心剧场', quota: 160, booked: 60, status: 'onsale' }
    ]
  },
  {
    id: 'p04',
    title: '窦娥冤',
    category: '本戏',
    cover: 'https://picsum.photos/id/1015/300/300',
    banner: 'https://picsum.photos/id/1015/750/400',
    stills: ['https://picsum.photos/id/1015/600/400', 'https://picsum.photos/id/1015/750/400', 'https://picsum.photos/id/1016/600/400'],
    tags: ['悲剧', '正旦', '关汉卿'],
    intro:
      '据关汉卿杂剧改编。窦娥蒙冤被斩，临刑发下三桩誓愿——血溅白练、六月飞雪、大旱三年，皆应验。全剧以悲怆唱腔写尽弱女之冤，是秦腔正旦的试金石。',
    duration: 135,
    troupe: TROUPE,
    venue: '秦安县人民剧院',
    price: 40,
    sessions: [
      { id: 's0401', playId: 'p04', date: '2026-11-25', time: '19:30', venue: '秦安县人民剧院', quota: 200, booked: 30, status: 'onsale' },
      { id: 's0402', playId: 'p04', date: '2026-11-26', time: '14:30', venue: '秦安县人民剧院', quota: 200, booked: 12, status: 'onsale' }
    ]
  },
  {
    id: 'p05',
    title: '拾玉镯',
    category: '折子戏',
    cover: 'https://picsum.photos/id/1044/300/300',
    banner: 'https://picsum.photos/id/1044/750/400',
    stills: ['https://picsum.photos/id/1044/600/400', 'https://picsum.photos/id/1044/750/400', 'https://picsum.photos/id/1045/600/400'],
    tags: ['花旦做工', '轻喜剧', '公益场'],
    intro:
      '孙玉姣门前刺绣，青年傅朋遗玉镯试探，少女由惊到羞、由羞到喜，层次细腻。全折无一句唱，全凭眼神、手势与身段完成，是花旦做工戏的经典范本。本场为文化惠民公益场，免费预约。',
    duration: 45,
    troupe: TROUPE,
    venue: '陇城镇戏楼',
    price: 0,
    sessions: [
      { id: 's0501', playId: 'p05', date: '2026-11-14', time: '14:30', venue: '陇城镇戏楼', quota: 120, booked: 118, status: 'onsale' },
      { id: 's0502', playId: 'p05', date: '2026-11-14', time: '19:30', venue: '陇城镇戏楼', quota: 120, booked: 100, status: 'onsale' }
    ]
  },
  {
    id: 'p06',
    title: '柜中缘',
    category: '折子戏',
    cover: 'https://picsum.photos/id/1039/300/300',
    banner: 'https://picsum.photos/id/1039/750/400',
    stills: ['https://picsum.photos/id/1039/600/400', 'https://picsum.photos/id/1039/750/400', 'https://picsum.photos/id/1040/600/400'],
    tags: ['喜剧', '小旦', '合家欢'],
    intro:
      '许翠莲机智将避难的书生藏入柜中，与母亲、兄长斗嘴周旋，误会层层、笑料不断。唱腔明快，适合初次接触秦腔的观众。',
    duration: 50,
    troupe: TROUPE,
    venue: '陇城镇戏楼',
    price: 0,
    sessions: [
      { id: 's0601', playId: 'p06', date: '2026-11-20', time: '14:30', venue: '陇城镇戏楼', quota: 120, booked: 20, status: 'onsale' }
    ]
  },
  {
    id: 'p07',
    title: '杀狗劝妻',
    category: '折子戏',
    cover: 'https://picsum.photos/id/177/300/300',
    banner: 'https://picsum.photos/id/177/750/400',
    stills: ['https://picsum.photos/id/177/600/400', 'https://picsum.photos/id/177/750/400', 'https://picsum.photos/id/178/600/400'],
    tags: ['丑角', '伦理', '劝善'],
    intro:
      '曹庄之妻焦氏不孝，曹庄杀狗以示警戒，焦氏幡然悔悟。全折以丑角诙谐表演承载孝道主题，俗中见理。',
    duration: 55,
    troupe: TROUPE,
    venue: '秦安县文化中心剧场',
    price: 30,
    sessions: [
      { id: 's0701', playId: 'p07', date: '2026-11-28', time: '19:30', venue: '秦安县文化中心剧场', quota: 150, booked: 0, status: 'onsale' }
    ]
  },
  {
    id: 'p08',
    title: '花亭相会',
    category: '折子戏',
    cover: 'https://picsum.photos/id/1027/300/300',
    banner: 'https://picsum.photos/id/1027/750/400',
    stills: ['https://picsum.photos/id/1027/600/400', 'https://picsum.photos/id/1027/750/400', 'https://picsum.photos/id/1028/600/400'],
    tags: ['生旦对戏', '典雅', '公益场'],
    intro:
      '高文举与张梅英花亭重逢，一别经年，猜问之间情意流转。唱腔婉转，是生旦对唱的典范折子。本场为公益场，免费预约。',
    duration: 40,
    troupe: TROUPE,
    venue: '陇城镇戏楼',
    price: 0,
    sessions: [
      { id: 's0801', playId: 'p08', date: '2026-11-29', time: '14:30', venue: '陇城镇戏楼', quota: 150, booked: 45, status: 'onsale' }
    ]
  },
  {
    id: 'p09',
    title: '陇原春',
    category: '现代戏',
    cover: 'https://picsum.photos/id/338/300/300',
    banner: 'https://picsum.photos/id/338/750/400',
    stills: ['https://picsum.photos/id/338/600/400', 'https://picsum.photos/id/338/750/400', 'https://picsum.photos/id/339/600/400'],
    tags: ['原创现代戏', '乡村振兴', '新编'],
    intro:
      '本团新编现代秦腔。写陇原山村在产业振兴中的观念碰撞：老支书守着老戏台，返乡青年要把戏台改成加工坊，两代人在一出老戏里找回共识。唱腔保留秦腔骨子，音乐融入陇东南民歌。',
    duration: 120,
    troupe: TROUPE,
    venue: '秦安县文化中心剧场',
    price: 60,
    sessions: [
      { id: 's0901', playId: 'p09', date: '2026-12-02', time: '19:30', venue: '秦安县文化中心剧场', quota: 220, booked: 88, status: 'onsale' }
    ]
  },
  {
    id: 'p10',
    title: '大登殿',
    category: '本戏',
    cover: 'https://picsum.photos/id/787/300/300',
    banner: 'https://picsum.photos/id/787/750/400',
    stills: ['https://picsum.photos/id/787/600/400', 'https://picsum.photos/id/787/750/400', 'https://picsum.photos/id/788/600/400'],
    tags: ['大团圆', '行当齐全', '压轴'],
    intro:
      '薛平贵登基，王宝钏苦守寒窑十八年终得团圆。全剧行当齐全、场面宏大，是节庆演出的压轴剧目。',
    duration: 155,
    troupe: TROUPE,
    venue: '秦安县人民剧院',
    price: 50,
    sessions: [
      { id: 's1001', playId: 'p10', date: '2026-12-05', time: '19:30', venue: '秦安县人民剧院', quota: 240, booked: 12, status: 'onsale' },
      { id: 's1002', playId: 'p10', date: '2026-12-06', time: '14:30', venue: '秦安县人民剧院', quota: 240, booked: 240, status: 'full' }
    ]
  }
]

/** 分类选项 */
export const categories = ['全部', '本戏', '折子戏', '现代戏']
