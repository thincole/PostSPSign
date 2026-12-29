from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np


@dataclass
class PieceBundle:
    """Cropped puzzle piece with tight bounding box and masks."""

    bgr: np.ndarray          # Cropped BGR image (H, W, 3)
    full_mask: np.ndarray    # Binary uint8 mask (0 or 255) of full piece silhouette
    inner_mask: np.ndarray   # Eroded uint8 mask (0 or 255) excluding white border/glow
    orig_x: int              # Left offset inside original piece canvas
    orig_y: int              # Top offset inside original piece canvas
    orig_w: int              # Original piece canvas width
    orig_h: int              # Original piece canvas height
    has_alpha: bool


def decode_image_bytes(raw: bytes) -> np.ndarray:
    arr = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError("Unable to decode image bytes")
    return img


def decode_base64_image(b64_str: str) -> np.ndarray:
    s = b64_str.strip()
    if "," in s and s[:40].lower().startswith("data:"):
        s = s.split(",", 1)[1]
    s = "".join(s.split())
    # Fix missing base64 padding if needed
    pad = (-len(s)) % 4
    if pad:
        s += "=" * pad
    raw = base64.b64decode(s)
    return decode_image_bytes(raw)


def encode_image_base64(img_bgr: np.ndarray, ext: str = ".png") -> str:
    ok, buf = cv2.imencode(ext, img_bgr)
    if not ok:
        raise ValueError("Failed to encode image")
    return base64.b64encode(buf.tobytes()).decode("ascii")


def to_bgr(img: np.ndarray) -> np.ndarray:
    if img.ndim == 2:
        return cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.shape[2] == 4:
        # Composite onto neutral background for BGR if needed
        alpha = img[:, :, 3:4].astype(np.float32) / 255.0
        bgr = img[:, :, :3].astype(np.float32)
        return np.clip(bgr * alpha + 255.0 * (1.0 - alpha), 0, 255).astype(np.uint8)
    return img[:, :, :3].copy()


def extract_piece_bundle(piece_img: np.ndarray) -> PieceBundle:
    """
    Extract tight cropped piece BGR, full silhouette mask, and eroded inner mask.
    Supports:
      1) RGBA PNG with transparent background (standard Shopee API)
      2) RGB image on white/light background with soft drop-shadow (like web crops)
      3) RGB image on solid black background
    """
    orig_h, orig_w = piece_img.shape[:2]
    has_alpha = False

    if piece_img.ndim == 3 and piece_img.shape[2] == 4:
        alpha = piece_img[:, :, 3]
        if (alpha < 200).any() and (alpha > 128).any():
            has_alpha = True
            bgr_full = piece_img[:, :, :3].copy()
            mask_full = (alpha > 160).astype(np.uint8) * 255
        else:
            bgr_full = piece_img[:, :, :3].copy()
            mask_full = _extract_rgb_piece_mask(bgr_full)
    else:
        bgr_full = to_bgr(piece_img)
        mask_full = _extract_rgb_piece_mask(bgr_full)

    # Clean tiny noise specks
    mask_full = cv2.morphologyEx(mask_full, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))

    ys, xs = np.where(mask_full > 0)
    if len(xs) == 0 or len(ys) == 0:
        # Fallback: treat entire image as piece
        mask_full = np.full((orig_h, orig_w), 255, dtype=np.uint8)
        x0, y0, x1, y1 = 0, 0, orig_w, orig_h
    else:
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1

    bgr_crop = bgr_full[y0:y1, x0:x1].copy()
    mask_crop = mask_full[y0:y1, x0:x1].copy()

    # Erode inward to remove Shopee's ~2px bright white glowing rim around the piece
    # (prevents false correlation on bright snow/iceberg backgrounds) while preserving
    # enough interior pixels on thin shapes like [<>] or |O|.
    min_dim = min(mask_crop.shape[:2])
    if has_alpha:
        erode_px = max(2, min(4, int(round(min_dim * 0.055))))
    else:
        erode_px = max(2, min(5, int(round(min_dim * 0.07))))
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * erode_px + 1, 2 * erode_px + 1))
    inner_mask = cv2.erode(mask_crop, k)
    if (inner_mask > 0).sum() < max(30, int(0.24 * (mask_crop > 0).sum())):
        k_small = np.ones((3, 3), np.uint8)
        inner_mask = cv2.erode(mask_crop, k_small)
        if (inner_mask > 0).sum() < 16:
            inner_mask = mask_crop.copy()

    return PieceBundle(
        bgr=bgr_crop,
        full_mask=mask_crop,
        inner_mask=inner_mask,
        orig_x=x0,
        orig_y=y0,
        orig_w=orig_w,
        orig_h=orig_h,
        has_alpha=has_alpha,
    )


