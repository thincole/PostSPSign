from __future__ import annotations

import asyncio
import math
import os
import time
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse

# Tránh OpenCV khởi tạo 56 luồng thừa trên ma trận nhỏ 64x64 khi nhiều luồng RegSP gọi song song
cv2.setNumThreads(2)

from app.image_utils import (
    decode_base64_image,
    decode_image_bytes,
    encode_image_base64,
    render_debug_image,
    to_bgr,
)
from app.schemas import (
    CandidateInfo,
    CreateTaskRequest,
    CreateTaskResponse,
    GetTaskResultRequest,
    GetTaskResultResponse,
    SolveRequest,
    SolveResponse,
)
from app.solver.clean_bg_matcher import get_clean_bg_library
from app.solver.horizontal import (
    HorizontalSolveResult,
    solve_horizontal_single_image,
    solve_horizontal_two_image,
)
from app.solver.rotate import RotateSolveResult, solve_rotate_captcha
from app.trajectory import generate_2d_track, generate_horizontal_track

API_KEY = os.getenv("CAPTCHA_API_KEY", "").strip()
TASK_TTL_SEC = int(os.getenv("TASK_TTL_SEC", "300"))
MAX_TASKS = int(os.getenv("MAX_TASKS", "2000"))

app = FastAPI(
    title="Shopee Slider & Rotate Captcha Solver Server",
    version="1.2.0",
    description=(
        "High-speed local CV + Clean-BG Diff API for Shopee horizontal slider & arbitrary-trajectory/rotated "
        "decoy slider captchas. Compatible with RegSP CaptchaPro (/solve), multipart /solve/upload, "
        "and ShopeeSliderWebTask (/createTask + /getTaskResult)."
    ),
)

# Preload clean hole-free background library into RAM (~10 MB) on module import
get_clean_bg_library().ensure_loaded()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Simple in-memory TTL store & dedicated worker pool for /createTask & /getTaskResult
_tasks: OrderedDict[str, dict[str, Any]] = OrderedDict()
_executor = ThreadPoolExecutor(max_workers=max(2, os.cpu_count() or 4))
_stats = {
    "started_at": time.time(),
    "total_solved": 0,
    "clean_bg_hits": 0,
    "total_errors": 0,
    "total_ms": 0.0,
}


def _check_api_key(client_key: Optional[str]) -> None:
    if API_KEY and (client_key or "").strip() != API_KEY:
        raise HTTPException(status_code=401, detail="Invalid clientKey")


def _prune_tasks() -> None:
    now = time.time()
    while _tasks:
        tid, item = next(iter(_tasks.items()))
        if now - item["created_at"] > TASK_TTL_SEC or len(_tasks) > MAX_TASKS:
            _tasks.popitem(last=False)
        else:
            break


def _compute_piece_left_x(
    center_x: int,
    tight_x: int,
    angle_deg: float,
    scale: float,
    orig_w: int,
    orig_h: int,
    piece_start_x: int = 0,
) -> float:
    """
    Compute the exact left X of the piece's CSS bounding box when aligned with the hole,
    in background image pixel space.
      - For rotated Shopee pieces (angle != 0): the square canvas (orig_w x orig_h) rotates
        on screen via CSS transform, so its getBoundingClientRect() width becomes
        (orig_w * |cos(a)| + orig_h * |sin(a)|) * scale. Verified against 126 human-solved
        Shopee ground truths to median error +0.13px!
      - For unrotated horizontal sliders (angle == 0): uncropped left = tight_x - piece_start_x.
    """
    if abs(angle_deg % 360.0) > 0.5:
        rad = math.radians(angle_deg)
        rot_canvas_w = (orig_w * abs(math.cos(rad)) + orig_h * abs(math.sin(rad))) * scale
        return round(max(0.0, float(center_x) - rot_canvas_w / 2.0), 2)
    return round(max(0.0, float(tight_x - piece_start_x)), 2)


