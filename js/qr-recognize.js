/**
 * 前台二维码长按识别增强
 * ------------------------------------------------------------------
 * 目标：修正移动端/微信内“长按二维码无反应”的几类常见原因——
 *   1) 图片被 object-fit: cover 裁切，定位角被切掉 → 改为 contain（样式文件）；
 *   2) 卡片上的角标/遮罩盖住二维码区域，触摸命中的是遮罩 → 遮罩 pointer-events: none；
 *   3) 小程序 web-view 内部分环境不支持长按识别 → 给出明确降级操作指引；
 *   4) 二维码尺寸过小、用户不知道要长按 → 单击放大到可识别尺寸。
 *
 * 注意：本脚本只做“放大 + 指引”，不对 touchstart/touchend/contextmenu 做
 * preventDefault，避免破坏微信原生的“识别图中二维码”能力。
 */
(function () {
  if (window.__QAXQrRecognizeLoaded) return
  window.__QAXQrRecognizeLoaded = true

  var UA = navigator.userAgent || ''
  var isWeChat = /MicroMessenger/i.test(UA)
  var isMiniProgram = /miniProgram/i.test(UA) || window.__wxjs_environment === 'miniprogram'

  var SELECTOR = [
    '[data-qr-recognize="1"]',
    '.mp-entry-qr',
    '.qr-card img',
    '.qr-preview-box img',
    '.qr-modal-img'
  ].join(',')

  var STYLE_ID = 'qax-qr-recognize-style'
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return
    var css = [
      '.qax-qr-overlay{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.86);',
      'display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;',
      'box-sizing:border-box;-webkit-tap-highlight-color:transparent;}',
      '.qax-qr-overlay img{display:block;width:min(78vw,360px);height:auto;background:#fff;',
      'padding:12px;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.4);',
      '-webkit-touch-callout:default;user-select:auto;-webkit-user-select:auto;pointer-events:auto;}',
      '.qax-qr-overlay-tip{margin-top:18px;max-width:360px;color:#fff;font-size:14px;line-height:1.75;',
      'text-align:center;text-shadow:0 1px 2px rgba(0,0,0,.4);}',
      '.qax-qr-overlay-close{position:absolute;top:14px;right:16px;width:38px;height:38px;border:0;',
      'border-radius:50%;background:rgba(255,255,255,.18);color:#fff;font-size:22px;line-height:38px;',
      'text-align:center;cursor:pointer;padding:0;}',
      '.mp-entry-qr,.qr-card img,.qr-preview-box img,.qr-modal-img,img[data-qr-recognize="1"]{',
      '-webkit-touch-callout:default !important;user-select:auto !important;-webkit-user-select:auto !important;',
      'pointer-events:auto !important;}'
    ].join('')
    var style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = css
    document.head.appendChild(style)
  }

  // ---- 微信内点击小程序入口：走服务端 URL Link 直达小程序（无需公众号开放标签）----
  var MP_LINK_API = '/v1/public/miniprogram-link'
  var mpLinkPromise = null

  function getMiniProgramLink() {
    if (mpLinkPromise) return mpLinkPromise
    mpLinkPromise = new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest()
      xhr.open('GET', MP_LINK_API + '?t=' + Date.now(), true)
      xhr.timeout = 6000
      xhr.onload = function () {
        try {
          var r = JSON.parse(xhr.responseText)
          if (r && r.ok && r.data && r.data.url) return resolve(r.data.url)
        } catch (e) {}
        reject(new Error('bad response'))
      }
      xhr.onerror = function () { reject(new Error('network')) }
      xhr.ontimeout = function () { reject(new Error('timeout')) }
      xhr.send()
    })
    mpLinkPromise.catch(function () { mpLinkPromise = null })
    return mpLinkPromise
  }

  function showOpeningTip() {
    var tip = document.createElement('div')
    tip.setAttribute('role', 'status')
    tip.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:100000;' +
      'background:rgba(0,0,0,.8);color:#fff;padding:14px 22px;border-radius:10px;font-size:15px;line-height:1.5;'
    tip.textContent = '正在打开微信小程序…'
    document.body.appendChild(tip)
    return tip
  }

  // URL Link 不可用时降级：滚动到二维码区块并放大，引导长按识别
  function fallbackToQr() {
    var entry = document.getElementById('mp-entry')
    if (entry && entry.scrollIntoView) {
      entry.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    var qr = document.querySelector('.mp-entry-qr')
    if (qr && qr.tagName === 'IMG') openOverlay(qr)
  }

  function launchMiniProgram() {
    var tip = showOpeningTip()
    getMiniProgramLink().then(function (url) {
      window.location.href = url
    }).catch(function () {
      if (tip.parentNode) tip.parentNode.removeChild(tip)
      fallbackToQr()
    })
  }

  function tipText() {
    if (isMiniProgram) {
      return '您正在小程序内打开本页：可直接使用下方预约表单。若需分享二维码，请截屏后在微信「扫一扫」→ 相册中识别。'
    }
    if (isWeChat) {
      return '长按上方二维码即可识别。若无反应，请截屏保存后在微信「扫一扫」→ 相册中选择该图片。'
    }
    return '当前不在微信内。请保存图片后打开微信「扫一扫」→ 相册选择图片，或在微信中打开本页后长按识别。'
  }

  function openOverlay(img) {
    var src = img.currentSrc || img.src
    if (!src) return
    var overlay = document.createElement('div')
    overlay.className = 'qax-qr-overlay'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-label', '二维码放大预览')

    var close = document.createElement('button')
    close.type = 'button'
    close.className = 'qax-qr-overlay-close'
    close.setAttribute('aria-label', '关闭')
    close.textContent = '×'

    var big = document.createElement('img')
    big.src = src
    big.alt = img.getAttribute('alt') || '预约二维码'
    big.decoding = 'async'

    var tip = document.createElement('p')
    tip.className = 'qax-qr-overlay-tip'
    tip.textContent = tipText()

    overlay.appendChild(close)
    overlay.appendChild(big)
    overlay.appendChild(tip)

    function destroy() {
      document.removeEventListener('keydown', onKey, true)
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
      document.body.style.overflow = ''
    }
    function onKey(e) {
      if (e.key === 'Escape') destroy()
    }

    close.addEventListener('click', destroy)
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) destroy()
    })
    document.addEventListener('keydown', onKey, true)
    document.body.style.overflow = 'hidden'
    document.body.appendChild(overlay)
  }

  document.addEventListener(
    'click',
    function (e) {
      var target = e.target
      if (!target || !target.closest) return
      // 小程序入口按钮（Hero「微信小程序预约」）：PC 浏览器与手机微信统一走 URL Link 直达小程序
      var mpBtn = target.closest('.mp-entry-btn,[data-mp-entry="1"]')
      if (mpBtn) {
        if (mpBtn.getAttribute('data-mp-busy') === '1') {
          e.preventDefault()
          return
        }
        e.preventDefault()
        mpBtn.setAttribute('data-mp-busy', '1')
        setTimeout(function () { mpBtn.removeAttribute('data-mp-busy') }, 3000)
        launchMiniProgram()
        return
      }
      var img = target.closest(SELECTOR)
      if (!img) return
      // 占位图（尚未上传真实二维码）不放大，避免误导
      if (img.getAttribute('data-qr-placeholder') === '1') return
      if (img.tagName !== 'IMG') return
      // 微信内置浏览器（手机 / PC）：点击小程序入口二维码 → URL Link 直接拉起小程序
      if (isWeChat && !isMiniProgram && img.matches && img.matches('.mp-entry-qr,[data-qr-mp="1"]')) {
        e.preventDefault()
        launchMiniProgram()
        return
      }
      e.preventDefault()
      openOverlay(img)
    },
    false
  )

  // 图片加载后移除可能导致长按失效的内联限制（防御性处理）
  function relax(img) {
    if (!img || img.tagName !== 'IMG') return
    img.style.setProperty('-webkit-touch-callout', 'default')
    img.style.setProperty('user-select', 'auto')
    img.style.setProperty('-webkit-user-select', 'auto')
  }

  function scan() {
    injectStyle()
    var nodes = document.querySelectorAll(SELECTOR)
    for (var i = 0; i < nodes.length; i += 1) relax(nodes[i])

    // 小程序 web-view 内部分基础库不支持长按识别：隐藏二维码，避免用户反复长按无反应
    if (isMiniProgram) {
      var entries = document.querySelectorAll('.mp-entry')
      for (var j = 0; j < entries.length; j += 1) {
        var entry = entries[j]
        var qr = entry.querySelector('.mp-entry-qr')
        if (!qr || qr.tagName !== 'IMG') continue
        qr.style.display = 'none'
        var tag = entry.querySelector('.mp-entry-tag')
        if (tag) tag.textContent = '小程序内可直接使用下方预约表单'
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scan)
  } else {
    scan()
  }
  // 二维码生成器刷新预览后，可调用该方法重新放宽样式
  window.__QAXQrRecognizeRefresh = scan
})()
