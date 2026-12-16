"""
Statistical analyzer for Optimization Lab CSV/JSON exports.

Usage:
    python python/analyze_results.py path/to/roat-lab-export.csv
"""

import csv
import json
import statistics
import sys
from collections import defaultdict


def analyze_csv(path: str) -> None:
    groups = defaultdict(list)
    with open(path, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            groups[row["algorithm"]].append(row)

    for algo, rows in groups.items():
        bests = [float(r["bestCost"]) for r in rows]
        imps = [float(r["improvementPct"]) for r in rows]
        times = [float(r["timeMs"]) for r in rows]
        congs = [float(r["maxCongestion"]) * 100 for r in rows]
        print(f"=== {algo} (n={len(rows)}) ===")
        print(f"  Best Cost     : mean={statistics.mean(bests):.2f}, min={min(bests):.2f}, max={max(bests):.2f}, stdev={statistics.pstdev(bests):.2f}")
        print(f"  Improvement % : mean={statistics.mean(imps):.2f}%")
        print(f"  Runtime (ms)  : mean={statistics.mean(times):.1f}")
        print(f"  Max Congestion: mean={statistics.mean(congs):.1f}%")


def analyze_json(path: str) -> None:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    for key in ("saRuns", "rsRuns"):
        runs = data.get(key, [])
        if not runs:
            continue
        bests = [r["bestCost"] for r in runs]
        times = [r["executionTimeMs"] for r in runs]
        print(f"=== {runs[0]['algorithm']} (n={len(runs)}, seed={data['seed']}) ===")
        print(f"  Best Cost : mean={statistics.mean(bests):.2f}, min={min(bests):.2f}, max={max(bests):.2f}")
        print(f"  Runtime   : mean={statistics.mean(times):.1f} ms")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Provide a CSV or JSON file exported from the Optimization Lab.")
        sys.exit(0)
    target = sys.argv[1]
    if target.lower().endswith(".json"):
        analyze_json(target)
    else:
        analyze_csv(target)
