"""
Thử nhanh ảnh thật (không cần mở app / backend): chạy đúng chuỗi của ml-service — mô hình sự cố + mô hình loại xe +
luật gộp — rồi áp luật chặn ảnh của backend (GeminiAiDiagnosisServiceImpl.decideWithMl) với loại xe khách chọn.

Chạy từ thư mục ml/:
    .venv\\Scripts\\python.exe scripts\\check_images.py data\\real_test_vehicle --vehicle MOTORBIKE
    .venv\\Scripts\\python.exe scripts\\check_images.py anh1.jpg anh2.jpg --vehicle CAR --text "bánh xe bị xẹp"
    .venv\\Scripts\\python.exe scripts\\check_images.py data\\real_test_vehicle --vehicle MOTORBIKE --compare v1

--compare v1: chạy thêm bộ mô hình v1 để xem ảnh nào v1 sai mà v2 đã đúng.
Mỗi ảnh được chẩn đoán RIÊNG (như khách gửi 1 ảnh). Ảnh nằm trong thư mục con mang tên lớp loại xe
(CAR / MOTORBIKE / NOT_VEHICLE / UNCLEAR) thì được chấm đúng / sai theo tên thư mục đó.
"""

import argparse
import sys
from pathlib import Path

ML_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML_DIR))

from sras_ml.image import VEHICLE_LABELS, load_rgb  # noqa: E402
from service.predictor import FLAG_INVALID_IMAGE, Predictor  # noqa: E402

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp"}
VERSIONS = {
    "v1": dict(text_model="text_v1", image_model="image_v1", vehicle_model="vehicle_v1"),
    "v2": dict(text_model="text_v2", image_model="image_v2", vehicle_model="vehicle_v2"),
    "v3": dict(text_model="text_v2", image_model="image_v3", vehicle_model="vehicle_v2"),  # chỉ mô hình sự cố có v3
}


def backend_verdict(d, chosen: str) -> str:
    """Giống decideWithMl: ảnh khác loại xe khách chọn / không phải xe ⇒ chặn; ảnh chưa xác minh ⇒ hỏi Gemini."""
    image_type = d.image_vehicle_type
    image_evidence = "IMAGE" in d.decided_by
    if not image_evidence and FLAG_INVALID_IMAGE in d.flags and image_type not in ("CAR", "MOTORBIKE"):
        image_type = "NOT_VEHICLE"
    if image_type == "NOT_VEHICLE":
        return "CHẶN: không phải ảnh xe"
    if image_type in ("CAR", "MOTORBIKE") and image_type != chosen:
        return f"CHẶN: ảnh là {'ô tô' if image_type == 'CAR' else 'xe máy'}"
    if not image_evidence and image_type not in ("CAR", "MOTORBIKE"):
        return "nhận — loại xe chưa rõ, hỏi thêm Gemini"
    return "nhận"


def describe(p: Predictor, path: Path, text: str | None, chosen: str) -> tuple[str, str]:
    d = p.diagnose(text, [load_rgb(path)])
    v, img = d.vehicles[0] if d.vehicles else None, d.images[0]
    vehicle = f"{v.label} {v.confidence:.0%}{' (dưới ngưỡng)' if v.uncertain else ''}" if v else "-"
    line = (f"loại xe {vehicle:<26} | ảnh {img.label} {img.confidence:.0%} | kết luận {d.label} "
            f"{d.confidence:.0%} ({d.decided_by}{', ' + ','.join(d.flags) if d.flags else ''})")
    return line, backend_verdict(d, chosen)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="Thử ảnh thật qua mô hình tự train")
    ap.add_argument("paths", nargs="+", help="file ảnh hoặc thư mục (quét cả thư mục con)")
    ap.add_argument("--vehicle", choices=["CAR", "MOTORBIKE"], required=True, help="loại xe khách chọn trong app")
    ap.add_argument("--text", default=None, help="mô tả khách gõ (mặc định: không có)")
    ap.add_argument("--version", choices=list(VERSIONS), default="v3")
    ap.add_argument("--compare", choices=list(VERSIONS), help="chạy thêm phiên bản này để so")
    args = ap.parse_args()

    files = []
    for raw in args.paths:
        p = Path(raw)
        files += sorted(f for f in p.rglob("*") if f.suffix.lower() in IMG_EXT) if p.is_dir() else [p]
    runs = [args.version] + ([args.compare] if args.compare and args.compare != args.version else [])
    predictors = {v: Predictor(ML_DIR / "models", **VERSIONS[v]) for v in runs}

    right = {v: 0 for v in runs}
    graded = 0
    for f in files:
        truth = f.parent.name if f.parent.name in VEHICLE_LABELS else None
        graded += truth is not None
        print(f"\n{f.name}" + (f"  [nhãn thật: {truth}]" if truth else ""))
        for v in runs:
            line, verdict = describe(predictors[v], f, args.text, args.vehicle)
            if truth:
                got = predictors[v].diagnose(args.text, [load_rgb(f)]).image_vehicle_type
                ok = got == truth or (truth == "UNCLEAR" and got not in ("CAR", "MOTORBIKE", "NOT_VEHICLE"))
                right[v] += ok
                line += "  ✔" if ok else "  ✘"
            print(f"  {v}: {line}\n      → {verdict}")
    if graded:
        print("\nĐúng loại xe: " + " | ".join(f"{v} {right[v]}/{graded}" for v in runs))


if __name__ == "__main__":
    main()
