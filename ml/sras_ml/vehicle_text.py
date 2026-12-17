"""
Luật đọc mô tả của khách (không phải mô hình học máy) — bổ sung cho mô hình chữ ở 2 việc mô hình không làm được:

- detect_vehicle(): mô tả nói XE BỊ HỎNG CỦA KHÁCH là ô tô hay xe máy, để backend chặn trường hợp khách chọn ô tô mà
  mô tả "xe máy bị thủng lốp" (giống trường symptomVehicleType của Gemini).
- is_relevant(): câu có nhắc gì tới xe / sự cố không, để nhận ra câu lạc đề ("hôm nay tôi buồn", "alo").

Cả hai chạy trên câu đã normalize() (chữ thường, bỏ dấu) nên bắt được cả kiểu gõ "xe may", "oto".
Nguyên tắc: chỉ kết luận khi chắc chắn — nghi ngờ thì trả NOT_MENTIONED / coi là liên quan, để không chặn nhầm khách.
"""

import re
import unicodedata

from .text import normalize

CAR = "CAR"
MOTORBIKE = "MOTORBIKE"
NOT_MENTIONED = "NOT_MENTIONED"

# Cụm từ chỉ loại xe (đã bỏ dấu). Không dùng hãng làm cả 2 loại (Honda, Yamaha, Suzuki, VinFast), không dùng "xe số"
# (ô tô cũng có "xe số sàn") và "xe côn" (trùng "xe con" = ô tô con).
MOTORBIKE_TERMS = [
    "xe may", "xe tay ga", "tay ga", "tay con", "xe con tay", "mo to", "moto", "xe 2 banh", "xe hai banh",
    "xe ga", "xe may dien", "xe dap dien", "xe dap",
    "wave", "vision", "sh", "sh mode", "exciter", "air blade", "airblade", "lead", "sirius", "winner", "future",
    "dream", "janus", "grande", "vespa", "liberty", "raider", "satria", "jupiter", "nouvo", "vario", "pcx", "nvx",
    "cub", "attila", "evo", "klara", "feliz", "theon", "vento",
    # bộ phận chỉ xe 2 bánh mới có
    "chan chong", "yen xe", "dap can", "nhong xich", "nhong sen dia", "sen dia",
]
CAR_TERMS = [
    "o to", "oto", "xe hoi", "xe 4 banh", "xe bon banh", "ban tai", "xe 4 cho", "xe 5 cho", "xe 7 cho",
    "xe 16 cho", "suv", "sedan", "hatchback",
    "vios", "mazda", "cx 5", "cx5", "crv", "cr v", "innova", "fortuner", "accent", "i10", "ranger", "xpander",
    "camry", "civic", "corolla", "altis", "yaris", "morning", "seltos", "sonet", "carnival", "santa fe", "santafe",
    "tucson", "creta", "everest", "territory", "hilux", "triton", "navara", "bt 50", "d max", "fadil", "lux a",
    "lux sa", "vf3", "vf 3", "vf5", "vf 5", "vf6", "vf 6", "vf7", "vf 7", "vf8", "vf 8", "vf9", "vf 9", "vf e34",
    "e34", "toyota", "hyundai", "ford", "mercedes", "bmw", "lexus", "audi", "porsche", "peugeot",
    "mitsubishi", "nissan", "chevrolet",
    # bộ phận chỉ ô tô mới có
    "vo lang", "capo", "ca po", "lop du phong", "kinh chan gio", "dieu hoa",
]

# Từ đứng ngay trước một loại xe cho biết đó là xe của bên kia ("bị ô tô quẹt", "va chạm với xe máy").
# Không dùng "kia" làm hãng xe: trong câu tiếng Việt "kia" gần như luôn là "bên kia".
_OTHER_PARTY = {"bi", "bj", "boi", "duoc", "dc", "voi", "va", "dam", "tong", "quet", "huc", "dung", "trung",
                "phai", "vao", "tranh", "ne"}
# Từ đệm được bỏ qua khi tìm từ đứng trước ("bị MỘT CHIẾC ô tô quẹt")
_FILLERS = {"mot", "1", "chiec", "cai", "con", "xe", "thang", "ong", "ba"}
# Theo sau loại xe là chủ sở hữu → chắc chắn là xe của khách ("xe máy của tôi")
_OWNER = re.compile(r"^(?:cua )?(?:toi|em|minh|tui|tao|anh|chi|nha)\b")


def _pattern(terms: list[str]) -> re.Pattern:
    alts = sorted({re.escape(t) for t in terms}, key=len, reverse=True)  # cụm dài khớp trước ("xe may dien" > "xe may")
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(alts) + r")(?![a-z0-9])")


