"""
Tải các bộ ảnh từ Kaggle rồi gom thành bộ dữ liệu 4 lớp cho 2 mô hình ảnh:
- --task damage (mặc định): sự cố nhìn thấy được — FLAT_TIRE / ACCIDENT / NO_VISIBLE_DAMAGE / INVALID
- --task vehicle: ảnh chụp loại xe nào — CAR / MOTORBIKE / NOT_VEHICLE / UNCLEAR

Chạy từ thư mục ml/:
    .venv\\Scripts\\python.exe scripts\\download_datasets.py               # tải (nếu chưa có) + gom
    .venv\\Scripts\\python.exe scripts\\download_datasets.py --only-build  # chỉ gom lại từ dữ liệu đã tải
    .venv\\Scripts\\python.exe scripts\\download_datasets.py --only-build --task vehicle

Kết quả:
    data/raw/<owner>__<slug>/   dữ liệu gốc đã giải nén (không sửa)
    data/images/<LABEL>/*.jpg   ảnh đã lọc, khử trùng, thu nhỏ (cạnh dài ≤ 512px)  — vehicle: data/vehicle_images/
    data/sources.csv            nguồn gốc từng ảnh — dùng để trích dẫn trong báo cáo — vehicle: data/vehicle_sources.csv

Token Kaggle đọc từ ~/.kaggle/access_token (xem ml/README.md).
"""

import argparse
import csv
import hashlib
import random
import shutil
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageOps

ML_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = ML_DIR / "data" / "raw"
OUT_DIR = ML_DIR / "data" / "images"
SOURCES_CSV = ML_DIR / "data" / "sources.csv"
VEHICLE_OUT_DIR = ML_DIR / "data" / "vehicle_images"
VEHICLE_SOURCES_CSV = ML_DIR / "data" / "vehicle_sources.csv"

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}  # bỏ .gif (ảnh động)
MIN_SIDE = 64  # ảnh nhỏ hơn thế này gần như không nhìn ra gì

# Bộ dữ liệu cần tải: ref Kaggle -> giấy phép (ghi vào sources.csv)
DATASETS = {
    "rhammell/full-vs-flat-tire-images": "CC BY-NC-SA 4.0",
    "sudhanshu2198/ripik-hackfest": "Apache 2.0 (dẫn xuất từ CarDD)",
    "anujms/car-damage-detection": "Không ghi giấy phép (chỉ dùng học tập)",
    "nqa112/vietnamese-bike-and-motorbike": "CC0",
    "prasunroy/natural-images": "CC BY-NC-SA 4.0",
    "nitishabharathi/scene-classification": "CC0",
}


def raw(ref: str) -> Path:
    return RAW_DIR / ref.replace("/", "__")


# ---------------------------------------------------------------------------
# Các hàm "chọn ảnh": mỗi hàm trả về danh sách ảnh ứng viên trong dữ liệu gốc
# ---------------------------------------------------------------------------

def folders(ref: str, *subdirs: str) -> Callable[[], list[Path]]:
    """Mọi ảnh nằm trong các thư mục con đã chỉ định."""
    def pick() -> list[Path]:
        return [p for sub in subdirs for p in (raw(ref) / sub).rglob("*") if p.suffix.lower() in IMG_EXT]
    return pick


# Ripik (CarDD) gắn nhãn bằng số trong train.csv
RIPIK_LABELS = {"1": "crack", "2": "scratch", "3": "tire flat", "4": "dent", "5": "glass shatter", "6": "lamp broken"}


def ripik(*names: str) -> Callable[[], list[Path]]:
    def pick() -> list[Path]:
        csv_path = next(p for p in raw("sudhanshu2198/ripik-hackfest").rglob("train.csv") if (p.parent / "images").is_dir())
        with csv_path.open(encoding="utf-8") as f:
            return [csv_path.parent / "images" / r["filename"]
                    for r in csv.DictReader(f) if RIPIK_LABELS[r["label"]] in names]
    return pick


# Scene classification gắn nhãn bằng số trong train.csv. Thứ tự liệt kê trong mô tả trên Kaggle KHÔNG khớp
# dữ liệu (theo mô tả 4 = street, 5 = sea) — đã mở ảnh mẫu từng số: 4 là biển, 5 là đường phố có ô tô.
SCENE_LABELS = {"0": "buildings", "1": "forest", "2": "glacier", "3": "mountain", "4": "sea", "5": "street"}


