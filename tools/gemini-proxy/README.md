# Gemini proxy (Cloudflare Worker)

Backend trên Render Singapore gọi Gemini bị Google trả về:

```
400 FAILED_PRECONDITION – User location is not supported for the API use.
```

Google chặn theo IP của server. Worker này đứng giữa: backend gọi Worker, Worker gọi Google từ IP của Cloudflare. Backend và database vẫn ở Singapore.

## 1. Tạo Worker (dashboard, không cần cài gì)

1. Vào https://dash.cloudflare.com → **Workers & Pages** → **Create** → **Create Worker**.
2. Đặt tên `sras-gemini-proxy` → **Deploy**.
3. **Edit code**, xoá code mẫu, dán toàn bộ nội dung [worker.js](worker.js) → **Deploy**.
4. Vào tab **Settings** → **Variables and Secrets** → **Add**:
   - Type: **Secret**
   - Name: `PROXY_SECRET`
   - Value: một chuỗi ngẫu nhiên dài, ví dụ tạo bằng `openssl rand -hex 16`
5. Ghi lại URL của Worker, dạng `https://sras-gemini-proxy.<account>.workers.dev`.

## 2. Thử Worker trước khi sửa Render

```bash
curl "https://sras-gemini-proxy.<account>.workers.dev/<PROXY_SECRET>/v1beta/models/gemini-3.5-flash-lite:generateContent?key=<GEMINI_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Xin chào"}]}]}'
```

- Có `"candidates"` → proxy chạy, sang bước 3.
- Vẫn `User location is not supported` → bật **Settings → Runtime → Placement → Smart** rồi thử lại.
- `429` → key hết quota trong ngày, chờ hoặc dùng key ở project khác.
- `Not found` → sai `PROXY_SECRET` trong URL.

## 3. Trỏ backend qua Worker

Render → service backend → **Environment**:

| Biến | Giá trị |
|---|---|
| `GEMINI_BASE_URL` | `https://sras-gemini-proxy.<account>.workers.dev/<PROXY_SECRET>` (không có `/` ở cuối) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` (hoặc xoá biến này) |

Lưu → Render tự deploy lại. Log khởi động phải có:

```
[GeminiApiKeyProvider] Gemini base URL: sras-gemini-proxy.<account>.workers.dev
```

Bỏ trống `GEMINI_BASE_URL` thì backend gọi thẳng Google như cũ (dùng khi chạy local).

## Giới hạn

- Gói Worker miễn phí: 100.000 request/ngày, dư cho đồ án.
- Proxy chỉ sửa lỗi vị trí. Quota Gemini (free tier 20 request/ngày/model/**project**) vẫn tính như cũ; 3 key cùng một project dùng chung quota.
