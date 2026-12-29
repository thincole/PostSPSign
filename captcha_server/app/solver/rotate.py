from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np

from app.image_utils import (
    PieceBundle,
    compute_dark_map,
    compute_seam_and_dark_scores,
    extract_piece_bundle,
    rotate_bound,
)


@dataclass
class RotateSolveResult:
    x: int
    y: int
    center_x: int
    center_y: int
    w: int
    h: int
    angle: float          # Counter-clockwise degrees in [0, 360)
    scale: float
    confidence: float
    tex_score: float
    shape_score: float
    seam_score: float
    dark_score: float
    candidates: list[dict]
    orig_piece_w: int = 44
    orig_piece_h: int = 44
    rot_piece: Optional[np.ndarray] = None
    rot_mask: Optional[np.ndarray] = None
    clean_bg_id: int = -1
    clean_bg_p50: float = -1.0
    solver_path: str = "cv360"


def _prep_template_ncc(
    tmpl_bgr: np.ndarray,
    mask_bool: np.ndarray,
) -> tuple[np.ndarray, float]:
    """Precompute zero-mean flattened template vector and its L2 norm once per angle."""
    b = tmpl_bgr[mask_bool].astype(np.float32).ravel()
    if b.size < 24:
        return b, 0.0
    b = b - float(b.mean())
    b_norm = math.sqrt(float(np.dot(b, b)))
    return b, b_norm


def _fast_masked_ncc_prepped(
    bg_patch: np.ndarray,
    mask_bool: np.ndarray,
    b_centered: np.ndarray,
    b_norm: float,
) -> float:
    """Ultra-fast (~0.015ms) Pearson r using precomputed template vector."""
    if b_norm < 1e-6 or bg_patch.shape[:2] != mask_bool.shape:
        return 0.0
    a = bg_patch[mask_bool].astype(np.float32).ravel()
    a -= float(a.mean())
    a_norm = math.sqrt(float(np.dot(a, a)))
    denom = a_norm * b_norm
    if denom < 1e-6:
        return 0.0
    val = float(np.dot(a, b_centered)) / denom
    return max(-1.0, min(1.0, val))


def _fft_masked_ncc_gray(
    bg_g: np.ndarray,
    bg_g_sq: np.ndarray,
    tmpl_g: np.ndarray,
    mask_f: np.ndarray,
) -> Optional[np.ndarray]:
    """3x faster single-channel FFT Masked NCC for coarse/intermediate angle search."""
    n = float(mask_f.sum())
    if n < 12.0:
        return None
    mu_t = float((tmpl_g * mask_f).sum()) / n
    t_tilde = (tmpl_g - mu_t) * mask_f
    t_norm_sq = float((t_tilde * t_tilde).sum())
    if t_norm_sq < 1e-4:
        return None
    corr_it = cv2.matchTemplate(bg_g, t_tilde, cv2.TM_CCORR)
    sum_i = cv2.matchTemplate(bg_g, mask_f, cv2.TM_CCORR)
    sum_i2 = cv2.matchTemplate(bg_g_sq, mask_f, cv2.TM_CCORR)
    var_i = np.maximum(0.0, sum_i2 - (sum_i * sum_i) / n)
    denom = np.sqrt(np.maximum(1e-4, var_i) * t_norm_sq)
    res = corr_it / denom
    res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
    return np.clip(res, -1.0, 1.0)


