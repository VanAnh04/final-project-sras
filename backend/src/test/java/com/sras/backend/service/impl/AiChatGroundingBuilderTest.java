package com.sras.backend.service.impl;

import com.sras.backend.dto.response.NearbyGarageResponse;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageServicePrice;
import com.sras.backend.entity.Service;
import com.sras.backend.entity.ServiceCategory;
import com.sras.backend.entity.enums.Capability;
import com.sras.backend.entity.enums.GarageStatus;
import com.sras.backend.entity.enums.ServiceUnit;
import com.sras.backend.entity.enums.VehicleType;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageServicePriceRepository;
import com.sras.backend.repository.RatingRepository;
import com.sras.backend.repository.ServiceCategoryRepository;
import com.sras.backend.repository.ServiceRepository;
import com.sras.backend.service.GarageService;
import com.sras.backend.service.RescuePricingConfigService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Dữ liệu thật đưa vào prompt Trợ lý AI chat — không cần DB.
 */
class AiChatGroundingBuilderTest {

    private static final double LAT = 10.73, LNG = 106.71;
    /** Mã enum / trạng thái nội bộ không được lọt vào prompt (AI hay chép nguyên văn ra cho khách) */
    private static final Pattern INTERNAL_CODE = Pattern.compile(
            "(?<![\\p{L}\\p{N}_])(READY|NO_STAFF|NO_VEHICLE|LOW_BALANCE|OFFLINE|BOTH|MOTORBIKE|CAR|LAN|[A-Z]+_[A-Z_]+)(?![\\p{L}\\p{N}_])");

    private GarageRepository garageRepository;
    private RatingRepository ratingRepository;
    private GarageService garageService;
    private RescuePricingConfigService pricing;
    private GarageServicePriceRepository priceRepository;
    private ServiceRepository serviceRepository;
    private ServiceCategoryRepository categoryRepository;
    private AiChatGroundingBuilder builder;

    private ServiceCategory bikeTire, carTire, bikeBattery;

    @BeforeEach
    void setUp() {
        garageRepository = mock(GarageRepository.class);
        ratingRepository = mock(RatingRepository.class);
        garageService = mock(GarageService.class);
        pricing = mock(RescuePricingConfigService.class);
        priceRepository = mock(GarageServicePriceRepository.class);
        serviceRepository = mock(ServiceRepository.class);
        categoryRepository = mock(ServiceCategoryRepository.class);
        builder = new AiChatGroundingBuilder(garageRepository, ratingRepository, garageService, pricing,
                priceRepository, serviceRepository, categoryRepository);

        when(garageRepository.findByStatusAndIsDeletedFalse(GarageStatus.APPROVED))
                .thenReturn(List.of(garage(5, "Gara AutoCare Đà Nẵng", false), garage(30, "Gara Minh Quang", true)));
        when(ratingRepository.aggregateByGarages(any())).thenReturn(List.of(agg(5, 4.6, 16), agg(30, 4.0, 1)));

        bikeTire = category(34, "Lốp xe", Capability.MOTORBIKE);
        carTire = category(25, "Lốp và bánh xe", Capability.CAR);
        bikeBattery = category(29, "Ắc quy (Xe máy)", Capability.MOTORBIKE);
        when(categoryRepository.findAll()).thenReturn(List.of(bikeTire, carTire, bikeBattery,
                category(15, "Động cơ", Capability.CAR)));
        when(pricing.calculateRescueFee(eq(VehicleType.CAR), anyDouble(), any())).thenReturn(30_000L);
    }

    // ---------- Không có GPS ----------

    @Test
    void withoutGpsAsksForLocationAndListsNoGarage() {
        String g = builder.build(null, null, null, "xe tôi hết bình, đề không nổ");
        assertTrue(g.contains("CHƯA CÓ VỊ TRÍ GPS"), g);
        assertTrue(g.contains("garageId = null"));
        assertFalse(g.contains("Mã hệ thống"), "không có gara nào được phép đề xuất khi chưa có GPS");
        verify(garageService, never()).getNearbyGarages(any(), any(), any(), any());
    }

    // ---------- Gara quanh khách ----------

