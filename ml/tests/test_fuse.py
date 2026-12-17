"""Luật gộp kết quả chữ + ảnh — test bằng dự đoán giả, không cần nạp mô hình."""

from service.predictor import (FLAG_INVALID_IMAGE, FLAG_IRRELEVANT_TEXT, FLAG_LOW_CONFIDENCE, FLAG_MULTIPLE_ISSUES,
                               FLAG_VAGUE_TEXT,
                               Prediction, fuse, vehicle_type)


def pred(label: str, confidence: float, threshold: float) -> Prediction:
    return Prediction(label=label, label_vi=label, confidence=confidence, uncertain=confidence < threshold, top=[])


def text(label: str, confidence: float) -> Prediction:
    return pred(label, confidence, 0.4)


def image(label: str, confidence: float) -> Prediction:
    return pred(label, confidence, 0.7)


def test_text_only_keeps_text_result():
    d = fuse(text("OUT_OF_FUEL", 0.9), [])
    assert (d.label, d.decided_by, d.uncertain, d.flags) == ("OUT_OF_FUEL", "TEXT", False, [])


def test_text_only_low_confidence_is_flagged():
    d = fuse(text("ENGINE_FAILURE", 0.3), [])
    assert d.uncertain and d.flags == [FLAG_LOW_CONFIDENCE]


def test_image_agrees_with_text_raises_confidence():
    d = fuse(text("FLAT_TIRE", 0.8), [image("FLAT_TIRE", 0.9)])
    assert d.label == "FLAT_TIRE" and d.decided_by == "TEXT+IMAGE"
    assert d.confidence == 0.98  # 1 - 0.2 * 0.1
    assert not d.uncertain and d.flags == []


def test_image_decides_when_text_unsure():
    d = fuse(text("ENGINE_FAILURE", 0.35), [image("ACCIDENT", 0.92)])
    assert (d.label, d.decided_by, d.confidence, d.uncertain) == ("ACCIDENT", "IMAGE", 0.92, False)


def test_confident_text_and_image_disagree_reports_both_issues():
    # Ảnh lốp xẹp + "xe ko đề được": xe gặp cả hai sự cố — không được bỏ ảnh
    d = fuse(text("DEAD_BATTERY", 0.75), [image("FLAT_TIRE", 0.95)])
    assert (d.label, d.secondary_label, d.decided_by, d.uncertain) == ("DEAD_BATTERY", "FLAT_TIRE", "TEXT+IMAGE", False)
    assert d.flags == [FLAG_MULTIPLE_ISSUES]


def test_no_visible_damage_trusts_text():
    d = fuse(text("DEAD_BATTERY", 0.85), [image("NO_VISIBLE_DAMAGE", 0.97)])
    assert (d.label, d.decided_by, d.flags) == ("DEAD_BATTERY", "TEXT", [])


def test_unsure_image_is_not_evidence():
    d = fuse(text("DEAD_BATTERY", 0.85), [image("ACCIDENT", 0.6)])
    assert (d.label, d.decided_by, d.flags) == ("DEAD_BATTERY", "TEXT", [])


def test_invalid_image_is_flagged_but_text_still_used():
    d = fuse(text("FLAT_TIRE", 0.9), [image("INVALID", 0.95)])
    assert d.label == "FLAT_TIRE" and d.flags == [FLAG_INVALID_IMAGE]


def test_strongest_image_evidence_wins():
    d = fuse(None, [image("ACCIDENT", 0.75), image("FLAT_TIRE", 0.93)])
    assert (d.label, d.decided_by, d.confidence) == ("FLAT_TIRE", "IMAGE", 0.93)


def test_images_only_without_evidence_is_unsure_other():
    d = fuse(None, [image("NO_VISIBLE_DAMAGE", 0.9)])
    assert (d.label, d.decided_by, d.uncertain) == ("OTHER", "NONE", True)
    assert d.flags == [FLAG_LOW_CONFIDENCE]


def test_unsure_off_topic_text_is_flagged_irrelevant():
    d = fuse(text("DEAD_BATTERY", 0.24), [], relevant=False)
    assert d.flags == [FLAG_LOW_CONFIDENCE, FLAG_IRRELEVANT_TEXT]


def test_confident_off_topic_text_is_still_irrelevant():
    # "bài tập toán lớp 10" → thủng lốp 58%: mô hình chỉ có 6 nhãn sự cố nên câu lạc đề vẫn ra một nhãn
    d = fuse(text("FLAT_TIRE", 0.58), [], relevant=False)
    assert FLAG_IRRELEVANT_TEXT in d.flags


def test_confident_relevant_text_is_never_irrelevant():
    assert FLAG_IRRELEVANT_TEXT not in fuse(text("DEAD_BATTERY", 0.9), [], relevant=True).flags


def test_image_evidence_overrides_irrelevant_text():
    d = fuse(text("OTHER", 0.25), [image("FLAT_TIRE", 0.95)], relevant=False)
    assert d.decided_by == "IMAGE" and FLAG_IRRELEVANT_TEXT not in d.flags


