import type { UserConfigExport } from '@tarojs/cli';
export default {
  logger: {
    quiet: false,
    stats: true,
  },
  mini: {},
  h5: {
    devServer: {
      open: false, //禁止自动打开浏览器
      // 本地 H5 联调：同源代理到后端，规避跨域（云端预览/小程序使用绝对地址，不经过此代理）
      proxy: {
        '/v1': {
          target: 'https://api.qaxqjt.cn',
          changeOrigin: true,
          secure: true,
        },
        '/uploads': {
          target: 'https://api.qaxqjt.cn',
          changeOrigin: true,
          secure: true,
        },
        // 实时版本推送：本地 H5 联调时把同源 /ws 代理到生产网关
        '/ws': {
          target: 'wss://api.qaxqjt.cn',
          ws: true,
          changeOrigin: true,
          secure: true,
        },
      },
    },
  },
} satisfies UserConfigExport<'webpack5'>;