    @Test
    void usesNearbyGarageDataOfTheAppWithAvailabilityInVietnamese() {
        when(garageService.getNearbyGarages(LAT, LNG, null, AiChatGroundingBuilder.SEARCH_RADIUS_KM)).thenReturn(List.of(
                nearby(30, "Gara Minh Quang", 1.9, "LOW_BALANCE", 20_000L),
                nearby(22, "Gara Ngọc Vĩnh", 2.5, "NO_STAFF", 20_000L),
                nearby(10, "Gara Hòa Quý", 3.1, "READY", 25_000L)));

        String g = builder.build(LAT, LNG, null, "gara nào gần tôi nhất?");

        assertTrue(g.contains("Gara \"Gara Minh Quang\" [Mã hệ thống: 30"));
        assertTrue(g.contains("1.9 km"), "khoảng cách đường bộ giống app, không tự tính chim bay");
        assertTrue(g.contains("Xe máy: 20.000 đ | Ô tô: 30.000 đ"), "phí theo bảng giá cấu hình: " + g);
        assertTrue(g.contains("SẴN SÀNG NHẬN ĐƠN NGAY"));
        assertTrue(g.contains("TẠM KHÔNG NHẬN ĐƠN (hiện chưa có thợ rảnh)"));
        assertFalse(g.contains("ví"), "không lộ lý do nội bộ (số dư ví) của gara");
        assertNoInternalCodes(g);
    }

    @Test
    void knownVehicleTypeFiltersGaragesAndShowsOnlyThatFee() {
        when(garageService.getNearbyGarages(LAT, LNG, VehicleType.CAR, AiChatGroundingBuilder.SEARCH_RADIUS_KM))
                .thenReturn(List.of(nearby(10, "Gara Hòa Quý", 3.1, "READY", 45_000L)));

        String g = builder.build(LAT, LNG, null, "ô tô của tôi bị thủng lốp");

        assertTrue(g.contains("Ô tô: 45.000 đ"), g);
        assertFalse(g.contains("Xe máy: "));
        verify(pricing, never()).calculateRescueFee(any(), anyDouble(), any());
    }

    @Test
    void appVehicleTypeWinsOverGuessFromText() {
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        builder.build(LAT, LNG, "MOTORBIKE", "giống ô tô của bạn tôi");
        verify(garageService).getNearbyGarages(LAT, LNG, VehicleType.MOTORBIKE, AiChatGroundingBuilder.SEARCH_RADIUS_KM);
    }

    @Test
    void keepsFiveNearestPlusGarageNamedByCustomer() {
        List<NearbyGarageResponse> list = new ArrayList<>();
        for (int i = 1; i <= 8; i++) list.add(nearby(100 + i, "Gara Số " + i, i * 1.0, "READY", 20_000L));
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(list);

        String g = builder.build(LAT, LNG, null, "cho tôi đặt gara số 8 nhé");

        for (int i = 1; i <= 5; i++) assertTrue(g.contains("\"Gara Số " + i + "\""), "gara gần thứ " + i);
        assertFalse(g.contains("\"Gara Số 6\""));
        assertFalse(g.contains("\"Gara Số 7\""));
        assertTrue(g.contains("\"Gara Số 8\""), "gara khách nhắc tên vẫn có dù ở xa hơn");
    }

    @Test
    void noGarageInRadiusSaysSoAndFallsBackToAutoDispatch() {
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        String g = builder.build(LAT, LNG, null, "xe máy hết xăng");
        assertTrue(g.contains("KHÔNG có gara nào đang trực online trong bán kính 20 km"), g);
        assertTrue(g.contains("1900 6868"));
        assertFalse(g.contains("Mã hệ thống"));
    }

    // ---------- Gara uy tín nhất ----------

    @Test
    void topRatedIsHighestStarsAndCarriesNoSystemId() {
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        String g = builder.build(LAT, LNG, null, "gara nào uy tín nhất");
        assertTrue(g.contains("\"Gara AutoCare Đà Nẵng\" — ⭐ 4.6/5.0 sao (từ 16 lượt đánh giá thực tế) — Ngoại tuyến"), g);
        String topSection = g.substring(0, g.indexOf("=== GARA ĐANG TRỰC"));
        assertFalse(topSection.contains("Mã hệ thống"), "gara uy tín có thể ở xa/ngoại tuyến → không cho đề xuất đơn");
        assertFalse(topSection.contains("Minh Quang"), "chỉ đúng 1 gara");
    }

    @Test
    void allGaragesUnratedIsReportedHonestly() {
        when(ratingRepository.aggregateByGarages(any())).thenReturn(List.of());
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        assertTrue(builder.build(LAT, LNG, null, "gara nào tốt nhất").contains("CHƯA CÓ lượt đánh giá nào"));
    }

    // ---------- Bảng giá ----------

