# Bộ dữ liệu chữ — mô tả sự cố tiếng Việt

| File | Nội dung | Dùng để |
|---|---|---|
| `diagnosis_vi.csv` | 600 câu, 100 câu/nhãn; cột `style`: `chuan` (có dấu) · `khongdau` · `viettat` (teencode) | Train + test (chia theo nhóm trong notebook) |
| `diagnosis_vi_holdout.csv` | 60 câu dài kiểu tin nhắn thật (địa điểm, cảm xúc, từ địa phương: *vỏ, ruột, niềng, sên*) | **Chỉ chấm điểm cuối — không bao giờ train** |
| `diagnosis_vi_stress_dev.csv` | 90 câu ngắn kiểu khách nhắn (tiếng lóng xe máy, không dấu, cặp dễ nhầm: "còn xăng mà không nổ", "bể bánh", "low fuel"...) | Tìm điểm yếu → viết câu train **khác cách diễn đạt** để vá (không chép câu dev vào train) |
| `diagnosis_vi_stress_blind.csv` | 72 câu cùng kiểu, soạn cùng lúc với bộ dev | **Không bao giờ dùng để chỉnh mô hình** — chỉ chấm điểm cuối (con số báo cáo) |

Câu `DB101`–`OT110` trong `diagnosis_vi.csv` (2026-12-16) được thêm để vá các điểm yếu tìm thấy trên bộ stress dev.

Thêm vào train: 87 triệu chứng trong kho tri thức backend
(`backend/src/main/resources/knowledge/vehicle_fault_knowledge.json`).

**Nguồn gốc:** câu được soạn với sự hỗ trợ của AI rồi soát nhãn theo hướng dẫn dưới đây — chưa phải câu khách thật.
Để kết quả đáng tin hơn: nhờ bạn bè mỗi người viết 10–20 câu mô tả sự cố theo cách họ hay nhắn, và lấy mô tả thật
trong bảng `rescue_requests` (xóa thông tin cá nhân) → bổ sung vào **tập độc lập** trước, rồi mới vào train.

## Hướng dẫn gán nhãn

Một câu chỉ một nhãn — chọn theo **việc cứu hộ cần làm đầu tiên**.

| Nhãn | Khi nào | Dấu hiệu điển hình |
|---|---|---|
| `DEAD_BATTERY` | Điện yếu / mất điện khởi động | Đề **không quay** / tạch tạch / rè rè yếu; đạp nổ được mà đề không ăn; đèn, còi yếu; quên tắt đèn; smart key / remote hết pin; đèn báo sạc ắc quy |
| `FLAT_TIRE` | Lốp / săm mất hơi | Thủng, xẹp, xì, nổ lốp, cán đinh, rách hông, van hỏng, đèn TPMS |
| `ENGINE_FAILURE` | Động cơ, nhiên liệu–đánh lửa, làm mát, bôi trơn | Đề **quay đều mà không nổ**; chết máy khi đang chạy (còn xăng); quá nhiệt; khói ống xả / capo; đèn check engine / FI / cá vàng; hụt ga, giật cục; hết nhớt, bó máy; **đứt dây curoa**; ngập nước chết máy, thủy kích |
| `OUT_OF_FUEL` | Hết xăng / dầu | Kim xăng chạm E / vạch đỏ, đèn báo nhiên liệu, quãng đường còn 0 km, quên đổ xăng, bị hút trộm xăng |
| `ACCIDENT` | Va chạm, té ngã, lật, cháy xe | Tông, đâm, quẹt, té, đổ xe, lật, lao xuống mương, cây đổ đè, túi khí bung, **xe bốc cháy** |
| `OTHER` | Còn lại | Phanh, xích / sên, dây côn, dây ga, hộp số / ly hợp, tay lái, giảm xóc, chân chống, mất / kẹt / khóa quên chìa, sa lầy bùn cát, cửa, kính, gạt mưa, đèn pha, điều hòa, kêu lạ không rõ |

Các ca dễ nhầm:

- "Đề **không quay**" → `DEAD_BATTERY`; "đề **quay mà không nổ**" → `ENGINE_FAILURE`; có kèm "kim xăng E / hết xăng" → `OUT_OF_FUEL`.
- "Capo bốc khói" do máy nóng → `ENGINE_FAILURE`; "xe bốc cháy" hoặc khói **sau va chạm** → `ACCIDENT`.
- Ngập nước làm chết máy → `ENGINE_FAILURE`; xe bị kẹt trong bãi ngập nhưng máy không sao → `OTHER`.
- "Nổ lốp, suýt tông" → `FLAT_TIRE` (chưa va chạm); va chạm làm méo vành → `ACCIDENT`.
- Dây côn / dây ga đứt → `OTHER` (theo kho tri thức); dây curoa xe ga → `ENGINE_FAILURE` (theo bộ dò hiện tại).

Thêm câu mới: giữ cân bằng số câu giữa các nhãn, `id` theo tiền tố nhãn (`DB`, `FT`, `EF`, `OF`, `AC`, `OT`),
**không** viết bản bỏ dấu y hệt một câu có dấu đã có (notebook coi là trùng và bỏ).