def _extract_rgb_piece_mask(bgr: np.ndarray) -> np.ndarray:
    """Extract foreground mask when piece has no alpha channel (white or black bg)."""
    h, w = bgr.shape[:2]
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)

    # Sample border pixels to determine if background is light or dark
    border_vals = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
    median_border = float(np.median(border_vals))

    if median_border < 30.0:
        # Dark background
        bg_candidate = (gray < 20).astype(np.uint8)
    else:
        # Light / white background with possible gray drop-shadow & bright white glow
        bg_candidate = ((gray > 185) & (hsv[:, :, 1] < 28)).astype(np.uint8)

    # Flood-fill only regions connected to the outer border so bright clouds inside
    # the piece aren't accidentally punched out
    padded = cv2.copyMakeBorder(bg_candidate, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=1)
    ff_mask = np.zeros((h + 4, w + 4), dtype=np.uint8)
    cv2.floodFill(padded, ff_mask, (0, 0), 2)
    outer_bg = (padded[1:-1, 1:-1] == 2)
    fg = (~outer_bg).astype(np.uint8) * 255

    # Remove thin gray drop-shadow fringes that still cling to light-bg pieces
    if median_border >= 30.0:
        # Any border pixel that is neutral light gray (>165) with very low saturation (<22)
        # along the outer rim is likely white border/shadow
        strong_fg = ((hsv[:, :, 1] > 26) | (gray < 155)).astype(np.uint8) * 255
        if (strong_fg > 0).sum() > 0.15 * (fg > 0).sum():
            # Keep parts of fg that are close to strong_fg or enclosed inside it
            strong_closed = cv2.morphologyEx(strong_fg, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
            fg = cv2.bitwise_and(fg, cv2.dilate(strong_closed, np.ones((3, 3), np.uint8)))

    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    return fg


def rotate_bound(
    image: np.ndarray,
    angle_deg: float,
    border_value: int | tuple[int, int, int] = 0,
    interp: int = cv2.INTER_LINEAR,
) -> np.ndarray:
    """Rotate image counter-clockwise by angle_deg without cropping corners."""
    if abs(angle_deg % 360.0) < 1e-6:
        return image.copy()
    h, w = image.shape[:2]
    cx, cy = w / 2.0, h / 2.0
    M = cv2.getRotationMatrix2D((cx, cy), angle_deg, 1.0)
    cos = abs(M[0, 0])
    sin = abs(M[0, 1])
    nw = max(1, int(round(h * sin + w * cos)))
    nh = max(1, int(round(h * cos + w * sin)))
    M[0, 2] += nw / 2.0 - cx
    M[1, 2] += nh / 2.0 - cy
    return cv2.warpAffine(image, M, (nw, nh), flags=interp, borderValue=border_value)


def compute_dark_map(bg_bgr: np.ndarray) -> np.ndarray:
    """
    Compute local darkness contrast map: bright where cutout holes are darkened
    relative to their surrounding neighborhood.
    """
    gray = cv2.cvtColor(bg_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    sigma = max(12.0, min(bg_bgr.shape[:2]) * 0.16)
    local_mean = cv2.GaussianBlur(gray, (0, 0), sigmaX=sigma, sigmaY=sigma)
    dark = np.clip(local_mean - gray, 0.0, 255.0)
    return dark


def compute_seam_and_dark_scores(
    bg_bgr: np.ndarray,
    rot_piece_bgr: np.ndarray,
    rot_full_mask: np.ndarray,
    x: int,
    y: int,
) -> tuple[float, float]:
    """
    Evaluate:
      1. seam_score in [0, 1]: Lab color continuity across piece boundary vs bg outer ring.
      2. dark_score in [-1, 1]: Whether bg pixels inside mask are darker than outer ring.
    """
    bg_h, bg_w = bg_bgr.shape[:2]
    ph, pw = rot_full_mask.shape[:2]
    pad = 4

    x0 = max(0, x - pad)
    y0 = max(0, y - pad)
    x1 = min(bg_w, x + pw + pad)
    y1 = min(bg_h, y + ph + pad)
    if x1 - x0 < pw or y1 - y0 < ph:
        # Boundary clipped slightly; compute on overlap
        pass

    patch_bg = bg_bgr[y0:y1, x0:x1]
    ph_o, pw_o = patch_bg.shape[:2]
    if ph_o < 5 or pw_o < 5:
        return 0.0, 0.0

    # Place rot_full_mask and rot_piece inside padded coordinates
    canvas_mask = np.zeros((ph_o, pw_o), dtype=np.uint8)
    canvas_piece = np.zeros((ph_o, pw_o, 3), dtype=np.uint8)

    ox = x - x0
    oy = y - y0
    src_x0 = max(0, -ox)
    src_y0 = max(0, -oy)
    dst_x0 = max(0, ox)
    dst_y0 = max(0, oy)
    copy_w = min(pw - src_x0, pw_o - dst_x0)
    copy_h = min(ph - src_y0, ph_o - dst_y0)
    if copy_w <= 2 or copy_h <= 2:
        return 0.0, 0.0

    canvas_mask[dst_y0:dst_y0 + copy_h, dst_x0:dst_x0 + copy_w] = (
        rot_full_mask[src_y0:src_y0 + copy_h, src_x0:src_x0 + copy_w] > 127
    ).astype(np.uint8) * 255
    canvas_piece[dst_y0:dst_y0 + copy_h, dst_x0:dst_x0 + copy_w] = rot_piece_bgr[
        src_y0:src_y0 + copy_h, src_x0:src_x0 + copy_w
    ]

    k3 = np.ones((3, 3), np.uint8)
    k5 = np.ones((5, 5), np.uint8)
    k7 = np.ones((7, 7), np.uint8)

    # Outer background ring (2..4px outside mask)
    outer_ring = cv2.subtract(cv2.dilate(canvas_mask, k7), cv2.dilate(canvas_mask, k3)) > 0
    # Inner piece ring (skip 1px rim for white outline, take 2..4px inside)
    er1 = cv2.erode(canvas_mask, k3)
    er3 = cv2.erode(canvas_mask, k7)
    inner_ring = cv2.subtract(er1, er3) > 0
    inner_core = er1 > 0

    if outer_ring.sum() < 10 or inner_ring.sum() < 10 or inner_core.sum() < 10:
        return 0.0, 0.0

    # 1. Darkness contrast score (hole interior darker than surrounding bg)
    bg_gray = cv2.cvtColor(patch_bg, cv2.COLOR_BGR2GRAY).astype(np.float32)
    outer_luma = float(bg_gray[outer_ring].mean())
    inner_luma = float(bg_gray[inner_core].mean())
    dark_diff = outer_luma - inner_luma
    # Normalize: +35 brightness drop -> ~1.0
    dark_score = float(np.clip(dark_diff / 40.0, -1.0, 1.0))

    # 2. Seam color continuity in Lab space (compare piece inner ring vs bg outer ring
    #    both globally and along 4 quadrants for spatial consistency)
    bg_lab = cv2.cvtColor(patch_bg, cv2.COLOR_BGR2LAB).astype(np.float32)
    pc_lab = cv2.cvtColor(canvas_piece, cv2.COLOR_BGR2LAB).astype(np.float32)

    mid_y, mid_x = ph_o // 2, pw_o // 2
    quad_diffs: list[float] = []
    slices = [
        (slice(0, mid_y), slice(0, mid_x)),
        (slice(0, mid_y), slice(mid_x, pw_o)),
        (slice(mid_y, ph_o), slice(0, mid_x)),
        (slice(mid_y, ph_o), slice(mid_x, pw_o)),
    ]
    for sy, sx in slices:
        oq = outer_ring[sy, sx]
        iq = inner_ring[sy, sx]
        if oq.sum() >= 5 and iq.sum() >= 5:
            mean_bg = bg_lab[sy, sx][oq].mean(axis=0)
            mean_pc = pc_lab[sy, sx][iq].mean(axis=0)
            # Weighted Lab distance (de-emphasize slight L shift slightly)
            diff_vec = (mean_bg - mean_pc) * np.array([0.8, 1.2, 1.2], dtype=np.float32)
            quad_diffs.append(float(np.linalg.norm(diff_vec)))

    if not quad_diffs:
        mean_bg = bg_lab[outer_ring].mean(axis=0)
        mean_pc = pc_lab[inner_ring].mean(axis=0)
        delta_e = float(np.linalg.norm(mean_bg - mean_pc))
    else:
        delta_e = float(np.mean(quad_diffs))

    # Map Lab delta_e (~5..60) -> [0, 1]
    seam_score = float(np.exp(-delta_e / 30.0))
    return seam_score, dark_score


def render_debug_image(
    bg_bgr: np.ndarray,
    best_x: int,
    best_y: int,
    best_w: int,
    best_h: int,
    angle: float,
    confidence: float,
    rot_piece: Optional[np.ndarray] = None,
    rot_mask: Optional[np.ndarray] = None,
    decoys: Optional[list[tuple[int, int, int, int, float]]] = None,
) -> np.ndarray:
    """Create side-by-side debug visualization: annotated bg + piece overlay check."""
    left = bg_bgr.copy()
    right = bg_bgr.copy()

    # Draw decoys in orange
    if decoys:
        for dx, dy, dw, dh, dscore in decoys:
            cv2.rectangle(left, (dx, dy), (dx + dw, dy + dh), (0, 140, 255), 1)
            cv2.putText(
                left,
                f"decoy {dscore:.2f}",
                (dx, max(12, dy - 3)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.35,
                (0, 140, 255),
                1,
                cv2.LINE_AA,
            )

    # Draw winning match in bright green
    cv2.rectangle(left, (best_x, best_y), (best_x + best_w, best_y + best_h), (0, 255, 0), 2)
    cx, cy = best_x + best_w // 2, best_y + best_h // 2
    cv2.drawMarker(left, (cx, cy), (0, 255, 0), cv2.MARKER_CROSS, 10, 1)
    cv2.putText(
        left,
        f"({cx},{cy}) {angle:.0f}deg {confidence:.2f}",
        (max(2, best_x - 10), max(14, best_y - 5)),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.4,
        (0, 255, 0),
        1,
        cv2.LINE_AA,
    )

    # Paste rotated piece onto right panel to visually confirm seam continuity
    if rot_piece is not None and rot_mask is not None:
        h, w = rot_piece.shape[:2]
        bg_h, bg_w = right.shape[:2]
        x0 = max(0, best_x)
        y0 = max(0, best_y)
        x1 = min(bg_w, best_x + w)
        y1 = min(bg_h, best_y + h)
        px0 = x0 - best_x
        py0 = y0 - best_y
        if x1 > x0 and y1 > y0:
            roi = right[y0:y1, x0:x1]
            pm = rot_mask[py0:py0 + (y1 - y0), px0:px0 + (x1 - x0)] > 127
            roi[pm] = rot_piece[py0:py0 + (y1 - y0), px0:px0 + (x1 - x0)][pm]
            right[y0:y1, x0:x1] = roi
        cv2.rectangle(right, (best_x, best_y), (best_x + best_w, best_y + best_h), (0, 255, 0), 1)

    sep = np.full((bg_bgr.shape[0], 4, 3), 255, dtype=np.uint8)
    return np.hstack([left, sep, right])
