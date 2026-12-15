package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.GeminiApiKeyProvider;
import com.sras.backend.dto.request.AiChatRequest;
import com.sras.backend.dto.response.AiChatResponse;
import com.sras.backend.repository.CustomerVehicleRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageServicePriceRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.RatingRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.repository.ServiceRepository;
import com.sras.backend.service.FileStorageService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.text.Normalizer;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Trợ lý AI chat khi không gọi được Gemini (fallback theo từ khoá) — không cần DB.
 */
class AiChatFallbackTest {

    private static final String OFF_TOPIC_REPLY = "nằm ngoài phạm vi hỗ trợ";
    private static final Set<String> MOBILE_ISSUE_TYPES = Set.of(
            "OUT_OF_FUEL", "FLAT_TIRE", "DEAD_BATTERY", "ENGINE_FAILURE", "ACCIDENT", "OTHER");

    private GeminiAiDiagnosisServiceImpl service;
    private GarageRepository garageRepository;
    private AiChatGroundingBuilder groundingBuilder;

    @BeforeEach
    void setUp() {
        GeminiApiKeyProvider keyProvider = mock(GeminiApiKeyProvider.class);
        when(keyProvider.hasKeys()).thenReturn(false);
        garageRepository = mock(GarageRepository.class);
        groundingBuilder = mock(AiChatGroundingBuilder.class);
        when(garageRepository.findByStatusAndIsDeletedFalse(org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        service = new GeminiAiDiagnosisServiceImpl(
                mock(FileStorageService.class),
                new ObjectMapper(),
                garageRepository,
                mock(GarageServicePriceRepository.class),
                mock(ServiceRepository.class),
                mock(RescueRequestRepository.class),
                mock(CustomerVehicleRepository.class),
                mock(RatingRepository.class),
                mock(GarageStaffRepository.class),
                keyProvider,
                groundingBuilder,
                mock(org.springframework.transaction.PlatformTransactionManager.class),
                mock(MlServiceClient.class));
    }

    private AiChatResponse ask(String text) {
        return service.chat(AiChatRequest.builder()
                .messages(List.of(AiChatRequest.ChatMessage.builder().role("user").content(text).build()))
                .build());
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "Tôi muốn gửi yêu cầu cứu hộ",
            "Xe phát ra tiếng kêu lạ rồi tắt máy",
            "Xe ô tô báo mã code P0300 trên đồng hồ",
            "Trời mưa, thời tiết xấu, xe chết máy giữa đường",
            "Muốn dán phim cách nhiệt cho ô tô thì gara nào làm",
    })
    void vehicleMessagesAreNotRejectedAsOffTopic(String text) {
        assertFalse(ask(text).getReply().contains(OFF_TOPIC_REPLY), text);
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "Viết code Python sắp xếp mảng giúp tôi",
            "Làm một bài thơ về mùa thu",
            "Hôm nay thời tiết Hà Nội thế nào?",
            "Tư vấn giúp tôi mua laptop",
            "Tối nay xem phim gì hay?",
    })
    void unrelatedMessagesAreRejected(String text) {
        AiChatResponse r = ask(text);
        assertTrue(r.getReply().contains(OFF_TOPIC_REPLY), text);
        assertFalse(Boolean.TRUE.equals(r.getIsRescueProposal()));
    }

    @Test
    void decomposedVietnameseFromIosKeyboardIsStillMatched() {
        String nfd = Normalizer.normalize("Viết code Python giúp tôi, đây là bài tập lập trình", Normalizer.Form.NFD);
        assertTrue(ask(nfd).getReply().contains(OFF_TOPIC_REPLY));
    }

    @Test
    void vanDeIsNotMistakenForDeadBattery() {
        AiChatResponse r = ask("Xe tôi có vấn đề, chạy bình thường rồi tự nhiên giật");
        assertFalse(r.getProposedOrder() != null && "DEAD_BATTERY".equals(r.getProposedOrder().getIssueType()));
    }

    @Test
    void deadBatteryStillDetected() {
        assertEquals("DEAD_BATTERY", ask("Xe bấm đề không nổ, chắc hết bình").getProposedOrder().getIssueType());
    }

    @ParameterizedTest
    @ValueSource(strings = {"Xe hỏng nặng cần kéo về gara", "Xe bị tai nạn cần cẩu đi"})
    void towingProposalUsesIssueTypeMobileAccepts(String text) {
        AiChatResponse r = ask(text);
        assertTrue(Boolean.TRUE.equals(r.getIsRescueProposal()));
        assertTrue(MOBILE_ISSUE_TYPES.contains(r.getProposedOrder().getIssueType()), r.getProposedOrder().getIssueType());
    }

