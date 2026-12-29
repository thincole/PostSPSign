from __future__ import annotations

import math
import random
from typing import Optional

from app.schemas import TrackPoint


def _ease_out_cubic(t: float) -> float:
    return 1.0 - (1.0 - t) ** 3


def _ease_in_out_cubic(t: float) -> float:
    if t < 0.5:
        return 4.0 * t * t * t
    return 1.0 - ((-2.0 * t + 2.0) ** 3) / 2.0


def generate_horizontal_track(
    distance_x: float,
    start_x: int = 0,
    start_y: int = 0,
    seed: Optional[int] = None,
) -> list[TrackPoint]:
    """
    Generate a natural human-like horizontal drag trajectory from (start_x, start_y)
    to (start_x + round(distance_x), start_y + tiny_drift):
      - Smooth acceleration -> cruise -> deceleration
      - Optional small overshoot (+2..+6px) followed by gentle correction
      - Subtle organic Y wobble (±1..3px)
      - Variable realistic frame timestamps (8..22ms) + brief pause before release
    """
    rng = random.Random(seed)
    target_dx = int(round(distance_x))
    if abs(target_dx) < 2:
        return [
            TrackPoint(x=start_x, y=start_y, t=0),
            TrackPoint(x=start_x + target_dx, y=start_y, t=rng.randint(45, 90)),
        ]

    sign = 1 if target_dx >= 0 else -1
    dist = abs(target_dx)

    # Decide slight overshoot (common in human drags > 40px)
    overshoot = rng.randint(2, min(7, max(2, int(dist * 0.04)))) if dist > 40 and rng.random() < 0.72 else 0
    peak_dist = dist + overshoot

    # Number of main motion steps scales with distance
    main_steps = max(18, min(65, int(dist / rng.uniform(3.8, 5.5))))
    total_main_ms = rng.uniform(340.0, 680.0) + dist * rng.uniform(1.0, 1.9)

    points: list[TrackPoint] = [TrackPoint(x=start_x, y=start_y, t=0)]
    y_amp = rng.uniform(1.0, 2.8) * rng.choice([-1, 1])
    y_freq = rng.uniform(0.6, 1.4)
    y_drift = rng.uniform(-2.0, 2.0)

    t_cur = 0.0
    prev_x, prev_y = start_x, start_y

    for i in range(1, main_steps + 1):
        u = i / main_steps
        # Blend ease-in-out and ease-out for natural human hand profile
        prog = 0.55 * _ease_out_cubic(u) + 0.45 * _ease_in_out_cubic(u)
        cur_x = start_x + sign * int(round(peak_dist * prog))
        cur_y = start_y + int(
            round(
                math.sin(u * math.pi * y_freq) * y_amp
                + u * y_drift
                + rng.uniform(-0.4, 0.4)
            )
        )

        # Variable dt: slower at start and near target
        speed_factor = 1.35 - 0.7 * math.sin(u * math.pi)
        dt = (total_main_ms / main_steps) * speed_factor * rng.uniform(0.75, 1.25)
        t_cur += max(6.0, dt)

        if cur_x != prev_x or cur_y != prev_y or i == main_steps:
            points.append(TrackPoint(x=cur_x, y=cur_y, t=int(round(t_cur))))
            prev_x, prev_y = cur_x, cur_y

    # Pull back from overshoot to exact target
    if overshoot > 0:
        t_cur += rng.uniform(45.0, 110.0)  # micro hesitation when realizing overshoot
        back_steps = max(3, min(8, overshoot + 1))
        end_x = start_x + target_dx
        for j in range(1, back_steps + 1):
            u = j / back_steps
            cur_x = int(round(prev_x + (end_x - prev_x) * _ease_out_cubic(u)))
            cur_y = prev_y + rng.choice([0, 0, 0, rng.choice([-1, 1])])
            t_cur += rng.uniform(14.0, 30.0)
            points.append(TrackPoint(x=cur_x, y=cur_y, t=int(round(t_cur))))
            prev_x, prev_y = cur_x, cur_y

    # Final exact landing + brief human release pause
    final_x = start_x + target_dx
    if points[-1].x != final_x:
        t_cur += rng.uniform(15.0, 35.0)
        points.append(TrackPoint(x=final_x, y=prev_y, t=int(round(t_cur))))
    else:
        # Hold briefly before mouseup
        t_cur += rng.uniform(30.0, 85.0)
        points.append(TrackPoint(x=final_x, y=prev_y, t=int(round(t_cur))))

    return points