    @Test
    void pricesOnlyForMentionedCategoryAndVehicleType() {
        when(garageService.getNearbyGarages(any(), any(), any(), any()))
                .thenReturn(List.of(nearby(30, "Gara Minh Quang", 1.9, "READY", 20_000L)));
        when(serviceRepository.findActiveByCategoryIdsWithCategory(any())).thenReturn(List.of(
                service(1, bikeTire, "Vá lốp không săm", 50_000L, 80_000L)));
        when(priceRepository.findActiveByGarageIdsAndCategoryIds(any(), any())).thenReturn(List.of(
                price(30, service(1, bikeTire, "Vá lốp không săm", 50_000L, 80_000L), 60_000L)));

        String g = builder.build(LAT, LNG, null, "xe máy tôi bị thủng lốp, vá bao nhiêu tiền?");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Collection<Long>> cats = ArgumentCaptor.forClass(Collection.class);
        verify(serviceRepository).findActiveByCategoryIdsWithCategory(cats.capture());
        assertEquals(List.of(34L), new ArrayList<>(cats.getValue()), "chỉ nhóm lốp xe máy, không lấy lốp ô tô / ắc quy");
        assertTrue(g.contains("• [Lốp xe] Vá lốp không săm: 50.000 đ - 80.000 đ / lần"), g);
        assertTrue(g.contains("Giá niêm yết của gara \"Gara Minh Quang\": Vá lốp không săm: 60.000 đ"));
        assertNoInternalCodes(g);
    }

    @Test
    void serviceMatchingCustomersBikeModelIsListedFirst() {
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        when(serviceRepository.findActiveByCategoryIdsWithCategory(any())).thenReturn(List.of(
                service(1, bikeBattery, "Bình ắc quy GS GT6A", 345_000L, 380_000L),
                service(2, bikeBattery, "Bình ắc quy GS GTZ5S Honda Vision", 420_000L, 460_000L)));

        String g = builder.build(LAT, LNG, null, "xe Vision của tôi hết bình ắc quy");

        assertTrue(g.indexOf("Honda Vision") < g.indexOf("GS GT6A"), g);
    }

    @Test
    void noRepairKeywordMeansNoPriceQueryAndNoInventedPrice() {
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        String g = builder.build(LAT, LNG, null, "chào bạn, app này dùng làm gì?");
        assertTrue(g.contains("TUYỆT ĐỐI KHÔNG tự bịa giá"));
        verify(serviceRepository, never()).findActiveByCategoryIdsWithCategory(any());
        verify(priceRepository, never()).findActiveByGarageIdsAndCategoryIds(any(), any());
    }

    @Test
    void partOfAWordDoesNotTriggerCategory() {
        // "vá" không được khớp trong "vấn"; "pô" không khớp "pông"
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        builder.build(LAT, LNG, null, "tôi có vấn đề muốn hỏi");
        verify(serviceRepository, never()).findActiveByCategoryIdsWithCategory(any());
    }

    // ---------- Chính sách & biểu phí hệ thống SRAS ----------

