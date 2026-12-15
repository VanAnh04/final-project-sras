package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.GeminiApiKeyProvider;
import com.sras.backend.dto.request.AiDiagnosisRequest;
import com.sras.backend.dto.response.AiDiagnosisResponse;
import com.sras.backend.dto.request.AiChatRequest;
import com.sras.backend.dto.response.AiChatResponse;
import com.sras.backend.service.AiDiagnosisService;
import com.sras.backend.service.FileStorageService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestTemplate;

import com.sras.backend.dto.response.RoadHazardWarningResponse;
import com.sras.backend.entity.CustomerVehicle;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageServicePrice;
import com.sras.backend.entity.Rating;
import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.GarageStatus;
import com.sras.backend.entity.enums.RescueStatus;
import com.sras.backend.entity.enums.WorkStatus;
import com.sras.backend.repository.CustomerVehicleRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageServicePriceRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.RatingRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.repository.ServiceRepository;

import jakarta.annotation.PostConstruct;
import java.util.*;

@Service
@RequiredArgsConstructor
@Slf4j
@Transactional(readOnly = true)
public class GeminiAiDiagnosisServiceImpl implements AiDiagnosisService {

    private final FileStorageService fileStorageService;
    private final ObjectMapper objectMapper;
    private final GarageRepository garageRepository;
    private final GarageServicePriceRepository garageServicePriceRepository;
    private final ServiceRepository serviceRepository;
    private final RescueRequestRepository rescueRequestRepository;
    private final CustomerVehicleRepository customerVehicleRepository;
    private final RatingRepository ratingRepository;
    private final GarageStaffRepository garageStaffRepository;
    private final GeminiApiKeyProvider geminiApiKeyProvider;
    private final AiChatGroundingBuilder chatGroundingBuilder;
    private final PlatformTransactionManager transactionManager;
    private final MlServiceClient mlServiceClient;
    private final RestTemplate restTemplate = createRestTemplate();
    // Chat chờ lâu hơn: lúc Gemini đông, 8s hay bị "Read timed out" dù prompt đã gọn
    private final RestTemplate chatRestTemplate = createRestTemplate((int) CHAT_READ_TIMEOUT_MS);
    private final List<JsonNode> faultKnowledgeBase = new ArrayList<>();

    @PostConstruct
    public void initKnowledgeBase() {
        try {
            org.springframework.core.io.Resource resource = new org.springframework.core.io.ClassPathResource("knowledge/vehicle_fault_knowledge.json");
            if (resource.exists()) {
                JsonNode arrayNode = objectMapper.readTree(resource.getInputStream());
                if (arrayNode.isArray()) {
                    faultKnowledgeBase.clear();
                    for (JsonNode item : arrayNode) {
                        faultKnowledgeBase.add(item);
                    }
                    log.info("[SRAS Knowledge Base] Đã nạp thành công {} bản ghi tri thức kỹ thuật xe từ vehicle_fault_knowledge.json", faultKnowledgeBase.size());
                }
            } else {
                log.warn("[SRAS Knowledge Base] Không tìm thấy file knowledge/vehicle_fault_knowledge.json trong classpath.");
            }
        } catch (Exception e) {
            log.error("[SRAS Knowledge Base] Lỗi nạp cơ sở tri thức sự cố xe", e);
        }
    }

    private static final Set<String> KNOWLEDGE_STOP_WORDS = Set.of(
            "sự", "cố", "tôi", "cho", "này", "giúp", "hình", "ảnh", "kiểm", "tra",
            "chuẩn", "đoán", "chẩn", "được", "không", "nhé", "với", "trong", "làm",
            "sao", "bị", "gì", "thế", "nào", "hỏi", "có", "xe", "của", "và", "là", "bạn",
            "từ", "hộ", "cứu", "gara", "ơi", "ạ", "xem"
    );

    public String findRelevantKnowledgeContext(String vehicleType, boolean electric, String symptom) {
        if (faultKnowledgeBase.isEmpty() || !StringUtils.hasText(symptom)) {
            return "";
        }
        String sLower = symptom.toLowerCase();
        String[] keywords = sLower.split("\\s+");

        List<Map.Entry<Integer, JsonNode>> scored = new ArrayList<>();
        for (JsonNode node : faultKnowledgeBase) {
            String nodeVehicle = node.path("vehicle_type").asText("");
            if (!"BOTH".equalsIgnoreCase(nodeVehicle) && StringUtils.hasText(vehicleType) && !vehicleType.equalsIgnoreCase(nodeVehicle)) {
                continue;
            }
            if (!powertrainMatches(node, electric)) {
                continue;
            }

            int score = 0;
            String nodeSymptom = node.path("symptom").asText("").toLowerCase();
            String nodeIssue = node.path("diagnosed_issue").asText("").toLowerCase();
            String nodeCategory = node.path("category").asText("").toLowerCase();

            for (String kw : keywords) {
                if (kw.length() < 2 || KNOWLEDGE_STOP_WORDS.contains(kw)) continue;
                if (nodeSymptom.contains(kw)) score += 2;
                if (nodeIssue.contains(kw)) score += 3;
                if (nodeCategory.contains(kw)) score += 2;
            }

            // Chỉ đưa vào danh sách nếu có từ khoá kỹ thuật thực thụ khớp (điểm tối thiểu 5)
            if (score >= 5) {
                scored.add(new AbstractMap.SimpleEntry<>(score, node));
            }
        }

        scored.sort((a, b) -> Integer.compare(b.getKey(), a.getKey()));
        if (scored.isEmpty()) {
            return "";
        }

        StringBuilder sb = new StringBuilder();
        sb.append("\n=== KIẾN THỨC KỸ THUẬT XE THỰC TẾ THAM KHẢO ===\n");
        int limit = Math.min(3, scored.size());
        for (int i = 0; i < limit; i++) {
            JsonNode item = scored.get(i).getValue();
            sb.append(String.format("• Ca bệnh tham khảo (%s - %s):\n",
                    item.path("vehicle_type").asText(), item.path("category").asText()));
            sb.append("  - Hiện tượng nhận diện: ").append(item.path("symptom").asText()).append("\n");
            sb.append("  - Chẩn đoán hư hỏng: ").append(item.path("diagnosed_issue").asText()).append("\n");
            sb.append("  - Phân loại sự cố: ").append(item.path("suggested_issue_type").asText()).append(" (Mức độ: ").append(item.path("severity").asText()).append(")\n");
            sb.append("  - Dịch vụ đề xuất: ").append(item.path("suggested_service").asText()).append("\n");
            sb.append("  - Hướng xử lý an toàn: ").append(item.path("emergency_advice").asText()).append("\n");
            JsonNode steps = item.path("troubleshooting_steps");
            if (steps.isArray() && steps.size() > 0) {
                sb.append("  - Các bước khắc phục đề xuất: ");
                List<String> stepList = new ArrayList<>();
                for (JsonNode st : steps) {
                    stepList.add(st.asText());
                }
                sb.append(String.join("; ", stepList)).append("\n");
            }
            sb.append("\n");
        }
        sb.append("DỰA VÀO KIẾN THỨC KỸ THUẬT TRÊN ĐỂ ĐƯA RA TÊN BỆNH, NGUYÊN NHÂN VÀ HƯỚNG XỬ LÝ CHUẨN XÁC NHẤT!\n");
        return sb.toString();
    }

    private static RestTemplate createRestTemplate() {
        return createRestTemplate(8000);
    }

    private static RestTemplate createRestTemplate(int readTimeoutMs) {
        org.springframework.http.client.SimpleClientHttpRequestFactory factory =
                new org.springframework.http.client.SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(5000);
        factory.setReadTimeout(readTimeoutMs);
        return new RestTemplate(factory);
    }

    @Value("${gemini.model:gemini-3.5-flash-lite}")
    private String geminiModel;

    private static final List<String> CANDIDATE_MODELS = List.of(
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
            "gemini-3.1-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.1-flash-lite-preview"
    );

    // Mã sự cố mà màn rescue-describe (mobile) nhận được khi khách bấm xác nhận đề xuất của Trợ lý AI
    private static final Set<String> CHAT_ISSUE_TYPES = Set.of(
            "OUT_OF_FUEL", "FLAT_TIRE", "DEAD_BATTERY", "ENGINE_FAILURE", "ACCIDENT", "OTHER");

    // So khớp theo nguyên từ (tránh "yêu" khớp "yêu cầu", "hát" khớp "phát", "phim" khớp "phim cách nhiệt")
    private static final java.util.regex.Pattern CHAT_OFF_TOPIC = java.util.regex.Pattern.compile(
            "(?<![\\p{L}\\p{N}])(lập trình|viết code|code python|code java|bài tập|làm thơ|bài thơ|hát|bài hát|nấu ăn|món ăn"
                    + "|thời tiết|người yêu|tình yêu|tâm sự|chơi game|game|máy tính|laptop|xem phim|bộ phim)(?![\\p{L}\\p{N}])");
    private static final java.util.regex.Pattern CHAT_CONFIRM = java.util.regex.Pattern.compile(
            "^\\s*(ok|oke|okay|có|ừ|ừm|vâng|dạ|được|đồng ý|yes|đặt|chốt|gọi luôn|làm luôn)(?![\\p{L}\\p{N}])");
    // Tin nhắn có nhắc tới xe / sự cố thì không coi là ngoài phạm vi
    private static final java.util.regex.Pattern CHAT_VEHICLE_CONTEXT = java.util.regex.Pattern.compile(
            "(?<![\\p{L}\\p{N}])(xe|ô tô|oto|lốp|săm|gara|garage|cứu hộ|động cơ|ắc quy|acquy|xăng|dầu|nhớt|phanh|thợ"
                    + "|sửa|hỏng|chết máy|nổ máy|khởi động)(?![\\p{L}\\p{N}])");

    private static final Map<String, String> CHAT_ENUM_LABELS = Map.of(
            "FLAT_TIRE", "thủng lốp",
            "DEAD_BATTERY", "hết ắc quy",
            "OUT_OF_FUEL", "hết xăng",
            "ENGINE_FAILURE", "chết máy / hỏng động cơ",
            "ACCIDENT", "tai nạn / va chạm",
            "TOWING", "kéo xe",
            "OTHER", "sự cố khác",
            "MOTORBIKE", "xe máy",
            "CAR", "ô tô");
    private static final java.util.regex.Pattern CHAT_ENUM_CODE = java.util.regex.Pattern.compile(
            "(?<![\\p{L}\\p{N}_])(" + String.join("|", CHAT_ENUM_LABELS.keySet()) + ")(?![\\p{L}\\p{N}_])");
    // Mã nội bộ khác (HD_..., DASH_LIGHT_...) kèm ngoặc / in đậm bao quanh
    private static final java.util.regex.Pattern CHAT_LEFTOVER_CODE = java.util.regex.Pattern.compile(
            "[ \\t]*\\(?\\*{0,2}(?<![\\p{L}\\p{N}_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![\\p{L}\\p{N}_])\\*{0,2}\\)?");

    private static final List<String> AUDIO_MODELS = List.of(
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
            "gemini-3.1-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.1-flash-lite-preview"
    );

    // RestTemplate riêng cho audio: upload + xử lý âm thanh cần timeout dài hơn text
    private static final RestTemplate AUDIO_REST_TEMPLATE = createAudioRestTemplate();

    private static RestTemplate createAudioRestTemplate() {
        org.springframework.http.client.SimpleClientHttpRequestFactory factory =
                new org.springframework.http.client.SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(8000);
        factory.setReadTimeout(40000);
        return new RestTemplate(factory);
    }

    public enum EngineEnergyType {
        ELECTRIC,   // Xe điện (EV, e-scooter, e-bike)
        DIESEL,     // Xe máy dầu
        GASOLINE    // Xe máy xăng
    }

    /**
     * Loại động cơ — MỘT kết luận dùng chung cho prompt Gemini, kho tri thức, mẫu lời khuyên và ràng buộc sau dự đoán
     * (trước đây nhánh ML tự đoán xe điện riêng nên có lúc hai bên vênh nhau).
     */
    private EngineEnergyType detectEnergyType(String vehicleType, String vehicleModel, String requestedFuelType, String symptom) {
        if (StringUtils.hasText(requestedFuelType)) {
            String f = requestedFuelType.trim().toUpperCase();
            if (f.contains("ELEC") || f.contains("PIN") || f.contains("ĐIỆN")) return EngineEnergyType.ELECTRIC;
            if (f.contains("DIESEL") || f.contains("DẦU")) return EngineEnergyType.DIESEL;
            if (f.contains("XĂNG") || f.contains("GAS")) return EngineEnergyType.GASOLINE;
        }

        String lower = ((vehicleModel != null ? vehicleModel : "") + " " + (vehicleType != null ? vehicleType : "")).toLowerCase();

        // 1. Nhận diện xe điện (EV / Xe máy điện) — theo dòng xe, hoặc mô tả nói rõ "xe điện"
        if (isElectricVehicle(vehicleModel, symptom) || lower.contains("điện") || lower.contains("electric") || lower.contains(" ev") || lower.contains("-ev") || lower.contains("ev ")
                || (lower.contains("vinfast") && (lower.contains("vf") || lower.contains("e34") || lower.contains("klara") || lower.contains("feliz") || lower.contains("theon") || lower.contains("vento") || lower.contains("evo") || lower.contains("impres") || lower.contains("ludo")))
                || lower.contains("dat bike") || lower.contains("datbike") || lower.contains("weaver") || lower.contains("quantum")
                || lower.contains("yadea") || lower.contains("pega") || lower.contains("dibao") || lower.contains("selex")
                || lower.contains("tesla") || lower.contains("byd") || lower.contains("wuling") || lower.contains("ioniq") || lower.contains("taycan")) {
            return EngineEnergyType.ELECTRIC;
        }

        // 2. Nhận diện xe máy dầu (chỉ cho ô tô hoặc xe tải)
        if (lower.contains("diesel") || lower.contains("máy dầu") || lower.contains("dầu") || lower.contains("crdi") || lower.contains("d-4d")
                || lower.contains("ranger") || lower.contains("hilux") || lower.contains("d-max") || lower.contains("triton") || lower.contains("navara") || lower.contains("bt-50")
                || lower.contains("hino") || lower.contains("isuzu") || lower.contains("k200") || lower.contains("k250")
                || (lower.contains("fortuner") && lower.contains("dầu")) || (lower.contains("everest") && !lower.contains("xăng"))) {
            return EngineEnergyType.DIESEL;
        }

        return EngineEnergyType.GASOLINE;
    }

    private String detectVehicleSubtypeDescription(String vehicleType, String vehicleModel, EngineEnergyType energyType) {
        if (energyType == EngineEnergyType.ELECTRIC) {
            return "CAR".equalsIgnoreCase(vehicleType) ? "Ô TÔ ĐIỆN (EV - PIN CAO ÁP & ĐỘNG CƠ ĐIỆN)" : "XE MÁY ĐIỆN (PIN/ẮC QUY ĐỘNG LỰC & MÔ-TƠ ĐIỆN)";
        }
        if (energyType == EngineEnergyType.DIESEL) {
            return "Ô TÔ MÁY DẦU (DIESEL ENGINE - NÉN NỔ / KIM PHUN DẦU COMMON RAIL)";
        }
        String lower = vehicleModel != null ? vehicleModel.toLowerCase() : "";
        if ("CAR".equalsIgnoreCase(vehicleType)) {
            return "Ô TÔ MÁY XĂNG (GASOLINE ENGINE - ĐÁNH LỬA BUGI / PHUN XĂNG ĐIỆN TỬ)";
        }
        if (lower.contains("lead") || lower.contains("vision") || lower.contains("air blade") || lower.contains("airblade")
                || lower.contains("sh") || lower.contains("vario") || lower.contains("click") || lower.contains("nvx")
                || lower.contains("grande") || lower.contains("janus") || lower.contains("latte") || lower.contains("vespa")
                || lower.contains("liberty") || lower.contains("sprint") || lower.contains("primavera") || lower.contains("attila")) {
            return "XE MÁY TAY GA (SCOOTER - DÂY CUROA / BỘ NỒI CVT / DẦU LÁP)";
        }
        if (lower.contains("exciter") || lower.contains("winner") || lower.contains("raider") || lower.contains("sonic")
                || lower.contains("cbr") || lower.contains("r15") || lower.contains("mt-15") || lower.contains("gsx") || lower.contains("tay côn")) {
            return "XE MÁY TAY CÔN (CLUTCH MOTORBIKE - LY HỢP NỒI CÔN TAY / HỘP SỐ MÓC / XÍCH TẢI)";
        }
        return "XE MÁY SỐ PHỔ THÔNG (UNDERBONE - CÔN TỰ ĐỘNG / HỘP SỐ TRÒN / XÍCH TẢI)";
    }

    @Override
    public AiDiagnosisResponse diagnoseBreakdown(AiDiagnosisRequest request) {
        return diagnoseBreakdown(null, request);
    }

