"""
Sinh ảnh "giấy tờ / chụp màn hình" cho lớp INVALID (không phải ảnh xe) của mô hình sự cố.

Vì sao (ảnh thật 2026-12-17): khách gửi 1 ảnh xe máy + 1 ảnh BẢNG GIÁ DỊCH VỤ kèm mô tả "hết bình" — mô hình v2 chỉ
chấm ảnh bảng giá là "không phải xe" 60% (dưới ngưỡng 0,7) nên ảnh lọt qua. Lớp INVALID v2 chỉ có ảnh tự nhiên (chó,
mèo, hoa, người, phong cảnh) — chưa từng thấy ảnh chữ / bảng / giao diện app, mà đây lại là kiểu ảnh "nhầm" khách hay
gửi nhất (chụp màn hình, hóa đơn, tin nhắn, giấy tờ).

Không có dataset công khai phù hợp (tiếng Việt, kiểu ảnh điện thoại) ⇒ tự vẽ bằng PIL: bảng giá / thực đơn, hóa đơn,
màn hình chat, trang văn bản, biểu mẫu app, poster. Một phần được "chụp lại" (nghiêng, phối cảnh, nền bàn, bóng tối)
như khách chụp tờ giấy bằng điện thoại. Cố định theo seed để lần nào chạy cũng ra cùng bộ ảnh.

    .venv/Scripts/python.exe scripts/make_synthetic_docs.py --count 400
    → data/raw/synthetic/docs/*.jpg (rồi chạy download_datasets.py --only-build)
"""

import argparse
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ML_DIR = Path(__file__).resolve().parents[1]
OUT_DIR = ML_DIR / "data" / "raw" / "synthetic" / "docs"
FONT_DIR = Path("C:/Windows/Fonts")
FONTS = ["arial.ttf", "arialbd.ttf", "segoeui.ttf", "segoeuib.ttf", "tahoma.ttf", "times.ttf", "timesbd.ttf",
         "calibri.ttf", "calibrib.ttf", "georgia.ttf", "verdana.ttf", "consola.ttf"]

WORDS = ("dịch vụ khách hàng giá vé người lớn trẻ em cắm trại tham quan đặt chỗ thanh toán chuyển khoản tiền mặt "
         "hóa đơn tổng cộng giảm giá khuyến mãi miễn phí liên hệ địa chỉ số điện thoại thời gian mở cửa đóng cửa "
         "chính sách hoàn tiền hủy đơn xác nhận đơn hàng giao hàng sản phẩm số lượng đơn giá thành tiền ghi chú "
         "cảm ơn quý khách hẹn gặp lại tổ chức sự kiện sinh nhật hội nghị nhà hàng cà phê trà sữa bánh mì phở bún "
         "cơm gà lẩu nướng combo gia đình phòng đơn phòng đôi khách sạn homestay tour du lịch học phí lớp học "
         "thông báo lịch họp nhân viên công ty kế hoạch báo cáo tháng quý năm hợp đồng điều khoản chữ ký ngày").split()
TITLES = ["BẢNG GIÁ DỊCH VỤ", "THỰC ĐƠN", "MENU", "HÓA ĐƠN BÁN HÀNG", "PHIẾU THU", "THÔNG BÁO", "LỊCH HỌC",
          "CHƯƠNG TRÌNH KHUYẾN MÃI", "BÁO GIÁ", "HỢP ĐỒNG", "DANH SÁCH", "KẾ HOẠCH TUẦN", "ĐƠN HÀNG #20481"]
NAMES = ["Nông trại Đồng Xanh", "Quán Mộc", "Coffee House 99", "Nhà hàng Biển Xanh", "Tiệm bánh An An", "Shop Minh Thư",
         "Homestay Đồi Thông", "Công ty TNHH Phú Gia", "Trung tâm Anh ngữ Sao Mai", "Spa Ngọc Lan"]
PALETTES = [  # (nền, chữ, màu nhấn)
    ((250, 246, 232), (40, 70, 40), (60, 110, 60)), ((255, 255, 255), (20, 20, 20), (200, 40, 40)),
    ((245, 245, 245), (30, 30, 60), (30, 90, 200)), ((30, 30, 34), (235, 235, 235), (255, 170, 40)),
    ((255, 248, 240), (90, 50, 20), (180, 90, 30)), ((235, 244, 255), (20, 40, 80), (0, 120, 215)),
    ((252, 236, 240), (90, 20, 50), (220, 60, 120)), ((18, 18, 18), (220, 220, 220), (0, 200, 140)),
]


