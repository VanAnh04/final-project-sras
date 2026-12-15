package com.sras.backend.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AiDiagnosisResponse {
    /** Tên sự cố dự đoán ngắn gọn (Ví dụ: "Hỏng bình ắc quy / Lỏng cọc bình") */
    private String diagnosedIssue;

    /** Mức độ tin cậy: "CAO", "TRUNG_BINH", "CAN_KIEM_TRA" */
    private String confidence;

    /** Điểm phần trăm tin cậy (Ví dụ: 85, 90) */
    private Integer confidenceScore;

    /** Mức độ nguy hiểm: "NGUY_HIEM", "CANH_BAO", "NHE" */
    private String severity;

    /** Lời khuyên xử lý an toàn khẩn cấp tức thời */
    private String emergencyAdvice;

    /** Loại sự cố tương thích với hệ thống cứu hộ: OUT_OF_FUEL, FLAT_TIRE, DEAD_BATTERY, ENGINE_FAILURE, ACCIDENT, OTHER */
    private String suggestedIssueType;

    /** Nhóm dịch vụ khuyến nghị (Ví dụ: "Kích bình / Thay ắc quy lưu động", "Cứu hộ kéo xe về gara") */
    private String suggestedService;

    /** Câu tóm tắt triệu chứng tối ưu để tự động điền vào ô ghi chú gửi thợ cứu hộ */
    private String autoFilledNote;

    /** Các bước kiểm tra nhanh tại chỗ để loại trừ nguyên nhân */
    private List<String> troubleshootingSteps;

    /** Ghi chú cá nhân hoá (từ hồ sơ xe & lịch sử từng bị hỏng trước đó) */
    private String personalizationNote;

    /** Đánh dấu nếu vị trí này khách từng gặp sự cố trên 2 lần */
    private Boolean isFrequentBreakdownLocation;

    /** Số lần xe đã từng gặp sự cố tại đoạn đường/khu vực này */
    private Integer locationIncidentCount;

    /** Nguồn kết luận: "ML" (mô hình tự train), "GEMINI", "RULE_BASED" (bộ dò từ khóa dự phòng) */
    private String diagnosisSource;

    /** Cờ của mô hình tự train: LOW_CONFIDENCE, CONFLICT (chữ và ảnh mâu thuẫn), INVALID_IMAGE (ảnh không phải xe) */
    private List<String> aiFlags;

    /** Loại xe AI nhận ra trong ảnh: CAR, MOTORBIKE, NOT_VEHICLE, UNCLEAR, NO_PHOTO */
    private String imageVehicleType;

    /** true nếu ảnh không khớp loại xe khách chọn hoặc không liên quan đến xe → không chẩn đoán */
    private Boolean invalidImage;

    /** Loại xe mà mô tả nói là xe bị hỏng của khách: CAR, MOTORBIKE, NOT_MENTIONED */
    private String symptomVehicleType;

    /** true nếu mô tả nói về loại xe khác loại khách chọn (vd: chọn ô tô nhưng ghi "xe máy bị thủng lốp") → không chẩn đoán */
    private Boolean invalidDescription;

    /** Phân loại dòng xe máy AI nhận ra trong ảnh: SCOOTER (xe tay ga), UNDERBONE (xe số), CLUTCH (xe tay côn), ELECTRIC_BIKE (xe máy điện), UNCLEAR, NOT_APPLICABLE */
    private String imageMotorbikeSubtype;

    /** Phân loại dòng xe máy trong mô tả: SCOOTER, UNDERBONE, CLUTCH, ELECTRIC_BIKE, NOT_MENTIONED */
    private String symptomMotorbikeSubtype;

    /** Loại năng lượng/động cơ AI nhận ra trong ảnh: ELECTRIC (xe điện), FUEL (xe xăng/dầu), UNCLEAR, NOT_APPLICABLE */
    private String imageEnergyType;

    /** Loại năng lượng/động cơ nhắc tới trong mô tả/voice: ELECTRIC (xe điện), FUEL (xe xăng/dầu), NOT_MENTIONED */
    private String symptomEnergyType;

    /** true nếu khách gửi >= 2 ảnh chứa nhiều loại xe / phân khúc khác nhau */
    private Boolean multipleVehicleTypesInPhotos;

    /** true nếu trong các ảnh gửi lên có lẫn ảnh không liên quan đến phương tiện (phong cảnh, người, ly nước, đồ ăn...) */
    private Boolean hasIrrelevantPhotoInBatch;

    /** true nếu ảnh chụp xe đúng loại nhưng xe nguyên vẹn hoàn toàn, không phát hiện dấu hiệu hư hỏng nào */
    private Boolean noDamageDetectedInPhoto;
}
