package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.GeminiApiKeyProvider;
import com.sras.backend.dto.request.AiDiagnosisRequest;
import com.sras.backend.dto.response.AiDiagnosisResponse;
import com.sras.backend.entity.CustomerVehicle;
import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.VehicleType;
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
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code /api/ai/diagnose} khi bật ml-service: ML chắc chắn thì không gọi Gemini; ML không chắc / mâu thuẫn thì hỏi
 * Gemini; ml-service lỗi thì dự phòng bằng Gemini, Gemini cũng lỗi thì dùng bộ dò từ khóa. Kiểm tra đầu vào (loại
 * xe, ảnh không phải xe, mô tả lạc đề) và ràng buộc phương tiện (xe điện, máy dầu, ô tô). Xe điện chưa qua mô hình
 * tự train (chỉ học ô tô / xe máy xăng-dầu) ⇒ đi thẳng Gemini → bộ dò từ khóa. Không cần DB.
 */
class MlDiagnosisFlowTest {

    private FileStorageService fileStorageService;
    private GeminiApiKeyProvider geminiApiKeyProvider;
    private MlServiceClient mlServiceClient;
    private CustomerVehicleRepository customerVehicleRepository;
    private GeminiAiDiagnosisServiceImpl service;

    @BeforeEach
    void setUp() {
        fileStorageService = mock(FileStorageService.class);
        geminiApiKeyProvider = mock(GeminiApiKeyProvider.class);
        mlServiceClient = mock(MlServiceClient.class);
        when(mlServiceClient.isEnabled()).thenReturn(true);
        when(mlServiceClient.isEscalateToGemini()).thenReturn(true);
        when(geminiApiKeyProvider.hasKeys()).thenReturn(true);
        customerVehicleRepository = mock(CustomerVehicleRepository.class);

        service = new GeminiAiDiagnosisServiceImpl(fileStorageService, new ObjectMapper(),
                mock(GarageRepository.class), mock(GarageServicePriceRepository.class), mock(ServiceRepository.class),
                mock(RescueRequestRepository.class), customerVehicleRepository,
                mock(RatingRepository.class), mock(GarageStaffRepository.class), geminiApiKeyProvider,
                mock(AiChatGroundingBuilder.class), mock(org.springframework.transaction.PlatformTransactionManager.class),
                mlServiceClient);
        service.initKnowledgeBase();
    }

    private static AiDiagnosisRequest request(String symptom, List<String> photoUrls) {
        return AiDiagnosisRequest.builder()
                .vehicleType("MOTORBIKE").vehicleModel("Honda Vision")
                .symptomDescription(symptom).photoUrls(photoUrls).build();
    }

    private static AiDiagnosisRequest request(String vehicleType, String vehicleModel, String symptom) {
        return AiDiagnosisRequest.builder()
                .vehicleType(vehicleType).vehicleModel(vehicleModel).symptomDescription(symptom).build();
    }

    private static User customer() {
        User user = new User();
        user.setId(7L);
        return user;
    }

    private static CustomerVehicle vehicle(User owner, VehicleType type, String brand, String model, boolean isDefault) {
        CustomerVehicle v = new CustomerVehicle();
        v.setCustomer(owner);
        v.setVehicleType(type);
        v.setBrand(brand);
        v.setModel(model);
        v.setIsDefault(isDefault);
        return v;
    }

    private static MlServiceClient.MlDiagnosis ml(String label, double confidence, boolean uncertain, String... flags) {
        return new MlServiceClient.MlDiagnosis(label, label, confidence, uncertain, "TEXT", List.of(flags));
    }

