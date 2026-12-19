"""
ml-service — API NỘI BỘ để backend gọi 2 mô hình tự train (chữ + ảnh). Không mở ra Internet.

Chạy (từ thư mục ml/):
    .venv\\Scripts\\uvicorn.exe service.app:app --port 8000 --env-file .env
Thử trên trình duyệt: http://localhost:8000/docs (bấm "Authorize" nhập ML_API_KEY nếu có đặt).
"""

import hmac
import io
import logging
import os
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Security, UploadFile
from fastapi.security import APIKeyHeader
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from sras_ml.image import load_rgb

from .predictor import Predictor

ML_DIR = Path(__file__).resolve().parent.parent
log = logging.getLogger("ml-service")


class Settings(BaseModel):
    models_dir: Path = ML_DIR / "models"
    text_model: str = "text_v2"
    image_model: str = "image_v3"
    vehicle_model: str = "vehicle_v2"  # để trống = tắt kiểm tra loại xe trong ảnh
    api_key: str = ""
    max_image_mb: float = 8
    max_images: int = 5

    @classmethod
    def from_env(cls) -> "Settings":
        d = cls()
        return cls(
            models_dir=Path(os.getenv("ML_MODELS_DIR", str(d.models_dir))),
            text_model=os.getenv("ML_TEXT_MODEL", d.text_model),
            image_model=os.getenv("ML_IMAGE_MODEL", d.image_model),
            vehicle_model=os.getenv("ML_VEHICLE_MODEL", d.vehicle_model),
            api_key=os.getenv("ML_API_KEY", ""),
            max_image_mb=float(os.getenv("ML_MAX_IMAGE_MB", d.max_image_mb)),
            max_images=int(os.getenv("ML_MAX_IMAGES", d.max_images)),
        )


# ---- Định dạng JSON trả về (camelCase cho backend Java) ----