def font(rng: random.Random, size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    names = [f for f in FONTS if ("bd" in f or f.endswith("b.ttf")) == bold] or FONTS
    for name in rng.sample(names, len(names)):
        if (FONT_DIR / name).exists():
            return ImageFont.truetype(str(FONT_DIR / name), size)
    return ImageFont.load_default(size)


def sentence(rng: random.Random, lo: int = 3, hi: int = 9) -> str:
    s = " ".join(rng.choice(WORDS) for _ in range(rng.randint(lo, hi)))
    return s[0].upper() + s[1:]


def price(rng: random.Random) -> str:
    return f"{rng.randint(1, 99) * rng.choice([1000, 5000, 10000]):,}".replace(",", ".") + rng.choice(["đ", " VNĐ", " VND/người", "đ/phần"])


def draw_price_list(rng, d, w, h, fg, accent):
    y = 30
    d.text((w // 2, y), rng.choice(NAMES), font=font(rng, 30), fill=accent, anchor="mt")
    y += 50
    d.text((w // 2, y), rng.choice(TITLES), font=font(rng, rng.randint(34, 48), True), fill=fg, anchor="mt")
    y += 70
    for _ in range(rng.randint(2, 4)):
        d.rectangle((30, y, w - 30, y + 34), fill=accent)
        d.text((44, y + 6), f"{rng.randint(1, 5)}. {sentence(rng, 2, 5).upper()}", font=font(rng, 20, True), fill=(255, 255, 255))
        y += 46
        for _ in range(rng.randint(2, 5)):
            d.text((50, y), sentence(rng, 2, 6), font=font(rng, 19), fill=fg)
            d.text((w - 50, y), price(rng), font=font(rng, 19, True), fill=fg, anchor="ra")
            y += 30
        y += 14
        if y > h - 80:
            break


def draw_receipt(rng, d, w, h, fg, accent):
    f = font(rng, 18)
    y = 30
    d.text((w // 2, y), rng.choice(NAMES).upper(), font=font(rng, 26, True), fill=fg, anchor="mt")
    y += 40
    for _ in range(2):
        d.text((w // 2, y), sentence(rng, 4, 7), font=f, fill=fg, anchor="mt")
        y += 26
    d.text((w // 2, y + 10), rng.choice(["HÓA ĐƠN BÁN HÀNG", "PHIẾU THANH TOÁN", "BILL"]), font=font(rng, 24, True), fill=fg, anchor="mt")
    y += 56
    d.line((30, y, w - 30, y), fill=fg, width=2)
    y += 12
    for _ in range(rng.randint(5, 14)):
        d.text((36, y), sentence(rng, 1, 3), font=f, fill=fg)
        d.text((w * 0.6, y), f"x{rng.randint(1, 4)}", font=f, fill=fg)
        d.text((w - 36, y), price(rng), font=f, fill=fg, anchor="ra")
        y += 28
        if y > h - 120:
            break
    d.line((30, y + 6, w - 30, y + 6), fill=fg, width=2)
    d.text((36, y + 20), "TỔNG CỘNG", font=font(rng, 22, True), fill=fg)
    d.text((w - 36, y + 20), price(rng), font=font(rng, 22, True), fill=accent, anchor="ra")


def draw_chat(rng, d, w, h, fg, accent):
    d.rectangle((0, 0, w, 70), fill=accent)
    d.ellipse((16, 12, 62, 58), fill=(230, 230, 230))
    d.text((76, 22), rng.choice(NAMES), font=font(rng, 24, True), fill=(255, 255, 255))
    y = 90
    f = font(rng, 20)
    while y < h - 110:
        mine = rng.random() < 0.5
        text = sentence(rng, 2, 8)
        tw = min(int(d.textlength(text, font=f)) + 28, int(w * 0.75))
        x0 = w - tw - 16 if mine else 16
        d.rounded_rectangle((x0, y, x0 + tw, y + 44), radius=18, fill=accent if mine else (228, 230, 235))
        d.text((x0 + 14, y + 11), text, font=f, fill=(255, 255, 255) if mine else (20, 20, 20))
        y += 58 + rng.randint(0, 20)
    d.rounded_rectangle((16, h - 70, w - 80, h - 20), radius=24, outline=(180, 180, 180), width=2)
    d.text((36, h - 56), "Nhập tin nhắn...", font=f, fill=(150, 150, 150))
    d.ellipse((w - 66, h - 70, w - 16, h - 20), fill=accent)


def draw_page(rng, d, w, h, fg, accent):
    y = 40
    d.text((50, y), rng.choice(TITLES), font=font(rng, 32, True), fill=fg)
    y += 60
    f = font(rng, rng.randint(17, 22))
    while y < h - 60:
        if rng.random() < 0.15:
            y += 18
            d.text((50, y), sentence(rng, 2, 5).upper(), font=font(rng, 22, True), fill=accent)
            y += 36
            continue
        line = sentence(rng, 6, 12)
        while d.textlength(line, font=f) > w - 100:
            line = line.rsplit(" ", 1)[0]
        d.text((50, y), line, font=f, fill=fg)
        y += int(f.size * 1.5)


def draw_form(rng, d, w, h, fg, accent):
    d.rectangle((0, 0, w, 64), fill=accent)
    d.text((w // 2, 32), rng.choice(["Đăng ký", "Thanh toán", "Thông tin đơn hàng", "Cài đặt", "Hồ sơ"]),
           font=font(rng, 24, True), fill=(255, 255, 255), anchor="mm")
    y = 90
    f = font(rng, 19)
    while y < h - 150:
        d.text((30, y), sentence(rng, 1, 3), font=f, fill=fg)
        d.rounded_rectangle((30, y + 28, w - 30, y + 74), radius=10, outline=(170, 170, 170), width=2)
        d.text((44, y + 40), sentence(rng, 1, 4), font=f, fill=(120, 120, 120))
        y += 100
    d.rounded_rectangle((30, h - 100, w - 30, h - 40), radius=14, fill=accent)
    d.text((w // 2, h - 70), rng.choice(["Xác nhận", "Tiếp tục", "Thanh toán ngay", "Lưu"]),
           font=font(rng, 22, True), fill=(255, 255, 255), anchor="mm")


def draw_poster(rng, d, w, h, fg, accent):
    d.rectangle((0, 0, w, h // 3), fill=accent)
    d.text((w // 2, h // 6), rng.choice(TITLES), font=font(rng, 44, True), fill=(255, 255, 255), anchor="mm")
    y = h // 3 + 40
    for _ in range(rng.randint(3, 6)):
        d.ellipse((40, y + 6, 56, y + 22), fill=accent)
        d.text((70, y), sentence(rng, 3, 7), font=font(rng, 24), fill=fg)
        y += 50
    d.text((w // 2, h - 60), f"Hotline: 09{rng.randint(10000000, 99999999)}", font=font(rng, 26, True), fill=accent, anchor="mm")


LAYOUTS = [draw_price_list, draw_receipt, draw_chat, draw_page, draw_form, draw_poster]


def photographed(rng: random.Random, img: Image.Image) -> Image.Image:
    """Như chụp tờ giấy / màn hình bằng điện thoại: đặt lên nền bàn, nghiêng + phối cảnh nhẹ, tối một góc, hơi mờ."""
    w, h = img.size
    bg_color = rng.choice([(120, 90, 60), (90, 90, 95), (200, 195, 185), (60, 50, 45), (160, 130, 100)])
    canvas = Image.new("RGB", (int(w * 1.3), int(h * 1.3)), bg_color)
    canvas.paste(img.rotate(rng.uniform(-12, 12), expand=True, fillcolor=bg_color), (int(w * 0.12), int(h * 0.1)))
    cw, ch = canvas.size
    j = lambda v: rng.uniform(-v, v)  # noqa: E731
    quad = (j(cw * .06), j(ch * .06), j(cw * .06), ch + j(ch * .06), cw + j(cw * .06), ch + j(ch * .06), cw + j(cw * .06), j(ch * .06))
    canvas = canvas.transform((cw, ch), Image.Transform.QUAD, quad, Image.Resampling.BILINEAR, fillcolor=bg_color)
    shade = Image.linear_gradient("L").resize((cw, ch)).rotate(rng.choice([0, 90, 180, 270]))
    canvas = Image.composite(canvas, Image.new("RGB", (cw, ch), (0, 0, 0)), shade.point(lambda v: 150 + v * 105 // 255))
    return canvas.filter(ImageFilter.GaussianBlur(rng.uniform(0, 1.2)))


def make(rng: random.Random) -> Image.Image:
    w = rng.choice([540, 600, 720])
    h = int(w * rng.choice([1.4, 1.6, 1.78, 2.0]))
    bg, fg, accent = rng.choice(PALETTES)
    img = Image.new("RGB", (w, h), bg)
    rng.choice(LAYOUTS)(rng, ImageDraw.Draw(img), w, h, fg, accent)
    return photographed(rng, img) if rng.random() < 0.45 else img


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--count", type=int, default=400)
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    rng = random.Random(args.seed)
    for i in range(args.count):
        make(rng).save(OUT_DIR / f"doc_{i:04d}.jpg", "JPEG", quality=rng.randint(70, 92))
    print(f"Đã sinh {args.count} ảnh vào {OUT_DIR}")


if __name__ == "__main__":
    main()
