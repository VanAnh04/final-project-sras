# AI tự train — chẩn đoán sự cố từ chữ + ảnh

Mô hình tự train để đoán loại sự cố từ **mô tả của khách** và **ảnh khách gửi** — nguồn chẩn đoán chính của
`/api/ai/diagnose`. Gemini chỉ làm **trọng tài** khi mô hình không chắc / chữ và ảnh mâu thuẫn và **dự phòng** khi
ml-service sập (luật đầy đủ: [docs/business-rules.md §12](../docs/business-rules.md)). Chạy offline trên CPU.

**Phạm vi: ô tô và xe máy chạy xăng / dầu.** Xe điện (VinFast VF/Klara/Evo, Yadea, Tesla…) **chưa hỗ trợ — phát
triển sau**: backend không gửi đơn xe điện sang ml-service mà dùng Gemini → bộ dò từ khóa. Dữ liệu, notebook và luật
trong `ml/` không cần thêm gì cho xe điện ở giai đoạn này.

| Mô hình | Kỹ thuật | Nhãn |
|---|---|---|
| Chữ | TF-IDF + Logistic Regression | `DEAD_BATTERY` · `FLAT_TIRE` · `ENGINE_FAILURE` · `OUT_OF_FUEL` · `ACCIDENT` · `OTHER` |
| Ảnh sự cố | Học chuyển giao MobileNetV3 → ONNX | `FLAT_TIRE` · `ACCIDENT` · `NO_VISIBLE_DAMAGE` · `INVALID` |
| Ảnh loại xe | Học chuyển giao MobileNetV3 → ONNX | `CAR` · `MOTORBIKE` · `NOT_VEHICLE` · `UNCLEAR` |
| Luật đọc mô tả | `sras_ml/vehicle_text.py` (không học máy) | loại xe mô tả nhắc tới · câu lạc đề |

Ảnh chỉ nhận ra sự cố **nhìn thấy được**; xe nhìn bình thường (`NO_VISIBLE_DAMAGE`) thì tin vào mô tả chữ,
ảnh không phải xe (`INVALID`) thì cảnh báo admin.

## Cài đặt (Windows, Python 3.14)

