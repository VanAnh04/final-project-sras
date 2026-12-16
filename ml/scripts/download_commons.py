"""
Tải ảnh có giấy phép tự do từ Wikimedia Commons theo chuyên mục — bổ sung các góc chụp mà dataset Kaggle thiếu:
ảnh CẬN bộ phận xe máy (đồng hồ / taplo, khối máy, bánh xe) và ô tô (taplo, bánh xe, lốp).

Vì sao cần (lỗi gặp khi chạy thật 2026-12-16): lớp MOTORBIKE của vehicle_v1 chỉ có ảnh nguyên chiếc chụp ngang, còn
lớp CAR có nhiều ảnh cận (vết móp, đèn vỡ) ⇒ mô hình học tắt "ảnh cận một bộ phận máy móc = ô tô": ảnh taplo xe máy
bị đoán là ô tô; ảnh cận khối máy xe máy bị mô hình sự cố đoán là va chạm.

Chạy từ thư mục ml/:
    .venv\\Scripts\\python.exe scripts\\download_commons.py --dry-run   # chỉ đếm số ảnh mỗi nhóm
    .venv\\Scripts\\python.exe scripts\\download_commons.py             # tải (bỏ qua ảnh đã có)

Kết quả: data/raw/commons/<nhóm>/<pageid>.jpg + data/raw/commons/<nhóm>/_meta.csv (tên file gốc, tác giả,
giấy phép, đường dẫn) — download_datasets.py đọc _meta.csv để ghi nguồn từng ảnh.

Lịch sự với máy chủ Wikimedia: User-Agent riêng, tải bản thu nhỏ cỡ chuẩn (500px), nghỉ giữa các lần gọi, lùi lại khi bị 429.
Nhãn theo chuyên mục KHÔNG tuyệt đối đúng (chuyên mục "bánh xe máy" có thể lẫn ảnh cả chiếc) — xem contact sheet
trong notebook trước khi tin.
"""

import argparse
import csv
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

ML_DIR = Path(__file__).resolve().parent.parent
OUT = ML_DIR / "data" / "raw" / "commons"
API = "https://commons.wikimedia.org/w/api.php"
UA = "SRAS-student-project/1.0 (educational dataset builder; contact via repo)"
THUMB_WIDTH = 500  # phải là cỡ thu nhỏ CHUẨN của Wikimedia (https://w.wiki/GHai) — cỡ lạ bị chặn 429
PAUSE = 1.0  # giây nghỉ giữa 2 lần gọi (nhanh hơn thì bị 429, lùi lại còn chậm hơn)

# Chuyên mục con chứa các từ này thường không phải ảnh chụp xe thật ngoài đời
SKIP_SUBCAT = re.compile(r"cutaway|toy|model|drawing|diagram|logo|advert|poster|stamp|lego|patent|video|game|"
                         r"rail|train|aircraft|tractor|bus |buses|truck|bicycle|ship|submarine|boat|tank",
                         re.IGNORECASE)


@dataclass
class Group:
    name: str
    categories: list[str]
    depth: int   # số tầng chuyên mục con được duyệt
    limit: int   # lấy tối đa bao nhiêu ảnh


# Xếp theo mức ưu tiên (API Commons giới hạn chặt với máy khách ẩn danh — tải chậm, nhóm quan trọng tải trước).
GROUPS = [
    # --- Cận bộ phận: xe máy (đồng hồ, máy, bánh) và ô tô (bánh, taplo, khoang máy) ---
    Group("moto_dash", ["Motorcycle_dashboards", "Motorcycle_speedometers"], 3, 400),
    Group("car_wheel", ["Automobile_wheels_with_tires", "Alloy_wheels_with_tires"], 2, 250),
    Group("moto_engine", ["Motorcycle_engines", "Motor_scooter_engines"], 2, 250),
    Group("car_dash", ["Automobile_dashboards", "Dashboards_by_night"], 1, 250),
    Group("moto_wheel", ["Motorcycle_wheels", "Motorcycle_hubs", "Motorcycle_tires"], 2, 200),
    Group("car_engine", ["Automobile_engine_compartments", "Engine_bays"], 2, 200),
    # --- Cận gai lốp (không nhìn ra xe nào) → lớp UNCLEAR ---
    Group("tire_tread", ["Automobile_tire_treads", "Tire_treads", "Tire_tracks"], 1, 250),
    # --- Xe máy kiểu phổ biến ở Việt Nam (xe số, xe tay ga) ---
    Group("moto_underbone", ["Underbones", "Honda_Wave", "Honda_Dream_(underbone)", "Honda_Super_Cub"], 2, 250),
    Group("moto_scooter", ["Honda_Vision", "Honda_Lead", "Honda_Air_Blade", "Honda_SH", "Yamaha_Nouvo",
                           "Honda_Vario", "Honda_Beat", "Yamaha_Mio", "Honda_PCX"], 1, 200),
    Group("car_tire", ["Automobile_tires", "Automobile_spare_wheels"], 0, 150),
    # --- Lốp xẹp ngoài đời (lẫn ô tô / xe máy) — chỉ dùng làm tập kiểm tra, KHÔNG train ---
    Group("flat_tire", ["Flat_tires"], 0, 120),
]


