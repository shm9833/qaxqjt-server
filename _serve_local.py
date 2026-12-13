#!/usr/bin/env python3
import os, sys
from http.server import HTTPServer, SimpleHTTPRequestHandler

# 按脚本位置推导项目根，避免目录改名后硬编码路径失效
# （旧版硬编码的 "…秦安县秦剧团文化演出有限公司云端预约系统…" 已不存在）
ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("QAXQJT_LOCAL_PORT", "18089"))

os.chdir(ROOT)

class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("[http %s] %s\n" % (self.address_string(), fmt % args))

if __name__ == "__main__":
    httpd = HTTPServer(("127.0.0.1", PORT), Handler)
    sys.stdout.write("SERVING http://127.0.0.1:%d root=%s\n" % (PORT, ROOT))
    sys.stdout.flush()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        httpd.server_close()
