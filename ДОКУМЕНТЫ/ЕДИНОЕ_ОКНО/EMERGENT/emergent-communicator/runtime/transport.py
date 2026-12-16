"""Сетевой транспорт реальной доставки (v4.0 «ДОСТАВКА», ADR-024).

Собран из мировых стандартов — изобретать нечего:
- HTTP/1.1 — самый распространённый протокол передачи сообщений; клиент —
  `urllib.request` (stdlib), сервер — `http.server.ThreadingHTTPServer` (stdlib);
- обмен: POST `{"Content-Type": "application/json"}` на путь `/ehc/v1`
  (runtime/wire.py WIRE_PATH); ответ — JSON-расписка приёма;
- TLS/проверка сертификатов НЕ заявляются (референс): секретность содержания
  даёт E2EE-запечатывание wire-конверта (secure/hpke.py) поверх недоверенного
  транспорта — классическая модель сквозного шифрования;
- гарантия доставки — at-least-once: клиент повторяет попытки (outbox-бэкофф
  устройства, ADR-020), получатель дедуплицирует через ReplayGuard;
- содержания запросов не логируются (log_message заглушён).

Честные границы: транспорт без аутентификации соединения; предназначен для
доверенной сети/локальной петли; защищённый канал (TLS) — незакрытая часть.
"""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import urllib.request

from .wire import WIRE_PATH


class TransportError(Exception):
    """Транспортная неудача (соединение/таймаут/битый ответ). Ретраится outbox'ом."""


class HTTPTransportClient:
    """Клиент: POST JSON-тела на endpoint адресата, ответ — расписка."""

    def __init__(self, timeout_s: float = 10.0):
        self.timeout_s = timeout_s

    def post(self, endpoint: str, body: dict) -> dict:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(endpoint, data=data, method="POST",
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as e:               # URLError, timeout, HTTPError, JSON…
            raise TransportError(f"{type(e).__name__}: {e}") from e


class HTTPTransportServer:
    """Сервер приёма: каждое тело передаётся обработчику (устройству),
    его расписка возвращается отправителю. Адрес: http://host:port/ehc/v1."""

    def __init__(self, handler, host: str = "127.0.0.1", port: int = 0):
        self._handler = handler
        srv = self

        class _Handler(BaseHTTPRequestHandler):
            def do_POST(self):               # noqa: N802 (API http.server)
                try:
                    n = int(self.headers.get("Content-Length", 0))
                    body = json.loads(self.rfile.read(n).decode("utf-8"))
                except Exception:
                    body = None
                if body is None:
                    receipt = {"accepted": False, "error": "MALFORMED_BODY"}
                else:
                    try:
                        receipt = srv._handler(body)
                    except Exception as e:   # обработчик не должен ронять соединение
                        receipt = {"accepted": False,
                                   "error": f"HANDLER: {type(e).__name__}: {e}"}
                payload = json.dumps(receipt, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):    # содержания не логируются
                pass

        self.httpd = ThreadingHTTPServer((host, port), _Handler)
        self.endpoint = f"http://{host}:{self.httpd.server_port}{WIRE_PATH}"

    def start(self) -> None:
        import threading
        self._thread = threading.Thread(target=self.httpd.serve_forever,
                                        kwargs={"poll_interval": 0.05}, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
