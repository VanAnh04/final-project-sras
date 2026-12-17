"""
Nạp 2 mô hình và gộp kết quả chữ + ảnh. Không phụ thuộc FastAPI để test riêng được.

Luật gộp (xem fuse()):
- Ảnh thấy rõ sự cố (lốp xẹp / va chạm, tự tin >= IMAGE_THRESHOLD) và trùng với chữ -> tăng độ tự tin.
- Ảnh và chữ chỉ ra 2 sự cố khác nhau, cả hai đủ tự tin -> xe gặp CẢ HAI sự cố (vd. lốp xẹp + đề không nổ): nhãn chính
  theo chữ (việc khách kể), nhãn ảnh vào secondary_label, cờ MULTIPLE_ISSUES. Trước 2026-12-17 gắn cờ CONFLICT và chỉ
  giữ nhãn chữ ⇒ khách thấy ảnh "không được phân tích".
- Chữ không đủ tự tin nhưng ảnh thấy rõ -> lấy nhãn theo ảnh.
- Ảnh "xe nhìn bình thường" / không chắc -> tin vào chữ (hết bình, hết xăng... nhìn ảnh không ra).
- Có ảnh "không phải ảnh xe" -> gắn cờ INVALID_IMAGE.
- Câu không nhắc gì tới xe / sự cố và ảnh không có bằng chứng -> gắn cờ IRRELEVANT_TEXT, kể cả khi mô hình chữ
  tự tin (mô hình chỉ có 6 nhãn sự cố nên câu lạc đề vẫn bị ép vào một nhãn, vd "bài tập toán" → thủng lốp 58%).
- Câu có nói về xe nhưng không nêu triệu chứng nào ("xe bị hư", "xe đẹp") và ảnh không có bằng chứng -> cờ VAGUE_TEXT
  (mô hình đoán "xe bị hư" → va chạm 62%). Câu lạc đề / mơ hồ không được tính là bằng chứng: có ảnh thì ảnh quyết định.

Kèm theo kết luận: loại xe nhìn thấy trong ảnh (mô hình loại xe, vehicle_type()) và loại xe mô tả nhắc tới
(luật sras_ml.vehicle_text) — backend dùng 2 trường này để chặn ảnh / mô tả không khớp loại xe khách đã chọn.
"""

import json
import logging
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np
import onnxruntime as ort
from PIL import Image

from sras_ml.image import IMAGE_LABEL_VI, IMAGE_LABELS, VEHICLE_LABEL_VI, VEHICLE_LABELS, preprocess, softmax
from sras_ml.text import LABEL_VI
from sras_ml.vehicle_text import detect_vehicle, is_relevant, is_specific

log = logging.getLogger("ml-service")

TEXT_THRESHOLD = 0.4   # notebook 01: trên ngưỡng này test đúng ~96% (bao phủ 83%)
IMAGE_THRESHOLD = 0.7  # notebook 02: trên ngưỡng này test đúng ~99% (bao phủ 92%)
VEHICLE_THRESHOLD = 0.85  # mặc định khi file .json của mô hình chưa ghi ngưỡng (notebook 03 chọn theo precision ≥ 98%)
NOT_VEHICLE_SURE = 0.7  # mô hình loại xe chắc tới mức này thì chặn "không phải xe" dù mô hình sự cố chưa chắc INVALID

# Lớp ảnh nào là bằng chứng cho nhãn sự cố nào
IMAGE_EVIDENCE = {"FLAT_TIRE": "FLAT_TIRE", "ACCIDENT": "ACCIDENT"}

FLAG_LOW_CONFIDENCE = "LOW_CONFIDENCE"  # kết luận cuối dưới ngưỡng tự tin
FLAG_MULTIPLE_ISSUES = "MULTIPLE_ISSUES"  # chữ và ảnh chỉ ra 2 sự cố khác nhau (xe gặp cả hai)
FLAG_INVALID_IMAGE = "INVALID_IMAGE"    # có ảnh không phải ảnh xe
FLAG_IRRELEVANT_TEXT = "IRRELEVANT_TEXT"  # mô tả không nhắc gì tới xe / sự cố
FLAG_VAGUE_TEXT = "VAGUE_TEXT"          # mô tả nói về xe nhưng không nêu triệu chứng ("xe bị hư")

NO_PHOTO = "NO_PHOTO"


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
    image_vehicle_type: str = NO_PHOTO        # CAR | MOTORBIKE | NOT_VEHICLE | UNCLEAR | NO_PHOTO
    symptom_vehicle_type: str = "NOT_MENTIONED"  # CAR | MOTORBIKE | NOT_MENTIONED
    vehicles: list[Prediction] = field(default_factory=list)  # loại xe của từng ảnh (cùng thứ tự với images)
    secondary_label: str | None = None     # sự cố thứ hai thấy trong ảnh (cờ MULTIPLE_ISSUES)
    secondary_label_vi: str | None = None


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