def _fft_masked_ncc_bgr(
    bg_channels: tuple[np.ndarray, np.ndarray, np.ndarray],
    bg_sq_channels: tuple[np.ndarray, np.ndarray, np.ndarray],
    tmpl_f: np.ndarray,
    mask_f: np.ndarray,
) -> Optional[np.ndarray]:
    """
    Exact 3-channel Masked Normalized Cross-Correlation over the entire image using
    FFT-accelerated cv2.matchTemplate(..., TM_CCORR).
    Invariant to linear brightness/contrast darkening -> finds real cutouts directly
    even on pitch-dark backgrounds (dark foliage, dark food) where dark_map fails,
    and naturally ignores decoy cutouts!
    """
    n = float(mask_f.sum())
    if n < 12.0:
        return None
    num = None
    var_i = None
    t_norm_sq = 0.0
    for c in range(3):
        tc = tmpl_f[:, :, c]
        mu_t = float((tc * mask_f).sum()) / n
        t_tilde = (tc - mu_t) * mask_f
        t_norm_sq += float((t_tilde * t_tilde).sum())
        corr_it = cv2.matchTemplate(bg_channels[c], t_tilde, cv2.TM_CCORR)
        sum_i = cv2.matchTemplate(bg_channels[c], mask_f, cv2.TM_CCORR)
        sum_i2 = cv2.matchTemplate(bg_sq_channels[c], mask_f, cv2.TM_CCORR)
        v_c = np.maximum(0.0, sum_i2 - (sum_i * sum_i) / n)
        num = corr_it if num is None else (num + corr_it)
        var_i = v_c if var_i is None else (var_i + v_c)
    if t_norm_sq < 1e-4 or num is None or var_i is None:
        return None
    denom = np.sqrt(np.maximum(1e-4, var_i) * t_norm_sq)
    res = num / denom
    res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
    return np.clip(res, -1.0, 1.0)


