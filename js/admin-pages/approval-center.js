'use strict';

/**
 * js/admin-pages/approval-center.js —— 后台「审批中心」
 *
 * 依赖 admin/approval.html 暴露的 window.ApprovalPage：
 *   { api, toast, esc, openModal, closeModal, fmtTime, fetchEnvelope, shieldButtons, renderPager, getSession }
 *
 * 能力：
 *   1) 待我审批：待办列表，行内「同意 / 驳回 / 转交」，详情抽屉
 *   2) 审批进度：按状态 / 业务类型 / 单号查询，节点链路可视化
 *   3) 发起人视角：查看当前环节与后续步骤，符合条件可撤回
 */
(function () {
    'use strict';

    if (window.__QAXQJT_APPROVAL_CENTER_LOADED__) return;
    window.__QAXQJT_APPROVAL_CENTER_LOADED__ = true;

    var STATUS = {
        running: { text: '待审批', pill: 'current' },
        approved: { text: '已通过', pill: 'done' },
        rejected: { text: '已驳回', pill: 'rejected' },
        withdrawn: { text: '已撤回', pill: 'pending' },
        cancelled: { text: '已取消', pill: 'pending' },
        error: { text: '异常', pill: 'rejected' },
        shadow: { text: '影子判定', pill: 'pending' }
    };

    var BIZ_LABEL = {
        appointment: '预约',
        refund: '退款',
        general: '业务',
        finance: '财务',
        attendance: '考勤'
    };

    var ROLE_LABEL = {
        super_admin: '超级管理员',
        admin: '管理员',
        ops: '运维管理员',
        director: '团长',
        finance_admin: '财务管理员',
        finance_maker: '财务制单',
        finance_checker: '财务复核',
        finance_cashier: '财务出纳',
        finance_view: '财务查看',
        staff: '演职人员'
    };

    var FACT_LABEL = {
        'appointment.no': '预约单号',
        'appointment.status': '预约状态',
        'appointment.packageType': '套餐类型',
        'appointment.performanceCount': '演出场次',
        'appointment.ticketCount': '票数',
        'appointment.estimatedBudget': '预估预算',
        'appointment.totalPerformanceFee': '演出费合计',
        'appointment.depositAmount': '定金',
        'appointment.customerType': '客户类型',
        'appointment.source': '来源',
        'appointment.creatorId': '制单人',
        'refund.no': '退款单号',
        'refund.amount': '退款金额',
        'bizId': '业务编号'
    };

    // 申请信息字段值的中文展示（后端存英文枚举，仅影响展示文案，不改字段结构/数值）
    var FACT_VALUE_LABEL = {
        'system:approval': '系统自动审批',
        'pending': '待处理',
        'custom': '定制场次',
        'personal': '个人',
        'website': '官网'
    };

    // 与业务字段重复的引擎保护字段，不在详情里重复展示
    var FACT_HIDDEN = { cashAmount: 1, creatorId: 1 };

    var state = {
        seg: 'todo',
        todo: { page: 1, pageSize: 10, total: 0, loading: false, rows: [] },
        prog: {
            page: 1, pageSize: 10, total: 0, loading: false, rows: [],
            status: '', bizType: '', bizId: '', loaded: false
        },
        drawer: { open: false, inst: null, taskId: null, loading: false },
        timer: null
    };

    /* ============================== 基础工具 ============================== */

    function P() {
        var p = window.ApprovalPage;
        if (!p) throw new Error('审批页面未就绪');
        return p;
    }

    function $(id) { return document.getElementById(id); }

    function esc(v) { return P().esc(v); }

    function toast(msg, type) { P().toast(msg, type); }

    function fmt(v) { return P().fmtTime(v); }

    function errText(e) {
        if (!e) return '未知错误';
        if (e.status === 401) return '登录状态已失效，请重新登录';
        if (e.status === 403) return '当前账号无权执行该操作';
        return e.message || String(e);
    }

    function parseJSON(raw) {
        if (!raw) return null;
        if (typeof raw === 'object') return raw;
        try { return JSON.parse(String(raw)); } catch (_e) { return null; }
    }

    function unique(arr) {
        var out = [];
        arr.forEach(function (x) { if (x && out.indexOf(x) < 0) out.push(x); });
        return out;
    }

    function readVal(id) {
        var el = $(id);
        return el ? String(el.value || '').trim() : '';
    }

    function session() {
        try { return P().getSession ? P().getSession() : null; } catch (_e) { return null; }
    }

    function myIds() {
        var ids = [];
        try {
            var cfg = window.QAXQJT_API_CONFIG;
            var cur = cfg && typeof cfg.getCurrentUser === 'function' ? cfg.getCurrentUser() : null;
            if (cur) ids.push(cur.id, cur.sub, cur.accountId, cur.username);
        } catch (_e) {}
        var s = session() || {};
        ids.push(s.sub, s.accountId, s.userId, s.username);
        return unique(ids.filter(Boolean).map(String));
    }

    function myName() {
        var s = session() || {};
        return String(s.realName || s.name || s.username || '');
    }

    function isMine(obj) {
        if (!obj) return false;
        var ids = myIds();
        var who = String(obj.initiator || '');
        if (who && ids.indexOf(who) >= 0) return true;
        var name = String(obj.initiatorName || '');
        return !!name && name === myName();
    }

    /* ============================== 实例解析 ============================== */

    function snapshotOf(inst) {
        if (!inst) return null;
        return inst.snapshot || parseJSON(inst.snapshotJson) || null;
    }

    function chainOf(snap) {
        if (!snap || !Array.isArray(snap.nodes)) return [];
        var map = {};
        snap.nodes.forEach(function (n) { if (n && n.id) map[n.id] = n; });
        var start = snap.nodes.filter(function (n) { return n.type === 'start'; })[0];
        var cur = start ? nextOf(start.next) : '';
        var out = [];
        var seen = {};
        while (cur && map[cur] && !seen[cur] && out.length < 50) {
            seen[cur] = 1;
            out.push(map[cur]);
            if (map[cur].type === 'end') break;
            cur = nextOf(map[cur].next);
        }
        return out;
    }

    function nextOf(next) {
        if (typeof next === 'string') return next;
        if (next && typeof next === 'object' && next.to) return next.to;
        if (Array.isArray(next) && next.length) return next[0] && next[0].to ? next[0].to : next[0];
        return '';
    }

    function flowNameOf(inst) {
        var snap = snapshotOf(inst) || {};
        return snap.name || inst.flowCode || '审批流程';
    }

    function bizLabelOf(inst) {
        return BIZ_LABEL[inst && inst.bizType] || (inst && inst.bizType) || '业务';
    }

    function bizNoOf(inst) {
        var facts = (inst && inst.facts) || {};
        return facts['appointment.no'] || facts['refund.no'] || (inst && inst.bizId) || (inst && inst.id) || '—';
    }

    function nodeNameOf(inst, nodeId) {
        var chain = chainOf(snapshotOf(inst));
        for (var i = 0; i < chain.length; i += 1) {
            if (String(chain[i].id) === String(nodeId)) return chain[i].name || chain[i].id;
        }
        return nodeId || '—';
    }

    function statusInfo(s) {
        return STATUS[s] || { text: s || '—', pill: 'pending' };
    }

    function ruleLabel(rule) {
        if (!rule) return '';
        if (rule.type === 'role') return ROLE_LABEL[rule.value] || ('角色 ' + (rule.value || ''));
        if (rule.type === 'user') return rule.value || '指定人员';
        if (rule.type === 'initiator') return '发起人本人';
        if (rule.type === 'manager') return '发起人上级';
        return rule.type || '';
    }

    function approverText(node, step) {
        var list = (step && step.tasks) || [];
        var names = unique(list.map(function (t) { return t.assigneeName || t.assignee; }));
        if (names.length) return '审批人：' + names.join('、');
        var rules = node && node.approvers && node.approvers.rules;
        if (rules && rules.length) return '审批人：' + rules.map(ruleLabel).join('、');
        return '';
    }

    function nodeSteps(inst, chain) {
        var tasks = Array.isArray(inst.tasks) ? inst.tasks : [];
        var status = String(inst.status || '');
        return chain.map(function (node) {
            var list = tasks.filter(function (t) { return String(t.nodeKey || '') === String(node.id); });
            var approved = null;
            var rejected = null;
            list.forEach(function (t) {
                if (t.decision === 'approve') approved = t;
                if (t.decision === 'reject') rejected = t;
            });
            var st;
            if (node.type === 'end') {
                st = status === 'approved' ? 'done' : (status === 'rejected' ? 'rejected' : 'pending');
            } else if (rejected) {
                st = 'rejected';
            } else if (approved) {
                st = 'done';
            } else if (String(inst.currentNode || '') === String(node.id) ||
                list.some(function (t) { return t.decision === 'pending'; })) {
                st = 'current';
            } else {
                st = 'pending';
            }
            return { node: node, tasks: list, state: st, approved: approved, rejected: rejected };
        });
    }

    function progressOf(inst, steps) {
        var approvals = steps.filter(function (s) { return s.node.type === 'approval'; });
        var done = approvals.filter(function (s) { return s.state === 'done'; }).length;
        var pct = approvals.length
            ? Math.round((done / approvals.length) * 100)
            : (inst.status === 'approved' ? 100 : 0);
        if (inst.status === 'rejected') pct = Math.max(pct, 1);
        return { total: approvals.length, done: done, pct: pct };
    }

    function dueInfo(dueAt) {
        if (!dueAt) return { text: '不限时', cls: 'ok' };
        var end = new Date(dueAt).getTime();
        if (isNaN(end)) return { text: '—', cls: '' };
        var diff = end - Date.now();
        if (diff <= 0) return { text: '已超时', cls: 'over' };
        var hours = Math.floor(diff / 3600000);
        var mins = Math.floor((diff % 3600000) / 60000);
        if (hours >= 24) {
            var days = Math.floor(hours / 24);
            return { text: '剩余 ' + days + ' 天', cls: 'ok' };
        }
        return { text: '剩余 ' + hours + ' 小时 ' + mins + ' 分', cls: hours < 4 ? 'over' : (hours < 24 ? 'warn' : 'ok') };
    }

    function fmtFactValue(v) {
        if (v === null || v === undefined || v === '') return '—';
        if (typeof v === 'boolean') return v ? '是' : '否';
        if (typeof v === 'number') return v.toLocaleString('zh-CN');
        var s = String(v);
        return FACT_VALUE_LABEL[s] || s;
    }

    /* ============================== 待我审批 ============================== */

    function loadTodo(page) {
        var t = state.todo;
        if (t.loading) return;
        t.loading = true;
        var list = $('todoList');
        if (list && !t.rows.length) list.innerHTML = '<div class="apv-empty">正在加载待办…</div>';

        P().fetchEnvelope('/v1/approval/tasks', {
            assignee: 'me', status: 'pending', page: page || 1, pageSize: t.pageSize
        }).then(function (env) {
            var rows = Array.isArray(env.data) ? env.data : [];
            t.page = Number(env.meta && env.meta.page) || page || 1;
            t.total = Number(env.meta && env.meta.total);
            if (isNaN(t.total)) t.total = rows.length;

            var ids = unique(rows.map(function (r) { return r.instanceId; }));
            var cache = {};
            return Promise.all(ids.map(function (id) {
                return P().api().get('/v1/approval/instances/' + encodeURIComponent(id), { showErrorToast: false })
                    .then(function (d) { cache[id] = d; })
                    .catch(function () { cache[id] = null; });
            })).then(function () {
                t.rows = rows.map(function (task) {
                    return { task: task, inst: cache[task.instanceId] || null };
                });
                t.loading = false;
                renderTodo();
            });
        }).catch(function (e) {
            t.loading = false;
            if (list) {
                list.innerHTML = '<div class="apv-empty err">⚠️ 待办加载失败：' + esc(errText(e)) +
                    '<br><span style="font-size:.78rem;">请确认已登录且后端服务正常</span></div>';
            }
        });
    }

    function renderTodo() {
        var t = state.todo;
        setCount('countTodo', t.total);
        setCount('segTodoCount', t.total);

        var sum = $('todoSummary');
        if (sum) {
            sum.innerHTML = t.total
                ? '共 <b>' + t.total + '</b> 条待办，点击行查看详情，行内按钮可直接处理'
                : '暂无待办任务';
        }

        var list = $('todoList');
        if (!list) return;
        if (!t.rows.length) {
            list.innerHTML = '<div class="apv-empty">🎉 当前没有待办任务<br>' +
                '<span style="font-size:.78rem;">新的审批任务会自动出现在这里，可点击右上角刷新</span></div>';
            P().renderPager('todoPager', 1, t.pageSize, 0, {
                onPage: function () {}, onSize: function () {}
            });
            return;
        }

        list.innerHTML = t.rows.map(function (item) {
            return todoRow(item.task, item.inst);
        }).join('');
        P().shieldButtons();
        P().renderPager('todoPager', t.page, t.pageSize, t.total, {
            onPage: function (p) { loadTodo(p); },
            onSize: function (n) { t.pageSize = n; loadTodo(1); }
        });
    }

    function todoRow(task, inst) {
        var due = dueInfo(task.dueAt);
        var urgent = due.cls === 'warn' ? ' is-urgent' : (due.cls === 'over' ? ' is-overdue' : '');
        var title = inst ? (bizLabelOf(inst) + '审批') : '审批任务';
        var no = inst ? bizNoOf(inst) : (task.instanceId || '');
        var flow = inst ? flowNameOf(inst) : '—';
        var nodeName = inst ? nodeNameOf(inst, task.nodeKey || inst.currentNode) : (task.nodeKey || '—');
        var starter = inst ? (inst.initiatorName || inst.initiator || '—') : '—';
        var started = inst ? fmt(inst.startedAt) : fmt(task.ts);

        var stepsHtml = '';
        if (inst) {
            var chain = chainOf(snapshotOf(inst));
            var steps = nodeSteps(inst, chain);
            stepsHtml = miniSteps(steps);
        }

        return '<div class="apv-todo' + urgent + '" data-task-id="' + esc(task.id) + '" data-inst-id="' +
            esc(task.instanceId) + '" tabindex="0" role="button" aria-label="查看审批详情">' +
            '<div class="apv-todo-main">' +
            '<div class="apv-todo-title">' + esc(title) +
            '<span class="apv-todo-no">' + esc(no) + '</span>' +
            '<span class="apv-pill current">' + esc(nodeName) + '</span></div>' +
            '<div class="apv-todo-meta">' +
            '<span>流程：<b>' + esc(flow) + '</b></span>' +
            '<span>发起人：<b>' + esc(starter) + '</b></span>' +
            '<span>发起时间：' + esc(started) + '</span>' +
            '<span class="apv-due ' + due.cls + '">' + esc(due.text) + '</span>' +
            '</div>' + stepsHtml +
            '</div>' +
            '<div class="apv-todo-ops">' +
            '<button type="button" class="apv-btn apv-btn-ok" data-act="approve" data-task-id="' + esc(task.id) + '">同意</button>' +
            '<button type="button" class="apv-btn apv-btn-danger" data-act="reject" data-task-id="' + esc(task.id) + '">驳回</button>' +
            (canTransfer(task, inst)
                ? '<button type="button" class="apv-btn" data-act="transfer" data-task-id="' + esc(task.id) + '">转交</button>'
                : '') +
            '<button type="button" class="apv-btn" data-act="detail">详情</button>' +
            '</div></div>';
    }

    function miniSteps(steps) {
        if (!steps.length) return '';
        var html = '<div class="apv-mini-steps">';
        steps.forEach(function (s, i) {
            if (i > 0) html += '<span class="apv-mini-sep">›</span>';
            var cls = s.state === 'done' ? 'done' : (s.state === 'current' ? 'current' : (s.state === 'rejected' ? 'rejected' : ''));
            var name = s.node.type === 'end' ? '结束' : (s.node.name || s.node.id);
            var icon = s.state === 'done' ? '✓ ' : (s.state === 'current' ? '● ' : (s.state === 'rejected' ? '✕ ' : '○ '));
            html += '<span class="apv-mini-step ' + cls + '">' + icon + esc(name) + '</span>';
        });
        html += '</div>';
        return html;
    }

    /* ============================== 审批进度 ============================== */

    function loadProgress(page) {
        var p = state.prog;
        if (p.loading) return;
        p.loading = true;
        var list = $('progList');
        if (list && !p.rows.length) list.innerHTML = '<div class="apv-empty">正在加载审批进度…</div>';

        P().fetchEnvelope('/v1/approval/instances', {
            page: page || 1, pageSize: p.pageSize,
            status: p.status, bizType: p.bizType, bizId: p.bizId
        }).then(function (env) {
            var rows = Array.isArray(env.data) ? env.data : [];
            p.rows = rows;
            p.page = Number(env.meta && env.meta.page) || page || 1;
            p.total = Number(env.meta && env.meta.total);
            if (isNaN(p.total)) p.total = rows.length;
            p.loading = false;
            p.loaded = true;
            renderProgress();
        }).catch(function (e) {
            p.loading = false;
            if (list) {
                list.innerHTML = '<div class="apv-empty err">⚠️ 审批进度加载失败：' + esc(errText(e)) + '</div>';
            }
        });
    }

    function renderProgress() {
        var p = state.prog;
        var sum = $('progSummary');
        if (sum) {
            sum.innerHTML = '共 <b>' + p.total + '</b> 条审批记录' +
                (p.status || p.bizType || p.bizId ? '（已应用筛选）' : '');
        }
        var list = $('progList');
        if (!list) return;
        if (!p.rows.length) {
            list.innerHTML = '<div class="apv-empty">暂无审批记录</div>';
            P().renderPager('progPager', 1, p.pageSize, 0, { onPage: function () {}, onSize: function () {} });
            return;
        }
        list.innerHTML = p.rows.map(function (inst) {
            return progressRow(inst);
        }).join('');
        P().shieldButtons();
        P().renderPager('progPager', p.page, p.pageSize, p.total, {
            onPage: function (n) { loadProgress(n); },
            onSize: function (n) { p.pageSize = n; loadProgress(1); }
        });
    }

    function progressRow(inst) {
        var chain = chainOf(snapshotOf(inst));
        var steps = nodeSteps(inst, chain);
        var prog = progressOf(inst, steps);
        var st = statusInfo(inst.status);
        var current = inst.currentNode ? nodeNameOf(inst, inst.currentNode) : '';
        if (!current) {
            var cur = steps.filter(function (s) { return s.state === 'current'; })[0];
            current = cur ? (cur.node.name || cur.node.id) : (inst.status === 'approved' ? '已完成' : '—');
        }
        var starter = inst.initiatorName || inst.initiator || '—';

        return '<div class="apv-todo" data-inst-id="' + esc(inst.id) + '" tabindex="0" role="button" aria-label="查看审批进度">' +
            '<div class="apv-todo-main">' +
            '<div class="apv-todo-title">' + esc(flowNameOf(inst)) +
            '<span class="apv-todo-no">' + esc(bizNoOf(inst)) + '</span>' +
            '<span class="apv-pill ' + st.pill + '">' + esc(st.text) + '</span></div>' +
            '<div class="apv-todo-meta">' +
            '<span>发起人：<b>' + esc(starter) + '</b></span>' +
            '<span>发起时间：' + esc(fmt(inst.startedAt)) + '</span>' +
            '<span>当前环节：<b>' + esc(current) + '</b></span>' +
            '<span>进度：' + prog.done + ' / ' + prog.total + ' 节点</span>' +
            '</div>' + miniSteps(steps) +
            '</div>' +
            '<div class="apv-todo-ops">' +
            '<button type="button" class="apv-btn" data-act="detail">查看进度</button>' +
            '</div></div>';
    }

    /* ============================== 详情抽屉 ============================== */

    function openDrawer(instId, taskId) {
        if (!instId) return;
        state.drawer.open = true;
        state.drawer.loading = true;
        state.drawer.inst = null;
        state.drawer.taskId = taskId || null;

        var mask = $('apvDrawerMask');
        var drawer = $('apvDrawer');
        if (mask) mask.classList.add('show');
        if (drawer) drawer.classList.add('show');
        if ($('apvDrawerTitle')) $('apvDrawerTitle').textContent = '审批详情';
        if ($('apvDrawerSub')) $('apvDrawerSub').textContent = instId;
        if ($('apvDrawerBody')) $('apvDrawerBody').innerHTML = '<div class="apv-empty">正在加载审批详情…</div>';
        if ($('apvDrawerFoot')) $('apvDrawerFoot').innerHTML = '';

        P().api().get('/v1/approval/instances/' + encodeURIComponent(instId), { showErrorToast: false })
            .then(function (inst) {
                state.drawer.loading = false;
                state.drawer.inst = inst;
                renderDrawer();
            })
            .catch(function (e) {
                state.drawer.loading = false;
                if ($('apvDrawerBody')) {
                    $('apvDrawerBody').innerHTML = '<div class="apv-empty err">⚠️ 加载失败：' + esc(errText(e)) + '</div>';
                }
            });
    }

    function closeDrawer() {
        state.drawer.open = false;
        state.drawer.inst = null;
        state.drawer.taskId = null;
        var mask = $('apvDrawerMask');
        var drawer = $('apvDrawer');
        if (mask) mask.classList.remove('show');
        if (drawer) drawer.classList.remove('show');
    }

    function findMyTask(inst, taskId) {
        var tasks = Array.isArray(inst.tasks) ? inst.tasks : [];
        if (taskId) {
            var hit = tasks.filter(function (t) { return String(t.id) === String(taskId); })[0];
            if (hit) return hit;
        }
        var ids = myIds();
        var name = myName();
        return tasks.filter(function (t) {
            if (t.decision !== 'pending') return false;
            if (ids.indexOf(String(t.assignee || '')) >= 0) return true;
            return !!name && String(t.assigneeName || '') === name;
        })[0] || null;
    }

    function renderDrawer() {
        var inst = state.drawer.inst;
        if (!inst) return;
        var snap = snapshotOf(inst);
        var chain = chainOf(snap);
        var steps = nodeSteps(inst, chain);
        var prog = progressOf(inst, steps);
        var st = statusInfo(inst.status);
        var myTask = findMyTask(inst, state.drawer.taskId);

        if ($('apvDrawerTitle')) $('apvDrawerTitle').textContent = bizLabelOf(inst) + '审批 · ' + bizNoOf(inst);
        if ($('apvDrawerSub')) {
            $('apvDrawerSub').textContent = flowNameOf(inst) + ' · 实例 ' + (inst.id || '—');
        }

        var body = '';
        body += '<div class="apv-section">' +
            '<div class="apv-progress-line">' +
            '<div class="apv-progress"><i style="width:' + prog.pct + '%;"></i></div>' +
            '<span class="apv-progress-pct">' + prog.pct + '%</span>' +
            '<span class="apv-pill ' + st.pill + '">' + esc(st.text) + '</span>' +
            '</div>' +
            '<div class="apv-step-sub">已完成 ' + prog.done + ' / ' + prog.total + ' 个审批节点' +
            (inst.status === 'running' && inst.currentNode ? '，当前：' + esc(nodeNameOf(inst, inst.currentNode)) : '') +
            '</div></div>';

        body += '<div class="apv-section"><div class="apv-section-title">🧭 流程进度</div>';
        if (!chain.length) {
            body += '<div class="apv-empty" style="padding:16px;">该流程为规则式（无节点进度），请查看下方审批记录。</div>';
        } else {
            body += '<div class="apv-steps">';
            body += '<div class="apv-step done">' +
                '<div class="apv-step-dot">✓</div>' +
                '<div class="apv-step-name">提交申请 <span class="apv-pill done">已提交</span></div>' +
                '<div class="apv-step-sub">发起人：' + esc(inst.initiatorName || inst.initiator || '—') +
                ' · ' + esc(fmt(inst.startedAt)) + '</div></div>';
            steps.forEach(function (s, i) {
                body += stepHtml(s, i + 1);
            });
            body += '</div>';
        }
        body += '</div>';

        var facts = inst.facts || {};
        var factKeys = Object.keys(facts).filter(function (k) { return !FACT_HIDDEN[k]; });
        body += '<div class="apv-section"><div class="apv-section-title">📄 申请信息</div>';
        if (!factKeys.length) {
            body += '<div class="apv-step-sub">暂无业务字段</div>';
        } else {
            body += '<div class="apv-facts">';
            factKeys.forEach(function (k) {
                body += '<div class="k">' + esc(FACT_LABEL[k] || k) + '</div>' +
                    '<div class="v">' + esc(fmtFactValue(facts[k])) + '</div>';
            });
            body += '</div>';
        }
        body += '</div>';

        var tasks = Array.isArray(inst.tasks) ? inst.tasks.slice() : [];
        tasks.sort(function (a, b) { return Number(new Date(a.ts)) - Number(new Date(b.ts)); });
        body += '<div class="apv-section"><div class="apv-section-title">🗂 审批记录</div>';
        if (!tasks.length) {
            body += '<div class="apv-step-sub">暂无审批记录</div>';
        } else {
            body += '<div class="apv-log">';
            tasks.forEach(function (t) {
                body += '<div class="apv-log-item">' +
                    '<span class="who">' + esc(t.assigneeName || t.assignee || '系统') + '</span>' +
                    '<span class="when">' + esc(fmt(t.decidedAt || t.ts)) + '</span>' +
                    ' <span class="apv-pill ' + decisionPill(t.decision) + '">' + esc(decisionText(t.decision)) + '</span>' +
                    (t.comment ? '<div class="cmt">' + esc(t.comment) + '</div>' : '') +
                    '</div>';
            });
            body += '</div>';
        }
        body += '</div>';

        if ($('apvDrawerBody')) $('apvDrawerBody').innerHTML = body;

        var foot = '';
        if (myTask) {
            foot = '<div class="apv-field" style="margin-bottom:8px;">' +
                '<label for="apvDrawerComment">审批意见（驳回必填）</label>' +
                '<textarea id="apvDrawerComment" maxlength="500" placeholder="填写审批意见或驳回原因"></textarea>' +
                '</div><div class="apv-actions">' +
                '<button type="button" class="apv-btn apv-btn-ok" data-drawer-act="approve">同意</button>' +
                '<button type="button" class="apv-btn apv-btn-danger" data-drawer-act="reject">驳回</button>' +
                (canTransfer(myTask, inst)
                    ? '<button type="button" class="apv-btn" data-drawer-act="transfer">转交</button>'
                    : '') +
                '</div>';
        } else if (canWithdraw(inst)) {
            foot = '<div class="apv-actions">' +
                '<span class="apv-step-sub" style="margin-right:auto;">流程进行中，可撤回本次申请</span>' +
                '<button type="button" class="apv-btn apv-btn-danger" data-drawer-act="withdraw">撤回申请</button>' +
                '</div>';
        } else {
            foot = '<div class="apv-step-sub" style="text-align:right;">' +
                (inst.status === 'running' ? '当前节点由其他审批人处理' : '该审批已结束') + '</div>';
        }
        if ($('apvDrawerFoot')) {
            $('apvDrawerFoot').innerHTML = foot;
            P().shieldButtons();
        }
    }

    function stepHtml(s, index) {
        var node = s.node;
        var name = node.type === 'end' ? '流程结束' : (node.name || node.id);
        var stateText = s.state === 'done' ? '已同意' : (s.state === 'current' ? '处理中' :
            (s.state === 'rejected' ? '已驳回' : '待处理'));
        var dot = s.state === 'done' ? '✓' : (s.state === 'rejected' ? '✕' : String(index));
        var time = '';
        if (s.approved && (s.approved.decidedAt || s.approved.ts)) time = ' · ' + fmt(s.approved.decidedAt || s.approved.ts);
        if (s.rejected && (s.rejected.decidedAt || s.rejected.ts)) time = ' · ' + fmt(s.rejected.decidedAt || s.rejected.ts);
        var comment = (s.approved && s.approved.comment) || (s.rejected && s.rejected.comment) || '';
        return '<div class="apv-step ' + s.state + '">' +
            '<div class="apv-step-dot">' + esc(dot) + '</div>' +
            '<div class="apv-step-name">' + esc(name) +
            ' <span class="apv-pill ' + s.state + '">' + esc(stateText) + '</span></div>' +
            '<div class="apv-step-sub">' + esc(approverText(node, s) || '—') + esc(time) + '</div>' +
            (comment ? '<div class="apv-step-comment">' + esc(comment) + '</div>' : '') +
            '</div>';
    }

    function decisionText(d) {
        return d === 'approve' ? '已同意' : d === 'reject' ? '已驳回' :
            d === 'pending' ? '待处理' : d === 'skipped' ? '已跳过' : (d || '—');
    }

    function decisionPill(d) {
        return d === 'approve' ? 'done' : d === 'reject' ? 'rejected' :
            d === 'pending' ? 'current' : 'pending';
    }

    function canWithdraw(inst) {
        if (!inst || inst.status !== 'running') return false;
        var s = session() || {};
        return isMine(inst) || s.role === 'super_admin';
    }

    /** 当前节点是否允许我转交（节点 transfer.enabled + 角色名单 / 超管） */
    function canTransfer(task, inst) {
        if (!task || !inst) return false;
        var snap = snapshotOf(inst);
        var nodes = snap && Array.isArray(snap.nodes) ? snap.nodes : [];
        var node = nodes.filter(function (n) { return String(n.id) === String(task.nodeKey); })[0];
        if (!node) return false;
        var cfg = node.transfer || {};
        if (!cfg.enabled) return false;
        var role = (session() || {}).role;
        if (role === 'super_admin') return true;
        return Array.isArray(cfg.roles) && cfg.roles.indexOf(role) >= 0;
    }

    /* ============================== 审批动作 ============================== */

    function openApprove(taskId) {
        P().openModal({
            title: '同意审批',
            body: '<div class="apv-hint">确认同意当前审批节点？通过后流程将自动进入下一环节。</div>' +
                '<div class="apv-field"><label for="apvActComment">审批意见（可选）</label>' +
                '<textarea class="apv-input" id="apvActComment" rows="3" maxlength="500" placeholder="例如：情况属实，同意"></textarea></div>',
            okText: '确认同意',
            okClass: 'apv-btn-ok',
            onOk: async function () {
                try {
                    var r = await P().api().post('/v1/approval/tasks/' + encodeURIComponent(taskId) + '/approve',
                        { comment: readVal('apvActComment') }, { showErrorToast: false });
                    // 业务对象已终止（预约取消/删除）时后端只收尾实例，不会真的“通过”，
                    // 这里必须如实告知，否则用户会以为预约已被确认
                    if (r && r.bizSkipped) {
                        toast('审批已终止：' + (r.message || '业务对象状态已变更'), 'info');
                    } else {
                        toast('已同意，流程已推进', 'success');
                    }
                    closeDrawer();
                    refreshAll();
                } catch (e) {
                    toast('操作失败：' + errText(e), 'error');
                    return false;
                }
            }
        });
    }

    function openReject(taskId) {
        P().openModal({
            title: '驳回审批',
            body: '<div class="apv-hint">驳回后本次审批将结束，请填写驳回原因告知发起人。</div>' +
                '<div class="apv-field"><label for="apvActComment">驳回原因（必填）</label>' +
                '<textarea class="apv-input" id="apvActComment" rows="3" maxlength="500" placeholder="请说明驳回原因"></textarea></div>',
            okText: '确认驳回',
            okClass: 'apv-btn-danger',
            onOk: async function () {
                var comment = readVal('apvActComment');
                if (!comment) { toast('请填写驳回原因', 'error'); return false; }
                try {
                    await P().api().post('/v1/approval/tasks/' + encodeURIComponent(taskId) + '/reject',
                        { comment: comment }, { showErrorToast: false });
                    toast('已驳回', 'success');
                    closeDrawer();
                    refreshAll();
                } catch (e) {
                    toast('操作失败：' + errText(e), 'error');
                    return false;
                }
            }
        });
    }

    async function openTransfer(taskId) {
        var targets = [];
        try {
            var env = await P().fetchEnvelope('/v1/accounts', { status: 'active', page: 1, pageSize: 100 });
            targets = (Array.isArray(env.data) ? env.data : []).filter(function (a) {
                return a && a.id && myIds().indexOf(String(a.id)) < 0;
            });
        } catch (e) {
            toast('转交目标加载失败：' + errText(e), 'error');
            return;
        }
        var options = targets.map(function (a) {
            return '<option value="' + esc(a.id) + '">' +
                esc((a.realName || a.username || a.id) + ' · ' + (ROLE_LABEL[a.role] || a.role || '')) +
                '</option>';
        }).join('');
        if (!options) options = '<option value="">暂无可转交账号</option>';

        P().openModal({
            title: '转交审批',
            body: '<div class="apv-hint">转交后该待办将由目标账号处理，你不再收到此任务。</div>' +
                '<div class="apv-field"><label for="apvTransferTo">转交给</label>' +
                '<select class="apv-input" id="apvTransferTo">' + options + '</select></div>' +
                '<div class="apv-field"><label for="apvActComment">转交说明（可选）</label>' +
                '<textarea class="apv-input" id="apvActComment" rows="2" maxlength="500" placeholder="例如：请协助处理"></textarea></div>',
            okText: '确认转交',
            onOk: async function () {
                var to = readVal('apvTransferTo');
                if (!to) { toast('请选择转交目标', 'error'); return false; }
                try {
                    await P().api().post('/v1/approval/tasks/' + encodeURIComponent(taskId) + '/transfer',
                        { toUserId: to, comment: readVal('apvActComment') }, { showErrorToast: false });
                    toast('已转交', 'success');
                    closeDrawer();
                    refreshAll();
                } catch (e) {
                    toast('操作失败：' + errText(e), 'error');
                    return false;
                }
            }
        });
    }

    function openWithdraw(instId) {
        P().openModal({
            title: '撤回申请',
            body: '<div class="apv-hint">撤回后将终止本次审批，待办任务会被关闭。</div>' +
                '<div class="apv-field"><label for="apvActComment">撤回原因（可选）</label>' +
                '<textarea class="apv-input" id="apvActComment" rows="3" maxlength="500" placeholder="请说明撤回原因"></textarea></div>',
            okText: '确认撤回',
            okClass: 'apv-btn-danger',
            onOk: async function () {
                try {
                    await P().api().post('/v1/approval/instances/' + encodeURIComponent(instId) + '/withdraw',
                        { reason: readVal('apvActComment') }, { showErrorToast: false });
                    toast('已撤回申请', 'success');
                    closeDrawer();
                    refreshAll();
                } catch (e) {
                    toast('撤回失败：' + errText(e), 'error');
                    return false;
                }
            }
        });
    }

    /* ============================== 计数与刷新 ============================== */

    function setCount(id, n) {
        var el = $(id);
        if (!el) return;
        el.textContent = Number(n) > 0 ? String(n) : '0';
    }

    function refreshCount() {
        P().fetchEnvelope('/v1/approval/tasks', { assignee: 'me', status: 'pending', page: 1, pageSize: 1 })
            .then(function (env) {
                var n = Number(env.meta && env.meta.total);
                if (isNaN(n)) n = 0;
                setCount('countTodo', n);
                setCount('segTodoCount', n);
            })
            .catch(function () {});
    }

    function refreshAll() {
        refreshCount();
        loadTodo(state.todo.page);
        if (state.prog.loaded) loadProgress(state.prog.page);
    }

    function switchSeg(seg) {
        state.seg = seg;
        var btns = document.querySelectorAll('#centerSeg [data-center]');
        for (var i = 0; i < btns.length; i += 1) {
            var on = btns[i].getAttribute('data-center') === seg;
            btns[i].classList.toggle('active', on);
            btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
        }
        var todo = $('centerTodo');
        var prog = $('centerProgress');
        if (todo) todo.style.display = seg === 'todo' ? '' : 'none';
        if (prog) prog.style.display = seg === 'progress' ? '' : 'none';
        if (seg === 'progress' && !state.prog.loaded) loadProgress(1);
    }

    /* ============================== 事件绑定 ============================== */

    function bind() {
        var seg = $('centerSeg');
        if (seg) {
            seg.addEventListener('click', function (ev) {
                var btn = ev.target && ev.target.closest ? ev.target.closest('[data-center]') : null;
                if (btn) switchSeg(btn.getAttribute('data-center'));
            });
        }

        var refresh = $('btnCenterRefresh');
        if (refresh) {
            refresh.addEventListener('click', function () {
                refreshAll();
                toast('已刷新', 'info');
            });
        }

        var todoList = $('todoList');
        if (todoList) {
            todoList.addEventListener('click', function (ev) {
                var actBtn = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
                if (actBtn) {
                    ev.stopPropagation();
                    var act = actBtn.getAttribute('data-act');
                    var taskId = actBtn.getAttribute('data-task-id');
                    if (act === 'approve') { openApprove(taskId); return; }
                    if (act === 'reject') { openReject(taskId); return; }
                    if (act === 'transfer') { openTransfer(taskId); return; }
                }
                var row = ev.target && ev.target.closest ? ev.target.closest('[data-task-id][data-inst-id]') : null;
                if (row) openDrawer(row.getAttribute('data-inst-id'), row.getAttribute('data-task-id'));
            });
            todoList.addEventListener('keydown', function (ev) {
                if (ev.key !== 'Enter' && ev.key !== ' ') return;
                if (ev.target && ev.target.closest && ev.target.closest('button')) return;
                var row = ev.target && ev.target.closest ? ev.target.closest('[data-task-id][data-inst-id]') : null;
                if (!row) return;
                ev.preventDefault();
                openDrawer(row.getAttribute('data-inst-id'), row.getAttribute('data-task-id'));
            });
        }

        var progList = $('progList');
        if (progList) {
            progList.addEventListener('click', function (ev) {
                var row = ev.target && ev.target.closest ? ev.target.closest('[data-inst-id]') : null;
                if (row) openDrawer(row.getAttribute('data-inst-id'), null);
            });
            progList.addEventListener('keydown', function (ev) {
                if (ev.key !== 'Enter' && ev.key !== ' ') return;
                if (ev.target && ev.target.closest && ev.target.closest('button')) return;
                var row = ev.target && ev.target.closest ? ev.target.closest('[data-inst-id]') : null;
                if (!row) return;
                ev.preventDefault();
                openDrawer(row.getAttribute('data-inst-id'), null);
            });
        }

        var query = $('btnProgQuery');
        if (query) {
            query.addEventListener('click', function () {
                var p = state.prog;
                p.status = readVal('progStatus');
                p.bizType = readVal('progBizType');
                p.bizId = readVal('progBizId');
                loadProgress(1);
            });
        }
        ['progStatus', 'progBizType', 'progBizId'].forEach(function (id) {
            var el = $(id);
            if (el) {
                el.addEventListener('keydown', function (ev) {
                    if (ev.key === 'Enter' && $('btnProgQuery')) $('btnProgQuery').click();
                });
                if (id === 'progStatus') {
                    el.addEventListener('change', function () { if ($('btnProgQuery')) $('btnProgQuery').click(); });
                }
            }
        });

        var closeBtn = $('apvDrawerClose');
        if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
        var mask = $('apvDrawerMask');
        if (mask) mask.addEventListener('click', closeDrawer);

        var foot = $('apvDrawerFoot');
        if (foot) {
            foot.addEventListener('click', function (ev) {
                var btn = ev.target && ev.target.closest ? ev.target.closest('[data-drawer-act]') : null;
                if (!btn) return;
                var act = btn.getAttribute('data-drawer-act');
                var inst = state.drawer.inst;
                if (!inst) return;
                var myTask = findMyTask(inst, state.drawer.taskId);
                if (act === 'approve' && myTask) { openApprove(myTask.id); return; }
                if (act === 'reject' && myTask) { openReject(myTask.id); return; }
                if (act === 'transfer' && myTask) { openTransfer(myTask.id); return; }
                if (act === 'withdraw') { openWithdraw(inst.id); return; }
            });
        }

        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && state.drawer.open) closeDrawer();
        });

        document.addEventListener('apv:tabchange', function (ev) {
            if (!ev || ev.detail !== 'center') return;
            refreshCount();
            if (!state.todo.rows.length && !state.todo.loading) loadTodo(1);
        });
    }

    /* ============================== 消息直达定位 ============================== */

    function injectFocusStyle() {
        if (document.getElementById('apvFocusStyle')) return;
        var st = document.createElement('style');
        st.id = 'apvFocusStyle';
        st.textContent = '.apv-row-focus{outline:2px solid #d4af37;outline-offset:2px;background:#fff8e1 !important;transition:background .2s;}';
        document.head.appendChild(st);
    }

    function highlightRow(row) {
        if (!row) return;
        injectFocusStyle();
        row.classList.add('apv-row-focus');
        try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { try { row.scrollIntoView(); } catch (__) {} }
        setTimeout(function () { row.classList.remove('apv-row-focus'); }, 6000);
    }

    function cleanUrl() {
        try { window.history.replaceState(null, '', window.location.pathname); } catch (_) {}
    }

    /**
     * 消息点击后定位：先在「待我审批」按 taskId / instanceId 命中并打开抽屉；
     * 未命中则在约 10 秒后切到「审批进度」按 instanceId 继续定位。
     */
    function focusTarget(opts) {
        opts = opts || {};
        var instId = String(opts.instanceId || '');
        var taskId = String(opts.taskId || '');
        var bizType = String(opts.bizType || '');
        var bizId = String(opts.bizId || '');
        if (!instId && !bizId) return false;
        switchSeg('todo');
        var tries = 0;
        var switched = false;
        function scan() {
            tries += 1;
            var rows = document.querySelectorAll('#todoList [data-inst-id]');
            for (var i = 0; i < rows.length; i += 1) {
                var r = rows[i];
                var hitTask = taskId && r.getAttribute('data-task-id') === taskId;
                var hitInst = instId && r.getAttribute('data-inst-id') === instId;
                if (hitTask || hitInst) {
                    highlightRow(r);
                    openDrawer(instId || r.getAttribute('data-inst-id'), taskId || r.getAttribute('data-task-id'));
                    cleanUrl();
                    return;
                }
            }
            if (!switched && tries >= 20) {
                switched = true;
                state.prog.status = '';
                state.prog.bizType = bizType;
                state.prog.bizId = bizId;
                switchSeg('progress');
                loadProgress(1);
            }
            if (switched && instId) {
                var pr = document.querySelectorAll('#progList [data-inst-id]');
                for (var j = 0; j < pr.length; j += 1) {
                    if (pr[j].getAttribute('data-inst-id') === instId) {
                        highlightRow(pr[j]);
                        openDrawer(instId, null);
                        cleanUrl();
                        return;
                    }
                }
            }
            if (tries < 40) setTimeout(scan, 500);
        }
        setTimeout(scan, 200);
        return true;
    }

    window.ApprovalCenterFocus = focusTarget;

    /* ============================== 初始化 ============================== */

    function init() {
        if (!$('pane-center')) return;
        bind();
        refreshCount();
        loadTodo(1);

        // 支持从消息通知直达：approval.html?instanceId=..&taskId=..&bizType=..&bizId=..
        try {
            var qs = new URLSearchParams(window.location.search || '');
            var inst = qs.get('instanceId') || qs.get('inst') || '';
            var task = qs.get('taskId') || '';
            var bizType = qs.get('bizType') || '';
            var bizId = qs.get('bizId') || '';
            if (inst || bizId) {
                focusTarget({ instanceId: inst, taskId: task, bizType: bizType, bizId: bizId });
            }
        } catch (_) {}

        state.timer = setInterval(function () {
            if (document.hidden) return;
            refreshCount();
        }, 60 * 1000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
