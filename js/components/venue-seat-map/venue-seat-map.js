/* ==========================================================================
 * VenueSeatMap · 真实场馆座位席模拟组件（零依赖，可直接运行）
 * --------------------------------------------------------------------------
 * 用法：
 *   const map = new VenueSeatMap(document.getElementById('seatMap'), venueData, {
 *     rules: { maxSelect: 4, contiguous: true, sameSectionOnly: true, allowedSections: null },
 *     onSelect: seats => {},
 *     onConfirm: (seats, total) => {}
 *   });
 *
 * 数据结构（单位：厘米，viewBox 与真实尺寸 1:1）：
 * {
 *   meta: { name, width, depth, unit:'cm' },
 *   stage: { x, y, width, height, label },
 *   aisles: [{ x, y, width, height, label, vertical }],
 *   steps:  [{ x, y, width, height, label, count }],
 *   statusMap: { 'a-r0-c2': 'sold' | 'held' | 'disabled' },
 *   orderMap:  { 'a-r0-c2': { orderNo, customerName, paidAt } },
 *   sections: [{
 *     id, name, kind:'vip'|'normal'|'balcony', color, price,
 *     x, y, rowCount, seatsPerRow, seatW, seatH, seatGap, rowGap, bow,
 *     aisleAfter: [6], aisleGap: 30,
 *     numbering: 'seq' | 'center',
 *     rowLabelType: 'letter' | 'number'
 *   }]
 * }
 * ========================================================================== */
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var STATUS_TEXT = {
    available: '可选',
    selected: '已选',
    sold: '已售',
    held: '锁定中',
    disabled: '不可用'
  };

  function el(tag, attrs, text) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] !== undefined && attrs[k] !== null) node.setAttribute(k, attrs[k]);
      });
    }
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function rowLabel(index, type) {
    if (type === 'number') return String(index + 1);
    var label = '';
    var n = index;
    do {
      label = String.fromCharCode(65 + (n % 26)) + label;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return label;
  }

  function seatNo(col, total, numbering) {
    if (numbering !== 'center') return col + 1;
    var mid = Math.floor(total / 2);
    return col < mid ? (mid - 1 - col) * 2 + 1 : (col - mid) * 2 + 2;
  }

  function VenueSeatMap(root, data, options) {
    if (!root) throw new Error('VenueSeatMap: 缺少挂载容器');
    if (!data || !Array.isArray(data.sections)) throw new Error('VenueSeatMap: 数据缺少 sections');
    this.root = root;
    this.data = data;
    this.options = options || {};
    this.rules = Object.assign(
      { maxSelect: 4, contiguous: true, sameSectionOnly: true, allowedSections: null },
      this.options.rules || {}
    );
    this.seats = [];
    this.seatMap = {};
    this.selected = [];
    this.currentId = null;
    this.toastTimer = null;
    this._buildSeats();
    this._render();
    this._bind();
  }

  /* ------------------------------ 座位生成 ------------------------------ */
  VenueSeatMap.prototype._buildSeats = function () {
    var self = this;
    var statusMap = this.data.statusMap || {};
    var orderMap = this.data.orderMap || {};
    this.seats = [];
    this.seatMap = {};
    this.data.sections.forEach(function (sec) {
      sec._rows = [];
      for (var r = 0; r < sec.rowCount; r += 1) {
        var customRowLabel = Array.isArray(sec.rowLabels) && sec.rowLabels[r] != null
          ? String(sec.rowLabels[r])
          : rowLabel(r, sec.rowLabelType);
        var row = { index: r, label: customRowLabel, seats: [] };
        var extra = 0;
        for (var c = 0; c < sec.seatsPerRow; c += 1) {
          if (Array.isArray(sec.aisleAfter) && sec.aisleAfter.indexOf(c) >= 0) extra += 1;
          var id = sec.id + '-r' + r + '-c' + c;
          var bow = Number(sec.bow || 0);
          var half = (sec.seatsPerRow - 1) / 2 || 1;
          var bowY = bow * Math.pow((c - half) / half, 2);
          var customNo = Array.isArray(sec.seatNoRows) && Array.isArray(sec.seatNoRows[r]) && sec.seatNoRows[r][c] != null
            ? sec.seatNoRows[r][c]
            : Array.isArray(sec.seatNos) && sec.seatNos[c] != null
              ? sec.seatNos[c]
              : seatNo(c, sec.seatsPerRow, sec.numbering);
          var customPrice = self.data.priceMap && self.data.priceMap[id] != null
            ? Number(self.data.priceMap[id])
            : Number(sec.price || 0);
          var seat = {
            id: id,
            sectionId: sec.id,
            sectionName: sec.name,
            kind: sec.kind || 'normal',
            rowIndex: r,
            rowLabel: row.label,
            col: c,
            no: customNo,
            price: customPrice,
            status: statusMap[id] || 'available',
            order: orderMap[id] || null,
            x: sec.x + c * (sec.seatW + sec.seatGap) + extra * (Number(sec.aisleGap) || 30),
            y: sec.y + r * (sec.seatH + sec.rowGap) + bowY,
            w: sec.seatW,
            h: sec.seatH
          };
          row.seats.push(seat);
          self.seats.push(seat);
          self.seatMap[id] = seat;
        }
        sec._rows.push(row);
      }
    });
  };

  /* ------------------------------ 渲染骨架 ------------------------------ */
  VenueSeatMap.prototype._render = function () {
    var d = this.data;
    var meta = d.meta || {};
    var width = Number(meta.width || 2400);
    var depth = Number(meta.depth || 1800);
    this.root.className = 'vsm-app';
    this.root.innerHTML =
      '<section class="vsm-main">' +
      '  <div class="vsm-head">' +
      '    <div><div class="vsm-title">' + this._esc(meta.name || '场馆座位图') + '</div>' +
      '      <div class="vsm-sub">1:1 比例 · 场馆尺寸 ' + (width / 100).toFixed(1) + 'm × ' + (depth / 100).toFixed(1) + 'm · 单位 cm</div></div>' +
      (this.options.viewMode ? '' :
      '    <div class="vsm-head-actions">' +
      '      <button type="button" class="vsm-btn" data-vsm="clear">清空已选</button>' +
      '      <button type="button" class="vsm-btn is-primary" data-vsm="confirm">确认选座</button>' +
      '    </div>') +
      '  </div>' +
      '  <div class="vsm-canvas"><svg role="group" aria-label="场馆座位图" viewBox="0 0 ' + width + ' ' + depth + '"></svg></div>' +
      '  <div class="vsm-legend">' +
      '    <span class="vsm-legend-item"><i class="vsm-dot available"></i>普通可选</span>' +
      '    <span class="vsm-legend-item"><i class="vsm-dot vip"></i>贵宾区可选</span>' +
      '    <span class="vsm-legend-item"><i class="vsm-dot selected"></i>已选</span>' +
      '    <span class="vsm-legend-item"><i class="vsm-dot sold"></i>已售</span>' +
      '    <span class="vsm-legend-item"><i class="vsm-dot held"></i>锁定中</span>' +
      '    <span class="vsm-legend-item"><i class="vsm-dot disabled"></i>不可用</span>' +
      '  </div>' +
      '</section>' +
      '<aside class="vsm-panel">' +
      '  <div class="vsm-card"><div class="vsm-card-head">座位详情</div><div class="vsm-card-body" data-vsm="detail">' +
      '    <div class="vsm-detail-empty">点击图中座位查看区域、排号、座号、票种与价格；可选座位点击即可加入订单。</div></div></div>' +
      (this.options.viewMode ? '' :
      '  <div class="vsm-card"><div class="vsm-card-head"><span>已选座位</span><span data-vsm="count">0</span></div>' +
      '    <div class="vsm-card-body"><div class="vsm-selected-list" data-vsm="list">' +
      '      <div class="vsm-detail-empty">尚未选择座位</div></div>' +
      '      <div class="vsm-total"><span>合计</span><b data-vsm="total">¥0</b></div>' +
      '      <div class="vsm-rule-hint" data-vsm="hint"></div>' +
      '    </div></div>') +
      '</aside>' +
      '<div class="vsm-tip" data-vsm="tip"></div>' +
      '<div class="vsm-toast" data-vsm="toast"></div>';

    this.svg = this.root.querySelector('svg');
    this.tip = this.root.querySelector('[data-vsm="tip"]');
    this.toastEl = this.root.querySelector('[data-vsm="toast"]');
    this.detailEl = this.root.querySelector('[data-vsm="detail"]');
    this.listEl = this.root.querySelector('[data-vsm="list"]');
    this.countEl = this.root.querySelector('[data-vsm="count"]');
    this.totalEl = this.root.querySelector('[data-vsm="total"]');
    this.hintEl = this.root.querySelector('[data-vsm="hint"]');

    this._drawFloor(width, depth);
    this._drawStage();
    this._drawAisles();
    this._drawSteps();
    this._drawSections();
    this._drawSeats();
    this._drawDimensions(width, depth);
    this._renderPanel();
  };

  VenueSeatMap.prototype._esc = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  };

  /* ------------------------------ 场馆图形 ------------------------------ */
  VenueSeatMap.prototype._drawFloor = function (w, h) {
    this.svg.appendChild(
      el('rect', { x: 0, y: 0, width: w, height: h, fill: '#fbfaf7', rx: 8 })
    );
    // 场地外框
    this.svg.appendChild(
      el('rect', { x: 26, y: 26, width: w - 52, height: h - 52, fill: 'none', stroke: '#e7e0d4', 'stroke-width': 3, rx: 6 })
    );
  };

  VenueSeatMap.prototype._drawStage = function () {
    var s = this.data.stage;
    if (!s) return;
    var g = el('g', {});
    var grad = el('linearGradient', { id: 'vsmStageGrad', x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(el('stop', { offset: '0%', 'stop-color': '#7f1d1d' }));
    grad.appendChild(el('stop', { offset: '100%', 'stop-color': '#450a0a' }));
    var defs = el('defs', {});
    defs.appendChild(grad);
    this.svg.appendChild(defs);
    g.appendChild(
      el('rect', {
        x: s.x, y: s.y, width: s.width, height: s.height,
        rx: 10, fill: 'url(#vsmStageGrad)', stroke: '#3f0a0a', 'stroke-width': 3
      })
    );
    g.appendChild(
      el('text', {
        x: s.x + s.width / 2, y: s.y + s.height / 2 + 16,
        'text-anchor': 'middle', class: 'vsm-svg-stage'
      }, s.label || '舞 台')
    );
    // 台唇高光线
    g.appendChild(
      el('line', {
        x1: s.x + 24, y1: s.y + s.height + 8, x2: s.x + s.width - 24, y2: s.y + s.height + 8,
        stroke: '#d4af37', 'stroke-width': 5, 'stroke-linecap': 'round', opacity: '.75'
      })
    );
    this.svg.appendChild(g);
  };

  VenueSeatMap.prototype._drawAisles = function () {
    var self = this;
    (this.data.aisles || []).forEach(function (a) {
      var g = el('g', {});
      g.appendChild(
        el('rect', {
          x: a.x, y: a.y, width: a.width, height: a.height,
          fill: '#eef2f7', stroke: '#d7dee8', 'stroke-width': 2, rx: 8
        })
      );
      // 通道虚线箭头
      var cx = a.x + a.width / 2;
      var cy = a.y + a.height / 2;
      if (a.vertical) {
        g.appendChild(el('line', { x1: cx, y1: a.y + 16, x2: cx, y2: a.y + a.height - 16, stroke: '#b7c2d0', 'stroke-width': 3, 'stroke-dasharray': '10 10' }));
        g.appendChild(el('text', { x: cx, y: a.y + 34, 'text-anchor': 'middle', class: 'vsm-svg-tiny', transform: 'rotate(-90 ' + cx + ' ' + cy + ')' }, a.label || '通道'));
      } else {
        g.appendChild(el('line', { x1: a.x + 16, y1: cy, x2: a.x + a.width - 16, y2: cy, stroke: '#b7c2d0', 'stroke-width': 3, 'stroke-dasharray': '10 10' }));
        g.appendChild(el('text', { x: cx, y: cy - 10, 'text-anchor': 'middle', class: 'vsm-svg-tiny' }, a.label || '通道'));
      }
      self.svg.appendChild(g);
    });
  };

  VenueSeatMap.prototype._drawSteps = function () {
    var self = this;
    (this.data.steps || []).forEach(function (s) {
      var g = el('g', {});
      g.appendChild(el('rect', { x: s.x, y: s.y, width: s.width, height: s.height, fill: '#f8f5ef', stroke: '#d9d0c0', 'stroke-width': 2, rx: 6 }));
      var count = Number(s.count || 6);
      for (var i = 1; i < count; i += 1) {
        g.appendChild(
          el('line', {
            x1: s.x + 6, y1: s.y + (s.height / count) * i,
            x2: s.x + s.width - 6, y2: s.y + (s.height / count) * i,
            stroke: '#ddd3c4', 'stroke-width': 2
          })
        );
      }
      g.appendChild(el('text', { x: s.x + s.width / 2, y: s.y - 10, 'text-anchor': 'middle', class: 'vsm-svg-tiny' }, s.label || '台阶'));
      self.svg.appendChild(g);
    });
  };

  VenueSeatMap.prototype._drawSections = function () {
    var self = this;
    this.data.sections.forEach(function (sec) {
      var rows = sec._rows;
      if (!rows.length) return;
      var first = rows[0].seats[0];
      var last = rows[0].seats[rows[0].seats.length - 1];
      var lastRow = rows[rows.length - 1].seats[0];
      var pad = 16;
      var minX = Math.min.apply(null, rows[0].seats.map(function (s) { return s.x; })) - pad;
      var maxX = Math.max.apply(null, rows[0].seats.map(function (s) { return s.x + s.w; })) + pad;
      var minY = first.y - pad;
      var maxY = lastRow.y + lastRow.h + pad;
      var color = sec.color || (sec.kind === 'vip' ? '#f59e0b' : '#3b82f6');

      self.svg.appendChild(
        el('rect', {
          x: minX, y: minY, width: maxX - minX, height: maxY - minY,
          rx: 12, fill: color, 'fill-opacity': '.06', stroke: color, 'stroke-opacity': '.22', 'stroke-width': 2
        })
      );
      self.svg.appendChild(
        el('rect', { x: minX, y: minY, width: maxX - minX, height: 5, rx: 2.5, fill: color, opacity: '.55' })
      );
      self.svg.appendChild(
        el('text', {
          x: (minX + maxX) / 2, y: minY - 16, 'text-anchor': 'middle', class: 'vsm-svg-label-strong'
        }, sec.name + ' · ¥' + sec.price)
      );
      // 排号标签
      rows.forEach(function (row) {
        var firstSeat = row.seats[0];
        self.svg.appendChild(
          el('text', {
            x: firstSeat.x - 22, y: firstSeat.y + firstSeat.h / 2 + 6,
            'text-anchor': 'end', class: 'vsm-svg-label'
          }, row.label + '排')
        );
      });
      // 区域类型角标
      var kindText = sec.kind === 'vip' ? '贵宾区' : sec.kind === 'balcony' ? '楼座' : '普通区';
      self.svg.appendChild(
        el('text', {
          x: minX + 8, y: maxY - 6, class: 'vsm-svg-tiny'
        }, kindText)
      );
      // 保持 last 变量被使用（兼容静态检查）
      void last;
    });
  };

  VenueSeatMap.prototype._drawSeats = function () {
    var self = this;
    this.seats.forEach(function (seat) {
      var g = el('g', {
        class: 'vsm-seat is-' + seat.status + ' is-' + seat.kind,
        'data-seat': seat.id,
        tabindex: seat.status === 'available' ? '0' : '-1',
        role: 'button',
        'aria-label': seat.sectionName + ' ' + seat.rowLabel + '排' + seat.no + '号（' + (STATUS_TEXT[seat.status] || seat.status) + '）'
      });
      var fill = seat.kind === 'vip' ? '#fde68a' : '#dbeafe';
      if (seat.status === 'sold') fill = '#cbd5e1';
      else if (seat.status === 'held') fill = '#fdba74';
      else if (seat.status === 'disabled') fill = '#e2e8f0';
      g.appendChild(el('rect', {
        x: seat.x, y: seat.y, width: seat.w, height: seat.h,
        rx: 5, fill: fill
      }));
      g.appendChild(el('text', {
        x: seat.x + seat.w / 2, y: seat.y + seat.h / 2 + 5, 'text-anchor': 'middle'
      }, seat.no));
      self.svg.appendChild(g);
      seat._el = g;
    });
  };

  VenueSeatMap.prototype._drawDimensions = function (w, h) {
    var g = el('g', {});
    // 顶部总宽标注
    g.appendChild(el('line', { x1: 26, y1: 16, x2: w - 26, y2: 16, stroke: '#cbd5e1', 'stroke-width': 2 }));
    g.appendChild(el('line', { x1: 26, y1: 10, x2: 26, y2: 24, stroke: '#cbd5e1', 'stroke-width': 2 }));
    g.appendChild(el('line', { x1: w - 26, y1: 10, x2: w - 26, y2: 24, stroke: '#cbd5e1', 'stroke-width': 2 }));
    g.appendChild(el('text', { x: w / 2, y: 12, 'text-anchor': 'middle', class: 'vsm-svg-dim' }, (w / 100).toFixed(1) + ' m'));
    // 左侧深度标注
    g.appendChild(el('line', { x1: 14, y1: 30, x2: 14, y2: h - 30, stroke: '#cbd5e1', 'stroke-width': 2 }));
    g.appendChild(el('text', { x: 8, y: h / 2, 'text-anchor': 'middle', class: 'vsm-svg-dim', transform: 'rotate(-90 8 ' + h / 2 + ')' }, (h / 100).toFixed(1) + ' m'));
    // 比例尺（100cm）
    var sx = w - 240;
    var sy = h - 70;
    g.appendChild(el('line', { x1: sx, y1: sy, x2: sx + 100, y2: sy, stroke: '#94a3b8', 'stroke-width': 4 }));
    g.appendChild(el('line', { x1: sx, y1: sy - 7, x2: sx, y2: sy + 7, stroke: '#94a3b8', 'stroke-width': 2 }));
    g.appendChild(el('line', { x1: sx + 100, y1: sy - 7, x2: sx + 100, y2: sy + 7, stroke: '#94a3b8', 'stroke-width': 2 }));
    g.appendChild(el('text', { x: sx + 50, y: sy - 12, 'text-anchor': 'middle', class: 'vsm-svg-dim' }, '1 m'));
    this.svg.appendChild(g);
  };

  /* ------------------------------ 交互 ------------------------------ */
  VenueSeatMap.prototype._bind = function () {
    var self = this;
    var btnClear = this.root.querySelector('[data-vsm="clear"]');
    var btnConfirm = this.root.querySelector('[data-vsm="confirm"]');
    if (btnClear) btnClear.addEventListener('click', function () { self.clearSelection(); });
    if (btnConfirm) btnConfirm.addEventListener('click', function () { self._confirm(); });

    this.svg.addEventListener('click', function (e) {
      var node = e.target.closest ? e.target.closest('.vsm-seat') : null;
      if (!node) return;
      self._onSeatClick(node.getAttribute('data-seat'));
    });
    this.svg.addEventListener('mouseover', function (e) {
      var node = e.target.closest ? e.target.closest('.vsm-seat') : null;
      if (!node) return;
      self._showTip(node.getAttribute('data-seat'), e);
    });
    this.svg.addEventListener('mousemove', function (e) {
      if (self.tip.classList.contains('show')) self._moveTip(e);
    });
    this.svg.addEventListener('mouseout', function (e) {
      var node = e.target.closest ? e.target.closest('.vsm-seat') : null;
      if (node) self._hideTip();
    });
    this.svg.addEventListener('keydown', function (e) {
      var node = e.target.closest ? e.target.closest('.vsm-seat') : null;
      if (!node) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        self._onSeatClick(node.getAttribute('data-seat'));
      }
    });
  };

  VenueSeatMap.prototype._showTip = function (id, e) {
    var s = this.seatMap[id];
    if (!s) return;
    var lines = [
      '<b>' + this._esc(s.sectionName) + ' · ' + this._esc(s.rowLabel) + '排' + this._esc(s.no) + '号</b>',
      '状态：' + (STATUS_TEXT[s.status] || s.status),
      '价格：¥' + s.price
    ];
    if (s.order) lines.push('订单：' + this._esc(s.order.orderNo || '—'));
    this.tip.innerHTML = lines.join('<br>');
    this.tip.classList.add('show');
    this._moveTip(e);
  };
  VenueSeatMap.prototype._moveTip = function (e) {
    var pad = 14;
    var x = e.clientX + pad;
    var y = e.clientY + pad;
    var rect = this.tip.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - 8) x = e.clientX - rect.width - pad;
    if (y + rect.height > window.innerHeight - 8) y = e.clientY - rect.height - pad;
    this.tip.style.left = x + 'px';
    this.tip.style.top = y + 'px';
  };
  VenueSeatMap.prototype._hideTip = function () { this.tip.classList.remove('show'); };

  VenueSeatMap.prototype._onSeatClick = function (id) {
    var seat = this.seatMap[id];
    if (!seat) return;
    this.currentId = id;
    if (this.options.viewMode) {
      this._renderPanel();
      return;
    }
    if (seat.status === 'sold') {
      this._toast('该座位已售出' + (seat.order && seat.order.orderNo ? '（订单 ' + seat.order.orderNo + '）' : ''));
    } else if (seat.status === 'held') {
      this._toast('该座位已被其他用户锁定，请稍后重试');
    } else if (seat.status === 'disabled') {
      this._toast('该座位不可用（设备/视线遮挡）');
    } else {
      this._toggleSeat(seat);
    }
    this._renderPanel();
  };

  VenueSeatMap.prototype._toggleSeat = function (seat) {
    var idx = this.selected.indexOf(seat.id);
    if (idx >= 0) {
      this.selected.splice(idx, 1);
      this._applySeatClass(seat);
      return true;
    }
    var check = this._validateSelection(seat);
    if (!check.ok) {
      this._toast(check.reason, 'error');
      return false;
    }
    this.selected.push(seat.id);
    this._applySeatClass(seat);
    return true;
  };

  /** 真实选座规则：区域限制、同区同排、连续座位、最大数量 */
  VenueSeatMap.prototype._validateSelection = function (seat) {
    var rules = this.rules;
    var chosen = this.selected.map(function (id) { return this.seatMap[id]; }, this).filter(Boolean);
    if (rules.allowedSections && rules.allowedSections.length && rules.allowedSections.indexOf(seat.sectionId) < 0) {
      return { ok: false, reason: '当前订单仅可选择：' + rules.allowedSections.join(' / ') };
    }
    if (rules.maxSelect && chosen.length + 1 > rules.maxSelect) {
      return { ok: false, reason: '最多可选择 ' + rules.maxSelect + ' 个座位' };
    }
    if (rules.sameSectionOnly) {
      var diff = chosen.filter(function (s) { return s.sectionId !== seat.sectionId; });
      if (diff.length) return { ok: false, reason: '不同区域不能混选，请先清空已选座位' };
    }
    if (rules.contiguous) {
      var sameRow = chosen.filter(function (s) {
        return s.sectionId === seat.sectionId && s.rowIndex === seat.rowIndex;
      });
      if (chosen.length && sameRow.length !== chosen.length) {
        return { ok: false, reason: '连续选座需在同一排，请先清空其他排的座位' };
      }
      var cols = sameRow.map(function (s) { return s.col; }).concat(seat.col).sort(function (a, b) { return a - b; });
      for (var i = 1; i < cols.length; i += 1) {
        if (cols[i] - cols[i - 1] !== 1) {
          return { ok: false, reason: '所选座位必须相邻连续（当前规则：同排连续）' };
        }
      }
    }
    return { ok: true };
  };

  VenueSeatMap.prototype._applySeatClass = function (seat) {
    if (!seat._el) return;
    var on = this.selected.indexOf(seat.id) >= 0;
    seat._el.setAttribute('class', 'vsm-seat is-' + (on ? 'selected' : seat.status) + ' is-' + seat.kind);
  };

  VenueSeatMap.prototype._renderPanel = function () {
    var self = this;
    // 详情
    if (this.currentId && this.seatMap[this.currentId]) {
      var s = this.seatMap[this.currentId];
      var status = this.selected.indexOf(s.id) >= 0 ? 'selected' : s.status;
      var html =
        '<div class="vsm-kv"><span>区域</span><span>' + this._esc(s.sectionName) + '</span></div>' +
        '<div class="vsm-kv"><span>排号 / 座号</span><span>' + this._esc(s.rowLabel) + ' 排 ' + this._esc(s.no) + ' 号</span></div>' +
        '<div class="vsm-kv"><span>座席类型</span><span>' + (s.kind === 'vip' ? '贵宾席' : s.kind === 'balcony' ? '楼座席' : '普通席') + '</span></div>' +
        '<div class="vsm-kv"><span>价格</span><span>¥' + s.price + '</span></div>' +
        '<div class="vsm-kv"><span>状态</span><span class="vsm-badge ' + status + '">' + (STATUS_TEXT[status] || status) + '</span></div>';
      if (s.order) {
        html += '<div class="vsm-kv"><span>关联订单</span><span>' + this._esc(s.order.orderNo || '—') + '</span></div>';
        if (s.order.customerName) html += '<div class="vsm-kv"><span>购票人</span><span>' + this._esc(s.order.customerName) + '</span></div>';
        if (s.order.phoneMasked) html += '<div class="vsm-kv"><span>手机号</span><span>' + this._esc(s.order.phoneMasked) + '</span></div>';
        if (s.order.paidAmount != null) html += '<div class="vsm-kv"><span>实付金额</span><span>¥' + Number(s.order.paidAmount).toLocaleString('zh-CN') + '</span></div>';
        if (s.order.status) html += '<div class="vsm-kv"><span>订单状态</span><span>' + this._esc(s.order.status) + '</span></div>';
      }
      this.detailEl.innerHTML = html;
    } else {
      this.detailEl.innerHTML = '<div class="vsm-detail-empty">点击图中座位查看区域、排号、座号、票种与价格；可选座位点击即可加入订单。</div>';
    }

    if (!this.listEl) return; // 只读模式无已选面板

    // 已选列表
    var seats = this.selected.map(function (id) { return self.seatMap[id]; }).filter(Boolean);
    var total = seats.reduce(function (sum, s) { return sum + s.price; }, 0);
    this.countEl.textContent = seats.length + ' 个';
    this.totalEl.textContent = '¥' + total.toLocaleString('zh-CN');
    if (!seats.length) {
      this.listEl.innerHTML = '<div class="vsm-detail-empty">尚未选择座位</div>';
    } else {
      this.listEl.innerHTML = seats.map(function (s) {
        return '<div class="vsm-selected-item"><span><b>' + self._esc(s.sectionName) + '</b> ' +
          self._esc(s.rowLabel) + '排' + self._esc(s.no) + '号 · ¥' + s.price + '</span>' +
          '<button type="button" data-remove="' + self._esc(s.id) + '" aria-label="移除">✕</button></div>';
      }).join('');
      this.listEl.querySelectorAll('[data-remove]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          self._onSeatClick(btn.getAttribute('data-remove'));
        });
      });
    }

    var ruleText = [];
    if (this.rules.maxSelect) ruleText.push('最多 ' + this.rules.maxSelect + ' 座');
    if (this.rules.contiguous) ruleText.push('同排连续');
    if (this.rules.sameSectionOnly) ruleText.push('不可跨区');
    if (this.rules.allowedSections && this.rules.allowedSections.length) ruleText.push('仅限指定区域');
    this.hintEl.textContent = ruleText.length ? '选座规则：' + ruleText.join(' · ') : '';

    if (typeof this.options.onSelect === 'function') {
      this.options.onSelect(seats.slice(), total);
    }
  };

  VenueSeatMap.prototype._confirm = function () {
    var self = this;
    var seats = this.selected.map(function (id) { return self.seatMap[id]; }).filter(Boolean);
    if (!seats.length) {
      this._toast('请先选择座位', 'error');
      return;
    }
    var total = seats.reduce(function (sum, s) { return sum + s.price; }, 0);
    if (typeof this.options.onConfirm === 'function') {
      this.options.onConfirm(seats.slice(), total);
    } else {
      this._toast('已选择 ' + seats.length + ' 个座位，合计 ¥' + total.toLocaleString('zh-CN'));
    }
  };

  VenueSeatMap.prototype._toast = function (msg, type) {
    var elx = this.toastEl;
    elx.textContent = msg;
    elx.className = 'vsm-toast show' + (type === 'error' ? ' error' : '');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(function () { elx.className = 'vsm-toast'; }, 2600);
  };

  /* ------------------------------ 公开 API ------------------------------ */
  VenueSeatMap.prototype.setRules = function (rules) {
    this.rules = Object.assign({}, this.rules, rules || {});
    this._renderPanel();
  };
  VenueSeatMap.prototype.getSelection = function () {
    var self = this;
    return this.selected.map(function (id) { return self.seatMap[id]; }).filter(Boolean);
  };
  VenueSeatMap.prototype.clearSelection = function () {
    var self = this;
    this.selected.slice().forEach(function (id) {
      if (self.seatMap[id]) self._applySeatClass(self.seatMap[id]);
    });
    this.selected = [];
    this._renderPanel();
  };
  /** 后台轮询用：原地刷新座位状态、订单信息与价格，不重建 DOM */
  VenueSeatMap.prototype.updateSeatData = function (statusMap, orderMap, priceMap) {
    var self = this;
    statusMap = statusMap || {};
    orderMap = orderMap || {};
    priceMap = priceMap || {};
    Object.keys(this.seatMap).forEach(function (id) {
      var seat = self.seatMap[id];
      seat.status = statusMap[id] || 'available';
      seat.order = orderMap[id] || null;
      if (priceMap[id] != null) seat.price = Number(priceMap[id]);
      if (seat.status !== 'available' && self.selected.indexOf(id) >= 0) {
        self.selected.splice(self.selected.indexOf(id), 1);
      }
      self._applySeatClass(seat);
    });
    this._renderPanel();
  };

  VenueSeatMap.prototype.setSeatStatus = function (id, status) {
    var seat = this.seatMap[id];
    if (!seat) return;
    seat.status = status;
    this._applySeatClass(seat);
  };
  VenueSeatMap.prototype.destroy = function () {
    this.root.innerHTML = '';
    this.root.className = '';
  };

  VenueSeatMap.STATUS_TEXT = STATUS_TEXT;
  global.VenueSeatMap = VenueSeatMap;
  if (typeof module !== 'undefined' && module.exports) module.exports = VenueSeatMap;
})(typeof window !== 'undefined' ? window : globalThis);
