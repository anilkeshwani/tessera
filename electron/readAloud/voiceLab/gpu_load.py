"""Synthetic GPU load for "measure engines": matrix products for half of every 100 ms, until killed.

Runs under the same sandbox as a lab helper, from the lab's MLX environment. Reads and writes nothing.
"""
import time

import mlx.core as mx

a = mx.random.normal((2048, 2048))
mx.eval(a)
while True:
    start = time.perf_counter()
    while time.perf_counter() - start < 0.05:
        mx.eval(a @ a)
    time.sleep(0.05)
