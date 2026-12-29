"""
Embedded background Uvicorn launcher for RegSP.
Starts the integrated FastAPI Shopee Slider & Rotate Captcha Solver inside a
daemon thread when RegSP launches — zero extra console windows, automatic cleanup
on exit, safe reuse if our solver is already serving, and automatic free-port
fallback if another unrelated app occupies the requested port.
"""
from __future__ import annotations

import atexit
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

import requests

SERVER_DIR = Path(__file__).resolve().parent
DEFAULT_PORT = 8785

_lock = threading.Lock()
_server_obj = None
_server_thread: Optional[threading.Thread] = None
_active_addr: Optional[tuple[str, int]] = None


def parse_host_port(url: str, default_host: str = "127.0.0.1", default_port: int = DEFAULT_PORT) -> tuple[str, int]:
    try:
        parsed = urlparse(url if "://" in url else f"http://{url}")
        host = parsed.hostname or default_host
        port = parsed.port or default_port
        return host, int(port)
    except Exception:
        return default_host, default_port


def is_local_host(host: str) -> bool:
    return (host or "").strip().lower() in ("127.0.0.1", "localhost", "0.0.0.0", "::1")


def _is_our_solver_alive(host: str, port: int, timeout: float = 0.7) -> bool:
    """Verify the process listening on (host, port) is actually our captcha solver."""
    check_host = "127.0.0.1" if host in ("0.0.0.0", "::") else host
    try:
        r = requests.get(f"http://{check_host}:{port}/health", timeout=timeout)
        if r.status_code == 200:
            data = r.json()
            if isinstance(data, dict) and str(data.get("engine", "")).startswith("shopee-slider"):
                return True
    except Exception:
        pass
    return False


def _is_port_free(host: str, port: int) -> bool:
    bind_host = "127.0.0.1" if host in ("localhost", "::1") else host
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind((bind_host, int(port)))
        return True
    except OSError:
        return False
    finally:
        try:
            s.close()
        except Exception:
            pass


def stop_embedded_server() -> None:
    global _server_obj
    srv = _server_obj
    if srv is not None:
        try:
            srv.should_exit = True
        except Exception:
            pass


def get_active_address() -> Optional[tuple[str, int]]:
    return _active_addr


def ensure_embedded_server(
    host: str = "127.0.0.1",
    port: int = DEFAULT_PORT,
    wait_ready: bool = True,
    timeout: float = 10.0,
) -> tuple[bool, str, int]:
    """
    Ensure our integrated captcha solver server is listening.
    Returns (ok, active_host, active_port).
    - Reuses an already-running instance of our solver if found.
    - If another unrelated process occupies `port` (e.g., Auto Reels on 8765),
      automatically falls back to the first free port in [port, 8785..8799].
    """
    global _server_obj, _server_thread, _active_addr

    if _active_addr is not None and _is_our_solver_alive(_active_addr[0], _active_addr[1], timeout=0.6):
        return True, _active_addr[0], _active_addr[1]

    if _is_our_solver_alive(host, port, timeout=0.6):
        _active_addr = (host, int(port))
        return True, host, int(port)

    with _lock:
        if _active_addr is not None and _is_our_solver_alive(_active_addr[0], _active_addr[1], timeout=0.6):
            return True, _active_addr[0], _active_addr[1]

        if _is_our_solver_alive(host, port, timeout=0.6):
            _active_addr = (host, int(port))
            return True, host, int(port)

        # Pick preferred port or automatic free fallback port
        candidates = [int(port)] + [p for p in range(DEFAULT_PORT, DEFAULT_PORT + 15) if p != int(port)]
        chosen_port: Optional[int] = None
        for p in candidates:
            if _is_our_solver_alive(host, p, timeout=0.4):
                _active_addr = (host, p)
                return True, host, p
            if _is_port_free(host, p):
                chosen_port = p
                break

        if chosen_port is None:
            return False, host, int(port)

        if str(SERVER_DIR) not in sys.path:
            sys.path.insert(0, str(SERVER_DIR))

        import uvicorn
        from app.main import app as fastapi_app

        cfg = uvicorn.Config(
            fastapi_app,
            host=host,
            port=chosen_port,
            log_level="warning",
            access_log=False,
            lifespan="on",
        )
        srv = uvicorn.Server(cfg)
        # Keep Tkinter / main thread in charge of OS signals
        srv.install_signal_handlers = lambda: None  # type: ignore[method-assign]
        _server_obj = srv
        _active_addr = (host, chosen_port)

        def _serve() -> None:
            try:
                srv.run()
            except Exception:
                pass

        t = threading.Thread(target=_serve, name=f"RegSP-CaptchaServer-{chosen_port}", daemon=True)
        t.start()
        _server_thread = t
        atexit.register(stop_embedded_server)

    if not wait_ready:
        return True, host, chosen_port

    deadline = time.time() + max(1.0, float(timeout))
    while time.time() < deadline:
        if _is_our_solver_alive(host, chosen_port, timeout=0.5):
            return True, host, chosen_port
        if _server_thread is not None and not _server_thread.is_alive():
            return False, host, chosen_port
        time.sleep(0.15)
    ok = _is_our_solver_alive(host, chosen_port, timeout=0.8)
    return ok, host, chosen_port