_PATTERNS = {MOTORBIKE: _pattern(MOTORBIKE_TERMS), CAR: _pattern(CAR_TERMS)}


def _is_other_party(norm: str, start: int, end: int) -> bool:
    if _OWNER.match(norm[end:].lstrip()):
        return False
    before = norm[:start].split()
    while before and before[-1] in _FILLERS:
        before.pop()
    return bool(before) and before[-1] in _OTHER_PARTY


def _is_diesel_engine(norm: str, m: re.Match) -> bool:
    """ "xe máy dầu" là ô tô chạy động cơ dầu (diesel), không phải xe máy."""
    return m.group() == "xe may" and norm[m.end():].startswith(" dau")


def detect_vehicle(text: str | None) -> str:
    """Loại xe bị hỏng của khách theo mô tả: CAR | MOTORBIKE | NOT_MENTIONED (không nói / nói cả hai / không chắc)."""
    norm = normalize(text or "")
    if not norm:
        return NOT_MENTIONED
    own = {kind for kind, pattern in _PATTERNS.items()
           for m in pattern.finditer(norm)
           if not _is_other_party(norm, m.start(), m.end()) and not _is_diesel_engine(norm, m)}
    return own.pop() if len(own) == 1 else NOT_MENTIONED


# Từ cho thấy câu nói về xe / sự cố. Để rộng tay: nhận nhầm câu lạc đề là "liên quan" chỉ làm hệ thống hỏi thêm
# Gemini, còn nhận nhầm câu thật là "lạc đề" thì khách bị từ chối — tệ hơn nhiều.
RELEVANT_TERMS = [
    "xe", "lop", "sam", "xam", "vo", "banh", "vanh", "mam", "dinh", "xit", "xep", "thung", "non hoi", "hoi",
    "de", "no may", "khoi dong", "may", "dong co", "chet", "tat", "giat", "khung", "hut ga", "ga", "bo may",
    "xang", "xag", "dau", "nhot", "nhien lieu", "pin", "sac", "binh", "ac quy", "acquy", "dien", "coi", "den",
    "phanh", "thang", "con", "curoa", "xich", "sen", "bugi", "khoi", "keu", "rung", "nong", "nuoc", "ket nuoc",
    "tai nan", "va cham", "dam", "tong", "quet", "nga", "do", "lat", "mop", "vo kinh", "gay", "chay", "ket",
    "hong", "sua", "gara", "garage", "tho", "cuu ho", "keo", "chia khoa", "khoa", "smartkey", "remote",
    "check engine", "dong ho", "taplo", "canh bao", "loi", "gat mua", "kinh", "guong", "cua xe", "hoat dong",
    # bổ sung 2026-12-17 cho is_specific() (câu thật trong datasets/text bị coi là mơ hồ)
    "thuy kich", "ngap", "lao xuong", "muong", "doi dau", "nat", "noc xe", "te", "be", "dan ao", "dung", "cong",
    "tay lai", "ro", "lac lu", "ly hop", "truot", "hop so", "so san", "khong di duoc", "ko di duoc", "k di duoc",
    "start", "tach", "no bup", "bup", "lang", "tui khi", "sa lay", "lung", "man hinh",
] + MOTORBIKE_TERMS + CAR_TERMS
_RELEVANT = _pattern(RELEVANT_TERMS)