def _confirms_not_vehicle(vehicle: Prediction, damage: Prediction) -> bool:
    """Mô hình sự cố có xác nhận "ảnh này không phải xe" của mô hình loại xe không (xem vehicle_type())."""
    if vehicle.uncertain:
        return False
    if damage.label == "INVALID":
        return True
    return vehicle.confidence >= NOT_VEHICLE_SURE and damage.label not in IMAGE_EVIDENCE


def vehicle_type(preds: list[Prediction], image_count: int, damages: list[Prediction] | None = None) -> str:
    """
    Gộp loại xe của nhiều ảnh. Chỉ tính ảnh mô hình chắc chắn; còn lẫn ô tô với xe máy thì UNCLEAR (không chặn).
    Có cả ảnh xe lẫn ảnh không phải xe thì lấy loại xe (khách lỡ gửi thêm 1 ảnh linh tinh không bị từ chối).

    "Không phải ảnh xe" cần mô hình sự cố (damages, cùng thứ tự ảnh) không phản bác: ảnh chụp rất cận vết xước ô tô bị
    mô hình loại xe coi là "không phải xe" 7/300 ảnh, nên chỉ chặn khi (a) mô hình sự cố cũng nghiêng về INVALID
    (nhãn cao nhất, không cần vượt ngưỡng), hoặc (b) mô hình loại xe chắc >= NOT_VEHICLE_SURE và mô hình sự cố không
    thấy va chạm / lốp xẹp. Trước đây đòi INVALID vượt ngưỡng 0.7 ⇒ ảnh chụp màn hình / máy tính (INVALID chỉ
    0.39-0.69) lọt qua thành UNCLEAR rồi vẫn được chẩn đoán. Đo lại 250 ảnh mỗi lớp: chặn nhầm ảnh xe 0/1500,
    bắt ảnh không phải xe 500/500, ảnh máy tính thật 5/6 (luật cũ 1/6).
    """
    if image_count == 0:
        return NO_PHOTO
    if damages is not None:
        preds = [p if p.label != "NOT_VEHICLE" or _confirms_not_vehicle(p, d)
                 else Prediction(p.label, p.label_vi, p.confidence, True, p.top)  # mô hình sự cố phản bác ⇒ chưa chắc
                 for p, d in zip(preds, damages)]
    sure = {p.label for p in preds if not p.uncertain and p.label != "UNCLEAR"}
    kinds = sure - {"NOT_VEHICLE"}
    if len(kinds) == 1:
        return kinds.pop()
    if not kinds and sure:
        return "NOT_VEHICLE"
    return "UNCLEAR"


def fuse(text: Prediction | None, images: list[Prediction], relevant: bool = True, specific: bool = True) -> Diagnosis:
    """
    relevant=False: mô tả không nhắc gì tới xe / sự cố (sras_ml.vehicle_text.is_relevant).
    specific=False: mô tả nói về xe nhưng không nêu triệu chứng nào (sras_ml.vehicle_text.is_specific).
    """
    flags = []
    if any(p.label == "INVALID" and not p.uncertain for p in images):
        flags.append(FLAG_INVALID_IMAGE)

    # Bằng chứng mạnh nhất từ ảnh (nếu có)
    evidence = max((p for p in images if p.label in IMAGE_EVIDENCE and not p.uncertain),
                   key=lambda p: p.confidence, default=None)
    evidence_label = IMAGE_EVIDENCE[evidence.label] if evidence else None
    # Câu lạc đề / mơ hồ: nhãn mô hình chữ là đoán mò, không dùng làm kết luận cũng không so với ảnh
    informative = relevant and specific

    def result(label: str, confidence: float, decided_by: str, uncertain: bool,
               secondary: str | None = None) -> Diagnosis:
        if uncertain:
            flags.append(FLAG_LOW_CONFIDENCE)
        if text is not None and evidence is None and decided_by == "TEXT":
            if not relevant:
                flags.append(FLAG_IRRELEVANT_TEXT)
            elif not specific:
                flags.append(FLAG_VAGUE_TEXT)
        return Diagnosis(label=label, label_vi=LABEL_VI[label], confidence=round(confidence, 4),
                         uncertain=uncertain, decided_by=decided_by, flags=flags, text=text, images=images,
                         secondary_label=secondary, secondary_label_vi=LABEL_VI[secondary] if secondary else None)

    if text is None:
        if evidence:
            return result(evidence_label, evidence.confidence, "IMAGE", False)
        return result("OTHER", 0.0, "NONE", True)

    if evidence is None:
        return result(text.label, text.confidence, "TEXT", text.uncertain or not specific)

    if evidence_label == text.label:
        # Hai nguồn độc lập cùng chỉ một sự cố: 1 - (1 - p_chữ)(1 - p_ảnh)
        combined = 1 - (1 - text.confidence) * (1 - evidence.confidence)
        return result(text.label, combined, "TEXT+IMAGE", False)

    if text.uncertain or not informative:
        return result(evidence_label, evidence.confidence, "IMAGE", False)

    # Chữ và ảnh đều chắc nhưng khác nhau: xe gặp cả hai sự cố (ảnh chỉ thấy lốp xẹp / va chạm — cả hai đều có thể
    # đi kèm sự cố khách kể). Nhãn chính theo chữ: khách kể việc làm xe không đi được.
    flags.append(FLAG_MULTIPLE_ISSUES)
    return result(text.label, text.confidence, "TEXT+IMAGE", False, secondary=evidence_label)


