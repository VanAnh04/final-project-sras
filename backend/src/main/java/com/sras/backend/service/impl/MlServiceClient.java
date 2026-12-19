package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.MlServiceProperties;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * Gọi {@code POST /predict/diagnosis} của ml-service (mô hình tự train). Mọi lỗi (chưa bật, sập, timeout, trả sai)
 * đều trả {@link Optional#empty()} để bên gọi quay về bộ dò từ khóa — ml-service lỗi không được chặn chẩn đoán.
 */
@Slf4j
@Component
public class MlServiceClient {

    /**
     * Kết luận cuối của ml-service sau khi gộp chữ + ảnh, kèm loại xe nhìn thấy trong ảnh
     * ({@code CAR | MOTORBIKE | NOT_VEHICLE | UNCLEAR | NO_PHOTO}) và loại xe mô tả nhắc tới
     * ({@code CAR | MOTORBIKE | NOT_MENTIONED}) — cùng ý nghĩa với 2 trường Gemini trả về.
     * {@code secondaryLabels}: các sự cố phụ khác nhãn chính (cờ {@link #FLAG_MULTIPLE_ISSUES}) — thấy trong ảnh
     * (kể cả 2 ảnh 2 sự cố) hoặc theo mô tả khi ảnh quyết định nhãn chính. {@code invalidImages}: số thứ tự (từ 0, theo
     * danh sách ảnh gửi sang) các ảnh không phải ảnh xe.
     */
    public record MlDiagnosis(String label, String labelVi, double confidence, boolean uncertain,
                              String decidedBy, List<String> flags,
                              String imageVehicleType, String symptomVehicleType,
                              List<Secondary> secondaryLabels, List<Integer> invalidImages) {

        /** ml-service bản 2026-12-17: chỉ có 1 sự cố phụ (luôn thấy trong ảnh, chắc chắn). */
        public MlDiagnosis(String label, String labelVi, double confidence, boolean uncertain,
                           String decidedBy, List<String> flags, String imageVehicleType, String symptomVehicleType,
                           String secondaryLabel) {
            this(label, labelVi, confidence, uncertain, decidedBy, flags, imageVehicleType, symptomVehicleType,
                    secondaryLabel != null ? List.of(new Secondary(secondaryLabel, SOURCE_IMAGE, false)) : List.of(),
                    List.of());
        }

        public MlDiagnosis(String label, String labelVi, double confidence, boolean uncertain,
                           String decidedBy, List<String> flags, String imageVehicleType, String symptomVehicleType) {
            this(label, labelVi, confidence, uncertain, decidedBy, flags, imageVehicleType, symptomVehicleType,
                    (String) null);
        }

        /** ml-service bản cũ (chưa có kiểm tra loại xe): coi như không có ảnh để so và mô tả không nêu loại xe. */
        public MlDiagnosis(String label, String labelVi, double confidence, boolean uncertain,
                           String decidedBy, List<String> flags) {
            this(label, labelVi, confidence, uncertain, decidedBy, flags, VEHICLE_UNCLEAR, NOT_MENTIONED);
        }

        public boolean hasFlag(String flag) {
            return flags.contains(flag);
        }

        /** Sự cố phụ đầu tiên (hoặc null) — giữ cho chỗ gọi cũ. */
        public String secondaryLabel() {
            return secondaryLabels.isEmpty() ? null : secondaryLabels.get(0).label();
        }
    }

    /**
     * Sự cố phụ: {@code source} = {@link #SOURCE_IMAGE} (thấy trong ảnh) | {@link #SOURCE_TEXT} (theo mô tả);
     * {@code uncertain} = nguồn đó chưa đủ chắc (ảnh chỉ nghiêng về sự cố / mô tả dưới ngưỡng) ⇒ ghi "cần kiểm tra".
     */
    public record Secondary(String label, String source, boolean uncertain) {
    }

    public static final String SOURCE_IMAGE = "IMAGE";
    public static final String SOURCE_TEXT = "TEXT";

    public static final String VEHICLE_UNCLEAR = "UNCLEAR";
    public static final String NOT_MENTIONED = "NOT_MENTIONED";

    public record MlImage(String fileName, byte[] data) {
    }

    public static final String FLAG_LOW_CONFIDENCE = "LOW_CONFIDENCE";
    /** Xe có nhiều sự cố (ảnh ≠ mô tả, hoặc 2 ảnh 2 sự cố) ⇒ xem {@code secondaryLabels}. */
    public static final String FLAG_MULTIPLE_ISSUES = "MULTIPLE_ISSUES";
    public static final String FLAG_INVALID_IMAGE = "INVALID_IMAGE";
    public static final String FLAG_IRRELEVANT_TEXT = "IRRELEVANT_TEXT";
    /** Mô tả nói về xe nhưng không nêu triệu chứng nào ("xe bị hư", "xe đẹp"). */
    public static final String FLAG_VAGUE_TEXT = "VAGUE_TEXT";
    /** Có ảnh xe mô hình không đọc rõ (dưới ngưỡng, không nghiêng về sự cố nào) ⇒ nhờ Gemini xem ảnh. */
    public static final String FLAG_UNCLEAR_IMAGE = "UNCLEAR_IMAGE";

    private final MlServiceProperties props;
    private final ObjectMapper objectMapper;
    private final RestTemplate restTemplate;

    @Autowired
    public MlServiceClient(MlServiceProperties props, ObjectMapper objectMapper) {
        this(props, objectMapper, createRestTemplate(props));
    }

    MlServiceClient(MlServiceProperties props, ObjectMapper objectMapper, RestTemplate restTemplate) {
        this.props = props;
        this.objectMapper = objectMapper;
        this.restTemplate = restTemplate;
    }

    private static RestTemplate createRestTemplate(MlServiceProperties props) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(props.getConnectTimeoutMs());
        factory.setReadTimeout(props.getReadTimeoutMs());
        return new RestTemplate(factory);
    }

    public boolean isEnabled() {
        return props.isEnabled();
    }

    /** ML không chắc chắn / chữ và ảnh mâu thuẫn thì hỏi thêm Gemini ({@code ML_ESCALATE_TO_GEMINI}). */
    public boolean isEscalateToGemini() {
        return props.isEscalateToGemini();
    }

    public Optional<MlDiagnosis> diagnose(String text, List<MlImage> images) {
        if (!props.isEnabled()) {
            return Optional.empty();
        }
        List<MlImage> sent = images == null ? List.of()
                : images.stream().limit(Math.max(0, props.getMaxImages())).toList();
        if (!StringUtils.hasText(text) && sent.isEmpty()) {
            return Optional.empty();
        }

        MultiValueMap<String, Object> body = new LinkedMultiValueMap<>();
        if (StringUtils.hasText(text)) {
            body.add("text", text.length() > 2000 ? text.substring(0, 2000) : text);
        }
        for (MlImage image : sent) {
            HttpHeaders partHeaders = new HttpHeaders();
            partHeaders.setContentType(guessImageType(image.fileName()));
            ByteArrayResource resource = new ByteArrayResource(image.data()) {
                @Override
                public String getFilename() {
                    return image.fileName();
                }
            };
            body.add("images", new HttpEntity<>(resource, partHeaders));
        }

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        if (StringUtils.hasText(props.getApiKey())) {
            headers.set("X-ML-Key", props.getApiKey());
        }

        String endpoint = props.getUrl().replaceAll("/+$", "") + "/predict/diagnosis";
        try {
            String raw = restTemplate.postForObject(endpoint, new HttpEntity<>(body, headers), String.class);
            return Optional.ofNullable(parse(raw));
        } catch (Exception e) {
            log.warn("[ml-service] Gọi {} lỗi ({}), dùng bộ dò từ khóa dự phòng", endpoint, e.getMessage());
            return Optional.empty();
        }
    }

    private MlDiagnosis parse(String raw) throws Exception {
        if (!StringUtils.hasText(raw)) {
            return null;
        }
        JsonNode root = objectMapper.readTree(raw);
        String label = root.path("label").asText("");
        if (!StringUtils.hasText(label)) {
            log.warn("[ml-service] Phản hồi thiếu label: {}", raw);
            return null;
        }
        List<String> flags = new ArrayList<>();
        root.path("flags").forEach(f -> flags.add(f.asText()));
        List<Secondary> secondaries = new ArrayList<>();
        root.path("secondaryLabels").forEach(n -> {
            if (StringUtils.hasText(n.path("label").asText(null))) {
                secondaries.add(new Secondary(n.path("label").asText(), n.path("source").asText(SOURCE_IMAGE),
                        n.path("uncertain").asBoolean(false)));
            }
        });
        if (secondaries.isEmpty() && StringUtils.hasText(root.path("secondaryLabel").asText(null))) {
            // ml-service bản cũ chỉ trả secondaryLabel
            secondaries.add(new Secondary(root.path("secondaryLabel").asText(), SOURCE_IMAGE, false));
        }
        List<Integer> invalidImages = new ArrayList<>();
        root.path("invalidImages").forEach(n -> invalidImages.add(n.asInt()));
        return new MlDiagnosis(
                label,
                root.path("labelVi").asText(label),
                root.path("confidence").asDouble(0),
                root.path("uncertain").asBoolean(true),
                root.path("decidedBy").asText("NONE"),
                List.copyOf(flags),
                root.path("imageVehicleType").asText(VEHICLE_UNCLEAR),
                root.path("symptomVehicleType").asText(NOT_MENTIONED),
                List.copyOf(secondaries),
                List.copyOf(invalidImages));
    }

    private static MediaType guessImageType(String fileName) {
        String lower = fileName == null ? "" : fileName.toLowerCase();
        if (lower.endsWith(".png")) return MediaType.IMAGE_PNG;
        if (lower.endsWith(".webp")) return MediaType.parseMediaType("image/webp");
        return MediaType.IMAGE_JPEG;
    }
}
