import Taro, { useDidShow, useDidHide } from '@tarojs/taro';
import { useEffect } from 'react';
import { invalidateCatalog } from './services/api';
import { onRealtimeChange, pauseRealtime, resumeRealtime, startRealtime } from './services/realtime';
import {
  applyUpdate,
  isVersionDialogVisible,
  logUpdateEvent,
  setupUpdateManager,
  subscribeUpdateReady,
  triggerCheck
} from './services/updater';
// 全局样式
import './app.scss';

/** 同一会话只触发一次原生检测 */
let updateChecked = false;

function App(props) {
  useEffect(() => {
    setupUpdateManager();
    // 原生安装包下载完成：版本弹窗未展示时用系统弹窗兜底提示
    const unsubscribe = subscribeUpdateReady(() => {
      if (isVersionDialogVisible()) return;
      Taro.showModal({
        title: '更新提示',
        content: '新版本已经准备好，是否重启应用？',
        success: res => {
          if (!res.confirm) return;
          const result = applyUpdate();
          logUpdateEvent('app_modal_apply', { result });
          if (result !== 'applied') {
            Taro.showToast({ title: '请手动关闭小程序后重新打开', icon: 'none', duration: 2500 });
          }
        },
        fail: err => {
          logUpdateEvent('app_modal_error', { message: String(err?.errMsg || err) });
        }
      });
    });
    return unsubscribe;
  }, []);

  // 三端实时同步：WS 推送 + 1s 版本轮询兜底；剧目/排期/内容版本变化即失效本地缓存
  useEffect(() => {
    startRealtime();
    const off = onRealtimeChange((domain) => {
      if (domain === 'catalog' || domain === 'schedule' || domain === 'content' || domain === 'config') {
        invalidateCatalog();
      }
    });
    return off;
  }, []);

  // 对应 onShow：启动/回前台时触发一次原生版本检测，并恢复实时同步
  useDidShow(() => {
    resumeRealtime();
    if (updateChecked) return;
    updateChecked = true;
    triggerCheck();
  });

  // 对应 onHide：暂停实时轮询，避免后台耗电与无效请求
  useDidHide(() => {
    pauseRealtime();
  });

  return props.children;
}

export default App;
