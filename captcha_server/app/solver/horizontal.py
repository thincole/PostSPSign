from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np

from app.image_utils import (
    compute_dark_map,
    compute_seam_and_dark_scores,
    extract_piece_bundle,
)


@dataclass
class HorizontalSolveResult:
    x: int
    y: int
    center_x: int
    center_y: int
    w: int
    h: int
    piece_start_x: int
    scale: float
    confidence: float
    tex_score: float
    shape_score: float
    edge_score: float
    seam_score: float
    dark_score: float
    candidates: list[dict]
    piece_bgr: Optional[np.ndarray] = None
    piece_mask: Optional[np.ndarray] = None


def _safe_match_template_masked(
    image: np.ndarray, template: np.ndarray, mask: np.ndarray
) -> np.ndarray:
    if (
        image.shape[0] < template.shape[0]
        or image.shape[1] < template.shape[1]
        or (mask > 0).sum() < 16
    ):
        return np.zeros((1, 1), dtype=np.float32)
    res = cv2.matchTemplate(image, template, cv2.TM_CCOEFF_NORMED, mask=mask)
    res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
    return np.clip(res, -1.0, 1.0)


def _extract_peaks(
    score_map: np.ndarray, k: int, min_dist: int, min_score: float = 0.15
) -> list[tuple[float, int, int]]:
    work = score_map.copy()
    h, w = work.shape
    r = max(4, min_dist)
    out: list[tuple[float, int, int]] = []
    for _ in range(k):
        _, max_val, _, max_loc = cv2.minMaxLoc(work)
        if max_val < min_score:
            break
        px, py = int(max_loc[0]), int(max_loc[1])
        out.append((float(max_val), px, py))
        work[max(0, py - r):min(h, py + r + 1), max(0, px - r):min(w, px + r + 1)] = -2.0
    return out