class Api(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class TopItem(Api):
    label: str
    label_vi: str
    confidence: float


class PredictionOut(Api):
    label: str
    label_vi: str
    confidence: float = Field(description="Xác suất của nhãn được chọn (0..1)")
    uncertain: bool = Field(description="True khi độ tự tin dưới ngưỡng")
    top: list[TopItem]


class SecondaryOut(Api):
    label: str
    label_vi: str
    source: str = Field(description="IMAGE (thấy trong ảnh) | TEXT (theo mô tả)")
    uncertain: bool = Field(description="True khi nguồn này chưa đủ chắc (ảnh yếu / mô tả dưới ngưỡng)")


class DiagnosisOut(Api):
    label: str = Field(description="DEAD_BATTERY | FLAT_TIRE | ENGINE_FAILURE | OUT_OF_FUEL | ACCIDENT | OTHER")
    label_vi: str
    confidence: float
    uncertain: bool = Field(description="True khi nên để Gemini / người xác nhận lại")
    decided_by: str = Field(description="TEXT | IMAGE | TEXT+IMAGE | NONE")
    flags: list[str] = Field(description="LOW_CONFIDENCE | MULTIPLE_ISSUES | INVALID_IMAGE | IRRELEVANT_TEXT | VAGUE_TEXT")
    text: PredictionOut | None
    images: list[PredictionOut]
    image_vehicle_type: str = Field(description="Loại xe trong ảnh: CAR | MOTORBIKE | NOT_VEHICLE | UNCLEAR | NO_PHOTO")
    symptom_vehicle_type: str = Field(description="Loại xe mô tả nhắc tới: CAR | MOTORBIKE | NOT_MENTIONED")
    vehicles: list[PredictionOut] = Field(description="Loại xe của từng ảnh (rỗng khi chưa có mô hình loại xe)")
    secondary_label: str | None = Field(None, description="Sự cố phụ đầu tiên (cờ MULTIPLE_ISSUES) — xem secondaryLabels")
    secondary_label_vi: str | None = None
    secondary_labels: list[SecondaryOut] = Field(default_factory=list, description="Mọi sự cố phụ, khác nhãn chính")
    invalid_images: list[int] = Field(default_factory=list, description="Số thứ tự (từ 0) các ảnh không phải ảnh xe")


class TextIn(Api):
    text: str = Field(min_length=1, max_length=2000, examples=["xe e đề k lên, chắc hết bình r"])


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    predictor = Predictor(settings.models_dir, settings.text_model, settings.image_model,
                          settings.vehicle_model or None)
    max_bytes = int(settings.max_image_mb * 1024 * 1024)
    if not settings.api_key:
        log.warning("ML_API_KEY trống — mọi request đều được nhận. Chỉ dùng khi chạy thử trên máy.")

    app = FastAPI(
        title="SRAS ml-service",
        description="Mô hình tự train chẩn đoán sự cố từ mô tả + ảnh. API nội bộ — chỉ backend gọi.",
        version=f"{settings.text_model}+{settings.image_model}",
    )
    key_header = APIKeyHeader(name="X-ML-Key", auto_error=False, description="Khóa nội bộ (biến ML_API_KEY)")

    def require_key(key: str | None = Security(key_header)) -> None:
        if settings.api_key and not hmac.compare_digest((key or "").encode(), settings.api_key.encode()):
            raise HTTPException(401, "Thiếu hoặc sai X-ML-Key")

    def read_image(upload: UploadFile) -> Image.Image:
        data = upload.file.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise HTTPException(413, f"Ảnh {upload.filename} vượt quá {settings.max_image_mb:g} MB")
        try:
            return load_rgb(io.BytesIO(data))
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
            raise HTTPException(400, f"File {upload.filename} không phải ảnh hợp lệ")

    @app.get("/health", tags=["Hệ thống"], summary="Dịch vụ còn sống không")
    def health() -> dict:
        return {"status": "ok", "textModel": settings.text_model, "imageModel": settings.image_model,
                "vehicleModel": settings.vehicle_model if predictor.vehicle_session else None}

    @app.get("/model-info", tags=["Hệ thống"], summary="Thông tin 2 mô hình (ngày train, độ chính xác...)",
             dependencies=[Security(require_key)])
    def model_info() -> dict:
        return {"text": predictor.text_meta, "image": predictor.image_meta, "vehicle": predictor.vehicle_meta}

    @app.post("/predict/text", response_model=PredictionOut, tags=["Dự đoán"], summary="Đoán loại sự cố từ mô tả",
              dependencies=[Security(require_key)])
    def predict_text(body: TextIn):
        return PredictionOut.model_validate(asdict(predictor.predict_text(body.text)))

    @app.post("/predict/image", response_model=PredictionOut, tags=["Dự đoán"], summary="Phân loại 1 ảnh",
              dependencies=[Security(require_key)])
    def predict_image(file: UploadFile = File(description="Ảnh jpg / png / webp")):
        return PredictionOut.model_validate(asdict(predictor.predict_image(read_image(file))))

    @app.post("/predict/vehicle", response_model=PredictionOut, tags=["Dự đoán"],
              summary="Ảnh chụp ô tô hay xe máy", dependencies=[Security(require_key)])
    def predict_vehicle(file: UploadFile = File(description="Ảnh jpg / png / webp")):
        prediction = predictor.predict_vehicle(read_image(file))
        if prediction is None:
            raise HTTPException(503, "Chưa có mô hình loại xe (xem biến ML_VEHICLE_MODEL)")
        return PredictionOut.model_validate(asdict(prediction))

    @app.post("/predict/diagnosis", response_model=DiagnosisOut, tags=["Dự đoán"],
              summary="Kết luận cuối từ mô tả + ảnh (API chính backend gọi)", dependencies=[Security(require_key)])
    def predict_diagnosis(
        text: str | None = Form(None, max_length=2000, description="Mô tả của khách"),
        images: list[UploadFile] | None = File(None, description=f"Tối đa {settings.max_images} ảnh"),
    ):
        images = [f for f in images or [] if f.filename]
        if not (text and text.strip()) and not images:
            raise HTTPException(400, "Cần gửi mô tả hoặc ít nhất một ảnh")
        if len(images) > settings.max_images:
            raise HTTPException(400, f"Tối đa {settings.max_images} ảnh mỗi lần")
        diagnosis = predictor.diagnose(text, [read_image(f) for f in images])
        return DiagnosisOut.model_validate(asdict(diagnosis))

    return app


app = create_app()
