"""Luật gộp kết quả chữ + ảnh — test bằng dự đoán giả, không cần nạp mô hình."""

from service.predictor import (FLAG_INVALID_IMAGE, FLAG_UNCLEAR_IMAGE, FLAG_IRRELEVANT_TEXT, FLAG_LOW_CONFIDENCE, FLAG_MULTIPLE_ISSUES,
                               FLAG_VAGUE_TEXT,
                               Prediction, fuse, invalid_images, vehicle_type)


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


def test_image_decides_when_text_unsure_but_text_is_kept():
    # Trước 2026-12-18 mô tả chưa chắc bị bỏ hẳn ⇒ khách thấy AI "chỉ phân tích ảnh, không đọc mô tả"
    d = fuse(text("ENGINE_FAILURE", 0.35), [image("ACCIDENT", 0.92)])
    assert (d.label, d.decided_by, d.confidence, d.uncertain) == ("ACCIDENT", "TEXT+IMAGE", 0.92, False)
    assert d.secondary_labels == [{"label": "ENGINE_FAILURE", "labelVi": "Hỏng động cơ", "source": "TEXT",
                                   "uncertain": True}]
    assert d.flags == [FLAG_MULTIPLE_ISSUES]


def test_unsure_other_text_is_not_reported_as_second_issue():
    d = fuse(text("OTHER", 0.3), [image("FLAT_TIRE", 0.9)])
    assert (d.label, d.secondary_labels, d.flags) == ("FLAT_TIRE", [], [])


def test_confident_text_and_image_disagree_reports_both_issues():
    # Ảnh lốp xẹp + "xe ko đề được": xe gặp cả hai sự cố — không được bỏ ảnh
    d = fuse(text("DEAD_BATTERY", 0.75), [image("FLAT_TIRE", 0.95)])
    assert (d.label, d.secondary_label, d.decided_by, d.uncertain) == ("DEAD_BATTERY", "FLAT_TIRE", "TEXT+IMAGE", False)
    assert d.flags == [FLAG_MULTIPLE_ISSUES]


def test_no_visible_damage_trusts_text():
    d = fuse(text("DEAD_BATTERY", 0.85), [image("NO_VISIBLE_DAMAGE", 0.97)])
    assert (d.label, d.decided_by, d.flags) == ("DEAD_BATTERY", "TEXT", [])


def test_weak_image_is_reported_as_unsure_second_issue():
    # Ảnh chỉ nghiêng về va chạm (0.5-0.7): không tự kết luận, nhưng vẫn báo là sự cố phụ chưa chắc
    d = fuse(text("DEAD_BATTERY", 0.85), [image("ACCIDENT", 0.6)])
    assert (d.label, d.decided_by, d.uncertain) == ("DEAD_BATTERY", "TEXT+IMAGE", False)
    assert d.secondary_labels == [{"label": "ACCIDENT", "labelVi": "Tai nạn / va chạm", "source": "IMAGE",
                                   "uncertain": True}]


def test_very_weak_image_is_not_evidence():
    d = fuse(text("DEAD_BATTERY", 0.85), [image("ACCIDENT", 0.45)])
    assert (d.label, d.decided_by, d.flags) == ("DEAD_BATTERY", "TEXT", [FLAG_UNCLEAR_IMAGE])


def test_weak_image_agreeing_with_text_raises_confidence():
    # Ảnh xe móp đuôi được chấm va chạm 0.53 + "xe ca chạm, móp xe, vỡ đèn" 0.54 (ảnh thật 2026-12-17): trước đây ảnh
    # bị coi là "không thấy gì" ⇒ 54% kèm dòng "AI chưa thấy vết va chạm"
    d = fuse(text("ACCIDENT", 0.54), [image("ACCIDENT", 0.53)])
    assert (d.label, d.decided_by, d.uncertain, d.flags) == ("ACCIDENT", "TEXT+IMAGE", False, [])
    assert d.confidence == round(1 - 0.46 * 0.47, 4)


def test_weak_image_and_unsure_text_stay_unsure():
    d = fuse(text("ACCIDENT", 0.3), [image("ACCIDENT", 0.55)])
    assert (d.label, d.uncertain) == ("ACCIDENT", True) and FLAG_LOW_CONFIDENCE in d.flags


