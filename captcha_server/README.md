# Shopee Slider & Rotate Captcha Solver Server

Local FastAPI + OpenCV solver supporting both Shopee web captcha variants:

1. **Standard Horizontal Slider (`type_captcha="slider"`)**
   - Supports **2-image input** (`bg` + `piece` RGBA/RGB) AND **1-image screenshot input** (piece on left + dark gap on right).
   - Decoy-resistant: scores masked interior texture (`TM_CCOEFF_NORMED`, invariant to hole darkening), silhouette match, Sobel edge alignment, Lab seam continuity, and darkness contrast.
2. **Arbitrary Trajectory / Rotated + Decoy Slider (`type_captcha="rotate"`)**
   - Auto-estimates piece-to-background scale ratio (handles both native 1:1 API images and CSS-scaled crops).
   - Coarse FFT 360° dark-silhouette sweep finds all cutout holes (real + decoys) and top orientations per hole.
   - Fine 1° full-res joint refinement separates the **real cutout** from **decoy cutouts** using interior masked texture correlation + Lab boundary seam continuity.
3. **Human-like Drag Trajectory Generator**
   - Generates realistic horizontal and 2D cubic Bezier trajectories `[{"x", "y", "t"}, ...]` with ease-out deceleration, micro-jitter, optional slight overshoot + pullback, and natural frame timing.

## Quick Start

```powershell
cd C:\Users\thinc\.gemini\antigravity\scratch\shopee-slider-server
python run_server.py
```

- Web Test UI: `http://127.0.0.1:8000/`
- Swagger API Docs: `http://127.0.0.1:8000/docs`

## Endpoints

### 1. Synchronous Solve — `POST /solve`
```json
{
  "bg_base64": "<base64 background>",
  "piece_base64": "<base64 piece (optional for 1-img horizontal)>",
  "type_captcha": "auto",
  "return_track": true,
  "return_debug_image": false
}
```

### 2. Compatible Task API — `POST /createTask` & `POST /getTaskResult`
```json
{
  "clientKey": "",
  "task": {
    "type": "ShopeeSliderWebTask",
    "typeCaptcha": "rotate",
    "imageBase64": "<base64 background>",
    "pieceBase64": "<base64 piece>"
  }
}
```
Set environment variable `CAPTCHA_API_KEY` if you want to enforce `clientKey` authentication.
