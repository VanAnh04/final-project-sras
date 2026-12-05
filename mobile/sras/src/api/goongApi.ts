import { GOONG_API_KEYS } from '../config/goong';

// Goong REST API (KHÔNG dùng axiosClient vì đó trỏ về backend + gắn JWT).
const BASE = 'https://rsapi.goong.io';

// Key đang dùng được; nhớ lại để lần sau không thử lại key đã hết lượt.
let activeKey = 0;

/** Lỗi do key (hết lượt / sai / bị khoá) — đáng thử key khác. */
function isKeyError(status: number, data: any): boolean {
  if (status === 401 || status === 403 || status === 429) return true;
  const code = String(data?.error?.code ?? data?.status ?? '');
  return code === 'OVER_RATE_LIMIT' || code === 'OVER_QUERY_LIMIT' || code === 'REQUEST_DENIED';
}

/** GET tới Goong, tự xoay vòng sang key dự phòng khi key hiện tại lỗi. */
async function goongGet(path: string, query: Record<string, string>): Promise<any> {
  const n = GOONG_API_KEYS.length;
  if (n === 0) return {};
  let data: any = {};
  for (let tried = 0; tried < n; tried++) {
    const idx = (activeKey + tried) % n;
    const params = new URLSearchParams({ api_key: GOONG_API_KEYS[idx], ...query });
    const res = await fetch(`${BASE}${path}?${params.toString()}`);
    data = await res.json().catch(() => ({}));
    if (!isKeyError(res.status, data)) {
      activeKey = idx;
      return data;
    }
    console.log(`[goong] key #${idx + 1} lỗi (${res.status} ${data?.error?.code ?? ''}), thử key kế tiếp`);
  }
  // Hết key dùng được → trả body lỗi cuối, các hàm bên dưới tự xử lý như "không có kết quả".
  return data;
}

export interface GoongPrediction {
  placeId: string;
  description: string;
  mainText: string;
  secondaryText: string;
}

export interface GoongPlace {
  lat: number;
  lng: number;
  address: string;
}

/** Gợi ý địa chỉ khi khách gõ vào thanh search. `location` để ưu tiên kết quả gần đó. */
async function autocomplete(input: string, location?: { lat: number; lng: number }): Promise<GoongPrediction[]> {
  const q = input.trim();
  if (!q) return [];
  const query: Record<string, string> = { input: q };
  if (location) query.location = `${location.lat},${location.lng}`;
  const data = await goongGet('/Place/AutoComplete', query);
  return (data.predictions ?? []).map((p: any) => ({
    placeId: p.place_id,
    description: p.description,
    mainText: p.structured_formatting?.main_text ?? p.description,
    secondaryText: p.structured_formatting?.secondary_text ?? '',
  }));
}

/** Đổi place_id (từ autocomplete) thành toạ độ + địa chỉ đầy đủ. */
async function placeDetail(placeId: string): Promise<GoongPlace | null> {
  const data = await goongGet('/Place/Detail', { place_id: placeId });
  const r = data.result;
  const loc = r?.geometry?.location;
  if (!loc) return null;
  return { lat: loc.lat, lng: loc.lng, address: r.formatted_address ?? r.name ?? '' };
}

/** Toạ độ → địa chỉ (hiện tên đường dưới ghim khi kéo map). */
async function reverseGeocode(lat: number, lng: number): Promise<string> {
  const data = await goongGet('/Geocode', { latlng: `${lat},${lng}` });
  return data.results?.[0]?.formatted_address ?? '';
}

/** Địa chỉ dạng text → toạ độ { lat, lng, address } */
async function geocode(address: string): Promise<GoongPlace | null> {
  const q = address.trim();
  if (!q) return null;
  // 1. Thử trực tiếp qua Goong Geocode API
  try {
    const data = await goongGet('/Geocode', { address: q });
    const r = data.results?.[0];
    if (r?.geometry?.location) {
      return {
        lat: r.geometry.location.lat,
        lng: r.geometry.location.lng,
        address: r.formatted_address ?? q,
      };
    }
  } catch (e) {
    console.log('Goong Geocode failed:', e);
  }
  // 2. Dự phòng qua AutoComplete + PlaceDetail
  try {
    const predictions = await autocomplete(q);
    if (predictions && predictions.length > 0) {
      const detail = await placeDetail(predictions[0].placeId);
      if (detail) return detail;
    }
  } catch (e) {
    console.log('Goong Autocomplete fallback failed:', e);
  }
  return null;
}

export interface GoongRouteStep {
  /** Toạ độ điểm bắt đầu chặng (chính là điểm phải rẽ). */
  lat: number;
  lng: number;
  /** Câu hướng dẫn tiếng Việt, vd. "Rẽ trái vào Đống Đa". */
  instruction: string;
  /** Tên đường trích từ câu hướng dẫn; rỗng nếu câu không nêu tên đường. */
  street: string;
  /** 'left' | 'right' | 'straight' | 'uturn' | 'slight left' | ... hoặc rỗng. */
  maneuver: string;
  distanceM: number;
}

export interface GoongRoute {
  /** Toạ độ tuyến đường dạng [lng, lat] (để vẽ lên goong-js). */
  coordinates: [number, number][];
  distanceKm: number;
  durationMin: number;
  durationSec: number;
  steps: GoongRouteStep[];
}

/** Giải mã encoded polyline (Google/Goong) → mảng [lng, lat]. */
function decodePolyline(encoded: string): [number, number][] {
  const points: [number, number][] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let b, shift = 0, result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    points.push([lng / 1e5, lat / 1e5]);
  }
  return points;
}

/** "Rẽ trái vào Đống Đa" | "Tiếp tục trên 2 Tháng 9" | "Đi từ Bạch Đằng" → tên đường. */
export function streetFromInstruction(instruction: string): string {
  const match = instruction.match(/(?:^|\s)(?:vào|trên|từ)\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function parseStep(step: any): GoongRouteStep {
  const instruction = String(step.html_instructions ?? '').replace(/<[^>]*>/g, '').trim();
  return {
    lat: step.start_location?.lat ?? 0,
    lng: step.start_location?.lng ?? 0,
    instruction,
    street: streetFromInstruction(instruction),
    maneuver: step.maneuver ?? '',
    distanceM: step.distance?.value ?? 0,
  };
}

/** Lộ trình xe → khách. `vehicle`: 'car' | 'bike'. */
async function directions(
  origin: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  vehicle: 'car' | 'bike' = 'car'
): Promise<GoongRoute | null> {
  const data = await goongGet('/Direction', {
    origin: `${origin.lat},${origin.lng}`,
    destination: `${destination.lat},${destination.lng}`,
    vehicle,
  });
  const route = data.routes?.[0];
  if (!route) return null;
  const encoded = route.overview_polyline?.points;
  const leg = route.legs?.[0];
  return {
    coordinates: encoded ? decodePolyline(encoded) : [],
    distanceKm: leg?.distance?.value ? leg.distance.value / 1000 : 0,
    durationMin: leg?.duration?.value ? Math.round(leg.duration.value / 60) : 0,
    durationSec: leg?.duration?.value ?? 0,
    steps: (leg?.steps ?? []).map(parseStep),
  };
}

export const goongApi = { autocomplete, placeDetail, reverseGeocode, geocode, directions };
