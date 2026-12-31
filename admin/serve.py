#!/usr/bin/env python3
"""이 컴퓨터에서 자사몰과 어드민을 같이 여는 작은 서버예요.
127.0.0.1 로만 열려서 다른 기기에서는 접속할 수 없어요.
어드민의 '사이트에 반영'을 누르면 js/products.js 를 바꿔 쓰고, 바꾸기 전 파일은 admin/backup/ 에 한 벌 남겨요.

실행: python3 admin/serve.py   →  http://127.0.0.1:4180/admin/
"""
import http.server
import os
import shutil

PORT = 4180
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, 'js', 'products.js')
BACKUP = os.path.join(ROOT, 'admin', 'backup', 'products.prev.js')
HOSTS = {f'127.0.0.1:{PORT}', f'localhost:{PORT}'}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def reply(self, code, text):
        body = text.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # 다른 웹사이트가 몰래 요청을 보내지 못하게 주소와 전용 머리말을 확인해요
        if (self.path != '/admin/__publish' or self.headers.get('Host') not in HOSTS
                or self.headers.get('X-Chopssal-Admin') != '1'):
            return self.reply(403, '허용되지 않은 요청이에요')
        size = int(self.headers.get('Content-Length') or 0)
        if not 0 < size < 1_000_000:
            return self.reply(400, '내용이 비었거나 너무 커요')
        text = self.rfile.read(size).decode('utf-8')
        if 'const PRODUCTS = [' not in text or 'const SHOP_OPEN = ' not in text:
            return self.reply(400, '제품 파일 모양이 아니에요')
        os.makedirs(os.path.dirname(BACKUP), exist_ok=True)
        shutil.copyfile(TARGET, BACKUP)
        with open(TARGET, 'w', encoding='utf-8') as f:
            f.write(text)
        self.reply(200, 'ok')


if __name__ == '__main__':
    print(f'어드민: http://127.0.0.1:{PORT}/admin/   (끄려면 Ctrl+C)')
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