    @Override
    public AiDiagnosisResponse diagnoseBreakdown(User customer, AiDiagnosisRequest request) {
        String symptom = request.getSymptomDescription() != null ? request.getSymptomDescription().trim() : "";
        // Loại xe khách chọn trên màn hình là nguồn sự thật; chuẩn hoá để so sánh "CAR" không phân biệt hoa/thường
        String requestedVehicleType = StringUtils.hasText(request.getVehicleType()) ? request.getVehicleType().trim().toUpperCase() : null;
        String vehicleType = requestedVehicleType != null ? requestedVehicleType : "MOTORBIKE";
        String vehicleModel = StringUtils.hasText(request.getVehicleModel()) ? request.getVehicleModel().trim() : (vehicleType.equals("CAR") ? "Ô tô phổ thông" : "Xe máy phổ thông");

        // Ngữ cảnh cá nhân hoá
        StringBuilder personalizationContext = new StringBuilder();
        String personalizationNote = null;
        boolean isFrequentLocation = false;
        int incidentCountAtLocation = 0;

        if (customer != null) {
            // 1. Cá nhân hoá theo xe của khách hàng
            // Loại xe khách chọn trên màn hình là chuẩn: chỉ lấy xe đã lưu CÙNG loại, không để xe mặc định
            // (vd. xe máy) ghi đè lựa chọn ô tô → tra nhầm kho tri thức xe máy
            String requestedType = StringUtils.hasText(request.getVehicleType()) ? vehicleType : null;
            java.util.function.Predicate<CustomerVehicle> usable = v -> v.getVehicleType() != null
                    && (requestedType == null || requestedType.equalsIgnoreCase(v.getVehicleType().name()));

            CustomerVehicle vehicle = null;
            if (request.getCustomerVehicleId() != null) {
                vehicle = customerVehicleRepository.findById(request.getCustomerVehicleId())
                        .filter(v -> v.getCustomer() != null && customer.getId().equals(v.getCustomer().getId()))
                        .filter(usable)
                        .orElse(null);
            }
            if (vehicle == null) {
                // Không có xe cụ thể: chỉ lấy xe đã lưu CÙNG loại khách đang chọn,
                // tránh trường hợp chọn Ô tô nhưng xe mặc định là xe máy → AI chẩn đoán thành xe máy
                List<CustomerVehicle> myVehicles = customerVehicleRepository.findByCustomerAndIsDeletedFalse(customer);
                if (myVehicles != null) {
                    List<CustomerVehicle> sameType = myVehicles.stream().filter(usable).toList();
                    if (!sameType.isEmpty()) {
                        vehicle = sameType.stream().filter(v -> Boolean.TRUE.equals(v.getIsDefault())).findFirst().orElse(sameType.get(0));
                    }
                }
            }
            if (vehicle != null && requestedVehicleType != null && !vehicle.getVehicleType().name().equals(requestedVehicleType)) {
                // Xe được gửi lên không khớp loại khách chọn → bỏ qua, giữ loại xe khách chọn
                vehicle = null;
            }

            if (vehicle != null) {
                vehicleType = vehicle.getVehicleType().name();
                vehicleModel = (vehicle.getBrand() + " " + (vehicle.getModel() != null ? vehicle.getModel() : "") + (vehicle.getYear() != null ? " (" + vehicle.getYear() + ")" : "")).trim();
                personalizationContext.append(String.format("• Thông tin xe thực tế của khách hàng: %s (Biển số: %s, Màu: %s, Loại: %s)\n",
                        vehicleModel,
                        vehicle.getLicensePlate() != null ? vehicle.getLicensePlate() : "Chưa rõ",
                        vehicle.getColor() != null ? vehicle.getColor() : "Chưa rõ",
                        vehicleType.equals("CAR") ? "Ô tô" : "Xe máy"));
            }

            // 2. Kiểm tra cung đường rủi ro thường xuyên bị sự cố (ngưỡng >= 2 lần)
            RoadHazardWarningResponse hazardCheck = checkRoadHazardWarning(customer, request.getLat(), request.getLng(), request.getAddress());
            if (hazardCheck != null && hazardCheck.isHasWarning() && hazardCheck.getIncidentCount() >= 2) {
                isFrequentLocation = true;
                incidentCountAtLocation = hazardCheck.getIncidentCount();
                personalizationNote = String.format("AI phát hiện: Bạn đang ở khu vực '%s' — nơi xe của bạn đã từng gặp sự cố %d lần trước đây.",
                        hazardCheck.getRoadName() != null ? hazardCheck.getRoadName() : "này", incidentCountAtLocation);

                personalizationContext.append(String.format("• CẢNH BÁO ĐIỂM ĐEN SỰ CỐ CÁ NHÂN: Khách hàng đang ở đoạn đường '%s' — nơi xe này ĐÃ TỪNG GẶP SỰ CỐ %d LẦN trước đây!\n",
                        hazardCheck.getRoadName() != null ? hazardCheck.getRoadName() : "này", incidentCountAtLocation));
                if (hazardCheck.getPastIncidents() != null && !hazardCheck.getPastIncidents().isEmpty()) {
                    personalizationContext.append("  Các sự cố lần trước tại đây:\n");
                    for (RoadHazardWarningResponse.PastIncidentSummary p : hazardCheck.getPastIncidents()) {
                        personalizationContext.append(String.format("  - Ngày %s: Bệnh [%s] - Triệu chứng: %s\n",
                                p.getDate(), p.getIssueTypeName() != null ? p.getIssueTypeName() : p.getIssueType(), p.getSymptom()));
                    }
                }
                personalizationContext.append("HÃY ĐỐI CHIẾU TRIỆU CHỨNG VỚI CÁC BỆNH TRƯỚC ĐÓ TẠI CON ĐƯỜNG NÀY ĐỂ ĐƯA RA CHẨN ĐOÁN VÀ LỜI KHUYÊN PHÒNG NGỪA CHÍNH XÁC NHẤT!\n");
            }
        }

        // 3. Nhận diện loại động cơ & năng lượng để đảm bảo TÍNH NHẤT QUÁN PHƯƠNG TIỆN (VEHICLE CONSISTENCY)
        EngineEnergyType energyType = detectEnergyType(vehicleType, vehicleModel, request.getFuelType(), symptom);
        String vehicleSubtypeDesc = detectVehicleSubtypeDescription(vehicleType, vehicleModel, energyType);

        personalizationContext.append(String.format("• ĐẶC TÍNH KỸ THUẬT PHƯƠNG TIỆN: %s | Loại động cơ: %s\n",
                vehicleSubtypeDesc, energyType.name()));
        if (energyType == EngineEnergyType.ELECTRIC) {
            personalizationContext.append("  [RÀNG BUỘC NGHIÊM NGẶT - XE ĐIỆN]: Đây là PHƯƠNG TIỆN CHẠY ĐIỆN (EV). TUYỆT ĐỐI CẤM chẩn đoán hết xăng, hỏng bugi, nghẹt kim phun xăng, hỏng bình xăng con, thay nhớt máy hay rò rỉ dầu nhớt động cơ! Bắt buộc tập trung vào: cạn pin cao áp, hết ắc quy 12V phụ, hỏng cảm biến tay ga điện tử, bộ điều tốc MCU/Inverter, đứt cầu chì nguồn hoặc lỗi cổng sạc.\n");
        } else if (energyType == EngineEnergyType.DIESEL) {
            personalizationContext.append("  [RÀNG BUỘC KỸ THUẬT - MÁY DẦU]: Đây là XE ĐỘNG CƠ DIESEL (NÉN NỔ). Không có bugi đánh lửa, chỉ có bugi sấy và hệ thống phun dầu Common Rail/bơm cao áp.\n");
        }

        final String finalVehicleType = vehicleType;
        final String finalVehicleModel = vehicleModel;
        final String finalPersonalizationCtx = personalizationContext.toString();
        final EngineEnergyType finalEnergyType = energyType;

        // Thứ tự nguồn chẩn đoán: mô hình tự train (ml-service) → Gemini (trọng tài / dự phòng) → bộ dò từ khóa
        java.util.function.Supplier<Optional<AiDiagnosisResponse>> gemini = () -> tryGemini(
                finalVehicleType, finalVehicleModel, symptom, request.getPhotoUrls(), finalPersonalizationCtx, finalEnergyType);
        AiDiagnosisResponse finalResponse = null;
        if (mlServiceClient.isEnabled()) {
            List<MlServiceClient.MlImage> photos = loadPhotosForMl(request.getPhotoUrls());
            Optional<MlServiceClient.MlDiagnosis> ml = mlServiceClient.diagnose(symptom, photos);
            if (ml.isPresent()) {
                finalResponse = decideWithMl(ml.get(), finalVehicleType, finalVehicleModel, symptom, finalEnergyType,
                        !photos.isEmpty(), gemini);
            } else {
                log.warn("[ml-service] Mô hình tự train không phản hồi, chuyển sang Gemini dự phòng.");
            }
        }
        if (finalResponse == null) {
            finalResponse = gemini.get().orElseGet(() -> fallbackRuleBasedDiagnosis(finalVehicleType, finalVehicleModel,
                    symptom, finalEnergyType, "Hệ thống AI tạm bận, đang dùng bộ chẩn đoán dự phòng."));
        }
        applyVehicleConstraints(finalResponse, finalVehicleModel, symptom, finalEnergyType);

        // Bổ sung thông tin cá nhân hoá vào kết quả phản hồi
        if (StringUtils.hasText(personalizationNote)) {
            finalResponse.setPersonalizationNote(personalizationNote);
            finalResponse.setIsFrequentBreakdownLocation(isFrequentLocation);
            finalResponse.setLocationIncidentCount(incidentCountAtLocation);
        }

        return finalResponse;
    }

    /** Gọi Gemini (lần lượt các key và các model). Không có key hoặc tất cả đều lỗi ⇒ {@link Optional#empty()}. */
    private Optional<AiDiagnosisResponse> tryGemini(String vehicleType, String vehicleModel, String symptom,
                                                    List<String> photoUrls, String personalizationCtx,
                                                    EngineEnergyType energyType) {
        if (!geminiApiKeyProvider.hasKeys()) {
            log.warn("[Gemini AI] GEMINI_API_KEY is not configured. Falling back to rule-based diagnostic engine.");
            return Optional.empty();
        }
        // Danh sách các model thử nghiệm theo thứ tự ưu tiên
        Set<String> modelsToTry = new LinkedHashSet<>();
        if (StringUtils.hasText(geminiModel)) {
            modelsToTry.add(geminiModel);
        }
        modelsToTry.addAll(CANDIDATE_MODELS);
        try {
            AiDiagnosisResponse result = geminiApiKeyProvider.executeWithFailover(activeKey -> {
                Exception modelEx = null;
                for (String model : modelsToTry) {
                    try {
                        return callGeminiApi(activeKey, model, vehicleType, vehicleModel, symptom, photoUrls, personalizationCtx, energyType);
                    } catch (Exception e) {
                        modelEx = e;
                        log.warn("[Gemini AI] Model {} với key {} failed ({}). Thử model tiếp theo...",
                                model, GeminiApiKeyProvider.maskKey(activeKey), e.getMessage());
                    }
                }
                throw modelEx != null ? modelEx : new IllegalStateException("All candidate models failed for current key");
            });
            if (result != null) {
                result.setDiagnosisSource(SOURCE_GEMINI);
                return Optional.of(result);
            }
            log.error("[Gemini AI] Gemini không trả kết quả chẩn đoán");
        } catch (Exception e) {
            log.error("[Gemini AI] All Gemini keys & models failed: {}", e.getMessage(), e);
        }
        return Optional.empty();
    }

    /**
     * Quyết định khi ml-service có trả lời:
     * <ol>
     *   <li>Kiểm tra đầu vào bằng luật (không tốn quota Gemini): mô tả lạc đề, ảnh không phải xe / sai loại xe,
     *       mô tả nói loại xe khác — trả đúng các trường như Gemini để mobile hiển thị chung một kiểu.</li>
     *   <li>ML chắc chắn ⇒ dùng kết quả ML.</li>
     *   <li>ML không chắc hoặc chữ và ảnh mâu thuẫn ⇒ hỏi Gemini làm trọng tài (cờ ESCALATED); Gemini lỗi ⇒ vẫn trả
     *       kết quả ML (đã ghi rõ "Chưa chắc chắn").</li>
     * </ol>
     */
    AiDiagnosisResponse decideWithMl(MlServiceClient.MlDiagnosis ml, String vehicleType, String vehicleModel,
                                     String symptom, EngineEnergyType energyType, boolean photosSent,
                                     java.util.function.Supplier<Optional<AiDiagnosisResponse>> gemini) {
        // 1a. Mô tả lạc đề và ảnh không có bằng chứng sự cố (ml-service chỉ gắn cờ khi kết luận dựa vào chữ)
        if (ml.hasFlag(MlServiceClient.FLAG_IRRELEVANT_TEXT)) {
            log.info("[ml-service] Mô tả không liên quan đến sự cố xe: {}", symptom);
            AiDiagnosisResponse irrelevant = irrelevantDescriptionResponse();
            irrelevant.setImageVehicleType(photosSent ? ml.imageVehicleType() : "NO_PHOTO");
            irrelevant.setSymptomVehicleType(ml.symptomVehicleType());
            irrelevant.setInvalidImage(false);
            irrelevant.setInvalidDescription(false);
            return withMlSource(irrelevant, ml);
        }

        // 1b. Ảnh / mô tả không khớp loại xe khách chọn (dùng chung luật với Gemini)
        AiDiagnosisResponse mlResult = buildMlDiagnosis(ml, vehicleType, vehicleModel, symptom, energyType);
        String imageType = ml.imageVehicleType();
        boolean imageEvidence = ml.decidedBy() != null && ml.decidedBy().contains("IMAGE");
        if (photosSent && !imageEvidence && ml.hasFlag(MlServiceClient.FLAG_INVALID_IMAGE)
                && !"CAR".equals(imageType) && !"MOTORBIKE".equals(imageType)) {
            // Mô hình sự cố chắc ảnh không phải xe, mô hình loại xe không thấy xe nào ⇒ coi là ảnh không phải xe
            imageType = "NOT_VEHICLE";
        }
        mlResult.setImageVehicleType(imageType);
        mlResult.setSymptomVehicleType(ml.symptomVehicleType());
        AiDiagnosisResponse checked = enforceInputMatchesVehicle(mlResult, vehicleType, photosSent, StringUtils.hasText(symptom));
        if (Boolean.TRUE.equals(checked.getInvalidImage()) || Boolean.TRUE.equals(checked.getInvalidDescription())) {
            return withMlSource(checked, ml);
        }

        // 2. ML chắc chắn — trừ khi có ảnh mà ML không nhận ra xe trong ảnh và ảnh cũng không góp vào kết luận
        //    (kết luận chỉ dựa vào chữ): ảnh có thể không phải xe (chụp màn hình, đồ vật...) ⇒ để Gemini xem ảnh
        boolean photoUnverified = photosSent && !imageEvidence && !"CAR".equals(imageType) && !"MOTORBIKE".equals(imageType);
        if (!ml.uncertain() && !ml.hasFlag(MlServiceClient.FLAG_CONFLICT) && !photoUnverified) {
            return checked;
        }

        // 3. ML không chắc / mâu thuẫn / ảnh chưa xác minh được ⇒ hỏi Gemini
        if (mlServiceClient.isEscalateToGemini()) {
            Optional<AiDiagnosisResponse> reviewed = gemini.get();
            if (reviewed.isPresent()) {
                AiDiagnosisResponse g = reviewed.get();
                List<String> flags = new ArrayList<>(ml.flags());
                flags.add(FLAG_ESCALATED);
                g.setAiFlags(flags);
                log.info("[ml-service] ML chưa chắc ({}%, cờ {}) → Gemini kết luận {}",
                        Math.round(ml.confidence() * 100), ml.flags(), g.getSuggestedIssueType());
                return g;
            }
        }
        return checked;
    }

    /** Cờ đánh dấu kết quả do Gemini kết luận thay cho mô hình tự train đang không chắc chắn. */
    static final String FLAG_ESCALATED = "ESCALATED";

    private static AiDiagnosisResponse withMlSource(AiDiagnosisResponse response, MlServiceClient.MlDiagnosis ml) {
        response.setDiagnosisSource(SOURCE_ML);
        response.setAiFlags(ml.flags());
        return response;
    }

    /** Giống TRƯỜNG HỢP 1 trong prompt Gemini: mô tả không nói gì về xe và không có ảnh làm bằng chứng. */
    private static AiDiagnosisResponse irrelevantDescriptionResponse() {
        return AiDiagnosisResponse.builder()
                .diagnosedIssue("Mô tả không liên quan đến sự cố xe")
                .confidence("THAP")
                .confidenceScore(10)
                .severity("NHE")
                .emergencyAdvice("Mô tả của bạn không chứa thông tin về sự cố xe. Vui lòng nhập đúng hiện tượng xe gặp phải "
                        + "(ví dụ: xe không đề được, chết máy, thủng lốp...) hoặc chụp ảnh xe để AI chẩn đoán.")
                .suggestedIssueType("OTHER")
                .suggestedService("Tư vấn kiểm tra sự cố")
                .autoFilledNote("Chưa rõ triệu chứng xe (nội dung mô tả không liên quan)")
                .troubleshootingSteps(List.of(
                        "Vui lòng nhập rõ hiện tượng hư hỏng của xe (tiếng kêu, đề không nổ, khói bốc ra...)",
                        "Hoặc chụp ảnh bộ phận xe nghi bị hỏng để AI phân tích"))
                .build();
    }

    /**
     * Ràng buộc phương tiện áp cho MỌI nguồn (ML, Gemini, bộ dò từ khóa): xe điện không thể "hết xăng" — đổi thành
     * hết pin và dùng lời khuyên của xe điện. Bỏ qua kết quả đã bị đánh dấu không hợp lệ.
     */
    void applyVehicleConstraints(AiDiagnosisResponse response, String vehicleModel, String symptom, EngineEnergyType energyType) {
        if (response == null || Boolean.TRUE.equals(response.getInvalidImage())
                || Boolean.TRUE.equals(response.getInvalidDescription())) {
            return;
        }
        if (energyType == EngineEnergyType.ELECTRIC && "OUT_OF_FUEL".equals(response.getSuggestedIssueType())) {
            IssueTemplate t = electricIssueTemplate("DEAD_BATTERY");
            List<String> steps = new ArrayList<>();
            steps.add("Xe điện không dùng xăng — hệ thống hiểu là xe hết pin.");
            steps.addAll(t.steps());
            response.setSuggestedIssueType("DEAD_BATTERY");
            response.setDiagnosedIssue(t.diagnosedIssue());
            response.setSeverity(t.severity());
            response.setEmergencyAdvice(t.advice());
            response.setSuggestedService(t.service());
            response.setTroubleshootingSteps(steps);
            response.setAutoFilledNote(String.format("%s: %s (AI gợi ý: %s)", vehicleModel,
                    StringUtils.hasText(symptom) ? symptom : t.diagnosedIssue(), t.diagnosedIssue()));
            log.info("[AI] Xe điện được đoán hết xăng → đổi thành hết pin ({})", vehicleModel);
        }
    }

