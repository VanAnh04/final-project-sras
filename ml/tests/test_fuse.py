"""Luật gộp kết quả chữ + ảnh — test bằng dự đoán giả, không cần nạp mô hình."""

from service.predictor import FLAG_CONFLICT, FLAG_INVALID_IMAGE, FLAG_LOW_CONFIDENCE, Prediction, fuse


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


def test_confident_text_and_image_disagree_is_conflict():
    d = fuse(text("OUT_OF_FUEL", 0.9), [image("ACCIDENT", 0.95)])
    assert d.label == "OUT_OF_FUEL" and d.uncertain
    assert d.flags == [FLAG_CONFLICT]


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
