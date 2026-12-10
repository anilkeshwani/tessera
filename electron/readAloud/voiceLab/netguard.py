"""Refuse and count every network connection attempt in this process (offline proof).

Import before any other library. AF_UNIX sockets are allowed (local IPC only).
"""
import socket

ATTEMPTS: list[str] = []
_orig_connect = socket.socket.connect
_orig_getaddrinfo = socket.getaddrinfo


def _connect(self, address):
    if self.family == getattr(socket, "AF_UNIX", -1):
        return _orig_connect(self, address)
    ATTEMPTS.append(f"connect {address!r}")
    raise OSError("netguard: network access refused")


def _getaddrinfo(host, *a, **k):
    ATTEMPTS.append(f"getaddrinfo {host!r}")
    raise socket.gaierror("netguard: name resolution refused")


socket.socket.connect = _connect
socket.socket.connect_ex = lambda self, address: (ATTEMPTS.append(f"connect_ex {address!r}"), 111)[1]
socket.getaddrinfo = _getaddrinfo
