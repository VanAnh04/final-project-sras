package com.sras.backend.service.impl;

import com.sras.backend.dto.response.AiAnalyticsInsightResponse;
import com.sras.backend.dto.response.PartnerAnalyticsResponse;
import com.sras.backend.dto.response.RescueOperationsMetricsResponse;
import com.sras.backend.repository.GarageInventoryItemRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.RescueRequestItemRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.service.InventoryService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.OffsetDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Các lỗi số liệu ở trang Báo cáo Admin (không cần DB): điểm sức khỏe, ngày trống,
 * số liệu khi chưa có dữ liệu, thứ tự huy hiệu gara và kiểm tra khoảng ngày Tùy chọn.
 */
class AdminAnalyticsReportFixesTest {

    private RescueRequestRepository rescueRequestRepository;
    private AdminAnalyticsServiceImpl service;

    @BeforeEach
    void setUp() {
        rescueRequestRepository = mock(RescueRequestRepository.class);
        service = new AdminAnalyticsServiceImpl(
                rescueRequestRepository,
                mock(RescueRequestItemRepository.class),
                mock(GarageInventoryItemRepository.class),
                mock(InventoryService.class),
                mock(GarageRepository.class),
                mock(GarageStaffRepository.class));
    }

    @Test
    void operationsHealthScoreOverridesGeminiScore() {
        // Số liệu trong ảnh người dùng: hoàn thành 36.4%, tiếp cận 2.7 phút
        RescueOperationsMetricsResponse ops = RescueOperationsMetricsResponse.builder()
                .totalRequests(31)
                .successRate(36.4)
                .avgArrivalMinutes(2.7)
                .build();
        AiAnalyticsInsightResponse fromGemini = AiAnalyticsInsightResponse.builder()
                .healthScore(36.4)
                .overallHealthStatus("CRITICAL")
                .build();

        AdminAiAnalyticsServiceImpl.applyHealth(fromGemini,
                AdminAiAnalyticsServiceImpl.computeOperationsHealthScore(ops),
                AdminAiAnalyticsServiceImpl.DEFAULT_EXCELLENT_THRESHOLD);

        assertEquals(55.5, fromGemini.getHealthScore(), 0.001);
        assertEquals("WARNING", fromGemini.getOverallHealthStatus());
    }

    @Test
    void insightListsAreCappedAtThreeItems() {
        AiAnalyticsInsightResponse.InsightItem item = AiAnalyticsInsightResponse.InsightItem.builder().title("x").build();
        AiAnalyticsInsightResponse res = AiAnalyticsInsightResponse.builder()
                .highlights(List.of(item, item, item, item, item))
                .bottlenecks(List.of(item))
                .recommendations(null)
                .build();

        AdminAiAnalyticsServiceImpl.limitInsightItems(res);

        assertEquals(3, res.getHighlights().size());
        assertEquals(1, res.getBottlenecks().size());
        assertNull(res.getRecommendations());
    }

    @Test
    void partnerHealthScoreIgnoresMissingRatingAndFulfillment() {
        PartnerAnalyticsResponse partner = PartnerAnalyticsResponse.builder()
                .networkFulfillmentRate(null)
                .avgNetworkRating(null)
                .riskWatchlist(List.of())
                .build();

        assertEquals(80.0, AdminAiAnalyticsServiceImpl.computePartnerHealthScore(partner), 0.001);
    }

    @Test
    void dailyTrendsIncludeDaysWithoutRequests() {
        when(rescueRequestRepository.getDailyOperationsTrends(any(), any()))
                .thenReturn(List.<Object[]>of(new Object[]{"2026-11-03", 4L, 2L, 1L}));

        RescueOperationsMetricsResponse res = service.getOperationsMetrics("CUSTOM", "2026-11-01", "2026-11-05");

        assertEquals(5, res.getDailyTrends().size());
        assertEquals("2026-11-01", res.getDailyTrends().get(0).getDate());
        assertEquals(0L, res.getDailyTrends().get(0).getTotal());
        assertEquals(4L, res.getDailyTrends().get(2).getTotal());
        assertEquals("2026-11-05", res.getDailyTrends().get(4).getDate());
    }

    @Test
    void daysInRangeCoversEveryVietnamDay() {
        List<String> days = AdminAnalyticsServiceImpl.daysInRange(
                OffsetDateTime.parse("2026-11-30T00:00+07:00"),
                OffsetDateTime.parse("2026-12-02T23:59:59+07:00"));

        assertEquals(List.of("2026-11-30", "2026-12-01", "2026-12-02"), days);
    }

    @Test
    void partnerMetricsAreNullWhenNoJobsOrRatings() {
        PartnerAnalyticsResponse res = service.getPartnerAnalytics("7_DAYS", null, null);

        assertNull(res.getNetworkFulfillmentRate());
        assertNull(res.getAvgNetworkRating());
    }

    @Test
    void topGarageWithHighSelfCancelGetsWarningNotExcellent() {
        // Hạng 1, 4.8 sao, hoàn thành 80% nhưng tự hủy 2/10 ca (20%)
        Object[] row = {1L, "Gara A", "0900000000", "Đà Nẵng", "BOTH", 4.8, 5L, true,
                10L, 8L, 2L, 5_000_000L, 500_000L, 12.0, 2L, 0L};
        when(rescueRequestRepository.getGaragePerformanceLeaderboard(any(), any()))
                .thenReturn(List.<Object[]>of(row));

        PartnerAnalyticsResponse res = service.getPartnerAnalytics("7_DAYS", null, null);

        assertEquals("WARNING", res.getTopGarages().get(0).getHealthBadge());
        assertEquals(1, res.getRiskWatchlist().size());
    }

    @Test
    void riskRuleNeedsEnoughRatingsBeforeFlaggingLowRating() {
        assertFalse(AdminAnalyticsServiceImpl.isGarageAtRisk(0, 2, 100.0, 0, 0.0, 0.0));
        assertTrue(AdminAnalyticsServiceImpl.isGarageAtRisk(0, 2, 100.0, 2, 3.0, 0.0));
    }

    @Test
    void customRangeRejectsReversedOrTooLongDates() {
        assertThrows(IllegalArgumentException.class,
                () -> service.getOperationsMetrics("CUSTOM", "2026-11-10", "2026-11-01"));
        assertThrows(IllegalArgumentException.class,
                () -> service.getOperationsMetrics("CUSTOM", "2025-01-01", "2026-11-01"));
        assertThrows(IllegalArgumentException.class,
                () -> service.getOperationsMetrics("CUSTOM", "01/11/2026", "2026-11-05"));
    }
}