def scenes(*names: str) -> Callable[[], list[Path]]:
    def pick() -> list[Path]:
        base = raw("nitishabharathi/scene-classification") / "train-scene classification"
        with (base / "train.csv").open(encoding="utf-8") as f:
            return [base / "train" / r["image_name"]
                    for r in csv.DictReader(f) if SCENE_LABELS[r["label"]] in names]
    return pick


# ---------------------------------------------------------------------------
# Công thức pha trộn: mỗi lớp lấy từ ít nhất 2 nguồn để mô hình không "học tắt"
# theo phong cách của một bộ dữ liệu (vd. ảnh xám = lốp xẹp).
# ---------------------------------------------------------------------------

@dataclass
class Source:
    label: str                       # lớp đích của mô hình
    name: str                        # tên ngắn, dùng đặt tên file
    dataset: str                     # ref Kaggle
    pick: Callable[[], list[Path]]   # hàm chọn ảnh ứng viên
    quota: int                       # lấy tối đa bao nhiêu ảnh
    crop: Callable[[Image.Image, Path], Image.Image] | None = None  # cắt ảnh trước khi lưu (nếu có)


ANUJMS = "anujms/car-damage-detection"
RHAMMELL = "rhammell/full-vs-flat-tire-images"
RIPIK = "sudhanshu2198/ripik-hackfest"

SOURCES = [
    # Lốp xẹp: ảnh màu thực tế (CarDD) + ảnh xám chụp cận một bánh xe
    Source("FLAT_TIRE", "ripik_tireflat", RIPIK, ripik("tire flat"), 534),
    Source("FLAT_TIRE", "rhammell_flat", RHAMMELL, folders(RHAMMELL, "tire-dataset/flat.class"), 300),

    # Va chạm / hư hỏng thân xe
    Source("ACCIDENT", "anujms_damage", ANUJMS,
           folders(ANUJMS, "data1a/training/00-damage", "data1a/validation/00-damage"), 500),
    Source("ACCIDENT", "ripik_damage", RIPIK, ripik("dent", "glass shatter", "lamp broken", "crack"), 350),

    # Xe nhìn bình thường. Ảnh lốp đủ hơi (xám) bắt buộc phải có, để "ảnh xám" không đồng nghĩa với "lốp xẹp"
    Source("NO_VISIBLE_DAMAGE", "anujms_whole", ANUJMS,
           folders(ANUJMS, "data1a/training/01-whole", "data1a/validation/01-whole"), 350),
    Source("NO_VISIBLE_DAMAGE", "rhammell_full", RHAMMELL, folders(RHAMMELL, "tire-dataset/full.class"), 300),
    Source("NO_VISIBLE_DAMAGE", "vn_motorbike", "nqa112/vietnamese-bike-and-motorbike",
           folders("nqa112/vietnamese-bike-and-motorbike", "motorbike"), 200),

    # Không phải ảnh xe. Bỏ car/motorbike của natural-images và street của scene (trong ảnh có xe)
    Source("INVALID", "natural_misc", "prasunroy/natural-images",
           folders("prasunroy/natural-images",
                   *[f"data/natural_images/{c}" for c in ("airplane", "cat", "dog", "flower", "fruit", "person")]), 600),
    Source("INVALID", "scenes", "nitishabharathi/scene-classification",
           scenes("buildings", "forest", "mountain", "glacier", "sea"), 250),
]


NATURAL = "prasunroy/natural-images"
VN_BIKES = "nqa112/vietnamese-bike-and-motorbike"
NOT_A_VEHICLE = [f"data/natural_images/{c}" for c in ("airplane", "cat", "dog", "flower", "fruit", "person")]

def wheel_crop(img: Image.Image, path: Path) -> Image.Image:
    """Cắt góc dưới bên trái hoặc phải (chỗ bánh xe) của ảnh xe máy → ảnh cận bánh, không nhìn ra cả chiếc xe."""
    w, h = img.size
    left = int(hashlib.sha1(path.name.encode()).hexdigest(), 16) % 2 == 0  # cố định theo tên file
    box = (0, int(h * 0.4), int(w * 0.55), h) if left else (int(w * 0.45), int(h * 0.4), w, h)
    return img.crop(box)


