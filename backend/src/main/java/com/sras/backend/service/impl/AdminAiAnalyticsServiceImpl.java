package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.GeminiApiKeyProvider;
import com.sras.backend.dto.response.AiAnalyticsInsightResponse;
import com.sras.backend.dto.response.FinancialAnalyticsResponse;
import com.sras.backend.dto.response.IncidentAnalyticsResponse;
import com.sras.backend.dto.response.PartnerAnalyticsResponse;
import com.sras.backend.dto.response.RescueOperationsMetricsResponse;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageInventoryItem;
import com.sras.backend.entity.GarageServicePrice;
import com.sras.backend.entity.RescueRequestItem;
import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.GarageStatus;
import com.sras.backend.entity.enums.InventoryItemType;
import com.sras.backend.entity.enums.NotificationType;
import com.sras.backend.exception.ResourceNotFoundException;
import com.sras.backend.repository.GarageDocumentRepository;
import com.sras.backend.repository.GarageInventoryItemRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageServicePriceRepository;
import com.sras.backend.repository.RescueRequestItemRepository;
import com.sras.backend.service.AdminAiAnalyticsService;
import com.sras.backend.service.AdminAnalyticsService;
import com.sras.backend.service.InventoryService;
import com.sras.backend.service.NotificationService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.text.NumberFormat;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

@Slf4j
@Service
@RequiredArgsConstructor
public class AdminAiAnalyticsServiceImpl implements AdminAiAnalyticsService {

    private final AdminAnalyticsService adminAnalyticsService;
    private final GarageRepository garageRepository;
    private final GarageDocumentRepository garageDocumentRepository;
    private final GarageServicePriceRepository garageServicePriceRepository;
    private final GarageInventoryItemRepository garageInventoryItemRepository;
    private final RescueRequestItemRepository rescueRequestItemRepository;
    private final InventoryService inventoryService;
    private final NotificationService notificationService;
    private final ObjectMapper objectMapper;
    private final GeminiApiKeyProvider geminiApiKeyProvider;

    @Value("${gemini.model:gemini-3.5-flash-lite}")
    private String geminiModel;

    private static final List<String> CANDIDATE_MODELS = List.of(
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
            "gemini-3.1-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.1-flash-lite-preview"
    );

    // In-memory cache với TTL 15 phút (900.000 ms)
    private static final long CACHE_TTL_MS = 15 * 60 * 1000L;
    private final Map<String, CacheItem> cache = new ConcurrentHashMap<>();

    private record CacheItem(AiAnalyticsInsightResponse data, long timestamp) {}

    // Giữ báo cáo ngắn gọn: tối đa 3 mục mỗi nhóm, mỗi ý 1 câu
    static final int MAX_INSIGHT_ITEMS = 3;
    private static final String CONCISE_RULES = """

            QUY TẮC NGẮN GỌN (BẮT BUỘC, ưu tiên cao hơn mọi mô tả ở trên):
            - "executiveSummary": tối đa 2 câu, dưới 45 từ, chỉ nêu kết luận chính kèm 1-2 con số quan trọng nhất.
            - "highlights" và "bottlenecks": mỗi loại TỐI ĐA 3 mục, chỉ chọn ý quan trọng nhất.
              + "title" dưới 8 từ; "description" đúng 1 câu, dưới 20 từ; "metric" chỉ là con số/nhãn ngắn dưới 6 từ.
            - "recommendations": TỐI ĐA 3 mục. "title" dưới 10 từ; "problemStatement", "proposedAction", "expectedImpact" mỗi trường đúng 1 câu, dưới 20 từ.
            - Không lặp lại cùng một con số ở nhiều chỗ, không dùng từ đệm, câu mở đầu hay lời khen sáo rỗng.
            """;

    static final double DEFAULT_EXCELLENT_THRESHOLD = 80.0;
    static final double INCIDENT_EXCELLENT_THRESHOLD = 85.0;

    // ==================== ĐIỂM SỨC KHỎE (server tự tính, khớp modal "Xem chi tiết") ====================

    /** Trục 1: Tỷ lệ hoàn thành × 0.7 + điểm tốc độ tiếp cận (≤ 20 phút: 30, còn lại: 15). */
    static double computeOperationsHealthScore(RescueOperationsMetricsResponse ops) {
        double arrivalMin = ops.getAvgArrivalMinutes();
        double speedScore = arrivalMin > 0 && arrivalMin <= 20 ? 30.0 : 15.0;
        return Math.min(100.0, Math.max(0.0, ops.getSuccessRate() * 0.7 + speedScore));
    }

    /** Trục 2: điểm GMV + điểm hoa hồng + điểm quy mô đơn (không phạt điểm vì khách trả tiền mặt). */
    static double computeFinancialHealthScore(FinancialAnalyticsResponse fin) {
        long gmv = fin.getTotalGmv();
        double commRate = fin.getEffectiveCommissionRate();
        long orders = fin.getCompletedOrderCount();
        double gmvScore = gmv > 10_000_000L ? 40.0 : (gmv > 0 ? 30.0 : 15.0);
        double commScore = commRate >= 10.0 ? 40.0 : (commRate > 0 ? 30.0 : 15.0);
        double volumeScore = orders >= 10 ? 20.0 : (orders > 0 ? 15.0 : 5.0);
        return Math.min(100.0, gmvScore + commScore + volumeScore);
    }

    /** Trục 3: 100 − (SKU hết hàng × 6 + SKU sắp hết × 2.5 + gara khẩn cấp × 4), tối thiểu 20. */
    static double computeIncidentHealthScore(IncidentAnalyticsResponse inc,
                                             List<AiAnalyticsInsightResponse.GarageRestockAlert> restockAlerts) {
        IncidentAnalyticsResponse.InventoryRiskSummary risk = inc.getInventoryRiskSummary();
        int critSkus = risk != null ? risk.getCriticalSkuCount() : 0;
        int lowSkus = risk != null ? risk.getLowStockSkuCount() : 0;
        long critGarages = restockAlerts == null ? 0
                : restockAlerts.stream().filter(a -> "CRITICAL".equals(a.getUrgencyLevel())).count();
        double penalty = (critSkus * 6.0) + (lowSkus * 2.5) + (critGarages * 4.0);
        return Math.max(20.0, Math.min(100.0, 100.0 - penalty));
    }

    /** Trục 4: nền 80, ± theo tỷ lệ hoàn thành và đánh giá (bỏ qua nếu chưa có dữ liệu), − 6/gara rủi ro. */
    static double computePartnerHealthScore(PartnerAnalyticsResponse partner) {
        double score = 80.0;
        Double fulfillmentRate = partner.getNetworkFulfillmentRate();
        if (fulfillmentRate != null) {
            if (fulfillmentRate >= 80.0) {
                score += 10.0;
            } else if (fulfillmentRate < 60.0) {
                score -= 15.0;
            }
        }
        Double avgRating = partner.getAvgNetworkRating();
        if (avgRating != null) {
            if (avgRating >= 4.5) {
                score += 5.0;
            } else if (avgRating < 4.0) {
                score -= 10.0;
            }
        }
        int riskCount = partner.getRiskWatchlist() != null ? partner.getRiskWatchlist().size() : 0;
        score -= riskCount * 6.0;
        return Math.min(100.0, Math.max(20.0, score));
    }

    static String healthStatusOf(double score, double excellentThreshold) {
        if (score >= excellentThreshold) return "EXCELLENT";
        if (score >= 65) return "STABLE";
        if (score >= 45) return "WARNING";
        return "CRITICAL";
    }

    /** Giới hạn số mục hiển thị (phòng khi Gemini trả nhiều hơn yêu cầu); không cắt ngang câu chữ. */
    static void limitInsightItems(AiAnalyticsInsightResponse response) {
        response.setHighlights(firstItems(response.getHighlights()));
        response.setBottlenecks(firstItems(response.getBottlenecks()));
        response.setRecommendations(firstItems(response.getRecommendations()));
    }

    private static <T> List<T> firstItems(List<T> items) {
        if (items == null || items.size() <= MAX_INSIGHT_ITEMS) return items;
        return new ArrayList<>(items.subList(0, MAX_INSIGHT_ITEMS));
    }

    /** Ghi đè điểm & mức sức khỏe bằng công thức của server (Gemini chỉ viết phần nhận định). */
    static void applyHealth(AiAnalyticsInsightResponse response, double score, double excellentThreshold) {
        response.setHealthScore(Math.round(score * 10.0) / 10.0);
        response.setOverallHealthStatus(healthStatusOf(score, excellentThreshold));
    }

    @Override
    public AiAnalyticsInsightResponse getOperationsAiInsights(String range, String from, String to, boolean forceRefresh) {
        String cacheKey = "OPERATIONS:" + (range != null ? range : "7_DAYS") + ":" + (from != null ? from : "") + ":" + (to != null ? to : "");

        if (!forceRefresh) {
            CacheItem cached = cache.get(cacheKey);
            if (cached != null && (System.currentTimeMillis() - cached.timestamp()) < CACHE_TTL_MS) {
                log.info("Lấy AI insights Trục 1 từ Cache (key={})", cacheKey);
                AiAnalyticsInsightResponse res = cached.data();
                sanitizeAiInsight(res);
                res.setFromCache(true);
                return res;
            }
        }

        // 1. Lấy dữ liệu phân tích vận hành & đối tác thực tế
        RescueOperationsMetricsResponse opsData = adminAnalyticsService.getOperationsMetrics(range, from, to);
        PartnerAnalyticsResponse partnerData = adminAnalyticsService.getPartnerAnalytics(range, from, to);

        // 2. Thử gọi Gemini AI phân tích (chỉ gọi khi có phát sinh đơn trong kỳ; nếu 0 đơn trả kết quả sẵn sàng ngay)
        AiAnalyticsInsightResponse response = null;
        if (opsData.getTotalRequests() > 0 && geminiApiKeyProvider.hasKeys()) {
            try {
                response = geminiApiKeyProvider.executeWithFailover(activeKey -> callGeminiForOperationsInsights(activeKey, opsData, range));
            } catch (Exception ex) {
                log.warn("Gọi Gemini AI phân tích Trục 1 thất bại (sẽ kích hoạt heuristic fallback): {}", ex.getMessage());
            }
        }

        // 3. Fallback Heuristic Rule-based nếu Gemini lỗi hoặc chưa có key
        if (response == null) {
            response = buildFallbackOperationsInsights(opsData, range);
        }
        sanitizeAiInsight(response);
        limitInsightItems(response);
        if (opsData.getTotalRequests() > 0) {
            applyHealth(response, computeOperationsHealthScore(opsData), DEFAULT_EXCELLENT_THRESHOLD);
        }

        // 4. Luôn tính toán danh sách cảnh báo gara có vấn đề vận hành (hủy đơn cao, tiếp cận trễ)
        List<AiAnalyticsInsightResponse.GarageActionAlert> garageAlerts = buildGarageActionAlerts(partnerData);
        response.setGarageActionAlerts(garageAlerts);

        response.setPillar("OPERATIONS");
        response.setTimeRange(range != null ? range : "7_DAYS");
        response.setGeneratedAt(OffsetDateTime.now().toString());
        response.setFromCache(false);

        // Lưu cache
        cache.put(cacheKey, new CacheItem(response, System.currentTimeMillis()));

        return response;
    }