def generate_2d_track(
    start_x: int,
    start_y: int,
    target_x: int,
    target_y: int,
    seed: Optional[int] = None,
) -> list[TrackPoint]:
    """
    Generate a smooth 2D human-like cubic Bezier trajectory from (start_x, start_y)
    to (target_x, target_y) with natural curvature, easing, and settle micro-jitter.
    """
    rng = random.Random(seed)
    dx = target_x - start_x
    dy = target_y - start_y
    dist = math.hypot(dx, dy)
    if dist < 2.0:
        return [
            TrackPoint(x=start_x, y=start_y, t=0),
            TrackPoint(x=target_x, y=target_y, t=rng.randint(45, 95)),
        ]

    # Perpendicular vector for organic arc curvature
    nx = -dy / dist
    ny = dx / dist
    curve1 = rng.uniform(-0.18, 0.18) * dist
    curve2 = rng.uniform(-0.14, 0.14) * dist

    p0 = (float(start_x), float(start_y))
    p1 = (
        start_x + dx * rng.uniform(0.22, 0.38) + nx * curve1,
        start_y + dy * rng.uniform(0.22, 0.38) + ny * curve1,
    )
    p2 = (
        start_x + dx * rng.uniform(0.62, 0.82) + nx * curve2,
        start_y + dy * rng.uniform(0.62, 0.82) + ny * curve2,
    )
    p3 = (float(target_x), float(target_y))

    steps = max(20, min(75, int(dist / rng.uniform(3.5, 5.2))))
    total_ms = rng.uniform(380.0, 740.0) + dist * rng.uniform(1.1, 2.0)

    points: list[TrackPoint] = [TrackPoint(x=start_x, y=start_y, t=0)]
    t_cur = 0.0
    prev_x, prev_y = start_x, start_y

    for i in range(1, steps + 1):
        u = i / steps
        s = _ease_in_out_cubic(u)
        omt = 1.0 - s
        bx = (
            (omt ** 3) * p0[0]
            + 3 * (omt ** 2) * s * p1[0]
            + 3 * omt * (s ** 2) * p2[0]
            + (s ** 3) * p3[0]
        )
        by = (
            (omt ** 3) * p0[1]
            + 3 * (omt ** 2) * s * p1[1]
            + 3 * omt * (s ** 2) * p2[1]
            + (s ** 3) * p3[1]
        )

        # Tiny jitter in middle, decays to 0 at landing
        jitter = (1.0 - abs(2.0 * u - 1.0)) * 0.9
        cx = int(round(bx + rng.uniform(-jitter, jitter)))
        cy = int(round(by + rng.uniform(-jitter, jitter)))

        speed_factor = 1.3 - 0.65 * math.sin(u * math.pi)
        dt = (total_ms / steps) * speed_factor * rng.uniform(0.75, 1.25)
        t_cur += max(6.0, dt)

        if cx != prev_x or cy != prev_y or i == steps:
            points.append(TrackPoint(x=cx, y=cy, t=int(round(t_cur))))
            prev_x, prev_y = cx, cy

    # Ensure exact landing coordinate + short release pause
    if points[-1].x != target_x or points[-1].y != target_y:
        t_cur += rng.uniform(18.0, 38.0)
        points.append(TrackPoint(x=target_x, y=target_y, t=int(round(t_cur))))
    else:
        t_cur += rng.uniform(35.0, 85.0)
        points.append(TrackPoint(x=target_x, y=target_y, t=int(round(t_cur))))

    return points