def _run_solver_sync(
    bg_raw: np.ndarray,
    piece_raw: Optional[np.ndarray],
    type_captcha: str,
    scale: Optional[float],
    start_x: int,
    start_y: int,
    bg_display_width: Optional[float],
    return_track: bool,
    return_debug_image: bool,
) -> SolveResponse:
    t0 = time.perf_counter()
    bg_bgr = to_bgr(bg_raw)
    bg_h, bg_w = bg_bgr.shape[:2]

    mode_norm = (type_captcha or "auto").strip().lower()
    if mode_norm not in ("slider", "rotate", "auto"):
        mode_norm = "rotate" if "rot" in mode_norm else "slider"

    resolved_mode = mode_norm
    res_h: Optional[HorizontalSolveResult] = None
    res_r: Optional[RotateSolveResult] = None

    if mode_norm == "rotate":
        if piece_raw is None:
            raise ValueError("type_captcha='rotate' requires piece_base64 / piece image")
        res_r = solve_rotate_captcha(bg_bgr, piece_raw, explicit_scale=scale)
        resolved_mode = "rotate"
    elif mode_norm == "slider":
        if piece_raw is not None:
            res_h = solve_horizontal_two_image(bg_bgr, piece_raw, explicit_scale=scale)
            resolved_mode = "slider"
        else:
            res_h = solve_horizontal_single_image(bg_bgr)
            resolved_mode = "slider_single"
    else:
        # Auto mode
        if piece_raw is None:
            res_h = solve_horizontal_single_image(bg_bgr)
            resolved_mode = "slider_single"
        elif get_clean_bg_library().match(bg_bgr) is not None:
            # Known Shopee base photo -> Clean-BG Diff solves both rotate & 0-deg horizontal in ~15-25ms!
            res_r = solve_rotate_captcha(bg_bgr, piece_raw, explicit_scale=scale, use_clean_bg=True)
            resolved_mode = "rotate_cleanbg" if res_r.solver_path == "clean_bg" else "rotate"
        else:
            res_h = solve_horizontal_two_image(bg_bgr, piece_raw, explicit_scale=scale)
            # If horizontal confidence & texture are strong, keep fast horizontal result;
            # otherwise try full 360-deg rotate + auto-scale solver!
            if res_h.confidence >= 0.65 and res_h.tex_score >= 0.52:
                resolved_mode = "slider"
            else:
                res_r = solve_rotate_captcha(bg_bgr, piece_raw, explicit_scale=scale)
                if res_r.confidence > res_h.confidence + 0.03:
                    res_h = None
                    resolved_mode = "rotate"
                else:
                    res_r = None
                    resolved_mode = "slider"

    display_ratio = (float(bg_display_width) / float(bg_w)) if bg_display_width else 1.0

    if res_r is not None:
        x, y = res_r.x, res_r.y
        cx, cy = res_r.center_x, res_r.center_y
        w, h = res_r.w, res_r.h
        angle = res_r.angle
        det_scale = res_r.scale
        conf = res_r.confidence
        piece_left_x = _compute_piece_left_x(
            center_x=cx,
            tight_x=x,
            angle_deg=angle,
            scale=det_scale,
            orig_w=res_r.orig_piece_w,
            orig_h=res_r.orig_piece_h,
        )
        scores = {
            "tex": res_r.tex_score,
            "shape": res_r.shape_score,
            "seam": res_r.seam_score,
            "dark": res_r.dark_score,
        }
        if res_r.solver_path == "clean_bg":
            scores["clean_bg"] = 1.0
            scores["clean_bg_id"] = float(res_r.clean_bg_id)
            _stats["clean_bg_hits"] += 1
            if resolved_mode == "rotate":
                resolved_mode = "rotate_cleanbg"
        raw_cands = res_r.candidates
        drag_dist = round((piece_left_x - start_x) * display_ratio, 2)
        track = (
            generate_2d_track(
                start_x,
                start_y,
                int(round(cx * display_ratio)),
                int(round(cy * display_ratio)),
            )
            if return_track
            else []
        )
        overlay_piece, overlay_mask = res_r.rot_piece, res_r.rot_mask
    else:
        assert res_h is not None
        x, y = res_h.x, res_h.y
        cx, cy = res_h.center_x, res_h.center_y
        w, h = res_h.w, res_h.h
        angle = 0.0
        det_scale = res_h.scale
        conf = res_h.confidence
        piece_left_x = _compute_piece_left_x(
            center_x=cx,
            tight_x=x,
            angle_deg=0.0,
            scale=det_scale,
            orig_w=w,
            orig_h=h,
            piece_start_x=res_h.piece_start_x,
        )
        scores = {
            "tex": res_h.tex_score,
            "shape": res_h.shape_score,
            "edge": res_h.edge_score,
            "seam": res_h.seam_score,
            "dark": res_h.dark_score,
        }
        raw_cands = res_h.candidates
        eff_start_x = start_x if start_x > 0 else res_h.piece_start_x
        drag_dist = round((x - eff_start_x) * display_ratio, 2)
        track = (
            generate_horizontal_track(drag_dist, start_x=start_x, start_y=start_y)
            if return_track
            else []
        )
        overlay_piece, overlay_mask = res_h.piece_bgr, res_h.piece_mask

    debug_b64: Optional[str] = None
    if return_debug_image:
        decoys = [
            (c["x"], c["y"], c["w"], c["h"], c["total_score"])
            for c in raw_cands[1:4]
            if c["shape_score"] >= 0.35
        ]
        dbg = render_debug_image(
            bg_bgr=bg_bgr,
            best_x=x,
            best_y=y,
            best_w=w,
            best_h=h,
            angle=angle,
            confidence=conf,
            rot_piece=overlay_piece,
            rot_mask=overlay_mask,
            decoys=decoys,
        )
        debug_b64 = encode_image_base64(dbg, ".png")

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    _stats["total_solved"] += 1
    _stats["total_ms"] += elapsed_ms

    return SolveResponse(
        ok=True,
        mode=resolved_mode,
        x=x,
        y=y,
        center_x=cx,
        center_y=cy,
        piece_left_x=piece_left_x,
        width=w,
        height=h,
        drag_distance=drag_dist,
        angle=angle,
        scale=det_scale,
        confidence=conf,
        score=conf,
        point={"x": float(piece_left_x), "y": float(cy)},
        topLeft={"x": int(x), "y": int(y)},
        scores=scores,
        candidates=[CandidateInfo(**c) for c in raw_cands],
        track=track,
        elapsed_ms=elapsed_ms,
        debug_image_base64=debug_b64,
    )