    @Test
    void englishEnumCodesInReplyAreReplacedWithVietnamese() {
        // Hai câu Gemini đã trả thật khi test
        assertEquals("xe máy bị thủng lốp khi đang di chuyển là sự cố **thủng lốp**. Bạn hãy tấp xe",
                GeminiAiDiagnosisServiceImpl.stripInternalCodes(
                        "xe máy bị thủng lốp khi đang di chuyển là sự cố **FLAT_TIRE**. Bạn hãy tấp xe"));
        assertEquals("bình ắc quy đã cạn (sự cố **hết ắc quy**). Bạn hãy",
                GeminiAiDiagnosisServiceImpl.stripInternalCodes("bình ắc quy đã cạn (sự cố **DEAD_BATTERY**). Bạn hãy"));
        assertEquals("Cứu hộ kéo xe cho ô tô", GeminiAiDiagnosisServiceImpl.stripInternalCodes("Cứu hộ TOWING cho CAR"));
    }

    @Test
    void otherInternalCodesAreRemoved() {
        assertEquals("Đèn báo áp suất dầu sáng.",
                GeminiAiDiagnosisServiceImpl.stripInternalCodes("Đèn báo áp suất dầu (DASH_LIGHT_OIL) sáng."));
    }

    @Test
    void normalTextIsUntouched() {
        String s = "**Gara AutoCare Hội An** đang trực Online, phí **30.000 đ**, xe SH 150i, lốp 2.50-17, mã lỗi P0300.";
        assertEquals(s, GeminiAiDiagnosisServiceImpl.stripInternalCodes(s));
    }

    @Test
    void accidentTowingIsAccident() {
        assertEquals("ACCIDENT", ask("Xe bị tai nạn cần cẩu đi").getProposedOrder().getIssueType());
    }

    // ---------- Gara / phí trong câu trả lời fallback phải giống app ----------

    private static final double LAT = 10.73, LNG = 106.71;

    /** Minh Quang gần nhất nhưng tạm không nhận đơn, Hòa Quý sẵn sàng, AutoCare ở Đà Nẵng ngoại tuyến */
    private void givenGarages() {
        when(garageRepository.findByStatusAndIsDeletedFalse(org.mockito.ArgumentMatchers.any())).thenReturn(new java.util.ArrayList<>(List.of(
                garage(30, "Gara Minh Quang", 10.7365, 106.7214, true),
                garage(10, "Gara Hòa Quý", 10.7500, 106.7300, true),
                garage(5, "Gara AutoCare Đà Nẵng", 15.9800, 108.2500, false))));
        when(groundingBuilder.nearbyGarages(LAT, LNG, com.sras.backend.entity.enums.VehicleType.MOTORBIKE)).thenReturn(Map.of(
                30L, nearby(30, "Gara Minh Quang", 1.9, false), 10L, nearby(10, "Gara Hòa Quý", 4.0, true)));
        when(groundingBuilder.rescueFee(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyDouble()))
                .thenAnswer(inv -> 10_000L + Math.round((double) inv.getArgument(1) * 5_000));
    }

    private AiChatResponse askAt(String text) {
        return service.chat(AiChatRequest.builder()
                .messages(List.of(AiChatRequest.ChatMessage.builder().role("user").content(text).build()))
                .lat(LAT).lng(LNG).build());
    }

    @Test
    void nearestGarageThatCannotTakeOrdersIsNotPreselected() {
        givenGarages();
        AiChatResponse r = askAt("Gara nào gần tôi nhất?");
        assertTrue(r.getReply().contains("Gara Minh Quang"));
        assertTrue(r.getReply().contains("1.9 km") || r.getReply().contains("1,9 km"), "khoảng cách đường bộ như app: " + r.getReply());
        assertEquals(null, r.getProposedOrder().getGarageId(), "gara tạm không nhận đơn → để hệ thống tự điều phối");
        assertEquals(null, r.getProposedOrder().getGarageName());
        assertEquals("19500", r.getProposedOrder().getEstimatedTravelFee().replaceAll("\\D", ""), "phí theo bảng giá cấu hình");
    }

    @Test
    void availableGarageIsKeptInProposal() {
        givenGarages();
        AiChatResponse r = askAt("Phí di chuyển tới Gara Hòa Quý bao nhiêu?");
        assertEquals(10L, r.getProposedOrder().getGarageId());
        assertEquals("Gara Hòa Quý", r.getProposedOrder().getGarageName());
        assertFalse(r.getReply().contains("15.000đ/km"), "không còn công thức phí cũ");
    }

