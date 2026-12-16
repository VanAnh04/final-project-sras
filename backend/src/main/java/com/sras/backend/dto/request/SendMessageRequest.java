package com.sras.backend.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

/** Gửi một tin nhắn trong đơn cứu hộ tới đối phương xác định bằng role. */
@Data
public class SendMessageRequest {

    /** Role của người nhận trong đơn: {@code CUSTOMER} / {@code GARAGE} / {@code STAFF}. */
    @NotBlank(message = "Thiếu người nhận")
    private String peer;

    /**
     * Id người nhận (tuỳ chọn). Có thì gửi đúng người này (chat từ danh bạ / hộp thư, kể cả người không
     * thuộc đơn mỏ neo); không có thì suy người nhận từ {@link #peer} trong đơn như cũ.
     */
    private Long peerUserId;

    /** Nội dung text (có thể trống nếu chỉ gửi ảnh). */
    private String content;

    /** URL ảnh đính kèm (có thể trống). */
    private String imageUrl;
}
