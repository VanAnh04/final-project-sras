"""
Bản Python CHÉP NGUYÊN logic bộ chẩn đoán dự phòng hiện tại của backend
(GeminiAiDiagnosisServiceImpl.fallbackRuleBasedDiagnosis) — chỉ để làm mốc so sánh với mô hình tự train.

Hai bước giống Java:
  1. So từ khóa với kho tri thức vehicle_fault_knowledge.json, điểm >= 4 thì lấy nhãn của bản ghi khớp nhất.
  2. Không khớp thì dò từ khóa cố định (có dấu) theo thứ tự ắc quy -> lốp -> xăng -> tai nạn -> động cơ -> OTHER.
"""

import json
from pathlib import Path

KB_PATH = (Path(__file__).resolve().parents[2]
           / "backend" / "src" / "main" / "resources" / "knowledge" / "vehicle_fault_knowledge.json")


def load_knowledge_base(path: Path = KB_PATH) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))


def keyword_baseline(symptom: str, vehicle_type: str = "MOTORBIKE", kb: list[dict] | None = None) -> str:
    lower = symptom.lower()

    # Bước 1: tra kho tri thức
    if kb and symptom.strip():
        best, max_score = None, 0
        for node in kb:
            node_vehicle = node.get("vehicle_type", "")
            if node_vehicle.upper() != "BOTH" and vehicle_type and vehicle_type.upper() != node_vehicle.upper():
                continue
            score = 0
            node_symptom = node.get("symptom", "").lower()
            node_issue = node.get("diagnosed_issue", "").lower()
            for kw in lower.split():
                if len(kw) < 2:
                    continue
                if kw in node_symptom:
                    score += 2
                if kw in node_issue:
                    score += 3
            if score > max_score:
                best, max_score = node, score
        if best is not None and max_score >= 4:
            return best.get("suggested_issue_type", "OTHER")

    # Bước 2: từ khóa cố định
    def has(*words: str) -> bool:
        return any(w in lower for w in words)

    if (has("đề") and has("không", "tạch", "yếu", "bình", "ắc quy", "acquy")) or has("hết điện", "hết bình", "còi không kêu"):
        return "DEAD_BATTERY"
    if has("lốp", "săm", "xăm", "đinh", "bánh", "non hơi", "xẹp", "thủng"):
        return "FLAT_TIRE"
    if has("xăng", "cạn bình", "hết xăng"):
        return "OUT_OF_FUEL"
    if has("tai nạn", "va chạm", "đâm", "gãy", "ngã", "móp"):
        return "ACCIDENT"
    if has("tắt máy", "chết máy", "khựng", "giật", "hụt ga", "không nổ", "curoa", "nhớt",
           "bó máy", "bugi", "khói", "đèn fi", "cá vàng"):
        return "ENGINE_FAILURE"
    return "OTHER"