def test_confident_off_topic_text_does_not_compete_with_image():
    # Nhãn của câu lạc đề là đoán mò ⇒ ảnh quyết định, không tính là 2 sự cố
    d = fuse(text("DEAD_BATTERY", 0.9), [image("FLAT_TIRE", 0.95)], relevant=False)
    assert (d.label, d.decided_by, d.secondary_label) == ("FLAT_TIRE", "IMAGE", None)
    assert FLAG_IRRELEVANT_TEXT not in d.flags


def test_confident_vague_text_is_flagged():
    # "xe bị hư" → va chạm 62%: có nói về xe nhưng không nêu triệu chứng
    d = fuse(text("ACCIDENT", 0.62), [], specific=False)
    assert d.uncertain and FLAG_VAGUE_TEXT in d.flags and FLAG_IRRELEVANT_TEXT not in d.flags


def test_vague_text_with_no_damage_photo_is_flagged():
    d = fuse(text("ACCIDENT", 0.62), [image("NO_VISIBLE_DAMAGE", 0.9)], specific=False)
    assert FLAG_VAGUE_TEXT in d.flags


def test_vague_text_with_photo_evidence_uses_photo():
    d = fuse(text("ACCIDENT", 0.62), [image("FLAT_TIRE", 0.9)], specific=False)
    assert (d.label, d.decided_by, d.flags) == ("FLAT_TIRE", "IMAGE", [])


def vehicle(label: str, confidence: float) -> Prediction:
    return pred(label, confidence, 0.85)


def test_vehicle_type_without_photos():
    assert vehicle_type([], 0) == "NO_PHOTO"


def test_vehicle_type_without_model_is_unclear():
    assert vehicle_type([], 2) == "UNCLEAR"


def test_vehicle_type_confident_single_kind():
    assert vehicle_type([vehicle("MOTORBIKE", 0.97), vehicle("CAR", 0.6)], 2) == "MOTORBIKE"


def test_vehicle_type_mixed_kinds_is_unclear():
    assert vehicle_type([vehicle("MOTORBIKE", 0.97), vehicle("CAR", 0.95)], 2) == "UNCLEAR"


def test_vehicle_type_only_not_vehicle():
    assert vehicle_type([vehicle("NOT_VEHICLE", 0.99)], 1) == "NOT_VEHICLE"


def test_vehicle_type_stray_photo_does_not_block():
    assert vehicle_type([vehicle("CAR", 0.95), vehicle("NOT_VEHICLE", 0.99)], 2) == "CAR"


def test_vehicle_type_unsure_or_closeup_is_unclear():
    assert vehicle_type([vehicle("CAR", 0.6), vehicle("UNCLEAR", 0.99)], 2) == "UNCLEAR"


def test_not_vehicle_blocked_unless_damage_model_objects():
    # Mô hình sự cố thấy va chạm / lốp xẹp (ảnh cận vết xước ô tô) ⇒ không kết luận "không phải xe"
    assert vehicle_type([vehicle("NOT_VEHICLE", 0.9)], 1, [image("ACCIDENT", 0.86)]) == "UNCLEAR"
    assert vehicle_type([vehicle("NOT_VEHICLE", 0.9)], 1, [image("FLAT_TIRE", 0.5)]) == "UNCLEAR"
    assert vehicle_type([vehicle("NOT_VEHICLE", 0.9)], 1, [image("INVALID", 0.84)]) == "NOT_VEHICLE"


def test_screen_photo_is_not_vehicle_even_when_damage_model_unsure():
    # Ngưỡng thật của vehicle_v1 là 0.5 (models/vehicle_v1.json), không phải 0.85 mặc định
    def vehicle_v1(label: str, confidence: float) -> Prediction:
        return pred(label, confidence, 0.5)

    # Ảnh chụp máy tính / màn hình: mô hình sự cố chỉ nghiêng về INVALID dưới ngưỡng — trước đây lọt qua thành UNCLEAR
    assert vehicle_type([vehicle_v1("NOT_VEHICLE", 0.6)], 1, [image("INVALID", 0.39)]) == "NOT_VEHICLE"
    # Mô hình loại xe chắc >= 0.7, mô hình sự cố chỉ thấy "xe bình thường" (không phải bằng chứng xe) ⇒ vẫn chặn
    assert vehicle_type([vehicle_v1("NOT_VEHICLE", 0.75)], 1, [image("NO_VISIBLE_DAMAGE", 0.44)]) == "NOT_VEHICLE"
    # Mô hình loại xe chưa đủ chắc và mô hình sự cố không nói INVALID ⇒ không chặn
    assert vehicle_type([vehicle_v1("NOT_VEHICLE", 0.6)], 1, [image("NO_VISIBLE_DAMAGE", 0.44)]) == "UNCLEAR"


def test_vehicle_kind_does_not_need_damage_model():
    assert vehicle_type([vehicle("CAR", 0.95)], 1, [image("NO_VISIBLE_DAMAGE", 0.9)]) == "CAR"