@app.get("/health")
def health() -> dict[str, Any]:
    solved = _stats["total_solved"]
    avg_ms = round(_stats["total_ms"] / solved, 2) if solved else 0.0
    return {
        "status": "ok",
        "ok": True,
        "engine": "shopee-slider-rotate-v1.2-cleanbg",
        "clean_bg_count": get_clean_bg_library().count,
        "clean_bg_hits": _stats["clean_bg_hits"],
        "uptime_sec": round(time.time() - _stats["started_at"], 1),
        "total_solved": solved,
        "total_errors": _stats["total_errors"],
        "avg_ms": avg_ms,
        "active_tasks": len(_tasks),
    }


@app.post("/admin/reload-clean-bg")
def reload_clean_bg() -> dict[str, Any]:
    cnt = get_clean_bg_library().reload()
    return {"ok": True, "clean_bg_count": cnt}


@app.post("/solve")
async def solve_endpoint(req: SolveRequest):
    # Accept both native snake_case and CaptchaPro/RegSP camelCase fields
    bg_b64 = req.bg_base64 or req.image_base64 or req.bgBase64
    piece_b64 = req.piece_base64 or req.pieceBase64

    # CaptchaPro liveness ping compatibility: POST /solve with empty bgBase64 -> HTTP 200
    if not bg_b64:
        if req.taskType is not None or req.bgBase64 == "":
            return JSONResponse({"ok": True, "pong": True, "engine": "shopee-slider-rotate-v1.2-cleanbg"})
        raise HTTPException(status_code=400, detail="Missing bg_base64 (or image_base64 / bgBase64)")

    try:
        bg_raw = decode_base64_image(bg_b64)
        piece_raw = decode_base64_image(piece_b64) if piece_b64 else None
        bg_disp_w = req.bg_display_width or req.bgDisplayWidth

        # Optional DPI scale hint when piece & bg have mismatched CSS-to-natural pixel density
        eff_scale = req.scale
        if (
            eff_scale is None
            and piece_raw is not None
            and req.bgDisplayWidth
            and req.pieceDisplayWidth
            and req.bgDisplayWidth > 20
            and req.pieceDisplayWidth > 10
        ):
            bg_nat_w = float(bg_raw.shape[1])
            piece_nat_w = float(piece_raw.shape[1])
            # Only apply if natural piece is square upright (44x44) and CSS ratio differs significantly
            # from natural ratio AND piece wasn't rotated in CSS (when rotated, CSS bbox width expands ~1.3x!)
            expected_ratio = (req.pieceDisplayWidth / req.bgDisplayWidth) * (bg_nat_w / max(1.0, piece_nat_w))
            if expected_ratio < 0.72 or expected_ratio > 1.65:
                eff_scale = round(float(expected_ratio), 3)

        return await asyncio.to_thread(
            _run_solver_sync,
            bg_raw,
            piece_raw,
            req.type_captcha,
            eff_scale,
            req.start_x,
            req.start_y,
            bg_disp_w,
            req.return_track,
            req.return_debug_image,
        )
    except ValueError as e:
        _stats["total_errors"] += 1
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        _stats["total_errors"] += 1
        raise HTTPException(status_code=500, detail=f"Solver error: {e}")


