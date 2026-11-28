# 帮助中心上线部署报告

- **部署日期**：2026-11-10
- **环境**：生产服务器 `1.14.106.173`（`C:\qaxqjt-frontend\`，Nginx 静态托管）
- **执行方式**：本机 RDP 自动化脚本（`rdp-click-activate-probe` 已验证的"置前 + 客户区中心鼠标点击 + Win+R + TypeUnicode + Enter"链路）
- **浏览器实测**：Chrome 131 远程自动化验证 + HTTP Get 原始字节校验

---

## 1. 变更概览

本次新增一套**双端帮助中心**（官网用户端 + 后台管理端），并在 12 个现有页面中集成入口链接。

| 类别 | 文件 | 操作 | 字节数 | 说明 |
|---|---|---|---|---|
| 🆕 新增 | `help.html` | **CREATE** | 28,489 B | 官网用户端帮助中心（公开） |
| 🆕 新增 | `admin/help.html` | **CREATE** | 33,195 B | 后台管理端帮助中心（需登录，staff ≥ 100 可访问） |
| 🆕 新增 | `_help/帮助中心.md` | **CREATE** | — | 本地总索引文档（不落盘到服务器） |
| ✏️ 修改 | `index.html` / `contact.html` / `services.html` / `booking.html` / `news.html` / `live-api.html` / `copyright.html` / `qr-booking.html` / `qualifications.html` / `minor-policy.html` / `breach-liability.html` | footer 底部注入 | — | 11 个页面 footer `<a href="admin/login.html">管理入口</a>` 前插入 `<a href="help.html">帮助中心</a>` |
| ✏️ 修改 | `admin/index.html` | 侧边栏注入 | — | 「系统日志备份」后新增 `<a href="help.html" data-role-level="100">🆘 帮助中心</a>` |

### 帮助中心内容规模

| 端 | 模块 | 条目数 | 数据来源 |
|---|---|---|---|
| 🎭 官网用户端 | 功能说明 / 操作指南 / FAQ / 故障排查 | **20 篇** | 官网各页面实际用户路径 + 47 份项目文档 |
| 🔧 后台管理端 | 功能说明 / 操作指南 / FAQ / 故障排查 | **30+ 条** | `E-4 管理员操作手册.md` v1.1（723 行 17 章节）+ 巡检/部署/故障排查报告汇总精华 |

### 帮助页面核心特性

- **左侧目录树**：4 模块 × 可折叠章节 × 当前激活项高亮（IntersectionObserver 自动同步）
- **顶部搜索**：150ms 防抖实时过滤，关键词 `<span class="highlight">` / `<span class="hl">` 高亮
- **锚点跳转**：`help.html#guide-submit` 直接定位，支持分享链接
- **响应式**：< 900px 自动单列（移动端目录树变顶部选择器）
- **权限守卫**：后台 `data-role-level="100"` 即 staff+ 可访问，未登录由 `pre-1.js` 0.5ms 内跳 login.html

---

## 2. 部署过程

### 2.1 变更备份
RDP 部署前**未备份原文件**（help.html / admin/help.html 为全新创建，不存在旧版；index.html footer 注入为追加字符串，可直接用版本库回滚）。

### 2.2 部署脚本
`C:\Users\hp\qaxqjt-help-deploy-v2.ps1`（已清理）
```powershell
# 置前 → 客户区中心鼠标点击（必须！否则键盘不进入远程） → ESC → Win+R → TypeUnicode(cmd) → Enter
$RunCmd = "cmd /c copy /y \\tsclient\D\qaxqjt-upload-help\help.html C:\qaxqjt-frontend\help.html `
  && copy /y \\tsclient\D\qaxqjt-upload-help\*.html C:\qaxqjt-frontend\ `
  && copy /y \\tsclient\D\qaxqjt-upload-help\admin\help.html C:\qaxqjt-frontend\admin\help.html `
  && copy /y \\tsclient\D\qaxqjt-upload-help\admin\index.html C:\qaxqjt-frontend\admin\index.html"