def test_invalid_image_is_flagged_but_text_still_used():
    d = fuse(text("FLAT_TIRE", 0.9), [image("INVALID", 0.95)])
    assert d.label == "FLAT_TIRE" and d.flags == [FLAG_INVALID_IMAGE]


def test_two_photos_with_different_issues_report_both():
    # Ảnh 1 lốp xẹp + ảnh 2 xe móp (2026-12-17): trước đây chỉ lấy ảnh mạnh nhất ⇒ mất sự cố va chạm
    d = fuse(None, [image("ACCIDENT", 0.75), image("FLAT_TIRE", 0.93)])
    assert (d.label, d.decided_by, d.confidence, d.uncertain) == ("FLAT_TIRE", "IMAGE", 0.93, False)
    assert [(e["label"], e["uncertain"]) for e in d.secondary_labels] == [("ACCIDENT", False)]
    assert d.secondary_label == "ACCIDENT" and d.flags == [FLAG_MULTIPLE_ISSUES]


def test_text_plus_two_photos_reports_three_issues():
    d = fuse(text("DEAD_BATTERY", 0.9), [image("FLAT_TIRE", 0.93), image("ACCIDENT", 0.58)])
    assert d.label == "DEAD_BATTERY"
    assert [(e["label"], e["uncertain"]) for e in d.secondary_labels] == [("FLAT_TIRE", False), ("ACCIDENT", True)]


def test_weak_photo_only_is_unsure():
    d = fuse(None, [image("ACCIDENT", 0.55)])
    assert (d.label, d.decided_by, d.uncertain) == ("ACCIDENT", "IMAGE", True)


def test_invalid_photo_is_not_evidence():
    d = fuse(text("DEAD_BATTERY", 0.9), [image("ACCIDENT", 0.8)], invalid=[True])
    assert (d.label, d.decided_by, d.flags) == ("DEAD_BATTERY", "TEXT", [FLAG_INVALID_IMAGE])


def test_invalid_images_needs_both_models_when_unsure():
    # Ảnh bảng giá: INVALID 0.60 + NOT_VEHICLE 0.66 — mỗi mô hình dưới ngưỡng nhưng cùng một hướng
    assert invalid_images([image("INVALID", 0.6)], [vehicle("NOT_VEHICLE", 0.66)]) == [True]
    assert invalid_images([image("INVALID", 0.6)], [vehicle("MOTORBIKE", 0.8)]) == [False]
    assert invalid_images([image("NO_VISIBLE_DAMAGE", 0.6)], [vehicle("NOT_VEHICLE", 0.66)]) == [False]
    assert invalid_images([image("INVALID", 0.9)], []) == [True]
    assert invalid_images([image("NO_VISIBLE_DAMAGE", 0.65), image("INVALID", 0.6)],
                          [vehicle("MOTORBIKE", 0.84), vehicle("NOT_VEHICLE", 0.66)]) == [False, True]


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


def test_unreadable_photo_is_flagged_unclear():
    # Xe đang sửa dở bị chấm "xe lành" 0,52: chưa biết ảnh có sự cố hay không ⇒ cờ để backend hỏi Gemini
    d = fuse(text("ACCIDENT", 0.54), [image("NO_VISIBLE_DAMAGE", 0.52)])
    assert d.label == "ACCIDENT" and FLAG_UNCLEAR_IMAGE in d.flags
    d = fuse(None, [image("FLAT_TIRE", 0.95), image("NO_VISIBLE_DAMAGE", 0.52)])
    assert d.label == "FLAT_TIRE" and FLAG_UNCLEAR_IMAGE in d.flags


def test_clear_or_weak_evidence_photo_is_not_unclear():
    assert FLAG_UNCLEAR_IMAGE not in fuse(text("DEAD_BATTERY", 0.9), [image("NO_VISIBLE_DAMAGE", 0.9)]).flags
    assert FLAG_UNCLEAR_IMAGE not in fuse(text("DEAD_BATTERY", 0.9), [image("ACCIDENT", 0.6)]).flags
    assert FLAG_UNCLEAR_IMAGE not in fuse(text("DEAD_BATTERY", 0.9), [image("INVALID", 0.6)], invalid=[True]).flags