@app.post("/solve/upload", response_model=SolveResponse)
async def solve_upload_endpoint(
    bg: UploadFile = File(..., description="Background captcha image"),
    piece: Optional[UploadFile] = File(default=None, description="Optional puzzle piece image"),
    type_captcha: str = Form(default="auto"),
    scale: Optional[float] = Form(default=None),
    start_x: int = Form(default=0),
    start_y: int = Form(default=0),
    bg_display_width: Optional[float] = Form(default=None),
    return_track: bool = Form(default=True),
    return_debug_image: bool = Form(default=True),
) -> SolveResponse:
    try:
        bg_bytes = await bg.read()
        bg_raw = decode_image_bytes(bg_bytes)
        piece_raw = None
        if piece is not None and piece.filename:
            piece_bytes = await piece.read()
            if piece_bytes:
                piece_raw = decode_image_bytes(piece_bytes)

        return await asyncio.to_thread(
            _run_solver_sync,
            bg_raw,
            piece_raw,
            type_captcha,
            scale,
            start_x,
            start_y,
            bg_display_width,
            return_track,
            return_debug_image,
        )
    except ValueError as e:
        _stats["total_errors"] += 1
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        _stats["total_errors"] += 1
        raise HTTPException(status_code=500, detail=f"Solver error: {e}")


@app.post("/createTask", response_model=CreateTaskResponse)
async def create_task(req: CreateTaskRequest) -> CreateTaskResponse:
    """
    Compatible with ShopeeSliderWebTask API format:
      - task.type: "ShopeeSliderWebTask"
      - task.typeCaptcha: null / "slider" (horizontal) or "rotate" (arbitrary/rotated)
      - task.imageBase64 (or bgBase64) + optional task.pieceBase64 (or sliderBase64)
    """
    _check_api_key(req.clientKey)
    _prune_tasks()

    t = req.task
    bg_b64 = t.bgBase64 or t.imageBase64
    piece_b64 = t.pieceBase64 or t.sliderBase64
    if not bg_b64:
        return CreateTaskResponse(
            errorId=1,
            errorCode="ERROR_MISSING_IMAGE",
            errorDescription="task.imageBase64 (or task.bgBase64) is required",
        )

    task_id = uuid.uuid4().hex
    _tasks[task_id] = {
        "created_at": time.time(),
        "status": "processing",
        "solution": None,
        "error": None,
    }

    def _worker() -> None:
        try:
            bg_raw = decode_base64_image(bg_b64)
            piece_raw = decode_base64_image(piece_b64) if piece_b64 else None
            mode = t.typeCaptcha or "auto"
            res = _run_solver_sync(
                bg_raw,
                piece_raw,
                mode,
                t.scale,
                t.startX,
                t.startY,
                t.bgDisplayWidth,
                t.returnTrack,
                t.returnDebugImage,
            )
            _tasks[task_id]["status"] = "ready"
            _tasks[task_id]["solution"] = {
                "mode": res.mode,
                "x": res.x,
                "y": res.y,
                "pieceLeftX": res.piece_left_x,
                "centerX": res.center_x,
                "centerY": res.center_y,
                "width": res.width,
                "height": res.height,
                "dragDistance": res.drag_distance,
                "angle": res.angle,
                "scale": res.scale,
                "confidence": res.confidence,
                "scores": res.scores,
                "track": [p.model_dump() for p in res.track],
                "elapsedMs": res.elapsed_ms,
                "debugImageBase64": res.debug_image_base64,
            }
        except Exception as e:
            _stats["total_errors"] += 1
            _tasks[task_id]["status"] = "failed"
            _tasks[task_id]["error"] = str(e)

    _executor.submit(_worker)
    return CreateTaskResponse(errorId=0, taskId=task_id)


@app.post("/getTaskResult", response_model=GetTaskResultResponse)
async def get_task_result(req: GetTaskResultRequest) -> GetTaskResultResponse:
    _check_api_key(req.clientKey)
    _prune_tasks()

    item = _tasks.get(req.taskId)
    if not item:
        return GetTaskResultResponse(
            errorId=12,
            errorCode="ERROR_NO_SUCH_CAPCHA_ID",
            errorDescription="Task ID not found or expired",
            status="failed",
        )

    if item["status"] == "failed":
        return GetTaskResultResponse(
            errorId=1,
            errorCode="ERROR_SOLVE_FAILED",
            errorDescription=item["error"] or "Failed to solve captcha",
            status="failed",
        )

    return GetTaskResultResponse(
        errorId=0,
        status=item["status"],
        solution=item["solution"],
    )


