import { defineConfig, type UserConfigExport } from '@tarojs/cli';
import TsconfigPathsPlugin from 'tsconfig-paths-webpack-plugin';
import devConfig from './dev.ts';
import prodConfig from './prod.ts';
// https://taro-docs.jd.com/docs/next/config#defineconfig-辅助函数
export default defineConfig<'webpack5'>(async (merge) => {
  const baseConfig: UserConfigExport<'webpack5'> = {
    projectName: 'taro_template',
    date: '2025-12-10',
    designWidth: 375,
    deviceRatio: {
      640: 2.34 / 2,
      750: 1,
      375: 2,
      828: 1.81 / 2,
    },
    sourceRoot: 'src',
    outputRoot: process.env.TARO_OUTPUT_DIR || 'dist',
    plugins: ['@tarojs/plugin-html'],
    defineConstants: {},
    copy: {
      // 小程序根目录的 sitemap.json（微信搜索索引规则）需随构建产物输出
      patterns: [{ from: 'src/sitemap.json', to: 'dist/sitemap.json' }],
      options: {},
    },
    framework: 'react',
    compiler: {
      type: 'webpack5',
      // 依赖预编译（prebundle）在本机是负优化：enhanced-resolve 5.27 与 Taro 4.1.9
      // 传参不兼容（roots 需数组），即便 patch 后预编译 700MB 依赖也要 9 分钟以上，
      // 反而比直接编译慢。保持关闭，压缩器改用 esbuild（见下方 jsMinimizer）。
      prebundle: {
        enable: false,
      },
    },
    cache: {
      // 持久化缓存在本机（中文长路径 + junction）是负优化：pack 文件反复读写/重建，
      // 第二次构建反而比首次慢 3 倍以上。保持关闭，配合 esbuild 压缩每次稳定 30-40 秒。
      enable: false,
    },
    // 生产压缩器：默认 terser 是单线程 JS 压缩，本项目全量构建要 40 分钟以上；
    // 改用 esbuild（Go 原生、多线程）压缩，同样的产物压缩率，耗时降到秒级。
    jsMinimizer: 'esbuild',
    // CSS 保留默认 csso：esbuild 的 CSS minify 与 Taro4.1.9 传参不兼容（preset 选项报错），
    // 且 CSS 体积小、csso 耗时可忽略。
    esbuild: {
      minify: {
        // esbuild 不支持把 const/let 降级到 ES5，微信小程序基础库全面支持 ES2015，
        // 用 es2015 目标即可正常压缩，也符合真机运行环境。
        config: { target: 'es2015' },
      },
    },
    mini: {
      // CSS Modules 类名带哈希，跨文件的同名选择器不会互相覆盖；
      // 忽略跨 chunk 的引入顺序告警，避免生产构建被打断而误传旧产物
      miniCssExtractPluginOption: {
        ignoreOrder: true,
      },
      postcss: {
        pxtransform: {
          enable: true,
          config: {
            selectorBlackList: ['nut-'],
          },
        },
        cssModules: {
          enable: true, // 开启 CSS Modules
          config: {
            namingPattern: 'module', // 仅 *.module.scss 生效
            generateScopedName: '[name]__[local]___[hash:base64:5]',
          },
        },
      },
      webpackChain(chain) {
        chain.resolve.plugin('tsconfig-paths').use(TsconfigPathsPlugin);
      },
    },
    h5: {
      publicPath: '/',
      staticDirectory: 'static',
      output: {
        filename: 'js/[name].[hash:8].js',
        chunkFilename: 'js/[name].[chunkhash:8].js',
      },
      miniCssExtractPluginOption: {
        ignoreOrder: true,
        filename: 'css/[name].[hash].css',
        chunkFilename: 'css/[name].[chunkhash].css',
      },
      postcss: {
        autoprefixer: {
          enable: true,
          config: {},
        },
        cssModules: {
          enable: true, // 开启 CSS Modules
          config: {
            namingPattern: 'module', // 仅 *.module.scss 生效
            generateScopedName: '[name]__[local]___[hash:base64:5]',
          },
        },
        pxtransform: {
          enable: true,
          config: {
            selectorBlackList: ['body'],
            baseFontSize: 37.5,
            unitPrecision: 5,
          },
        },
      },
      webpackChain(chain) {
        chain.resolve.plugin('tsconfig-paths').use(TsconfigPathsPlugin);
      },
    },
    rn: {
      appName: 'taroDemo',
      postcss: {
        cssModules: {
          enable: true,
        },
      },
    },
  };
  if (process.env.NODE_ENV === 'development') {
    // 本地开发构建配置（不混淆压缩）
    return merge({}, baseConfig, devConfig);
  }
  // 生产构建配置（默认开启压缩混淆等）
  return merge({}, baseConfig, prodConfig);
});
