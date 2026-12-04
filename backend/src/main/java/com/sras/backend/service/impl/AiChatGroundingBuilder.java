package com.sras.backend.service.impl;

import com.sras.backend.dto.response.NearbyGarageResponse;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageServicePrice;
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
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.text.Normalizer;
import java.time.OffsetDateTime;
import java.util.*;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Dữ liệu thật trong hệ thống đưa vào prompt Trợ lý AI chat.
 * Gara lấy đúng như màn tìm gara của app (online, trong bán kính, khoảng cách đường bộ, phí theo bảng giá cấu hình,
 * khả năng nhận đơn); giá dịch vụ chỉ lấy nhóm liên quan tới tin nhắn. Chạy trong transaction ngắn, gom truy vấn,
 * để không giữ kết nối DB trong lúc chờ Gemini.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class AiChatGroundingBuilder {

    /** Bằng bán kính mặc định của màn tìm gara trên app */
    static final double SEARCH_RADIUS_KM = 20.0;
    static final int MAX_GARAGES = 5;
    static final int MAX_SERVICES_PER_CATEGORY = 6;
    static final int MAX_PRICES_PER_GARAGE = 6;

    private static final String WORD_START = "(?<![\\p{L}\\p{N}])(";
    private static final String WORD_END = ")(?![\\p{L}\\p{N}])";

    /** Từ khoá trong tin nhắn → chuỗi con trong tên nhóm dịch vụ (service_categories.name) */
    private static final Map<Pattern, List<String>> CATEGORY_KEYWORDS = new LinkedHashMap<>();

    static {
        keyword("lốp|thủng|xẹp|vá|cán đinh|săm|ruột xe|bể bánh|xì lốp|xì hơi", "lốp");
        keyword("ắc quy|acquy|bình điện|hết bình|kích bình|bình yếu|bấm đề|củ đề|đề không", "ắc quy");
        keyword("phanh|thắng|bố thắng|má phanh", "phanh", "bố thắng");
        keyword("nhớt|thay dầu|dầu máy", "dầu nhớt");
        keyword("bugi", "bugi");
        keyword("sên|xích|nhông|dĩa", "nhông sên");
        keyword("curoa|dây đai", "dây curoa");
        keyword("chết máy|động cơ|không nổ|khó nổ|hỏng máy|máy yếu|tắt máy", "động cơ", "bugi");
        keyword("nóng máy|quá nhiệt|két nước|nước làm mát|làm mát", "làm mát");
        keyword("điều hòa|máy lạnh", "điều hòa");
        keyword("điện|đèn|cầu chì", "điện và điều khiển");
        keyword("vô lăng|tay lái|hệ thống lái|trợ lực lái", "hệ thống lái");
        keyword("phuộc|giảm xóc|giảm chấn|gầm", "phuộc", "treo");
        keyword("hộp số|ly hợp|côn|số không vào", "hộp số");
        keyword("lọc gió", "lọc gió");
        keyword("ống xả|pô|bô xe", "xả");
        keyword("bảo dưỡng|bảo trì", "bảo dưỡng");
        keyword("truyền động|láp|cầu xe", "truyền động");
    }

    private static final Pattern CAR_WORDS = Pattern.compile(WORD_START + "ô tô|oto|xe hơi|xe con|bán tải|xe 4 bánh" + WORD_END);
    private static final Pattern MOTORBIKE_WORDS = Pattern.compile(WORD_START + "xe máy|xe ga|xe số|xe tay ga|xe côn|mô tô" + WORD_END);
    /** Từ quá chung, không dùng để khớp tên dịch vụ / dòng xe */
    private static final Set<String> NAME_MATCH_STOP_WORDS = Set.of(
            "của", "tôi", "mình", "bạn", "giúp", "không", "được", "đang", "bị", "cho", "với", "này", "nào", "bao",
            "nhiêu", "giá", "thay", "sửa", "kiểm", "tra", "cần", "muốn", "hỏi", "xem", "gara", "garage", "đường",
            "rồi", "luôn", "thì", "là", "có", "một", "hai", "ngay", "lốp", "xe", "máy");

    private final GarageRepository garageRepository;
    private final RatingRepository ratingRepository;
    private final GarageService garageService;
    private final RescuePricingConfigService pricingConfigService;
    private final GarageServicePriceRepository garageServicePriceRepository;
    private final ServiceRepository serviceRepository;
    private final ServiceCategoryRepository serviceCategoryRepository;

    private static void keyword(String alternatives, String... categoryNameParts) {
        CATEGORY_KEYWORDS.put(Pattern.compile(WORD_START + alternatives + WORD_END), List.of(categoryNameParts));
    }

    /**
     * @param vehicleType loại xe app gửi lên (MOTORBIKE/CAR) — null thì đoán từ tin nhắn
     * @param userText    các tin nhắn gần nhất của khách (để chọn nhóm giá, dòng xe, gara được nhắc tên)
     */
    @Transactional(readOnly = true)
    public String build(Double lat, Double lng, String vehicleType, String userText) {
        String text = normalize(userText);
        VehicleType vt = resolveVehicleType(vehicleType, text);
        StringBuilder sb = new StringBuilder();
        appendTopRated(sb);
        List<NearbyGarageResponse> garages = appendNearbyGarages(sb, lat, lng, vt, text);
        appendPrices(sb, garages, vt, text);
        return sb.toString();
    }

    /** Gara quanh khách đúng như màn tìm gara của app (cho câu trả lời fallback khi không gọi được Gemini) */
    @Transactional(readOnly = true)
    public Map<Long, NearbyGarageResponse> nearbyGarages(Double lat, Double lng, VehicleType vt) {
        if (lat == null || lng == null) return Map.of();
        List<NearbyGarageResponse> list = garageService.getNearbyGarages(lat, lng, vt, SEARCH_RADIUS_KM);
        return list == null ? Map.of() : list.stream()
                .collect(Collectors.toMap(NearbyGarageResponse::getId, g -> g, (a, b) -> a, LinkedHashMap::new));
    }

    /** Phí cứu hộ/di chuyển theo bảng giá cấu hình — cùng công thức app hiển thị */
    public long rescueFee(VehicleType vt, double roadDistanceKm) {
        return pricingConfigService.calculateRescueFee(vt, roadDistanceKm, OffsetDateTime.now());
    }

    static String normalize(String s) {
        return s == null ? "" : Normalizer.normalize(s, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
    }

    static VehicleType resolveVehicleType(String requested, String text) {
        if ("CAR".equalsIgnoreCase(requested)) return VehicleType.CAR;
        if ("MOTORBIKE".equalsIgnoreCase(requested)) return VehicleType.MOTORBIKE;
        boolean car = CAR_WORDS.matcher(text).find();
        boolean bike = MOTORBIKE_WORDS.matcher(text).find();
        if (car == bike) return null;
        return car ? VehicleType.CAR : VehicleType.MOTORBIKE;
    }

    // ===== 1. Gara đánh giá cao nhất toàn hệ thống (kể cả ngoài bán kính / ngoại tuyến) =====
    private void appendTopRated(StringBuilder sb) {
        sb.append("=== GARA CÓ ĐIỂM ĐÁNH GIÁ CAO NHẤT TOÀN HỆ THỐNG (DỮ LIỆU ĐÁNH GIÁ THỰC TẾ) ===\n");
        List<Garage> approved = garageRepository.findByStatusAndIsDeletedFalse(GarageStatus.APPROVED);
        if (approved == null || approved.isEmpty()) {
            sb.append("• Hệ thống chưa có gara nào hoạt động.\n\n");
            return;
        }
        Map<Long, Garage> byId = approved.stream().collect(Collectors.toMap(Garage::getId, g -> g, (a, b) -> a));
        List<RatingRepository.GarageRatingAgg> aggs = ratingRepository.aggregateByGarages(new ArrayList<>(byId.keySet()));
        Optional<RatingRepository.GarageRatingAgg> top = (aggs == null ? List.<RatingRepository.GarageRatingAgg>of() : aggs).stream()
                .filter(a -> a != null && a.getGarageId() != null && a.getCnt() != null && a.getCnt() > 0 && a.getAvgStars() != null)
                .max(Comparator.comparingDouble(RatingRepository.GarageRatingAgg::getAvgStars)
                        .thenComparingLong(RatingRepository.GarageRatingAgg::getCnt));
        if (top.isEmpty() || !byId.containsKey(top.get().getGarageId())) {
            sb.append("• Tất cả gara trong hệ thống đều CHƯA CÓ lượt đánh giá nào từ khách hàng.\n\n");
            return;
        }
        Garage g = byId.get(top.get().getGarageId());
        // Không kèm mã hệ thống: gara này có thể ở xa / ngoại tuyến nên không dùng để đề xuất đơn
        sb.append(String.format(Locale.ROOT, "• \"%s\" — ⭐ %.1f/5.0 sao (từ %d lượt đánh giá thực tế) — %s — Địa chỉ: %s\n\n",
                g.getName(), Math.round(top.get().getAvgStars() * 10.0) / 10.0, top.get().getCnt(),
                Boolean.TRUE.equals(g.getIsOnline()) ? "Đang trực online" : "Ngoại tuyến",
                StringUtils.hasText(g.getAddress()) ? g.getAddress() : "chưa cập nhật"));
    }

    // ===== 2. Gara quanh khách — đúng dữ liệu màn tìm gara của app =====
    private List<NearbyGarageResponse> appendNearbyGarages(StringBuilder sb, Double lat, Double lng, VehicleType vt, String text) {
        sb.append("=== GARA ĐANG TRỰC ONLINE QUANH VỊ TRÍ KHÁCH (DATABASE LIVE) ===\n");
        if (lat == null || lng == null) {
            sb.append("• CHƯA CÓ VỊ TRÍ GPS CỦA KHÁCH → chưa xác định được gara nào gần khách.\n")
                    .append("  + BẮT BUỘC hỏi khách đang ở đâu (hoặc bật định vị) trước khi gợi ý gara.\n")
                    .append("  + KHÔNG nêu tên hay đề xuất gara cụ thể; nếu khách cần cứu hộ ngay thì để garageId = null (hệ thống sẽ tự điều phối gara gần nhất).\n\n");
            return List.of();
        }

        List<NearbyGarageResponse> all = garageService.getNearbyGarages(lat, lng, vt, SEARCH_RADIUS_KM);
        if (all == null || all.isEmpty()) {
            sb.append(String.format(Locale.ROOT, "• KHÔNG có gara nào đang trực online trong bán kính %.0f km quanh khách%s.\n",
                    SEARCH_RADIUS_KM, vt != null ? " phục vụ " + vehicleLabel(vt) : ""))
                    .append("  + Báo thật cho khách, hướng dẫn gọi tổng đài 1900 6868; nếu khách vẫn muốn gửi yêu cầu thì để garageId = null.\n\n");
            return List.of();
        }

        List<NearbyGarageResponse> sorted = all.stream()
                .sorted(Comparator.comparing(g -> g.getDistanceKm() != null ? g.getDistanceKm() : Double.MAX_VALUE))
                .toList();
        // 5 gara gần nhất + gara khách nhắc đích danh
        LinkedHashMap<Long, NearbyGarageResponse> picked = new LinkedHashMap<>();
        sorted.stream().limit(MAX_GARAGES).forEach(g -> picked.put(g.getId(), g));
        sorted.stream()
                .filter(g -> g.getName() != null && text.contains(normalize(g.getName())))
                .forEach(g -> picked.putIfAbsent(g.getId(), g));

        OffsetDateTime now = OffsetDateTime.now();
        int i = 1;
        for (NearbyGarageResponse g : picked.values()) {
            double dist = g.getDistanceKm() != null ? g.getDistanceKm() : 0.0;
            sb.append(String.format(Locale.ROOT, "%d. Gara \"%s\" [Mã hệ thống: %d — CHỈ DÙNG CHO garageId, TUYỆT ĐỐI KHÔNG IN RA]\n", i++, g.getName(), g.getId()));
            sb.append("   - Khả năng nhận đơn: ").append(availabilityLabel(g.getAvailabilityStatus())).append('\n');
            sb.append(String.format(Locale.ROOT, "   - Khoảng cách đường đi ước tính: %.1f km (thợ đến khoảng %d phút)\n",
                    dist, g.getEstimatedEtaMin() != null ? g.getEstimatedEtaMin() : Math.max(5, Math.round(dist * 3))));
            sb.append("   - Phí cứu hộ/di chuyển dự kiến (theo bảng giá hệ thống): ").append(feeText(g, vt, dist, now)).append('\n');
            sb.append("   - Đánh giá: ").append(g.getRatingCount() != null && g.getRatingCount() > 0 && g.getAvgRating() != null
                    ? String.format(Locale.ROOT, "⭐ %.1f/5.0 sao (từ %d lượt đánh giá thực tế)", g.getAvgRating().doubleValue(), g.getRatingCount())
                    : "Chưa có lượt đánh giá nào (gara mới tham gia SRAS)").append('\n');
            sb.append("   - Phục vụ: ").append(capabilityLabel(g.getCapability())).append('\n');
            sb.append("   - Địa chỉ: ").append(StringUtils.hasText(g.getAddress()) ? g.getAddress() : "Chưa cập nhật").append('\n');
            sb.append("   - Hotline: ").append(StringUtils.hasText(g.getPhone()) ? g.getPhone() : "1900 6868").append('\n');
        }
        sb.append('\n');
        return new ArrayList<>(picked.values());
    }

    private String feeText(NearbyGarageResponse g, VehicleType vt, double dist, OffsetDateTime now) {
        long ownFee = g.getEstimatedRescueFee() != null ? g.getEstimatedRescueFee() : 0L;
        if (vt != null) {
            return String.format(Locale.ROOT, "%s: %s", capitalize(vehicleLabel(vt)), vnd(ownFee));
        }
        // App gọi /nearby không có loại xe → phí tính theo xe máy; tính thêm ô tô
        long carFee = pricingConfigService.calculateRescueFee(VehicleType.CAR, dist, now);
        return String.format(Locale.ROOT, "Xe máy: %s | Ô tô: %s", vnd(ownFee), vnd(carFee));
    }

    // ===== 3. Giá dịch vụ — chỉ nhóm liên quan tới tin nhắn =====
    private void appendPrices(StringBuilder sb, List<NearbyGarageResponse> garages, VehicleType vt, String text) {
        sb.append("=== BẢNG GIÁ DỊCH VỤ LIÊN QUAN ===\n");
        Set<String> nameParts = new LinkedHashSet<>();
        CATEGORY_KEYWORDS.forEach((p, parts) -> {
            if (p.matcher(text).find()) nameParts.addAll(parts);
        });
        if (nameParts.isEmpty()) {
            sb.append("• Khách chưa nêu hạng mục sửa chữa cụ thể. Nếu khách hỏi giá: hỏi rõ hạng mục / dòng xe, ")
                    .append("hoặc nói giá chi tiết do thợ báo sau khi kiểm tra. TUYỆT ĐỐI KHÔNG tự bịa giá.\n");
            return;
        }

        List<ServiceCategory> categories = serviceCategoryRepository.findAll().stream()
                .filter(c -> !Boolean.FALSE.equals(c.getIsActive()) && c.getName() != null)
                .filter(c -> nameParts.stream().anyMatch(part -> normalize(c.getName()).contains(part)))
                .filter(c -> vt == null || c.getVehicleType() == null || c.getVehicleType() == Capability.BOTH
                        || c.getVehicleType().name().equals(vt.name()))
                .toList();
        if (categories.isEmpty()) {
            sb.append("• Hệ thống chưa có bảng giá cho hạng mục này → nói giá do thợ báo sau khi kiểm tra, KHÔNG tự bịa giá.\n");
            return;
        }
        Set<Long> categoryIds = categories.stream().map(ServiceCategory::getId).collect(Collectors.toSet());
        Set<String> tokens = nameTokens(text);

        Map<Long, List<com.sras.backend.entity.Service>> servicesByCategory = serviceRepository
                .findActiveByCategoryIdsWithCategory(categoryIds).stream()
                .collect(Collectors.groupingBy(s -> s.getCategory().getId()));
        sb.append("Giá tiêu chuẩn toàn hệ thống SRAS:\n");
        for (ServiceCategory c : categories) {
            List<com.sras.backend.entity.Service> list = servicesByCategory.getOrDefault(c.getId(), List.of());
            sortByRelevance(list, com.sras.backend.entity.Service::getName, com.sras.backend.entity.Service::getMinPrice, tokens)
                    .stream().limit(MAX_SERVICES_PER_CATEGORY)
                    .forEach(s -> sb.append(String.format(Locale.ROOT, "• [%s] %s: %s - %s / %s\n", c.getName(), s.getName(),
                            vnd(s.getMinPrice()), vnd(s.getMaxPrice()), unitLabel(s.getUnit()))));
        }

        if (!garages.isEmpty()) {
            Map<Long, String> garageNames = garages.stream()
                    .collect(Collectors.toMap(NearbyGarageResponse::getId, NearbyGarageResponse::getName, (a, b) -> a, LinkedHashMap::new));
            Map<Long, List<GarageServicePrice>> pricesByGarage = garageServicePriceRepository
                    .findActiveByGarageIdsAndCategoryIds(garageNames.keySet(), categoryIds).stream()
                    .collect(Collectors.groupingBy(p -> p.getGarage().getId()));
            garageNames.forEach((garageId, garageName) -> {
                List<GarageServicePrice> prices = pricesByGarage.getOrDefault(garageId, List.of());
                if (prices.isEmpty()) return;
                String items = sortByRelevance(prices, p -> p.getService().getName(), GarageServicePrice::getPrice, tokens)
                        .stream().limit(MAX_PRICES_PER_GARAGE)
                        .map(p -> p.getService().getName() + ": " + vnd(p.getPrice()))
                        .collect(Collectors.joining(", "));
                sb.append(String.format(Locale.ROOT, "Giá niêm yết của gara \"%s\": %s\n", garageName, items));
            });
        }
    }

    /** Dịch vụ có tên chứa từ khách nhắc (vd dòng xe "vision") lên trước, sau đó rẻ trước */
    private static <T> List<T> sortByRelevance(List<T> items, java.util.function.Function<T, String> name,
                                               java.util.function.Function<T, Long> price, Set<String> tokens) {
        return items.stream()
                .sorted(Comparator.<T>comparingInt(it -> -matchCount(name.apply(it), tokens))
                        .thenComparingLong(it -> price.apply(it) != null ? price.apply(it) : Long.MAX_VALUE))
                .toList();
    }

    private static int matchCount(String name, Set<String> tokens) {
        String n = normalize(name);
        int c = 0;
        for (String t : tokens) {
            if (Pattern.compile(WORD_START + Pattern.quote(t) + WORD_END).matcher(n).find()) c++;
        }
        return c;
    }

    private static Set<String> nameTokens(String text) {
        Set<String> out = new LinkedHashSet<>();
        for (String w : text.split("[^\\p{L}\\p{N}]+")) {
            if (w.length() >= 3 && !NAME_MATCH_STOP_WORDS.contains(w)) out.add(w);
        }
        return out;
    }

    static String availabilityLabel(String status) {
        if (status == null) return "TẠM KHÔNG NHẬN ĐƠN";
        return switch (status) {
            case "READY" -> "SẴN SÀNG NHẬN ĐƠN NGAY (có thợ và xe cứu hộ đang rảnh)";
            case "NO_STAFF" -> "TẠM KHÔNG NHẬN ĐƠN (hiện chưa có thợ rảnh)";
            case "NO_VEHICLE" -> "TẠM KHÔNG NHẬN ĐƠN (hiện chưa có xe cứu hộ phù hợp đang rảnh)";
            case "OFFLINE" -> "NGOẠI TUYẾN";
            // LOW_BALANCE và trạng thái khác: không nói lý do nội bộ (ví gara) cho khách
            default -> "TẠM KHÔNG NHẬN ĐƠN";
        };
    }

    private static String capabilityLabel(Capability c) {
        if (c == null || c == Capability.BOTH) return "Cả xe máy và ô tô";
        return c == Capability.CAR ? "Ô tô" : "Xe máy";
    }

    private static String vehicleLabel(VehicleType vt) {
        return vt == VehicleType.CAR ? "ô tô" : "xe máy";
    }

    private static String capitalize(String s) {
        return s.isEmpty() ? s : Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }

    private static String unitLabel(ServiceUnit u) {
        return u == ServiceUnit.KM ? "km" : "lần";
    }

    private static String vnd(Long amount) {
        return String.format(Locale.ROOT, "%,d đ", amount != null ? amount : 0L).replace(',', '.');
    }
}
