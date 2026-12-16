"""
Xử lý ảnh cho mô hình ảnh chẩn đoán sự cố — KHÔNG cần PyTorch, để ml-service chạy chỉ với onnxruntime.

preprocess() phải làm đúng y như bước chuẩn bị ảnh lúc train/đánh giá (thu cạnh ngắn về 256, cắt giữa 224×224,
chia 255, chuẩn hóa theo ImageNet) — lệch một chút là mô hình đoán sai mà không báo lỗi gì.
"""

import numpy as np
from PIL import Image, ImageOps

IMAGE_LABELS = ["FLAT_TIRE", "ACCIDENT", "NO_VISIBLE_DAMAGE", "INVALID"]

IMAGE_LABEL_VI = {
    "FLAT_TIRE": "Lốp xẹp",
    "ACCIDENT": "Va chạm / hư hỏng",
    "NO_VISIBLE_DAMAGE": "Xe không thấy hư hỏng",
    "INVALID": "Không phải ảnh xe",
}

# Mô hình ảnh thứ 2: ảnh chụp ô tô hay xe máy — để chặn ảnh sai loại xe khách đã chọn.
# UNCLEAR = ảnh cận một bộ phận (lốp, bình...) không nhìn ra loại xe → không được dùng để chặn.
VEHICLE_LABELS = ["CAR", "MOTORBIKE", "NOT_VEHICLE", "UNCLEAR"]

VEHICLE_LABEL_VI = {
    "CAR": "Ô tô",
    "MOTORBIKE": "Xe máy",
    "NOT_VEHICLE": "Không phải ảnh xe",
    "UNCLEAR": "Không rõ loại xe",
}

RESIZE = 256
IMG_SIZE = 224
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)  # thống kê màu của ImageNet
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def load_rgb(path_or_file) -> Image.Image:
    """Mở ảnh, xoay đúng chiều theo EXIF (ảnh điện thoại), đổi về RGB."""
    with Image.open(path_or_file) as im:
        return ImageOps.exif_transpose(im).convert("RGB")


def preprocess(img: Image.Image) -> np.ndarray:
    """PIL RGB -> mảng float32 (1, 3, 224, 224). Giống torchvision Resize(256) + CenterCrop(224) + ToTensor + Normalize."""
    w, h = img.size
    if w <= h:
        new_w, new_h = RESIZE, int(RESIZE * h / w)
    else:
        new_w, new_h = int(RESIZE * w / h), RESIZE
    img = img.resize((new_w, new_h), Image.Resampling.BILINEAR)
    top = int(round((new_h - IMG_SIZE) / 2.0))
    left = int(round((new_w - IMG_SIZE) / 2.0))
    img = img.crop((left, top, left + IMG_SIZE, top + IMG_SIZE))
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = (arr - MEAN) / STD
    return arr.transpose(2, 0, 1)[None].astype(np.float32)


def softmax(logits: np.ndarray) -> np.ndarray:
    e = np.exp(logits - logits.max(axis=-1, keepdims=True))
    return e / e.sum(axis=-1, keepdims=True)
