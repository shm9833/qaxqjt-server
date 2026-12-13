'use strict';

/**
 * admin/js/admin-pages/approval-config.js —— 审批流程可视化配置（无框架）
 *
 * 依赖 approval.html 暴露的 window.ApprovalPage：
 *   { api, toast, esc, openModal, closeModal, fmtTime, reload }
 *
 * 能力：
 *   1) 节点表格编辑：新增/删除/排序/连线、审批人规则、条件、超时、撤回、转交
 *   2) 实时链路预览 + 本地基础校验 + 服务端统一校验
 *   3) 版本历史查看 / 一键启用
 *   4) 配置导出 / 导入（dry-run → 冲突策略 → 正式导入）
 *   5) 消息模板版本历史 / 启停 / 预览
 */
(function () {
    'use strict';

    var ROLES = [
        'super_admin', 'admin', 'ops', 'director',
        'finance_admin', 'finance_maker', 'finance_checker', 'finance_cashier', 'finance_view', 'staff'
    ];
    var TIMEOUT_ACTIONS = [
        { v: 'remind', t: '提醒 remind' },
        { v: 'approve', t: '自动通过 approve' },
        { v: 'reject', t: '自动驳回 reject' },
        { v: 'escalate', t: '升级 escalate' }
    ];
    var SAMPLE_VARS = {
        flowName: '退款审批',
        flowCode: 'refund_approval',
        bizType: 'refund',
        bizId: 'RF20261202001',
        instanceId: 'apprInst_demo',
        nodeId: 'n1',
        nodeName: '部门负责人审批',
        initiator: 'u_001',
        initiatorName: '张三',
        approver: '李四',
        approverName: '李四',
        decision: 'approved',
        reason: '金额超出权限',
        comment: '同意',
        transferFrom: '李四',
        transferTo: '王五',
        remainingHours: 24,
        createdAt: '2026-12-02 10:00'
    };

    function P() {
        var p = window.ApprovalPage;
        if (!p) throw new Error('审批页面未就绪（ApprovalPage 未注入）');
        return p;
    }

    function esc(v) {
        return P().esc(v);
    }

    function toast(msg, type) {
        P().toast(msg, type);
    }

    function deepClone(obj) {
        return JSON.parse(JSON.stringify(obj || {}));
    }

    function defaultDefinition(flowCode, name) {
        return {
            schemaVersion: 2,
            flowCode: flowCode || 'new_flow',
            name: name || '新建审批流程',
            nodes: [
                { id: 'start', type: 'start', next: 'n1' },
                {
                    id: 'n1',
                    type: 'approval',
                    name: '部门负责人审批',
                    approvers: { mode: 'any', rules: [{ type: 'role', value: 'director' }] },
                    timeout: { hours: 24, action: 'remind' },
                    withdraw: { enabled: true, before: 'first_approved' },
                    transfer: { enabled: false, roles: [] },
                    next: 'end'
                },
                { id: 'end', type: 'end' }
            ]
        };
    }

    function pickDefinition(detail) {
        if (!detail) return null;
        if (detail.definition && typeof detail.definition === 'object') return detail.definition;
        var list = Array.isArray(detail.versions) ? detail.versions : [];
        if (list.length) {
            var latest = list.slice().sort(function (a, b) { return Number(b.version) - Number(a.version); })[0];
            if (latest && latest.definition) return latest.definition;
        }
        if (detail.activeDefinition && typeof detail.activeDefinition === 'object') return detail.activeDefinition;
        return null;
    }

    function parseApprovers(text) {
        var list = String(text || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var rules = list.map(function (token) {
            var idx = token.indexOf(':');
            if (idx > 0) {
                var type = token.slice(0, idx).trim();
                var value = token.slice(idx + 1).trim();
                return { type: type, value: value };
            }
            return { type: token, value: '' };
        });
        return { mode: 'any', rules: rules };
    }

    function approverText(approvers) {
        if (!approvers || !Array.isArray(approvers.rules)) return 'role:director';
        return approvers.rules.map(function (r) {
            if (r.type === 'user' || r.type === 'role') return r.type + ':' + (r.value || '');
            return r.type;
        }).join(',');
    }

    function conditionText(cond) {
        return cond ? JSON.stringify(cond, null, 2) : '';
    }

    function timeoutText(node) {
        if (!node.timeout) return '';
        var to = node.timeout.escalateTo;
        var escText = '';
        if (to) escText = to.type === 'user' || to.type === 'role' ? to.type + ':' + to.value : to.type;
        return escText;
    }

    /* ============================== 编辑器 ============================== */

    function openEditor(code, detail) {
        var def = pickDefinition(detail);
        if (!def || !Array.isArray(def.nodes) || !def.nodes.length) {
            def = defaultDefinition(code, detail && detail.name);
        }
        if (def.flowType === 'legacy' || !Array.isArray(def.nodes)) {
            def = defaultDefinition(code, detail && detail.name);
            toast('原流程为规则式（v1），已转换为节点式草稿，请确认节点后再保存', 'warn');
        }
        def = deepClone(def);
        def.schemaVersion = 2;
        def.flowCode = code;

        P().openModal({
            title: '可视化配置：' + code,
            body: '<div id="acvRoot"></div>',
            okText: '保存草稿',
            onOk: function () { return saveEditor(code, detail); }
        });
        renderEditor(def, detail);
    }

    function renderEditor(def, detail) {
        var root = document.getElementById('acvRoot');
        if (!root) return;
        root.__def = def;
        root.__detail = detail;
        var nodes = def.nodes || [];
        var html = '';
        html += '<div class="apv-hint">节点式流程（schemaVersion=2）。审批人写法：<code>role:director</code> / <code>user:u_001</code> / <code>initiator</code> / <code>manager</code>，多个用英文逗号分隔。</div>';
        html += '<div style="display:flex;gap:8px;margin:10px 0;">' +
            '<button type="button" class="apv-btn" data-acv="add">➕ 新增审批节点</button>' +
            '<button type="button" class="apv-btn" data-acv="validate">✅ 服务端校验</button>' +
            '</div>';
        html += '<div class="apv-list-title">流程链路预览</div>';
        html += '<div id="acvPreview" class="apv-chain-box"></div>';
        html += '<div id="acvErrors" class="apv-json-err" style="margin:6px 0 10px;"></div>';
        html += '<div class="apv-list-title">节点配置（start / end 固定，审批节点可编辑）</div>';

        nodes.forEach(function (node, idx) {
            html += renderNodeCard(node, idx, nodes);
        });
        root.innerHTML = html;
        bindEditor(root);
        refreshPreview();
    }

    function renderNodeCard(node, idx, nodes) {
        var isApproval = node.type === 'approval';
        var html = '<div class="apv-card" data-idx="' + idx + '" data-type="' + esc(node.type) + '" style="margin-bottom:10px;padding:12px;">';
        html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
            '<div><span class="tag tag-plain">' + esc(node.type) + '</span> <b class="apv-mono">' + esc(node.id) + '</b>' +
            (isApproval ? '' : ' <span class="apv-fcode">（固定节点）</span>') + '</div>' +
            '<div class="apv-actions">' +
            (isApproval ? '<button type="button" class="apv-btn apv-btn-sm" data-acv="up" data-idx="' + idx + '">↑</button>' +
                '<button type="button" class="apv-btn apv-btn-sm" data-acv="down" data-idx="' + idx + '">↓</button>' +
                '<button type="button" class="apv-btn apv-btn-sm" data-acv="del" data-idx="' + idx + '">删除</button>' : '') +
            '</div></div>';

        var nextOptions = nodes.filter(function (n) { return n.id !== node.id; }).map(function (n) {
            var sel = nextTargetOf(node.next) === n.id ? ' selected' : '';
            return '<option value="' + esc(n.id) + '"' + sel + '>' + esc(n.id) + (n.name ? ' · ' + esc(n.name) : '') + '</option>';
        }).join('');

        if (isApproval) {
            var hours = node.timeout && node.timeout.hours ? node.timeout.hours : '';
            var action = node.timeout && node.timeout.action ? node.timeout.action : 'remind';
            html += '<div class="apv-form-grid" style="margin-top:8px;">' +
                field('节点名称', '<input class="apv-input" data-f="name" value="' + esc(node.name || '') + '">') +
                field('连线 next', '<select class="apv-select" data-f="next">' + nextOptions + '</select>') +
                field('审批人规则', '<input class="apv-input" data-f="approvers" value="' + esc(approverText(node.approvers)) + '">') +
                field('审批模式', '<select class="apv-select" data-f="mode">' +
                    '<option value="any"' + ((node.approvers && node.approvers.mode) === 'any' ? ' selected' : '') + '>any 或签（任一人通过）</option>' +
                    '<option value="all"' + ((node.approvers && node.approvers.mode) === 'all' ? ' selected' : '') + '>all 会签（全部通过）</option>' +
                    '</select>') +
                '</div>';
            html += '<div class="apv-field" style="margin-top:8px;"><label>进入条件 condition（JSON，可空）</label>' +
                '<textarea class="apv-input" data-f="condition" rows="3" spellcheck="false" placeholder=\'{ "all": [ { "field": "amount", "op": "lte", "value": 5000 } ] }\'>' +
                esc(conditionText(node.condition)) + '</textarea></div>';
            html += '<div class="apv-form-grid" style="margin-top:8px;">' +
                field('超时小时（1–720）', '<input class="apv-input" type="number" min="1" max="720" data-f="hours" value="' + esc(hours) + '">') +
                field('超时动作', '<select class="apv-select" data-f="timeoutAction">' +
                    TIMEOUT_ACTIONS.map(function (a) {
                        return '<option value="' + a.v + '"' + (action === a.v ? ' selected' : '') + '>' + a.t + '</option>';
                    }).join('') + '</select>') +
                field('升级目标（escalate 必填）', '<input class="apv-input" data-f="escalateTo" value="' + esc(timeoutText(node)) + '" placeholder="role:super_admin">') +
                '</div>';
            html += '<div class="apv-form-grid" style="margin-top:8px;">' +
                field('撤回', '<label class="apv-chk"><input type="checkbox" data-f="withdrawEnabled"' + (node.withdraw && node.withdraw.enabled ? ' checked' : '') + '>允许发起人撤回</label> ' +
                    '<select class="apv-select" data-f="withdrawBefore" style="margin-top:6px;">' +
                    '<option value="first_approved"' + ((node.withdraw && node.withdraw.before) !== 'always' ? ' selected' : '') + '>首次通过前</option>' +
                    '<option value="always"' + ((node.withdraw && node.withdraw.before) === 'always' ? ' selected' : '') + '>全程可撤回</option>' +
                    '</select>') +
                field('转交', '<label class="apv-chk"><input type="checkbox" data-f="transferEnabled"' + (node.transfer && node.transfer.enabled ? ' checked' : '') + '>允许转交</label>' +
                    '<input class="apv-input" style="margin-top:6px;" data-f="transferRoles" value="' + esc(node.transfer && node.transfer.roles ? node.transfer.roles.join(',') : '') + '" placeholder="director,super_admin">') +
                '</div>';
        } else {
            html += '<div class="apv-field" style="margin-top:8px;"><label>连线 next</label>' +
                '<select class="apv-select" data-f="next">' +
                (node.type === 'end' ? '<option value="">（结束，无需连线）</option>' : nextOptions) +
                '</select></div>';
        }
        html += '</div>';
        return html;
    }

    function nextTargetOf(next) {
        if (typeof next === 'string') return next;
        if (next && typeof next === 'object' && next.to) return next.to;
        if (Array.isArray(next) && next.length) return next[0].to || next[0];
        return '';
    }

    function field(label, control) {
        return '<div class="apv-field"><label>' + esc(label) + '</label>' + control + '</div>';
    }

    function bindEditor(root) {
        if (root.__acvBound) return;
        root.__acvBound = 1;
        root.addEventListener('input', refreshPreview);
        root.addEventListener('change', refreshPreview);
        root.addEventListener('click', function (ev) {
            var btn = ev.target.closest ? ev.target.closest('[data-acv]') : null;
            if (!btn) return;
            var act = btn.getAttribute('data-acv');
            var def = root.__def;
            if (act === 'add') {
                addNode(def);
                renderEditor(def, root.__detail);
            } else if (act === 'validate') {
                serverValidate(def, root.__detail);
            } else {
                var idx = Number(btn.getAttribute('data-idx'));
                if (act === 'del') {
                    if (def.nodes[idx] && def.nodes[idx].type !== 'approval') return;
                    def.nodes.splice(idx, 1);
                    renderEditor(def, root.__detail);
                } else if (act === 'up' && idx > 1) {
                    swap(def.nodes, idx, idx - 1);
                    renderEditor(def, root.__detail);
                } else if (act === 'down' && idx < def.nodes.length - 2) {
                    swap(def.nodes, idx, idx + 1);
                    renderEditor(def, root.__detail);
                }
            }
        });
    }

    function swap(arr, i, j) {
        var t = arr[i];
        arr[i] = arr[j];
        arr[j] = t;
    }

    function addNode(def) {
        var approvalCount = def.nodes.filter(function (n) { return n.type === 'approval'; }).length;
        var id = 'n' + (approvalCount + 1);
        while (def.nodes.some(function (n) { return n.id === id; })) id += '_x';
        var endNode = def.nodes.filter(function (n) { return n.type === 'end'; })[0];
        var lastApproval = def.nodes.slice().reverse().filter(function (n) { return n.type === 'approval'; })[0];
        if (lastApproval) lastApproval.next = id;
        else {
            var start = def.nodes.filter(function (n) { return n.type === 'start'; })[0];
            if (start) start.next = id;
        }
        def.nodes.splice(def.nodes.indexOf(endNode), 0, {
            id: id,
            type: 'approval',
            name: '审批节点 ' + id,
            approvers: { mode: 'any', rules: [{ type: 'role', value: 'director' }] },
            next: 'end'
        });
    }

    /** 从 DOM 收集节点定义 */
    function collect(root) {
        var def = deepClone(root.__def || {});
        var cards = root.querySelectorAll('[data-idx][data-type]');
        var nodes = [];
        var conditionError = null;
        for (var i = 0; i < cards.length; i++) {
            var card = cards[i];
            var type = card.getAttribute('data-type');
            var base = def.nodes[Number(card.getAttribute('data-idx'))] || {};
            var node = { id: base.id, type: type };
            if (type === 'approval') node.name = String(card.querySelector('[data-f="name"]').value || '').trim();
            var nextEl = card.querySelector('[data-f="next"]');
            if (nextEl && nextEl.value) node.next = nextEl.value;
            if (type === 'approval') {
                var modeEl = card.querySelector('[data-f="mode"]');
                var approvers = parseApprovers(card.querySelector('[data-f="approvers"]').value);
                if (modeEl) approvers.mode = modeEl.value;
                node.approvers = approvers;

                var condEl = card.querySelector('[data-f="condition"]');
                var condText = String(condEl.value || '').trim();
                if (condText) {
                    try {
                        node.condition = JSON.parse(condText);
                    } catch (e) {
                        conditionError = '节点 ' + node.id + ' 条件 JSON 语法错误：' + e.message;
                    }
                }

                var hours = Number(card.querySelector('[data-f="hours"]').value);
                var action = card.querySelector('[data-f="timeoutAction"]').value;
                if (hours) {
                    node.timeout = { hours: hours, action: action };
                    if (action === 'escalate') {
                        var escText = String(card.querySelector('[data-f="escalateTo"]').value || '').trim();
                        node.timeout.escalateTo = parseApprovers(escText).rules[0] || { type: 'role', value: '' };
                    }
                }

                var withdrawEnabled = card.querySelector('[data-f="withdrawEnabled"]').checked;
                node.withdraw = {
                    enabled: withdrawEnabled,
                    before: card.querySelector('[data-f="withdrawBefore"]').value
                };

                var transferEnabled = card.querySelector('[data-f="transferEnabled"]').checked;
                var roleText = String(card.querySelector('[data-f="transferRoles"]').value || '');
                node.transfer = {
                    enabled: transferEnabled,
                    roles: roleText.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
                };
            }
            nodes.push(node);
        }
        def.nodes = nodes;
        def.schemaVersion = 2;
        // 节点式流程一律走真实待办（引擎 _advanceV2），mode 只是给规则式分支用的；
        // 这里统一标成 enforce，避免出现「定义写 shadow、实际却在真实审批」的错位
        def.mode = 'enforce';
        // 关键：绝不能把 flowType='legacy' 带回去。
        // 一旦带回去，引擎 isNodesFlow() 判为 false → 流程退回影子模式空跑（只记判定、不生成待办）。
        if (def.flowType === 'legacy') {
            delete def.flowType;
        }
        return { def: def, conditionError: conditionError };
    }

    function refreshPreview() {
        var root = document.getElementById('acvRoot');
        if (!root || !root.__def) return;
        var collected = collect(root);
        var def = collected.def;
        var box = document.getElementById('acvPreview');
        var errBox = document.getElementById('acvErrors');
        if (!box) return;
        var map = {};
        def.nodes.forEach(function (n) { map[n.id] = n; });
        var chain = [];
        var seen = {};
        var cur = (def.nodes.filter(function (n) { return n.type === 'start'; })[0] || {}).next;
        cur = nextTargetOf(cur);
        while (cur && map[cur] && !seen[cur] && chain.length < 50) {
            seen[cur] = 1;
            var n = map[cur];
            chain.push(n);
            if (n.type === 'end') break;
            cur = nextTargetOf(n.next);
        }
        var cyclic = !!(cur && map[cur]);
        var chainHtml = '<div class="apv-chain">';
        chainHtml += '<span class="apv-chain-node start">开始</span>';
        if (!chain.length) {
            chainHtml += '<span class="apv-chain-arrow">→</span><span class="apv-chain-node err">链路未连通</span>';
        } else {
            var idx = 0;
            chain.forEach(function (n) {
                chainHtml += '<span class="apv-chain-arrow">→</span>';
                if (n.type === 'end') {
                    chainHtml += '<span class="apv-chain-node end">结束</span>';
                } else {
                    idx += 1;
                    chainHtml += '<span class="apv-chain-node">' +
                        '<span class="apv-chain-idx">' + idx + '</span>' +
                        esc(n.name || n.id) + ' <small>' + esc(n.id) + '</small></span>';
                }
            });
        }
        if (cyclic) chainHtml += '<span class="apv-chain-arrow">→</span><span class="apv-chain-node err">检测到环</span>';
        chainHtml += '</div>';
        box.innerHTML = chainHtml;

        var errors = localValidate(def);
        if (collected.conditionError) errors.unshift(collected.conditionError);
        if (errBox) {
            errBox.innerHTML = errors.length
                ? '<div class="show" style="display:block;">' + errors.map(function (e) { return '• ' + esc(e); }).join('<br>') + '</div>'
                : '<div style="color:#2e7d32;">本地校验通过（保存时仍会做服务端校验）</div>';
        }
    }

    function localValidate(def) {
        var errors = [];
        var starts = def.nodes.filter(function (n) { return n.type === 'start'; });
        var ends = def.nodes.filter(function (n) { return n.type === 'end'; });
        if (starts.length !== 1) errors.push('必须且只能有 1 个开始节点');
        if (ends.length !== 1) errors.push('必须且只能有 1 个结束节点');
        var ids = {};
        def.nodes.forEach(function (n) {
            if (!n.id) errors.push('存在缺少 id 的节点');
            else if (ids[n.id]) errors.push('节点 id 重复：' + n.id);
            ids[n.id] = 1;
        });
        def.nodes.forEach(function (n) {
            var targets = [];
            if (typeof n.next === 'string') targets = [n.next];
            else if (Array.isArray(n.next)) targets = n.next.map(function (e) { return typeof e === 'string' ? e : e.to; });
            else if (n.next && n.next.to) targets = [n.next.to];
            if (n.type !== 'end' && !targets.length) errors.push('节点 ' + n.id + ' 缺少 next');
            targets.forEach(function (t) {
                if (t && !ids[t]) errors.push('节点 ' + n.id + ' 的 next 指向不存在节点：' + t);
            });
            if (n.type === 'approval') {
                if (!n.name) errors.push('节点 ' + n.id + ' 缺少名称');
                if (!n.approvers || !n.approvers.rules || !n.approvers.rules.length) errors.push('节点 ' + n.id + ' 审批人规则为空');
                if (n.timeout && n.timeout.hours && (n.timeout.hours < 1 || n.timeout.hours > 720)) {
                    errors.push('节点 ' + n.id + ' 超时小时必须在 1–720 之间');
                }
                if (n.timeout && n.timeout.action === 'escalate' && (!n.timeout.escalateTo || !n.timeout.escalateTo.value)) {
                    errors.push('节点 ' + n.id + ' 升级动作缺少升级目标');
                }
                if (n.transfer && n.transfer.enabled && (!n.transfer.roles || !n.transfer.roles.length)) {
                    errors.push('节点 ' + n.id + ' 开启转交但未配置允许角色');
                }
            }
        });
        // 环检测
        var color = {};
        var cycle = false;
        function visit(id) {
            color[id] = 1;
            var n = def.nodes.filter(function (x) { return x.id === id; })[0];
            if (n && n.type !== 'end') {
                var t = nextTargetOf(n.next);
                if (t && color[t] === 1) cycle = true;
                else if (t && !color[t]) visit(t);
            }
            color[id] = 2;
        }
        if (starts[0]) visit(starts[0].id);
        if (cycle) errors.push('流程存在环（节点连线形成循环）');
        return errors;
    }

    async function serverValidate(def, detail) {
        try {
            var code = (def && def.flowCode) || (detail && detail.flowCode);
            var r = await P().api().post('/v1/approval/flows/' + encodeURIComponent(code) + '/validate', {
                definition: def,
                bizType: detail && detail.bizType
            }, { showErrorToast: false });
            if (r && r.ok) {
                toast('服务端校验通过', 'success');
            } else {
                var errs = (r && r.errors) || [];
                var root = document.getElementById('acvRoot');
                var errBox = document.getElementById('acvErrors');
                if (errBox) {
                    errBox.innerHTML = '<div class="show" style="display:block;">' + errs.map(function (e) {
                        return '• ' + esc((e.path || '') + ' ' + e.message);
                    }).join('<br>') + '</div>';
                }
                toast('服务端校验发现 ' + errs.length + ' 个问题', 'error');
            }
        } catch (e) {
            toast('校验失败：' + (e.message || e), 'error');
        }
    }

    async function saveEditor(code, detail) {
        var root = document.getElementById('acvRoot');
        if (!root) return false;
        var collected = collect(root);
        if (collected.conditionError) {
            toast(collected.conditionError, 'error');
            return false;
        }
        var def = collected.def;
        def.flowCode = code;
        var errors = localValidate(def);
        if (errors.length) {
            toast('本地校验未通过：' + errors[0], 'error');
            refreshPreview();
            return false;
        }
        try {
            var r = await P().api().put('/v1/approval/flows/' + encodeURIComponent(code), {
                name: (detail && detail.name) || def.name || code,
                bizType: (detail && detail.bizType) || '',
                status: (detail && detail.status) || 'active',
                changeNote: '可视化编辑保存',
                definition: def
            }, { showErrorToast: false });
            toast('草稿已保存（v' + (r && r.version) + '）', 'success');
            if (typeof P().reload === 'function') await P().reload();
            return true;
        } catch (e) {
            toast('保存失败：' + (e.message || e), 'error');
            return false;
        }
    }

    /* ============================== 版本历史 ============================== */

    async function openVersions(code) {
        P().openModal({ title: '版本历史：' + code, body: '<div class="apv-empty">正在加载…</div>', okText: '' });
        try {
            var rows = await P().api().get('/v1/approval/flows/' + encodeURIComponent(code) + '/versions', { showErrorToast: false });
            renderVersions(code, rows || []);
        } catch (e) {
            document.getElementById('modalBody').innerHTML = '<div class="apv-empty err">加载失败：' + esc(e.message || e) + '</div>';
        }
    }

    function renderVersions(code, rows) {
        var body = document.getElementById('modalBody');
        if (!body) return;
        if (!rows.length) {
            body.innerHTML = '<div class="apv-empty">暂无版本记录</div>';
            return;
        }
        var html = '<div class="apv-table-wrap"><table class="apv-table"><thead><tr>' +
            '<th>版本</th><th>结构</th><th>状态</th><th>变更说明</th><th>发布人</th><th>时间</th><th>操作</th>' +
            '</tr></thead><tbody>';
        rows.forEach(function (v) {
            html += '<tr>' +
                '<td class="apv-mono">v' + esc(v.version) + '</td>' +
                '<td>' + (v.legacy ? '规则式 v1' : '节点式 v2') + '</td>' +
                '<td>' + esc(v.status || 'draft') + '</td>' +
                '<td>' + esc(v.changeNote || '—') + '</td>' +
                '<td>' + esc(v.publishedBy || v.createdBy || '—') + '</td>' +
                '<td class="apv-nowrap">' + esc(P().fmtTime(v.publishedAt)) + '</td>' +
                '<td><button type="button" class="apv-btn apv-btn-sm" data-vact="view" data-ver="' + esc(v.version) + '">查看</button> ' +
                '<button type="button" class="apv-btn apv-btn-sm" data-vact="activate" data-ver="' + esc(v.version) + '">启用</button></td>' +
                '</tr>';
        });
        html += '</tbody></table></div>';
        body.innerHTML = html;
        body.onclick = async function (ev) {
            var btn = ev.target.closest ? ev.target.closest('[data-vact]') : null;
            if (!btn) return;
            var ver = Number(btn.getAttribute('data-ver'));
            var row = rows.filter(function (x) { return Number(x.version) === ver; })[0];
            if (btn.getAttribute('data-vact') === 'view') {
                body.innerHTML = '<div class="apv-sub-title">v' + ver + ' 定义</div><pre class="apv-pre">' +
                    esc(JSON.stringify(row ? row.definition : null, null, 2)) + '</pre>' +
                    '<button type="button" class="apv-btn" id="acvBackVersions">← 返回版本列表</button>';
                var back = document.getElementById('acvBackVersions');
                if (back) back.onclick = function () { renderVersions(code, rows); };
                return;
            }
            if (!window.confirm('确认启用 v' + ver + '？启用后新实例将使用该版本。')) return;
            try {
                await P().api().post('/v1/approval/flows/' + encodeURIComponent(code) + '/versions/' + ver + '/activate', {}, { showErrorToast: false });
                toast('已启用 v' + ver, 'success');
                if (typeof P().reload === 'function') await P().reload();
                openVersions(code);
            } catch (e) {
                toast('启用失败：' + (e.message || e), 'error');
            }
        };
    }

    /* ============================== 导出 / 导入 ============================== */

    async function exportConfig() {
        try {
            var pkg = await P().api().get('/v1/approval/config/export', { showErrorToast: false });
            var blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            var d = new Date();
            var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
            a.href = url;
            a.download = 'qaxqjt-approval-config-' + stamp + '.json';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
            toast('配置已导出', 'success');
        } catch (e) {
            toast('导出失败：' + (e.message || e), 'error');
        }
    }

    function openImport() {
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.onchange = function () {
            var file = input.files && input.files[0];
            if (!file) return;
            var reader = new FileReader();
            reader.onload = async function () {
                var text = String(reader.result || '');
                var pkg;
                try {
                    pkg = JSON.parse(text);
                } catch (e) {
                    toast('文件不是合法 JSON', 'error');
                    return;
                }
                await dryRunImport(pkg);
            };
            reader.readAsText(file, 'utf-8');
        };
        input.click();
    }

    async function dryRunImport(pkg) {
        P().openModal({ title: '导入预检（dry-run）', body: '<div class="apv-empty">正在校验…</div>', okText: '' });
        try {
            var r = await P().api().post('/v1/approval/config/import', { package: pkg, dryRun: true }, { showErrorToast: false });
            var body = document.getElementById('modalBody');
            var html = '<div class="apv-kv"><span class="k">校验结果</span><span>' + (r.ok ? '✅ 通过' : '❌ 未通过') + '</span></div>' +
                '<div class="apv-kv"><span class="k">校验和</span><span>' + (r.checksumMatched ? '匹配' : '不匹配') + '</span></div>' +
                '<div class="apv-kv"><span class="k">流程 / 模板</span><span>' + (r.summary && r.summary.flows || 0) + ' / ' + (r.summary && r.summary.templates || 0) + '</span></div>';
            if (r.errors && r.errors.length) {
                html += '<div class="apv-sub-title">错误清单（' + r.errors.length + '）</div><pre class="apv-pre">' +
                    esc(r.errors.map(function (e) { return (e.path || '') + ' ' + e.message; }).join('\n')) + '</pre>';
            }
            if (r.ok) {
                html += '<div class="apv-field" style="margin-top:10px;"><label>冲突策略</label>' +
                    '<select class="apv-select" id="acvConflict">' +
                    '<option value="skip">skip · 跳过已存在的同 code</option>' +
                    '<option value="overwrite">overwrite · 覆盖并新增版本</option>' +
                    '<option value="rename">rename · 重命名后导入</option>' +
                    '</select></div>';
            }
            body.innerHTML = html;
            var foot = document.getElementById('modalOk');
            if (foot) foot.hidden = true;
            if (r.ok) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'apv-btn apv-btn-primary';
                btn.textContent = '确认正式导入';
                btn.style.marginLeft = '8px';
                body.appendChild(btn);
                btn.onclick = function () { applyImport(pkg); };
            }
        } catch (e) {
            var b = document.getElementById('modalBody');
            if (b) b.innerHTML = '<div class="apv-empty err">预检失败：' + esc(e.message || e) + '</div>';
        }
    }

    async function applyImport(pkg) {
        var conflictEl = document.getElementById('acvConflict');
        var conflict = conflictEl ? conflictEl.value : 'skip';
        if (!window.confirm('确认按 ' + conflict + ' 策略导入配置？')) return;
        try {
            var r = await P().api().post('/v1/approval/config/import', { package: pkg, dryRun: false, conflict: conflict }, { showErrorToast: false });
            toast('导入完成：流程 新增' + (r.report.flows.created || 0) + ' / 更新' + (r.report.flows.updated || 0) +
                ' / 跳过' + (r.report.flows.skipped || 0) + '；模板 新增' + (r.report.templates.created || 0), 'success');
            if (typeof P().reload === 'function') await P().reload();
            P().closeModal();
        } catch (e) {
            toast('导入失败：' + (e.message || e), 'error');
        }
    }

    /* ============================== 模板历史 / 启停 / 预览 ============================== */

    async function openTemplateVersions(code) {
        P().openModal({ title: '模板版本历史：' + code, body: '<div class="apv-empty">正在加载…</div>', okText: '' });
        try {
            var rows = await P().api().get('/v1/message-templates/' + encodeURIComponent(code) + '/versions', { showErrorToast: false });
            var body = document.getElementById('modalBody');
            if (!rows || !rows.length) {
                body.innerHTML = '<div class="apv-empty">暂无版本记录</div>';
                return;
            }
            var html = '<div class="apv-table-wrap"><table class="apv-table"><thead><tr>' +
                '<th>版本</th><th>标题</th><th>渠道</th><th>接收对象</th><th>状态</th><th>时间</th><th>操作</th>' +
                '</tr></thead><tbody>';
            rows.forEach(function (v) {
                html += '<tr>' +
                    '<td class="apv-mono">v' + esc(v.version) + '</td>' +
                    '<td>' + esc(v.titleTpl || '—') + '</td>' +
                    '<td>' + esc(v.channels || '—') + '</td>' +
                    '<td>' + esc(v.recipients || '—') + '</td>' +
                    '<td>' + (v.enabled ? '启用' : '停用') + '</td>' +
                    '<td class="apv-nowrap">' + esc(P().fmtTime(v.createdAt)) + '</td>' +
                    '<td><button type="button" class="apv-btn apv-btn-sm" data-tv="' + esc(v.version) + '">启用此版本</button></td>' +
                    '</tr>';
            });
            html += '</tbody></table></div>';
            body.innerHTML = html;
            body.onclick = async function (ev) {
                var btn = ev.target.closest ? ev.target.closest('[data-tv]') : null;
                if (!btn) return;
                var ver = Number(btn.getAttribute('data-tv'));
                if (!window.confirm('确认回滚到 v' + ver + '？')) return;
                try {
                    await P().api().post('/v1/message-templates/' + encodeURIComponent(code) + '/versions/' + ver + '/activate', {}, { showErrorToast: false });
                    toast('已启用模板 v' + ver, 'success');
                    P().closeModal();
                    if (window.ApprovalPage && typeof window.ApprovalPage.reloadTemplates === 'function') window.ApprovalPage.reloadTemplates();
                } catch (e) {
                    toast('启用失败：' + (e.message || e), 'error');
                }
            };
        } catch (e) {
            document.getElementById('modalBody').innerHTML = '<div class="apv-empty err">加载失败：' + esc(e.message || e) + '</div>';
        }
    }

    async function toggleTemplate(code, enabled) {
        try {
            await P().api().post('/v1/message-templates/' + encodeURIComponent(code) + '/status', { enabled: enabled }, { showErrorToast: false });
            toast(enabled ? '模板已启用' : '模板已停用', 'success');
            if (window.ApprovalPage && typeof window.ApprovalPage.reloadTemplates === 'function') window.ApprovalPage.reloadTemplates();
        } catch (e) {
            toast('操作失败：' + (e.message || e), 'error');
        }
    }

    function renderPreviewText(titleTpl, bodyTpl) {
        function render(tpl) {
            return String(tpl || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, function (_, key) {
                return SAMPLE_VARS[key] === undefined ? '' : String(SAMPLE_VARS[key]);
            });
        }
        var used = [];
        String(String(titleTpl || '') + String(bodyTpl || '')).replace(/\{\{\s*([\w.]+)\s*\}\}/g, function (_, k) {
            if (used.indexOf(k) < 0) used.push(k);
            return '';
        });
        return {
            title: render(titleTpl),
            body: render(bodyTpl),
            missing: used.filter(function (k) { return SAMPLE_VARS[k] === undefined; })
        };
    }

    window.ApprovalConfigUI = {
        openEditor: openEditor,
        openVersions: openVersions,
        exportConfig: exportConfig,
        openImport: openImport,
        openTemplateVersions: openTemplateVersions,
        toggleTemplate: toggleTemplate,
        renderPreviewText: renderPreviewText
    };
})();
