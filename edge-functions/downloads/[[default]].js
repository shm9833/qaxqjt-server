/**
 * EdgeOne Pages Edge Function —— /downloads/* 302 重定向到后端下载服务
 * 路由匹配：/downloads/*  →  此函数  →  https://api.qaxqjt.cn/downloads/*
 *
 * 背景：
 *   安装包（.exe / .zip）合计约 84MB，超过 EdgeOne Pages 单次部署体积上限，
 *   静态站点不再随包携带 downloads/ 目录，改由后端 Koa 服务统一托管
 *   （server/src/middleware/serve-downloads.js → server/downloads/）。
 *   前端域名保持 /downloads/* 路径不变（桌面端更新清单 zipUrl 依赖该地址），
 *   通过 302 跳转到后端下载域名；后端文件与原静态包字节一致
 *   （qaxqjt-desktop-runtime-1.1.11.zip sha256 = 9a732ce3…4d3b8ba）。
 */
const DEFAULT_DOWNLOADS_ORIGIN = 'https://api.qaxqjt.cn';

export const onRequest = async (context) => {
  const { request, env } = context;

  const origin = ((env && env.DOWNLOADS_ORIGIN) || DEFAULT_DOWNLOADS_ORIGIN).replace(/\/+$/, '');

  const url = new URL(request.url);
  // 剥掉 /downloads 前缀，保留其后的相对文件名（保持 URL 编码原样）
  const rest = (url.pathname || '').replace(/^\/downloads\/?/, '');
  const target = origin + '/downloads/' + rest + (url.search || '');

  return new Response(null, {
    status: 302,
    headers: {
      location: target,
      'cache-control': 'public, max-age=3600',
      'access-control-allow-origin': '*',
      'x-edge-redirect': 'qaxqjt-downloads'
    }
  });
};