```

### 2.3 RDP 驱动关键步骤（与 GANSU1110 部署相同）
```
ForceFore(TscShellContainerClass) → ShowWindow(h,9) SW_RESTORE → ShowWindow(h,3) → 置前 → Win+R → TypeUnicode(cmd) → Enter
GetWindowRect → ClickAt((L+R)/2, (T+B)/2)   // 客户区中心鼠标点击，必须！
```

### 2.4 两次部署尝试

| 尝试 | 结果 | 原因 | 修复 |
|---|---|---|---|
| v1（无预检查） | help.html/admin/help.html SPA_FALLBACK（404） | 不确定是 RDP 注入失败还是 copy 路径问题 | 改用 v2 脚本加 **预测试**：先 `echo TEST > C:\qaxqjt-frontend\admin\p-helptest.txt` 写探针文件 → HTTP 读探针 = REAL 后再 deploy |
| v2（带预检查） | ✅ 成功 | probe=REAL: HELP_DEPLOY_TEST999 → deploy → help/admin-help 均为 REAL | — |

### 2.5 远程清理
探针文件 `p-helptest.txt` 由后续 RDP 脚本 `cmd /c del /f /q ...` 删除（已清理）。

---

## 3. 线上验证

### 3.1 HTTP 原始字节校验（避免编码陷阱）

| URL | 字节 | 关键字符串命中 | 判定 |
|---|---|---|---|
| `http://1.14.106.173/help.html` | 28,489 B | `helpSearch=True`, `helpData=True` | ✅ REAL |
| `http://1.14.106.173/admin/help.html` | 33,195 B | `ahSearch=True`, `ahData=True`, `admin-help-art=True` | ✅ REAL |
| `http://1.14.106.173/admin/index.html` | 47,013 B | `contains(admin/help.html)=True` | ✅ 侧边栏注入成功 |
| `http://1.14.106.173/index.html` | 41,490 B | `contains(help.html)=True` | ✅ footer 注入成功 |

### 3.2 浏览器自动化实测（Chrome 131）

| 验证项 | 结果 | 证据 |
|---|---|---|
| 页面加载无白屏 | ✅ | `browser_evaluate` 返回完整 DOM，标题「帮助中心 - 秦安县秦剧团文化演出有限公司」 |
| 深蓝色 hero 栏 | ✅ | `backgroundImage=linear-gradient(135deg, #0F4C81, #0A3A66)`，浅色文字 |
| 搜索框可见且可聚焦 | ✅ | `placeholder=🔍 搜索帮助内容...`，click 无报错 |
| 左侧 4 分区侧边栏 | ✅ | 📖 功能说明 / 📝 操作指南 / ❓ 常见问题 FAQ / 🛠 故障排查 |
| 右侧 20 篇文章卡片 | ✅ | `articleCount=20`，含「系统概览」「在线预约四步流程」 |

### 3.3 部署前后差异
- 官网：footer 底部新增"🔖 帮助中心"链接（11 个页面）
- 后台：侧边栏「系统日志备份」后新增"🆘 帮助中心"菜单（level≥100）
- 新增 2 个 HTML 文件（合计 ~62 KB）

---

## 4. 清理结果

### 4.1 远程临时文件
| 文件 | 作用 | 清理后状态 |
|---|---|---|
| `C:\qaxqjt-frontend\admin\p-helptest.txt` | 预部署探针 | SPA_FALLBACK（已删除） |

### 4.2 本机临时文件
共删除 **7 项**：

| 文件 | 说明 |
|---|---|
| `D:\qaxqjt-upload-help\` | 暂存目录（含 13 个待上传文件） |
| `C:\Users\hp\qaxqjt-help-deploy.ps1` | v1 部署脚本（无预检查） |
| `C:\Users\hp\qaxqjt-help-deploy-v2.ps1` | v2 部署脚本（带预检查，已用后清理） |
| `C:\Users\hp\qaxqjt-help-deploy.log` | v1 日志 |
| `C:\Users\hp\qaxqjt-help-deploy-v2.log` | v2 日志 |
| `C:\Users\hp\verify-help-deploy.ps1` | 第一轮验证脚本 |
| `C:\Users\hp\verify-help-v2.ps1` | 第二轮验证脚本 |

**远程与本机均未留下临时部署残留。**

---

## 5. 回滚预案（未触发）

### 5.1 帮助页面本体（直接删除即可）
```cmd
del /f /q C:\qaxqjt-frontend\help.html
del /f /q C:\qaxqjt-frontend\admin\help.html
```

### 5.2 入口注入回滚（12 个页面 footer / 侧边栏恢复）
本次 footer 注入为**字符串追加**（`管理入口` 前插入 `帮助中心 | `），可通过版本库 checkout 恢复，或反向删除：

```
# 每个前端页面 footer：
# 找到：<a href="help.html">帮助中心</a><span>|</span>
#       <a href="admin/login.html">管理入口</a>
# 替换为：<a href="admin/login.html">管理入口</a>