    private AiDiagnosisResponse callGeminiApi(String activeKey, String modelToUse, String vehicleType, String vehicleModel, String symptom, List<String> photoUrls, String personalizationContext, EngineEnergyType energyType) throws Exception {
        String endpoint = geminiApiKeyProvider.generateContentUrl(modelToUse, activeKey);

        // System prompt chuyên gia xe máy / ô tô Việt Nam kết hợp Ràng buộc Tính nhất quán phương tiện
        String systemInstruction = """
                Bạn là một kỹ sư chẩn đoán kỹ thuật cứu hộ xe máy và ô tô giàu kinh nghiệm tại Việt Nam thuộc hệ thống SRAS (Smart Roadside Assistance System).
                Nhiệm vụ của bạn là phân tích triệu chứng (qua âm thanh/mô tả của tài xế và hình ảnh đính kèm nếu có) để:
                1. Nhận diện chính xác sự cố kỹ thuật hoặc hư hỏng.
                   ĐẶC BIỆT CHÚ Ý QUAN SÁT HÌNH ẢNH & DỮ LIỆU ĐẦU VÀO:
                   - KIỂM TRA TÍNH HỢP LỆ CỦA DỮ LIỆU ĐẦU VÀO:
                     + TRƯỜNG HỢP 1 (Tài xế KHÔNG gửi ảnh, chỉ nhập chữ hoặc nói giọng nói):
                       Nếu mô tả KHÔNG liên quan đến sự cố kỹ thuật xe cộ (ví dụ: tâm sự cảm xúc "Hôm nay tôi buồn", "thất tình", chào hỏi "alo", "hello", nói chuyện thời tiết, đồ ăn, trêu đùa):
                       * BẮT BUỘC chẩn đoán "diagnosedIssue": "Mô tả không liên quan đến sự cố xe"
                       * "confidence": "THAP"
                       * "confidenceScore": 10
                       * "severity": "NHE"
                       * "emergencyAdvice": "Mô tả của bạn không chứa thông tin về sự cố xe. Vui lòng nhập đúng hiện tượng xe gặp phải (ví dụ: xe không đề được, chết máy, thủng lốp...) hoặc chụp ảnh xe để AI chẩn đoán."
                       * "suggestedIssueType": "OTHER"
                       * "suggestedService": "Tư vấn kiểm tra sự cố"
                       * "autoFilledNote": "Chưa rõ triệu chứng xe (nội dung mô tả không liên quan)"
                       * "troubleshootingSteps": [
                           "Vui lòng nhập rõ hiện tượng hư hỏng của xe (tiếng kêu, đề không nổ, khói bốc ra...)",
                           "Hoặc chụp ảnh bộ phận xe nghi bị hỏng để AI phân tích"
                         ]
                     + TRƯỜNG HỢP 2 (Tài xế CÓ gửi hình ảnh đính kèm):
                       Nếu hình ảnh gửi lên KHÔNG LIÊN QUAN ĐẾN XE CỘ / GIAO THÔNG (ví dụ: ảnh chân dung người, đồ ăn thức uống, phong cảnh, động vật, màn hình máy tính, tài liệu không liên quan, ảnh chụp mờ đen xì không thấy gì):
                       * BẮT BUỘC chẩn đoán "diagnosedIssue": "Hình ảnh không liên quan đến sự cố xe"
                       * "confidence": "THAP"
                       * "confidenceScore": 10
                       * "severity": "NHE"
                       * "emergencyAdvice": "Hình ảnh bạn gửi không thể hiện sự cố phương tiện. Vui lòng chụp rõ vị trí hư hỏng trên xe (lốp xe, táp-lô, động cơ) hoặc mô tả triệu chứng bằng chữ/giọng nói để AI chẩn đoán chính xác."
                       * "suggestedIssueType": "OTHER"
                       * "suggestedService": "Kiểm tra sự cố trực tiếp"
                       * "autoFilledNote": "Cần thợ kiểm tra trực tiếp (ảnh chụp không liên quan hoặc không rõ sự cố)"
                       * "troubleshootingSteps": [
                           "Vui lòng chụp lại ảnh cận cảnh bộ phận xe nghi ngờ bị hỏng",
                           "Hoặc mô tả chi tiết biểu hiện của xe bằng giọng nói/tin nhắn"
                         ]
                     + TRƯỜNG HỢP 3 (Có ảnh - BẮT BUỘC xác định loại xe trong ảnh, trả về trường "imageVehicleType"):
                       * "CAR": ảnh là ô tô, hoặc bộ phận rõ ràng của ô tô (lốp/mâm ô tô, táp-lô ô tô, khoang máy ô tô, vô-lăng).
                       * "MOTORBIKE": ảnh là xe máy / xe tay ga / xe điện 2 bánh, hoặc bộ phận rõ ràng của xe 2 bánh (lốp xe máy, đồng hồ xe máy, yên xe, sên dĩa).
                       * "NOT_VEHICLE": ảnh không có xe cộ hay bộ phận xe (người, đồ ăn, phong cảnh, giấy tờ, ảnh đen/mờ không thấy gì).
                       * "UNCLEAR": ảnh có bộ phận xe nhưng THẬT SỰ không thể phân biệt ô tô hay xe máy (ví dụ: cận cảnh bình ắc quy rời).
                       * Nếu KHÔNG có ảnh: "imageVehicleType": "NO_PHOTO".
                       * Nếu loại xe trong ảnh KHÁC "Loại phương tiện" tài xế đã chọn: KHÔNG chẩn đoán, chỉ cần trả đúng "imageVehicleType" (hệ thống sẽ tự báo ảnh không hợp lệ).
                     + TRƯỜNG HỢP 4 (BẮT BUỘC xác định loại xe mà MÔ TẢ nói là XE BỊ HỎNG CỦA TÀI XẾ, trả về trường "symptomVehicleType"):
                       * CHỈ đọc câu chữ mô tả một cách ĐỘC LẬP: KHÔNG dựa vào ảnh, KHÔNG dựa vào "Loại phương tiện" hay "Dòng xe chi tiết" đã chọn.
                         Ví dụ: chọn ô tô + ảnh ô tô + mô tả "xe máy bị thủng lốp" → "symptomVehicleType": "MOTORBIKE" (mô tả sai, dù ảnh đúng).
                       * "CAR": mô tả nói rõ xe bị hỏng của tài xế là ô tô / xe hơi / xe 4 bánh / bán tải, hoặc nêu tên dòng ô tô (Mazda 3, Vios, CR-V, VF8...).
                       * "MOTORBIKE": mô tả nói rõ xe bị hỏng của tài xế là xe máy / xe tay ga / xe số / xe côn tay / mô tô / xe 2 bánh, hoặc nêu tên dòng xe máy (Wave, Vision, SH, Exciter, Air Blade...).
                       * "NOT_MENTIONED": mô tả chỉ nói chung chung "xe", không nêu loại xe, hoặc không có mô tả.
                       * CHỈ tính xe bị hỏng của tài xế. Xe của người khác được nhắc tới (ví dụ: "xe máy của tôi bị ô tô quẹt") KHÔNG tính → trường hợp này là "MOTORBIKE".
                       * Nếu "symptomVehicleType" KHÁC "Loại phương tiện" tài xế đã chọn: KHÔNG chẩn đoán, chỉ cần trả đúng "symptomVehicleType" (hệ thống sẽ tự báo mô tả không hợp lệ).
                     + Với ẢNH: CHỈ SO SÁNH LOẠI XE (ô tô hay xe máy). TUYỆT ĐỐI KHÔNG từ chối chẩn đoán vì hãng / dòng xe / màu xe trong ảnh khác "Dòng xe chi tiết" đã khai
                       (ví dụ: khai Mazda 3 nhưng ảnh thấy logo Nissan trên mâm → vẫn là ô tô, vẫn chẩn đoán bình thường theo sự cố nhìn thấy).
                   - Nếu có hình ảnh hoặc mô tả liên quan đến sự cố xe: Hãy quan sát thật kỹ để chẩn đoán chính xác:
                     + Nếu thấy bánh xe / lốp xe (bị xẹp, cán đinh, rách, nứt, non hơi, cong méo vành) -> BẮT BUỘC chẩn đoán là sự cố thủng lốp / xẹp lốp (mã "FLAT_TIRE"), dịch vụ "Vá lốp / Thay lốp lưu động", KHÔNG ĐƯỢC đoán mơ hồ.
                     + Nếu thấy bảng đồng hồ táp-lô có đèn báo (check engine, bình ắc quy, áp suất dầu, nhiệt độ két nước) -> chỉ rõ lỗi của đèn báo đó.
                     + Nếu thấy lốc máy / gầm xe rò rỉ dầu nhớt, nước làm mát -> chẩn đoán mã "ENGINE_FAILURE".
                     + Nếu thấy vỡ vỏ xe, móp méo cản trước/sau, gãy càng -> chẩn đoán mã "ACCIDENT".

                2. RÀNG BUỘC TÍNH NHẤT QUÁN PHƯƠNG TIỆN (VEHICLE DOMAIN CONSISTENCY - BẮT BUỘC TUÂN THỦ 100%):
                   - ĐỐI VỚI XE ĐIỆN (ELECTRIC VEHICLE / MOTORBIKE - VD: VinFast VF3, VF5, VF8, Klara, Feliz, Evo, Dat Bike, Tesla, Yadea...):
                     * TUYỆT ĐỐI CẤM chẩn đoán lỗi liên quan đến xăng, dầu nhớt động cơ máy, bugi đánh lửa, kim phun xăng, bình xăng con (bộ chế hòa khí), lọc xăng, ống xả khói hay dây ga cơ!
                     * TUYỆT ĐỐI CẤM gán mã "OUT_OF_FUEL" (Hết xăng) hay dịch vụ "Tiếp xăng khẩn cấp".
                     * NGUYÊN NHÂN CHUẨN XÁC CỦA XE ĐIỆN:
                       + Cạn pin động lực chính (Traction Battery) -> Mã "DEAD_BATTERY" hoặc "OTHER", dịch vụ "Kéo xe điện về trạm sạc".
                       + Hết/hỏng ắc quy phụ 12V (khiến hệ thống không đóng rơ-le tiếp điểm chính) -> Mã "DEAD_BATTERY", dịch vụ "Kích bình ắc quy 12V / Thay bình 12V".
                       + Lỗi cảm biến tay ga điện tử (Hall sensor) -> Bật khóa có điện nhưng vặn ga xe không chạy -> Mã "ENGINE_FAILURE".
                       + Lỗi bộ điều khiển động cơ MCU / Inverter / IC điều tốc, đứt cầu chì DC-DC, lỗi cổng sạc/BMS -> Mã "ENGINE_FAILURE".
                     * LỜI KHUYÊN AN TOÀN XE ĐIỆN: Tuyệt đối không chạm vào cáp điện cao áp màu cam. Xe ô tô điện cứu hộ chỉ được vận chuyển bằng xe sàn chở (flatbed), TUYỆT ĐỐI KHÔNG kéo rê bánh chủ động tiếp đất để tránh cháy mô-tơ điện.
                   
                   - ĐỐI VỚI XE ĐỘNG CƠ DIESEL (MÁY DẦU):
                     * Không chẩn đoán "hỏng bugi đánh lửa" (spark plug) vì động cơ diesel là nén nổ.
                     * Nguyên nhân: Bugi sấy (glow plug), tắc lọc dầu diesel, e dầu đường ống cao áp Common Rail, hỏng bơm cao áp.

                   - ĐỐI VỚI XE TAY GA (SCOOTER) vs XE SỐ vs TAY CÔN:
                     * Xe tay ga: Dùng dây curoa truyền động, nồi trước/sau vô cấp CVT, dầu láp sau.
                     * Xe số: Dùng hộp số tròn, nhông sên dĩa (xích tải).
                     * Xe tay côn: Dùng ly hợp côn tay, hộp số móc, dễ chết máy khi nhả côn chưa đều.

                3. Phân loại vào 1 trong các mã sự cố hệ thống:
                   - "DEAD_BATTERY" (hết ắc quy, đề tạch tạch, yếu điện, còi không kêu, hoặc hết pin xe điện)
                   - "FLAT_TIRE" (thủng lốp, rách lốp, non hơi, cán đinh, xẹp bánh)
                   - "ENGINE_FAILURE" (chết máy, tắt máy đột ngột khi đang chạy, hụt ga, đề không nổ, đứt curoa, lỗi MCU xe điện, đèn check engine)
                   - "OUT_OF_FUEL" (hết xăng/dầu với xe động cơ đốt trong - TUYỆT ĐỐI KHÔNG DÙNG CHO XE ĐIỆN)
                   - "ACCIDENT" (tai nạn đâm va, gãy càng, cong vành, đổ ngã vỡ yếm)
                   - "OTHER" (sự cố khác hoặc không xác định)
                4. Đưa ra lời khuyên an toàn tức thì cho tài xế.
                5. Tạo 1 câu tóm tắt chuẩn mực để tự động điền vào ghi chú gửi cho thợ cứu hộ.
                6. QUY TẮC DIỄN ĐẠT:
                   - Trả lời tự nhiên, chuyên nghiệp như chuyên gia kỹ thuật xe.
                   - TUYỆT ĐỐI KHÔNG trích dẫn các mã định danh nội bộ (như HD_..., DASH_LIGHT_...).
                   - CHỈ nêu rõ: Tên bệnh/sự cố, nguyên nhân chính, hướng xử lý an toàn tại chỗ và dịch vụ cứu hộ phù hợp.

                QUAN TRỌNG: Bạn BẮT BUỘC phải trả về định dạng JSON thuần với cấu trúc sau:
                {
                  "diagnosedIssue": "Tên sự cố ngắn gọn chính xác (ví dụ: 'Xe bị xẹp lốp / Thủng lốp')",
                  "confidence": "CAO hoặc TRUNG_BINH hoặc THAP",
                  "confidenceScore": 90,
                  "severity": "NGUY_HIEM hoặc CANH_BAO hoặc NHE",
                  "emergencyAdvice": "Lời khuyên tức thì cho tài xế để đảm bảo an toàn",
                  "suggestedIssueType": "DEAD_BATTERY hoặc FLAT_TIRE hoặc ENGINE_FAILURE hoặc OUT_OF_FUEL hoặc ACCIDENT hoặc OTHER",
                  "suggestedService": "Tên dịch vụ đề xuất (ví dụ: 'Cứu hộ vá lốp / Thay lốp lưu động')",
                  "autoFilledNote": "Câu tóm tắt gửi thợ cứu hộ (ví dụ: 'Xe ô tô bị thủng lốp, cần thợ mang đồ nghề vá hoặc lốp dự phòng')",
                  "troubleshootingSteps": [
                    "Bước kiểm tra nhanh 1",
                    "Bước kiểm tra nhanh 2"
                  ],
                  "imageVehicleType": "CAR hoặc MOTORBIKE hoặc NOT_VEHICLE hoặc UNCLEAR hoặc NO_PHOTO",
                  "symptomVehicleType": "CAR hoặc MOTORBIKE hoặc NOT_MENTIONED"
                }
                """;

        boolean hasPhotos = photoUrls != null && !photoUrls.isEmpty();
        List<Map<String, Object>> parts = new ArrayList<>();
        StringBuilder promptText = new StringBuilder();
        promptText.append(String.format("Loại phương tiện: %s\n", vehicleType.equals("CAR") ? "Ô TÔ" : "XE MÁY"));
        promptText.append(String.format("Dòng xe chi tiết: %s\n", vehicleModel));
        promptText.append(String.format("Hình ảnh đính kèm: %s\n", hasPhotos ? "CÓ " + photoUrls.size() + " ẢNH" : "KHÔNG CÓ ẢNH"));
        promptText.append(String.format("Triệu chứng mô tả bởi tài xế: %s\n", symptom.isEmpty() ? "(Tài xế không ghi mô tả bằng chữ, hãy quan sát kỹ ảnh đính kèm)" : symptom));
        
        // Grounding tri thức thực tế tại Việt Nam vào prompt
        String knowledgeContext = findRelevantKnowledgeContext(vehicleType, energyType == EngineEnergyType.ELECTRIC, symptom);
        if (StringUtils.hasText(knowledgeContext)) {
            promptText.append("\n").append(knowledgeContext).append("\n");
        }

        // Bổ sung dữ liệu cá nhân hoá xe & lịch sử cung đường nếu có
        if (StringUtils.hasText(personalizationContext)) {
            promptText.append("\n=== DỮ LIỆU CÁ NHÂN HOÁ PHƯƠNG TIỆN & LỊCH SỬ SỰ CỐ ===\n");
            promptText.append(personalizationContext).append("\n");
        }

        parts.add(Map.of("text", promptText.toString()));

        // Nạp ảnh nếu có (tối đa 2 ảnh đầu tiên để tối ưu tốc độ)
        int count = 0;
        if (photoUrls != null && !photoUrls.isEmpty()) {
            for (String photoUrl : photoUrls) {
                if (count >= 2) break;
                try {
                    String fileName = extractFileNameFromUrl(photoUrl);
                    byte[] imageBytes = fileStorageService.getFileData(fileName);
                    if (imageBytes != null && imageBytes.length > 0) {
                        String mimeType = photoUrl.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
                        String base64Data = Base64.getEncoder().encodeToString(imageBytes);
                        parts.add(Map.of(
                                "inlineData", Map.of(
                                        "mimeType", mimeType,
                                        "data", base64Data
                                )
                        ));
                        log.info("[Gemini AI] Đã đính kèm ảnh thành công: {} ({} bytes, type={})", fileName, imageBytes.length, mimeType);
                        count++;
                    } else {
                        log.warn("[Gemini AI] Không tìm thấy dữ liệu ảnh trên máy chủ: {} (raw={})", fileName, photoUrl);
                    }
                } catch (Exception ex) {
                    log.warn("[Gemini AI] Could not attach photo {} to prompt: {}", photoUrl, ex.getMessage());
                }
            }
        }

        Map<String, Object> genConfig = new HashMap<>();
        genConfig.put("responseMimeType", "application/json");
        genConfig.put("temperature", 0.2);
        if (modelToUse.contains("gemini-3-flash")) {
            genConfig.put("thinkingConfig", Map.of("thinkingBudget", 0));
        }

        Map<String, Object> requestBody = Map.of(
                "systemInstruction", Map.of("parts", List.of(Map.of("text", systemInstruction))),
                "contents", List.of(Map.of("parts", parts)),
                "generationConfig", genConfig
        );

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        HttpEntity<Map<String, Object>> entity = new HttpEntity<>(requestBody, headers);

        ResponseEntity<String> response = restTemplate.postForEntity(endpoint, entity, String.class);
        if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw new RuntimeException("Gemini returned non-200 status: " + response.getStatusCode());
        }

        JsonNode root = objectMapper.readTree(response.getBody());
        JsonNode partsNode = root.path("candidates").path(0).path("content").path("parts");
        String jsonText = "";
        if (partsNode.isArray()) {
            for (JsonNode part : partsNode) {
                if (part.has("text") && StringUtils.hasText(part.get("text").asText())) {
                    jsonText = part.get("text").asText();
                    break;
                }
            }
        }
        if (!StringUtils.hasText(jsonText)) {
            jsonText = root.path("candidates").path(0).path("content").path("parts").path(0).path("text").asText();
        }

