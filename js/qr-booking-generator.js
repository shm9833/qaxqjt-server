/**
 * 扫码预约页 · 专属二维码生成器
 * ------------------------------------------------------------------
 * 修复点：
 *   1) 原页面只有表单与按钮，没有生成逻辑，预览区长期显示一张 AI 海报，
 *      用户长按/扫码都无法识别；
 *   2) 页面底部的“死按钮兜底”脚本会把「生成/预约」类按钮当作占位按钮拦截，
 *      导致提交被改写为“暂未开通在线受理”，生成永不执行。
 * 本脚本在 DOM 就绪时绑定真实逻辑并打上 __bindDone 标记，避免被兜底脚本接管。
 */
(function () {
  if (window.__QAXQrBookingGeneratorLoaded) return
  window.__QAXQrBookingGeneratorLoaded = true

  var form = document.getElementById('qrBookingForm')
  var wrap = document.getElementById('qrBookingImgWrap')
  var linkBox = document.getElementById('qrBookingLinkBox')
  if (!form || !wrap) return

  var lastDataUrl = ''

  function valueOf(id) {
    var el = document.getElementById(id)
    return el ? String(el.value || '').trim() : ''
  }

  function buildUrl() {
    var base
    try {
      base = new URL('booking.html', location.href)
    } catch (_e) {
      base = { searchParams: new URLSearchParams(), toString: function () { return 'booking.html' } }
    }
    var sp = base.searchParams
    var pairs = [
      ['serviceType', valueOf('serviceType')],
      ['date', valueOf('date')],
      ['perfName', valueOf('perfName')],
      ['showCount', valueOf('showCount')],
      ['remark', valueOf('remark')]
    ]
    pairs.forEach(function (pair) {
      if (pair[1]) sp.set(pair[0], pair[1])
    })
    base.hash = ''
    return base.toString()
  }

  function toast(message) {
    try {
      if (window.QinApp && QinApp.Utils && QinApp.Utils.toast) {
        QinApp.Utils.toast(message, 'success', 2200)
        return
      }
    } catch (_e) {}
    var tip = document.getElementById('qaxQrGenToast')
    if (!tip) {
      tip = document.createElement('div')
      tip.id = 'qaxQrGenToast'
      tip.style.cssText =
        'position:fixed;left:50%;bottom:12%;transform:translateX(-50%);z-index:99998;' +
        'background:rgba(17,24,39,.92);color:#fff;font-size:14px;line-height:1.5;' +
        'padding:10px 18px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.3);' +
        'opacity:0;transition:opacity .2s;pointer-events:none;max-width:80vw;text-align:center;'
      document.body.appendChild(tip)
    }
    tip.textContent = message
    tip.style.opacity = '1'
    clearTimeout(tip.__timer)
    tip.__timer = setTimeout(function () {
      tip.style.opacity = '0'
    }, 2200)
  }

  function ensureBox() {
    var box = wrap.querySelector('.qr-preview-box')
    if (!box) {
      box = document.createElement('div')
      box.className = 'qr-preview-box'
      wrap.appendChild(box)
    }
    var img = box.querySelector('img')
    if (!img) {
      box.innerHTML = ''
      img = document.createElement('img')
      img.alt = '预约二维码'
      box.appendChild(img)
    }
    img.setAttribute('data-qr-recognize', '1')
    img.setAttribute('data-qr-placeholder', '0')
    return img
  }

  function render() {
    var url = buildUrl()
    if (linkBox) {
      linkBox.textContent = '🔗 ' + url
    }
    if (!window.QRCode || typeof window.QRCode.toDataURL !== 'function') {
      toast('二维码组件未加载，请刷新后重试')
      return
    }
    window.QRCode.toDataURL(url, {
      width: 640,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000ff', light: '#ffffffff' }
    })
      .then(function (dataUrl) {
        lastDataUrl = dataUrl
        var img = ensureBox()
        img.src = dataUrl
        if (window.__QAXQrRecognizeRefresh) window.__QAXQrRecognizeRefresh()
      })
      .catch(function () {
        toast('二维码生成失败，请稍后重试')
      })
  }

  function bind(btn, handler) {
    btn.__bindDone = 1
    btn.__ftDone = 1
    btn.addEventListener('click', function (e) {
      e.preventDefault()
      e.stopPropagation()
      handler()
    })
  }

  var buttons = form.querySelectorAll('[data-qr-btn]')
  for (var i = 0; i < buttons.length; i += 1) {
    var btn = buttons[i]
    var action = btn.getAttribute('data-qr-btn')
    if (action === 'gen') {
      bind(btn, function () {
        render()
        toast('专属预约二维码已更新')
      })
    } else if (action === 'copy') {
      bind(btn, function () {
        var url = buildUrl()
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(function () {
            toast('预约链接已复制')
          }).catch(function () {
            toast('链接：' + url)
          })
        } else {
          toast('链接：' + url)
        }
      })
    } else if (action === 'open') {
      bind(btn, function () {
        window.open(buildUrl(), '_blank')
      })
    } else if (action === 'download') {
      bind(btn, function () {
        if (!lastDataUrl) {
          toast('二维码尚未生成')
          return
        }
        var a = document.createElement('a')
        a.href = lastDataUrl
        a.download = '秦安县秦剧团预约二维码.png'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        toast('二维码已开始下载')
      })
    } else if (action === 'preview') {
      bind(btn, function () {
        var img = wrap.querySelector('img')
        if (img) {
          img.click()
        } else {
          toast('二维码尚未生成')
        }
      })
    }
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault()
    render()
    toast('专属预约二维码已更新')
  })

  var timer = null
  form.addEventListener('input', function () {
    clearTimeout(timer)
    timer = setTimeout(render, 350)
  })
  form.addEventListener('change', function () {
    clearTimeout(timer)
    timer = setTimeout(render, 120)
  })

  render()
})()