class Predictor:
    def __init__(self, models_dir: Path, text_model: str = "text_v2", image_model: str = "image_v2",
                 vehicle_model: str | None = "vehicle_v2"):
        self.text_model = joblib.load(models_dir / f"{text_model}.joblib")
        self.text_meta = json.loads((models_dir / f"{text_model}.json").read_text(encoding="utf-8"))
        self.image_session = ort.InferenceSession(str(models_dir / f"{image_model}.onnx"),
                                                  providers=["CPUExecutionProvider"])
        self.image_meta = json.loads((models_dir / f"{image_model}.json").read_text(encoding="utf-8"))
        self.text_classes = list(self.text_model.classes_)
        if self.image_meta["labels"] != IMAGE_LABELS:
            raise ValueError("Nhãn của mô hình ảnh không khớp sras_ml.image.IMAGE_LABELS")

        # Mô hình loại xe không bắt buộc: thiếu file thì loại xe trong ảnh luôn là UNCLEAR (không chặn ảnh nào)
        self.vehicle_session, self.vehicle_meta = None, None
        if vehicle_model and (models_dir / f"{vehicle_model}.onnx").exists():
            self.vehicle_session = ort.InferenceSession(str(models_dir / f"{vehicle_model}.onnx"),
                                                        providers=["CPUExecutionProvider"])
            self.vehicle_meta = json.loads((models_dir / f"{vehicle_model}.json").read_text(encoding="utf-8"))
            if self.vehicle_meta["labels"] != VEHICLE_LABELS:
                raise ValueError("Nhãn của mô hình loại xe không khớp sras_ml.image.VEHICLE_LABELS")
        elif vehicle_model:
            log.warning("Không có models/%s.onnx — bỏ qua kiểm tra loại xe trong ảnh", vehicle_model)
        self.vehicle_threshold = float((self.vehicle_meta or {}).get("threshold", VEHICLE_THRESHOLD))

    def predict_text(self, text: str) -> Prediction:
        probs = self.text_model.predict_proba([text])[0]
        return _prediction(probs, self.text_classes, LABEL_VI, TEXT_THRESHOLD, k=3)

    def predict_image(self, img: Image.Image) -> Prediction:
        logits = self.image_session.run(None, {"image": preprocess(img)})[0][0]
        return _prediction(softmax(logits), IMAGE_LABELS, IMAGE_LABEL_VI, IMAGE_THRESHOLD, k=len(IMAGE_LABELS))

    def predict_vehicle(self, img: Image.Image) -> Prediction | None:
        if self.vehicle_session is None:
            return None
        logits = self.vehicle_session.run(None, {"image": preprocess(img)})[0][0]
        return _prediction(softmax(logits), VEHICLE_LABELS, VEHICLE_LABEL_VI, self.vehicle_threshold,
                           k=len(VEHICLE_LABELS))

    def diagnose(self, text: str | None, images: list[Image.Image]) -> Diagnosis:
        has_text = bool(text and text.strip())
        text_pred = self.predict_text(text) if has_text else None
        damages = [self.predict_image(img) for img in images]
        diagnosis = fuse(text_pred, damages, relevant=is_relevant(text), specific=is_specific(text))
        vehicles = [v for v in (self.predict_vehicle(img) for img in images) if v is not None]
        diagnosis.vehicles = vehicles
        diagnosis.image_vehicle_type = vehicle_type(vehicles, len(images), damages if vehicles else None)
        diagnosis.symptom_vehicle_type = detect_vehicle(text)
        return diagnosis
