package com.sras.backend.config;

import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

/**
 * Cấu hình gọi ml-service ({@code app.ml.*}) — dịch vụ Python nội bộ chạy 2 mô hình tự train (chữ + ảnh) ở
 * {@code ml/service/}. Để trống {@code url} ⇒ tắt, chẩn đoán quay về Gemini như cũ.
 */
@Getter
@Setter
@Component
@ConfigurationProperties(prefix = "app.ml")
public class MlServiceProperties {

    /** Gốc ml-service, vd. {@code http://127.0.0.1:8000}. Trống ⇒ không dùng mô hình tự train. */
    private String url = "";

    /** Khóa nội bộ gửi trong header {@code X-ML-Key}, đặt giống {@code ML_API_KEY} bên ml-service. */
    private String apiKey = "";

    private int connectTimeoutMs = 2_000;

    /** Mô hình ảnh chạy CPU ~30 ms/ảnh; để dư cho lần gọi đầu (nạp mô hình) và 5 ảnh. */
    private int readTimeoutMs = 8_000;

    /** Số ảnh tối đa gửi sang, phải ≤ {@code ML_MAX_IMAGES} bên ml-service. */
    private int maxImages = 5;

    /**
     * ML không chắc chắn hoặc chữ và ảnh mâu thuẫn ⇒ hỏi thêm Gemini làm trọng tài. Tắt ({@code false}) để mọi kết
     * luận đều do mô hình tự train đưa ra (demo); Gemini khi đó chỉ chạy lúc ml-service sập.
     */
    private boolean escalateToGemini = true;

    public boolean isEnabled() {
        return StringUtils.hasText(url);
    }
}
