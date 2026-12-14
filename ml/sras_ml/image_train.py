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