    /**
     * Gửi prompt sang Gemini API với cơ chế failover theo candidate models.
     */
    private String callGeminiContent(String apiKey, String prompt) throws Exception {
        Set<String> modelsToTry = new LinkedHashSet<>();
        if (StringUtils.hasText(geminiModel)) {
            modelsToTry.add(geminiModel);
        }
        modelsToTry.addAll(CANDIDATE_MODELS);

        Map<String, Object> requestBody = Map.of(
                "contents", List.of(
                        Map.of("parts", List.of(
                                Map.of("text", prompt)
                        ))
                ),
                "generationConfig", Map.of(
                        "responseMimeType", "application/json",
                        "temperature", 0.3
                )
        );

        String requestJson = objectMapper.writeValueAsString(requestBody);

        HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .build();

        Exception lastEx = null;
        for (String model : modelsToTry) {
            String endpoint = geminiApiKeyProvider.generateContentUrl(model, apiKey);
            try {
                HttpRequest request = HttpRequest.newBuilder()
                        .uri(URI.create(endpoint))
                        .header("Content-Type", "application/json")
                        .timeout(Duration.ofSeconds(25))
                        .POST(HttpRequest.BodyPublishers.ofString(requestJson))
                        .build();

                HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());

                if (response.statusCode() == 200) {
                    JsonNode root = objectMapper.readTree(response.body());
                    JsonNode candidates = root.path("candidates");
                    if (candidates.isEmpty()) {
                        throw new IllegalStateException("Gemini returned empty candidates: " + response.body());
                    }
                    String rawText = candidates.get(0).path("content").path("parts").get(0).path("text").asText();
                    if (rawText != null) {
                        rawText = rawText.trim();
                        if (rawText.startsWith("```")) {
                            rawText = rawText.replaceFirst("^```(?:json)?\\s*", "").replaceFirst("\\s*```$", "").trim();
                        }
                    }
                    return rawText;
                } else {
                    String errBody = response.body();
                    log.warn("[Gemini AI] Model {} với key {} trả về HTTP {}: {}. Đang thử model kế tiếp...",
                            model, GeminiApiKeyProvider.maskKey(apiKey), response.statusCode(), errBody);
                    lastEx = new IllegalStateException("Gemini API returned HTTP " + response.statusCode() + ": " + errBody);
                }
            } catch (Exception ex) {
                lastEx = ex;
                log.warn("[Gemini AI] Model {} với key {} gặp lỗi kết nối: {}", model, GeminiApiKeyProvider.maskKey(apiKey), ex.getMessage());
            }
        }
        throw lastEx != null ? lastEx : new IllegalStateException("Tất cả candidate models đều thất bại với key " + GeminiApiKeyProvider.maskKey(apiKey));
    }

    /**
     * Gửi dữ liệu số liệu sang Gemini Generative Language API với định dạng JSON schema yêu cầu.
     */
    private AiAnalyticsInsightResponse callGeminiForOperationsInsights(String activeKey, RescueOperationsMetricsResponse ops, String range) throws Exception {
        String dataJson = objectMapper.writeValueAsString(ops);

        String prompt = """
            Bạn là một Giám đốc Vận hành Cấp cao (Senior Operations Director) chuyên gia về mạng lưới Cứu hộ Giao thông Khẩn cấp (Roadside Assistance).
            Dưới đây là số liệu phân tích Trục 1: Vận hành, Điều phối & Tốc độ Phản ứng Cứu hộ trong kỳ (%s):
            
            %s
            
            ĐẶC BIỆT LƯU Ý KHI PHÂN TÍCH NGUYÊN NHÂN HỦY ĐƠN:
            - Phân tích khách quan và bóc tách rõ trách nhiệm giữa các bên:
              1. Lỗi từ phía Gara đối tác (Gara tự hủy, thợ từ chối cuốc, bỏ ca): Đây là vi phạm tiêu chuẩn vận hành nghiêm trọng, cần chế tài và nhắc nhở kỷ luật.
              2. Do khách hàng hủy (khách sốt ruột do thợ di chuyển chậm, khách tự sửa được xe hoặc hủy nhầm).
              3. Do hệ thống hủy (timeout điều phối khi không có gara nào nhận trong bán kính).
            - Không quy chụp mọi ca hủy là do khách hàng. Phải chỉ rõ tỷ lệ Gara tự hủy đơn và khuyến nghị giải pháp quản lý kỷ luật đội ngũ Gara đối tác.
            - TUYỆT ĐỐI KHÔNG dùng từ viết tắt tiếng Anh "SLA" trong bất kỳ câu chữ nào. Thay thế toàn bộ bằng từ thuần Việt: "tiêu chuẩn vận hành", "cam kết chất lượng", hoặc "thời gian phản hồi".
            
            Hãy đóng vai trò chuyên gia, phân tích dữ liệu trên và đưa ra đánh giá cùng đề xuất hành động chiến lược thực tế.
            BẮT BUỘC TRẢ VỀ ĐÚNG ĐỊNH DẠNG JSON với cấu trúc sau:
            {
              "executiveSummary": "Tối đa 2 câu tóm tắt cốt lõi tình trạng vận hành, hiệu suất điều phối và tỷ lệ hoàn thành.",
              "overallHealthStatus": "EXCELLENT" (nếu tỷ lệ >85%% và tiếp cận nhanh) hoặc "STABLE" (70-85%%) hoặc "WARNING" (50-70%%) hoặc "CRITICAL" (<50%%),
              "healthScore": điểm số từ 0.0 đến 100.0,
              "highlights": [
                {
                  "title": "Tiêu đề điểm sáng",
                  "description": "Mô tả chi tiết điểm tích cực đã đạt được",
                  "metric": "Số liệu đo lường cụ thể (ví dụ: '72.5%%', '11 phút')"
                }
              ],
              "bottlenecks": [
                {
                  "title": "Tiêu đề vấn đề tồn đọng",
                  "description": "Mô tả vấn đề hoặc rủi ro phát hiện trong quy trình",
                  "metric": "Số liệu chứng minh (ví dụ: '27.5%% hủy', '4 ca hủy chờ lâu')"
                }
              ],
              "recommendations": [
                {
                  "id": "REC-OP-01",
                  "title": "Tiêu đề hành động ngắn gọn",
                  "priority": "URGENT" (🔴 khẩn cấp trong 24h) hoặc "OPTIMIZATION" (🟡 cải tiến quy trình) hoặc "STRATEGIC" (🟢 chiến lược dài hạn),
                  "category": "DISPATCH" hoặc "RESPONSE_SPEED" hoặc "CANCELLATION" hoặc "COVERAGE",
                  "problemStatement": "Chỉ rõ vấn đề đang gặp từ số liệu",
                  "proposedAction": "Hành động thực thi cụ thể cần làm",
                  "expectedImpact": "Tác động định lượng kỳ vọng đạt được"
                }
              ]
            }
            Lưu ý:
            - Phân tích đúng dựa trên số liệu thực tế được cung cấp, không suy diễn ảo.
            - Các đề xuất phải sát thực tế nghiệp vụ cứu hộ xe máy, ô tô.
            - Trả về JSON thuần túy, không có markdown bọc ngoài hay chú thích thừa.
            """.formatted(range, dataJson) + CONCISE_RULES;

        String aiText = callGeminiContent(activeKey, prompt);
        log.info("Gemini AI phân tích Trục 1 thành công (length={})", aiText.length());

        return objectMapper.readValue(aiText, AiAnalyticsInsightResponse.class);
    }

    /**
     * Fallback Heuristic Rule-based Engine khi mất mạng hoặc Gemini lỗi,
     * đảm bảo giao diện luôn có đề xuất chuyên nghiệp và chính xác 100%.
     */
    private AiAnalyticsInsightResponse buildFallbackOperationsInsights(RescueOperationsMetricsResponse ops, String range) {
        long total = ops.getTotalRequests();
        long completed = ops.getCompletedRequests();
        long cancelled = ops.getCancelledRequests();
        double successRate = ops.getSuccessRate();
        double arrivalMin = ops.getAvgArrivalMinutes();
        double handlingMin = ops.getAvgHandlingMinutes();

        if (total == 0) {
            return AiAnalyticsInsightResponse.builder()
                    .executiveSummary(String.format(
                            "Trong kỳ phân tích (%s), hệ thống chưa ghi nhận yêu cầu cứu hộ mới nào. Mạng lưới đối tác Gara đang ở trạng thái sẵn sàng tiếp nhận điều phối.",
                            range
                    ))
                    .overallHealthStatus("STABLE")
                    .healthScore(100.0)
                    .highlights(List.of(AiAnalyticsInsightResponse.InsightItem.builder()
                            .title("Hệ thống sẵn sàng vận hành")
                            .description("Chưa phát sinh sự cố quá tải hay đơn hủy trong khung thời gian đang chọn.")
                            .metric("0 ca phát sinh")
                            .build()))
                    .bottlenecks(List.of())
                    .recommendations(List.of(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                            .id("REC-OP-00")
                            .title("Theo dõi trạng thái trực tuyến của Gara đối tác")
                            .priority("STRATEGIC")
                            .category("COVERAGE")
                            .problemStatement("Chưa có đơn cứu hộ phát sinh trong chu kỳ ngắn đang xem.")
                            .proposedAction("Kiểm tra danh sách Gara đang bật Online để đảm bảo sẵn sàng tiếp nhận ngay khi có yêu cầu mới, hoặc mở rộng bộ lọc sang 30 ngày / Tháng này để xem xu hướng tổng thể.")
                            .expectedImpact("Duy trì độ phủ điều phối ổn định 24/7.")
                            .build()))
                    .build();
        }

        double healthScore = computeOperationsHealthScore(ops);
        String healthStatus = healthStatusOf(healthScore, DEFAULT_EXCELLENT_THRESHOLD);

        String summary = String.format(
                "Trong kỳ phân tích (%s), hệ thống ghi nhận %d yêu cầu cứu hộ với tỷ lệ hoàn thành đạt %.1f%% (%d ca thành công, %d ca hủy). " +
                "Thời gian tiếp cận hiện trường trung bình đạt %.0f phút và thời gian xử lý sự cố là %.0f phút.",
                range, total, successRate, completed, cancelled, arrivalMin, handlingMin
        );

        List<AiAnalyticsInsightResponse.InsightItem> highlights = new ArrayList<>();
        highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                .title("Hiệu suất xử lý đơn hoàn tất")
                .description("Hệ thống đã điều phối và cứu hộ thành công phần lớn các cuốc gọi khẩn cấp.")
                .metric(String.format("%.1f%% (%d ca)", successRate, completed))
                .build());

        if (arrivalMin > 0 && arrivalMin <= 20) {
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Tốc độ tiếp cận hiện trường nhanh")
                    .description("Thời gian thợ cứu hộ di chuyển đến nơi nằm trong chuẩn an toàn (< 20 phút).")
                    .metric(String.format("%.0f phút", arrivalMin))
                    .build());
        }

        List<AiAnalyticsInsightResponse.InsightItem> bottlenecks = new ArrayList<>();
        if (ops.getCancellationBreakdown() != null) {
            long byGarage = ops.getCancellationBreakdown().getByGarage();
            long byCustomer = ops.getCancellationBreakdown().getByCustomer();
            long bySystem = ops.getCancellationBreakdown().getBySystem();

            if (byGarage > 0) {
                double garagePct = cancelled > 0 ? (byGarage * 100.0) / cancelled : 0.0;
                bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                        .title("Lỗi Gara tự hủy & từ chối đơn")
                        .description("Phát sinh trường hợp Gara/Thợ tự hủy hoặc từ chối cuốc sau điều phối, cần chấn chỉnh kỷ luật đối tác.")
                        .metric(String.format("%d ca (%.1f%% ca hủy)", byGarage, garagePct))
                        .build());
            }

            if (byCustomer > 0) {
                double custPct = cancelled > 0 ? (byCustomer * 100.0) / cancelled : 0.0;
                bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                        .title("Khách hàng chủ động hủy cuốc")
                        .description("Khách hủy chủ yếu do chờ đợi lâu hoặc tự khắc phục được xe; cần rút ngắn thời gian thợ xuất phát.")
                        .metric(String.format("%d ca (%.1f%% ca hủy)", byCustomer, custPct))
                        .build());
            }
        } else if (ops.getCancellationRate() > 20.0) {
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Tỷ lệ hủy cuốc còn ở mức đáng chú ý")
                    .description("Cần kiểm tra sâu các lý do hủy chính từ cả phía Gara và khách hàng.")
                    .metric(String.format("%.1f%% (%d ca)", ops.getCancellationRate(), cancelled))
                    .build());
        }

        if (ops.getFunnel() != null && ops.getFunnel().getAccepted() > ops.getFunnel().getArrived()) {
            long dropOnRoute = ops.getFunnel().getAccepted() - ops.getFunnel().getArrived();
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Hao hụt trong quá trình thợ di chuyển")
                    .description("Có phát sinh trường hợp hủy cuốc sau khi gara đã chấp nhận điều phối.")
                    .metric(dropOnRoute + " ca thất thoát")
                    .build());
        }

        List<AiAnalyticsInsightResponse.AiActionRecommendation> recs = new ArrayList<>();
        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-OP-01")
                .title("Tối ưu hóa bán kính quét điều phối tự động")
                .priority(arrivalMin > 25 ? "URGENT" : "OPTIMIZATION")
                .category("DISPATCH")
                .problemStatement("Khoảng cách tiếp cận trung bình ảnh hưởng trực tiếp đến thời gian chờ của khách và tỷ lệ hủy đơn.")
                .proposedAction("Điều chỉnh thuật toán ưu tiên các gara trong bán kính 3-5km tại các quận nội thành vào giờ cao điểm.")
                .expectedImpact("Rút ngắn 3-5 phút thời gian di chuyển và giảm 12% tỷ lệ khách hủy do chờ lâu.")
                .build());

        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-OP-02")
                .title("Tăng cường cảnh báo thợ xuất phát trễ")
                .priority("OPTIMIZATION")
                .category("RESPONSE_SPEED")
                .problemStatement("Một số thợ nhận đơn nhưng chậm cập nhật trạng thái 'Đang di chuyển' (en_route).")
                .proposedAction("Kích hoạt push notification nhắc nhở tự động sau 3 phút nếu thợ chưa bấm xuất phát.")
                .expectedImpact("Nâng cao tính kỷ luật của đội ngũ và khách hàng an tâm theo dõi GPS trực tiếp.")
                .build());

        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-OP-03")
                .title("Thiết lập cơ chế thưởng nóng cho đơn hoàn thành nhanh")
                .priority("STRATEGIC")
                .category("COVERAGE")
                .problemStatement("Cần động lực khuyến khích các thợ cứu hộ nhận đơn vào buổi tối và thời tiết xấu.")
                .proposedAction("Ban hành chính sách cộng thêm điểm uy tín hoặc thưởng 10.000đ/ca cho cuốc tiếp cận dưới 12 phút.")
                .expectedImpact("Tăng 20% tỷ lệ nhận đơn tức thì trong các khung giờ khó.")
                .build());

        return AiAnalyticsInsightResponse.builder()
                .executiveSummary(summary)
                .overallHealthStatus(healthStatus)
                .healthScore(Math.round(healthScore * 10.0) / 10.0)
                .highlights(highlights)
                .bottlenecks(bottlenecks)
                .recommendations(recs)
                .build();
    }

    @Override
    public AiAnalyticsInsightResponse getFinancialAiInsights(String range, String from, String to, boolean forceRefresh) {
        String cacheKey = "FINANCE:" + (range != null ? range : "7_DAYS") + ":" + (from != null ? from : "") + ":" + (to != null ? to : "");

        if (!forceRefresh) {
            CacheItem cached = cache.get(cacheKey);
            if (cached != null && (System.currentTimeMillis() - cached.timestamp()) < CACHE_TTL_MS) {
                log.info("Lấy AI insights Trục 2 từ Cache (key={})", cacheKey);
                AiAnalyticsInsightResponse res = cached.data();
                sanitizeFinancialInsights(res);
                res.setFromCache(true);
                return res;
            }
        }

        // 1. Lấy dữ liệu phân tích tài chính & doanh thu thực tế
        FinancialAnalyticsResponse finData = adminAnalyticsService.getFinancialAnalytics(range, from, to);

        // 2. Thử gọi Gemini AI phân tích
        AiAnalyticsInsightResponse response = null;
        if (geminiApiKeyProvider.hasKeys()) {
            try {
                response = geminiApiKeyProvider.executeWithFailover(activeKey -> callGeminiForFinancialInsights(activeKey, finData, range));
            } catch (Exception ex) {
                log.warn("Gọi Gemini AI phân tích Trục 2 thất bại (sẽ kích hoạt heuristic fallback): {}", ex.getMessage());
            }
        }

        // 3. Fallback Heuristic Rule-based nếu Gemini lỗi hoặc chưa có key
        if (response == null) {
            response = buildFallbackFinancialInsights(finData, range);
        }
        sanitizeFinancialInsights(response);
        limitInsightItems(response);
        applyHealth(response, computeFinancialHealthScore(finData), DEFAULT_EXCELLENT_THRESHOLD);

        // 4. Luôn tính toán danh sách cảnh báo gara có vấn đề ví (nợ tiền sàn, số dư không đủ nhận đơn)
        List<AiAnalyticsInsightResponse.GarageFinancialAlert> financialAlerts = buildGarageFinancialAlerts();
        response.setGarageFinancialAlerts(financialAlerts);

        response.setPillar("FINANCE");
        response.setTimeRange(range != null ? range : "7_DAYS");
        response.setGeneratedAt(OffsetDateTime.now().toString());
        response.setFromCache(false);

        // Lưu cache
        cache.put(cacheKey, new CacheItem(response, System.currentTimeMillis()));

        return response;
    }

    /**
     * Gửi dữ liệu tài chính sang Gemini Generative Language API với định dạng JSON schema yêu cầu.
     */
    private AiAnalyticsInsightResponse callGeminiForFinancialInsights(String activeKey, FinancialAnalyticsResponse fin, String range) throws Exception {
        String dataJson = objectMapper.writeValueAsString(fin);

        String prompt = """
            Bạn là một Giám đốc Tài chính Cấp cao (CFO / Financial Analytics Director) chuyên gia về tài chính nền tảng kinh tế chia sẻ (Platform/Marketplace Economy) và dịch vụ cứu hộ giao thông.
            Dưới đây là số liệu phân tích Trục 2: Tài chính, Dòng tiền & Doanh thu Sàn trong kỳ (%s):
            
            %s
            
            Hãy đóng vai trò chuyên gia CFO, phân tích chuyên sâu dữ liệu trên và đưa ra đánh giá cùng đề xuất hành động tối ưu dòng tiền và tăng trưởng doanh thu.
            BẮT BUỘC TRẢ VỀ ĐÚNG ĐỊNH DẠNG JSON với cấu trúc sau:
            {
              "executiveSummary": "Tối đa 2 câu tóm tắt cốt lõi tình hình tổng doanh số, doanh thu hoa hồng sàn SRAS thực thu, giá trị đơn trung bình và cơ cấu thanh toán đối soát qua ví.",
              "overallHealthStatus": "EXCELLENT" (nếu doanh số và hoa hồng sàn tăng trưởng tốt, đối soát ổn định) hoặc "STABLE" hoặc "WARNING" hoặc "CRITICAL",
              "healthScore": điểm số từ 0.0 đến 100.0,
              "highlights": [
                {
                  "title": "Tiêu đề điểm sáng tài chính",
                  "description": "Mô tả chi tiết điểm tích cực về doanh thu/dòng tiền",
                  "metric": "Số liệu đo lường cụ thể (ví dụ: '21.130.335 đ doanh số', '15.0%% hoa hồng thực thu')"
                }
              ],
              "bottlenecks": [
                {
                  "title": "Tiêu đề rủi ro/vấn đề tài chính thực tế",
                  "description": "Mô tả rủi ro nợ đọng hoa hồng nếu ví tín dụng Gara bị âm, hoặc nguồn thu kéo xe/phụ tùng chưa khai thác tốt",
                  "metric": "Số liệu chứng minh (ví dụ: '0 đ kéo xe', 'phí phụ tùng dưới 5%%')"
                }
              ],
              "recommendations": [
                {
                  "id": "REC-FIN-01",
                  "title": "Tiêu đề hành động tài chính ngắn gọn",
                  "priority": "URGENT" (🔴 khẩn cấp trong 24h) hoặc "OPTIMIZATION" (🟡 tối ưu chính sách/chiết khấu) hoặc "STRATEGIC" (🟢 chiến lược tăng trưởng doanh số),
                  "category": "CASH_FLOW" hoặc "PRICING" hoặc "COMMISSION" hoặc "WALLET",
                  "problemStatement": "Chỉ rõ rủi ro/cơ hội tài chính phát hiện từ số liệu",
                  "proposedAction": "Hành động thực thi cụ thể cần làm",
                  "expectedImpact": "Tác động định lượng kỳ vọng đạt được"
                }
              ]
            }
            Lưu ý nghiệp vụ nền tảng:
            - Phân tích sát đúng số liệu thực tế được cung cấp, đơn vị tiền tệ VNĐ.
            - TUYỆT ĐỐI KHÔNG phân tích, không phán xét và KHÔNG đưa ra bất kỳ cảnh báo rủi ro nào về việc khách thanh toán tiền mặt (như "Rủi ro đọng dòng tiền tiền mặt", "chậm nộp hoa hồng cấn trừ", v.v.). Hệ thống SRAS đã có cơ chế tự động cấn trừ hoa hồng sàn qua Ví Tín Dụng và Ví Tiền Mặt của Gara đối tác. Tiền mặt là hoàn toàn bình thường, hợp lệ và an toàn.
            - Chỉ phân tích các khía cạnh doanh thu thực tế: tổng doanh số GMV, hoa hồng thực thu, dịch vụ kéo xe chưa phát sinh, tỷ lệ phí phụ tùng.
            - Trả về JSON thuần túy, không có markdown bọc ngoài hay chú thích thừa.
            """.formatted(range, dataJson) + CONCISE_RULES;

        String aiText = callGeminiContent(activeKey, prompt);
        log.info("Gemini AI phân tích Trục 2 (Tài chính) thành công (length={})", aiText.length());

        AiAnalyticsInsightResponse parsed = objectMapper.readValue(aiText, AiAnalyticsInsightResponse.class);
        sanitizeFinancialInsights(parsed);
        return parsed;
    }

    /**
     * Loại bỏ triệt để mọi nội dung tiêu cực về thanh toán tiền mặt và từ viết tắt SLA do AI tự suy diễn
     */
    private String removeSla(String text) {
        if (text == null) return null;
        return text.replaceAll("(?i)\\bSLA\\b", "tiêu chuẩn vận hành");
    }

    private void sanitizeAiInsight(AiAnalyticsInsightResponse res) {
        if (res == null) return;
        res.setExecutiveSummary(removeSla(res.getExecutiveSummary()));
        if (res.getHighlights() != null) {
            for (var item : res.getHighlights()) {
                item.setTitle(removeSla(item.getTitle()));
                item.setDescription(removeSla(item.getDescription()));
                item.setMetric(removeSla(item.getMetric()));
            }
        }
        if (res.getBottlenecks() != null) {
            for (var item : res.getBottlenecks()) {
                item.setTitle(removeSla(item.getTitle()));
                item.setDescription(removeSla(item.getDescription()));
                item.setMetric(removeSla(item.getMetric()));
            }
        }
        if (res.getRecommendations() != null) {
            for (var item : res.getRecommendations()) {
                item.setTitle(removeSla(item.getTitle()));
                item.setProblemStatement(removeSla(item.getProblemStatement()));
                item.setProposedAction(removeSla(item.getProposedAction()));
                item.setExpectedImpact(removeSla(item.getExpectedImpact()));
            }
        }
        if (res.getGarageActionAlerts() != null) {
            for (var alert : res.getGarageActionAlerts()) {
                alert.setIssueSummary(removeSla(alert.getIssueSummary()));
                alert.setAiDraftNotificationTitle(removeSla(alert.getAiDraftNotificationTitle()));
                alert.setAiDraftNotificationBody(removeSla(alert.getAiDraftNotificationBody()));
            }
        }
    }

    private void sanitizeFinancialInsights(AiAnalyticsInsightResponse res) {
        if (res == null) return;
        sanitizeAiInsight(res);
        if (res.getBottlenecks() != null) {
            res.getBottlenecks().removeIf(b -> {
                String t = (b.getTitle() != null ? b.getTitle().toLowerCase() : "");
                String d = (b.getDescription() != null ? b.getDescription().toLowerCase() : "");
                return t.contains("tiền mặt") || t.contains("đọng dòng tiền") || t.contains("chậm nộp hoa hồng")
                        || d.contains("tiền mặt") || d.contains("đọng dòng tiền") || d.contains("chậm nộp hoa hồng")
                        || t.contains("cashless") || d.contains("thanh toán không tiền mặt");
            });
            if (res.getBottlenecks().isEmpty()) {
                res.getBottlenecks().add(AiAnalyticsInsightResponse.InsightItem.builder()
                        .title("Dịch vụ kéo xe chưa đóng góp doanh thu")
                        .description("Các ca cứu hộ chủ yếu xử lý tại chỗ, chưa khai thác được nguồn thu từ dịch vụ kéo xe chuyên dụng.")
                        .metric("0 đ kéo xe")
                        .build());
            }
        }
    }

    /**
     * Fallback Heuristic Rule-based Engine cho Trục Tài chính khi Gemini ngoại tuyến hoặc rate-limit.
     */
    private AiAnalyticsInsightResponse buildFallbackFinancialInsights(FinancialAnalyticsResponse fin, String range) {
        NumberFormat fmt = NumberFormat.getInstance(new Locale("vi", "VN"));
        long gmv = fin.getTotalGmv();
        long commission = fin.getTotalCommission();
        long aov = fin.getAvgOrderValue();
        double commRate = fin.getEffectiveCommissionRate();
        double cashlessRate = fin.getPaymentBreakdown() != null ? fin.getPaymentBreakdown().getCashlessRate() : 0.0;

        double healthScore = computeFinancialHealthScore(fin);
        String healthStatus = healthStatusOf(healthScore, DEFAULT_EXCELLENT_THRESHOLD);

        String summary = String.format(
                "Trong kỳ (%s), tổng doanh số giao dịch đạt %s đ từ %d đơn cứu hộ hoàn thành (trung bình %s đ/đơn). " +
                "Doanh thu hoa hồng sàn SRAS thực thu đạt %s đ (tỷ lệ hoa hồng trung bình %.1f%%). Cơ cấu thanh toán phân bổ %.1f%% chuyển khoản và %.1f%% tiền mặt (được cấn trừ hoa hồng tự động qua ví Gara).",
                range, fmt.format(gmv), fin.getCompletedOrderCount(), fmt.format(aov), fmt.format(commission), commRate, cashlessRate, 100.0 - cashlessRate
        );

        List<AiAnalyticsInsightResponse.InsightItem> highlights = new ArrayList<>();
        highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                .title("Doanh thu hoa hồng sàn thực thu ổn định")
                .description("Dòng tiền hoa hồng sàn được ghi nhận và cấn trừ đầy đủ từ các ca cứu hộ hoàn tất.")
                .metric(fmt.format(commission) + " đ (" + String.format("%.1f%%", commRate) + ")")
                .build());

        highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                .title("Cơ cấu thanh toán linh hoạt và tự động đối soát")
                .description("Hệ thống hỗ trợ cả Chuyển khoản VietQR/PayOS lẫn Tiền mặt đối soát cấn trừ qua ví tín dụng của Gara.")
                .metric(String.format("CK: %.1f%% | TM: %.1f%%", cashlessRate, 100.0 - cashlessRate))
                .build());

        List<AiAnalyticsInsightResponse.InsightItem> bottlenecks = new ArrayList<>();
        if (fin.getFeeBreakdown() != null && fin.getFeeBreakdown().getTowingFee() == 0 && gmv > 0) {
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Dịch vụ kéo xe chưa đóng góp doanh thu")
                    .description("Các ca cứu hộ chủ yếu xử lý tại chỗ, chưa khai thác được nguồn thu từ kéo xe chuyên dụng.")
                    .metric("0 đ kéo xe")
                    .build());
        }

        List<AiAnalyticsInsightResponse.AiActionRecommendation> recs = new ArrayList<>();
        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-FIN-01")
                .title("Duy trì số dư an toàn trong Ví Tín Dụng của Gara")
                .priority("OPTIMIZATION")
                .category("WALLET")
                .problemStatement("Khi khách trả tiền mặt, sàn tự động cấn trừ hoa hồng từ Ví Tín Dụng của Gara; cần tránh để số dư ví âm quá lâu.")
                .proposedAction("Nhắc nhở push notification tự động khi Ví Tín Dụng còn dưới 500.000 đ (mức tối thiểu nhận đơn) để Gara chủ động nạp thêm, bảo đảm quyền nhận đơn liên tục.")
                .expectedImpact("Dòng tiền hoa hồng sàn luôn được bảo toàn 100% và Gara không bị gián đoạn nhận khách.")
                .build());

        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-FIN-02")
                .title("Đẩy mạnh gói cứu hộ kết hợp kéo xe và thay thế phụ tùng")
                .priority("STRATEGIC")
                .category("PRICING")
                .problemStatement("Doanh thu hiện tại chủ yếu phụ thuộc vào phí cứu hộ cơ bản, giá trị trung bình đơn còn dư địa nâng cao.")
                .proposedAction("Chuẩn hóa bảng giá phụ tùng thay thế nhanh (bình ắc quy, săm lốp) có niêm yết rõ ràng để khách an tâm mua sắm.")
                .expectedImpact("Tăng 25% giá trị đơn hàng trung bình và bổ sung nguồn thu hoa hồng từ dịch vụ sửa chữa.")
                .build());

        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-FIN-03")
                .title("Tối ưu hóa tiện ích thanh toán đa kênh cho khách hàng")
                .priority("EXPERIENCE")
                .category("PAYMENT")
                .problemStatement("Khách hàng khi gặp sự cố trên đường có nhu cầu linh hoạt giữa tiền mặt và chuyển khoản QR PayOS.")
                .proposedAction("Trang bị sẵn mã QR PayOS động trên ứng dụng kỹ thuật viên để khách dễ dàng thanh toán khi không mang đủ tiền mặt.")
                .expectedImpact("Nâng cao trải nghiệm khách hàng, giảm thiểu thời gian chờ đổi tiền lẻ hoặc tìm cây ATM.")
                .build());

        return AiAnalyticsInsightResponse.builder()
                .executiveSummary(summary)
                .overallHealthStatus(healthStatus)
                .healthScore(Math.round(healthScore * 10.0) / 10.0)
                .highlights(highlights)
                .bottlenecks(bottlenecks)
                .recommendations(recs)
                .build();
    }

    @Override
    public AiAnalyticsInsightResponse getIncidentAiInsights(String range, String from, String to, boolean forceRefresh) {
        String cacheKey = "INCIDENTS_V5:" + (range != null ? range : "7_DAYS") + ":" + (from != null ? from : "") + ":" + (to != null ? to : "");

        if (!forceRefresh) {
            CacheItem cached = cache.get(cacheKey);
            if (cached != null && (System.currentTimeMillis() - cached.timestamp()) < CACHE_TTL_MS) {
                log.info("Lấy AI insights Trục 3 từ Cache (key={})", cacheKey);
                AiAnalyticsInsightResponse res = cached.data();
                sanitizeAiInsight(res);
                res.setFromCache(true);
                return res;
            }
        }

        // 1. Lấy dữ liệu phân tích tuyến đường sự cố, dịch vụ & phụ tùng thực tế
        IncidentAnalyticsResponse incData = adminAnalyticsService.getIncidentAnalytics(range, from, to);

        // 2. Chạy động cơ đối chiếu Cung - Cầu tồn kho để sinh danh sách Gara cần nhập thêm phụ tùng
        List<AiAnalyticsInsightResponse.GarageRestockAlert> restockAlerts = buildGarageRestockAlerts(incData, range, from, to);

        // 3. Thử gọi Gemini AI phân tích chuyên sâu nhu cầu phụ tùng & đề xuất nhập kho
        AiAnalyticsInsightResponse response = null;
        if (geminiApiKeyProvider.hasKeys()) {
            try {
                response = geminiApiKeyProvider.executeWithFailover(activeKey ->
                        callGeminiForIncidentInsights(activeKey, incData, restockAlerts, range));
            } catch (Exception ex) {
                log.warn("Gọi Gemini AI phân tích Trục 3 thất bại (sẽ kích hoạt heuristic fallback): {}", ex.getMessage());
            }
        }

        // 4. Fallback Heuristic Rule-based nếu Gemini lỗi hoặc chưa có key
        if (response == null) {
            response = buildFallbackIncidentInsights(incData, restockAlerts, range);
        }
        limitInsightItems(response);
        applyHealth(response, computeIncidentHealthScore(incData, restockAlerts), INCIDENT_EXCELLENT_THRESHOLD);

        response.setGarageRestockAlerts(restockAlerts);
        response.setPillar("INCIDENTS");
        response.setTimeRange(range != null ? range : "7_DAYS");
        response.setGeneratedAt(OffsetDateTime.now().toString());
        response.setFromCache(false);

        // Lưu cache
        cache.put(cacheKey, new CacheItem(response, System.currentTimeMillis()));

        return response;
    }

    /**
     * Gửi dữ liệu tuyến đường sự cố, dịch vụ/phụ tùng tiêu hao và cảnh báo tồn kho sang Gemini AI.
     */
    private AiAnalyticsInsightResponse callGeminiForIncidentInsights(
            String activeKey,
            IncidentAnalyticsResponse inc,
            List<AiAnalyticsInsightResponse.GarageRestockAlert> restockAlerts,
            String range
    ) throws Exception {
        Map<String, Object> compactPayload = new LinkedHashMap<>();
        compactPayload.put("totalIncidents", inc.getTotalIncidents());
        compactPayload.put("vehicleBreakdown", inc.getVehicleBreakdown());
        compactPayload.put("resolutionBreakdown", inc.getResolutionBreakdown());
        compactPayload.put("topRoutes", inc.getTopRoutes() != null ? inc.getTopRoutes() : List.of());
        compactPayload.put("topUsedParts", inc.getTopUsedParts() != null ? inc.getTopUsedParts() : List.of());
        compactPayload.put("topUsedServices", inc.getTopUsedServices() != null ? inc.getTopUsedServices() : List.of());
        compactPayload.put("inventoryRiskSummary", inc.getInventoryRiskSummary());

        // Tóm tắt gọn danh sách gara đang thiếu/sắp hết phụ tùng để tối ưu token
        List<Map<String, Object>> compactAlerts = restockAlerts.stream().limit(10).map(a -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("garageName", a.getGarageName());
            m.put("address", a.getAddress());
            m.put("urgencyLevel", a.getUrgencyLevel());
            m.put("issueSummary", a.getIssueSummary());
            m.put("suggestedParts", a.getSuggestedParts() == null ? List.of() : a.getSuggestedParts().stream().map(p -> Map.of(
                    "partName", p.getPartName(),
                    "availableQty", p.getAvailableQty(),
                    "minStockQty", p.getMinStockQty(),
                    "usedInPeriod", p.getUsedInPeriod(),
                    "platformDemandQty", p.getPlatformDemandQty(),
                    "suggestedImportQty", p.getSuggestedImportQty(),
                    "urgencyLevel", p.getUrgencyLevel()
            )).toList());
            return m;
        }).toList();
        compactPayload.put("garageRestockAlertsSummary", compactAlerts);

        String dataJson = objectMapper.writeValueAsString(compactPayload);

        String prompt = """
            Bạn là Chuyên gia Chuỗi Cung Ứng Phụ Tùng & Phân Tích Dữ Liệu Cứu Hộ Giao Thông (Automotive Spare Parts Supply Chain & Roadside Analytics Expert) của nền tảng SRAS.
            Dưới đây là số liệu thực tế Trục 3 (Tuyến đường hay gặp sự cố nhất, Dịch vụ & Phụ tùng sử dụng nhiều nhất, và Đối chiếu tồn kho tại các Gara) trong kỳ (%s):

            %s

            Hãy phân tích mối liên hệ giữa các tuyến đường hay xảy ra sự cố, các loại dịch vụ/phụ tùng tiêu hao mạnh nhất, và tình trạng tồn kho thực tế của các Gara.
            Mục tiêu cốt lõi: Gợi ý rõ ràng cho Ban Quản Trị và các Gara **loại phụ tùng nào nên được nhập thêm nhiều để tránh thiếu/hết hàng**.
            BẮT BUỘC TRẢ VỀ ĐÚNG ĐỊNH DẠNG JSON thuần túy với cấu trúc sau:
            {
              "executiveSummary": "Tối đa 2 câu tóm tắt: tuyến đường nóng nhất, nhóm dịch vụ & phụ tùng tiêu thụ mạnh nhất, và cảnh báo nguy cơ thiếu hụt phụ tùng cần ưu tiên nhập kho ngay.",
              "overallHealthStatus": "EXCELLENT" (tồn kho dồi dào, không có gara cạn hàng hot) hoặc "STABLE" hoặc "WARNING" (có một số gara sắp hết phụ tùng hot) hoặc "CRITICAL" (nhiều mã phụ tùng bán chạy đã hết hàng),
              "healthScore": điểm sẵn sàng vật tư & đáp ứng tuyến đường từ 0.0 đến 100.0,
              "highlights": [
                {
                  "title": "Tiêu đề điểm sáng về đáp ứng dịch vụ / nguồn hàng",
                  "description": "Mô tả cụ thể dựa trên dữ liệu thực tế",
                  "metric": "Số liệu đo lường cụ thể (VD: '18 cái xuất dùng', '85%% xử lý tại chỗ')"
                }
              ],
              "bottlenecks": [
                {
                  "title": "Tiêu đề nguy cơ thiếu hàng / tuyến đường áp lực cao",
                  "description": "Chỉ rõ tuyến đường nào gây tiêu hao phụ tùng nào mạnh và gara nào đang cạn tồn kho",
                  "metric": "Số liệu chứng minh cụ thể (VD: '3 gara hết hàng', '12 ca trên Đường Nguyễn Văn Linh')"
                }
              ],
              "recommendations": [
                {
                  "id": "REC-PART-01",
                  "title": "Tiêu đề gợi ý nhập kho / tối ưu phụ tùng cụ thể",
                  "priority": "URGENT" (khẩn cấp nhập ngay trong 24-48h) hoặc "OPTIMIZATION" (tăng định mức tồn kho) hoặc "STRATEGIC" (kế hoạch dự trữ dài hạn),
                  "category": "RESTOCK_URGENT" hoặc "ROUTE_DEMAND" hoặc "SERVICE_MIX" hoặc "INVENTORY_PLANNING",
                  "problemStatement": "Chỉ rõ phụ tùng/dịch vụ nào đang tăng mạnh trên tuyến đường nào nhưng kho gara đang mỏng hoặc cạn",
                  "proposedAction": "Gợi ý cụ thể loại phụ tùng nên nhập nhiều hơn, số lượng/định mức nên duy trì cho các gara quanh khu vực nóng",
                  "expectedImpact": "Tác động kỳ vọng: giảm tỷ lệ từ chối đơn do hết phụ tùng, rút ngắn thời gian sửa chữa tại chỗ"
                }
              ]
            }
            Lưu ý:
            - Chỉ dựa trên số liệu thực tế được cung cấp, KHÔNG bịa tên tuyến đường hay tên phụ tùng không có trong dữ liệu.
            - Đưa ra tối đa 3 highlights, 3 bottlenecks và 3 recommendations thực chiến, tập trung mạnh vào gợi ý nhập phụ tùng tránh hết hàng.
            - Trả về JSON thuần túy, không có markdown bọc ngoài (không dùng ```json) hay lời giải thích thêm.
            """.formatted(range, dataJson) + CONCISE_RULES;

        String aiText = callGeminiContent(activeKey, prompt);
        log.info("Gemini AI phân tích Trục 3 (Tuyến đường, Dịch vụ & Gợi ý nhập Phụ tùng) thành công (length={})", aiText.length());

        return objectMapper.readValue(aiText, AiAnalyticsInsightResponse.class);
    }

    /**
     * Xây dựng danh sách Gara gần các vị trí hay cứu hộ nhất (sắp xếp từ gần nhất đến ít gần nhất),
     * CHỈ liệt kê các phụ tùng mà các đơn cứu hộ hay sử dụng nhất trong kỳ (KHÔNG hiện phụ tùng tồn=0 nhưng không ai dùng)
     * để Admin gửi thông báo nhắc chủ Gara chuẩn bị đủ / dự trữ sẵn hàng cho cứu hộ.
     */
    private List<AiAnalyticsInsightResponse.GarageRestockAlert> buildGarageRestockAlerts(
            IncidentAnalyticsResponse inc,
            String range,
            String from,
            String to
    ) {
        // 1. Chỉ lấy các phụ tùng THỰC SỰ được các đơn cứu hộ sử dụng nhiều nhất trong kỳ (totalQuantityUsed > 0)
        List<IncidentAnalyticsResponse.PartUsageStat> topUsedParts = inc.getTopUsedParts() == null
                ? List.of()
                : inc.getTopUsedParts().stream()
                        .filter(p -> p.getTotalQuantityUsed() > 0)
                        .limit(6)
                        .toList();

        if (topUsedParts.isEmpty()) {
            return List.of();
        }

        OffsetDateTime[] dateRange = resolveDateRangeForInsights(range, from, to);
        OffsetDateTime fromDt = dateRange[0];
        OffsetDateTime toDt = dateRange[1];

        List<Garage> approvedGarages = garageRepository.findByStatusAndIsDeletedFalseWithOwner(GarageStatus.APPROVED);
        if (approvedGarages.isEmpty()) {
            return List.of();
        }

        // Lấy ảnh đại diện / ảnh mặt tiền Gara (ưu tiên GARAGE_PHOTO, fallback sang avatar chủ gara)
        List<Long> garageIds = approvedGarages.stream().map(Garage::getId).toList();
        Map<Long, String> garagePhotoMap = new HashMap<>();
        for (Object[] row : garageDocumentRepository.findGaragePhotoUrlsByGarageIds(garageIds)) {
            if (row != null && row.length >= 2 && row[0] != null && row[1] != null) {
                Long gId = ((Number) row[0]).longValue();
                String url = String.valueOf(row[1]).trim();
                if (!url.isEmpty()) {
                    garagePhotoMap.putIfAbsent(gId, url);
                }
            }
        }

        // Lấy trạng thái bật/tắt dịch vụ của từng Gara (garage_service_prices)
        Map<Long, Map<Long, GarageServicePrice>> servicePriceByGarage = new HashMap<>();
        Map<Long, Map<String, GarageServicePrice>> servicePriceByGarageAndName = new HashMap<>();
        for (GarageServicePrice gsp : garageServicePriceRepository.findAllWithGarageAndService()) {
            if (gsp.getGarage() == null || gsp.getService() == null) continue;
            Long gId = gsp.getGarage().getId();
            Long sId = gsp.getService().getId();
            servicePriceByGarage.computeIfAbsent(gId, k -> new HashMap<>()).put(sId, gsp);
            if (gsp.getService().getName() != null && !gsp.getService().getName().isBlank()) {
                servicePriceByGarageAndName
                        .computeIfAbsent(gId, k -> new HashMap<>())
                        .putIfAbsent(gsp.getService().getName().trim().toLowerCase(Locale.ROOT), gsp);
            }
        }

        // Lấy tồn kho hiện tại của từng Gara để đối chiếu (biết gara đó đang còn bao nhiêu của các món hot)
        List<GarageInventoryItem> allInv = garageInventoryItemRepository.findAllActiveWithGarageAndService().stream()
                .filter(gi -> gi.getGarage() != null
                        && !Boolean.TRUE.equals(gi.getGarage().getIsDeleted())
                        && gi.getGarage().getStatus() == GarageStatus.APPROVED
                        && !Boolean.FALSE.equals(gi.getIsActive()))
                .toList();

        Map<Long, Map<String, GarageInventoryItem>> invByGarageAndKey = new HashMap<>();
        for (GarageInventoryItem gi : allInv) {
            Long gId = gi.getGarage().getId();
            Long svcId = gi.getService() != null ? gi.getService().getId() : null;
            Map<String, GarageInventoryItem> gMap = invByGarageAndKey.computeIfAbsent(gId, k -> new HashMap<>());
            if (svcId != null) {
                gMap.putIfAbsent("SVC:" + svcId, gi);
            }
            if (gi.getName() != null && !gi.getName().isBlank()) {
                gMap.putIfAbsent("NAME:" + gi.getName().trim().toLowerCase(Locale.ROOT), gi);
            }
        }

        // Tính lượng tiêu thụ riêng tại từng Gara cho các món hot
        List<RescueRequestItem> approvedItems = rescueRequestItemRepository.findApprovedItemsInDateRange(fromDt, toDt);
        Map<Long, Map<String, Long>> garageDemandByKey = new HashMap<>();
        for (RescueRequestItem item : approvedItems) {
            if (item == null || item.getRequest() == null || item.getRequest().getGarage() == null) continue;
            com.sras.backend.entity.Service svc = item.getService();
            String itemName = item.getNameSnapshot() != null ? item.getNameSnapshot().trim() : (svc != null ? svc.getName() : "");
            boolean isPart = item.getInventoryItem() != null
                    || (svc != null && svc.getItemType() == InventoryItemType.PART)
                    || (inventoryService != null && inventoryService.isPhysicalPart(svc, itemName));
            if (!isPart) continue;

            long qty = item.getQuantity() != null && item.getQuantity() > 0 ? item.getQuantity() : 1L;
            String key = partMatchKey(svc != null ? svc.getId() : null, svc != null ? svc.getName() : itemName);
            Long gId = item.getRequest().getGarage().getId();
            garageDemandByKey.computeIfAbsent(gId, k -> new HashMap<>()).merge(key, qty, Long::sum);
        }

        // 2. Lấy các vị trí / tuyến đường hay xảy ra cứu hộ nhất có tọa độ GPS thật (ưu tiên Top 3 tuyến nóng nhất)
        List<IncidentAnalyticsResponse.RouteHotspotStat> hotspotRoutesWithCoords = inc.getTopRoutes() == null
                ? List.of()
                : inc.getTopRoutes().stream()
                        .filter(r -> r.getCenterLat() != null && r.getCenterLng() != null)
                        .limit(3)
                        .toList();

        IncidentAnalyticsResponse.RouteHotspotStat fallbackTopRoute =
                (inc.getTopRoutes() != null && !inc.getTopRoutes().isEmpty()) ? inc.getTopRoutes().get(0) : null;

        List<AiAnalyticsInsightResponse.GarageRestockAlert> alerts = new ArrayList<>();

        for (Garage g : approvedGarages) {
            // Tính khoảng cách từ Gara tới tuyến đường hay xảy ra cứu hộ gần nhất trong Top 3 tuyến nóng
            Double minDistKm = null;
            IncidentAnalyticsResponse.RouteHotspotStat nearestRoute = fallbackTopRoute;

            if (g.getLat() != null && g.getLng() != null && !hotspotRoutesWithCoords.isEmpty()) {
                for (IncidentAnalyticsResponse.RouteHotspotStat r : hotspotRoutesWithCoords) {
                    double d = haversineKm(g.getLat(), g.getLng(), r.getCenterLat(), r.getCenterLng());
                    if (minDistKm == null || d < minDistKm) {
                        minDistKm = d;
                        nearestRoute = r;
                    }
                }
            }

            Double roundedDist = minDistKm != null ? Math.round(minDistKm * 10.0) / 10.0 : null;
            String nearestName = nearestRoute != null ? nearestRoute.getRouteName() : "Khu vực cứu hộ trọng điểm";
            long nearestIncidents = nearestRoute != null ? nearestRoute.getIncidentCount() : inc.getTotalIncidents();

            Map<String, GarageInventoryItem> gInvMap = invByGarageAndKey.getOrDefault(g.getId(), Map.of());
            Map<Long, GarageServicePrice> gPriceMap = servicePriceByGarage.getOrDefault(g.getId(), Map.of());
            Map<String, GarageServicePrice> gPriceByNameMap = servicePriceByGarageAndName.getOrDefault(g.getId(), Map.of());
            Map<String, Long> gDemandMap = garageDemandByKey.getOrDefault(g.getId(), Map.of());

            // 3. Đối chiếu từng phụ tùng cứu hộ hay dùng nhất với trạng thái Bật/Tắt & tồn kho hiện tại của Gara này
            List<AiAnalyticsInsightResponse.RestockPartSuggestion> suggestions = new ArrayList<>();
            long needPrepareCount = 0;
            int enabledCount = 0;
            int disabledCount = 0;

            for (IncidentAnalyticsResponse.PartUsageStat hotPart : topUsedParts) {
                String svcKey = hotPart.getServiceId() != null ? "SVC:" + hotPart.getServiceId() : null;
                String nameLower = hotPart.getPartName() != null ? hotPart.getPartName().trim().toLowerCase(Locale.ROOT) : "";
                String nameKey = "NAME:" + nameLower;

                GarageInventoryItem gi = svcKey != null ? gInvMap.get(svcKey) : null;
                if (gi == null) {
                    gi = gInvMap.get(nameKey);
                }

                GarageServicePrice gp = hotPart.getServiceId() != null ? gPriceMap.get(hotPart.getServiceId()) : null;
                if (gp == null && !nameLower.isEmpty()) {
                    gp = gPriceByNameMap.get(nameLower);
                }

                // Kiểm tra chính xác Gara có đang BẬT dịch vụ/phụ tùng này hay không
                boolean serviceEnabled = gp != null
                        ? Boolean.TRUE.equals(gp.getIsActive())
                        : (gi != null && Boolean.TRUE.equals(gi.getIsActive()));
                if (serviceEnabled) {
                    enabledCount++;
                } else {
                    disabledCount++;
                }

                boolean inInv = gi != null;
                int onHand = gi != null && gi.getOnHandQty() != null ? gi.getOnHandQty() : 0;
                int reserved = gi != null && gi.getReservedQty() != null ? gi.getReservedQty() : 0;
                int avail = gi != null ? gi.getAvailableQty() : 0;
                int minStock = gi != null && gi.getMinStockQty() != null && gi.getMinStockQty() > 0 ? gi.getMinStockQty() : 3;

                String demandKey = partMatchKey(hotPart.getServiceId(), hotPart.getPartName());
                long usedAtGarage = gDemandMap.getOrDefault(demandKey, 0L);

                // Mục tiêu dự trữ tối thiểu theo nhu cầu cứu hộ thực tế trong kỳ
                int targetReserve = Math.max(minStock + 2, (int) Math.ceil(hotPart.getTotalQuantityUsed() * 1.5));
                int suggestedQty = avail < targetReserve
                        ? Math.max(3, targetReserve - avail)
                        : Math.max(2, (int) Math.ceil(hotPart.getTotalQuantityUsed() * 0.5));

                String partUrgency;
                String reason;
                if (!serviceEnabled) {
                    partUrgency = "CRITICAL";
                    needPrepareCount++;
                    reason = String.format("Dịch vụ/phụ tùng này hay xảy ra cứu hộ (%d %s / %d đơn) nhưng gara chưa bật",
                            hotPart.getTotalQuantityUsed(), hotPart.getUnitLabel(), hotPart.getUsageOrdersCount());
                } else if (avail <= minStock) {
                    partUrgency = avail <= 0 ? "CRITICAL" : "HIGH";
                    needPrepareCount++;
                    reason = String.format("Hay được cứu hộ (%d %s / %d đơn), tồn kho gara còn %d %s — cần duy trì nguồn hàng",
                            hotPart.getTotalQuantityUsed(), hotPart.getUnitLabel(), hotPart.getUsageOrdersCount(), avail, hotPart.getUnitLabel());
                } else {
                    partUrgency = "RESTOCK_ADVISED";
                    reason = String.format("Hay được cứu hộ (%d %s / %d đơn) — vui lòng duy trì sẵn nguồn hàng tại kho",
                            hotPart.getTotalQuantityUsed(), hotPart.getUnitLabel(), hotPart.getUsageOrdersCount());
                }

                suggestions.add(AiAnalyticsInsightResponse.RestockPartSuggestion.builder()
                        .inventoryItemId(gi != null ? gi.getId() : (hotPart.getServiceId() != null ? -hotPart.getServiceId() : 0L))
                        .serviceId(hotPart.getServiceId())
                        .skuCode(gi != null ? gi.getSkuCode() : "")
                        .partName(hotPart.getPartName())
                        .unitLabel(hotPart.getUnitLabel() != null ? hotPart.getUnitLabel() : "Cái")
                        .serviceEnabled(serviceEnabled)
                        .inGarageInventory(inInv)
                        .onHandQty(onHand)
                        .reservedQty(reserved)
                        .availableQty(avail)
                        .minStockQty(minStock)
                        .usedInPeriod(usedAtGarage)
                        .platformDemandQty(hotPart.getTotalQuantityUsed())
                        .platformOrdersCount(hotPart.getUsageOrdersCount())
                        .estimatedDaysLeft(null)
                        .suggestedImportQty(suggestedQty)
                        .urgencyLevel(partUrgency)
                        .reason(reason)
                        .build());
            }

            String garageUrgency = needPrepareCount > 0 ? "HIGH" : "RESTOCK_ADVISED";
            String distText = roundedDist != null ? String.format("cách %s khoảng %.1f km", nearestName, roundedDist) : ("gần tuyến " + nearestName);
            String issueSummary = String.format("Đang bật %d/%d phụ tùng hay được cứu hộ nhất", enabledCount, suggestions.size());

            // 4. Soạn sẵn thông báo tổng hợp (phân rõ nhóm cần thêm dịch vụ & nhóm cần duy trì nguồn hàng)
            StringBuilder partLines = new StringBuilder();
            for (var p : suggestions) {
                if (!p.isServiceEnabled()) {
                    partLines.append(String.format("\n• [Chưa bật] %s (hay xảy ra: %d %s / %d đơn) → Gợi ý bật & thêm dịch vụ để có thể cứu hộ.",
                            p.getPartName(), p.getPlatformDemandQty(), p.getUnitLabel(), p.getPlatformOrdersCount()));
                } else {
                    partLines.append(String.format("\n• [Đang bật] %s (hay được sử dụng: %d %s / %d đơn, tồn hiện tại: %d %s) → Vui lòng duy trì nguồn hàng ổn định.",
                            p.getPartName(), p.getPlatformDemandQty(), p.getUnitLabel(), p.getPlatformOrdersCount(), p.getAvailableQty(), p.getUnitLabel()));
                }
            }

            String draftTitle = String.format("[Gợi ý dịch vụ & nguồn hàng cứu hộ] Gửi %s", g.getName());
            String draftBody = String.format(
                    "Kính gửi Chủ Gara %s,\n\nDựa trên dữ liệu cứu hộ thực tế gần đây, các dịch vụ/phụ tùng sau đang được khách hàng yêu cầu rất nhiều:%s\n\nQuý đối tác vui lòng xem xét bổ sung dịch vụ chưa bật và duy trì đủ nguồn hàng đối với các dịch vụ đang bật để kịp thời cứu hộ cho khách hàng!",
                    g.getName(), partLines
            );

            String garageAvatarUrl = garagePhotoMap.get(g.getId());
            if (!StringUtils.hasText(garageAvatarUrl) && g.getOwner() != null && StringUtils.hasText(g.getOwner().getAvatarUrl())) {
                garageAvatarUrl = g.getOwner().getAvatarUrl();
            }

            alerts.add(AiAnalyticsInsightResponse.GarageRestockAlert.builder()
                    .garageId(g.getId())
                    .garageName(g.getName())
                    .avatarUrl(garageAvatarUrl)
                    .phone(g.getPhone())
                    .address(g.getAddress())
                    .distanceToHotspotKm(roundedDist)
                    .nearestHotspotName(nearestName)
                    .nearestHotspotIncidents(nearestIncidents)
                    .urgencyLevel(garageUrgency)
                    .issueSummary(issueSummary)
                    .relatedRouteContext(nearestName + " (" + nearestIncidents + " ca)")
                    .enabledHotPartsCount(enabledCount)
                    .disabledHotPartsCount(disabledCount)
                    .suggestedParts(suggestions)
                    .aiDraftNotificationTitle(draftTitle)
                    .aiDraftNotificationBody(draftBody)
                    .notificationSent(false)
                    .build());
        }

        return alerts;
    }

    private double haversineKm(double lat1, double lng1, double lat2, double lng2) {
        final double R = 6371.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        double c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }

    private String partMatchKey(Long serviceId, String name) {
        if (serviceId != null) return "SVC:" + serviceId;
        return "NAME:" + (name != null ? name.trim().toLowerCase(Locale.ROOT) : "");
    }

    private int urgencyRank(String urgency) {
        if ("CRITICAL".equals(urgency)) return 3;
        if ("HIGH".equals(urgency)) return 2;
        return 1;
    }

    private String findRelatedRouteForGarage(
            Garage g,
            List<IncidentAnalyticsResponse.RouteHotspotStat> topRoutes,
            String fallbackHeadline
    ) {
        if (topRoutes == null || topRoutes.isEmpty()) return fallbackHeadline;
        String gAddr = g.getAddress() != null ? g.getAddress().toLowerCase(Locale.ROOT) : "";
        for (var r : topRoutes) {
            String area = r.getAreaName() != null ? r.getAreaName().toLowerCase(Locale.ROOT) : "";
            String route = r.getRouteName() != null ? r.getRouteName().toLowerCase(Locale.ROOT) : "";
            if (!gAddr.isEmpty() && ((!area.isEmpty() && gAddr.contains(area.split(",")[0].trim()))
                    || (!route.isEmpty() && gAddr.contains(route.replace("đường ", "").trim())))) {
                return r.getRouteName() + " (" + r.getIncidentCount() + " ca sự cố)";
            }
        }
        return fallbackHeadline;
    }

    private OffsetDateTime[] resolveDateRangeForInsights(String range, String from, String to) {
        ZoneId vn = ZoneId.of("Asia/Ho_Chi_Minh");
        OffsetDateTime now = OffsetDateTime.now(vn);
        OffsetDateTime toDt = now;
        OffsetDateTime fromDt;
        String r = range != null ? range.toUpperCase(Locale.ROOT) : "7_DAYS";
        switch (r) {
            case "TODAY" -> fromDt = LocalDate.now(vn).atStartOfDay(vn).toOffsetDateTime();
            case "30_DAYS" -> fromDt = now.minusDays(29).toLocalDate().atStartOfDay(vn).toOffsetDateTime();
            case "THIS_MONTH" -> fromDt = LocalDate.now(vn).withDayOfMonth(1).atStartOfDay(vn).toOffsetDateTime();
            case "CUSTOM" -> {
                try {
                    LocalDate fDate = StringUtils.hasText(from) ? LocalDate.parse(from) : LocalDate.now(vn).minusDays(6);
                    LocalDate tDate = StringUtils.hasText(to) ? LocalDate.parse(to) : LocalDate.now(vn);
                    fromDt = fDate.atStartOfDay(vn).toOffsetDateTime();
                    toDt = tDate.atTime(LocalTime.MAX).atZone(vn).toOffsetDateTime();
                } catch (Exception e) {
                    fromDt = now.minusDays(6).toLocalDate().atStartOfDay(vn).toOffsetDateTime();
                }
            }
            default -> fromDt = now.minusDays(6).toLocalDate().atStartOfDay(vn).toOffsetDateTime();
        }
        return new OffsetDateTime[]{fromDt, toDt};
    }

    /**
     * Fallback Heuristic Rule-based Engine cho Trục 3 khi Gemini offline hoặc rate-limit.
     */
    private AiAnalyticsInsightResponse buildFallbackIncidentInsights(
            IncidentAnalyticsResponse inc,
            List<AiAnalyticsInsightResponse.GarageRestockAlert> restockAlerts,
            String range
    ) {
        long total = inc.getTotalIncidents();
        IncidentAnalyticsResponse.RouteHotspotStat topRoute =
                (inc.getTopRoutes() != null && !inc.getTopRoutes().isEmpty()) ? inc.getTopRoutes().get(0) : null;
        IncidentAnalyticsResponse.PartUsageStat topPart =
                (inc.getTopUsedParts() != null && !inc.getTopUsedParts().isEmpty()) ? inc.getTopUsedParts().get(0) : null;
        IncidentAnalyticsResponse.ServiceUsageStat topService =
                (inc.getTopUsedServices() != null && !inc.getTopUsedServices().isEmpty()) ? inc.getTopUsedServices().get(0) : null;
        IncidentAnalyticsResponse.InventoryRiskSummary risk = inc.getInventoryRiskSummary();

        int critGarages = (int) restockAlerts.stream().filter(a -> "CRITICAL".equals(a.getUrgencyLevel())).count();
        int highGarages = (int) restockAlerts.stream().filter(a -> "HIGH".equals(a.getUrgencyLevel())).count();
        int critSkus = risk != null ? risk.getCriticalSkuCount() : 0;
        int lowSkus = risk != null ? risk.getLowStockSkuCount() : 0;

        double healthScore = computeIncidentHealthScore(inc, restockAlerts);
        String healthStatus = healthStatusOf(healthScore, INCIDENT_EXCELLENT_THRESHOLD);

        String topRouteText = topRoute != null
                ? String.format("%s (%d ca, chiếm %.1f%%)", topRoute.getRouteName(), topRoute.getIncidentCount(), topRoute.getPercentage())
                : "chưa ghi nhận tuyến đường nổi bật";
        String topPartText = topPart != null
                ? String.format("'%s' (%d %s)", topPart.getPartName(), topPart.getTotalQuantityUsed(), topPart.getUnitLabel())
                : "chưa phát sinh xuất kho phụ tùng";
        String topServiceText = topService != null
                ? String.format("'%s' (%d lượt)", topService.getServiceName(), topService.getUsageCount())
                : "chưa ghi nhận dịch vụ công thợ";

        String summary = String.format(
                "Trong kỳ (%s), toàn hệ thống ghi nhận %d sự cố tập trung nhiều nhất tại tuyến %s. " +
                "Phụ tùng tiêu hao mạnh nhất là %s và dịch vụ phổ biến nhất là %s. " +
                "Hiện phát hiện %d gara cần lưu ý nhập bổ sung phụ tùng (trong đó %d gara ở mức khẩn cấp) nhằm ngăn ngừa rủi ro hết hàng.",
                range, total, topRouteText, topPartText, topServiceText, restockAlerts.size(), critGarages
        );

        List<AiAnalyticsInsightResponse.InsightItem> highlights = new ArrayList<>();
        if (topService != null) {
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Dịch vụ chủ lực đáp ứng tốt nhu cầu hiện trường")
                    .description("Dịch vụ '" + topService.getServiceName() + "' dẫn đầu nhu cầu sử dụng của khách hàng trong kỳ.")
                    .metric(topService.getUsageCount() + " lượt (" + topService.getUsageSharePct() + "%)")
                    .build());
        }
        if (topPart != null) {
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Vòng quay phụ tùng cứu hộ rõ nét")
                    .description("Mặt hàng '" + topPart.getPartName() + "' có tốc độ tiêu thụ dẫn đầu, tạo cơ sở chính xác cho kế hoạch nhập kho.")
                    .metric(topPart.getTotalQuantityUsed() + " " + topPart.getUnitLabel())
                    .build());
        }
        if (highlights.isEmpty()) {
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Nguồn hàng tại các Gara đang ở trạng thái ổn định")
                    .description("Hệ thống giám sát kho phụ tùng hoạt động đồng bộ theo từng đơn báo giá cứu hộ.")
                    .metric(total + " ca ghi nhận")
                    .build());
        }

        List<AiAnalyticsInsightResponse.InsightItem> bottlenecks = new ArrayList<>();
        if (critSkus > 0 || lowSkus > 0) {
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Nguy cơ thiếu hụt phụ tùng tại mạng lưới Gara")
                    .description("Một số mặt hàng có tần suất thay thế cao đang chạm đáy tồn kho, có thể làm chậm tiến độ cứu hộ.")
                    .metric(critSkus + " hết hàng · " + lowSkus + " sắp hết")
                    .build());
        }
        if (topRoute != null) {
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Áp lực sự cố dồn cục trên tuyến " + topRoute.getRouteName())
                    .description("Sự cố chủ đạo là '" + topRoute.getTopIssueName() + "'" +
                            (topRoute.getTopPartName() != null ? ", kéo theo tiêu hao mạnh mặt hàng '" + topRoute.getTopPartName() + "'." : "."))
                    .metric(topRoute.getIncidentCount() + " ca (" + topRoute.getPercentage() + "%)")
                    .build());
        }

        List<AiAnalyticsInsightResponse.AiActionRecommendation> recs = new ArrayList<>();
        if (topPart != null) {
            recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                    .id("REC-PART-01")
                    .title("Ưu tiên nhập tăng cường mặt hàng: " + topPart.getPartName())
                    .priority(critGarages > 0 ? "URGENT" : "OPTIMIZATION")
                    .category("RESTOCK_URGENT")
                    .problemStatement("'" + topPart.getPartName() + "' là phụ tùng tiêu hao nhiều nhất kỳ (" + topPart.getTotalQuantityUsed() + " " + topPart.getUnitLabel() + "), hiện có " + (topPart.getOutOfStockGarageCount() + topPart.getLowStockGarageCount()) + " gara đang hết hoặc sắp hết.")
                    .proposedAction("Gửi thông báo đề xuất các gara nhập bổ sung tối thiểu gấp đôi định mức an toàn (đủ dùng 14 ngày tới) cho nhóm mặt hàng này.")
                    .expectedImpact("Giảm tối đa tình trạng từ chối báo giá hoặc chờ mua phụ tùng ngoài khi khách gặp sự cố.")
                    .build());
        }
        if (topRoute != null) {
            recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                    .id("REC-PART-02")
                    .title("Bổ sung vật tư chuyên biệt cho các gara quanh " + topRoute.getRouteName())
                    .priority("OPTIMIZATION")
                    .category("ROUTE_DEMAND")
                    .problemStatement("Tuyến " + topRoute.getRouteName() + " dẫn đầu về tần suất sự cố (" + topRoute.getIncidentCount() + " ca), tập trung lỗi '" + topRoute.getTopIssueName() + "'.")
                    .proposedAction("Khuyến nghị các gara lân cận tuyến đường này trang bị sẵn bộ phụ tùng xử lý nhanh trên xe cứu hộ lưu động.")
                    .expectedImpact("Tăng tỷ lệ sửa chữa dứt điểm ngay tại hiện trường lên trên 85%.")
                    .build());
        }
        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-PART-03")
                .title("Thiết lập định mức tồn kho tối thiểu động theo chu kỳ 14 ngày")
                .priority("STRATEGIC")
                .category("INVENTORY_PLANNING")
                .problemStatement("Hiện có " + (critGarages + highGarages) + " gara đang có mã phụ tùng dưới ngưỡng an toàn.")
                .proposedAction("Định kỳ mỗi tuần rà soát bảng gợi ý nhập kho từ Trục 3 và gửi cảnh báo chủ động cho chủ gara trước khi tồn kho về 0.")
                .expectedImpact("Duy trì Điểm Sẵn Sàng Vật Tư toàn sàn luôn trên mức 85/100.")
                .build());

        return AiAnalyticsInsightResponse.builder()
                .executiveSummary(summary)
                .overallHealthStatus(healthStatus)
                .healthScore(healthScore)
                .highlights(highlights)
                .bottlenecks(bottlenecks)
                .recommendations(recs)
                .garageRestockAlerts(restockAlerts)
                .build();
    }

    @Override
    public AiAnalyticsInsightResponse getPartnerAiInsights(String range, String from, String to, boolean forceRefresh) {
        String cacheKey = "PARTNERS:" + (range != null ? range : "7_DAYS") + ":" + (from != null ? from : "") + ":" + (to != null ? to : "");

        if (!forceRefresh) {
            CacheItem cached = cache.get(cacheKey);
            if (cached != null && (System.currentTimeMillis() - cached.timestamp()) < CACHE_TTL_MS) {
                log.info("Lấy AI insights Trục 4 từ Cache (key={})", cacheKey);
                AiAnalyticsInsightResponse res = cached.data();
                sanitizeAiInsight(res);
                res.setFromCache(true);
                return res;
            }
        }

        // 1. Lấy dữ liệu phân tích hiệu suất đối tác & kỹ thuật viên thực tế
        PartnerAnalyticsResponse partnerData = adminAnalyticsService.getPartnerAnalytics(range, from, to);

        // 2. Thử gọi Gemini AI phân tích
        AiAnalyticsInsightResponse response = null;
        if (geminiApiKeyProvider.hasKeys()) {
            try {
                response = geminiApiKeyProvider.executeWithFailover(activeKey -> callGeminiForPartnerInsights(activeKey, partnerData, range));
            } catch (Exception ex) {
                log.warn("Gọi Gemini AI phân tích Trục 4 thất bại (sẽ kích hoạt heuristic fallback): {}", ex.getMessage());
            }
        }

        // 3. Fallback Heuristic Rule-based nếu Gemini lỗi hoặc chưa có key
        if (response == null) {
            response = buildFallbackPartnerInsights(partnerData, range);
        }
        sanitizeAiInsight(response);
        limitInsightItems(response);
        applyHealth(response, computePartnerHealthScore(partnerData), DEFAULT_EXCELLENT_THRESHOLD);

        response.setPillar("PARTNERS");
        response.setTimeRange(range != null ? range : "7_DAYS");
        response.setGeneratedAt(OffsetDateTime.now().toString());
        response.setFromCache(false);

        // Lưu cache
        cache.put(cacheKey, new CacheItem(response, System.currentTimeMillis()));

        return response;
    }

    /**
     * Gửi dữ liệu đối tác & thợ sang Gemini Generative Language API với JSON schema yêu cầu.
     */
    private AiAnalyticsInsightResponse callGeminiForPartnerInsights(String activeKey, PartnerAnalyticsResponse partner, String range) throws Exception {
        String dataJson = objectMapper.writeValueAsString(partner);

        String prompt = """
            Bạn là một Giám đốc Quản trị Mạng lưới Đối tác & Kỹ thuật viên (Partner Operations & Network Director) của nền tảng Cứu hộ Giao thông Khẩn cấp.
            Dưới đây là số liệu phân tích Trục 4: Hiệu suất Đối tác Gara, Đội ngũ Kỹ thuật viên & Cảnh báo Rủi ro trong kỳ (%s):
            %s

            Nhiệm vụ của bạn:
            1. Đánh giá chất lượng mạng lưới đối tác (số gara online, tỷ lệ hoàn thành cuốc toàn mạng, điểm đánh giá sao trung bình).
            2. Phân tích bảng xếp hạng gara, nhận diện gara dẫn đầu về doanh số/đơn và phát hiện các gara bị quá tải hoặc hiệu suất giảm sút.
            3. Đánh giá đội ngũ Kỹ thuật viên, mức độ hoàn thành và sự tận tụy trong phục vụ.
            4. Phân tích danh sách cảnh báo rủi ro: gara có tỷ lệ hủy cao, đánh giá thấp, hoặc có khiếu nại chưa xử lý để đề xuất chế tài/hỗ trợ kịp thời.
            5. Đưa ra tối đa 3 khuyến nghị hành động chiến lược mang tính thực thi cao cho Quản trị viên nền tảng.
            - TUYỆT ĐỐI viết 100%% tiếng Việt thuần túy; KHÔNG dùng các từ/tên trường tiếng Anh như "Network Fulfillment Rate", "Fulfillment Rate", "GMV", "Leaderboard", "SLA", "Watchlist" trong tiêu đề, mô tả hay chỉ số metric.

            BẮT BUỘC TRẢ VỀ DUY NHẤT MỘT ĐỐI TƯỢNG JSON theo đúng cấu trúc schema sau (không dùng markdown backticks ```json ... ```):
            {
              "executiveSummary": "Tối đa 2 câu tổng kết năng lực mạng lưới đối tác, tỷ lệ hoàn thành, đánh giá sao, và cảnh báo trọng yếu cần chú ý.",
              "overallHealthStatus": "EXCELLENT" hoặc "STABLE" hoặc "WARNING" hoặc "CRITICAL",
              "healthScore": 85.0 (thang điểm 100),
              "highlights": [
                {
                  "title": "Tiêu đề thành tựu nổi bật của mạng lưới đối tác",
                  "description": "Mô tả chi tiết gara/kỹ thuật viên xuất sắc hoặc độ ổn định dịch vụ",
                  "metric": "Số liệu đo lường cụ thể (ví dụ: 'AutoCare Hội An: 66/91 ca, Doanh số 21.1M', 'Đánh giá thợ: 5.0 sao')"
                }
              ],
              "bottlenecks": [
                {
                  "title": "Tiêu đề rủi ro/vấn đề đối tác",
                  "description": "Mô tả nguy cơ từ các gara trong riskWatchlist hoặc tỷ lệ hủy đơn cao",
                  "metric": "Số liệu chứng minh (ví dụ: 'Gara Thành Nhân: tỷ lệ hoàn thành 40%%', '1 vụ khiếu nại tồn đọng')"
                }
              ],
              "recommendations": [
                {
                  "id": "REC-PART-01",
                  "title": "Tiêu đề hành động ngắn gọn",
                  "priority": "URGENT" (🔴 khẩn cấp trong 24h) hoặc "OPTIMIZATION" (🟡 tối ưu vận hành đối tác) hoặc "STRATEGIC" (🟢 chính sách mạng lưới),
                  "category": "RISK_WATCHLIST" hoặc "TECHNICIAN_LOAD" hoặc "REWARD_PROGRAM" hoặc "CAPACITY",
                  "problemStatement": "Chỉ rõ vấn đề/rủi ro đối tác phát hiện từ dữ liệu",
                  "proposedAction": "Hành động thực thi cụ thể cần làm",
                  "expectedImpact": "Tác động định lượng kỳ vọng đạt được"
                }
              ]
            }
            Lưu ý:
            - Phân tích đúng dựa trên số liệu thực tế được cung cấp.
            - Các đề xuất phải sát thực tế nghiệp vụ quản lý đối tác gara và thợ cứu hộ.
            - Trả về JSON thuần túy, không có markdown bọc ngoài hay chú thích thừa.
            """.formatted(range, dataJson) + CONCISE_RULES;

        String aiText = callGeminiContent(activeKey, prompt);
        log.info("Gemini AI phân tích Trục 4 (Đối tác & Kỹ thuật viên) thành công (length={})", aiText.length());

        return objectMapper.readValue(aiText, AiAnalyticsInsightResponse.class);
    }

    /**
     * Fallback Heuristic Rule-based Engine cho Trục Đối tác khi Gemini offline hoặc rate-limit.
     */
    private AiAnalyticsInsightResponse buildFallbackPartnerInsights(PartnerAnalyticsResponse partner, String range) {
        long totalGarages = partner.getTotalGarages();
        long onlineGarages = partner.getOnlineGarages();
        long totalTechs = partner.getTotalTechnicians();
        Double fulfillmentRate = partner.getNetworkFulfillmentRate();
        Double avgRating = partner.getAvgNetworkRating();
        int riskCount = partner.getRiskWatchlist() != null ? partner.getRiskWatchlist().size() : 0;

        // Top Gara
        String topGarageName = "Chưa có";
        long topGarageCompleted = 0;
        long topGarageGmv = 0;
        if (partner.getTopGarages() != null && !partner.getTopGarages().isEmpty()) {
            PartnerAnalyticsResponse.GaragePerformanceStat top = partner.getTopGarages().get(0);
            topGarageName = top.getGarageName();
            topGarageCompleted = top.getCompletedJobs();
            topGarageGmv = top.getTotalGmv();
        }

        double healthScore = computePartnerHealthScore(partner);
        String healthStatus = healthStatusOf(healthScore, DEFAULT_EXCELLENT_THRESHOLD);

        NumberFormat currencyFormat = NumberFormat.getCurrencyInstance(new Locale("vi", "VN"));
        String gmvFormatted = currencyFormat.format(topGarageGmv);

        String fulfillmentText = fulfillmentRate != null
                ? String.format("Tỷ lệ hoàn thành đơn mạng lưới đạt %.1f%%", fulfillmentRate)
                : "Chưa phát sinh ca giao cho đối tác trong kỳ";
        String ratingText = avgRating != null
                ? String.format("điểm đánh giá uy tín trung bình %.1f★", avgRating)
                : "chưa có đánh giá từ khách hàng";
        String summary = String.format(
                "Trong kỳ (%s), mạng lưới ghi nhận %d gara đối tác (%d đang trực tuyến) cùng %d kỹ thuật viên. " +
                "%s, %s. " +
                "Đối tác xuất sắc nhất là '%s' (%d ca hoàn thành, Doanh số %s). Hệ thống phát hiện %d gara cần lưu ý rủi ro.",
                range, totalGarages, onlineGarages, totalTechs, fulfillmentText, ratingText, topGarageName, topGarageCompleted, gmvFormatted, riskCount
        );

        List<AiAnalyticsInsightResponse.InsightItem> highlights = new ArrayList<>();
        if (topGarageCompleted > 0) {
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Đối tác chủ lực hoạt động xuất sắc")
                    .description(String.format("Gara '%s' giữ vai trò trụ cột mạng lưới với tỷ lệ hoàn thành ấn tượng.", topGarageName))
                    .metric(String.format("%d ca hoàn thành | Doanh số %s", topGarageCompleted, gmvFormatted))
                    .build());
        }

        if (partner.getTopTechnicians() != null && !partner.getTopTechnicians().isEmpty()) {
            PartnerAnalyticsResponse.TechnicianPerformanceStat topTech = partner.getTopTechnicians().get(0);
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Kỹ thuật viên tiêu biểu đạt chất lượng dịch vụ cao")
                    .description(String.format("KTV %s (%s) dẫn đầu danh sách thợ cứu hộ với điểm đánh giá uy tín.", topTech.getStaffName(), topTech.getGarageName()))
                    .metric(String.format("%d ca | %.1f★ (%d đánh giá)", topTech.getCompletedJobs(), topTech.getAvgRating(), topTech.getRatingCount()))
                    .build());
        }

        if (partner.getCapabilityBreakdown() != null && !partner.getCapabilityBreakdown().isEmpty()) {
            highlights.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Năng lực cứu hộ toàn diện")
                    .description("Mạng lưới duy trì năng lực hỗ trợ linh hoạt cho cả xe máy và ô tô con.")
                    .metric(partner.getCapabilityBreakdown().size() + " nhóm năng lực sẵn sàng")
                    .build());
        }

        List<AiAnalyticsInsightResponse.InsightItem> bottlenecks = new ArrayList<>();
        if (riskCount > 0) {
            PartnerAnalyticsResponse.GarageRiskAlert firstRisk = partner.getRiskWatchlist().get(0);
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Phát hiện đối tác trong danh sách cảnh báo rủi ro")
                    .description(String.format("Gara '%s': %s. Cần kiểm tra để tránh làm gián đoạn trải nghiệm người dùng.", firstRisk.getGarageName(), firstRisk.getReason()))
                    .metric(String.format("%d đối tác cảnh báo", riskCount))
                    .build());
        }

        if (onlineGarages < (totalGarages / 2.0) && totalGarages > 0) {
            bottlenecks.add(AiAnalyticsInsightResponse.InsightItem.builder()
                    .title("Tỷ lệ Gara trực tuyến thấp hơn kỳ vọng")
                    .description("Số lượng gara mở trạng thái Online dưới 50% tổng số đối tác đã phê duyệt.")
                    .metric(String.format("%d/%d gara online", onlineGarages, totalGarages))
                    .build());
        }

        List<AiAnalyticsInsightResponse.AiActionRecommendation> recs = new ArrayList<>();
        if (riskCount > 0) {
            recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                    .id("REC-PART-01")
                    .title("Kiểm toán & Hỗ trợ kỹ thuật cho các Gara trong Risk Watchlist")
                    .priority("URGENT")
                    .category("RISK_WATCHLIST")
                    .problemStatement(String.format("Có %d gara có tỷ lệ hủy cuốc cao hoặc khiếu nại chưa xử lý dứt điểm.", riskCount))
                    .proposedAction("Bộ phận vận hành liên hệ trực tiếp trưởng trạm gara để rà soát nguyên nhân từ chối cuốc và hỗ trợ thiết bị.")
                    .expectedImpact("Giảm tỷ lệ hủy cuốc của gara rủi ro xuống dưới 15% trong vòng 7 ngày.")
                    .build());
        }

        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-PART-02")
                .title("Điều tiết luồng phân bổ cứu hộ tránh quá tải cục bộ")
                .priority("OPTIMIZATION")
                .category("TECHNICIAN_LOAD")
                .problemStatement("Các gara top đầu như " + topGarageName + " gánh tỷ trọng lớn cuốc cứu hộ, tiềm ẩn nguy cơ chậm trễ vào giờ cao điểm.")
                .proposedAction("Điều chỉnh thuật toán điều phối tự động mở rộng bán kính quét sang các gara vệ tinh lân cận khi gara chính bận > 2 cuốc.")
                .expectedImpact("Cân bằng tải mạng lưới và rút ngắn thời gian điều phối trung bình 15%.")
                .build());

        recs.add(AiAnalyticsInsightResponse.AiActionRecommendation.builder()
                .id("REC-PART-03")
                .title("Triển khai chính sách thưởng Top Đối tác & Kỹ thuật viên 5 Sao")
                .priority("STRATEGIC")
                .category("REWARD_PROGRAM")
                .problemStatement("Chưa có cơ chế thưởng hoa hồng lũy tiến gắn với điểm xếp hạng và tỷ lệ hoàn thành dịch vụ.")
                .proposedAction("Giảm 2% phí hoa hồng sàn cho các gara duy trì tỷ lệ hoàn thành > 90% và điểm sao >= 4.8★ liên tục 30 ngày.")
                .expectedImpact("Tăng tỷ lệ giữ chân đối tác chất lượng cao và tạo động lực mở app trực tuyến thường xuyên.")
                .build());

        return AiAnalyticsInsightResponse.builder()
                .executiveSummary(summary)
                .overallHealthStatus(healthStatus)
                .healthScore(Math.round(healthScore * 10.0) / 10.0)
                .highlights(highlights)
                .bottlenecks(bottlenecks)
                .recommendations(recs)
                .build();
    }

    /**
     * Tự động tổng hợp và sinh nội dung cảnh báo cho các gara có tỷ lệ hủy cao hoặc tiếp cận trễ quá chuẩn.
     */
    private List<AiAnalyticsInsightResponse.GarageActionAlert> buildGarageActionAlerts(PartnerAnalyticsResponse partnerData) {
        List<AiAnalyticsInsightResponse.GarageActionAlert> alerts = new ArrayList<>();
        if (partnerData == null || partnerData.getTopGarages() == null) {
            return alerts;
        }

        for (PartnerAnalyticsResponse.GaragePerformanceStat stat : partnerData.getTopGarages()) {
            long assigned = stat.getTotalAssigned();
            long cancelled = stat.getCancelledJobs();
            long completed = stat.getCompletedJobs();
            long arrivalMinutes = stat.getAvgArrivalTimeMinutes();
            long cancelledByGarage = stat.getCancelledByGarage();
            long cancelledByCustomer = stat.getCancelledByCustomer();
            double cancelRate = assigned > 0 ? Math.round(((double) cancelled / assigned) * 1000.0) / 10.0 : 0.0;
            double garageCancelRate = stat.getGarageCancelRate() > 0 ? stat.getGarageCancelRate() : (assigned > 0 ? Math.round(((double) cancelledByGarage / assigned) * 1000.0) / 10.0 : 0.0);
            double customerCancelRate = stat.getCustomerCancelRate() > 0 ? stat.getCustomerCancelRate() : (assigned > 0 ? Math.round(((double) cancelledByCustomer / assigned) * 1000.0) / 10.0 : 0.0);

            boolean hasGarageCancel = cancelledByGarage > 0 && (garageCancelRate >= 10.0 || cancelledByGarage >= 2 || (cancelledByGarage > 0 && completed == 0));
            boolean hasCustomerCancel = cancelledByCustomer > 0 && customerCancelRate >= 20.0;
            boolean lateArrival = arrivalMinutes > 20;

            if (hasGarageCancel || hasCustomerCancel || lateArrival) {
                String issueType;
                String issueSummary;
                String draftTitle;
                String draftBody;

                if (hasGarageCancel && lateArrival) {
                    issueType = "BOTH";
                    issueSummary = String.format("Gara tự hủy %d ca (%.1f%%) & Đến trễ %d phút", cancelledByGarage, garageCancelRate, arrivalMinutes);
                    draftTitle = String.format("[Cảnh báo vận hành] Yêu cầu Gara %s chấm dứt tự ý hủy đơn và tối ưu thời gian tiếp cận", stat.getGarageName());
                    draftBody = String.format("Hệ thống ghi nhận trong kỳ vừa qua, gara %s có %d ca cứu hộ do chính Gara tự hủy/từ chối (chiếm %.1f%%) và thời gian tiếp cận hiện trường trung bình lên tới %d phút (chuẩn ≤ 20 phút). Việc Gara tự ý từ chối hoặc hủy đơn sau điều phối vi phạm nghiêm trọng cam kết dịch vụ. Yêu cầu Quý gara nghiêm túc chấn chỉnh.",
                            stat.getGarageName(), cancelledByGarage, garageCancelRate, arrivalMinutes);
                } else if (hasGarageCancel) {
                    issueType = "GARAGE_CANCELLATION";
                    issueSummary = String.format("Lỗi Gara tự hủy: %d ca (%.1f%%)", cancelledByGarage, garageCancelRate);
                    draftTitle = String.format("[Cảnh báo vi phạm] Nhắc nhở Gara %s về việc tự ý hủy/từ chối đơn cứu hộ", stat.getGarageName());
                    draftBody = String.format("Hệ thống phát hiện gara %s đã tự ý hủy hoặc từ chối %d ca cứu hộ sau khi được gán lệnh (tỷ lệ tự hủy đạt %.1f%%). Hành vi này làm gián đoạn cứu hộ khẩn cấp và ảnh hưởng trực tiếp đến uy tín của sàn. Đề nghị Quý gara kiểm tra lại sự sẵn sàng của đội ngũ thợ và cam kết không tự ý bỏ ca.",
                            stat.getGarageName(), cancelledByGarage, garageCancelRate);
                } else if (hasCustomerCancel) {
                    issueType = "CUSTOMER_CANCELLATION";
                    issueSummary = String.format("Khách hàng hủy: %d ca (%.1f%%)", cancelledByCustomer, customerCancelRate);
                    draftTitle = String.format("[Cảnh báo vận hành] Tỷ lệ khách hủy đơn cao tại Gara %s", stat.getGarageName());
                    draftBody = String.format("Hệ thống ghi nhận có %d ca cứu hộ điều phối đến gara %s bị khách hàng hủy (chiếm %.1f%%). Nguyên nhân thường do thợ liên hệ chậm hoặc khách phải chờ lâu. Đề nghị Gara chủ động gọi điện cho khách ngay khi nhận lệnh và xuất phát khẩn trương.",
                            cancelledByCustomer, stat.getGarageName(), customerCancelRate);
                } else {
                    issueType = "LATE_ARRIVAL";
                    issueSummary = String.format("Thời gian tiếp cận %d phút (chuẩn ≤ 20 phút)", arrivalMinutes);
                    draftTitle = String.format("[Cảnh báo vận hành] Yêu cầu tối ưu thời gian tiếp cận hiện trường tại %s", stat.getGarageName());
                    draftBody = String.format("Thời gian tiếp cận hiện trường trung bình của gara %s hiện đang ở mức %d phút, vượt tiêu chuẩn vận hành cam kết (dưới 20 phút). Đề nghị Quý gara tối ưu lộ trình di chuyển và sắp xếp kỹ thuật viên phản ứng nhanh hơn khi nhận lệnh điều phối.",
                            stat.getGarageName(), arrivalMinutes);
                }

                alerts.add(AiAnalyticsInsightResponse.GarageActionAlert.builder()
                        .garageId(stat.getGarageId())
                        .garageName(stat.getGarageName())
                        .phone(stat.getPhone())
                        .address(stat.getAddress())
                        .issueType(issueType)
                        .issueSummary(issueSummary)
                        .cancelRate(cancelRate)
                        .cancelledJobs(cancelled)
                        .cancelledByGarage(cancelledByGarage)
                        .cancelledByCustomer(cancelledByCustomer)
                        .garageCancelRate(garageCancelRate)
                        .customerCancelRate(customerCancelRate)
                        .avgArrivalMinutes(arrivalMinutes)
                        .aiDraftNotificationTitle(draftTitle)
                        .aiDraftNotificationBody(draftBody)
                        .notificationSent(false)
                        .build());
            }
        }

        alerts.sort((a, b) -> {
            int scoreA = ("BOTH".equals(a.getIssueType()) ? 4 : ("GARAGE_CANCELLATION".equals(a.getIssueType()) ? 3 : ("CUSTOMER_CANCELLATION".equals(a.getIssueType()) ? 2 : 1)));
            int scoreB = ("BOTH".equals(b.getIssueType()) ? 4 : ("GARAGE_CANCELLATION".equals(b.getIssueType()) ? 3 : ("CUSTOMER_CANCELLATION".equals(b.getIssueType()) ? 2 : 1)));
            if (scoreA != scoreB) return Integer.compare(scoreB, scoreA);
            return Long.compare(b.getCancelledJobs(), a.getCancelledJobs());
        });

        return alerts;
    }

    /**
     * Tự động lọc và sinh cảnh báo cho các gara có số dư ví không đủ nhận đơn hoặc đang nợ tiền sàn.
     */
    private List<AiAnalyticsInsightResponse.GarageFinancialAlert> buildGarageFinancialAlerts() {
        List<AiAnalyticsInsightResponse.GarageFinancialAlert> alerts = new ArrayList<>();
        List<Garage> garages = garageRepository.findByStatusAndIsDeletedFalse(GarageStatus.APPROVED);
        if (garages == null || garages.isEmpty()) {
            return alerts;
        }

        NumberFormat fmt = NumberFormat.getCurrencyInstance(new Locale("vi", "VN"));

        for (Garage g : garages) {
            long credit = g.getCreditBalance() != null ? g.getCreditBalance() : 0L;
            long cash = g.getCashBalance() != null ? g.getCashBalance() : 0L;

            // Điều kiện vi phạm ví: Nợ tiền sàn (credit < 0), hết tiền (credit == 0), hoặc dưới ngưỡng nhận đơn (< 500.000 đ)
            long minCreditBalance = RescueRequestServiceImpl.MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS;
            if (credit < minCreditBalance) {
                String issueType;
                String issueSummary;
                String draftTitle;
                String draftBody;
                long debtAmount = 0L;

                if (credit < 0) {
                    issueType = "DEBT";
                    debtAmount = Math.abs(credit);
                    issueSummary = "Đang nợ tiền sàn " + fmt.format(debtAmount);
                    draftTitle = String.format("[Cảnh báo tài chính] Yêu cầu thanh toán nợ phí hoa hồng sàn tại %s", g.getName());
                    draftBody = String.format("Hệ thống SRAS ghi nhận Ví Tín Dụng của gara %s đang bị âm %s (nợ hoa hồng các ca cứu hộ thu tiền mặt). Để duy trì trạng thái nhận cuốc cứu hộ mới (tối thiểu 500.000 đ), đề nghị Quý gara nạp tiền hoặc chuyển tiền từ Ví Tiền Mặt sang Ví Tín Dụng để thanh toán công nợ sớm nhất.",
                            g.getName(), fmt.format(debtAmount));
                } else if (credit == 0) {
                    issueType = "ZERO_BALANCE";
                    issueSummary = "Ví ký quỹ hết số dư (0 đ)";
                    draftTitle = String.format("[Cảnh báo tài chính] Ví ký quỹ đã hết số dư tại %s", g.getName());
                    draftBody = String.format("Số dư Ví Tín Dụng của gara %s hiện tại là 0 đ, không đủ hạn mức khấu trừ hoa hồng để hệ thống phân bổ các đơn cứu hộ mới. Quý gara vui lòng nạp thêm tối thiểu 500.000 đ vào Ví Tín Dụng để duy trì trạng thái sẵn sàng nhận đơn.",
                            g.getName());
                } else {
                    issueType = "LOW_BALANCE";
                    issueSummary = "Số dư ví dưới ngưỡng nhận đơn (" + fmt.format(credit) + " < 500.000 đ)";
                    draftTitle = String.format("[Nhắc nhở tài chính] Số dư ví ký quỹ dưới ngưỡng 500.000 đ tại %s", g.getName());
                    draftBody = String.format("Số dư Ví Tín Dụng của gara %s hiện chỉ còn %s, thấp hơn mức tối thiểu duy trì nhận đơn (500.000 đ). Đề nghị Quý gara chủ động nạp thêm tiền vào ví để tránh bị gián đoạn khi nhận lệnh điều phối cứu hộ từ sàn.",
                            g.getName(), fmt.format(credit));
                }

                alerts.add(AiAnalyticsInsightResponse.GarageFinancialAlert.builder()
                        .garageId(g.getId())
                        .garageName(g.getName())
                        .phone(g.getPhone())
                        .address(g.getAddress())
                        .creditBalance(credit)
                        .cashBalance(cash)
                        .debtAmount(debtAmount)
                        .issueType(issueType)
                        .issueSummary(issueSummary)
                        .aiDraftNotificationTitle(draftTitle)
                        .aiDraftNotificationBody(draftBody)
                        .notificationSent(false)
                        .build());
            }
        }

        alerts.sort((a, b) -> {
            int scoreA = "DEBT".equals(a.getIssueType()) ? 3 : ("ZERO_BALANCE".equals(a.getIssueType()) ? 2 : 1);
            int scoreB = "DEBT".equals(b.getIssueType()) ? 3 : ("ZERO_BALANCE".equals(b.getIssueType()) ? 2 : 1);
            if (scoreA != scoreB) return Integer.compare(scoreB, scoreA);
            return Long.compare(a.getCreditBalance(), b.getCreditBalance());
        });

        return alerts;
    }

    @Override
    @Transactional
    public void sendGarageWarningNotification(Long garageId, String title, String body) {
        Garage garage = garageRepository.findById(garageId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy Gara với ID: " + garageId));
        User owner = garage.getOwner();
        if (owner == null) {
            throw new IllegalStateException("Gara " + garage.getName() + " chưa được liên kết với tài khoản chủ gara nào.");
        }
        notificationService.createNotification(
                owner,
                NotificationType.SYSTEM_WARNING,
                title,
                body,
                "GARAGE",
                garage.getId()
        );
        for (CacheItem item : cache.values()) {
            if (item == null || item.data() == null) continue;
            if (item.data().getGarageActionAlerts() != null) {
                for (AiAnalyticsInsightResponse.GarageActionAlert alert : item.data().getGarageActionAlerts()) {
                    if (Objects.equals(alert.getGarageId(), garageId)) {
                        alert.setNotificationSent(true);
                    }
                }
            }
            if (item.data().getGarageFinancialAlerts() != null) {
                for (AiAnalyticsInsightResponse.GarageFinancialAlert alert : item.data().getGarageFinancialAlerts()) {
                    if (Objects.equals(alert.getGarageId(), garageId)) {
                        alert.setNotificationSent(true);
                    }
                }
            }
            if (item.data().getGarageRestockAlerts() != null) {
                for (AiAnalyticsInsightResponse.GarageRestockAlert alert : item.data().getGarageRestockAlerts()) {
                    if (Objects.equals(alert.getGarageId(), garageId)) {
                        alert.setNotificationSent(true);
                    }
                }
            }
        }
        log.info("Đã gửi thông báo cảnh báo vận hành tới Chủ gara {} (User ID: {})", garage.getName(), owner.getId());
    }
}