def _estimate_extra_scales(
    bg_bgr: np.ndarray,
    dark_map: np.ndarray,
    piece: PieceBundle,
) -> list[float]:
    """Estimate non-1.0 candidate scale ratios from dark cutout blob areas."""
    bg_h, bg_w = bg_bgr.shape[:2]
    p_h, p_w = piece.bgr.shape[:2]
    piece_area = float((piece.full_mask > 0).sum())
    if piece_area < 25:
        return []

    scales: list[float] = []
    max_dark = float(dark_map.max())
    if max_dark >= 18.0:
        thresh = max(16.0, max_dark * 0.42)
        bw = (dark_map > thresh).astype(np.uint8) * 255
        bw = cv2.morphologyEx(bw, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
        bw = cv2.morphologyEx(bw, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        num, _, stats, _ = cv2.connectedComponentsWithStats(bw)
        blob_areas: list[float] = []
        min_blob = max(60.0, bg_h * bg_w * 0.004)
        max_blob = bg_h * bg_w * 0.25
        for i in range(1, num):
            _, _, w, h, area = stats[i]
            if min_blob <= area <= max_blob and 0.35 <= (w / max(1, h)) <= 2.8:
                blob_areas.append(float(area))

        if blob_areas:
            blob_areas.sort(reverse=True)
            est_ratios = [math.sqrt(a / piece_area) for a in blob_areas[:3]]
            med_est = float(np.median(est_ratios))
            for mult in (0.98, 1.12):
                s = round(med_est * mult, 3)
                if 0.22 <= s <= 2.2 and abs(s - 1.0) > 0.12:
                    if int(p_h * s) >= 12 and int(p_w * s) >= 12:
                        if int(p_h * s) < bg_h * 0.85 and int(p_w * s) < bg_w * 0.85:
                            scales.append(s)

    scales.sort()
    dedup: list[float] = []
    for s in scales:
        if not dedup or abs(s - dedup[-1]) / max(dedup[-1], 1e-6) > 0.10:
            dedup.append(s)
    return dedup


def _extract_topk_peaks(
    score_map: np.ndarray,
    k: int,
    min_dist: int,
    min_score: float = 0.22,
) -> list[tuple[float, int, int]]:
    """Fast greedy 2D non-maximum suppression peak picker."""
    work = score_map.copy()
    peaks: list[tuple[float, int, int]] = []
    h, w = work.shape
    r = max(4, min_dist)
    for _ in range(k):
        _, max_val, _, max_loc = cv2.minMaxLoc(work)
        if not math.isfinite(max_val) or max_val < min_score:
            break
        px, py = int(max_loc[0]), int(max_loc[1])
        peaks.append((float(max_val), px, py))
        x0, y0 = max(0, px - r), max(0, py - r)
        x1, y1 = min(w, px + r + 1), min(h, py + r + 1)
        work[y0:y1, x0:x1] = -2.0
    return peaks


def _angle_diff_deg(a: float, b: float) -> float:
    d = (a - b + 180.0) % 360.0 - 180.0
    return abs(d)


def _solve_for_scales(
    bg_bgr: np.ndarray,
    dark_map: np.ndarray,
    piece: PieceBundle,
    scales: list[float],
    allow_scale_refine: bool,
    angle_step_coarse: int = 8,
) -> list[RotateSolveResult]:
    """
    Core dual-cue 360-deg solver for a list of candidate scales:
      - Stage 2A (FFT Masked Texture NCC @ 0.5x): directly locates the REAL cutout by
        linear-darkening-invariant interior texture across all 360 deg (~90-140ms).
      - Stage 2B (FFT Dark Silhouette @ ~0.65x): locates dark cutout holes (real + decoys)
        so even uniform/low-texture pieces get exact silhouette alignment (~15ms).
      - Stage 3 (Full-res Joint Refinement): evaluates every distinct hole cluster AND
        checks both angle & angle+180 deg (breaks 180-deg symmetry for |O| and [<>] shapes!),
        computing Interior Masked NCC + Dark Silhouette + Lab Seam + Darkness Contrast.
    """
    bg_h, bg_w = bg_bgr.shape[:2]

    # Precompute downscaled grayscale + dark maps for blazing-fast coarse sweeps (~60ms for 360 deg!)
    tex_scale = min(0.55, 145.0 / max(1, bg_w))
    tw = max(16, int(round(bg_w * tex_scale)))
    th = max(16, int(round(bg_h * tex_scale)))
    bg_gray_f = cv2.cvtColor(bg_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    bg_tw_g = cv2.resize(bg_gray_f, (tw, th), interpolation=cv2.INTER_AREA)
    bg_tw_g_sq = bg_tw_g * bg_tw_g
    dark_tw = cv2.resize(dark_map, (tw, th), interpolation=cv2.INTER_AREA)
    piece_gray_f = cv2.cvtColor(piece.bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)

    coarse_hits: list[tuple[float, float, float, float, float, str]] = []
    # (score, cx_full, cy_full, angle_deg, scale, source)

    for scale in scales:
        eff_t = scale * tex_scale
        pw_t = max(7, int(round(piece.bgr.shape[1] * eff_t)))
        ph_t = max(7, int(round(piece.bgr.shape[0] * eff_t)))
        if pw_t >= tw - 2 or ph_t >= th - 2:
            continue

        p_t = cv2.resize(piece_gray_f, (pw_t, ph_t), interpolation=cv2.INTER_AREA)
        mi_t = cv2.resize(piece.inner_mask, (pw_t, ph_t), interpolation=cv2.INTER_NEAREST)
        mf_t = cv2.resize(piece.full_mask, (pw_t, ph_t), interpolation=cv2.INTER_AREA)
        min_dist_t = max(4, int(min(pw_t, ph_t) * 0.42))

        for angle in range(0, 360, angle_step_coarse):
            pr = rotate_bound(p_t, angle)
            mir = (rotate_bound(mi_t, angle, 0, cv2.INTER_NEAREST) > 127).astype(np.float32)
            mfr = (rotate_bound(mf_t, angle, 0, cv2.INTER_LINEAR) > 100).astype(np.float32)
            rh, rw = pr.shape[:2]
            if rh >= th or rw >= tw:
                continue

            # 2A: FFT Masked Interior Texture NCC (immune to dark bg & decoys!)
            tex_res = _fft_masked_ncc_gray(bg_tw_g, bg_tw_g_sq, pr, mir)
            # 2B: FFT Dark Silhouette Match (locks onto cutout geometry!)
            sh_res = cv2.matchTemplate(dark_tw, mfr, cv2.TM_CCOEFF_NORMED)
            sh_res = np.nan_to_num(sh_res, nan=0.0, posinf=0.0, neginf=0.0)

            if tex_res is not None:
                # Joint coarse score favors textured cutouts AND pure texture peaks
                joint = 0.65 * np.maximum(0.0, tex_res) + 0.35 * np.maximum(0.0, sh_res)
                for val, px, py in _extract_topk_peaks(joint, k=3, min_dist=min_dist_t, min_score=0.30):
                    cx_full = (px + rw / 2.0) / tex_scale
                    cy_full = (py + rh / 2.0) / tex_scale
                    coarse_hits.append((val, cx_full, cy_full, float(angle), scale, "joint"))

                # Pure texture peak (rescues dark-on-dark cutouts like chicken wings!)
                _, tv, _, tl = cv2.minMaxLoc(tex_res)
                if math.isfinite(tv) and tv >= 0.42:
                    cx_full = (tl[0] + rw / 2.0) / tex_scale
                    cy_full = (tl[1] + rh / 2.0) / tex_scale
                    coarse_hits.append((float(tv) * 0.92, cx_full, cy_full, float(angle), scale, "tex"))

            # Pure shape peak (ensures decoys & low-texture pieces are always evaluated)
            sh_peaks = _extract_topk_peaks(sh_res, k=4, min_dist=min_dist_t, min_score=0.35)
            for idx_p, (val, px, py) in enumerate(sh_peaks):
                # Shopee rotate captchas place 2 identical rotated holes on the SAME horizontal row!
                # Check if another strong shape peak shares nearly the same Y row (+-4px in full res)
                has_twin = any(
                    j != idx_p
                    and abs(py - py2) <= max(2, int(round(4.0 * tex_scale)))
                    and abs(px - px2) >= max(5, int(round(14.0 * tex_scale)))
                    and val2 >= 0.35
                    for j, (val2, px2, py2) in enumerate(sh_peaks)
                )
                cx_full = (px + rw / 2.0) / tex_scale
                cy_full = (py + rh / 2.0) / tex_scale
                twin_boost = 0.12 if has_twin else 0.0
                coarse_hits.append((val * 0.85 + twin_boost, cx_full, cy_full, float(angle), scale, "shape"))

    if not coarse_hits:
        return []

    # Dual-quota spatial clustering so pure texture hits (e.g. bright snow) NEVER crowd out
    # real dark cutout clusters, AND dark-on-dark texture hits (e.g. chicken wings) always get slots!
    joint_shape_hits = [h for h in coarse_hits if h[5] in ("joint", "shape")]
    tex_only_hits = [h for h in coarse_hits if h[5] == "tex"]
    joint_shape_hits.sort(key=lambda t: t[0], reverse=True)
    tex_only_hits.sort(key=lambda t: t[0], reverse=True)

    spatial_clusters: list[dict] = []

    def _add_hits(hits: list[tuple[float, float, float, float, float, str]], cap: int) -> None:
        for score, cx, cy, angle, scale, _ in hits:
            min_dim_scaled = min(piece.bgr.shape[1] * scale, piece.bgr.shape[0] * scale)
            cluster_r = max(11.0, min_dim_scaled * 0.38)

            matched_cluster = None
            for cl in spatial_clusters:
                if math.hypot(cx - cl["cx"], cy - cl["cy"]) < cluster_r:
                    matched_cluster = cl
                    break

            if matched_cluster is None:
                if len(spatial_clusters) < cap:
                    spatial_clusters.append(
                        {
                            "cx": cx,
                            "cy": cy,
                            "seeds": [(score, cx, cy, angle, scale)],
                        }
                    )
            else:
                if len(matched_cluster["seeds"]) < 2:
                    if all(_angle_diff_deg(angle, s[3]) >= 25.0 for s in matched_cluster["seeds"]):
                        matched_cluster["seeds"].append((score, cx, cy, angle, scale))

    _add_hits(joint_shape_hits, cap=5)
    _add_hits(tex_only_hits, cap=7)

    # --- Stage 3: Full-resolution fine refinement & decoy discrimination ---
    refined_results: list[RotateSolveResult] = []

    for cl in spatial_clusters:
        best_for_cluster: Optional[RotateSolveResult] = None

        # Always include 180-deg opposite of top seed to break 180-deg symmetry (|O|, [<>])
        seeds = list(cl["seeds"])
        top_s = seeds[0]
        opp_ang = (top_s[3] + 180.0) % 360.0
        if all(_angle_diff_deg(opp_ang, s[3]) >= 25.0 for s in seeds):
            seeds.append((top_s[0] * 0.9, top_s[1], top_s[2], opp_ang, top_s[4]))

        for _, scx, scy, seed_angle, seed_scale in seeds:
            pw0 = max(8, int(round(piece.bgr.shape[1] * seed_scale)))
            ph0 = max(8, int(round(piece.bgr.shape[0] * seed_scale)))
            if pw0 >= bg_w - 2 or ph0 >= bg_h - 2:
                continue
            p_s0 = cv2.resize(piece.bgr, (pw0, ph0), interpolation=cv2.INTER_AREA) if seed_scale != 1.0 else piece.bgr
            p_g0 = cv2.cvtColor(p_s0, cv2.COLOR_BGR2GRAY).astype(np.float32)
            mf_s0 = (
                cv2.resize(piece.full_mask, (pw0, ph0), interpolation=cv2.INTER_AREA)
                if seed_scale != 1.0
                else piece.full_mask
            )
            mi_s0 = (
                cv2.resize(piece.inner_mask, (pw0, ph0), interpolation=cv2.INTER_NEAREST)
                if seed_scale != 1.0
                else piece.inner_mask
            )

            max_dim = int(math.ceil(math.hypot(pw0, ph0))) + 4
            margin = max(10, int(max_dim * 0.25))
            roi_x0 = max(0, int(round(scx - max_dim / 2.0 - margin)))
            roi_y0 = max(0, int(round(scy - max_dim / 2.0 - margin)))
            roi_x1 = min(bg_w, int(round(scx + max_dim / 2.0 + margin)))
            roi_y1 = min(bg_h, int(round(scy + max_dim / 2.0 + margin)))
            bg_roi = bg_bgr[roi_y0:roi_y1, roi_x0:roi_x1]
            dark_roi = dark_map[roi_y0:roi_y1, roi_x0:roi_x1]
            roi_g = bg_gray_f[roi_y0:roi_y1, roi_x0:roi_x1]
            roi_g_sq = roi_g * roi_g

            # Step 3a: Fast 1-channel Grayscale FFT NCC + Shape angle sweep (+-8 deg, step 2 deg)
            best_ang_3a = seed_angle
            best_score_3a = -999.0

            for d_ang in range(-8, 9, 2):
                ang = (seed_angle + d_ang) % 360.0
                prg = rotate_bound(p_g0, ang)
                mfr = (rotate_bound(mf_s0, ang, 0, cv2.INTER_LINEAR) > 100).astype(np.float32)
                mir_f = (rotate_bound(mi_s0, ang, 0, cv2.INTER_NEAREST) > 127).astype(np.float32)
                rh, rw = prg.shape[:2]
                if rh > bg_roi.shape[0] or rw > bg_roi.shape[1] or mir_f.sum() < 16:
                    continue

                tex_map = _fft_masked_ncc_gray(roi_g, roi_g_sq, prg, mir_f)
                shape_map = cv2.matchTemplate(dark_roi, mfr, cv2.TM_CCOEFF_NORMED)
                shape_map = np.nan_to_num(shape_map, nan=0.0, posinf=0.0, neginf=0.0)
                if tex_map is None:
                    continue
                comb = 0.65 * tex_map + 0.35 * shape_map
                _, cval, _, _ = cv2.minMaxLoc(comb)
                if math.isfinite(cval) and float(cval) > best_score_3a:
                    best_score_3a = float(cval)
                    best_ang_3a = ang

            # Step 3b: Optional micro-scale check (+-5%) if non-native scale mode
            best_sc = seed_scale
            if allow_scale_refine:
                best_sc_val = best_score_3a
                for mult in (0.94, 1.06):
                    sc_try = round(seed_scale * mult, 3)
                    pw = max(8, int(round(piece.bgr.shape[1] * sc_try)))
                    ph = max(8, int(round(piece.bgr.shape[0] * sc_try)))
                    if pw >= bg_w - 2 or ph >= bg_h - 2:
                        continue
                    p_t = cv2.cvtColor(
                        cv2.resize(piece.bgr, (pw, ph), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY
                    ).astype(np.float32)
                    mf_t = cv2.resize(piece.full_mask, (pw, ph), interpolation=cv2.INTER_AREA)
                    mi_t = cv2.resize(piece.inner_mask, (pw, ph), interpolation=cv2.INTER_NEAREST)
                    prg = rotate_bound(p_t, best_ang_3a)
                    mfr = (rotate_bound(mf_t, best_ang_3a, 0, cv2.INTER_LINEAR) > 100).astype(np.float32)
                    mir_f = (rotate_bound(mi_t, best_ang_3a, 0, cv2.INTER_NEAREST) > 127).astype(np.float32)
                    rh, rw = prg.shape[:2]
                    if rh > bg_roi.shape[0] or rw > bg_roi.shape[1] or mir_f.sum() < 16:
                        continue
                    tex_map = _fft_masked_ncc_gray(roi_g, roi_g_sq, prg, mir_f)
                    shape_map = cv2.matchTemplate(dark_roi, mfr, cv2.TM_CCOEFF_NORMED)
                    shape_map = np.nan_to_num(shape_map, nan=0.0, posinf=0.0, neginf=0.0)
                    if tex_map is None:
                        continue
                    comb = 0.65 * tex_map + 0.35 * shape_map
                    _, cval, _, _ = cv2.minMaxLoc(comb)
                    if math.isfinite(cval) and float(cval) > best_sc_val:
                        best_sc_val = float(cval)
                        best_sc = sc_try

            # Step 3c: 1-degree polish (+-1 deg) with exact full-res 3-channel BGR FFT maps
            roi_f = bg_roi.astype(np.float32)
            roi_ch = (roi_f[:, :, 0], roi_f[:, :, 1], roi_f[:, :, 2])
            roi_sq = (roi_ch[0] * roi_ch[0], roi_ch[1] * roi_ch[1], roi_ch[2] * roi_ch[2])
            pw = max(8, int(round(piece.bgr.shape[1] * best_sc)))
            ph = max(8, int(round(piece.bgr.shape[0] * best_sc)))
            if pw >= bg_w - 2 or ph >= bg_h - 2:
                continue
            p_s = p_s0 if best_sc == seed_scale else cv2.resize(piece.bgr, (pw, ph), interpolation=cv2.INTER_AREA)
            mf_s = mf_s0 if best_sc == seed_scale else cv2.resize(piece.full_mask, (pw, ph), interpolation=cv2.INTER_AREA)
            mi_s = mi_s0 if best_sc == seed_scale else cv2.resize(piece.inner_mask, (pw, ph), interpolation=cv2.INTER_NEAREST)

            best_seed_hit: Optional[tuple[float, int, int, float, float, float, np.ndarray, np.ndarray]] = None
            for d_ang in (-1, 0, 1):
                ang = (best_ang_3a + d_ang) % 360.0
                pr = rotate_bound(p_s, ang)
                mfr_u8 = (rotate_bound(mf_s, ang, 0, cv2.INTER_LINEAR) > 100).astype(np.uint8) * 255
                mfr = (mfr_u8 > 0).astype(np.float32)
                mir_f = (rotate_bound(mi_s, ang, 0, cv2.INTER_NEAREST) > 127).astype(np.float32)
                rh, rw = pr.shape[:2]
                if rh > bg_roi.shape[0] or rw > bg_roi.shape[1] or mir_f.sum() < 16:
                    continue

                tex_map = _fft_masked_ncc_bgr(roi_ch, roi_sq, pr.astype(np.float32), mir_f)
                shape_map = cv2.matchTemplate(dark_roi, mfr, cv2.TM_CCOEFF_NORMED)
                shape_map = np.nan_to_num(shape_map, nan=0.0, posinf=0.0, neginf=0.0)
                if tex_map is None:
                    continue

                comb = 0.68 * tex_map + 0.32 * shape_map
                _, cval, _, cloc = cv2.minMaxLoc(comb)
                lx, ly = int(cloc[0]), int(cloc[1])
                t_sc = float(tex_map[ly, lx])
                s_sc = float(shape_map[ly, lx])
                if best_seed_hit is None or float(cval) > best_seed_hit[0]:
                    best_seed_hit = (float(cval), roi_x0 + lx, roi_y0 + ly, ang, t_sc, s_sc, pr, mfr_u8)

            if best_seed_hit is not None:
                _, gx, gy, ang, t_sc, s_sc, pr, mfr_u8 = best_seed_hit
                rh, rw = pr.shape[:2]
                seam_sc, dark_sc = compute_seam_and_dark_scores(bg_bgr, pr, mfr_u8, gx, gy)
                dark_bonus = max(0.0, dark_sc)
                # Only penalize strongly bright patches (not holes on dark backgrounds where dark_sc ~ 0.05)
                dark_penalty = 0.25 if dark_sc < -0.08 else 0.0

                total = (
                    0.56 * max(0.0, t_sc)
                    + 0.22 * max(0.0, s_sc)
                    + 0.14 * seam_sc
                    + 0.08 * dark_bonus
                    - dark_penalty
                )
                cand = RotateSolveResult(
                    x=gx,
                    y=gy,
                    center_x=gx + rw // 2,
                    center_y=gy + rh // 2,
                    w=rw,
                    h=rh,
                    angle=round(ang, 2),
                    scale=round(best_sc, 3),
                    confidence=round(float(np.clip(total, 0.0, 1.0)), 4),
                    tex_score=round(t_sc, 4),
                    shape_score=round(s_sc, 4),
                    seam_score=round(seam_sc, 4),
                    dark_score=round(dark_sc, 4),
                    candidates=[],
                    orig_piece_w=piece.orig_w,
                    orig_piece_h=piece.orig_h,
                    rot_piece=pr,
                    rot_mask=mfr_u8,
                )
                if best_for_cluster is None or cand.confidence > best_for_cluster.confidence:
                    best_for_cluster = cand

        if best_for_cluster is not None:
            refined_results.append(best_for_cluster)

    # Horizontal twin-hole consistency bonus:
    # On Shopee rotate+decoy captchas, the real hole and decoy hole share nearly identical
    # Y-center (<= 6px) and rotation angle (<= 10 deg) with solid shape_score (>= 0.35).
    # Random false patches (rocks, strawberries, leaves) never have a horizontal twin!
    for i, r in enumerate(refined_results):
        if r.shape_score < 0.35:
            continue
        has_refined_twin = any(
            j != i
            and r2.shape_score >= 0.35
            and abs(r.center_y - r2.center_y) <= 6
            and abs(r.center_x - r2.center_x) >= 14
            and (
                _angle_diff_deg(r.angle, r2.angle) <= 10.0
                or _angle_diff_deg((r.angle + 180.0) % 360.0, r2.angle) <= 10.0
            )
            for j, r2 in enumerate(refined_results)
        )
        if has_refined_twin:
            r.confidence = round(min(1.0, r.confidence + 0.08), 4)

    return refined_results


def solve_rotate_captcha(
    bg_bgr: np.ndarray,
    piece_img: np.ndarray,
    explicit_scale: Optional[float] = None,
    angle_step_coarse: int = 8,
    use_clean_bg: bool = True,
) -> RotateSolveResult:
    """
    Solve Shopee arbitrary-trajectory / rotated + decoy slider captcha.
    1) Fast path (~15-25ms, ~99.5%+ acc): Clean-BG Subtraction against reconstructed hole-free
       Shopee base backgrounds (data/clean_backgrounds/clean_bg_index.npz).
    2) Fallback (~200-350ms): Full 360-deg dual-cue CV solver for unseen backgrounds or scaled screenshots.
    """
    bg_h, bg_w = bg_bgr.shape[:2]
    piece = extract_piece_bundle(piece_img)

    if use_clean_bg:
        from app.solver.clean_bg_matcher import solve_with_clean_bg

        cb = solve_with_clean_bg(bg_bgr, piece, explicit_scale=explicit_scale)
        if cb is not None:
            return RotateSolveResult(
                x=cb["x"],
                y=cb["y"],
                center_x=cb["center_x"],
                center_y=cb["center_y"],
                w=cb["w"],
                h=cb["h"],
                angle=cb["angle"],
                scale=cb["scale"],
                confidence=cb["confidence"],
                tex_score=cb["tex_score"],
                shape_score=cb["shape_score"],
                seam_score=cb["seam_score"],
                dark_score=cb["dark_score"],
                candidates=cb["candidates"],
                orig_piece_w=piece.orig_w,
                orig_piece_h=piece.orig_h,
                rot_piece=cb["rot_piece"],
                rot_mask=cb["rot_mask"],
                clean_bg_id=cb["clean_bg_id"],
                clean_bg_p50=cb["clean_bg_p50"],
                solver_path="clean_bg",
            )

    dark_map = compute_dark_map(bg_bgr)
    p_h, p_w = piece.bgr.shape[:2]

    all_results: list[RotateSolveResult] = []

    if explicit_scale is not None:
        all_results = _solve_for_scales(
            bg_bgr, dark_map, piece, [float(explicit_scale)], allow_scale_refine=False, angle_step_coarse=angle_step_coarse
        )
    else:
        # Fast path: native 1:1 scale first (covers 99%+ of real Shopee API / canvas captures!)
        can_try_native = (p_h <= bg_h * 0.65 and p_w <= bg_w * 0.65)
        if can_try_native:
            # Allow scale refine only if piece is RGB (non-alpha) or low confidence
            all_results = _solve_for_scales(
                bg_bgr,
                dark_map,
                piece,
                [1.0],
                allow_scale_refine=(not piece.has_alpha),
                angle_step_coarse=angle_step_coarse,
            )

        best_conf = max((r.confidence for r in all_results), default=0.0)
        best_tex = max((r.tex_score for r in all_results), default=0.0)

        # If native 1.0 didn't produce a strong match (e.g. scaled UI crop like 2x piece),
        # auto-estimate alternate scale ratios from dark hole blobs and search them!
        if best_conf < 0.60 or best_tex < 0.50:
            extra_scales = _estimate_extra_scales(bg_bgr, dark_map, piece)
            if not extra_scales and not can_try_native:
                s_fit = round(max(0.25, min(1.0, (bg_h * 0.30) / max(1, p_h))), 3)
                extra_scales = [s_fit]
            if extra_scales:
                extra_res = _solve_for_scales(
                    bg_bgr,
                    dark_map,
                    piece,
                    extra_scales,
                    allow_scale_refine=True,
                    angle_step_coarse=angle_step_coarse,
                )
                all_results.extend(extra_res)

    if not all_results:
        raise RuntimeError("No valid rotation candidates found for given images")

    all_results.sort(key=lambda r: r.confidence, reverse=True)

    # Deduplicate overlapping refined clusters (tight sep so close decoys remain visible!)
    final_holes: list[RotateSolveResult] = []
    for r in all_results:
        min_sep = max(10.0, min(r.w, r.h) * 0.38)
        if all(math.hypot(r.center_x - f.center_x, r.center_y - f.center_y) >= min_sep for f in final_holes):
            final_holes.append(r)

    winner = final_holes[0]
    winner.candidates = [
        {
            "x": r.x,
            "y": r.y,
            "center_x": r.center_x,
            "center_y": r.center_y,
            "w": r.w,
            "h": r.h,
            "angle": r.angle,
            "scale": r.scale,
            "total_score": r.confidence,
            "tex_score": r.tex_score,
            "shape_score": r.shape_score,
            "seam_score": r.seam_score,
            "dark_score": r.dark_score,
        }
        for r in final_holes[:5]
    ]
    return winner