```powershell
cd ml
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Gọi thẳng `.venv\Scripts\python.exe` thì không cần "activate" (PowerShell hay chặn `Activate.ps1`).

## Token Kaggle

1. kaggle.com → **Settings → API → Create New Token**.
2. Lưu token vào file người dùng (ngoài repo, **không** dán vào chat / `.env` / code):

   ```powershell
   New-Item -ItemType Directory -Force "$env:USERPROFILE\.kaggle" | Out-Null
   Set-Content -NoNewline "$env:USERPROFILE\.kaggle\access_token" "KGAT_..."
   ```

3. Kiểm tra: `.venv\Scripts\kaggle.exe datasets list --mine` → ra "No datasets found" là đăng nhập được.

## ml-service (`service/`) — API cho backend gọi

FastAPI nạp 2 mô hình một lần khi khởi động; chạy chỉ cần onnxruntime + scikit-learn (không cần PyTorch).

```powershell
copy .env.example .env                                                  # đặt ML_API_KEY
.venv\Scripts\uvicorn.exe service.app:app --port 8000 --env-file .env  # http://localhost:8000/docs để thử
.venv\Scripts\python.exe -m pytest                                     # 90 test (luật gộp, luật chữ, API thật)
```

API (chi tiết: [docs/api.md](../docs/api.md) mục ml-service): `GET /health`, `GET /model-info`,
`POST /predict/text`, `POST /predict/image`, `POST /predict/vehicle`, `POST /predict/diagnosis` (chữ + ảnh → kết
luận cuối + `imageVehicleType` + `symptomVehicleType`).

**Luật gộp chữ + ảnh** (`service/predictor.py`, ngưỡng tự tin: chữ 0,4 · ảnh 0,7 lấy từ 2 notebook):

| Tình huống | Kết luận | `decidedBy` | Cờ |
|---|---|---|---|
| Chỉ có chữ | theo chữ | `TEXT` | `LOW_CONFIDENCE` nếu dưới ngưỡng |
| Ảnh thấy rõ lốp xẹp / va chạm, trùng chữ | theo chữ, tự tin = 1 − (1 − p_chữ)(1 − p_ảnh) | `TEXT+IMAGE` | — |
| Ảnh chỉ "nghiêng về" lốp xẹp / va chạm (0,5–0,7), trùng chữ | theo chữ, cộng độ tự tin như trên | `TEXT+IMAGE` | — |
| Ảnh thấy rõ, chữ không chắc | theo ảnh; nhãn chữ (≠ `OTHER`) giữ làm sự cố phụ `source=TEXT, uncertain` | `TEXT+IMAGE` | `MULTIPLE_ISSUES` |
| Ảnh thấy rõ / nghiêng về, chữ chắc nhưng khác (xe gặp cả hai sự cố) | theo chữ, sự cố ảnh vào `secondaryLabels` | `TEXT+IMAGE` | `MULTIPLE_ISSUES` |
| Nhiều ảnh thấy các sự cố khác nhau (lốp xẹp + va chạm) | sự cố mạnh nhất, các sự cố còn lại vào `secondaryLabels` | `IMAGE` | `MULTIPLE_ISSUES` |
| Ảnh "xe bình thường" / ảnh không chắc (< 0,5) | theo chữ | `TEXT` | — |
| Có ảnh "không phải xe" (không dùng làm bằng chứng) | theo chữ, số thứ tự ảnh vào `invalidImages` | `TEXT` | `INVALID_IMAGE` |
| Chỉ có ảnh, ảnh chỉ nghiêng về một sự cố | theo ảnh, `uncertain` | `IMAGE` | `LOW_CONFIDENCE` |
| Chỉ có ảnh, không thấy sự cố | `OTHER`, `uncertain` | `NONE` | `LOW_CONFIDENCE` |
| Câu không nhắc gì tới xe / sự cố, ảnh không có bằng chứng (kể cả khi chữ tự tin) | theo chữ | `TEXT` | `IRRELEVANT_TEXT` |
| Câu nói về xe nhưng không nêu triệu chứng ("xe bị hư"), ảnh không có bằng chứng | theo chữ, `uncertain` | `TEXT` | `VAGUE_TEXT` |
| Câu lạc đề / mơ hồ + ảnh thấy rõ sự cố | theo ảnh | `IMAGE` | — |

Ảnh "không phải xe" (`invalid_images`, 2026-12-18): mô hình sự cố chắc `INVALID`, **hoặc** mô hình sự cố nghiêng
về `INVALID` và mô hình loại xe nghiêng về `NOT_VEHICLE` (2 mô hình độc lập cùng một hướng — ảnh bảng giá thật chỉ được
chấm 0,60 / 0,66, từng lọt qua), hoặc mô hình loại xe chắc `NOT_VEHICLE` mà mô hình sự cố không phản bác. Backend
báo "Ảnh N không phải ảnh xe… không khớp với mô tả" khi gửi lẫn ảnh linh tinh với ảnh xe.

Nhận câu lạc đề (`is_relevant`): câu phải chứa từ về xe / sự cố. Từ khóa 1 âm tiết so **theo dấu** khi khách có
gõ dấu ("lốp" tính, "lớp" không; "hơi" tính, "hỏi" không) — bỏ dấu thì "hỏi quán phở", "bài tập lớp 10" trùng từ
khóa. Gõ không dấu vẫn so như cũ. Đo 2026-12-15: 0/780 câu thật bị coi là lạc đề; bắt 20/24 câu lạc đề mới (4 câu
lọt có từ "máy bay", "điện thoại", "con" và đều dưới ngưỡng tự tin ⇒ vẫn hỏi Gemini).

Nhận câu mơ hồ (`is_specific`, 2026-12-17): câu phải có ít nhất một từ triệu chứng / bộ phận; "xe", "hư", "hỏng",
"lỗi", "vấn đề", tên loại xe / hãng / dòng xe không tính. Lý do: mô hình chữ chỉ có 6 nhãn nên "xe bị hư" → va chạm
62%, "xe đẹp" → 63%, "xe có vấn đề" → hỏng động cơ 57%. Đo trên 882 câu đã gán nhãn (train + holdout + stress dev +
stress blind): 0 câu bị coi là mơ hồ. Lưu ý: 2 từ "sa lầy", "hộp số" được thêm sau khi thấy câu trong bộ blind bị
chặn — đây là luật, không phải mô hình, nhưng con số trên bộ blind cho luật này không còn "mù".

**Ảnh lốp xe máy xẹp — chưa có dữ liệu train** (2026-12-17): lớp `FLAT_TIRE` 749 ảnh toàn lốp ô tô (CarDD +
rhammell); Kaggle không có bộ ảnh lốp xe máy xẹp, Commons "Flat tires" 0/120 ảnh xe máy. Vì vậy ảnh lốp xe máy lủng
thường không được nhận là lốp xẹp (kết luận chỉ theo chữ). Cách vá: chụp ảnh vào `data/raw/self/moto_flat_tire/`
(lốp xe máy xẹp / thủng / non hơi / dính đinh) **và** `data/raw/self/moto_full_tire/` (lốp xe máy đủ hơi, cùng kiểu
góc — để mô hình không học tắt "bánh xe máy = lốp xẹp"), mỗi thư mục ≥ 100 ảnh, nhiều xe / góc / ánh sáng; rồi chạy
`scripts/download_datasets.py --only-build` và train lại notebook 02 (v3). Giữ riêng 20–30 ảnh mỗi loại trong
`data/real_test/` để chấm, không đưa vào train.

Kèm theo kết luận: `imageVehicleType` — gộp loại xe các ảnh mô hình loại xe chắc chắn (≥ ngưỡng trong
`vehicle_v2.json`; lẫn ô tô và xe máy ⇒ `UNCLEAR`; có cả ảnh xe lẫn ảnh không phải xe ⇒ lấy loại xe; chưa có mô hình
⇒ `UNCLEAR`; "không phải ảnh xe" cần mô hình sự cố không phản bác: nghiêng về `INVALID`, hoặc mô hình loại xe chắc
≥ 0,7 và mô hình sự cố không thấy va chạm / lốp xẹp — ảnh cận vết xước ô tô không bị chặn; đo 2026-12-15 trên 250
ảnh/lớp: chặn nhầm ảnh xe 0/1.500, ảnh máy tính / màn hình thật 5/6, luật cũ "cả 2 cùng chắc" chỉ 1/6) và `symptomVehicleType` — luật `detect_vehicle()` (bỏ qua xe của bên kia: "bị ô tô quẹt", "tránh xe máy";
"xe máy dầu" là ô tô diesel). Backend dùng 2 trường này để báo ảnh / mô tả không hợp lệ giống Gemini.

Bảo mật: chỉ chạy nội bộ (không mở cổng ra Internet), khóa `X-ML-Key` so bằng `hmac.compare_digest`, giới hạn
dung lượng / số ảnh. Đổi phiên bản mô hình bằng `ML_TEXT_MODEL` / `ML_IMAGE_MODEL` / `ML_VEHICLE_MODEL` (mặc định
`text_v2` / `image_v3` / `vehicle_v2`, `image_v3` từ 2026-12-18; các file `*_v1` vẫn giữ để quay lại nếu bản mới kém).

**Thử nhanh ảnh thật** (không cần app / backend) — chạy đúng chuỗi ml-service + luật chặn ảnh của backend:

```powershell
.venv\Scripts\python.exe scripts\check_images.py data\real_test_vehicle --vehicle MOTORBIKE --compare v1
.venv\Scripts\python.exe scripts\check_images.py anh.jpg --vehicle CAR --text "bánh xe bị xẹp"
```

## Mô hình chữ (`notebooks/01_text_model.ipynb`)

Mở notebook trong VS Code (chọn kernel `.venv`) để đọc từng bước, hoặc chạy lại toàn bộ (~1 phút):

```powershell
.venv\Scripts\jupyter.exe nbconvert --to notebook --execute --inplace notebooks\01_text_model.ipynb
```

Dữ liệu: [datasets/text/](datasets/text/README.md) (kèm hướng dẫn gán nhãn). Kết quả lưu ở `models/text_v2.joblib`
(~430 KB) + `models/text_v2.json` (thông số, điểm số). `sras_ml/text.py` chứa hàm `normalize()` nằm trong mô hình
đã lưu — ml-service phải import được module này.

Kết quả lần train 2026-11-28 (so với bộ dò từ khóa hiện tại = bản Python chép nguyên logic Java, `sras_ml/baseline.py`):

| Dữ liệu | Bộ dò hiện tại | Mô hình tự train |
|---|---|---|
| Test 116 câu (chia theo nhóm, chưa thấy khi train) | 42,2% | **88,8%** |
| Test làm nhiễu (viết tắt, gõ sai, bỏ dấu) | 19,8% | **87,1%** |
| Tập độc lập 60 câu tin nhắn dài | 36,7% | **93,3%** |

Ngưỡng tự tin gợi ý cho ml-service: **0,4** — trên tập test bao phủ 83% câu với độ chính xác 95,8%; dưới ngưỡng
thì coi là "chưa chắc" (backend ghi "Chưa chắc chắn — có thể: …", app nhắc khách mô tả rõ hơn / tự chọn sự cố).

Điểm yếu đã biết (cần thêm dữ liệu): "nổ bụp, lạng tay lái" (không có chữ *lốp*) bị nghiêng về động cơ;
"quên tắt đèn → không khởi động được" hay bị đoán là động cơ; nhóm `OTHER` thiếu đa dạng (gạt mưa, đèn...).
Toàn bộ câu do AI hỗ trợ soạn — cần kiểm thêm bằng câu của người thật.

**v2 (2026-12-16):** soạn thêm 2 bộ câu ngắn kiểu khách nhắn — `stress_dev` (90 câu, để tìm điểm yếu) và
`stress_blind` (72 câu, **không bao giờ dùng để chỉnh** — chỉ chấm điểm cuối). v1 sai ở dev các kiểu: có chữ
"xăng" nhưng là phủ định ("còn nửa bình", "mới đổ đầy") bị đoán hết xăng; "bể bánh"; "low fuel"; "té xe xong
không nổ máy"; "kính nứt do đá văng", "vô lăng rung" (`OTHER`). Thêm 60 câu train (10/nhãn) viết **khác cách
diễn đạt** bộ dev để vá. So trên dữ liệu cả 2 bản đều chưa thấy:

| Dữ liệu | v1 | v2 |
|---|---|---|
| Tập độc lập 60 câu tin nhắn dài | 93,3% | **96,7%** |
| Bộ blind 72 câu ngắn mới | 93,1% | **94,4%** |

Bộ blind: tự tin ≥ 0,4 bao phủ 97% câu, đúng 97,1%. 4 câu còn sai ("vỏ xe bị cắt rách", "nổ vỏ" → va chạm;
"xăng đầy bình" mà tắt máy → hết xăng; "đèn xe hỏng" → hết bình) — 2 câu dưới ngưỡng nên vẫn hỏi Gemini.
Điểm "test" trong `text_v2.json` (86,4%) không so được với v1 vì thêm câu làm thay đổi cách chia nhóm train/test.

## Mô hình ảnh (`notebooks/02_image_model.ipynb`)

Học chuyển giao **MobileNetV3-Large** (trọng số ImageNet `IMAGENET1K_V2`, 5,5 triệu tham số), thay đầu ra
1.000 lớp bằng 4 lớp. Train 2 giai đoạn trên CPU: 3 vòng chỉ dạy đầu ra → 7 vòng mở khóa 4 khối cuối (tốc độ học
nhỏ, giảm dần), giữ vòng có F1 tốt nhất trên val. Tăng cường ảnh có chủ đích: chuyển xám + thêm nhiễu (chặn 2 bẫy
học tắt). Chạy lại ~25–35 phút:

```powershell
.venv\Scripts\jupyter.exe nbconvert --to notebook --execute --inplace notebooks\02_image_model.ipynb --ExecutePreprocessor.timeout=7200
```

Kết quả lưu ở `models/image_v2.onnx` (17 MB, chạy bằng onnxruntime — không cần PyTorch) + `models/image_v2.json`.
`sras_ml/image.py` chứa `preprocess()` dùng chung cho đánh giá và ml-service (đã kiểm khớp torchvision tuyệt đối).
Bản PyTorch `data/image_v2_best.pt` không đưa lên git.

**v3 (2026-12-18, mặc định):** ảnh thật khách test — ảnh **bảng giá dịch vụ** chỉ được v2 chấm "không phải xe" 60%
(lớp `INVALID` chưa có ảnh chữ / giao diện app nào) và v2 chỉ chắc chắn (≥ 0,7) ở 78% ảnh va chạm anujms chưa dùng.
v3: `ACCIDENT` lấy hết 1.133 ảnh anujms (v2: 500) + ripik 500; `INVALID` thêm 350 ảnh giấy tờ / bảng giá / màn hình
chat tự vẽ (`scripts/make_synthetic_docs.py --count 400` → `data/raw/synthetic/docs/`, nguồn `synthetic_docs`); tăng
cường `RandomAppOverlay` (nút tròn, watermark, thanh trạng thái như ảnh lưu từ Facebook / Zalo) cho mọi lớp.

| Đo | v2 | v3 |
|---|---|---|
| Cùng tập test v3 (808 ảnh; v2 có thể đã thấy một phần khi train) | 94,3% | **96,5%** |
| Ảnh giấy tờ tự sinh (test) | 64% | **100%** |
| 300 ảnh ô tô lành chưa dùng train — báo sự cố ≥ 0,5 / ≥ 0,7 | 28 / 4 | **6 / 0** |
| 300 ảnh xe máy lành chưa dùng train — báo sự cố / coi là không phải xe | 0 / 0 | 0 / 0 |
| Ảnh bảng giá thật — "không phải xe" | 0,60 | **0,90** |

Chưa giải được: ảnh xe **đang sửa dở** (VF5 tháo cản, gò hông) v3 chấm "xe lành" 0,52 (v2: va chạm 0,53) — nhìn tổng
thể xe gần như nguyên. Không chỉnh mô hình theo riêng ảnh này (là ảnh test); luật gộp gắn cờ `UNCLEAR_IMAGE` để
backend hỏi Gemini xem ảnh. Ảnh thật khách gửi nằm ở `data/real_test/` (không dùng train).

**v2 (2026-12-16)** — lỗi gặp khi chạy thật: ảnh cận **khối máy xe máy** (cũ, bám bẩn) bị v1 đoán *va chạm* 80%.
Lớp `NO_VISIBLE_DAMAGE` của v1 chưa có ảnh cận bộ phận nào không hư hỏng. v2 thêm 664 ảnh: cắt vùng máy từ ảnh xe
máy VN, đồng hồ xe máy / ô tô (Kaggle), đồng hồ xe máy (Wikimedia Commons); thêm trọng số lớp. Cùng tập test 593 ảnh:

| | v1 | v2 |
|---|---|---|
| Toàn bộ test | 88,0% | **96,3%** (F1 0,963) |
| Ảnh xe không hư hỏng bị chắc chắn (≥ 0,7) là lốp xẹp / va chạm | 11 ca | **1 ca** |
| Cận khối máy xe máy · đồng hồ · ảnh cận Commons | 53% · 17% · 60% | **93% · 100% · 98%** |
| Va chạm (anujms · ripik) | 95% · 96% | 93% · 92% (giảm nhẹ) |
| Ảnh thật của khách (3 ảnh) | 1/3 | **3/3** |

Kết quả v1 (lần train 2026-11-28, đo bằng chính file ONNX, chia train/val/test 70/15/15):

| | Kết quả |
|---|---|
| Tập test 494 ảnh | **97,2%** (F1 0,972) |
| Chỉ tin dự đoán có độ tự tin ≥ 0,7 | 99,1% trên 92% số ảnh |
| Yếu nhất | ô tô nguyên vẹn của anujms 87% (hay bị đoán là va chạm — một số ảnh gốc giống xe bãi phế liệu) |
| Tốc độ | ~26 ms/ảnh trên CPU |

⚠️ Điểm test hơi lạc quan: ảnh rhammell là cùng một bánh xe nhiều góc, và mọi ảnh đều từ dataset trên mạng.
Con số đáng tin là **ảnh thật tự chụp**: đặt 20–30 ảnh/lớp vào `data/real_test/<LỚP>/` rồi chạy lại notebook
(mục 8 tự chấm). Notebook có chứa ảnh mẫu từ dataset (giấy phép phi thương mại) — nếu repo công khai thì cân nhắc
"Clear All Outputs" trước khi commit.

## Mô hình loại xe (`notebooks/03_vehicle_model.ipynb`)

Chặn ảnh xe máy khi khách chọn ô tô (và ngược lại) hoặc ảnh không phải xe — thay trường `imageVehicleType` của
Gemini. Cùng cách train với notebook 02 (MobileNetV3-Large, 3 + 7 vòng, chuyển xám + nhiễu), ~18 phút CPU:

```powershell
.venv\Scripts\python.exe scripts\download_datasets.py --only-build --task vehicle
.venv\Scripts\jupyter.exe nbconvert --to notebook --execute --inplace notebooks\03_vehicle_model.ipynb --ExecutePreprocessor.timeout=-1
```

**Nguyên tắc an toàn — từ chối nhầm khách thật tệ hơn bỏ sót một ảnh sai:**
- Lớp `UNCLEAR` = ảnh **không nhìn ra loại xe** (cận gai lốp, ảnh quá tối / quá nhòe), **không bao giờ chặn**.
- Cả 2 lớp xe đều có ảnh cận bộ phận (bánh, đồng hồ / taplo, khối máy) — để "ảnh cận hay ảnh xa" không thành dấu hiệu
  phân biệt ô tô / xe máy.
- Ngưỡng chọn trên **val** (không dùng test): nhỏ nhất mà các kết luận có thể chặn khách (`CAR` / `MOTORBIKE` /
  `NOT_VEHICLE`) đúng ≥ 99,5%. Dưới ngưỡng = `UNCLEAR`. Ngưỡng lưu trong `vehicle_v2.json`, ml-service tự đọc.

**v2 (2026-12-16)** — 3 lỗi gặp khi chạy thật, v1 tái hiện đủ cả 3, v2 sửa được cả 3:

| Ảnh thật | v1 | v2 |
|---|---|---|
| Taplo xe máy ban đêm (khách chọn xe máy) | ô tô 76% → **chặn nhầm** | xe máy 83% → nhận |
| Đuôi xe máy / khối máy | không rõ 41% | xe máy 80% |
| Cận bánh ô tô xẹp (khách chọn **xe máy**) | không rõ 91% → **lọt** | ô tô 86% → chặn |

Nguyên nhân ở dữ liệu v1: `MOTORBIKE` chỉ có ảnh nguyên chiếc chụp ngang trong khi `CAR` có nhiều ảnh cận (vết móp,
đèn vỡ) ⇒ mô hình học tắt "ảnh cận = ô tô"; và **mọi** ảnh cận bánh đều gán `UNCLEAR` — mở ảnh kiểm thì bánh ô tô
(ripik, rhammell) và bánh xe máy vẫn nhìn ra rõ. v2: bánh ô tô → `CAR`, bánh xe máy → `MOTORBIKE`, thêm ảnh cận
đồng hồ / khối máy cho cả 2 lớp, `UNCLEAR` = gai lốp + ảnh tối / nhòe, trọng số lớp. 5.190 ảnh, ~22 phút CPU.

| Cùng tập test 779 ảnh | v1 | v2 |
|---|---|---|
| Đúng (kết luận cuối, dưới ngưỡng = `UNCLEAR`) | 56,9% | **97,3%** |
| Đồng hồ xe máy · cận máy xe máy · cận bánh xe máy | 36% · 9% · 2% | **93% · 96% · 96%** |
| Cận bánh ô tô (Commons · ripik · rhammell) · đồng hồ ô tô | 11% · 0% · 0% · 17% | **92% · 100% · 100% · 100%** |
| Chặn nhầm khách (không tính ảnh tối / nhòe tự tạo — v1 chưa từng được dạy) | 8 ca | **2 ca** |
| Xe máy → ô tô · ô tô → xe máy · xe → "không phải xe" | 5 · 1 · 2 ca | **0 · 1 · 1 ca** |

v2: ngưỡng **0,6** — kết luận có thể chặn bao phủ 86% ảnh test, đúng **99,7%**; ~16 ms/ảnh. 2 ca chặn nhầm còn lại:
1 ảnh ô tô bị coi là xe máy, 1 ảnh xe bị coi là "không phải xe".

Kết quả v1 (lần train 2026-12-14, 4.000 ảnh, 1.000/lớp, chia 70/15/15, đo bằng file ONNX):

| | Kết quả |
|---|---|
| Tập test 600 ảnh | **98,2%** (F1 0,982) |
| Ngưỡng | **0,5** — val: kết luận chặn đúng 99,8% |
| Kết luận có thể chặn trên test | 74% số ảnh, đúng **99,3%** |
| Xe máy → ô tô / ô tô → xe máy / xe → "không phải xe" | **0 / 0 / 0** ca |
| Cận bánh xe máy → ô tô | 1 ca (0,86) — ảnh cắt trượt khỏi bánh, chỉ còn mảng yếm đỏ bóng giống đầu ô tô |
| Tốc độ | ~17 ms/ảnh trên CPU |

Nâng ngưỡng lên 0,75–0,8 không bỏ được ca "cận bánh → ô tô" trên mà giảm số ảnh được kiểm tra, nên giữ 0,5.
Số liệu đáng tin nhất vẫn là **ảnh thật tự chụp**: đặt vào `data/real_test_vehicle/<LỚP>/` (nhất là ảnh cận lốp
xe máy xẹp → `UNCLEAR`) rồi chạy lại notebook.

## Tải & gom dữ liệu ảnh

```powershell
.venv\Scripts\python.exe scripts\download_datasets.py              # tải (~4 GB) + gom
.venv\Scripts\python.exe scripts\download_datasets.py --only-build # chỉ gom lại, không tải
.venv\Scripts\python.exe scripts\download_datasets.py --only-build --task vehicle  # dữ liệu mô hình loại xe
```

Mô hình loại xe v2 (`--task vehicle` → `data/vehicle_images/`, `data/vehicle_sources.csv`), 5.190 ảnh:
`CAR` 1.739 = natural-images car + anujms + ripik (thân xe, vết xước, **lốp xẹp**) + rhammell (bánh xe) + đồng hồ ô tô
+ Commons bánh ô tô · `MOTORBIKE` 1.851 = nqa112 xe máy VN (nguyên chiếc, **cắt vùng bánh**, **cắt vùng máy** — 3 phần
ảnh gốc KHÔNG giao nhau, `share()`) + natural-images motorbike + đồng hồ xe máy + Commons đồng hồ xe máy ·
`NOT_VEHICLE` 1.000 = cùng nguồn lớp `INVALID` · `UNCLEAR` 600 = ảnh xe làm tối gần đen / làm nhòe mạnh (`degrade()`).
Ảnh xe đạp (nqa112/bike) không dùng — dễ lẫn với xe đạp điện, app xếp chung nhóm xe máy.

Nguồn thêm cho v2:
- `dataclusterlabs/bike-and-car-odometer-dataset` (Kaggle, 50 đồng hồ xe máy + 128 ô tô; 4 ảnh xếp nhầm thư mục đã
  mở ảnh kiểm và đổi chỗ — `ODOMETER_SWAP`).
- **Wikimedia Commons** — `scripts\download_commons.py` tải ảnh có giấy phép tự do theo chuyên mục (đồng hồ xe máy,
  bánh ô tô, khối máy, taplo, gai lốp...), ghi giấy phép + tác giả từng ảnh vào `data/raw/commons/<nhóm>/_meta.csv`
  (→ cột `license` của `sources.csv`). API giới hạn chặt máy khách ẩn danh: phải tải ảnh thu nhỏ **cỡ chuẩn**
  (500px — cỡ lạ bị chặn 429, xem https://w.wiki/GHai) và nghỉ ~1 giây giữa các lần gọi ⇒ ~8 ảnh/phút. Lần đầu mới
  tải 2 nhóm (đồng hồ xe máy 314, bánh ô tô 247); các nhóm còn lại (khối máy xe máy, taplo / khoang máy ô tô, gai lốp,
  xe số / tay ga) chạy tiếp lệnh này là tải thêm — nguồn nào chưa có ảnh thì `download_datasets.py` bỏ qua.

Bẫy đã gặp khi gom v2: `share()` chia ảnh theo `hash(tên) % số phần`, nếu hàm cắt / làm tối dùng lại đúng hash đó thì
cả phần ảnh rơi vào cùng một nhánh (phần 3/4 luôn lẻ ⇒ toàn ảnh tối, không ảnh nhòe; ảnh cắt bánh toàn bên phải) —
mỗi hàm dùng hash có "muối" riêng (`_hash()`). Luôn mở contact sheet kiểm ảnh tự tạo trước khi train.

- `data/raw/` — dữ liệu gốc đã giải nén. `data/images/<LABEL>/` — ảnh đã lọc, khử trùng (dHash), thu nhỏ ≤ 512px.
- `data/sources.csv` — nguồn gốc + giấy phép từng ảnh, dùng để trích dẫn trong báo cáo.
- Cả `data/` và `.venv/` đều bị git bỏ qua.

Kết quả lần gom 2026-11-27 (seed 42) — **3.288 ảnh**, ~103 MB:

| Lớp | Nguồn (Kaggle) | Ảnh lấy được (sau khử trùng) |
|---|---|---|
| `FLAT_TIRE` | `sudhanshu2198/ripik-hackfest` (tire flat, ảnh màu — dẫn xuất CarDD) · `rhammell/full-vs-flat-tire-images` (flat, ảnh xám) | 456 + 293 = **749** |
| `ACCIDENT` | `anujms/car-damage-detection` (00-damage) · ripik-hackfest (dent, glass shatter, lamp broken, crack) | 500 + 350 = **850** |
| `NO_VISIBLE_DAMAGE` | anujms (01-whole) · rhammell (full) · `nqa112/vietnamese-bike-and-motorbike` (xe máy VN) | 350 + 289 + 200 = **839** |
| `INVALID` | `prasunroy/natural-images` (bỏ car, motorbike) · `nitishabharathi/scene-classification` (bỏ street) | 600 + 250 = **850** |

Khử trùng loại 78/534 ảnh lốp xẹp của Ripik (15% — cùng ảnh gốc, khác nhiễu) và 18 ảnh rhammell.

### Các bẫy dữ liệu đã xử lý

- **Học tắt**: ảnh rhammell toàn ảnh xám — nếu chỉ lớp lốp xẹp có ảnh xám, mô hình sẽ học "xám = lốp xẹp".
  Vì vậy lấy cả ảnh lốp đủ hơi (xám) cho `NO_VISIBLE_DAMAGE`; khi train sẽ bật chuyển xám ngẫu nhiên cho mọi lớp.
- **Ảnh nhiễu của Ripik**: ảnh ripik-hackfest bị thêm nhiễu hạt + ám màu (bản hackathon cố tình làm khó) và chỉ có
  ở `FLAT_TIRE`/`ACCIDENT` → mô hình có thể học "nhiễu = có hư hỏng". Khi train phải thêm nhiễu + đổi màu ngẫu nhiên
  cho **mọi lớp** (lợi thêm: quen với ảnh khách chụp ban đêm).
- **Ảnh trùng**: khử trùng bằng dHash trên toàn bộ dữ liệu, kể cả giữa các lớp (ảnh trùng lọt cả vào train lẫn test
  sẽ làm điểm cao ảo). Lưu ý: danh sách file của anujms trên Kaggle hiện cả `cars/data1a` lẫn `data1a`, nhưng file
  zip tải về chỉ có `data1a`.
- **Nhãn số sai mô tả**: scene-classification ghi thứ tự nhãn trong mô tả khác dữ liệu thật (mô tả: 4 = street,
  5 = sea; thật: 4 = biển, 5 = đường phố có ô tô). Đã mở ảnh mẫu từng số để sửa — luôn kiểm tra nhãn bằng mắt.
- **Ảnh nhiều loại hư hỏng**: ~10% ảnh "tire flat" của Ripik vừa xẹp lốp vừa nát đầu xe do va chạm (CarDD gốc
  đa nhãn, bản Ripik chỉ giữ 1 nhãn). Chấp nhận cho v1; muốn sạch hơn thì lọc tay các ảnh này.
- **Khác miền**: ảnh dataset khác ảnh khách chụp ven đường. Tự chụp **tập test thật** 20–30 ảnh/lớp
  (không dùng để train) — số liệu báo cáo lấy trên tập này.

### Giấy phép

Phần lớn là phi thương mại (CC BY-NC-SA) hoặc không ghi → chỉ dùng cho đồ án học tập, phải ghi nguồn
(`data/sources.csv`). Thương mại hóa thì thay bằng ảnh tự thu thập.
