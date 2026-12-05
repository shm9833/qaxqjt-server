'use strict';

/**
 * desktop/scripts/build-installer.js —— 生成 Windows 一键安装包
 *
 * 为什么在临时目录打包：
 *   本仓库路径包含中文、括号与空格，makensis 的命令行参数与 .nsi 里的 File 路径
 *   都会因此出问题。因此先把运行产物 stage 到纯 ASCII 临时目录，再在那里编译。
 *
 * 前置：desktop/build/node/**\/node.exe（Node 22 LTS 便携版）、NSIS（makensis）
 * 产物：desktop/dist/qaxqjt-setup-<version>.exe
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { copyTree, dirSizeMB } = require('./fs-util');
const { buildManifest } = require('./make-schema-bundle');

const APP_ROOT = path.resolve(__dirname, '..');
const VERSION = process.env.QAXQJT_VERSION || '1.0.0';
const APP_NAME = '秦安县秦剧团云端预约系统';
const PUBLISHER = '秦安县秦剧团文化演出有限公司';
const SCHEMA_DIR = path.join(APP_ROOT, 'resources', 'schema');
const TEMPLATE_DB = path.join(APP_ROOT, 'resources', 'sqlite-template.db');

function fail(msg) {
  console.error('[build-installer] ' + msg);
  process.exit(1);
}

function findNodeExe() {
  const fixed = path.join(APP_ROOT, 'build', 'node', 'node-v22.23.4-win-x64', 'node.exe');
  if (fs.existsSync(fixed)) return fixed;
  const base = path.join(APP_ROOT, 'build', 'node');
  if (fs.existsSync(base)) {
    const stack = [base];
    while (stack.length) {
      const dir = stack.pop();
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) stack.push(abs);
        else if (ent.name.toLowerCase() === 'node.exe') return abs;
      }
    }
  }
  return null;
}

function findMakensis() {
  const cands = [
    process.env.QAXQJT_MAKENSIS,
    path.join(APP_ROOT, 'build', 'nsis', 'nsis-3.11', 'makensis.exe'),
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe'
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  fail('找不到 makensis.exe（可用 QAXQJT_MAKENSIS 指定）');
}

function nsiScript(payloadDir, outFile) {
  return `\ufeffUnicode true
!include "MUI2.nsh"

!define APP_NAME "${APP_NAME}"
!define APP_VERSION "${VERSION}"
!define APP_PUBLISHER "${PUBLISHER}"
!define UNINST_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QAXQJT"
!define QAXQJT_PORT 39187
!define FIREWALL_RULE_NAME "QAXQJT Desktop"

Name "\${APP_NAME}"
OutFile "${outFile}"
InstallDir "$LOCALAPPDATA\\Programs\\QAXQJT"
InstallDirRegKey HKCU "Software\\QAXQJT" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "\${APP_PUBLISHER}"

Function .onInit
  SetShellVarContext current
FunctionEnd
Function un.onInit
  SetShellVarContext current
FunctionEnd

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\\lite\\start.vbs"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 \${APP_NAME}"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\\web\\activation-readme.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "查看激活与使用说明"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "MainSection" SEC_MAIN
  ; 覆盖安装前先停掉正在运行的实例
  IfFileExists "$INSTDIR\\lite\\stop.cmd" 0 +4
    nsExec::Exec '"$INSTDIR\\lite\\stop.cmd"'
    Pop $0
    Sleep 2000

  SetOutPath "$INSTDIR"
  File /r "${payloadDir}\\*.*"

  WriteUninstaller "$INSTDIR\\uninstall.exe"

  CreateShortCut "$DESKTOP\\\${APP_NAME}.lnk" "$INSTDIR\\lite\\start.vbs" "" "$INSTDIR\\web\\favicon.ico" 0
  CreateDirectory "$SMPROGRAMS\\\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\\\${APP_NAME}\\\${APP_NAME}.lnk" "$INSTDIR\\lite\\start.vbs" "" "$INSTDIR\\web\\favicon.ico" 0
  CreateShortCut "$SMPROGRAMS\\\${APP_NAME}\\停止服务.lnk" "$INSTDIR\\lite\\stop.cmd" "" "$INSTDIR\\web\\favicon.ico" 0
  CreateShortCut "$SMPROGRAMS\\\${APP_NAME}\\卸载.lnk" "$INSTDIR\\uninstall.exe"

  WriteRegStr HKCU "Software\\QAXQJT" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayName" "\${APP_NAME}"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayVersion" "\${APP_VERSION}"
  WriteRegStr HKCU "\${UNINST_KEY}" "Publisher" "\${APP_PUBLISHER}"
  WriteRegStr HKCU "\${UNINST_KEY}" "DisplayIcon" "$INSTDIR\\web\\favicon.ico"
  WriteRegStr HKCU "\${UNINST_KEY}" "UninstallString" '"$INSTDIR\\uninstall.exe"'
  WriteRegDWORD HKCU "\${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "\${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "\${UNINST_KEY}" "EstimatedSize" 210000

  ; 覆盖安装完成后自动启动，避免升级后服务处于停止状态
  Sleep 500
  IfFileExists "$INSTDIR\\lite\\start.vbs" 0 +2
    Exec '"$SYSDIR\\wscript.exe" "$INSTDIR\\lite\\start.vbs"'
SectionEnd

Section "防火墙例外（推荐）" SEC_FW
  ; RequestExecutionLevel user + advfirewall → 用户级防火墙规则，不需管理员
  nsExec::ExecToLog '"$SYSDIR\\netsh" advfirewall firewall show rule name="\${FIREWALL_RULE_NAME}"'
  Pop $0
  ; $0 != 0 说明规则不存在，此时才添加
  StrCmp $0 0 +3
    nsExec::ExecToLog '"$SYSDIR\\netsh" advfirewall firewall add rule name="\${FIREWALL_RULE_NAME}" dir=in action=allow protocol=TCP localport=\${QAXQJT_PORT} profile=any enable=yes'
    Pop $0
SectionEnd

Section /o "开机自启（可选）" SEC_AUTOSTART
  ; 勾选中则写入启动文件夹；卸载时由 SEC_UN_AUTOSTART 清理
  CreateDirectory "$APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
  CreateShortCut "$APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\QAXQJT.lnk" "$INSTDIR\\lite\\start.vbs" "" "$INSTDIR\\web\\favicon.ico" 0
SectionEnd

Section "Uninstall"
  IfFileExists "$INSTDIR\\lite\\stop.cmd" 0 +4
    nsExec::Exec '"$INSTDIR\\lite\\stop.cmd"'
    Pop $0
    Sleep 2500

  ; 清理自启项
  Delete "$APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\QAXQJT.lnk"

  ; 清理防火墙规则
  nsExec::Exec '"$SYSDIR\\netsh" advfirewall firewall delete rule name="\${FIREWALL_RULE_NAME}"'
  Pop $0

  Delete "$DESKTOP\\\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\\\${APP_NAME}"

  DeleteRegKey HKCU "\${UNINST_KEY}"
  DeleteRegKey HKCU "Software\\QAXQJT"

  ; 仅删除程序目录；用户数据（%LOCALAPPDATA%\\QAXQJT）默认保留
  RMDir /r "$INSTDIR"
  Sleep 800
  RMDir /r "$INSTDIR"
SectionEnd
`;
}

function readme() {
  return [
    `${APP_NAME} 桌面版 v${VERSION}`,
    '',
    '一、启动',
    '  双击桌面快捷方式「' + APP_NAME + '」，系统会在本机启动服务并自动打开浏览器。',
    '  服务地址：http://127.0.0.1:39187',
    '',
    '二、激活',
    '  1. 首次启动会显示「软件激活」页面，页面上方即为本机机器码。',
    '  2. 点击「复制机器码」，将机器码发送给供应商并购买注册码。',
    '  3. 收到注册码后粘贴到输入框，点击「激活」，激活成功后自动进入系统。',
    '  4. 机器码与本机硬件绑定，更换主板/重装系统后需重新获取机器码并申请注册码。',
    '',
    '三、默认管理员',
    '  用户名：admin',
    '  密  码：admin123456（首次登录后请立即修改）',
    '',
    '四、数据与日志',
    '  数据目录：%LOCALAPPDATA%\\QAXQJT',
    '  日志文件：%LOCALAPPDATA%\\QAXQJT\\logs\\app.log',
    '  卸载程序不会删除数据目录，如需彻底清除请手动删除该目录。',
    '',
    '五、常见问题',
    '  · 浏览器没有自动打开：手动访问 http://127.0.0.1:39187',
    '  · 提示端口被占用：关闭占用 39187 端口的程序后重新启动',
    '  · 停止服务：开始菜单 → 该程序 → 停止服务'
  ].join('\r\n');
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * 结构清单/模板库/数据迁移索引的一致性断言（打包前必须通过）
 * @returns {object} manifest
 */
