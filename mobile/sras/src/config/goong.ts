// Key Goong đọc từ .env (EXPO_PUBLIC_* được inline lúc bundle).
// - API Key: routing / geocoding / place autocomplete (dùng ở goongApi).
// - Maptiles Key: render bản đồ goong-js (dùng trong WebView HTML).
// Nhớ chạy `npx expo start -c` sau khi sửa .env, nếu không key sẽ undefined.
export const GOONG_API_KEY = process.env.EXPO_PUBLIC_GOONG_API_KEY ?? '';
export const GOONG_MAPTILES_KEY = process.env.EXPO_PUBLIC_GOONG_MAPTILES_KEY ?? '';

// Danh sách API key theo thứ tự ưu tiên: key chính trước, key dự phòng sau.
// Key chính hết lượt (429) / bị từ chối → goongApi tự chuyển sang key kế tiếp.
// Mỗi biến có thể chứa nhiều key, ngăn cách bằng dấu phẩy.
export const GOONG_API_KEYS = [GOONG_API_KEY, process.env.EXPO_PUBLIC_GOONG_API_KEY_BACKUP ?? '']
  .flatMap((v) => v.split(','))
  .map((k) => k.trim())
  .filter((k, i, all) => k && all.indexOf(k) === i);
