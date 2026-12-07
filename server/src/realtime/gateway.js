'use strict';

/**
 * src/realtime/gateway.js —— 独立 WebSocket 网关（只推送版本事件，不承载业务数据）
 *
 * - 监听 127.0.0.1:REALTIME_WS_PORT（默认 3002），由 Nginx /ws/ 反向代理并负责 TLS
 * - 心跳 25s，客户端 60s 无响应即断开
 * - 仅广播 {v,type,domain,version,ts}，客户端据此失效缓存并重新拉取
 */
const http = require('http');
const { WebSocketServer } = require('ws');
const { _env } = require('../config');
const realtime = require('../services/realtime');
const logger = require('../utils/logger');

const HEARTBEAT_INTERVAL = 25000;
// PM2 cluster 下写操作可能落在其他 worker，版本号以 settings 表为准，轮询补齐跨进程事件
const POLL_INTERVAL = 5000;

let wss = null;
let httpServer = null;
let heartbeatTimer = null;
let pollTimer = null;
let lastVersions = null;
let unsubscribe = null;

function send(socket, data) {
  if (socket.readyState !== 1) {
    return;
  }
  try {
    socket.send(JSON.stringify(data));
  } catch (err) {
    logger.warn({ err: err.message }, '[realtime] 推送失败');
  }
}

function broadcast(event) {
  if (!wss) {
    return;
  }
  for (const socket of wss.clients) {
    if (socket.isAlive === false) {
      continue;
    }
    send(socket, event);
  }
}

/** 轮询 settings 表中的版本号，补齐其他 worker 产生的变更（cluster 模式必需） */
async function pollVersions() {
  try {
    const domains = await realtime.readVersions();
    if (lastVersions) {
      for (const [domain, version] of Object.entries(domains)) {
        if (version > (lastVersions[domain] || 0)) {
          broadcast({ v: realtime.maxVersion(), type: 'change', domain, version, ts: Date.now(), source: 'poll' });
        }
      }
    }
    lastVersions = domains;
  } catch (_) {
    // 轮询失败静默，下一轮继续
  }
}

function start(options = {}) {
  if (wss) {
    return wss;
  }

  const port = Number(options.port || process.env.REALTIME_WS_PORT || 3002);
  const host = options.host || process.env.REALTIME_WS_HOST || '127.0.0.1';

  httpServer = http.createServer((req, res) => {
    if (req.url === '/healthz' || req.url === '/ws/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, clients: wss ? wss.clients.size : 0, ts: Date.now() }));
      return;
    }
    res.writeHead(426, { 'Content-Type': 'text/plain' });
    res.end('WebSocket only');
  });

  wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('connection', (socket, request) => {
    socket.isAlive = true;
    const ip = request.headers['x-forwarded-for'] || request.socket.remoteAddress;
    logger.info({ ip, clients: wss.clients.size }, '[realtime] 客户端接入');

    send(socket, {
      v: realtime.maxVersion(),
      type: 'hello',
      domains: realtime.getVersions(),
      ts: Date.now(),
      heartbeat: HEARTBEAT_INTERVAL
    });

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', raw => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== 'object') {
        return;
      }
      if (msg.type === 'ping') {
        send(socket, { type: 'pong', ts: Date.now() });
      } else if (msg.type === 'sync') {
        send(socket, { v: realtime.maxVersion(), type: 'sync', domains: realtime.getVersions(), ts: Date.now() });
      }
    });

    socket.on('close', () => {
      // stop() 会先置空 wss，关闭中的连接回调需容错
      logger.info({ ip, clients: wss ? wss.clients.size : 0 }, '[realtime] 客户端断开');
    });

    socket.on('error', err => {
      logger.warn({ ip, err: err.message }, '[realtime] 连接异常');
    });
  });

  heartbeatTimer = setInterval(() => {
    if (!wss) {
      return;
    }
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      try {
        socket.ping();
      } catch (_) {
        socket.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL);
  heartbeatTimer.unref?.();

  unsubscribe = realtime.subscribe(broadcast);

  pollTimer = setInterval(pollVersions, POLL_INTERVAL);
  pollTimer.unref?.();
  pollVersions();

  httpServer.listen(port, host, () => {
    logger.info({ host, port, path: '/ws' }, '[realtime] WebSocket 网关已启动');
  });

  httpServer.on('error', err => {
    logger.error({ err: err.message, port, host }, '[realtime] WebSocket 网关启动失败');
  });

  return wss;
}

function stop() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }
  heartbeatTimer = null;
  if (pollTimer) {
    clearInterval(pollTimer);
  }
  pollTimer = null;
  lastVersions = null;
  if (unsubscribe) {
    unsubscribe();
  }
  unsubscribe = null;
  if (wss) {
    for (const socket of wss.clients) {
      socket.terminate();
    }
    wss.close();
    wss = null;
  }
  if (httpServer) {
    httpServer.close();
    httpServer = null;
  }
}

module.exports = { start, stop, broadcast };
