"""Luật đọc mô tả: loại xe của khách + câu lạc đề. Đo trên toàn bộ câu đã gán nhãn trong datasets/text."""

import csv
from pathlib import Path

import pytest

from sras_ml.vehicle_text import CAR, MOTORBIKE, NOT_MENTIONED, detect_vehicle, is_relevant

DATA_DIR = Path(__file__).resolve().parent.parent / "datasets" / "text"


def labelled_rows() -> list[dict]:
    rows = []
    for name in ("diagnosis_vi.csv", "diagnosis_vi_holdout.csv"):
        with (DATA_DIR / name).open(encoding="utf-8") as f:
            rows += list(csv.DictReader(f))
    return rows


def test_never_detects_the_opposite_vehicle_on_dataset():
    # Nhận ngược loại xe = chặn nhầm khách hàng thật → phải bằng 0 trên toàn bộ câu đã gán nhãn
    rows = labelled_rows()
    wrong = [(r["vehicle"], r["text"]) for r in rows if detect_vehicle(r["text"]) not in (r["vehicle"], NOT_MENTIONED)]
    assert wrong == []
    hits = sum(detect_vehicle(r["text"]) == r["vehicle"] for r in rows)
    assert hits >= 90  # câu có nêu loại xe thì phải bắt được (hiện 103/660)


def test_every_labelled_sentence_is_relevant():
    assert [r["text"] for r in labelled_rows() if not is_relevant(r["text"])] == []


@pytest.mark.parametrize("text, expected", [
    ("xe máy của tôi bị thủng lốp", MOTORBIKE),
    ("xe may bi thung lop", MOTORBIKE),
    ("xe Vision chết máy giữa đường", MOTORBIKE),
    ("ô tô bị thủng lốp", CAR),
    ("oto de khong no", CAR),
    ("Vios đề không nổ", CAR),
    ("vô lăng bị nặng, xe rung", CAR),
    # xe của bên kia không tính
    ("xe máy của tôi bị ô tô quẹt", MOTORBIKE),
    ("ô tô của tôi va chạm với xe máy", CAR),
    ("tôi bị một chiếc ô tô quẹt", NOT_MENTIONED),
    ("xe lao xuống mương khi tránh xe máy", NOT_MENTIONED),
    ("dc oto tong, xe do", NOT_MENTIONED),
    # "xe máy dầu" là ô tô máy dầu; "kia" là "bên kia", không phải hãng KIA
    ("xe máy dầu hết nhiên liệu", NOT_MENTIONED),
    ("xe kia tông vào tôi", NOT_MENTIONED),
    # không nói / nói cả hai → không kết luận
    ("xe bị thủng lốp", NOT_MENTIONED),
    ("", NOT_MENTIONED),
    (None, NOT_MENTIONED),
])
def test_detect_vehicle(text, expected):
    assert detect_vehicle(text) == expected


@pytest.mark.parametrize("text", [
    "Hôm nay tôi buồn quá", "alo", "hello", "thời tiết hôm nay đẹp", "tôi muốn ăn phở", "thất tình rồi",
    "dạy tôi viết code python", "bạn tên là gì", "kể chuyện cười đi", "cảm ơn bạn",
])
def test_off_topic_is_not_relevant(text):
    assert not is_relevant(text)


def test_empty_text_counts_as_relevant():
    assert is_relevant("") and is_relevant(None)