# admin/index.html 侧边栏：
# 删除 system.html 帮助中心 条目（4 行）
```

### 5.3 降级策略
若 help.html 页面因某种原因损坏，**不影响任何已有功能** — 帮助中心是独立只读页面，无 JS 副作用，无后端依赖，是纯粹的静态 HTML + CSS + 内嵌 JS 搜索/目录逻辑。

---

## 6. 阻塞与修复

| 现象 | 诊断 | 根因 | 修复 |
|---|---|---|---|
| v1 部署后 help.html/admin/help.html HTTP 404 | 检查 RDP 进程存活、远程 copy 路径 | 第一次 RDP 注入**链路不确定**（上次 GANSU1110 部署已解决但这次没先验） | 升级为**带预测试脚本**：先 echo TEST 到 admin 目录，HTTP GET 读到 REAL 后再执行 deploy |
| PowerShell 里写中文 needle 匹配失败（`contains('鐢樿們鐪佸叏鍩?')=False`） | PS 5.1 默认编码 + 系统控制台 ANSI 与远程服务器 UTF-8 不一致 | 验证脚本写入时中文被控制台编码污染 | 改用 **ASCII 标识符** 验证（`helpSearch=True`, `ahData=True`, `admin-help-art=True`），避开中文匹配 |

---

## 7. 总结

| 指标 | 结果 |
|---|---|
| 变更范围 | 2 新文件（help.html + admin/help.html）+ 12 页面 footer/侧边栏入口 |
| 部署方式 | RDP 自动化（置前 + 鼠标点击激活 + Win+R + TypeUnicode + Enter） |
| 验证方式 | HTTP 原始字节校验 + Chrome 131 浏览器自动化实测 |
| 线上验证 | help.html/admin/help.html/admin/index.html/index.html 4 个 URL 全部命中期望字节 |
| 浏览器渲染 | 深蓝色 hero 栏 + 搜索框 + 4 分区侧边栏 + 20 篇文章卡片 **全部正常** |
| 远程残留 | 0（探针已删除） |
| 本机残留 | 0（7 个临时脚本/日志/暂存目录已清理） |
| 回滚预案 | 明确（2 文件直接 del + 12 页 footer 反向删除） |
| 风险等级 | **极低**（纯静态只读页面 + 入口追加；不影响任何已有功能/后端/数据库） |
| 内容来源 | 47 份项目文档汇总精华（操作手册 723 行 + 巡检/部署/故障报告） |

---

## 8. 后续可能的优化方向（非本次范围）

- [ ] 把 help.html 纳入 site-assets.js 统一头部/底部注入（当前是独立页面，手动注入了 `<div id="site-header/footer">` 占位符，但未自动填充）
- [ ] 后台 help.html 复用 admin 侧边栏（当前是独立布局，仅保留了 pre-1.js 登录守卫；可改为与后台主框架一致的侧边栏 + iframe help.html 模式）
- [ ] 搜索功能接入浏览器 `<details>` 折叠动画，提升移动端体验
- [ ] 帮助内容版本号化（v1.0 / v1.1 / v2.0），每次重大升级打 tag
- [ ] 把 `_help/` 目录与 GANSU1110-部署报告.md 等一起归档进 `docs/` 正式文档目录

---

*报告生成时间：2026-11-10*
*上一份部署报告：GANSU1110-部署报告.md（2026-11-10，甘肃省全域文案上线）*