# Từ khóa 1 âm tiết khi bỏ dấu trùng với từ thường: "hỏi" → "hoi" (hơi), "lớp" → "lop" (lốp), "đâu" → "dau" (dầu),
# "đến" → "den" (đèn), "tất" → "tat" (tắt), "dễ" → "de" (đề), "mấy" → "may" (máy)... Khách CÓ gõ dấu thì chỉ tính
# đúng các cách viết dưới đây; gõ không dấu ("lop xep") vẫn khớp như cũ vì không phân biệt được.
_ACCENTED_FORMS = {
    "xe": set(), "pin": set(), "ga": set(), "rung": set(), "phanh": set(),
    "lop": {"lốp"}, "sam": {"săm"}, "xam": {"xăm"}, "vo": {"vỏ", "vỡ"}, "banh": {"bánh"}, "vanh": {"vành"},
    "mam": {"mâm"}, "dinh": {"đinh", "dính"}, "xit": {"xịt"}, "xep": {"xẹp"}, "thung": {"thủng", "thùng"},
    "hoi": {"hơi"}, "de": {"đề"}, "may": {"máy"}, "chet": {"chết"}, "tat": {"tắt"}, "giat": {"giật"},
    "khung": {"khựng"}, "xang": {"xăng"}, "xag": {"xăg"}, "dau": {"dầu"}, "nhot": {"nhớt"}, "sac": {"sạc"}, "binh": {"bình"},
    "dien": {"điện"}, "coi": {"còi"}, "den": {"đèn"}, "thang": {"thắng"}, "con": {"côn"}, "xich": {"xích"},
    "sen": {"sên"}, "khoi": {"khói", "khởi"}, "keu": {"kêu"}, "nong": {"nóng"}, "nuoc": {"nước"}, "dam": {"đâm"},
    "tong": {"tông"}, "quet": {"quẹt"}, "nga": {"ngã"}, "do": {"đổ"}, "lat": {"lật"}, "mop": {"móp"},
    "gay": {"gãy"}, "chay": {"cháy"}, "ket": {"kẹt", "két"}, "hong": {"hỏng"}, "sua": {"sửa"}, "tho": {"thợ"},
    "keo": {"kéo"}, "khoa": {"khóa", "khoá"}, "loi": {"lỗi"}, "kinh": {"kính"}, "guong": {"gương"},
    "ngap": {"ngập"}, "muong": {"mương"}, "nat": {"nát"}, "te": {"té"}, "be": {"bể"}, "dung": {"đụng"},
    "cong": set(), "ro": {"rơ"}, "truot": {"trượt"}, "tach": {"tạch"}, "bup": {"bụp"}, "lang": {"lạng"},
    "lung": {"lủng"}, "hu": {"hư"}, "cuu": {"cứu"}, "giup": {"giúp"},
}
_WORD = re.compile(r"\w+")


def _matched_terms(text: str | None, pattern: re.Pattern) -> list[str] | None:
    """Các cụm từ khóa có trong câu (bỏ cụm có dấu nhưng là từ khác). None = câu rỗng."""
    words = _WORD.findall(unicodedata.normalize("NFC", (text or "").lower()))
    plain = [normalize(w) for w in words]
    norm = " ".join(plain)
    if not norm:
        return None
    starts, pos = [], 0
    for p in plain:
        starts.append(pos)
        pos += len(p) + 1
    found = []
    for m in pattern.finditer(norm):
        forms = _ACCENTED_FORMS.get(m.group())
        if forms is not None and m.start() in starts:
            word = words[starts.index(m.start())]
            if word != m.group() and word not in forms:
                continue  # có dấu nhưng là từ khác ("hỏi", "lớp", "đâu"...)
        found.append(m.group())
    return found


def is_relevant(text: str | None) -> bool:
    """Câu có nhắc tới xe / sự cố không. Câu rỗng coi như liên quan (không có gì để kết luận là lạc đề)."""
    found = _matched_terms(text, _RELEVANT)
    return found is None or bool(found)


# Từ chỉ nói "xe có chuyện" mà không cho biết chuyện gì: "xe bị hư", "xe hỏng rồi", "xe tôi bị lỗi", "xe có vấn đề".
# Tên loại xe / hãng / dòng xe cũng không phải triệu chứng ("xe Wave bị hư"). "vấn đề", "đề nghị" chặn "đề" (bấm đề).
_GENERIC_TERMS = {"xe", "hong", "hu", "sua", "gara", "garage", "tho", "cuu ho", "loi", "van de", "de nghi", "chu de",
                  "giup", "cuu"}
# Bộ phận nằm trong danh sách loại xe nhưng là triệu chứng cụ thể ("vặn tay ga không chạy", "gãy chân chống")
_PART_TERMS = {"tay ga", "chan chong", "yen xe", "dap can", "nhong xich", "nhong sen dia", "sen dia", "vo lang",
               "capo", "ca po", "lop du phong", "kinh chan gio", "dieu hoa"}
_NOT_SYMPTOM = (_GENERIC_TERMS | set(MOTORBIKE_TERMS) | set(CAR_TERMS)) - _PART_TERMS
_SPECIFIC = _pattern(RELEVANT_TERMS + sorted(_GENERIC_TERMS))


def is_specific(text: str | None) -> bool:
    """
    Câu có nêu ít nhất một triệu chứng / bộ phận cụ thể không ("xe bị hư", "xe đẹp" → False). Mô hình chữ chỉ có 6
    nhãn nên câu mơ hồ vẫn bị ép vào một nhãn với độ tự tin cao (đo 2026-12-17: "xe bị hư" → va chạm 62%,
    "xe có vấn đề" → hỏng động cơ 57%). Câu rỗng coi như cụ thể (không có gì để kết luận).
    """
    found = _matched_terms(text, _SPECIFIC)
    return found is None or any(t not in _NOT_SYMPTOM for t in found)