def call(**params) -> dict:
    params["format"] = "json"
    url = API + "?" + urllib.parse.urlencode(params)
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                time.sleep(PAUSE)
                return json.load(r)
        except Exception as e:  # noqa: BLE001 — mạng chập chờn / 429: lùi lại rồi thử tiếp
            wait = 5 * (attempt + 1)
            print(f"   [thử lại sau {wait}s] {e}")
            time.sleep(wait)
    raise RuntimeError(f"Không gọi được API: {url}")


def members(category: str) -> tuple[list[str], list[str]]:
    """(tên file ảnh, tên chuyên mục con) của 1 chuyên mục, đi hết các trang."""
    files, subs, cont = [], [], {}
    while True:
        d = call(action="query", list="categorymembers", cmtitle=f"Category:{category}",
                 cmtype="file|subcat", cmlimit=500, **cont)
        for m in d.get("query", {}).get("categorymembers", []):
            (files if m["ns"] == 6 else subs).append(m["title"])
        if "continue" not in d:
            return files, subs
        cont = {"cmcontinue": d["continue"]["cmcontinue"]}


def crawl(group: Group) -> list[str]:
    seen_cats, titles = set(), []
    frontier = [(c, 0) for c in group.categories]
    while frontier and len(titles) < group.limit * 1.5:  # đủ ứng viên (gấp rưỡi số cần lấy) thì dừng duyệt
        cat, depth = frontier.pop(0)
        if cat in seen_cats:
            continue
        seen_cats.add(cat)
        files, subs = members(cat)
        titles += [t for t in files if t.lower().endswith((".jpg", ".jpeg"))]
        print(f"   {cat} (tầng {depth}): +{len(files)} file, {len(subs)} con — tổng {len(titles)}", flush=True)
        if depth < group.depth:
            frontier += [(s[len("Category:"):], depth + 1) for s in subs if not SKIP_SUBCAT.search(s)]
    return list(dict.fromkeys(titles))  # bỏ trùng, giữ thứ tự


def strip_tags(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def image_infos(titles: list[str]) -> list[dict]:
    out = []
    for i in range(0, len(titles), 50):
        d = call(action="query", titles="|".join(titles[i:i + 50]), prop="imageinfo",
                 iiprop="url|mime|extmetadata", iiurlwidth=THUMB_WIDTH)
        for page in d.get("query", {}).get("pages", {}).values():
            info = (page.get("imageinfo") or [{}])[0]
            meta = info.get("extmetadata", {})
            if info.get("mime") != "image/jpeg" or "thumburl" not in info:
                continue
            out.append({
                "pageid": page["pageid"],
                "title": page["title"],
                "thumb": info["thumburl"],
                "page_url": info.get("descriptionurl", ""),
                "license": strip_tags(meta.get("LicenseShortName", {}).get("value", "")),
                "artist": strip_tags(meta.get("Artist", {}).get("value", ""))[:120],
            })
    return out


def download(url: str, dest: Path) -> bool:
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                dest.write_bytes(r.read())
            time.sleep(PAUSE)
            return True
        except Exception as e:  # noqa: BLE001
            wait = 5 * (attempt + 1)
            print(f"   [thử lại sau {wait}s] {dest.name}: {e}")
            time.sleep(wait)
    return False


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Tải ảnh cận bộ phận xe từ Wikimedia Commons")
    parser.add_argument("--dry-run", action="store_true", help="chỉ đếm số ảnh mỗi nhóm, không tải")
    parser.add_argument("--only", nargs="*", help="chỉ chạy các nhóm này")
    args = parser.parse_args()

    for g in GROUPS:
        if args.only and g.name not in args.only:
            continue
        titles = crawl(g)
        print(f"[{g.name}] {len(titles)} ảnh jpg trong chuyên mục (lấy tối đa {g.limit})")
        if args.dry_run:
            continue
        dest = OUT / g.name
        dest.mkdir(parents=True, exist_ok=True)
        infos = image_infos(titles[: g.limit])
        ok = 0
        for info in infos:
            f = dest / f"{info['pageid']}.jpg"
            if f.exists() or download(info["thumb"], f):
                ok += 1
        with (dest / "_meta.csv").open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=["pageid", "title", "thumb", "page_url", "license", "artist"])
            w.writeheader()
            w.writerows(infos)
        print(f"   đã có {ok}/{len(infos)} ảnh trong {dest}")


if __name__ == "__main__":
    main()