    @Test
    void srasPolicyQuestionsIncludeVerifiedPolicySectionsAndLivePricing() {
        when(garageService.getNearbyGarages(any(), any(), any(), any())).thenReturn(List.of());
        when(pricing.getAllConfigs()).thenReturn(List.of(
                com.sras.backend.dto.response.RescuePricingConfigResponse.builder()
                        .vehicleType(VehicleType.MOTORBIKE)
                        .baseKm(2.0).baseFareDay(30_000L).baseFareNight(40_000L)
                        .kmTier2Limit(10.0).feePerKmTier2Day(10_000L).feePerKmTier2Night(13_000L)
                        .feePerKmTier3Day(7_000L).feePerKmTier3Night(9_000L)
                        .nightStartHour((short) 22).nightStartMinute((short) 0)
                        .nightEndHour((short) 6).nightEndMinute((short) 0)
                        .holidaySurgeEnabled(false).holidaySurchargePct((short) 0)
                        .cancelCompensationRate(0.30).build()));

        String depositG = builder.build(LAT, LNG, null, "Bom đơn bao nhiêu lần thì bị bắt đặt cọc 50.000đ?");
        assertTrue(depositG.contains("2 lần bom đơn cộng dồn"), depositG);
        assertTrue(depositG.contains("2 đơn cứu hộ có cọc"), depositG);
        assertTrue(depositG.contains("bảo lưu vào số dư cọc"), depositG);
        assertNoInternalCodes(depositG);

        String quoteG = builder.build(LAT, LNG, null, "Sửa tại chỗ có phát sinh chi phí tại gara không? Nếu từ chối báo giá thì sao?");
        assertTrue(quoteG.contains("500.000đ"), quoteG);
        assertTrue(quoteG.contains("Từ chối báo giá"), quoteG);
        assertNoInternalCodes(quoteG);

        String nightG = builder.build(LAT, LNG, null, "Phí cứu hộ ban đêm tính từ mấy giờ? Ngày lễ tết có phụ thu không?");
        assertTrue(nightG.contains("22:00 - 06:00"), nightG);
        assertTrue(nightG.contains("30.000 đ"), nightG);
        assertTrue(nightG.contains("40.000 đ"), nightG);
        assertTrue(nightG.contains("Phụ phí ngày lễ/tết"), nightG);
        assertNoInternalCodes(nightG);

        String payG = builder.build(LAT, LNG, null, "SRAS có hỗ trợ chuyển khoản QR PayOS không?");
        assertTrue(payG.contains("VietQR / PayOS"), payG);
        assertTrue(payG.contains("Tiền mặt"), payG);
        assertNoInternalCodes(payG);

        String partnerG = builder.build(LAT, LNG, null, "Tôi muốn đăng ký làm đối tác Gara trên SRAS thì chiết khấu và ví tối thiểu bao nhiêu?");
        assertTrue(partnerG.contains("15%"), partnerG);
        assertTrue(partnerG.contains("500.000đ"), partnerG);
        assertTrue(partnerG.contains("CCCD mặt trước"), partnerG);
        assertNoInternalCodes(partnerG);
    }

    // ---------- Transaction ----------

    @Test
    void groundingRunsInShortReadOnlyTransactionAndChatHoldsNone() throws Exception {
        Transactional build = AiChatGroundingBuilder.class
                .getMethod("build", Double.class, Double.class, String.class, String.class).getAnnotation(Transactional.class);
        assertNotNull(build);
        assertTrue(build.readOnly());

        Transactional chat = GeminiAiDiagnosisServiceImpl.class
                .getMethod("chat", com.sras.backend.dto.request.AiChatRequest.class).getAnnotation(Transactional.class);
        assertNotNull(chat, "chat() phải ghi đè @Transactional của class");
        assertEquals(Propagation.NOT_SUPPORTED, chat.propagation(), "không giữ kết nối DB khi chờ Gemini");
    }

    // ---------- helpers ----------

    private static void assertNoInternalCodes(String g) {
        var m = INTERNAL_CODE.matcher(g);
        assertFalse(m.find(), () -> "lọt mã nội bộ: " + m.group());
    }

    private static Garage garage(long id, String name, boolean online) {
        Garage g = new Garage();
        g.setId(id);
        g.setName(name);
        g.setIsOnline(online);
        g.setAddress("Địa chỉ " + name);
        return g;
    }

    private static RatingRepository.GarageRatingAgg agg(long garageId, double stars, long cnt) {
        return new RatingRepository.GarageRatingAgg() {
            public Long getGarageId() { return garageId; }
            public Double getAvgStars() { return stars; }
            public Long getCnt() { return cnt; }
        };
    }

    private static NearbyGarageResponse nearby(long id, String name, double km, String status, long fee) {
        return NearbyGarageResponse.builder().id(id).name(name).distanceKm(km).availabilityStatus(status)
                .available("READY".equals(status)).estimatedRescueFee(fee).estimatedEtaMin((int) Math.max(5, km * 3))
                .capability(Capability.BOTH).isOnline(true).ratingCount(0).avgRating(null)
                .address("Q7").phone("0865131234").build();
    }

    private static ServiceCategory category(long id, String name, Capability vt) {
        ServiceCategory c = new ServiceCategory();
        c.setId(id);
        c.setName(name);
        c.setVehicleType(vt);
        c.setIsActive(true);
        return c;
    }

    private static Service service(long id, ServiceCategory c, String name, long min, long max) {
        Service s = new Service();
        s.setId(id);
        s.setCategory(c);
        s.setName(name);
        s.setMinPrice(min);
        s.setMaxPrice(max);
        s.setUnit(ServiceUnit.LAN);
        return s;
    }

    private static GarageServicePrice price(long garageId, Service s, long amount) {
        GarageServicePrice p = new GarageServicePrice();
        p.setGarage(garage(garageId, "x", true));
        p.setService(s);
        p.setPrice(amount);
        p.setIsActive(true);
        return p;
    }

}
