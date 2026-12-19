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
        // Đọc đủ 20s vì gửi tối đa 3 ảnh base64 sang Gemini Vision cần nhiều thời gian hơn text thuần
        return createRestTemplate(20000);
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
    // Tin nhắn có nhắc tới xe / sự cố / chính sách & tính năng hệ thống SRAS thì không coi là ngoài phạm vi
    private static final java.util.regex.Pattern CHAT_VEHICLE_CONTEXT = java.util.regex.Pattern.compile(
            "(?<![\\p{L}\\p{N}])(xe|ô tô|oto|lốp|săm|gara|garage|cứu hộ|động cơ|ắc quy|acquy|xăng|dầu|nhớt|phanh|thợ"
                    + "|sửa|hỏng|chết máy|nổ máy|khởi động|sras|đặt cọc|cọc|bom đơn|boom đơn|hủy đơn|huỷ đơn|báo giá"
                    + "|kéo xe|cẩu xe|phụ phí|phụ thu|ban đêm|giờ đêm|lễ tết|ngày lễ|thanh toán|chuyển khoản|payos|vietqr"
                    + "|tiền mặt|gọi miễn phí|voip|khiếu nại|giải trình|đối tác|chiết khấu|hoa hồng|ví tín dụng|bậc cước|cước)(?![\\p{L}\\p{N}])");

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
        if (isElectricVehicle(vehicleModel, symptom) || lower.contains("điện") || lower.contains("xe dien") || lower.contains("o to dien") || lower.contains("xe may dien")
                || lower.contains("electric") || lower.contains(" ev") || lower.contains("-ev") || lower.contains("ev ") || lower.equals("ev")
                || ("MOTORBIKE".equalsIgnoreCase(vehicleType) && lower.contains("vinfast"))
                || (lower.contains("vinfast") && (lower.contains("vf") || lower.contains("e34") || lower.contains("klara") || lower.contains("feliz") || lower.contains("theon") || lower.contains("vento") || lower.contains("evo") || lower.contains("impes") || lower.contains("impres") || lower.contains("ludo") || lower.contains("tempest") || lower.contains("drgnfly") || lower.contains("motio") || lower.contains("minio") || lower.contains("limo green") || lower.contains("nerio") || lower.contains("vero")))
                || lower.contains("vf3") || lower.contains("vf 3") || lower.contains("vf5") || lower.contains("vf 5")
                || lower.contains("vf6") || lower.contains("vf 6") || lower.contains("vf7") || lower.contains("vf 7")
                || lower.contains("vf8") || lower.contains("vf 8") || lower.contains("vf9") || lower.contains("vf 9")
                || lower.contains("vfe34") || lower.contains("vf e34")
                || lower.contains("klara") || lower.contains("feliz") || lower.contains("theon") || lower.contains("vento")
                || lower.contains("evo200") || lower.contains("evo 200") || lower.contains("impes") || lower.contains("ludo") || lower.contains("tempest") || lower.contains("motio")
                || lower.contains("dat bike") || lower.contains("datbike") || lower.contains("weaver") || lower.contains("quantum")
                || lower.contains("yadea") || lower.contains("pega") || lower.contains("dibao") || lower.contains("selex") || lower.contains("dkbike") || lower.contains("espero")
                || lower.contains("osakar") || lower.contains("detech") || lower.contains("nijia") || lower.contains("anbico") || lower.contains("tailg") || lower.contains("before all")
                || lower.contains("icon e") || lower.contains("cuv e") || lower.contains("neo's")
                || lower.contains("tesla") || lower.contains("byd") || lower.contains("wuling") || lower.contains("ioniq") || lower.contains("taycan") || lower.contains("ev6") || lower.contains("eqs") || lower.contains("eqe")) {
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

    /**
     * Nhận diện phân khúc xe máy cụ thể từ tên/dòng xe khách chọn:
     * ELECTRIC_BIKE (xe máy điện), SCOOTER (xe tay ga), CLUTCH (xe tay côn), UNDERBONE (xe số),
     * hoặc null nếu khách chỉ chọn chung chung "Xe máy" mà chưa khai tên dòng xe.
     */
    private String detectMotorbikeSubtype(String vehicleType, String vehicleModel, EngineEnergyType energyType) {
        if (!"MOTORBIKE".equalsIgnoreCase(vehicleType)) {
            return null;
        }
        if (energyType == EngineEnergyType.ELECTRIC) {
            return "ELECTRIC_BIKE";
        }
        String lower = vehicleModel != null ? vehicleModel.toLowerCase().trim() : "";
        if (lower.isEmpty() || lower.equals("xe máy") || lower.equals("xe may") || lower.equals("xe máy phổ thông")) {
            return null;
        }
        if (lower.contains("tay ga") || lower.contains("xe ga") || lower.contains("scooter")
                || lower.contains("lead") || lower.contains("vision") || lower.contains("air blade") || lower.contains("airblade")
                || lower.contains("ab125") || lower.contains("ab 125") || lower.contains("ab150") || lower.contains("ab 150") || lower.contains("ab160") || lower.contains("ab 160")
                || lower.contains("sh ") || lower.equals("sh") || lower.contains(" sh") || lower.contains("sh125") || lower.contains("sh150") || lower.contains("sh160") || lower.contains("sh350") || lower.contains("sh mode")
                || lower.contains("vario") || lower.contains("click") || lower.contains("nvx")
                || lower.contains("grande") || lower.contains("janus") || lower.contains("latte")
                || lower.contains("vespa") || lower.contains("piaggio") || lower.contains("liberty") || lower.contains("sprint") || lower.contains("primavera") || lower.contains("zip")
                || lower.contains("attila") || lower.contains("pcx") || lower.contains("adv") || lower.contains("freego")
                || lower.contains("nozza") || lower.contains("nouvo") || lower.contains("hayate") || lower.contains("address")
                || lower.contains("medley") || lower.contains("stylo") || lower.contains("giorno")) {
            return "SCOOTER";
        }
        if (lower.contains("tay côn") || lower.contains("côn tay") || lower.contains("xe côn") || lower.contains("clutch")
                || lower.contains("exciter") || lower.contains("winner") || lower.contains("raider")
                || lower.contains("sonic") || lower.contains("satria") || lower.contains("cbr")
                || lower.contains("r15") || lower.contains("mt-15") || lower.contains("gsx") || lower.contains("cb150")) {
            return "CLUTCH";
        }
        if (lower.contains("xe số") || lower.contains("xe so") || lower.contains("số phổ thông") || lower.contains("underbone")
                || lower.contains("wave") || lower.contains("dream") || lower.contains("sirius")
                || lower.contains("future") || lower.contains("jupiter") || lower.contains("blade")
                || lower.contains("axelo") || lower.contains("viva") || lower.contains("elegant")
                || lower.contains("cub") || lower.contains("xe cup") || lower.contains("rsx") || lower.contains("alpha")
                || lower.contains("angel") || lower.contains("angela") || lower.contains("galaxy") || lower.contains("taurus")
                || lower.contains("revo") || lower.contains("smash") || lower.contains("pg-1") || lower.contains("pg1")) {
            return "UNDERBONE";
        }
        return null;
    }

    private String detectVehicleSubtypeDescription(String vehicleType, String vehicleModel, EngineEnergyType energyType) {
        if (energyType == EngineEnergyType.ELECTRIC) {
            return "CAR".equalsIgnoreCase(vehicleType) ? "Ô TÔ ĐIỆN (EV - PIN CAO ÁP & ĐỘNG CƠ ĐIỆN)" : "XE MÁY ĐIỆN (PIN/ẮC QUY ĐỘNG LỰC & MÔ-TƠ ĐIỆN)";
        }
        if (energyType == EngineEnergyType.DIESEL) {
            return "Ô TÔ MÁY DẦU (DIESEL ENGINE - NÉN NỔ / KIM PHUN DẦU COMMON RAIL)";
        }
        if ("CAR".equalsIgnoreCase(vehicleType)) {
            return "Ô TÔ MÁY XĂNG (GASOLINE ENGINE - ĐÁNH LỬA BUGI / PHUN XĂNG ĐIỆN TỬ)";
        }
        String motorbikeSubtype = detectMotorbikeSubtype(vehicleType, vehicleModel, energyType);
        if ("SCOOTER".equals(motorbikeSubtype)) {
            return "XE MÁY TAY GA (SCOOTER - DÂY CUROA / BỘ NỒI CVT / DẦU LÁP)";
        }
        if ("CLUTCH".equals(motorbikeSubtype)) {
            return "XE MÁY TAY CÔN (CLUTCH MOTORBIKE - LY HỢP NỒI CÔN TAY / HỘP SỐ MÓC / XÍCH TẢI)";
        }
        if ("UNDERBONE".equals(motorbikeSubtype)) {
            return "XE MÁY SỐ PHỔ THÔNG (UNDERBONE - CÔN TỰ ĐỘNG / HỘP SỐ TRÒN / XÍCH TẢI)";
        }
        return "XE MÁY PHỔ THÔNG (CHƯA RÕ PHÂN KHÚC XE SỐ HAY XE TAY GA)";
    }

    /**
     * Xác định nhóm năng lượng bắt buộc khớp với xe khách đã chọn:
     * "ELECTRIC" (xe điện), "FUEL" (xe xăng/dầu động cơ đốt trong), hoặc null nếu khách chưa chọn/khai rõ dòng xe.
     */
    private String detectEnforcedEnergyType(boolean hasExplicitSelection, String explicitFuelType, String vehicleModel, EngineEnergyType energyType) {
        if (StringUtils.hasText(explicitFuelType)) {
            return energyType == EngineEnergyType.ELECTRIC ? "ELECTRIC" : "FUEL";
        }
        if (!hasExplicitSelection) {
            return null;
        }
        if (energyType == EngineEnergyType.ELECTRIC) {
            return "ELECTRIC";
        }
        String lower = vehicleModel != null ? vehicleModel.toLowerCase().trim() : "";
        if (lower.isEmpty()) {
            return null;
        }
        // Nếu khách chỉ gõ mỗi tên hãng có bán cả xe xăng lẫn xe điện mà không ghi dòng xe cụ thể → chưa ép buộc
        if (lower.equals("vinfast") || lower.equals("hyundai") || lower.equals("kia")
                || lower.equals("mercedes") || lower.equals("mercedes-benz") || lower.equals("bmw")
                || lower.equals("mg") || lower.equals("volvo") || lower.equals("porsche") || lower.equals("audi")) {
            return null;
        }
        return "FUEL";
    }

    /**
     * Tự kiểm tra từ khóa rõ ràng về xe điện / xe xăng trong mô tả (chữ hoặc voice đã chuyển thành chữ)
     * để bảo vệ lớp 2, không phụ thuộc 100% vào LLM.
     * Truyền thêm selectedEnergyType để bắt đúng trường hợp tự mâu thuẫn trong cùng 1 câu
     * (vd: chọn Xe máy điện nhưng viết "Xe máy điện bị hết xăng, đề không nổ").
     */
    // Khách đi xe điện hay nói theo thói quen "hết xăng" / "đổ xăng" khi xe hết pin
    private static final java.util.regex.Pattern EV_OUT_OF_FUEL_PHRASES = java.util.regex.Pattern.compile(
            "hết xăng|het xang|cạn xăng|can xang|đổ xăng|do xang|tiếp xăng|tiep xang");

    private String detectSymptomEnergyFromText(String symptom, String selectedEnergyType) {
        if (!StringUtils.hasText(symptom)) {
            return "NOT_MENTIONED";
        }
        String lower = symptom.toLowerCase().trim();
        // Bỏ qua trường hợp nhắc tới xe người khác gây va chạm (vd: "bị xe điện tông/quẹt")
        boolean mentionsElectricOther = lower.contains("bị xe điện") || lower.contains("bi xe dien")
                || lower.contains("xe điện đâm") || lower.contains("xe điện tông") || lower.contains("xe điện quẹt");
        boolean mentionsFuelOther = lower.contains("bị xe xăng") || lower.contains("bi xe xang");
        boolean negatesElectric = lower.contains("không phải xe điện") || lower.contains("khong phai xe dien")
                || lower.contains("ko phải xe điện") || lower.contains("ko phai xe dien");
        boolean negatesFuel = lower.contains("không dùng xăng") || lower.contains("không phải xe xăng")
                || lower.contains("không chạy xăng") || lower.contains("ko chạy xăng");

        boolean isSmartkeyBattery = (lower.contains("chìa khóa") || lower.contains("chia khoa")
                || lower.contains("smartkey") || lower.contains("smart key") || lower.contains("remote") || lower.contains("điều khiển"))
                && (lower.contains("hết pin") || lower.contains("het pin") || lower.contains("yếu pin"));

        boolean hasElectricSignal = !mentionsElectricOther && !negatesElectric && (
                lower.contains("xe điện") || lower.contains("xe dien")
                || lower.contains("ô tô điện") || lower.contains("o to dien")
                || lower.contains("xe máy điện") || lower.contains("xe may dien")
                || lower.contains("pin cao áp") || lower.contains("pin cao ap")
                || lower.contains("pin động lực") || lower.contains("pin xe điện")
                || lower.contains("trạm sạc") || lower.contains("tram sac")
                || lower.contains("cổng sạc") || lower.contains("cong sac")
                || lower.contains("cắm sạc") || lower.contains("cam sac")
                || lower.contains("sạc không vào") || lower.contains("sac khong vao")
                || lower.contains("sạc pin") || lower.contains("sac pin")
                || lower.contains("báo lỗi pin") || lower.contains("lỗi pin")
                || lower.contains("ic điều tốc") || lower.contains("bộ điều tốc")
                || lower.contains("vinfast vf") || lower.contains("vf3") || lower.contains("vf 3")
                || lower.contains("vf5") || lower.contains("vf 5") || lower.contains("vf6") || lower.contains("vf 6")
                || lower.contains("vf7") || lower.contains("vf 7") || lower.contains("vf8") || lower.contains("vf 8")
                || lower.contains("vf9") || lower.contains("vf 9") || lower.contains("vfe34") || lower.contains("vf e34")
                || lower.contains("klara") || lower.contains("feliz") || lower.contains("theon") || lower.contains("vento")
                || lower.contains("evo200") || lower.contains("evo 200") || lower.contains("dat bike") || lower.contains("datbike")
                || lower.contains("yadea") || lower.contains("pega") || lower.contains("dibao") || lower.contains("selex")
                || lower.contains("tesla") || lower.contains("byd") || lower.contains("wuling")
                || (!isSmartkeyBattery && (lower.contains("hết pin") || lower.contains("het pin") || lower.contains("cạn pin") || lower.contains("can pin")))
        );

        boolean mentionsGasStation = lower.contains("cây xăng") || lower.contains("cay xang")
                || lower.contains("trạm xăng") || lower.contains("tram xang")
                || lower.contains("tiệm xăng") || lower.contains("tiem xang");
        String lowerWithoutGasStation = mentionsGasStation
                ? lower.replace("cây xăng", "").replace("cay xang", "")
                        .replace("trạm xăng", "").replace("tram xang", "")
                        .replace("tiệm xăng", "").replace("tiem xang", "")
                : lower;

        // Xe điện + "hết xăng": hiểu là hết pin (applyVehicleConstraints đổi nhãn), không coi là mô tả xe xăng.
        // Vẫn bắt khi mô tả nói rõ xe xăng / bugi / nhớt...
        if ("ELECTRIC".equals(selectedEnergyType)) {
            lower = EV_OUT_OF_FUEL_PHRASES.matcher(lower).replaceAll(" ");
            lowerWithoutGasStation = EV_OUT_OF_FUEL_PHRASES.matcher(lowerWithoutGasStation).replaceAll(" ");
        }
        boolean hasFuelSignal = !mentionsFuelOther && !negatesFuel && (
                lower.contains("xe xăng") || lower.contains("xe xang")
                || lower.contains("ô tô xăng") || lower.contains("o to xang")
                || lower.contains("xe máy xăng") || lower.contains("xe may xang")
                || lower.contains("máy xăng") || lower.contains("may xang")
                || lower.contains("xe dầu") || lower.contains("máy dầu") || lower.contains("động cơ diesel")
                || lower.contains("hết xăng") || lower.contains("het xang")
                || lower.contains("cạn xăng") || lower.contains("can xang")
                || lower.contains("kim xăng") || lower.contains("kim xang")
                || lower.contains("tiếp xăng") || lower.contains("đổ xăng") || lower.contains("do xang")
                || lower.contains("chảy xăng") || lower.contains("rò xăng") || lower.contains("mùi xăng")
                || lower.contains("bình xăng") || lower.contains("kim phun xăng") || lower.contains("lọc xăng")
                || lower.contains("chế hòa khí") || lower.contains("bugi") || lower.contains("bu-gi")
                || lower.contains("dây curoa") || lower.contains("day curoa")
                || lower.contains("nhông sên dĩa") || lower.contains("tuột xích") || lower.contains("đứt xích")
                || lower.contains("pô xe ra khói") || lower.contains("ống xả") || lower.contains("chảy nhớt") || lower.contains("bể nhớt")
                || lowerWithoutGasStation.contains("xăng")
        );

        // Nếu khách đang chọn XE ĐIỆN mà mô tả nhắc tới xe xăng/bugi/nhớt/curoa/xích → CHẮC CHẮN là FUEL (không hợp lệ cho xe điện!)
        if ("ELECTRIC".equals(selectedEnergyType) && hasFuelSignal) {
            return "FUEL";
        }
        // Nếu khách đang chọn XE XĂNG mà mô tả nhắc tới pin xe điện / trạm sạc / xe điện → CHẮC CHẮN là ELECTRIC (không hợp lệ cho xe xăng!)
        if ("FUEL".equals(selectedEnergyType) && hasElectricSignal) {
            return "ELECTRIC";
        }
        if (hasElectricSignal && !hasFuelSignal) {
            return "ELECTRIC";
        }
        if (hasFuelSignal && !hasElectricSignal) {
            return "FUEL";
        }
        return "NOT_MENTIONED";
    }

    /**
     * Nhận diện loại phương tiện (CAR / MOTORBIKE) nhắc trong mô tả chữ/voice cho nhánh dự phòng (fallback).
     * Bỏ qua trường hợp nhắc tới xe người khác gây va chạm (vd: "xe máy bị ô tô quẹt").
     */
    private String detectSymptomVehicleTypeFromText(String symptom) {
        if (!StringUtils.hasText(symptom)) {
            return "NOT_MENTIONED";
        }
        String lower = symptom.toLowerCase().trim();
        boolean carAsOther = lower.contains("bị ô tô") || lower.contains("bi o to") || lower.contains("bị xe hơi")
                || lower.contains("bị xe tải") || lower.contains("ô tô đâm") || lower.contains("ô tô tông") || lower.contains("ô tô quẹt");
        boolean bikeAsOther = lower.contains("bị xe máy") || lower.contains("bi xe may")
                || lower.contains("xe máy đâm") || lower.contains("xe máy tông") || lower.contains("xe máy quẹt");

        boolean mentionsCar = !carAsOther && (
                lower.contains("ô tô") || lower.contains("o to") || lower.contains("xe hơi") || lower.contains("xe hoi")
                || lower.contains("xe 4 bánh") || lower.contains("4 chỗ") || lower.contains("5 chỗ") || lower.contains("7 chỗ")
                || lower.contains("bán tải") || lower.contains("vô lăng") || lower.contains("vô-lăng")
                || lower.contains("nắp capo") || lower.contains("khoang máy") || lower.contains("kính chắn gió")
                || lower.contains("vios") || lower.contains("mazda") || lower.contains("xpander") || lower.contains("accent")
                || lower.contains("morning") || lower.contains("fortuner") || lower.contains("innova") || lower.contains("camry")
                || lower.contains("city") || lower.contains("civic") || lower.contains("cr-v") || lower.contains("ranger")
                || lower.contains("vf3") || lower.contains("vf5") || lower.contains("vf6") || lower.contains("vf7")
                || lower.contains("vf8") || lower.contains("vf9") || lower.contains("vfe34") || lower.contains("tesla")
        );

        boolean mentionsMotorbike = !bikeAsOther && (
                lower.contains("xe máy") || lower.contains("xe may")
                || lower.contains("xe số") || lower.contains("xe so")
                || lower.contains("xe tay ga") || lower.contains("xe ga")
                || lower.contains("xe tay côn") || lower.contains("xe côn") || lower.contains("côn tay")
                || lower.contains("xe 2 bánh") || lower.contains("chân chống") || lower.contains("nhông sên dĩa")
                || lower.contains("dây curoa") || lower.contains("wave") || lower.contains("sirius") || lower.contains("dream")
                || lower.contains("future") || lower.contains("vision") || lower.contains("lead") || lower.contains("air blade")
                || lower.contains("airblade") || lower.contains("vario") || lower.contains("sh125") || lower.contains("sh150")
                || lower.contains("sh mode") || lower.contains("vespa") || lower.contains("exciter") || lower.contains("winner")
                || lower.contains("klara") || lower.contains("feliz") || lower.contains("evo200") || lower.contains("dat bike")
        );

        if (mentionsCar && !mentionsMotorbike) return "CAR";
        if (mentionsMotorbike && !mentionsCar) return "MOTORBIKE";
        return "NOT_MENTIONED";
    }

    /**
     * Nhận diện phân khúc xe máy (SCOOTER / UNDERBONE / CLUTCH / ELECTRIC_BIKE) nhắc trong mô tả chữ/voice cho nhánh dự phòng.
     */
    private String detectSymptomMotorbikeSubtypeFromText(String symptom) {
        if (!StringUtils.hasText(symptom)) {
            return "NOT_MENTIONED";
        }
        String lower = symptom.toLowerCase().trim();
        boolean mentionsScooter = lower.contains("tay ga") || lower.contains("xe ga") || lower.contains("scooter")
                || lower.contains("dây curoa") || lower.contains("day curoa") || lower.contains("nồi cvt") || lower.contains("dầu láp")
                || lower.contains("vision") || lower.contains("lead") || lower.contains("air blade") || lower.contains("airblade")
                || lower.contains("vario") || lower.contains("nvx") || lower.contains("grande") || lower.contains("janus")
                || lower.contains("vespa") || lower.contains("liberty") || lower.contains("pcx") || lower.contains("sh mode")
                || lower.contains("sh125") || lower.contains("sh150") || lower.contains("sh160") || lower.contains("xe sh");

        boolean mentionsUnderbone = lower.contains("xe số") || lower.contains("xe so") || lower.contains("underbone")
                || lower.contains("wave") || lower.contains("dream") || lower.contains("sirius")
                || lower.contains("future") || lower.contains("jupiter")
                || lower.replace("air blade", "").contains("blade") // "Air Blade" là xe ga, "Blade" là xe số
                || lower.contains("super cub") || lower.contains("xe cub") || lower.contains("rsx");

        boolean mentionsClutch = lower.contains("tay côn") || lower.contains("côn tay") || lower.contains("xe côn")
                || lower.contains("exciter") || lower.contains("winner") || lower.contains("raider")
                || lower.contains("sonic") || lower.contains("satria") || lower.contains("r15") || lower.contains("cbr");

        boolean mentionsElectricBike = lower.contains("xe máy điện") || lower.contains("xe may dien")
                || lower.contains("klara") || lower.contains("feliz") || lower.contains("theon") || lower.contains("vento")
                || lower.contains("evo200") || lower.contains("evo 200") || lower.contains("dat bike") || lower.contains("yadea")
                || lower.contains("pega") || lower.contains("dibao");

        int hitCount = (mentionsScooter ? 1 : 0) + (mentionsUnderbone ? 1 : 0)
                + (mentionsClutch ? 1 : 0) + (mentionsElectricBike ? 1 : 0);
        if (hitCount != 1) {
            return "NOT_MENTIONED";
        }
        if (mentionsScooter) return "SCOOTER";
        if (mentionsUnderbone) return "UNDERBONE";
        if (mentionsClutch) return "CLUTCH";
        return "ELECTRIC_BIKE";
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
        String requestedVehicleModel = StringUtils.hasText(request.getVehicleModel()) ? request.getVehicleModel().trim() : "";
        String lowerRequestedModel = requestedVehicleModel.toLowerCase();
        boolean hasExplicitCustomModel = StringUtils.hasText(requestedVehicleModel)
                && !lowerRequestedModel.equals("xe máy")
                && !lowerRequestedModel.equals("xe may")
                && !lowerRequestedModel.equals("xe máy phổ thông")
                && !lowerRequestedModel.equals("ô tô")
                && !lowerRequestedModel.equals("o to")
                && !lowerRequestedModel.equals("ô tô phổ thông");
        String vehicleModel = StringUtils.hasText(requestedVehicleModel) ? requestedVehicleModel : (vehicleType.equals("CAR") ? "Ô tô phổ thông" : "Xe máy phổ thông");
        boolean hasExplicitVehicleSelection = hasExplicitCustomModel;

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
                if (vehicle != null && (requestedVehicleType == null || vehicle.getVehicleType().name().equals(requestedVehicleType))) {
                    hasExplicitVehicleSelection = true;
                }
            }
            // Không tự lấy xe đã lưu khi khách không chọn: app đã cho chọn xe đã lưu / gõ tên xe rõ ràng,
            // tự lấy ngầm làm kết quả nhắc tới xe khách không hề nhập (vd. "Suzuki")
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
        final String finalEnforcedMotorbikeSubtype = hasExplicitVehicleSelection
                ? detectMotorbikeSubtype(finalVehicleType, finalVehicleModel, finalEnergyType)
                : null;
        final String finalEnforcedEnergyType = detectEnforcedEnergyType(
                hasExplicitVehicleSelection, request.getFuelType(), finalVehicleModel, finalEnergyType);

        // Chặn ngay ở tầng Java khi CHỈ có mô tả (không có ảnh) mà mô tả mâu thuẫn rành rành với loại nhiên liệu xe khách chọn
        // (Nếu có kèm ảnh thì để luồng phân tích ảnh chạy rồi đối chiếu tổng thể để báo đúng "Ảnh và mô tả không khớp trên 1 loại phương tiện")
        boolean hasAnyPhotoUrl = request.getPhotoUrls() != null && !request.getPhotoUrls().isEmpty();
        if (!hasAnyPhotoUrl && StringUtils.hasText(symptom) && finalEnforcedEnergyType != null) {
            String preCheckTextEnergy = detectSymptomEnergyFromText(symptom, finalEnforcedEnergyType);
            if (isOtherEnergyType(preCheckTextEnergy, finalEnforcedEnergyType)) {
                log.info("[Gemini AI] Chặn sớm lệch xăng/điện theo mô tả: khách chọn {} ({} / {}), mô tả={}",
                        finalVehicleType, finalVehicleModel, finalEnforcedEnergyType, symptom);
                return buildEnergyMismatchResponse(false, finalVehicleType, finalVehicleModel,
                        finalEnforcedEnergyType, preCheckTextEnergy,
                        "NO_PHOTO", "NOT_MENTIONED", "NOT_APPLICABLE", "NOT_MENTIONED", "NOT_APPLICABLE", preCheckTextEnergy);
            }
        }

        // Thứ tự nguồn chẩn đoán: mô hình tự train (ml-service) → Gemini (trọng tài / dự phòng) → bộ dò từ khóa
        java.util.function.Supplier<Optional<AiDiagnosisResponse>> gemini = () -> tryGemini(
                finalVehicleType, finalVehicleModel, symptom, request.getPhotoUrls(), finalPersonalizationCtx, finalEnergyType,
                finalEnforcedMotorbikeSubtype, finalEnforcedEnergyType);
        AiDiagnosisResponse finalResponse = null;
        if (mlServiceClient.isEnabled() && finalEnergyType == EngineEnergyType.ELECTRIC) {
            // Mô hình tự train chỉ học ô tô / xe máy chạy xăng-dầu; xe điện chưa hỗ trợ (phát triển sau) ⇒ Gemini → bộ dò từ khóa
            log.info("[ml-service] Xe điện ({}) — mô hình tự train chưa hỗ trợ, dùng Gemini.", finalVehicleModel);
        } else if (mlServiceClient.isEnabled()) {
            List<MlServiceClient.MlImage> photos = loadPhotosForMl(request.getPhotoUrls());
            Optional<MlServiceClient.MlDiagnosis> ml = mlServiceClient.diagnose(symptom, photos);
            if (ml.isPresent()) {
                finalResponse = decideWithMl(ml.get(), finalVehicleType, finalVehicleModel, symptom, finalEnergyType,
                        finalEnforcedMotorbikeSubtype, finalEnforcedEnergyType, photos.size(), gemini);
            } else {
                log.warn("[ml-service] Mô hình tự train không phản hồi, chuyển sang Gemini dự phòng.");
            }
        }
        if (finalResponse == null) {
            finalResponse = gemini.get().orElseGet(() -> enforceFallbackConsistency(
                    fallbackRuleBasedDiagnosis(finalVehicleType, finalVehicleModel, symptom, finalEnergyType,
                            "Hệ thống AI tạm bận, đang dùng bộ chẩn đoán dự phòng."),
                    finalVehicleType, finalVehicleModel, finalEnforcedMotorbikeSubtype, finalEnforcedEnergyType,
                    symptom, hasAnyPhotoUrl));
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
                                                    EngineEnergyType energyType, String enforcedMotorbikeSubtype,
                                                    String enforcedEnergyType) {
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
                        return callGeminiApi(activeKey, model, vehicleType, vehicleModel, symptom, photoUrls, personalizationCtx,
                                energyType, enforcedMotorbikeSubtype, enforcedEnergyType);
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
     *   <li>ML chắc chắn ⇒ dùng kết quả ML (ảnh và chữ chỉ ra 2 sự cố khác nhau ⇒ báo cả hai, cờ MULTIPLE_ISSUES).</li>
     *   <li>ML không chắc ⇒ hỏi Gemini làm trọng tài (cờ ESCALATED); Gemini lỗi ⇒ vẫn trả
     *       kết quả ML (đã ghi rõ "Chưa chắc chắn").</li>
     * </ol>
     */
    AiDiagnosisResponse decideWithMl(MlServiceClient.MlDiagnosis ml, String vehicleType, String vehicleModel,
                                     String symptom, EngineEnergyType energyType, String enforcedMotorbikeSubtype,
                                     String enforcedEnergyType, int photoCount,
                                     java.util.function.Supplier<Optional<AiDiagnosisResponse>> gemini) {
        boolean photosSent = photoCount > 0;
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

        // 1a'. Gửi lẫn ảnh không phải xe (bảng giá, giấy tờ, màn hình...) cùng ảnh xe: báo ảnh đó không khớp mô tả, không
        //      lặng lẽ bỏ qua (ảnh thật 2026-12-17: ảnh xe máy + ảnh bảng giá + "hết bình" vẫn ra hết bình 61%).
        //      Mọi ảnh đều không phải xe ⇒ đi tiếp xuống 1b (báo "ảnh không phải xe" như Gemini).
        List<Integer> invalidPhotos = ml.invalidImages().stream().filter(i -> i >= 0 && i < photoCount).distinct().sorted().toList();
        if (photosSent && !invalidPhotos.isEmpty() && invalidPhotos.size() < photoCount) {
            log.info("[ml-service] Ảnh {} không phải ảnh xe (gửi {} ảnh), mô tả: {}", invalidPhotos, photoCount, symptom);
            return withMlSource(strayPhotoResponse(invalidPhotos, symptom, ml.imageVehicleType(), ml.symptomVehicleType()), ml);
        }

        // 1b. Ảnh / mô tả không khớp loại xe / dòng xe khách chọn (dùng chung luật với Gemini)
        AiDiagnosisResponse mlResult = buildMlDiagnosis(ml, vehicleType, vehicleModel, symptom, energyType);
        if ("MOTORBIKE".equals(vehicleType)) {
            // ml-service chỉ phân biệt ô tô / xe máy; dòng xe máy (xe số / tay ga / côn tay) nhắc trong mô tả đọc bằng
            // luật như nhánh dự phòng — thiếu bước này thì chọn xe ga + "xe số hư" vẫn được chẩn đoán
            mlResult.setSymptomMotorbikeSubtype(detectSymptomMotorbikeSubtypeFromText(symptom));
        }
        String imageType = ml.imageVehicleType();
        boolean imageEvidence = ml.decidedBy() != null && ml.decidedBy().contains("IMAGE");
        if (photosSent && !invalidPhotos.isEmpty()) {
            // Mọi ảnh đều không phải ảnh xe (ml-service gộp mô hình sự cố + mô hình loại xe cho từng ảnh)
            imageType = "NOT_VEHICLE";
        } else if (photosSent && !imageEvidence && ml.hasFlag(MlServiceClient.FLAG_INVALID_IMAGE)
                && !"CAR".equals(imageType) && !"MOTORBIKE".equals(imageType)) {
            // Mô hình sự cố chắc ảnh không phải xe, mô hình loại xe không thấy xe nào ⇒ coi là ảnh không phải xe
            imageType = "NOT_VEHICLE";
        }
        mlResult.setImageVehicleType(imageType);
        mlResult.setSymptomVehicleType(ml.symptomVehicleType());
        // ML tự xử lý độ tự tin (uncertain → hỏi Gemini) nên không áp ngưỡng "điểm < 40 = không hợp lệ" của Gemini
        AiDiagnosisResponse checked = enforceInputMatchesVehicle(mlResult, vehicleType, vehicleModel, energyType,
                enforcedMotorbikeSubtype, enforcedEnergyType, symptom, photoCount, StringUtils.hasText(symptom), false);
        if (Boolean.TRUE.equals(checked.getInvalidImage()) || Boolean.TRUE.equals(checked.getInvalidDescription())) {
            return withMlSource(checked, ml);
        }
        // 1c. Mô tả có nói về xe nhưng không nêu triệu chứng ("xe bị hư", "xe đẹp") — nhãn mô hình chữ là đoán mò.
        //     Đặt sau 1b: "xe số hư" khi đang chọn xe ga thì báo sai dòng xe (rõ hơn "mô tả chưa rõ")
        if (ml.hasFlag(MlServiceClient.FLAG_VAGUE_TEXT)) {
            log.info("[ml-service] Mô tả quá chung chung, chưa có triệu chứng: {}", symptom);
            AiDiagnosisResponse vague = vagueDescriptionResponse();
            vague.setImageVehicleType(checked.getImageVehicleType());
            vague.setSymptomVehicleType(checked.getSymptomVehicleType());
            vague.setInvalidImage(false);
            return withMlSource(vague, ml);
        }

        // 2. ML chắc chắn — trừ khi có ảnh mà ML không nhận ra xe trong ảnh và ảnh cũng không góp vào kết luận
        //    (kết luận chỉ dựa vào chữ): ảnh có thể không phải xe (chụp màn hình, đồ vật...) ⇒ để Gemini xem ảnh
        //    Cũng hỏi Gemini khi có ảnh xe mô hình không đọc rõ (UNCLEAR_IMAGE): vd. xe đang sửa dở, cản đã tháo — mô hình
        //    chấm "xe lành" 0,52 rồi kết luận chỉ theo chữ kèm câu "AI chưa thấy vết va chạm" (ảnh thật 2026-12-17)
        boolean unclearPhoto = photosSent && ml.hasFlag(MlServiceClient.FLAG_UNCLEAR_IMAGE);
        boolean photoUnverified = unclearPhoto
                || (photosSent && !imageEvidence && !"CAR".equals(imageType) && !"MOTORBIKE".equals(imageType));
        if (photosSent && !imageEvidence && checked.getTroubleshootingSteps() != null) {
            // Ảnh đã được phân tích nhưng không thấy lốp xẹp / va chạm — nói rõ để khách không nghĩ ảnh bị bỏ qua
            List<String> steps = new ArrayList<>(checked.getTroubleshootingSteps());
            steps.add(0, unclearPhoto
                    ? "Ảnh: AI chưa đọc rõ ảnh (góc chụp xa / xe đang tháo dỡ) nên chưa xác nhận được hư hỏng — kết luận "
                      + "dựa trên mô tả. Hãy chụp cận cảnh đúng chỗ hư hỏng để chẩn đoán chính xác hơn."
                    : "Ảnh: AI chưa thấy lốp xẹp hay vết va chạm rõ ràng — kết luận dựa trên mô tả. "
                      + "Nếu xe có hư hỏng nhìn thấy được, hãy chụp cận cảnh đúng chỗ đó.");
            checked.setTroubleshootingSteps(steps);
        }
        if (!ml.uncertain() && !photoUnverified) {
            return checked;
        }

        // 3. ML không chắc / ảnh chưa xác minh được ⇒ hỏi Gemini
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

    /**
     * Khách gửi lẫn ảnh không phải xe cùng ảnh xe. Cùng kiểu trả về với nhánh Gemini (validateMultiPhotoConsistency):
     * invalidImage + hasIrrelevantPhotoInBatch để mobile hiện "ảnh không hợp lệ" và cho khách xoá ảnh đó.
     */
    static AiDiagnosisResponse strayPhotoResponse(List<Integer> invalidPhotos, String symptom,
                                                  String imageVehicleType, String symptomVehicleType) {
        String photos = invalidPhotos.stream().map(i -> "Ảnh " + (i + 1))
                .collect(java.util.stream.Collectors.joining(", "));
        String against = StringUtils.hasText(symptom)
                ? " nên không khớp với mô tả \"" + (symptom.length() > 60 ? symptom.substring(0, 60) + "…" : symptom) + "\""
                : "";
        return AiDiagnosisResponse.builder()
                .diagnosedIssue("Ảnh và mô tả không khớp — có ảnh không phải ảnh xe")
                .confidence("THAP")
                .confidenceScore(10)
                .severity("NHE")
                .emergencyAdvice(photos + " không phải ảnh xe (giấy tờ, bảng giá, màn hình, phong cảnh...)" + against
                        + ". Vui lòng xóa ảnh đó và chỉ gửi ảnh của phương tiện đang gặp sự cố rồi chẩn đoán lại.")
                .suggestedIssueType("OTHER")
                .suggestedService("Chỉ gửi ảnh phương tiện gặp sự cố")
                .autoFilledNote("Cần thợ kiểm tra trực tiếp (có ảnh không liên quan đến phương tiện)")
                .troubleshootingSteps(List.of(
                        "Xóa " + photos.toLowerCase() + " (không phải ảnh xe)",
                        "Chỉ gửi ảnh chụp xe / chỗ hư hỏng, kèm mô tả rồi bấm chẩn đoán lại"))
                .imageVehicleType(imageVehicleType)
                .symptomVehicleType(symptomVehicleType)
                .hasIrrelevantPhotoInBatch(true)
                .multipleVehicleTypesInPhotos(false)
                .invalidImage(true)
                .invalidDescription(false)
                .build();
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

    /** Mô tả chỉ nói "xe bị hư / có vấn đề" mà không nêu hiện tượng — yêu cầu khách mô tả cụ thể, không đoán bừa. */
    private static AiDiagnosisResponse vagueDescriptionResponse() {
        return AiDiagnosisResponse.builder()
                .diagnosedIssue("Mô tả chưa đủ rõ để chẩn đoán")
                .confidence("THAP")
                .confidenceScore(10)
                .severity("NHE")
                .emergencyAdvice("Mô tả của bạn chưa nêu hiện tượng cụ thể của xe. Vui lòng cho biết xe bị gì "
                        + "(ví dụ: đề không nổ, chết máy giữa đường, lốp xẹp, đèn báo lỗi sáng, có tiếng kêu lạ...) "
                        + "hoặc chụp ảnh chỗ hư hỏng để AI chẩn đoán.")
                .suggestedIssueType("OTHER")
                .suggestedService("Tư vấn kiểm tra sự cố")
                .autoFilledNote("Chưa rõ triệu chứng xe (mô tả quá chung chung)")
                .troubleshootingSteps(List.of(
                        "Mô tả rõ hiện tượng: xe có nổ máy không, có tiếng kêu / mùi / khói không, đèn báo nào sáng",
                        "Cho biết sự cố xảy ra lúc nào (đang chạy, lúc khởi động, sau khi đi mưa...)",
                        "Hoặc chụp ảnh bộ phận xe nghi bị hỏng để AI phân tích"))
                .invalidDescription(true)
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

    private AiDiagnosisResponse callGeminiApi(String activeKey, String modelToUse, String vehicleType, String vehicleModel, String symptom, List<String> photoUrls, String personalizationContext, EngineEnergyType energyType, String enforcedMotorbikeSubtype, String enforcedEnergyType) throws Exception {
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
                     + TRƯỜNG HỢP 2B (ẢNH XE ĐÚNG LOẠI NHƯNG NGUYÊN VẸN, KHÔNG THẤY HƯ HỎNG BÊN NGOÀI):
                       * CHỈ ĐƯỢC TỪ CHỐI ("noDamageDetectedInPhoto": true, "confidenceScore": 15, "diagnosedIssue": "Không phát hiện dấu hiệu hư hỏng trong ảnh") KHI VÀ CHỈ KHI TÀI XẾ KHÔNG NHẬP MÔ TẢ TRIỆU CHỨNG (phần "Triệu chứng mô tả bởi tài xế" để trống) VÀ ảnh xe trông hoàn toàn nguyên vẹn bình thường (không xẹp lốp/cán đinh, không vỡ/móp, không khói/rò dầu, không đèn báo lỗi táp-lô).
                       * NGƯỢC LẠI, NẾU TÀI XẾ CÓ NHẬP MÔ TẢ TRIỆU CHỨNG (ví dụ: "xe ko nổ máy", "xe đề không nổ, còi không kêu", "chết máy", "hết xăng", "hết bình", "mất điện", "hụt ga", "đề tạch tạch"...):
                         - Đây là các bệnh BÊN TRONG máy/điện/nhiên liệu mà mắt thường KHÔNG THỂ nhìn thấy trên ảnh vỏ xe! Ảnh chiếc xe nguyên vẹn bên ngoài là HOÀN TOÀN HỢP LỆ.
                         - BẮT BUỘC đặt "noDamageDetectedInPhoto": false và CHẨN ĐOÁN BÌNH THƯỜNG với "confidenceScore" từ 75-95 dựa trên triệu chứng tài xế mô tả (kết hợp xác nhận đúng loại xe từ ảnh).
                         - TUYỆT ĐỐI KHÔNG được báo "Không phát hiện dấu hiệu hư hỏng trong ảnh" hay hạ "confidenceScore" < 40 khi tài xế đã mô tả rõ triệu chứng sự cố!
                       * Nếu trong ảnh có BẤT KỲ dấu hiệu hư hỏng thực tế nào (lốp xẹp, đinh, đèn lỗi táp-lô, vỡ/móp, chảy dầu, bốc khói, đứt xích/curoa...) → "noDamageDetectedInPhoto": false.
                     + TRƯỜNG HỢP 2C (Tài xế gửi TỪ 2 ĐẾN 3 ẢNH - BẮT BUỘC QUAN SÁT TẤT CẢ CÁC ẢNH, KHÔNG CHỈ ẢNH ĐẦU TIÊN!):
                       * Kiểm tra ảnh không liên quan trong nhóm ảnh ("hasIrrelevantPhotoInBatch"):
                         - Nếu có BẤT KỲ ảnh nào trong số các ảnh gửi lên KHÔNG liên quan đến xe cộ/phương tiện (ví dụ: phong cảnh, người, chân dung, ly nước, cốc cà phê, đồ ăn, bàn ghế, thú cưng, màn hình máy tính, giấy tờ...) bên cạnh ảnh xe → BẮT BUỘC đặt "hasIrrelevantPhotoInBatch": true!
                       * Kiểm tra TÍNH ĐỒNG NHẤT LOẠI XE giữa các ảnh ("multipleVehicleTypesInPhotos"):
                         - Nếu các ảnh chứa TỪ 2 LOẠI XE / 2 CHIẾC XE KHÁC NHAU (ví dụ: ảnh 1 là xe số, ảnh 2 là xe tay ga; hoặc ảnh 1 là xe máy, ảnh 2 là ô tô; hoặc ảnh 1 là xe xăng, ảnh 2 là xe điện) → BẮT BUỘC đặt "multipleVehicleTypesInPhotos": true! KHÔNG cố chẩn đoán ghép 2 loại xe khác nhau.
                         - Nếu chỉ có 1 ảnh hoặc tất cả các ảnh đều thuộc CÙNG 1 chiếc xe → đặt "multipleVehicleTypesInPhotos": false.
                       * Xử lý KHI 2-3 ẢNH CÙNG 1 LOẠI XE NHƯNG CHỤP NHIỀU BỆNH / HƯ HỎNG KHÁC NHAU:
                         - Ví dụ: Ảnh 1 thấy lốp cán đinh/xẹp + Ảnh 2 thấy vỡ yếm tai nạn hoặc rò rỉ dầu nhớt/đèn check engine trên táp-lô.
                         - BẮT BUỘC phải nhận diện và liệt kê ĐẦY ĐỦ TẤT CẢ các bệnh nhìn thấy ở từng ảnh trong "diagnosedIssue" (ví dụ: "Xe gặp nhiều sự cố cùng lúc: Thủng lốp & Rò rỉ dầu động cơ"), trong "emergencyAdvice" (ưu tiên cảnh báo an toàn cho bệnh nguy hiểm hơn trước), trong "autoFilledNote" (ghi đủ để thợ chuẩn bị đủ dụng cụ/phụ tùng) và trong "troubleshootingSteps".
                         - Với "suggestedIssueType", chọn mã sự cố có mức độ ưu tiên/nguy hiểm CAO NHẤT theo thứ tự: "ACCIDENT" > "ENGINE_FAILURE" > "DEAD_BATTERY" > "OUT_OF_FUEL" > "FLAT_TIRE" > "OTHER".
                         - Với "severity", chọn mức nghiêm trọng CAO NHẤT trong các sự cố phát hiện được.
                     + TRƯỜNG HỢP 3 (Có ảnh - BẮT BUỘC xác định loại xe, phân khúc xe máy & loại năng lượng XĂNG/ĐIỆN trong ảnh, trả về "imageVehicleType", "imageMotorbikeSubtype" và "imageEnergyType"):
                       * "imageVehicleType":
                         - "CAR": ảnh là ô tô, hoặc bộ phận rõ ràng của ô tô (lốp/mâm ô tô, táp-lô ô tô, khoang máy ô tô, vô-lăng).
                         - "MOTORBIKE": ảnh là xe máy / xe tay ga / xe số / xe côn tay / xe điện 2 bánh, hoặc bộ phận rõ ràng của xe 2 bánh.
                         - "NOT_VEHICLE": ảnh không có xe cộ hay bộ phận xe (người, đồ ăn, phong cảnh, giấy tờ, ảnh đen/mờ không thấy gì).
                         - "UNCLEAR": ảnh có bộ phận xe nhưng THẬT SỰ không thể phân biệt ô tô hay xe máy (ví dụ: cận cảnh bình ắc quy rời).
                         - Nếu KHÔNG có ảnh: "imageVehicleType": "NO_PHOTO".
                       * "imageMotorbikeSubtype" (BẮT BUỘC phân tích ĐỘC LẬP chỉ từ ảnh khi "imageVehicleType" là "MOTORBIKE"; KHÔNG dựa theo tên dòng xe tài xế khai):
                         - "SCOOTER": ảnh thấy rõ là XE TAY GA (sàn để chân phẳng/gồ không có cần số, lốc nồi dây curoa CVT dài liền bánh sau bên trái, không có nhông sên dĩa, kiểu dáng/đồng hồ/logo đặc trưng Vision, Lead, SH, SH Mode, Air Blade, Vario, Click, NVX, Grande, Janus, Vespa, Liberty, PCX, FreeGo...).
                         - "UNDERBONE": ảnh thấy rõ là XE MÁY SỐ (có cần số móc ở chân trái, có hộp xích/nhông sên dĩa, gác chân sắt nhỏ, kiểu dáng/đồng hồ/logo đặc trưng Wave, Dream, Sirius, Future, Jupiter, Blade, Cub, Viva...).
                         - "CLUTCH": ảnh thấy rõ là XE MÁY TAY CÔN (có tay côn bên trái ghi-đông, cần số móc, nhông sên dĩa hở, dáng thể thao Exciter, Winner, Raider, Sonic, CBR, R15...).
                         - "ELECTRIC_BIKE": ảnh thấy rõ là XE MÁY ĐIỆN (không có ống xả/bô máy, có màn hình hiển thị % pin, cổng sạc điện, động cơ điện hub trục bánh sau hoặc logo VinFast Klara/Feliz/Evo/Theon, Dat Bike, Yadea, Pega...).
                         - "UNCLEAR": ảnh là xe máy nhưng chụp quá cận (vd: chỉ thấy đúng mặt lốp dính đinh hoặc 1 mảnh nhựa nhỏ) nên THẬT SỰ không đủ chi tiết để phân biệt xe số hay xe tay ga.
                         - "NOT_APPLICABLE": khi không có ảnh hoặc ảnh không phải "MOTORBIKE".
                       * "imageEnergyType" (BẮT BUỘC phân tích ĐỘC LẬP chỉ từ ảnh cho CẢ Ô TÔ VÀ XE MÁY; KHÔNG dựa theo xe tài xế chọn):
                         - "ELECTRIC": ảnh thấy rõ là XE ĐIỆN (ô tô điện VinFast VF3/VF5/VF6/VF7/VF8/VF9/VFe34, Tesla, BYD, Wuling, Ioniq, Taycan; cổng sạc điện, trạm sạc, dây sạc, màn hình/táp-lô hiện % pin động lực/kWh/cảnh báo pin cao áp, cáp cam cao áp; HOẶC xe máy điện VinFast Klara/Feliz/Evo/Theon/Vento, Dat Bike, Yadea, Pega, động cơ điện trục bánh sau, không có ống xả/bô máy).
                         - "FUEL": ảnh thấy rõ là XE XĂNG / XE DẦU (động cơ đốt trong: có ống xả/bô xe, khoang máy xăng/dầu có bugi/lọc gió/que thăm nhớt, nắp bình xăng/cây xăng, táp-lô có đồng hồ vòng tua RPM/kim xăng/đèn Check Engine, lốc máy xăng/dây curoa CVT/nhông sên dĩa, hoặc mẫu xe xăng/dầu quen thuộc như Vios, Accent, Mazda 3, Xpander, Ranger, City, CR-V, Wave, Vision, SH, Lead, Air Blade, Sirius, Exciter, Winner...).
                         - "UNCLEAR": ảnh chụp quá cận không thể phân biệt xe xăng hay xe điện (ví dụ: chỉ thấy đúng lốp xe dính đinh, vết trầy nhỏ, bình ắc quy 12V rời).
                         - "NOT_APPLICABLE": khi không có ảnh hoặc ảnh không phải xe ("NOT_VEHICLE").
                       * Nếu loại xe, phân khúc xe máy hoặc loại năng lượng (xăng/điện) trong ảnh KHÁC với xe tài xế đã chọn: KHÔNG chẩn đoán bừa, chỉ cần trả thật chính xác "imageVehicleType", "imageMotorbikeSubtype" và "imageEnergyType" (hệ thống backend sẽ tự báo ảnh không hợp lệ).
                     + TRƯỜNG HỢP 4 (BẮT BUỘC xác định loại xe, phân khúc xe máy & loại năng lượng XĂNG/ĐIỆN trong MÔ TẢ / GIỌNG NÓI, trả về "symptomVehicleType", "symptomMotorbikeSubtype" và "symptomEnergyType"):
                       * CHỈ đọc câu chữ mô tả một cách ĐỘC LẬP: KHÔNG dựa vào ảnh, KHÔNG dựa vào "Loại phương tiện" hay "Dòng xe chi tiết" đã chọn.
                         Ví dụ: chọn ô tô + ảnh ô tô + mô tả "xe máy bị thủng lốp" → "symptomVehicleType": "MOTORBIKE".
                         Ví dụ: chọn xe số (Wave) + mô tả "xe tay ga Vision bị đứt dây curoa" → "symptomVehicleType": "MOTORBIKE", "symptomMotorbikeSubtype": "SCOOTER", "symptomEnergyType": "FUEL".
                         Ví dụ: chọn xe xăng (Toyota Vios / Wave) + mô tả/voice "xe điện của tôi bị hết pin / không sạc được" → "symptomEnergyType": "ELECTRIC".
                         Ví dụ: chọn xe điện (VinFast VF5 / Klara) + mô tả/voice "xe bị hết xăng / hỏng bugi" → "symptomEnergyType": "FUEL".
                       * "symptomVehicleType": "CAR" | "MOTORBIKE" | "NOT_MENTIONED".
                       * "symptomMotorbikeSubtype": "SCOOTER" (nếu mô tả nói rõ xe ga/tay ga/Vision/SH/Lead/Air Blade/Vario/dây curoa...) | "UNDERBONE" (nếu nói rõ xe số/Wave/Dream/Sirius/Future...) | "CLUTCH" (nếu nói rõ xe côn/tay côn/Exciter/Winner...) | "ELECTRIC_BIKE" (nếu nói rõ xe máy điện/Klara/Feliz/Dat Bike/Yadea...) | "NOT_MENTIONED" (nếu chỉ nói chung chung "xe" / "xe máy").
                       * "symptomEnergyType": "ELECTRIC" (nếu mô tả/voice nói rõ xe điện, ô tô điện, xe máy điện, VF3/VF5/VF8/Klara/Feliz/Dat Bike/Tesla/BYD, hết pin xe điện, lỗi pin cao áp, không sạc được, trạm sạc...) | "FUEL" (nếu nói rõ xe xăng, xe dầu, hết xăng, chảy xăng, bugi, kim phun xăng, dây curoa, nhông sên dĩa, nhớt máy, pô xe...) | "NOT_MENTIONED" (nếu chỉ nói triệu chứng chung như thủng lốp, chết máy, hết ắc quy 12V, tai nạn, hoặc hết pin chìa khóa smartkey).
                       * CHỈ tính xe bị hỏng của tài xế. Xe của người khác được nhắc tới (ví dụ: "xe máy của tôi bị ô tô quẹt" hoặc "xe tôi bị xe điện quẹt") KHÔNG tính → trường hợp đầu là "MOTORBIKE".
                     + Với ẢNH cùng phân khúc (ví dụ: cùng là ô tô hoặc cùng là xe số như Wave vs Sirius, hoặc cùng là xe tay ga như Vision vs Lead): vẫn chẩn đoán bình thường theo sự cố nhìn thấy, KHÔNG từ chối chỉ vì khác hãng hay màu sơn.
                   - KHI CÓ CẢ HÌNH ẢNH VÀ MÔ TẢ TRIỆU CHỨNG ĐỀU ĐÚNG VỚI PHƯƠNG TIỆN ĐÃ CHỌN (BẮT BUỘC PHÂN TÍCH CẢ 2):
                     + BẮT BUỘC kết hợp và phân tích ĐẦY ĐỦ CẢ 2 NGUỒN (hư hỏng nhìn thấy trong ảnh + triệu chứng tài xế mô tả bằng chữ/giọng nói).
                     + Ví dụ: ảnh chụp thấy lốp cán đinh/xẹp, đồng thời mô tả ghi "xe đề không nổ, còi yếu" → BẮT BUỘC nêu đủ CẢ 2 sự cố (VD: "Thủng lốp & Hết bình ắc quy / Đề không nổ") trong "diagnosedIssue", "emergencyAdvice", "autoFilledNote" và "troubleshootingSteps"; KHÔNG ĐƯỢC chỉ phân tích mỗi ảnh mà bỏ qua chữ hoặc chỉ phân tích mỗi chữ mà bỏ qua lỗi rõ ràng trong ảnh!
                     + Nếu 2 nguồn cho thấy 2 sự cố khác nhau trên cùng 1 xe, chọn "suggestedIssueType" và "severity" theo sự cố có mức độ nghiêm trọng/ưu tiên CAO HƠN: "ACCIDENT" > "ENGINE_FAILURE" > "DEAD_BATTERY" > "OUT_OF_FUEL" > "FLAT_TIRE" > "OTHER".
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

                QUAN TRỌNG: Bạn BẮT BUỘC phải trả về định dạng JSON thuần với cấu trúc sau (PHÂN LOẠI CÁC TRƯỜNG NHẬN DIỆN Ở ĐẦU TRƯỚC KHI CHẨN ĐOÁN):
                {
                  "imageVehicleType": "CAR hoặc MOTORBIKE hoặc NOT_VEHICLE hoặc UNCLEAR hoặc NO_PHOTO",
                  "imageMotorbikeSubtype": "SCOOTER hoặc UNDERBONE hoặc CLUTCH hoặc ELECTRIC_BIKE hoặc UNCLEAR hoặc NOT_APPLICABLE",
                  "imageEnergyType": "ELECTRIC hoặc FUEL hoặc UNCLEAR hoặc NOT_APPLICABLE",
                  "multipleVehicleTypesInPhotos": false,
                  "hasIrrelevantPhotoInBatch": false,
                  "noDamageDetectedInPhoto": false,
                  "symptomVehicleType": "CAR hoặc MOTORBIKE hoặc NOT_MENTIONED",
                  "symptomMotorbikeSubtype": "SCOOTER hoặc UNDERBONE hoặc CLUTCH hoặc ELECTRIC_BIKE hoặc NOT_MENTIONED",
                  "symptomEnergyType": "ELECTRIC hoặc FUEL hoặc NOT_MENTIONED",
                  "diagnosedIssue": "Tên sự cố ngắn gọn chính xác (nếu 2-3 ảnh cùng 1 xe có nhiều bệnh thì liệt kê đủ cả 2 bệnh)",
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
                  ]
                }
                """;

        // 1. Nạp sẵn tối đa 3 ảnh từ storage (khớp MAX_PHOTOS = 3 trên app mobile)
        List<AttachedPhoto> attachedPhotos = new ArrayList<>();
        if (photoUrls != null && !photoUrls.isEmpty()) {
            for (String photoUrl : photoUrls) {
                if (attachedPhotos.size() >= 3) break;
                try {
                    String fileName = extractFileNameFromUrl(photoUrl);
                    byte[] imageBytes = fileStorageService.getFileData(fileName);
                    if (imageBytes != null && imageBytes.length > 0) {
                        String mimeType = photoUrl.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
                        String base64Data = Base64.getEncoder().encodeToString(imageBytes);
                        attachedPhotos.add(new AttachedPhoto(attachedPhotos.size() + 1, fileName, mimeType, base64Data));
                        log.info("[Gemini AI] Đã nạp ảnh #{}: {} ({} bytes, type={})", attachedPhotos.size(), fileName, imageBytes.length, mimeType);
                    } else {
                        log.warn("[Gemini AI] Không tìm thấy dữ liệu ảnh trên máy chủ: {} (raw={})", fileName, photoUrl);
                    }
                } catch (Exception ex) {
                    log.warn("[Gemini AI] Could not load photo {} for prompt: {}", photoUrl, ex.getMessage());
                }
            }
        }
        int count = attachedPhotos.size();
        boolean hasPhotos = count > 0;

        // 2. Khi gửi >= 2 ảnh: soi ĐỘC LẬP từng ảnh song song bằng Vision rồi tự đối chiếu bằng Java
        // để tránh trường hợp LLM chỉ nhìn ảnh 1 mà bỏ qua ảnh 2/3 (vd: ảnh 1 xe số + ảnh 2 xe ga)
        List<PhotoInspection> perPhotoInspections = List.of();
        if (count >= 2) {
            perPhotoInspections = inspectPhotosIndependently(endpoint, modelToUse, attachedPhotos);
            AiDiagnosisResponse multiPhotoRejection = validateMultiPhotoConsistency(
                    perPhotoInspections, vehicleType, vehicleModel, enforcedMotorbikeSubtype, enforcedEnergyType, StringUtils.hasText(symptom));
            if (multiPhotoRejection != null) {
                return multiPhotoRejection;
            }
        }

        List<Map<String, Object>> parts = new ArrayList<>();
        StringBuilder promptText = new StringBuilder();
        promptText.append(String.format("Loại phương tiện: %s\n", vehicleType.equals("CAR") ? "Ô TÔ" : "XE MÁY"));
        promptText.append(String.format("Dòng xe chi tiết: %s\n", vehicleModel));
        promptText.append(String.format("Hình ảnh đính kèm: %s\n", hasPhotos ? "CÓ " + count + " ẢNH" : "KHÔNG CÓ ẢNH"));
        promptText.append(String.format("Triệu chứng mô tả bởi tài xế: %s\n", symptom.isEmpty() ? "(Tài xế không ghi mô tả bằng chữ, hãy quan sát kỹ TẤT CẢ các ảnh đính kèm)" : symptom));
        if (hasPhotos && StringUtils.hasText(symptom)) {
            promptText.append("[LƯU Ý QUAN TRỌNG]: Tài xế gửi CẢ HÌNH ẢNH VÀ MÔ TẢ TRIỆU CHỨNG. (1) Nếu ảnh và mô tả đều đúng với phương tiện đã chọn: BẮT BUỘC phân tích TỔNG HỢP CẢ 2 (cả lỗi thấy trên ảnh lẫn lỗi mô tả bằng chữ/voice, nếu là 2 bệnh khác nhau trên cùng xe thì nêu đủ cả 2!). (2) Với các bệnh bên trong mắt thường không thấy (đề không nổ, không nổ máy, chết máy, còi không kêu, hết bình, hết xăng, hụt ga...), ảnh ngoài xe nguyên vẹn là HOÀN TOÀN BÌNH THƯỜNG — KHÔNG từ chối chỉ vì ảnh không thấy vỡ/xẹp lốp!\n");
        }

        if (!perPhotoInspections.isEmpty()) {
            promptText.append("\n=== KẾT QUẢ SOI ĐỘC LẬP TỪNG ẢNH (BẮT BUỘC TỔNG HỢP TẤT CẢ CÁC BỆNH NHÌN THẤY) ===\n");
            for (PhotoInspection pi : perPhotoInspections) {
                promptText.append(String.format("- Ảnh %d: loại=%s, phân khúc=%s, nhiên liệu=%s, xe=[%s], có dấu hiệu hỏng=%s, chi tiết=[%s]\n",
                        pi.index(), pi.vehicleType(), pi.motorbikeSubtype(), pi.energyType(),
                        pi.vehicleSummary(), pi.hasVisibleDamage(), pi.visibleIssue()));
            }
            promptText.append("Nếu các ảnh trên cho thấy 2 chiếc xe KHÁC NHAU (khác dòng xe/kiểu dáng/màu xe hoàn toàn) hãy đặt multipleVehicleTypesInPhotos=true. Nếu là cùng 1 chiếc xe với nhiều vị trí hư hỏng khác nhau, BẮT BUỘC nêu đủ TẤT CẢ các hư hỏng đó!\n");
        }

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

        // Đính kèm từng ảnh kèm nhãn đánh số rõ ràng để Gemini không bỏ sót ảnh 2/3
        for (AttachedPhoto p : attachedPhotos) {
            parts.add(Map.of("text", "=== ẢNH " + p.index() + " ==="));
            parts.add(Map.of(
                    "inlineData", Map.of(
                            "mimeType", p.mimeType(),
                            "data", p.base64Data()
                    )
            ));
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
        return enforceInputMatchesVehicle(result, vehicleType, vehicleModel, energyType, enforcedMotorbikeSubtype, enforcedEnergyType, symptom, count, StringUtils.hasText(symptom), true);
    }

    /**
     * Bảo vệ lớp 2 khi fallback rule-based chạy (Gemini 429 / mất mạng / timeout):
     * 1. Nếu khách CHỈ gửi ảnh (không gõ chữ) → báo rõ "AI đọc ảnh tạm bận, vui lòng nhập thêm mô tả".
     * 2. Chặn lệch Ô tô ↔ Xe máy theo mô tả chữ.
     * 3. Chặn lệch Xe xăng ↔ Xe điện theo mô tả chữ.
     * 4. Chặn lệch Xe số ↔ Xe tay ga / Xe côn / Xe máy điện theo mô tả chữ.
     */
    private AiDiagnosisResponse enforceFallbackConsistency(AiDiagnosisResponse result, String vehicleType,
                                                           String vehicleModel, String enforcedMotorbikeSubtype,
                                                           String enforcedEnergyType, String symptom,
                                                           boolean hasPhotos) {
        boolean hasSymptom = StringUtils.hasText(symptom);

        // 1. Chỉ gửi ảnh mà không gõ chữ trong lúc AI Vision tạm bận
        if (hasPhotos && !hasSymptom) {
            return AiDiagnosisResponse.builder()
                    .diagnosedIssue("AI đọc ảnh tạm bận, vui lòng nhập thêm mô tả")
                    .confidence("THAP")
                    .confidenceScore(15)
                    .severity("NHE")
                    .emergencyAdvice("Hệ thống AI phân tích hình ảnh hiện đang tạm bận hoặc kết nối không ổn định. Vui lòng nhập thêm mô tả triệu chứng bằng chữ hoặc giọng nói để chẩn đoán ngay, hoặc thử lại sau ít giây.")
                    .suggestedIssueType("OTHER")
                    .suggestedService("Nhập thêm mô tả hoặc thử lại")
                    .autoFilledNote("Chưa phân tích được ảnh do AI tạm bận (cần thêm mô tả triệu chứng)")
                    .troubleshootingSteps(List.of(
                            "Nhập vài chữ hoặc bấm micro nói rõ tình trạng xe (ví dụ: thủng lốp, đề không nổ, chết máy...)",
                            "Hoặc chờ vài giây rồi bấm chẩn đoán lại để AI đọc ảnh"))
                    .imageVehicleType("UNCLEAR")
                    .symptomVehicleType("NOT_MENTIONED")
                    .invalidImage(true)
                    .invalidDescription(false)
                    .build();
        }

        String textVehicleType = detectSymptomVehicleTypeFromText(symptom);
        String textEnergy = detectSymptomEnergyFromText(symptom, enforcedEnergyType);
        String textSubtype = detectSymptomMotorbikeSubtypeFromText(symptom);

        result.setSymptomVehicleType(textVehicleType);
        result.setSymptomEnergyType(textEnergy);
        result.setSymptomMotorbikeSubtype(textSubtype);

        // 2. Chặn lệch Ô tô ↔ Xe máy
        if (isOtherVehicleType(textVehicleType, vehicleType)) {
            String selectedLabel = "CAR".equals(vehicleType) ? "ô tô" : "xe máy";
            String describedLabel = "CAR".equals(textVehicleType) ? "ô tô" : "xe máy";
            return AiDiagnosisResponse.builder()
                    .diagnosedIssue(String.format("Mô tả không hợp lệ: mô tả nói về %s, không khớp loại xe đã chọn (%s)", describedLabel, selectedLabel))
                    .confidence("THAP")
                    .confidenceScore(10)
                    .severity("NHE")
                    .emergencyAdvice(String.format("Bạn đã chọn %s nhưng mô tả lại nói về %s. Vui lòng sửa mô tả đúng với chiếc %s đang gặp sự cố, hoặc đổi loại xe thành %s nếu bạn chọn nhầm.",
                            selectedLabel, describedLabel, selectedLabel, describedLabel))
                    .suggestedIssueType("OTHER")
                    .suggestedService("Sửa lại mô tả đúng xe")
                    .autoFilledNote("Cần thợ kiểm tra trực tiếp (mô tả không khớp loại xe)")
                    .troubleshootingSteps(List.of(
                            "Sửa lại mô tả đúng với chiếc " + selectedLabel + " đang gặp sự cố",
                            "Kiểm tra lại loại xe đã chọn ở mục trên"))
                    .imageVehicleType(hasPhotos ? "UNCLEAR" : "NO_PHOTO")
                    .symptomVehicleType(textVehicleType)
                    .symptomMotorbikeSubtype(textSubtype)
                    .symptomEnergyType(textEnergy)
                    .invalidImage(false)
                    .invalidDescription(true)
                    .build();
        }

        // 3. Chặn lệch Xe xăng ↔ Xe điện
        if (isOtherEnergyType(textEnergy, enforcedEnergyType)) {
            return buildEnergyMismatchResponse(false, vehicleType, vehicleModel, enforcedEnergyType, textEnergy,
                    hasPhotos ? "UNCLEAR" : "NO_PHOTO", textVehicleType, "NOT_APPLICABLE", textSubtype, "NOT_APPLICABLE", textEnergy);
        }

        // 4. Chặn lệch phân khúc xe máy (Xe số ↔ Xe tay ga ↔ Xe côn ↔ Xe máy điện)
        if (isOtherMotorbikeSubtype(textSubtype, enforcedMotorbikeSubtype)) {
            String descSubLabel = motorbikeSubtypeLabel(textSubtype);
            String selSubLabel = motorbikeSubtypeLabel(enforcedMotorbikeSubtype);
            String modelHint = StringUtils.hasText(vehicleModel) ? " (" + vehicleModel + ")" : "";
            return AiDiagnosisResponse.builder()
                    .diagnosedIssue(String.format("Mô tả không hợp lệ: mô tả nói về %s, không khớp dòng xe đã chọn (%s)", descSubLabel, selSubLabel))
                    .confidence("THAP")
                    .confidenceScore(10)
                    .severity("NHE")
                    .emergencyAdvice(String.format("Bạn đang chọn %s%s nhưng mô tả lại nói về %s. Vui lòng sửa mô tả đúng với chiếc %s của bạn, hoặc chọn lại đúng dòng xe ở mục trên.",
                            selSubLabel, modelHint, descSubLabel, selSubLabel))
                    .suggestedIssueType("OTHER")
                    .suggestedService("Sửa lại mô tả đúng xe")
                    .autoFilledNote("Cần thợ kiểm tra trực tiếp (mô tả không khớp dòng xe)")
                    .troubleshootingSteps(List.of(
                            "Sửa lại mô tả hoặc chọn lại đúng dòng xe ở bước trên",
                            "Kiểm tra lại loại xe và dòng xe đã chọn ở mục trên"))
                    .imageVehicleType(hasPhotos ? "UNCLEAR" : "NO_PHOTO")
                    .symptomVehicleType(textVehicleType)
                    .symptomMotorbikeSubtype(textSubtype)
                    .symptomEnergyType(textEnergy)
                    .invalidImage(false)
                    .invalidDescription(true)
                    .build();
        }

        return result;
    }

    /**
     * Ảnh và mô tả phải khớp loại xe (Ô tô / Xe máy), phân khúc xe máy (Xe số / Xe tay ga / Xe tay côn / Xe máy điện)
     * và loại năng lượng (Xe điện / Xe xăng-dầu) mà khách đã chọn thì mới chẩn đoán. Backend tự kiểm tra, không phó mặc cho AI.
     */
    private AiDiagnosisResponse enforceInputMatchesVehicle(AiDiagnosisResponse result, String vehicleType,
                                                           String vehicleModel, EngineEnergyType energyType,
                                                           String selectedMotorbikeSubtype,
                                                           String selectedEnergyType, String symptom,
                                                           int attachedPhotoCount, boolean hasSymptom,
                                                           boolean guardLowConfidence) {
        boolean hasAttachedPhotos = attachedPhotoCount > 0;
        boolean hasIrrelevantInBatch = attachedPhotoCount >= 2 && Boolean.TRUE.equals(result.getHasIrrelevantPhotoInBatch());
        boolean multipleTypesInPhotos = attachedPhotoCount >= 2 && Boolean.TRUE.equals(result.getMultipleVehicleTypesInPhotos());
        boolean noDamageInPhoto = hasAttachedPhotos && Boolean.TRUE.equals(result.getNoDamageDetectedInPhoto());

        String image = !hasAttachedPhotos ? "NO_PHOTO"
                : result.getImageVehicleType() != null ? result.getImageVehicleType().trim().toUpperCase() : "UNCLEAR";
        String described = !hasSymptom ? "NOT_MENTIONED"
                : result.getSymptomVehicleType() != null ? result.getSymptomVehicleType().trim().toUpperCase() : "NOT_MENTIONED";
        String imageSubtype = (!hasAttachedPhotos || !"MOTORBIKE".equals(image)) ? "NOT_APPLICABLE"
                : result.getImageMotorbikeSubtype() != null ? result.getImageMotorbikeSubtype().trim().toUpperCase() : "UNCLEAR";
        String describedSubtype = !hasSymptom ? "NOT_MENTIONED"
                : result.getSymptomMotorbikeSubtype() != null ? result.getSymptomMotorbikeSubtype().trim().toUpperCase() : "NOT_MENTIONED";

        String imageEnergy = (!hasAttachedPhotos || "NOT_VEHICLE".equals(image) || "NO_PHOTO".equals(image)) ? "NOT_APPLICABLE"
                : result.getImageEnergyType() != null ? result.getImageEnergyType().trim().toUpperCase() : "UNCLEAR";
        // Suy ra thêm từ imageMotorbikeSubtype nếu LLM quên gắn imageEnergyType
        if ("UNCLEAR".equals(imageEnergy)) {
            if ("ELECTRIC_BIKE".equals(imageSubtype)) {
                imageEnergy = "ELECTRIC";
            } else if ("SCOOTER".equals(imageSubtype) || "UNDERBONE".equals(imageSubtype) || "CLUTCH".equals(imageSubtype)) {
                imageEnergy = "FUEL";
            }
        }

        String llmSymptomEnergy = !hasSymptom ? "NOT_MENTIONED"
                : result.getSymptomEnergyType() != null ? result.getSymptomEnergyType().trim().toUpperCase() : "NOT_MENTIONED";
        String textSymptomEnergy = hasSymptom ? detectSymptomEnergyFromText(symptom, selectedEnergyType) : "NOT_MENTIONED";
        String describedEnergy = ("ELECTRIC".equals(llmSymptomEnergy) || "FUEL".equals(llmSymptomEnergy))
                ? llmSymptomEnergy
                : textSymptomEnergy;
        // Bảo vệ lớp 2: nếu câu chữ/voice nói rõ xe điện hoặc xe xăng nhưng LLM trả NOT_MENTIONED thì vẫn bắt theo từ khóa
        if ("NOT_MENTIONED".equals(describedEnergy)) {
            if ("ELECTRIC_BIKE".equals(describedSubtype)) {
                describedEnergy = "ELECTRIC";
            } else if ("SCOOTER".equals(describedSubtype) || "UNDERBONE".equals(describedSubtype) || "CLUTCH".equals(describedSubtype)) {
                describedEnergy = "FUEL";
            }
        } else if (!"NOT_MENTIONED".equals(textSymptomEnergy) && !textSymptomEnergy.equals(describedEnergy)) {
            // Nếu từ khóa tiếng Việt trong voice/text cực rõ ràng (vd: "xe điện", "hết xăng") mà LLM phân loại ngược → ưu tiên từ khóa tường minh
            describedEnergy = textSymptomEnergy;
        }

        result.setImageVehicleType(image);
        result.setSymptomVehicleType(described);
        result.setImageMotorbikeSubtype(imageSubtype);
        result.setSymptomMotorbikeSubtype(describedSubtype);
        result.setImageEnergyType(imageEnergy);
        result.setSymptomEnergyType(describedEnergy);
        result.setMultipleVehicleTypesInPhotos(multipleTypesInPhotos);
        result.setHasIrrelevantPhotoInBatch(hasIrrelevantInBatch);
        result.setNoDamageDetectedInPhoto(noDamageInPhoto);

        String selectedLabel = "CAR".equals(vehicleType) ? "ô tô" : "xe máy";
        String issue;
        String advice;
        String retryStep;
        boolean invalidImage = false;
        boolean invalidDescription = false;

        boolean photoMismatchVehicle = isOtherVehicleType(image, vehicleType);
        boolean photoMismatchEnergy = isOtherEnergyType(imageEnergy, selectedEnergyType);
        boolean photoMismatchSubtype = isOtherMotorbikeSubtype(imageSubtype, selectedMotorbikeSubtype);
        boolean photoWrong = photoMismatchVehicle || photoMismatchEnergy || photoMismatchSubtype;

        boolean textMismatchVehicle = isOtherVehicleType(described, vehicleType);
        boolean textMismatchEnergy = isOtherEnergyType(describedEnergy, selectedEnergyType);
        boolean textMismatchSubtype = isOtherMotorbikeSubtype(describedSubtype, selectedMotorbikeSubtype);
        boolean textWrong = textMismatchVehicle || textMismatchEnergy || textMismatchSubtype;
        MissingPart missingPart = hasSymptom ? findMissingPart(symptom, selectedMotorbikeSubtype, vehicleModel) : null;

        // Ảnh và mô tả mâu thuẫn chỉ khi CẢ HAI bên đều xác định cụ thể (ảnh UNCLEAR không mâu thuẫn với mô tả "ô tô")
        boolean photoTextConflict = hasAttachedPhotos && hasSymptom && (
                (isOtherVehicleType(described, image) && isOtherVehicleType(image, described))
                || isOtherEnergyType(describedEnergy, imageEnergy)
                || (isOtherMotorbikeSubtype(describedSubtype, imageSubtype) && isOtherMotorbikeSubtype(imageSubtype, describedSubtype)));

        if (hasIrrelevantInBatch) {
            invalidImage = true;
            issue = "Chỉ gửi ảnh của phương tiện gặp vấn đề, không gửi ảnh khác";
            advice = "Trong các ảnh bạn gửi có lẫn ảnh không liên quan đến phương tiện (ví dụ: phong cảnh, người, ly nước, đồ ăn...). Vui lòng xóa các ảnh không liên quan và chỉ gửi ảnh của phương tiện đang gặp sự cố để AI phân tích chính xác.";
            retryStep = "Xóa ảnh không liên quan (phong cảnh, người, ly nước, đồ ăn...) và chỉ giữ lại ảnh phương tiện gặp sự cố";
        } else if (multipleTypesInPhotos) {
            invalidImage = true;
            issue = "Vui lòng chỉ gửi ảnh của 1 xe duy nhất để phân tích";
            advice = "Các ảnh bạn gửi chứa nhiều loại xe / chiếc xe khác nhau. Vui lòng chỉ giữ lại ảnh của đúng 1 chiếc xe duy nhất đang gặp sự cố để AI chẩn đoán chính xác.";
            retryStep = "Xóa ảnh thừa, chỉ gửi ảnh của 1 chiếc xe duy nhất bạn đang gặp sự cố";
        } else if ("NOT_VEHICLE".equals(image)) {
            invalidImage = true;
            issue = "Chỉ gửi ảnh của phương tiện gặp vấn đề, không gửi ảnh khác";
            advice = String.format("Ảnh bạn gửi không liên quan đến phương tiện (phong cảnh, người, ly nước, đồ ăn...). Vui lòng chỉ gửi ảnh chụp đúng chiếc %s đang gặp sự cố để AI chẩn đoán.",
                    selectedLabel);
            retryStep = "Chụp lại ảnh đúng chiếc " + selectedLabel + " đang gặp sự cố, không gửi ảnh khác";
        } else if (hasAttachedPhotos && hasSymptom && (photoWrong || textWrong || photoTextConflict)) {
            // Vừa có ảnh vừa có mô tả nhưng 1 bên đúng, 1 bên sai (hoặc ảnh & mô tả thuộc 2 loại xe khác nhau)
            // Một bên khớp xe đã chọn thì chỉ đánh dấu bên còn lại (khớp với lời khuyên bên dưới)
            invalidImage = photoWrong || (photoTextConflict && !textWrong);
            invalidDescription = textWrong || (photoTextConflict && !photoWrong);
            String selDesc = describeSelectedVehicle(vehicleType, selectedMotorbikeSubtype, selectedEnergyType, vehicleModel);
            String imgDesc = describeDetectedVehicle(image, imageSubtype, imageEnergy, vehicleType);
            String txtDesc = describeDetectedVehicle(described, describedSubtype, describedEnergy, vehicleType);
            issue = "Ảnh và mô tả không khớp trên 1 loại phương tiện";
            if (photoWrong && !textWrong) {
                advice = String.format("Bạn đang chọn %s và mô tả phù hợp, nhưng hình ảnh gửi lên lại là %s. Ảnh và mô tả không khớp trên 1 loại phương tiện — vui lòng chụp lại ảnh đúng chiếc %s hoặc chọn lại đúng loại xe để AI phân tích.",
                        selDesc, imgDesc, selDesc);
                retryStep = "Chụp lại ảnh đúng chiếc " + selDesc + " sao cho khớp với mô tả";
            } else if (!photoWrong && textWrong) {
                advice = String.format("Bạn đang chọn %s và hình ảnh phù hợp, nhưng mô tả/giọng nói lại nói về %s. Ảnh và mô tả không khớp trên 1 loại phương tiện — vui lòng sửa lại mô tả đúng với %s để AI phân tích.",
                        selDesc, txtDesc, selDesc);
                retryStep = "Sửa lại mô tả/giọng nói đúng với " + selDesc + " sao cho khớp với ảnh";
            } else if (photoTextConflict) {
                advice = String.format("Hình ảnh bạn gửi là %s nhưng mô tả/giọng nói lại nói về %s. Ảnh và mô tả không khớp trên 1 loại phương tiện — vui lòng gửi ảnh và mô tả của cùng 1 chiếc xe để AI phân tích.",
                        imgDesc, txtDesc);
                retryStep = "Đảm bảo cả ảnh và mô tả đều thuộc cùng 1 loại phương tiện đang gặp sự cố";
            } else {
                advice = String.format("Bạn đang chọn %s nhưng ảnh (%s) và mô tả (%s) không khớp trên cùng 1 loại phương tiện. Vui lòng chọn đúng phương tiện và gửi lại ảnh, mô tả khớp nhau.",
                        selDesc, imgDesc, txtDesc);
                retryStep = "Chọn lại đúng phương tiện và gửi ảnh, mô tả của cùng 1 chiếc xe";
            }
        } else if (photoMismatchVehicle) {
            invalidImage = true;
            String imageLabel = "CAR".equals(image) ? "ô tô" : "xe máy";
            issue = String.format("Ảnh không hợp lệ: ảnh là %s, không khớp loại xe đã chọn (%s)", imageLabel, selectedLabel);
            advice = String.format("Bạn đã chọn %s nhưng ảnh gửi lên là %s. Vui lòng chụp lại đúng chiếc %s đang gặp sự cố, hoặc đổi loại xe thành %s nếu bạn chọn nhầm.",
                    selectedLabel, imageLabel, selectedLabel, imageLabel);
            retryStep = "Chụp lại ảnh đúng chiếc " + selectedLabel + " đang gặp sự cố";
        } else if (photoMismatchEnergy) {
            return buildEnergyMismatchResponse(true, vehicleType, vehicleModel, selectedEnergyType, imageEnergy,
                    image, described, imageSubtype, describedSubtype, imageEnergy, describedEnergy);
        } else if (photoMismatchSubtype) {
            invalidImage = true;
            String imgSubLabel = motorbikeSubtypeLabel(imageSubtype);
            String selSubLabel = motorbikeSubtypeLabel(selectedMotorbikeSubtype);
            String modelHint = StringUtils.hasText(vehicleModel) ? " (" + vehicleModel + ")" : "";
            issue = String.format("Ảnh không hợp lệ: ảnh là %s, không khớp dòng xe đã chọn (%s)", imgSubLabel, selSubLabel);
            advice = String.format("Bạn đang chọn %s%s nhưng ảnh gửi lên lại là %s. Vui lòng chụp lại đúng chiếc %s đang gặp sự cố, hoặc chọn lại đúng %s của bạn ở mục trên.",
                    selSubLabel, modelHint, imgSubLabel, selSubLabel, imgSubLabel);
            retryStep = "Chụp lại ảnh đúng chiếc " + selSubLabel + " hoặc chọn lại đúng dòng xe ở bước trên";
        } else if (textMismatchVehicle) {
            invalidDescription = true;
            String describedLabel = "CAR".equals(described) ? "ô tô" : "xe máy";
            issue = String.format("Mô tả không hợp lệ: mô tả nói về %s, không khớp loại xe đã chọn (%s)", describedLabel, selectedLabel);
            advice = String.format("Bạn đã chọn %s nhưng mô tả lại nói về %s. Vui lòng sửa mô tả đúng với chiếc %s đang gặp sự cố, hoặc đổi loại xe thành %s nếu bạn chọn nhầm.",
                    selectedLabel, describedLabel, selectedLabel, describedLabel);
            retryStep = "Sửa lại mô tả đúng với chiếc " + selectedLabel + " đang gặp sự cố";
        } else if (textMismatchEnergy) {
            return buildEnergyMismatchResponse(false, vehicleType, vehicleModel, selectedEnergyType, describedEnergy,
                    image, described, imageSubtype, describedSubtype, imageEnergy, describedEnergy);
        } else if (textMismatchSubtype) {
            invalidDescription = true;
            String descSubLabel = motorbikeSubtypeLabel(describedSubtype);
            String selSubLabel = motorbikeSubtypeLabel(selectedMotorbikeSubtype);
            String modelHint = StringUtils.hasText(vehicleModel) ? " (" + vehicleModel + ")" : "";
            issue = String.format("Mô tả không hợp lệ: mô tả nói về %s, không khớp dòng xe đã chọn (%s)", descSubLabel, selSubLabel);
            advice = String.format("Bạn đang chọn %s%s nhưng mô tả lại nói về %s. Vui lòng sửa mô tả đúng với chiếc %s của bạn, hoặc chọn lại đúng dòng xe ở mục trên.",
                    selSubLabel, modelHint, descSubLabel, selSubLabel);
            retryStep = "Sửa lại mô tả hoặc chọn lại đúng dòng xe ở bước trên";
        } else if (missingPart != null) {
            invalidDescription = true;
            String selSubLabel = motorbikeSubtypeLabel(selectedMotorbikeSubtype);
            String modelHint = StringUtils.hasText(vehicleModel) ? " (" + vehicleModel + ")" : "";
            issue = String.format("Mô tả không hợp lệ: %s không có %s", selSubLabel, missingPart.part());
            advice = String.format("Bạn đang chọn %s%s — %s. Vui lòng kiểm tra lại mô tả, hoặc chọn lại đúng dòng xe ở mục trên nếu bạn chọn nhầm.",
                    selSubLabel, modelHint, missingPart.reason());
            retryStep = "Sửa lại mô tả đúng bộ phận của chiếc " + selSubLabel + " hoặc chọn lại đúng dòng xe ở bước trên";
        } else if (noDamageInPhoto && !hasSymptom) {
            // Ảnh là xe đúng loại nhưng nguyên vẹn hoàn toàn và khách chưa nhập mô tả → yêu cầu chụp lại hoặc nhập triệu chứng
            invalidImage = true;
            issue = "Không phát hiện dấu hiệu hư hỏng trong ảnh";
            advice = "Ảnh bạn gửi là xe nguyên vẹn, chưa thể hiện dấu hiệu hư hỏng và chưa có mô tả triệu chứng. Vui lòng chụp lại cận cảnh vị trí gặp sự cố (lốp xẹp, đèn báo lỗi táp-lô, chỗ vỡ/rò dầu...) hoặc nhập/nói rõ tình trạng xe để AI chẩn đoán chính xác.";
            retryStep = "Chụp lại ảnh cận cảnh bộ phận bị hỏng trên xe, hoặc nhập chữ / nói rõ triệu chứng xe gặp phải";
        } else {
            // Nếu AI trả độ tin cậy < 40% hoặc báo không phát hiện hư hỏng trong ảnh NHƯNG khách đã mô tả rõ bệnh bên trong
            // (vd: ảnh xe nguyên vẹn + "xe ko nổ máy" / "xe đề không nổ, còi không kêu") → KHÔNG chặn oan, chẩn đoán theo triệu chứng!
            int confScore = result.getConfidenceScore() != null ? result.getConfidenceScore() : 0;
            String issueLower = result.getDiagnosedIssue() != null ? result.getDiagnosedIssue().toLowerCase() : "";
            boolean lowConfidenceOrIrrelevant = guardLowConfidence && (confScore < 40
                    || issueLower.contains("không liên quan")
                    || issueLower.contains("không hợp lệ")
                    || issueLower.contains("không phát hiện dấu hiệu hư hỏng"));
            if (lowConfidenceOrIrrelevant && hasSymptom && hasConcreteVehicleSymptom(symptom)) {
                log.info("[Gemini AI] Ảnh xe nguyên vẹn nhưng có triệu chứng rõ ràng ('{}') → giữ luồng chẩn đoán theo mô tả thay vì chặn oan.", symptom);
                AiDiagnosisResponse recovered = fallbackRuleBasedDiagnosis(vehicleType, vehicleModel, symptom, energyType, "");
                recovered.setImageVehicleType(image);
                recovered.setSymptomVehicleType(described);
                recovered.setImageMotorbikeSubtype(imageSubtype);
                recovered.setSymptomMotorbikeSubtype(describedSubtype);
                recovered.setImageEnergyType(imageEnergy);
                recovered.setSymptomEnergyType(describedEnergy);
                recovered.setNoDamageDetectedInPhoto(false);
                recovered.setInvalidImage(false);
                recovered.setInvalidDescription(false);
                return recovered;
            }
            if (lowConfidenceOrIrrelevant) {
                result.setInvalidImage(hasAttachedPhotos && !hasSymptom);
                result.setInvalidDescription(hasSymptom || !hasAttachedPhotos);
            } else {
                result.setInvalidImage(false);
                result.setInvalidDescription(false);
            }
            return result;
        }

        log.info("[AI] Đầu vào không khớp/không hợp lệ: khách chọn {} ({} / sub={} / energy={}), ảnh={} (count={}, multi={}, noDmg={}, sub={}, energy={}), mô tả={} (sub={}, energy={})",
                vehicleType, vehicleModel, selectedMotorbikeSubtype, selectedEnergyType,
                image, attachedPhotoCount, multipleTypesInPhotos, noDamageInPhoto, imageSubtype, imageEnergy, described, describedSubtype, describedEnergy);
        return AiDiagnosisResponse.builder()
                .diagnosedIssue(issue)
                .confidence("THAP")
                .confidenceScore(noDamageInPhoto && !multipleTypesInPhotos ? 15 : 10)
                .severity("NHE")
                .emergencyAdvice(advice)
                .suggestedIssueType("OTHER")
                .suggestedService(invalidImage ? "Chụp lại ảnh sự cố" : "Sửa lại mô tả đúng xe")
                .autoFilledNote(invalidImage ? "Cần thợ kiểm tra trực tiếp (ảnh gửi chưa hợp lệ hoặc chưa thấy rõ hư hỏng)" : "Cần thợ kiểm tra trực tiếp (mô tả không hợp lệ)")
                .troubleshootingSteps(List.of(
                        retryStep,
                        "Kiểm tra lại loại xe, hình ảnh và mô tả triệu chứng ở mục trên"))
                .imageVehicleType(image)
                .symptomVehicleType(described)
                .imageMotorbikeSubtype(imageSubtype)
                .symptomMotorbikeSubtype(describedSubtype)
                .imageEnergyType(imageEnergy)
                .symptomEnergyType(describedEnergy)
                .multipleVehicleTypesInPhotos(multipleTypesInPhotos)
                .hasIrrelevantPhotoInBatch(hasIrrelevantInBatch)
                .noDamageDetectedInPhoto(noDamageInPhoto)
                .invalidImage(invalidImage)
                .invalidDescription(invalidDescription)
                .build();
    }

    private AiDiagnosisResponse buildEnergyMismatchResponse(boolean invalidImage, String vehicleType, String vehicleModel,
                                                            String selectedEnergyType, String detectedEnergyType,
                                                            String image, String described, String imageSubtype,
                                                            String describedSubtype, String imageEnergy, String describedEnergy) {
        String selEnergyLabel = energyTypeLabel(selectedEnergyType, vehicleType);
        String detEnergyLabel = energyTypeLabel(detectedEnergyType, vehicleType);
        String modelHint = StringUtils.hasText(vehicleModel) ? " (" + vehicleModel + ")" : "";
        String issue = invalidImage
                ? String.format("Ảnh không hợp lệ: ảnh là %s, không khớp loại xe đã chọn (%s)", detEnergyLabel, selEnergyLabel)
                : String.format("Mô tả không hợp lệ: mô tả nói về %s, không khớp loại xe đã chọn (%s)", detEnergyLabel, selEnergyLabel);
        String advice = invalidImage
                ? String.format("Bạn đang chọn %s%s nhưng ảnh gửi lên lại là %s. Vui lòng chụp lại đúng chiếc %s đang gặp sự cố, hoặc chọn lại đúng %s ở mục trên.",
                selEnergyLabel, modelHint, detEnergyLabel, selEnergyLabel, detEnergyLabel)
                : String.format("Bạn đang chọn %s%s nhưng mô tả/giọng nói lại nói về %s. Vui lòng sửa lại mô tả đúng với chiếc %s của bạn, hoặc chọn lại đúng %s ở mục trên.",
                selEnergyLabel, modelHint, detEnergyLabel, selEnergyLabel, detEnergyLabel);
        String retryStep = invalidImage
                ? "Chụp lại ảnh đúng chiếc " + selEnergyLabel + " hoặc chọn lại đúng dòng xe ở bước trên"
                : "Sửa lại mô tả/giọng nói đúng với " + selEnergyLabel + " hoặc chọn lại đúng dòng xe ở bước trên";

        log.info("[Gemini AI] Lệch xe xăng/điện: khách chọn {} ({} / {}), ảnh={} ({}), mô tả={} ({})",
                vehicleType, vehicleModel, selectedEnergyType, image, imageEnergy, described, describedEnergy);
        return AiDiagnosisResponse.builder()
                .diagnosedIssue(issue)
                .confidence("THAP")
                .confidenceScore(10)
                .severity("NHE")
                .emergencyAdvice(advice)
                .suggestedIssueType("OTHER")
                .suggestedService(invalidImage ? "Chụp lại ảnh đúng xe" : "Sửa lại mô tả đúng xe")
                .autoFilledNote(invalidImage ? "Cần thợ kiểm tra trực tiếp (ảnh gửi không khớp xe xăng/điện)" : "Cần thợ kiểm tra trực tiếp (mô tả không khớp xe xăng/điện)")
                .troubleshootingSteps(List.of(
                        retryStep,
                        "Kiểm tra lại loại xe (xe xăng hay xe điện) đã chọn ở mục trên"))
                .imageVehicleType(image)
                .symptomVehicleType(described)
                .imageMotorbikeSubtype(imageSubtype)
                .symptomMotorbikeSubtype(describedSubtype)
                .imageEnergyType(imageEnergy)
                .symptomEnergyType(describedEnergy)
                .invalidImage(invalidImage)
                .invalidDescription(!invalidImage)
                .build();
    }

    private boolean isOtherEnergyType(String detectedEnergy, String selectedEnergy) {
        if (selectedEnergy == null || detectedEnergy == null) {
            return false;
        }
        boolean isDetectedConcrete = "ELECTRIC".equals(detectedEnergy) || "FUEL".equals(detectedEnergy);
        boolean isSelectedConcrete = "ELECTRIC".equals(selectedEnergy) || "FUEL".equals(selectedEnergy);
        return isDetectedConcrete && isSelectedConcrete && !detectedEnergy.equals(selectedEnergy);
    }

    private String energyTypeLabel(String energy, String vehicleType) {
        boolean isCar = "CAR".equalsIgnoreCase(vehicleType);
        if ("ELECTRIC".equals(energy)) {
            return isCar ? "ô tô điện" : "xe máy điện";
        }
        if ("FUEL".equals(energy)) {
            return isCar ? "ô tô xăng/dầu" : "xe máy xăng";
        }
        return isCar ? "ô tô" : "xe máy";
    }

    private boolean isOtherVehicleType(String detected, String selected) {
        return ("CAR".equals(detected) || "MOTORBIKE".equals(detected)) && !detected.equals(selected);
    }

    /** Bộ phận mô tả nhắc tới mà dòng xe khách chọn không có, kèm lý do hiển thị cho khách. */
    record MissingPart(String part, String reason) {}

    private static final String WORD_BEFORE = "(?<![\\p{L}\\p{N}])";
    private static final String WORD_AFTER = "(?![\\p{L}\\p{N}])";
    private static final java.util.regex.Pattern CHAIN_PARTS = java.util.regex.Pattern.compile(WORD_BEFORE
            + "(dây sên|day sen|sên|xích|xich|nhông|nhong|sên dĩa|nhông sên dĩa)" + WORD_AFTER);
    private static final java.util.regex.Pattern GEAR_LEVER = java.util.regex.Pattern.compile(WORD_BEFORE
            + "(cần số|cần sang số|sang số|vào số|về số|đạp số|lên số|xuống số|sang so|vao so)" + WORD_AFTER);
    private static final java.util.regex.Pattern CLUTCH_LEVER = java.util.regex.Pattern.compile(WORD_BEFORE
            + "(tay côn|côn tay|bóp côn|dây côn|cần côn|nhả côn)" + WORD_AFTER);
    private static final java.util.regex.Pattern SMARTKEY = java.util.regex.Pattern.compile(WORD_BEFORE
            + "(smartkey|smart key|smart-key|chìa khóa thông minh|chìa khoá thông minh|khóa thông minh|khoá thông minh|khóa smartkey|khoá smartkey)"
            + WORD_AFTER);

    /**
     * Mô tả nhắc tới bộ phận mà dòng xe máy khách chọn không có: xe tay ga không có dây sên / cần số / tay côn,
     * xe số không có smartkey / tay côn. Chỉ áp khi biết rõ dòng xe (khách chọn xe đã lưu hoặc gõ tên dòng xe).
     * Super Cub C125 là xe số có smartkey ⇒ bỏ qua luật smartkey với dòng "Cub".
     */
    static MissingPart findMissingPart(String symptom, String selectedSubtype, String vehicleModel) {
        if (!StringUtils.hasText(symptom) || selectedSubtype == null) {
            return null;
        }
        String lower = symptom.toLowerCase();
        String model = vehicleModel != null ? vehicleModel.toLowerCase() : "";
        if ("SCOOTER".equals(selectedSubtype)) {
            if (CHAIN_PARTS.matcher(lower).find()) {
                return new MissingPart("dây sên (xích)", "xe tay ga truyền động bằng dây curoa, không có dây sên / xích");
            }
            if (GEAR_LEVER.matcher(lower).find()) {
                return new MissingPart("cần số", "xe tay ga dùng hộp số tự động, không có cần số để sang số");
            }
            if (CLUTCH_LEVER.matcher(lower).find()) {
                return new MissingPart("tay côn", "xe tay ga không có tay côn / dây côn");
            }
        } else if ("UNDERBONE".equals(selectedSubtype)) {
            if (SMARTKEY.matcher(lower).find() && !model.contains("cub")) {
                return new MissingPart("chìa khóa thông minh (smartkey)",
                        "các dòng xe số phổ thông dùng chìa khóa cơ, không có chìa khóa thông minh (smartkey)");
            }
            if (CLUTCH_LEVER.matcher(lower).find()) {
                return new MissingPart("tay côn", "xe số dùng côn tự động, không có tay côn / dây côn");
            }
        }
        return null;
    }

    private boolean isOtherMotorbikeSubtype(String detectedSubtype, String selectedSubtype) {
        if (selectedSubtype == null || detectedSubtype == null) {
            return false;
        }
        boolean isConcrete = "SCOOTER".equals(detectedSubtype)
                || "UNDERBONE".equals(detectedSubtype)
                || "CLUTCH".equals(detectedSubtype)
                || "ELECTRIC_BIKE".equals(detectedSubtype);
        return isConcrete && !detectedSubtype.equals(selectedSubtype);
    }

    /**
     * Kiểm tra xem mô tả chữ/voice có chứa triệu chứng sự cố xe thực sự hay không (hỗ trợ cả tiếng Việt viết tắt/không dấu).
     * Dùng để đảm bảo khi khách gửi ảnh xe nguyên vẹn + mô tả bệnh bên trong (vd: "xe ko nổ máy", "đề không nổ, còi không kêu")
     * thì KHÔNG bao giờ bị chặn oan là ảnh không có hư hỏng.
     */
    private boolean hasConcreteVehicleSymptom(String symptom) {
        if (!StringUtils.hasText(symptom)) return false;
        String l = symptom.toLowerCase().trim();
        return l.contains("nổ máy") || l.contains("no may")
                || l.contains("không nổ") || l.contains("ko nổ") || l.contains("k nổ") || l.contains("khong no") || l.contains("ko no")
                || l.contains("không đề") || l.contains("ko đề") || l.contains("k đề") || l.contains("đề không") || l.contains("đề ko") || l.contains("đề k ") || l.contains("de khong") || l.contains("de ko")
                || l.contains("tạch tạch") || l.contains("tach tach")
                || l.contains("chết máy") || l.contains("chet may") || l.contains("tắt máy") || l.contains("tat may")
                || l.contains("còi yếu") || l.contains("còi không kêu") || l.contains("còi ko kêu") || l.contains("coi khong keu") || l.contains("coi yeu")
                || l.contains("hết bình") || l.contains("het binh") || l.contains("ắc quy") || l.contains("acquy") || l.contains("ac quy") || l.contains("hết điện") || l.contains("mất điện") || l.contains("mất nguồn")
                || l.contains("hết xăng") || l.contains("het xang") || l.contains("cạn xăng") || l.contains("kim xăng")
                || l.contains("hết pin") || l.contains("cạn pin") || l.contains("không sạc") || l.contains("lỗi pin")
                || l.contains("thủng lốp") || l.contains("xẹp lốp") || l.contains("cán đinh") || l.contains("bể bánh") || l.contains("be banh") || l.contains("non hơi") || l.contains("nổ lốp")
                || l.contains("hụt ga") || l.contains("hut ga") || l.contains("khựng") || l.contains("giật") || l.contains("không chạy") || l.contains("ko chạy") || l.contains("k chạy") || l.contains("vặn ga")
                || l.contains("bốc khói") || l.contains("khói") || l.contains("mùi khét") || l.contains("bó máy") || l.contains("lúp bê") || l.contains("lupe") || l.contains("ngập nước") || l.contains("thủy kích")
                || l.contains("rò dầu") || l.contains("chảy dầu") || l.contains("chảy nhớt") || l.contains("chảy xăng")
                || l.contains("đứt xích") || l.contains("tuột xích") || l.contains("curoa") || l.contains("bugi") || l.contains("đèn báo") || l.contains("check engine") || l.contains("cá vàng")
                || l.contains("tai nạn") || l.contains("va chạm") || l.contains("đâm") || l.contains("té ngã") || l.contains("gãy") || l.contains("móp") || l.contains("vỡ")
                || l.contains("mất phanh") || l.contains("mất thắng") || l.contains("kẹt phanh") || l.contains("quá nhiệt");
    }

    private String describeSelectedVehicle(String vehicleType, String motorbikeSubtype, String energyType, String vehicleModel) {
        String base;
        if ("MOTORBIKE".equalsIgnoreCase(vehicleType) && motorbikeSubtype != null) {
            base = motorbikeSubtypeLabel(motorbikeSubtype);
        } else if (energyType != null) {
            base = energyTypeLabel(energyType, vehicleType);
        } else {
            base = "CAR".equalsIgnoreCase(vehicleType) ? "ô tô" : "xe máy";
        }
        String modelClean = vehicleModel != null ? vehicleModel.trim() : "";
        boolean genericModel = modelClean.isEmpty()
                || modelClean.equalsIgnoreCase("xe máy") || modelClean.equalsIgnoreCase("xe máy phổ thông")
                || modelClean.equalsIgnoreCase("ô tô") || modelClean.equalsIgnoreCase("ô tô phổ thông")
                || modelClean.equalsIgnoreCase(base);
        return genericModel ? base : base + " (" + modelClean + ")";
    }

    private String describeDetectedVehicle(String detectedType, String detectedSubtype, String detectedEnergy, String fallbackVehicleType) {
        String effectiveType = ("CAR".equals(detectedType) || "MOTORBIKE".equals(detectedType)) ? detectedType : fallbackVehicleType;
        if ("SCOOTER".equals(detectedSubtype) || "UNDERBONE".equals(detectedSubtype)
                || "CLUTCH".equals(detectedSubtype) || "ELECTRIC_BIKE".equals(detectedSubtype)) {
            return motorbikeSubtypeLabel(detectedSubtype);
        }
        if ("ELECTRIC".equals(detectedEnergy) || "FUEL".equals(detectedEnergy)) {
            return energyTypeLabel(detectedEnergy, effectiveType);
        }
        if ("CAR".equals(detectedType)) return "ô tô";
        if ("MOTORBIKE".equals(detectedType)) return "xe máy";
        return "CAR".equalsIgnoreCase(fallbackVehicleType) ? "ô tô" : "xe máy";
    }

    private String motorbikeSubtypeLabel(String subtype) {
        if (subtype == null) return "xe máy";
        return switch (subtype) {
            case "SCOOTER" -> "xe tay ga";
            case "UNDERBONE" -> "xe số";
            case "CLUTCH" -> "xe tay côn";
            case "ELECTRIC_BIKE" -> "xe máy điện";
            default -> "xe máy";
        };
    }

    private record AttachedPhoto(int index, String fileName, String mimeType, String base64Data) {}

    private record PhotoInspection(int index, String vehicleType, String motorbikeSubtype, String energyType,
                                   String vehicleSummary, boolean hasVisibleDamage, String visibleIssue) {}

    /**
     * Khi khách gửi >= 2 ảnh, chạy soi ĐỘC LẬP từng ảnh song song để mỗi ảnh được nhìn kỹ 100%
     * mà không bị nhiễu chéo hay bị LLM lờ đi ảnh số 2/3.
     */
    private List<PhotoInspection> inspectPhotosIndependently(String endpoint, String modelToUse, List<AttachedPhoto> photos) {
        List<java.util.concurrent.CompletableFuture<PhotoInspection>> futures = new ArrayList<>();
        for (AttachedPhoto photo : photos) {
            futures.add(java.util.concurrent.CompletableFuture.supplyAsync(() -> inspectSinglePhoto(endpoint, modelToUse, photo)));
        }
        List<PhotoInspection> results = new ArrayList<>();
        for (java.util.concurrent.CompletableFuture<PhotoInspection> f : futures) {
            try {
                PhotoInspection pi = f.join();
                if (pi != null) {
                    results.add(pi);
                }
            } catch (Exception ex) {
                log.warn("[Gemini AI] Lỗi soi ảnh độc lập: {}", ex.getMessage());
            }
        }
        results.sort(Comparator.comparingInt(PhotoInspection::index));
        return results;
    }

    private PhotoInspection inspectSinglePhoto(String endpoint, String modelToUse, AttachedPhoto photo) {
        try {
            String prompt = """
                    Hãy quan sát DUY NHẤT bức ảnh này và trả về JSON thuần (không giải thích thêm):
                    {
                      "vehicleType": "CAR hoặc MOTORBIKE hoặc NOT_VEHICLE hoặc UNCLEAR",
                      "motorbikeSubtype": "SCOOTER hoặc UNDERBONE hoặc CLUTCH hoặc ELECTRIC_BIKE hoặc UNCLEAR hoặc NOT_APPLICABLE",
                      "energyType": "ELECTRIC hoặc FUEL hoặc UNCLEAR hoặc NOT_APPLICABLE",
                      "vehicleSummary": "Mô tả rất ngắn dòng xe/màu xe (vd: Xe số Honda Wave xanh, Xe tay ga Honda Vision trắng, Ô tô Vios bạc, Không phải xe)",
                      "hasVisibleDamage": true hoặc false,
                      "visibleIssue": "Sự cố/hư hỏng nhìn thấy rõ trong ảnh (vd: thủng lốp cán đinh, vỡ yếm, đèn báo lỗi táp-lô, rò dầu) hoặc NONE nếu xe nguyên vẹn không thấy hỏng"
                    }
                    Quy tắc phân biệt bắt buộc:
                    - SCOOTER (xe tay ga): sàn để chân phẳng/gồ không có cần số móc chân trái, có bầu nồi dây curoa CVT liền bánh sau (Vision, Lead, SH, SH Mode, Air Blade, Vario, Click, NVX, Grande, Janus, Vespa, Liberty, PCX...).
                    - UNDERBONE (xe số): có cần số móc ở chân trái, hộp xích / nhông sên dĩa, gác chân sắt (Wave, Dream, Sirius, Future, Jupiter, Blade, Cub...).
                    - CLUTCH (xe tay côn): có tay côn bên trái ghi-đông, nhông sên dĩa hở, dáng thể thao (Exciter, Winner, Raider, Sonic, CBR, R15...).
                    - ELECTRIC_BIKE (xe máy điện): không ống xả/bô máy, màn hình % pin, động cơ điện trục bánh sau hoặc VinFast Klara/Feliz/Evo/Theon, Dat Bike, Yadea, Pega.
                    - Nếu ảnh chụp quá cận (vd chỉ thấy đúng mặt lốp dính đinh không thấy thân xe) thì motorbikeSubtype="UNCLEAR", energyType="UNCLEAR".
                    - BẮT BUỘC đặt vehicleType="NOT_VEHICLE", motorbikeSubtype="NOT_APPLICABLE", energyType="NOT_APPLICABLE", hasVisibleDamage=false nếu ảnh KHÔNG phải xe/bộ phận xe (ví dụ: người, chân dung, phong cảnh, cây cối, ly nước, cốc cà phê, đồ ăn, bàn ghế, laptop, màn hình, thú cưng, giấy tờ, ảnh đen/mờ).
                    """;

            List<Map<String, Object>> parts = List.of(
                    Map.of("text", prompt),
                    Map.of("inlineData", Map.of("mimeType", photo.mimeType(), "data", photo.base64Data()))
            );
            Map<String, Object> genConfig = new HashMap<>();
            genConfig.put("responseMimeType", "application/json");
            genConfig.put("temperature", 0.0);
            if (modelToUse.contains("gemini-3-flash")) {
                genConfig.put("thinkingConfig", Map.of("thinkingBudget", 0));
            }
            Map<String, Object> body = Map.of(
                    "contents", List.of(Map.of("parts", parts)),
                    "generationConfig", genConfig
            );
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            ResponseEntity<String> resp = restTemplate.postForEntity(endpoint, new HttpEntity<>(body, headers), String.class);
            if (!resp.getStatusCode().is2xxSuccessful() || resp.getBody() == null) {
                return null;
            }
            JsonNode root = objectMapper.readTree(resp.getBody());
            JsonNode partsNode = root.path("candidates").path(0).path("content").path("parts");
            String text = "";
            if (partsNode.isArray()) {
                for (JsonNode p : partsNode) {
                    if (p.has("text") && StringUtils.hasText(p.get("text").asText())) {
                        text = p.get("text").asText();
                        break;
                    }
                }
            }
            if (!StringUtils.hasText(text)) return null;
            JsonNode node = objectMapper.readTree(cleanJsonOutput(text));
            String vt = node.path("vehicleType").asText("UNCLEAR").trim().toUpperCase();
            String ms = "MOTORBIKE".equals(vt) ? node.path("motorbikeSubtype").asText("UNCLEAR").trim().toUpperCase() : "NOT_APPLICABLE";
            String en = ("NOT_VEHICLE".equals(vt)) ? "NOT_APPLICABLE" : node.path("energyType").asText("UNCLEAR").trim().toUpperCase();
            if ("UNCLEAR".equals(en)) {
                if ("ELECTRIC_BIKE".equals(ms)) en = "ELECTRIC";
                else if ("SCOOTER".equals(ms) || "UNDERBONE".equals(ms) || "CLUTCH".equals(ms)) en = "FUEL";
            }
            String summary = node.path("vehicleSummary").asText("").trim();
            boolean hasDmg = node.path("hasVisibleDamage").asBoolean(true);
            String visibleIssue = node.path("visibleIssue").asText("NONE").trim();
            if ("NONE".equalsIgnoreCase(visibleIssue) || visibleIssue.isEmpty()) {
                hasDmg = false;
            }
            log.info("[Gemini AI] Soi độc lập Ảnh #{}: type={}, sub={}, energy={}, dmg={}, xe=[{}], lỗi=[{}]",
                    photo.index(), vt, ms, en, hasDmg, summary, visibleIssue);
            return new PhotoInspection(photo.index(), vt, ms, en, summary, hasDmg, visibleIssue);
        } catch (Exception e) {
            log.warn("[Gemini AI] Không thể soi độc lập Ảnh #{}: {}", photo.index(), e.getMessage());
            return null;
        }
    }

    /**
     * Đối chiếu cứng bằng Java giữa TẤT CẢ các ảnh khi khách gửi >= 2 ảnh.
     * Chặn ngay nếu: có ảnh không phải xe, ảnh 1 & ảnh 2 thuộc 2 loại xe / phân khúc / nhiên liệu khác nhau,
     * hoặc ảnh không khớp xe khách chọn, hoặc toàn bộ ảnh là xe nguyên vẹn và không có mô tả.
     */
    private AiDiagnosisResponse validateMultiPhotoConsistency(List<PhotoInspection> inspections,
                                                              String selectedVehicleType,
                                                              String vehicleModel,
                                                              String selectedMotorbikeSubtype,
                                                              String selectedEnergyType,
                                                              boolean hasSymptom) {
        if (inspections == null || inspections.size() < 2) {
            return null;
        }

        // 1. Kiểm tra ảnh không liên quan đến xe (phong cảnh, người, ly nước, đồ ăn...)
        List<PhotoInspection> nonVehiclePhotos = inspections.stream()
                .filter(p -> "NOT_VEHICLE".equals(p.vehicleType()))
                .toList();
        if (!nonVehiclePhotos.isEmpty()) {
            boolean allNonVehicle = nonVehiclePhotos.size() == inspections.size();
            String nonVehIndices = nonVehiclePhotos.stream()
                    .map(p -> "Ảnh " + p.index())
                    .collect(java.util.stream.Collectors.joining(", "));
            String issue = "Chỉ gửi ảnh của phương tiện gặp vấn đề, không gửi ảnh khác";
            String advice = allNonVehicle
                    ? "Các ảnh bạn gửi không liên quan đến phương tiện (phong cảnh, người, ly nước, đồ ăn...). Vui lòng chỉ chụp và gửi ảnh của phương tiện đang gặp sự cố để AI chẩn đoán."
                    : String.format("%s không liên quan đến phương tiện (ví dụ: phong cảnh, người, ly nước, đồ ăn...). Vui lòng xóa ảnh không liên quan và chỉ gửi ảnh của phương tiện đang gặp vấn đề.",
                            nonVehIndices);
            return AiDiagnosisResponse.builder()
                    .diagnosedIssue(issue)
                    .confidence("THAP")
                    .confidenceScore(10)
                    .severity("NHE")
                    .emergencyAdvice(advice)
                    .suggestedIssueType("OTHER")
                    .suggestedService("Chỉ gửi ảnh phương tiện gặp sự cố")
                    .autoFilledNote("Cần thợ kiểm tra trực tiếp (có ảnh không liên quan đến phương tiện)")
                    .troubleshootingSteps(List.of(
                            "Xóa ảnh không liên quan (phong cảnh, người, ly nước, đồ ăn...)",
                            "Chỉ gửi ảnh của phương tiện đang gặp vấn đề rồi bấm chẩn đoán lại"))
                    .imageVehicleType("NOT_VEHICLE")
                    .hasIrrelevantPhotoInBatch(true)
                    .multipleVehicleTypesInPhotos(false)
                    .invalidImage(true)
                    .invalidDescription(false)
                    .build();
        }

        // 2. Đối chiếu cặp ảnh: khác CAR/MOTORBIKE, khác phân khúc xe máy (xe số vs xe ga vs xe côn vs xe điện), hoặc khác Xăng/Điện
        for (int i = 0; i < inspections.size(); i++) {
            for (int j = i + 1; j < inspections.size(); j++) {
                PhotoInspection a = inspections.get(i);
                PhotoInspection b = inspections.get(j);
                boolean diffVehicle = ("CAR".equals(a.vehicleType()) || "MOTORBIKE".equals(a.vehicleType()))
                        && ("CAR".equals(b.vehicleType()) || "MOTORBIKE".equals(b.vehicleType()))
                        && !a.vehicleType().equals(b.vehicleType());
                boolean diffSubtype = isOtherMotorbikeSubtype(a.motorbikeSubtype(), b.motorbikeSubtype());
                boolean diffEnergy = isOtherEnergyType(a.energyType(), b.energyType());

                if (diffVehicle || diffSubtype || diffEnergy) {
                    String labelA = describeInspectedPhoto(a);
                    String labelB = describeInspectedPhoto(b);
                    log.info("[Gemini AI] Chặn đa ảnh khác loại xe: Ảnh {} ({}) vs Ảnh {} ({})", a.index(), labelA, b.index(), labelB);
                    return AiDiagnosisResponse.builder()
                            .diagnosedIssue("Vui lòng chỉ gửi ảnh của 1 xe duy nhất để phân tích")
                            .confidence("THAP")
                            .confidenceScore(10)
                            .severity("NHE")
                            .emergencyAdvice(String.format(
                                    "Hệ thống phát hiện bạn đang gửi ảnh của 2 loại xe khác nhau (Ảnh %d là %s, Ảnh %d là %s). Vui lòng xóa ảnh thừa và chỉ gửi ảnh của 1 chiếc xe duy nhất đang gặp sự cố để AI phân tích chính xác.",
                                    a.index(), labelA, b.index(), labelB))
                            .suggestedIssueType("OTHER")
                            .suggestedService("Chỉ gửi ảnh 1 xe duy nhất")
                            .autoFilledNote("Cần thợ kiểm tra trực tiếp (ảnh gửi chứa nhiều loại xe khác nhau)")
                            .troubleshootingSteps(List.of(
                                    "Xóa bớt ảnh, chỉ giữ lại ảnh chụp đúng 1 chiếc xe duy nhất bạn đang gặp sự cố",
                                    "Kiểm tra lại loại xe đã chọn ở mục trên rồi bấm chẩn đoán lại"))
                            .imageVehicleType(a.vehicleType())
                            .imageMotorbikeSubtype(a.motorbikeSubtype())
                            .imageEnergyType(a.energyType())
                            .multipleVehicleTypesInPhotos(true)
                            .invalidImage(true)
                            .invalidDescription(false)
                            .build();
                }
            }
        }

        // 3. Kiểm tra từng ảnh có khớp loại xe / phân khúc / nhiên liệu khách đã chọn không
        for (PhotoInspection p : inspections) {
            boolean wrongType = isOtherVehicleType(p.vehicleType(), selectedVehicleType);
            boolean wrongEnergy = isOtherEnergyType(p.energyType(), selectedEnergyType);
            boolean wrongSubtype = isOtherMotorbikeSubtype(p.motorbikeSubtype(), selectedMotorbikeSubtype);
            if (wrongType || wrongEnergy || wrongSubtype) {
                String selDesc = describeSelectedVehicle(selectedVehicleType, selectedMotorbikeSubtype, selectedEnergyType, vehicleModel);
                String imgDesc = describeInspectedPhoto(p);
                if (hasSymptom) {
                    return AiDiagnosisResponse.builder()
                            .diagnosedIssue("Ảnh và mô tả không khớp trên 1 loại phương tiện")
                            .confidence("THAP")
                            .confidenceScore(10)
                            .severity("NHE")
                            .emergencyAdvice(String.format(
                                    "Bạn đang chọn %s nhưng Ảnh %d gửi lên lại là %s. Ảnh và mô tả không khớp trên 1 loại phương tiện — vui lòng gửi đúng ảnh và mô tả của %s để AI phân tích chính xác.",
                                    selDesc, p.index(), imgDesc, selDesc))
                            .suggestedIssueType("OTHER")
                            .suggestedService("Chỉnh lại ảnh & mô tả khớp cùng 1 xe")
                            .autoFilledNote("Cần thợ kiểm tra trực tiếp (ảnh và mô tả không khớp trên 1 loại phương tiện)")
                            .troubleshootingSteps(List.of(
                                    "Chụp lại ảnh đúng chiếc " + selDesc + " sao cho khớp với mô tả",
                                    "Kiểm tra lại loại xe và mô tả ở mục trên"))
                            .imageVehicleType(p.vehicleType())
                            .imageMotorbikeSubtype(p.motorbikeSubtype())
                            .imageEnergyType(p.energyType())
                            .invalidImage(true)
                            .invalidDescription(false)
                            .build();
                }
                if (wrongType) {
                    String selLabel = "CAR".equals(selectedVehicleType) ? "ô tô" : "xe máy";
                    String imgLabel = "CAR".equals(p.vehicleType()) ? "ô tô" : "xe máy";
                    return AiDiagnosisResponse.builder()
                            .diagnosedIssue(String.format("Ảnh không hợp lệ: Ảnh %d là %s, không khớp loại xe đã chọn (%s)", p.index(), imgLabel, selLabel))
                            .confidence("THAP")
                            .confidenceScore(10)
                            .severity("NHE")
                            .emergencyAdvice(String.format("Bạn đã chọn %s nhưng Ảnh %d gửi lên là %s. Vui lòng chụp lại đúng chiếc %s đang gặp sự cố, hoặc đổi loại xe nếu chọn nhầm.",
                                    selLabel, p.index(), imgLabel, selLabel))
                            .suggestedIssueType("OTHER")
                            .suggestedService("Chụp lại ảnh đúng xe")
                            .autoFilledNote("Cần thợ kiểm tra trực tiếp (ảnh không khớp loại xe)")
                            .troubleshootingSteps(List.of("Chụp lại ảnh đúng chiếc " + selLabel + " đang gặp sự cố"))
                            .imageVehicleType(p.vehicleType())
                            .invalidImage(true)
                            .invalidDescription(false)
                            .build();
                }
                if (wrongEnergy) {
                    return buildEnergyMismatchResponse(true, selectedVehicleType, vehicleModel, selectedEnergyType, p.energyType(),
                            p.vehicleType(), "NOT_MENTIONED", p.motorbikeSubtype(), "NOT_MENTIONED", p.energyType(), "NOT_MENTIONED");
                }
                String imgSubLabel = motorbikeSubtypeLabel(p.motorbikeSubtype());
                String selSubLabel = motorbikeSubtypeLabel(selectedMotorbikeSubtype);
                String modelHint = StringUtils.hasText(vehicleModel) ? " (" + vehicleModel + ")" : "";
                return AiDiagnosisResponse.builder()
                        .diagnosedIssue(String.format("Ảnh không hợp lệ: Ảnh %d là %s, không khớp dòng xe đã chọn (%s)", p.index(), imgSubLabel, selSubLabel))
                        .confidence("THAP")
                        .confidenceScore(10)
                        .severity("NHE")
                        .emergencyAdvice(String.format("Bạn đang chọn %s%s nhưng Ảnh %d gửi lên lại là %s. Vui lòng chỉ chụp đúng chiếc %s đang gặp sự cố, hoặc chọn lại đúng %s ở mục trên.",
                                selSubLabel, modelHint, p.index(), imgSubLabel, selSubLabel, imgSubLabel))
                        .suggestedIssueType("OTHER")
                        .suggestedService("Chụp lại ảnh đúng xe")
                        .autoFilledNote("Cần thợ kiểm tra trực tiếp (ảnh không khớp dòng xe)")
                        .troubleshootingSteps(List.of("Chụp lại ảnh đúng chiếc " + selSubLabel + " hoặc chọn lại đúng dòng xe ở bước trên"))
                        .imageVehicleType(p.vehicleType())
                        .imageMotorbikeSubtype(p.motorbikeSubtype())
                        .imageEnergyType(p.energyType())
                        .invalidImage(true)
                        .invalidDescription(false)
                        .build();
            }
        }

        // 4. Nếu tất cả các ảnh đều là xe nguyên vẹn không thấy dấu hiệu hỏng và khách không nhập mô tả
        boolean anyVisibleDamage = inspections.stream().anyMatch(PhotoInspection::hasVisibleDamage);
        if (!anyVisibleDamage && !hasSymptom) {
            PhotoInspection first = inspections.get(0);
            return AiDiagnosisResponse.builder()
                    .diagnosedIssue("Không phát hiện dấu hiệu hư hỏng trong ảnh")
                    .confidence("THAP")
                    .confidenceScore(15)
                    .severity("NHE")
                    .emergencyAdvice("Các ảnh bạn gửi đều là xe nguyên vẹn, chưa thấy rõ vị trí hư hỏng và chưa có mô tả triệu chứng. Vui lòng chụp lại cận cảnh bộ phận gặp sự cố (lốp xẹp, đèn báo lỗi táp-lô, chỗ vỡ/rò dầu...) hoặc nhập/nói rõ tình trạng xe.")
                    .suggestedIssueType("OTHER")
                    .suggestedService("Chụp lại ảnh sự cố")
                    .autoFilledNote("Cần thợ kiểm tra trực tiếp (ảnh xe nguyên vẹn, chưa rõ hư hỏng)")
                    .troubleshootingSteps(List.of(
                            "Chụp lại ảnh cận cảnh vị trí hư hỏng trên xe",
                            "Hoặc nhập chữ / bấm micro nói rõ triệu chứng xe đang gặp phải"))
                    .imageVehicleType(first.vehicleType())
                    .imageMotorbikeSubtype(first.motorbikeSubtype())
                    .imageEnergyType(first.energyType())
                    .noDamageDetectedInPhoto(true)
                    .invalidImage(true)
                    .invalidDescription(false)
                    .build();
        }

        return null;
    }

    private String describeInspectedPhoto(PhotoInspection p) {
        if ("CAR".equals(p.vehicleType())) {
            if ("ELECTRIC".equals(p.energyType())) return "ô tô điện";
            if ("FUEL".equals(p.energyType())) return "ô tô xăng/dầu";
            return "ô tô";
        }
        if ("MOTORBIKE".equals(p.vehicleType())) {
            if ("SCOOTER".equals(p.motorbikeSubtype()) || "UNDERBONE".equals(p.motorbikeSubtype())
                    || "CLUTCH".equals(p.motorbikeSubtype()) || "ELECTRIC_BIKE".equals(p.motorbikeSubtype())) {
                return motorbikeSubtypeLabel(p.motorbikeSubtype());
            }
            if ("ELECTRIC".equals(p.energyType())) return "xe máy điện";
            if ("FUEL".equals(p.energyType())) return "xe máy xăng";
            return "xe máy";
        }
        return StringUtils.hasText(p.vehicleSummary()) ? p.vehicleSummary() : "không xác định";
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
        if ((lower.contains("đề") || lower.contains("de "))
                && (lower.contains("không") || lower.contains("ko") || lower.contains("k ") || lower.contains("khong")
                    || lower.contains("tạch") || lower.contains("yếu") || lower.contains("bình") || lower.contains("ắc quy") || lower.contains("acquy"))
                || lower.contains("hết điện") || lower.contains("mất điện") || lower.contains("hết bình")
                || lower.contains("còi không kêu") || lower.contains("còi ko kêu") || lower.contains("còi yếu")) {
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
                || lower.contains("hụt ga") || lower.contains("không nổ") || lower.contains("ko nổ") || lower.contains("k nổ")
                || lower.contains("khong no") || lower.contains("ko no") || lower.contains("nổ máy")
                || lower.contains("curoa") || lower.contains("nhớt") || lower.contains("bó máy") || lower.contains("lúp bê")
                || lower.contains("bugi") || lower.contains("khói") || lower.contains("đèn fi") || lower.contains("cá vàng")) {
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
        if (lower.contains("tắt máy") || lower.contains("chết máy") || lower.contains("không chạy")
                || lower.contains("vặn ga") || lower.contains("tay ga") || lower.contains("động cơ")
                || lower.contains("mô-tơ") || lower.contains("motor") || lower.contains("ic")
                || lower.contains("báo lỗi") || lower.contains("khói") || lower.contains("chập")) {
            return "ENGINE_FAILURE";
        }
        return "OTHER";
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
        List<JsonNode> candidates = new ArrayList<>();
        List<Set<String>> candidateTerms = new ArrayList<>();
        // Độ hiếm của từ tính trên MỌI ca bệnh cùng loại xe / động cơ (không chỉ ca cùng nhãn): nhóm va chạm của ô tô
        // xăng chỉ có 1 ca (đèn cảnh báo túi khí) ⇒ tính trong nhóm thì "đèn", "chạm" đều "hiếm" và câu "móp xe, vỡ
        // đèn" bị gán nhầm thành lỗi túi khí (ảnh thật 2026-12-17)
        List<Set<String>> poolTerms = new ArrayList<>();
        for (JsonNode node : faultKnowledgeBase) {
            String nodeVehicle = node.path("vehicle_type").asText("");
            if (!"BOTH".equalsIgnoreCase(nodeVehicle) && StringUtils.hasText(vehicleType) && !vehicleType.equalsIgnoreCase(nodeVehicle)) {
                continue;
            }
            if (!powertrainMatches(node, electric)) {
                continue;
            }
            Set<String> terms = knowledgeTerms(node.path("symptom").asText("") + " . "
                    + node.path("diagnosed_issue").asText("") + " . " + node.path("category").asText(""));
            poolTerms.add(terms);
            if (requiredIssueType != null && !requiredIssueType.equals(node.path("suggested_issue_type").asText())) {
                continue;
            }
            candidates.add(node);
            candidateTerms.add(terms);
        }
        if (candidates.isEmpty()) {
            return null;
        }

        // Từ / cụm có mặt ở quá nhiều ca bệnh không giúp phân biệt nguyên nhân → bỏ qua
        int maxDf = Math.max(2, poolTerms.size() / 4);
        JsonNode bestMatch = null;
        int maxScore = 0;
        Set<String> queryTerms = knowledgeTerms(lower);
        for (int i = 0; i < candidates.size(); i++) {
            int score = 0;
            for (String term : queryTerms) {
                if (!candidateTerms.get(i).contains(term)) continue;
                long df = poolTerms.stream().filter(t -> t.contains(term)).count();
                if (df > maxDf) continue;
                // Cụm 2 âm tiết ("ngập nước", "dây curoa") mới là từ có nghĩa; âm tiết hiếm được cộng thêm
                score += term.indexOf(' ') >= 0 ? 3 : (df <= 2 ? 2 : 1);
            }
            if (score > maxScore) {
                maxScore = score;
                bestMatch = candidates.get(i);
            }
        }
        // Mô tả chung chung ("đang đi thì tắt máy") không đủ điểm → dùng mẫu chung của nhóm sự cố,
        // không gán bừa một nguyên nhân cụ thể (vd. "ngập nước")
        return maxScore >= 4 ? bestMatch : null;
    }

    /** Âm tiết không mang nghĩa phân biệt nguyên nhân khi so mô tả với kho tri thức. */
    private static final Set<String> KNOWLEDGE_MATCH_STOP_WORDS = java.util.stream.Stream.concat(
            KNOWLEDGE_STOP_WORDS.stream(),
            java.util.stream.Stream.of("máy", "đang", "đi", "thì", "rồi", "lại", "khi", "tự", "nhiên", "lúc", "đột",
                    "ngột", "thấy", "nó", "mình", "em", "anh", "chị", "bỗng", "dưng", "vẫn", "đã", "ra", "một", "các",
                    "những", "mà", "nên", "do", "vì", "hay", "hoặc", "chạy", "tắt", "chết", "nổ", "xong", "qua", "lên",
                    "xuống", "trên", "dưới", "sau", "trước", "ở", "chỗ", "đường", "giữa"))
            .collect(java.util.stream.Collectors.toUnmodifiableSet());

    /**
     * Tập từ để so khớp: âm tiết có nghĩa + cụm 2 âm tiết liền nhau đều có nghĩa. So theo từ trọn vẹn
     * (không so chuỗi con: "đi" không được khớp "điện").
     */
    static Set<String> knowledgeTerms(String text) {
        List<String> tokens = new ArrayList<>();
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("[\\p{L}\\p{N}]+").matcher(text.toLowerCase());
        while (m.find()) {
            tokens.add(m.group());
        }
        Set<String> terms = new HashSet<>();
        for (int i = 0; i < tokens.size(); i++) {
            String a = tokens.get(i);
            boolean aUseful = a.length() >= 2 && !KNOWLEDGE_MATCH_STOP_WORDS.contains(a);
            if (aUseful) {
                terms.add(a);
                if (i + 1 < tokens.size()) {
                    String b = tokens.get(i + 1);
                    if (b.length() >= 2 && !KNOWLEDGE_MATCH_STOP_WORDS.contains(b)) {
                        terms.add(a + " " + b);
                    }
                }
            }
        }
        return terms;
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
        if (ml.uncertain()) {
            // Dưới ngưỡng tự tin: không khẳng định tên bệnh (vd. câu không liên quan tới xe vẫn ra một nhãn ~30%)
            diagnosedIssue = "OTHER".equals(issueType)
                    ? "Chưa xác định được sự cố — cần mô tả rõ hơn hoặc ảnh chụp chỗ hư hỏng"
                    : "Chưa chắc chắn — có thể: " + diagnosedIssue;
        }
        List<String> steps = new ArrayList<>(match != null ? knowledgeSteps(match) : template.steps());

        int score = (int) Math.round(ml.confidence() * 100);
        String confidence = ml.uncertain() ? "CAN_KIEM_TRA" : (score >= 75 ? "CAO" : "TRUNG_BINH");

        String service = match != null ? match.path("suggested_service").asText(template.service()) : template.service();
        String severity = match != null ? match.path("severity").asText(template.severity()) : template.severity();
        // Sự cố phụ (ảnh thấy sự cố khác mô tả, 2 ảnh 2 sự cố, hoặc mô tả gợi ý sự cố khác ảnh): báo hết để thợ mang đủ đồ
        List<MlServiceClient.Secondary> extras = new ArrayList<>();
        if (ml.hasFlag(MlServiceClient.FLAG_MULTIPLE_ISSUES)) {
            Set<String> seen = new HashSet<>(Set.of(issueType));
            for (MlServiceClient.Secondary sec : ml.secondaryLabels()) {
                if (ISSUE_TYPES.contains(sec.label()) && seen.add(sec.label())) {
                    extras.add(sec);
                }
            }
        }
        if (!extras.isEmpty()) {
            // Nhãn chính lấy từ ảnh khi mô tả chỉ là sự cố phụ, hoặc khi ml-service kết luận theo ảnh
            boolean primaryFromImage = "IMAGE".equals(ml.decidedBy())
                    || extras.stream().anyMatch(e -> MlServiceClient.SOURCE_TEXT.equals(e.source()));
            String primaryIssue = diagnosedIssue;
            List<String> parts = new ArrayList<>();
            parts.add(primaryIssue + (primaryFromImage ? " (thấy trong ảnh)" : " (theo mô tả)"));
            StringBuilder title = new StringBuilder(primaryIssue);
            for (MlServiceClient.Secondary sec : extras) {
                IssueTemplate extra = templateFor(sec.label(), vehicleType, energyType);
                String where = MlServiceClient.SOURCE_TEXT.equals(sec.source())
                        ? "theo mô tả, cần kiểm tra"
                        : sec.uncertain() ? "ảnh có dấu hiệu, cần kiểm tra" : "thấy trong ảnh";
                title.append(" + ").append(extra.diagnosedIssue()).append(" (").append(where).append(")");
                parts.add(extra.diagnosedIssue() + " (" + where + ")");
                service = service + " + " + extra.service();
                extra.steps().forEach(step -> steps.add("[" + extra.diagnosedIssue() + "] " + step));
                if (!sec.uncertain() && severityRank(extra.severity()) > severityRank(severity)) {
                    severity = extra.severity();
                }
            }
            diagnosedIssue = title.toString();
            steps.add(0, "Xe có thể gặp " + parts.size() + " sự cố: " + String.join("; ", parts)
                    + " — thợ sẽ kiểm tra và xử lý " + (parts.size() == 2 ? "cả hai" : "tất cả") + " khi tới nơi.");
        } else if (ml.uncertain()) {
            // Lời nhắc đặt lên đầu danh sách để khách thấy trước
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
                .severity(severity)
                .emergencyAdvice(match != null ? match.path("emergency_advice").asText(template.advice()) : template.advice())
                .suggestedIssueType(issueType)
                .suggestedService(service)
                .autoFilledNote(autoNote)
                .troubleshootingSteps(steps)
                .diagnosisSource(SOURCE_ML)
                .aiFlags(ml.flags())
                .build();
    }

    private static int severityRank(String severity) {
        return switch (severity == null ? "" : severity) {
            case "NGUY_HIEM" -> 2;
            case "CANH_BAO" -> 1;
            default -> 0;
        };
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
        if ("OTHER".equals(issueType)) {
            return AiDiagnosisResponse.builder()
                    .diagnosedIssue("Mô tả chưa rõ hoặc không liên quan đến sự cố xe")
                    .confidence("THAP")
                    .confidenceScore(15)
                    .severity("NHE")
                    .emergencyAdvice("Hệ thống chưa nhận diện được triệu chứng hư hỏng cụ thể. Vui lòng mô tả rõ hiện tượng xe gặp phải (ví dụ: đề không nổ, thủng lốp, hết xăng, chết máy...) hoặc chụp cận cảnh vị trí hỏng để AI chẩn đoán.")
                    .suggestedIssueType(issueType)
                    .suggestedService("Tư vấn kiểm tra sự cố")
                    .autoFilledNote("Chưa rõ triệu chứng xe (cần kiểm tra trực tiếp)")
                    .troubleshootingSteps(new ArrayList<>(List.of(
                            "Nhập rõ hiện tượng xe đang gặp phải (tiếng kêu, đề không nổ, xẹp lốp, báo đèn lỗi...)",
                            "Hoặc chụp lại ảnh cận cảnh vị trí hư hỏng trên xe")))
                    .invalidDescription(true)
                    .diagnosisSource(SOURCE_RULE_BASED)
                    .build();
        }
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
                   - Bạn HỖ TRỢ ĐẦY ĐỦ tất cả các vấn đề liên quan đến:
                     (a) Cứu hộ giao thông, sửa chữa/chẩn đoán sự cố xe máy & ô tô, tìm gara, tra cứu giá dịch vụ và phí di chuyển cứu hộ;
                     (b) Toàn bộ **chính sách, quy trình, biểu phí cước/giờ đêm/ngày lễ, đặt cọc 50.000đ & chống bom đơn, hủy đơn, báo giá sửa tại chỗ vs kéo về gara, thanh toán (tiền mặt, VietQR/PayOS), gọi miễn phí trên app, khiếu nại/giải trình, cứu hộ khẩn cấp vs chọn gara trực tiếp, và đăng ký đối tác Gara trên hệ thống SRAS**.
                   - TUYỆT ĐỐI KHÔNG từ chối các câu hỏi thuộc mục (b) với lý do "ngoài phạm vi".
                   - CHỈ từ chối KHI KHÁCH HỎI CÂU HỎI HOẶC GỬI HÌNH ẢNH HOÀN TOÀN NGOÀI PHẠM VI SRAS & XE CỘ (ví dụ: hỏi lập trình/viết code, giải toán, dịch thuật, thơ ca, thời tiết, tâm sự cảm xúc, trêu đùa, đồ ăn, công nghệ khác, ảnh màn hình laptop...):
                     + BẮT BUỘC từ chối lịch sự, NGẮN GỌN (1-2 câu), TUYỆT ĐỐI KHÔNG trả lời lan man dài dòng về chủ đề ngoài luồng đó.
                     + Ví dụ lời đáp: "Tôi là Trợ lý cứu hộ chuyên nghiệp của SRAS. Nội dung này nằm ngoài phạm vi hỗ trợ của tôi. Nếu xe của bạn đang gặp trục trặc kỹ thuật, cần tìm gara hoặc hỏi về chính sách/dịch vụ SRAS, hãy nhắn để tôi hỗ trợ ngay nhé!"
                     + BẮT BUỘC đặt `isRescueProposal = false` và `proposedOrder = null`.
                2. NGUYÊN TẮC ĐỀ XUẤT ĐẶT CỨU HỘ (isRescueProposal):
                   - CHỈ ĐƯỢC đặt `isRescueProposal = true` khi:
                     (a) Khách THỰC SỰ đang gặp sự cố xe cộ (được xác thực qua mô tả xe hoặc hình ảnh xe thật sự gặp nạn); HOẶC
                     (b) Khách rõ ràng yêu cầu gọi cứu hộ / đồng ý đặt gara hỗ trợ tại chỗ.
                   - NẾU KHÁCH GỬI ẢNH KHÔNG LIÊN QUAN ĐẾN XE (như màn hình máy tính, đồ ăn...), câu hỏi ngoài luồng, HOẶC CHỈ HỎI CHÍNH SÁCH / QUY TRÌNH / BIỂU PHÍ / THANH TOÁN / KHIẾU NẠI / TÍNH NĂNG APP / ĐĂNG KÝ ĐỐI TÁC GARA / THÔNG TIN CHUNG:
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
                   - KHI KHÁCH HỎI VỀ CHÍNH SÁCH, QUY TRÌNH, BIỂU PHÍ, TÍNH NĂNG APP HOẶC ĐĂNG KÝ ĐỐI TÁC GARA SRAS (ví dụ: đặt cọc 50.000đ, bom đơn, hủy đơn, báo giá sửa tại chỗ vs kéo về gara, phát sinh ≥ 500.000đ, từ chối báo giá, phí cứu hộ ban đêm / lễ tết / bậc km, thanh toán tiền mặt / VietQR / PayOS, trừ cọc vào hóa đơn, gọi miễn phí trong app, khiếu nại / giải trình bom đơn, cứu hộ khẩn cấp vs chọn gara trực tiếp, đăng ký đối tác Gara / chiết khấu / ví tối thiểu):
                     + BẮT BUỘC trả lời CHÍNH XÁC, ĐẦY ĐỦ theo đúng số liệu trong mục `BIỂU PHÍ CỨU HỘ HIỆN HÀNH` và `CHÍNH SÁCH & NGHIỆP VỤ CHÍNH THỨC CỦA HỆ THỐNG SRAS` ở trên.
                     + In đậm các mốc số liệu và điều kiện quan trọng (VD: **50.000 đ**, **2 lần bom đơn**, **2 đơn có cọc**, **22:00 - 06:00**, **≥ 500.000 đ**, **15%%**, **500.000 đ**).
                     + TUYỆT ĐỐI KHÔNG tự bịa thêm chính sách hay số liệu khác với dữ liệu hệ thống, KHÔNG nhắc mã kỹ thuật tiếng Anh (`EN_ROUTE`, `ARRIVED`, `ONSITE`, `TOW`), và đặt `isRescueProposal = false`, `proposedOrder = null` (trừ khi khách đồng thời báo xe đang hỏng cần gọi thợ ngay).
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
        // 0. CÂU HỎI VỀ CHÍNH SÁCH, BIỂU PHÍ & NGHIỆP VỤ HỆ THỐNG SRAS
        AiChatResponse policyResp = matchSrasPolicyFallback(lower);
        if (policyResp != null) {
            return policyResp;
        }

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
                .reply("Chào bạn! Tôi là Trợ lý cứu hộ SRAS 24/7. Tôi có thể giúp bạn kiểm tra **các gara đang online**, **gara gần nhất**, **bảng giá dịch vụ**, **phí di chuyển / biểu phí giờ đêm**, cũng như giải đáp **chính sách đặt cọc, báo giá, thanh toán, khiếu nại và đăng ký đối tác Gara trên SRAS**. Bạn cần thông tin gì cứ hỏi tôi nhé!")
                .isRescueProposal(false)
                .build();
    }

    /** Trả lời fallback chuẩn xác theo nghiệp vụ & cấu hình live SRAS khi khách hỏi về chính sách / tính năng hệ thống */
    private AiChatResponse matchSrasPolicyFallback(String lower) {
        if (!StringUtils.hasText(lower)) return null;

        // A. Đăng ký đối tác Gara, chiết khấu hoa hồng, ví tín dụng tối thiểu
        if (lower.contains("đối tác") || lower.contains("đăng ký gara") || lower.contains("đăng ký làm gara")
                || lower.contains("mở gara trên") || lower.contains("chiết khấu") || lower.contains("hoa hồng")
                || lower.contains("ví tối thiểu") || lower.contains("ví tín dụng")) {
            return AiChatResponse.builder()
                    .reply("Thông tin **Đăng ký đối tác Gara trên SRAS**:\n\n"
                            + "• **Điều kiện tài khoản:** Có **Số điện thoại hợp lệ** và **Email đã xác thực OTP** trong Cài đặt tài khoản.\n"
                            + "• **Hồ sơ cần nộp (mục Đăng ký đối tác Gara trên app):** Khai báo tên gara, địa chỉ, vị trí tọa độ, năng lực phục vụ (Xe máy / Ô tô / Cả hai) và tải lên đủ **4 giấy tờ/hình ảnh**: **CCCD mặt trước**, **CCCD mặt sau**, **Giấy phép ĐKKD** và **Ảnh mặt tiền gara**. Hệ thống có bước AI kiểm tra hồ sơ trước khi Ban quản trị xét duyệt.\n"
                            + "• **Chiết khấu hoa hồng:** Mặc định **15%** trên tổng giá trị đơn hoàn thành (Admin có thể điều chỉnh riêng cho từng gara).\n"
                            + "• **Số dư ví tín dụng tối thiểu:** Gara cần duy trì tối thiểu **500.000 đ** trong ví tín dụng để đủ điều kiện nhận đơn cứu hộ (phục vụ đối soát chiết khấu cho các đơn khách trả tiền mặt).")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // B. Khiếu nại & giải trình bom đơn (kiểm tra trước nhóm bom đơn chung nếu khách hỏi cách khiếu nại/giải trình)
        if (lower.contains("khiếu nại") || lower.contains("giải trình") || lower.contains("tố oan")
                || lower.contains("báo giá sai") || lower.contains("phản ánh")) {
            return AiChatResponse.builder()
                    .reply("Cách **khiếu nại và gửi giải trình trên SRAS**:\n\n"
                            + "• **Khi bị tố oan bom đơn:** Ngay khi có thông báo cảnh báo bom đơn, bạn mở **màn hình chi tiết / theo dõi đơn cứu hộ** đó trên app để gửi **Giải trình / Phản hồi bom đơn** (có thể đính kèm ảnh bằng chứng). Ban quản trị (Admin) sẽ đối soát 2 chiều giữa khách và thợ trước khi quyết định.\n"
                            + "• **Khiếu nại báo giá sai / chất lượng / thái độ thợ:** Bấm nút **Khiếu nại** ngay trên màn hình theo dõi hoặc lịch sử đơn cứu hộ, nhập nội dung và đính kèm ảnh chứng minh. Bạn có thể theo dõi trực tiếp trạng thái xử lý khiếu nại ngay trên app.")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // C. Chính sách đặt cọc 50.000đ, chống bom đơn & hủy đơn
        if (lower.contains("đặt cọc") || lower.contains("tiền cọc") || lower.contains("gỡ cọc") || lower.contains("bỏ cọc")
                || lower.contains("50k") || lower.contains("50.000") || lower.contains("bom đơn") || lower.contains("boom đơn")
                || lower.contains("hủy đơn") || lower.contains("huỷ đơn") || lower.contains("chờ 10 phút") || lower.contains("đợi 10 phút")) {
            return AiChatResponse.builder()
                    .reply("Chính sách **Đặt cọc 50.000 đ, Hủy đơn & Chống bom đơn** của SRAS:\n\n"
                            + "• **Vì sao & khi nào phải đặt cọc:** Khi tài khoản **hoặc thiết bị/IP** có đủ **2 lần bom đơn cộng dồn** được Ban quản trị duyệt (không phân biệt liên tiếp hay ngắt quãng, cùng gara hay khác gara), từ **đơn thứ 3** trở đi hệ thống yêu cầu đặt cọc **50.000 đ** qua PayOS (hoặc tự khấu trừ nếu bạn đang có sẵn tiền cọc bảo lưu trong tài khoản).\n"
                            + "• **Cách gỡ cọc:** Hoàn thành thành công đủ **2 đơn có cọc** (Đơn 3 và Đơn 4) → từ **Đơn 5** hệ thống tự động gỡ yêu cầu đặt cọc. Nếu đang gỡ cọc mà tiếp tục bị duyệt bom đơn, bộ đếm hoàn thành sẽ tính lại từ 0.\n"
                            + "• **Trừ vào hóa đơn:** Khi đơn hoàn tất, tiền cọc **50.000 đ** được **trừ trực tiếp vào tổng hóa đơn cuối** và chuyển đủ về Gara.\n"
                            + "• **Hủy đơn có cọc:** Hủy **trước khi Gara xác nhận nhận đơn** (hoặc không tìm được gara / gara từ chối) → **không mất tiền**, **50.000 đ** được bảo lưu vào tài khoản để tự dùng cho lần đặt sau. Hủy **sau khi Gara đã nhận đơn / gán thợ** → **50.000 đ** chuyển bồi hoàn cho Gara.\n"
                            + "• **Hủy lúc thợ đang tới / thợ đợi ≥ 10 phút:** Khi thợ đang di chuyển, nếu đơn không cọc và bạn hủy trong **dưới 3 phút** thì chưa tính bồi hoàn; hủy **từ 3 phút trở lên** hệ thống ghi nhận đối soát và hỗ trợ xăng xe cho Gara (**tối đa 2 lượt/tháng**, mặc định **30%** cước cứu hộ). Khi thợ **đã tới hiện trường**, khách không thể tự hủy trên app; nếu khách không có mặt/không nghe máy sau tối thiểu **10 phút chờ**, thợ có quyền gửi **Báo bom đơn** kèm ảnh để Admin đối soát 2 chiều và bồi hoàn (mặc định **30%** cước cứu hộ) cho Gara.")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // D. Quy trình báo giá sửa tại chỗ vs kéo về gara, phát sinh ≥ 500.000đ, từ chối báo giá
        if (lower.contains("báo giá") || lower.contains("phát sinh") || lower.contains("sửa tại chỗ")
                || lower.contains("từ chối sửa") || lower.contains("không sửa") || lower.contains("tại xưởng")) {
            return AiChatResponse.builder()
                    .reply("Quy trình **Báo giá sửa tại chỗ vs Kéo về Gara** trên SRAS:\n\n"
                            + "• **Sửa chữa tại chỗ:** Chỉ tính **phí cứu hộ/di chuyển + chi phí hạng mục sửa tại chỗ** bạn đã duyệt; **không có phí kéo xe** và **không phát sinh chi phí tại gara** (nếu cần bổ sung hạng mục đơn lẻ **≥ 500.000 đ** tại chỗ vẫn phải chờ bạn duyệt trên app).\n"
                            + "• **Kéo xe về Gara:** Gồm phí cứu hộ/di chuyển + phí kéo xe (nếu có) + chi phí sửa tại xưởng. Nếu quá trình sửa tại xưởng phát sinh hạng mục mới mà **tổng chi phí phát sinh tại gara đạt từ 500.000 đ trở lên** (hoặc gara đánh dấu cần duyệt), hệ thống **bắt buộc chờ bạn xác nhận trọn gói trên app** trước khi hoàn thành.\n"
                            + "• **Nếu từ chối báo giá:** Bạn có quyền bấm **Từ chối báo giá** trên app → toàn bộ phí sửa chữa và phí kéo xe sẽ về **0 đ**; bạn **chỉ phải thanh toán phí cứu hộ/di chuyển đến hiện trường** theo biểu phí niêm yết.")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // E. Công thức cước theo bậc km, phụ phí ban đêm & ngày lễ tết (đọc LIVE từ DB)
        if (lower.contains("ban đêm") || lower.contains("giờ đêm") || lower.contains("22h") || lower.contains("22:00")
                || lower.contains("phụ phí") || lower.contains("phụ thu") || lower.contains("ngày lễ") || lower.contains("lễ tết")
                || lower.contains("bậc cước") || lower.contains("công thức tính") || lower.contains("cách tính phí")
                || lower.contains("1km bao nhiêu") || lower.contains("1 km bao nhiêu") || lower.contains("mỗi km")) {
            String livePricing = chatGroundingBuilder.buildLivePricingSummary();
            return AiChatResponse.builder()
                    .reply("**Biểu phí cứu hộ, khung giờ đêm & phụ phí lễ hiện hành trên SRAS:**\n\n"
                            + livePricing
                            + "\n\nBạn có thể cho tôi biết loại xe và vị trí hiện tại để tôi tính phí dự kiến từ gara gần nhất cho bạn nhé!")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // F. Phương thức thanh toán (Tiền mặt, VietQR / PayOS)
        if (lower.contains("thanh toán") || lower.contains("payos") || lower.contains("vietqr")
                || lower.contains("chuyển khoản") || lower.contains("tiền mặt") || lower.contains("quét qr") || lower.contains("mã qr")) {
            return AiChatResponse.builder()
                    .reply("**Phương thức thanh toán trên SRAS:**\n\n"
                            + "• **Tiền mặt:** Trả trực tiếp cho kỹ thuật viên hoặc chủ gara sau khi hoàn thành (thợ/gara xác nhận đã thu tiền mặt trên app).\n"
                            + "• **Chuyển khoản ngân hàng qua mã QR động (VietQR / PayOS):** Hệ thống tự tạo mã QR đúng số tiền hóa đơn và tự động đối soát ngay khi chuyển khoản thành công.\n"
                            + "• **Khấu trừ tiền cọc:** Nếu đơn có đặt cọc **50.000 đ**, số tiền cọc này sẽ được **tự động trừ thẳng vào tổng hóa đơn cuối cùng**.")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // G. Gọi miễn phí trên app (VoIP)
        if (lower.contains("gọi miễn phí") || lower.contains("voip") || lower.contains("gọi trên app")
                || lower.contains("gọi trong app") || lower.contains("gọi cho thợ")) {
            return AiChatResponse.builder()
                    .reply("Cách **gọi miễn phí cho thợ / gara ngay trên ứng dụng SRAS**:\n\n"
                            + "• Mở màn hình **Theo dõi đơn cứu hộ** (khả dụng từ lúc Gara đã nhận đơn đến khi thanh toán xong).\n"
                            + "• Ngay dưới thẻ thông tin **Chủ gara** và **Kỹ thuật viên**, bạn sẽ thấy 3 nút: **Nhắn tin | Gọi miễn phí | Gọi**.\n"
                            + "• Bấm **Gọi miễn phí** để gọi thoại trực tiếp qua internet ngay trong app mà không tốn cước di động (hoặc bấm **Gọi** để gọi điện thoại thông thường).")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        // H. Cứu hộ khẩn cấp vs Chọn gara trực tiếp
        if ((lower.contains("cứu hộ khẩn cấp") && (lower.contains("khác") || lower.contains("so sánh") || lower.contains("trực tiếp") || lower.contains("là gì")))
                || lower.contains("chọn gara trực tiếp") || lower.contains("điều phối tự động")) {
            return AiChatResponse.builder()
                    .reply("So sánh **Cứu hộ khẩn cấp** vs **Chọn gara trực tiếp** trên SRAS:\n\n"
                            + "• **Cứu hộ khẩn cấp (Điều phối tự động):** Bạn chỉ cần chọn loại xe, mô tả sự cố (hoặc dùng AI chẩn đoán bằng ảnh/giọng nói) và gửi yêu cầu. Hệ thống sẽ tự động quét các gara đang Online quanh vị trí của bạn (tự mở rộng bán kính theo từng bước **10 km**), lọc gara khớp loại xe có thợ và xe cứu hộ đang rảnh, sau đó chấm điểm theo **cự ly đường bộ, đánh giá sao, tỷ lệ nhận đơn 30 ngày và mức tải trong ngày** để điều phối ngay gara tối ưu nhất.\n"
                            + "• **Chọn gara trực tiếp:** Bạn tự xem danh sách/bản đồ gara quanh mình, so sánh khoảng cách, điểm đánh giá, bảng giá dịch vụ niêm yết và chủ động gửi yêu cầu tới đúng gara bạn muốn.")
                    .isRescueProposal(false)
                    .proposedOrder(null)
                    .build();
        }

        return null;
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
