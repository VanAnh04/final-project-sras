"""
Nạp 2 mô hình và gộp kết quả chữ + ảnh. Không phụ thuộc FastAPI để test riêng được.

Luật gộp (xem fuse()):
- Ảnh thấy rõ sự cố (lốp xẹp / va chạm, tự tin >= IMAGE_THRESHOLD) và trùng với chữ -> tăng độ tự tin.
- Ảnh và chữ chỉ ra 2 sự cố khác nhau, chữ đủ tự tin -> giữ nhãn chữ, gắn cờ CONFLICT để người xem lại.
- Chữ không đủ tự tin nhưng ảnh thấy rõ -> lấy nhãn theo ảnh.
- Ảnh "xe nhìn bình thường" / không chắc -> tin vào chữ (hết bình, hết xăng... nhìn ảnh không ra).
- Có ảnh "không phải ảnh xe" -> gắn cờ INVALID_IMAGE.
"""

import json
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np
import onnxruntime as ort
from PIL import Image

from sras_ml.image import IMAGE_LABEL_VI, IMAGE_LABELS, preprocess, softmax
from sras_ml.text import LABEL_VI

TEXT_THRESHOLD = 0.4   # notebook 01: trên ngưỡng này test đúng ~96% (bao phủ 83%)
IMAGE_THRESHOLD = 0.7  # notebook 02: trên ngưỡng này test đúng ~99% (bao phủ 92%)

# Lớp ảnh nào là bằng chứng cho nhãn sự cố nào
IMAGE_EVIDENCE = {"FLAT_TIRE": "FLAT_TIRE", "ACCIDENT": "ACCIDENT"}

FLAG_LOW_CONFIDENCE = "LOW_CONFIDENCE"  # kết luận cuối dưới ngưỡng tự tin
FLAG_CONFLICT = "CONFLICT"              # chữ và ảnh chỉ ra 2 sự cố khác nhau
FLAG_INVALID_IMAGE = "INVALID_IMAGE"    # có ảnh không phải ảnh xe


@dataclass
class Prediction:
    label: str
    label_vi: str
    confidence: float
    uncertain: bool
    top: list[dict]


@dataclass
class Diagnosis:
    label: str
    label_vi: str
    confidence: float
    uncertain: bool
    decided_by: str  # TEXT | IMAGE | TEXT+IMAGE | NONE
    flags: list[str] = field(default_factory=list)
    text: Prediction | None = None
    images: list[Prediction] = field(default_factory=list)


def _prediction(probs: np.ndarray, classes: list[str], names_vi: dict, threshold: float, k: int) -> Prediction:
    order = np.argsort(probs)[::-1]
    best = order[0]
    return Prediction(
        label=classes[best],
        label_vi=names_vi[classes[best]],
        confidence=round(float(probs[best]), 4),
        uncertain=bool(probs[best] < threshold),
        top=[{"label": classes[i], "labelVi": names_vi[classes[i]], "confidence": round(float(probs[i]), 4)}
             for i in order[:k]],
    )


def fuse(text: Prediction | None, images: list[Prediction]) -> Diagnosis:
    flags = []
    if any(p.label == "INVALID" and not p.uncertain for p in images):
        flags.append(FLAG_INVALID_IMAGE)

    # Bằng chứng mạnh nhất từ ảnh (nếu có)
    evidence = max((p for p in images if p.label in IMAGE_EVIDENCE and not p.uncertain),
                   key=lambda p: p.confidence, default=None)
    evidence_label = IMAGE_EVIDENCE[evidence.label] if evidence else None

    def result(label: str, confidence: float, decided_by: str, uncertain: bool) -> Diagnosis:
        if uncertain and FLAG_CONFLICT not in flags:
            flags.append(FLAG_LOW_CONFIDENCE)
        return Diagnosis(label=label, label_vi=LABEL_VI[label], confidence=round(confidence, 4),
                         uncertain=uncertain, decided_by=decided_by, flags=flags, text=text, images=images)

    if text is None:
        if evidence:
            return result(evidence_label, evidence.confidence, "IMAGE", False)
        return result("OTHER", 0.0, "NONE", True)

    if evidence is None:
        return result(text.label, text.confidence, "TEXT", text.uncertain)

    if evidence_label == text.label:
        # Hai nguồn độc lập cùng chỉ một sự cố: 1 - (1 - p_chữ)(1 - p_ảnh)
        combined = 1 - (1 - text.confidence) * (1 - evidence.confidence)
        return result(text.label, combined, "TEXT+IMAGE", False)

    if text.uncertain:
        return result(evidence_label, evidence.confidence, "IMAGE", False)

    flags.append(FLAG_CONFLICT)
    return result(text.label, text.confidence, "TEXT", True)


class Predictor:
    def __init__(self, models_dir: Path, text_model: str = "text_v1", image_model: str = "image_v1"):
        self.text_model = joblib.load(models_dir / f"{text_model}.joblib")
        self.text_meta = json.loads((models_dir / f"{text_model}.json").read_text(encoding="utf-8"))
        self.image_session = ort.InferenceSession(str(models_dir / f"{image_model}.onnx"),
                                                  providers=["CPUExecutionProvider"])
        self.image_meta = json.loads((models_dir / f"{image_model}.json").read_text(encoding="utf-8"))
        self.text_classes = list(self.text_model.classes_)
        if self.image_meta["labels"] != IMAGE_LABELS:
            raise ValueError("Nhãn của mô hình ảnh không khớp sras_ml.image.IMAGE_LABELS")

    def predict_text(self, text: str) -> Prediction:
        probs = self.text_model.predict_proba([text])[0]
        return _prediction(probs, self.text_classes, LABEL_VI, TEXT_THRESHOLD, k=3)

    def predict_image(self, img: Image.Image) -> Prediction:
        logits = self.image_session.run(None, {"image": preprocess(img)})[0][0]
        return _prediction(softmax(logits), IMAGE_LABELS, IMAGE_LABEL_VI, IMAGE_THRESHOLD, k=len(IMAGE_LABELS))

    def diagnose(self, text: str | None, images: list[Image.Image]) -> Diagnosis:
        text_pred = self.predict_text(text) if text and text.strip() else None
        return fuse(text_pred, [self.predict_image(img) for img in images])