        jsonText = cleanJsonOutput(jsonText);
        AiDiagnosisResponse result = objectMapper.readValue(jsonText, AiDiagnosisResponse.class);
        return enforceInputMatchesVehicle(result, vehicleType, count > 0, StringUtils.hasText(symptom));
    }

    /**
     * Ảnh và mô tả phải khớp loại xe khách chọn thì mới chẩn đoán. Ví dụ chọn ô tô mà gửi ảnh xe máy,
     * hoặc mô tả "xe máy bị thủng lốp" → trả "Ảnh/Mô tả không hợp lệ". Backend tự kiểm tra, không phó mặc cho AI.
     */
    private AiDiagnosisResponse enforceInputMatchesVehicle(AiDiagnosisResponse result, String vehicleType,
                                                           boolean hasAttachedPhotos, boolean hasSymptom) {
        String image = !hasAttachedPhotos ? "NO_PHOTO"
                : result.getImageVehicleType() != null ? result.getImageVehicleType().trim().toUpperCase() : "UNCLEAR";
        String described = !hasSymptom ? "NOT_MENTIONED"
                : result.getSymptomVehicleType() != null ? result.getSymptomVehicleType().trim().toUpperCase() : "NOT_MENTIONED";
        result.setImageVehicleType(image);
        result.setSymptomVehicleType(described);

        String selectedLabel = "CAR".equals(vehicleType) ? "ô tô" : "xe máy";
        String issue;
        String advice;
        String retryStep;
        boolean invalidImage = false;
        boolean invalidDescription = false;

        if ("NOT_VEHICLE".equals(image)) {
            invalidImage = true;
            issue = "Ảnh không hợp lệ: ảnh không liên quan đến xe";
            advice = String.format("Ảnh bạn gửi không phải là %s. Vui lòng chụp đúng chiếc %s đang gặp sự cố (lốp, táp-lô, động cơ...) để AI chẩn đoán.",
                    selectedLabel, selectedLabel);
            retryStep = "Chụp lại ảnh đúng chiếc " + selectedLabel + " đang gặp sự cố";
        } else if (isOtherVehicleType(image, vehicleType)) {
            invalidImage = true;
            String imageLabel = "CAR".equals(image) ? "ô tô" : "xe máy";
            issue = String.format("Ảnh không hợp lệ: ảnh là %s, không khớp loại xe đã chọn (%s)", imageLabel, selectedLabel);
            advice = String.format("Bạn đã chọn %s nhưng ảnh gửi lên là %s. Vui lòng chụp lại đúng chiếc %s đang gặp sự cố, hoặc đổi loại xe thành %s nếu bạn chọn nhầm.",
                    selectedLabel, imageLabel, selectedLabel, imageLabel);
            retryStep = "Chụp lại ảnh đúng chiếc " + selectedLabel + " đang gặp sự cố";
        } else if (isOtherVehicleType(described, vehicleType)) {
            invalidDescription = true;
            String describedLabel = "CAR".equals(described) ? "ô tô" : "xe máy";
            issue = String.format("Mô tả không hợp lệ: mô tả nói về %s, không khớp loại xe đã chọn (%s)", describedLabel, selectedLabel);
            advice = String.format("Bạn đã chọn %s nhưng mô tả lại nói về %s. Vui lòng sửa mô tả đúng với chiếc %s đang gặp sự cố, hoặc đổi loại xe thành %s nếu bạn chọn nhầm.",
                    selectedLabel, describedLabel, selectedLabel, describedLabel);
            retryStep = "Sửa lại mô tả đúng với chiếc " + selectedLabel + " đang gặp sự cố";
        } else {
            result.setInvalidImage(false);
            result.setInvalidDescription(false);
            return result;
        }

        log.info("[AI] Đầu vào không khớp loại xe: khách chọn {}, ảnh={}, mô tả={}", vehicleType, image, described);
        return AiDiagnosisResponse.builder()
                .diagnosedIssue(issue)
                .confidence("THAP")
                .confidenceScore(10)
                .severity("NHE")
                .emergencyAdvice(advice)
                .suggestedIssueType("OTHER")
                .suggestedService(invalidImage ? "Chụp lại ảnh đúng xe" : "Sửa lại mô tả đúng xe")
                .autoFilledNote(invalidImage ? "Cần thợ kiểm tra trực tiếp (ảnh gửi không hợp lệ)" : "Cần thợ kiểm tra trực tiếp (mô tả không khớp loại xe)")
                .troubleshootingSteps(List.of(
                        retryStep,
                        "Kiểm tra lại loại xe đã chọn (Xe máy / Ô tô)"))
                .imageVehicleType(image)
                .symptomVehicleType(described)
                .invalidImage(invalidImage)
                .invalidDescription(invalidDescription)
                .build();
    }

    private boolean isOtherVehicleType(String detected, String selected) {
        return ("CAR".equals(detected) || "MOTORBIKE".equals(detected)) && !detected.equals(selected);
    }

    private String extractFileNameFromUrl(String url) {
        if (url == null) return "";
        int lastSlash = url.lastIndexOf('/');
        return lastSlash >= 0 ? url.substring(lastSlash + 1) : url;
    }

    static final String SOURCE_ML = "ML";
    static final String SOURCE_GEMINI = "GEMINI";
    static final String SOURCE_RULE_BASED = "RULE_BASED";

    private static final Set<String> ISSUE_TYPES =
            Set.of("DEAD_BATTERY", "FLAT_TIRE", "ENGINE_FAILURE", "OUT_OF_FUEL", "ACCIDENT", "OTHER");

    /** Mẫu chẩn đoán theo loại sự cố — dùng chung cho bộ dò từ khóa và mô hình tự train. */
    private record IssueTemplate(String diagnosedIssue, String severity, String advice, String service,
                                 int score, List<String> steps) {
    }

    private static IssueTemplate issueTemplate(String issueType) {
        return switch (issueType) {
            case "DEAD_BATTERY" -> new IssueTemplate(
                    "Hết bình ắc quy / Củ đề mất tiếp xúc", "CANH_BAO",
                    "Không nên cố bấm đề liên tục để tránh cháy củ đề và kiệt bình.",
                    "Kích bình / Thay ắc quy lưu động", 90, List.of(
                    "Thử bấm còi hoặc bật xi-nhan để kiểm tra xem điện bình còn mạnh không.",
                    "Kiểm tra xem công tắc chân chống nghiêng đã gạt lên hết chưa."));
            case "FLAT_TIRE" -> new IssueTemplate(
                    "Thủng lốp / Cán đinh hoặc xì hơi bánh xe", "CANH_BAO",
                    "Không nên cố chạy xe với lốp xẹp để tránh méo vành và rách săm/lốp.",
                    "Vá lốp / Thay săm lưu động", 92, List.of(
                    "Kiểm tra bề mặt lốp tìm đinh hoặc dị vật găm vào.",
                    "Không tự ý rút đinh ra nếu chưa có đồ nghề vá chuyên dụng."));
            case "OUT_OF_FUEL" -> new IssueTemplate(
                    "Hết xăng hoặc nghẹt đường dẫn nhiên liệu", "NHE",
                    "Dựng chân chống giữa và lắc nhẹ bình xăng để kiểm tra lượng xăng còn lại.",
                    "Tiếp xăng khẩn cấp", 88, List.of(
                    "Mở nắp bình xăng kiểm tra mức xăng thực tế."));
            case "ACCIDENT" -> new IssueTemplate(
                    "Hư hỏng do va chạm / Tai nạn giao thông", "NGUY_HIEM",
                    "Nếu có người bị thương hãy gọi 115 ngay. Di chuyển phương tiện vào lề an toàn nếu có thể.",
                    "Cứu hộ kéo xe về gara đối tác", 95, List.of(
                    "Tắt khóa điện ngay để tránh chập cháy dây điện hoặc rò rỉ xăng."));
            case "ENGINE_FAILURE" -> new IssueTemplate(
                    "Hỏng động cơ / Chết máy đột ngột (Bugi/Nhiên liệu/Dây curoa)", "NGUY_HIEM",
                    "Tấp xe vào lề đường ngay, tắt khóa điện để tránh bó máy hoặc hỏng pít-tông nghiêm trọng hơn.",
                    "Cứu hộ sửa chữa động cơ / Kéo xe về gara", 88, List.of(
                    "Chờ động cơ nguội bớt, kiểm tra xem que thăm nhớt còn nhớt không.",
                    "Kiểm tra nắp chụp bugi có bị bung hoặc ướt nước không.",
                    "Bật khóa điện lắng nghe bơm xăng có kêu rè rè không."));
            default -> new IssueTemplate(
                    "Sự cố cơ khí / Cần thợ kiểm tra trực tiếp", "CANH_BAO",
                    "Hãy dắt xe gọn vào lề đường an toàn và bật đèn cảnh báo nếu có.",
                    "Kiểm tra sự cố lưu động", 82, List.of());
        };
    }

    /** Bộ dò từ khóa cũ: đoán loại sự cố từ mô tả (đã viết thường). */
    private static String classifyByKeywords(String lower) {
        if (lower.contains("đề") && (lower.contains("không") || lower.contains("tạch") || lower.contains("yếu") || lower.contains("bình") || lower.contains("ắc quy") || lower.contains("acquy"))
                || lower.contains("hết điện") || lower.contains("hết bình") || lower.contains("còi không kêu")) {
            return "DEAD_BATTERY";
        }
        if (lower.contains("lốp") || lower.contains("săm") || lower.contains("xăm") || lower.contains("đinh") || lower.contains("bánh") || lower.contains("non hơi") || lower.contains("xẹp") || lower.contains("thủng")) {
            return "FLAT_TIRE";
        }
        if (lower.contains("xăng") || lower.contains("cạn bình") || lower.contains("hết xăng")) {
            return "OUT_OF_FUEL";
        }
        if (lower.contains("tai nạn") || lower.contains("va chạm") || lower.contains("đâm") || lower.contains("gãy") || lower.contains("ngã") || lower.contains("móp")) {
            return "ACCIDENT";
        }
        if (lower.contains("tắt máy") || lower.contains("chết máy") || lower.contains("khựng") || lower.contains("giật")
                || lower.contains("hụt ga") || lower.contains("không nổ") || lower.contains("curoa") || lower.contains("nhớt")
                || lower.contains("bó máy") || lower.contains("bugi") || lower.contains("khói") || lower.contains("đèn fi") || lower.contains("cá vàng")) {
            return "ENGINE_FAILURE";
        }
        return "OTHER";
    }

    /** Bộ dò từ khóa cho xe điện: không có hết xăng / bugi, mọi lỗi vận hành quy về hệ thống điện. */
    private static String classifyElectricByKeywords(String lower) {
        if (lower.contains("xăng") || lower.contains("cạn") || lower.contains("hết") || lower.contains("pin") || lower.contains("mất nguồn") || lower.contains("sạc")) {
            return "DEAD_BATTERY";
        }
        if (lower.contains("lốp") || lower.contains("săm") || lower.contains("xăm") || lower.contains("đinh") || lower.contains("bánh") || lower.contains("non hơi") || lower.contains("xẹp") || lower.contains("thủng")) {
            return "FLAT_TIRE";
        }
        if (lower.contains("tai nạn") || lower.contains("va chạm") || lower.contains("đâm") || lower.contains("gãy") || lower.contains("ngã") || lower.contains("móp")) {
            return "ACCIDENT";
        }
        return "ENGINE_FAILURE";
    }

    /** Mẫu chẩn đoán cho xe điện (EV): pin động lực, ắc quy 12V, MCU/cảm biến tay ga. */
    private static IssueTemplate electricIssueTemplate(String issueType) {
        return switch (issueType) {
            case "DEAD_BATTERY" -> new IssueTemplate(
                    "Xe điện cạn pin động lực hoặc mất nguồn ắc quy 12V", "CANH_BAO",
                    "Bật đèn cảnh báo khẩn cấp hazard. Với ô tô điện, TUYỆT ĐỐI KHÔNG kéo rê bánh chủ động tiếp đất, cần yêu cầu xe cứu hộ sàn chở (flatbed).",
                    "Cứu hộ kích bình 12V / Kéo xe điện về trạm sạc", 90, List.of(
                    "Kiểm tra vạch phần trăm pin còn lại trên màn hình hiển thị.",
                    "Kiểm tra ắc quy phụ 12V xem có đủ điện đóng rơ-le tiếp điểm chính không.",
                    "Kiểm tra công tắc ngắt nguồn khẩn cấp (Aptomat/CB) hoặc cổng sạc."));
            case "FLAT_TIRE" -> new IssueTemplate(
                    "Thủng lốp / Cán đinh hoặc xì hơi bánh xe", "CANH_BAO",
                    "Không nên cố chạy xe với lốp xẹp để tránh méo vành và hỏng động cơ mô-tơ gắn bánh xe.",
                    "Vá lốp / Thay lốp xe điện lưu động", 92, List.of(
                    "Kiểm tra bề mặt lốp tìm đinh hoặc dị vật găm vào.",
                    "Không tự ý rút đinh ra nếu chưa có đồ nghề vá chuyên dụng."));
            case "ACCIDENT" -> new IssueTemplate(
                    "Hư hỏng do va chạm / Tai nạn giao thông", "NGUY_HIEM",
                    "Nếu có người bị thương hãy gọi 115 ngay. Tắt khóa điện ngay lập tức, không chạm vào dây cáp điện cao áp màu cam.",
                    "Cứu hộ xe sàn chở về xưởng dịch vụ chính hãng", 95, List.of(
                    "Tắt khóa điện và ngắt công tắc nguồn khẩn cấp nếu có thể tiếp cận an toàn."));
            case "OTHER" -> issueTemplate(issueType);
            default -> new IssueTemplate(
                    "Lỗi hệ thống điều khiển xe điện (Bộ điều tốc MCU/Cảm biến tay ga Hall/Mô-tơ)", "NGUY_HIEM",
                    "Tấp xe vào lề an toàn. TUYỆT ĐỐI KHÔNG can thiệp vào các đường dây điện cao áp màu cam.",
                    "Kiểm tra hệ thống điện xe điện / Kéo xe sàn phẳng", 88, List.of(
                    "Tắt khóa điện khoảng 1 phút rồi bật lại để hệ thống BMS tự reset.",
                    "Kiểm tra xem tay phanh có bị kẹt công tắc ngắt điện mô-tơ không.",
                    "Quan sát biểu tượng lỗi động cơ/pin trên màn hình táp-lô."));
        };
    }

    /** Mẫu chẩn đoán cho xe máy dầu (Diesel): khác xe xăng ở nhiên liệu và động cơ, còn lại dùng mẫu ô tô. */
    private static IssueTemplate dieselIssueTemplate(String issueType) {
        return switch (issueType) {
            case "OUT_OF_FUEL" -> new IssueTemplate(
                    "Cạn dầu Diesel / E bọt khí đường ống cao áp", "CANH_BAO",
                    "Không nên cố đề kéo dài khi cạn dầu để tránh hỏng bơm cao áp Common Rail.",
                    "Tiếp dầu Diesel & Xả e khẩn cấp", 90, List.of(
                    "Kiểm tra đồng hồ đo mức dầu Diesel trên táp-lô.",
                    "Cần châm thêm ít nhất 5-10 lít dầu và xả e trước khi khởi động lại."));
            case "ENGINE_FAILURE" -> new IssueTemplate(
                    "Hỏng động cơ Diesel (Lỗi kim phun dầu/Tắc lọc nhiên liệu/Bugi sấy)", "NGUY_HIEM",
                    "Tấp xe vào lề đường ngay, tắt khóa điện để tránh bó máy hoặc hỏng pít-tông nghiêm trọng hơn.",
                    "Kiểm tra hệ thống nhiên liệu Diesel & Động cơ", 88, List.of(
                    "Kiểm tra đèn báo sấy hình lò xo trên táp-lô.",
                    "Kiểm tra xem lọc dầu có bị lắng nước hoặc bẩn không."));
            default -> carIssueTemplate(issueType);
        };
    }

    /** Mẫu chẩn đoán cho ô tô xăng: không có chân chống / săm như xe máy, có lốp dự phòng, đèn báo táp-lô. */
    private static IssueTemplate carIssueTemplate(String issueType) {
        return switch (issueType) {
            case "DEAD_BATTERY" -> new IssueTemplate(
                    "Hết ắc quy ô tô / Củ đề yếu", "CANH_BAO",
                    "Không đề liên tục quá 5 giây mỗi lần, chờ khoảng 30 giây giữa các lần để tránh cháy củ đề.",
                    "Kích bình / Thay ắc quy ô tô lưu động", 90, List.of(
                    "Bật đèn pha hoặc bấm còi để kiểm tra điện bình còn mạnh không.",
                    "Kiểm tra cọc bình ắc quy có bị lỏng hoặc bám muối trắng không.",
                    "Với xe số tự động, đưa cần số về P hoặc N trước khi đề."));
            case "FLAT_TIRE" -> new IssueTemplate(
                    "Thủng lốp ô tô / Cán đinh hoặc xì hơi bánh xe", "CANH_BAO",
                    "Bật đèn khẩn cấp, dừng xe ở chỗ bằng phẳng an toàn và đặt biển cảnh báo phía sau xe.",
                    "Vá lốp / Thay lốp dự phòng lưu động", 92, List.of(
                    "Kiểm tra lốp dự phòng, kích và cờ lê trong cốp xe.",
                    "Không chạy tiếp khi lốp đã xẹp để tránh hỏng mâm và hông lốp."));
            case "OUT_OF_FUEL" -> new IssueTemplate(
                    "Hết nhiên liệu ô tô", "NHE",
                    "Bật đèn khẩn cấp và tấp vào lề an toàn; không đề nhiều lần khi đã cạn xăng để tránh hỏng bơm.",
                    "Tiếp nhiên liệu khẩn cấp", 88, List.of(
                    "Kiểm tra kim báo nhiên liệu hoặc đèn báo xăng trên táp-lô.",
                    "Báo cho thợ xe dùng xăng hay dầu để mang đúng loại nhiên liệu."));
            case "ENGINE_FAILURE" -> new IssueTemplate(
                    "Hỏng động cơ ô tô / Chết máy đột ngột", "NGUY_HIEM",
                    "Bật đèn khẩn cấp, tấp vào lề. Đèn nhiệt độ nước báo đỏ hoặc có khói thì tắt máy ngay, không mở nắp két nước khi còn nóng.",
                    "Cứu hộ sửa chữa động cơ / Kéo xe ô tô về gara", 88, List.of(
                    "Quan sát đèn báo trên táp-lô (check engine, nhiệt độ nước, áp suất dầu).",
                    "Khi động cơ đã nguội, kiểm tra mức nước làm mát và dầu máy.",
                    "Ghi lại tiếng kêu lạ hoặc mùi khét để báo cho thợ."));
            case "ACCIDENT" -> new IssueTemplate(
                    "Hư hỏng do va chạm / Tai nạn giao thông", "NGUY_HIEM",
                    "Nếu có người bị thương hãy gọi 115 ngay. Bật đèn khẩn cấp, đặt biển cảnh báo và chụp ảnh hiện trường trước khi di chuyển xe.",
                    "Cứu hộ kéo xe ô tô về gara đối tác", 95, List.of(
                    "Tắt máy để tránh chập cháy hoặc rò rỉ nhiên liệu.",
                    "Kiểm tra dầu, nước rò rỉ dưới gầm xe trước khi khởi động lại."));
            default -> issueTemplate(issueType);
        };
    }

    /**
     * Mẫu lời khuyên đúng loại xe: xe điện → máy dầu → ô tô xăng → xe máy ({@link #issueTemplate} viết cho xe máy).
     * Dùng chung cho mô hình tự train và bộ dò từ khóa.
     */
    private static IssueTemplate templateFor(String issueType, String vehicleType, EngineEnergyType energyType) {
        if (energyType == EngineEnergyType.ELECTRIC) {
            return electricIssueTemplate(issueType);
        }
        if (energyType == EngineEnergyType.DIESEL) {
            return dieselIssueTemplate(issueType);
        }
        return "CAR".equalsIgnoreCase(vehicleType) ? carIssueTemplate(issueType) : issueTemplate(issueType);
    }

    /**
     * Ca bệnh khớp mô tả nhất trong kho tri thức (điểm ≥ 4). {@code requiredIssueType} khác null ⇒ chỉ xét ca bệnh
     * cùng loại sự cố (dùng khi mô hình tự train đã chốt nhãn, kho tri thức chỉ để lấy lời khuyên chi tiết) và chỉ cần
     * điểm ≥ 2: nhãn đã đúng, ưu tiên ca bệnh đúng loại xe hơn mẫu chung.
     */
    private JsonNode findKnowledgeMatch(String vehicleType, boolean electric, String lower, String requiredIssueType) {
        if (faultKnowledgeBase.isEmpty() || !StringUtils.hasText(lower)) {
            return null;
        }
        String[] keywords = lower.split("\\s+");
        JsonNode bestMatch = null;
        int maxScore = 0;

        for (JsonNode node : faultKnowledgeBase) {
            String nodeVehicle = node.path("vehicle_type").asText("");
            if (!"BOTH".equalsIgnoreCase(nodeVehicle) && StringUtils.hasText(vehicleType) && !vehicleType.equalsIgnoreCase(nodeVehicle)) {
                continue;
            }
            if (requiredIssueType != null && !requiredIssueType.equals(node.path("suggested_issue_type").asText())) {
                continue;
            }
            if (!powertrainMatches(node, electric)) {
                continue;
            }

            int score = 0;
            String nodeSymptom = node.path("symptom").asText("").toLowerCase();
            String nodeIssue = node.path("diagnosed_issue").asText("").toLowerCase();
            for (String kw : keywords) {
                if (kw.length() < 2) continue;
                if (nodeSymptom.contains(kw)) score += 2;
                if (nodeIssue.contains(kw)) score += 3;
            }

            if (score > maxScore) {
                maxScore = score;
                bestMatch = node;
            }
        }
        return maxScore >= (requiredIssueType != null ? 2 : 4) ? bestMatch : null;
    }

    /** Dấu hiệu xe điện trong dòng xe / mô tả: cụm "xe điện" hoặc hãng chỉ làm xe điện. */
    private static final List<String> ELECTRIC_MARKERS = List.of(
            "xe điện", "xe máy điện", "ô tô điện", "oto điện", "xe đạp điện", "xe tay ga điện",
            "vinfast", "yadea", "pega", "dibao", "dat bike", "datbike", "selex", "tesla", "byd");
    /** Dòng VinFast chạy xăng (đời cũ) — không tính là xe điện. */
    private static final List<String> VINFAST_COMBUSTION_MODELS = List.of("fadil", "lux a", "lux sa", "president");

    static boolean isElectricVehicle(String vehicleModel, String symptom) {
        String text = ((vehicleModel != null ? vehicleModel : "") + " " + (symptom != null ? symptom : "")).toLowerCase();
        if (ELECTRIC_MARKERS.stream().noneMatch(text::contains)) {
            return false;
        }
        boolean onlyVinfastMarker = text.contains("vinfast")
                && ELECTRIC_MARKERS.stream().filter(m -> !"vinfast".equals(m)).noneMatch(text::contains);
        return !(onlyVinfastMarker && VINFAST_COMBUSTION_MODELS.stream().anyMatch(text::contains));
    }

    /**
     * Ca bệnh có trường {@code powertrain}: ELECTRIC chỉ áp dụng xe điện, COMBUSTION chỉ áp dụng xe xăng/dầu,
     * không có trường = dùng chung (lốp, phanh, ắc quy 12V, smart key...).
     */
    private static boolean powertrainMatches(JsonNode node, boolean electric) {
        String powertrain = node.path("powertrain").asText("");
        if ("ELECTRIC".equalsIgnoreCase(powertrain)) {
            return electric;
        }
        if ("COMBUSTION".equalsIgnoreCase(powertrain)) {
            return !electric;
        }
        return true;
    }

    private static List<String> knowledgeSteps(JsonNode node) {
        List<String> steps = new ArrayList<>();
        JsonNode stepsNode = node.path("troubleshooting_steps");
        if (stepsNode.isArray()) {
            for (JsonNode st : stepsNode) {
                steps.add(st.asText());
            }
        }
        return steps;
    }

    /** Ảnh khách đã upload (qua /api/upload) → bytes gửi sang ml-service. Ảnh không đọc được thì bỏ qua. */
    private List<MlServiceClient.MlImage> loadPhotosForMl(List<String> photoUrls) {
        List<MlServiceClient.MlImage> images = new ArrayList<>();
        if (photoUrls == null) {
            return images;
        }
        for (String photoUrl : photoUrls) {
            try {
                String fileName = extractFileNameFromUrl(photoUrl);
                byte[] data = fileStorageService.getFileData(fileName);
                if (data != null && data.length > 0) {
                    images.add(new MlServiceClient.MlImage(fileName, data));
                } else {
                    log.warn("[ml-service] Không tìm thấy dữ liệu ảnh trên máy chủ: {}", fileName);
                }
            } catch (Exception ex) {
                log.warn("[ml-service] Không đọc được ảnh {}: {}", photoUrl, ex.getMessage());
            }
        }
        return images;
    }

    /**
     * Kết quả từ mô hình tự train: nhãn + độ tự tin lấy từ ml-service; tên bệnh, lời khuyên, các bước kiểm tra lấy
     * từ kho tri thức (ca bệnh cùng nhãn khớp mô tả nhất) hoặc mẫu theo nhãn.
     */
    AiDiagnosisResponse buildMlDiagnosis(MlServiceClient.MlDiagnosis ml, String vehicleType, String vehicleModel,
                                         String symptom, EngineEnergyType energyType) {
        String issueType = ISSUE_TYPES.contains(ml.label()) ? ml.label() : "OTHER";
        IssueTemplate template = templateFor(issueType, vehicleType, energyType);
        JsonNode match = "OTHER".equals(issueType) ? null
                : findKnowledgeMatch(vehicleType, energyType == EngineEnergyType.ELECTRIC, symptom.toLowerCase(), issueType);

        String diagnosedIssue = match != null ? match.path("diagnosed_issue").asText() : template.diagnosedIssue();
        if (ml.uncertain() && !ml.hasFlag(MlServiceClient.FLAG_CONFLICT)) {
            // Dưới ngưỡng tự tin: không khẳng định tên bệnh (vd. câu không liên quan tới xe vẫn ra một nhãn ~30%)
            diagnosedIssue = "OTHER".equals(issueType)
                    ? "Chưa xác định được sự cố — cần mô tả rõ hơn hoặc ảnh chụp chỗ hư hỏng"
                    : "Chưa chắc chắn — có thể: " + diagnosedIssue;
        }
        List<String> steps = new ArrayList<>(match != null ? knowledgeSteps(match) : template.steps());

        int score = (int) Math.round(ml.confidence() * 100);
        String confidence = ml.uncertain() ? "CAN_KIEM_TRA" : (score >= 75 ? "CAO" : "TRUNG_BINH");

        // Lời nhắc theo cờ đặt lên đầu danh sách để khách thấy trước
        if (ml.hasFlag(MlServiceClient.FLAG_CONFLICT)) {
            steps.add(0, "Mô tả và ảnh đang chỉ ra hai sự cố khác nhau — hãy kiểm tra lại, thợ sẽ xác nhận khi tới nơi.");
        } else if (ml.uncertain()) {
            steps.add(0, "AI chưa chắc chắn về sự cố này — hãy mô tả rõ hơn (tiếng kêu, đèn báo, lúc nào bị) hoặc tự chọn loại sự cố.");
        }
        if (ml.hasFlag(MlServiceClient.FLAG_INVALID_IMAGE)) {
            steps.add(0, "Ảnh bạn gửi có vẻ không phải ảnh xe — hãy chụp cận cảnh chỗ hư hỏng để chẩn đoán chính xác hơn.");
        }

        String autoNote = String.format("%s: %s (AI gợi ý: %s)", vehicleModel,
                symptom.isEmpty() ? diagnosedIssue : symptom, diagnosedIssue);

        log.info("[ml-service] Chẩn đoán {} ({}%, theo {}, cờ {})", issueType, score, ml.decidedBy(), ml.flags());
        return AiDiagnosisResponse.builder()
                .diagnosedIssue(diagnosedIssue)
                .confidence(confidence)
                .confidenceScore(score)
                .severity(match != null ? match.path("severity").asText(template.severity()) : template.severity())
                .emergencyAdvice(match != null ? match.path("emergency_advice").asText(template.advice()) : template.advice())
                .suggestedIssueType(issueType)
                .suggestedService(match != null ? match.path("suggested_service").asText(template.service()) : template.service())
                .autoFilledNote(autoNote)
                .troubleshootingSteps(steps)
                .diagnosisSource(SOURCE_ML)
                .aiFlags(ml.flags())
                .build();
    }

    /**
     * Thuật toán chẩn đoán dự phòng bằng quy tắc chuyên sâu khi mô hình tự train và Gemini đều không dùng được,
     * có ràng buộc Tính nhất quán phương tiện (Vehicle Consistency).
     */
    private AiDiagnosisResponse fallbackRuleBasedDiagnosis(String vehicleType, String vehicleModel, String symptom, EngineEnergyType energyType, String hint) {
        String lower = symptom.toLowerCase();

        // 1. Ưu tiên tra cứu trực tiếp trong Cơ sở tri thức chuẩn đã cào từ sổ tay thợ xe máy / gara
        JsonNode bestMatch = findKnowledgeMatch(vehicleType, energyType == EngineEnergyType.ELECTRIC, lower, null);
        if (bestMatch != null) {
            String matchIssue = bestMatch.path("diagnosed_issue").asText();
            String autoNote = String.format("%s: %s (Chẩn đoán: %s)", vehicleModel, symptom, matchIssue);

            return AiDiagnosisResponse.builder()
                    .diagnosedIssue(matchIssue)
                    .confidence("CAO")
                    .confidenceScore(92)
                    .severity(bestMatch.path("severity").asText())
                    .emergencyAdvice(bestMatch.path("emergency_advice").asText())
                    .suggestedIssueType(bestMatch.path("suggested_issue_type").asText())
                    .suggestedService(bestMatch.path("suggested_service").asText())
                    .autoFilledNote(autoNote)
                    .troubleshootingSteps(knowledgeSteps(bestMatch))
                    .diagnosisSource(SOURCE_RULE_BASED)
                    .build();
        }

        // 2. Dự phòng theo quy tắc từ khóa cơ bản kết hợp Tính nhất quán phương tiện
        String issueType = energyType == EngineEnergyType.ELECTRIC ? classifyElectricByKeywords(lower) : classifyByKeywords(lower);
        IssueTemplate t = templateFor(issueType, vehicleType, energyType);
        String autoNote = String.format("%s: %s (AI gợi ý: %s)", vehicleModel, symptom.isEmpty() ? t.diagnosedIssue() : symptom, t.diagnosedIssue());

        return AiDiagnosisResponse.builder()
                .diagnosedIssue(t.diagnosedIssue())
                .confidence("CAO")
                .confidenceScore(t.score())
                .severity(t.severity())
                .emergencyAdvice(t.advice())
                .suggestedIssueType(issueType)
                .suggestedService(t.service())
                .autoFilledNote(autoNote)
                .troubleshootingSteps(new ArrayList<>(t.steps()))
                .diagnosisSource(SOURCE_RULE_BASED)
                .build();
    }

    @Override
    public String transcribeVoice(org.springframework.web.multipart.MultipartFile voiceFile) {
        if (voiceFile == null || voiceFile.isEmpty()) {
            throw new IllegalArgumentException("File ghi âm không được để trống");
        }
        if (!geminiApiKeyProvider.hasKeys()) {
            log.warn("[Gemini AI] Chưa cấu hình GEMINI_API_KEY để nhận diện giọng nói.");
            return "";
        }

        try {
            byte[] audioBytes = voiceFile.getBytes();
            String contentType = voiceFile.getContentType();
            String filename = voiceFile.getOriginalFilename() != null ? voiceFile.getOriginalFilename().toLowerCase() : "";

            if (!StringUtils.hasText(contentType) || contentType.equals("application/octet-stream")) {
                if (filename.endsWith(".m4a") || filename.endsWith(".mp4")) {
                    contentType = "audio/mp4";
                } else if (filename.endsWith(".wav")) {
                    contentType = "audio/wav";
                } else if (filename.endsWith(".mp3")) {
                    contentType = "audio/mp3";
                } else if (filename.endsWith(".webm")) {
                    contentType = "audio/webm";
                } else if (filename.endsWith(".ogg")) {
                    contentType = "audio/ogg";
                } else if (filename.endsWith(".aac")) {
                    contentType = "audio/aac";
                } else {
                    contentType = "audio/mp4";
                }
            }

            // Ưu tiên các model âm thanh chuyên dụng
            List<String> modelsToTry = new ArrayList<>(AUDIO_MODELS);
            if (StringUtils.hasText(geminiModel) && !modelsToTry.contains(geminiModel)) {
                modelsToTry.add(geminiModel);
            }

            log.info("[Gemini AI Voice] Nhận file {} bytes, contentType={}", audioBytes.length, contentType);

            final String finalAudioContentType = contentType;
            String result = geminiApiKeyProvider.executeWithFailover(activeKey -> {
                for (String model : modelsToTry) {
                    for (int attempt = 1; attempt <= 2; attempt++) {
                        try {
                            String transcribed = callGeminiAudioTranscription(activeKey, model, audioBytes, finalAudioContentType);
                            if (StringUtils.hasText(transcribed)) {
                                log.info("[Gemini AI Voice] Nhận diện thành công qua model {} với key {}: \"{}\"",
                                        model, GeminiApiKeyProvider.maskKey(activeKey), transcribed);
                                return transcribed;
                            }
                            break; // model trả rỗng -> thử model khác
                        } catch (Exception e) {
                            log.warn("[Gemini AI] Voice model {} với key {} lần {} lỗi: {}",
                                    model, GeminiApiKeyProvider.maskKey(activeKey), attempt, e.getMessage());
                            String msg = String.valueOf(e.getMessage());
                            boolean retryable = msg.contains("503") || msg.contains("429") || msg.contains("timed out");
                            if (!retryable) break;
                            try { Thread.sleep(800); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); }
                        }
                    }
                }
                throw new IllegalStateException("Voice transcription failed across models for current key");
            });

            return result != null ? result : "";
        } catch (Exception e) {
            log.error("[Gemini AI] Error transcribing voice file across keys: {}", e.getMessage(), e);
            // Trả về chuỗi rỗng để client hiển thị popup nhắc khách nói lại, không văng 500
            return "";
        }
    }

    private static final List<String> SILENCE_HALLUCINATION_KEYWORDS = List.of(
            "no_speech", "empty_audio", "silence", "silent", "null", "none",
            "im lặng", "không có âm thanh", "không có tiếng nói", "không nghe rõ",
            "không nghe thấy", "không thể nhận diện", "tiếng ồn", "tiếng thở",
            "đoạn ghi âm trống", "không có từ nào", "chỉ có tiếng", "chưa phát hiện giọng nói",
            "không có nội dung", "background noise", "inaudible", "tạp âm"
    );

    private boolean isSilenceOrHallucination(String text) {
        if (!StringUtils.hasText(text)) {
            return true;
        }
        String clean = text.trim().toLowerCase();
        if (clean.length() < 2) {
            return true;
        }
        for (String kw : SILENCE_HALLUCINATION_KEYWORDS) {
            if (clean.contains(kw)) {
                return true;
            }
        }
        if (clean.matches("^[\\s.,!?;:\"'-_…]+$")) {
            return true;
        }
        return false;
    }

    private String callGeminiAudioTranscription(String activeKey, String modelToUse, byte[] audioBytes, String mimeType) throws Exception {
        String endpoint = geminiApiKeyProvider.generateContentUrl(modelToUse, activeKey);

        String prompt = """
                Bạn là bộ chuyển đổi giọng nói thành văn bản (Speech-to-Text) tiếng Việt cho hệ thống cứu hộ giao thông SRAS.
                Nhiệm vụ: Nghe đoạn âm thanh được cung cấp và chuyển đổi CHÍNH XÁC những gì người nói phát âm thành văn bản tiếng Việt có dấu.
                
                QUY TẮC BẮT BUỘC:
                1. TUYỆT ĐỐI KHÔNG TỰ BỊA ĐẶT / SUY ĐOÁN: Chỉ chuyển đổi những từ ngữ THỰC SỰ ĐƯỢC PHÁT ÂM trong đoạn ghi âm. Nếu không có tiếng người nói, TUYỆT ĐỐI KHÔNG tự bịa ra các câu về xe cộ, sự cố hay cứu hộ.
                2. NẾU ĐOẠN GHI ÂM IM LẶNG, CHỈ CÓ TIẾNG RÈ MICRO, TIẾNG THỞ, TIẾNG ỒN MÔI TRƯỜNG HOẶC KHÔNG NGHE RÕ TIẾNG NGƯỜI NÓI:
                   BẮT BUỘC chỉ trả về đúng duy nhất 1 từ: NO_SPEECH
                3. Không thêm bất kỳ lời chào, lời dẫn, ghi chú, dấu ngoặc kép hay giải thích nào.
                """;

        String base64Audio = Base64.getEncoder().encodeToString(audioBytes);

        List<Map<String, Object>> parts = List.of(
                Map.of("text", prompt),
                Map.of("inlineData", Map.of(
                        "mimeType", mimeType,
                        "data", base64Audio
                ))
        );

        Map<String, Object> requestBody = Map.of(
                "contents", List.of(Map.of("parts", parts)),
                "generationConfig", Map.of(
                        "temperature", 0.1
                )
        );

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        HttpEntity<Map<String, Object>> entity = new HttpEntity<>(requestBody, headers);

        ResponseEntity<String> response = AUDIO_REST_TEMPLATE.postForEntity(endpoint, entity, String.class);
        if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw new RuntimeException("Gemini returned non-200 status: " + response.getStatusCode());
        }

        JsonNode root = objectMapper.readTree(response.getBody());
        JsonNode candidates = root.path("candidates");
        if (candidates.isMissingNode() || !candidates.isArray() || candidates.isEmpty()) {
            return "";
        }

        JsonNode partsNode = candidates.path(0).path("content").path("parts");
        if (partsNode.isMissingNode() || !partsNode.isArray()) {
            return "";
        }

        StringBuilder textBuilder = new StringBuilder();
        for (JsonNode part : partsNode) {
            if (part.has("text")) {
                textBuilder.append(part.path("text").asText(""));
            }
        }

        String transcribed = textBuilder.toString().trim().replaceAll("^\"|\"$", "").trim();
        if (isSilenceOrHallucination(transcribed)) {
            log.info("[Gemini AI Voice] Phát hiện âm thanh im lặng/không có tiếng nói (kết quả gốc: \"{}\") -> Trả về rỗng", transcribed);
            return "";
        }
        return transcribed;
    }

    // App chờ tối đa 60s (aiApi.chat) → dừng thử Gemini sau 44s để kịp trả lời bằng fallback
    static final long CHAT_TIME_BUDGET_MS = 44_000L;
    static final long CHAT_READ_TIMEOUT_MS = 15_000L;
    // Một lần gọi Gemini tối đa ~20s (connect 5s + read 15s); còn ít hơn thì không thử nữa
    static final long CHAT_MIN_ATTEMPT_MS = 5_000L + CHAT_READ_TIMEOUT_MS;
    static final int CHAT_MAX_MODELS = 2;

    /**
     * Không giữ transaction/kết nối DB trong lúc chờ Gemini (có thể tới vài chục giây):
     * dữ liệu DB lấy trong transaction ngắn của {@link AiChatGroundingBuilder}, fallback chạy transaction riêng.
     */
    @Override
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AiChatResponse chat(AiChatRequest request) {
        if (request == null || request.getMessages() == null || request.getMessages().isEmpty()) {
            return AiChatResponse.builder()
                    .reply("Chào bạn! Tôi là Trợ lý cứu hộ SRAS 24/7. Bạn đang gặp sự cố xe gì hay cần hỗ trợ kiểm tra xe trên đường không?")
                    .isRescueProposal(false)
                    .build();
        }

        if (!geminiApiKeyProvider.hasKeys()) {
            log.warn("[Gemini AI] GEMINI_API_KEY is not configured. Using rule-based fallback chat.");
            return fallbackChatInTransaction(request);
        }

        long deadline = System.currentTimeMillis() + CHAT_TIME_BUDGET_MS;
        Set<String> candidates = new LinkedHashSet<>();
        if (StringUtils.hasText(geminiModel)) {
            candidates.add(geminiModel);
        }
        candidates.addAll(CANDIDATE_MODELS);
        List<String> modelsToTry = candidates.stream().limit(CHAT_MAX_MODELS).toList();

        List<Map<String, Object>> chatParts;
        try {
            chatParts = buildChatParts(request);
        } catch (Exception ex) {
            log.error("[Gemini AI] Không dựng được prompt chat, dùng fallback: {}", ex.getMessage());
            return fallbackChatInTransaction(request);
        }

        try {
            return geminiApiKeyProvider.executeWithFailover(activeKey -> {
                Exception lastEx = null;
                for (String model : modelsToTry) {
                    if (deadline - System.currentTimeMillis() < CHAT_MIN_ATTEMPT_MS) {
                        throw new java.util.concurrent.TimeoutException("Hết thời gian chờ Gemini cho tin nhắn chat");
                    }
                    try {
                        return callGeminiChat(activeKey, model, chatParts);
                    } catch (Exception e) {
                        lastEx = e;
                        log.warn("[Gemini AI] Chat model {} với key {} failed ({}). Thử model tiếp theo...",
                                model, GeminiApiKeyProvider.maskKey(activeKey), e.getMessage());
                    }
                }
                throw lastEx != null ? lastEx : new IllegalStateException("All chat candidate models failed for current key");
            });
        } catch (Exception ex) {
            log.error("[Gemini AI] All chat candidate models & keys failed. Falling back to rule-based chat: {}", ex.getMessage());
            return fallbackChatInTransaction(request);
        }
    }

    /** Khoảng cách đường bộ như app: lấy từ /nearby nếu có, ngoài bán kính thì ước tính (chim bay × 1,3) */
    private static double fbDistanceKm(Garage g, double lat, double lng,
                                       Map<Long, com.sras.backend.dto.response.NearbyGarageResponse> near) {
        com.sras.backend.dto.response.NearbyGarageResponse n = near.get(g.getId());
        if (n != null && n.getDistanceKm() != null) return n.getDistanceKm();
        double crow = 6371.0 * 2 * Math.asin(Math.sqrt(Math.pow(Math.sin(Math.toRadians(g.getLat() - lat) / 2), 2)
                + Math.cos(Math.toRadians(lat)) * Math.cos(Math.toRadians(g.getLat()))
                * Math.pow(Math.sin(Math.toRadians(g.getLng() - lng) / 2), 2)));
        return Math.round(crow * 1.30 * 10.0) / 10.0;
    }

    private Map<Long, com.sras.backend.dto.response.NearbyGarageResponse> loadNearbyForFallback(Double lat, Double lng, String vType) {
        try {
            return chatGroundingBuilder.nearbyGarages(lat, lng, "CAR".equals(vType)
                    ? com.sras.backend.entity.enums.VehicleType.CAR : com.sras.backend.entity.enums.VehicleType.MOTORBIKE);
        } catch (Exception ex) {
            log.warn("Cannot load nearby garages in fallback: {}", ex.getMessage());
            return Map.of();
        }
    }

    /** Chỉ gắn gara vào đề xuất khi gara đó đang nhận đơn được; ngược lại null → hệ thống tự điều phối */
    private static Long fbAvailableGarageId(Garage g, Map<Long, com.sras.backend.dto.response.NearbyGarageResponse> near) {
        com.sras.backend.dto.response.NearbyGarageResponse n = near.get(g.getId());
        return n != null && Boolean.TRUE.equals(n.getAvailable()) ? g.getId() : null;
    }

    private AiChatResponse fallbackChatInTransaction(AiChatRequest request) {
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        tx.setReadOnly(true);
        AiChatResponse resp = tx.execute(status -> fallbackRuleBasedChat(request));
        // Chưa có GPS mà đã đề xuất cứu hộ → nhắc khách cho vị trí (giống bản Gemini)
        if (resp != null && Boolean.TRUE.equals(resp.getIsRescueProposal())
                && (request.getLat() == null || request.getLng() == null)
                && resp.getReply() != null && !resp.getReply().contains("vị trí")) {
            resp.setReply(resp.getReply() + "\n\n📍 Bạn vui lòng bật định vị hoặc cho tôi biết bạn đang ở đâu để gara tìm đến đúng chỗ nhé!");
        }
        return resp;
    }

    private double calculateDistanceKm(double lat1, double lng1, double lat2, double lng2) {
        double earthRadius = 6371.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        double c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return Math.round(earthRadius * c * 10.0) / 10.0;
    }

    /** Prompt + ảnh cho Gemini, dựng một lần cho mỗi tin nhắn (dùng lại khi đổi model / key) */
    private List<Map<String, Object>> buildChatParts(AiChatRequest request) {
        // 1. Nạp ảnh trước nếu có (từ photoUrls hoặc từ tin nhắn của khách)
        List<String> photosToAnalyze = new ArrayList<>();
        if (request.getPhotoUrls() != null) {
            photosToAnalyze.addAll(request.getPhotoUrls());
        }
        if (request.getMessages() != null) {
            for (AiChatRequest.ChatMessage msg : request.getMessages()) {
                if (StringUtils.hasText(msg.getImageUrl()) && !photosToAnalyze.contains(msg.getImageUrl())) {
                    photosToAnalyze.add(msg.getImageUrl());
                }
            }
        }

        List<Map<String, Object>> imageParts = new ArrayList<>();
        int photoCount = 0;
        for (String photoUrl : photosToAnalyze) {
            if (photoCount >= 3) break;
            try {
                String fileName = extractFileNameFromUrl(photoUrl);
                byte[] imageBytes = fileStorageService.getFileData(fileName);
                if (imageBytes != null && imageBytes.length > 0) {
                    String mimeType = photoUrl.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
                    String base64Data = Base64.getEncoder().encodeToString(imageBytes);
                    imageParts.add(Map.of(
                            "inlineData", Map.of(
                                    "mimeType", mimeType,
                                    "data", base64Data
                            )
                    ));
                    photoCount++;
                    log.info("[Gemini AI Chat] Đã nạp thành công ảnh Base64 cho Gemini: {} ({} bytes, mime={})", fileName, imageBytes.length, mimeType);
                } else {
                    log.warn("[Gemini AI Chat] Không tìm thấy dữ liệu ảnh trên máy chủ: {} (raw={})", fileName, photoUrl);
                }
            } catch (Exception ex) {
                log.warn("[Gemini AI Chat] Failed to load chat image: {}", photoUrl, ex);
            }
        }

        StringBuilder historyBuilder = new StringBuilder();
        historyBuilder.append("HỘI THOẠI TRƯỚC ĐÓ GIỮA KHÁCH HÀNG VÀ BẠN:\n");
        for (AiChatRequest.ChatMessage msg : request.getMessages()) {
            String roleName = "user".equalsIgnoreCase(msg.getRole()) ? "Khách hàng" : "Trợ lý SRAS";
            historyBuilder.append(roleName).append(": ").append(msg.getContent());
            if (StringUtils.hasText(msg.getImageUrl())) {
                historyBuilder.append(" [Có gửi kèm ảnh xe]");
            }
            historyBuilder.append("\n");
        }

        String locationContext = StringUtils.hasText(request.getUserLocation())
                ? "Vị trí hiện tại của khách: " + request.getUserLocation()
                : (request.getLat() != null && request.getLng() != null
                    ? "Tọa độ GPS khách: " + request.getLat() + ", " + request.getLng()
                    : "Chưa rõ vị trí chính xác");

        String vehicleContext = "CAR".equalsIgnoreCase(request.getVehicleType())
                ? "Loại xe khách đang chọn: ô tô"
                : ("MOTORBIKE".equalsIgnoreCase(request.getVehicleType())
                    ? "Loại xe khách đang chọn: xe máy"
                    : "Chưa xác định rõ xe máy hay ô tô");

        // Tin nhắn cuối của khách (đối chiếu kho tri thức) + 3 tin gần nhất (chọn nhóm giá, dòng xe, gara được nhắc)
        String lastUserMsg = "";
        List<String> recentUserMsgs = new ArrayList<>();
        for (int i = request.getMessages().size() - 1; i >= 0 && recentUserMsgs.size() < 3; i--) {
            AiChatRequest.ChatMessage msg = request.getMessages().get(i);
            if ("user".equalsIgnoreCase(msg.getRole()) && StringUtils.hasText(msg.getContent())) {
                if (recentUserMsgs.isEmpty()) lastUserMsg = msg.getContent();
                recentUserMsgs.add(msg.getContent());
            }
        }
        String dbGrounding = chatGroundingBuilder.build(request.getLat(), request.getLng(), request.getVehicleType(),
                String.join("\n", recentUserMsgs));
        String knowledgeGrounding = findRelevantKnowledgeContext(request.getVehicleType(), isElectricVehicle(null, lastUserMsg), lastUserMsg);
        String fullGrounding = dbGrounding + (StringUtils.hasText(knowledgeGrounding) ? "\n" + knowledgeGrounding : "");

        String photoInstruction = photoCount > 0
                ? String.format("""

                === HƯỚNG DẪN QUAN TRỌNG VỀ HÌNH ẢNH ĐÍNH KÈM ===
                Khách hàng CÓ ĐÍNH KÈM %d HÌNH ẢNH TRONG YÊU CẦU NÀY (được đính kèm ở phần inlineData).
                BƯỚC 1 - XÁC MINH ĐỐI TƯỢNG TRONG HÌNH ẢNH:
                - Bạn PHẢI quan sát kỹ hình ảnh xem có chứa phương tiện giao thông (ô tô, xe máy, xe điện), phụ tùng xe (bánh xe, lốp, động cơ, táp-lô đồng hồ, bình điện...), hoặc hiện trường sự cố giao thông hay không.
                - NẾU HÌNH ẢNH KHÔNG LIÊN QUAN ĐẾN XE CỘ / GIAO THÔNG (ví dụ: màn hình máy tính/laptop, mã code, IDE/VS Code, ảnh chân dung người, selfie, đồ ăn thức uống, động vật, phong cảnh, đồ vật văn phòng, tài liệu, ảnh chụp mờ tối đen...):
                  + BẮT BUỘC trả lời ngắn gọn (1-2 câu): Nói rõ hình ảnh bạn thấy là gì (ví dụ: màn hình máy tính, đồ ăn...), và cho biết hình ảnh không liên quan đến phương tiện giao thông hoặc sự cố xe.
                  + TUYỆT ĐỐI KHÔNG SUY DIỄN nội dung trên màn hình/vật thể thành sự cố xe! KHÔNG trả lời lan man dài dòng!
                  + BẮT BUỘC đặt "isRescueProposal": false và "proposedOrder": null! TUYỆT ĐỐI KHÔNG TẠO ĐƠN CỨU HỘ!
                - NẾU HÌNH ẢNH ĐÚNG LÀ XE CỘ / SỰ CỐ XE:
                  + Quan sát kỹ chi tiết (bánh xẹp, cán đinh, đèn cảnh báo táp-lô, rò rỉ nhớt, va quẹt...).
                  + Đưa ra chẩn đoán chuyên môn súc tích, hướng dẫn an toàn tại chỗ và đề xuất dịch vụ cứu hộ phù hợp nếu cần thiết.
                - TUYỆT ĐỐI KHÔNG NÓI 'Tôi không nhận được hình ảnh' hoặc 'Tôi không thể xem ảnh'. Bạn là Gemini Multimodal AI có đầy đủ năng lực thị giác máy tính!
                """, photoCount)
                : "";

        String prompt = String.format("""
                Bạn là Trợ lý Cứu hộ Giao thông SRAS (Smart Rescue Assistance System) tại Việt Nam.
                Nhiệm vụ của bạn:
                1. Trò chuyện ân cần, lịch sự, đóng vai chuyên gia kỹ thuật xe và điều phối cứu hộ 24/7.
                2. Lắng nghe khách mô tả sự cố, hỏi thăm thêm nếu cần chẩn đoán, hoặc tư vấn an toàn tại hiện trường.
                3. BẮT BUỘC TRẢ LỜI DỰA TRÊN DỮ LIỆU THỰC TẾ TRONG HỆ THỐNG SRAS DƯỚI ĐÂY:
                   %s
                %s

                QUY TẮC BẮT BUỘC VỀ PHẠM VI HỖ TRỢ VÀ PHONG CÁCH TRẢ LỜI:
                1. KIỂM SOÁT PHẠM VI CHUYÊN MÔN (RẤT QUAN TRỌNG):
                   - Bạn CHỈ hỗ trợ các vấn đề liên quan đến: Cứu hộ giao thông, sửa chữa/chẩn đoán sự cố xe máy & ô tô, tìm gara, tra cứu giá dịch vụ và phí di chuyển cứu hộ.
                   - KHI KHÁCH HỎI CÂU HỎI HOẶC GỬI HÌNH ẢNH NGOÀI PHẠM VI (ví dụ: hỏi lập trình/viết code, giải toán, dịch thuật, thơ ca, thời tiết, tâm sự cảm xúc, trêu đùa, đồ ăn, công nghệ khác, ảnh màn hình laptop...):
                     + BẮT BUỘC từ chối lịch sự, NGẮN GỌN (1-2 câu), TUYỆT ĐỐI KHÔNG trả lời lan man dài dòng về chủ đề ngoài luồng đó.
                     + Ví dụ lời đáp: "Tôi là Trợ lý cứu hộ chuyên nghiệp của SRAS. Nội dung này nằm ngoài phạm vi hỗ trợ của tôi. Nếu xe của bạn đang gặp trục trặc kỹ thuật hoặc cần tìm gara, hãy mô tả để tôi hỗ trợ ngay nhé!"
                     + BẮT BUỘC đặt `isRescueProposal = false` và `proposedOrder = null`.
                2. NGUYÊN TẮC ĐỀ XUẤT ĐẶT CỨU HỘ (isRescueProposal):
                   - CHỈ ĐƯỢC đặt `isRescueProposal = true` khi:
                     (a) Khách THỰC SỰ đang gặp sự cố xe cộ (được xác thực qua mô tả xe hoặc hình ảnh xe thật sự gặp nạn); HOẶC
                     (b) Khách rõ ràng yêu cầu gọi cứu hộ / đồng ý đặt gara hỗ trợ tại chỗ.
                   - NẾU KHÁCH GỬI ẢNH KHÔNG LIÊN QUAN ĐẾN XE (như màn hình máy tính, đồ ăn...), hoặc câu hỏi ngoài luồng, hoặc chỉ hỏi thăm thông tin chung:
                     + BẮT BUỘC đặt `isRescueProposal = false` và `proposedOrder = null`! TUYỆT ĐỐI KHÔNG gán ghép đơn cứu hộ hay chọn gara!
                3. PHONG CÁCH TRẢ LỜI VÀ CÁC QUY TẮC BẮT BUỘC:
                   - QUY TẮC CẤM HIỂN THỊ ID (TUYỆT ĐỐI BẮT BUỘC):
                     + Trong TOÀN BỘ câu trả lời hiển thị cho khách hàng, TUYỆT ĐỐI KHÔNG ĐƯỢC nhắc đến mã ID của Gara (ví dụ: TUYỆT ĐỐI KHÔNG ĐƯỢC viết 'ID: 9', 'ID: 11', '(ID: 9)', 'Gara (ID: 11)', 'Mã ID: 9').
                     + Người dùng không quan tâm và KHÔNG ĐƯỢC thấy các mã ID kỹ thuật nội bộ này!
                     + Luôn gọi Gara bằng tên thương hiệu đầy đủ và tự nhiên (ví dụ: **Gara AutoCare Hội An**, **Gara Thành Nhân Đà Nẵng**).
                     + Mã ID chỉ được sử dụng ngầm duy nhất ở trường `garageId` trong JSON `proposedOrder` nếu có tạo đơn đề xuất.
                   - QUY TẮC CẤM IN MÃ TIẾNG ANH (TUYỆT ĐỐI BẮT BUỘC):
                     + Trong `reply`, `title`, `description` TUYỆT ĐỐI KHÔNG viết các mã kỹ thuật tiếng Anh như FLAT_TIRE, DEAD_BATTERY, OUT_OF_FUEL, ENGINE_FAILURE, ACCIDENT, OTHER, TOWING, MOTORBIKE, CAR.
                     + Luôn gọi bằng tiếng Việt tự nhiên: "thủng lốp", "hết ắc quy", "hết xăng", "chết máy / hỏng động cơ", "tai nạn / va chạm", "kéo xe", "xe máy", "ô tô".
                     + Các mã này CHỈ được dùng trong trường `issueType` và `vehicleType` của JSON `proposedOrder`.
                   - QUY TẮC ĐỊNH DẠNG VĂN BẢN (IN ĐẬM THÔNG TIN QUAN TRỌNG):
                     + Hãy chủ động sử dụng Markdown **in đậm** cho tất cả các thông tin cốt lõi trong câu trả lời để người dùng dễ đọc và nắm bắt nhanh:
                       * **Tên Gara** (ví dụ: **Gara Thành Nhân Đà Nẵng**)
                       * **Điểm đánh giá & số lượt đánh giá** (theo đúng số liệu thực tế trong dữ liệu)
                       * **Khoảng cách & thời gian ước tính** (ví dụ: **1.7 km**, **khoảng 10 phút**)
                       * **Khả năng nhận đơn** (ví dụ: **Sẵn sàng nhận đơn ngay**, **Tạm không nhận đơn**)
                       * **Chi phí & giá tiền** (ví dụ: **20.000 đ**, **80.000 đ - 100.000 đ**)
                   - QUY TẮC VỀ DỮ LIỆU ĐÁNH GIÁ (TRUNG THỰC VÀ CHÍNH XÁC):
                     + BẮT BUỘC trả lời chính xác theo số liệu 'Đánh giá' được cung cấp ở trên.
                     + NẾU GARA CHƯA CÓ LƯỢT ĐÁNH GIÁ NÀO (Gara mới): Bắt buộc nói rõ là gara này **chưa có lượt đánh giá nào từ khách hàng (đây là Gara mới tham gia hệ thống SRAS)**. TUYỆT ĐỐI KHÔNG tự bịa số sao hay số lượng khách đánh giá!
                     + NẾU GARA ĐÃ CÓ ĐÁNH GIÁ: Nêu chính xác số điểm sao và số lượt đánh giá trong dữ liệu.
                      + TUYỆT ĐỐI KHÔNG trích dẫn nhận xét, lời bình của khách (TUYỆT ĐỐI KHÔNG viết các câu như "với nhận xét như...", "với nhận xét thực tế như...").
                   - QUY TẮC VỀ GIÁ & KHOẢNG CÁCH (TUYỆT ĐỐI BẮT BUỘC):
                     + Khoảng cách, thời gian thợ đến và phí cứu hộ/di chuyển ĐÃ ĐƯỢC HỆ THỐNG TÍNH SẴN trong dữ liệu trên → chép đúng số liệu, TUYỆT ĐỐI KHÔNG tự tính lại theo km hay tự đặt mức giá.
                     + Giá sửa chữa chỉ lấy từ mục BẢNG GIÁ DỊCH VỤ LIÊN QUAN; không có trong dữ liệu thì nói giá do thợ báo sau khi kiểm tra.
                   - PHONG CÁCH TỔNG QUAN:
                     + Trả lời ngắn gọn, súc tích, đi thẳng vào trọng tâm, tự nhiên như chuyên gia kỹ thuật cứu hộ xe.
                     + KHÔNG trả lời lan man dài dòng, KHÔNG lặp lại thông tin thừa.
                     + TUYỆT ĐỐI KHÔNG nhắc đến các mã định danh nội bộ (như HD_..., DASH_LIGHT_...) và KHÔNG nói "Dựa theo cơ sở tri thức hệ thống SRAS", "Theo sách hướng dẫn sử dụng trang xx".
                     + Tập trung vào: Tên bệnh/sự cố xe, nguyên nhân cốt lõi, cách xử lý an toàn tại chỗ và hướng dẫn đặt cứu hộ nếu cần thợ.
                4. CÁC CÂU HỎI VỀ GARA VÀ DỊCH VỤ:
                   - KHI KHÁCH HỎI "GARA NÀO ĐÁNH GIÁ CAO NHẤT?" / "GARA NÀO UY TÍN NHẤT?" / "GARA NÀO TỐT NHẤT?":
                      + BẮT BUỘC CHỈ NÊU ĐÚNG DUY NHẤT 1 GARA trong mục "GARA CÓ ĐIỂM ĐÁNH GIÁ CAO NHẤT TOÀN HỆ THỐNG" (TUYỆT ĐỐI KHÔNG liệt kê gara thứ 2, thứ 3...).
                      + Nêu rõ tên gara đó, điểm số ⭐ sao và số lượt đánh giá (lấy chính xác từ dữ liệu, TUYỆT ĐỐI KHÔNG tự bịa).
                      + TUYỆT ĐỐI KHÔNG trích dẫn nhận xét, lời bình của khách hàng (KHÔNG viết "với nhận xét như...", "với nhận xét thực tế như...").
                      + Nếu gara đó không nằm trong danh sách gara quanh khách, nói rõ gara ở xa / đang ngoại tuyến và gợi ý gara phù hợp trong danh sách quanh khách.
                      + Nếu tất cả gara đều chưa có đánh giá nào, báo thật thà là các gara đều mới tham gia và chưa có đánh giá nào trên hệ thống.
                    - KHI KHÁCH HỎI "GARA NÀO BẬN?" / "GARA NÀO RẢNH?" / "GARA NÀO ĐẾN NHANH NHẤT?":
                     + Tra cứu "Khả năng nhận đơn" và "Khoảng cách / thời gian thợ đến" của các gara trong dữ liệu:
                       * Gara "SẴN SÀNG NHẬN ĐƠN NGAY" và gần nhất là gara đến nhanh nhất.
                       * Gara "TẠM KHÔNG NHẬN ĐƠN" thì nói rõ hiện chưa nhận đơn được (không nói lý do nội bộ nào khác ngoài dữ liệu).
                   - KHI KHÁCH HỎI "NÊN CHỌN GARA NÀO?":
                     + Ưu tiên: Sẵn sàng nhận đơn ngay + Khoảng cách gần + Đánh giá cao để đưa ra lời khuyên tối ưu nhất cho khách.
                   - KHI KHÁCH HỎI "GARA NÀO ĐANG ONLINE?" hoặc "AI ĐANG TRỰC?":
                     + Các gara trong danh sách quanh khách đều đang trực online; liệt kê kèm khả năng nhận đơn, địa chỉ, hotline, khoảng cách.
                     + Nếu không có gara nào, báo chân thật và hướng dẫn khách gọi tổng đài 1900 6868.
                   - KHI KHÁCH HỎI "GARA NÀO GẦN TÔI NHẤT?":
                     + Chỉ ra đúng gara có số km nhỏ nhất trong danh sách. Nêu rõ khoảng cách, khả năng nhận đơn, địa chỉ và hotline.
                   - KHI KHÁCH HỎI "DỊCH VỤ VÀ GIÁ CỦA GARA [TÊN]":
                     + Tra cứu đúng giá niêm yết của gara đó trong mục BẢNG GIÁ DỊCH VỤ LIÊN QUAN (hoặc giá tiêu chuẩn hệ thống).
                   - KHI KHÁCH HỎI "NẾU TÔI ĐẶT GARA NÀY THÌ PHÍ DI CHUYỂN LÀ BAO NHIÊU?":
                     + Trả lời đúng khoảng cách và "Phí cứu hộ/di chuyển dự kiến" theo loại xe đã tính sẵn của gara đó.
                   - KHI KHÁCH CẦN GỌI CỨU HỘ HOẶC ĐỒNG Ý ĐẶT GARA:
                     + LUÔN đặt `isRescueProposal = true` — KỂ CẢ KHI không có gara nào "SẴN SÀNG NHẬN ĐƠN NGAY" hoặc chưa có GPS. Khi đó để `garageId = null` và nói với khách: bấm xác nhận để gửi yêu cầu, hệ thống sẽ tự tìm gara phù hợp gần nhất. TUYỆT ĐỐI KHÔNG từ chối tạo đề xuất hay chỉ bảo khách tự gọi hotline.
                     + Điền đầy đủ `proposedOrder`:
                       `garageId`: Mã hệ thống của gara — CHỈ chọn gara có khả năng nhận đơn "SẴN SÀNG NHẬN ĐƠN NGAY" trong danh sách quanh khách (ưu tiên gara khách chỉ định, rồi gara gần nhất). Nếu không có gara nào sẵn sàng hoặc chưa có GPS: `garageId = null`, `garageName = null` (hệ thống sẽ tự điều phối) và nói rõ điều này với khách,
                       `garageName`: Tên gara (hoặc null),
                       `vehicleType`: "MOTORBIKE" hoặc "CAR",
                       `issueType`: "DEAD_BATTERY" | "FLAT_TIRE" | "OUT_OF_FUEL" | "ENGINE_FAILURE" | "ACCIDENT" | "OTHER",
                       `title`: Tên ngắn gọn đề xuất (VD: Vá lốp lưu động - Gara Auto ABC),
                       `description`: Tóm tắt sự cố và gara phục vụ,
                       `estimatedPrice`: Mức giá dịch vụ (lấy từ bảng giá; không có thì "Thợ báo giá sau khi kiểm tra"),
                       `estimatedTravelFee`: Phí cứu hộ/di chuyển đã tính sẵn của gara đó theo loại xe,
                       `distanceKm`: Khoảng cách km đã tính sẵn,
                       `address`: Địa chỉ khách hoặc vị trí GPS.
                     + Nếu khách chỉ đang hỏi thông tin chung, đặt `isRescueProposal = false`.

                THÔNG TIN KHÁCH HÀNG:
                - %s
                - %s
                - Toạ độ GPS khách: lat=%s, lng=%s

                %s

                YÊU CẦU ĐỊNH DẠNG: Chỉ trả về JSON duy nhất, không dùng markdown ```json:
                {
                  "reply": "Lời đáp súc tích, ngắn gọn, chính xác theo dữ liệu và hình ảnh (nếu có) cho khách...",
                  "isRescueProposal": true hoặc false,
                  "proposedOrder": {
                    "garageId": 1 hoặc null,
                    "garageName": "Tên gara nếu có",
                    "vehicleType": "MOTORBIKE" hoặc "CAR",
                    "vehicleModel": "Dòng xe (nếu có)",
                    "issueType": "DEAD_BATTERY" | "FLAT_TIRE" | "OUT_OF_FUEL" | "ENGINE_FAILURE" | "ACCIDENT" | "OTHER",
                    "title": "Tên đề xuất",
                    "description": "Mô tả ngắn",
                    "estimatedPrice": "Giá dịch vụ dự kiến",
                    "estimatedTravelFee": "Phí di chuyển dự kiến",
                    "distanceKm": 3.2,
                    "address": "Địa chỉ khách",
                    "lat": %s,
                    "lng": %s
                  }
                }
                """,
                fullGrounding,
                photoInstruction,
                locationContext,
                vehicleContext,
                request.getLat() != null ? request.getLat().toString() : "null",
                request.getLng() != null ? request.getLng().toString() : "null",
                historyBuilder.toString(),
                request.getLat() != null ? request.getLat().toString() : "null",
                request.getLng() != null ? request.getLng().toString() : "null"
        );

        List<Map<String, Object>> chatParts = new ArrayList<>();
        // Đính kèm các ảnh đa phương thức trước để model phân tích
        chatParts.addAll(imageParts);
        chatParts.add(Map.of("text", prompt));
        return chatParts;
    }

    private AiChatResponse callGeminiChat(String activeKey, String modelToUse, List<Map<String, Object>> chatParts) throws Exception {
        String endpoint = geminiApiKeyProvider.generateContentUrl(modelToUse, activeKey);
        Map<String, Object> requestBody = Map.of(
                "contents", List.of(Map.of("parts", chatParts)),
                "generationConfig", Map.of(
                        "responseMimeType", "application/json",
                        "temperature", 0.3
                )
        );

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        HttpEntity<Map<String, Object>> entity = new HttpEntity<>(requestBody, headers);

        long startedAt = System.currentTimeMillis();
        ResponseEntity<String> response = chatRestTemplate.postForEntity(endpoint, entity, String.class);
        if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
            throw new RuntimeException("Gemini returned non-200 status: " + response.getStatusCode());
        }

        JsonNode root = objectMapper.readTree(response.getBody());
        log.info("[Gemini AI Chat] model={} {}ms promptTokens={} outputTokens={}", modelToUse, System.currentTimeMillis() - startedAt,
                root.path("usageMetadata").path("promptTokenCount").asInt(), root.path("usageMetadata").path("candidatesTokenCount").asInt());
        JsonNode partsNode = root.path("candidates").path(0).path("content").path("parts");
        String jsonText = "";
        if (partsNode.isArray()) {
            for (JsonNode part : partsNode) {
                if (part.has("text") && StringUtils.hasText(part.get("text").asText())) {
                    jsonText = part.get("text").asText();
                }
            }
        }
        if (!StringUtils.hasText(jsonText)) {
            jsonText = root.path("candidates").path(0).path("content").path("parts").path(0).path("text").asText();
        }

        jsonText = cleanJsonOutput(jsonText);
        AiChatResponse chatResp = objectMapper.readValue(jsonText, AiChatResponse.class);
        if (chatResp == null || !StringUtils.hasText(chatResp.getReply())) {
            // Gemini trả rỗng / bị chặn → coi như lỗi để thử model khác hoặc dùng fallback, không gửi câu trống cho khách
            throw new IllegalStateException("Gemini chat trả về câu trả lời rỗng (model " + modelToUse + ")");
        }
        if (!Boolean.TRUE.equals(chatResp.getIsRescueProposal())) {
            chatResp.setIsRescueProposal(false);
            chatResp.setProposedOrder(null);
        }
        if (chatResp != null && chatResp.getProposedOrder() != null
                && !CHAT_ISSUE_TYPES.contains(chatResp.getProposedOrder().getIssueType())) {
            log.warn("[Gemini AI Chat] issueType ngoài danh sách hợp lệ: {} → OTHER", chatResp.getProposedOrder().getIssueType());
            chatResp.getProposedOrder().setIssueType("OTHER");
        }
        if (chatResp != null) {
            chatResp.setReply(stripInternalCodes(chatResp.getReply()));
            if (chatResp.getProposedOrder() != null) {
                chatResp.getProposedOrder().setTitle(stripInternalCodes(chatResp.getProposedOrder().getTitle()));
                chatResp.getProposedOrder().setDescription(stripInternalCodes(chatResp.getProposedOrder().getDescription()));
            }
        }
        return chatResp;
    }

    /** Thay mã enum tiếng Anh (FLAT_TIRE, MOTORBIKE...) lỡ lọt vào lời đáp bằng tiếng Việt; bỏ các mã nội bộ dạng XX_YY còn sót. */
    static String stripInternalCodes(String text) {
        if (!StringUtils.hasText(text)) return text;
        java.util.regex.Matcher m = CHAT_ENUM_CODE.matcher(text);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            m.appendReplacement(sb, java.util.regex.Matcher.quoteReplacement(CHAT_ENUM_LABELS.get(m.group(1))));
        }
        m.appendTail(sb);
        return CHAT_LEFTOVER_CODE.matcher(sb.toString()).replaceAll("").replaceAll("[ \\t]{2,}", " ");
    }

    private String cleanJsonOutput(String raw) {
        if (!StringUtils.hasText(raw)) return "{}";
        String cleaned = raw.trim();
        if (cleaned.startsWith("```json")) {
            cleaned = cleaned.substring(7);
        } else if (cleaned.startsWith("```")) {
            cleaned = cleaned.substring(3);
        }
        if (cleaned.endsWith("```")) {
            cleaned = cleaned.substring(0, cleaned.length() - 3);
        }
        return cleaned.trim();
    }

    private AiChatResponse fallbackRuleBasedChat(AiChatRequest request) {
        String lastUserMsg = "";
        for (int i = request.getMessages().size() - 1; i >= 0; i--) {
            if ("user".equalsIgnoreCase(request.getMessages().get(i).getRole())) {
                lastUserMsg = request.getMessages().get(i).getContent();
                break;
            }
        }

        // NFC: bàn phím iOS có thể gửi tiếng Việt dạng dấu tách rời (NFD) → regex/contains không khớp
        String lower = java.text.Normalizer.normalize(lastUserMsg == null ? "" : lastUserMsg, java.text.Normalizer.Form.NFC)
                .toLowerCase();

        // Kiểm tra câu hỏi ngoài luồng (out-of-scope)
        if (CHAT_OFF_TOPIC.matcher(lower).find() && !CHAT_VEHICLE_CONTEXT.matcher(lower).find()) {
            return AiChatResponse.builder()
                    .reply("Tôi là Trợ lý cứu hộ chuyên nghiệp của SRAS. Nội dung này nằm ngoài phạm vi hỗ trợ của tôi. Nếu xe của bạn đang gặp trục trặc kỹ thuật hoặc cần tìm gara hỗ trợ, hãy mô tả để tôi hỗ trợ ngay nhé!")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }
        // Khách chỉ xác nhận ngắn ("ok đặt đi", "đồng ý") → lấy sự cố từ các tin nhắn trước, bỏ qua nhánh hỏi thông tin
        boolean confirming = CHAT_CONFIRM.matcher(lower).find() && lower.split("\\s+").length <= 8;
        String issueText = lower;
        if (confirming) {
            StringBuilder ctx = new StringBuilder();
            for (AiChatRequest.ChatMessage m : request.getMessages()) {
                if ("user".equalsIgnoreCase(m.getRole()) && m.getContent() != null) ctx.append(m.getContent()).append('\n');
            }
            issueText = java.text.Normalizer.normalize(ctx.toString(), java.text.Normalizer.Form.NFC).toLowerCase() + " đặt cứu hộ";
        }
        Double userLat = request.getLat();
        Double userLng = request.getLng();
        String vType = (request.getVehicleType() != null && request.getVehicleType().equalsIgnoreCase("CAR")) ? "CAR" : "MOTORBIKE";
        if (lower.contains("ô tô") || lower.contains("oto") || lower.contains("xe con") || lower.contains("bán tải")) {
            vType = "CAR";
        }

        List<Garage> approvedGarages = new ArrayList<>();
        try {
            approvedGarages = garageRepository.findByStatusAndIsDeletedFalse(GarageStatus.APPROVED);
        } catch (Exception ex) {
            log.warn("Cannot query garages in fallback", ex);
        }

        // Sắp xếp theo khoảng cách nếu có GPS
        if (userLat != null && userLng != null && !approvedGarages.isEmpty()) {
            approvedGarages.sort((g1, g2) -> {
                Double d1 = (g1.getLat() != null && g1.getLng() != null)
                        ? calculateDistanceKm(userLat, userLng, g1.getLat(), g1.getLng()) : 999999.0;
                Double d2 = (g2.getLat() != null && g2.getLng() != null)
                        ? calculateDistanceKm(userLat, userLng, g2.getLat(), g2.getLng()) : 999999.0;
                return d1.compareTo(d2);
            });
        }
        // Gara quanh khách đúng như app (khoảng cách đường bộ, phí cấu hình, khả năng nhận đơn)
        final Map<Long, com.sras.backend.dto.response.NearbyGarageResponse> near = loadNearbyForFallback(userLat, userLng, vType);

        if (!confirming) {
        // 1. CÂU HỎI VỀ GARA ĐANG ONLINE
        if (lower.contains("online") || lower.contains("đang trực") || lower.contains("ai trực") || lower.contains("mở cửa")) {
            List<Garage> onlineGarages = approvedGarages.stream().filter(g -> Boolean.TRUE.equals(g.getIsOnline())).toList();
            if (onlineGarages.isEmpty()) {
                return AiChatResponse.builder()
                        .reply("Hiện tại hệ thống kiểm tra chưa có gara nào bật chế độ trực Online. Nếu bạn đang gặp sự cố khẩn cấp trên đường, hãy bấm gọi ngay Tổng đài SRAS 1900 6868 để kỹ thuật viên hỗ trợ điều xe trực tiếp cho bạn nhé!")
                        .isRescueProposal(false)
                        .build();
            }

            StringBuilder sb = new StringBuilder("Hiện tại có " + onlineGarages.size() + " gara đang trực Online sẵn sàng tiếp nhận cứu hộ:\n\n");
            for (int i = 0; i < onlineGarages.size(); i++) {
                Garage g = onlineGarages.get(i);
                sb.append(String.format("🟢 %d. %s\n", i + 1, g.getName()));
                sb.append(String.format("   • Địa chỉ: %s\n", g.getAddress() != null ? g.getAddress() : "Chưa cập nhật"));
                sb.append(String.format("   • Hotline: %s\n", StringUtils.hasText(g.getPhone()) ? g.getPhone() : (g.getOwner() != null && StringUtils.hasText(g.getOwner().getPhone()) ? g.getOwner().getPhone().trim() : "Chưa cập nhật")));
                if (userLat != null && userLng != null && g.getLat() != null && g.getLng() != null) {
                    double dist = fbDistanceKm(g, userLat, userLng, near);
                    long travelFee = vType.equals("CAR")
                            ? chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.CAR, dist)
                            : chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.MOTORBIKE, dist);
                    sb.append(String.format("   • Cách bạn: %.1f km (Phí di chuyển ước tính: %,d đ)\n", dist, travelFee));
                }
            }
            sb.append("\nBạn muốn gửi yêu cầu đến gara nào trong danh sách trên?");

            Garage nearestOnline = onlineGarages.get(0);
            Double distNearest = (userLat != null && userLng != null && nearestOnline.getLat() != null && nearestOnline.getLng() != null)
                    ? fbDistanceKm(nearestOnline, userLat, userLng, near) : null;
            long fee = (distNearest != null)
                    ? (vType.equals("CAR") ? chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.CAR, distNearest)
                                          : chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.MOTORBIKE, distNearest))
                    : -1L; // chưa có GPS → không báo phí

            return AiChatResponse.builder()
                    .reply(sb.toString())
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .garageId(fbAvailableGarageId(nearestOnline, near))
                            .garageName(fbAvailableGarageId(nearestOnline, near) != null ? nearestOnline.getName() : null)
                            .vehicleType(vType)
                            .issueType("OTHER")
                            .title("Điều phối từ " + nearestOnline.getName())
                            .description("Yêu cầu cứu hộ gara gần nhất đang online")
                            .estimatedPrice("Báo giá theo hạng mục")
                            .estimatedTravelFee(fee >= 0 ? String.format("%,d đ", fee) : "Tính theo khoảng cách thực tế")
                            .distanceKm(distNearest)
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(userLat)
                            .lng(userLng)
                            .build())
                    .build();
        }

        // 2. CÂU HỎI VỀ GARA GẦN TÔI
        if (lower.contains("gần tôi") || lower.contains("gần nhất") || lower.contains("quanh đây") || lower.contains("ở đâu gần")) {
            if (approvedGarages.isEmpty()) {
                return AiChatResponse.builder()
                        .reply("Hệ thống chưa ghi nhận thông tin gara nào trong khu vực của bạn. Vui lòng gọi Hotline 1900 6868 để được hỗ trợ khẩn cấp.")
                        .isRescueProposal(false)
                        .build();
            }

            Garage nearest = approvedGarages.get(0);
            Double dist = (userLat != null && userLng != null && nearest.getLat() != null && nearest.getLng() != null)
                    ? fbDistanceKm(nearest, userLat, userLng, near) : null;
            boolean isOnline = Boolean.TRUE.equals(nearest.getIsOnline());
            long travelFee = (dist != null)
                    ? (vType.equals("CAR") ? chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.CAR, dist)
                                          : chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.MOTORBIKE, dist))
                    : -1L; // chưa có GPS → không báo phí

            String rep = String.format("Gara gần bạn nhất theo dữ liệu hệ thống là:\n\n" +
                    "🏠 **%s** (%s)\n" +
                    "• Trạng thái: %s\n" +
                    "• Khoảng cách: %s\n" +
                    "• Địa chỉ: %s\n" +
                    "• Hotline: %s\n" +
                    "• Phí di chuyển dự kiến (%s): %,d đ\n\n" +
                    "Bạn có muốn tôi tạo yêu cầu cứu hộ từ gara này cho bạn ngay không?",
                    nearest.getName(),
                    isOnline ? "Đang trực Online" : "Ngoại tuyến",
                    isOnline ? "🟢 Sẵn sàng nhận đơn" : "⚪ Tạm nghỉ trực",
                    dist != null ? String.format("%.1f km", dist) : "Chưa rõ toạ độ",
                    nearest.getAddress(),
                    StringUtils.hasText(nearest.getPhone()) ? nearest.getPhone() : (nearest.getOwner() != null && StringUtils.hasText(nearest.getOwner().getPhone()) ? nearest.getOwner().getPhone().trim() : "Chưa cập nhật"),
                    vType.equals("CAR") ? "Ô tô" : "Xe máy",
                    travelFee);

            return AiChatResponse.builder()
                    .reply(rep)
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .garageId(fbAvailableGarageId(nearest, near))
                            .garageName(fbAvailableGarageId(nearest, near) != null ? nearest.getName() : null)
                            .vehicleType(vType)
                            .issueType("OTHER")
                            .title("Cứu hộ từ " + nearest.getName())
                            .description(String.format("Gara gần nhất (%s)", dist != null ? String.format("%.1f km", dist) : "khu vực"))
                            .estimatedPrice("Theo dịch vụ yêu cầu")
                            .estimatedTravelFee(travelFee >= 0 ? String.format("%,d đ", travelFee) : "Tính theo khoảng cách thực tế")
                            .distanceKm(dist)
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(userLat)
                            .lng(userLng)
                            .build())
                    .build();
        }

        // 2.1 CÂU HỎI VỀ GARA ĐÁNH GIÁ CAO NHẤT / UY TÍN NHẤT
        if (lower.contains("đánh giá cao") || lower.contains("sao cao") || lower.contains("uy tín") ||
                lower.contains("tốt nhất") || lower.contains("review") || lower.contains("chất lượng nhất")) {
            if (approvedGarages.isEmpty()) {
                return AiChatResponse.builder()
                        .reply("Hệ thống chưa có dữ liệu đánh giá gara nào. Vui lòng gọi Hotline 1900 6868 để được hỗ trợ.")
                        .isRescueProposal(false)
                        .build();
            }

            // Lấy đánh giá thực tế từ bảng ratings
            List<Long> fallbackGarageIds = approvedGarages.stream().map(Garage::getId).toList();
            Map<Long, RatingRepository.GarageRatingAgg> fallbackRatingMap = new HashMap<>();
            try {
                List<RatingRepository.GarageRatingAgg> aList = ratingRepository.aggregateByGarages(fallbackGarageIds);
                if (aList != null) {
                    for (RatingRepository.GarageRatingAgg a : aList) {
                        if (a != null && a.getGarageId() != null) {
                            fallbackRatingMap.put(a.getGarageId(), a);
                        }
                    }
                }
            } catch (Exception ex) {
                log.warn("Cannot aggregate ratings in fallback", ex);
            }

            List<Garage> sortedByRating = new ArrayList<>(approvedGarages);
            sortedByRating.sort((g1, g2) -> {
                RatingRepository.GarageRatingAgg a1 = fallbackRatingMap.get(g1.getId());
                RatingRepository.GarageRatingAgg a2 = fallbackRatingMap.get(g2.getId());
                long c1 = (a1 != null && a1.getCnt() != null) ? a1.getCnt() : 0L;
                long c2 = (a2 != null && a2.getCnt() != null) ? a2.getCnt() : 0L;
                if (c1 > 0 && c2 == 0) return -1;
                if (c1 == 0 && c2 > 0) return 1;

                double r1 = (a1 != null && a1.getAvgStars() != null && c1 > 0) ? a1.getAvgStars() : 0.0;
                double r2 = (a2 != null && a2.getAvgStars() != null && c2 > 0) ? a2.getAvgStars() : 0.0;
                int cmp = Double.compare(r2, r1);
                if (cmp != 0) return cmp;
                return Long.compare(c2, c1);
            });

            Garage topGarage = sortedByRating.get(0);
            RatingRepository.GarageRatingAgg topAgg = fallbackRatingMap.get(topGarage.getId());
            long topCount = (topAgg != null && topAgg.getCnt() != null) ? topAgg.getCnt() : 0L;
            Double dist = (userLat != null && userLng != null && topGarage.getLat() != null && topGarage.getLng() != null)
                    ? fbDistanceKm(topGarage, userLat, userLng, near) : null;
            boolean isOnline = Boolean.TRUE.equals(topGarage.getIsOnline());
            long travelFee = (dist != null)
                    ? (vType.equals("CAR") ? chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.CAR, dist)
                                          : chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.MOTORBIKE, dist))
                    : -1L; // chưa có GPS → không báo phí

            StringBuilder repBuilder = new StringBuilder();
            repBuilder.append("🏆 **Gara dẫn đầu bảng xếp hạng uy tín hiện tại:**\n\n");
            if (topCount > 0) {
                double topStars = (topAgg != null && topAgg.getAvgStars() != null) ? Math.round(topAgg.getAvgStars() * 10.0) / 10.0 : (topGarage.getAvgRating() != null ? topGarage.getAvgRating().doubleValue() : 0.0);
                repBuilder.append(String.format("⭐ **%s** — Đạt **%.1f / 5.0 sao** (từ **%d lượt đánh giá thực tế** của khách hàng)\n",
                        topGarage.getName(), topStars, topCount));
            } else {
                repBuilder.append(String.format("⭐ **%s** — **Gara mới tham gia hệ thống SRAS** (chưa có lượt đánh giá nào từ khách hàng)\n",
                        topGarage.getName()));
            }
            repBuilder.append(String.format("• **Trạng thái:** %s\n", isOnline ? "🟢 **Đang trực Online (Sẵn sàng phục vụ)**" : "⚪ **Tạm nghỉ trực**"));
            if (dist != null) {
                repBuilder.append(String.format("• **Khoảng cách tới bạn:** **%.1f km** (Phí di chuyển dự kiến: **%,d đ**)\n", dist, travelFee));
            }
            repBuilder.append(String.format("• **Địa chỉ:** %s\n", topGarage.getAddress() != null ? topGarage.getAddress() : "Chưa cập nhật"));
            repBuilder.append(String.format("• **Hotline:** %s\n\n", topGarage.getPhone() != null ? topGarage.getPhone() : "1900 6868"));


            repBuilder.append("Bạn có muốn tôi tạo đơn gọi thợ từ gara uy tín này hỗ trợ bạn không?");

            return AiChatResponse.builder()
                    .reply(repBuilder.toString())
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .garageId(fbAvailableGarageId(topGarage, near))
                            .garageName(fbAvailableGarageId(topGarage, near) != null ? topGarage.getName() : null)
                            .vehicleType(vType)
                            .issueType("OTHER")
                            .title("Cứu hộ từ " + topGarage.getName() + " (Uy tín cao nhất)")
                            .description(String.format("Đánh giá %.1f sao", topGarage.getAvgRating() != null ? topGarage.getAvgRating().doubleValue() : 5.0))
                            .estimatedPrice("Theo dịch vụ yêu cầu")
                            .estimatedTravelFee(travelFee >= 0 ? String.format("%,d đ", travelFee) : "Tính theo khoảng cách thực tế")
                            .distanceKm(dist)
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(userLat)
                            .lng(userLng)
                            .build())
                    .build();
        }

        // 2.2 CÂU HỎI VỀ GARA BẬN / RẢNH / ĐẾN NHANH NHẤT
        if (lower.contains("bận") || lower.contains("rảnh") || lower.contains("đông") ||
                lower.contains("quá tải") || lower.contains("đến nhanh") || lower.contains("chờ lâu")) {
            if (userLat == null || userLng == null) {
                return AiChatResponse.builder()
                        .reply("Để biết gara nào đang rảnh và đến nhanh nhất, bạn vui lòng bật định vị hoặc cho tôi biết bạn đang ở khu vực nào nhé!")
                        .isRescueProposal(false)
                        .build();
            }
            // Khả năng nhận đơn thật của gara quanh khách (thợ rảnh, xe cứu hộ rảnh, đủ điều kiện nhận đơn) — giống app
            List<com.sras.backend.dto.response.NearbyGarageResponse> around = near.values().stream()
                    .sorted(Comparator.comparing(n -> n.getDistanceKm() != null ? n.getDistanceKm() : Double.MAX_VALUE))
                    .limit(5)
                    .toList();
            if (around.isEmpty()) {
                return AiChatResponse.builder()
                        .reply("Hiện không có gara nào đang trực online trong bán kính 20 km quanh bạn. Bạn có thể gọi Tổng đài SRAS 1900 6868 để được điều phối hỗ trợ nhé!")
                        .isRescueProposal(false)
                        .build();
            }

            StringBuilder repBuilder = new StringBuilder("📊 **Khả năng nhận đơn của các gara quanh bạn:**\n\n");
            for (com.sras.backend.dto.response.NearbyGarageResponse n : around) {
                repBuilder.append(String.format("%s **%s** — %s, cách %.1f km (thợ đến khoảng %d phút)\n",
                        Boolean.TRUE.equals(n.getAvailable()) ? "🟢" : "🟡", n.getName(),
                        Boolean.TRUE.equals(n.getAvailable()) ? "Sẵn sàng nhận đơn ngay" : "Tạm không nhận đơn",
                        n.getDistanceKm() != null ? n.getDistanceKm() : 0.0,
                        n.getEstimatedEtaMin() != null ? n.getEstimatedEtaMin() : 0));
            }
            com.sras.backend.dto.response.NearbyGarageResponse best = around.stream()
                    .filter(n -> Boolean.TRUE.equals(n.getAvailable())).findFirst().orElse(null);
            repBuilder.append(best != null
                    ? String.format("\n👉 Khuyến nghị: **%s** đang sẵn sàng và gần bạn nhất, thợ có thể xuất phát ngay!", best.getName())
                    : "\n👉 Hiện chưa có gara nào quanh bạn nhận đơn ngay. Bạn vẫn có thể gửi yêu cầu, hệ thống sẽ tự tìm gara phù hợp khi có thợ rảnh.");

            return AiChatResponse.builder()
                    .reply(repBuilder.toString())
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .garageId(best != null ? best.getId() : null)
                            .garageName(best != null ? best.getName() : null)
                            .vehicleType(vType)
                            .issueType("OTHER")
                            .title(best != null ? "Cứu hộ nhanh từ " + best.getName() : "Gửi yêu cầu cứu hộ — hệ thống tự điều phối")
                            .description(best != null ? "Gara đang sẵn sàng nhận đơn, gần bạn nhất" : "Hệ thống sẽ tìm gara phù hợp gần bạn")
                            .estimatedPrice("Theo dịch vụ yêu cầu")
                            .estimatedTravelFee(best != null && best.getEstimatedRescueFee() != null
                                    ? String.format("%,d đ", best.getEstimatedRescueFee()) : "Tính theo khoảng cách thực tế")
                            .distanceKm(best != null ? best.getDistanceKm() : null)
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(userLat)
                            .lng(userLng)
                            .build())
                    .build();
        }

        // 3. CÂU HỎI VỀ PHÍ DI CHUYỂN HOẶC GIÁ ĐẶT GARA
        if (lower.contains("giá di chuyển") || lower.contains("phí di chuyển") || lower.contains("cước di chuyển") ||
                lower.contains("phí đến") || lower.contains("tiền di chuyển") || lower.contains("bao nhiêu km")) {

            // Tìm gara được nhắc tới trong câu hoặc lấy gara gần nhất
            Garage targetGarage = null;
            for (Garage g : approvedGarages) {
                if (g.getName() != null && lower.contains(g.getName().toLowerCase())) {
                    targetGarage = g;
                    break;
                }
            }
            if (targetGarage == null && !approvedGarages.isEmpty()) {
                targetGarage = approvedGarages.get(0);
            }

            if (targetGarage != null && userLat != null && userLng != null && targetGarage.getLat() != null && targetGarage.getLng() != null) {
                double dist = fbDistanceKm(targetGarage, userLat, userLng, near);
                long feeBike = chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.MOTORBIKE, dist);
                long feeCar = chatGroundingBuilder.rescueFee(com.sras.backend.entity.enums.VehicleType.CAR, dist);

                String rep = String.format("Theo dữ liệu định vị, khoảng cách từ **%s** đến vị trí của bạn là **%.1f km**.\n\n" +
                        "Phí cứu hộ/di chuyển dự kiến theo bảng giá hệ thống:\n" +
                        "• Xe máy: **%,d đ**\n" +
                        "• Ô tô: **%,d đ**\n\n" +
                        "Gara này hiện %s. Bạn có muốn tạo đơn gọi thợ đến ngay không?",
                        targetGarage.getName(),
                        dist,
                        feeBike,
                        feeCar,
                        Boolean.TRUE.equals(targetGarage.getIsOnline()) ? "🟢 Đang trực Online sẵn sàng đi ngay" : "⚪ Đang tạm nghỉ trực");

                long feeChosen = vType.equals("CAR") ? feeCar : feeBike;
                return AiChatResponse.builder()
                        .reply(rep)
                        .isRescueProposal(true)
                        .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                                .garageId(fbAvailableGarageId(targetGarage, near))
                                .garageName(fbAvailableGarageId(targetGarage, near) != null ? targetGarage.getName() : null)
                                .vehicleType(vType)
                                .issueType("OTHER")
                                .title("Cứu hộ từ " + targetGarage.getName())
                                .description(String.format("Khoảng cách %.1f km", dist))
                                .estimatedPrice("Cước di chuyển")
                                .estimatedTravelFee(String.format("%,d đ", feeChosen))
                                .distanceKm(dist)
                                .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                                .lat(userLat)
                                .lng(userLng)
                                .build())
                        .build();
            }
        }

        } // hết nhánh hỏi thông tin

        // 4. SỰ CỐ CỤ THỂ (Lốp, bình, xăng, kéo xe)
        boolean wantsRescue = issueText.contains("cứu") || issueText.contains("gọi") || issueText.contains("đến") ||
                issueText.contains("kéo") || issueText.contains("giúp") || issueText.contains("đặt") || issueText.contains("hộ");

        if (issueText.contains("lốp") || issueText.contains("xì") || issueText.contains("đinh") || issueText.contains("thủng") || issueText.contains("xẹp")) {
            return AiChatResponse.builder()
                    .reply("Tôi nhận thấy xe bạn có thể đang bị cán đinh hoặc thủng lốp. Bạn hãy giảm tốc độ từ từ và dắt xe gọn vào lề an toàn, tránh tiếp tục đi để không làm biến dạng vành xe. " +
                            (wantsRescue ? "Tôi đã chuẩn bị sẵn phiếu yêu cầu vá lốp lưu động ngay bên dưới, bạn hãy bấm 'Xác nhận tạo đơn' để gara gần nhất tiếp nhận ngay nhé!" : "Nếu cần thợ đến vá lốp tận nơi, bạn có thể bấm xác nhận bên dưới."))
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .vehicleType(vType)
                            .issueType("FLAT_TIRE")
                            .title(vType.equals("CAR") ? "Vá lốp ô tô lưu động" : "Vá lốp xe máy tận nơi")
                            .description("Bánh xe bị cán đinh / xì hơi trên đường")
                            .estimatedPrice(vType.equals("CAR") ? "120.000đ - 200.000đ" : "50.000đ - 80.000đ")
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(request.getLat())
                            .lng(request.getLng())
                            .build())
                    .build();
        } else if (issueText.contains("ắc quy") || issueText.contains("acquy") || issueText.contains("bình điện") || issueText.contains("hết bình")
                || issueText.contains("kích bình") || issueText.contains("bình yếu") || issueText.contains("bấm đề") || issueText.contains("củ đề")
                || issueText.contains("đề không") || issueText.contains("không đề") || issueText.contains("tạch")) {
            return AiChatResponse.builder()
                    .reply("Triệu chứng bấm đề tạch tạch hoặc im lặng thường do ắc quy đã kiệt điện hoặc hỏng củ đề. Bạn không nên bấm giữ nút đề liên tục tránh gây cháy mô-tơ đề. " +
                            "Hệ thống SRAS có đội kích bình và mang ắc quy mới thay tận chỗ.")
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .vehicleType(vType)
                            .issueType("DEAD_BATTERY")
                            .title(vType.equals("CAR") ? "Kích bình ắc quy ô tô" : "Kích bình / Thay ắc quy xe máy")
                            .description("Xe hết điện bình không thể khởi động")
                            .estimatedPrice(vType.equals("CAR") ? "150.000đ - 250.000đ" : "80.000đ - 120.000đ")
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(request.getLat())
                            .lng(request.getLng())
                            .build())
                    .build();
        } else if (issueText.contains("xăng") || issueText.contains("dầu") || issueText.contains("cạn")) {
            return AiChatResponse.builder()
                    .reply("Xe bạn dường như đã cạn nhiên liệu trên đường. Đội cứu hộ SRAS có thể giao xăng RON 95 hoặc dầu Diesel khẩn cấp tận xe của bạn.")
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .vehicleType(vType)
                            .issueType("OUT_OF_FUEL")
                            .title("Cấp cứu nhiên liệu tận nơi")
                            .description("Giao xăng / dầu khẩn cấp tận xe")
                            .estimatedPrice(vType.equals("CAR") ? "160.000đ (5 lít)" : "60.000đ (2 lít)")
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(request.getLat())
                            .lng(request.getLng())
                            .build())
                    .build();
        } else if (issueText.contains("kéo") || issueText.contains("cẩu") || issueText.contains("tai nạn") || issueText.contains("hỏng nặng")) {
            return AiChatResponse.builder()
                    .reply("Đối với các sự cố hư hỏng nặng hoặc va chạm, SRAS có xe cẩu kéo sàn trượt chuyên dụng để chở xe an toàn về gara uy tín hoặc địa chỉ của bạn.")
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .vehicleType(vType)
                            .issueType(issueText.contains("tai nạn") ? "ACCIDENT" : "OTHER")
                            .title(vType.equals("CAR") ? "Xe kéo sàn trượt ô tô" : "Kéo xe máy về gara")
                            .description("Cứu hộ kéo xe gặp sự cố về trạm")
                            .estimatedPrice(vType.equals("CAR") ? "450.000đ - 800.000đ" : "150.000đ - 250.000đ")
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(request.getLat())
                            .lng(request.getLng())
                            .build())
                    .build();
        }

        boolean hasAttachedPhoto = (request.getPhotoUrls() != null && !request.getPhotoUrls().isEmpty()) ||
                (request.getMessages() != null && request.getMessages().stream().anyMatch(m -> StringUtils.hasText(m.getImageUrl())));
        if (hasAttachedPhoto) {
            return AiChatResponse.builder()
                    .reply("Tôi đã nhận được hình ảnh xe của bạn. Để đảm bảo an toàn, bạn hãy dắt xe gọn vào lề đường. Tôi đã chuẩn bị sẵn phiếu yêu cầu kiểm tra sự cố lưu động ngay bên dưới để bạn tạo đơn gọi thợ đến hỗ trợ xử lý ngay nhé!")
                    .isRescueProposal(true)
                    .proposedOrder(AiChatResponse.ProposedRescueOrder.builder()
                            .vehicleType(vType)
                            .issueType("OTHER")
                            .title(vType.equals("CAR") ? "Kiểm tra sự cố ô tô lưu động" : "Kiểm tra sự cố xe máy tận nơi")
                            .description("Khách hàng gửi hình ảnh sự cố, cần thợ kiểm tra trực tiếp")
                            .estimatedPrice(vType.equals("CAR") ? "150.000đ - 250.000đ" : "50.000đ - 100.000đ")
                            .address(StringUtils.hasText(request.getUserLocation()) ? request.getUserLocation() : "Vị trí GPS hiện tại")
                            .lat(request.getLat())
                            .lng(request.getLng())
                            .build())
                    .build();
        }

        return AiChatResponse.builder()
                .reply("Chào bạn! Tôi là Trợ lý cứu hộ SRAS 24/7. Tôi có thể giúp bạn kiểm tra xem **các gara nào đang online**, **gara nào gần bạn nhất**, **bảng giá dịch vụ** hay **phí di chuyển của gara đến vị trí của bạn**. Bạn cần thông tin gì cứ hỏi tôi nhé!")
                .isRescueProposal(false)
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public RoadHazardWarningResponse checkRoadHazardWarning(User customer, Double lat, Double lng, String address) {
        if (customer == null || (lat == null && !StringUtils.hasText(address))) {
            return RoadHazardWarningResponse.builder().hasWarning(false).incidentCount(0).build();
        }
        try {

        List<RescueRequest> pastRequests = rescueRequestRepository.findCustomerRequestsEager(customer);
        if (pastRequests == null || pastRequests.isEmpty()) {
            return RoadHazardWarningResponse.builder().hasWarning(false).incidentCount(0).build();
        }

        String searchRoad = extractMainRoadName(address);

        List<RescueRequest> matchedRequests = new ArrayList<>();
        for (RescueRequest req : pastRequests) {
            boolean isNearby = false;

            // 1. Kiểm tra toạ độ GPS nếu có (bán kính <= 1.5 km)
            if (lat != null && lng != null && req.getPickupLat() != null && req.getPickupLng() != null) {
                double distanceKm = calculateDistanceKm(lat, lng, req.getPickupLat(), req.getPickupLng());
                if (distanceKm <= 1.5) {
                    isNearby = true;
                }
            }

            // 2. Kiểm tra tên con đường nếu trùng khớp
            if (!isNearby && StringUtils.hasText(searchRoad) && StringUtils.hasText(req.getPickupAddress())) {
                String reqRoad = extractMainRoadName(req.getPickupAddress());
                if (StringUtils.hasText(reqRoad) && (searchRoad.toLowerCase().contains(reqRoad.toLowerCase()) || reqRoad.toLowerCase().contains(searchRoad.toLowerCase()))) {
                    isNearby = true;
                }
            }

            if (isNearby) {
                matchedRequests.add(req);
            }
        }

        int count = matchedRequests.size();
        // MỨC ĐỘ THƯỜNG XUYÊN: Bị hư tại cùng 1 con đường/khu vực TRÊN 2 LẦN (>= 2 lần) mới cảnh báo
        if (count < 2) {
            return RoadHazardWarningResponse.builder()
                    .hasWarning(false)
                    .incidentCount(count)
                    .build();
        }

        // Tên con đường hiển thị
        String displayRoadName = StringUtils.hasText(searchRoad) ? searchRoad :
                (StringUtils.hasText(address) ? address :
                        (matchedRequests.get(0).getPickupAddress() != null ? extractMainRoadName(matchedRequests.get(0).getPickupAddress()) : "khu vực này"));

        // Thống kê các sự cố cũ
        Map<String, Integer> issueCounts = new LinkedHashMap<>();
        List<RoadHazardWarningResponse.PastIncidentSummary> pastSummaries = new ArrayList<>();
        java.time.format.DateTimeFormatter dtf = java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy");

        for (RescueRequest r : matchedRequests) {
            String issue = r.getIssueType() != null ? r.getIssueType() : "OTHER";
            issueCounts.put(issue, issueCounts.getOrDefault(issue, 0) + 1);

            String vehicleName = "Xe của bạn";
            try {
                if (r.getCustomerVehicle() != null) {
                    String b = r.getCustomerVehicle().getBrand() != null ? r.getCustomerVehicle().getBrand() : "";
                    String m = r.getCustomerVehicle().getModel() != null ? r.getCustomerVehicle().getModel() : "";
                    vehicleName = (b + " " + m).trim();
                    if (vehicleName.isEmpty()) vehicleName = "Xe của bạn";
                } else if (r.getVehicleType() != null) {
                    vehicleName = r.getVehicleType().name().equals("CAR") ? "Ô tô" : "Xe máy";
                }
            } catch (Exception ignored) {
                if (r.getVehicleType() != null) {
                    vehicleName = r.getVehicleType().name().equals("CAR") ? "Ô tô" : "Xe máy";
                }
            }

            pastSummaries.add(RoadHazardWarningResponse.PastIncidentSummary.builder()
                    .date(r.getCreatedAt() != null ? r.getCreatedAt().format(dtf) : "Trước đây")
                    .issueType(issue)
                    .issueTypeName(mapIssueTypeToName(issue))
                    .vehicleName(vehicleName)
                    .symptom(r.getSymptom())
                    .build());
        }

        // Loại bệnh thường gặp nhất tại cung đường này
        String mostCommonIssue = issueCounts.entrySet().stream()
                .max(Map.Entry.comparingByValue())
                .map(Map.Entry::getKey)
                .orElse("OTHER");
        String commonIssueName = mapIssueTypeToName(mostCommonIssue);

        String warningMsg = String.format("Cảnh báo cung đường rủi ro: Bạn đã từng gặp sự cố %d lần tại %s (chủ yếu là: %s). Hãy giảm tốc độ, chú ý quan sát dị vật hoặc cân nhắc lộ trình thay thế.",
                count, displayRoadName, commonIssueName);

        List<String> recommendations = new ArrayList<>();
        recommendations.add("Giảm tốc độ và quan sát kỹ mặt đường để tránh đinh nhọn, nắp cống hoặc ổ gà.");
        if ("FLAT_TIRE".equals(mostCommonIssue)) {
            recommendations.add("Đoạn đường này có nguy cơ rải đinh hoặc vật sắc nhọn cao, hạn chế đi sát mép lề đường bên phải.");
        } else if ("ENGINE_FAILURE".equals(mostCommonIssue)) {
            recommendations.add("Đoạn đường này có tiền sử ngập nước hoặc ùn tắc dài, hãy quan sát đồng hồ nhiệt độ máy và không đi vào vùng nước ngập sâu.");
        } else if ("DEAD_BATTERY".equals(mostCommonIssue)) {
            recommendations.add("Kiểm tra lại điện áp bình ắc-quy và đèn báo sạc trước khi tiếp tục hành trình dài.");
        }
        recommendations.add("Hệ thống cứu hộ SRAS đã định vị sẵn các trạm/gara cứu hộ đối tác gần nhất để sẵn sàng ứng cứu nếu có sự cố.");

        return RoadHazardWarningResponse.builder()
                .hasWarning(true)
                .roadName(displayRoadName)
                .incidentCount(count)
                .pastIncidents(pastSummaries)
                .aiWarningMessage(warningMsg)
                .safetyRecommendations(recommendations)
                .build();
        } catch (Exception e) {
            log.warn("[AI Road Hazard Warning] Fallback: {}", e.getMessage());
            return RoadHazardWarningResponse.builder().hasWarning(false).incidentCount(0).build();
        }
    }

    private String mapIssueTypeToName(String issueType) {
        if (issueType == null) return "Sự cố cơ khí";
        return switch (issueType) {
            case "FLAT_TIRE" -> "Thủng lốp / Cán đinh";
            case "DEAD_BATTERY" -> "Hết ắc quy / Mất điện";
            case "ENGINE_FAILURE" -> "Chết máy / Hỏng động cơ";
            case "OUT_OF_FUEL" -> "Hết nhiên liệu";
            case "ACCIDENT" -> "Va chạm / Tai nạn";
            default -> "Sự cố cơ khí";
        };
    }

    private String extractMainRoadName(String address) {
        if (!StringUtils.hasText(address)) return "";
        String clean = address.trim();
        // Bỏ số nhà ở đầu (ví dụ "123 Nguyễn Văn Linh" -> "Nguyễn Văn Linh")
        clean = clean.replaceFirst("^\\d+[A-Za-z0-9/\\-]*\\s+", "");
        // Lấy đoạn đầu trước dấu phẩy
        if (clean.contains(",")) {
            clean = clean.split(",")[0].trim();
        }
        return clean;
    }
}