def _sobel_mag(img_gray: np.ndarray) -> np.ndarray:
    gx = cv2.Sobel(img_gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(img_gray, cv2.CV_32F, 0, 1, ksize=3)
    return cv2.magnitude(gx, gy)


def solve_horizontal_two_image(
    bg_bgr: np.ndarray,
    piece_img: np.ndarray,
    explicit_scale: Optional[float] = None,
) -> HorizontalSolveResult:
    """
    Solve standard Shopee horizontal slider captcha from 2 images (bg + piece).
    Decoy-resistant: combines Masked Interior NCC + Dark Silhouette + Contour Edge + Lab Seam.
    If piece PNG is full-height strip matching bg height, restricts Y search tightly around orig_y.
    """
    bg_h, bg_w = bg_bgr.shape[:2]
    piece = extract_piece_bundle(piece_img)
    dark_map = compute_dark_map(bg_bgr)
    bg_edge = _sobel_mag(cv2.cvtColor(bg_bgr, cv2.COLOR_BGR2GRAY))

    # Determine scale
    scale = 1.0 if explicit_scale is None else float(explicit_scale)
    if explicit_scale is None and (piece.bgr.shape[0] > bg_h * 0.8 or piece.bgr.shape[1] > bg_w * 0.6):
        scale = min((bg_h * 0.35) / max(1, piece.bgr.shape[0]), 1.0)

    pw = max(8, int(round(piece.bgr.shape[1] * scale)))
    ph = max(8, int(round(piece.bgr.shape[0] * scale)))
    p_bgr = cv2.resize(piece.bgr, (pw, ph), interpolation=cv2.INTER_AREA) if scale != 1.0 else piece.bgr
    p_full = (
        (cv2.resize(piece.full_mask, (pw, ph), interpolation=cv2.INTER_AREA) > 100).astype(np.uint8) * 255
        if scale != 1.0
        else piece.full_mask
    )
    p_inner = (
        (cv2.resize(piece.inner_mask, (pw, ph), interpolation=cv2.INTER_NEAREST) > 127).astype(np.uint8) * 255
        if scale != 1.0
        else piece.inner_mask
    )

    # Check if piece canvas is a full-height vertical strip with known Y coordinate
    y_min, y_max = 0, bg_h
    piece_start_x = 0
    if piece.has_alpha and abs(piece.orig_h - bg_h) <= 6 and scale == 1.0:
        y_min = max(0, piece.orig_y - 5)
        y_max = min(bg_h, piece.orig_y + ph + 5)
        piece_start_x = piece.orig_x

    bg_band = bg_bgr[y_min:y_max, :]
    dark_band = dark_map[y_min:y_max, :]
    edge_band = bg_edge[y_min:y_max, :]

    # 1. Texture NCC map (invariant to darkening -> beats decoys!)
    tex_map = _safe_match_template_masked(bg_band, p_bgr, p_inner)

    # 2. Dark silhouette map
    p_full_f = (p_full > 0).astype(np.float32)
    shape_map = cv2.matchTemplate(dark_band, p_full_f, cv2.TM_CCOEFF_NORMED)
    shape_map = np.nan_to_num(shape_map, nan=0.0, posinf=0.0, neginf=0.0)

    # 3. Silhouette contour edge map
    p_edge = _sobel_mag(p_full)
    edge_map = cv2.matchTemplate(edge_band, p_edge, cv2.TM_CCOEFF_NORMED)
    edge_map = np.nan_to_num(edge_map, nan=0.0, posinf=0.0, neginf=0.0)

    comb_map = 0.48 * tex_map + 0.34 * shape_map + 0.18 * edge_map
    min_dist = max(8, min(pw, ph) // 2)

    # Gather candidate peaks from BOTH combined map and pure shape map (to include decoys)
    seed_pts: list[tuple[int, int]] = []
    for _, px, py in _extract_peaks(comb_map, k=5, min_dist=min_dist, min_score=0.10):
        seed_pts.append((px, py))
    for _, px, py in _extract_peaks(shape_map, k=4, min_dist=min_dist, min_score=0.25):
        if all(math.hypot(px - sx, py - sy) >= min_dist for sx, sy in seed_pts):
            seed_pts.append((px, py))
    if not seed_pts:
        _, _, _, loc = cv2.minMaxLoc(comb_map)
        seed_pts.append((int(loc[0]), int(loc[1])))

    scored: list[HorizontalSolveResult] = []
    for px, py in seed_pts:
        gx = px
        gy = y_min + py
        t_sc = float(tex_map[py, px])
        s_sc = float(shape_map[py, px])
        e_sc = float(edge_map[py, px])
        seam_sc, dark_sc = compute_seam_and_dark_scores(bg_bgr, p_bgr, p_full, gx, gy)

        dark_bonus = max(0.0, dark_sc)
        # Penalize bright patches (e.g. if the un-darkened piece itself is drawn on the far left of bg!)
        dark_penalty = 0.30 if dark_sc < -0.02 else 0.0

        total = (
            0.46 * max(0.0, t_sc)
            + 0.24 * max(0.0, s_sc)
            + 0.12 * max(0.0, e_sc)
            + 0.10 * seam_sc
            + 0.08 * dark_bonus
            - dark_penalty
        )

        scored.append(
            HorizontalSolveResult(
                x=gx,
                y=gy,
                center_x=gx + pw // 2,
                center_y=gy + ph // 2,
                w=pw,
                h=ph,
                piece_start_x=piece_start_x,
                scale=round(scale, 3),
                confidence=round(float(np.clip(total, 0.0, 1.0)), 4),
                tex_score=round(t_sc, 4),
                shape_score=round(s_sc, 4),
                edge_score=round(e_sc, 4),
                seam_score=round(seam_sc, 4),
                dark_score=round(dark_sc, 4),
                candidates=[],
                piece_bgr=p_bgr,
                piece_mask=p_full,
            )
        )

    scored.sort(key=lambda r: r.confidence, reverse=True)
    winner = scored[0]
    winner.candidates = [
        {
            "x": r.x,
            "y": r.y,
            "center_x": r.center_x,
            "center_y": r.center_y,
            "w": r.w,
            "h": r.h,
            "angle": 0.0,
            "scale": r.scale,
            "total_score": r.confidence,
            "tex_score": r.tex_score,
            "shape_score": r.shape_score,
            "seam_score": r.seam_score,
            "dark_score": r.dark_score,
        }
        for r in scored[:5]
    ]
    return winner


def solve_horizontal_single_image(bg_bgr: np.ndarray) -> HorizontalSolveResult:
    """
    Solve a single screenshot of a horizontal slider captcha where the puzzle piece
    is visibly sitting on the left edge and 1+ dark cutout hole(s) appear to its right
    on the same horizontal band (e.g., Shopee web screenshot).

    Algorithm:
      1) Locate dark cutout hole blob(s) on the right side (x >= 18% of W).
      2) For each candidate hole (hx, hy, hw, hh), extract its eroded interior patch
         and cross-correlate (TM_CCOEFF_NORMED) against the left strip at the SAME y band!
         Because the real hole is a linearly darkened copy of the left piece, its interior
         correlates strongly with the piece sitting on the left — simultaneously:
           - Rejecting decoy holes
           - Finding exact piece_start_x on the left
           - Computing exact drag_distance = hole_x - piece_start_x!
    """
    bg_h, bg_w = bg_bgr.shape[:2]
    dark_map = compute_dark_map(bg_bgr)

    # Zero out the far left margin where the un-darkened piece sits
    left_cutoff = int(bg_w * 0.16)
    search_dark = dark_map.copy()
    search_dark[:, :left_cutoff] = 0.0

    # Find candidate dark cutout holes using multi-threshold connected components
    candidates_boxes: list[tuple[int, int, int, int, float]] = []
    max_d = float(search_dark.max())
    if max_d < 10.0:
        raise RuntimeError("No dark puzzle cutout detected in single-image mode")

    for frac in (0.38, 0.48, 0.58):
        thresh = max(14.0, max_d * frac)
        bw = (search_dark > thresh).astype(np.uint8) * 255
        bw = cv2.morphologyEx(bw, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        bw = cv2.morphologyEx(bw, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        num, _, stats, _ = cv2.connectedComponentsWithStats(bw)
        for i in range(1, num):
            x, y, w, h, area = stats[i]
            # Plausible puzzle piece aspect ratio & size (12%..48% of bg height)
            if (
                bg_h * 0.14 <= h <= bg_h * 0.58
                and bg_w * 0.06 <= w <= bg_w * 0.38
                and 0.45 <= (w / max(1, h)) <= 2.0
                and area >= (w * h) * 0.30
            ):
                mean_d = float(search_dark[y:y + h, x:x + w].mean())
                candidates_boxes.append((int(x), int(y), int(w), int(h), mean_d))

    # Deduplicate overlapping candidate boxes
    candidates_boxes.sort(key=lambda b: b[4], reverse=True)
    unique_boxes: list[tuple[int, int, int, int, float]] = []
    for b in candidates_boxes:
        bx, by, bw, bh, _ = b
        bcx, bcy = bx + bw / 2.0, by + bh / 2.0
        if all(
            math.hypot(bcx - (ux + uw / 2.0), bcy - (uy + uh / 2.0)) > max(12.0, min(bw, bh) * 0.45)
            for ux, uy, uw, uh, _ in unique_boxes
        ):
            unique_boxes.append(b)

    if not unique_boxes:
        # Fallback sliding box search on dark_map
        est = max(24, int(round(bg_h * 0.28)))
        box_mean = cv2.boxFilter(search_dark, cv2.CV_32F, (est, est))
        _, mval, _, mloc = cv2.minMaxLoc(box_mean)
        hx = max(left_cutoff, int(mloc[0]) - est // 2)
        hy = max(0, int(mloc[1]) - est // 2)
        unique_boxes.append((hx, hy, min(est, bg_w - hx), min(est, bg_h - hy), float(mval)))

    # Score each hole candidate by matching its darkened interior against the left-side piece strip
    scored: list[HorizontalSolveResult] = []
    bg_gray = cv2.cvtColor(bg_bgr, cv2.COLOR_BGR2GRAY)
    bg_edge = _sobel_mag(bg_gray)

    for hx, hy, hw, hh, mean_d in unique_boxes[:6]:
        # Crop slightly inset interior of the dark hole (avoids outer outline)
        pad_in = max(2, min(5, min(hw, hh) // 8))
        ix0, iy0 = hx + pad_in, hy + pad_in
        ix1, iy1 = hx + hw - pad_in, hy + hh - pad_in
        if ix1 - ix0 < 8 or iy1 - iy0 < 8:
            ix0, iy0, ix1, iy1 = hx, hy, hx + hw, hy + hh
        hole_patch = bg_bgr[iy0:iy1, ix0:ix1]
        ph, pw = hole_patch.shape[:2]

        # Left strip on same Y band (piece sits at the same Y height as the real hole!)
        strip_y0 = max(0, iy0 - 6)
        strip_y1 = min(bg_h, iy1 + 6)
        strip_x1 = min(hx - 4, max(pw + 12, int(bg_w * 0.34)))
        if strip_x1 <= pw or (strip_y1 - strip_y0) < ph:
            piece_x = 0
            tex_sc = 0.25
        else:
            left_strip = bg_bgr[strip_y0:strip_y1, 0:strip_x1]
            res = cv2.matchTemplate(left_strip, hole_patch, cv2.TM_CCOEFF_NORMED)
            res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
            _, max_v, _, max_loc = cv2.minMaxLoc(res)
            tex_sc = float(np.clip(max_v, 0.0, 1.0))
            # Recover piece's top-left x (subtracting pad_in)
            piece_x = max(0, int(max_loc[0]) - pad_in)

        # Edge strength along hole perimeter
        border_mask = np.zeros((hh, hw), dtype=np.uint8)
        cv2.rectangle(border_mask, (0, 0), (hw - 1, hh - 1), 255, 2)
        hole_edge = float(bg_edge[hy:hy + hh, hx:hx + hw][border_mask > 0].mean()) / 120.0
        edge_sc = float(np.clip(hole_edge, 0.0, 1.0))
        dark_sc = float(np.clip(mean_d / 45.0, 0.0, 1.0))

        # Crop the matched piece on the left to compute seam score on the hole!
        seam_sc = 0.5
        piece_bgr = None
        piece_mask = np.full((hh, hw), 255, dtype=np.uint8)
        if piece_x + hw <= bg_w and hy + hh <= bg_h:
            piece_bgr = bg_bgr[hy:hy + hh, piece_x:piece_x + hw].copy()
            seam_sc, _ = compute_seam_and_dark_scores(bg_bgr, piece_bgr, piece_mask, hx, hy)

        total = 0.52 * tex_sc + 0.26 * dark_sc + 0.12 * edge_sc + 0.10 * seam_sc

        scored.append(
            HorizontalSolveResult(
                x=hx,
                y=hy,
                center_x=hx + hw // 2,
                center_y=hy + hh // 2,
                w=hw,
                h=hh,
                piece_start_x=piece_x,
                scale=1.0,
                confidence=round(float(np.clip(total, 0.0, 1.0)), 4),
                tex_score=round(tex_sc, 4),
                shape_score=round(dark_sc, 4),
                edge_score=round(edge_sc, 4),
                seam_score=round(seam_sc, 4),
                dark_score=round(dark_sc, 4),
                candidates=[],
                piece_bgr=piece_bgr,
                piece_mask=piece_mask,
            )
        )

    scored.sort(key=lambda r: r.confidence, reverse=True)
    winner = scored[0]
    winner.candidates = [
        {
            "x": r.x,
            "y": r.y,
            "center_x": r.center_x,
            "center_y": r.center_y,
            "w": r.w,
            "h": r.h,
            "angle": 0.0,
            "scale": 1.0,
            "total_score": r.confidence,
            "tex_score": r.tex_score,
            "shape_score": r.shape_score,
            "seam_score": r.seam_score,
            "dark_score": r.dark_score,
        }
        for r in scored[:5]
    ]
    return winner