@app.get("/", response_class=HTMLResponse)
def web_tester() -> str:
    return """<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Shopee Slider &amp; Rotate Captcha Solver (RegSP)</title>
  <style>
    :root { color-scheme: dark; --bg: #0f1117; --card: #181c25; --border: #2a3142; --accent: #ee4d2d; --ok: #22c55e; }
    body { font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: #e5e7eb; margin: 0; padding: 24px; }
    .wrap { max-width: 960px; margin: 0 auto; }
    h1 { margin: 0 0 6px; font-size: 22px; }
    .sub { color: #9ca3af; font-size: 14px; margin-bottom: 20px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px; margin-bottom: 16px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    label { display: block; font-size: 13px; color: #9ca3af; margin-bottom: 6px; }
    input[type=file], select, input[type=number] { width: 100%; box-sizing: border-box; background: #10131a; color: #f3f4f6; border: 1px solid var(--border); border-radius: 8px; padding: 9px 10px; }
    button { background: var(--accent); color: #fff; border: 0; border-radius: 8px; padding: 10px 18px; font-weight: 600; cursor: pointer; margin-top: 14px; }
    button:hover { opacity: 0.92; }
    img#dbg { max-width: 100%; border-radius: 8px; border: 1px solid var(--border); margin-top: 10px; image-rendering: pixelated; }
    pre { background: #10131a; padding: 12px; border-radius: 8px; overflow: auto; max-height: 300px; font-size: 12px; border: 1px solid var(--border); }
    .pills { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
    .pill { background: #10131a; border: 1px solid var(--border); border-radius: 999px; padding: 5px 12px; font-size: 13px; }
    .pill b { color: var(--ok); }
  </style>
</head>
<body>
<div class="wrap">
  <h1>Shopee Slider &amp; Rotate Captcha Solver (Tích hợp RegSP)</h1>
  <div class="sub">Test trực tiếp cả 2 dạng: kéo ngang (slider) &amp; xoay + lỗ giả (rotate). Docs API tại <a href="/docs" style="color:#ff7a59">/docs</a></div>
  <div class="card">
    <form id="f">
      <div class="grid">
        <div>
          <label>Ảnh nền (Background / Screenshot) *</label>
          <input type="file" name="bg" accept="image/*" required />
        </div>
        <div>
          <label>Ảnh mảnh ghép (Piece PNG — tùy chọn cho slider ngang)</label>
          <input type="file" name="piece" accept="image/*" />
        </div>
        <div>
          <label>Chế độ giải (type_captcha)</label>
          <select name="type_captcha">
            <option value="auto" selected>auto (tự nhận diện)</option>
            <option value="slider">slider (kéo ngang)</option>
            <option value="rotate">rotate (quỹ đạo bất kỳ / xoay + decoy)</option>
          </select>
        </div>
        <div>
          <label>Scale tùy chọn (bỏ trống = tự động dò tỉ lệ)</label>
          <input type="number" step="0.01" name="scale" placeholder="Auto" />
        </div>
      </div>
      <button type="submit">Giải Captcha</button>
    </form>
  </div>
  <div id="out" class="card" style="display:none">
    <div class="pills" id="pills"></div>
    <img id="dbg" />
    <pre id="json"></pre>
  </div>
</div>
<script>
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  if (!fd.get('scale')) fd.delete('scale');
  fd.set('return_debug_image', 'true');
  const res = await fetch('/solve/upload', { method: 'POST', body: fd });
  const data = await res.json();
  document.getElementById('out').style.display = 'block';
  if (!res.ok) {
    document.getElementById('pills').innerHTML = `<span class="pill" style="color:#f87171">${data.detail || 'Error'}</span>`;
    document.getElementById('dbg').src = '';
    document.getElementById('json').textContent = JSON.stringify(data, null, 2);
    return;
  }
  document.getElementById('pills').innerHTML = `
    <span class="pill">Mode: <b>${data.mode}</b></span>
    <span class="pill">Piece Left X: <b>${data.piece_left_x}px</b></span>
    <span class="pill">Center: <b>(${data.center_x}, ${data.center_y})</b></span>
    <span class="pill">Angle: <b>${data.angle}°</b></span>
    <span class="pill">Conf: <b>${(data.confidence*100).toFixed(1)}%</b></span>
    <span class="pill">Time: <b>${data.elapsed_ms} ms</b></span>
  `;
  document.getElementById('dbg').src = data.debug_image_base64 ? ('data:image/png;base64,' + data.debug_image_base64) : '';
  const { debug_image_base64, ...rest } = data;
  document.getElementById('json').textContent = JSON.stringify(rest, null, 2);
});
</script>
</body>
</html>"""
