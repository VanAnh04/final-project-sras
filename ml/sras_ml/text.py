"""
Xử lý chữ cho mô hình chẩn đoán sự cố từ mô tả của khách.

- normalize(): chuẩn hóa câu trước khi đưa vào mô hình. Hàm này nằm BÊN TRONG pipeline đã lưu
  (TfidfVectorizer.preprocessor) nên ml-service phải import được module này khi nạp mô hình.
- augment(): sinh biến thể viết tắt / gõ sai — CHỈ dùng khi train, không dùng lúc dự đoán.
- group_near_duplicates(): gom các câu na ná nhau (cùng một tình huống viết lại) để chia train/test theo nhóm.
"""

import random
import re
import unicodedata

LABELS = ["DEAD_BATTERY", "FLAT_TIRE", "ENGINE_FAILURE", "OUT_OF_FUEL", "ACCIDENT", "OTHER"]

LABEL_VI = {
    "DEAD_BATTERY": "Hết bình ắc quy",
    "FLAT_TIRE": "Thủng / xẹp lốp",
    "ENGINE_FAILURE": "Hỏng động cơ",
    "OUT_OF_FUEL": "Hết xăng / dầu",
    "ACCIDENT": "Tai nạn / va chạm",
    "OTHER": "Sự cố khác",
}


def strip_accents(text: str) -> str:
    """Bỏ dấu tiếng Việt: 'Đề không nổ' -> 'De khong no'. Chữ đ không tách được bằng NFD nên thay tay."""
    text = text.replace("đ", "d").replace("Đ", "D")
    return "".join(ch for ch in unicodedata.normalize("NFD", text) if unicodedata.category(ch) != "Mn")


_NON_WORD = re.compile(r"[^a-z0-9]+")


def normalize(text: str) -> str:
    """Chữ thường + bỏ dấu + bỏ ký tự đặc biệt. Nhờ vậy câu có dấu và không dấu được xem như nhau."""
    return _NON_WORD.sub(" ", strip_accents(text.lower())).strip()


# Cách viết tắt hay gặp khi khách nhắn vội (áp lên câu đã chuẩn hóa)
ABBREVIATIONS = {
    "khong": ["k", "ko", "kh", "hok", "hong"],
    "duoc": ["dc", "dk", "duoc"],
    "roi": ["r"],
    "voi": ["vs"],
    "gi": ["j"],
    "nguoi": ["ng"],
    "truoc": ["trc"],
    "duong": ["dg"],
    "gio": ["h"],
    "luon": ["lun"],
    "thoi": ["thui"],
    "qua": ["wa"],
    "em": ["e"],
    "anh": ["a"],
    "nhieu": ["nhiu"],
    "biet": ["bit"],
    "minh": ["mk"],
    "giup": ["giup", "jup"],
}


def _typo(word: str, rng: random.Random) -> str:
    """Một lỗi gõ ngẫu nhiên: mất 1 ký tự, lặp 1 ký tự hoặc đảo 2 ký tự liền nhau."""
    i = rng.randrange(len(word) - 1)
    op = rng.choice(["drop", "dup", "swap"])
    if op == "drop":
        return word[:i] + word[i + 1:]
    if op == "dup":
        return word[:i] + word[i] + word[i:]
    return word[:i] + word[i + 1] + word[i] + word[i + 2:]


def augment(text: str, rng: random.Random, n: int = 2) -> list[str]:
    """Sinh n biến thể "khách nhắn vội" của một câu: viết tắt, gõ sai, bỏ bớt từ đệm."""
    words = normalize(text).split()
    variants = []
    for _ in range(n):
        out = []
        for w in words:
            if w in ABBREVIATIONS and rng.random() < 0.6:
                w = rng.choice(ABBREVIATIONS[w])
            out.append(w)
        long_words = [i for i, w in enumerate(out) if len(w) >= 4]
        if long_words and rng.random() < 0.5:
            i = rng.choice(long_words)
            out[i] = _typo(out[i], rng)
        if len(out) > 4 and rng.random() < 0.3:
            out.pop(rng.randrange(len(out)))
        variants.append(" ".join(out))
    return variants


def group_near_duplicates(texts: list[str], labels: list[str], threshold: float = 0.5) -> list[int]:
    """
    Gán mã nhóm: các câu CÙNG nhãn có độ giống (cosine trên n-gram ký tự) >= threshold vào chung một nhóm.
    Dùng để chia train/test theo nhóm — nếu câu gốc ở train mà bản viết lại của nó ở test thì điểm test cao ảo.
    """
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import cosine_similarity

    vecs = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), preprocessor=normalize).fit_transform(texts)
    sim = cosine_similarity(vecs)
    parent = list(range(len(texts)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(texts)):
        for j in range(i + 1, len(texts)):
            if labels[i] == labels[j] and sim[i, j] >= threshold:
                parent[find(i)] = find(j)
    roots = {}
    return [roots.setdefault(find(i), len(roots)) for i in range(len(texts))]