# Mô hình loại xe: chặn ảnh xe máy khi khách chọn ô tô (và ngược lại). Ảnh xe đạp (nqa112/bike) KHÔNG dùng: dễ lẫn
# với xe đạp điện — app xếp chung nhóm xe máy. UNCLEAR = ảnh cận bánh xe, không đủ để kết luận loại xe: lốp ô tô
# (rhammell — ảnh XÁM, gần như cùng một bánh nên chỉ lấy ít; ripik lốp xẹp — ảnh màu) VÀ lốp xe máy (cắt vùng bánh
# từ ảnh xe máy VN). Không có lốp xe máy thì mô hình dễ coi "ảnh cận lốp = ô tô" và từ chối nhầm khách đi xe máy
# gửi ảnh lốp xẹp. Notebook phải RandomGrayscale mọi lớp, kẻo "ảnh xám = không rõ".
VEHICLE_SOURCES = [
    Source("CAR", "natural_car", NATURAL, folders(NATURAL, "data/natural_images/car"), 400),
    Source("CAR", "anujms_whole", ANUJMS, folders(ANUJMS, "data1a/training/01-whole", "data1a/validation/01-whole"), 300),
    Source("CAR", "anujms_damage", ANUJMS,
           folders(ANUJMS, "data1a/training/00-damage", "data1a/validation/00-damage"), 150),
    Source("CAR", "ripik_body", RIPIK, ripik("dent", "glass shatter", "lamp broken"), 150),

    Source("MOTORBIKE", "vn_motorbike", VN_BIKES, folders(VN_BIKES, "motorbike"), 700),
    Source("MOTORBIKE", "natural_moto", NATURAL, folders(NATURAL, "data/natural_images/motorbike"), 300),

    Source("NOT_VEHICLE", "natural_misc", NATURAL, folders(NATURAL, *NOT_A_VEHICLE), 650),
    Source("NOT_VEHICLE", "scenes", "nitishabharathi/scene-classification",
           scenes("buildings", "forest", "mountain", "glacier", "sea"), 350),

    Source("UNCLEAR", "rhammell_tire", RHAMMELL, folders(RHAMMELL, "tire-dataset/flat.class", "tire-dataset/full.class"), 250),
    Source("UNCLEAR", "ripik_tire", RIPIK, ripik("tire flat"), 400),
    Source("UNCLEAR", "vn_moto_wheel", VN_BIKES, folders(VN_BIKES, "motorbike"), 350, crop=wheel_crop),
]

TASKS = {
    "damage": (SOURCES, OUT_DIR, SOURCES_CSV),
    "vehicle": (VEHICLE_SOURCES, VEHICLE_OUT_DIR, VEHICLE_SOURCES_CSV),
}


# ---------------------------------------------------------------------------

def download_all() -> None:
    # Import muộn: chế độ --only-build không cần token Kaggle
    from kaggle.api.kaggle_api_extended import KaggleApi

    api = KaggleApi()
    api.authenticate()
    for ref in DATASETS:
        dest = raw(ref)
        if (dest / ".done").exists():
            print(f"[bỏ qua] {ref} đã tải")
            continue
        print(f"[tải] {ref} ...")
        dest.mkdir(parents=True, exist_ok=True)
        # Tự giải nén thay vì unzip=True: thư viện Kaggle hỏng khi tên file quá dài trên Windows.
        # Nếu file zip đã tải đủ từ lần chạy trước, Kaggle tự bỏ qua bước tải.
        api.dataset_download_files(ref, path=str(dest), unzip=False, quiet=False)
        for zip_path in dest.glob("*.zip"):
            print(f"[giải nén] {zip_path.name} ...")
            extract(zip_path, dest)
        (dest / ".done").write_text("ok", encoding="utf-8")


MAX_PATH = 240  # Windows giới hạn đường dẫn 260 ký tự, chừa lề


def extract(zip_path: Path, dest: Path) -> None:
    """Giải nén zip vào dest. Tên file làm đường dẫn quá dài thì đổi thành mã băm ngắn (giữ đuôi file)."""
    root = dest.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            target = (dest / info.filename).resolve()
            if root not in target.parents:  # "zip slip": tên chứa ".." trỏ ra ngoài thư mục -> bỏ
                continue
            if len(str(target)) > MAX_PATH:
                short = hashlib.sha1(info.filename.encode("utf-8")).hexdigest()[:16]
                target = target.with_name(short + target.suffix[:10])
            target.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, target.open("wb") as out:
                shutil.copyfileobj(src, out)
    zip_path.unlink()
    for partial in dest.glob("*.kaggle-partial"):
        partial.unlink()