    @Test
    void confidentMlLabelIsUsedAndGeminiIsNotCalled() throws Exception {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("FLAT_TIRE", 0.93, false)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("xe cán đinh xì hết hơi", null));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_ML, res.getDiagnosisSource());
        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
        assertEquals(93, res.getConfidenceScore());
        assertEquals("CAO", res.getConfidence());
        assertTrue(res.getAiFlags().isEmpty());
        assertFalse(res.getTroubleshootingSteps().isEmpty());
        assertTrue(res.getAutoFilledNote().startsWith("Honda Vision: xe cán đinh xì hết hơi"));
        verify(geminiApiKeyProvider, never()).hasKeys();
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void mlLabelWinsOverKeywords() {
        // Bộ dò từ khóa thấy chữ "bánh" sẽ đoán FLAT_TIRE; mô hình đoán DEAD_BATTERY thì phải theo mô hình
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("DEAD_BATTERY", 0.81, false)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("bấm đề bánh không quay, đèn mờ", null));

        assertEquals("DEAD_BATTERY", res.getSuggestedIssueType());
        assertEquals("CAO", res.getConfidence());
    }

    @Test
    void uncertainAndInvalidImageAddWarningsFirst() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(
                ml("DEAD_BATTERY", 0.35, true, MlServiceClient.FLAG_LOW_CONFIDENCE, MlServiceClient.FLAG_INVALID_IMAGE)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("đề không lên", null));

        assertEquals("CAN_KIEM_TRA", res.getConfidence());
        assertEquals(35, res.getConfidenceScore());
        assertEquals(List.of(MlServiceClient.FLAG_LOW_CONFIDENCE, MlServiceClient.FLAG_INVALID_IMAGE), res.getAiFlags());
        assertTrue(res.getTroubleshootingSteps().get(0).contains("không phải ảnh xe"));
        assertTrue(res.getTroubleshootingSteps().get(1).contains("chưa chắc chắn"));
    }

    @Test
    void lowConfidenceDoesNotAssertDiagnosis() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(
                ml("DEAD_BATTERY", 0.31, true, MlServiceClient.FLAG_LOW_CONFIDENCE)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("hôm nay trời đẹp quá", null));

        assertEquals("CAN_KIEM_TRA", res.getConfidence());
        assertTrue(res.getDiagnosedIssue().startsWith("Chưa chắc chắn — có thể: "));
        assertTrue(res.getTroubleshootingSteps().get(0).startsWith("AI chưa chắc chắn"));
    }

    @Test
    void imageWithoutEvidenceAndNoTextIsUndetermined() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(
                ml("OTHER", 0.0, true, MlServiceClient.FLAG_INVALID_IMAGE, MlServiceClient.FLAG_LOW_CONFIDENCE)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("", null));

        assertTrue(res.getDiagnosedIssue().startsWith("Chưa xác định được sự cố"));
        assertEquals(0, res.getConfidenceScore());
    }

    @Test
    void mediumConfidenceIsTrungBinh() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("OUT_OF_FUEL", 0.6, false)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("xe tắt giữa đường", null));

        assertEquals("TRUNG_BINH", res.getConfidence());
        assertEquals("OUT_OF_FUEL", res.getSuggestedIssueType());
    }

    @Test
    void unknownLabelBecomesOther() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("SOMETHING_NEW", 0.9, false)));

        assertEquals("OTHER", service.diagnoseBreakdown(null, request("abc", null)).getSuggestedIssueType());
    }

    @Test
    void mlFailureFallsBackToGemini() throws Exception {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.empty());
        when(geminiApiKeyProvider.executeWithFailover(any())).thenReturn(AiDiagnosisResponse.builder()
                .diagnosedIssue("Thủng lốp").suggestedIssueType("FLAT_TIRE").build());

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("thủng lốp rồi", null));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_GEMINI, res.getDiagnosisSource());
        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
        verify(geminiApiKeyProvider).executeWithFailover(any());
    }

    @Test
    void mlAndGeminiFailureFallsBackToKeywords() throws Exception {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.empty());
        when(geminiApiKeyProvider.executeWithFailover(any())).thenThrow(new IllegalStateException("Gemini lỗi"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("thủng lốp rồi", null));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_RULE_BASED, res.getDiagnosisSource());
        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
    }

    @Test
    @SuppressWarnings("unchecked")
    void uploadedPhotosAreSentToMl() {
        when(fileStorageService.getFileData("abc.jpg")).thenReturn(new byte[]{9, 9});
        when(fileStorageService.getFileData("missing.png")).thenReturn(null);
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("ACCIDENT", 0.97, false)));

        service.diagnoseBreakdown(null, request("", List.of("/uploads/abc.jpg", "/uploads/missing.png")));

        ArgumentCaptor<List<MlServiceClient.MlImage>> captor = ArgumentCaptor.forClass(List.class);
        verify(mlServiceClient).diagnose(anyString(), captor.capture());
        assertEquals(1, captor.getValue().size());
        assertEquals("abc.jpg", captor.getValue().get(0).fileName());
    }

    @Test
    void mlDisabledKeepsGeminiPath() {
        when(mlServiceClient.isEnabled()).thenReturn(false);
        when(geminiApiKeyProvider.hasKeys()).thenReturn(false);

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("hết xăng", null));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_RULE_BASED, res.getDiagnosisSource());
        verify(mlServiceClient, never()).diagnose(any(), any());
        verify(geminiApiKeyProvider).hasKeys();
    }

    @Test
    void chosenCarIsNotOverriddenByDefaultMotorbike() {
        // Khách chọn ô tô nhưng xe mặc định đã lưu là xe máy điện → trước đây bị tra nhầm kho tri thức xe máy
        User owner = customer();
        when(customerVehicleRepository.findByCustomerAndIsDeletedFalse(owner))
                .thenReturn(List.of(vehicle(owner, VehicleType.MOTORBIKE, "VinFast", "Evo200", true)));
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("FLAT_TIRE", 0.57, false)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(owner, request("CAR", "Ô tô phổ thông", "xe bị thủng lốp dính đinh xịt hơi"));

        assertTrue(res.getDiagnosedIssue().toLowerCase().contains("ô tô"), res.getDiagnosedIssue());
        assertTrue(res.getAutoFilledNote().startsWith("Ô tô phổ thông:"), res.getAutoFilledNote());
    }

    @Test
    void selectedSavedVehicleIsUsed() {
        User owner = customer();
        when(customerVehicleRepository.findById(7L))
                .thenReturn(Optional.of(vehicle(owner, VehicleType.CAR, "Toyota", "Vios", false)));
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("FLAT_TIRE", 0.9, false)));

        AiDiagnosisRequest req = request("CAR", "Ô tô phổ thông", "thủng lốp");
        req.setCustomerVehicleId(7L);
        AiDiagnosisResponse res = service.diagnoseBreakdown(owner, req);

        assertTrue(res.getAutoFilledNote().startsWith("Toyota Vios:"), res.getAutoFilledNote());
    }

    @Test
    void vagueStallDescriptionUsesGenericAdviceNotSpecificCause() {
        // "đang đi thì xe bị tắt máy" trước đây khớp ca "ngập nước" chỉ nhờ các từ chung "xe", "bị", "máy"
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("ENGINE_FAILURE", 0.68, false)));

        for (String symptom : List.of("đang đi thì xe bị tắt máy", "xe đang chạy tự nhiên tắt máy", "xe không nổ máy")) {
            AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("MOTORBIKE", "Xe máy", symptom));
            assertFalse(res.getDiagnosedIssue().toLowerCase().contains("ngập"), symptom + " → " + res.getDiagnosedIssue());
            assertTrue(res.getDiagnosedIssue().startsWith("Hỏng động cơ"), symptom + " → " + res.getDiagnosedIssue());
        }
    }

    @Test
    void specificCauseInDescriptionPicksMatchingKnowledgeCase() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("ENGINE_FAILURE", 0.9, false)));

        AiDiagnosisResponse flood = service.diagnoseBreakdown(null,
                request("MOTORBIKE", "Xe máy", "xe chạy qua đường ngập nước rồi chết máy"));
        assertTrue(flood.getDiagnosedIssue().toLowerCase().contains("nước"), flood.getDiagnosedIssue());

        AiDiagnosisResponse belt = service.diagnoseBreakdown(null, request("MOTORBIKE", "Xe máy", "đứt dây curoa xe ga"));
        assertTrue(belt.getDiagnosedIssue().toLowerCase().contains("curoa"), belt.getDiagnosedIssue());
    }

    @Test
    void savedVehicleIsNotPickedWhenCustomerChoseNone() {
        // Khách không chọn xe đã lưu và không gõ tên xe → không được tự nhắc tới xe mặc định trong tài khoản
        User owner = customer();
        when(customerVehicleRepository.findByCustomerAndIsDeletedFalse(owner)).thenReturn(List.of(
                vehicle(owner, VehicleType.MOTORBIKE, "Suzuki", "Raider", true)));
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("FLAT_TIRE", 0.9, false)));

        AiDiagnosisResponse res = service.diagnoseBreakdown(owner, request("MOTORBIKE", "Xe máy", "thủng lốp"));

        assertFalse(res.getAutoFilledNote().contains("Suzuki"), res.getAutoFilledNote());
    }

    @Test
    void otherCustomersVehicleIdIsIgnored() {
        User owner = customer();
        User stranger = new User();
        stranger.setId(99L);
        when(customerVehicleRepository.findById(5L))
                .thenReturn(Optional.of(vehicle(stranger, VehicleType.CAR, "Mercedes", "S450", false)));
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("FLAT_TIRE", 0.9, false)));

        AiDiagnosisRequest req = request("CAR", "Ô tô phổ thông", "thủng lốp");
        req.setCustomerVehicleId(5L);
        AiDiagnosisResponse res = service.diagnoseBreakdown(owner, req);

        assertFalse(res.getAutoFilledNote().contains("Mercedes"), res.getAutoFilledNote());
    }

    @Test
    void electricOnlyCaseIsChosenOnlyForElectricBike() {
        String symptom = "vặn ga xe không chạy, bánh xe không quay";
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("ENGINE_FAILURE", 0.9, false)));

        AiDiagnosisResponse electric = service.diagnoseBreakdown(null, request("MOTORBIKE", "VinFast Evo200", symptom));
        AiDiagnosisResponse gas = service.diagnoseBreakdown(null, request("MOTORBIKE", "Honda Vision", symptom));

        assertTrue(electric.getDiagnosedIssue().contains("ngắt phanh điện"), electric.getDiagnosedIssue());
        assertFalse(gas.getDiagnosedIssue().contains("ngắt phanh điện"), gas.getDiagnosedIssue());
    }

    @Test
    void combustionOnlyCaseIsSkippedForElectricBike() {
        when(mlServiceClient.diagnose(anyString(), anyList())).thenReturn(Optional.of(ml("ENGINE_FAILURE", 0.9, false)));

        AiDiagnosisResponse gas = service.diagnoseBreakdown(null, request("MOTORBIKE", "Honda Vision", "kim phun xăng bị nghẹt, bugi ướt"));
        AiDiagnosisResponse electric = service.diagnoseBreakdown(null, request("MOTORBIKE", "Yadea Odora", "kim phun xăng bị nghẹt, bugi ướt"));

        assertTrue(gas.getDiagnosedIssue().toLowerCase().contains("xăng"), gas.getDiagnosedIssue());
        assertFalse(electric.getDiagnosedIssue().toLowerCase().contains("kim phun"), electric.getDiagnosedIssue());
    }

    @Test
    void detectsElectricVehicles() {
        assertTrue(GeminiAiDiagnosisServiceImpl.isElectricVehicle("VinFast Evo200", ""));
        assertTrue(GeminiAiDiagnosisServiceImpl.isElectricVehicle("Xe máy phổ thông", "xe máy điện vặn ga không chạy"));
        assertFalse(GeminiAiDiagnosisServiceImpl.isElectricVehicle("VinFast Fadil (2020)", ""));
        assertFalse(GeminiAiDiagnosisServiceImpl.isElectricVehicle("Honda Vision", "hết pin chìa khóa smartkey"));
        assertFalse(GeminiAiDiagnosisServiceImpl.isElectricVehicle(null, null));
    }

    // ---------------------------------------------------------------------------------------------------------
    // Kiểm tra đầu vào, hỏi Gemini khi ML không chắc, ràng buộc phương tiện
    // ---------------------------------------------------------------------------------------------------------

    private static MlServiceClient.MlDiagnosis mlv(String label, double confidence, boolean uncertain, String decidedBy,
                                                  String imageType, String symptomType, String... flags) {
        return new MlServiceClient.MlDiagnosis(label, label, confidence, uncertain, decidedBy, List.of(flags),
                imageType, symptomType);
    }

    /** Khách gửi 1 ảnh (đã upload) kèm mô tả. */
    private AiDiagnosisRequest withPhoto(String vehicleType, String vehicleModel, String symptom) {
        when(fileStorageService.getFileData("a.jpg")).thenReturn(new byte[]{1, 2, 3});
        AiDiagnosisRequest req = request(vehicleType, vehicleModel, symptom);
        req.setPhotoUrls(List.of("/uploads/a.jpg"));
        return req;
    }

    private void mlReturns(MlServiceClient.MlDiagnosis diagnosis) {
        when(mlServiceClient.diagnose(any(), anyList())).thenReturn(Optional.of(diagnosis));
    }

    private void geminiReturns(String issueType) throws Exception {
        when(geminiApiKeyProvider.executeWithFailover(any())).thenReturn(AiDiagnosisResponse.builder()
                .diagnosedIssue("Gemini: " + issueType).suggestedIssueType(issueType)
                .suggestedService("Dịch vụ của Gemini").build());
    }

    @Test
    void offTopicDescriptionIsRejectedWithoutGemini() throws Exception {
        mlReturns(mlv("DEAD_BATTERY", 0.24, true, "TEXT", "NO_PHOTO", "NOT_MENTIONED",
                MlServiceClient.FLAG_LOW_CONFIDENCE, MlServiceClient.FLAG_IRRELEVANT_TEXT));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("Hôm nay tôi buồn quá", null));

        assertEquals("Mô tả không liên quan đến sự cố xe", res.getDiagnosedIssue());
        assertEquals(10, res.getConfidenceScore());
        assertEquals("NO_PHOTO", res.getImageVehicleType());
        assertFalse(res.getInvalidDescription());
        assertEquals("OTHER", res.getSuggestedIssueType());
        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_ML, res.getDiagnosisSource());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void notVehiclePhotoIsInvalidWithoutGemini() throws Exception {
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "NOT_VEHICLE", "NOT_MENTIONED", MlServiceClient.FLAG_INVALID_IMAGE));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "thủng lốp"));

        assertTrue(res.getInvalidImage());
        assertEquals("OTHER", res.getSuggestedIssueType());
        assertEquals("Chỉ gửi ảnh của phương tiện gặp vấn đề, không gửi ảnh khác", res.getDiagnosedIssue());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void invalidImageFlagBlocksWhenVehicleModelSeesNoVehicle() {
        // Chưa có mô hình loại xe (UNCLEAR) nhưng mô hình sự cố chắc ảnh không phải xe, ảnh không có bằng chứng
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "UNCLEAR", "NOT_MENTIONED", MlServiceClient.FLAG_INVALID_IMAGE));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "thủng lốp"));

        assertTrue(res.getInvalidImage());
        assertEquals("NOT_VEHICLE", res.getImageVehicleType());
    }

    @Test
    void invalidImageFlagDoesNotBlockWhenAnotherPhotoShowsDamage() {
        mlReturns(mlv("FLAT_TIRE", 0.97, false, "TEXT+IMAGE", "UNCLEAR", "NOT_MENTIONED", MlServiceClient.FLAG_INVALID_IMAGE));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "thủng lốp"));

        assertFalse(res.getInvalidImage());
        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
    }

    @Test
    void motorbikePhotoWhenCarIsChosenIsInvalid() {
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "MOTORBIKE", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("CAR", "Toyota Vios", "thủng lốp"));

        assertTrue(res.getInvalidImage());
        assertFalse(res.getInvalidDescription());
        assertEquals("Ảnh và mô tả không khớp trên 1 loại phương tiện", res.getDiagnosedIssue());
        assertTrue(res.getEmergencyAdvice().contains("hình ảnh gửi lên lại là xe máy"), res.getEmergencyAdvice());
    }

    @Test
    void carPhotoWhenMotorbikeIsChosenIsInvalid() throws Exception {
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "CAR", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "xe bị thủng lốp"));

        assertTrue(res.getInvalidImage());
        assertEquals("CAR", res.getImageVehicleType());
        assertEquals("Ảnh và mô tả không khớp trên 1 loại phương tiện", res.getDiagnosedIssue());
        assertTrue(res.getEmergencyAdvice().contains("hình ảnh gửi lên lại là ô tô"), res.getEmergencyAdvice());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void descriptionAboutMotorbikeWhenCarIsChosenIsInvalid() throws Exception {
        mlReturns(mlv("FLAT_TIRE", 0.93, false, "TEXT", "NO_PHOTO", "MOTORBIKE"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("CAR", "Toyota Vios", "xe máy của tôi bị thủng lốp"));

        assertTrue(res.getInvalidDescription());
        assertFalse(res.getInvalidImage());
        assertTrue(res.getDiagnosedIssue().startsWith("Mô tả không hợp lệ"), res.getDiagnosedIssue());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void motorbikePhotoButCarDescriptionWhenMotorbikeIsChosenIsInvalidDescription() throws Exception {
        // Ảnh đúng xe máy đã chọn, nhưng mô tả lại nói về ô tô ⇒ chặn ở mô tả
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "MOTORBIKE", "CAR"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "ô tô của tôi bị thủng lốp"));

        assertTrue(res.getInvalidDescription());
        assertFalse(res.getInvalidImage());
        assertEquals("Ảnh và mô tả không khớp trên 1 loại phương tiện", res.getDiagnosedIssue());
        assertTrue(res.getEmergencyAdvice().contains("lại nói về ô tô"), res.getEmergencyAdvice());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void motorbikePhotoAndCarDescriptionWhenCarIsChosenIsInvalidImage() throws Exception {
        // Mô tả đúng ô tô đã chọn, nhưng ảnh là xe máy ⇒ chặn ở ảnh (ảnh được kiểm tra trước)
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "MOTORBIKE", "CAR"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("CAR", "Toyota Vios", "ô tô của tôi bị thủng lốp"));

        assertTrue(res.getInvalidImage());
        assertFalse(res.getInvalidDescription());
        assertEquals("Ảnh và mô tả không khớp trên 1 loại phương tiện", res.getDiagnosedIssue());
        assertTrue(res.getEmergencyAdvice().contains("hình ảnh gửi lên lại là xe máy"), res.getEmergencyAdvice());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void unclearPhotoKeepsMlResultWhenGeminiUnavailable() {
        // Gemini không trả lời (không có key / lỗi) ⇒ ảnh chưa xác minh vẫn không bị chặn, dùng kết quả ML
        mlReturns(mlv("FLAT_TIRE", 0.9, false, "TEXT", "UNCLEAR", "CAR"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("CAR", "Mazda 3", "ô tô bị thủng lốp"));

        assertFalse(res.getInvalidImage());
        assertFalse(res.getInvalidDescription());
        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_ML, res.getDiagnosisSource());
    }

    @Test
    void unclearPhotoWithTextOnlyConclusionAsksGeminiToCheckPhoto() throws Exception {
        // vd. ảnh chụp màn hình máy tính: mô hình loại xe không nhận ra xe, kết luận chỉ dựa vào chữ "xe không nổ máy"
        mlReturns(mlv("ENGINE_FAILURE", 0.92, false, "TEXT", "UNCLEAR", "NOT_MENTIONED"));
        geminiReturns("OTHER");

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "xe không nổ máy"));

        verify(geminiApiKeyProvider).executeWithFailover(any());
        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_GEMINI, res.getDiagnosisSource());
        assertTrue(res.getAiFlags().contains(GeminiAiDiagnosisServiceImpl.FLAG_ESCALATED));
    }

    @Test
    void recognisedVehiclePhotoWithConfidentTextDoesNotAskGemini() throws Exception {
        mlReturns(mlv("ENGINE_FAILURE", 0.92, false, "TEXT", "MOTORBIKE", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "xe không nổ máy"));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_ML, res.getDiagnosisSource());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void uncertainMlAsksGemini() throws Exception {
        mlReturns(mlv("OTHER", 0.0, true, "NONE", "CAR", "NOT_MENTIONED", MlServiceClient.FLAG_LOW_CONFIDENCE));
        geminiReturns("ENGINE_FAILURE");

        // vd. ảnh táp-lô sáng đèn — mô hình ảnh chưa học loại ảnh này
        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("CAR", "Toyota Vios", ""));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_GEMINI, res.getDiagnosisSource());
        assertEquals("ENGINE_FAILURE", res.getSuggestedIssueType());
        assertEquals(List.of(MlServiceClient.FLAG_LOW_CONFIDENCE, GeminiAiDiagnosisServiceImpl.FLAG_ESCALATED), res.getAiFlags());
    }

    // ---------------------------------------------------------------------------------------------------------
    // Lỗi khách test thật 2026-12-17
    // ---------------------------------------------------------------------------------------------------------

    @Test
    void photoAndTextWithDifferentIssuesReportBothWithoutGemini() throws Exception {
        // Xe máy: ảnh lốp lủng + "xe ko đề được" — trước đây chỉ phân tích chữ
        mlReturns(new MlServiceClient.MlDiagnosis("DEAD_BATTERY", "Hết ắc quy", 0.75, false, "TEXT+IMAGE",
                List.of(MlServiceClient.FLAG_MULTIPLE_ISSUES), "MOTORBIKE", "NOT_MENTIONED", "FLAT_TIRE"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "xe ko đề được"));

        assertEquals("DEAD_BATTERY", res.getSuggestedIssueType());
        assertTrue(res.getDiagnosedIssue().contains("(thấy trong ảnh)"), res.getDiagnosedIssue());
        assertTrue(res.getTroubleshootingSteps().get(0).startsWith("Xe có thể gặp 2 sự cố"));
        assertTrue(res.getSuggestedService().contains(" + "));
        assertFalse(res.getInvalidImage());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void photoWithoutVisibleDamageSaysSoInSteps() {
        mlReturns(mlv("DEAD_BATTERY", 0.75, false, "TEXT", "MOTORBIKE", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("MOTORBIKE", "Honda Vision", "xe ko đề được"));

        assertEquals("DEAD_BATTERY", res.getSuggestedIssueType());
        assertTrue(res.getTroubleshootingSteps().get(0).startsWith("Ảnh: AI chưa thấy"));
    }

    @Test
    void vagueDescriptionIsRejectedWithoutGemini() throws Exception {
        // "xe bị hư" → mô hình chữ đoán va chạm 62%
        mlReturns(mlv("ACCIDENT", 0.62, true, "TEXT", "NO_PHOTO", "NOT_MENTIONED",
                MlServiceClient.FLAG_LOW_CONFIDENCE, MlServiceClient.FLAG_VAGUE_TEXT));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("MOTORBIKE", "Honda Vision", "xe bị hư"));

        assertEquals("Mô tả chưa đủ rõ để chẩn đoán", res.getDiagnosedIssue());
        assertEquals("OTHER", res.getSuggestedIssueType());
        assertEquals(10, res.getConfidenceScore());
        assertTrue(res.getInvalidDescription());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void scooterWithChainIsInvalidDescription() {
        // Xe ga làm gì có dây sên
        mlReturns(mlv("OTHER", 0.8, false, "TEXT", "NO_PHOTO", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("MOTORBIKE", "Honda Vision", "đứt dây sên"));

        assertTrue(res.getInvalidDescription());
        assertEquals("OTHER", res.getSuggestedIssueType());
        assertEquals("Mô tả không hợp lệ: xe tay ga không có dây sên (xích)", res.getDiagnosedIssue());
    }

    @Test
    void underboneWithSmartkeyIsInvalidDescription() {
        mlReturns(mlv("DEAD_BATTERY", 0.53, false, "TEXT", "NO_PHOTO", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null,
                request("MOTORBIKE", "Honda Wave Alpha", "chìa khoá smartkey nhấp nháy"));

        assertTrue(res.getInvalidDescription());
        assertTrue(res.getDiagnosedIssue().contains("smartkey"), res.getDiagnosedIssue());
    }

    @Test
    void scooterDescribedAsUnderboneIsInvalidDescription() {
        // Mô tả vừa mơ hồ vừa sai dòng xe ⇒ báo sai dòng xe (rõ hơn)
        mlReturns(mlv("OTHER", 0.58, true, "TEXT", "NO_PHOTO", "NOT_MENTIONED",
                MlServiceClient.FLAG_LOW_CONFIDENCE, MlServiceClient.FLAG_VAGUE_TEXT));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("MOTORBIKE", "Honda Vision", "xe số hư"));

        assertTrue(res.getInvalidDescription());
        assertEquals("UNDERBONE", res.getSymptomMotorbikeSubtype());
        assertTrue(res.getDiagnosedIssue().contains("xe số"), res.getDiagnosedIssue());
    }

    @Test
    void partRulesOnlyApplyToSubtypesWithoutThatPart() {
        assertEquals(null, GeminiAiDiagnosisServiceImpl.findMissingPart("đứt dây sên", "UNDERBONE", "Honda Wave"));
        assertEquals(null, GeminiAiDiagnosisServiceImpl.findMissingPart("smartkey nhấp nháy", "SCOOTER", "Honda SH"));
        assertEquals(null, GeminiAiDiagnosisServiceImpl.findMissingPart("smartkey hết pin", "UNDERBONE", "Honda Super Cub C125"));
        assertEquals(null, GeminiAiDiagnosisServiceImpl.findMissingPart("đứt dây sên", null, "Xe máy"));
        assertTrue(GeminiAiDiagnosisServiceImpl.findMissingPart("không vào số được", "SCOOTER", "Honda Lead") != null);
        assertTrue(GeminiAiDiagnosisServiceImpl.findMissingPart("đứt dây côn", "UNDERBONE", "Honda Wave") != null);
    }

    @Test
    void geminiFailureDuringReviewKeepsMlResult() throws Exception {
        mlReturns(mlv("DEAD_BATTERY", 0.35, true, "TEXT", "NO_PHOTO", "NOT_MENTIONED", MlServiceClient.FLAG_LOW_CONFIDENCE));
        when(geminiApiKeyProvider.executeWithFailover(any())).thenThrow(new IllegalStateException("Gemini lỗi"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("đề không lên", null));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_ML, res.getDiagnosisSource());
        assertTrue(res.getDiagnosedIssue().startsWith("Chưa chắc chắn"), res.getDiagnosedIssue());
    }

    @Test
    void escalationCanBeTurnedOff() throws Exception {
        when(mlServiceClient.isEscalateToGemini()).thenReturn(false);
        mlReturns(mlv("DEAD_BATTERY", 0.35, true, "TEXT", "NO_PHOTO", "NOT_MENTIONED", MlServiceClient.FLAG_LOW_CONFIDENCE));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("đề không lên", null));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_ML, res.getDiagnosisSource());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void electricVehicleSkipsSelfTrainedModelAndIsNeverOutOfFuel() throws Exception {
        // Mô hình tự train chỉ học ô tô / xe máy xăng-dầu ⇒ xe điện đi thẳng Gemini, ml-service không được gọi
        mlReturns(mlv("OUT_OF_FUEL", 0.98, false, "TEXT", "NO_PHOTO", "NOT_MENTIONED"));
        geminiReturns("OUT_OF_FUEL");

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("MOTORBIKE", "VinFast Evo200", "xe vinfast evo hết xăng"));

        verify(mlServiceClient, never()).diagnose(any(), any());
        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_GEMINI, res.getDiagnosisSource());
        assertEquals("DEAD_BATTERY", res.getSuggestedIssueType());
        assertFalse(res.getSuggestedService().toLowerCase().contains("xăng"), res.getSuggestedService());
        assertTrue(res.getTroubleshootingSteps().get(0).contains("Xe điện không dùng xăng"));
    }

    @Test
    void electricVehicleFallsBackToKeywordsWhenGeminiFails() throws Exception {
        when(geminiApiKeyProvider.executeWithFailover(any())).thenThrow(new IllegalStateException("Gemini lỗi"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("CAR", "VinFast VF8", "xe báo hết pin không chạy được"));

        verify(mlServiceClient, never()).diagnose(any(), any());
        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_RULE_BASED, res.getDiagnosisSource());
    }

    @Test
    void electricVehicleWithExplicitPetrolBikeDescriptionIsStillInvalid() throws Exception {
        // "hết xăng" chỉ được hiểu là hết pin; mô tả nói rõ xe máy xăng thì vẫn chặn như trước
        mlReturns(mlv("OUT_OF_FUEL", 0.98, false, "TEXT", "NO_PHOTO", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("MOTORBIKE", "VinFast Evo200", "xe máy xăng của tôi hết xăng"));

        assertTrue(res.getInvalidDescription());
        assertEquals("OTHER", res.getSuggestedIssueType());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void geminiOutOfFuelForElectricVehicleIsCorrectedToo() throws Exception {
        geminiReturns("OUT_OF_FUEL");

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("CAR", "VinFast VF8", "xe hết xăng giữa đường"));

        assertEquals(GeminiAiDiagnosisServiceImpl.SOURCE_GEMINI, res.getDiagnosisSource());
        assertEquals("DEAD_BATTERY", res.getSuggestedIssueType());
    }

    @Test
    void dieselCarIsNotToldToCheckSparkPlugs() {
        mlReturns(mlv("ENGINE_FAILURE", 0.9, false, "TEXT", "NO_PHOTO", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("CAR", "Ford Ranger", "xe tự nhiên tắt giữa đường"));

        String all = (res.getDiagnosedIssue() + " " + String.join(" ", res.getTroubleshootingSteps())).toLowerCase();
        assertFalse(all.contains("chụp bugi") || all.contains("bugi đánh lửa"), all);
    }

    @Test
    void carIsNotToldToCheckTheKickstand() {
        mlReturns(mlv("DEAD_BATTERY", 0.9, false, "TEXT", "NO_PHOTO", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, request("CAR", "Ô tô phổ thông", "sáng ra đề không lên"));

        String all = (res.getEmergencyAdvice() + " " + String.join(" ", res.getTroubleshootingSteps())).toLowerCase();
        assertFalse(all.contains("chân chống"), all);
    }

    // ---------------------------------------------------------------------------------------------------------
    // Lỗi khách test thật 2026-12-17 (đợt 2): ảnh lẫn ảnh không phải xe, 2 ảnh 2 sự cố, mô tả chưa chắc bị bỏ
    // ---------------------------------------------------------------------------------------------------------

    /** Khách gửi 2 ảnh (đã upload) kèm mô tả. */
    private AiDiagnosisRequest withTwoPhotos(String vehicleType, String vehicleModel, String symptom) {
        when(fileStorageService.getFileData("a.jpg")).thenReturn(new byte[]{1, 2, 3});
        when(fileStorageService.getFileData("b.jpg")).thenReturn(new byte[]{4, 5, 6});
        AiDiagnosisRequest req = request(vehicleType, vehicleModel, symptom);
        req.setPhotoUrls(List.of("/uploads/a.jpg", "/uploads/b.jpg"));
        return req;
    }

    private static MlServiceClient.MlDiagnosis mlMulti(String label, double confidence, String decidedBy, String imageType,
                                                       List<MlServiceClient.Secondary> secondaries, List<Integer> invalid,
                                                       String... flags) {
        return new MlServiceClient.MlDiagnosis(label, label, confidence, false, decidedBy, List.of(flags), imageType,
                "NOT_MENTIONED", secondaries, invalid);
    }

    @Test
    void strayNonVehiclePhotoIsReportedAsMismatchWithoutGemini() throws Exception {
        // Ảnh xe máy + ảnh bảng giá dịch vụ + "hết bình" — trước đây vẫn ra "hết bình 61%", không nhắc gì ảnh 2
        mlReturns(mlMulti("DEAD_BATTERY", 0.64, "TEXT", "MOTORBIKE", List.of(), List.of(1),
                MlServiceClient.FLAG_INVALID_IMAGE));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withTwoPhotos("MOTORBIKE", "Honda Vision", "Hết bình"));

        assertTrue(res.getInvalidImage());
        assertTrue(res.getHasIrrelevantPhotoInBatch());
        assertEquals("Ảnh và mô tả không khớp — có ảnh không phải ảnh xe", res.getDiagnosedIssue());
        assertTrue(res.getEmergencyAdvice().startsWith("Ảnh 2 không phải ảnh xe"), res.getEmergencyAdvice());
        assertTrue(res.getEmergencyAdvice().contains("\"Hết bình\""), res.getEmergencyAdvice());
        verify(geminiApiKeyProvider, never()).executeWithFailover(any());
    }

    @Test
    void allPhotosNotVehicleStillUsesNotVehicleCheck() {
        mlReturns(mlMulti("DEAD_BATTERY", 0.64, "TEXT", "UNCLEAR", List.of(), List.of(0, 1),
                MlServiceClient.FLAG_INVALID_IMAGE));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withTwoPhotos("MOTORBIKE", "Honda Vision", "Hết bình"));

        assertTrue(res.getInvalidImage());
        assertEquals("NOT_VEHICLE", res.getImageVehicleType());
    }

    @Test
    void twoPhotosWithTwoIssuesReportBoth() {
        // Ảnh 1 lốp xẹp + ảnh 2 xe móp, không mô tả — trước đây chỉ ra "thủng lốp"
        mlReturns(mlMulti("FLAT_TIRE", 0.93, "IMAGE", "CAR",
                List.of(new MlServiceClient.Secondary("ACCIDENT", MlServiceClient.SOURCE_IMAGE, false)), List.of(),
                MlServiceClient.FLAG_MULTIPLE_ISSUES));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withTwoPhotos("CAR", "Toyota Vios", ""));

        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
        assertTrue(res.getDiagnosedIssue().contains("Tai nạn giao thông (thấy trong ảnh)"), res.getDiagnosedIssue());
        assertTrue(res.getTroubleshootingSteps().get(0).startsWith("Xe có thể gặp 2 sự cố:"));
        assertTrue(res.getTroubleshootingSteps().get(0).contains("(thấy trong ảnh); "), res.getTroubleshootingSteps().get(0));
        assertEquals("NGUY_HIEM", res.getSeverity()); // va chạm nặng hơn thủng lốp
        assertFalse(res.getInvalidImage());
    }

    @Test
    void unsureTextIsKeptAsSecondIssueWhenPhotoDecides() {
        // Ảnh thấy rõ lốp xẹp, mô tả nghiêng về hỏng động cơ nhưng chưa chắc — trước đây mô tả bị bỏ hẳn
        mlReturns(mlMulti("FLAT_TIRE", 0.9, "TEXT+IMAGE", "CAR",
                List.of(new MlServiceClient.Secondary("ENGINE_FAILURE", MlServiceClient.SOURCE_TEXT, true)), List.of(),
                MlServiceClient.FLAG_MULTIPLE_ISSUES));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("CAR", "Toyota Vios", "máy kêu lạ, khựng khựng"));

        assertEquals("FLAT_TIRE", res.getSuggestedIssueType());
        assertTrue(res.getDiagnosedIssue().contains("(theo mô tả, cần kiểm tra)"), res.getDiagnosedIssue());
        assertTrue(res.getTroubleshootingSteps().get(0).contains("(thấy trong ảnh)"), res.getTroubleshootingSteps().get(0));
        assertTrue(res.getTroubleshootingSteps().stream().noneMatch(s -> s.startsWith("Ảnh: AI chưa thấy")));
    }

    @Test
    void weakPhotoSecondIssueIsMarkedForChecking() {
        mlReturns(mlMulti("OUT_OF_FUEL", 0.99, "TEXT+IMAGE", "CAR",
                List.of(new MlServiceClient.Secondary("ACCIDENT", MlServiceClient.SOURCE_IMAGE, true)), List.of(),
                MlServiceClient.FLAG_MULTIPLE_ISSUES));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null, withPhoto("CAR", "Toyota Vios", "xe hết xăng giữa đường"));

        assertEquals("OUT_OF_FUEL", res.getSuggestedIssueType());
        assertTrue(res.getDiagnosedIssue().contains("(ảnh có dấu hiệu, cần kiểm tra)"), res.getDiagnosedIssue());
        assertNotEquals("NGUY_HIEM", res.getSeverity()); // sự cố phụ chưa chắc không đẩy mức nguy hiểm
    }

    @Test
    void crashDescriptionIsNotMatchedToAirbagWarningLight() {
        // "móp xe, vỡ đèn" từng khớp ca "đèn cảnh báo túi khí" — ca va chạm duy nhất của ô tô xăng trong kho tri thức
        mlReturns(mlv("ACCIDENT", 0.78, false, "TEXT+IMAGE", "CAR", "NOT_MENTIONED"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null,
                withPhoto("CAR", "Toyota Vios", "Xe ca chạm,móp xe ,vỡ đèn đi ko được"));

        assertEquals("ACCIDENT", res.getSuggestedIssueType());
        assertFalse(res.getDiagnosedIssue().toLowerCase().contains("túi khí"), res.getDiagnosedIssue());
    }

    @Test
    void parseReadsSecondaryLabelsAndInvalidImages() throws Exception {
        MlServiceClient.MlDiagnosis legacy = new MlServiceClient.MlDiagnosis("DEAD_BATTERY", "x", 0.8, false, "TEXT+IMAGE",
                List.of(), "CAR", "NOT_MENTIONED", "FLAT_TIRE");
        assertEquals("FLAT_TIRE", legacy.secondaryLabel());
        assertEquals(List.of(), legacy.invalidImages());
    }

    @Test
    void unclearPhotoAsksGeminiToLookAtIt() throws Exception {
        // Xe đang sửa dở, ML chấm "xe lành" 0,52 ⇒ kết luận theo chữ nhưng cờ UNCLEAR_IMAGE ⇒ hỏi Gemini xem ảnh
        mlReturns(mlv("ACCIDENT", 0.54, false, "TEXT", "CAR", "NOT_MENTIONED", MlServiceClient.FLAG_UNCLEAR_IMAGE));
        when(mlServiceClient.isEscalateToGemini()).thenReturn(true);
        when(geminiApiKeyProvider.hasKeys()).thenReturn(true);
        when(geminiApiKeyProvider.executeWithFailover(any())).thenThrow(new RuntimeException("Gemini lỗi"));

        AiDiagnosisResponse res = service.diagnoseBreakdown(null,
                withPhoto("CAR", "Toyota Vios", "Xe ca chạm,móp xe ,vỡ đèn đi ko được"));

        verify(geminiApiKeyProvider).executeWithFailover(any());
        // Gemini lỗi ⇒ vẫn trả kết quả ML, câu nhắc nói rõ ảnh chưa đọc được (không phải "không thấy va chạm")
        assertEquals("ACCIDENT", res.getSuggestedIssueType());
        assertTrue(res.getTroubleshootingSteps().get(0).startsWith("Ảnh: AI chưa đọc rõ ảnh"));
    }
}
