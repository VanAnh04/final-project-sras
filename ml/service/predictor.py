"""
Nạp 2 mô hình và gộp kết quả chữ + ảnh. Không phụ thuộc FastAPI để test riêng được.

Luật gộp (xem fuse()):
- Ảnh thấy rõ sự cố (lốp xẹp / va chạm, tự tin >= IMAGE_THRESHOLD) và trùng với chữ -> tăng độ tự tin.
- Ảnh và chữ chỉ ra 2 sự cố khác nhau, cả hai đủ tự tin -> xe gặp CẢ HAI sự cố (vd. lốp xẹp + đề không nổ): nhãn chính
  theo chữ (việc khách kể), nhãn ảnh vào secondary_label, cờ MULTIPLE_ISSUES. Trước 2026-12-17 gắn cờ CONFLICT và chỉ
  giữ nhãn chữ ⇒ khách thấy ảnh "không được phân tích".
- Chữ không đủ tự tin nhưng ảnh thấy rõ -> lấy nhãn theo ảnh; mô tả vẫn được giữ làm sự cố phụ "có thể" (2026-12-18:
  trước đó mô tả bị bỏ hẳn ⇒ khách thấy AI "chỉ phân tích ảnh").
- Nhiều ảnh thấy các sự cố khác nhau (ảnh 1 lốp xẹp, ảnh 2 va chạm) -> báo đủ, không chỉ lấy ảnh mạnh nhất.
- Ảnh nghiêng về lốp xẹp / va chạm nhưng chưa tới ngưỡng ("ảnh yếu", >= WEAK_IMAGE_THRESHOLD): chưa đủ để tự kết
  luận, nhưng cùng chiều với mô tả thì cộng độ tin cậy; khác mô tả thì báo là sự cố phụ chưa chắc.
- Ảnh "xe nhìn bình thường" / không chắc -> tin vào chữ (hết bình, hết xăng... nhìn ảnh không ra).
- Có ảnh "không phải ảnh xe" -> gắn cờ INVALID_IMAGE, số thứ tự ảnh vào invalid_images (backend báo ảnh đó không khớp
  mô tả), ảnh đó không được dùng làm bằng chứng.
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
WEAK_IMAGE_THRESHOLD = 0.5  # ảnh "nghiêng về" lốp xẹp / va chạm: chỉ cộng thêm cho mô tả / báo sự cố phụ chưa chắc
VEHICLE_THRESHOLD = 0.85  # mặc định khi file .json của mô hình chưa ghi ngưỡng (notebook 03 chọn theo precision ≥ 98%)
NOT_VEHICLE_SURE = 0.7  # mô hình loại xe chắc tới mức này thì chặn "không phải xe" dù mô hình sự cố chưa chắc INVALID

# Lớp ảnh nào là bằng chứng cho nhãn sự cố nào
IMAGE_EVIDENCE = {"FLAT_TIRE": "FLAT_TIRE", "ACCIDENT": "ACCIDENT"}

FLAG_LOW_CONFIDENCE = "LOW_CONFIDENCE"  # kết luận cuối dưới ngưỡng tự tin
FLAG_MULTIPLE_ISSUES = "MULTIPLE_ISSUES"  # chữ và ảnh chỉ ra 2 sự cố khác nhau (xe gặp cả hai)
FLAG_INVALID_IMAGE = "INVALID_IMAGE"    # có ảnh không phải ảnh xe
FLAG_IRRELEVANT_TEXT = "IRRELEVANT_TEXT"  # mô tả không nhắc gì tới xe / sự cố
FLAG_VAGUE_TEXT = "VAGUE_TEXT"          # mô tả nói về xe nhưng không nêu triệu chứng ("xe bị hư")
FLAG_UNCLEAR_IMAGE = "UNCLEAR_IMAGE"    # có ảnh xe mô hình không đọc rõ (dưới ngưỡng, không nghiêng về sự cố nào)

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
    secondary_label: str | None = None     # sự cố phụ đầu tiên (giữ cho bản backend cũ) — xem secondary_labels
    secondary_label_vi: str | None = None
    secondary_labels: list[dict] = field(default_factory=list)  # mọi sự cố phụ: label, labelVi, source, uncertain
    invalid_images: list[int] = field(default_factory=list)     # số thứ tự (từ 0) các ảnh không phải ảnh xe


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


def _image_issues(images: list[Prediction], invalid: list[bool]) -> list[tuple[str, float, bool]]:
    """Sự cố thấy trong ảnh: (nhãn, độ tự tin cao nhất, chắc chắn?) — mỗi nhãn một lần, mạnh nhất trước.
    Chỉ tính ảnh hợp lệ có nhãn cao nhất là lốp xẹp / va chạm và đạt ít nhất ngưỡng "ảnh yếu"."""
    best: dict[str, float] = {}
    for p, bad in zip(images, invalid):
        if not bad and p.label in IMAGE_EVIDENCE and p.confidence >= WEAK_IMAGE_THRESHOLD:
            label = IMAGE_EVIDENCE[p.label]
            best[label] = max(best.get(label, 0.0), p.confidence)
    return sorted(((label, c, c >= IMAGE_THRESHOLD) for label, c in best.items()), key=lambda x: -x[1])


def fuse(text: Prediction | None, images: list[Prediction], relevant: bool = True, specific: bool = True,
         invalid: list[bool] | None = None) -> Diagnosis:
    """
    relevant=False: mô tả không nhắc gì tới xe / sự cố (sras_ml.vehicle_text.is_relevant).
    specific=False: mô tả nói về xe nhưng không nêu triệu chứng nào (sras_ml.vehicle_text.is_specific).
    invalid: ảnh nào không phải ảnh xe (cùng thứ tự với images, xem invalid_images()); mặc định = ảnh mô hình sự cố
    chắc là INVALID.
    """
    if invalid is None:
        invalid = [p.label == "INVALID" and not p.uncertain for p in images]
    flags = []
    if any(invalid):
        flags.append(FLAG_INVALID_IMAGE)
    # Ảnh mô hình không chắc mà cũng không nghiêng về lốp xẹp / va chạm: không biết ảnh có sự cố hay không (vd. xe
    # đang sửa dở, cản đã tháo — ảnh thật 2026-12-17 bị v3 chấm "xe lành" 0,52) ⇒ backend nhờ Gemini xem ảnh
    if any(not bad and p.uncertain and not (p.label in IMAGE_EVIDENCE and p.confidence >= WEAK_IMAGE_THRESHOLD)
           for p, bad in zip(images, invalid)):
        flags.append(FLAG_UNCLEAR_IMAGE)

    issues = _image_issues(images, invalid)
    strong = [i for i in issues if i[2]]
    # Câu lạc đề / mơ hồ: nhãn mô hình chữ là đoán mò, không dùng làm kết luận cũng không so với ảnh
    informative = text is not None and relevant and specific

    def secondary(label: str, source: str, uncertain: bool) -> dict:
        return {"label": label, "labelVi": LABEL_VI[label], "source": source, "uncertain": uncertain}

    def result(label: str, confidence: float, decided_by: str, uncertain: bool,
               extra: list[dict] | None = None) -> Diagnosis:
        extra = [e for e in (extra or []) if e["label"] != label]
        if extra:
            flags.append(FLAG_MULTIPLE_ISSUES)
        if uncertain:
            flags.append(FLAG_LOW_CONFIDENCE)
        if text is not None and decided_by == "TEXT" and not extra:
            if not relevant:
                flags.append(FLAG_IRRELEVANT_TEXT)
            elif not specific:
                flags.append(FLAG_VAGUE_TEXT)
        first = extra[0]["label"] if extra else None
        return Diagnosis(label=label, label_vi=LABEL_VI[label], confidence=round(confidence, 4),
                         uncertain=uncertain, decided_by=decided_by, flags=flags, text=text, images=images,
                         secondary_label=first, secondary_label_vi=LABEL_VI[first] if first else None,
                         secondary_labels=extra)

    def image_extras(skip: str | None = None) -> list[dict]:
        return [secondary(label, "IMAGE", not sure) for label, _, sure in issues if label != skip]

    if not informative:
        # Không có mô tả / mô tả lạc đề / mơ hồ: chỉ ảnh thấy RÕ mới đủ để kết luận
        if strong:
            label, conf, _ = strong[0]
            return result(label, conf, "IMAGE", False, image_extras(label))
        if text is None and issues:
            # Chỉ có ảnh và ảnh chỉ "nghiêng về" một sự cố: nêu ra nhưng đánh dấu chưa chắc (backend hỏi Gemini)
            label, conf, _ = issues[0]
            return result(label, conf, "IMAGE", True, image_extras(label))
        if text is None:
            return result("OTHER", 0.0, "NONE", True)
        return result(text.label, text.confidence, "TEXT", text.uncertain or not specific)

    match = next((i for i in issues if i[0] == text.label), None)
    if match:
        # Hai nguồn độc lập cùng chỉ một sự cố: 1 - (1 - p_chữ)(1 - p_ảnh). Ảnh yếu + chữ chưa chắc vẫn là chưa chắc
        label, conf, sure = match
        combined = 1 - (1 - text.confidence) * (1 - conf)
        return result(label, combined, "TEXT+IMAGE", text.uncertain and not sure, image_extras(label))

    if not issues:
        return result(text.label, text.confidence, "TEXT", text.uncertain)

    if text.uncertain and strong:
        # Ảnh thấy rõ, mô tả chưa chắc: kết luận theo ảnh, sự cố mô tả nghiêng về vẫn được báo kèm ("có thể")
        label, conf, _ = strong[0]
        from_text = [secondary(text.label, "TEXT", True)] if text.label != "OTHER" else []
        return result(label, conf, "TEXT+IMAGE", False, image_extras(label) + from_text)

    # Mô tả chắc (hoặc ảnh chỉ "nghiêng về" sự cố khác): nhãn chính theo mô tả — khách kể việc làm xe không đi được;
    # sự cố thấy trong ảnh là sự cố phụ (chắc / chưa chắc theo ảnh). Xe gặp cả hai: lốp xẹp + đề không nổ...
    return result(text.label, text.confidence, "TEXT+IMAGE", text.uncertain, image_extras())


def invalid_images(damages: list[Prediction], vehicles: list[Prediction]) -> list[bool]:
    """
    Ảnh nào không phải ảnh xe. Một ảnh bị coi là "không phải xe" khi
    (a) mô hình sự cố chắc là INVALID, hoặc
    (b) mô hình sự cố nghiêng về INVALID (nhãn cao nhất, chưa tới ngưỡng) VÀ mô hình loại xe cũng nghiêng về
        NOT_VEHICLE — 2 mô hình độc lập cùng chỉ một hướng (ảnh bảng giá 2026-12-17: INVALID 0,60 + NOT_VEHICLE 0,66,
        từng lọt qua vì mỗi mô hình đều dưới ngưỡng), hoặc
    (c) mô hình loại xe chắc NOT_VEHICLE và mô hình sự cố không phản bác (_confirms_not_vehicle).
    """
    result = []
    for i, d in enumerate(damages):
        v = vehicles[i] if i < len(vehicles) else None
        bad = d.label == "INVALID" and not d.uncertain
        if v is not None and v.label == "NOT_VEHICLE":
            bad = bad or d.label == "INVALID" or _confirms_not_vehicle(v, d)
        result.append(bad)
    return result


class Predictor:
    def __init__(self, models_dir: Path, text_model: str = "text_v2", image_model: str = "image_v3",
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
        vehicles = [v for v in (self.predict_vehicle(img) for img in images) if v is not None]
        invalid = invalid_images(damages, vehicles)
        diagnosis = fuse(text_pred, damages, relevant=is_relevant(text), specific=is_specific(text), invalid=invalid)
        diagnosis.invalid_images = [i for i, bad in enumerate(invalid) if bad]
        diagnosis.vehicles = vehicles
        diagnosis.image_vehicle_type = vehicle_type(vehicles, len(images), damages if vehicles else None)
        diagnosis.symptom_vehicle_type = detect_vehicle(text)
        return diagnosis