function assertSchemaBundle() {
  const manifestFile = path.join(SCHEMA_DIR, 'manifest.json');
  if (!fs.existsSync(manifestFile)) {
    fail('缺少结构清单 resources/schema/manifest.json，请先执行 node desktop/scripts/make-schema-bundle.js');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (!manifest || !manifest.tables || !manifest.source) fail('结构清单格式不正确');

  const versionFile = path.join(SCHEMA_DIR, 'schema-version.json');
  if (!fs.existsSync(versionFile)) fail('缺少 resources/schema/schema-version.json');
  const versionJson = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
  if (Number(versionJson.schemaVersion) !== Number(manifest.schemaVersion)) {
    fail(`schemaVersion 不一致：schema-version.json=${versionJson.schemaVersion} manifest=${manifest.schemaVersion}`);
  }

  if (!fs.existsSync(TEMPLATE_DB)) fail('缺少模板数据库 resources/sqlite-template.db');
  if (manifest.source.templateSha256 !== sha256File(TEMPLATE_DB)) {
    fail('结构清单与模板库不一致（templateSha256 不匹配），请重新生成 manifest');
  }

  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (_) {
    fail('当前 Node 不支持 node:sqlite，请使用 Node 22+ 构建');
  }
  const db = new DatabaseSync(TEMPLATE_DB, { readOnly: true });
  let actualCount;
  try {
    actualCount = Number(
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n
    );
  } finally {
    db.close();
  }
  const manifestCount = Object.keys(manifest.tables).length;
  if (actualCount !== Number(manifest.source.tableCount) || actualCount !== manifestCount) {
    fail(`表数量不一致：模板库=${actualCount} manifest.source=${manifest.source.tableCount} manifest.tables=${manifestCount}`);
  }

  const indexFile = path.join(SCHEMA_DIR, 'data-migrations', 'index.json');
  if (!fs.existsSync(indexFile)) fail('缺少 resources/schema/data-migrations/index.json');
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  for (const entry of index.entries || []) {
    const file = path.join(SCHEMA_DIR, 'data-migrations', entry.file);
    if (!fs.existsSync(file)) fail(`数据迁移文件缺失：${entry.file}`);
    if (entry.sha256 && entry.sha256 !== sha256File(file)) fail(`数据迁移文件哈希不匹配：${entry.file}`);
  }
  return manifest;
}

/** 打包前置检查：产物目录与关键文件齐全（不复制、不编译） */
function preflightPayload() {
  if (!findNodeExe()) fail('找不到 node.exe（desktop/build/node 下应有 Node 22 LTS 便携版）');
  for (const name of ['lite', 'server', 'web', 'host', 'license', 'resources', 'driver']) {
    if (!fs.existsSync(path.join(APP_ROOT, name))) fail(`缺少产物目录 desktop/${name}`);
  }
  const required = [
    'server/src/server.js',
    'server/node_modules/.prisma/client/query_engine-windows.dll.node',
    'resources/sqlite-template.db',
    'resources/schema/manifest.json',
    'resources/schema/data-migrations/index.json',
    'web/index.html',
    'lite/launcher.js',
    'lite/migrator.js'
  ];
  for (const rel of required) {
    if (!fs.existsSync(path.join(APP_ROOT, rel))) fail(`缺少打包必需文件：desktop/${rel}`);
  }
}

function stage(schemaManifest) {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qaxqjt-build-'));
  const payload = path.join(stageDir, 'payload');
  fs.mkdirSync(payload, { recursive: true });

  const nodeExe = findNodeExe();
  if (!nodeExe) fail('找不到 node.exe（desktop/build/node 下应有 Node 22 LTS 便携版）');
  fs.copyFileSync(nodeExe, path.join(payload, 'node.exe'));

  for (const name of ['lite', 'server', 'web', 'host', 'license', 'resources', 'driver']) {
    const src = path.join(APP_ROOT, name);
    if (!fs.existsSync(src)) fail(`缺少产物目录 desktop/${name}`);
    copyTree(src, path.join(payload, name));
  }

  // 安全断言：绝不能把私钥与构建脚本打进安装包
  for (const rel of ['license-tool', 'keys', 'scripts', 'build', '.build']) {
    if (fs.existsSync(path.join(payload, rel))) fail(`安装包中混入了 ${rel}`);
  }
  // driver/ 内绝不能混入私钥
  for (const rel of ['driver/keys', 'driver/manifest-private.json']) {
    if (fs.existsSync(path.join(payload, rel))) fail(`安装包中混入了 ${rel}`);
  }
  if (!fs.existsSync(path.join(payload, 'server', 'src', 'server.js'))) fail('缺少 server/src/server.js');
  if (!fs.existsSync(path.join(payload, 'server', 'node_modules', '.prisma', 'client', 'query_engine-windows.dll.node'))) {
    fail('缺少 Prisma 查询引擎');
  }
  if (!fs.existsSync(path.join(payload, 'resources', 'sqlite-template.db'))) fail('缺少模板数据库');
  if (!fs.existsSync(path.join(payload, 'web', 'index.html'))) fail('缺少前端首页');

  // 结构清单必须随包携带，供运行期迁移器使用
  const payloadManifestFile = path.join(payload, 'resources', 'schema', 'manifest.json');
  if (!fs.existsSync(payloadManifestFile)) fail('安装包缺少 resources/schema/manifest.json');
  const payloadManifest = JSON.parse(fs.readFileSync(payloadManifestFile, 'utf8'));
  if (Number(payloadManifest.schemaVersion) !== Number(schemaManifest.schemaVersion)) {
    fail(`安装包内 schemaVersion 不一致：payload=${payloadManifest.schemaVersion} 构建=${schemaManifest.schemaVersion}`);
  }
  if (!fs.existsSync(path.join(payload, 'resources', 'schema', 'data-migrations', 'index.json'))) {
    fail('安装包缺少 resources/schema/data-migrations/index.json');
  }

  fs.writeFileSync(path.join(payload, 'web', 'activation-readme.txt'), readme(), 'utf8');

  // 包内静态下载页版本号必须与构建版本一致，避免页面滞后显示旧版本
  const downloadPageFile = path.join(payload, 'web', 'download.html');
  if (fs.existsSync(downloadPageFile)) {
    let html = fs.readFileSync(downloadPageFile, 'utf8');
    html = html.replace(/(<span>当前版本<\/span><strong>)v\d+\.\d+\.\d+(<\/strong>)/, `$1v${VERSION}$2`);
    html = html.replace(/qaxqjt-setup-\d+\.\d+\.\d+\.exe/g, `qaxqjt-setup-${VERSION}.exe`);
    fs.writeFileSync(downloadPageFile, html, 'utf8');
    if (!new RegExp(`<span>当前版本</span><strong>v${VERSION}</strong>`).test(html)) {
      fail(`包内下载页版本标记失败：期望 v${VERSION}`);
    }
  }

  // 安装版本标识：供桌面端联网更新检查读取本地版本；schemaVersion 供支持排查
  fs.writeFileSync(
    path.join(payload, 'version.json'),
    JSON.stringify({ version: VERSION, schemaVersion: payloadManifest.schemaVersion, builtAt: new Date().toISOString() }, null, 2),
    'utf8'
  );

  // 本地服务端版本配置必须与安装包一致，避免“装的是新版、后台仍显示旧版”
  const localVersionsFile = path.join(payload, 'server', 'config', 'app-versions.json');
  if (!fs.existsSync(localVersionsFile)) fail('安装包缺少 server/config/app-versions.json');
  const localVersions = JSON.parse(fs.readFileSync(localVersionsFile, 'utf8'));
  const releasedAt = new Date().toISOString();
  for (const platform of ['desktop', 'admin']) {
    const entry = localVersions && localVersions[platform];
    if (!entry) fail(`server/config/app-versions.json 缺少 ${platform} 配置`);
    entry.latestVersion = VERSION;
    entry.releasedAt = releasedAt;
    if (platform === 'desktop') {
      entry.downloadUrl = `https://api.qaxqjt.cn/downloads/qaxqjt-setup-${VERSION}.exe`;
      entry.size = 0;
      entry.sha256 = '';
    }
  }
  fs.writeFileSync(localVersionsFile, JSON.stringify(localVersions, null, 2) + '\n', 'utf8');
  const stamped = JSON.parse(fs.readFileSync(localVersionsFile, 'utf8'));
  for (const platform of ['desktop', 'admin']) {
    if (!stamped[platform] || stamped[platform].latestVersion !== VERSION) {
      fail(`安装包内版本配置标记失败：${platform}.latestVersion=${stamped[platform] && stamped[platform].latestVersion}，期望 ${VERSION}`);
    }
  }

  return { stageDir, payload };
}

function main() {
  const checkOnly = process.argv.includes('--check');

  // 打包前强制重新生成结构清单：schema.prisma / 模板库变化但未 bump schemaVersion 会在此失败
  console.log('[build-installer] 生成并校验数据库结构清单 ...');
  const built = buildManifest({ quiet: false });
  const schemaManifest = assertSchemaBundle();
  preflightPayload();

  if (checkOnly) {
    console.log(
      `[build-installer] 前置检查通过：schemaVersion=${schemaManifest.schemaVersion}，表=${built.tableCount}，` +
        `数据迁移=${built.dataMigrations}（未生成安装包）`
    );
    return;
  }

  const makensis = findMakensis();
  const { stageDir, payload } = stage(schemaManifest);
  const outFile = path.join(stageDir, 'qaxqjt-setup.exe');
  const nsiPath = path.join(stageDir, 'installer.nsi');
  fs.writeFileSync(nsiPath, nsiScript(payload, outFile), 'utf8');

  const sizeMB = dirSizeMB(payload);
  console.log(`[build-installer] payload = ${sizeMB} MB，开始编译 ...`);

  const log = execFileSync(makensis, ['/V2', nsiPath], {
    cwd: stageDir,
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 32 * 1024 * 1024
  });
  if (!fs.existsSync(outFile)) {
    console.error(log);
    fail('makensis 未生成安装包');
  }

  const dist = path.join(APP_ROOT, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const target = path.join(dist, `qaxqjt-setup-${VERSION}.exe`);
  fs.copyFileSync(outFile, target);

  console.log(`[build-installer] 完成: ${target}`);
  console.log(`[build-installer] 大小: ${(fs.statSync(target).size / 1024 / 1024).toFixed(1)} MB`);
  console.log(`[build-installer] 临时目录: ${stageDir}`);
}

try {
  main();
} catch (err) {
  console.error(`[build-installer] 失败：${err.message}`);
  process.exit(1);
}
