"""
Phần chỉ dùng khi TRAIN mô hình ảnh (cần PyTorch). Đặt trong module riêng (không viết trong notebook) vì trên
Windows DataLoader chạy nhiều tiến trình phụ, các tiến trình này phải import được Dataset / transform.
"""

import random

import numpy as np
import torch

from .image import load_rgb, preprocess


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


def worker_init(worker_id: int) -> None:
    """Mỗi tiến trình nạp ảnh chỉ dùng 1 luồng, nhường CPU cho việc train."""
    torch.set_num_threads(1)
    seed = torch.initial_seed() % 2**32
    random.seed(seed)
    np.random.seed(seed)


class ImageListDataset(torch.utils.data.Dataset):
    def __init__(self, paths: list[str], labels: list[int], transform):
        self.paths, self.labels, self.transform = list(paths), list(labels), transform

    def __len__(self) -> int:
        return len(self.paths)

    def __getitem__(self, i: int):
        return self.transform(load_rgb(self.paths[i])), self.labels[i]


class EvalTransform:
    """Chuẩn bị ảnh lúc đánh giá — dùng CHÍNH hàm preprocess() của ml-service để train và chạy thật khớp nhau."""

    def __call__(self, img):
        return torch.from_numpy(preprocess(img)[0])


class RandomGaussianNoise:
    """Thêm nhiễu hạt ngẫu nhiên (áp lên tensor 0..1, trước Normalize) — chống học tắt "ảnh nhiễu = có hư hỏng"."""

    def __init__(self, p: float = 0.3, sigma: tuple[float, float] = (0.02, 0.08)):
        self.p, self.sigma = p, sigma

    def __call__(self, t: torch.Tensor) -> torch.Tensor:
        if random.random() < self.p:
            t = (t + torch.randn_like(t) * random.uniform(*self.sigma)).clamp(0, 1)
        return t


class RandomAppOverlay:
    """Vẽ lớp giao diện app lên ảnh (nút tròn ở góc, watermark chữ, thanh trạng thái / thanh dưới) — áp lên ảnh PIL.

    Ảnh thật khách gửi hay là ảnh lưu lại từ Facebook / Zalo / thư viện ảnh còn dính nút "..." "x", nút kính lúp và
    watermark "@tên" (vd. ảnh xe móp đuôi 2026-12-17). Áp cho MỌI lớp để mô hình không học tắt "có nút / chữ = hư hỏng".
    """

    def __init__(self, p: float = 0.3):
        self.p = p

    def __call__(self, img):
        if random.random() >= self.p:
            return img
        from PIL import Image, ImageDraw

        img = img.convert("RGB")
        w, h = img.size
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        r = max(8, int(min(w, h) * random.uniform(0.04, 0.07)))
        for _ in range(random.randint(1, 4)):  # nút tròn mờ ở 4 góc
            cx = random.choice([r * 2, w - r * 2]) + random.randint(-r, r) * random.choice([0, 3])
            cy = random.choice([r * 2, h - r * 2])
            d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(40, 40, 40, random.randint(90, 170)))
            d.line((cx - r // 2, cy, cx + r // 2, cy), fill=(255, 255, 255, 230), width=max(2, r // 5))
        if random.random() < 0.5:  # watermark chữ dọc / ngang ở mép
            text = "@" + "".join(random.choice("abcdefghiklmnopqrstuvxy") for _ in range(random.randint(6, 14)))
            d.text((w - random.randint(w // 3, w // 2), h - r * 3), text, fill=(255, 255, 255, 200))
        if random.random() < 0.3:  # thanh trạng thái / thanh điều hướng
            bar = int(h * random.uniform(0.04, 0.08))
            y0 = 0 if random.random() < 0.5 else h - bar
            d.rectangle((0, y0, w, y0 + bar), fill=random.choice([(0, 0, 0, 200), (255, 255, 255, 220)]))
        return Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")
