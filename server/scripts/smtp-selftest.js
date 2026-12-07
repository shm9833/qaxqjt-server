'use strict';
/**
 * scripts/smtp-selftest.js —— SMTP 连通性 / 授权码自检
 *
 * 背景：2026-12-08 找回密码 503 的根因是 163 客户端授权码失效（535），
 * 但接口只返回笼统的 MAIL_SEND_FAILED，且 PowerShell 读 .env 曾出现键名误判，
 * 排查只能翻 PM2 日志。本脚本提供一条确定的验证路径。
 *
 * 保证：只读 —— 不发信、不写库、不改 .env、不消耗找回密码限流配额。
 * 用法：npm run smtp:selftest
 * 退出码：0=PASS；1=FAIL（附分类原因与修复建议）；2=脚本异常
 */
const runtimeConfig = require('../src/services/runtime-config');
const { verifySmtp, mailerInfo } = require('../src/services/smtp-sender');

const HINTS = {
  MAIL_NOT_CONFIGURED: 'SMTP 账号或授权码为空，请先在后台「邮件通知」或 .env 配置。',
  SMTP_AUTH_FAILED:
    '163 返回 535：客户端授权码失效。请在后台「系统设置 → 邮件通知 → SMTP 授权码」填入新的客户端授权码并保存（保存即生效，无需重启）；或更新 .env 的 SOFTWARE_SMTP_PASSWORD 后重启 qaxqjt-api。',
  SMTP_TIMEOUT: '连接或认证超时，检查服务器出站 465/587 端口与防火墙。',
  SMTP_CONNECT_FAILED: '无法连到 SMTP 服务器，检查 host / port / DNS / 网络。',
  SMTP_TLS_FAILED: 'TLS 握手失败，检查 secure 与端口是否匹配（465=隐式 TLS，587=STARTTLS）。',
  SMTP_REJECTED: '服务器拒绝了 EHLO / AUTH 命令，检查账号格式与发信权限。'
};

/** TLS / Prisma 的 keep-alive 句柄会让进程挂起，需显式退出 */
function finish(code) {
  process.exit(code);
}

async function main() {
  let loaded = 'env';
  try {
    await runtimeConfig.reload();
    loaded = 'db+env';
  } catch (err) {
    console.warn('[SMTP 自检] settings 表读取失败，回落到 .env：' + err.message);
  }

  const info = mailerInfo();
  console.log('[SMTP 自检] 当前生效配置（不含授权码）');
  console.log(
    JSON.stringify(
      {
        host: info.host,
        port: info.port,
        secure: info.secure,
        user: info.user,
        from: info.from,
        passwordSource: runtimeConfig.sourceOf('SOFTWARE_SMTP_PASSWORD'),
        loaded
      },
      null,
      2
    )
  );

  if (!info.ready) {
    console.error('[SMTP 自检] FAIL code=MAIL_NOT_CONFIGURED');
    console.error('[SMTP 自检] ' + HINTS.MAIL_NOT_CONFIGURED);
    finish(1);
  }

  try {
    const result = await verifySmtp();
    console.log('[SMTP 自检] PASS 已连通并通过认证：' + JSON.stringify(result));
    finish(0);
  } catch (err) {
    const code = err.code || 'SMTP_UNKNOWN';
    console.error('[SMTP 自检] FAIL code=' + code + ' phase=' + (err.smtpPhase || 'unknown'));
    console.error('[SMTP 自检] detail=' + err.message);
    console.error('[SMTP 自检] ' + (HINTS[code] || '请查看上方原始错误信息。'));
    finish(1);
  }
}

main().catch(err => {
  console.error('[SMTP 自检] 脚本异常：' + err.message);
  finish(2);
});
