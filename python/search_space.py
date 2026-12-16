"""
Exact search-space enumeration for simplified railway network subproblems.

Provides exact combinatorial counts for a single open bidirectional railway line
visiting all n stations exactly once, and shows how multiple lines and resource
allocations cause combinatorial explosion.
"""

import math


def single_open_line_routes(n: int) -> int:
    """
    Exact count of distinct undirected open bidirectional routes visiting all n >= 2
    stations once: n! / 2 (since reversing a sequence produces the identical
    bidirectional line).
    """
    if n < 2:
        return 0
    return math.factorial(n) // 2


def single_circular_line_routes(n: int) -> int:
    """
    Exact count of distinct undirected circular loops visiting all n >= 3 stations:
    (n - 1)! / 2 (rotations and reflection produce the same loop).
    """
    if n < 3:
        return 0
    return math.factorial(n - 1) // 2


if __name__ == "__main__":
    print("n  | Open Line Routes (n!/2) | Circular Loop Routes ((n-1)!/2)")
    print("-" * 62)
    for n in range(3, 15):
        print(f"{n:2d} | {single_open_line_routes(n):23,d} | {single_circular_line_routes(n):30,d}")