    @Test
    void farGarageUsesRoadDistanceEstimateAndConfiguredFee() {
        givenGarages();
        AiChatResponse r = askAt("Phí di chuyển tới gara autocare đà nẵng bao nhiêu?");
        double km = r.getProposedOrder().getDistanceKm();
        assertTrue(km > 600 && km < 900, "chim bay ~606 km × 1,3: " + km);
        org.mockito.Mockito.verify(groundingBuilder).rescueFee(
                org.mockito.ArgumentMatchers.eq(com.sras.backend.entity.enums.VehicleType.MOTORBIKE), org.mockito.ArgumentMatchers.eq(km));
        assertEquals(null, r.getProposedOrder().getGarageId(), "gara ngoại tuyến / ngoài bán kính không được chọn sẵn");
    }

    @Test
    void shortConfirmationUsesIssueFromEarlierMessages() {
        givenGarages();
        AiChatResponse r = service.chat(AiChatRequest.builder().lat(LAT).lng(LNG).messages(List.of(
                AiChatRequest.ChatMessage.builder().role("user").content("Xe máy tôi hết xăng ở Quận 7, gara nào đang rảnh?").build(),
                AiChatRequest.ChatMessage.builder().role("assistant").content("Hiện gara gần bạn đang tạm không nhận đơn.").build(),
                AiChatRequest.ChatMessage.builder().role("user").content("Ok, đặt cho tôi luôn").build())).build());
        assertTrue(r.getIsRescueProposal());
        assertEquals("OUT_OF_FUEL", r.getProposedOrder().getIssueType(), "nhớ sự cố ở tin nhắn trước");
    }

    @Test
    void confirmationWordInsideALongQuestionIsNotAConfirmation() {
        givenGarages();
        // "có" ở đầu câu hỏi dài → vẫn là câu hỏi thông tin, không phải xác nhận đặt đơn
        AiChatResponse r = askAt("Có gara nào đang online quanh đây để tôi hỏi thăm giá trước không vậy bạn ơi?");
        assertTrue(r.getReply().contains("đang trực Online"), r.getReply());
    }

    @Test
    void freeGarageQuestionUsesRealAvailabilityNotOrderCount() {
        givenGarages();
        AiChatResponse r = askAt("Gara nào đang rảnh, đến nhanh nhất?");
        assertTrue(r.getReply().contains("**Gara Minh Quang** — Tạm không nhận đơn"), r.getReply());
        assertTrue(r.getReply().contains("**Gara Hòa Quý** — Sẵn sàng nhận đơn ngay"));
        assertFalse(r.getReply().contains("AutoCare"), "không liệt kê gara ngoài bán kính");
        assertEquals(10L, r.getProposedOrder().getGarageId());
    }

    @Test
    void noFreeGarageAroundIsSaidHonestly() {
        givenGarages();
        when(groundingBuilder.nearbyGarages(LAT, LNG, com.sras.backend.entity.enums.VehicleType.MOTORBIKE))
                .thenReturn(Map.of(30L, nearby(30, "Gara Minh Quang", 1.9, false)));
        AiChatResponse r = askAt("Gara nào rảnh?");
        assertFalse(r.getReply().contains("Sẵn sàng nhận đơn ngay"), r.getReply());
        assertTrue(r.getReply().contains("hệ thống sẽ tự tìm gara"));
        assertEquals(null, r.getProposedOrder().getGarageId());
    }

    @Test
    void withoutGpsRescueProposalAsksForLocation() {
        AiChatResponse r = ask("Xe máy tôi hết bình ắc quy, đề không nổ, cứu tôi");
        assertEquals("DEAD_BATTERY", r.getProposedOrder().getIssueType());
        assertTrue(r.getReply().contains("bật định vị"), r.getReply());
    }

    @Test
    void withoutGpsNoFeeIsInvented() {
        givenGarages();
        AiChatResponse r = ask("Gara nào gần tôi nhất?");
        assertEquals("Tính theo khoảng cách thực tế", r.getProposedOrder().getEstimatedTravelFee());
    }

    // ---------- Chính sách & nghiệp vụ hệ thống SRAS trong fallback ----------

    @Test
    void srasDepositAndBomPolicyAnsweredAccuratelyWithoutProposal() {
        AiChatResponse r = ask("Bom đơn bao nhiêu lần thì bị bắt đặt cọc? Làm sao để được gỡ cọc?");
        assertFalse(Boolean.TRUE.equals(r.getIsRescueProposal()));
        assertTrue(r.getReply().contains("2 lần bom đơn cộng dồn"), r.getReply());
        assertTrue(r.getReply().contains("50.000 đ"), r.getReply());
        assertTrue(r.getReply().contains("2 đơn có cọc"), r.getReply());
    }

