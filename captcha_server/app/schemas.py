from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class TrackPoint(BaseModel):
    x: int
    y: int
    t: int


class CandidateInfo(BaseModel):
    x: int
    y: int
    center_x: int
    center_y: int
    w: int
    h: int
    angle: float
    scale: float
    total_score: float
    tex_score: float
    shape_score: float
    seam_score: float
    dark_score: float


class SolveRequest(BaseModel):
    # Native snake_case fields
    bg_base64: Optional[str] = Field(
        default=None,
        description="Background image as base64 (raw or data URI). Alias: image_base64 / bgBase64",
    )
    image_base64: Optional[str] = Field(
        default=None,
        description="Alias for bg_base64 (supports single-image screenshot mode if piece is omitted)",
    )
    piece_base64: Optional[str] = Field(
        default=None,
        description="Puzzle piece image as base64 (RGBA transparent or RGB on white/black background)",
    )
    type_captcha: Literal["slider", "rotate", "auto"] = Field(
        default="auto",
        description="'slider' (horizontal), 'rotate' (arbitrary position + rotation + decoys), or 'auto'",
    )
    scale: Optional[float] = Field(
        default=None,
        gt=0.1,
        lt=5.0,
        description="Optional explicit piece-to-bg scale ratio. Leave null for automatic scale estimation.",
    )
    start_x: int = Field(default=0, description="Starting X coordinate for trajectory generation")
    start_y: int = Field(default=0, description="Starting Y coordinate for trajectory generation")
    bg_display_width: Optional[float] = Field(
        default=None,
        gt=0,
        description="Optional rendered CSS width of bg on web page to compute scaled drag distance",
    )
    return_track: bool = Field(default=True, description="Generate human-like drag trajectory")
    return_debug_image: bool = Field(default=False, description="Return base64 PNG visualization")

    # CaptchaPro / RegSP camelCase compatibility fields
    taskType: Optional[str] = Field(default=None, description="CaptchaPro compat taskType (e.g. 'slider_2d')")
    bgBase64: Optional[str] = Field(default=None, description="CaptchaPro compat alias for bg_base64")
    pieceBase64: Optional[str] = Field(default=None, description="CaptchaPro compat alias for piece_base64")
    bgDisplayWidth: Optional[float] = Field(default=None)
    bgDisplayHeight: Optional[float] = Field(default=None)
    pieceDisplayWidth: Optional[float] = Field(default=None)
    pieceDisplayHeight: Optional[float] = Field(default=None)


class SolveResponse(BaseModel):
    ok: bool = True
    mode: str
    x: int
    y: int
    center_x: int
    center_y: int
    piece_left_x: float = Field(
        description=(
            "Calibrated left edge X of the piece canvas (accounting for CSS rotation bbox "
            "width = orig_w*|cos(a)| + orig_h*|sin(a)|) in background image pixel space — "
            "matches Shopee DOM getBoundingClientRect().left directly."
        )
    )
    width: int
    height: int
    drag_distance: float
    angle: float = 0.0
    scale: float = 1.0
    confidence: float
    score: float = Field(default=0.0, description="Alias for confidence (CaptchaPro compat)")
    point: dict[str, float] = Field(
        default_factory=dict,
        description="CaptchaPro compat target point {'x': piece_left_x, 'y': center_y}",
    )
    topLeft: dict[str, int] = Field(default_factory=dict, description="Tight matched bbox top-left")
    scores: dict[str, float]
    candidates: list[CandidateInfo] = Field(default_factory=list)
    track: list[TrackPoint] = Field(default_factory=list)
    elapsed_ms: float
    debug_image_base64: Optional[str] = None


# --- ShopeeSliderWebTask / 2Captcha-style Task API ---

class ShopeeTaskPayload(BaseModel):
    type: str = Field(default="ShopeeSliderWebTask")
    typeCaptcha: Optional[str] = Field(
        default=None,
        description="Leave null/empty or 'slider' for horizontal, 'rotate' for arbitrary/rotated trajectory",
    )
    imageBase64: Optional[str] = None
    bgBase64: Optional[str] = None
    pieceBase64: Optional[str] = None
    sliderBase64: Optional[str] = None
    scale: Optional[float] = None
    bgDisplayWidth: Optional[float] = None
    startX: int = 0
    startY: int = 0
    returnTrack: bool = True
    returnDebugImage: bool = False


class CreateTaskRequest(BaseModel):
    clientKey: Optional[str] = None
    task: ShopeeTaskPayload


class CreateTaskResponse(BaseModel):
    errorId: int = 0
    errorCode: Optional[str] = None
    errorDescription: Optional[str] = None
    taskId: Optional[str] = None


class GetTaskResultRequest(BaseModel):
    clientKey: Optional[str] = None
    taskId: str


class GetTaskResultResponse(BaseModel):
    errorId: int = 0
    errorCode: Optional[str] = None
    errorDescription: Optional[str] = None
    status: Literal["processing", "ready", "failed"] = "ready"
    solution: Optional[dict[str, Any]] = None
