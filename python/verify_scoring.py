"""
Independent verification of Rail of a Time scoring, deadlines, and exported match results.

Usage:
    python python/verify_scoring.py [path/to/exported-match.json]
"""

import json
import math
import sys

BASE_DELIVERY = 10
DISTANCE_MULTIPLIER = 20
REFERENCE_DISTANCE = 500
LATE_PENALTY = 5
INFRA_WEIGHT = 15


def expected_delivery_points(direct_distance: float) -> int:
    return round(BASE_DELIVERY + (DISTANCE_MULTIPLIER * direct_distance) / REFERENCE_DISTANCE)


def expected_deadline_allowance(direct_distance: float, deadline_factor: float = 1.0) -> float:
    base_allowance = 32.0
    reference_speed = 52.0
    multiplier = 3.1
    return (base_allowance + (direct_distance / reference_speed) * multiplier) * deadline_factor


def verify_match_export(path: str) -> None:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    for label in ("human", "ai"):
        comp = data[label]
        bd = comp["breakdown"]
        expected_late_pen = comp["missed"] * LATE_PENALTY
        expected_infra_pen = comp["infrastructureCost"] * INFRA_WEIGHT
        expected_total = round(bd["deliveryPoints"] - expected_late_pen - expected_infra_pen)

        assert bd["latePenalty"] == expected_late_pen, f"{label}: late penalty mismatch {bd['latePenalty']} != {expected_late_pen}"
        assert bd["infrastructurePenalty"] == expected_infra_pen, f"{label}: infra penalty mismatch"
        assert comp["score"] == expected_total, f"{label}: score mismatch {comp['score']} != {expected_total}"
        assert comp["delivered"] == comp["onTime"] + comp["lateDelivered"], f"{label}: delivered != onTime + late"
        print(f"[OK] {label.upper()} verified: score={comp['score']} (delivery=+{bd['deliveryPoints']}, late=-{expected_late_pen}, infra=-{expected_infra_pen})")


def run_formula_checks() -> None:
    assert expected_delivery_points(0) == 10
    assert expected_delivery_points(500) == 30
    assert expected_delivery_points(1000) == 50
    assert math.isclose(expected_deadline_allowance(520, 1.0), 63.0)
    print("[OK] Scoring & deadline formulas verified.")


if __name__ == "__main__":
    run_formula_checks()
    if len(sys.argv) > 1:
        verify_match_export(sys.argv[1])