    @Test
    void srasQuoteAndDeclinePolicyAnsweredAccurately() {
        AiChatResponse r = ask("Nếu thợ đến báo giá cao quá tôi từ chối không sửa thì phải trả bao nhiêu?");
        assertFalse(Boolean.TRUE.equals(r.getIsRescueProposal()));
        assertTrue(r.getReply().contains("0 đ"), r.getReply());
        assertTrue(r.getReply().contains("phí cứu hộ/di chuyển"), r.getReply());
        assertTrue(r.getReply().contains("500.000 đ"), r.getReply());
    }

    @Test
    void srasNightAndHolidayPricingUsesLiveSummary() {
        when(groundingBuilder.buildLivePricingSummary())
                .thenReturn("• Xe máy (khung giờ đêm: 22:00 - 06:00): Ban ngày 30.000 đ | Ban đêm 40.000 đ");
        AiChatResponse r = ask("Phí cứu hộ ban đêm tính từ mấy giờ đến mấy giờ? Cứu hộ ngày lễ tết có phụ thu không?");
        assertFalse(Boolean.TRUE.equals(r.getIsRescueProposal()));
        assertTrue(r.getReply().contains("22:00 - 06:00"), r.getReply());
        assertTrue(r.getReply().contains("40.000 đ"), r.getReply());
    }

    @Test
    void srasPaymentVoipComplaintEmergencyAndPartnerQuestionsAnsweredAccurately() {
        AiChatResponse pay = ask("SRAS hỗ trợ thanh toán bằng cách nào? Có chuyển khoản QR / PayOS không?");
        assertFalse(Boolean.TRUE.equals(pay.getIsRescueProposal()));
        assertTrue(pay.getReply().contains("VietQR / PayOS"), pay.getReply());
        assertTrue(pay.getReply().contains("Tiền mặt"), pay.getReply());

        AiChatResponse voip = ask("Làm sao gọi miễn phí cho thợ trên app?");
        assertFalse(Boolean.TRUE.equals(voip.getIsRescueProposal()));
        assertTrue(voip.getReply().contains("Gọi miễn phí"), voip.getReply());

        AiChatResponse complaint = ask("Làm sao khiếu nại khi bị thợ báo giá sai hoặc bị tố oan bom đơn?");
        assertFalse(Boolean.TRUE.equals(complaint.getIsRescueProposal()));
        assertTrue(complaint.getReply().contains("Giải trình"), complaint.getReply());
        assertTrue(complaint.getReply().contains("Khiếu nại"), complaint.getReply());

        AiChatResponse compare = ask("Cứu hộ khẩn cấp khác gì với chọn gara trực tiếp?");
        assertFalse(Boolean.TRUE.equals(compare.getIsRescueProposal()));
        assertTrue(compare.getReply().contains("10 km"), compare.getReply());
        assertTrue(compare.getReply().contains("Chọn gara trực tiếp"), compare.getReply());

        AiChatResponse partner = ask("Tôi muốn đăng ký làm đối tác Gara trên SRAS thì cần điều kiện gì? Chiết khấu bao nhiêu? Ví tối thiểu bao nhiêu?");
        assertFalse(Boolean.TRUE.equals(partner.getIsRescueProposal()));
        assertTrue(partner.getReply().contains("15%"), partner.getReply());
        assertTrue(partner.getReply().contains("500.000 đ"), partner.getReply());
        assertTrue(partner.getReply().contains("Email đã xác thực OTP"), partner.getReply());
    }

    private static com.sras.backend.entity.Garage garage(long id, String name, double lat, double lng, boolean online) {
        com.sras.backend.entity.Garage g = new com.sras.backend.entity.Garage();
        g.setId(id);
        g.setName(name);
        g.setLat(lat);
        g.setLng(lng);
        g.setIsOnline(online);
        g.setAddress("Địa chỉ " + name);
        g.setPhone("0900000000");
        return g;
    }

    private static com.sras.backend.dto.response.NearbyGarageResponse nearby(long id, String name, double km, boolean available) {
        return com.sras.backend.dto.response.NearbyGarageResponse.builder().id(id).name(name).distanceKm(km).available(available)
                .estimatedEtaMin((int) Math.max(5, km * 3)).estimatedRescueFee(20_000L).build();
    }
}
