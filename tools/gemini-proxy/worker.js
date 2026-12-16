/**
 * Cloudflare Worker: proxy Gemini API cho backend SRAS.
 *
 * Lý do: IP của Render Singapore bị Google trả 400 "User location is not supported for the API use".
 * Backend gọi Worker này thay vì generativelanguage.googleapis.com; Worker chuyển tiếp nguyên request
 * (kể cả ?key=...) sang Google từ IP của Cloudflare.
 *
 * Biến môi trường của Worker:
 *   PROXY_SECRET  chuỗi bí mật nằm ở đoạn đầu đường dẫn, chặn người lạ dùng ké proxy.
 *
 * Backend đặt: GEMINI_BASE_URL=https://<tên-worker>.<account>.workers.dev/<PROXY_SECRET>
 */
const UPSTREAM = 'https://generativelanguage.googleapis.com';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const secret = (env.PROXY_SECRET || "").trim();
    const prefix = `/${secret}`;

    if (!secret) {
      // Báo rõ để biết Worker chưa nhận biến (không lộ giá trị nào)
      return new Response('PROXY_SECRET is not configured', { status: 500 });
    }
    if (!url.pathname.startsWith(prefix + '/')) {
      return new Response('Not found', { status: 404 });
    }

    const upstreamUrl = UPSTREAM + url.pathname.slice(prefix.length) + url.search;

    const headers = new Headers(request.headers);
    headers.delete('host');
    // Không chuyển tiếp IP gốc của Render, nếu không Google có thể vẫn chặn theo vị trí
    for (const h of ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'cf-ipcountry', 'true-client-ip']) {
      headers.delete(h);
    }

    return fetch(upstreamUrl, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
    });
  },
};