def dhash(img: Image.Image, size: int = 8) -> bytes:
    """Dấu vân tay ảnh (difference hash): hai ảnh giống nhau dù khác kích thước/độ nén cho cùng kết quả."""
    small = np.asarray(img.convert("L").resize((size + 1, size), Image.Resampling.LANCZOS), dtype=np.int16)
    return np.packbits(small[:, 1:] > small[:, :-1]).tobytes()


def build(sources: list[Source], out_dir: Path, sources_csv: Path, max_side: int, seed: int) -> None:
    if out_dir.exists():
        shutil.rmtree(out_dir)  # gom lại từ đầu để kết quả luôn giống nhau với cùng seed
    rng = random.Random(seed)
    seen: set[bytes] = set()
    rows, stats = [], []

    for src in sources:
        candidates = sorted(src.pick())
        if not candidates:
            print(f"[CẢNH BÁO] {src.name}: không tìm thấy ảnh nào — kiểm tra đường dẫn trong data/raw")
        rng.shuffle(candidates)
        out = out_dir / src.label
        out.mkdir(parents=True, exist_ok=True)
        kept = dup = broken = 0

        for path in candidates:
            if kept >= src.quota:
                break
            try:
                with Image.open(path) as f:
                    img = ImageOps.exif_transpose(f).convert("RGB")  # xoay đúng chiều ảnh điện thoại
                if src.crop:
                    img = src.crop(img, path)
            except Exception:
                broken += 1
                continue
            if min(img.size) < MIN_SIDE:
                broken += 1
                continue
            h = dhash(img)
            if h in seen:  # trùng với ảnh đã lấy (kể cả ở lớp khác) -> bỏ, tránh rò rỉ train/test
                dup += 1
                continue
            seen.add(h)

            img.thumbnail((max_side, max_side))
            file_name = f"{src.name}_{kept:04d}.jpg"
            img.save(out / file_name, "JPEG", quality=90)
            rows.append({
                "label": src.label,
                "file": f"{src.label}/{file_name}",
                "source": src.name,
                "dataset_url": f"https://www.kaggle.com/datasets/{src.dataset}",
                "license": DATASETS[src.dataset],
                "original_path": path.relative_to(raw(src.dataset)).as_posix(),
            })
            kept += 1
        stats.append((src, len(candidates), kept, dup, broken))

    with sources_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    print(f"\n{'Lớp':<18} {'Nguồn':<16} {'Ứng viên':>9} {'Lấy':>5} {'Trùng':>6} {'Lỗi':>5}")
    for src, n, kept, dup, broken in stats:
        flag = "" if kept >= src.quota else f"  (thiếu {src.quota - kept})"
        print(f"{src.label:<18} {src.name:<16} {n:>9} {kept:>5} {dup:>6} {broken:>5}{flag}")
    print()
    for label in dict.fromkeys(s.label for s in sources):
        print(f"{label:<18} tổng {sum(k for s, _, k, _, _ in stats if s.label == label)} ảnh")
    print(f"\nĐã ghi {len(rows)} ảnh vào {out_dir} và nguồn gốc vào {sources_csv}")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # in tiếng Việt không lỗi khi chuyển hướng ra file
    parser = argparse.ArgumentParser(description="Tải và gom dữ liệu ảnh cho mô hình chẩn đoán sự cố")
    parser.add_argument("--only-build", action="store_true", help="không tải, chỉ gom lại từ data/raw")
    parser.add_argument("--max-side", type=int, default=512, help="cạnh dài tối đa của ảnh đầu ra (px)")
    parser.add_argument("--seed", type=int, default=42, help="hạt giống ngẫu nhiên khi lấy mẫu")
    parser.add_argument("--task", choices=list(TASKS), default="damage",
                        help="damage = mô hình sự cố (data/images), vehicle = mô hình loại xe (data/vehicle_images)")
    args = parser.parse_args()

    if not args.only_build:
        download_all()
    build(*TASKS[args.task], args.max_side, args.seed)


if __name__ == "__main__":
    main()
